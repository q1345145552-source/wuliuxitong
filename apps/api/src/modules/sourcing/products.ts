import type { Prisma } from "@prisma/client";
import {
  CARTON_CM_MAX, CARTON_SPEC_KEYS, CARTON_SPEC_ZH, UNITS_PER_CARTON_MAX, isCargoType, isCartonCm, isSourcingWarehouse, isUnitsPerCarton,
  type CargoType, type CartonSpecKey, type SourcingWarehouseId,
} from "../../../../../packages/shared-types/sourcing-freight";
import { recordNewArrival } from "../clearance/push";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { canSeeOperatorIdentity } from "../core/operator-visibility";
import { deleteImageFile, saveImageToDisk } from "../orders/image-storage";
import {
  AUDIT_PRODUCT, SOURCING_STATUSES, cartonIncompleteMessage, SOURCING_UNITS, IMAGES_MAX, MSG,
  PRICE_MAX_FEN, PRODUCT_NAME_MAX, PRODUCT_NOTE_MAX, PRODUCT_SPEC_MAX, QTY_MAX, REJECT_COMMENT_MAX,
  charCount, hasControlChar, isOneOf, lockSourcingCatalog, lockSourcingProduct, parseId, parsePaging, safeImageUrl,
  writeSourcingAudit, type SourcingActor, type SourcingPermission, type SourcingStatus, type SourcingUnit,
  type Parsed, type Tx,
} from "./common";
import { assertFactoryUsable } from "./factories";
import type { ProductImageInput } from "../clearance/products";

const SNAP_SELECT = {
  id: true, companyId: true, nameTh: true, categoryId: true, unitPriceFen: true, unit: true, minOrderQty: true, nameZh: true, priceUpdatedAt: true,
  specText: true, manufacturerId: true, internalNote: true, status: true, offlineReason: true, rejectComment: true,
  createdBy: true, reviewedBy: true, reviewedAt: true, listedAt: true, deletedAt: true,
  cartonLengthCm: true, cartonWidthCm: true, cartonHeightCm: true, unitsPerCarton: true, cargoType: true, shipWarehouseId: true,
} as const;

type SnapRow = {
  id: string; companyId: string; nameTh: string; categoryId: string; unitPriceFen: number; unit: string; minOrderQty: number; priceUpdatedAt: Date; nameZh: string | null;
  specText: string | null; manufacturerId: string; internalNote: string | null; status: string; offlineReason: string | null; rejectComment: string | null;
  createdBy: string; reviewedBy: string | null; reviewedAt: Date | null; listedAt: Date | null; deletedAt: Date | null;
  cartonLengthCm: Prisma.Decimal | number | null; cartonWidthCm: Prisma.Decimal | number | null; cartonHeightCm: Prisma.Decimal | number | null;
  unitsPerCarton: number | null; cargoType: string | null; shipWarehouseId: string | null;
};

/** 数据库里 numeric(6,1) 读出来是 Decimal，对外一律给数字 */
const cm = (v: Prisma.Decimal | number | null | undefined): number | null => (v === null || v === undefined ? null : Number(v.toString()));

/** 6 项装箱规格（数字化后），给快照、员工详情用 */
function cartonSpecOf(p: SnapRow) {
  return {
    cartonLengthCm: cm(p.cartonLengthCm), cartonWidthCm: cm(p.cartonWidthCm), cartonHeightCm: cm(p.cartonHeightCm),
    unitsPerCarton: p.unitsPerCarton, cargoType: p.cargoType, shipWarehouseId: p.shipWarehouseId,
  };
}

/** 提交审核、审核通过前核一遍：6 项缺哪几项（中文名，按固定顺序） */
export function missingCartonSpec(p: Partial<Record<CartonSpecKey, unknown>>): string[] {
  return CARTON_SPEC_KEYS.filter((k) => p[k] === null || p[k] === undefined).map((k) => CARTON_SPEC_ZH[k]);
}

function assertCartonSpecComplete(p: SnapRow): void {
  const missing = missingCartonSpec(cartonSpecOf(p));
  if (missing.length > 0) throw new BusinessError(cartonIncompleteMessage(missing));
}

function snapshot(p: SnapRow): Record<string, unknown> {
  return {
    nameTh: p.nameTh, categoryId: p.categoryId, unitPriceFen: p.unitPriceFen, unit: p.unit, minOrderQty: p.minOrderQty, nameZh: p.nameZh, priceUpdatedAt: p.priceUpdatedAt,
    specText: p.specText, factoryId: p.manufacturerId, internalNote: p.internalNote, status: p.status, offlineReason: p.offlineReason,
    rejectComment: p.rejectComment, createdBy: p.createdBy, reviewedBy: p.reviewedBy,
    reviewedAt: p.reviewedAt ? p.reviewedAt.toISOString() : null, listedAt: p.listedAt ? p.listedAt.toISOString() : null,
    ...cartonSpecOf(p),
  };
}

/* ══════════════════════════ 读请求 ══════════════════════════ */

export interface ProductFields {
  nameTh: string;
  categoryId: string;
  unitPriceFen: number;
  unit: SourcingUnit;
  minOrderQty: number;
  nameZh: string | null;
  specText: string | null;
  factoryId: string;
  internalNote: string | null;
  /** 装箱规格 6 项（第 95 轮）：草稿可以不填；带了就校验；null = 清空 */
  cartonLengthCm?: number | null;
  cartonWidthCm?: number | null;
  cartonHeightCm?: number | null;
  unitsPerCarton?: number | null;
  cargoType?: CargoType | null;
  shipWarehouseId?: SourcingWarehouseId | null;
}

const FIELD_KEYS = ["nameTh", "categoryId", "unitPriceFen", "unit", "minOrderQty", "nameZh", "specText", "factoryId", "internalNote", ...CARTON_SPEC_KEYS] as const;
/** 上架中的产品还能改的几项（另外图片也能改）。装箱规格也能改，老产品上架后能补 */
const LISTED_EDITABLE = new Set<string>(["unitPriceFen", "nameZh", "specText", "internalNote", ...CARTON_SPEC_KEYS]);

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

/** 逐项校验带上来的栏目（只看认得的这几个键，公司、状态、浏览次数这些带了也不看）。必填的缺了算错 */
function parseFields(b: Record<string, unknown>, required: boolean): Parsed<Partial<ProductFields>> {
  const out: Partial<ProductFields> = {};
  const has = (k: string) => b[k] !== undefined;

  if (has("nameTh") || required) {
    if (typeof b.nameTh !== "string" || !b.nameTh.trim()) return { error: "请填写品名" };
    const nameTh = b.nameTh.trim();
    if (charCount(nameTh) > PRODUCT_NAME_MAX) return { error: `品名最多 ${PRODUCT_NAME_MAX} 个字` };
    if (hasControlChar(nameTh)) return { error: "品名不能换行" };
    out.nameTh = nameTh;
  }
  if (has("categoryId") || required) {
    const id = parseId(b.categoryId);
    if (!id) return { error: "请选择分类" };
    out.categoryId = id;
  }
  if (has("unitPriceFen") || required) {
    const v = b.unitPriceFen;
    if (!isInt(v) || v <= 0) return { error: "单价必须大于 0（按分填整数）" };
    if (v > PRICE_MAX_FEN) return { error: "单价最多 100 万元" };
    out.unitPriceFen = v;
  }
  if (has("unit") || required) {
    if (!isOneOf(SOURCING_UNITS, b.unit)) return { error: "单位只能是个、件/套、箱、公斤、米" };
    out.unit = b.unit;
  }
  if (has("minOrderQty") || required) {
    const v = b.minOrderQty;
    if (!isInt(v) || v <= 0) return { error: "起订量必须是正整数" };
    if (v > QTY_MAX) return { error: `起订量最多 ${QTY_MAX}` };
    out.minOrderQty = v;
  }
  if (has("factoryId") || required) {
    const id = parseId(b.factoryId);
    if (!id) return { error: "请选择工厂" };
    out.factoryId = id;
  }
  if (has("nameZh") || required) {
    const v = b.nameZh ?? "";
    if (typeof v !== "string" || hasControlChar(v) || charCount(v.trim()) > PRODUCT_NAME_MAX) return { error: "中文名格式不对或超过 120 字" };
    out.nameZh = v.trim() || null;
  }
  if (has("specText") || (required && b.specText === undefined)) {
    const v = b.specText;
    if (v === undefined || v === null) out.specText = null;
    else if (typeof v !== "string") return { error: "规格说明的格式不对" };
    else {
      const t = v.trim();
      if (charCount(t) > PRODUCT_SPEC_MAX) return { error: `规格说明最多 ${PRODUCT_SPEC_MAX} 个字` };
      out.specText = t || null;
    }
  }
  if (has("internalNote") || (required && b.internalNote === undefined)) {
    const v = b.internalNote;
    if (v === undefined || v === null) out.internalNote = null;
    else if (typeof v !== "string") return { error: "内部备注的格式不对" };
    else {
      const t = v.trim();
      if (charCount(t) > PRODUCT_NOTE_MAX) return { error: `内部备注最多 ${PRODUCT_NOTE_MAX} 个字` };
      out.internalNote = t || null;
    }
  }
  // 装箱规格：只在带了的时候看（新建也不必填），null 表示清空
  for (const k of ["cartonLengthCm", "cartonWidthCm", "cartonHeightCm"] as const) {
    if (!has(k)) continue;
    const v = b[k];
    if (v === null) { out[k] = null; continue; }
    if (!isCartonCm(v)) return { error: `${CARTON_SPEC_ZH[k]}要填大于 0、不超过 ${CARTON_CM_MAX} 的数（厘米，最多 1 位小数）` };
    out[k] = Math.round(v * 10) / 10;
  }
  if (has("unitsPerCarton")) {
    const v = b.unitsPerCarton;
    if (v === null) out.unitsPerCarton = null;
    else if (!isUnitsPerCarton(v)) return { error: `每箱个数要填 1 到 ${UNITS_PER_CARTON_MAX} 的整数` };
    else out.unitsPerCarton = v;
  }
  if (has("cargoType")) {
    const v = b.cargoType;
    if (v === null) out.cargoType = null;
    else if (!isCargoType(v)) return { error: "货型只能是普货、商检货、敏感货、特货" };
    else out.cargoType = v;
  }
  if (has("shipWarehouseId")) {
    const v = b.shipWarehouseId;
    if (v === null) out.shipWarehouseId = null;
    else if (!isSourcingWarehouse(v)) return { error: "发货仓只能是义乌仓或广州仓" };
    else out.shipWarehouseId = v;
  }
  return out;
}

export function parseProductCreate(body: unknown): Parsed<ProductFields> {
  const r = parseFields((body ?? {}) as Record<string, unknown>, true);
  return r as Parsed<ProductFields>;
}

export function parseProductUpdate(body: unknown): Parsed<{ id: string; fields: Partial<ProductFields> }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少产品编号" };
  const fields = parseFields(b, false);
  if ("error" in fields) return fields;
  if (Object.keys(fields).length === 0) return { error: "没有要改的内容" };
  return { id, fields };
}

export function parseProductIdOnly(body: unknown): Parsed<{ id: string }> {
  const id = parseId((body as { id?: unknown } | null)?.id);
  return id ? { id } : { error: "缺少产品编号" };
}

export function parseReject(body: unknown): Parsed<{ id: string; comment: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少产品编号" };
  const comment = typeof b.comment === "string" ? b.comment.trim() : "";
  if (!comment) return { error: "请填写退回意见" };
  if (charCount(comment) > REJECT_COMMENT_MAX) return { error: `退回意见最多 ${REJECT_COMMENT_MAX} 个字` };
  return { id, comment };
}

/* ══════════════════════════ 输出（给后台页面） ══════════════════════════ */

export interface StaffProductImage { id: string; imageUrl: string | null; sortOrder: number }

export interface StaffProduct {
  id: string;
  nameTh: string;
  categoryId: string;
  categoryName: string;
  unitPriceFen: number;
  unit: string;
  minOrderQty: number;
  nameZh: string | null;
  factoryId: string;
  factoryName: string;
  priceUpdatedAt: string;
  priceStale: boolean;
  specText: string | null;
  internalNote: string | null;
  status: string;
  offlineReason: string | null;
  rejectComment: string | null;
  /** 装箱规格（第 95 轮），没填的是 null */
  cartonLengthCm: number | null;
  cartonWidthCm: number | null;
  cartonHeightCm: number | null;
  unitsPerCarton: number | null;
  cargoType: string | null;
  shipWarehouseId: string | null;
  /** 谁发的：只给 admin（老板 2026-09-15「是谁操作的只给管理员看」，core/operator-visibility.ts）；员工只拿 isMine */
  createdBy?: string;
  /** 谁审的：只给 admin，同上 */
  reviewedBy?: string | null;
  reviewedAt: string | null;
  listedAt: string | null;
  viewCount: number;
  mainImageUrl: string | null;
  imageCount: number;
  isMine: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StaffProductDetail extends StaffProduct { images: StaffProductImage[] }

const IMAGE_ORDER = [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }];

const STAFF_SELECT = {
  ...SNAP_SELECT, viewCount: true, createdAt: true, updatedAt: true,
  factory: { select: { factoryName: true } },
  category: { select: { categoryName: true } },
  _count: { select: { images: true } },
} as const;

type StaffRow = SnapRow & { viewCount: number; createdAt: Date; updatedAt: Date; factory: { factoryName: string }; category: { categoryName: string }; _count: { images: number } };

function toStaff(row: StaffRow, mainImage: string | null, viewer: SourcingActor): StaffProduct {
  return {
    id: row.id,
    nameTh: row.nameTh,
    categoryId: row.categoryId,
    categoryName: row.category.categoryName,
    unitPriceFen: row.unitPriceFen,
    unit: row.unit,
    minOrderQty: row.minOrderQty,
    nameZh: row.nameZh,
    factoryId: row.manufacturerId,
    factoryName: row.factory.factoryName,
    priceUpdatedAt: row.priceUpdatedAt.toISOString(),
    priceStale: Date.now() - row.priceUpdatedAt.getTime() > 90 * 86_400_000,
    specText: row.specText,
    internalNote: row.internalNote,
    status: row.status,
    offlineReason: row.offlineReason,
    rejectComment: row.rejectComment,
    ...cartonSpecOf(row),
    // 谁发的、谁审的：只给 admin，员工拿到的没有这两项
    ...(canSeeOperatorIdentity(viewer.role)
      ? {
        createdBy: row.createdBy,
        reviewedBy: row.reviewedBy,
      }
      : {}),
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    listedAt: row.listedAt ? row.listedAt.toISOString() : null,
    viewCount: row.viewCount,
    mainImageUrl: safeImageUrl(mainImage),
    imageCount: row._count.images,
    isMine: row.createdBy === viewer.userId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function toStaffList(viewer: SourcingActor, rows: StaffRow[]): Promise<StaffProduct[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const images = await prisma.sourcingProductImage.findMany({
    where: { productId: { in: ids } }, select: { productId: true, imagePath: true }, orderBy: IMAGE_ORDER,
  });
  const main = new Map<string, string>();
  for (const img of images) if (!main.has(img.productId)) main.set(img.productId, img.imagePath);
  return rows.map((r) => toStaff(r, main.get(r.id) ?? null, viewer));
}

export async function detailOf(viewer: SourcingActor, id: string, perms?: Perms): Promise<StaffProductDetail> {
  // 写入后的返回已在事务内检查归属。独立读取额外按发布权限限制创建人。
  const scope = perms ? visibleWhere(viewer, perms) : { companyId: viewer.companyId, deletedAt: null };
  const row = await prisma.sourcingProduct.findFirst({
    where: { id, ...scope },
    select: { ...STAFF_SELECT, images: { select: { id: true, imagePath: true, sortOrder: true }, orderBy: IMAGE_ORDER } },
  });
  if (!row) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  const images = row.images;
  const item = toStaff(row, images[0]?.imagePath ?? null, viewer);
  return { ...item, images: images.map((i) => ({ id: i.id, imageUrl: safeImageUrl(i.imagePath), sortOrder: i.sortOrder })) };
}

/* ══════════════════════════ 看 ══════════════════════════ */

type Perms = ReadonlySet<SourcingPermission>;

/** 只有发布权限的看自己发的；有审核权限的看本公司全部 */
function visibleWhere(actor: SourcingActor, perms: Perms) {
  return {
    companyId: actor.companyId,
    deletedAt: null,
    ...(perms.has("sourcing_review") ? {} : { createdBy: actor.userId }),
  };
}

export interface StaffListQuery { status: SourcingStatus | null; q: string; page: number; pageSize: number }

export function parseStaffListQuery(query: Record<string, string | undefined>): Parsed<StaffListQuery> {
  const status = query.status?.trim() || null;
  if (status !== null && !isOneOf(SOURCING_STATUSES, status)) return { error: "状态只能是草稿、待审核、上架中、已下架" };
  const q = (query.q ?? "").trim().slice(0, PRODUCT_NAME_MAX);
  return { status: status as SourcingStatus | null, q, ...parsePaging(query, 50, 100) };
}

/** 产品列表（按状态、按品名搜）。顺带回各状态的件数（页面标签上用），都是在「看得到的」范围里数 */
export async function listStaffProducts(actor: SourcingActor, perms: Perms, query: StaffListQuery) {
  const base = visibleWhere(actor, perms);
  const search = { contains: query.q, mode: "insensitive" as const };
  const where = {
    ...base,
    ...(query.status ? { status: query.status } : {}),
    ...(query.q ? { OR: [{ nameTh: search }, { nameZh: search }] } : {}),
  };
  const [total, rows, grouped] = await Promise.all([
    prisma.sourcingProduct.count({ where }),
    prisma.sourcingProduct.findMany({
      where, select: STAFF_SELECT,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.pageSize, take: query.pageSize,
    }),
    prisma.sourcingProduct.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
  ]);
  const counts = Object.fromEntries(SOURCING_STATUSES.map((s) => [s, 0])) as Record<SourcingStatus, number>;
  for (const g of grouped) if (isOneOf(SOURCING_STATUSES, g.status)) counts[g.status] = g._count._all;
  return { items: await toStaffList(actor, rows), page: query.page, pageSize: query.pageSize, total, counts };
}

export async function getStaffProduct(actor: SourcingActor, perms: Perms, id: string): Promise<StaffProductDetail> {
  return detailOf(actor, id, perms);
}

/** 待审核列表（审核页用，本公司全部待审核的，先提交的在前） */
export async function listPendingProducts(actor: SourcingActor, paging: { page: number; pageSize: number }) {
  const where = { companyId: actor.companyId, deletedAt: null, status: "pending" };
  const [total, rows] = await Promise.all([
    prisma.sourcingProduct.count({ where }),
    prisma.sourcingProduct.findMany({
      where, select: STAFF_SELECT, orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      skip: (paging.page - 1) * paging.pageSize, take: paging.pageSize,
    }),
  ]);
  return { items: await toStaffList(actor, rows), page: paging.page, pageSize: paging.pageSize, total };
}

/* ══════════════════════════ 改 ══════════════════════════ */

/** 锁里重读：看不到（别家公司、删了、只有发布权限却不是自己的）→ 找不到 */
async function loadOwnLocked(tx: Tx, actor: SourcingActor, perms: Perms, id: string): Promise<SnapRow> {
  const row = await tx.sourcingProduct.findFirst({ where: { id, ...visibleWhere(actor, perms) }, select: SNAP_SELECT });
  if (!row) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  if (actor.role === "staff" && row.createdBy !== actor.userId) throw new BusinessError(MSG.notOwner, 403, "FORBIDDEN");
  return row;
}

async function assertCategoryUsable(tx: Tx, companyId: string, categoryId: string): Promise<void> {
  const c = await tx.sourcingCategory.findFirst({ where: { id: categoryId, companyId, deletedAt: null }, select: { id: true } });
  if (!c) throw new BusinessError("分类不存在或已删除，请重新选择");
}

/** 新建：存成草稿 */
export async function createProduct(actor: SourcingActor, fields: ProductFields): Promise<StaffProductDetail> {
  const id = await prisma.$transaction(async (tx: Tx) => {
    await lockSourcingCatalog(tx, actor.companyId);
    await assertCategoryUsable(tx, actor.companyId, fields.categoryId);
    await assertFactoryUsable(tx, actor.companyId, fields.factoryId);
    const { factoryId: manufacturerId, ...product } = fields;
    const row = await tx.sourcingProduct.create({
      data: { ...product, manufacturerId, companyId: actor.companyId, status: "draft", createdBy: actor.userId },
      select: SNAP_SELECT,
    });
    await writeSourcingAudit(tx, actor, { action: "CREATE", resourceType: AUDIT_PRODUCT, resourceId: row.id, before: null, after: snapshot(row), remark: `新建货源产品（草稿）「${row.nameTh}」` });
    return row.id;
  });
  return detailOf(actor, id);
}

/** 改：只改带上来、而且跟现在不一样的栏目；一样的不算改（页面可以整张表单都带上来） */
export async function updateProduct(actor: SourcingActor, perms: Perms, id: string, fields: Partial<ProductFields>): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockSourcingCatalog(tx, actor.companyId);
    await lockSourcingProduct(tx, id);
    const before = await loadOwnLocked(tx, actor, perms, id);
    const data: Partial<ProductFields> & { priceUpdatedAt?: Date } = {};
    // 现值逐项列出（不整条展开 before：记录里的操作人不往外带，见 test-mark-display 第 11 条）
    const current: Record<string, unknown> = {
      nameTh: before.nameTh, categoryId: before.categoryId, unitPriceFen: before.unitPriceFen, unit: before.unit, minOrderQty: before.minOrderQty,
      nameZh: before.nameZh, specText: before.specText, factoryId: before.manufacturerId, internalNote: before.internalNote, ...cartonSpecOf(before),
    };
    for (const k of FIELD_KEYS) {
      if (fields[k] !== undefined && fields[k] !== current[k]) (data as Record<string, unknown>)[k] = fields[k];
    }
    const changed = Object.keys(data);
    if (changed.length === 0) return;
    if (before.status === "pending") throw new BusinessError(MSG.pendingLocked);
    if (before.status === "listed" && changed.some((k) => !LISTED_EDITABLE.has(k))) throw new BusinessError(MSG.listedLocked);
    // 上架中的产品能补、能改装箱规格，但不能清空已经填了的（清了客户就估不了运费）
    if (before.status === "listed" && CARTON_SPEC_KEYS.some((k) => k in data && data[k] === null)) throw new BusinessError(MSG.listedCartonClear);
    if (data.categoryId !== undefined) await assertCategoryUsable(tx, actor.companyId, data.categoryId);
    if (data.factoryId !== undefined) await assertFactoryUsable(tx, actor.companyId, data.factoryId);
    if (data.unitPriceFen !== undefined) data.priceUpdatedAt = new Date();
    const { factoryId: manufacturerId, ...product } = data;
    const after = await tx.sourcingProduct.update({ where: { id }, data: { ...product, manufacturerId }, select: SNAP_SELECT });
    await writeSourcingAudit(tx, actor, {
      action: "UPDATE", resourceType: AUDIT_PRODUCT, resourceId: id, before: snapshot(before), after: snapshot(after),
      remark: `修改货源产品：${changed.join("、")}`,
    });
  });
  return detailOf(actor, id);
}

/** 草稿 / 已下架 → 待审核：至少 1 张图。上一次的退回意见清掉 */
export async function submitProduct(actor: SourcingActor, perms: Perms, id: string): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockSourcingProduct(tx, id);
    const before = await loadOwnLocked(tx, actor, perms, id);
    if (before.status !== "draft" && before.status !== "offline") throw new BusinessError(MSG.submitState);
    const images = await tx.sourcingProductImage.count({ where: { productId: id } });
    if (images < 1) throw new BusinessError(MSG.submitNoImage);
    assertCartonSpecComplete(before);
    const after = await tx.sourcingProduct.update({
      where: { id }, data: { status: "pending", offlineReason: null, rejectComment: null }, select: SNAP_SELECT,
    });
    await writeSourcingAudit(tx, actor, { action: "SUBMIT", resourceType: AUDIT_PRODUCT, resourceId: id, before: snapshot(before), after: snapshot(after), remark: "货源产品提交审核" });
  });
  return detailOf(actor, id);
}

/**
 * 下架（原因：手动）：上架中、待审核的都能下（待审核的下架 = 撤回来再改）。
 */
export async function offlineProduct(actor: SourcingActor, perms: Perms, id: string, reason = ""): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockSourcingProduct(tx, id);
    const before = await loadOwnLocked(tx, actor, perms, id);
    if (before.status === "offline") return;
    if (before.status !== "listed" && before.status !== "pending") throw new BusinessError(MSG.offlineState);
    const after = await tx.sourcingProduct.update({ where: { id }, data: { status: "offline", offlineReason: "manual" }, select: SNAP_SELECT });
    await writeSourcingAudit(tx, actor, { action: "OFFLINE", resourceType: AUDIT_PRODUCT, resourceId: id, before: snapshot(before), after: snapshot(after), remark: reason ? `货源产品下架：${reason}` : "货源产品下架（手动）" });
  });
  return detailOf(actor, id);
}

/* ══════════════════════════ 审核 ══════════════════════════ */

async function loadForReview(tx: Tx, actor: SourcingActor, id: string): Promise<SnapRow> {
  const row = await tx.sourcingProduct.findFirst({ where: { id, companyId: actor.companyId, deletedAt: null }, select: SNAP_SELECT });
  if (!row) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  if (row.status !== "pending") throw new BusinessError(MSG.notPending);
  if (actor.role === "staff" && row.createdBy === actor.userId) throw new BusinessError(MSG.selfReview, 403, "FORBIDDEN");
  return row;
}

/** 通过：变成上架中，记谁审的、审核时间、上架时间 */
export async function approveProduct(actor: SourcingActor, id: string): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockSourcingProduct(tx, id);
    const before = await loadForReview(tx, actor, id);
    // 提交时已经核过；待审核期间不能改，这里再核一次当最后一道
    const images = await tx.sourcingProductImage.count({ where: { productId: id } });
    if (images < 1) throw new BusinessError(MSG.submitNoImage);
    assertCartonSpecComplete(before);
    const now = new Date();
    const after = await tx.sourcingProduct.update({
      where: { id },
      data: { status: "listed", offlineReason: null, rejectComment: null, reviewedBy: actor.userId, reviewedAt: now, listedAt: now },
      select: SNAP_SELECT,
    });
    await writeSourcingAudit(tx, actor, { action: "APPROVE", resourceType: AUDIT_PRODUCT, resourceId: id, before: snapshot(before), after: snapshot(after), remark: "货源产品审核通过，上架" });
    await recordNewArrival(tx, actor.companyId, id, now, "sourcing");
  });
  return detailOf(actor, id);
}

/** 退回：必须写意见；变成已下架、原因审核退回，发布的员工能看到意见 */
export async function rejectProduct(actor: SourcingActor, id: string, comment: string): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockSourcingProduct(tx, id);
    const before = await loadForReview(tx, actor, id);
    const after = await tx.sourcingProduct.update({
      where: { id },
      data: { status: "offline", offlineReason: "review_rejected", rejectComment: comment, reviewedBy: actor.userId, reviewedAt: new Date() },
      select: SNAP_SELECT,
    });
    await writeSourcingAudit(tx, actor, { action: "REJECT", resourceType: AUDIT_PRODUCT, resourceId: id, before: snapshot(before), after: snapshot(after), remark: `货源产品审核退回：${comment}` });
  });
  return detailOf(actor, id);
}

/* ══════════════════════════ 图片 ══════════════════════════ */

function assertImagesEditable(p: SnapRow): void {
  if (p.status === "pending") throw new BusinessError(MSG.pendingLocked);
}

/**
 * 传一张图：排在最后。先在锁外核一次（不是自己的、待审核的、满 9 张的不落盘，磁盘上不多文件）；
 * 落盘后进事务、锁里再核一次才说了算。锁里不成、或者写库出错：刚落盘的文件删掉，原来的错照旧往外抛。
 */
export async function addProductImage(actor: SourcingActor, perms: Perms, productId: string, image: ProductImageInput): Promise<StaffProductDetail> {
  const check = async (db: Tx): Promise<number> => {
    const p = await loadOwnLocked(db, actor, perms, productId);
    assertImagesEditable(p);
    const imgs = await db.sourcingProductImage.findMany({ where: { productId }, select: { sortOrder: true } });
    if (imgs.length >= IMAGES_MAX) throw new BusinessError(MSG.imagesFull);
    return imgs.reduce((m, r) => Math.max(m, r.sortOrder), 0) + 1;
  };
  await check(prisma);

  const imagePath = saveImageToDisk("sourcing", image.mime, image.base64);
  try {
    await prisma.$transaction(async (tx: Tx) => {
      await lockSourcingProduct(tx, productId);
      const sortOrder = await check(tx);
      const row = await tx.sourcingProductImage.create({ data: { productId, imagePath, sortOrder }, select: { id: true } });
      await writeSourcingAudit(tx, actor, {
        action: "IMAGE_ADD", resourceType: AUDIT_PRODUCT, resourceId: productId,
        before: null, after: { imageId: row.id, imagePath, sortOrder }, remark: `货源产品加一张图（第 ${sortOrder} 张）`,
      });
    });
  } catch (error) {
    try { deleteImageFile(imagePath); } catch { /* 删不掉也只能留着，原来的错照旧往外抛 */ }
    throw error;
  }
  return detailOf(actor, productId);
}

/** 删一张图：只删这一行，不删文件（/images 是公开长缓存）；剩下的从 1 重新排。上架中的至少留 1 张 */
export async function deleteProductImage(actor: SourcingActor, perms: Perms, productId: string, imageId: string): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockSourcingProduct(tx, productId);
    const p = await loadOwnLocked(tx, actor, perms, productId);
    assertImagesEditable(p);
    const imgs = await tx.sourcingProductImage.findMany({ where: { productId }, select: { id: true, imagePath: true, sortOrder: true }, orderBy: IMAGE_ORDER });
    const target = imgs.find((i) => i.id === imageId);
    if (!target) throw new BusinessError(MSG.imageNotFound, 404, "NOT_FOUND");
    if (p.status === "listed" && imgs.length <= 1) throw new BusinessError(MSG.lastImage);
    await tx.sourcingProductImage.delete({ where: { id: imageId } });
    const rest = imgs.filter((i) => i.id !== imageId);
    for (const [i, img] of rest.entries()) {
      if (img.sortOrder !== i + 1) await tx.sourcingProductImage.update({ where: { id: img.id }, data: { sortOrder: i + 1 } });
    }
    await writeSourcingAudit(tx, actor, {
      action: "IMAGE_DELETE", resourceType: AUDIT_PRODUCT, resourceId: productId,
      before: { imageId, imagePath: target.imagePath, sortOrder: target.sortOrder, ids: imgs.map((i) => i.id) },
      after: { ids: rest.map((i) => i.id) }, remark: "货源产品删一张图（文件保留）",
    });
  });
  return detailOf(actor, productId);
}

/** 调顺序：带上来的必须正好是这件产品的全部图片，按先后从 1 排起（第一张 = 主图）；没变就不写 */
export async function reorderProductImages(actor: SourcingActor, perms: Perms, productId: string, ids: string[]): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockSourcingProduct(tx, productId);
    const p = await loadOwnLocked(tx, actor, perms, productId);
    assertImagesEditable(p);
    const imgs = await tx.sourcingProductImage.findMany({ where: { productId }, select: { id: true, sortOrder: true }, orderBy: IMAGE_ORDER });
    const all = new Set(imgs.map((i) => i.id));
    if (ids.length !== imgs.length || ids.some((x) => !all.has(x))) throw new BusinessError("图片顺序要带上这件产品的全部图片、每张一次，请刷新后重排");
    if (imgs.every((r, i) => r.id === ids[i] && r.sortOrder === i + 1)) return;
    const current = new Map(imgs.map((r) => [r.id, r.sortOrder]));
    for (const [i, imgId] of ids.entries()) {
      if (current.get(imgId) !== i + 1) await tx.sourcingProductImage.update({ where: { id: imgId }, data: { sortOrder: i + 1 } });
    }
    await writeSourcingAudit(tx, actor, {
      action: "IMAGE_REORDER", resourceType: AUDIT_PRODUCT, resourceId: productId,
      before: { ids: imgs.map((i) => i.id) }, after: { ids }, remark: "调整货源产品图片顺序",
    });
  });
  return detailOf(actor, productId);
}
