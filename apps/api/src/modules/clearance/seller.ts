/**
 * 尾货客户上传：卖家（客户）自己的商品（2026-12-18，第 99 轮）。需求见 开发队列/需求定稿_尾货客户上传.md、99_尾货客户上传后台接口.md。
 *
 * 谁：只给 role=client（能买尾货的客户就能上传；代理在 server.ts 统一闸就被挡）。公司、卖家只从登录信息里取；
 *   只看得到、改得了自己上传的（别人的、别家公司的、员工发的一律「找不到这件商品」）。
 * 存法：商品还是 clearance_products 一行：seller_id = created_by = 这位客户，warehouse = th，卖家价 / 府 / 取货信息存在第 99 轮加的 6 列。
 *   对外价（unit_price_satang）在审核通过前只是占位（新建时 = 卖家价，没填卖家价时 = 1 萨当），审核通过时员工填真的对外价（≥ 卖家价）。
 *   占位不会漏出去：买家只看得到上架中的（上架一定经过审核、填过对外价）；卖家这边永远不给 unit_price_satang；员工那边从没上架过的 listPriceSatang 给 null。
 * 规矩（照员工发布那套：品名泰语 1–120 字、分类、单位件 / 箱 / 公斤、起批量、规格说明最多 1000 字、图片 1–9 张 JPG / PNG / WebP 每张 2MB 以内）：
 *   · 新建 = 草稿：品名、分类、单位、起批量、库存必填；卖家价、府、取货地址、联系人、电话可以先空（提交审核时再核，缺了拒）。
 *   · 草稿、已下架（含被退回、卖完）的：直接改商品；待审核的不能改（先下架 = 撤回）；
 *     上架中的：改内容和图片不直接改商品，写进那一条待审改动（clearance_product_revisions，存法见 revision-view.ts），审核通过前买家看到的还是旧版。
 *   · 改库存（set-stock）：草稿、待审核、上架中、已下架都能改，马上生效、不用审核；不能低于冻结数量；上架中的改成 0 → 卖完下架（offlineIfSoldOut）。
 *   · 下架：上架中、待审核的能下；有冻结的数量（有客户正在询价）时拒。下架以后可以直接改、再提交审核（要重新审核）。
 *   · 商品离开上架中、卖家直接改 / 提交的时候，还挂着的待审改动自动作废（记成 rejected，退回意见写固定一句），免得通过时盖掉新内容。
 * 卖家看得到的：自己的卖家价、库存、冻结数、可选数、状态（draft 草稿 / pending 待审核 / listed 已上架 / rejected 被退回 + 原因 /
 *   offline 已下架 / sold_out 已售完）、最近一条改动及其状态和退回意见、累计卖出数量。
 *   绝不给：对外价、买家是谁、询单、账单号、账单单价（输出逐个字段列出，见 toSellerView）。
 * 排队：改商品 → 分类锁 → 商品锁（跟员工改商品一样）；改库存、下架、图片、提交 → 商品锁；拿到锁以后重读再判。
 * 审计：商品本身的改动 resourceType = ClearanceProduct（CREATE / UPDATE / STOCK / SUBMIT / OFFLINE / IMAGE_*）；
 *   待审改动 resourceType = ClearanceProductRevision（REVISION_SAVE / REVISION_CLOSE）。actor 是这位客户。被拒的、没改动的不写。
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { deleteImageFile, saveImageToDisk } from "../orders/image-storage";
import { isThaiProvinceKey } from "../../../../../packages/shared-types/thai-provinces";
import {
  AUDIT_PRODUCT, AUDIT_REVISION, IMAGES_MAX, MSG, PICKUP_ADDRESS_MAX, PICKUP_NAME_MAX, PICKUP_PHONE_MAX, PRICE_MAX_SATANG, QTY_MAX, SELLER_WAREHOUSE,
  charCount, frozenMessage, hasControlChar, isOneOf, lockClearanceCategories, lockClearanceProduct, parseId, parsePaging, safeImageUrl, writeClearanceAudit,
  type ClearanceActor, type Parsed, type Tx,
} from "./common";
import {
  PRODUCT_SNAP_SELECT, getFrozenQuantities, getFrozenQuantity, offlineIfSoldOut, parseFields, productSnapshot,
  type ProductImageInput, type ProductSnapRow,
} from "./products";
import {
  REVISION_CONTENT_KEYS, REVISION_SELECT, contentOf, parseRevisionFields, parseRevisionImages,
  type RevisionFields, type RevisionImage, type RevisionRow,
} from "./revision-view";
import { soldQtyOf } from "./settlements";

/* ══════════════════════════ 提示 ══════════════════════════ */

export const SELLER_MSG = {
  pendingLocked: "待审核的商品不能修改，可以先下架（撤回）再改",
  offlineState: "只有上架中或待审核的商品能下架",
  lastImage: "至少要留 1 张图片",
  revisionClosed: "商品已下架，这条改动不再审核（下架后可以直接修改再提交审核）",
  badStatus: "状态筛选不对",
  sellerPrice: "卖家价必须大于 0（按萨当填整数）",
  sellerPriceMax: "卖家价最多 1000 万泰铢",
  province: "请从列表里选择所在府",
  pickupAddress: `取货地址最多 ${PICKUP_ADDRESS_MAX} 个字`,
  pickupAddressChars: "取货地址里有不能用的字符",
  pickupName: `联系人最多 ${PICKUP_NAME_MAX} 个字`,
  pickupNameChars: "联系人不能换行",
  pickupPhone: "联系电话只能填数字、空格、加号、横线和括号",
  pickupPhoneLong: `联系电话最多 ${PICKUP_PHONE_MAX} 个字符`,
  stockInvalid: "库存必须是 0 或正整数",
} as const;

/* ══════════════════════════ 读请求 ══════════════════════════ */

export interface SellerExtraFields {
  sellerPriceSatang: number | null;
  locationProvince: string | null;
  pickupAddress: string | null;
  pickupContactName: string | null;
  pickupContactPhone: string | null;
}
const EXTRA_KEYS = ["sellerPriceSatang", "locationProvince", "pickupAddress", "pickupContactName", "pickupContactPhone"] as const;
/** 卖家能填的基本栏目（跟员工那套同一个校验）；库存只在新建时带，以后走 set-stock */
const BASE_KEYS = ["name", "categoryId", "unit", "minOrderQty", "specText"] as const;

export interface SellerCreateFields extends SellerExtraFields {
  name: string; categoryId: string; unit: string; minOrderQty: number; stock: number; specText: string | null;
}
export type SellerContentPatch = Partial<Omit<SellerCreateFields, "stock">>;

const PHONE_RE = /^[0-9+\-() ]+$/;
/** 地址可以换行，别的控制字符不行 */
const ADDRESS_BAD_RE = /[\u0000-\u0009\u000b-\u001f\u007f]/;

function parseExtra(b: Record<string, unknown>): Parsed<Partial<SellerExtraFields>> {
  const out: Partial<SellerExtraFields> = {};
  const has = (k: string) => b[k] !== undefined;
  const text = (v: unknown): string | null | undefined => (v === null ? null : typeof v === "string" ? v.trim() || null : undefined);
  if (has("sellerPriceSatang")) {
    const v = b.sellerPriceSatang;
    if (v === null) out.sellerPriceSatang = null;
    else if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) return { error: SELLER_MSG.sellerPrice };
    else if (v > PRICE_MAX_SATANG) return { error: SELLER_MSG.sellerPriceMax };
    else out.sellerPriceSatang = v;
  }
  if (has("locationProvince")) {
    const v = b.locationProvince;
    if (v === null || v === "") out.locationProvince = null;
    else if (!isThaiProvinceKey(v)) return { error: SELLER_MSG.province };
    else out.locationProvince = v;
  }
  if (has("pickupAddress")) {
    const v = text(typeof b.pickupAddress === "string" ? b.pickupAddress.replace(/\r\n/g, "\n") : b.pickupAddress);
    if (v === undefined) return { error: SELLER_MSG.pickupAddressChars };
    if (v !== null && charCount(v) > PICKUP_ADDRESS_MAX) return { error: SELLER_MSG.pickupAddress };
    if (v !== null && ADDRESS_BAD_RE.test(v)) return { error: SELLER_MSG.pickupAddressChars };
    out.pickupAddress = v;
  }
  if (has("pickupContactName")) {
    const v = text(b.pickupContactName);
    if (v === undefined) return { error: SELLER_MSG.pickupNameChars };
    if (v !== null && charCount(v) > PICKUP_NAME_MAX) return { error: SELLER_MSG.pickupName };
    if (v !== null && hasControlChar(v)) return { error: SELLER_MSG.pickupNameChars };
    out.pickupContactName = v;
  }
  if (has("pickupContactPhone")) {
    const v = text(b.pickupContactPhone);
    if (v === undefined) return { error: SELLER_MSG.pickupPhone };
    if (v !== null && (!PHONE_RE.test(v) || !/[0-9]/.test(v))) return { error: SELLER_MSG.pickupPhone };
    if (v !== null && v.length > PICKUP_PHONE_MAX) return { error: SELLER_MSG.pickupPhoneLong };
    out.pickupContactPhone = v;
  }
  return out;
}

const pick = (b: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));

/** 新建 { name, categoryId, unit, minOrderQty, stock, specText?, sellerPriceSatang?, locationProvince?, pickupAddress?, pickupContactName?, pickupContactPhone? } */
export function parseSellerCreate(body: unknown): Parsed<SellerCreateFields> {
  const b = (body ?? {}) as Record<string, unknown>;
  // 基本栏目照员工那套校验（同样的提示）；对外价、仓库、内部备注卖家不填，这里塞占位值只为了借用必填检查，结果里扔掉
  const base = parseFields({ ...pick(b, [...BASE_KEYS, "stock"]), unitPriceSatang: 1, warehouse: "yiwu" }, true);
  if ("error" in base) return base;
  const extra = parseExtra(b);
  if ("error" in extra) return extra;
  return {
    name: base.name!, categoryId: base.categoryId!, unit: base.unit!, minOrderQty: base.minOrderQty!, stock: base.stock!, specText: base.specText ?? null,
    sellerPriceSatang: extra.sellerPriceSatang ?? null, locationProvince: extra.locationProvince ?? null, pickupAddress: extra.pickupAddress ?? null,
    pickupContactName: extra.pickupContactName ?? null, pickupContactPhone: extra.pickupContactPhone ?? null,
  };
}

/** 改 { id, ...要改的栏目 }：只认内容栏目（库存走 set-stock，带了也不看；对外价、状态、公司、卖家带了也不看） */
export function parseSellerUpdate(body: unknown): Parsed<{ id: string; fields: SellerContentPatch }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少商品编号" };
  const base = parseFields(pick(b, BASE_KEYS), false);
  if ("error" in base) return base;
  const extra = parseExtra(b);
  if ("error" in extra) return extra;
  const fields: SellerContentPatch = { ...(base as SellerContentPatch), ...extra };
  if (Object.keys(fields).length === 0) return { error: "没有要改的内容" };
  return { id, fields };
}

export function parseSetStock(body: unknown): Parsed<{ id: string; stock: number }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少商品编号" };
  const v = b.stock;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) return { error: SELLER_MSG.stockInvalid };
  if (v > QTY_MAX) return { error: `库存最多 ${QTY_MAX}` };
  return { id, stock: v };
}

export const SELLER_STATUSES = ["draft", "pending", "listed", "rejected", "offline", "sold_out"] as const;
export type SellerStatus = (typeof SELLER_STATUSES)[number];

export function parseSellerListQuery(query: Record<string, string | undefined>): Parsed<{ status: SellerStatus | null; page: number; pageSize: number }> {
  const raw = query.status?.trim() || null;
  if (raw !== null && !isOneOf(SELLER_STATUSES, raw)) return { error: SELLER_MSG.badStatus };
  return { status: raw as SellerStatus | null, ...parsePaging(query, 30, 100) };
}

/* ══════════════════════════ 给卖家看的样子（逐个字段列出：没有对外价、买家、询单、账单） ══════════════════════════ */

export function sellerStatusOf(p: { status: string; offlineReason: string | null }): SellerStatus {
  if (p.status === "offline") return p.offlineReason === "review_rejected" ? "rejected" : p.offlineReason === "sold_out" ? "sold_out" : "offline";
  return isOneOf(SELLER_STATUSES, p.status) ? p.status : "offline";
}

function sellerStatusWhere(s: SellerStatus) {
  switch (s) {
    case "rejected": return { status: "offline", offlineReason: "review_rejected" };
    case "sold_out": return { status: "offline", offlineReason: "sold_out" };
    case "offline": return { status: "offline", OR: [{ offlineReason: null }, { offlineReason: { notIn: ["review_rejected", "sold_out"] } }] };
    default: return { status: s };
  }
}

export interface SellerRevisionView {
  id: string;
  status: string;
  rejectComment: string | null;
  fields: RevisionFields;
  images: Array<{ id: string; imageUrl: string | null }>;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
}

export interface SellerProductView {
  id: string;
  name: string;
  categoryId: string;
  categoryName: string;
  unit: string;
  minOrderQty: number;
  stock: number;
  frozenQty: number;
  availableQty: number;
  specText: string | null;
  sellerPriceSatang: number | null;
  locationProvince: string | null;
  pickupAddress: string | null;
  pickupContactName: string | null;
  pickupContactPhone: string | null;
  status: SellerStatus;
  /** 被退回时的意见（只有 rejected 有） */
  rejectComment: string | null;
  mainImageUrl: string | null;
  imageCount: number;
  /** 累计卖出数量（按客户确认的账单，不算作废的） */
  soldQty: number;
  /** 最近一条改动（只有上架后改过的才有）：pending 待审 / approved 已通过 / rejected 被退回 + 意见 */
  revision: SellerRevisionView | null;
  listedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SellerProductDetail extends SellerProductView {
  images: Array<{ id: string; imageUrl: string | null; sortOrder: number }>;
}

const IMAGE_ORDER = [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }];

const VIEW_SELECT = {
  id: true, name: true, categoryId: true, unit: true, minOrderQty: true, stock: true, specText: true, status: true, offlineReason: true, rejectComment: true,
  sellerPriceSatang: true, locationProvince: true, pickupAddress: true, pickupContactName: true, pickupContactPhone: true,
  listedAt: true, createdAt: true, updatedAt: true,
  category: { select: { name: true } },
  _count: { select: { images: true } },
} as const;

type ViewRow = {
  id: string; name: string; categoryId: string; unit: string; minOrderQty: number; stock: number; specText: string | null; status: string;
  offlineReason: string | null; rejectComment: string | null; sellerPriceSatang: number | null; locationProvince: string | null;
  pickupAddress: string | null; pickupContactName: string | null; pickupContactPhone: string | null;
  listedAt: Date | null; createdAt: Date; updatedAt: Date; category: { name: string }; _count: { images: number };
};

function toSellerRevision(r: RevisionRow): SellerRevisionView {
  return {
    id: r.id,
    status: r.status,
    rejectComment: r.rejectComment,
    fields: parseRevisionFields(r.fieldsJson),
    images: parseRevisionImages(r.imagesJson).map((i) => ({ id: i.id, imageUrl: safeImageUrl(i.path) })),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
  };
}

async function toSellerViews(actor: ClearanceActor, rows: ViewRow[]): Promise<SellerProductView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [frozen, images, sold, revisions] = await Promise.all([
    getFrozenQuantities(prisma, actor.companyId, ids),
    prisma.clearanceProductImage.findMany({ where: { productId: { in: ids } }, select: { productId: true, imagePath: true }, orderBy: IMAGE_ORDER }),
    soldQtyOf(actor.companyId, actor.userId, ids),
    prisma.clearanceProductRevision.findMany({
      where: { companyId: actor.companyId, productId: { in: ids } }, select: REVISION_SELECT, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
  ]);
  const main = new Map<string, string>();
  for (const img of images) if (!main.has(img.productId)) main.set(img.productId, img.imagePath);
  const latest = new Map<string, RevisionRow>();
  for (const r of revisions) if (!latest.has(r.productId)) latest.set(r.productId, r);
  return rows.map((r) => {
    const f = frozen.get(r.id) ?? 0;
    const status = sellerStatusOf(r);
    const rev = latest.get(r.id);
    return {
      id: r.id,
      name: r.name,
      categoryId: r.categoryId,
      categoryName: r.category.name,
      unit: r.unit,
      minOrderQty: r.minOrderQty,
      stock: r.stock,
      frozenQty: f,
      availableQty: Math.max(0, r.stock - f),
      specText: r.specText,
      sellerPriceSatang: r.sellerPriceSatang,
      locationProvince: r.locationProvince,
      pickupAddress: r.pickupAddress,
      pickupContactName: r.pickupContactName,
      pickupContactPhone: r.pickupContactPhone,
      status,
      rejectComment: status === "rejected" ? r.rejectComment : null,
      mainImageUrl: safeImageUrl(main.get(r.id)),
      imageCount: r._count.images,
      soldQty: sold.get(r.id) ?? 0,
      revision: rev ? toSellerRevision(rev) : null,
      listedAt: r.listedAt ? r.listedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

const mineWhere = (actor: ClearanceActor) => ({ companyId: actor.companyId, sellerId: actor.userId, deletedAt: null });

/** 自己上传的商品（按状态筛；最近改过的在前）；顺带各状态件数 */
export async function listSellerProducts(actor: ClearanceActor, q: { status: SellerStatus | null; page: number; pageSize: number }) {
  const base = mineWhere(actor);
  const where = { ...base, ...(q.status ? sellerStatusWhere(q.status) : {}) };
  const [total, rows, all] = await Promise.all([
    prisma.clearanceProduct.count({ where }),
    prisma.clearanceProduct.findMany({ where, select: VIEW_SELECT, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.clearanceProduct.findMany({ where: base, select: { status: true, offlineReason: true } }),
  ]);
  const counts = Object.fromEntries(SELLER_STATUSES.map((s) => [s, 0])) as Record<SellerStatus, number>;
  for (const r of all) counts[sellerStatusOf(r)]++;
  return { items: await toSellerViews(actor, rows), page: q.page, pageSize: q.pageSize, total, counts };
}

export async function getSellerProduct(actor: ClearanceActor, id: string): Promise<SellerProductDetail> {
  const row = await prisma.clearanceProduct.findFirst({ where: { id, ...mineWhere(actor) }, select: VIEW_SELECT });
  if (!row) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  const images = await prisma.clearanceProductImage.findMany({ where: { productId: id }, select: { id: true, imagePath: true, sortOrder: true }, orderBy: IMAGE_ORDER });
  const [view] = await toSellerViews(actor, [row]);
  return { ...view, images: images.map((i) => ({ id: i.id, imageUrl: safeImageUrl(i.imagePath), sortOrder: i.sortOrder })) };
}

/* ══════════════════════════ 锁里用的小工具 ══════════════════════════ */

async function loadMineLocked(db: Tx, actor: ClearanceActor, id: string): Promise<ProductSnapRow> {
  const row = await db.clearanceProduct.findFirst({ where: { id, ...mineWhere(actor) }, select: PRODUCT_SNAP_SELECT });
  if (!row) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  return row;
}

async function assertCategoryUsable(tx: Tx, companyId: string, categoryId: string): Promise<void> {
  const c = await tx.clearanceCategory.findFirst({ where: { id: categoryId, companyId, deletedAt: null }, select: { id: true } });
  if (!c) throw new BusinessError("分类不存在或已删除，请重新选择");
}

/** 还挂着的待审改动作废（商品离开上架中、卖家直接改 / 提交时）。没有就什么都不做 */
async function closePendingRevisionLocked(tx: Tx, actor: ClearanceActor, productId: string): Promise<void> {
  const r = await tx.clearanceProductRevision.findFirst({ where: { productId, status: "pending" }, select: REVISION_SELECT });
  if (!r) return;
  const after = await tx.clearanceProductRevision.update({
    where: { id: r.id }, data: { status: "rejected", rejectComment: SELLER_MSG.revisionClosed, reviewedAt: new Date() }, select: REVISION_SELECT,
  });
  await writeClearanceAudit(tx, actor, {
    action: "REVISION_CLOSE", resourceType: AUDIT_REVISION, resourceId: r.id,
    before: { productId, status: r.status }, after: { productId, status: after.status, rejectComment: after.rejectComment },
    remark: "商品已不在上架中，待审改动自动作废",
  });
}

/**
 * 上架中的商品：把这次的改动写进那一条待审改动（没有就从商品现在的样子抄一份再改）。
 * mutate 在整份内容 / 整组图片上改；改完核图片 1–9 张、分类还在。跟上一版一样就不写。
 */
async function saveRevisionLocked(
  tx: Tx, actor: ClearanceActor, product: ProductSnapRow,
  mutate: (fields: RevisionFields, images: RevisionImage[]) => RevisionImage[],
  remark: string,
): Promise<void> {
  const pending = await tx.clearanceProductRevision.findFirst({ where: { productId: product.id, status: "pending" }, select: REVISION_SELECT });
  let fields: RevisionFields;
  let images: RevisionImage[];
  if (pending) {
    fields = parseRevisionFields(pending.fieldsJson);
    images = parseRevisionImages(pending.imagesJson);
  } else {
    fields = contentOf(product);
    const imgs = await tx.clearanceProductImage.findMany({ where: { productId: product.id }, select: { id: true, imagePath: true }, orderBy: IMAGE_ORDER });
    images = imgs.map((i) => ({ id: i.id, path: i.imagePath }));
  }
  const beforeJson = { fields: JSON.stringify(fields), images: JSON.stringify(images) };
  const nextImages = mutate(fields, images);
  if (nextImages.length < 1) throw new BusinessError(SELLER_MSG.lastImage);
  if (nextImages.length > IMAGES_MAX) throw new BusinessError(MSG.imagesFull);
  const fieldsJson = JSON.stringify(fields);
  const imagesJson = JSON.stringify(nextImages);
  // 跟上一版（没有待审改动时 = 商品现在的样子）一模一样：不写
  if (fieldsJson === beforeJson.fields && imagesJson === beforeJson.images) return;
  if (fields.categoryId !== product.categoryId) await assertCategoryUsable(tx, actor.companyId, fields.categoryId);
  const row = pending
    ? await tx.clearanceProductRevision.update({ where: { id: pending.id }, data: { fieldsJson, imagesJson }, select: REVISION_SELECT })
    : await tx.clearanceProductRevision.create({
      data: { companyId: actor.companyId, productId: product.id, submittedBy: actor.userId, fieldsJson, imagesJson, status: "pending" },
      select: REVISION_SELECT,
    });
  await writeClearanceAudit(tx, actor, {
    action: "REVISION_SAVE", resourceType: AUDIT_REVISION, resourceId: row.id,
    before: pending ? { productId: product.id, fields: JSON.parse(beforeJson.fields), images: JSON.parse(beforeJson.images) } : null,
    after: { productId: product.id, fields, images: nextImages },
    remark: `${pending ? "更新" : "提交"}已上架尾货商品的待审改动：${remark}`,
  });
}

/* ══════════════════════════ 改 ══════════════════════════ */

/** 新建（草稿）。对外价先用卖家价占位（没填卖家价时 1 萨当），审核通过时员工填真的 */
export async function createSellerProduct(actor: ClearanceActor, f: SellerCreateFields): Promise<SellerProductDetail> {
  const id = await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceCategories(tx, actor.companyId);
    await assertCategoryUsable(tx, actor.companyId, f.categoryId);
    const row = await tx.clearanceProduct.create({
      data: {
        companyId: actor.companyId, name: f.name, categoryId: f.categoryId, unit: f.unit, minOrderQty: f.minOrderQty, stock: f.stock, specText: f.specText,
        unitPriceSatang: f.sellerPriceSatang ?? 1, warehouse: SELLER_WAREHOUSE, internalNote: null, status: "draft", createdBy: actor.userId,
        sellerId: actor.userId, sellerPriceSatang: f.sellerPriceSatang, locationProvince: f.locationProvince,
        pickupAddress: f.pickupAddress, pickupContactName: f.pickupContactName, pickupContactPhone: f.pickupContactPhone,
      },
      select: PRODUCT_SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, {
      action: "CREATE", resourceType: AUDIT_PRODUCT, resourceId: row.id, before: null, after: productSnapshot(row),
      remark: `客户上传尾货商品（草稿）「${row.name}」`,
    });
    return row.id;
  });
  return getSellerProduct(actor, id);
}

/** 改内容：草稿 / 已下架直接改；待审核拒；上架中写进待审改动 */
export async function updateSellerProduct(actor: ClearanceActor, id: string, patch: SellerContentPatch): Promise<SellerProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceCategories(tx, actor.companyId);
    await lockClearanceProduct(tx, id);
    const before = await loadMineLocked(tx, actor, id);
    if (before.status === "pending") throw new BusinessError(SELLER_MSG.pendingLocked);
    if (before.status === "listed") {
      await saveRevisionLocked(tx, actor, before, (fields, images) => {
        for (const k of REVISION_CONTENT_KEYS) if (patch[k] !== undefined) (fields as unknown as Record<string, unknown>)[k] = patch[k];
        return images;
      }, Object.keys(patch).join("、"));
      return;
    }
    const data: Record<string, unknown> = {};
    for (const k of REVISION_CONTENT_KEYS) {
      if (patch[k] !== undefined && patch[k] !== before[k]) data[k] = patch[k];
    }
    const changed = Object.keys(data);
    if (changed.length === 0) return;
    if (typeof data.categoryId === "string") await assertCategoryUsable(tx, actor.companyId, data.categoryId);
    // 从没上架过的：占位对外价跟着卖家价（审核通过时员工会填真的）
    if (!before.listedAt && typeof data.sellerPriceSatang === "number") data.unitPriceSatang = data.sellerPriceSatang;
    await closePendingRevisionLocked(tx, actor, id);
    const after = await tx.clearanceProduct.update({ where: { id }, data, select: PRODUCT_SNAP_SELECT });
    await writeClearanceAudit(tx, actor, {
      action: "UPDATE", resourceType: AUDIT_PRODUCT, resourceId: id, before: productSnapshot(before), after: productSnapshot(after),
      remark: `客户修改自己上传的尾货商品：${changed.join("、")}`,
    });
  });
  return getSellerProduct(actor, id);
}

/** 草稿 / 已下架 → 待审核：至少 1 张图、库存大于 0、卖家价 / 府 / 取货信息都齐 */
export async function submitSellerProduct(actor: ClearanceActor, id: string): Promise<SellerProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, id);
    const before = await loadMineLocked(tx, actor, id);
    if (before.status !== "draft" && before.status !== "offline") throw new BusinessError(MSG.submitState);
    if (before.sellerPriceSatang === null || !before.locationProvince || !before.pickupAddress || !before.pickupContactName || !before.pickupContactPhone) {
      throw new BusinessError(MSG.submitSellerInfo);
    }
    const images = await tx.clearanceProductImage.count({ where: { productId: id } });
    if (images < 1) throw new BusinessError(MSG.submitNoImage);
    if (before.stock <= 0) throw new BusinessError(MSG.submitNoStock);
    await closePendingRevisionLocked(tx, actor, id);
    const after = await tx.clearanceProduct.update({
      where: { id }, data: { status: "pending", offlineReason: null, rejectComment: null }, select: PRODUCT_SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, { action: "SUBMIT", resourceType: AUDIT_PRODUCT, resourceId: id, before: productSnapshot(before), after: productSnapshot(after), remark: "客户上传的尾货商品提交审核" });
  });
  return getSellerProduct(actor, id);
}

/** 改库存：马上生效、不用审核；不能低于冻结；上架中的改成 0 → 卖完下架 */
export async function setSellerStock(actor: ClearanceActor, id: string, stock: number): Promise<SellerProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, id);
    const before = await loadMineLocked(tx, actor, id);
    if (before.stock === stock) return;
    const frozen = await getFrozenQuantity(tx, actor.companyId, id);
    if (stock < frozen) throw new BusinessError(frozenMessage(frozen));
    const after = await tx.clearanceProduct.update({ where: { id }, data: { stock }, select: PRODUCT_SNAP_SELECT });
    await writeClearanceAudit(tx, actor, {
      action: "STOCK", resourceType: AUDIT_PRODUCT, resourceId: id, before: productSnapshot(before), after: productSnapshot(after),
      remark: `客户改自己上传的尾货商品库存：${before.stock} → ${stock}`,
    });
    if (stock === 0) await offlineIfSoldOut(tx, actor, id);
  });
  return getSellerProduct(actor, id);
}

/** 卖家自己下架：上架中、待审核的能下；有冻结（客户正在询价）拒；已下架的再下不报错 */
export async function offlineSellerProduct(actor: ClearanceActor, id: string): Promise<SellerProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, id);
    const before = await loadMineLocked(tx, actor, id);
    if (before.status === "offline") return;
    if (before.status !== "listed" && before.status !== "pending") throw new BusinessError(SELLER_MSG.offlineState);
    const frozen = await getFrozenQuantity(tx, actor.companyId, id);
    if (frozen > 0) throw new BusinessError(MSG.offlineFrozen);
    const after = await tx.clearanceProduct.update({ where: { id }, data: { status: "offline", offlineReason: "manual" }, select: PRODUCT_SNAP_SELECT });
    await closePendingRevisionLocked(tx, actor, id);
    await writeClearanceAudit(tx, actor, { action: "OFFLINE", resourceType: AUDIT_PRODUCT, resourceId: id, before: productSnapshot(before), after: productSnapshot(after), remark: "客户下架自己上传的尾货商品" });
  });
  return getSellerProduct(actor, id);
}

/* ══════════════════════════ 图片（复用员工那套校验和落盘） ══════════════════════════ */

/**
 * 传一张图（排在最后）。锁外先核一次（不是自己的、待审核的、满 9 张的不落盘），落盘后进事务锁里再核；
 * 锁里不成或写库出错，刚落盘的文件删掉。上架中的进待审改动，别的直接加到商品上。
 */
export async function sellerAddImage(actor: ClearanceActor, productId: string, image: ProductImageInput): Promise<SellerProductDetail> {
  const precheck = await loadMineLocked(prisma as unknown as Tx, actor, productId);
  if (precheck.status === "pending") throw new BusinessError(SELLER_MSG.pendingLocked);
  if (precheck.status !== "listed" && (await prisma.clearanceProductImage.count({ where: { productId } })) >= IMAGES_MAX) throw new BusinessError(MSG.imagesFull);

  const imagePath = saveImageToDisk("clearance", image.mime, image.base64);
  try {
    await prisma.$transaction(async (tx: Tx) => {
      await lockClearanceProduct(tx, productId);
      const p = await loadMineLocked(tx, actor, productId);
      if (p.status === "pending") throw new BusinessError(SELLER_MSG.pendingLocked);
      if (p.status === "listed") {
        await saveRevisionLocked(tx, actor, p, (_f, images) => [...images, { id: `rvi_${randomUUID().replace(/-/g, "").slice(0, 20)}`, path: imagePath }], "加一张图");
        return;
      }
      const imgs = await tx.clearanceProductImage.findMany({ where: { productId }, select: { sortOrder: true } });
      if (imgs.length >= IMAGES_MAX) throw new BusinessError(MSG.imagesFull);
      const sortOrder = imgs.reduce((m, r) => Math.max(m, r.sortOrder), 0) + 1;
      await closePendingRevisionLocked(tx, actor, productId);
      const row = await tx.clearanceProductImage.create({ data: { productId, imagePath, sortOrder }, select: { id: true } });
      await writeClearanceAudit(tx, actor, {
        action: "IMAGE_ADD", resourceType: AUDIT_PRODUCT, resourceId: productId,
        before: null, after: { imageId: row.id, imagePath, sortOrder }, remark: `客户给自己上传的尾货商品加一张图（第 ${sortOrder} 张）`,
      });
    });
  } catch (error) {
    try { deleteImageFile(imagePath); } catch { /* 删不掉也只能留着，原来的错照旧往外抛 */ }
    throw error;
  }
  return getSellerProduct(actor, productId);
}

/** 删一张图（只删行不删文件）。上架中的在待审改动里删，至少留 1 张；草稿 / 已下架的直接删、剩下的从 1 重排 */
export async function sellerDeleteImage(actor: ClearanceActor, productId: string, imageId: string): Promise<SellerProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, productId);
    const p = await loadMineLocked(tx, actor, productId);
    if (p.status === "pending") throw new BusinessError(SELLER_MSG.pendingLocked);
    if (p.status === "listed") {
      await saveRevisionLocked(tx, actor, p, (_f, images) => {
        if (!images.some((i) => i.id === imageId)) throw new BusinessError(MSG.imageNotFound, 404, "NOT_FOUND");
        return images.filter((i) => i.id !== imageId);
      }, "删一张图");
      return;
    }
    const imgs = await tx.clearanceProductImage.findMany({ where: { productId }, select: { id: true, imagePath: true, sortOrder: true }, orderBy: IMAGE_ORDER });
    const target = imgs.find((i) => i.id === imageId);
    if (!target) throw new BusinessError(MSG.imageNotFound, 404, "NOT_FOUND");
    await closePendingRevisionLocked(tx, actor, productId);
    await tx.clearanceProductImage.delete({ where: { id: imageId } });
    const rest = imgs.filter((i) => i.id !== imageId);
    for (const [i, img] of rest.entries()) {
      if (img.sortOrder !== i + 1) await tx.clearanceProductImage.update({ where: { id: img.id }, data: { sortOrder: i + 1 } });
    }
    await writeClearanceAudit(tx, actor, {
      action: "IMAGE_DELETE", resourceType: AUDIT_PRODUCT, resourceId: productId,
      before: { imageId, imagePath: target.imagePath, sortOrder: target.sortOrder, ids: imgs.map((i) => i.id) },
      after: { ids: rest.map((i) => i.id) }, remark: "客户删自己上传的尾货商品的一张图（文件保留）",
    });
  });
  return getSellerProduct(actor, productId);
}

/** 调顺序：带上来的必须正好是全部图片（上架中的 = 待审改动里那一组；别的 = 商品现在的） */
export async function sellerReorderImages(actor: ClearanceActor, productId: string, ids: string[]): Promise<SellerProductDetail> {
  const wrong = "图片顺序要带上这件商品的全部图片、每张一次，请刷新后重排";
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, productId);
    const p = await loadMineLocked(tx, actor, productId);
    if (p.status === "pending") throw new BusinessError(SELLER_MSG.pendingLocked);
    if (p.status === "listed") {
      await saveRevisionLocked(tx, actor, p, (_f, images) => {
        const byId = new Map(images.map((i) => [i.id, i]));
        if (ids.length !== images.length || ids.some((x) => !byId.has(x))) throw new BusinessError(wrong);
        return ids.map((x) => byId.get(x)!);
      }, "调整图片顺序");
      return;
    }
    const imgs = await tx.clearanceProductImage.findMany({ where: { productId }, select: { id: true, sortOrder: true }, orderBy: IMAGE_ORDER });
    const all = new Set(imgs.map((i) => i.id));
    if (ids.length !== imgs.length || ids.some((x) => !all.has(x))) throw new BusinessError(wrong);
    if (imgs.every((r, i) => r.id === ids[i] && r.sortOrder === i + 1)) return;
    const current = new Map(imgs.map((r) => [r.id, r.sortOrder]));
    await closePendingRevisionLocked(tx, actor, productId);
    for (const [i, imgId] of ids.entries()) {
      if (current.get(imgId) !== i + 1) await tx.clearanceProductImage.update({ where: { id: imgId }, data: { sortOrder: i + 1 } });
    }
    await writeClearanceAudit(tx, actor, {
      action: "IMAGE_REORDER", resourceType: AUDIT_PRODUCT, resourceId: productId,
      before: { ids: imgs.map((i) => i.id) }, after: { ids }, remark: "客户调整自己上传的尾货商品图片顺序",
    });
  });
  return getSellerProduct(actor, productId);
}
