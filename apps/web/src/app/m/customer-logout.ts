import { discardResponseBody, withRequestTimeout } from "../../modules/shared/request-deadline";
import { clearCustomerSession, readCustomerSession } from "./customer-session";
import { releasePushDevice } from "./push";

let pending: Promise<void> | null = null;

// Single flight also covers rapid taps before React has disabled the button.
export function logoutCustomer(transition?: (clear: () => void) => void): Promise<void> {
  try { window.sessionStorage.removeItem("double-h.login-account"); } catch { /* Optional storage. */ }
  if (pending) return pending;
  const session = readCustomerSession();
  if (!session) return Promise.resolve();
  pending = (async () => {
    // In the App, take this phone off the account first. Bounded and never throws, so sign-out always continues.
    const release = releasePushDevice();
    if (release) await release;
    try {
      const response = await withRequestTimeout(4_000, signal => fetch("/auth/logout", {
        method: "POST", headers: { Authorization: `Bearer ${session.token}` },
        cache: "no-store", redirect: "error", signal,
      }));
      void discardResponseBody(response);
    } catch {
      // Offline or timed out: local sign-out must still finish.
    } finally {
      // A late response must not clear a different account selected elsewhere.
      const clear = () => {
        if (readCustomerSession()?.token === session.token) clearCustomerSession("logout");
      };
      if (transition) await new Promise<void>(resolve => transition(() => { clear(); resolve(); }));
      else clear();
    }
  })().finally(() => { pending = null; });
  return pending;
}
