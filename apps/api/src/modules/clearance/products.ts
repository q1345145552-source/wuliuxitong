/**
 * 尾货商品：员工发布、审核、下架（2026-12-14，尾货清仓第 70 轮）。需求见 开发队列/需求定稿_尾货清仓.md。
 *
 * 谁能做什么（公司只从登录信息里取；路由那一步已经只放 admin、staff）：
 *   · 第 100 轮起（照工厂货源第 93 轮）所有员工都有发布和审核权限（permissions.ts），下面按权限的分支仍保留，读起来照旧对。
 *   · 看：有发布或审核权限的人。只有发布权限的员工只看得到自己发的；有审核权限的人（admin 默认有）看得到本公司全部。
 *   · 新建、改、传图删图排序、提交审核：要发布权限；员工只能动自己发的，admin 能动任何员工发的（第 100 轮）。客户上传的谁都不能改内容（第 99 轮）。
 *   · 下架：自己发的可以（要发布权限）；有审核权限的人可以下架任何一件。
 *   · 审核（通过 / 退回）：要审核权限；员工自己发的自己不能审，admin 可以审自己发的（第 100 轮）。
 * 状态：draft 草稿 → pending 待审核 → listed 上架中 / offline 已下架（下架原因 manual 手动、sold_out 卖完、review_rejected 审核退回）。
 *   · 草稿、已下架的随便改；待审核的不能改（先下架）；上架中的只能改单价、库存、规格说明、内部备注、图片。
 *   · 改库存不能低于当前冻结的数量（getFrozenQuantities，第 72 轮已接上询单）；库存变成 0 的上架商品自动下架、原因卖完（offlineIfSoldOut，第 73 轮确认账单扣库存也走它）。
 * 每个真的改了数据的操作在 audit_logs 写一条（resourceType = ClearanceProduct，resourceId = 商品编号）。被拒的、没改动的不写。
 */
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { sniffImageBase64 } from "../core/image-sniff";
import { canSeeOperatorIdentity } from "../core/operator-visibility";
import { deleteImageFile, saveImageToDisk } from "../orders/image-storage";
import {
  AUDIT_PRODUCT, CLEARANCE_STATUSES, INQUIRY_ACTIVE_STATUSES, CLEARANCE_UNITS, CLEARANCE_WAREHOUSES, IMAGES_MAX, IMAGE_MAX_BYTES, IMAGE_MIMES, MSG,
  PRICE_MAX_SATANG, PRODUCT_NAME_MAX, PRODUCT_NOTE_MAX, PRODUCT_SPEC_MAX, QTY_MAX, REJECT_COMMENT_MAX,
  charCount, frozenMessage, hasControlChar, isOneOf, lockClearanceCategories, lockClearanceProduct, parseId, parsePaging, safeImageUrl,
  writeClearanceAudit, type ClearanceActor, type ClearancePermission, type ClearanceStatus, type ClearanceUnit, type ClearanceWarehouse,
  type Parsed, type Tx,
} from "./common";
import { recordNewArrival } from "./push";
import { notifySeller } from "./seller-notify";
import { describeRevisionsForStaff, type StaffRevisionView } from "./revision-view";

type Db = Tx | typeof prisma;

/* ══════════════════════════ 留给第 72、73 轮的两个函数 ══════════════════════════ */

/**
 * 每件商品当前被冻结的数量（编号 → 件数，没有冻结的是 0）。
 * = 状态 open / following / billed、冻结还没到期（frozen_until > now）的询单数量之和（第 72 轮接上询单）。
 * 冻结到期时间已过、状态还没被扫描改成 expired 的，读的时候就当已超时，不算冻结（不用等每分钟那一次扫描）。
 * 客户列表 / 详情的「可选数量」、员工改库存的检查、提交询单都只调这一个函数。
 * 要拿它做判断（改库存、提交询单、出账单）的，调用前先拿 lockClearanceProduct。
 */
export async function getFrozenQuantities(db: Db, companyId: string, productIds: readonly string[], now: Date = new Date()): Promise<Map<string, number>> {
  const out = new Map<string, number>(productIds.map((id) => [id, 0]));
  if (productIds.length === 0) return out;
  const rows = await db.clearanceInquiry.groupBy({
    by: ["productId"],
    where: { companyId, productId: { in: [...new Set(productIds)] }, status: { in: [...INQUIRY_ACTIVE_STATUSES] }, frozenUntil: { gt: now } },
    _sum: { qty: true },
  });
  for (const r of rows) out.set(r.productId, r._sum.qty ?? 0);
  return out;
}

export async function getFrozenQuantity(db: Db, companyId: string, productId: string, now: Date = new Date()): Promise<number> {
  return (await getFrozenQuantities(db, companyId, [productId], now)).get(productId) ?? 0;
}

/**
 * 卖完自动下架：这件商品上架中、库存已经是 0 → 变成已下架、原因卖完，写一条审计（action SOLD_OUT）。
 * 调用方必须已经拿着这件商品的 lockClearanceProduct（在同一个事务里）。没有变化返回 false。
 * 第 70 轮只在员工改库存时调；第 73 轮客户确认账单扣库存后也调它（actor 传确认的那个客户）。
 */
export async function offlineIfSoldOut(tx: Tx, actor: ClearanceActor, productId: string): Promise<boolean> {
  const p = await tx.clearanceProduct.findUnique({ where: { id: productId }, select: SNAP_SELECT });
  if (!p || p.deletedAt || p.status !== "listed" || p.stock > 0) return false;
  const after = await tx.clearanceProduct.update({
    where: { id: productId }, data: { status: "offline", offlineReason: "sold_out" }, select: SNAP_SELECT,
  });
  await writeClearanceAudit(tx, actor, {
    action: "SOLD_OUT", resourceType: AUDIT_PRODUCT, resourceId: productId, before: snapshot(p), after: snapshot(after),
    remark: "库存为 0，自动下架（卖完）",
  });
  return true;
}

/* ══════════════════════════ 快照（审计用） ══════════════════════════ */

const SNAP_SELECT = {
  id: true, companyId: true, name: true, categoryId: true, unitPriceSatang: true, unit: true, minOrderQty: true, stock: true,
  specText: true, warehouse: true, internalNote: true, status: true, offlineReason: true, rejectComment: true,
  createdBy: true, reviewedBy: true, reviewedAt: true, listedAt: true, deletedAt: true,
  // 第 99 轮 客户上传：卖家、卖家价、府、取货信息（员工发的全是空）
  sellerId: true, sellerPriceSatang: true, locationProvince: true, pickupAddress: true, pickupContactName: true, pickupContactPhone: true,
} as const;

type SnapRow = {
  id: string; companyId: string; name: string; categoryId: string; unitPriceSatang: number; unit: string; minOrderQty: number; stock: number;
  specText: string | null; warehouse: string; internalNote: string | null; status: string; offlineReason: string | null; rejectComment: string | null;
  createdBy: string; reviewedBy: string | null; reviewedAt: Date | null; listedAt: Date | null; deletedAt: Date | null;
  sellerId: string | null; sellerPriceSatang: number | null; locationProvince: string | null;
  pickupAddress: string | null; pickupContactName: string | null; pickupContactPhone: string | null;
};

function snapshot(p: SnapRow): Record<string, unknown> {
  return {
    name: p.name, categoryId: p.categoryId, unitPriceSatang: p.unitPriceSatang, unit: p.unit, minOrderQty: p.minOrderQty, stock: p.stock,
    specText: p.specText, warehouse: p.warehouse, internalNote: p.internalNote, status: p.status, offlineReason: p.offlineReason,
    rejectComment: p.rejectComment, createdBy: p.createdBy, reviewedBy: p.reviewedBy,
    reviewedAt: p.reviewedAt ? p.reviewedAt.toISOString() : null, listedAt: p.listedAt ? p.listedAt.toISOString() : null,
    // 第 99 轮：客户上传的才多记这几项（员工发的审计内容跟原来一字不差）
    ...(p.sellerId
      ? {
        sellerId: p.sellerId, sellerPriceSatang: p.sellerPriceSatang, locationProvince: p.locationProvince,
        pickupAddress: p.pickupAddress, pickupContactName: p.pickupContactName, pickupContactPhone: p.pickupContactPhone,
      }
      : {}),
  };
}

/** 给第 99 轮 seller.ts / revisions.ts / reports.ts 用：同一份审计快照 */
export const productSnapshot = (p: SnapRow) => snapshot(p);
export const PRODUCT_SNAP_SELECT = SNAP_SELECT;
export type ProductSnapRow = SnapRow;

/* ══════════════════════════ 读请求 ══════════════════════════ */

export interface ProductFields {
  name: string;
  categoryId: string;
  unitPriceSatang: number;
  unit: ClearanceUnit;
  minOrderQty: number;
  stock: number;
  specText: string | null;
  warehouse: ClearanceWarehouse;
  internalNote: string | null;
}

const FIELD_KEYS = ["name", "categoryId", "unitPriceSatang", "unit", "minOrderQty", "stock", "specText", "warehouse", "internalNote"] as const;
/** 上架中的商品还能改的几项（另外图片也能改） */
const LISTED_EDITABLE = new Set<string>(["unitPriceSatang", "stock", "specText", "internalNote"]);

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

/** 逐项校验带上来的栏目（只看认得的这几个键，公司、状态、浏览次数这些带了也不看）。必填的缺了算错 */
export function parseFields(b: Record<string, unknown>, required: boolean): Parsed<Partial<ProductFields>> {
  const out: Partial<ProductFields> = {};
  const has = (k: string) => b[k] !== undefined;

  if (has("name") || required) {
    if (typeof b.name !== "string" || !b.name.trim()) return { error: "请填写品名" };
    const name = b.name.trim();
    if (charCount(name) > PRODUCT_NAME_MAX) return { error: `品名最多 ${PRODUCT_NAME_MAX} 个字` };
    if (hasControlChar(name)) return { error: "品名不能换行" };
    out.name = name;
  }
  if (has("categoryId") || required) {
    const id = parseId(b.categoryId);
    if (!id) return { error: "请选择分类" };
    out.categoryId = id;
  }
  if (has("unitPriceSatang") || required) {
    const v = b.unitPriceSatang;
    if (!isInt(v) || v <= 0) return { error: "单价必须大于 0（按萨当填整数）" };
    if (v > PRICE_MAX_SATANG) return { error: "单价最多 1000 万泰铢" };
    out.unitPriceSatang = v;
  }
  if (has("unit") || required) {
    if (!isOneOf(CLEARANCE_UNITS, b.unit)) return { error: "单位只能是件、箱、公斤" };
    out.unit = b.unit;
  }
  if (has("minOrderQty") || required) {
    const v = b.minOrderQty;
    if (!isInt(v) || v <= 0) return { error: "起批量必须是正整数" };
    if (v > QTY_MAX) return { error: `起批量最多 ${QTY_MAX}` };
    out.minOrderQty = v;
  }
  if (has("stock") || required) {
    const v = b.stock;
    if (!isInt(v) || v < 0) return { error: "库存必须是 0 或正整数" };
    if (v > QTY_MAX) return { error: `库存最多 ${QTY_MAX}` };
    out.stock = v;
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
  if (has("warehouse") || required) {
    if (!isOneOf(CLEARANCE_WAREHOUSES, b.warehouse)) return { error: "仓库只能是义乌仓或广州仓" };
    out.warehouse = b.warehouse;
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
  return out;
}

export function parseProductCreate(body: unknown): Parsed<ProductFields> {
  const r = parseFields((body ?? {}) as Record<string, unknown>, true);
  return r as Parsed<ProductFields>;
}

export function parseProductUpdate(body: unknown): Parsed<{ id: string; fields: Partial<ProductFields> }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少商品编号" };
  const fields = parseFields(b, false);
  if ("error" in fields) return fields;
  if (Object.keys(fields).length === 0) return { error: "没有要改的内容" };
  return { id, fields };
}

export function parseProductIdOnly(body: unknown): Parsed<{ id: string }> {
  const id = parseId((body as { id?: unknown } | null)?.id);
  return id ? { id } : { error: "缺少商品编号" };
}

/** 审核通过 { id, listPriceSatang? }：客户上传的商品必须带对外价（萨当整数，≥ 卖家价在锁里核）；员工发的带了也不看 */
export function parseApprove(body: unknown): Parsed<{ id: string; listPriceSatang: number | null }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少商品编号" };
  const v = b.listPriceSatang;
  if (v === undefined || v === null) return { id, listPriceSatang: null };
  if (!isInt(v) || v <= 0) return { error: "对外价必须大于 0（按萨当填整数）" };
  if (v > PRICE_MAX_SATANG) return { error: "对外价最多 1000 万泰铢" };
  return { id, listPriceSatang: v };
}

export function parseReject(body: unknown): Parsed<{ id: string; comment: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少商品编号" };
  const comment = typeof b.comment === "string" ? b.comment.trim() : "";
  if (!comment) return { error: "请填写退回意见" };
  if (charCount(comment) > REJECT_COMMENT_MAX) return { error: `退回意见最多 ${REJECT_COMMENT_MAX} 个字` };
  return { id, comment };
}

export interface ProductImageInput { mime: (typeof IMAGE_MIMES)[number]; base64: string }
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * 上传：{ productId, image: { mime, base64 } }（跟轮播图、代理 logo 同一个写法，base64 不带 data: 前缀）。
 * 先看声明的类型，再看大小，最后看文件开头 —— 开头认出来的类型必须和声明的一样。
 */
export function parseImageUpload(body: unknown): Parsed<{ productId: string; image: ProductImageInput }> {
  const b = (body ?? {}) as { productId?: unknown; image?: { mime?: unknown; base64?: unknown } };
  const productId = parseId(b.productId);
  if (!productId) return { error: "缺少商品编号" };
  const image = b.image;
  if (!image || typeof image !== "object") return { error: "请选择一张图片" };
  const { mime, base64 } = image;
  if (typeof base64 !== "string" || base64.length === 0) return { error: "请选择一张图片" };
  if (!isOneOf(IMAGE_MIMES, mime)) return { error: "只收 JPG、PNG、WebP 图片" };
  if (base64.length % 4 !== 0 || !BASE64_RE.test(base64)) return { error: "图片内容读不出来，请重新选择" };
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  if ((base64.length / 4) * 3 - padding > IMAGE_MAX_BYTES) return { error: "图片太大了（每张最大 2MB）" };
  if (sniffImageBase64(base64) !== mime) return { error: "图片内容和类型对不上，只收 JPG、PNG、WebP 图片" };
  return { productId, image: { mime, base64 } };
}

export function parseImageDelete(body: unknown): Parsed<{ productId: string; imageId: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const productId = parseId(b.productId);
  if (!productId) return { error: "缺少商品编号" };
  const imageId = parseId(b.imageId);
  if (!imageId) return { error: "缺少图片编号" };
  return { productId, imageId };
}

export function parseImageOrder(body: unknown): Parsed<{ productId: string; ids: string[] }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const productId = parseId(b.productId);
  if (!productId) return { error: "缺少商品编号" };
  if (!Array.isArray(b.ids) || b.ids.length === 0 || b.ids.length > IMAGES_MAX) return { error: "图片顺序不对，请刷新后重排" };
  const ids: string[] = [];
  for (const v of b.ids) {
    const id = parseId(v);
    if (!id) return { error: "图片顺序不对，请刷新后重排" };
    ids.push(id);
  }
  if (new Set(ids).size !== ids.length) return { error: "图片顺序里有重复的，请刷新后重排" };
  return { productId, ids };
}

/* ══════════════════════════ 输出（给后台页面） ══════════════════════════ */

export interface StaffProductImage { id: string; imageUrl: string | null; sortOrder: number }

export interface StaffProduct {
  id: string;
  name: string;
  categoryId: string;
  categoryName: string;
  unitPriceSatang: number;
  unit: string;
  minOrderQty: number;
  stock: number;
  frozenQty: number;
  availableQty: number;
  specText: string | null;
  warehouse: string;
  internalNote: string | null;
  status: string;
  offlineReason: string | null;
  rejectComment: string | null;
  /** 谁发的：只给 admin（老板 2026-09-15「是谁操作的只给管理员看」，core/operator-visibility.ts）；员工只拿 isMine */
  createdBy?: string;
  createdByName?: string | null;
  /** 谁审的：只给 admin，同上 */
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt: string | null;
  listedAt: string | null;
  viewCount: number;
  mainImageUrl: string | null;
  imageCount: number;
  isMine: boolean;
  createdAt: string;
  updatedAt: string;
  /**
   * ↓ 第 99 轮 尾货客户上传。source：staff 员工发布 / seller 客户上传。员工（发布或审核权限）都看得到卖家名字电话、卖家价、府、取货信息。
   * listPriceSatang = 对外价：员工发的 = unitPriceSatang；客户上传的从没审核通过过时是 null（那时 unitPriceSatang 只是占位，不是对外价）。
   */
  source: "staff" | "seller";
  seller: { id: string; name: string | null; phone: string | null } | null;
  sellerPriceSatang: number | null;
  listPriceSatang: number | null;
  locationProvince: string | null;
  pickupAddress: string | null;
  pickupContactName: string | null;
  pickupContactPhone: string | null;
  /** 待审改动（只有客户上传、已上架的商品会有） */
  pendingRevision: StaffRevisionView | null;
}

export interface StaffProductDetail extends StaffProduct { images: StaffProductImage[] }

const IMAGE_ORDER = [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }];

const STAFF_SELECT = {
  ...SNAP_SELECT, viewCount: true, createdAt: true, updatedAt: true,
  category: { select: { name: true } },
  _count: { select: { images: true } },
} as const;

type StaffRow = SnapRow & { viewCount: number; createdAt: Date; updatedAt: Date; category: { name: string }; _count: { images: number } };

export async function namesOf(companyId: string, ids: Array<string | null>): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (want.length === 0) return new Map();
  const rows = await prisma.user.findMany({ where: { companyId, id: { in: want } }, select: { id: true, name: true } });
  return new Map(rows.map((r) => [r.id, r.name]));
}

type SellerInfo = Map<string, { name: string; phone: string }>;

function toStaff(
  row: StaffRow, mainImage: string | null, frozen: number, names: Map<string, string>, viewer: ClearanceActor,
  sellers: SellerInfo = new Map(), revisions: Map<string, StaffRevisionView> = new Map(),
): StaffProduct {
  const seller = row.sellerId ? sellers.get(row.sellerId) : undefined;
  return {
    id: row.id,
    name: row.name,
    categoryId: row.categoryId,
    categoryName: row.category.name,
    unitPriceSatang: row.unitPriceSatang,
    unit: row.unit,
    minOrderQty: row.minOrderQty,
    stock: row.stock,
    frozenQty: frozen,
    availableQty: Math.max(0, row.stock - frozen),
    specText: row.specText,
    warehouse: row.warehouse,
    internalNote: row.internalNote,
    status: row.status,
    offlineReason: row.offlineReason,
    rejectComment: row.rejectComment,
    // 谁发的、谁审的：只给 admin，员工拿到的没有这四项
    ...(canSeeOperatorIdentity(viewer.role)
      ? {
        createdBy: row.createdBy,
        createdByName: names.get(row.createdBy) ?? null,
        reviewedBy: row.reviewedBy,
        reviewedByName: row.reviewedBy ? names.get(row.reviewedBy) ?? null : null,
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
    source: row.sellerId ? "seller" : "staff",
    seller: row.sellerId ? { id: row.sellerId, name: seller?.name ?? null, phone: seller?.phone ?? null } : null,
    sellerPriceSatang: row.sellerPriceSatang,
    listPriceSatang: row.sellerId && !row.listedAt ? null : row.unitPriceSatang,
    locationProvince: row.locationProvince,
    pickupAddress: row.pickupAddress,
    pickupContactName: row.pickupContactName,
    pickupContactPhone: row.pickupContactPhone,
    pendingRevision: revisions.get(row.id) ?? null,
  };
}

/** 卖家名字和电话（客户上传的商品；员工都看得到，审核时要联系卖家） */
export async function sellersOf(companyId: string, ids: Array<string | null>): Promise<SellerInfo> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (want.length === 0) return new Map();
  const rows = await prisma.user.findMany({ where: { companyId, id: { in: want } }, select: { id: true, name: true, phone: true } });
  return new Map(rows.map((r) => [r.id, { name: r.name, phone: r.phone }]));
}

/** 一批商品 → 输出（主图、冻结、人名各一次查完） */
async function toStaffList(viewer: ClearanceActor, rows: StaffRow[]): Promise<StaffProduct[]> {
  const companyId = viewer.companyId;
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const sellerRows = rows.filter((r) => r.sellerId);
  const [frozen, names, images, sellers, revisions] = await Promise.all([
    getFrozenQuantities(prisma, companyId, ids),
    canSeeOperatorIdentity(viewer.role) ? namesOf(companyId, rows.flatMap((r) => [r.createdBy, r.reviewedBy])) : Promise.resolve(new Map<string, string>()),
    prisma.clearanceProductImage.findMany({ where: { productId: { in: ids } }, select: { productId: true, imagePath: true }, orderBy: IMAGE_ORDER }),
    sellersOf(companyId, sellerRows.map((r) => r.sellerId)),
    sellerRows.length > 0 ? describeRevisionsForStaff(companyId, sellerRows.map((r) => r.id)) : Promise.resolve(new Map<string, StaffRevisionView>()),
  ]);
  const main = new Map<string, string>();
  for (const img of images) if (!main.has(img.productId)) main.set(img.productId, img.imagePath);
  return rows.map((r) => toStaff(r, main.get(r.id) ?? null, frozen.get(r.id) ?? 0, names, viewer, sellers, revisions));
}

async function detailOf(viewer: ClearanceActor, id: string): Promise<StaffProductDetail> {
  const companyId = viewer.companyId;
  const row = await prisma.clearanceProduct.findFirst({ where: { id, companyId, deletedAt: null }, select: STAFF_SELECT });
  if (!row) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  const images = await prisma.clearanceProductImage.findMany({ where: { productId: id }, select: { id: true, imagePath: true, sortOrder: true }, orderBy: IMAGE_ORDER });
  const [item] = await toStaffList(viewer, [row]);
  return { ...item, images: images.map((i) => ({ id: i.id, imageUrl: safeImageUrl(i.imagePath), sortOrder: i.sortOrder })) };
}

/* ══════════════════════════ 看 ══════════════════════════ */

type Perms = ReadonlySet<ClearancePermission>;

/** 只有发布权限的看自己发的；有审核权限的看本公司全部 */
function visibleWhere(actor: ClearanceActor, perms: Perms) {
  return {
    companyId: actor.companyId,
    deletedAt: null,
    ...(perms.has("clearance_review") ? {} : { createdBy: actor.userId }),
  };
}

export interface StaffListQuery { status: ClearanceStatus | null; q: string; page: number; pageSize: number; source?: "staff" | "seller" | null }

export function parseStaffListQuery(query: Record<string, string | undefined>): Parsed<StaffListQuery> {
  const status = query.status?.trim() || null;
  if (status !== null && !isOneOf(CLEARANCE_STATUSES, status)) return { error: "状态只能是草稿、待审核、上架中、已下架" };
  const q = (query.q ?? "").trim().slice(0, PRODUCT_NAME_MAX);
  // 第 99 轮：?source=staff|seller 只看员工发的 / 客户上传的（不带 = 全部）
  const source = query.source?.trim() || null;
  if (source !== null && source !== "staff" && source !== "seller") return { error: "来源只能是员工发布或客户上传" };
  return { status: status as ClearanceStatus | null, q, ...parsePaging(query, 50, 100), ...(source ? { source } : {}) };
}

/** 商品列表（按状态、按品名搜）。顺带回各状态的件数（页面标签上用），都是在「看得到的」范围里数 */
export async function listStaffProducts(actor: ClearanceActor, perms: Perms, query: StaffListQuery) {
  const base = visibleWhere(actor, perms);
  const where = {
    ...base,
    ...(query.status ? { status: query.status } : {}),
    ...(query.q ? { name: { contains: query.q, mode: "insensitive" as const } } : {}),
    ...(query.source === "staff" ? { sellerId: null } : query.source === "seller" ? { sellerId: { not: null } } : {}),
  };
  const [total, rows, grouped] = await Promise.all([
    prisma.clearanceProduct.count({ where }),
    prisma.clearanceProduct.findMany({
      where, select: STAFF_SELECT,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.pageSize, take: query.pageSize,
    }),
    prisma.clearanceProduct.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
  ]);
  const counts = Object.fromEntries(CLEARANCE_STATUSES.map((s) => [s, 0])) as Record<ClearanceStatus, number>;
  for (const g of grouped) if (isOneOf(CLEARANCE_STATUSES, g.status)) counts[g.status] = g._count._all;
  return { items: await toStaffList(actor, rows), page: query.page, pageSize: query.pageSize, total, counts };
}

export async function getStaffProduct(actor: ClearanceActor, perms: Perms, id: string): Promise<StaffProductDetail> {
  const visible = await prisma.clearanceProduct.findFirst({ where: { id, ...visibleWhere(actor, perms) }, select: { id: true } });
  if (!visible) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  return detailOf(actor, id);
}

/**
 * 询单工作台「点品名看商品后台详情」（第 74 轮总控批准）：凭询单编号读这张询单对应的那件商品，所有客服都能看（不需要尾货权限），
 * 内容跟 /staff/clearance-products/detail 一样（全部图片、全部栏目、内部备注），发布人 / 审核人照老规矩只给 admin（toStaff 里判）。
 * 只读：询单不是本公司的 → 找不到这张询单；带了 productId 但不是这张询单的商品 → 找不到商品；商品已删 → 找不到商品。
 */
export async function getInquiryProductDetail(actor: ClearanceActor, inquiryId: string, productId: string | null): Promise<StaffProductDetail> {
  const inquiry = await prisma.clearanceInquiry.findFirst({ where: { id: inquiryId, companyId: actor.companyId }, select: { productId: true } });
  if (!inquiry) throw new BusinessError("找不到这张询单", 404, "NOT_FOUND");
  if (productId !== null && productId !== inquiry.productId) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  return detailOf(actor, inquiry.productId);
}

/** 待审核列表（审核页用，本公司全部待审核的，先提交的在前） */
export async function listPendingProducts(actor: ClearanceActor, paging: { page: number; pageSize: number }) {
  const where = { companyId: actor.companyId, deletedAt: null, status: "pending" };
  const [total, rows] = await Promise.all([
    prisma.clearanceProduct.count({ where }),
    prisma.clearanceProduct.findMany({
      where, select: STAFF_SELECT, orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      skip: (paging.page - 1) * paging.pageSize, take: paging.pageSize,
    }),
  ]);
  return { items: await toStaffList(actor, rows), page: paging.page, pageSize: paging.pageSize, total };
}

/* ══════════════════════════ 改 ══════════════════════════ */

/** 锁里重读：看不到（别家公司、删了、只有发布权限却不是自己的）→ 找不到 */
async function loadVisibleLocked(tx: Tx, actor: ClearanceActor, perms: Perms, id: string): Promise<SnapRow> {
  const row = await tx.clearanceProduct.findFirst({ where: { id, ...visibleWhere(actor, perms) }, select: SNAP_SELECT });
  if (!row) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  return row;
}

/** 员工只能动自己发的；admin 能动任何员工发的（第 100 轮）。客户上传的谁都不能改 */
async function loadOwnLocked(tx: Tx, actor: ClearanceActor, perms: Perms, id: string): Promise<SnapRow> {
  const row = await loadVisibleLocked(tx, actor, perms, id);
  // 第 99 轮：客户上传的商品员工、管理员一律不能改内容（只能审核时填对外价，或者退回让卖家改）
  if (row.sellerId) throw new BusinessError(MSG.sellerProductLocked, 403, "FORBIDDEN");
  if (actor.role !== "admin" && row.createdBy !== actor.userId) throw new BusinessError(MSG.notOwner, 403, "FORBIDDEN");
  return row;
}

async function assertCategoryUsable(tx: Tx, companyId: string, categoryId: string): Promise<void> {
  const c = await tx.clearanceCategory.findFirst({ where: { id: categoryId, companyId, deletedAt: null }, select: { id: true } });
  if (!c) throw new BusinessError("分类不存在或已删除，请重新选择");
}

/** 新建：存成草稿 */
export async function createProduct(actor: ClearanceActor, fields: ProductFields): Promise<StaffProductDetail> {
  const id = await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceCategories(tx, actor.companyId);
    await assertCategoryUsable(tx, actor.companyId, fields.categoryId);
    const row = await tx.clearanceProduct.create({
      data: { ...fields, companyId: actor.companyId, status: "draft", createdBy: actor.userId },
      select: SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, { action: "CREATE", resourceType: AUDIT_PRODUCT, resourceId: row.id, before: null, after: snapshot(row), remark: `新建尾货商品（草稿）「${row.name}」` });
    return row.id;
  });
  return detailOf(actor, id);
}

/** 改：只改带上来、而且跟现在不一样的栏目；一样的不算改（页面可以整张表单都带上来） */
export async function updateProduct(actor: ClearanceActor, perms: Perms, id: string, fields: Partial<ProductFields>): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceCategories(tx, actor.companyId);
    await lockClearanceProduct(tx, id);
    const before = await loadOwnLocked(tx, actor, perms, id);
    const data: Partial<ProductFields> = {};
    for (const k of FIELD_KEYS) {
      if (fields[k] !== undefined && fields[k] !== before[k]) (data as Record<string, unknown>)[k] = fields[k];
    }
    const changed = Object.keys(data);
    if (changed.length === 0) return;
    if (before.status === "pending") throw new BusinessError(MSG.pendingLocked);
    if (before.status === "listed" && changed.some((k) => !LISTED_EDITABLE.has(k))) throw new BusinessError(MSG.listedLocked);
    if (data.categoryId !== undefined) await assertCategoryUsable(tx, actor.companyId, data.categoryId);
    if (data.stock !== undefined) {
      const frozen = await getFrozenQuantity(tx, actor.companyId, id);
      if (data.stock < frozen) throw new BusinessError(frozenMessage(frozen));
    }
    const after = await tx.clearanceProduct.update({ where: { id }, data, select: SNAP_SELECT });
    await writeClearanceAudit(tx, actor, {
      action: "UPDATE", resourceType: AUDIT_PRODUCT, resourceId: id, before: snapshot(before), after: snapshot(after),
      remark: `修改尾货商品：${changed.join("、")}`,
    });
    if (data.stock === 0) await offlineIfSoldOut(tx, actor, id);
  });
  return detailOf(actor, id);
}

/** 草稿 / 已下架 → 待审核：至少 1 张图、库存大于 0。上一次的退回意见清掉 */
export async function submitProduct(actor: ClearanceActor, perms: Perms, id: string): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, id);
    const before = await loadOwnLocked(tx, actor, perms, id);
    if (before.status !== "draft" && before.status !== "offline") throw new BusinessError(MSG.submitState);
    const images = await tx.clearanceProductImage.count({ where: { productId: id } });
    if (images < 1) throw new BusinessError(MSG.submitNoImage);
    if (before.stock <= 0) throw new BusinessError(MSG.submitNoStock);
    const after = await tx.clearanceProduct.update({
      where: { id }, data: { status: "pending", offlineReason: null, rejectComment: null }, select: SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, { action: "SUBMIT", resourceType: AUDIT_PRODUCT, resourceId: id, before: snapshot(before), after: snapshot(after), remark: "尾货商品提交审核" });
  });
  return detailOf(actor, id);
}

/**
 * 下架（原因：手动）：上架中、待审核的都能下（待审核的下架 = 撤回来再改）。
 * 自己发的可以；有审核权限的人可以下架任何一件。已经是已下架的再下架照样成功（不写审计）。
 */
export async function offlineProduct(actor: ClearanceActor, perms: Perms, id: string): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, id);
    const before = await loadVisibleLocked(tx, actor, perms, id);
    // 只有发布权限的人本来就只看得到自己发的（别人的在上面已经是「找不到」）；这里再明着核一次
    if (before.createdBy !== actor.userId && !perms.has("clearance_review")) throw new BusinessError(MSG.notOwner, 403, "FORBIDDEN");
    if (before.status === "offline") return;
    if (before.status !== "listed" && before.status !== "pending") throw new BusinessError(MSG.offlineState);
    const after = await tx.clearanceProduct.update({ where: { id }, data: { status: "offline", offlineReason: "manual" }, select: SNAP_SELECT });
    await writeClearanceAudit(tx, actor, { action: "OFFLINE", resourceType: AUDIT_PRODUCT, resourceId: id, before: snapshot(before), after: snapshot(after), remark: "尾货商品下架（手动）" });
  });
  return detailOf(actor, id);
}

/* ══════════════════════════ 审核 ══════════════════════════ */

async function loadForReview(tx: Tx, actor: ClearanceActor, id: string): Promise<SnapRow> {
  const row = await tx.clearanceProduct.findFirst({ where: { id, companyId: actor.companyId, deletedAt: null }, select: SNAP_SELECT });
  if (!row) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  if (row.status !== "pending") throw new BusinessError(MSG.notPending);
  // 第 100 轮：只挡员工自审；admin 可以审自己发的
  if (actor.role !== "admin" && row.createdBy === actor.userId) throw new BusinessError(MSG.selfReview, 403, "FORBIDDEN");
  return row;
}

/**
 * 通过：变成上架中，记谁审的、审核时间、上架时间。
 * 第 99 轮：客户上传的商品必须带对外价（listPriceSatang ≥ 卖家价），存进 unit_price_satang；卖家价、府、取货信息再核一次。员工发的照旧（带了对外价也不看）。
 */
export async function approveProduct(actor: ClearanceActor, id: string, listPriceSatang: number | null = null): Promise<StaffProductDetail> {
  let sellerEvent = null as { companyId: string; sellerId: string; productId: string } | null;
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, id);
    const before = await loadForReview(tx, actor, id);
    // 提交时已经核过；待审核期间不能改，这里再核一次当最后一道
    const images = await tx.clearanceProductImage.count({ where: { productId: id } });
    if (images < 1) throw new BusinessError(MSG.submitNoImage);
    if (before.stock <= 0) throw new BusinessError(MSG.submitNoStock);
    let price: { unitPriceSatang: number } | Record<string, never> = {};
    if (before.sellerId) {
      if (before.sellerPriceSatang === null || !before.locationProvince || !before.pickupAddress || !before.pickupContactName || !before.pickupContactPhone) {
        throw new BusinessError(MSG.submitSellerInfo);
      }
      if (listPriceSatang === null) throw new BusinessError(MSG.listPriceRequired);
      if (listPriceSatang < before.sellerPriceSatang) throw new BusinessError(MSG.listPriceBelowSeller);
      price = { unitPriceSatang: listPriceSatang };
    }
    const now = new Date();
    const after = await tx.clearanceProduct.update({
      where: { id },
      data: { status: "listed", offlineReason: null, rejectComment: null, reviewedBy: actor.userId, reviewedAt: now, listedAt: now, ...price },
      select: SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, {
      action: "APPROVE", resourceType: AUDIT_PRODUCT, resourceId: id, before: snapshot(before), after: snapshot(after),
      remark: before.sellerId ? `客户上传的尾货商品审核通过，上架（对外价 ${listPriceSatang} 萨当，卖家价 ${before.sellerPriceSatang} 萨当）` : "尾货商品审核通过，上架",
    });
    if (before.sellerId) sellerEvent = { companyId: actor.companyId, sellerId: before.sellerId, productId: id };
    // 第 77 轮：记一笔待推送的上新（每分钟扫描合并后推给打开了上新开关的客户）。卖完下架后因作废重新上架的不走这里，不算上新
    await recordNewArrival(tx, actor.companyId, id, now);
  });
  // 第 99 轮：给第 102 轮留的挂钩（审核通过推给卖家）
  if (sellerEvent) notifySeller({ kind: "product_approved", ...sellerEvent });
  return detailOf(actor, id);
}

/** 退回：必须写意见；变成已下架、原因审核退回，发布的员工能看到意见 */
export async function rejectProduct(actor: ClearanceActor, id: string, comment: string): Promise<StaffProductDetail> {
  const sellerEvent = await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, id);
    const before = await loadForReview(tx, actor, id);
    const after = await tx.clearanceProduct.update({
      where: { id },
      data: { status: "offline", offlineReason: "review_rejected", rejectComment: comment, reviewedBy: actor.userId, reviewedAt: new Date() },
      select: SNAP_SELECT,
    });
    await writeClearanceAudit(tx, actor, { action: "REJECT", resourceType: AUDIT_PRODUCT, resourceId: id, before: snapshot(before), after: snapshot(after), remark: `尾货商品审核退回：${comment}` });
    return before.sellerId ? { companyId: actor.companyId, sellerId: before.sellerId, productId: id } : null;
  });
  // 第 99 轮：给第 102 轮留的挂钩（被退回推给卖家）
  if (sellerEvent) notifySeller({ kind: "product_rejected", ...sellerEvent });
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
export async function addProductImage(actor: ClearanceActor, perms: Perms, productId: string, image: ProductImageInput): Promise<StaffProductDetail> {
  const check = async (db: Tx): Promise<number> => {
    const p = await loadOwnLocked(db, actor, perms, productId);
    assertImagesEditable(p);
    const imgs = await db.clearanceProductImage.findMany({ where: { productId }, select: { sortOrder: true } });
    if (imgs.length >= IMAGES_MAX) throw new BusinessError(MSG.imagesFull);
    return imgs.reduce((m, r) => Math.max(m, r.sortOrder), 0) + 1;
  };
  await check(prisma as unknown as Tx);

  const imagePath = saveImageToDisk("clearance", image.mime, image.base64);
  try {
    await prisma.$transaction(async (tx: Tx) => {
      await lockClearanceProduct(tx, productId);
      const sortOrder = await check(tx);
      const row = await tx.clearanceProductImage.create({ data: { productId, imagePath, sortOrder }, select: { id: true } });
      await writeClearanceAudit(tx, actor, {
        action: "IMAGE_ADD", resourceType: AUDIT_PRODUCT, resourceId: productId,
        before: null, after: { imageId: row.id, imagePath, sortOrder }, remark: `尾货商品加一张图（第 ${sortOrder} 张）`,
      });
    });
  } catch (error) {
    try { deleteImageFile(imagePath); } catch { /* 删不掉也只能留着，原来的错照旧往外抛 */ }
    throw error;
  }
  return detailOf(actor, productId);
}

/** 删一张图：只删这一行，不删文件（/images 是公开长缓存）；剩下的从 1 重新排。上架中的至少留 1 张 */
export async function deleteProductImage(actor: ClearanceActor, perms: Perms, productId: string, imageId: string): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, productId);
    const p = await loadOwnLocked(tx, actor, perms, productId);
    assertImagesEditable(p);
    const imgs = await tx.clearanceProductImage.findMany({ where: { productId }, select: { id: true, imagePath: true, sortOrder: true }, orderBy: IMAGE_ORDER });
    const target = imgs.find((i) => i.id === imageId);
    if (!target) throw new BusinessError(MSG.imageNotFound, 404, "NOT_FOUND");
    if (p.status === "listed" && imgs.length <= 1) throw new BusinessError(MSG.lastImage);
    await tx.clearanceProductImage.delete({ where: { id: imageId } });
    const rest = imgs.filter((i) => i.id !== imageId);
    for (const [i, img] of rest.entries()) {
      if (img.sortOrder !== i + 1) await tx.clearanceProductImage.update({ where: { id: img.id }, data: { sortOrder: i + 1 } });
    }
    await writeClearanceAudit(tx, actor, {
      action: "IMAGE_DELETE", resourceType: AUDIT_PRODUCT, resourceId: productId,
      before: { imageId, imagePath: target.imagePath, sortOrder: target.sortOrder, ids: imgs.map((i) => i.id) },
      after: { ids: rest.map((i) => i.id) }, remark: "尾货商品删一张图（文件保留）",
    });
  });
  return detailOf(actor, productId);
}

/** 调顺序：带上来的必须正好是这件商品的全部图片，按先后从 1 排起（第一张 = 主图）；没变就不写 */
export async function reorderProductImages(actor: ClearanceActor, perms: Perms, productId: string, ids: string[]): Promise<StaffProductDetail> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, productId);
    const p = await loadOwnLocked(tx, actor, perms, productId);
    assertImagesEditable(p);
    const imgs = await tx.clearanceProductImage.findMany({ where: { productId }, select: { id: true, sortOrder: true }, orderBy: IMAGE_ORDER });
    const all = new Set(imgs.map((i) => i.id));
    if (ids.length !== imgs.length || ids.some((x) => !all.has(x))) throw new BusinessError("图片顺序要带上这件商品的全部图片、每张一次，请刷新后重排");
    if (imgs.every((r, i) => r.id === ids[i] && r.sortOrder === i + 1)) return;
    const current = new Map(imgs.map((r) => [r.id, r.sortOrder]));
    for (const [i, imgId] of ids.entries()) {
      if (current.get(imgId) !== i + 1) await tx.clearanceProductImage.update({ where: { id: imgId }, data: { sortOrder: i + 1 } });
    }
    await writeClearanceAudit(tx, actor, {
      action: "IMAGE_REORDER", resourceType: AUDIT_PRODUCT, resourceId: productId,
      before: { ids: imgs.map((i) => i.id) }, after: { ids }, remark: "调整尾货商品图片顺序",
    });
  });
  return detailOf(actor, productId);
}
