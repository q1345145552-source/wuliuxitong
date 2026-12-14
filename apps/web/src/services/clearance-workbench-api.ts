/**
 * 系统后台「尾货清仓 → 询单工作台 / 账单 / 收款账户」用的接口（2026-12-14，尾货清仓第 74 轮）。
 * 后端：apps/api/src/modules/clearance/inquiry-routes.ts（第 72 轮）、bill-routes.ts（第 73 轮），文件头有完整清单。
 * ⚠️ 接口网址都是 /staff|admin/clearance-<名词>/<动作>，故意不放在 /staff/clearance/ 下 —— 那是页面网址。
 * ⚠️ 这些类型是手写的，TypeScript 不会去核对后端（CLAUDE.md #22）：后端 inquiries.ts 的 StaffInquiryItem / StaffInquiryMessage、
 *    bills.ts 的 StaffBillSummary / StaffBillDetail / PaymentAccountView 改了，回来同步改这里。
 * 失败时后端给的是中文原因，apiRequest 原样抛出来；页面按当前语言换（modules/clearance-admin/server-errors.ts）。
 */
import type { ClearanceStaffProductDetail } from "./clearance-admin-api";
import { apiBaseUrl, apiRequest } from "./core-api";

export type InquiryStatus = "open" | "following" | "billed" | "done" | "cancelled" | "expired";
export type BillStatus = "pending" | "confirmed" | "voided" | "expired";

export interface StaffInquiryItem {
  id: string;
  productId: string;
  productName: string;
  mainImageUrl: string | null;
  qty: number;
  unit: string;
  status: InquiryStatus;
  /** 冻结还剩几秒（进行中的才有） */
  frozenRemainingSec: number | null;
  unreadCount: number;
  createdAt: string;
  lastMessageAt: string | null;
  /** 客户唛头（= 账号） */
  clientMark: string;
  frozenUntil: string;
  extended: boolean;
  handler: { id: string; name: string; isMe: boolean } | null;
  claimedAt: string | null;
  closedAt: string | null;
  closeReason: string | null;
  /** 这件商品现在的标价（萨当）、起批量、可选数量（库存 − 全部冻结，含这张自己的）、状态（已删 = "deleted"）。所有客服都有 */
  unitPriceSatang: number;
  minOrderQty: number;
  availableQty: number;
  productStatus: string;
}

export interface StaffInquiryList { items: StaffInquiryItem[]; page: number; pageSize: number; total: number; serverTime: string }

export interface StaffInquiryMessage {
  id: string;
  kind: "text" | "bill" | "system";
  side: "client" | "cs" | "system";
  /** 是不是我发的（客服这边） */
  mine: boolean;
  content: string | null;
  imageUrl: string | null;
  billId: string | null;
  /** 系统提示的事件键：submitted / claimed / extended / cancelled / expired / bill_confirmed / bill_voided / bill_expired */
  event: string | null;
  createdAt: string;
  /** 客户发的是唛头，客服发的是那个同事的名字，系统提示是谁做的 */
  senderLabel: string | null;
}

export interface StaffInquiryMessages {
  inquiry: StaffInquiryItem | undefined;
  messages: StaffInquiryMessage[];
  hasMore: boolean;
  serverTime: string;
  peerReadAt: string | null;
}

export interface InquiryBadge { count: number; pendingClaim: number; withUnread: number; serverTime: string }

export interface BillLine {
  inquiryId: string;
  productId: string;
  productName: string;
  mainImageUrl: string | null;
  qty: number;
  unit: string;
  unitPriceSatang: number;
  subtotalSatang: number;
}

export interface PaymentAccountSnapshot { bankName: string; accountName: string; accountNo: string }

export interface StaffBillSummary {
  id: string;
  billNo: string;
  status: BillStatus;
  totalSatang: number;
  itemCount: number;
  firstProductName: string;
  firstImageUrl: string | null;
  confirmDeadline: string;
  confirmRemainingSec: number | null;
  createdAt: string;
  confirmedAt: string | null;
  paid: boolean;
  clientMark: string;
  voidedAt: string | null;
  voidReason: string | null;
  expiredAt: string | null;
  paidAt: string | null;
  createdByMe: boolean;
  voidedByMe: boolean;
  paidByMe: boolean;
  /** 只有 admin 拿得到 */
  createdBy?: string;
  createdByName?: string | null;
  voidedBy?: string | null;
  voidedByName?: string | null;
  paidBy?: string | null;
  paidByName?: string | null;
}

export interface StaffBillDetail extends StaffBillSummary { items: BillLine[]; paymentAccount: PaymentAccountSnapshot }

export interface StaffBillList { items: StaffBillSummary[]; page: number; pageSize: number; total: number; serverTime: string }

export interface PaymentAccountView extends PaymentAccountSnapshot {
  updatedAt: string;
  /** 只有 admin 拿得到 */
  updatedBy?: string;
  updatedByName?: string | null;
}

export interface BillCreateItem { inquiryId: string; qty: number; unitPriceSatang: number }

const jsonPost = { "Content-Type": "application/json" } as const;
const post = <T>(path: string, body: unknown) =>
  apiRequest<T>(`${apiBaseUrl()}${path}`, { method: "POST", headers: jsonPost, body: JSON.stringify(body) });
const get = <T>(path: string) => apiRequest<T>(`${apiBaseUrl()}${path}`);

/* 询单 */
export type InquiryListFilter = "active" | "all" | InquiryStatus;

export async function fetchStaffInquiries(status: InquiryListFilter, page = 1, pageSize = 100): Promise<StaffInquiryList> {
  return get<StaffInquiryList>(`/staff/clearance-inquiries/list?status=${status}&page=${page}&pageSize=${pageSize}`);
}

export async function fetchInquiryBadge(): Promise<InquiryBadge> {
  return get<InquiryBadge>("/staff/clearance-inquiries/badge");
}

/** 不带时间 = 最新 50 条；before = 更早的 50 条；since = 比它新的（后端往前多给 5 秒，页面按编号去重） */
export async function fetchInquiryMessages(id: string, opts: { before?: string; since?: string } = {}): Promise<StaffInquiryMessages> {
  const params = new URLSearchParams({ id });
  if (opts.before) params.set("before", opts.before);
  if (opts.since) params.set("since", opts.since);
  return get<StaffInquiryMessages>(`/staff/clearance-inquiries/messages?${params.toString()}`);
}

/** content、image 至少一样；image 的 base64 不带 data: 前缀 */
export async function sendInquiryMessage(id: string, body: { content?: string; image?: { mime: string; base64: string } }): Promise<StaffInquiryMessage> {
  return (await post<{ message: StaffInquiryMessage }>("/staff/clearance-inquiries/send", { id, ...body })).message;
}

export async function markInquiryRead(id: string, upTo?: string): Promise<void> {
  await post("/staff/clearance-inquiries/read", upTo ? { id, upTo } : { id });
}

export async function claimInquiry(id: string): Promise<StaffInquiryItem> {
  return (await post<{ item: StaffInquiryItem }>("/staff/clearance-inquiries/claim", { id })).item;
}

export async function extendInquiry(id: string): Promise<StaffInquiryItem> {
  return (await post<{ item: StaffInquiryItem }>("/staff/clearance-inquiries/extend", { id })).item;
}

export async function cancelInquiry(id: string, reason: string): Promise<StaffInquiryItem> {
  return (await post<{ item: StaffInquiryItem }>("/staff/clearance-inquiries/cancel", { id, reason })).item;
}

/** 这张询单那件商品的后台详情（只读，所有客服都能看；发布人 / 审核人只有 admin 拿得到）。带 productId 时后端核它是不是这张询单的商品 */
export async function fetchInquiryProduct(inquiryId: string, productId?: string): Promise<ClearanceStaffProductDetail> {
  const params = new URLSearchParams({ id: inquiryId });
  if (productId) params.set("productId", productId);
  return (await get<{ item: ClearanceStaffProductDetail }>(`/staff/clearance-inquiries/product?${params.toString()}`)).item;
}

/* 账单 */
export async function fetchStaffBills(query: { status: "all" | BillStatus; clientId?: string; inquiryId?: string; page?: number; pageSize?: number }): Promise<StaffBillList> {
  const params = new URLSearchParams({ status: query.status, page: String(query.page ?? 1), pageSize: String(query.pageSize ?? 100) });
  if (query.clientId) params.set("clientId", query.clientId);
  if (query.inquiryId) params.set("inquiryId", query.inquiryId);
  return get<StaffBillList>(`/staff/clearance-bills/list?${params.toString()}`);
}

export async function fetchStaffBill(id: string): Promise<StaffBillDetail> {
  return (await get<{ item: StaffBillDetail }>(`/staff/clearance-bills/detail?id=${encodeURIComponent(id)}`)).item;
}

export async function createBill(clientId: string, items: BillCreateItem[]): Promise<StaffBillDetail> {
  return (await post<{ item: StaffBillDetail }>("/staff/clearance-bills/create", { clientId, items })).item;
}

export async function voidBill(id: string, reason: string): Promise<StaffBillDetail> {
  return (await post<{ item: StaffBillDetail }>("/staff/clearance-bills/void", { id, reason })).item;
}

export async function markBillPaid(id: string): Promise<StaffBillDetail> {
  return (await post<{ item: StaffBillDetail }>("/staff/clearance-bills/mark-paid", { id })).item;
}

export async function unmarkBillPaid(id: string): Promise<StaffBillDetail> {
  return (await post<{ item: StaffBillDetail }>("/staff/clearance-bills/unmark-paid", { id })).item;
}

/* 收款账户 */
export async function fetchPaymentAccount(): Promise<PaymentAccountView | null> {
  return (await get<{ account: PaymentAccountView | null }>("/staff/clearance-payment-account/get")).account ?? null;
}

export async function updatePaymentAccount(input: PaymentAccountSnapshot): Promise<PaymentAccountView | null> {
  return (await post<{ account: PaymentAccountView | null }>("/admin/clearance-payment-account/update", input)).account ?? null;
}
