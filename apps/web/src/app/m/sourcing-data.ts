import { clearanceUnitKey } from "./clearance-data";
import { bangkokDateTime } from "./clearance-orders-data";
import { bannerImageUrl as imageUrl } from "./home-banner-data";
import type { Language, MessageKey } from "./i18n";
import type { ChatImage } from "./messages/chat-image";
import { MobileApiError, requestMobileApi } from "./mobile-api";

export const SOURCE_PAGE_SIZE = 20;
export const productPath = (id: string) => `/m/sourcing/products/${encodeURIComponent(id)}`;
export type Category = { id: string; categoryName: string };
type ApiProduct = { id: string; name: string; unit: string; unitPriceFen: number; minOrderQty: number };
type Product = Omit<ApiProduct, "name"> & { productName: string };
export type Card = Product & { mainImageUrl: string | null };
type Details = {
  images: string[]; categoryName: string; specText: string | null; priceUpdatedAt: string;
  factory: { city: string; foundedYear: number };
};

export type Detail = Product & Details;
export const yuan = (fen: number) => `¥${(fen / 100).toFixed(2)}`;
export function unitKey(unit: string, qty = 1): MessageKey {
  if (unit === "item") return qty === 1 ? "sourceItem" : "sourceItems";
  if (unit === "set") return qty === 1 ? "sourceSet" : "sourceSets";
  return unit === "meter" ? "sourceMeter" : clearanceUnitKey(unit, qty);
}
const zone = "Asia/Bangkok";
export function factoryAge(year: number, now = new Date()) {
  return Number(now.toLocaleDateString("en-US", { year: "numeric", timeZone: zone })) - year;
}
export function priceDate(value: string, language: Language) {
  return bangkokDateTime(value, language, false);
}
export const MAX_QTY = 2_147_483_647;
export function qtyProblem(raw: string, min: number): MessageKey | null {
  if (!/^\d+$/.test(raw) || Number(raw) < 1) return "clearanceQtyRequired";
  if (Number(raw) > MAX_QTY) return "sourceMax";
  return Number(raw) < min ? "clearanceQtyBelowMin" : null;
}
export const limitText = (text: string) => [...text].slice(0, 1000).join("");

export type Problem = { key: MessageKey; qty?: number };
export function failure(error: unknown): Problem {
  if (error instanceof MobileApiError) {
    if (error.kind === "connection") return { key: "clearanceErrorNetwork" };
    if (error.status === 404) return { key: "clearanceOffline" };
    if (error.status === 429) return { key: "sourceTooFast" };
    const reason = error.serverMessage?.trim() ?? "";
    const minimum = /^起订量是 (\d+)$/.exec(reason);
    if (minimum) return { key: "clearanceQtyBelowMin", qty: Number(minimum[1]) };
    if (reason === "这个产品你已有进行中的询价") return { key: "sourceDuplicate" };
    if (reason === "数量必须是正整数") return { key: "clearanceQtyRequired" };
    if (reason === "描述或留言最多 1000 字") return { key: "sourceTooLong" };
    if (reason === "请填写找货描述") return { key: "sourceDescription" };
    if (reason === "请上传 1 到 9 张图片") return { key: "sourceLimit" };
    if (reason.startsWith("图片太大") || error.status === 413) return { key: "sourceLarge" };
    if (/图片|JPG/.test(reason)) return { key: "chatImageInvalid" };
  }
  return { key: "sourceFailed" };
}

async function browse<T>(signedIn: boolean, resource: "products" | "categories", signal: AbortSignal, query = ""): Promise<T> {
  if (signedIn) return requestMobileApi<T>(`/client/sourcing-${resource}/list${query}`, { signal });
  const response = await fetch(`/client/sourcing-${resource}/public${query}`, {
    credentials: "omit", cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok) throw new MobileApiError("response", response.status);
  const body = await response.json();
  if (body?.code !== "OK") throw new MobileApiError("response");
  return body.data;
}

function product({ id, name, unit, unitPriceFen, minOrderQty }: ApiProduct): Product {
  if (!id || typeof name !== "string" || !Number.isSafeInteger(unitPriceFen) || !Number.isInteger(minOrderQty) || minOrderQty < 1 ||
      !["piece", "set", "box", "kg", "meter"].includes(unit)) throw new MobileApiError("response");
  return { id, productName: name, unit, unitPriceFen, minOrderQty };
}
export async function fetchCategories(signedIn: boolean, signal: AbortSignal) {
  const { items } = await browse<{ items: Category[] }>(signedIn, "categories", signal);
  return items.map(({ id, categoryName }) => ({ id, categoryName }));
}
export async function fetchPage(signedIn: boolean, categoryId: string, page: number, signal: AbortSignal) {
  const query = new URLSearchParams({ page: String(page), pageSize: String(SOURCE_PAGE_SIZE) });
  if (categoryId) query.set("categoryId", categoryId);
  const { items, total } = await browse<{ items: (ApiProduct & { mainImageUrl: string | null })[]; total: number }>(signedIn, "products", signal, "?" + query);
  if (!Number.isInteger(total) || total < 0) throw new MobileApiError("response");
  return { total, items: items.map(row => ({ ...product(row), mainImageUrl: imageUrl(row.mainImageUrl) })) };
}
export async function fetchProduct(id: string, signal: AbortSignal): Promise<Detail> {
  const { item } = await requestMobileApi<{ item: ApiProduct & Details }>(`/client/sourcing-products/detail?${new URLSearchParams({ id })}`, { signal });
  const { categoryName, specText, priceUpdatedAt, factory: { city, foundedYear } } = item;
  if (item.id !== id || !Number.isInteger(foundedYear) || !Number.isFinite(Date.parse(priceUpdatedAt))) throw new MobileApiError("response");
  return { ...product(item), categoryName, specText, priceUpdatedAt, factory: { city, foundedYear },
    images: item.images.map(imageUrl).filter((url): url is string => !!url) };
}
export function inquire(productId: string, qty: number, description: string) {
  return requestMobileApi<{ item: { id: string } }>("/client/sourcing-inquiries/create", {
    method: "POST", body: JSON.stringify({ productId, qty, description: description.trim() }),
  });
}
export function findProducts(images: ChatImage[], description: string, qty: string) {
  return requestMobileApi<{ item: { id: string } }>("/client/sourcing-inquiries/find", {
    method: "POST", body: JSON.stringify({ images: images.map(({ mime, base64 }) => ({ mime, base64 })),
      description: description.trim(), qty: qty ? Number(qty) : undefined }),
  });
}
