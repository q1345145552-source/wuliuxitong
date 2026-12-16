import type { SourcingQuote } from "@prisma/client";
import { BusinessError } from "../core/business-error";
import { charCount, isOneOf, parseId, PRODUCT_NAME_MAX, safeImageUrl, SOURCING_UNITS } from "./common";

export type Body = Record<string, unknown>;
const MAX = 1_000_000_000;
const types = ["product", "sample", "other"] as const;
const steps = ["confirmed", "deposit_paid", "ordered", "producing", "left_factory", "in_warehouse", "shipped"] as const;
const stamps = ["confirmed", "depositPaid", "ordered", "producing", "leftFactory", "inWarehouse", "shipped"] as const;
type Product = { id: string; nameTh: string; unit: string; unitPriceFen: number; images: { imagePath: string }[] };

function text(raw: unknown, max: number, label: string, required = false) {
  if (raw == null && !required) return null;
  if (typeof raw !== "string" || raw.includes("\0") || charCount(raw.trim()) > max || (required && !raw.trim()))
    throw new BusinessError(label + "填写有误，最多 " + max + " 字");
  return raw.trim() || null;
}

export function quoteId(raw: unknown) {
  const id = parseId(raw);
  if (!id || id.includes("\0")) throw new BusinessError("缺少报价单编号");
  return id;
}

export function parseQuote(body: Body) {
  const { lines, depositPercent = 30 } = body;
  if (typeof depositPercent !== "number" || !Number.isInteger(depositPercent) || depositPercent < 0 || depositPercent > 100)
    throw new BusinessError("定金比例须为 0 到 100 的整数");
  if (!Array.isArray(lines) || !lines.length || lines.length > 20) throw new BusinessError("报价单须有 1 到 20 行");
  const rows = lines.map((raw: Body, sortOrder) => {
    if (!isOneOf(types, raw?.type)) throw new BusinessError("明细类型有误");
    const { type, qty, unitPriceFen } = raw;
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty <= 0 || qty > MAX) throw new BusinessError("数量须为正整数");
    const productId = raw.productId == null ? null : parseId(raw.productId);
    if ((raw.productId != null && !productId) || productId?.includes("\0") || (type === "other" && productId))
      throw new BusinessError("产品编号有误");
    if (!(productId && unitPriceFen === undefined) &&
        (typeof unitPriceFen !== "number" || !Number.isInteger(unitPriceFen) || unitPriceFen <= 0 || unitPriceFen > MAX))
      throw new BusinessError("单价须为正整数分且不能超过 1000 万元");
    const itemName = productId ? null : text(raw.itemName, PRODUCT_NAME_MAX, "品名", true);
    const unit = raw.unit === undefined ? (type === "other" ? "item" : "piece") : raw.unit;
    if (!productId && !isOneOf([...SOURCING_UNITS, "item"], unit)) throw new BusinessError("单位有误");
    return { type, productId, sortOrder, qty, itemName, unit, unitPriceFen };
  });
  if (rows.every(r => r.type === "other")) throw new BusinessError("至少要有一行货品或样品");
  return { rows, depositPercent, deliveryNote: text(body.deliveryNote, 200, "交期说明"), remark: text(body.remark, 1000, "备注") };
}

export function priceQuote(input: ReturnType<typeof parseQuote>, products: Product[]) {
  const { rows, depositPercent, ...notes } = input;
  let totalFen = 0;
  const lines = rows.map(line => {
    const { productId, type, qty, sortOrder } = line;
    const product = products.find(p => p.id === productId);
    if (productId && !product) throw new BusinessError("产品不存在或已下架");
    const unitPriceFen = typeof line.unitPriceFen === "number" ? line.unitPriceFen : product!.unitPriceFen;
    if (qty > Math.floor((MAX - totalFen) / unitPriceFen)) throw new BusinessError("合计不能超过 1000 万元");
    const subtotalFen = unitPriceFen * qty;
    totalFen += subtotalFen;
    return { productId, type, qty, sortOrder, unitPriceFen, subtotalFen, name: product?.nameTh ?? line.itemName!,
      unit: product?.unit ?? String(line.unit), mainImageUrl: safeImageUrl(product?.images[0]?.imagePath) };
  });
  const depositFen = Math.floor((totalFen * depositPercent + 50) / 100);
  return { ...notes, lines, totalFen, depositPercent, depositFen, balanceFen: totalFen - depositFen };
}

export function effectiveStatus(q: Pick<SourcingQuote, "status" | "expiresAt">, now: Date) {
  return q.status === "pending" && q.expiresAt <= now ? "expired" : q.status;
}

export type Action = "confirm" | "expire" | "void" | "mark-deposit" | "unmark-deposit" | "mark-balance" |
  "unmark-balance" | "advance" | "rollback" | "link-shipment";

export function transition(q: SourcingQuote, action: Action, body: Body, userId: string, admin: boolean, now: Date) {
  const status = effectiveStatus(q, now);
  const index = steps.findIndex(s => s === q.progress);
  const change = (event: string, data: Partial<SourcingQuote>, reason?: string | null) => ({ event, data, reason });
  if (action === "expire") return q.status === "pending" && status === "expired" ? change("quote_expired", { status }) : null;
  if (action === "void" && status === "voided") return null;
  if (action === "confirm" && status === "confirmed") return null;
  if (status === "expired") throw new BusinessError("报价单已失效");
  if (action === "confirm") {
    if (status !== "pending") throw new BusinessError("只能确认待确认的报价单");
    return change("quote_confirmed", { status: "confirmed", progress: "confirmed", confirmedAt: now, confirmedBy: userId });
  }
  if (action === "void") {
    if (index >= 2 && !admin) throw new BusinessError("已下单给工厂，只有管理员能作废", 403, "FORBIDDEN");
    const voidReason = text(body.reason, 500, "作废原因", true);
    return change("quote_voided", { status: "voided", voidedAt: now, voidedBy: userId, voidReason }, voidReason);
  }
  if (status !== "confirmed" || index < 0) throw new BusinessError("只能操作已确认的报价单");
  if (action === "mark-deposit") {
    if (index !== 0) throw new BusinessError("当前进度不能记定金");
    return change("deposit_paid", { progress: "deposit_paid", depositPaidAt: now, depositPaidBy: userId });
  }
  if (action === "mark-balance" || action === "unmark-balance") {
    const paid = action === "mark-balance";
    if (!q.depositPaidAt) throw new BusinessError("请先确认已收定金");
    if (q.shippedAt || !!q.balancePaidAt === paid) throw new BusinessError("当前状态不能修改尾款记录");
    return change(paid ? "balance_paid" : "balance_revoked", { balancePaidAt: paid ? now : null, balancePaidBy: paid ? userId : null });
  }
  if (action === "unmark-deposit" || action === "rollback") {
    if (!index || (action === "unmark-deposit" && index !== 1)) throw new BusinessError("当前进度不能退回");
    if (index === 1 && q.balancePaidAt) throw new BusinessError("请先撤销已收尾款");
    const reason = action === "rollback" ? text(body.reason, 500, "退回原因", true) : null;
    const progress = steps[index - 1];
    return change("rollback_" + progress, { progress, [stamps[index] + "At"]: null, [stamps[index] + "By"]: null,
      ...(q.progress === "in_warehouse" ? { trackingNo: null } : {}) }, reason);
  }
  if (action === "link-shipment") {
    if (q.progress !== "in_warehouse") throw new BusinessError("只能在入仓时关联运单");
    return change("shipment_linked", { trackingNo: text(body.trackingNo, 200, "运单号", true) });
  }
  const target = body.progress;
  if (target === "ordered" && !q.depositPaidAt) throw new BusinessError("请先确认已收定金");
  if (target === "shipped" && !q.balancePaidAt) throw new BusinessError("请先确认已收尾款");
  if (!isOneOf(steps, target) || target !== steps[index + 1] || target === "deposit_paid")
    throw new BusinessError("只能逐步推进，收定金请单独确认");
  if (target !== "in_warehouse" && body.trackingNo != null) throw new BusinessError("只能在入仓时关联运单");
  const key = stamps[index + 1];
  return change(target, { progress: target, [key + "At"]: now, [key + "By"]: userId,
    ...(target === "in_warehouse" ? { trackingNo: text(body.trackingNo, 200, "运单号") } : {}) });
}
