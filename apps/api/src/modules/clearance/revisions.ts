/**
 * 尾货客户上传：员工审核「已上架商品的待审改动」（2026-12-18，第 99 轮）。存法见 revision-view.ts，卖家怎么写见 seller.ts。
 *
 * 只给有审核权限的（admin 默认有）；公司只从登录信息里取，别家公司的一律「找不到」。
 *   · 待审列表：本公司全部 pending 的改动（先提交的在前），带商品现在的样子、改后的整份内容和图片、改了哪几项、卖家名字电话。
 *   · 通过 { revisionId, listPriceSatang? }：卖家价变了必须重新填对外价（≥ 新卖家价）；没变可以不填（沿用原来的对外价），填了也要 ≥ 卖家价。
 *     整份内容套到商品上，图片按改动里的那一组整组换掉（原来的图片行删掉、按顺序重建；文件都不删），商品状态不变（上架中的保持上架）。
 *     改后的内容再核一次：品名等基本栏目、卖家价 / 府 / 取货信息都齐、图片 1–9 张、分类还在。
 *   · 退回 { revisionId, comment }：必须写意见（最多 500 字），只改这一条的状态，商品一点不动（旧版照常卖）；卖家看得到意见。
 *   · 不能审自己提交的、也不能审自己发的商品（客户提交的天然满足，照样核）。
 * 排队：分类锁 → 商品锁（跟改商品一样），拿到以后重读改动和商品再判。
 * 审计：改动 resourceType = ClearanceProductRevision（APPROVE / REJECT）；商品 resourceType = ClearanceProduct（REVISION_APPLY，记改前改后和图片）。
 */
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import {
  AUDIT_PRODUCT, AUDIT_REVISION, IMAGES_MAX, MSG, PRICE_MAX_SATANG, PRODUCT_NAME_MAX, PRODUCT_SPEC_MAX, QTY_MAX, REJECT_COMMENT_MAX,
  CLEARANCE_UNITS, charCount, isOneOf, lockClearanceCategories, lockClearanceProduct, parseId, writeClearanceAudit,
  type ClearanceActor, type Parsed, type Tx,
} from "./common";
import { PRODUCT_SNAP_SELECT, productSnapshot, sellersOf } from "./products";
import { REVISION_SELECT, parseRevisionFields, parseRevisionImages, toStaffRevisionViews, type StaffRevisionView } from "./revision-view";
import { notifySeller } from "./seller-notify";
import { isThaiProvinceKey } from "../../../../../packages/shared-types/thai-provinces";

export const REVISION_MSG = {
  notFound: "找不到这条改动",
  notPending: "这条改动已经审核过了",
  missingId: "缺少改动编号",
  selfReview: "不能审核自己提交的改动",
  listPriceRequired: "卖家价改了，请重新填对外价",
  invalid: "改动的内容不完整，请退回让卖家改",
} as const;

export function parseRevisionApprove(body: unknown): Parsed<{ revisionId: string; listPriceSatang: number | null }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const revisionId = parseId(b.revisionId);
  if (!revisionId) return { error: REVISION_MSG.missingId };
  const v = b.listPriceSatang;
  if (v === undefined || v === null) return { revisionId, listPriceSatang: null };
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) return { error: "对外价必须大于 0（按萨当填整数）" };
  if (v > PRICE_MAX_SATANG) return { error: "对外价最多 1000 万泰铢" };
  return { revisionId, listPriceSatang: v };
}

export function parseRevisionReject(body: unknown): Parsed<{ revisionId: string; comment: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const revisionId = parseId(b.revisionId);
  if (!revisionId) return { error: REVISION_MSG.missingId };
  const comment = typeof b.comment === "string" ? b.comment.trim() : "";
  if (!comment) return { error: "请填写退回意见" };
  if (charCount(comment) > REJECT_COMMENT_MAX) return { error: `退回意见最多 ${REJECT_COMMENT_MAX} 个字` };
  return { revisionId, comment };
}

export interface StaffRevisionItem extends StaffRevisionView {
  product: {
    id: string; name: string; status: string; listPriceSatang: number; sellerPriceSatang: number | null; stock: number;
    categoryId: string; unit: string; minOrderQty: number; specText: string | null; locationProvince: string | null;
    pickupAddress: string | null; pickupContactName: string | null; pickupContactPhone: string | null;
  };
  seller: { id: string; name: string | null; phone: string | null } | null;
}

/** 待审改动列表（本公司全部 pending，先提交的在前） */
export async function listPendingRevisions(actor: ClearanceActor, paging: { page: number; pageSize: number }) {
  const where = { companyId: actor.companyId, status: "pending" };
  const [total, rows] = await Promise.all([
    prisma.clearanceProductRevision.count({ where }),
    prisma.clearanceProductRevision.findMany({ where, select: REVISION_SELECT, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], skip: (paging.page - 1) * paging.pageSize, take: paging.pageSize }),
  ]);
  return { items: await toItems(actor, rows), page: paging.page, pageSize: paging.pageSize, total };
}

async function toItems(actor: ClearanceActor, rows: Parameters<typeof toStaffRevisionViews>[1]): Promise<StaffRevisionItem[]> {
  const views = await toStaffRevisionViews(actor.companyId, rows);
  const products = await prisma.clearanceProduct.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.productId))] }, companyId: actor.companyId },
    select: {
      id: true, name: true, status: true, unitPriceSatang: true, sellerPriceSatang: true, stock: true, categoryId: true, unit: true, minOrderQty: true,
      specText: true, locationProvince: true, pickupAddress: true, pickupContactName: true, pickupContactPhone: true, sellerId: true,
    },
  });
  const productOf = new Map(products.map((p) => [p.id, p]));
  const sellers = await sellersOf(actor.companyId, products.map((p) => p.sellerId));
  return views.filter((v) => productOf.has(v.productId)).map((v) => {
    const p = productOf.get(v.productId)!;
    const s = p.sellerId ? sellers.get(p.sellerId) : undefined;
    return {
      ...v,
      product: {
        id: p.id, name: p.name, status: p.status, listPriceSatang: p.unitPriceSatang, sellerPriceSatang: p.sellerPriceSatang, stock: p.stock,
        categoryId: p.categoryId, unit: p.unit, minOrderQty: p.minOrderQty, specText: p.specText, locationProvince: p.locationProvince,
        pickupAddress: p.pickupAddress, pickupContactName: p.pickupContactName, pickupContactPhone: p.pickupContactPhone,
      },
      seller: p.sellerId ? { id: p.sellerId, name: s?.name ?? null, phone: s?.phone ?? null } : null,
    };
  });
}

async function loadRevisionItem(actor: ClearanceActor, id: string): Promise<StaffRevisionItem> {
  const row = await prisma.clearanceProductRevision.findFirst({ where: { id, companyId: actor.companyId }, select: REVISION_SELECT });
  if (!row) throw new BusinessError(REVISION_MSG.notFound, 404, "NOT_FOUND");
  const [item] = await toItems(actor, [row]);
  if (!item) throw new BusinessError(REVISION_MSG.notFound, 404, "NOT_FOUND");
  return item;
}

/** 锁外先读出商品编号（不会变），锁里重读再判 */
async function headOf(actor: ClearanceActor, id: string): Promise<{ productId: string }> {
  const head = await prisma.clearanceProductRevision.findFirst({ where: { id, companyId: actor.companyId }, select: { productId: true } });
  if (!head) throw new BusinessError(REVISION_MSG.notFound, 404, "NOT_FOUND");
  return head;
}

async function loadPendingLocked(tx: Tx, actor: ClearanceActor, id: string) {
  const rev = await tx.clearanceProductRevision.findFirst({ where: { id, companyId: actor.companyId }, select: REVISION_SELECT });
  if (!rev) throw new BusinessError(REVISION_MSG.notFound, 404, "NOT_FOUND");
  if (rev.status !== "pending") throw new BusinessError(REVISION_MSG.notPending);
  if (rev.submittedBy === actor.userId) throw new BusinessError(REVISION_MSG.selfReview, 403, "FORBIDDEN");
  const product = await tx.clearanceProduct.findFirst({ where: { id: rev.productId, companyId: actor.companyId, deletedAt: null }, select: PRODUCT_SNAP_SELECT });
  if (!product) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  if (product.createdBy === actor.userId) throw new BusinessError(REVISION_MSG.selfReview, 403, "FORBIDDEN");
  return { rev, product };
}

export async function approveRevision(actor: ClearanceActor, revisionId: string, listPriceSatang: number | null): Promise<StaffRevisionItem> {
  const { productId } = await headOf(actor, revisionId);
  const event = await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceCategories(tx, actor.companyId);
    await lockClearanceProduct(tx, productId);
    const { rev, product } = await loadPendingLocked(tx, actor, revisionId);
    const f = parseRevisionFields(rev.fieldsJson);
    const images = parseRevisionImages(rev.imagesJson);
    // 改后的内容再核一次（卖家写的时候已经按同一套核过，这里当最后一道）
    const ok = f.name.trim() && charCount(f.name) <= PRODUCT_NAME_MAX && f.categoryId && isOneOf(CLEARANCE_UNITS, f.unit)
      && Number.isInteger(f.minOrderQty) && f.minOrderQty > 0 && f.minOrderQty <= QTY_MAX && (f.specText === null || charCount(f.specText) <= PRODUCT_SPEC_MAX)
      && images.length >= 1 && images.length <= IMAGES_MAX && (f.locationProvince === null || isThaiProvinceKey(f.locationProvince));
    if (!ok) throw new BusinessError(REVISION_MSG.invalid);
    if (f.sellerPriceSatang === null || !f.locationProvince || !f.pickupAddress || !f.pickupContactName || !f.pickupContactPhone) {
      throw new BusinessError(MSG.submitSellerInfo);
    }
    const cat = await tx.clearanceCategory.findFirst({ where: { id: f.categoryId, companyId: actor.companyId, deletedAt: null }, select: { id: true } });
    if (!cat) throw new BusinessError("分类不存在或已删除，请退回让卖家重新选择");
    const sellerPriceChanged = f.sellerPriceSatang !== product.sellerPriceSatang;
    if (sellerPriceChanged && listPriceSatang === null) throw new BusinessError(REVISION_MSG.listPriceRequired);
    const listPrice = listPriceSatang ?? product.unitPriceSatang;
    if (listPrice < f.sellerPriceSatang) throw new BusinessError(MSG.listPriceBelowSeller);

    const oldImages = await tx.clearanceProductImage.findMany({ where: { productId }, select: { id: true, imagePath: true }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
    const after = await tx.clearanceProduct.update({
      where: { id: productId },
      data: {
        name: f.name, specText: f.specText, categoryId: f.categoryId, unit: f.unit, minOrderQty: f.minOrderQty,
        sellerPriceSatang: f.sellerPriceSatang, locationProvince: f.locationProvince,
        pickupAddress: f.pickupAddress, pickupContactName: f.pickupContactName, pickupContactPhone: f.pickupContactPhone,
        unitPriceSatang: listPrice,
      },
      select: PRODUCT_SNAP_SELECT,
    });
    // 图片整组换：原来的行删掉（文件保留，/images 是公开长缓存），按改动里的顺序重建
    await tx.clearanceProductImage.deleteMany({ where: { productId } });
    for (const [i, img] of images.entries()) {
      await tx.clearanceProductImage.create({ data: { productId, imagePath: img.path, sortOrder: i + 1 } });
    }
    const now = new Date();
    await tx.clearanceProductRevision.update({ where: { id: rev.id }, data: { status: "approved", reviewedBy: actor.userId, reviewedAt: now } });
    await writeClearanceAudit(tx, actor, {
      action: "REVISION_APPLY", resourceType: AUDIT_PRODUCT, resourceId: productId,
      before: { ...productSnapshot(product), images: oldImages.map((i) => i.imagePath) },
      after: { ...productSnapshot(after), images: images.map((i) => i.path), revisionId: rev.id },
      remark: `客户上传的尾货商品改动审核通过，套到商品上（对外价 ${listPrice} 萨当）`,
    });
    await writeClearanceAudit(tx, actor, {
      action: "APPROVE", resourceType: AUDIT_REVISION, resourceId: rev.id, before: { productId, status: "pending" },
      after: { productId, status: "approved", listPriceSatang: listPrice }, remark: "尾货商品待审改动审核通过",
    });
    return product.sellerId ? { companyId: actor.companyId, sellerId: product.sellerId, productId, revisionId: rev.id } : null;
  }, { timeout: 30000, maxWait: 10000 });
  if (event) notifySeller({ kind: "revision_approved", ...event });
  return loadRevisionItem(actor, revisionId);
}

export async function rejectRevision(actor: ClearanceActor, revisionId: string, comment: string): Promise<StaffRevisionItem> {
  const { productId } = await headOf(actor, revisionId);
  const event = await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, productId);
    const { rev, product } = await loadPendingLocked(tx, actor, revisionId);
    await tx.clearanceProductRevision.update({ where: { id: rev.id }, data: { status: "rejected", rejectComment: comment, reviewedBy: actor.userId, reviewedAt: new Date() } });
    await writeClearanceAudit(tx, actor, {
      action: "REJECT", resourceType: AUDIT_REVISION, resourceId: rev.id, before: { productId, status: "pending" },
      after: { productId, status: "rejected", rejectComment: comment }, remark: `尾货商品待审改动退回：${comment}`,
    });
    return product.sellerId ? { companyId: actor.companyId, sellerId: product.sellerId, productId, revisionId: rev.id } : null;
  });
  if (event) notifySeller({ kind: "revision_rejected", ...event });
  return loadRevisionItem(actor, revisionId);
}
