/**
 * 询单工作台、账单、收款账户页面的规则（尾货清仓第 74 轮）：标签怎么分、倒计时、搜索、出账单每一行怎么核和算、收款账户怎么核。
 * 不碰 React、不碰浏览器，scripts/test-clearance-workbench-pages.ts 直接测。
 * 数量规则、收款账户规则跟后端 apps/api/src/modules/clearance/inquiries.ts checkInquiryQty、bills.ts parsePaymentAccount 一致（测试里逐个对）。
 */
import type { ClearanceMsgKey } from "./messages";
import { PRICE_MAX_SATANG, QTY_MAX, parseBahtToSatang } from "./rules";

/* ────────────────────────── 跟后端一致的键和上限 ────────────────────────── */

export const INQUIRY_STATUSES = ["open", "following", "billed", "done", "cancelled", "expired"] as const;
export const INQUIRY_ACTIVE_STATUSES = ["open", "following", "billed"] as const;
export const BILL_STATUSES = ["pending", "confirmed", "voided", "expired"] as const;
export const INQUIRY_EVENTS = ["submitted", "claimed", "extended", "cancelled", "expired", "bill_confirmed", "bill_voided", "bill_expired"] as const;
/** 冻结剩不到这么久就标红（跟后端 INQUIRY_URGENT_MS 一样） */
export const INQUIRY_URGENT_MS = 2 * 60 * 60_000;
export const CANCEL_REASON_MAX = 500;
export const VOID_REASON_MAX = 500;
export const BILL_ITEMS_MAX = 20;
export const BILL_TOTAL_MAX_SATANG = 2_000_000_000;
export const BANK_NAME_MAX = 60;
export const ACCOUNT_NAME_MAX = 100;
export const ACCOUNT_NO_MAX = 30;
/** 跟客服对话一样：一条最多 2000 个字 */
export const CHAT_TEXT_MAX = 2000;

type InquiryStatus = (typeof INQUIRY_STATUSES)[number];
type BillStatus = (typeof BILL_STATUSES)[number];

const charCount = (s: string) => [...s].length;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/* ────────────────────────── 询单工作台：标签 ────────────────────────── */

/**
 * 左边的五个标签。前三个都从「进行中」那一份里分（一次请求，三个标签的数字也从这里数）；
 * 已成交单独一份；已取消和已超时合在一个标签里（两份合起来，最近结束的在前）。
 */
export const INQUIRY_TABS = ["open", "following", "billed", "done", "closed"] as const;
export type InquiryTab = (typeof INQUIRY_TABS)[number];

export function inquiryTabOf(status: string): InquiryTab {
  if (status === "open" || status === "following" || status === "billed" || status === "done") return status;
  return "closed";
}

export function isActiveInquiry(status: string): boolean {
  return (INQUIRY_ACTIVE_STATUSES as readonly string[]).includes(status);
}

/** 唛头或品名里有这几个字（不分大小写、去掉首尾空格）；空的就全给 */
export function matchesInquirySearch(item: { clientMark: string; productName: string }, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return item.clientMark.toLowerCase().includes(s) || item.productName.toLowerCase().includes(s);
}

export function matchesBillSearch(item: { billNo: string; clientMark: string }, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return item.billNo.toLowerCase().includes(s) || item.clientMark.toLowerCase().includes(s);
}

/** 已取消、已超时合在一起：最近结束的在前（没有结束时间的按最近有动静） */
export function mergeClosedInquiries<T extends { id: string; closedAt: string | null; lastMessageAt: string | null; createdAt: string }>(a: readonly T[], b: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const it of [...a, ...b]) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    out.push(it);
  }
  const key = (x: T) => Date.parse(x.closedAt ?? x.lastMessageAt ?? x.createdAt) || 0;
  return out.sort((x, y) => key(y) - key(x) || (x.id < y.id ? 1 : -1));
}

/* ────────────────────────── 倒计时 ────────────────────────── */

/** 冻结还剩多少毫秒（服务器时间差 skewMs = 服务器时间 − 本机时间，拉列表时记下） */
export function remainingMs(frozenUntil: string, nowMs: number, skewMs = 0): number {
  const until = Date.parse(frozenUntil);
  if (!Number.isFinite(until)) return 0;
  return Math.max(0, until - (nowMs + skewMs));
}

/** 剩不到 2 小时 = 红色 */
export function isUrgent(ms: number): boolean {
  return ms > 0 && ms < INQUIRY_URGENT_MS;
}

/** 倒计时的字：{ key, h, m }；到期了是 countdownOver。按分钟往下取整（不到 1 分钟显示 0 分） */
export function countdownParts(ms: number): { key: ClearanceMsgKey; h: number; m: number } {
  if (ms <= 0) return { key: "countdownOver", h: 0, m: 0 };
  const totalMin = Math.floor(ms / 60_000);
  return { key: "countdown", h: Math.floor(totalMin / 60), m: totalMin % 60 };
}

/* ────────────────────────── 询单：能做什么 ────────────────────────── */

export interface InquiryActions {
  /** 接单 / 接手 / 我在跟进（灰） */
  claim: "claim" | "takeover" | "mine" | null;
  extend: boolean;
  /** 延长过了：按钮灰并写明 */
  extendedAlready: boolean;
  cancel: boolean;
  /** 已出账单：取消、出账单都灰，写明要先作废账单 */
  billedLock: boolean;
  bill: boolean;
  /** 已成交、已取消、已超时：只能看 */
  readOnly: boolean;
}

export function inquiryActions(item: { status: string; extended: boolean; handler: { isMe: boolean } | null }, remaining: number): InquiryActions {
  const active = isActiveInquiry(item.status) && remaining > 0;
  if (!active) return { claim: null, extend: false, extendedAlready: item.extended, cancel: false, billedLock: false, bill: false, readOnly: true };
  const billed = item.status === "billed";
  return {
    claim: !item.handler ? "claim" : item.handler.isMe ? "mine" : "takeover",
    extend: !item.extended,
    extendedAlready: item.extended,
    cancel: !billed,
    billedLock: billed,
    bill: !billed,
    readOnly: false,
  };
}

export function checkReason(raw: string, max: number, emptyKey: ClearanceMsgKey, longKey: ClearanceMsgKey): { ok: true; reason: string } | { ok: false; error: ClearanceMsgKey } {
  const reason = raw.replace(/\r\n/g, "\n").trim();
  if (!reason) return { ok: false, error: emptyKey };
  if (charCount(reason) > max) return { ok: false, error: longKey };
  return { ok: true, reason };
}

/* ────────────────────────── 出账单 ────────────────────────── */

/**
 * 数量规则（跟后端 checkInquiryQty 一字不差地对上，测试里逐条比）：返回 null = 可以，否则是词条键 + 数字。
 * 可选数量小于起批量时只能等于可选数量（一次买走剩下的全部）。
 */
export function checkQty(qty: number, minOrderQty: number, available: number): { key: ClearanceMsgKey; n?: number } | null {
  if (!Number.isInteger(qty) || qty <= 0) return { key: "vQtyInvalid" };
  if (available <= 0) return { key: "vNoneAvailable" };
  if (available < minOrderQty) return qty === available ? null : { key: "vMustTakeAll", n: available };
  if (qty < minOrderQty) return { key: "vBelowMin", n: minOrderQty };
  if (qty > available) return { key: "vOverAvailable", n: available };
  return null;
}

/** 出账单面板的一行。product = 询单里带的这件商品现在的标价、起批量、可选数量（所有客服都有，第 74 轮补的接口） */
export interface BillRowInput {
  inquiryId: string;
  /** 询单原来的数量 */
  originalQty: number;
  qty: string;
  price: string;
  product: { unitPriceSatang: number; minOrderQty: number; availableQty: number };
}

export type BillRowCheck =
  | { ok: true; qty: number; unitPriceSatang: number; subtotalSatang: number }
  | { ok: false; field: "qty" | "price"; key: ClearanceMsgKey; n?: number };

/** 一行：数量是正整数；改过的数量按起批量规则核（可选数量 = 商品现在可选 + 这张询单自己冻结的）；单价大于 0、最多两位小数 */
export function checkBillRow(row: BillRowInput): BillRowCheck {
  const qtyText = row.qty.trim().replace(/,/g, "");
  if (!/^\d{1,12}$/.test(qtyText) || Number(qtyText) <= 0) return { ok: false, field: "qty", key: "vQtyInvalid" };
  const qty = Number(qtyText);
  if (qty > QTY_MAX) return { ok: false, field: "qty", key: "vQtyMax" };
  if (qty !== row.originalQty) {
    const issue = checkQty(qty, row.product.minOrderQty, row.product.availableQty + row.originalQty);
    if (issue) return { ok: false, field: "qty", ...issue };
  }
  const price = parseBahtToSatang(row.price);
  if (price === null || price <= 0) return { ok: false, field: "price", key: "vPrice" };
  if (price > PRICE_MAX_SATANG) return { ok: false, field: "price", key: "vPriceMax" };
  return { ok: true, qty, unitPriceSatang: price, subtotalSatang: qty * price };
}

/** 勾上的几行 → 总价；有一行不对就不算总价（null），另外给第一处错 */
export function billTotal(rows: readonly BillRowInput[]): { total: number | null; first: (BillRowCheck & { ok: false }) & { inquiryId: string } | null; overMax: boolean } {
  let total = 0;
  for (const r of rows) {
    const c = checkBillRow(r);
    if (!c.ok) return { total: null, first: { ...c, inquiryId: r.inquiryId }, overMax: false };
    total += c.subtotalSatang;
  }
  return { total, first: null, overMax: total > BILL_TOTAL_MAX_SATANG };
}

/**
 * 可以和当前询单一起出单的：同一个客户、跟进中或待接单、没到期（不在别的待确认账单里的询单状态就不会是 billed）。
 * 当前这张排第一，其余按提交时间。
 */
export function billCandidates<T extends { id: string; clientMark: string; status: string; frozenUntil: string; createdAt: string }>(
  items: readonly T[], current: T, nowMs: number, skewMs = 0,
): T[] {
  const ok = (x: T) => x.clientMark === current.clientMark && (x.status === "open" || x.status === "following") && remainingMs(x.frozenUntil, nowMs, skewMs) > 0;
  const others = items.filter((x) => x.id !== current.id && ok(x)).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return [current, ...others];
}

/* ────────────────────────── 账单 ────────────────────────── */

export const BILL_TABS = BILL_STATUSES;

export interface BillActions {
  void: boolean;
  /** 已记收款：作废灰，写明要先撤销 */
  voidBlockedByPaid: boolean;
  /** 已确认的作废前要多提示一句「数量会退回库存、商品会重新上架」 */
  voidWarnStock: boolean;
  markPaid: boolean;
  unmarkPaid: boolean;
}

export function billActions(b: { status: string; paid: boolean }): BillActions {
  const s = b.status as BillStatus;
  return {
    void: (s === "pending" || s === "confirmed") && !b.paid,
    voidBlockedByPaid: s === "confirmed" && b.paid,
    voidWarnStock: s === "confirmed",
    markPaid: s === "confirmed" && !b.paid,
    unmarkPaid: s === "confirmed" && b.paid,
  };
}

/** 出单人：admin 看名字；员工只看得到「我」还是「同事」（后端不给员工名字） */
export function billCreatorLabel(b: { createdByMe: boolean; createdByName?: string | null; createdBy?: string }, isAdmin: boolean): { key: ClearanceMsgKey } | { name: string } {
  if (isAdmin && b.createdByName !== undefined) return { name: b.createdByName || b.createdBy || "" };
  return { key: b.createdByMe ? "byMe" : "byColleague" };
}

/* ────────────────────────── 收款账户 ────────────────────────── */

export interface AccountForm { bankName: string; accountName: string; accountNo: string }

/** 跟后端 parsePaymentAccount 一样的顺序和规矩 */
export function checkAccountForm(f: AccountForm): { ok: true; value: AccountForm } | { ok: false; field: keyof AccountForm; key: ClearanceMsgKey } {
  const bankName = f.bankName.trim();
  const accountName = f.accountName.trim();
  const accountNo = f.accountNo.trim();
  if (!bankName) return { ok: false, field: "bankName", key: "vBankName" };
  if (charCount(bankName) > BANK_NAME_MAX) return { ok: false, field: "bankName", key: "vBankNameLong" };
  if (!accountName) return { ok: false, field: "accountName", key: "vAccountName" };
  if (charCount(accountName) > ACCOUNT_NAME_MAX) return { ok: false, field: "accountName", key: "vAccountNameLong" };
  if (CONTROL_RE.test(bankName)) return { ok: false, field: "bankName", key: "vAccountLine" };
  if (CONTROL_RE.test(accountName)) return { ok: false, field: "accountName", key: "vAccountLine" };
  if (!accountNo) return { ok: false, field: "accountNo", key: "vAccountNo" };
  if (!/^[0-9 -]+$/.test(accountNo) || !/[0-9]/.test(accountNo)) return { ok: false, field: "accountNo", key: "vAccountNoChars" };
  if (accountNo.length > ACCOUNT_NO_MAX) return { ok: false, field: "accountNo", key: "vAccountNoLong" };
  return { ok: true, value: { bankName, accountName, accountNo } };
}

export function sameAccount(a: AccountForm | null, b: AccountForm): boolean {
  return !!a && a.bankName.trim() === b.bankName.trim() && a.accountName.trim() === b.accountName.trim() && a.accountNo.trim() === b.accountNo.trim();
}

/* ────────────────────────── 对话 ────────────────────────── */

/** 把新取到的消息并进已有的（按编号去重、按时间排；since 会往前多给 5 秒） */
export function mergeMessages<T extends { id: string; createdAt: string }>(have: readonly T[], incoming: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const m of have) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function isInquiryEvent(e: string | null): e is (typeof INQUIRY_EVENTS)[number] {
  return !!e && (INQUIRY_EVENTS as readonly string[]).includes(e);
}

export function isInquiryStatus(s: string): s is InquiryStatus {
  return (INQUIRY_STATUSES as readonly string[]).includes(s);
}

// 两个工作台共用。客户只展示唛头，跟进人和产品分别要求员工、产品字段。
export function handlerText(handler: { name: string; isMe: boolean } | null, t: (key: ClearanceMsgKey, vars?: Record<string, string>) => string) {
  return handler ? t("handlerIs", { name: handler.isMe ? t("me") : handler.name }) : t("noHandler");
}

export function productName(item: { name: string; unit: string; id: string }) {
  return item.name;
}
