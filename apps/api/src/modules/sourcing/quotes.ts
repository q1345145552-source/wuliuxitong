import type { Prisma, SourcingQuote } from "@prisma/client";
import { notifyQuote } from "./push";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { thaiDateKey } from "../clearance/bills";
import { listed } from "./client";
import { lockSourcingCatalog, lockSourcingProduct, parsePaging, writeSourcingAudit, type SourcingActor, type Tx } from "./common";
import { inquiryId, lockSourcingInquiry } from "./inquiries";
import { effectiveStatus, parseQuote, priceQuote, quoteId, transition, type Action, type Body } from "./quote-rules";

type Actor = SourcingActor & { staffName?: string | null };
const missing = () => new BusinessError("找不到这张报价单", 404, "NOT_FOUND");
const scope = (a: Actor) => ({ companyId: a.companyId, ...(a.role === "client" ? { clientId: a.userId } : {}) });

const summary = {
  id: true, quoteNo: true, inquiryId: true, clientId: true, status: true, progress: true,
  totalFen: true, depositPercent: true, depositFen: true, balanceFen: true, deliveryNote: true, remark: true,
  createdAt: true, expiresAt: true, voidedAt: true, confirmedAt: true, depositPaidAt: true, balancePaidAt: true,
  orderedAt: true, producingAt: true, leftFactoryAt: true, inWarehouseAt: true, shippedAt: true, trackingNo: true,
} as const;
const internal = {
  createdBy: true, voidedBy: true, voidReason: true, confirmedBy: true, depositPaidBy: true, balancePaidBy: true,
  orderedBy: true, producingBy: true, leftFactoryBy: true, inWarehouseBy: true, shippedBy: true,
} as const;
const lineSelect = { id: true, type: true, productId: true, name: true, mainImageUrl: true, qty: true,
  unit: true, unitPriceFen: true, subtotalFen: true } as const;

// 读取时按角色选列，写入事务返回的完整行也必须经过同一份白名单。
type QuoteView = Pick<SourcingQuote, keyof typeof summary> & Partial<Pick<SourcingQuote, keyof typeof internal>>;
function fieldsFor(actor: Actor) {
  if (actor.role === "client") return summary;
  if (actor.role === "admin") return { ...summary, ...internal };
  return { ...summary, createdBy: true, voidReason: true } as const;
}

function view(actor: Actor, q: QuoteView, now: Date) {
  const fields = Object.fromEntries(Object.keys(summary).map(k => [k, q[k as keyof QuoteView]]));
  const base = { ...fields, status: effectiveStatus(q, now) };
  if (actor.role === "client") return base;
  if (actor.role === "admin") return { ...base, ...Object.fromEntries(Object.keys(internal).map(k => [k, q[k as keyof QuoteView]])) };
  return { ...base, voidReason: q.voidReason, isMine: q.createdBy === actor.userId };
}

async function writtenDetail(tx: Tx, actor: Actor, q: SourcingQuote) {
  const lines = await tx.sourcingQuoteLine.findMany({
    where: { quoteId: q.id }, select: lineSelect, orderBy: { sortOrder: "asc" },
  });
  return { ...view(actor, q, new Date()), lines };
}

export async function getQuote(actor: Actor, raw: unknown) {
  const q = await prisma.sourcingQuote.findFirst({ where: { ...scope(actor), id: quoteId(raw) },
    select: { ...fieldsFor(actor), lines: { select: lineSelect, orderBy: { sortOrder: "asc" } } } });
  if (!q) throw missing();
  return { ...view(actor, q, new Date()), lines: q.lines };
}

export async function listQuotes(actor: Actor, query: Record<string, string | undefined>) {
  const { page, pageSize } = parsePaging(query, 30, 100);
  const now = new Date();
  const where: Prisma.SourcingQuoteWhereInput = scope(actor);
  if (query.inquiryId) where.inquiryId = inquiryId(query.inquiryId);
  switch (query.group ?? query.status ?? "all") {
    case "all": break;
    case "pending": where.status = "pending"; where.expiresAt = { gt: now }; break;
    case "ongoing": where.status = "confirmed"; where.progress = { not: "shipped" }; break;
    case "completed": where.status = "confirmed"; where.progress = "shipped"; break;
    case "confirmed": where.status = "confirmed"; break;
    case "voided": where.status = "voided"; break;
    case "expired": where.OR = [{ status: "expired" }, { status: "pending", expiresAt: { lte: now } }]; break;
    default: throw new BusinessError("报价单分组有误");
  }
  const [total, rows] = await Promise.all([
    prisma.sourcingQuote.count({ where }),
    prisma.sourcingQuote.findMany({ where, select: fieldsFor(actor),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { page, pageSize, total, items: rows.map(q => view(actor, q, now)) };
}

// 调用方持有询价锁。系统事件只写稳定的事件键，内部原因只进审计。
async function record(tx: Tx, actor: Actor, q: SourcingQuote, action: string, event: string,
  before: SourcingQuote | null, reason?: string | null) {
  const { companyId, clientId, inquiryId, id } = q;
  const card = action === "create";
  const status = card ? "quoted" : action === "confirm" ? "done" :
    before?.status === "pending" && (action === "void" || action === "expire") ? "following" : undefined;
  const where = { id: inquiryId, companyId, clientId };
  const inquiry = await tx.sourcingInquiry.findUniqueOrThrow({ where, select: { lastMessageAt: true } });
  const createdAt = new Date(Math.max(Date.now(), inquiry.lastMessageAt.getTime() + 1));
  await tx.sourcingInquiry.update({ where, data: { status, lastMessageAt: createdAt } });
  await tx.sourcingInquiryMessage.create({ data: {
    companyId, inquiryId, quoteId: id, kind: card ? "quote" : "system", content: card ? q.quoteNo : event, createdAt,
    senderRole: card ? actor.role : "system", senderId: card ? actor.userId : "system", senderName: card ? actor.staffName : null,
  } });
  await writeSourcingAudit(tx, actor, { resourceType: "SourcingQuote", resourceId: id,
    action: action.replace(/-/g, "_").toUpperCase(), before, after: q, remark: reason || event });
}

export async function createQuote(actor: Actor, body: Body) {
  const id = inquiryId(body.inquiryId);
  if (id.includes("\0")) throw new BusinessError("询价编号有误");
  const input = parseQuote(body);
  const ids = [...new Set(input.rows.flatMap(r => r.productId ? [r.productId] : []))].sort();
  const { companyId } = actor;
  const result = await prisma.$transaction(async tx => {
    // 公司目录锁同时串行化本公司取最大流水，锁序为目录 → 产品（固定顺序）→ 询价。
    await lockSourcingCatalog(tx, companyId);
    for (const productId of ids) await lockSourcingProduct(tx, productId);
    await lockSourcingInquiry(tx, id);
    const inquiry = await tx.sourcingInquiry.findFirst({ where: { companyId, id }, select: { clientId: true, status: true } });
    if (!inquiry) throw new BusinessError("找不到这张询价", 404, "NOT_FOUND");
    if (inquiry.status === "quoted") throw new BusinessError("请先作废报价单");
    if (!["open", "following"].includes(inquiry.status)) throw new BusinessError("只能给待接手或跟进中的询价出单");
    const products = await tx.sourcingProduct.findMany({ where: { ...listed(companyId), id: { in: ids } },
      select: { id: true, nameTh: true, unit: true, unitPriceFen: true, images: { select: { imagePath: true },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }], take: 1 } } });
    const { lines, ...amounts } = priceQuote(input, products);
    const createdAt = new Date();
    const prefix = "DHS-" + thaiDateKey(createdAt) + "-";
    const last = await tx.sourcingQuote.findFirst({ where: { companyId, quoteNo: { startsWith: prefix } },
      orderBy: { quoteNo: "desc" }, select: { quoteNo: true } });
    const seq = last ? Number(last.quoteNo.slice(-3)) + 1 : 1;
    if (seq > 999) throw new BusinessError("今天的报价单号已用完");
    const q = await tx.sourcingQuote.create({ data: { ...amounts, companyId, clientId: inquiry.clientId, inquiryId: id,
      createdAt, createdBy: actor.userId, quoteNo: prefix + String(seq).padStart(3, "0"),
      expiresAt: new Date(createdAt.getTime() + 7 * 86400000), lines: { create: lines } } });
    await record(tx, actor, q, "create", "quote_created", null);
    return { q, detail: await writtenDetail(tx, actor, q) };
  });
  notifyQuote(result.q, "quote_created");
  return result.detail;
}

export async function changeQuote(actor: Actor, action: Action, body: Body, scanTime?: Date) {
  const where = { ...scope(actor), id: quoteId(body.id) };
  const result = await prisma.$transaction(async tx => {
    const ref = await tx.sourcingQuote.findFirst({ where, select: { inquiryId: true } });
    if (!ref) throw missing();
    await lockSourcingInquiry(tx, ref.inquiryId);
    const q = await tx.sourcingQuote.findFirst({ where });
    if (!q) throw missing();
    const next = transition(q, action, body, actor.userId, actor.role === "admin", scanTime ?? new Date());
    if (!next) return { detail: action === "expire" ? null : await writtenDetail(tx, actor, q) };
    const { trackingNo } = next.data;
    if (trackingNo) {
      const { companyId, clientId } = q;
      const found = await tx.shipment.findFirst({ where: { companyId, trackingNo, order: { companyId, clientId } }, select: { id: true } });
      if (!found) throw new BusinessError("找不到这个客户的这张运单");
    }
    const updated = await tx.sourcingQuote.update({ where, data: next.data });
    await record(tx, actor, updated, action, next.event, q, next.reason);
    return { q: updated, event: next.event, detail: action === "expire" ? { id: q.id } : await writtenDetail(tx, actor, updated) };
  });
  if (result.q) notifyQuote(result.q, result.event);
  return result.detail;
}
