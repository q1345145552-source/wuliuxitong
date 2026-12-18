/**
 * 尾货客户上传：已上架商品的待审改动 —— 存法和读法（2026-12-18，第 99 轮）。改动的写在 seller.ts，审核在 revisions.ts。
 *
 * 存法（clearance_product_revisions）：
 *   fields_json = 改动后的「整份」内容（不是差异）：品名、规格说明、分类、单位、起批量、卖家价、府、取货地址、联系人、电话。
 *   images_json = 改动后的「整组」图片，按顺序 [{ id, path }]：沿用的图 id 就是商品图片那一行的编号；新传的图先落盘，id 是 rvi_ 开头的新编号。
 * 第一次改的时候从商品现在的样子抄一份，再把这次改的套上去；以后每次改都在这一条 pending 上接着改。
 * 通过时整份套到商品上（图片按 images_json 整组换掉）；退回只改这一条的状态，商品一点不动。
 * 这个文件只读不写，不引 products.ts（products.ts 要引它，免得互相引用）。
 */
import { prisma } from "../../db/prisma";
import { safeImageUrl } from "./common";

export const REVISION_CONTENT_KEYS = [
  "name", "specText", "categoryId", "unit", "minOrderQty",
  "sellerPriceSatang", "locationProvince", "pickupAddress", "pickupContactName", "pickupContactPhone",
] as const;
export type RevisionContentKey = (typeof REVISION_CONTENT_KEYS)[number];

export interface RevisionFields {
  name: string;
  specText: string | null;
  categoryId: string;
  unit: string;
  minOrderQty: number;
  sellerPriceSatang: number | null;
  locationProvince: string | null;
  pickupAddress: string | null;
  pickupContactName: string | null;
  pickupContactPhone: string | null;
}

export interface RevisionImage { id: string; path: string }

export function contentOf(p: RevisionFields): RevisionFields {
  return {
    name: p.name, specText: p.specText, categoryId: p.categoryId, unit: p.unit, minOrderQty: p.minOrderQty,
    sellerPriceSatang: p.sellerPriceSatang, locationProvince: p.locationProvince,
    pickupAddress: p.pickupAddress, pickupContactName: p.pickupContactName, pickupContactPhone: p.pickupContactPhone,
  };
}

/** 读 JSON：坏了也不抛（按空的算），只认认得的键 */
export function parseRevisionFields(json: string): RevisionFields {
  let o: Record<string, unknown> = {};
  try { o = JSON.parse(json) as Record<string, unknown>; } catch { /* 坏 JSON 按空的算 */ }
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : null);
  return {
    name: str(o.name) ?? "", specText: str(o.specText), categoryId: str(o.categoryId) ?? "", unit: str(o.unit) ?? "",
    minOrderQty: int(o.minOrderQty) ?? 0, sellerPriceSatang: int(o.sellerPriceSatang), locationProvince: str(o.locationProvince),
    pickupAddress: str(o.pickupAddress), pickupContactName: str(o.pickupContactName), pickupContactPhone: str(o.pickupContactPhone),
  };
}

export function parseRevisionImages(json: string): RevisionImage[] {
  try {
    const arr = JSON.parse(json) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is RevisionImage => !!x && typeof x.id === "string" && typeof x.path === "string").map((x) => ({ id: x.id, path: x.path }));
  } catch {
    return [];
  }
}

/** 改动跟商品现在比，哪几项不一样（图片整组比路径和顺序，不一样算 images） */
export function changedKeysOf(current: RevisionFields, currentImagePaths: string[], next: RevisionFields, nextImages: RevisionImage[]): string[] {
  const keys: string[] = REVISION_CONTENT_KEYS.filter((k) => current[k] !== next[k]);
  const a = currentImagePaths.join("\n");
  const b = nextImages.map((i) => i.path).join("\n");
  if (a !== b) keys.push("images");
  return keys;
}

export interface RevisionImageView { id: string; imageUrl: string | null }

/** 员工看的一条改动：改后的整份内容、整组图片、跟商品现在比改了哪几项 */
export interface StaffRevisionView {
  id: string;
  productId: string;
  status: string;
  fields: RevisionFields & { categoryName: string | null };
  images: RevisionImageView[];
  changedKeys: string[];
  rejectComment: string | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
}

const IMAGE_ORDER = [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }];

export const REVISION_SELECT = {
  id: true, companyId: true, productId: true, submittedBy: true, fieldsJson: true, imagesJson: true, status: true,
  rejectComment: true, reviewedBy: true, reviewedAt: true, createdAt: true, updatedAt: true,
} as const;

export type RevisionRow = {
  id: string; companyId: string; productId: string; submittedBy: string; fieldsJson: string; imagesJson: string; status: string;
  rejectComment: string | null; reviewedBy: string | null; reviewedAt: Date | null; createdAt: Date; updatedAt: Date;
};

/** 一批改动 → 员工看的样子（商品现在的内容、图片、分类名各一次查完） */
export async function toStaffRevisionViews(companyId: string, rows: RevisionRow[]): Promise<StaffRevisionView[]> {
  if (rows.length === 0) return [];
  const productIds = [...new Set(rows.map((r) => r.productId))];
  const parsed = rows.map((r) => ({ row: r, fields: parseRevisionFields(r.fieldsJson), images: parseRevisionImages(r.imagesJson) }));
  const [products, images, cats] = await Promise.all([
    prisma.clearanceProduct.findMany({
      where: { id: { in: productIds }, companyId },
      select: {
        id: true, name: true, specText: true, categoryId: true, unit: true, minOrderQty: true, sellerPriceSatang: true, locationProvince: true,
        pickupAddress: true, pickupContactName: true, pickupContactPhone: true,
      },
    }),
    prisma.clearanceProductImage.findMany({ where: { productId: { in: productIds } }, select: { productId: true, imagePath: true }, orderBy: IMAGE_ORDER }),
    prisma.clearanceCategory.findMany({ where: { companyId, id: { in: [...new Set(parsed.map((p) => p.fields.categoryId))] } }, select: { id: true, name: true } }),
  ]);
  const productOf = new Map(products.map((p) => [p.id, p]));
  const pathsOf = new Map<string, string[]>();
  for (const img of images) pathsOf.set(img.productId, [...(pathsOf.get(img.productId) ?? []), img.imagePath]);
  const catName = new Map(cats.map((category) => [category.id, category.name]));
  return parsed.map(({ row, fields, images: imgs }) => {
    const p = productOf.get(row.productId);
    return {
      id: row.id,
      productId: row.productId,
      status: row.status,
      fields: { ...fields, categoryName: catName.get(fields.categoryId) ?? null },
      images: imgs.map((i) => ({ id: i.id, imageUrl: safeImageUrl(i.path) })),
      changedKeys: p ? changedKeysOf(contentOf(p), pathsOf.get(row.productId) ?? [], fields, imgs) : [],
      rejectComment: row.rejectComment,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    };
  });
}

/** 这几件商品各自的待审改动（商品编号 → 改动；没有的不在里面） */
export async function describeRevisionsForStaff(companyId: string, productIds: string[]): Promise<Map<string, StaffRevisionView>> {
  const rows = await prisma.clearanceProductRevision.findMany({
    where: { companyId, productId: { in: productIds }, status: "pending" }, select: REVISION_SELECT,
  });
  const views = await toStaffRevisionViews(companyId, rows);
  return new Map(views.map((v) => [v.productId, v]));
}
