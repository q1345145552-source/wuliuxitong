import type { Language } from "../i18n";
import { bangkokDayKey } from "../notifications-data";

/**
 * Round 68 (2026-12-14): the chat list is split into Bangkok days ("Today" / "Yesterday" / a date), each message shows
 * only its time, and support's consecutive messages share one avatar and name (shown on the first of the run).
 * Days follow Bangkok time like the notifications page, with "today" taken from the server-corrected clock.
 */
export type ChatDayKind = "today" | "yesterday" | "date";
export type ChatTimelineRow<T> =
  | { type: "day"; key: string; kind: ChatDayKind }
  /** first: first message of a run from the same side on the same day (support shows the avatar and name there).
   *  tight: follows a message from the same side on the same day, so the gap above it is smaller. */
  | { type: "item"; item: T; first: boolean; tight: boolean };

const keyDate = (key: string, shift = 0) => { const [year, month, day] = key.split("-").map(Number); return new Date(Date.UTC(year, month - 1, day + shift)); };
export function previousDayKey(today: string) { return keyDate(today, -1).toISOString().slice(0, 10); }

/** Items must already be in display order (oldest first). Unsent items go last with the current time. */
export function chatTimeline<T extends { createdAt: string; mine: boolean }>(items: T[], today: string): ChatTimelineRow<T>[] {
  const yesterday = previousDayKey(today);
  const rows: ChatTimelineRow<T>[] = [];
  let day = "";
  let side: boolean | null = null;
  for (const item of items) {
    const key = bangkokDayKey(item.createdAt);
    if (key !== day) {
      day = key; side = null;
      rows.push({ type: "day", key, kind: key === today ? "today" : key === yesterday ? "yesterday" : "date" });
    }
    const same = side === item.mine;
    rows.push({ type: "item", item, first: !same, tight: same });
    side = item.mine;
  }
  return rows;
}

/** An older day's label, Gregorian like the other /m pages: "12 ธ.ค." / "12 Dec" this year, with the year otherwise. */
export function chatDayLabel(key: string, today: string, language: Language) {
  const sameYear = key.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB",
    { timeZone: "UTC", calendar: "gregory", day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).format(keyDate(key));
}

/** Copy is offered for text only; recall only where the existing rule allows it (own, not recalled, within 2 minutes). */
export function chatMenuActions(message: { content: string | null; recalled: boolean }, recallable: boolean) {
  return { copy: !message.recalled && Boolean(message.content?.trim()), recall: recallable };
}
