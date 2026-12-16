import { safeImage } from "./clearance-orders-data";
import type { MessageKey } from "./i18n";
import type { ChatImage } from "./messages/chat-image";
import { MobileApiError, requestMobileApi } from "./mobile-api";

export const inquiryPath = (id: string) => `/m/sourcing/inquiries/${encodeURIComponent(id)}`;
export const quotePath = (id: string) => `/m/sourcing/quotes/${encodeURIComponent(id)}`;
export const inquiryLabels = {
  open: "clearanceStatusOpen", following: "clearanceStatusFollowing", quoted: "sourceQuoted",
  done: "clearanceStatusDone", cancelled: "clearanceStatusCancelled",
} as const;
export type Inquiry = {
  id: string; type: "find" | "product"; productId: string | null; productName: string | null;
  description: string | null; mainImageUrl: string | null; qty: number | null; unit: string | null;
  status: keyof typeof inquiryLabels; unreadCount: number;
};
export const isInquiryActive = (status: Inquiry["status"]) => ["open", "following", "quoted"].includes(status);
export const steps = [
  ["confirmed", "confirmedAt", "clearanceBillConfirmed"], ["deposit_paid", "depositPaidAt", "sourcePaid"],
  ["ordered", "orderedAt", "sourceOrdered"], ["producing", "producingAt", "sourceProducing"],
  ["left_factory", "leftFactoryAt", "sourceLeft"], ["in_warehouse", "inWarehouseAt", "sourceWarehouse"],
  ["shipped", "shippedAt", "sourceShipped"],
] as const;
export const groups = {
  pending: "clearanceBillGroupPending", ongoing: "sourceOngoing", completed: "sourceCompleted",
  voided: "clearanceBillVoided", expired: "clearanceBillExpired",
} as const;
export type Group = keyof typeof groups;
export type Quote = Record<typeof steps[number][1], string | null> & {
  id: string; quoteNo: string; clientId: string; createdAt: string; expiresAt: string;
  status: "pending" | "confirmed" | "expired" | "voided"; progress: typeof steps[number][0] | null;
  totalFen: number; depositPercent: number; depositFen: number; balanceFen: number;
  deliveryNote: string | null; remark: string | null; trackingNo: string | null;
};
type ApiLine = {
  id: string; type: "product" | "sample" | "other"; name: string; mainImageUrl: string | null;
  qty: number; unit: string; unitPriceFen: number; subtotalFen: number;
};
type ApiDetail = Quote & { lines: ApiLine[] };
function quoteLine({ id, type, name, mainImageUrl, qty, unit, unitPriceFen, subtotalFen }: ApiLine) {
  return { id, type, productName: name, mainImageUrl: safeImage(mainImageUrl), qty, unit, unitPriceFen, subtotalFen };
}
export type QuoteDetail = Quote & { lines: ReturnType<typeof quoteLine>[] };
export const quoteStatus = (q: Pick<Quote, "status" | "expiresAt">, now = Date.now()) =>
  q.status === "pending" && !(Date.parse(q.expiresAt) > now) ? "expired" : q.status;
export const daysLeft = (q: Quote, now: number) => Math.max(0, Math.ceil((Date.parse(q.expiresAt) - now) / 86400000));
export function statusLabel(status: Quote["status"], progress?: Quote["progress"]): MessageKey {
  if (status === "confirmed") return steps.find(([key]) => key === progress)?.[2] ?? "clearanceBillConfirmed";
  return status === "pending" ? "clearanceBillPending" : groups[status];
}

function parseInquiry(row: Inquiry): Inquiry {
  const { id, type, productId, productName, description, qty, unit, status, unreadCount } = row;
  if (!id || !Object.hasOwn(inquiryLabels, status) || !Number.isInteger(unreadCount)) throw new MobileApiError("response");
  return { id, type, productId, productName, description, qty, unit, status, unreadCount, mainImageUrl: safeImage(row.mainImageUrl) };
}
type Page<T> = { items: T[]; total: number; pageSize: number };
// The customer endpoint has no unread aggregate. Count every page, including closed conversations.
export async function fetchInquiries(signal: AbortSignal) {
  const byId = new Map<string, Inquiry>();
  for (let page = 1; ; page++) {
    const data = await requestMobileApi<Page<Inquiry>>(`/client/sourcing-inquiries/list?page=${page}&pageSize=50`, { signal });
    for (const row of data.items) byId.set(row.id, parseInquiry(row));
    if (!data.items.length || page * data.pageSize >= data.total) break;
  }
  return [...byId.values()].sort((a, b) => Number(isInquiryActive(b.status)) - Number(isInquiryActive(a.status)));
}

export function fetchQuotes(group: Group, page: number, signal: AbortSignal, pageSize = 20) {
  return requestMobileApi<Page<Quote>>(`/client/sourcing-quotes/list?group=${group}&page=${page}&pageSize=${pageSize}`, { signal });
}
function detail(q: ApiDetail, id: string): QuoteDetail {
  if (q.id !== id || !q.quoteNo || !q.lines.length || !Number.isSafeInteger(q.totalFen) ||
      q.depositFen + q.balanceFen !== q.totalFen || q.lines.reduce((n, l) => n + l.subtotalFen, 0) !== q.totalFen ||
      !["pending", "confirmed", "expired", "voided"].includes(q.status)) throw new MobileApiError("response");
  return { ...q, lines: q.lines.map(quoteLine) };
}
export async function fetchQuote(id: string, signal?: AbortSignal) {
  const { item } = await requestMobileApi<{ item: ApiDetail }>(`/client/sourcing-quotes/detail?id=${encodeURIComponent(id)}`, { signal });
  return detail(item, id);
}
export async function confirmQuote(id: string) {
  const { item } = await requestMobileApi<{ item: ApiDetail }>("/client/sourcing-quotes/confirm", {
    method: "POST", body: JSON.stringify({ id }),
  });
  return detail(item, id);
}

export type InquiryMessage = {
  id: string; kind: "text" | "quote" | "system"; side: "client" | "cs" | "system"; mine: boolean;
  content: string | null; imageUrl: string | null; quoteId: string | null; event: string | null; createdAt: string;
};
const events: Record<string, MessageKey> = {
  submitted: "sourceSent", claimed: "clearanceEventClaimed", cancelled: "sourceCancelEvent",
  quote_confirmed: "sourceConfirmed", quote_voided: "sourceVoid", quote_expired: "sourceExpired",
  balance_paid: "sourceSettled", balance_revoked: "sourceRevoked", shipment_linked: "sourceLinked",
};
export function inquiryEventKey(event: string | null): MessageKey {
  if (event?.startsWith("rollback_")) return "sourceReverted";
  if (event && Object.hasOwn(events, event)) return events[event];
  return steps.find(([key]) => key === event)?.[2] ?? "sourceUpdatedEvent";
}
function parseMessage(row: InquiryMessage): InquiryMessage {
  const { id, kind, side, createdAt, event, quoteId } = row;
  return { id, kind, side, createdAt, event, quoteId, mine: side === "client" && row.mine,
    content: kind === "system" ? null : row.content, imageUrl: safeImage(row.imageUrl) };
}
type Batch = { inquiry: Inquiry; messages: InquiryMessage[]; hasMore: boolean; serverTime: string; peerReadAt: string | null };
export async function fetchInquiryMessages(id: string, { since, before }: { since?: string; before?: string }, signal?: AbortSignal) {
  const params = new URLSearchParams({ id });
  if (since) params.set("since", since);
  if (before) params.set("before", before);
  const data = await requestMobileApi<Batch>(`/client/sourcing-inquiries/messages?${params}`, { signal });
  if (data.inquiry.id !== id) throw new MobileApiError("response");
  return { ...data, inquiry: parseInquiry(data.inquiry), messages: data.messages.map(parseMessage) };
}
export async function sendInquiryMessage(id: string, content: string, image?: ChatImage) {
  const { message } = await requestMobileApi<{ message: InquiryMessage }>("/client/sourcing-inquiries/send", {
    method: "POST", body: JSON.stringify({ id, content, image: image && { mime: image.mime, base64: image.base64 } }),
  });
  return parseMessage(message);
}
export function markInquiryRead(id: string, upTo: string) {
  return requestMobileApi("/client/sourcing-inquiries/read", { method: "POST", body: JSON.stringify({ id, upTo }) });
}
