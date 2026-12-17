import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { clearAuthSession, getOptionalSession, setAuthSession } from "../apps/web/src/auth/auth-session";
import { isCustomerSessionExpired, safeMobileNext } from "../apps/web/src/app/m/customer-session";
import { MOBILE_SESSION_INVALID, MobileApiError, requestMobileApi } from "../apps/web/src/app/m/mobile-api";
import * as customerSession from "../apps/web/src/app/m/customer-session";
import * as requestDeadline from "../apps/web/src/modules/shared/request-deadline";
import { checkAuthCompatibility } from "./mobile-auth-compat-check";

// Run the actual hook with controlled React effects and browser/native lifecycle events.
// No server, credentials, database changes or additional test packages are needed.
async function testAccessLifecycle() {
  const source = ts.transpileModule(readFileSync("apps/web/src/app/m/use-customer-access.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  async function scenario(path: string, identity: "client" | "staff" | "guest" | "expired" = "client") {
    const events = new EventTarget();
    const documentEvents = new EventTarget();
    const values = new Map<string, string>();
    let visibility = "visible";
    let native: ((state: { isActive: boolean }) => void) | undefined;
    const redirects: string[] = [];
    const router = { replace: (url: string) => { redirects.push(url); } };
    const oldWindow = globalThis.window;
    const oldFetch = globalThis.fetch;
    const win = {
      location: new URL(`http://localhost${path}`),
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
        key: (index: number) => [...values.keys()][index] ?? null,
        get length() { return values.size; },
      },
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
      Capacitor: { isNativePlatform: () => true, Plugins: { App: {
        addListener: async (_event: string, callback: typeof native) => {
          native = callback;
          return { remove: async () => { native = undefined; } };
        },
      } } },
    };
    globalThis.window = win as unknown as Window & typeof globalThis;
    const doc = {
      get visibilityState() { return visibility; },
      addEventListener: documentEvents.addEventListener.bind(documentEvents),
      removeEventListener: documentEvents.removeEventListener.bind(documentEvents),
    };
    const login = () => setAuthSession({ userId: "test", companyId: "test", role: identity === "staff" ? "staff" : "client",
      token: `test.${Buffer.from(JSON.stringify({ exp: identity === "expired" ? 1 : Date.now() / 1000 + 3600 })).toString("base64url")}.test` });
    if (identity !== "guest") login();
    let calls = 0;
    let complete!: (response: Response) => void;
    let fail!: () => void;
    globalThis.fetch = () => {
      calls++;
      return new Promise<Response>((resolve, reject) => { complete = resolve; fail = () => reject(new TypeError("Offline")); });
    };
    const slots: any[] = [];
    let cursor = 0;
    let dirty = false;
    let effects: (() => void)[] = [];
    let result: { state: string; retry: () => void };
    const states: string[] = [];
    const react = {
      useRef: (initial: unknown) => {
        const index = cursor++;
        return slots[index] ??= { current: initial };
      },
      useState: (initial: unknown) => {
        const index = cursor++;
        slots[index] ??= { value: initial };
        return [slots[index].value, (next: any) => {
          const value = typeof next === "function" ? next(slots[index].value) : next;
          if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true; }
        }];
      },
      useEffect: (effect: () => (() => void) | undefined, deps: unknown[]) => {
        const index = cursor++;
        const previous = slots[index];
        if (!previous || deps.some((dep, i) => !Object.is(dep, previous.deps[i]))) {
          effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; });
        }
      },
    };
    const exports: any = {};
    runInNewContext(source, { exports, window: win, document: doc, AbortController, Promise,
      require: (name: string) => {
        if (name === "react") return react;
        if (name === "next/navigation") return { useRouter: () => router };
        if (name === "./customer-session") return customerSession;
        if (name === "./mobile-api") return { MOBILE_SESSION_INVALID, MobileApiError, requestMobileApi };
        throw new Error(`Unexpected module: ${name}`);
      },
    });
    const render = () => {
      do {
        dirty = false; cursor = 0; effects = [];
        result = exports.useCustomerAccess(win.location.pathname);
        states.push(result.state);
        effects.forEach(effect => effect());
      } while (dirty);
    };
    const settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(resolve => setImmediate(resolve)); if (dirty) render(); } };
    render();
    return {
      get state() { return result.state; }, get calls() { return calls; }, states, redirects, values,
      login, settle, clear: () => { customerSession.clearCustomerSession(); render(); }, complete: (status = 200) => complete(Response.json({ code: "OK", data: { brand: null } }, { status })),
      fail: () => fail(), retry: () => { result.retry(); render(); },
      navigate: (url: string) => { win.location = new URL(url, win.location); render(); },
      visibility: (value: string) => { visibility = value; documentEvents.dispatchEvent(new Event("visibilitychange")); render(); },
      native: (isActive: boolean) => { native?.({ isActive }); render(); },
      noise: () => { for (const type of ["focus", "pageshow"]) events.dispatchEvent(new Event(type)); render(); },
      close: () => { slots.forEach(slot => slot?.cleanup?.()); globalThis.window = oldWindow; globalThis.fetch = oldFetch; },
    };
  }
  for (const identity of ["guest", "client", "expired"] as const) {
    const privacy = await scenario("/m/privacy", identity);
    try {
      await privacy.settle();
      assert.equal(privacy.state, "allowed");
      assert.equal(privacy.calls, 0, "Public direct entry never confirms login");
      assert.equal(privacy.redirects.length, 0);
      privacy.visibility("hidden"); privacy.visibility("visible");
      await privacy.settle();
      assert.equal(privacy.calls, 0, "Public resume never sends protected requests");
      assert.equal(privacy.state, "allowed");
      privacy.navigate(identity === "guest" ? "/m/login" : "/m");
      await privacy.settle();
      if (identity === "client") {
        assert.equal(privacy.calls, 1, "First protected entry after privacy confirms once");
        privacy.complete(); await privacy.settle();
        assert.equal(privacy.state, "allowed");
        privacy.navigate("/m/privacy"); privacy.navigate("/m/account");
        assert.equal(privacy.calls, 1, "Privacy round trip does not recheck an admitted session");
      }
    } finally { privacy.close(); }
  }
  console.log("✓ Public privacy entry/resume makes no requests; first protected entry confirms; admitted round trips stay mounted");
  let app = await scenario("/m");
  try {
    assert.equal(app.state, "checking", "Initial content stays hidden until server confirmation");
    assert.equal(app.calls, 1);
    app.complete(); await app.settle();
    assert.equal(app.state, "allowed");
    app.states.length = 0;
    for (const url of ["/m/messages", "/m/notifications", "/m/account", "/m"]) app.navigate(url);
    app.noise();
    assert.equal(app.calls, 1, "Routes/focus/pageshow must not send confirmation requests");
    assert.ok(app.states.every(state => state === "allowed"), "Routes must not unmount content");
    app.navigate("/m/messages");
    app.visibility("hidden"); app.native(false); app.visibility("visible"); app.native(true); app.noise();
    assert.equal(app.calls, 2, "Browser and native events confirm the same resume only once");
    assert.equal(app.state, "allowed", "Pending resume keeps the current page mounted");
    app.fail(); await app.settle();
    assert.ok(getOptionalSession());
    assert.equal(app.state, "allowed", "Offline resume keeps the current page mounted");
    app.native(true); app.visibility("visible");
    assert.equal(app.calls, 2, "Duplicate active events after completion do not confirm again");
    app.visibility("hidden"); app.native(false); app.native(true); app.visibility("visible");
    assert.equal(app.calls, 3, "A later resume starts one new confirmation");
    app.complete(401); await app.settle();
    assert.equal(getOptionalSession(), null);
    assert.match(app.redirects.at(-1)!, /reason=expired/);
    assert.ok(app.states.slice(0, -1).every(state => state === "allowed"));
    app.navigate(app.redirects.at(-1)!);
    assert.equal(app.state, "allowed", "Expired login message can render");
    console.log("✓ Route changes never recheck; resume checks once; pending/offline resumes preserve mounted content; 401 redirects");
  } finally { app.close(); }
  for (const path of ["/m", "/m/orders", "/m/account"]) {
    app = await scenario(path, "guest");
    try {
      await app.settle();
      assert.equal(app.calls, 0);
      assert.equal(new URL(app.redirects.at(-1)!, "http://localhost").searchParams.get("next"), path);
      app.navigate(app.redirects.at(-1)!); app.login(); app.navigate(path);
      assert.equal(app.state, "allowed");
      assert.equal(app.calls, 0, "Successful login does not cause an extra route confirmation");
    } finally { app.close(); }
  }
  for (const identity of ["staff", "expired"] as const) {
    app = await scenario("/m", identity);
    try {
      await app.settle();
      assert.equal(app.calls, 0);
      assert.match(app.redirects.at(-1)!, /\/m\/login/);
      if (identity === "staff") assert.equal(getOptionalSession()?.role, "staff");
      else { assert.equal(getOptionalSession(), null); assert.match(app.redirects.at(-1)!, /reason=expired/); }
    } finally { app.close(); }
  }
  app = await scenario("/m/login");
  try {
    app.navigate("/m");
    assert.equal(app.state, "checking", "Leaving login with an unconfirmed existing token cannot bypass the initial check");
    app.navigate("/m/login");
    app.complete(); await app.settle();
    assert.equal(app.redirects.at(-1), "/m");
  } finally { app.close(); }
  app = await scenario("/m");
  try {
    app.complete(503); await app.settle();
    assert.equal(app.state, "error"); assert.ok(getOptionalSession());
    app.retry(); assert.equal(app.state, "checking"); assert.equal(app.calls, 2);
    app.complete(); await app.settle(); assert.equal(app.state, "allowed");
  } finally { app.close(); }
  app = await scenario("/m/account");
  try {
    app.complete(); await app.settle();
    customerSession.clearCustomerSession("logout");
    await app.settle();
    assert.deepEqual(app.redirects, ["/m/login"], "explicit logout replaces the account page once, without a return target");
    assert.equal(app.state, "checking");
    app.navigate("/m/login");
    assert.equal(app.state, "allowed");
  } finally { app.close(); }
  app = await scenario("/m/account");
  try {
    app.clear();
    assert.equal(app.state, "checking", "Cleared identity cannot paint protected content");
    app.complete(); await app.settle();
    assert.notEqual(app.state, "allowed", "A late successful confirmation cannot restore signed-out access");
    app.navigate("/m/login");
    assert.equal(app.state, "allowed");
    app.navigate("/m/messages");
    assert.equal(app.state, "checking", "Back to an old protected page remains hidden");
    assert.match(app.redirects.at(-1)!, /\/m\/login/);
  } finally { app.close(); }
  console.log("✓ Sign-out during pending confirmation ignores late success; back to protected pages stays hidden");
  console.log("✓ Guest return paths, successful login, local expiry, staff isolation, logged-in login redirect and initial connection retry");
}

async function main() {
  const values = new Map<string, string>();
  const events = new EventTarget();
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  globalThis.window = {
    location: new URL("http://localhost/m/orders"),
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() { return values.size; },
    },
    dispatchEvent: events.dispatchEvent.bind(events),
  } as unknown as Window & typeof globalThis;
  let invalidations = 0;
  events.addEventListener(MOBILE_SESSION_INVALID, () => invalidations++);
  const session = (expires = Date.now() / 1000 + 3600) => ({
    userId: "test-client", companyId: "test-company", role: "client" as const,
    token: `test.${Buffer.from(JSON.stringify({ exp: expires })).toString("base64url")}.test`,
  });
  const fails = async (kind: MobileApiError["kind"], action = () => requestMobileApi("/client/brand")) => {
    await assert.rejects(action, error => error instanceof MobileApiError && error.kind === kind);
  };
  try {
    for (const input of [null, "https://example.com", "//example.com/m", "/mismatch", "/staff", "/m/../admin", "/m/%2e%2e/staff", "/m/\\example.com", "/m/login?next=/m/orders", "/m/log%69n", "/m/%2f../staff"]) {
      assert.equal(safeMobileNext(input), "/m");
    }
    assert.equal(safeMobileNext("/m/orders?q=DEMO-1#details"), "/m/orders?q=DEMO-1#details");
    assert.equal(isCustomerSessionExpired(session(1)), true);
    assert.equal(isCustomerSessionExpired(session()), false);
    console.log("✓ Mobile return paths and local expiration");

    let calls = 0;
    globalThis.fetch = async (_url, init) => {
      calls++;
      assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${getOptionalSession()?.token}`);
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.redirect, "error");
      return Response.json({ code: "OK", data: { brand: null } });
    };
    clearAuthSession();
    await fails("guest");
    setAuthSession({ ...session(), role: "staff" });
    await fails("guest");
    assert.equal(getOptionalSession()?.role, "staff");
    assert.equal(calls, 0);
    setAuthSession(session(1));
    values.set("xt_orders_test", "private");
    values.set("xt_chat_ding_test", "private");
    await fails("invalid");
    assert.equal(calls, 0);
    assert.equal(getOptionalSession(), null);
    assert.equal(values.has("xt_orders_test"), false);
    assert.equal(values.has("xt_chat_ding_test"), false);
    assert.equal(invalidations, 1);
    setAuthSession(session());
    assert.deepEqual(await requestMobileApi("/client/brand"), { brand: null });
    console.log("✓ Guests/staff never send requests; expiration clears private caches; valid requests authenticate");

    const beforePassword = calls;
    await requestMobileApi("/auth/change-password", { method: "POST", body: JSON.stringify({ oldPassword: "test-current", newPassword: "test-next" }) });
    assert.equal(calls, beforePassword + 1);
    for (const path of ["/auth/change-password", "/auth/logout", "/client/../auth/logout", "/auth/change-password?other=1"]) {
      await fails("response", () => requestMobileApi(path as "/auth/change-password"));
    }
    assert.equal(calls, beforePassword + 1, "Only the exact password-change POST may leave the client API namespace");
    console.log("✓ Password change uses authenticated mobile requests; other auth paths and GET remain blocked");

    for (const status of [500, 502, 503, 403]) {
      globalThis.fetch = async () => Response.json({ message: "Backend detail must stay private" }, { status });
      await fails("response");
      assert.ok(getOptionalSession());
    }
    globalThis.fetch = async () => { throw new TypeError("Network unavailable"); };
    await fails("connection");
    assert.ok(getOptionalSession());
    globalThis.fetch = async () => Response.json({ code: "OK" });
    await fails("response");
    assert.ok(getOptionalSession());
    let unread = 0;
    const refused = () => new Response(new ReadableStream({ cancel() { unread++; } }), { status: 401 });
    globalThis.fetch = async () => refused();
    await fails("invalid");
    assert.equal(unread, 1, "401 must not leave a pending body behind");
    assert.equal(getOptionalSession(), null);
    assert.equal(invalidations, 2);
    console.log("✓ 401 invalidates; connection/server/permission/response errors retain login");

    setAuthSession(session());
    let finish!: (response: Response) => void;
    globalThis.fetch = () => new Promise<Response>(resolve => { finish = resolve; });
    const pending = requestMobileApi("/client/brand");
    setAuthSession({ ...session(), role: "admin" });
    finish(refused());
    await fails("changed", () => pending);
    assert.equal(unread, 2, "Discard the old account's unread response without affecting the new session");
    assert.equal(getOptionalSession()?.role, "admin");
    assert.equal(invalidations, 2);
    console.log("✓ A delayed old response cannot log out a newly selected website account");
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
}

void main().then(testAccessLifecycle).then(() => checkAuthCompatibility(testLoginOutcomes))
  .catch(error => { console.error(error); process.exitCode = 1; });

// Exercise the real login handler without a backend or stored credentials.
async function testLoginOutcomes() {
  const source = ts.transpileModule(readFileSync("apps/web/src/app/m/login/page.tsx", "utf8") +
    "\nexport { MobileLogin };", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  for (const outcome of [
    "success", "leave", "privacy", "switch", "logout", "other-tab", "after-save",
    "storage-blocked", "storage-read", "storage-full", "invalid", "rate-limit", "network",
    "staff", "agent", "revoke-offline", "revoke-server",
  ] as const) {
    let error: unknown = null;
    let saved: unknown = null;
    let cleared = false;
    let destination = "";
    const calls: string[] = [];
    const storage = new Map<string, string>();
    let failRead = false;
    const win = Object.assign(new EventTarget(), { location: { pathname: "/m/login", search: "" },
      localStorage: {
        getItem: (key: string) => {
          if (failRead) { failRead = false; throw new Error("Storage unavailable"); }
          return storage.get(key) ?? null;
        },
        setItem: (key: string, value: string) => {
          if (outcome === "storage-blocked") throw new Error("Storage unavailable");
          storage.set(key, value);
        },
        removeItem: (key: string) => storage.delete(key),
      },
    });
    let transition = () => {};
    let unmount = () => {};
    let loginSignal: AbortSignal | null = null;
    let finish!: () => void;
    const delayed = ["leave", "privacy", "switch", "logout", "other-tab"].includes(outcome);
    const bodyReady = new Promise<void>(resolve => { finish = resolve; });
    let cancelled = 0;
    const unread = (status: number) => new Response(new ReadableStream({ cancel() { cancelled++; } }), { status });
    const exports: any = {};
    let stateIndex = 0;
    const jsx = (type: unknown, props: any) => ({ type, props });
    const user = { id: "customer-code", companyId: "test", role: outcome === "staff" ? "staff" : "client",
      get name(): never { throw new Error("Login must not read the internal customer name"); } };
    runInNewContext(source, {
      exports, AbortSignal, AbortController, SyntaxError, crypto,
      window: win, URLSearchParams,
      fetch: async (url: string, init: RequestInit) => {
        assert.equal(init.method, "POST");
        assert.equal(init.signal?.aborted, false);
        if (url === "/auth/logout") assert.equal(new Headers(init.headers).get("Authorization"), "Bearer test-only");
        calls.push(url);
        if (url === "/auth/logout") {
          if (outcome === "revoke-offline") throw new TypeError("Offline");
          return unread(outcome === "revoke-server" ? 503 : 200);
        }
        loginSignal = init.signal!;
        assert.ok(cleared, "Clear the previous identity before attempting login");
        if (outcome === "network") throw new TypeError("Offline");
        if (outcome === "rate-limit" || outcome === "invalid") return unread(outcome === "invalid" ? 401 : 429);
        return { ok: true, status: 200, json: async () => {
          if (delayed) await bodyReady; // Deliberately ignore abort, as a late transport callback might.
          if (outcome === "storage-read") failRead = true;
          return { data: { token: "test-only", user,
            brand: ["agent", "revoke-offline", "revoke-server"].includes(outcome) ? {} : null } };
        } };
      },
      require: (name: string) => {
        if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
        if (name === "react") return {
          useLayoutEffect: (effect: () => () => void) => { unmount = effect(); },
          useState: (initial: unknown) => {
            const index = stateIndex++;
            return [index === 0 ? "customer-code" : index === 1 ? "test-password" : initial,
              (value: unknown) => { if (index === 4) error = value; }];
          },
          useRef: (current: unknown) => ({ current }),
        };
        if (name === "next/navigation") return {
          useRouter: () => ({ replace: (url: string) => { destination = url; } }),
          useSearchParams: () => new URLSearchParams(),
        };
        if (name === "../language-provider") return { useLanguage: () => ({ t: (key: string) => key }) };
        if (name === "../../../modules/shared/request-deadline") return requestDeadline;
        if (name === "../../../auth/auth-session") return { getOptionalSession: () => saved, AUTH_SESSION_STORAGE_KEY: "auth_session_v1" };
        if (name === "../customer-session") return {
          MOBILE_CUSTOMER_CHANGED: customerSession.MOBILE_CUSTOMER_CHANGED,
          clearCustomerSession: () => { cleared = true; win.dispatchEvent(new Event(customerSession.MOBILE_CUSTOMER_CHANGED)); }, safeMobileNext,
          saveCustomerSession: (session: unknown) => {
            if (outcome !== "storage-full") saved = session;
            win.dispatchEvent(new Event(customerSession.MOBILE_CUSTOMER_CHANGED));
          },
        };
        if (name === "lucide-react") return {};
        // Round 79: the login page draws the shared language switch itself (the shell's language bar is gone).
        if (name === "../mobile-shell") return { LanguageSwitch: () => null, navigateWithTransition(kind: string, navigate: () => void) {
          if (kind === "forward" && outcome === "privacy") return; // Even before the page actually changes.
          assert.equal(kind, "tab");
          if (outcome === "after-save") transition = navigate;
          else navigate();
        } };
        if (name.endsWith(".css")) return { default: {} };
        throw new Error(`Unexpected module: ${name}`);
      },
    });
    const tree = exports.MobileLogin();
    const form = tree.props.children.find((child: any) => child?.type === "form");
    const pending = form.props.onSubmit({ preventDefault() {} });
    if (delayed) {
      await new Promise(resolve => setImmediate(resolve));
      if (outcome === "leave") unmount();
      if (outcome === "privacy") {
        const link = tree.props.children.find((child: any) => child?.props?.children?.props?.href === "/m/privacy");
        link.props.children.props.onClick({ button: 0, preventDefault() {} });
      }
      if (outcome === "switch") {
        saved = { token: "new-session", role: "staff" };
        win.dispatchEvent(Object.assign(new Event("storage"), { key: "auth_session_v1" }));
      }
      if (outcome === "logout") win.dispatchEvent(new CustomEvent(customerSession.MOBILE_CUSTOMER_CHANGED, { detail: "logout" }));
      if (outcome === "other-tab") storage.set("double-h.login-attempt", "newer");
      const before = saved;
      finish();
      await pending;
      assert.equal(saved, before, outcome + ": stale login must not replace another identity or undo logout");
      assert.equal(destination, "", outcome);
      assert.equal(error, null, outcome);
      if (outcome === "other-tab") assert.equal(storage.get("double-h.login-attempt"), "newer");
      else assert.ok((loginSignal as AbortSignal | null)?.aborted, outcome);
      if (outcome !== "leave") unmount();
      continue;
    }
    await pending;
    if (outcome.startsWith("storage-")) {
      await new Promise(resolve => setImmediate(resolve)); // Background revocation if the server issued a token.
      unmount();
      assert.equal(error, "loginStorage", outcome);
      assert.equal(saved, null);
      assert.equal(destination, "");
      assert.equal(storage.size, 0);
      assert.deepEqual(calls, outcome === "storage-blocked" ? [] : ["/auth/login", "/auth/logout"]);
      assert.equal(cancelled, outcome === "storage-blocked" ? 0 : 1);
      continue;
    }
    if (outcome === "after-save") {
      assert.ok(saved);
      win.dispatchEvent(new Event("popstate"));
      transition();
      assert.equal(destination, "", "The user went back before the delayed transition");
      unmount();
      continue;
    }
    unmount();
    assert.equal(storage.size, 0, "No attempt marker after completion");
    assert.equal(cancelled, ["invalid", "rate-limit", "staff", "agent", "revoke-server"].includes(outcome) ? 1 : 0, outcome);
    const expected = { success: null, invalid: "loginInvalid", "rate-limit": "loginTooMany", network: "loginNetwork", staff: "loginInvalid",
      agent: "loginAgentEntry", "revoke-offline": "loginServer", "revoke-server": "loginServer" };
    assert.ok(outcome in expected);
    assert.equal(error, expected[outcome as keyof typeof expected], outcome);
    assert.equal(destination, outcome === "success" ? "/m" : "");
    assert.deepEqual(saved ? JSON.parse(JSON.stringify(saved)) : null, outcome === "success" ?
      { userId: "customer-code", companyId: "test", role: "client", token: "test-only" } : null);
    assert.deepEqual(calls, ["staff", "agent", "revoke-offline", "revoke-server"].includes(outcome) ?
      ["/auth/login", "/auth/logout"] : ["/auth/login"]);
  }
  console.log("✓ Login ignores internal names; login outcomes remain unchanged; rejected-token revocation errors stay isolated");
  console.log("✓ Unmount, privacy, account change and logout invalidate delayed login responses; unused response bodies released");
}
