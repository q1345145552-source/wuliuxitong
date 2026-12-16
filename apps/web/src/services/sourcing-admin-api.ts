import { apiBaseUrl, apiRequest } from "./core-api";
import type { Permission, units } from "../modules/sourcing-admin/rules";
import type { ClearanceProductImage } from "./clearance-admin-api";
import type { ClearanceStatus } from "../modules/clearance-admin/rules";

export interface Factory {
  id: string;
  factoryName: string;
  city: string;
  foundedYear: number;
  contactName: string | null;
  phone: string | null;
  wechat: string | null;
  address: string | null;
  internalNote: string | null;
}
export type FactoryRow = Factory & { productCount: number };
export interface Product {
  id: string;
  nameTh: string;
  nameZh: string | null;
  categoryId: string;
  categoryName: string;
  factoryId: string;
  factoryName: string;
  unitPriceFen: number;
  priceStale: boolean;
  minOrderQty: number;
  unit: typeof units[number];
  specText: string | null;
  internalNote: string | null;
  status: ClearanceStatus;
  rejectComment: string | null;
  createdBy?: string;
  isMine: boolean;
  viewCount: number;
  mainImageUrl: string | null;
}
export type Detail = Product & { images: ClearanceProductImage[] };
export type List<T> = { items: T[]; total: number; page: number; pageSize: number };
type Category = { id: string; categoryName: string; sortOrder: number; productCount: number };
type Row = { userId: string; permissions: Record<Permission, boolean> };

const get = <T>(path: string) => apiRequest<T>(apiBaseUrl() + path);
const post = <T>(path: string, body: unknown) => apiRequest<T>(apiBaseUrl() + path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

export const permissions = async () => (await get<{ permissions: Permission[] }>("/staff/sourcing-permissions/mine")).permissions;
export const staffPermissions = async () => (await get<{ items: Row[] }>("/admin/sourcing-permissions/list")).items;
export const setPermission = async (userId: string, permission: Permission, enabled: boolean) =>
  (await post<{ item: Row }>("/admin/sourcing-permissions/set", { userId, permission, enabled })).item;

const category = (row: Category) => ({ ...row, name: row.categoryName });
export const categories = async () => (await get<{ items: Category[] }>("/staff/sourcing-categories/list")).items.map(category);
export const categoryApi = {
  list: categories,
  create: async (categoryName: string) => category((await post<{ item: Category }>("/admin/sourcing-categories/create", { categoryName })).item),
  rename: async (id: string, categoryName: string) => {
    const { item } = await post<{ item: Omit<Category, "productCount"> }>("/admin/sourcing-categories/rename", { id, categoryName });
    return { ...item, name: item.categoryName };
  },
  reorder: async (ids: string[]) => (await post<{ items: Category[] }>("/admin/sourcing-categories/reorder", { ids })).items.map(category),
  remove: (id: string) => post("/admin/sourcing-categories/delete", { id }),
};

export const factories = (q: string, page: number) =>
  get<List<FactoryRow>>(`/staff/sourcing-factories/list?q=${encodeURIComponent(q)}&page=${page}&pageSize=30`);
export const factory = async (id: string) => (await get<{ item: Factory }>(`/staff/sourcing-factories/detail?id=${encodeURIComponent(id)}`)).item;
export const saveFactory = async (fields: Omit<Factory, "id">, id?: string) =>
  (await post<{ item: Factory }>(id ? "/staff/sourcing-factories/update" : "/staff/sourcing-factories/create", { ...fields, id })).item;
export const deleteFactory = (id: string) => post("/staff/sourcing-factories/delete", { id });

export const products = (status: string, q: string, page: number) =>
  get<List<Product> & { counts: Record<ClearanceStatus, number> }>(`/staff/sourcing-products/list?status=${status}&q=${encodeURIComponent(q)}&page=${page}&pageSize=20`);
export const pending = (page: number, size = 20) => get<List<Product>>(`/staff/sourcing-review/pending?page=${page}&pageSize=${size}`);
export const product = async (id: string) => (await get<{ item: Detail }>(`/staff/sourcing-products/detail?id=${encodeURIComponent(id)}`)).item;
type Action = "create" | "update" | "images/upload" | "images/delete" | "images/reorder" | "submit" | "offline";
export const changeProduct = async (action: Action, body: unknown) =>
  (await post<{ item: Detail }>(`/staff/sourcing-products/${action}`, body)).item;
export const review = (id: string, comment?: string) =>
  post(comment === undefined ? "/staff/sourcing-review/approve" : "/staff/sourcing-review/reject", { id, comment });
