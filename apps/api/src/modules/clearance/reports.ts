/**
 * 尾货举报（2026-12-18，第 99 轮；App 商品页的举报按钮第 102 轮做，苹果对用户上传内容的要求）。
 *
 *   · 客户举报（只给 client）{ productId, reason, note? }：只能举报买家看得到的商品（上架中、没删、卖家没停用）；
 *     原因只认 prohibited 违禁品 / counterfeit 假冒 / misleading 描述不符 / offensive 不当内容 / other 其他，说明可选、最多 500 字。
 *     同一个客户对同一件商品同时只能有一条 open（锁里查 + 库里部分唯一索引兜底）。每个客户每分钟最多 10 条。
 *   · 员工（审核权限；第 100 轮起所有员工都有）：列表按状态筛；处理 { id, action: "dismiss" | "offline", note }（第 100 轮起备注必填）：
 *     dismiss → dismissed；offline → 同时把商品下架（原因：手动），actioned。只有 open 的能处理。
 *   · 举报人只给后台看唛头（= 账号），卖家永远看不到谁举报的（卖家接口里没有举报）。
 * 排队：举报和处理都拿这件商品的 lockClearanceProduct，拿到以后重读再判。
 * 审计：resourceType = ClearanceReport（CREATE / DISMISS / ACTION）；下架商品另写一条 ClearanceProduct OFFLINE。
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { canSeeOperatorIdentity } from "../core/operator-visibility";
import { checkRateLimit, rateLimitKey } from "../core/rate-limit";
import {
  AUDIT_PRODUCT, AUDIT_REPORT, MSG, REPORT_NOTE_MAX, REPORT_REASONS, REPORT_STATUSES, charCount, isOneOf, lockClearanceProduct, parseId, parsePaging,
  safeImageUrl, writeClearanceAudit, type ClearanceActor, type Parsed, type ReportReason, type ReportStatus, type Tx,
} from "./common";
import { PRODUCT_SNAP_SELECT, productSnapshot, sellersOf } from "./products";
import { sellerVisibilityWhere } from "./visibility";

export const REPORT_PER_MINUTE = 10;

export const REPORT_MSG = {
  notFound: "找不到这条举报",
  missingId: "缺少举报编号",
  reason: "请选择举报原因",
  noteLong: `说明最多 ${REPORT_NOTE_MAX} 个字`,
  duplicate: "你已经举报过这件商品，我们正在处理",
  handled: "这条举报已经处理过了",
  action: "处理方式只能是驳回或下架",
  badStatus: "状态筛选不对",
  tooFast: "举报得太快了，请稍后再试",
  noteRequired: "请填写处理备注",
} as const;

const cleanNote = (v: unknown): string | null | { error: string } => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return { error: REPORT_MSG.noteLong };
  const t = v.replace(/\r\n/g, "\n").trim();
  if (charCount(t) > REPORT_NOTE_MAX) return { error: REPORT_MSG.noteLong };
  return t || null;
};

export function parseReportCreate(body: unknown): Parsed<{ productId: string; reason: ReportReason; note: string | null }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const productId = parseId(b.productId);
  if (!productId) return { error: "缺少商品编号" };
  if (!isOneOf(REPORT_REASONS, b.reason)) return { error: REPORT_MSG.reason };
  const note = cleanNote(b.note);
  if (note && typeof note === "object") return note;
  return { productId, reason: b.reason, note: note as string | null };
}

export function parseReportResolve(body: unknown): Parsed<{ id: string; action: "dismiss" | "offline"; note: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: REPORT_MSG.missingId };
  if (b.action !== "dismiss" && b.action !== "offline") return { error: REPORT_MSG.action };
  const note = cleanNote(b.note);
  if (note && typeof note === "object") return note;
  // 第 100 轮：驳回、下架都必须写备注（后台页面也先核一遍）
  if (!note) return { error: REPORT_MSG.noteRequired };
  return { id, action: b.action, note: note as string };
}

export function parseReportQuery(query: Record<string, string | undefined>): Parsed<{ status: ReportStatus | "all"; page: number; pageSize: number }> {
  const raw = query.status === undefined || query.status === "" ? "open" : query.status;
  if (raw !== "all" && !isOneOf(REPORT_STATUSES, raw)) return { error: REPORT_MSG.badStatus };
  return { status: raw as ReportStatus | "all", ...parsePaging(query, 30, 100) };
}

export function reportRateLimited(userId: string): boolean {
  return checkRateLimit(rateLimitKey(userId, "clearance-report-create"), REPORT_PER_MINUTE, 60_000);
}

const SNAP_SELECT = {
  id: true, companyId: true, productId: true, reporterId: true, reason: true, note: true, status: true, handledBy: true, handledAt: true, handleNote: true, createdAt: true,
} as const;
type SnapRow = Prisma.ClearanceReportGetPayload<{ select: typeof SNAP_SELECT }>;
const snapshot = (r: SnapRow) => ({
  productId: r.productId, reporterId: r.reporterId, reason: r.reason, note: r.note, status: r.status, handledBy: r.handledBy,
  handledAt: r.handledAt ? r.handledAt.toISOString() : null, handleNote: r.handleNote,
});

/** 客户举报：只回编号、状态、时间（别的都不给） */
export async function createReport(actor: ClearanceActor, input: { productId: string; reason: ReportReason; note: string | null }) {
  const id = await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, input.productId);
    const p = await tx.clearanceProduct.findFirst({
      where: { id: input.productId, companyId: actor.companyId, status: "listed", deletedAt: null, ...(await sellerVisibilityWhere(tx, actor.companyId)) },
      select: { id: true },
    });
    if (!p) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
    const dup = await tx.clearanceReport.findFirst({ where: { productId: p.id, reporterId: actor.userId, status: "open" }, select: { id: true } });
    if (dup) throw new BusinessError(REPORT_MSG.duplicate);
    try {
      const row = await tx.clearanceReport.create({
        data: { companyId: actor.companyId, productId: p.id, reporterId: actor.userId, reason: input.reason, note: input.note, status: "open" },
        select: SNAP_SELECT,
      });
      await writeClearanceAudit(tx, actor, { action: "CREATE", resourceType: AUDIT_REPORT, resourceId: row.id, before: null, after: snapshot(row), remark: "客户举报尾货商品" });
      return row.id;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new BusinessError(REPORT_MSG.duplicate);
      throw e;
    }
  });
  const row = await prisma.clearanceReport.findUnique({ where: { id }, select: { id: true, status: true, createdAt: true } });
  return { id: row!.id, status: row!.status, createdAt: row!.createdAt.toISOString() };
}

export interface StaffReportView {
  id: string;
  productId: string;
  productName: string;
  productStatus: string;
  mainImageUrl: string | null;
  source: "staff" | "seller";
  seller: { id: string; name: string | null; phone: string | null } | null;
  /** 举报人唛头（= 账号） */
  reporterMark: string;
  reason: string;
  note: string | null;
  status: string;
  handledAt: string | null;
  handleNote: string | null;
  handledByMe: boolean;
  /** 只给 admin：谁处理的 */
  handledBy?: string | null;
  handledByName?: string | null;
  createdAt: string;
}

async function toViews(viewer: ClearanceActor, rows: SnapRow[]): Promise<StaffReportView[]> {
  if (rows.length === 0) return [];
  const productIds = [...new Set(rows.map((r) => r.productId))];
  const [products, images] = await Promise.all([
    prisma.clearanceProduct.findMany({ where: { id: { in: productIds }, companyId: viewer.companyId }, select: { id: true, name: true, status: true, deletedAt: true, sellerId: true } }),
    prisma.clearanceProductImage.findMany({ where: { productId: { in: productIds } }, select: { productId: true, imagePath: true }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }] }),
  ]);
  const productOf = new Map(products.map((p) => [p.id, p]));
  const main = new Map<string, string>();
  for (const img of images) if (!main.has(img.productId)) main.set(img.productId, img.imagePath);
  const admin = canSeeOperatorIdentity(viewer.role);
  const people = await sellersOf(viewer.companyId, [...products.map((p) => p.sellerId), ...(admin ? rows.map((r) => r.handledBy) : [])]);
  return rows.map((r) => {
    const p = productOf.get(r.productId);
    const seller = p?.sellerId ? people.get(p.sellerId) : undefined;
    const u = admin && r.handledBy ? people.get(r.handledBy) : undefined; // 处理人（员工），只给超管
    return {
      id: r.id,
      productId: r.productId,
      productName: p?.name ?? "",
      productStatus: !p ? "" : p.deletedAt ? "deleted" : p.status,
      mainImageUrl: safeImageUrl(main.get(r.productId)),
      source: p?.sellerId ? "seller" : "staff",
      seller: p?.sellerId ? { id: p.sellerId, name: seller?.name ?? null, phone: seller?.phone ?? null } : null,
      reporterMark: r.reporterId,
      reason: r.reason,
      note: r.note,
      status: r.status,
      handledAt: r.handledAt ? r.handledAt.toISOString() : null,
      handleNote: r.handleNote,
      handledByMe: !!r.handledBy && r.handledBy === viewer.userId,
      ...(admin ? { handledBy: r.handledBy, handledByName: u?.name ?? null } : {}),
      createdAt: r.createdAt.toISOString(),
    };
  });
}

/** 员工的举报列表（默认只看 open；先举报的在前）；顺带各状态条数 */
export async function listReports(viewer: ClearanceActor, q: { status: ReportStatus | "all"; page: number; pageSize: number }) {
  const base = { companyId: viewer.companyId };
  const where = { ...base, ...(q.status === "all" ? {} : { status: q.status }) };
  const [total, rows, grouped] = await Promise.all([
    prisma.clearanceReport.count({ where }),
    prisma.clearanceReport.findMany({ where, select: SNAP_SELECT, orderBy: [{ createdAt: "asc" }, { id: "asc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.clearanceReport.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
  ]);
  const counts = Object.fromEntries(REPORT_STATUSES.map((s) => [s, 0])) as Record<ReportStatus, number>;
  for (const g of grouped) if (isOneOf(REPORT_STATUSES, g.status)) counts[g.status] = g._count._all;
  return { items: await toViews(viewer, rows), page: q.page, pageSize: q.pageSize, total, counts };
}

/** 处理：dismiss 驳回；offline 下架商品（上架中 / 待审核的改成已下架，原因手动）并记 actioned */
export async function resolveReport(actor: ClearanceActor, input: { id: string; action: "dismiss" | "offline"; note: string | null }): Promise<StaffReportView> {
  const head = await prisma.clearanceReport.findFirst({ where: { id: input.id, companyId: actor.companyId }, select: { productId: true } });
  if (!head) throw new BusinessError(REPORT_MSG.notFound, 404, "NOT_FOUND");
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, head.productId);
    const before = await tx.clearanceReport.findFirst({ where: { id: input.id, companyId: actor.companyId }, select: SNAP_SELECT });
    if (!before) throw new BusinessError(REPORT_MSG.notFound, 404, "NOT_FOUND");
    if (before.status !== "open") throw new BusinessError(REPORT_MSG.handled);
    if (input.action === "offline") {
      const p = await tx.clearanceProduct.findFirst({ where: { id: head.productId, companyId: actor.companyId }, select: PRODUCT_SNAP_SELECT });
      if (p && !p.deletedAt && (p.status === "listed" || p.status === "pending")) {
        const after = await tx.clearanceProduct.update({ where: { id: p.id }, data: { status: "offline", offlineReason: "manual" }, select: PRODUCT_SNAP_SELECT });
        await writeClearanceAudit(tx, actor, {
          action: "OFFLINE", resourceType: AUDIT_PRODUCT, resourceId: p.id, before: productSnapshot(p), after: productSnapshot(after),
          remark: `处理举报 ${before.id}：下架尾货商品`,
        });
      }
    }
    const after = await tx.clearanceReport.update({
      where: { id: before.id },
      data: { status: input.action === "offline" ? "actioned" : "dismissed", handledBy: actor.userId, handledAt: new Date(), handleNote: input.note },
      select: SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, {
      action: input.action === "offline" ? "ACTION" : "DISMISS", resourceType: AUDIT_REPORT, resourceId: before.id, before: snapshot(before), after: snapshot(after),
      remark: input.action === "offline" ? "处理尾货举报：下架商品" : "处理尾货举报：驳回",
    });
  });
  const row = await prisma.clearanceReport.findFirst({ where: { id: input.id, companyId: actor.companyId }, select: SNAP_SELECT });
  return (await toViews(actor, [row!]))[0];
}
