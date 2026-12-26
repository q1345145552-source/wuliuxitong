import { watchChatForeground } from "./chat";
import type { Language } from "./i18n";
import { MobileApiError, requestMobileApi } from "./mobile-api";
import { NOTIFICATION_STATUSES } from "../../../../../packages/shared-types/notification-steps";

export type MobileNotification = {
  id: string;
  trackingNo: string;
  /** The number shown to people (2026-12-26): a child that holds the whole shipment shows its parent's number. Links still use trackingNo.
   *  Optional: rows cached before this field existed do not have it; show trackingNo then. */
  displayTrackingNo?: string;
  parentTrackingNo: string | null;
  status: string;
  changedAt: string;
  /** All product names of the order (a child shipment shows its order's). Null when there is none. */
  itemName: string | null;
};
// The seven notification steps: the same list the backend query and the push messages use.
const statuses = new Set<string>(NOTIFICATION_STATUSES);

export async function fetchMobileNotifications(signal: AbortSignal): Promise<MobileNotification[]> {
  const data = await requestMobileApi<{ items: (Omit<MobileNotification, "itemName" | "displayTrackingNo"> & { itemName?: unknown; displayTrackingNo?: unknown })[] }>("/client/notifications", { signal });
  if (!Array.isArray(data.items)) throw new MobileApiError("response");
  // Keep only the notification contract, even if a future response gains internal fields.
  return data.items.map(row => {
    if (typeof row.id !== "string" || typeof row.trackingNo !== "string" || !row.trackingNo ||
        !(row.parentTrackingNo === null || typeof row.parentTrackingNo === "string") ||
        !statuses.has(row.status) || !Number.isFinite(Date.parse(row.changedAt))) throw new MobileApiError("response");
    // itemName arrived in round 39. A backend that has not been updated yet omits it: show the row without it.
    const itemName = typeof row.itemName === "string" ? row.itemName.trim() : "";
    // displayTrackingNo arrived on 2026-12-26. A backend that has not been updated yet omits it: show trackingNo as before.
    const displayTrackingNo = typeof row.displayTrackingNo === "string" && row.displayTrackingNo ? row.displayTrackingNo : row.trackingNo;
    return { id: row.id, trackingNo: row.trackingNo, displayTrackingNo, parentTrackingNo: row.parentTrackingNo,
      status: row.status, changedAt: row.changedAt, itemName: itemName || null };
  }).sort((a, b) => Date.parse(b.changedAt) - Date.parse(a.changedAt) || b.id.localeCompare(a.id));
}

export function notificationTrackingPath(row: MobileNotification): string {
  return `/m/orders/${encodeURIComponent(row.parentTrackingNo || row.trackingNo)}`;
}

// Days and times follow Bangkok time like the tracking page (trackingTime), not the phone's time zone:
// a customer travelling abroad must see the same hour here and on the tracking page.
const bangkok = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", calendar: "gregory",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
function bangkokParts(value: number | string) {
  const parts = bangkok.formatToParts(new Date(value));
  const part = (name: string) => parts.find(p => p.type === name)?.value ?? "";
  return { day: `${part("year")}-${part("month")}-${part("day")}`, hour: part("hour"), minute: part("minute"), second: part("second") };
}
// A day key as a UTC date, only for calendar arithmetic and for formatting its title.
const keyDate = (key: string, shift = 0) => { const [year, month, day] = key.split("-").map(Number); return new Date(Date.UTC(year, month - 1, day + shift)); };

/** Calendar day in Bangkok, e.g. "2026-12-09". */
export function bangkokDayKey(value: number | string): string { return bangkokParts(value).day; }

/** Hour and minute in Bangkok; the group title already carries the date. */
export function notificationClock(value: string): string {
  if (!Number.isFinite(Date.parse(value))) return "—";
  const { hour, minute } = bangkokParts(value);
  return `${hour}:${minute}`;
}

export type NotificationDay = { key: string; kind: "today" | "yesterday" | "date"; items: MobileNotification[] };

/** Groups keep the incoming order: newest day first, newest notification first inside a day. */
export function groupNotificationsByDay(items: MobileNotification[], today: string): NotificationDay[] {
  const yesterday = keyDate(today, -1).toISOString().slice(0, 10);
  const groups = new Map<string, NotificationDay>();
  for (const row of items) {
    const key = bangkokDayKey(row.changedAt);
    let group = groups.get(key);
    if (!group) groups.set(key, group = { key, kind: key === today ? "today" : key === yesterday ? "yesterday" : "date", items: [] });
    group.items.push(row);
  }
  return [...groups.values()];
}

/** Title of an older day in the current language, e.g. "7 ธ.ค. 2026" / "7 Dec 2026". */
export function notificationDayLabel(key: string, language: Language): string {
  return new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB",
    { timeZone: "UTC", calendar: "gregory", day: "numeric", month: "short", year: "numeric" }).format(keyDate(key));
}

/**
 * Tells the page when "today" may have changed: at the next Bangkok midnight while the page stays open,
 * and whenever the app returns to the foreground (timers do not run reliably in the background).
 */
export function watchBangkokDay(listener: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    const now = Date.now();
    const { hour, minute, second } = bangkokParts(now);
    const next = 86400000 - ((Number(hour) * 60 + Number(minute)) * 60 + Number(second)) * 1000 - now % 1000;
    timer = setTimeout(() => { listener(); schedule(); }, Math.max(next, 1000));
  };
  const stop = watchChatForeground(active => { if (active) { listener(); schedule(); } else clearTimeout(timer); });
  return () => { stop(); clearTimeout(timer); };
}
