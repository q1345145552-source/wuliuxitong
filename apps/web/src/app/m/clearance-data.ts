import { createRequestDeadline, discardResponseBody } from "../../modules/shared/request-deadline";
import type { MessageKey } from "./i18n";
import { MobileApiError, requestMobileApi } from "./mobile-api";
import { thaiProvinceOf } from "../../../../../packages/shared-types/thai-provinces";

/**
 * App clearance section (round 75, 2026-12-15): product list, product detail and submitting an inquiry.
 * Pure rules and the requests; no React. scripts/test-mobile-clearance.ts runs these directly.
 *
 * Backend (apps/api/src/modules/clearance/client.ts, inquiry-routes.ts):
 *   GET  /client/clearance-products/public    no sign-in; each item only id, mainImageUrl, name, unitPriceSatang, unit
 *   GET  /client/clearance-categories/public  no sign-in; { id, name }
 *   GET  /client/clearance-products/list      client; adds minOrderQty, availableQty, categoryId, categoryName
 *   GET  /client/clearance-products/detail    client; ?id= → { item }  (404 when offline, deleted or another company's)
 *   GET  /client/clearance-categories/list    client
 *   POST /client/clearance-inquiries/create   client; { productId, qty }
 *   POST /client/clearance-reports/create     client; { productId, reason, note? }   (round 102: "Report this item")
 * Product text is Thai only and is never translated.
 */

/** The only /m page a signed-out visitor may open besides the privacy policy (the product list, nothing deeper). */
export const CLEARANCE_PATH = "/m/clearance";
export const CLEARANCE_INQUIRIES_PATH = "/m/clearance/inquiries";
export const CLEARANCE_BILLS_PATH = "/m/clearance/bills";
export const clearanceProductPath = (id: string) => `/m/clearance/products/${encodeURIComponent(id)}`;
export const CLEARANCE_PAGE_SIZE = 20;

export type ClearanceUnit = "piece" | "box" | "kg";
export type ClearanceCategory = { id: string; name: string };
/** A signed-out visitor gets only these five fields from the server. */
export type PublicClearanceItem = { id: string; mainImageUrl: string | null; name: string; unitPriceSatang: number; unit: string };
export type ClientClearanceItem = PublicClearanceItem & { minOrderQty: number; availableQty: number; categoryId: string; categoryName: string };
export type ClearanceItem = PublicClearanceItem & Partial<Pick<ClientClearanceItem, "minOrderQty" | "availableQty">>;
export type ClearanceDetail = {
  id: string; images: string[]; name: string; unitPriceSatang: number; unit: string; minOrderQty: number; availableQty: number;
  specText: string | null; warehouse: string; categoryId: string; categoryName: string;
  /** Round 102: products uploaded by customers are in Thailand: the province key (packages/shared-types/thai-provinces.ts). null = posted by staff. */
  locationProvince: string | null;
};
export type ClearancePage = { items: ClearanceItem[]; page: number; pageSize: number; total: number };

const unitKeys: Record<ClearanceUnit, readonly [MessageKey, MessageKey]> = {
  piece: ["clearanceUnitPiece", "clearanceUnitPieces"], box: ["clearanceUnitBox", "clearanceUnitBoxes"], kg: ["clearanceUnitKg", "clearanceUnitKg"],
};
/**
 * Unit word: after a price ("฿35 / piece") pass no quantity; with a quantity, English uses the plural unless it is 1
 * (Thai has one form). Unknown units (never expected) fall back to "piece" wording rather than showing a raw key.
 */
export function clearanceUnitKey(unit: string, qty?: number): MessageKey {
  const [one, many] = Object.prototype.hasOwnProperty.call(unitKeys, unit) ? unitKeys[unit as ClearanceUnit] : unitKeys.piece;
  return qty === undefined || qty === 1 ? one : many;
}
/** The App's existing warehouse words (the same ones the shipment pages use). */
const warehouseKeys: Record<string, MessageKey> = { yiwu: "warehouseYiwu", guangzhou: "warehouseGuangzhou" };
export const clearanceWarehouseKey = (warehouse: string): MessageKey | null =>
  Object.prototype.hasOwnProperty.call(warehouseKeys, warehouse) ? warehouseKeys[warehouse] : null;

/**
 * Round 102: where a customer-uploaded product is. Thai "จ.ชลบุรี" (Bangkok is not a จังหวัด: "กรุงเทพมหานคร" without จ.),
 * English "Chonburi, Thailand". Unknown or empty key → null (the page then shows the old warehouse row).
 */
export function clearanceProvinceText(key: string | null | undefined, language: "th" | "en"): string | null {
  const province = thaiProvinceOf(key);
  if (!province) return null;
  if (language === "en") return `${province.en}, Thailand`;
  return province.key === "bangkok" ? province.th : `จ.${province.th}`;
}

/** Prices are stored in satang (1 baht = 100 satang): ฿35, ฿1,250, ฿12.50 */
export function formatBaht(satang: number): string {
  if (!Number.isFinite(satang)) return "฿—";
  const whole = Math.round(satang) % 100 === 0;
  return `฿${(Math.round(satang) / 100).toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}
export const formatQty = (qty: number) => qty.toLocaleString("en-US");

/** Replace {name} placeholders in a message. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (all, key: string) => key in values ? String(values[key]) : all);
}

/* ─────────── Quantity rules (same as the backend's checkInquiryQty) ─────────── */

export type QtyIssue = { key: MessageKey; qty?: number } | null;

/** Default quantity: the minimum order, or everything left when less than the minimum remains. */
export function defaultClearanceQty(minOrderQty: number, availableQty: number): number {
  return availableQty > 0 && availableQty < minOrderQty ? availableQty : minOrderQty;
}
/** Less than the minimum left: the quantity is locked to everything that is left. */
export const clearanceQtyLocked = (minOrderQty: number, availableQty: number) => availableQty > 0 && availableQty < minOrderQty;

/** Why this quantity cannot be submitted (null = fine). Raw is the text in the box (digits only). */
export function clearanceQtyIssue(raw: string, minOrderQty: number, availableQty: number): QtyIssue {
  if (availableQty <= 0) return { key: "clearanceSoldOut" };
  if (!/^\d{1,9}$/.test(raw) || Number(raw) <= 0) return { key: "clearanceQtyRequired" };
  const qty = Number(raw);
  if (availableQty < minOrderQty) return qty === availableQty ? null : { key: "clearanceQtyTakeAll", qty: availableQty };
  if (qty < minOrderQty) return { key: "clearanceQtyBelowMin", qty: minOrderQty };
  if (qty > availableQty) return { key: "clearanceQtyOverAvailable", qty: availableQty };
  return null;
}

/** Step buttons: one at a time, kept inside [minimum, available]. */
export function stepClearanceQty(raw: string, delta: 1 | -1, minOrderQty: number, availableQty: number): string {
  const current = /^\d{1,9}$/.test(raw) ? Number(raw) : defaultClearanceQty(minOrderQty, availableQty);
  return String(Math.min(Math.max(current + delta, Math.min(minOrderQty, availableQty), 1), Math.max(availableQty, 1)));
}

/* ─────────── Server replies when submitting an inquiry ─────────── */

/**
 * The backend explains a refused inquiry in Chinese (inquiries.ts INQUIRY_MSG and the three quantity messages).
 * /m never shows backend text (round 06 rule), so each known reason is shown in the customer's language with the
 * backend's own number; anything else falls back to a general sentence. scripts/test-mobile-clearance.ts checks
 * every sentence here still exists in the backend source.
 */
export const CLEARANCE_SERVER_REASONS: ReadonlyArray<readonly [RegExp, MessageKey]> = [
  [/^这件商品你已有进行中的询单$/, "clearanceErrorDuplicate"],
  [/^这件商品已经没有可选数量了$/, "clearanceSoldOut"],
  [/^数量必须是正整数$/, "clearanceQtyRequired"],
  [/^数量不能少于起批量 (\d+)$/, "clearanceQtyBelowMin"],
  [/^数量不能超过可选数量 (\d+)$/, "clearanceQtyOverAvailable"],
  [/^剩下的不够起批量，只能一次买走剩下的全部 (\d+)$/, "clearanceQtyTakeAll"],
  [/^提交得太快了/, "clearanceErrorTooFast"],
];

export type SubmitFailure = { kind: "offline" } | { kind: "reason"; key: MessageKey; qty?: number };

export function clearanceSubmitFailure(error: unknown): SubmitFailure {
  if (!(error instanceof MobileApiError)) return { kind: "reason", key: "clearanceErrorServer" };
  if (error.kind === "connection") return { kind: "reason", key: "clearanceErrorNetwork" };
  if (error.status === 404) return { kind: "offline" };
  const message = error.serverMessage?.trim() ?? "";
  for (const [pattern, key] of CLEARANCE_SERVER_REASONS) {
    const match = pattern.exec(message);
    if (match) return { kind: "reason", key, ...(match[1] ? { qty: Number(match[1]) } : {}) };
  }
  if (error.status === 429) return { kind: "reason", key: "clearanceErrorTooFast" };
  return { kind: "reason", key: "clearanceErrorServer" };
}

/* ─────────── Requests ─────────── */

const IMAGE_URL_RE = /^\/images\/[A-Za-z0-9_.-]+$/;
const imageUrl = (value: unknown): string | null => typeof value === "string" && IMAGE_URL_RE.test(value) && !value.includes("..") ? value : null;
const text = (value: unknown): string => typeof value === "string" ? value : "";
const count = (value: unknown): number => typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

function parseItem(raw: unknown, signedIn: boolean): ClearanceItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id) return null;
  const base: ClearanceItem = { id: r.id, mainImageUrl: imageUrl(r.mainImageUrl), name: text(r.name), unitPriceSatang: count(r.unitPriceSatang), unit: text(r.unit) };
  return signedIn ? { ...base, minOrderQty: count(r.minOrderQty), availableQty: count(r.availableQty) } : base;
}

export function parseClearancePage(data: unknown, signedIn: boolean): ClearancePage {
  const d = (data ?? {}) as Record<string, unknown>;
  if (!Array.isArray(d.items)) throw new MobileApiError("response");
  return {
    items: d.items.map(item => parseItem(item, signedIn)).filter((item): item is ClearanceItem => !!item),
    page: count(d.page), pageSize: count(d.pageSize), total: count(d.total),
  };
}

export function parseClearanceCategories(data: unknown): ClearanceCategory[] {
  const items = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) throw new MobileApiError("response");
  return items.filter((c): c is ClearanceCategory => !!c && typeof c.id === "string" && typeof c.name === "string").map(c => ({ id: c.id, name: c.name }));
}

export function parseClearanceDetail(data: unknown): ClearanceDetail {
  const r = (data ?? {}) as Record<string, unknown>;
  if (typeof r.id !== "string" || !Array.isArray(r.images)) throw new MobileApiError("response");
  return {
    id: r.id, images: r.images.map(imageUrl).filter((u): u is string => !!u), name: text(r.name), unitPriceSatang: count(r.unitPriceSatang),
    unit: text(r.unit), minOrderQty: Math.max(1, count(r.minOrderQty)), availableQty: count(r.availableQty),
    specText: typeof r.specText === "string" && r.specText.trim() ? r.specText : null, warehouse: text(r.warehouse),
    categoryId: text(r.categoryId), categoryName: text(r.categoryName),
    locationProvince: typeof r.locationProvince === "string" && thaiProvinceOf(r.locationProvince) ? r.locationProvince : null,
  };
}

/** The two public requests: no token is ever attached, only these two addresses. */
async function requestPublic(path: "/client/clearance-products/public" | "/client/clearance-categories/public", query: string, signal: AbortSignal): Promise<unknown> {
  const request = createRequestDeadline(signal, 15_000);
  try {
    let response: Response;
    try {
      response = await fetch(`${path}${query}`, { cache: "no-store", redirect: "error", signal: request.signal });
    } catch {
      throw new MobileApiError("connection");
    }
    if (!response.ok) {
      void discardResponseBody(response);
      throw new MobileApiError("response", response.status);
    }
    try {
      const body = await response.json();
      if (body?.code !== "OK" || !("data" in body)) throw new Error();
      return body.data;
    } catch {
      throw new MobileApiError("response");
    }
  } finally {
    request.dispose();
  }
}

const listQuery = (categoryId: string, page: number) => `?${new URLSearchParams({ ...(categoryId ? { categoryId } : {}), page: String(page), pageSize: String(CLEARANCE_PAGE_SIZE) })}`;

export async function fetchClearancePage(signedIn: boolean, categoryId: string, page: number, signal: AbortSignal): Promise<ClearancePage> {
  const query = listQuery(categoryId, page);
  const data = signedIn ? await requestMobileApi<unknown>(`/client/clearance-products/list${query}`, { signal })
    : await requestPublic("/client/clearance-products/public", query, signal);
  return parseClearancePage(data, signedIn);
}

export async function fetchClearanceCategories(signedIn: boolean, signal: AbortSignal): Promise<ClearanceCategory[]> {
  return parseClearanceCategories(signedIn ? await requestMobileApi<unknown>("/client/clearance-categories/list", { signal })
    : await requestPublic("/client/clearance-categories/public", "", signal));
}

export async function fetchClearanceDetail(id: string, signal?: AbortSignal): Promise<ClearanceDetail> {
  const data = await requestMobileApi<{ item?: unknown }>(`/client/clearance-products/detail?${new URLSearchParams({ id })}`, { signal });
  return parseClearanceDetail(data?.item);
}

/** Returns the new inquiry's id (round 76: "Open inquiry chat" goes straight to its conversation); null if the answer has none. */
export async function submitClearanceInquiry(productId: string, qty: number): Promise<string | null> {
  const data = await requestMobileApi<{ item?: { id?: unknown } }>("/client/clearance-inquiries/create", { method: "POST", body: JSON.stringify({ productId, qty }) });
  return typeof data?.item?.id === "string" && data.item.id ? data.item.id : null;
}

/* ─────────── Round 102: "Report this item" ─────────── */

/** The backend's fixed reasons (apps/api/src/modules/clearance/common.ts REPORT_REASONS), in the order the sheet lists them. */
export const CLEARANCE_REPORT_REASONS = ["prohibited", "counterfeit", "misleading", "offensive", "other"] as const;
export type ClearanceReportReason = (typeof CLEARANCE_REPORT_REASONS)[number];
export const clearanceReportReasonKey = (reason: ClearanceReportReason): MessageKey => ({
  prohibited: "clearanceReportReasonProhibited", counterfeit: "clearanceReportReasonCounterfeit", misleading: "clearanceReportReasonMisleading",
  offensive: "clearanceReportReasonOffensive", other: "clearanceReportReasonOther",
} as const)[reason];
/** Same limit and counting as the backend (REPORT_NOTE_MAX; Windows line ends folded, trimmed, counted in characters). */
export const CLEARANCE_REPORT_NOTE_MAX = 500;
export const clearanceReportNoteLength = (note: string) => [...note.replace(/\r\n/g, "\n").trim()].length;

/** Why the report cannot be sent yet (null = fine). */
export function clearanceReportIssue(reason: ClearanceReportReason | null, note: string): MessageKey | null {
  if (!reason) return "clearanceReportChooseReason";
  if (clearanceReportNoteLength(note) > CLEARANCE_REPORT_NOTE_MAX) return "clearanceReportNoteTooLong";
  return null;
}

/**
 * The backend's Chinese reasons for a refused report (reports.ts REPORT_MSG), shown in the customer's language.
 * scripts/test-mobile-clearance.ts checks every sentence here still exists in the backend source.
 */
export const CLEARANCE_REPORT_SERVER_REASONS: ReadonlyArray<readonly [RegExp, MessageKey]> = [
  [/^你已经举报过这件商品/, "clearanceReportDuplicate"],
  [/^说明最多 \d+ 个字$/, "clearanceReportNoteTooLong"],
  [/^请选择举报原因$/, "clearanceReportChooseReason"],
  [/^举报得太快了/, "clearanceErrorTooFast"],
];

export function clearanceReportFailure(error: unknown): MessageKey {
  if (!(error instanceof MobileApiError)) return "clearanceReportFailed";
  if (error.kind === "connection") return "clearanceErrorNetwork";
  if (error.status === 404) return "clearanceOffline";
  const message = error.serverMessage?.trim() ?? "";
  for (const [pattern, key] of CLEARANCE_REPORT_SERVER_REASONS) if (pattern.test(message)) return key;
  if (error.status === 429) return "clearanceErrorTooFast";
  return "clearanceReportFailed";
}

/** Sends the report: only the product, the reason and the note (empty note left out). */
export async function reportClearanceProduct(productId: string, reason: ClearanceReportReason, note: string): Promise<void> {
  const trimmed = note.replace(/\r\n/g, "\n").trim();
  await requestMobileApi<unknown>("/client/clearance-reports/create", { method: "POST", body: JSON.stringify({ productId, reason, ...(trimmed ? { note: trimmed } : {}) }) });
}
