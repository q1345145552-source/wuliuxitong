import { createRequestDeadline, discardResponseBody } from "../../modules/shared/request-deadline";
import { clearanceUnitKey } from "./clearance-data";
import { bangkokDateTime } from "./clearance-orders-data";
import { bannerImageUrl as imageUrl } from "./home-banner-data";
import type { Language, MessageKey } from "./i18n";
import type { ChatImage } from "./messages/chat-image";
import { MobileApiError, requestMobileApi } from "./mobile-api";
import {
  estimateFreight, goodsAmountFen, isCartonCm, isSourcingWarehouse, isUnitsPerCarton, landedTotal,
  type SourcingWarehouseId, type TransportMode,
} from "../../../../../packages/shared-types/sourcing-freight";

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

/* Round 97: shipping estimate. The detail answer carries item.freight (null when the carton spec is incomplete);
   all arithmetic goes through packages/shared-types/sourcing-freight.ts, never a formula of our own. */
type FreightMode = { pricePerCbmFen: number; minCbm: number; daysMin: number | null; daysMax: number | null };
export type Freight = {
  cartonLengthCm: number; cartonWidthCm: number; cartonHeightCm: number; unitsPerCarton: number;
  warehouseId: SourcingWarehouseId; sea: FreightMode | null; land: FreightMode | null;
};
export type Detail = Product & Details & { freight: Freight | null };

function freightMode(raw: unknown): FreightMode | null {
  if (!raw || typeof raw !== "object") return null;
  const { pricePerCbmFen, minCbm, daysMin, daysMax } = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(pricePerCbmFen) || (pricePerCbmFen as number) <= 0) return null;
  if (typeof minCbm !== "number" || !Number.isFinite(minCbm) || minCbm < 0) return null;
  const days = Number.isInteger(daysMin) && Number.isInteger(daysMax) && (daysMin as number) >= 1 && (daysMin as number) <= (daysMax as number);
  return { pricePerCbmFen: pricePerCbmFen as number, minCbm,
    daysMin: days ? daysMin as number : null, daysMax: days ? daysMax as number : null };
}
/** Anything missing or malformed (including an older backend without the field) means "no estimate card". */
export function parseFreight(raw: unknown): Freight | null {
  if (!raw || typeof raw !== "object") return null;
  const f = raw as Record<string, unknown>;
  if (!isCartonCm(f.cartonLengthCm) || !isCartonCm(f.cartonWidthCm) || !isCartonCm(f.cartonHeightCm)
    || !isUnitsPerCarton(f.unitsPerCarton) || !isSourcingWarehouse(f.warehouseId)) return null;
  const sea = freightMode(f.sea), land = freightMode(f.land);
  if (!sea && !land) return null;
  return { cartonLengthCm: f.cartonLengthCm, cartonWidthCm: f.cartonWidthCm, cartonHeightCm: f.cartonHeightCm,
    unitsPerCarton: f.unitsPerCarton, warehouseId: f.warehouseId, sea, land };
}

export type FreightLine = {
  mode: TransportMode; freightFen: number; totalFen: number; perUnitFen: number;
  /** set when the volume is under the minimum charge, e.g. 0.5 */
  minCbm: number | null; days: string | null;
};
export type FreightQuote = { cartons: number; cbm: number; goodsFen: number; lines: FreightLine[] };
/** "empty" = no usable quantity (blank / 0); "tooLarge" = above the inquiry limit or the numbers no longer fit. */
export function freightQuote(freight: Freight, qtyText: string, unitPriceFen: number): FreightQuote | "empty" | "tooLarge" {
  if (!/^\d+$/.test(qtyText) || Number(qtyText) < 1) return "empty";
  const qty = Number(qtyText);
  if (qty > MAX_QTY) return "tooLarge"; // the bottom bar already says "no more than 2,147,483,647"
  try {
    const goodsFen = goodsAmountFen(qty, unitPriceFen);
    let volume: { cartons: number; cbm: number } | null = null;
    const lines: FreightLine[] = [];
    for (const mode of ["sea", "land"] as const) {
      const rate = freight[mode];
      if (!rate) continue;
      const estimate = estimateFreight({
        qty, unitsPerCarton: freight.unitsPerCarton, lengthCm: freight.cartonLengthCm, widthCm: freight.cartonWidthCm,
        heightCm: freight.cartonHeightCm, pricePerCbmFen: rate.pricePerCbmFen, minCbm: rate.minCbm,
      });
      if (!estimate) return "tooLarge";
      volume = { cartons: estimate.cartons, cbm: estimate.cbm };
      const { totalFen, perUnitFen } = landedTotal(qty, goodsFen, estimate.freightFen);
      lines.push({ mode, freightFen: estimate.freightFen, totalFen, perUnitFen,
        minCbm: estimate.billableCbm > estimate.cbm ? estimate.billableCbm : null,
        days: rate.daysMin === null || rate.daysMax === null ? null
          : rate.daysMin === rate.daysMax ? String(rate.daysMin) : `${rate.daysMin}–${rate.daysMax}` });
    }
    return volume ? { ...volume, goodsFen, lines } : "tooLarge";
  } catch {
    return "tooLarge";
  }
}
/** Cubic metres: up to 3 decimals, trailing zeros dropped (1.2, 0.085, 1,172.262). */
export const formatCbm = (cbm: number) => cbm.toLocaleString("en-US", { maximumFractionDigits: 3 });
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
  const request = createRequestDeadline(signal, 15_000);
  try {
    const response = await fetch(`/client/sourcing-${resource}/public${query}`, {
      credentials: "omit", cache: "no-store", redirect: "error", signal: request.signal,
    });
    if (!response.ok) {
      void discardResponseBody(response);
      throw new MobileApiError("response", response.status);
    }
    const body = await response.json();
    if (body?.code !== "OK") throw new MobileApiError("response");
    return body.data;
  } finally {
    request.dispose();
  }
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
    images: item.images.map(imageUrl).filter((url): url is string => !!url), freight: parseFreight((item as { freight?: unknown }).freight) };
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
