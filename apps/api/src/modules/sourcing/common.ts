// 货源和尾货共用格式校验、员工权限锁、审计落库。业务权限键和资源类型各自独立。
import type { Tx } from "../clearance/common";
export {
  charCount, hasControlChar, isOneOf, parseId, parsePaging, safeImageUrl,
  CATEGORY_NAME_MAX, PRODUCT_NAME_MAX, PRODUCT_SPEC_MAX, PRODUCT_NOTE_MAX, REJECT_COMMENT_MAX,
  IMAGES_MAX, AUDIT_PERMISSION, lockStaffPermission, writeClearanceAudit as writeSourcingAudit,
  type ClearanceActor as SourcingActor, type Parsed, type Tx,
} from "../clearance/common";
import { IMAGES_MAX } from "../clearance/common";

export const SOURCING_PERMISSIONS = ["sourcing_publish", "sourcing_review"] as const;
export type SourcingPermission = (typeof SOURCING_PERMISSIONS)[number];
export const SOURCING_UNITS = ["piece", "set", "box", "kg", "meter"] as const;
export type SourcingUnit = (typeof SOURCING_UNITS)[number];
export const SOURCING_STATUSES = ["draft", "pending", "listed", "offline"] as const;
export type SourcingStatus = (typeof SOURCING_STATUSES)[number];
export const PRICE_MAX_FEN = 100_000_000;
export const QTY_MAX = 2_147_483_647;
export const AUDIT_PRODUCT = "SourcingProduct";
export const AUDIT_CATEGORY = "SourcingCategory";

export const MSG = {
  noPublish: "没有货源发布权限",
  noReview: "没有货源审核权限",
  noAccess: "没有货源权限",
  productNotFound: "找不到这件产品",
  categoryNotFound: "找不到这个分类",
  staffNotFound: "找不到这个员工",
  imageNotFound: "找不到这张图",
  notOwner: "只能改自己发布的产品",
  pendingLocked: "待审核的产品不能修改，可以先下架再改",
  listedLocked: "上架中的产品要先下架，才能改品名、分类、单位、起订量、工厂",
  selfReview: "不能审核自己发布的产品",
  notPending: "只有待审核的产品能审核",
  submitState: "只有草稿或已下架的产品能提交审核",
  submitNoImage: "至少要有 1 张图片才能提交审核",
  offlineState: "只有上架中或待审核的产品能下架",
  imagesFull: `每件产品最多 ${IMAGES_MAX} 张图片`,
  lastImage: "上架中的产品至少要留 1 张图片",
  categoryDuplicate: "已经有同名的分类",
  listedCartonClear: "上架中的产品装箱规格只能改、不能清空",
} as const;

export const categoryInUseMessage = (n: number) => `还有 ${n} 件产品在这个分类`;
/** 提交审核 / 审核通过时装箱规格缺项（第 95 轮），missing 是中文名（CARTON_SPEC_ZH） */
export const cartonIncompleteMessage = (missing: readonly string[]) => `装箱规格没填齐：缺 ${missing.join("、")}`;

// 分类和工厂共用公司锁。新建、改产品先拿这把锁，再拿产品锁，避免删除和挂产品并发。
export async function lockSourcingCatalog(tx: Tx, companyId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83120, hashtext(${companyId}))`;
}

export async function lockSourcingProduct(tx: Tx, productId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83121, hashtext(${productId}))`;
}
