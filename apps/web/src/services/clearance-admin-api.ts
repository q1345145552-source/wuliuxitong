/**
 * 系统后台「尾货清仓」页面用的接口（2026-12-14，尾货清仓第 71 轮）。
 * 后端：apps/api/src/modules/clearance/routes.ts（文件头有完整清单）。
 * ⚠️ 接口网址都是 /staff/clearance-<名词>/<动作>，故意不放在 /staff/clearance/ 下 —— 那是页面网址，浏览器请求会被 Next 当成打开页面。
 * ⚠️ 这些类型是手写的，TypeScript 不会去核对后端（CLAUDE.md #22）：后端 products.ts 的 StaffProduct 改了，回来同步改这里。
 * 失败时后端给的是中文原因，apiRequest 原样抛出来；页面按当前语言换（modules/clearance-admin/server-errors.ts）。
 */
import type { ClearancePermission } from "../modules/clearance-admin/rules";
import { apiBaseUrl, apiRequest } from "./core-api";

export interface ClearanceStaffProduct {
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
  /** 谁发的、谁审的：只有 admin 拿得到（老板 2026-09-15「是谁操作的只给管理员看」） */
  createdBy?: string;
  createdByName?: string | null;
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
}

export interface ClearanceProductImage { id: string; imageUrl: string | null; sortOrder: number }
export interface ClearanceStaffProductDetail extends ClearanceStaffProduct { images: ClearanceProductImage[] }

export interface ClearanceStaffCategory { id: string; name: string; sortOrder: number; productCount: number }

export interface ClearanceProductList {
  items: ClearanceStaffProduct[];
  page: number;
  pageSize: number;
  total: number;
  counts: Record<string, number>;
}

export interface ClearancePendingList { items: ClearanceStaffProduct[]; page: number; pageSize: number; total: number }

export interface StaffClearancePermissionRow {
  userId: string;
  name: string;
  status: string;
  permissions: Record<ClearancePermission, boolean>;
}

/** 发给后端的商品栏目（单价是萨当整数） */
export interface ClearanceProductFields {
  name?: string;
  categoryId?: string;
  unitPriceSatang?: number;
  unit?: string;
  minOrderQty?: number;
  stock?: number;
  specText?: string | null;
  warehouse?: string;
  internalNote?: string | null;
}

const jsonPost = { "Content-Type": "application/json" } as const;
const post = <T>(path: string, body: unknown) =>
  apiRequest<T>(`${apiBaseUrl()}${path}`, { method: "POST", headers: jsonPost, body: JSON.stringify(body) });
const get = <T>(path: string) => apiRequest<T>(`${apiBaseUrl()}${path}`);

/* 权限 */
export async function fetchMyClearancePermissions(): Promise<ClearancePermission[]> {
  const data = await get<{ permissions: ClearancePermission[] }>("/staff/clearance-permissions/mine");
  return data.permissions ?? [];
}

export async function fetchStaffClearancePermissions(): Promise<StaffClearancePermissionRow[]> {
  const data = await get<{ items: StaffClearancePermissionRow[] }>("/admin/clearance-permissions/list");
  return data.items ?? [];
}

export async function setStaffClearancePermission(userId: string, permission: ClearancePermission, enabled: boolean): Promise<StaffClearancePermissionRow> {
  const data = await post<{ item: StaffClearancePermissionRow }>("/admin/clearance-permissions/set", { userId, permission, enabled });
  return data.item;
}

/* 分类 */
export async function fetchClearanceCategories(): Promise<ClearanceStaffCategory[]> {
  const data = await get<{ items: ClearanceStaffCategory[] }>("/staff/clearance-categories/list");
  return data.items ?? [];
}

export async function createClearanceCategory(name: string): Promise<ClearanceStaffCategory> {
  return (await post<{ item: ClearanceStaffCategory }>("/admin/clearance-categories/create", { name })).item;
}

export async function renameClearanceCategory(id: string, name: string): Promise<{ id: string; name: string; sortOrder: number }> {
  return (await post<{ item: { id: string; name: string; sortOrder: number } }>("/admin/clearance-categories/rename", { id, name })).item;
}

/** ids：本公司没删的全部分类，按新顺序；回来的是排好的整份列表 */
export async function reorderClearanceCategories(ids: string[]): Promise<ClearanceStaffCategory[]> {
  return (await post<{ items: ClearanceStaffCategory[] }>("/admin/clearance-categories/reorder", { ids })).items ?? [];
}

export async function deleteClearanceCategory(id: string): Promise<{ id: string; deleted: boolean }> {
  return post("/admin/clearance-categories/delete", { id });
}

/* 商品 */
export async function fetchClearanceProducts(query: { status?: string; q?: string; page?: number; pageSize?: number }): Promise<ClearanceProductList> {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.q) params.set("q", query.q);
  params.set("page", String(query.page ?? 1));
  params.set("pageSize", String(query.pageSize ?? 20));
  return get<ClearanceProductList>(`/staff/clearance-products/list?${params.toString()}`);
}

export async function fetchClearanceProduct(id: string): Promise<ClearanceStaffProductDetail> {
  return (await get<{ item: ClearanceStaffProductDetail }>(`/staff/clearance-products/detail?id=${encodeURIComponent(id)}`)).item;
}

export async function createClearanceProduct(fields: ClearanceProductFields): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-products/create", fields)).item;
}

export async function updateClearanceProduct(id: string, fields: ClearanceProductFields): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-products/update", { id, ...fields })).item;
}

/** base64 不带 data: 前缀 */
export async function uploadClearanceImage(productId: string, image: { mime: string; base64: string }): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-products/images/upload", { productId, image })).item;
}

export async function deleteClearanceImage(productId: string, imageId: string): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-products/images/delete", { productId, imageId })).item;
}

export async function reorderClearanceImages(productId: string, ids: string[]): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-products/images/reorder", { productId, ids })).item;
}

export async function submitClearanceProduct(id: string): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-products/submit", { id })).item;
}

export async function offlineClearanceProduct(id: string): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-products/offline", { id })).item;
}

/* 审核 */
export async function fetchClearancePending(query: { page?: number; pageSize?: number } = {}): Promise<ClearancePendingList> {
  return get<ClearancePendingList>(`/staff/clearance-review/pending?page=${query.page ?? 1}&pageSize=${query.pageSize ?? 50}`);
}

export async function approveClearanceProduct(id: string): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-review/approve", { id })).item;
}

export async function rejectClearanceProduct(id: string, comment: string): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-review/reject", { id, comment })).item;
}
