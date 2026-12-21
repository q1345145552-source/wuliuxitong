import { createRequestDeadline, discardResponseBody } from "../../modules/shared/request-deadline";
import { clearCustomerSession, isCustomerSessionExpired, readCustomerSession } from "./customer-session";
import { handleSanityConfirm } from "../../modules/data-sanity/sanity-fetch";

export const MOBILE_SESSION_INVALID = "double-h:session-invalid";

export class MobileApiError extends Error {
  // serverMessage: the backend's own reason on a refused request. Never shown as is; pages map known reasons to their own words.
  constructor(public readonly kind: "guest" | "invalid" | "connection" | "changed" | "response", public readonly status?: number, public readonly serverMessage?: string) {
    super("Mobile request failed");
  }
}

function invalidateCustomerSession(token: string): never {
  // An old in-flight request must not log out a newly selected account (including a website staff account).
  if (readCustomerSession()?.token !== token) throw new MobileApiError("changed");
  clearCustomerSession();
  window.dispatchEvent(new Event(MOBILE_SESSION_INVALID));
  throw new MobileApiError("invalid");
}

async function refusalMessage(response: Response): Promise<string | undefined> {
  try {
    const body = await response.json();
    return typeof body?.message === "string" ? body.message.slice(0, 500) : undefined;
  } catch {
    return undefined;
  }
}

/** All authenticated /m requests use this entry. No website request-tool redirects or backend messages. */
export async function requestMobileApi<T>(path: `/client/${string}` | "/auth/change-password", init: RequestInit = {}): Promise<T> {
  const url = new URL(path, window.location.origin);
  if (url.origin !== window.location.origin || (!url.pathname.startsWith("/client/") && !(path === "/auth/change-password" && init.method === "POST"))) throw new MobileApiError("response");
  const session = readCustomerSession();
  if (!session) throw new MobileApiError("guest");
  if (isCustomerSessionExpired(session)) invalidateCustomerSession(session.token);
  const headers = new Headers(init.headers);
  if (typeof init.body === "string" && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.set("Authorization", `Bearer ${session.token}`);
  const request = createRequestDeadline(init.signal, 15_000);
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init, headers, cache: "no-store", redirect: "error", signal: request.signal,
      });
      /* 录入「数不太正常」（2026-12-22 老板，客户报预报单也一样）：后端回 409 要确认 → 弹提醒框（跟着 app 的语言，泰文 / 英文），
         点「ตรวจสอบแล้ว / 我核对过」带上 sanityAck 原样重发一次（重发自己 60 秒计时，见 sanity-fetch.ts）。下面那些检查都对最后这份响应做 */
      response = await handleSanityConfirm(response, init, (next) => fetch(url, {
        ...next, headers, cache: "no-store", redirect: "error",
      }));
    } catch {
      throw new MobileApiError("connection");
    }
    if (readCustomerSession()?.token !== session.token) {
      void discardResponseBody(response);
      throw new MobileApiError("changed");
    }
    // Server authentication failures are 401. 403 is permission denial, not session expiry.
    if (response.status === 401) {
      void discardResponseBody(response);
      invalidateCustomerSession(session.token);
    }
    if (!response.ok) throw new MobileApiError("response", response.status, await refusalMessage(response));
    try {
      const body = await response.json();
      if (body?.code !== "OK" || !("data" in body)) throw new Error();
      return body.data as T;
    } catch {
      throw new MobileApiError("response");
    }
  } finally {
    request.dispose();
  }
}
