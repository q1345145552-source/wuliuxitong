import type { Language, MessageKey } from "./i18n";
import { MobileApiError, requestMobileApi } from "./mobile-api";
import { chatTimeline, type ChatTimelineRow } from "./messages/chat-list";

/**
 * App clearance section, round 76 (2026-12-15): "My inquiries" with one conversation per inquiry, and "My bills"
 * (confirm, save as a picture). Pure rules and the requests; no React. scripts/test-mobile-clearance-orders.ts runs these.
 *
 * Backend (apps/api/src/modules/clearance/inquiry-routes.ts, bill-routes.ts), customer side only:
 *   GET  /client/clearance-inquiries/list      ?page=&pageSize=  active first → { items, page, pageSize, total, serverTime }
 *   GET  /client/clearance-inquiries/messages  ?id=&before=&since=  → { inquiry, messages, hasMore, serverTime, peerReadAt }
 *   POST /client/clearance-inquiries/send      { id, content?, image? } → { message }
 *   POST /client/clearance-inquiries/read      { id, upTo? }
 *   GET  /client/clearance-bills/list          ?status=all|pending|confirmed|closed&page=&pageSize= → { items, total, counts, serverTime }
 *   GET  /client/clearance-bills/detail        ?id= → { item }
 *   POST /client/clearance-bills/confirm       { id } → { item }   (confirming twice changes nothing)
 * The customer's copy never carries a staff name: support is always shown as "Double H".
 * Nothing here touches the original support chat (/client/chat/...) or the notifications, nor their unread counts.
 */

export const clearanceInquiryPath = (id: string) => `/m/clearance/inquiries/${encodeURIComponent(id)}`;
export const clearanceBillPath = (id: string) => `/m/clearance/bills/${encodeURIComponent(id)}`;
/** Fired after this App marked a conversation read or confirmed a bill: the section tabs recount their badges. */
export const CLEARANCE_BADGES_CHANGED = "double-h:clearance-badges-changed";

/* ─────────── Inquiries ─────────── */

export const INQUIRY_STATUSES = ["open", "following", "billed", "done", "cancelled", "expired"] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];
const ACTIVE: readonly InquiryStatus[] = ["open", "following", "billed"];
export const isInquiryActive = (status: InquiryStatus) => ACTIVE.includes(status);

const inquiryStatusKeys: Record<InquiryStatus, MessageKey> = {
  open: "clearanceStatusOpen", following: "clearanceStatusFollowing", billed: "clearanceStatusBilled",
  done: "clearanceStatusDone", cancelled: "clearanceStatusCancelled", expired: "clearanceStatusExpired",
};
export const inquiryStatusKey = (status: InquiryStatus): MessageKey => inquiryStatusKeys[status];
/** Finished conversations can be read but not written to: the input bar becomes this sentence. */
const closedNoteKeys: Partial<Record<InquiryStatus, MessageKey>> = {
  done: "clearanceChatClosedDone", cancelled: "clearanceChatClosedCancelled", expired: "clearanceChatClosedExpired",
};
export const inquiryClosedNoteKey = (status: InquiryStatus): MessageKey | null => closedNoteKeys[status] ?? null;

export type ClearanceInquiry = {
  id: string; productId: string; productName: string; mainImageUrl: string | null; qty: number; unit: string; status: InquiryStatus;
  /** When the hold ends, on this phone's clock (server's remaining seconds + the moment the answer arrived). Null when not active. */
  frozenUntil: number | null;
  unreadCount: number; createdAt: string;
};

/** Messages: text (with or without a photo) from either side, a bill card from support, or a system note. */
export type InquiryMessage = {
  id: string; kind: "text" | "bill" | "system"; side: "client" | "cs" | "system"; mine: boolean;
  content: string | null; imageUrl: string | null; billId: string | null; event: string | null; createdAt: string;
};
export type InquiryBatch = { inquiry: ClearanceInquiry; messages: InquiryMessage[]; hasMore: boolean; serverTime: string; peerReadAt: string | null };

const INQUIRY_EVENT_KEYS: Record<string, MessageKey> = {
  submitted: "clearanceEventSubmitted", claimed: "clearanceEventClaimed", extended: "clearanceEventExtended",
  cancelled: "clearanceEventCancelled", expired: "clearanceEventExpired",
  bill_confirmed: "clearanceEventBillConfirmed", bill_voided: "clearanceEventBillVoided", bill_expired: "clearanceEventBillExpired",
};
/** A system note's words. An event this App does not know yet still shows something sensible. */
export const inquiryEventKey = (event: string | null): MessageKey =>
  event && Object.prototype.hasOwnProperty.call(INQUIRY_EVENT_KEYS, event) ? INQUIRY_EVENT_KEYS[event] : "clearanceEventOther";

const IMAGE_URL_RE = /^\/images\/[A-Za-z0-9_.-]+$/;
export const safeImage = (value: unknown): string | null => typeof value === "string" && IMAGE_URL_RE.test(value) && !value.includes("..") ? value : null;
const text = (value: unknown): string => typeof value === "string" ? value : "";
const count = (value: unknown): number => typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
const id = (value: unknown): string => { if (typeof value !== "string" || !value) throw new MobileApiError("response"); return value; };
const time = (value: unknown): string => { if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new MobileApiError("response"); return value; };
const deadline = (seconds: unknown, receivedAt: number): number | null => typeof seconds === "number" && Number.isFinite(seconds) ? receivedAt + Math.max(0, seconds) * 1000 : null;

export function parseInquiry(raw: unknown, receivedAt: number): ClearanceInquiry {
  const r = (raw ?? {}) as Record<string, unknown>;
  const status = (INQUIRY_STATUSES as readonly string[]).includes(r.status as string) ? r.status as InquiryStatus : "expired";
  return {
    id: id(r.id), productId: text(r.productId), productName: text(r.productName), mainImageUrl: safeImage(r.mainImageUrl), qty: count(r.qty), unit: text(r.unit),
    status, frozenUntil: isInquiryActive(status) ? deadline(r.frozenRemainingSec, receivedAt) : null, unreadCount: count(r.unreadCount), createdAt: text(r.createdAt),
  };
}

export function parseInquiryMessage(raw: unknown): InquiryMessage {
  const r = (raw ?? {}) as Record<string, unknown>;
  const kind = r.kind === "bill" || r.kind === "system" ? r.kind : "text";
  const side = kind === "system" ? "system" : r.side === "client" ? "client" : "cs";
  // Only the fields below are kept: anything else a future backend adds (a name, say) never reaches the page.
  return {
    id: id(r.id), kind, side, mine: side === "client" && r.mine === true,
    content: kind === "system" || typeof r.content !== "string" ? null : r.content,
    imageUrl: kind === "text" ? safeImage(r.imageUrl) : null,
    billId: kind === "bill" && typeof r.billId === "string" && r.billId ? r.billId : null,
    event: kind === "system" && typeof r.event === "string" ? r.event : null,
    createdAt: time(r.createdAt),
  };
}

export function mergeInquiryMessages<T extends { id: string; createdAt: string }>(previous: T[], incoming: T[]) {
  const byId = new Map(previous.map(message => [message.id, message]));
  incoming.forEach(message => byId.set(message.id, message));
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/**
 * The Messages page's day separators and support grouping (chat-list.ts chatTimeline), plus one rule of its own:
 * a system note breaks a run, so the support message after it shows the "Double H" avatar and name again.
 */
export function inquiryTimeline<T extends { createdAt: string; mine: boolean; system: boolean }>(items: T[], today: string): ChatTimelineRow<T>[] {
  let afterSystem = false;
  return chatTimeline(items, today).map(row => {
    if (row.type === "day") { afterSystem = false; return row; }
    const fixed = afterSystem && !row.item.system ? { ...row, first: true, tight: false } : row;
    afterSystem = row.item.system;
    return fixed;
  });
}

/** Badge on the "My inquiries" tab: unread messages in the inquiries still in progress. */
export const inquiryUnreadTotal = (items: ClearanceInquiry[]) => items.filter(item => isInquiryActive(item.status)).reduce((sum, item) => sum + item.unreadCount, 0);

export type InquiryPage = { items: ClearanceInquiry[]; page: number; total: number };
export const INQUIRY_PAGE_SIZE = 20;

export async function fetchInquiryPage(page: number, signal?: AbortSignal, pageSize = INQUIRY_PAGE_SIZE): Promise<InquiryPage> {
  const data = await requestMobileApi<{ items?: unknown; page?: unknown; total?: unknown }>(`/client/clearance-inquiries/list?${new URLSearchParams({ page: String(page), pageSize: String(pageSize) })}`, { signal });
  if (!Array.isArray(data?.items)) throw new MobileApiError("response");
  const now = Date.now();
  return { items: data.items.map(item => parseInquiry(item, now)), page: count(data.page) || page, total: count(data.total) };
}

export async function fetchInquiryMessages(inquiryId: string, query: { since?: string; before?: string }, signal?: AbortSignal): Promise<InquiryBatch> {
  const params = new URLSearchParams({ id: inquiryId });
  if (query.since) params.set("since", query.since);
  if (query.before) params.set("before", query.before);
  const data = await requestMobileApi<Record<string, unknown>>(`/client/clearance-inquiries/messages?${params}`, { signal });
  if (!data || !Array.isArray(data.messages) || !data.inquiry) throw new MobileApiError("response");
  return {
    inquiry: parseInquiry(data.inquiry, Date.now()), messages: data.messages.map(parseInquiryMessage), hasMore: data.hasMore === true,
    serverTime: time(data.serverTime), peerReadAt: typeof data.peerReadAt === "string" ? data.peerReadAt : null,
  };
}

export async function sendInquiryMessage(inquiryId: string, content: string, image?: { mime: string; base64: string }): Promise<InquiryMessage> {
  const data = await requestMobileApi<{ message?: unknown }>("/client/clearance-inquiries/send", {
    method: "POST", body: JSON.stringify({ id: inquiryId, content, ...(image ? { image: { mime: image.mime, base64: image.base64 } } : {}) }),
  });
  return parseInquiryMessage(data?.message);
}

export async function markInquiryRead(inquiryId: string, upTo: string): Promise<void> {
  await requestMobileApi("/client/clearance-inquiries/read", { method: "POST", body: JSON.stringify({ id: inquiryId, upTo }) });
}

/** The backend refuses to take messages for a finished inquiry with this sentence (inquiries.ts INQUIRY_MSG.chatClosed). */
export const INQUIRY_CHAT_CLOSED = "这张询单已结束，只能查看消息，不能再发";

/* ─────────── Countdown ─────────── */

/** Under this much time left the countdown turns red. */
export const URGENT_MS = 2 * 60 * 60_000;
export type Countdown = { key: MessageKey; values: { h: number; m: number }; urgent: boolean } | null;
/**
 * "18 hours left" while two hours or more remain (whole hours), then "1 h 25 min left" / "25 min left" in red.
 * Null once the time is up (the page then shows the status the server reports).
 */
export function countdown(until: number | null, now: number): Countdown {
  if (until === null) return null;
  const left = until - now;
  if (left <= 0) return null;
  const minutes = Math.max(1, Math.ceil(left / 60_000));
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (left >= URGENT_MS) return { key: "clearanceLeftHours", values: { h: Math.floor(left / 3_600_000), m }, urgent: false };
  return { key: h > 0 ? "clearanceLeftHoursMinutes" : "clearanceLeftMinutes", values: { h, m }, urgent: true };
}

/* ─────────── Bills ─────────── */

export const BILL_STATUSES = ["pending", "confirmed", "voided", "expired"] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];
export type BillGroup = "pending" | "confirmed" | "closed";
export const BILL_GROUPS: readonly BillGroup[] = ["pending", "confirmed", "closed"];
const billStatusKeys: Record<BillStatus, MessageKey> = {
  pending: "clearanceBillPending", confirmed: "clearanceBillConfirmed", voided: "clearanceBillVoided", expired: "clearanceBillExpired",
};
export const billStatusKey = (status: BillStatus): MessageKey => billStatusKeys[status];
export const billGroupKey = (group: BillGroup): MessageKey => group === "pending" ? "clearanceBillGroupPending" : group === "confirmed" ? "clearanceBillGroupConfirmed" : "clearanceBillGroupClosed";

export type BillSummary = {
  id: string; billNo: string; status: BillStatus; totalSatang: number; itemCount: number; firstProductName: string; firstImageUrl: string | null;
  confirmDeadline: string;
  /** When confirming stops being possible, on this phone's clock. Null unless the bill is waiting for confirmation. */
  confirmUntil: number | null;
  createdAt: string; confirmedAt: string | null;
};
export type BillLine = { inquiryId: string; productId: string; productName: string; mainImageUrl: string | null; qty: number; unit: string; unitPriceSatang: number; subtotalSatang: number };
export type PaymentAccount = { bankName: string; accountName: string; accountNo: string };
export type BillDetail = BillSummary & { items: BillLine[]; paymentAccount: PaymentAccount };

export function parseBillSummary(raw: unknown, receivedAt: number): BillSummary {
  const r = (raw ?? {}) as Record<string, unknown>;
  const status = (BILL_STATUSES as readonly string[]).includes(r.status as string) ? r.status as BillStatus : "expired";
  return {
    id: id(r.id), billNo: text(r.billNo), status, totalSatang: count(r.totalSatang), itemCount: count(r.itemCount), firstProductName: text(r.firstProductName),
    firstImageUrl: safeImage(r.firstImageUrl), confirmDeadline: text(r.confirmDeadline),
    confirmUntil: status === "pending" ? deadline(r.confirmRemainingSec, receivedAt) : null,
    createdAt: text(r.createdAt), confirmedAt: typeof r.confirmedAt === "string" ? r.confirmedAt : null,
  };
}

export function parseBillDetail(raw: unknown, receivedAt: number): BillDetail {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (!Array.isArray(r.items)) throw new MobileApiError("response");
  const account = (r.paymentAccount ?? {}) as Record<string, unknown>;
  return {
    ...parseBillSummary(r, receivedAt),
    items: r.items.map(line => {
      const l = (line ?? {}) as Record<string, unknown>;
      return { inquiryId: text(l.inquiryId), productId: text(l.productId), productName: text(l.productName), mainImageUrl: safeImage(l.mainImageUrl),
        qty: count(l.qty), unit: text(l.unit), unitPriceSatang: count(l.unitPriceSatang), subtotalSatang: count(l.subtotalSatang) };
    }),
    paymentAccount: { bankName: text(account.bankName), accountName: text(account.accountName), accountNo: text(account.accountNo) },
  };
}

/** The confirm button: only while waiting for confirmation and before the deadline (the server checks again). */
export const canConfirmBill = (bill: Pick<BillSummary, "status" | "confirmUntil">, now: number) => bill.status === "pending" && bill.confirmUntil !== null && bill.confirmUntil > now;

export type BillPage = { items: BillSummary[]; page: number; total: number; counts: Record<BillGroup, number> };
export const BILL_PAGE_SIZE = 20;

export async function fetchBillPage(group: BillGroup, page: number, signal?: AbortSignal, pageSize = BILL_PAGE_SIZE): Promise<BillPage> {
  const data = await requestMobileApi<{ items?: unknown; page?: unknown; total?: unknown; counts?: Record<string, unknown> }>(
    `/client/clearance-bills/list?${new URLSearchParams({ status: group, page: String(page), pageSize: String(pageSize) })}`, { signal });
  if (!Array.isArray(data?.items)) throw new MobileApiError("response");
  const now = Date.now();
  const counts = data.counts ?? {};
  return {
    items: data.items.map(item => parseBillSummary(item, now)), page: count(data.page) || page, total: count(data.total),
    counts: { pending: count(counts.pending), confirmed: count(counts.confirmed), closed: count(counts.closed) },
  };
}

export async function fetchBill(billId: string, signal?: AbortSignal): Promise<BillDetail> {
  const data = await requestMobileApi<{ item?: unknown }>(`/client/clearance-bills/detail?${new URLSearchParams({ id: billId })}`, { signal });
  return parseBillDetail(data?.item, Date.now());
}

export async function confirmBill(billId: string): Promise<BillDetail> {
  const data = await requestMobileApi<{ item?: unknown }>("/client/clearance-bills/confirm", { method: "POST", body: JSON.stringify({ id: billId }) });
  return parseBillDetail(data?.item, Date.now());
}

/**
 * Why a confirmation was refused. The backend says it in Chinese (bills.ts BILL_MSG); /m never shows backend text, so each
 * known reason is shown with the same meaning in the customer's language. scripts/test-mobile-clearance-orders.ts checks
 * every sentence here still exists in the backend source.
 */
export const BILL_CONFIRM_REASONS: ReadonlyArray<readonly [string, MessageKey]> = [
  ["这张账单已作废", "clearanceConfirmVoided"],
  ["这张账单已过确认期限，请联系客服重新出账单", "clearanceConfirmExpired"],
  ["账单里的询单已经变了，请联系客服", "clearanceConfirmChanged"],
  ["有商品库存不够，这张账单确认不了，请联系客服", "clearanceConfirmStock"],
  ["找不到这张账单", "clearanceBillNotFound"],
];
export function billConfirmFailure(error: unknown): MessageKey {
  if (!(error instanceof MobileApiError)) return "clearanceConfirmFailed";
  if (error.kind === "connection") return "clearanceErrorNetwork";
  const message = error.serverMessage?.trim() ?? "";
  const known = BILL_CONFIRM_REASONS.find(([sentence]) => sentence === message);
  if (known) return known[1];
  if (error.status === 404) return "clearanceBillNotFound";
  return "clearanceConfirmFailed";
}

/* ─────────── Dates ─────────── */

/** A bill's date and time in Bangkok, Gregorian like the other /m pages: "14 ธ.ค. 2026 14:37" / "14 Dec 2026 14:37". */
export function bangkokDateTime(value: string | number, language: Language, withTime = true): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    timeZone: "Asia/Bangkok", calendar: "gregory", numberingSystem: "latn", day: "numeric", month: "short", year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}),
  }).format(date);
}
