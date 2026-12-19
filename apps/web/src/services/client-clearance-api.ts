/**
 * 网站客户后台「我的尾货」用的接口（2026-12-18，第 101 轮）。
 * 后端：apps/api/src/modules/clearance/seller-routes.ts（文件头有完整清单）、routes.ts 的 /client/clearance-categories/list。
 * ⚠️ 接口网址都是 /client/clearance-<名词>/<动作>；页面在 /client/my-clearance，两边不重名（浏览器请求先到 Next，页面先匹配）。
 * ⚠️ 这些类型是手写的，TypeScript 不会去核对后端（CLAUDE.md #22）：后端 seller.ts 的 SellerProductView / settlements.ts 的 SellerSettlementView 改了，回来同步改这里。
 * 卖家这边后端本来就不给对外价、买家、账单号，这里的类型也一个都不留。
 * 失败时后端给的是中文原因，apiRequest 原样抛出来；页面按当前语言换（modules/clearance-admin/server-errors.ts）。
 */
import { apiBaseUrl, apiRequest } from "./core-api";

export type SellerStatus = "draft" | "pending" | "listed" | "rejected" | "offline" | "sold_out";

/** 改动里的整份内容（后端 revision-view.ts RevisionFields） */
export interface SellerRevisionFields {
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

export interface SellerRevision {
  id: string;
  /** pending 审核中 / approved 已通过 / rejected 被退回（rejectComment 是原因） */
  status: string;
  rejectComment: string | null;
  fields: SellerRevisionFields;
  images: Array<{ id: string; imageUrl: string | null }>;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
}

export interface SellerProduct {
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
  rejectComment: string | null;
  mainImageUrl: string | null;
  imageCount: number;
  soldQty: number;
  revision: SellerRevision | null;
  listedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SellerProductDetail extends SellerProduct {
  images: Array<{ id: string; imageUrl: string | null; sortOrder: number }>;
}

export interface SellerProductList {
  items: SellerProduct[];
  page: number;
  pageSize: number;
  total: number;
  counts: Record<SellerStatus, number>;
}

/** 新建 / 修改要发的栏目（库存只在新建时带，以后走 set-stock） */
export interface SellerProductFields {
  name?: string;
  categoryId?: string;
  unit?: string;
  minOrderQty?: number;
  stock?: number;
  specText?: string | null;
  sellerPriceSatang?: number | null;
  locationProvince?: string | null;
  pickupAddress?: string | null;
  pickupContactName?: string | null;
  pickupContactPhone?: string | null;
}

export interface SellerSettlement {
  id: string;
  createdAt: string;
  productId: string;
  productName: string;
  unit: string;
  qty: number;
  sellerPriceSatang: number;
  amountSatang: number;
  /** pending 待结算 / transferred 已结算 / voided 作废 */
  status: string;
  transferredAt: string | null;
}

export interface SellerSettlementTotals {
  pending: { count: number; amountSatang: number };
  transferred: { count: number; amountSatang: number };
  voided: { count: number; amountSatang: number };
}

export interface SellerSettlementList {
  items: SellerSettlement[];
  page: number;
  pageSize: number;
  total: number;
  totals: SellerSettlementTotals;
}

const jsonPost = { "Content-Type": "application/json" };
const post = <T>(path: string, body: unknown) =>
  apiRequest<T>(`${apiBaseUrl()}${path}`, { method: "POST", headers: jsonPost, body: JSON.stringify(body) });
const get = <T>(path: string) => apiRequest<T>(`${apiBaseUrl()}${path}`);
const item = async (p: Promise<{ item: SellerProductDetail }>) => (await p).item;

/* 分类（客户这边只有 id、名字） */
export async function fetchSellerCategories(): Promise<Array<{ id: string; name: string }>> {
  const data = await get<{ items: Array<{ id: string; name: string }> }>("/client/clearance-categories/list");
  return data.items ?? [];
}

/* 商品 */
export async function fetchMyProducts(query: { status?: SellerStatus | ""; page?: number; pageSize?: number }): Promise<SellerProductList> {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  params.set("page", String(query.page ?? 1));
  params.set("pageSize", String(query.pageSize ?? 20));
  return get<SellerProductList>(`/client/clearance-my-products/list?${params.toString()}`);
}

export function fetchMyProduct(id: string): Promise<SellerProductDetail> {
  return item(get(`/client/clearance-my-products/detail?id=${encodeURIComponent(id)}`));
}

export function createMyProduct(fields: SellerProductFields): Promise<SellerProductDetail> {
  return item(post("/client/clearance-my-products/create", fields));
}

export function updateMyProduct(id: string, fields: SellerProductFields): Promise<SellerProductDetail> {
  return item(post("/client/clearance-my-products/update", { id, ...fields }));
}

/** base64 不带 data: 前缀 */
export function uploadMyProductImage(productId: string, image: { mime: string; base64: string }): Promise<SellerProductDetail> {
  return item(post("/client/clearance-my-products/images/upload", { productId, image }));
}

export function deleteMyProductImage(productId: string, imageId: string): Promise<SellerProductDetail> {
  return item(post("/client/clearance-my-products/images/delete", { productId, imageId }));
}

export function reorderMyProductImages(productId: string, ids: string[]): Promise<SellerProductDetail> {
  return item(post("/client/clearance-my-products/images/reorder", { productId, ids }));
}

export function submitMyProduct(id: string): Promise<SellerProductDetail> {
  return item(post("/client/clearance-my-products/submit", { id }));
}

export function setMyProductStock(id: string, stock: number): Promise<SellerProductDetail> {
  return item(post("/client/clearance-my-products/set-stock", { id, stock }));
}

export function offlineMyProduct(id: string): Promise<SellerProductDetail> {
  return item(post("/client/clearance-my-products/offline", { id }));
}

/* 成交和结算 */
export async function fetchMySettlements(query: { status?: string; page?: number; pageSize?: number }): Promise<SellerSettlementList> {
  const params = new URLSearchParams();
  params.set("status", query.status || "all");
  params.set("page", String(query.page ?? 1));
  params.set("pageSize", String(query.pageSize ?? 30));
  return get<SellerSettlementList>(`/client/clearance-my-products/settlements?${params.toString()}`);
}
