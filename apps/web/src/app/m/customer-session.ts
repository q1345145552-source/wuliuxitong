import { clearAuthSession, clearClientOrderCaches, getOptionalSession, setAuthSession, type AuthSession } from "../../auth/auth-session";

import { clearNotificationSeen } from "./notification-read";

export const MOBILE_CUSTOMER_CHANGED = "double-h:customer-changed";

export function clearCustomerSession(reason?: "logout"): void {
  clearNotificationSeen(readCustomerSession());
  clearAuthSession();
  clearClientOrderCaches();
  window.dispatchEvent(reason ? new CustomEvent(MOBILE_CUSTOMER_CHANGED, { detail: reason }) : new Event(MOBILE_CUSTOMER_CHANGED));
}

// Copy only shared identity fields, including when reading legacy session records.
function customerIdentity(session: AuthSession): AuthSession {
  return { userId: session.userId, companyId: session.companyId, role: session.role, token: session.token };
}

export function saveCustomerSession(session: AuthSession): void {
  const previous = readCustomerSession();
  if (previous && (previous.userId !== session.userId || previous.companyId !== session.companyId)) clearNotificationSeen(previous);
  setAuthSession(customerIdentity(session));
  window.dispatchEvent(new Event(MOBILE_CUSTOMER_CHANGED));
}

export function readCustomerSession(): AuthSession | null {
  const session = getOptionalSession();
  return session?.role === "client" ? customerIdentity(session) : null;
}

// Decode only to reject an obviously expired record. Server validation is still required.
export function isCustomerSessionExpired(session: AuthSession): boolean {
  try {
    const part = session.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "=")));
    return typeof payload.exp === "number" && Number.isFinite(payload.exp) && payload.exp * 1000 <= Date.now();
  } catch {
    return false; // Malformed or unknown tokens must be checked by the server.
  }
}

// Round 75: the clearance product list is the one page a signed-out visitor may browse (besides the privacy policy).
// Only the list itself: product details, "My inquiries" and "My bills" still require sign-in.
export function isGuestBrowsePath(pathname: string): boolean {
  return pathname === "/m/clearance";
}

export function safeMobileNext(value: string | null): string {
  if (!value || !value.startsWith("/m") || /[\\\s\u0000-\u001f\u007f]/.test(value)) return "/m";
  try {
    const url = new URL(value, "https://double-h.invalid");
    const decodedPath = decodeURIComponent(url.pathname);
    // Check the normalized path too: /m/../admin and encoded dot segments escape /m.
    if (url.origin !== "https://double-h.invalid" || (url.pathname !== "/m" && !url.pathname.startsWith("/m/")) ||
        /%2f|%5c/i.test(url.pathname) || /^\/m\/login\/?$/i.test(decodedPath)) return "/m";
    return url.pathname + url.search + url.hash;
  } catch {
    return "/m";
  }
}

export function mobileLoginPath(expired = false): string {
  const next = window.location.pathname === "/m/login" ? safeMobileNext(new URLSearchParams(window.location.search).get("next"))
    : safeMobileNext(window.location.pathname + window.location.search + window.location.hash);
  const params = new URLSearchParams({ next });
  if (expired) params.set("reason", "expired");
  return `/m/login?${params}`;
}
