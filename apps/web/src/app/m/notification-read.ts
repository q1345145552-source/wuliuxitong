import type { AuthSession } from "../../auth/auth-session";

type Identity = Pick<AuthSession, "companyId" | "userId">;
function key(session: Identity) {
  return `double-h.notifications-seen:${encodeURIComponent(session.companyId)}:${encodeURIComponent(session.userId)}`;
}
export function readNotificationSeen(session: Identity): number | null {
  try {
    const value = window.localStorage.getItem(key(session));
    const time = value === null ? NaN : Number(value);
    return Number.isFinite(time) && time >= 0 ? time : null;
  } catch { return null; }
}
export function writeNotificationSeen(session: Identity, time: number): void {
  try { window.localStorage.setItem(key(session), String(time)); } catch { /* Optional device storage. */ }
}
export function clearNotificationSeen(session: Identity | null): void {
  if (!session) return;
  try { window.localStorage.removeItem(key(session)); } catch { /* Optional device storage. */ }
}
