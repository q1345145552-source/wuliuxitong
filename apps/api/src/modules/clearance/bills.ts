/**
 * 尾货采购账单、公司收款账户（2026-12-14，尾货清仓第 73 轮）。需求见 开发队列/需求定稿_尾货清仓.md、73_后台尾货采购账单接口.md。
 *
 * 规矩：
 *   · 出账单（staff、admin；公司只从登录信息里取）：带一个客户的一张或多张询单，每张带数量和单价（不带就用询单的数量、商品现在的标价）。
 *     询单必须是这个客户的、状态 open / following、冻结没到期、不在别的待确认账单里。
 *     数量可以改：改多了按商品锁里重新算可选数量（库存 − 冻结 + 这张询单自己原来冻结的），不够就拒；改少了多出来的马上解冻（询单数量跟着改）。
 *     改后的数量照样走 checkInquiryQty（剩下不够起批量时只能等于全部剩余）。单价必须大于 0。收款账户还没填时拒绝。
 *     成功后：账单号 DHC-年月日-三位流水（按泰国日期，每家公司每天从 001 起）；小计 = 数量 × 单价、总价 = 小计之和（萨当整数）；
 *     确认截止时间 = 所含询单里最早的冻结到期时间；所含询单变成 billed；每张询单的对话里写一条账单卡片（kind = bill，带账单编号，content = 账单号）。
 *     品名、主图、收款账户出单时抄一份存进账单，以后商品、账户改了不影响已出的账单。
 *   · 客户（只给 client）：看自己的账单列表 / 详情；确认（只有待确认、截止时间没过的）：按商品锁扣库存、询单变 done、账单变 confirmed、
 *     库存变 0 的上架商品走 products.ts 的 offlineIfSoldOut（卖完下架）。任何一步不成立就整张不确认（一个事务）。重复确认不报错也不重复扣。
 *     客户不能自己取消或作废账单。
 *   · 作废（staff、admin，必须写原因）：待确认的 → 所含询单回到 following，冻结照原来的到期时间继续算；
 *     已确认的（确认了不付款）→ 每件商品库存加回账单里的数量，因为卖完自动下架的重新上架（其他原因下架的保持下架），所含询单变成 cancelled
 *     （原因记「账单作废：…」）；已记收款的要先撤销收款记录。已作废、已失效的再作废不报错、什么都不改。每张询单的对话里写一条系统提示 bill_voided。
 *   · 失效：确认截止时间过了还是 pending 的，读的时候就当 expired（不能确认）；每分钟的扫描（inquiry-expiry.ts）真的改成 expired、
 *     所含询单：冻结已到期的照第 72 轮超时（expireInquiryLocked），没到期的回到 following；每张询单写一条系统提示 bill_expired。重复扫不重复写。
 *   · 记收款（staff、admin）：只有已确认的能记，只是一条记录，系统不经手钱；可以撤销，撤销也写审计。
 *   · 收款账户：只有 admin 能改（银行名、户名、账号都必填，账号只收数字、空格和横线，最多 30 个字符），staff、admin 能读。每次改写审计，记改前改后。
 *
 * 系统提示的事件键（存在 system 消息的 content 里；页面按键翻成泰语 / 中文）：bill_confirmed、bill_voided、bill_expired（第 72 轮那几个见 inquiries.ts）。
 *
 * 排队（common.ts）：出账单 → 商品锁（排序）→ 询单锁（排序）→ 账单号锁；确认 / 作废 / 失效 → 商品锁（排序）→ 询单锁（排序）→ 账单锁；
 *   记收款 / 撤销只拿账单锁；改收款账户只拿收款账户锁。拿到锁以后重读再判（CLAUDE.md 第 28 条）。
 * 每个真的改了数据的操作在 audit_logs 写审计（账单 resourceType = ClearanceBill；询单 = ClearanceInquiry；商品库存 = ClearanceProduct；
 *   收款账户 = ClearancePaymentAccount）。被拒的、没改动的不写。
 * 跟钱包、余额、充值、财务、bills 这些表没有任何关系，一行都不碰，也不扣客户余额。不做账单图片（第 76 轮）。
 * 手机推送（第 77 轮，push.ts）：出账单、作废账单、账单失效连带询单超时，改动提交以后各推一条给客户（分类 chatReply）。
 * 第 99 轮 尾货客户上传（settlements.ts）：客户确认时，同一个事务里给每一行「商品有卖家」的明细建一条卖家结算记录（按那一刻的卖家价）；
 *   作废已确认的账单：有「已转卖家」的结算记录就拒（先撤销），否则这张账单的结算记录一起作废。账单本身的字段、接口返回一样不变。
 *   卖完下架的客户上传商品因作废要重新上架时，对外价低于卖家价（下架期间卖家改高了卖家价）的不重新上架（保持下架，等卖家重新提交审核）。
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { canSeeOperatorIdentity } from "../core/operator-visibility";
import { logger } from "../core/logger";
import {
  AUDIT_BILL, AUDIT_INQUIRY, AUDIT_PAYMENT_ACCOUNT, AUDIT_PRODUCT, BILL_STATUSES, MSG, PRICE_MAX_SATANG, QTY_MAX, charCount, hasControlChar, isOneOf,
  lockClearanceBill, lockClearanceBillNo, lockClearanceInquiry, lockClearancePaymentAccount, lockClearanceProduct, parseId, parsePaging, safeImageUrl,
  writeClearanceAudit, type BillStatus, type ClearanceActor, type Parsed, type Tx,
} from "./common";
import { INQUIRY_MSG, checkInquiryQty, effectiveInquiryStatus, expireInquiryLocked, publishInquiryChange, type InquiryActor } from "./inquiries";
import { getFrozenQuantity, offlineIfSoldOut } from "./products";
import { notifyBillCreated, notifyBillVoided, notifyInquiriesExpired } from "./push";
import { notifySeller } from "./seller-notify";
import { assertNoTransferredLocked, createSettlementsLocked, voidSettlementsLocked, type CreatedSettlements } from "./settlements";

/* ══════════════════════════ 常量和提示 ══════════════════════════ */

/** 一张账单最多几张询单 */
export const BILL_ITEMS_MAX = 20;
/** 一张账单（和每一行）的金额上限：2000 万泰铢 = 20 亿萨当（PostgreSQL integer 装得下） */
export const BILL_TOTAL_MAX_SATANG = 2_000_000_000;
export const VOID_REASON_MAX = 500;
export const BANK_NAME_MAX = 60;
export const ACCOUNT_NAME_MAX = 100;
export const ACCOUNT_NO_MAX = 30;
/** 账号只收数字、空格和横线（至少要有一个数字） */
export const ACCOUNT_NO_RE = /^[0-9 -]+$/;
export const BILL_NO_PREFIX = "DHC";
/** 泰国时间 = UTC + 7（没有夏令时）：账单号里的日期按它算 */
const THAI_OFFSET_MS = 7 * 60 * 60_000;
export const CLIENT_BILL_PAGE_DEFAULT = 20;
export const CLIENT_BILL_PAGE_MAX = 50;
export const STAFF_BILL_PAGE_DEFAULT = 30;
export const STAFF_BILL_PAGE_MAX = 100;

/** 账单相关的系统提示事件键（存在询单对话 system 消息的 content 里） */
export const BILL_EVENTS = ["bill_confirmed", "bill_voided", "bill_expired"] as const;
export type BillEvent = (typeof BILL_EVENTS)[number];

export const BILL_MSG = {
  notFound: "找不到这张账单",
  missingId: "缺少账单编号",
  missingClient: "缺少客户编号",
  noItems: "请至少选一张询单",
  tooManyItems: `一张账单最多 ${BILL_ITEMS_MAX} 张询单`,
  badItem: "账单明细的格式不对",
  duplicateInquiry: "同一张询单不能重复放进账单",
  wrongClient: "账单里的询单必须都是这个客户的",
  inquiryBilled: "询单已在待确认的账单里，不能再出账单",
  inquiryExpired: "询单已超时，不能出账单",
  inquiryClosed: "询单已结束，不能出账单",
  priceInvalid: "单价必须大于 0（按萨当填整数）",
  priceMax: "单价最多 1000 万泰铢",
  totalMax: "账单金额最多 2000 万泰铢",
  noAccount: "请管理员先填写收款账户",
  voidReason: "请填写作废原因",
  voidReasonLong: `作废原因最多 ${VOID_REASON_MAX} 个字`,
  voidPaid: "已记收款的账单要先撤销收款记录，才能作废",
  confirmVoided: "这张账单已作废",
  confirmExpired: "这张账单已过确认期限，请联系客服重新出账单",
  confirmChanged: "账单里的询单已经变了，请联系客服",
  confirmStock: "有商品库存不够，这张账单确认不了，请联系客服",
  payNotConfirmed: "只有已确认的账单能记收款",
  badStatus: "状态筛选不对",
  bankName: "请填写银行名",
  bankNameLong: `银行名最多 ${BANK_NAME_MAX} 个字`,
  accountName: "请填写户名",
  accountNameLong: `户名最多 ${ACCOUNT_NAME_MAX} 个字`,
  accountNo: "请填写账号",
  accountNoChars: "账号只能填数字、空格和横线",
  accountNoLong: `账号最多 ${ACCOUNT_NO_MAX} 个字符`,
  accountNewline: "银行名、户名不能换行",
} as const;

/* ══════════════════════════ 小工具 ══════════════════════════ */

/** 泰国日期 YYYYMMDD */
export function thaiDateKey(d: Date): string {
  return new Date(d.getTime() + THAI_OFFSET_MS).toISOString().slice(0, 10).replace(/-/g, "");
}

/** 账单号 DHC-年月日-三位流水（超过 999 照样往上数，位数跟着变多） */
export function formatBillNo(dateKey: string, seq: number): string {
  return `${BILL_NO_PREFIX}-${dateKey}-${String(seq).padStart(3, "0")}`;
}

/** 读的时候的状态：待确认、截止时间已过 = 已失效 */
export function effectiveBillStatus(row: { status: string; confirmDeadline: Date }, now: Date): BillStatus {
  if (row.status === "pending" && row.confirmDeadline.getTime() <= now.getTime()) return "expired";
  return isOneOf(BILL_STATUSES, row.status) ? row.status : "expired";
}

/** 确认还剩几秒（只有读出来还是待确认的才有） */
export function confirmRemainingSec(row: { status: string; confirmDeadline: Date }, now: Date): number | null {
  if (effectiveBillStatus(row, now) !== "pending") return null;
  return Math.max(0, Math.floor((row.confirmDeadline.getTime() - now.getTime()) / 1000));
}

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byBillId = (a: { id: string }, b: { id: string }) => byId(a.id, b.id);

/* ══════════════════════════ 读请求 ══════════════════════════ */

export interface BillCreateItemInput { inquiryId: string; qty: number | null; unitPriceSatang: number | null }
export interface BillCreateInput { clientId: string; items: BillCreateItemInput[] }

/** 出账单 { clientId, items: [{ inquiryId, qty?, unitPriceSatang? }] }：数量、单价不带就用询单的数量、商品现在的标价 */
export function parseBillCreate(body: unknown): Parsed<BillCreateInput> {
  const b = (body ?? {}) as Record<string, unknown>;
  const clientId = parseId(b.clientId);
  if (!clientId) return { error: BILL_MSG.missingClient };
  if (!Array.isArray(b.items) || b.items.length === 0) return { error: BILL_MSG.noItems };
  if (b.items.length > BILL_ITEMS_MAX) return { error: BILL_MSG.tooManyItems };
  const items: BillCreateItemInput[] = [];
  const seen = new Set<string>();
  for (const raw of b.items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: BILL_MSG.badItem };
    const it = raw as Record<string, unknown>;
    const inquiryId = parseId(it.inquiryId);
    if (!inquiryId) return { error: "缺少询单编号" };
    if (seen.has(inquiryId)) return { error: BILL_MSG.duplicateInquiry };
    seen.add(inquiryId);
    let qty: number | null = null;
    if (it.qty !== undefined && it.qty !== null) {
      if (!isInt(it.qty) || it.qty <= 0) return { error: INQUIRY_MSG.qtyInvalid };
      if (it.qty > QTY_MAX) return { error: `数量最多 ${QTY_MAX}` };
      qty = it.qty;
    }
    let unitPriceSatang: number | null = null;
    if (it.unitPriceSatang !== undefined && it.unitPriceSatang !== null) {
      if (!isInt(it.unitPriceSatang) || it.unitPriceSatang <= 0) return { error: BILL_MSG.priceInvalid };
      if (it.unitPriceSatang > PRICE_MAX_SATANG) return { error: BILL_MSG.priceMax };
      unitPriceSatang = it.unitPriceSatang;
    }
    items.push({ inquiryId, qty, unitPriceSatang });
  }
  return { clientId, items };
}

export function parseBillIdOnly(body: unknown): Parsed<{ id: string }> {
  const id = parseId(((body ?? {}) as Record<string, unknown>).id);
  return id ? { id } : { error: BILL_MSG.missingId };
}

/** 作废 { id, reason }：原因必填（去掉首尾空格后不能空），最多 500 字 */
export function parseBillVoid(body: unknown): Parsed<{ id: string; reason: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: BILL_MSG.missingId };
  const reason = typeof b.reason === "string" ? b.reason.replace(/\r\n/g, "\n").trim() : "";
  if (!reason) return { error: BILL_MSG.voidReason };
  if (charCount(reason) > VOID_REASON_MAX) return { error: BILL_MSG.voidReasonLong };
  return { id, reason };
}

export interface PaymentAccountInput { bankName: string; accountName: string; accountNo: string }

/** 收款账户 { bankName, accountName, accountNo }：都必填；银行名、户名一行字；账号只收数字、空格和横线，最多 30 个字符 */
export function parsePaymentAccount(body: unknown): Parsed<PaymentAccountInput> {
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const bankName = str(b.bankName);
  const accountName = str(b.accountName);
  const accountNo = str(b.accountNo);
  if (!bankName) return { error: BILL_MSG.bankName };
  if (charCount(bankName) > BANK_NAME_MAX) return { error: BILL_MSG.bankNameLong };
  if (!accountName) return { error: BILL_MSG.accountName };
  if (charCount(accountName) > ACCOUNT_NAME_MAX) return { error: BILL_MSG.accountNameLong };
  if (hasControlChar(bankName) || hasControlChar(accountName)) return { error: BILL_MSG.accountNewline };
  if (!accountNo) return { error: BILL_MSG.accountNo };
  if (!ACCOUNT_NO_RE.test(accountNo) || !/[0-9]/.test(accountNo)) return { error: BILL_MSG.accountNoChars };
  if (accountNo.length > ACCOUNT_NO_MAX) return { error: BILL_MSG.accountNoLong };
  return { bankName, accountName, accountNo };
}

/** 客户的列表按这几组分开：pending 待确认、confirmed 已确认、closed 已作废和已失效、all 全部（默认） */
export type ClientBillGroup = "all" | "pending" | "confirmed" | "closed";
const CLIENT_GROUPS: readonly string[] = ["all", "pending", "confirmed", "closed"];

export function parseClientBillQuery(query: Record<string, string | undefined>): Parsed<{ group: ClientBillGroup; page: number; pageSize: number }> {
  const raw = query.status === undefined || query.status === "" ? "all" : query.status;
  if (!CLIENT_GROUPS.includes(raw)) return { error: BILL_MSG.badStatus };
  return { group: raw as ClientBillGroup, ...parsePaging(query, CLIENT_BILL_PAGE_DEFAULT, CLIENT_BILL_PAGE_MAX) };
}

export type StaffBillFilter = "all" | BillStatus;
const STAFF_FILTERS: readonly string[] = ["all", ...BILL_STATUSES];

/** 客服的列表：?status=all|pending|confirmed|voided|expired&clientId=&inquiryId=&page=&pageSize= */
export function parseStaffBillQuery(query: Record<string, string | undefined>): Parsed<{ status: StaffBillFilter; clientId: string | null; inquiryId: string | null; page: number; pageSize: number }> {
  const raw = query.status === undefined || query.status === "" ? "all" : query.status;
  if (!STAFF_FILTERS.includes(raw)) return { error: BILL_MSG.badStatus };
  const clientId = query.clientId ? parseId(query.clientId) : null;
  const inquiryId = query.inquiryId ? parseId(query.inquiryId) : null;
  return { status: raw as StaffBillFilter, clientId, inquiryId, ...parsePaging(query, STAFF_BILL_PAGE_DEFAULT, STAFF_BILL_PAGE_MAX) };
}

/* ══════════════════════════ 快照（审计用） ══════════════════════════ */

const BILL_SNAP_SELECT = {
  id: true, companyId: true, billNo: true, clientId: true, status: true, totalSatang: true, confirmDeadline: true, createdBy: true,
  confirmedAt: true, voidedAt: true, voidReason: true, voidedBy: true, expiredAt: true, paid: true, paidBy: true, paidAt: true,
  payBankName: true, payAccountName: true, payAccountNo: true,
} as const;
type BillSnapRow = Prisma.ClearanceBillGetPayload<{ select: typeof BILL_SNAP_SELECT }>;

function billSnapshot(r: BillSnapRow): Record<string, unknown> {
  return {
    billNo: r.billNo, clientId: r.clientId, status: r.status, totalSatang: r.totalSatang, confirmDeadline: r.confirmDeadline.toISOString(),
    createdBy: r.createdBy, confirmedAt: iso(r.confirmedAt), voidedAt: iso(r.voidedAt), voidReason: r.voidReason, voidedBy: r.voidedBy,
    expiredAt: iso(r.expiredAt), paid: r.paid, paidBy: r.paidBy, paidAt: iso(r.paidAt),
    payBankName: r.payBankName, payAccountName: r.payAccountName, payAccountNo: r.payAccountNo,
  };
}

const INQ_SNAP_SELECT = {
  id: true, companyId: true, clientId: true, productId: true, qty: true, status: true, frozenUntil: true, extended: true,
  claimedBy: true, closedAt: true, closeReason: true, cancelledBy: true,
} as const;
type InqSnapRow = Prisma.ClearanceInquiryGetPayload<{ select: typeof INQ_SNAP_SELECT }>;

function inquirySnapshot(r: InqSnapRow): Record<string, unknown> {
  return {
    clientId: r.clientId, productId: r.productId, qty: r.qty, status: r.status, frozenUntil: r.frozenUntil.toISOString(), extended: r.extended,
    claimedBy: r.claimedBy, closedAt: iso(r.closedAt), closeReason: r.closeReason, cancelledBy: r.cancelledBy,
  };
}

const PRODUCT_STOCK_SELECT = {
  id: true, name: true, stock: true, status: true, offlineReason: true, deletedAt: true,
  // 第 99 轮：作废重新上架前核「对外价不低于卖家价」（快照照旧只记库存、状态、下架原因）
  sellerId: true, sellerPriceSatang: true, unitPriceSatang: true,
} as const;
type ProductStockRow = Prisma.ClearanceProductGetPayload<{ select: typeof PRODUCT_STOCK_SELECT }>;
const productStockSnapshot = (p: ProductStockRow) => ({ stock: p.stock, status: p.status, offlineReason: p.offlineReason });

/** 在一张询单的对话里写一条（账单卡片或系统提示）。by = 谁做的（null = 每分钟扫描） */
async function writeBillMessage(
  tx: Tx, inquiry: { id: string; companyId: string }, msg: { kind: "bill" | "system"; content: string; billId: string },
  by: InquiryActor | ClearanceActor | null, at: Date,
): Promise<void> {
  const staffName = by && "staffName" in by ? by.staffName : "";
  await tx.clearanceInquiryMessage.create({
    data: {
      companyId: inquiry.companyId,
      inquiryId: inquiry.id,
      senderId: by ? by.userId : "system",
      senderRole: by ? by.role : "system",
      senderName: by && by.role !== "client" ? staffName || null : null,
      kind: msg.kind,
      content: msg.content,
      billId: msg.billId,
      createdAt: at,
    },
  });
  await tx.clearanceInquiry.update({ where: { id: inquiry.id }, data: { lastMessageAt: at } });
}

/* ══════════════════════════ 给出去的样子（逐个字段列出，CLAUDE.md 第 31 条） ══════════════════════════ */

export interface BillLineView {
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

export interface ClientBillSummary {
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
}

export interface ClientBillDetail extends ClientBillSummary {
  items: BillLineView[];
  paymentAccount: PaymentAccountSnapshot;
}

export interface StaffBillSummary extends ClientBillSummary {
  /** 客户唛头（= 账号；客户名字不给） */
  clientMark: string;
  voidedAt: string | null;
  voidReason: string | null;
  expiredAt: string | null;
  paidAt: string | null;
  /** 是不是我出的 / 我作废的 / 我记的收款（员工看不到别人是谁，只看得到是不是自己） */
  createdByMe: boolean;
  voidedByMe: boolean;
  paidByMe: boolean;
  /** 只给超级管理员（老板 09-15 规矩）：谁出的、谁作废的、谁记的收款 */
  createdBy?: string;
  createdByName?: string | null;
  voidedBy?: string | null;
  voidedByName?: string | null;
  paidBy?: string | null;
  paidByName?: string | null;
}

export interface StaffBillDetail extends StaffBillSummary {
  items: BillLineView[];
  paymentAccount: PaymentAccountSnapshot;
}

const LINE_SELECT = {
  inquiryId: true, productId: true, productName: true, mainImageUrl: true, qty: true, unit: true, unitPriceSatang: true, subtotalSatang: true, sortOrder: true,
} as const;

const VIEW_SELECT = {
  ...BILL_SNAP_SELECT, createdAt: true,
  items: { select: LINE_SELECT, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
} satisfies Prisma.ClearanceBillSelect;
type ViewRow = Prisma.ClearanceBillGetPayload<{ select: typeof VIEW_SELECT }>;

function lineView(l: ViewRow["items"][number]): BillLineView {
  return {
    inquiryId: l.inquiryId,
    productId: l.productId,
    productName: l.productName,
    mainImageUrl: safeImageUrl(l.mainImageUrl),
    qty: l.qty,
    unit: l.unit,
    unitPriceSatang: l.unitPriceSatang,
    subtotalSatang: l.subtotalSatang,
  };
}

function clientSummary(r: ViewRow, now: Date): ClientBillSummary {
  return {
    id: r.id,
    billNo: r.billNo,
    status: effectiveBillStatus(r, now),
    totalSatang: r.totalSatang,
    itemCount: r.items.length,
    firstProductName: r.items[0]?.productName ?? "",
    firstImageUrl: safeImageUrl(r.items[0]?.mainImageUrl),
    confirmDeadline: r.confirmDeadline.toISOString(),
    confirmRemainingSec: confirmRemainingSec(r, now),
    createdAt: r.createdAt.toISOString(),
    confirmedAt: iso(r.confirmedAt),
    paid: r.paid,
  };
}

const accountOf = (r: ViewRow): PaymentAccountSnapshot => ({ bankName: r.payBankName, accountName: r.payAccountName, accountNo: r.payAccountNo });

async function namesOf(companyId: string, ids: Array<string | null>): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (list.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { companyId, id: { in: list } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

function staffSummary(r: ViewRow, viewer: ClearanceActor, names: Map<string, string>, now: Date): StaffBillSummary {
  return {
    ...clientSummary(r, now),
    clientMark: r.clientId,
    voidedAt: iso(r.voidedAt),
    voidReason: r.voidReason,
    expiredAt: iso(r.expiredAt),
    paidAt: iso(r.paidAt),
    createdByMe: r.createdBy === viewer.userId,
    voidedByMe: !!r.voidedBy && r.voidedBy === viewer.userId,
    paidByMe: !!r.paidBy && r.paidBy === viewer.userId,
    ...(canSeeOperatorIdentity(viewer.role)
      ? {
        createdBy: r.createdBy,
        createdByName: names.get(r.createdBy) ?? null,
        voidedBy: r.voidedBy,
        voidedByName: r.voidedBy ? names.get(r.voidedBy) ?? null : null,
        paidBy: r.paidBy,
        paidByName: r.paidBy ? names.get(r.paidBy) ?? null : null,
      }
      : {}),
  };
}

async function staffNamesFor(viewer: ClearanceActor, rows: ViewRow[]): Promise<Map<string, string>> {
  if (!canSeeOperatorIdentity(viewer.role)) return new Map();
  return namesOf(viewer.companyId, rows.flatMap((r) => [r.createdBy, r.voidedBy, r.paidBy]));
}

/* ══════════════════════════ 收款账户 ══════════════════════════ */

export interface PaymentAccountView extends PaymentAccountSnapshot {
  updatedAt: string;
  /** 只给超级管理员：最后谁改的 */
  updatedBy?: string;
  updatedByName?: string | null;
}

export async function getPaymentAccount(viewer: ClearanceActor): Promise<PaymentAccountView | null> {
  const row = await prisma.clearancePaymentAccount.findUnique({ where: { companyId: viewer.companyId } });
  if (!row) return null;
  const names = canSeeOperatorIdentity(viewer.role) ? await namesOf(viewer.companyId, [row.updatedBy]) : new Map<string, string>();
  return {
    bankName: row.bankName,
    accountName: row.accountName,
    accountNo: row.accountNo,
    updatedAt: row.updatedAt.toISOString(),
    ...(canSeeOperatorIdentity(viewer.role) ? { updatedBy: row.updatedBy, updatedByName: names.get(row.updatedBy) ?? null } : {}),
  };
}

/** 改收款账户（只有 admin，路由那一步已经挡过）。跟原来一字不差就什么都不改、不写审计 */
export async function updatePaymentAccount(actor: ClearanceActor, input: PaymentAccountInput): Promise<PaymentAccountView | null> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearancePaymentAccount(tx, actor.companyId);
    const before = await tx.clearancePaymentAccount.findUnique({ where: { companyId: actor.companyId } });
    if (before && before.bankName === input.bankName && before.accountName === input.accountName && before.accountNo === input.accountNo) return;
    const after = before
      ? await tx.clearancePaymentAccount.update({ where: { companyId: actor.companyId }, data: { ...input, updatedBy: actor.userId } })
      : await tx.clearancePaymentAccount.create({ data: { companyId: actor.companyId, ...input, updatedBy: actor.userId } });
    const snap = (r: typeof after) => ({ bankName: r.bankName, accountName: r.accountName, accountNo: r.accountNo, updatedBy: r.updatedBy });
    await writeClearanceAudit(tx, actor, {
      action: before ? "UPDATE" : "CREATE", resourceType: AUDIT_PAYMENT_ACCOUNT, resourceId: after.id,
      before: before ? snap(before) : null, after: snap(after),
      remark: before ? "修改尾货收款账户" : "填写尾货收款账户",
    });
  }, { timeout: 30000, maxWait: 10000 });
  return getPaymentAccount(actor);
}

/* ══════════════════════════ 出账单 ══════════════════════════ */

/**
 * 出账单。先读出每张询单的商品编号（不会变），事务里：商品锁（排序）→ 询单锁（排序）→ 重读询单、核客户 / 状态 / 冻结 / 不在别的待确认账单里
 * → 核收款账户 → 读商品、核改过的数量（锁里数冻结）、算小计和总价 → 账单号锁 → 数当天流水 → 建账单和明细 → 询单变 billed、写账单卡片、写审计。
 */
export async function createBill(actor: InquiryActor, input: BillCreateInput): Promise<StaffBillDetail> {
  const ids = input.items.map((i) => i.inquiryId);
  const heads = await prisma.clearanceInquiry.findMany({ where: { id: { in: ids }, companyId: actor.companyId }, select: { id: true, productId: true } });
  if (heads.length !== ids.length) throw new BusinessError(INQUIRY_MSG.notFound, 404, "NOT_FOUND");
  const productOf = new Map(heads.map((h) => [h.id, h.productId]));

  const billId = await prisma.$transaction(async (tx: Tx) => {
    for (const productId of [...new Set(heads.map((h) => h.productId))].sort(byId)) {
      await lockClearanceProduct(tx, productId);
    }
    for (const inquiryId of [...ids].sort(byId)) {
      await lockClearanceInquiry(tx, inquiryId);
    }
    const now = new Date();
    const rows = await tx.clearanceInquiry.findMany({ where: { id: { in: ids }, companyId: actor.companyId }, select: INQ_SNAP_SELECT });
    const rowOf = new Map(rows.map((r) => [r.id, r]));
    for (const id of ids) {
      const row = rowOf.get(id);
      if (!row || row.productId !== productOf.get(id)) throw new BusinessError(INQUIRY_MSG.notFound, 404, "NOT_FOUND");
      if (row.clientId !== input.clientId) throw new BusinessError(BILL_MSG.wrongClient);
      const eff = effectiveInquiryStatus(row, now);
      if (eff === "billed") throw new BusinessError(BILL_MSG.inquiryBilled);
      if (eff === "expired") throw new BusinessError(BILL_MSG.inquiryExpired);
      if (eff !== "open" && eff !== "following") throw new BusinessError(BILL_MSG.inquiryClosed);
    }
    const inPending = await tx.clearanceBillItem.findFirst({ where: { inquiryId: { in: ids }, bill: { status: "pending" } }, select: { id: true } });
    if (inPending) throw new BusinessError(BILL_MSG.inquiryBilled);

    const account = await tx.clearancePaymentAccount.findUnique({ where: { companyId: actor.companyId } });
    if (!account) throw new BusinessError(BILL_MSG.noAccount);

    const products = await tx.clearanceProduct.findMany({
      where: { id: { in: [...new Set(heads.map((h) => h.productId))] }, companyId: actor.companyId, deletedAt: null },
      select: {
        id: true, name: true, unit: true, unitPriceSatang: true, minOrderQty: true, stock: true,
        images: { select: { imagePath: true }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }], take: 1 },
      },
    });
    const productById = new Map(products.map((p) => [p.id, p]));

    const lines: Array<{ row: InqSnapRow; qty: number; unitPriceSatang: number; subtotalSatang: number; product: (typeof products)[number]; productName: string }> = [];
    let total = 0;
    for (const item of input.items) {
      const row = rowOf.get(item.inquiryId)!;
      const p = productById.get(row.productId);
      if (!p) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
      const qty = item.qty ?? row.qty;
      if (qty !== row.qty) {
        // 锁里数冻结：这张询单自己原来冻结的那部分也算进可选数量（改多、改少都按同一个规矩核）
        const frozen = await getFrozenQuantity(tx, actor.companyId, p.id, now);
        const available = Math.max(0, p.stock - frozen + row.qty);
        const issue = checkInquiryQty(qty, p.minOrderQty, available);
        if (issue) throw new BusinessError(issue);
      }
      const unitPriceSatang = item.unitPriceSatang ?? p.unitPriceSatang;
      const subtotalSatang = qty * unitPriceSatang;
      total += subtotalSatang;
      if (subtotalSatang > BILL_TOTAL_MAX_SATANG || total > BILL_TOTAL_MAX_SATANG) throw new BusinessError(BILL_MSG.totalMax);
      lines.push({ row, qty, unitPriceSatang, subtotalSatang, product: p, productName: p.name });
    }
    const deadline = new Date(Math.min(...lines.map((l) => l.row.frozenUntil.getTime())));

    await lockClearanceBillNo(tx, actor.companyId);
    const dateKey = thaiDateKey(now);
    const prefix = `${BILL_NO_PREFIX}-${dateKey}-`;
    const sameDay = await tx.clearanceBill.findMany({ where: { companyId: actor.companyId, billNo: { startsWith: prefix } }, select: { billNo: true } });
    const seq = sameDay.reduce((max, b) => Math.max(max, Number(b.billNo.slice(prefix.length)) || 0), 0) + 1;
    const billNo = formatBillNo(dateKey, seq);

    const bill = await tx.clearanceBill.create({
      data: {
        companyId: actor.companyId, billNo, clientId: input.clientId, status: "pending", totalSatang: total, confirmDeadline: deadline,
        createdBy: actor.userId, createdAt: now,
        payBankName: account.bankName, payAccountName: account.accountName, payAccountNo: account.accountNo,
        items: {
          create: lines.map((l, i) => ({
            inquiryId: l.row.id, productId: l.product.id, qty: l.qty, unitPriceSatang: l.unitPriceSatang, unit: l.product.unit,
            subtotalSatang: l.subtotalSatang, productName: l.productName, mainImageUrl: safeImageUrl(l.product.images[0]?.imagePath), sortOrder: i + 1,
          })),
        },
      },
      select: BILL_SNAP_SELECT,
    });

    for (const l of lines) {
      const after = await tx.clearanceInquiry.update({
        where: { id: l.row.id }, data: { status: "billed", qty: l.qty }, select: INQ_SNAP_SELECT,
      });
      await writeBillMessage(tx, l.row, { kind: "bill", content: billNo, billId: bill.id }, actor, now);
      await writeClearanceAudit(tx, actor, {
        action: "BILL", resourceType: AUDIT_INQUIRY, resourceId: l.row.id, before: inquirySnapshot(l.row), after: { ...inquirySnapshot(after), billId: bill.id, billNo },
        remark: l.qty === l.row.qty ? `出账单 ${billNo}` : `出账单 ${billNo}，数量 ${l.row.qty} 改成 ${l.qty}`,
      });
    }
    await writeClearanceAudit(tx, actor, {
      action: "CREATE", resourceType: AUDIT_BILL, resourceId: bill.id, before: null,
      after: {
        ...billSnapshot(bill),
        items: lines.map((l) => ({
          inquiryId: l.row.id, productId: l.product.id, qtyBefore: l.row.qty, qty: l.qty, listPriceSatang: l.product.unitPriceSatang,
          unitPriceSatang: l.unitPriceSatang, subtotalSatang: l.subtotalSatang,
        })),
      },
      remark: `出采购账单 ${billNo}（${lines.length} 张询单）`,
    });
    return bill.id;
  }, { timeout: 30000, maxWait: 10000 });
  // 第 77 轮：出单提交成功 → 给客户推「客服出了账单，请确认」
  notifyBillCreated(billId);
  return getStaffBill(actor, billId);
}

/* ══════════════════════════ 读 ══════════════════════════ */

async function loadViewRows(where: Prisma.ClearanceBillWhereInput, paging?: { page: number; pageSize: number }): Promise<ViewRow[]> {
  return prisma.clearanceBill.findMany({
    where, select: VIEW_SELECT, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...(paging ? { skip: (paging.page - 1) * paging.pageSize, take: paging.pageSize } : {}),
  });
}

function clientGroupWhere(group: ClientBillGroup, now: Date): Prisma.ClearanceBillWhereInput {
  switch (group) {
    case "pending": return { status: "pending", confirmDeadline: { gt: now } };
    case "confirmed": return { status: "confirmed" };
    case "closed": return { OR: [{ status: { in: ["voided", "expired"] } }, { status: "pending", confirmDeadline: { lte: now } }] };
    default: return {};
  }
}

function staffStatusWhere(status: StaffBillFilter, now: Date): Prisma.ClearanceBillWhereInput {
  switch (status) {
    case "pending": return { status: "pending", confirmDeadline: { gt: now } };
    case "expired": return { OR: [{ status: "expired" }, { status: "pending", confirmDeadline: { lte: now } }] };
    case "confirmed": case "voided": return { status };
    default: return {};
  }
}

/** 客户自己的账单（按组分开；另外给每一组有几张） */
export async function listClientBills(actor: ClearanceActor, q: { group: ClientBillGroup; page: number; pageSize: number }) {
  const now = new Date();
  const mine: Prisma.ClearanceBillWhereInput = { companyId: actor.companyId, clientId: actor.userId };
  const [rows, total, pending, confirmed, closed] = await Promise.all([
    loadViewRows({ AND: [mine, clientGroupWhere(q.group, now)] }, q),
    prisma.clearanceBill.count({ where: { AND: [mine, clientGroupWhere(q.group, now)] } }),
    prisma.clearanceBill.count({ where: { AND: [mine, clientGroupWhere("pending", now)] } }),
    prisma.clearanceBill.count({ where: { AND: [mine, clientGroupWhere("confirmed", now)] } }),
    prisma.clearanceBill.count({ where: { AND: [mine, clientGroupWhere("closed", now)] } }),
  ]);
  return {
    items: rows.map((r) => clientSummary(r, now)), page: q.page, pageSize: q.pageSize, total,
    counts: { pending, confirmed, closed }, serverTime: now.toISOString(),
  };
}

/** 客户看一张：别人的、别家公司的一律「找不到」 */
export async function getClientBill(actor: ClearanceActor, id: string): Promise<ClientBillDetail> {
  const r = await prisma.clearanceBill.findFirst({ where: { id, companyId: actor.companyId, clientId: actor.userId }, select: VIEW_SELECT });
  if (!r) throw new BusinessError(BILL_MSG.notFound, 404, "NOT_FOUND");
  return { ...clientSummary(r, new Date()), items: r.items.map(lineView), paymentAccount: accountOf(r) };
}

/** 客服的账单列表（本公司；按状态、客户、询单筛） */
export async function listStaffBills(actor: ClearanceActor, q: { status: StaffBillFilter; clientId: string | null; inquiryId: string | null; page: number; pageSize: number }) {
  const now = new Date();
  const where: Prisma.ClearanceBillWhereInput = {
    AND: [
      { companyId: actor.companyId },
      staffStatusWhere(q.status, now),
      q.clientId ? { clientId: q.clientId } : {},
      q.inquiryId ? { items: { some: { inquiryId: q.inquiryId } } } : {},
    ],
  };
  const [rows, total] = await Promise.all([loadViewRows(where, q), prisma.clearanceBill.count({ where })]);
  const names = await staffNamesFor(actor, rows);
  return { items: rows.map((r) => staffSummary(r, actor, names, now)), page: q.page, pageSize: q.pageSize, total, serverTime: now.toISOString() };
}

export async function getStaffBill(actor: ClearanceActor, id: string): Promise<StaffBillDetail> {
  const r = await prisma.clearanceBill.findFirst({ where: { id, companyId: actor.companyId }, select: VIEW_SELECT });
  if (!r) throw new BusinessError(BILL_MSG.notFound, 404, "NOT_FOUND");
  const names = await staffNamesFor(actor, [r]);
  return { ...staffSummary(r, actor, names, new Date()), items: r.items.map(lineView), paymentAccount: accountOf(r) };
}

/* ══════════════════════════ 确认、作废、失效（都要商品锁 → 询单锁 → 账单锁，事务第一句逐个拿） ══════════════════════════ */

type BillHead = { id: string; items: Array<{ productId: string; inquiryId: string }> };

/** 一张账单要拿的商品锁、询单锁（各自去重、按编号排好序）。事务第一句照这个顺序逐个拿，最后拿账单锁（写在事务里，test-lock-order 看得见） */
function billLockPlan(head: BillHead): { productIds: string[]; inquiryIds: string[] } {
  return {
    productIds: [...new Set(head.items.map((i) => i.productId))],
    inquiryIds: [...new Set(head.items.map((i) => i.inquiryId))],
  };
}

const HEAD_SELECT = { id: true, items: { select: { productId: true, inquiryId: true } } } as const;

/** 每件商品一共要多少（一张账单里同一件商品理论上只有一行，按商品合起来更稳） */
function qtyByProduct(items: Array<{ productId: string; qty: number }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const it of items) out.set(it.productId, (out.get(it.productId) ?? 0) + it.qty);
  return out;
}

/**
 * 客户确认。整张一个事务：账单还是待确认、没过截止时间；每张询单还是 billed、冻结没到期、是这个客户的；
 * 每件商品没删、库存够 → 扣库存、询单 done、账单 confirmed、卖完的下架。任何一项不成立就抛错，什么都不改。
 * 已经确认过的再确认：什么都不改、不报错（照样返回这张账单）。
 */
export async function confirmBill(actor: ClearanceActor, id: string): Promise<ClientBillDetail> {
  const head = await prisma.clearanceBill.findFirst({ where: { id, companyId: actor.companyId, clientId: actor.userId }, select: HEAD_SELECT });
  if (!head) throw new BusinessError(BILL_MSG.notFound, 404, "NOT_FOUND");
  const plan = billLockPlan(head);
  // 第 99 轮：这次确认新建的卖家结算记录（按卖家分好，提交以后给挂钩）
  let settlements: CreatedSettlements = [];
  await prisma.$transaction(async (tx: Tx) => {
    for (const productId of plan.productIds.sort(byId)) {
      await lockClearanceProduct(tx, productId);
    }
    for (const inquiryId of plan.inquiryIds.sort(byId)) {
      await lockClearanceInquiry(tx, inquiryId);
    }
    await lockClearanceBill(tx, head.id);
    const now = new Date();
    const bill = await tx.clearanceBill.findFirst({
      where: { id, companyId: actor.companyId, clientId: actor.userId },
      select: { ...BILL_SNAP_SELECT, items: { select: { id: true, inquiryId: true, productId: true, qty: true } } },
    });
    if (!bill) throw new BusinessError(BILL_MSG.notFound, 404, "NOT_FOUND");
    if (bill.status === "confirmed") return;
    if (bill.status === "voided") throw new BusinessError(BILL_MSG.confirmVoided);
    if (effectiveBillStatus(bill, now) !== "pending") throw new BusinessError(BILL_MSG.confirmExpired);

    const inquiries = await tx.clearanceInquiry.findMany({ where: { id: { in: bill.items.map((i) => i.inquiryId) } }, select: INQ_SNAP_SELECT });
    const inquiryOf = new Map(inquiries.map((r) => [r.id, r]));
    for (const it of bill.items) {
      const r = inquiryOf.get(it.inquiryId);
      if (!r || r.companyId !== actor.companyId || r.clientId !== actor.userId || r.status !== "billed" || r.frozenUntil.getTime() <= now.getTime()) {
        throw new BusinessError(BILL_MSG.confirmChanged);
      }
    }
    const need = qtyByProduct(bill.items);
    const products = await tx.clearanceProduct.findMany({ where: { id: { in: [...need.keys()] }, companyId: actor.companyId }, select: PRODUCT_STOCK_SELECT });
    const productOf = new Map(products.map((p) => [p.id, p]));
    for (const [productId, qty] of need) {
      const p = productOf.get(productId);
      if (!p || p.deletedAt || p.stock < qty) throw new BusinessError(BILL_MSG.confirmStock);
    }

    for (const [productId, qty] of need) {
      const before = productOf.get(productId)!;
      const after = await tx.clearanceProduct.update({ where: { id: productId }, data: { stock: { decrement: qty } }, select: PRODUCT_STOCK_SELECT });
      if (after.stock < 0) throw new BusinessError(BILL_MSG.confirmStock);
      await writeClearanceAudit(tx, actor, {
        action: "BILL_DEDUCT", resourceType: AUDIT_PRODUCT, resourceId: productId, before: productStockSnapshot(before),
        after: { ...productStockSnapshot(after), billId: bill.id, billNo: bill.billNo, qty },
        remark: `客户确认采购账单 ${bill.billNo}，扣库存 ${qty}`,
      });
    }
    for (const it of bill.items) {
      const before = inquiryOf.get(it.inquiryId)!;
      const after = await tx.clearanceInquiry.update({ where: { id: before.id }, data: { status: "done", closedAt: now }, select: INQ_SNAP_SELECT });
      await writeBillMessage(tx, before, { kind: "system", content: "bill_confirmed", billId: bill.id }, actor, now);
      await writeClearanceAudit(tx, actor, {
        action: "DONE", resourceType: AUDIT_INQUIRY, resourceId: before.id, before: inquirySnapshot(before), after: { ...inquirySnapshot(after), billId: bill.id },
        remark: `客户确认采购账单 ${bill.billNo}，询单成交`,
      });
    }
    const after = await tx.clearanceBill.update({ where: { id: bill.id }, data: { status: "confirmed", confirmedAt: now }, select: BILL_SNAP_SELECT });
    await writeClearanceAudit(tx, actor, {
      action: "CONFIRM", resourceType: AUDIT_BILL, resourceId: bill.id, before: billSnapshot(bill), after: billSnapshot(after),
      remark: `客户确认采购账单 ${bill.billNo}`,
    });
    // 第 99 轮：每一行「商品有卖家」的明细建一条卖家结算记录（卖家价取这一刻商品的卖家价；扣库存、下架都不改卖家价，先后不影响）
    settlements = await createSettlementsLocked(tx, actor, { id: bill.id, billNo: bill.billNo, companyId: actor.companyId }, bill.items, now);
    // 库存变成 0 的上架商品：卖完自动下架（第 70 轮留下的函数，自己写 SOLD_OUT 审计）
    for (const productId of [...need.keys()].sort(byId)) {
      await offlineIfSoldOut(tx, actor, productId);
    }
  }, { timeout: 30000, maxWait: 10000 });
  // 第 99 轮：给第 102 轮留的挂钩（有成交推给卖家，每位卖家一条）
  for (const s of settlements) notifySeller({ kind: "settlements_created", companyId: actor.companyId, sellerId: s.sellerId, settlementIds: s.ids });
  return getClientBill(actor, id);
}

/**
 * 作废（必须写原因）。已作废、已失效的：什么都不改、不报错；读出来已失效（截止时间已过、还没扫到）的：当场按失效处理（跟扫描一样），不报错。
 * 待确认的：询单回到 following（冻结照原来的到期时间）；已确认的：库存加回、卖完下架的重新上架、询单变 cancelled；已记收款的先撤销收款。
 */
export async function voidBill(actor: InquiryActor, id: string, reason: string): Promise<StaffBillDetail> {
  const head = await prisma.clearanceBill.findFirst({ where: { id, companyId: actor.companyId }, select: HEAD_SELECT });
  if (!head) throw new BusinessError(BILL_MSG.notFound, 404, "NOT_FOUND");
  const plan = billLockPlan(head);
  const outcome = await prisma.$transaction(async (tx: Tx) => {
    for (const productId of plan.productIds.sort(byId)) {
      await lockClearanceProduct(tx, productId);
    }
    for (const inquiryId of plan.inquiryIds.sort(byId)) {
      await lockClearanceInquiry(tx, inquiryId);
    }
    await lockClearanceBill(tx, head.id);
    const now = new Date();
    const bill = await tx.clearanceBill.findFirst({
      where: { id, companyId: actor.companyId },
      select: { ...BILL_SNAP_SELECT, items: { select: { inquiryId: true, productId: true, qty: true } } },
    });
    if (!bill) throw new BusinessError(BILL_MSG.notFound, 404, "NOT_FOUND");
    if (bill.status === "voided" || bill.status === "expired") return null;
    if (effectiveBillStatus(bill, now) === "expired") return { expired: await expireBillLocked(tx, bill.id, now) };
    if (bill.paid) throw new BusinessError(BILL_MSG.voidPaid);
    // 第 99 轮：有「已转卖家」的结算记录就不许作废（先撤销）；没有的话，这张账单的结算记录跟着作废（在下面账单改成作废之前）
    if (bill.status === "confirmed") {
      await assertNoTransferredLocked(tx, bill.id);
      await voidSettlementsLocked(tx, actor, bill.id, reason, now);
    }

    const inquiries = await tx.clearanceInquiry.findMany({ where: { id: { in: bill.items.map((i) => i.inquiryId) } }, select: INQ_SNAP_SELECT });
    if (bill.status === "confirmed") {
      const back = qtyByProduct(bill.items);
      for (const [productId, qty] of back) {
        const before = await tx.clearanceProduct.findUnique({ where: { id: productId }, select: PRODUCT_STOCK_SELECT });
        if (!before) continue;
        const relist = !before.deletedAt && before.status === "offline" && before.offlineReason === "sold_out" && before.stock + qty > 0
          // 第 99 轮：客户上传的，对外价不能低于现在的卖家价才重新上架
          && (before.sellerId === null || (before.sellerPriceSatang !== null && before.unitPriceSatang >= before.sellerPriceSatang));
        const after = await tx.clearanceProduct.update({
          where: { id: productId },
          data: { stock: { increment: qty }, ...(relist ? { status: "listed", offlineReason: null } : {}) },
          select: PRODUCT_STOCK_SELECT,
        });
        await writeClearanceAudit(tx, actor, {
          action: relist ? "BILL_RESTOCK_RELIST" : "BILL_RESTOCK", resourceType: AUDIT_PRODUCT, resourceId: productId, before: productStockSnapshot(before),
          after: { ...productStockSnapshot(after), billId: bill.id, billNo: bill.billNo, qty },
          remark: relist ? `作废已确认的采购账单 ${bill.billNo}，库存加回 ${qty}，重新上架（原来是卖完下架）` : `作废已确认的采购账单 ${bill.billNo}，库存加回 ${qty}`,
        });
      }
    }
    for (const before of inquiries) {
      let after: InqSnapRow | null = null;
      if (bill.status === "pending" && before.status === "billed") {
        after = await tx.clearanceInquiry.update({ where: { id: before.id }, data: { status: "following" }, select: INQ_SNAP_SELECT });
      } else if (bill.status === "confirmed" && before.status === "done") {
        after = await tx.clearanceInquiry.update({
          where: { id: before.id }, data: { status: "cancelled", closedAt: now, closeReason: `账单作废：${reason}`, cancelledBy: actor.userId }, select: INQ_SNAP_SELECT,
        });
      }
      await writeBillMessage(tx, before, { kind: "system", content: "bill_voided", billId: bill.id }, actor, now);
      if (after) {
        await writeClearanceAudit(tx, actor, {
          action: bill.status === "pending" ? "UNBILL" : "CANCEL", resourceType: AUDIT_INQUIRY, resourceId: before.id,
          before: inquirySnapshot(before), after: { ...inquirySnapshot(after), billId: bill.id },
          remark: bill.status === "pending" ? `采购账单 ${bill.billNo} 作废，询单回到跟进中` : `已确认的采购账单 ${bill.billNo} 作废，询单取消`,
        });
      }
    }
    const after = await tx.clearanceBill.update({
      where: { id: bill.id }, data: { status: "voided", voidedAt: now, voidReason: reason, voidedBy: actor.userId }, select: BILL_SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, {
      action: "VOID", resourceType: AUDIT_BILL, resourceId: bill.id, before: billSnapshot(bill), after: billSnapshot(after),
      remark: `作废采购账单 ${bill.billNo}：${reason}`,
    });
    return { voided: true as const };
  }, { timeout: 30000, maxWait: 10000 });
  const expired = outcome && "expired" in outcome ? outcome.expired : null;
  if (expired) publishInquiryChange(expired.companyId, [expired.clientId]);
  // 第 77 轮：当场按失效处理时连带超时的询单 → 推「询单已超时」
  if (expired) notifyInquiriesExpired(expired.expiredInquiryIds);
  // 第 77 轮：真的改成作废了（已作废、已失效的再点不算）→ 给客户推「账单被作废」（不带作废原因）
  if (outcome && "voided" in outcome) notifyBillVoided(id);
  return getStaffBill(actor, id);
}

/**
 * 把一张截止时间已过、还是 pending 的账单改成 expired（记失效时间、写审计）；所含询单：还是 billed 的，冻结已到期的照第 72 轮超时，
 * 没到期的回到 following（冻结照原来的到期时间）；每张询单写一条系统提示 bill_expired。
 * 调用方必须已经在同一个事务里拿着这张账单的全部商品锁、询单锁和账单锁。没有变化返回 null —— 重复扫、两处同时扫都只写一次。
 * 审计的 actorId 记这张账单的客户（审计表的操作人连着账号表），actorRole = system。
 */
export async function expireBillLocked(tx: Tx, billId: string, now: Date): Promise<{ companyId: string; clientId: string; expiredInquiryIds: string[] } | null> {
  const bill = await tx.clearanceBill.findUnique({ where: { id: billId }, select: { ...BILL_SNAP_SELECT, items: { select: { inquiryId: true } } } });
  if (!bill || bill.status !== "pending" || bill.confirmDeadline.getTime() > now.getTime()) return null;
  const sys: ClearanceActor = { companyId: bill.companyId, userId: bill.clientId, role: "system" };
  const after = await tx.clearanceBill.update({ where: { id: billId }, data: { status: "expired", expiredAt: now }, select: BILL_SNAP_SELECT });
  await writeClearanceAudit(tx, sys, {
    action: "EXPIRE", resourceType: AUDIT_BILL, resourceId: billId, before: billSnapshot(bill), after: billSnapshot(after),
    remark: `采购账单 ${bill.billNo} 过了确认期限，系统自动失效`,
  });
  const expiredInquiryIds: string[] = [];
  for (const inquiryId of bill.items.map((i) => i.inquiryId).sort(byId)) {
    const row = await tx.clearanceInquiry.findUnique({ where: { id: inquiryId }, select: INQ_SNAP_SELECT });
    if (!row) continue;
    await writeBillMessage(tx, row, { kind: "system", content: "bill_expired", billId }, null, now);
    if (row.status !== "billed") continue;
    if (row.frozenUntil.getTime() <= now.getTime()) {
      if (await expireInquiryLocked(tx, inquiryId, now)) expiredInquiryIds.push(inquiryId);
    } else {
      const back = await tx.clearanceInquiry.update({ where: { id: inquiryId }, data: { status: "following" }, select: INQ_SNAP_SELECT });
      await writeClearanceAudit(tx, sys, {
        action: "UNBILL", resourceType: AUDIT_INQUIRY, resourceId: inquiryId, before: inquirySnapshot(row), after: { ...inquirySnapshot(back), billId },
        remark: `采购账单 ${bill.billNo} 失效，询单回到跟进中`,
      });
    }
  }
  return { companyId: bill.companyId, clientId: bill.clientId, expiredInquiryIds };
}

/** 每分钟扫描一次（inquiry-expiry.ts 调，排在询单超时前面）：全部公司里截止时间已过、还是 pending 的，一张一个事务改掉。返回改了几张 */
export async function runBillExpiryOnce(now: Date = new Date(), limit = 200): Promise<number> {
  const due = await prisma.clearanceBill.findMany({
    where: { status: "pending", confirmDeadline: { lte: now } },
    select: HEAD_SELECT, orderBy: [{ confirmDeadline: "asc" }, { id: "asc" }], take: limit,
  });
  let n = 0;
  // 每张一个事务（不会同时拿两张账单的锁），排序只是照 test-lock-order 第 6 项的规矩写在眼前
  for (const d of [...due].sort(byBillId)) {
    const plan = billLockPlan(d);
    try {
      const hit = await prisma.$transaction(async (tx: Tx) => {
        for (const productId of plan.productIds.sort(byId)) {
          await lockClearanceProduct(tx, productId);
        }
        for (const inquiryId of plan.inquiryIds.sort(byId)) {
          await lockClearanceInquiry(tx, inquiryId);
        }
        await lockClearanceBill(tx, d.id);
        return expireBillLocked(tx, d.id, now);
      }, { timeout: 30000, maxWait: 10000 });
      if (hit) { n++; publishInquiryChange(hit.companyId, [hit.clientId]); }
      // 第 77 轮：账单失效连带超时的询单 → 给这位客户推「询单已超时」
      if (hit) notifyInquiriesExpired(hit.expiredInquiryIds);
    } catch (e) {
      logger.warn("尾货账单失效扫描：这一张没改成，下一分钟再试", { module: "clearance", billId: d.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return n;
}

/* ══════════════════════════ 记收款 ══════════════════════════ */

/** 记「已收款」（只是一条记录）：只有已确认的能记；已经记过的再记什么都不改 */
export async function markBillPaid(actor: ClearanceActor, id: string): Promise<StaffBillDetail> {
  return mutatePaid(actor, id, true);
}

/** 撤销收款记录：没记过的什么都不改；撤销也写审计（改前是谁、什么时候记的） */
export async function unmarkBillPaid(actor: ClearanceActor, id: string): Promise<StaffBillDetail> {
  return mutatePaid(actor, id, false);
}

async function mutatePaid(actor: ClearanceActor, id: string, paid: boolean): Promise<StaffBillDetail> {
  const head = await prisma.clearanceBill.findFirst({ where: { id, companyId: actor.companyId }, select: { id: true } });
  if (!head) throw new BusinessError(BILL_MSG.notFound, 404, "NOT_FOUND");
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceBill(tx, id);
    const bill = await tx.clearanceBill.findFirst({ where: { id, companyId: actor.companyId }, select: BILL_SNAP_SELECT });
    if (!bill) throw new BusinessError(BILL_MSG.notFound, 404, "NOT_FOUND");
    if (paid && bill.status !== "confirmed") throw new BusinessError(BILL_MSG.payNotConfirmed);
    if (bill.paid === paid) return;
    const now = new Date();
    const after = await tx.clearanceBill.update({
      where: { id }, data: paid ? { paid: true, paidBy: actor.userId, paidAt: now } : { paid: false, paidBy: null, paidAt: null }, select: BILL_SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, {
      action: paid ? "MARK_PAID" : "UNMARK_PAID", resourceType: AUDIT_BILL, resourceId: id, before: billSnapshot(bill), after: billSnapshot(after),
      remark: paid ? `采购账单 ${bill.billNo} 记已收款（线下收款，系统不经手钱）` : `采购账单 ${bill.billNo} 撤销收款记录`,
    });
  }, { timeout: 30000, maxWait: 10000 });
  return getStaffBill(actor, id);
}
