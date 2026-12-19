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
  /**
   * ↓ 第 99 轮 尾货客户上传（后端 products.ts StaffProduct）。source：staff 员工发布 / seller 客户上传。
   * listPriceSatang = 对外价：客户上传、从没审核通过过的是 null（页面写「待审核时填」）。
   */
  source: "staff" | "seller";
  seller: ClearanceSellerRef | null;
  sellerPriceSatang: number | null;
  listPriceSatang: number | null;
  locationProvince: string | null;
  pickupAddress: string | null;
  pickupContactName: string | null;
  pickupContactPhone: string | null;
  pendingRevision: ClearanceRevisionView | null;
}

/** 卖家：id 就是唛头（客户账号） */
export interface ClearanceSellerRef { id: string; name: string | null; phone: string | null }

/** 改动里的内容（整份，后端 revision-view.ts RevisionFields） */
export interface ClearanceRevisionFields {
  name: string;
  specText: string | null;
  categoryId: string;
  categoryName: string | null;
  unit: string;
  minOrderQty: number;
  sellerPriceSatang: number | null;
  locationProvince: string | null;
  pickupAddress: string | null;
  pickupContactName: string | null;
  pickupContactPhone: string | null;
}

export interface ClearanceRevisionView {
  id: string;
  productId: string;
  status: string;
  fields: ClearanceRevisionFields;
  images: Array<{ id: string; imageUrl: string | null }>;
  changedKeys: string[];
  rejectComment: string | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
}

/** 待审改动列表的一条（后端 revisions.ts StaffRevisionItem）：多了商品现在的样子和卖家 */
export interface ClearanceRevisionItem extends ClearanceRevisionView {
  product: {
    id: string; name: string; status: string; listPriceSatang: number; sellerPriceSatang: number | null; stock: number;
    categoryId: string; unit: string; minOrderQty: number; specText: string | null; locationProvince: string | null;
    pickupAddress: string | null; pickupContactName: string | null; pickupContactPhone: string | null;
  };
  seller: ClearanceSellerRef | null;
}

/** 卖家结算一条（后端 settlements.ts StaffSettlementView） */
export interface ClearanceSettlement {
  id: string;
  createdAt: string;
  productId: string;
  productName: string;
  unit: string;
  qty: number;
  sellerPriceSatang: number;
  amountSatang: number;
  status: string;
  transferredAt: string | null;
  billId: string;
  billNo: string;
  billStatus: string;
  billPaid: boolean;
  buyerMark: string;
  billUnitPriceSatang: number;
  seller: ClearanceSellerRef;
  voidedAt: string | null;
  voidReason: string | null;
  transferredByMe: boolean;
  /** 只有 admin 拿得到 */
  transferredBy?: string | null;
  transferredByName?: string | null;
}

type Totals = Record<"pending" | "transferred" | "voided", { count: number; amountSatang: number }>;
export interface ClearanceSettlementList { items: ClearanceSettlement[]; page: number; pageSize: number; total: number; totals: Totals }

/** 举报一条（后端 reports.ts StaffReportView） */
export interface ClearanceReport {
  id: string;
  productId: string;
  productName: string;
  productStatus: string;
  mainImageUrl: string | null;
  source: "staff" | "seller";
  seller: ClearanceSellerRef | null;
  reporterMark: string;
  reason: string;
  note: string | null;
  status: string;
  handledAt: string | null;
  handleNote: string | null;
  handledByMe: boolean;
  /** 只有 admin 拿得到 */
  handledBy?: string | null;
  handledByName?: string | null;
  createdAt: string;
}
export interface ClearanceReportList { items: ClearanceReport[]; page: number; pageSize: number; total: number; counts: Record<string, number> }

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
export async function fetchClearanceProducts(query: { status?: string; q?: string; page?: number; pageSize?: number; source?: "staff" | "seller" | "" }): Promise<ClearanceProductList> {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.q) params.set("q", query.q);
  if (query.source) params.set("source", query.source);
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

/** 客户上传的商品必须带对外价（萨当，≥ 卖家价）；员工发的不带 */
export async function approveClearanceProduct(id: string, listPriceSatang?: number): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-review/approve", listPriceSatang === undefined ? { id } : { id, listPriceSatang })).item;
}

export async function rejectClearanceProduct(id: string, comment: string): Promise<ClearanceStaffProductDetail> {
  return (await post<{ item: ClearanceStaffProductDetail }>("/staff/clearance-review/reject", { id, comment })).item;
}

/* 第 100 轮：商品改动（卖家改了已上架商品的内容） */
export async function fetchClearanceRevisions(query: { page?: number; pageSize?: number } = {}): Promise<{ items: ClearanceRevisionItem[]; page: number; pageSize: number; total: number }> {
  return get(`/staff/clearance-revisions/pending?page=${query.page ?? 1}&pageSize=${query.pageSize ?? 50}`);
}

/** 卖家价变了必须带对外价；没变时不带 = 沿用现在的对外价 */
export async function approveClearanceRevision(revisionId: string, listPriceSatang?: number): Promise<ClearanceRevisionItem> {
  return (await post<{ item: ClearanceRevisionItem }>("/staff/clearance-revisions/approve", listPriceSatang === undefined ? { revisionId } : { revisionId, listPriceSatang })).item;
}

export async function rejectClearanceRevision(revisionId: string, comment: string): Promise<ClearanceRevisionItem> {
  return (await post<{ item: ClearanceRevisionItem }>("/staff/clearance-revisions/reject", { revisionId, comment })).item;
}

/* 第 100 轮：卖家结算（所有员工能看；标已转 / 撤销只给 admin） */
export async function fetchClearanceSettlements(query: { status?: string; sellerId?: string; page?: number; pageSize?: number }): Promise<ClearanceSettlementList> {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.sellerId) params.set("sellerId", query.sellerId);
  params.set("page", String(query.page ?? 1));
  params.set("pageSize", String(query.pageSize ?? 30));
  return get<ClearanceSettlementList>(`/staff/clearance-settlements/list?${params.toString()}`);
}

export async function markClearanceSettlements(ids: string[]): Promise<ClearanceSettlement[]> {
  return (await post<{ items: ClearanceSettlement[] }>("/staff/clearance-settlements/mark-transferred", { ids })).items ?? [];
}

export async function unmarkClearanceSettlement(id: string): Promise<ClearanceSettlement> {
  return (await post<{ item: ClearanceSettlement }>("/staff/clearance-settlements/unmark-transferred", { id })).item;
}

/* 第 100 轮：举报（所有员工能看能处理；处理必须写备注） */
export async function fetchClearanceReports(query: { status?: string; page?: number; pageSize?: number }): Promise<ClearanceReportList> {
  const params = new URLSearchParams();
  params.set("status", query.status || "open");
  params.set("page", String(query.page ?? 1));
  params.set("pageSize", String(query.pageSize ?? 30));
  return get<ClearanceReportList>(`/staff/clearance-reports/list?${params.toString()}`);
}

export async function resolveClearanceReport(id: string, action: "dismiss" | "offline", note: string): Promise<ClearanceReport> {
  return (await post<{ item: ClearanceReport }>("/staff/clearance-reports/resolve", { id, action, note })).item;
}
