import { apiBaseUrl, apiRequest } from "./core-api";
import type { Detail, Factory, List, Product } from "./sourcing-admin-api";

export type Goods = Pick<Product, "id" | "factoryId" | "nameTh" | "nameZh" | "unit" | "unitPriceFen" | "minOrderQty" | "mainImageUrl">;
export type Inquiry = {
  id: string; type: "product" | "find"; status: "open" | "following" | "quoted" | "done" | "cancelled";
  clientMark: string; handler: { name: string; isMe: boolean } | null; unreadCount: number;
  productName: string | null; qty: number | null; unit: Product["unit"] | null; mainImageUrl: string | null;
  description: string | null; cancelReason: string | null; createdAt: string; lastMessageAt: string;
};
export type Message = {
  id: string; createdAt: string; kind: string; side: "system" | "client" | "cs"; senderLabel: string | null;
  event: string | null; content: string | null; imageUrl: string | null; quoteId: string | null;
};
export type LineType = "product" | "sample" | "other";
export type Unit = Product["unit"] | "item";
export type Line = { type: LineType; productId?: string; itemName?: string; qty: number; unit: Unit; unitPriceFen: number };
export type Amounts = { totalFen: number; depositPercent: number; depositFen: number; balanceFen: number };
export type Progress = "confirmed" | "deposit_paid" | "ordered" | "producing" | "left_factory" | "in_warehouse" | "shipped";
type Stamp = "created" | "confirmed" | "depositPaid" | "balancePaid" | "ordered" | "producing" | "leftFactory" | "inWarehouse" | "shipped" | "voided";
export type Quote = Amounts & Record<`${Stamp}At`, string | null> & Partial<Record<`${Stamp}By`, string | null>> & {
  id: string; quoteNo: string; clientId: string; status: "pending" | "confirmed" | "voided" | "expired"; progress: Progress | null;
  trackingNo: string | null; deliveryNote: string | null; remark: string | null; expiresAt: string; voidReason: string | null; isMine?: boolean;
};
export type QuoteDetail = Quote & { lines: (Omit<Line, "productId"> & { id: string; name: string; subtotalFen: number })[] };
export type Action = "void" | "mark-deposit" | "unmark-deposit" | "mark-balance" | "unmark-balance" | "rollback" | "link-shipment" | "advance";

const inquiries = "/staff/sourcing-inquiries/";
const quotes = "/staff/sourcing-quotes/";
const get = <T>(path: string, params: Record<string, string> = {}) =>
  apiRequest<T>(apiBaseUrl() + path + "?" + new URLSearchParams(params));
const post = <T>(path: string, body: unknown) => apiRequest<T>(apiBaseUrl() + path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

export const badge = () => get<{ count: number }>(inquiries + "badge");
export const listInquiries = (status: string, type: string, page: number) =>
  get<List<Inquiry>>(inquiries + "list", { status, type, page: String(page), pageSize: "100" });
export const productDetail = async (id: string) =>
  (await get<{ item: Detail & { factory: Factory } }>(inquiries + "product", { id })).item;
export const messages = (id: string, params: { since: string } | { before: string } | Record<string, never>) =>
  get<{ inquiry: Inquiry; messages: Message[]; hasMore: boolean }>(inquiries + "messages", { id, ...params });
export const read = (id: string, upTo: string) => post(inquiries + "read", { id, upTo });
export const change = (id: string, action: "claim" | "cancel", reason?: string) =>
  post<{ item: Inquiry }>(inquiries + action, { id, reason });
export const send = (id: string, content: string, image?: { mime: string; base64: string }) =>
  post(inquiries + "send", { id, content, image });

export const searchGoods = (q: string, factoryId: string, page: number) =>
  get<List<Goods>>(quotes + "products", { q, factoryId, page: String(page), pageSize: "10" });
export const createQuote = (inquiryId: string, lines: Line[], depositPercent: number, deliveryNote: string, remark: string) =>
  post<{ item: QuoteDetail }>(quotes + "create", { inquiryId, lines, depositPercent, deliveryNote, remark });
export const quoteDetail = async (id: string) => (await get<{ item: QuoteDetail }>(quotes + "detail", { id })).item;
export const changeQuote = (action: Action, body: { id: string; reason?: string; trackingNo?: string; progress?: Progress }) =>
  post<{ item: QuoteDetail }>(quotes + action, body);

// 报价单接口没有搜索参数。跨页搜索时逐页取齐，按编号去掉翻页期间产生的重复项。
export async function listQuotes(group: string, signal: AbortSignal) {
  const rows = new Map<string, Quote>();
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    const result = await get<List<Quote>>(quotes + "list", { group, page: String(page), pageSize: "100" });
    for (const row of result.items) rows.set(row.id, row);
    if (!result.items.length || page * result.pageSize >= result.total) return [...rows.values()];
  }
}
