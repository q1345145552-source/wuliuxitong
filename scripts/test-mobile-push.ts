/**
 * Double H App 页面这一头的手机推送（第 56 轮）：apps/web/src/app/m/push.ts、push-ui.tsx、customer-logout.ts。
 * 不连后台、不开浏览器：往假的 window 上放假的 Capacitor（DhPush、PushNotifications），时间和定时器都是假的。
 * 推送地址用的是一眼假的字符串。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import messages from "../apps/web/src/app/m/messages.json";
import { safeMobileNext } from "../apps/web/src/app/m/customer-session";
import * as requestDeadline from "../apps/web/src/modules/shared/request-deadline";
import * as apiMessage from "../apps/api/src/modules/push-devices/message";
import * as shared from "../packages/shared-types/push-path";

const root = "apps/web/src/app/m/";
const compile = (file: string) => ts.transpileModule(readFileSync(root + file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;
const pushCode = compile("push.ts");
const CHAT_UNREAD_CHANGED = "double-h:chat-unread-changed";
const TOKEN = "fake-push-token-AAAA1111", TOKEN_2 = "fake-push-token-BBBB2222";
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(done => setImmediate(done)); };

type Shell = "browser" | "old" | "new";
type Options = { shell?: Shell; available?: unknown; receive?: string; storage?: Map<string, string>; clock?: { now: number }; storageBlocked?: boolean };

function world(options: Options = {}) {
  const shell = options.shell ?? "new";
  const clock = options.clock ?? { now: 1_800_000_000_000 };
  const storage = options.storage ?? new Map<string, string>();
  const events = new EventTarget();
  const seen: string[] = [];
  const timers = new Map<number, { at: number; run: () => void }>();
  let timerId = 0;
  const plugin = { receive: options.receive ?? "prompt", checks: 0, asks: 0, registers: 0, availability: 0, answer: undefined as ((value: { receive: string }) => void) | undefined, hangAsk: false, autoToken: TOKEN as string | null };
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const emit = (event: string, payload: unknown) => (listeners.get(event) ?? []).forEach(callback => callback(payload));
  let foreground: ((active: boolean) => void) | undefined;
  let session: { token: string; userId: string; companyId: string; role: "client" } | null = { token: "session-one", userId: "one", companyId: "co", role: "client" };
  const api = { calls: [] as Array<{ path: string; body: Record<string, unknown> | null; signal?: AbortSignal }>, fail: false, hang: false, preferences: { shipmentStatus: true, chatReply: true, newArrivals: true } };
  const pushPlugins = {
    DhPush: { isAvailable: async () => { plugin.availability++; return options.available ?? { available: true, platform: "ios" }; } },
    PushNotifications: {
      checkPermissions: async () => { plugin.checks++; return { receive: plugin.receive }; },
      requestPermissions: () => { plugin.asks++; return new Promise<{ receive: string }>(done => { plugin.answer = value => { plugin.receive = value.receive; done(value); }; }); },
      register: async () => { plugin.registers++; if (plugin.autoToken) { const value = plugin.autoToken; queueMicrotask(() => emit("registration", { value })); } },
      addListener: async (event: string, callback: (payload: unknown) => void) => { listeners.set(event, [...(listeners.get(event) ?? []), callback]); return { remove: async () => undefined }; },
    },
  };
  const window = {
    navigator: { userAgent: shell === "old" ? "Mozilla/5.0 DoubleHApp/1.0" : "Mozilla/5.0 (Linux) DoubleHApp/1.1" },
    localStorage: {
      getItem: (key: string) => { if (options.storageBlocked) throw new Error("denied"); return storage.get(key) ?? null; },
      setItem: (key: string, value: string) => { if (options.storageBlocked) throw new Error("denied"); storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    },
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: (event: Event) => { seen.push(event.type + ((event as CustomEvent).detail ? `:${(event as CustomEvent).detail}` : "")); return events.dispatchEvent(event); },
    ...(shell === "browser" ? {} : { Capacitor: { isNativePlatform: () => true, Plugins: { App: {}, ...(shell === "new" ? pushPlugins : {}) } } }),
  };
  const exports: Record<string, any> = {};
  runInNewContext(pushCode, {
    exports, window, AbortController, Event, CustomEvent, JSON, Promise,
    Date: { now: () => clock.now },
    setTimeout: (run: () => void, ms = 0) => { timers.set(++timerId, { at: clock.now + ms, run }); return timerId; },
    clearTimeout: (id: number) => { timers.delete(id); },
    require(name: string) {
      if (name.endsWith("packages/shared-types/push-path")) return shared;
      if (name === "./chat") return { CHAT_UNREAD_CHANGED, watchChatForeground: (callback: (active: boolean) => void) => { foreground = callback; callback(true); return () => undefined; } };
      if (name === "./customer-session") return { readCustomerSession: () => session, safeMobileNext };
      if (name === "./mobile-api") return { requestMobileApi: async (path: string, init: RequestInit = {}) => {
        const call = { path, body: typeof init.body === "string" ? JSON.parse(init.body) : null, signal: init.signal ?? undefined };
        api.calls.push(call);
        if (api.hang) await new Promise((_, reject) => call.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
        if (api.fail) throw new Error("offline");
        if (path === "/client/push/preferences/update") Object.assign(api.preferences, call.body);
        return path.startsWith("/client/push/preferences") ? { ...api.preferences } : { ok: true };
      } };
      return assert.fail(name);
    },
  });
  /** Move the fake clock forward, running due timers in order. */
  async function advance(ms: number) {
    const end = clock.now + ms;
    await flush();
    for (;;) {
      const next = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      clock.now = Math.max(clock.now, next[1].at);
      next[1].run();
      await flush();
    }
    clock.now = end;
    await flush();
  }
  const registrations = () => api.calls.filter(call => call.path === "/client/push/devices/register");
  return {
    push: exports, plugin, api, storage, clock, seen, emit, advance, registrations,
    setSession: (value: typeof session) => { session = value; },
    background: () => foreground?.(false), resume: () => foreground?.(true),
    pluginCalls: () => plugin.checks + plugin.asks + plugin.registers + plugin.availability,
    storageText: () => [...storage.entries()].flat().join("\n"),
  };
}

async function main() {
  // The page and the backend validate the opened page address with the very same function.
  assert.equal(apiMessage.safePushPath, shared.safePushPath);
  assert.equal(apiMessage.PUSH_PATH_MAX, shared.PUSH_PATH_MAX);

  // 1 + 11. Browser, 1.0 shell, Android without Google configuration: nothing shown, no plugin use beyond the availability question, no request.
  for (const [name, options] of [["browser", { shell: "browser" }], ["old shell", { shell: "old" }], ["no google config", { available: { available: false, platform: "android", reason: "no-google-config" }, receive: "granted" }]] as Array<[string, Options]>) {
    const app = world(options);
    app.push.startPush(); app.push.setPushContext(true, "th");
    await app.advance(60000);
    app.background(); app.resume(); app.push.setPushContext(true, "en"); app.push.enablePush(); app.push.dismissPushCard();
    await app.advance(60000);
    await app.push.releasePushDevice();
    assert.deepEqual({ ...app.push.getPushSnapshot() }, { status: "off", asking: false, card: false }, name);
    assert.equal(app.api.calls.length, 0, `${name}: no push request`);
    assert.equal(app.plugin.checks + app.plugin.asks + app.plugin.registers, 0, `${name}: no push plugin call`);
    if (options.shell) assert.equal(app.plugin.availability, 0, name);
  }

  // 2. Never asked: card shown; "Not now" hides it on this phone for seven days.
  {
    const storage = new Map<string, string>(), clock = { now: 1_800_000_000_000 };
    let app = world({ storage, clock });
    app.push.startPush(); app.push.setPushContext(true, "th"); await app.advance(1000);
    assert.deepEqual({ ...app.push.getPushSnapshot() }, { status: "prompt", asking: false, card: true });
    assert.equal(app.api.calls.length, 0);
    assert.equal(app.plugin.asks + app.plugin.registers, 0, "The system question is never opened without a tap");
    let notified = 0; app.push.subscribePush(() => notified++);
    app.push.dismissPushCard();
    assert.equal(app.push.getPushSnapshot().card, false); assert.equal(notified, 1);
    assert.equal(app.push.getPushSnapshot().status, "prompt", "The account page still offers the button");
    for (const days of [0, 6.99]) {
      clock.now = 1_800_000_000_000 + days * 86400000;
      app = world({ storage, clock }); app.push.startPush(); await app.advance(1000);
      assert.equal(app.push.getPushSnapshot().card, false, `Reload after ${days} days`);
    }
    clock.now = 1_800_000_000_000 + 7 * 86400000 + 5000;
    app = world({ storage, clock }); app.push.startPush(); await app.advance(1000);
    assert.equal(app.push.getPushSnapshot().card, true, "Shown again after seven days");
    // Storage refused: the card still goes away for this visit.
    app = world({ storageBlocked: true }); app.push.startPush(); await app.advance(1000);
    assert.equal(app.push.getPushSnapshot().card, true);
    app.push.dismissPushCard(); assert.equal(app.push.getPushSnapshot().card, false);
  }

  // 3 + 13. "Turn on": five taps ask once; allowed → one registration with platform, token, language, version.
  {
    const app = world({ available: { available: true, platform: "android" } });
    app.push.startPush(); app.push.setPushContext(true, "en"); await app.advance(1000);
    for (let i = 0; i < 5; i++) app.push.enablePush();
    await flush();
    assert.equal(app.plugin.asks, 1);
    assert.equal(app.push.getPushSnapshot().asking, true);
    assert.equal(app.plugin.registers, 0); assert.equal(app.api.calls.length, 0);
    app.plugin.answer!({ receive: "granted" });
    await app.advance(3000);
    assert.deepEqual({ ...app.push.getPushSnapshot() }, { status: "granted", asking: false, card: false });
    assert.equal(app.plugin.registers, 1);
    assert.deepEqual(app.api.calls.map(call => [call.path, call.body]), [["/client/push/devices/register", { platform: "android", token: TOKEN, locale: "en", appVersion: "1.1" }]]);
    assert.ok(!app.storageText().includes(TOKEN), "The push token is never written to local storage");
  }
  // Refused: no registration, card gone now and after a reload, also when the system still reports "prompt" (dialog dismissed).
  for (const after of ["denied", "prompt"]) {
    const storage = new Map<string, string>();
    let app = world({ storage });
    app.push.startPush(); app.push.setPushContext(true, "th"); await app.advance(1000);
    app.push.enablePush(); await flush();
    app.plugin.answer!({ receive: "denied" }); app.plugin.receive = after;
    await app.advance(30000);
    assert.equal(app.push.getPushSnapshot().card, false); assert.equal(app.push.getPushSnapshot().asking, false);
    assert.equal(app.api.calls.length, 0); assert.equal(app.plugin.registers, 0);
    app = world({ storage, receive: after }); app.push.startPush(); app.push.setPushContext(true, "th"); await app.advance(30000);
    assert.equal(app.push.getPushSnapshot().card, false, `Reload after refusal (${after})`);
    assert.equal(app.push.getPushSnapshot().status, after);
    assert.equal(app.plugin.asks, 0);
  }
  // Android "asked once and refused" counts as refused: no card, no button.
  {
    const app = world({ receive: "prompt-with-rationale" }); app.push.startPush(); await app.advance(1000);
    assert.deepEqual({ ...app.push.getPushSnapshot() }, { status: "denied", asking: false, card: false });
  }
  // The system question never answers (customer left): nothing blocks; coming back shows the real state.
  {
    const app = world();
    app.push.startPush(); app.push.setPushContext(true, "th"); await app.advance(1000);
    app.push.enablePush(); await app.advance(120000);
    assert.equal(app.push.getPushSnapshot().asking, true);
    app.push.dismissPushCard(); assert.equal(app.push.getPushSnapshot().card, false, "Not now still works while waiting");
    app.background(); app.resume(); await app.advance(1000);
    assert.deepEqual({ ...app.push.getPushSnapshot() }, { status: "prompt", asking: false, card: false });
    app.plugin.receive = "granted"; app.background(); app.resume(); await app.advance(3000);
    assert.equal(app.push.getPushSnapshot().status, "granted");
    assert.equal(app.registrations().length, 1, "Allowed in system settings: registered on return");
  }

  // 4. Already allowed: open, each return to the foreground, language change, changed token. No flooding.
  {
    const app = world({ receive: "granted" });
    app.push.startPush(); app.push.setPushContext(false, "th");
    await app.advance(5000);
    assert.equal(app.api.calls.length, 0, "Nothing is registered before the customer is admitted");
    app.push.setPushContext(true, "th"); app.push.setPushContext(true, "th");
    await app.advance(3000);
    assert.equal(app.plugin.asks, 0);
    assert.equal(app.registrations().length, 1, "Open: once");
    assert.deepEqual(app.registrations()[0].body, { platform: "ios", token: TOKEN, locale: "th", appVersion: "1.1" });
    // Leaving and re-entering protected pages (privacy, tabs) is not a trigger.
    app.push.setPushContext(false, "th"); app.push.setPushContext(true, "th"); await app.advance(20000);
    assert.equal(app.registrations().length, 1);
    app.background(); app.resume(); app.resume(); await app.advance(20000);
    assert.equal(app.registrations().length, 2, "Back to the foreground: once more");
    // Ten quick switches right after a registration: one more request at most, sent when the gap ends.
    for (let i = 0; i < 10; i++) { app.background(); app.resume(); await app.advance(100); }
    assert.equal(app.registrations().length, 2);
    await app.advance(20000);
    assert.equal(app.registrations().length, 3);
    app.push.setPushContext(true, "en"); await app.advance(1000);
    assert.equal(app.registrations().length, 4, "Language change registers at once");
    assert.equal(app.registrations()[3].body!.locale, "en");
    // Rapid language flips settle on the last one.
    app.push.setPushContext(true, "th"); app.push.setPushContext(true, "en"); app.push.setPushContext(true, "th"); await app.advance(20000);
    assert.equal(app.registrations().length, 5); assert.equal(app.registrations()[4].body!.locale, "th");
    app.emit("registration", { value: TOKEN }); await app.advance(20000);
    assert.equal(app.registrations().length, 5, "The same token again is not a trigger");
    app.emit("registration", { value: TOKEN_2 }); await app.advance(1000);
    assert.equal(app.registrations().length, 6); assert.equal(app.registrations()[5].body!.token, TOKEN_2);
    for (const bad of [{ value: "" }, { value: 5 }, null, {}]) app.emit("registration", bad);
    await app.advance(20000); assert.equal(app.registrations().length, 6);
    assert.equal(app.plugin.registers, 1, "The native registration is asked once per visit");
    // Another account signs in on this phone: the push follows the new account.
    app.push.setPushContext(false, "th"); app.setSession({ token: "session-two", userId: "two", companyId: "co", role: "client" });
    app.push.setPushContext(true, "th"); await app.advance(1000);
    assert.equal(app.registrations().length, 7);
    // A failed registration is retried a little later, a bounded number of times.
    app.api.fail = true; app.background(); app.resume(); await app.advance(120000);
    assert.equal(app.registrations().length, 10);
    app.api.fail = false; app.background(); app.resume(); await app.advance(20000);
    assert.equal(app.registrations().length, 11);
    assert.ok(!app.storageText().includes("fake-push-token"));
  }

  // 5. Sign-out: unregister this phone; a failing or silent backend never holds it for more than three seconds.
  for (const mode of ["ok", "fail", "hang", "no-token-yet"] as const) {
    const app = world({ receive: "granted" });
    if (mode === "no-token-yet") app.plugin.autoToken = null;
    app.push.startPush(); app.push.setPushContext(true, "th"); await app.advance(3000);
    app.api.calls.length = 0; app.api.fail = mode === "fail"; app.api.hang = mode === "hang";
    let finished = false; const started = app.clock.now;
    if (mode === "no-token-yet") app.plugin.autoToken = TOKEN_2;
    void app.push.releasePushDevice().then(() => { finished = true; });
    await app.advance(mode === "hang" ? 2900 : 100);
    assert.equal(finished, mode !== "hang", mode);
    await app.advance(200);
    assert.equal(finished, true, `${mode}: finished within the budget`);
    assert.ok(app.clock.now - started <= 3100);
    assert.deepEqual(app.api.calls.map(call => [call.path, call.body]), [["/client/push/devices/unregister", { token: mode === "no-token-yet" ? TOKEN_2 : TOKEN }]], mode);
    // Until another account signs in, nothing registers this phone again.
    app.api.fail = false; app.api.hang = false;
    app.background(); app.resume(); app.push.setPushContext(true, "en"); await app.advance(60000);
    assert.equal(app.registrations().length, 0, `${mode}: no registration after sign-out`);
  }
  {
    // Never allowed: sign-out sends nothing and does not wake the native registration.
    const app = world({ receive: "prompt" }); app.push.startPush(); app.push.setPushContext(true, "th"); await app.advance(1000);
    await app.push.releasePushDevice();
    assert.equal(app.api.calls.length, 0); assert.equal(app.plugin.registers, 0);
  }
  {
    // The real sign-out: push first, then /auth/logout, then the local identity is cleared.
    const order: string[] = []; let session: { token: string } | null = { token: "session-one" };
    const logout: Record<string, any> = {};
    runInNewContext(compile("customer-logout.ts"), {
      exports: logout, Promise, AbortSignal,
      window: { sessionStorage: { removeItem: () => undefined } },
      fetch: async (url: string) => { order.push(url); throw new TypeError("offline"); },
      require: (name: string) => name === "./push" ? { releasePushDevice: async () => { order.push("push"); assert.ok(session); } }
        : name === "../../modules/shared/request-deadline" ? requestDeadline
        : name === "./customer-session" ? { readCustomerSession: () => session, clearCustomerSession: () => { order.push("clear"); session = null; } } : assert.fail(name),
    });
    await logout.logoutCustomer();
    assert.deepEqual(order, ["push", "/auth/logout", "clear"]);
  }

  // 6 + 7. Opened push: only our own /m pages; kept in memory until the layout takes it (after sign-in if needed).
  {
    const app = world({ receive: "granted" });
    app.push.startPush(); app.push.setPushContext(true, "th"); await app.advance(3000);
    const open = (data: unknown) => app.emit("pushNotificationActionPerformed", { actionId: "tap", notification: { data } });
    for (const path of ["/m/orders/DHQAC10061", "/m/messages", "/m/notifications", "/m", "/m/orders?q=10061"]) {
      app.seen.length = 0;
      open({ category: "shipmentStatus", path });
      assert.ok(app.seen.includes("double-h:push-opened"), path);
      assert.equal(app.push.takePushOpened(), path);
      assert.equal(app.push.takePushOpened(), null, "Taken once");
    }
    for (const path of ["https://evil.example/m", "//evil.example/m", "/admin", "/client", "/mx", "", undefined, null, 7, "/m/../admin", "/m/login", "/m/login?next=/m", "/m/orders/%2e%2e/x", "/m\\orders", "javascript:alert(1)", "/m/orders/x#y", "/m?next=//evil.example", " /m"]) {
      app.seen.length = 0;
      open({ category: "shipmentStatus", path });
      assert.ok(!app.seen.includes("double-h:push-opened"), String(path));
      assert.equal(app.push.takePushOpened(), null, String(path));
    }
    for (const payload of [null, {}, { notification: null }, { notification: { data: "x" } }]) app.emit("pushNotificationActionPerformed", payload);
    assert.equal(app.push.takePushOpened(), null);
    open({ path: "/m/messages" }); await app.advance(11 * 60000);
    assert.equal(app.push.takePushOpened(), null, "An old tap is not replayed long after");

    // 8. Push received in the foreground: the notification list or the message badge refreshes at once.
    app.seen.length = 0; app.emit("pushNotificationReceived", { title: "x", body: "y", data: { category: "shipmentStatus", path: "/m/notifications" } });
    assert.deepEqual(app.seen, ["double-h:push-received:shipmentStatus"]);
    app.seen.length = 0; app.emit("pushNotificationReceived", { data: { category: "chatReply", path: "/m/messages" } });
    assert.deepEqual(app.seen, ["double-h:push-received:chatReply", CHAT_UNREAD_CHANGED]);
    app.seen.length = 0; app.emit("pushNotificationReceived", null);
    assert.deepEqual(app.seen, ["double-h:push-received:other", CHAT_UNREAD_CHANGED]);
    assert.equal(app.push.takePushOpened(), null, "Receiving is not opening");
  }
  // A tap that started the app before sign-in survives until the customer is admitted.
  {
    const app = world({ receive: "granted" }); app.setSession(null);
    app.push.startPush(); app.push.setPushContext(false, "th");
    app.emit("pushNotificationActionPerformed", { notification: { data: { category: "chatReply", path: "/m/messages" } } });
    await app.advance(60000);
    assert.equal(app.api.calls.length, 0);
    app.setSession({ token: "session-one", userId: "one", companyId: "co", role: "client" }); app.push.setPushContext(true, "th");
    assert.equal(app.push.takePushOpened(), "/m/messages");
  }

  // 9. Preferences: only the changed switch is sent; malformed answers are errors.
  {
    const app = world({ receive: "granted" });
    // Round 77 adds the third switch (new arrivals): the page now reads all three.
    assert.deepEqual({ ...await app.push.fetchPushPreferences() }, { shipmentStatus: true, chatReply: true, newArrivals: true });
    assert.deepEqual({ ...await app.push.savePushPreference("chatReply", false) }, { shipmentStatus: true, chatReply: false, newArrivals: true });
    assert.deepEqual(app.api.calls[1], { path: "/client/push/preferences/update", body: { chatReply: false }, signal: undefined });
    (app.api.preferences as Record<string, unknown>).chatReply = "no";
    await assert.rejects(app.push.fetchPushPreferences());
  }

  // Card and account block, rendered from the real components in both languages.
  const webRequire = createRequire(resolve("apps/web/package.json"));
  const { renderToStaticMarkup } = webRequire("react-dom/server");
  const react = webRequire("react");
  const uiCode = compile("push-ui.tsx");
  for (const language of ["th", "en"] as const) {
    const render = (name: "PushPromptCard" | "PushSettings", snapshot: { status: string; asking: boolean; card: boolean }) => {
      const ui: Record<string, any> = {};
      runInNewContext(uiCode, { exports: ui, require: (id: string) => {
        if (id === "./language-provider") return { useLanguage: () => ({ language, t: (key: keyof typeof messages.th) => messages[language][key] }) };
        if (id === "./push") return { subscribePush: () => () => undefined, getPushSnapshot: () => snapshot, getServerPushSnapshot: () => snapshot, enablePush() {}, dismissPushCard() {}, fetchPushPreferences: async () => ({}), savePushPreference: async () => ({}) };
        if (id.endsWith(".module.css")) return { default: new Proxy({}, { get: (_, key) => String(key) }) };
        return webRequire(id);
      } });
      return renderToStaticMarkup(react.createElement(ui[name])) as string;
    };
    const text = messages[language];
    for (const status of ["off", "granted", "denied"]) assert.equal(render("PushPromptCard", { status, asking: false, card: false }), "");
    const card = render("PushPromptCard", { status: "prompt", asking: false, card: true });
    for (const key of ["pushPromptTitle", "pushPromptBody", "pushTurnOn", "pushNotNow"] as const) assert.ok(card.includes(`>${text[key]}<`), key);
    assert.equal((card.match(/<button/g) ?? []).length, 2);
    assert.match(render("PushPromptCard", { status: "prompt", asking: true, card: true }), /<button type="button" disabled="">/);
    assert.equal(render("PushSettings", { status: "off", asking: false, card: false }), "");
    const denied = render("PushSettings", { status: "denied", asking: false, card: false });
    assert.ok(denied.includes(text.pushSettingsTitle) && denied.includes(text.pushDeniedHint));
    assert.ok(!denied.includes("<button") && !denied.includes("<input"), "Refused in system settings: explanation only");
    const prompt = render("PushSettings", { status: "prompt", asking: false, card: false });
    assert.ok(prompt.includes(text.pushPromptBody) && prompt.includes(`>${text.pushTurnOn}</button>`) && !prompt.includes("<input"));
    assert.ok(render("PushSettings", { status: "granted", asking: false, card: false }).includes(text.pushSettingsLoading));
    assert.doesNotMatch(card + denied + prompt, /[一-鿿]/);
  }
  // Exact wording from the task.
  const expected = {
    th: { pushPromptTitle: "เปิดการแจ้งเตือน", pushPromptBody: "รับการแจ้งเตือนเมื่อพัสดุมีความคืบหน้าหรือฝ่ายบริการลูกค้าตอบกลับ", pushTurnOn: "เปิด", pushNotNow: "ไว้ทีหลัง", pushSettingsTitle: "การแจ้งเตือน", pushShipmentStatus: "สถานะพัสดุ", pushChatReply: "ข้อความจากฝ่ายบริการลูกค้า", pushDeniedHint: "การแจ้งเตือนถูกปิดอยู่ในการตั้งค่าของเครื่อง" },
    en: { pushPromptTitle: "Turn on notifications", pushPromptBody: "Get notified when your shipment moves or customer service replies.", pushTurnOn: "Turn on", pushNotNow: "Not now", pushSettingsTitle: "Notifications", pushShipmentStatus: "Shipment status", pushChatReply: "Customer service replies", pushDeniedHint: "Notifications are turned off in your phone settings." },
  };
  for (const language of ["th", "en"] as const) for (const [key, value] of Object.entries(expected[language])) assert.equal((messages[language] as Record<string, string>)[key], value, key);

  // Source guards: where things are wired, and what the push code must never do.
  const source = (file: string) => readFileSync(root + file, "utf8");
  const pushSource = source("push.ts");
  assert.doesNotMatch(pushSource + source("push-ui.tsx"), /console\.|sessionStorage|document\.cookie/);
  assert.equal((pushSource.match(/localStorage/g) ?? []).length, 2, "Local storage holds the Not-now record only");
  assert.doesNotMatch(pushSource, /from "@capacitor/);
  assert.match(source("page.tsx"), /<\/section>\n    <PushPromptCard \/>\n    <form className=\{styles\.trackForm\}/);
  assert.match(source("account/page.tsx"), /<PushSettings \/>/);
  assert.match(source("mobile-shell.tsx"), /startPush\(\);/);
  assert.match(source("mobile-shell.tsx"), /setPushContext\(access\.state === "allowed" && !isPrivacy && !isLogin && !guest, language\)/);
  assert.match(source("notification-provider.tsx"), /addEventListener\(PUSH_RECEIVED, received\)/);
  console.log("✓ Mobile push: browser/old shell/no Google config untouched; card and 7-day Not now; single permission request; registration triggers and throttling; sign-out unregisters within 3s; opened-page validation shared with the backend; foreground refresh events; preferences; Thai/English wording");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
