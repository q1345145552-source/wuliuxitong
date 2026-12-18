/**
 * 尾货客户上传：卖家结算记录（2026-12-18，第 99 轮）。需求见 开发队列/需求定稿_尾货客户上传.md、99_尾货客户上传后台接口.md。
 *
 * 买家付给 Double H，员工确认收款后线下按卖家价转给卖家；系统只做记录，不碰钱（跟钱包、余额、财务这些表一行都不碰）。
 *   · 产生：客户确认账单时（bills.ts 的 confirmBill，同一个事务），账单里每一行「商品有卖家」的明细建一条：
 *     数量 = 明细数量、卖家价 = 那一刻商品的卖家价（快照）、应付卖家 = 数量 × 卖家价。bill_item_id 唯一，重复确认不重复建。
 *   · 作废：已确认的账单被作废 → 这张账单的结算记录全部 voided（记原因）；其中有 transferred 的，作废账单被拒（先撤销「已转卖家」）。
 *   · 已转卖家：只给 admin 标（{ ids }，一次可以多条）、撤销（{ id }）。只有 pending 的能标；作废的不能标；已标的再标什么都不改。
 * 谁看得到：
 *   · 卖家（客户）：/client/clearance-my-products/settlements 只看自己的 —— 时间、品名、单位、数量、卖家价、应收金额、状态；
 *     不给账单号、账单单价、对外价、买家。
 *   · 员工：/staff/clearance-settlements/list 审核权限或 admin —— 多账单号、账单状态、买家唛头、账单是否已收款、账单单价、卖家名字电话。
 * 排队：标 / 撤销「已转卖家」拿这几条所属账单的 lockClearanceBill（按编号排序），跟作废账单（最后也拿账单锁）排在同一把锁上。
 * 审计：resourceType = ClearanceSellerSettlement，CREATE（actor 是确认账单的客户）、VOID、MARK_TRANSFERRED、UNMARK_TRANSFERRED。
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { canSeeOperatorIdentity } from "../core/operator-visibility";
import {
  AUDIT_SETTLEMENT, SETTLEMENT_STATUSES, isOneOf, lockClearanceBill, parseId, parsePaging, writeClearanceAudit,
  type ClearanceActor, type Parsed, type SettlementStatus, type Tx,
} from "./common";

/** 一行结算的金额上限（PostgreSQL integer 装得下；正常远碰不到） */
export const SETTLEMENT_AMOUNT_MAX = 2_000_000_000;
export const SETTLEMENT_MARK_MAX = 100;

export const SETTLEMENT_MSG = {
  notFound: "找不到这条结算记录",
  missingId: "缺少结算记录编号",
  badIds: "请选择要标记的结算记录（一次最多 100 条，不能重复）",
  badStatus: "状态筛选不对",
  markVoided: "已作废的结算记录不能标「已转卖家」",
  voidTransferred: "这张账单有「已转卖家」的结算记录，请管理员先撤销「已转卖家」，才能作废",
  amountMax: "结算金额超出上限，请联系客服",
} as const;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const SNAP_SELECT = {
  id: true, companyId: true, billId: true, billItemId: true, sellerId: true, productId: true, qty: true, sellerPriceSatang: true, amountSatang: true,
  status: true, transferredBy: true, transferredAt: true, voidedAt: true, voidReason: true, createdAt: true,
} as const;
type SnapRow = Prisma.ClearanceSellerSettlementGetPayload<{ select: typeof SNAP_SELECT }>;

function snapshot(r: SnapRow): Record<string, unknown> {
  return {
    billId: r.billId, billItemId: r.billItemId, sellerId: r.sellerId, productId: r.productId, qty: r.qty, sellerPriceSatang: r.sellerPriceSatang,
    amountSatang: r.amountSatang, status: r.status, transferredBy: r.transferredBy, transferredAt: iso(r.transferredAt),
    voidedAt: iso(r.voidedAt), voidReason: r.voidReason,
  };
}

/* ══════════════════════════ 账单那边调的（都在账单的事务里、锁已经拿好） ══════════════════════════ */

export type CreatedSettlements = Array<{ sellerId: string; ids: string[] }>;

/**
 * 客户确认账单：每一行「商品有卖家」的明细建一条结算记录。调用方（confirmBill）已经拿着全部商品锁、询单锁、账单锁。
 * 返回按卖家分好的新编号（给挂钩用）。这张账单没有客户上传的商品时什么都不做、不查第二次。
 */
export async function createSettlementsLocked(
  tx: Tx, actor: ClearanceActor, bill: { id: string; billNo: string; companyId: string },
  items: Array<{ id: string; productId: string; qty: number }>, now: Date,
): Promise<CreatedSettlements> {
  const productIds = [...new Set(items.map((i) => i.productId))];
  const sellers = await tx.clearanceProduct.findMany({
    where: { id: { in: productIds }, companyId: bill.companyId, sellerId: { not: null } },
    select: { id: true, sellerId: true, sellerPriceSatang: true },
  });
  if (sellers.length === 0) return [];
  const sellerOf = new Map(sellers.map((p) => [p.id, p]));
  const out = new Map<string, string[]>();
  for (const it of items) {
    const p = sellerOf.get(it.productId);
    if (!p || !p.sellerId) continue;
    const price = p.sellerPriceSatang;
    if (price === null || price <= 0) throw new BusinessError(SETTLEMENT_MSG.amountMax);
    const amount = it.qty * price;
    if (!Number.isSafeInteger(amount) || amount > SETTLEMENT_AMOUNT_MAX) throw new BusinessError(SETTLEMENT_MSG.amountMax);
    const exists = await tx.clearanceSellerSettlement.findUnique({ where: { billItemId: it.id }, select: { id: true } });
    if (exists) continue;
    const row = await tx.clearanceSellerSettlement.create({
      data: {
        companyId: bill.companyId, billId: bill.id, billItemId: it.id, sellerId: p.sellerId, productId: it.productId,
        qty: it.qty, sellerPriceSatang: price, amountSatang: amount, status: "pending", createdAt: now,
      },
      select: SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, {
      action: "CREATE", resourceType: AUDIT_SETTLEMENT, resourceId: row.id, before: null, after: { ...snapshot(row), billNo: bill.billNo },
      remark: `采购账单 ${bill.billNo} 确认，记一条卖家结算（${it.qty} × ${price} 萨当）`,
    });
    out.set(p.sellerId, [...(out.get(p.sellerId) ?? []), row.id]);
  }
  return [...out.entries()].map(([sellerId, ids]) => ({ sellerId, ids }));
}

/** 作废账单前：这张账单有已转卖家的结算记录就拒 */
export async function assertNoTransferredLocked(tx: Tx, billId: string): Promise<void> {
  const hit = await tx.clearanceSellerSettlement.findFirst({ where: { billId, status: "transferred" }, select: { id: true } });
  if (hit) throw new BusinessError(SETTLEMENT_MSG.voidTransferred);
}

/** 作废账单：这张账单待结算的结算记录全部 voided（记原因），各写一条审计 */
export async function voidSettlementsLocked(tx: Tx, actor: ClearanceActor, billId: string, reason: string, now: Date): Promise<number> {
  const rows = await tx.clearanceSellerSettlement.findMany({ where: { billId, status: "pending" }, select: SNAP_SELECT, orderBy: { id: "asc" } });
  for (const before of rows) {
    const after = await tx.clearanceSellerSettlement.update({
      where: { id: before.id }, data: { status: "voided", voidedAt: now, voidReason: `账单作废：${reason}` }, select: SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, {
      action: "VOID", resourceType: AUDIT_SETTLEMENT, resourceId: before.id, before: snapshot(before), after: snapshot(after),
      remark: "采购账单作废，卖家结算记录跟着作废",
    });
  }
  return rows.length;
}

/* ══════════════════════════ 读请求 ══════════════════════════ */

export type SettlementFilter = "all" | SettlementStatus;

export function parseSettlementQuery(query: Record<string, string | undefined>, withSeller: boolean): Parsed<{ status: SettlementFilter; sellerId: string | null; page: number; pageSize: number }> {
  const raw = query.status === undefined || query.status === "" ? "all" : query.status;
  if (raw !== "all" && !isOneOf(SETTLEMENT_STATUSES, raw)) return { error: SETTLEMENT_MSG.badStatus };
  const sellerId = withSeller && query.sellerId ? parseId(query.sellerId) : null;
  return { status: raw as SettlementFilter, sellerId, ...parsePaging(query, 30, 100) };
}

export function parseSettlementIds(body: unknown): Parsed<{ ids: string[] }> {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(b.ids) || b.ids.length === 0 || b.ids.length > SETTLEMENT_MARK_MAX) return { error: SETTLEMENT_MSG.badIds };
  const ids: string[] = [];
  for (const v of b.ids) {
    const id = parseId(v);
    if (!id) return { error: SETTLEMENT_MSG.badIds };
    ids.push(id);
  }
  if (new Set(ids).size !== ids.length) return { error: SETTLEMENT_MSG.badIds };
  return { ids };
}

export function parseSettlementIdOnly(body: unknown): Parsed<{ id: string }> {
  const id = parseId(((body ?? {}) as Record<string, unknown>).id);
  return id ? { id } : { error: SETTLEMENT_MSG.missingId };
}

/* ══════════════════════════ 给出去的样子（逐个字段列出） ══════════════════════════ */

/** 卖家看的：不给账单号、账单单价、对外价、买家 */
export interface SellerSettlementView {
  id: string;
  createdAt: string;
  productId: string;
  productName: string;
  unit: string;
  qty: number;
  sellerPriceSatang: number;
  amountSatang: number;
  status: string;
  transferredAt: string | null;
}

export interface StaffSettlementView extends SellerSettlementView {
  billId: string;
  billNo: string;
  billStatus: string;
  /** 这张账单是否已记收款（bills.paid） */
  billPaid: boolean;
  /** 买家唛头（= 账号） */
  buyerMark: string;
  /** 这一行账单的单价（客服出单时可能改过） */
  billUnitPriceSatang: number;
  seller: { id: string; name: string | null; phone: string | null };
  voidedAt: string | null;
  voidReason: string | null;
  transferredByMe: boolean;
  /** 只给 admin：谁标的 */
  transferredBy?: string | null;
  transferredByName?: string | null;
}

const filterWhere = (status: SettlementFilter): Prisma.ClearanceSellerSettlementWhereInput => (status === "all" ? {} : { status });

async function totalsOf(where: Prisma.ClearanceSellerSettlementWhereInput) {
  const g = await prisma.clearanceSellerSettlement.groupBy({ by: ["status"], where, _sum: { amountSatang: true }, _count: { _all: true } });
  const out = { pending: { count: 0, amountSatang: 0 }, transferred: { count: 0, amountSatang: 0 }, voided: { count: 0, amountSatang: 0 } };
  for (const r of g) if (isOneOf(SETTLEMENT_STATUSES, r.status)) out[r.status] = { count: r._count._all, amountSatang: r._sum.amountSatang ?? 0 };
  return out;
}

/** 卖家自己的结算记录（新的在前） */
export async function listSellerSettlements(actor: ClearanceActor, q: { status: SettlementFilter; page: number; pageSize: number }) {
  const mine: Prisma.ClearanceSellerSettlementWhereInput = { companyId: actor.companyId, sellerId: actor.userId };
  const where = { ...mine, ...filterWhere(q.status) };
  const [total, rows, totals] = await Promise.all([
    prisma.clearanceSellerSettlement.count({ where }),
    prisma.clearanceSellerSettlement.findMany({
      where, select: SNAP_SELECT, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    totalsOf(mine),
  ]);
  // 品名、单位从账单明细里抄（出单时的样子）；只读这两列，单价一个字都不读
  const lines = await prisma.clearanceBillItem.findMany({ where: { id: { in: rows.map((r) => r.billItemId) } }, select: { id: true, productName: true, unit: true } });
  const lineOf = new Map(lines.map((l) => [l.id, l]));
  const items: SellerSettlementView[] = rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    productId: r.productId,
    productName: lineOf.get(r.billItemId)?.productName ?? "",
    unit: lineOf.get(r.billItemId)?.unit ?? "",
    qty: r.qty,
    sellerPriceSatang: r.sellerPriceSatang,
    amountSatang: r.amountSatang,
    status: r.status,
    transferredAt: iso(r.transferredAt),
  }));
  return { items, page: q.page, pageSize: q.pageSize, total, totals };
}

async function toStaffViews(viewer: ClearanceActor, rows: SnapRow[]): Promise<StaffSettlementView[]> {
  if (rows.length === 0) return [];
  const [lines, bills, users] = await Promise.all([
    prisma.clearanceBillItem.findMany({ where: { id: { in: rows.map((r) => r.billItemId) } }, select: { id: true, productName: true, unit: true, unitPriceSatang: true } }),
    prisma.clearanceBill.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.billId))] }, companyId: viewer.companyId }, select: { id: true, billNo: true, status: true, paid: true, clientId: true } }),
    prisma.user.findMany({
      where: { companyId: viewer.companyId, id: { in: [...new Set(rows.flatMap((r) => [r.sellerId, r.transferredBy]).filter((x): x is string => !!x))] } },
      select: { id: true, name: true, phone: true },
    }),
  ]);
  const lineOf = new Map(lines.map((l) => [l.id, l]));
  const billOf = new Map(bills.map((b) => [b.id, b]));
  const userOf = new Map(users.map((u) => [u.id, u]));
  const admin = canSeeOperatorIdentity(viewer.role);
  return rows.map((r) => {
    const line = lineOf.get(r.billItemId);
    const bill = billOf.get(r.billId);
    const seller = userOf.get(r.sellerId);
    const u = admin && r.transferredBy ? userOf.get(r.transferredBy) : undefined; // 标「已转卖家」的人（员工），只给超管
    return {
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      productId: r.productId,
      productName: line?.productName ?? "",
      unit: line?.unit ?? "",
      qty: r.qty,
      sellerPriceSatang: r.sellerPriceSatang,
      amountSatang: r.amountSatang,
      status: r.status,
      transferredAt: iso(r.transferredAt),
      billId: r.billId,
      billNo: bill?.billNo ?? "",
      billStatus: bill?.status ?? "",
      billPaid: bill?.paid ?? false,
      buyerMark: bill?.clientId ?? "",
      billUnitPriceSatang: line?.unitPriceSatang ?? 0,
      seller: { id: r.sellerId, name: seller?.name ?? null, phone: seller?.phone ?? null },
      voidedAt: iso(r.voidedAt),
      voidReason: r.voidReason,
      transferredByMe: !!r.transferredBy && r.transferredBy === viewer.userId,
      ...(admin ? { transferredBy: r.transferredBy, transferredByName: u?.name ?? null } : {}),
    };
  });
}

/** 员工的结算列表（本公司；按卖家、状态筛；新的在前） */
export async function listStaffSettlements(viewer: ClearanceActor, q: { status: SettlementFilter; sellerId: string | null; page: number; pageSize: number }) {
  const base: Prisma.ClearanceSellerSettlementWhereInput = { companyId: viewer.companyId, ...(q.sellerId ? { sellerId: q.sellerId } : {}) };
  const where = { ...base, ...filterWhere(q.status) };
  const [total, rows, totals] = await Promise.all([
    prisma.clearanceSellerSettlement.count({ where }),
    prisma.clearanceSellerSettlement.findMany({
      where, select: SNAP_SELECT, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    totalsOf(base),
  ]);
  return { items: await toStaffViews(viewer, rows), page: q.page, pageSize: q.pageSize, total, totals };
}

/* ══════════════════════════ 已转卖家（只给 admin） ══════════════════════════ */

/** 标「已转卖家」：只有 pending 的能标；有作废的整批拒；已标的不重复改 */
export async function markSettlementsTransferred(actor: ClearanceActor, ids: string[]): Promise<StaffSettlementView[]> {
  const heads = await prisma.clearanceSellerSettlement.findMany({ where: { id: { in: ids }, companyId: actor.companyId }, select: { id: true, billId: true } });
  if (heads.length !== ids.length) throw new BusinessError(SETTLEMENT_MSG.notFound, 404, "NOT_FOUND");
  const billIds = [...new Set(heads.map((h) => h.billId))];
  await prisma.$transaction(async (tx: Tx) => {
    for (const billId of billIds.sort(byId)) {
      await lockClearanceBill(tx, billId);
    }
    const rows = await tx.clearanceSellerSettlement.findMany({ where: { id: { in: ids }, companyId: actor.companyId }, select: SNAP_SELECT, orderBy: { id: "asc" } });
    if (rows.length !== ids.length) throw new BusinessError(SETTLEMENT_MSG.notFound, 404, "NOT_FOUND");
    if (rows.some((r) => r.status === "voided")) throw new BusinessError(SETTLEMENT_MSG.markVoided);
    const now = new Date();
    for (const before of rows) {
      if (before.status !== "pending") continue;
      const after = await tx.clearanceSellerSettlement.update({
        where: { id: before.id }, data: { status: "transferred", transferredBy: actor.userId, transferredAt: now }, select: SNAP_SELECT,
      });
      await writeClearanceAudit(tx, actor, {
        action: "MARK_TRANSFERRED", resourceType: AUDIT_SETTLEMENT, resourceId: before.id, before: snapshot(before), after: snapshot(after),
        remark: `卖家结算记「已转卖家」（线下转账，系统不经手钱），${before.amountSatang} 萨当`,
      });
    }
  }, { timeout: 30000, maxWait: 10000 });
  const rows = await prisma.clearanceSellerSettlement.findMany({ where: { id: { in: ids }, companyId: actor.companyId }, select: SNAP_SELECT, orderBy: { id: "asc" } });
  return toStaffViews(actor, rows);
}

/** 撤销「已转卖家」：回到待结算；不是已转的什么都不改 */
export async function unmarkSettlementTransferred(actor: ClearanceActor, id: string): Promise<StaffSettlementView> {
  const head = await prisma.clearanceSellerSettlement.findFirst({ where: { id, companyId: actor.companyId }, select: { billId: true } });
  if (!head) throw new BusinessError(SETTLEMENT_MSG.notFound, 404, "NOT_FOUND");
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceBill(tx, head.billId);
    const before = await tx.clearanceSellerSettlement.findFirst({ where: { id, companyId: actor.companyId }, select: SNAP_SELECT });
    if (!before) throw new BusinessError(SETTLEMENT_MSG.notFound, 404, "NOT_FOUND");
    if (before.status !== "transferred") return;
    const after = await tx.clearanceSellerSettlement.update({
      where: { id }, data: { status: "pending", transferredBy: null, transferredAt: null }, select: SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, {
      action: "UNMARK_TRANSFERRED", resourceType: AUDIT_SETTLEMENT, resourceId: id, before: snapshot(before), after: snapshot(after),
      remark: "撤销卖家结算的「已转卖家」记录",
    });
  }, { timeout: 30000, maxWait: 10000 });
  const row = await prisma.clearanceSellerSettlement.findFirst({ where: { id, companyId: actor.companyId }, select: SNAP_SELECT });
  return (await toStaffViews(actor, [row!]))[0];
}

/** 卖家每件商品累计卖出数量（不算作废的） */
export async function soldQtyOf(companyId: string, sellerId: string, productIds: string[]): Promise<Map<string, number>> {
  if (productIds.length === 0) return new Map();
  const g = await prisma.clearanceSellerSettlement.groupBy({
    by: ["productId"], where: { companyId, sellerId, productId: { in: productIds }, status: { not: "voided" } }, _sum: { qty: true },
  });
  return new Map(g.map((r) => [r.productId, r._sum.qty ?? 0]));
}
