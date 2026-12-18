import assert from "node:assert/strict";
import { checkAuthCompatibility } from "./mobile-auth-compat-check";
import { logoutCustomer } from "../apps/web/src/app/m/customer-logout";
import { clearCustomerSession, MOBILE_CUSTOMER_CHANGED, readCustomerSession, saveCustomerSession } from "../apps/web/src/app/m/customer-session";
import { getOptionalSession, setAuthSession } from "../apps/web/src/auth/auth-session";

async function main() {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const values = new Map<string, string>();
  const temporaryValues = new Map<string, string>();
  const events = new EventTarget();
  globalThis.window = {
    sessionStorage: {
      getItem: (key: string) => temporaryValues.get(key) ?? null,
      setItem: (key: string, value: string) => temporaryValues.set(key, value),
      removeItem: (key: string) => temporaryValues.delete(key),
    },
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() { return values.size; },
    },
    dispatchEvent: events.dispatchEvent.bind(events),
  } as unknown as Window & typeof globalThis;
  const session = { userId: "test", role: "client" as const, companyId: "test", token: "test-only" };
  let changes = 0;
  events.addEventListener(MOBILE_CUSTOMER_CHANGED, () => changes++);
  try {
    saveCustomerSession(session);
    assert.equal(readCustomerSession()?.userId, session.userId);
    assert.deepEqual(JSON.parse(values.get("auth_session_v1")!), session);
    values.set("auth_session_v1", JSON.stringify({ ...session, customerName: "Internal note" }));
    assert.deepEqual(readCustomerSession(), session, "Legacy names are excluded from the mobile identity");
    assert.equal(changes, 1);
    values.set("double-h-language", "en");
    values.set("xt_orders_test", "private");
    values.set("xt_chat_ding_test", "private");
    values.set("mock_session_v1", JSON.stringify(session));
    let calls = 0;
    let complete!: (response: Response) => void;
    globalThis.fetch = async (url, init) => {
      calls++;
      assert.equal(url, "/auth/logout");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-only");
      assert.equal(init?.redirect, "error");
      assert.equal(init?.signal?.aborted, false);
      return new Promise<Response>(resolve => { complete = resolve; });
    };
    temporaryValues.set("double-h.login-account", "test");
    let captured = false;
    const first = logoutCustomer(clear => {
      captured = !!readCustomerSession();
      clear();
    });
    assert.equal(temporaryValues.has("double-h.login-account"), false, "Logout immediately clears the privacy round-trip account draft");
    assert.equal(logoutCustomer(), first);
    assert.equal(calls, 1);
    assert.ok(readCustomerSession(), "Server notification starts before clearing local identity");
    let released = false;
    complete(new Response(new ReadableStream({ cancel() { released = true; } })));
    await first;
    assert.ok(released, "Sign-out cancels the unused body without waiting for it");
    assert.equal(captured, true, "the transition captures the old page before clearing the customer");
    assert.equal(readCustomerSession(), null);
    assert.equal(temporaryValues.has("double-h.login-account"), false);
    assert.equal(values.size, 1);
    assert.equal(values.get("double-h-language"), "en");
    assert.equal(changes, 2);
    console.log("✓ Real logout request, duplicate confirmation single flight, legacy identity and private caches cleared; language retained");
    for (const failure of ["offline", "timeout", "server"] as const) {
      saveCustomerSession(session);
      temporaryValues.set("double-h.login-account", "test");
      globalThis.fetch = async () => {
        if (failure === "server") return new Response(null, { status: 503 });
        throw new DOMException("Unavailable", failure === "timeout" ? "TimeoutError" : "NetworkError");
      };
      await logoutCustomer();
      assert.equal(readCustomerSession(), null);
      assert.equal(temporaryValues.has("double-h.login-account"), false, failure);
    }
    console.log("✓ Offline, timeout and server failure all finish local sign-out");
    saveCustomerSession(session);
    globalThis.fetch = async () => new Promise<Response>(resolve => { complete = resolve; });
    const pending = logoutCustomer();
    saveCustomerSession({ ...session, userId: "second", token: "second-test-only" });
    complete(new Response(null, { status: 200 }));
    await pending;
    assert.equal(readCustomerSession()?.userId, "second");
    setAuthSession({ ...session, role: "staff" });
    temporaryValues.set("double-h.login-account", "test");
    await logoutCustomer(); // No client token: no request and no staff identity cleared.
    assert.equal(temporaryValues.has("double-h.login-account"), false, "Draft cleanup also works without a client session");
    assert.equal(getOptionalSession()?.role, "staff");
    clearCustomerSession();
    console.log("✓ Delayed logout cannot clear a newly selected account; customer session boundary remains isolated");
  } finally {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  }
}
void checkAuthCompatibility(main).catch(error => { console.error("Mobile logout test failed", error); process.exitCode = 1; });
