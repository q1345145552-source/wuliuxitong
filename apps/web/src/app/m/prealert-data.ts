import type { MessageKey } from "./i18n";
import { chinaWarehouses } from "./china-warehouses";
import { MobileApiError, requestMobileApi } from "./mobile-api";
export type Address = { id: string; contactName: string; contactPhone: string; addressDetail: string; label?: string; isDefault: boolean };
export const warehouses = ["wh_yiwu_01", "wh_guangzhou_01", "wh_dongguan_01", "wh_shenzhen_01"] as const;
// New prealerts follow the address-page inventory; historical orders still use all four warehouses.
export const prealertWarehouses = chinaWarehouses.map(w => w.warehouseId);
export const isPrealertWarehouse = (value: string): boolean => prealertWarehouses.some(w => w === value);
export const warehouseKeys: Record<string, MessageKey> = { wh_yiwu_01: "warehouseYiwu", wh_guangzhou_01: "warehouseGuangzhou", wh_dongguan_01: "warehouseDongguan", wh_shenzhen_01: "warehouseShenzhen" };
export const cargoTypes = ["normal", "inspection", "sensitive", "special"] as const;
export type ProductDraft = { id: number; itemName: string; quantity: string; cargo: typeof cargoTypes[number]; domestic: string };
export type PrealertDraft = { warehouse: string; method: "" | "sea" | "land"; packageUnit: "box" | "bag"; receiver: Address | null; remark: string; products: ProductDraft[] };
export const emptyPrealert = (): PrealertDraft => ({ warehouse: "", method: "", packageUnit: "box", receiver: null, remark: "", products: [{ id: 1, itemName: "", quantity: "", cargo: "normal", domestic: "" }] });
export function normalizePrealertWarehouse(draft: PrealertDraft): PrealertDraft {
  return !draft.warehouse || isPrealertWarehouse(draft.warehouse) ? draft : { ...draft, warehouse: "" };
}
// Count Unicode code points consistently with the API; never split an emoji surrogate pair.
export const prealertRemarkLimit = 200;
export const limitPrealertRemark = (value: string): string => Array.from(value).slice(0, prealertRemarkLimit).join("");
export type DraftIssue = { key: MessageKey; row?: number };
export function prealertIssues(d: PrealertDraft): DraftIssue[] {
  const issues: DraftIssue[] = [];
  if (Array.from(d.remark.trim()).length > prealertRemarkLimit) issues.push({ key: "prealertRemarkTooLong" });
  if (!isPrealertWarehouse(d.warehouse)) issues.push({ key: "prealertWarehouseRequired" });
  if (d.method !== "sea" && d.method !== "land") issues.push({ key: "prealertMethodRequired" });
  if (!d.receiver?.id) issues.push({ key: "prealertAddressRequired" });
  if (!d.products.length) issues.push({ key: "prealertProductRequired" });
  d.products.forEach((p, i) => {
    if (!p.itemName.trim()) issues.push({ key: "prealertNameRequired", row: i + 1 });
    if (!/^\d+$/.test(p.quantity) || Number(p.quantity) < 1 || Number(p.quantity) > 2147483647) issues.push({ key: "prealertQuantityInvalid", row: i + 1 });
  });
  if (d.products.reduce((sum, p) => sum + Number(p.quantity), 0) > 2147483647) issues.push({ key: "prealertQuantityInvalid" });
  return issues;
}
export function prealertPayload(d: PrealertDraft, requestId: string) {
  if (!isPrealertWarehouse(d.warehouse)) throw new MobileApiError("response", 400);
  return { ...(d.remark.trim() ? { remark: d.remark.trim() } : {}), requestId, warehouseId: d.warehouse, transportMode: d.method, packageUnit: d.packageUnit,
    products: d.products.map(p => ({ itemName: p.itemName, packageCount: Number(p.quantity), cargoType: p.cargo, domesticTrackingNo: p.domestic })),
    receiverNameTh: d.receiver!.contactName, receiverPhoneTh: d.receiver!.contactPhone, receiverAddressTh: d.receiver!.addressDetail };
}
export function createPrealertRequestId(): string {
  // getRandomValues also works in an Android WebView on an HTTP LAN origin.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
}
export type PrealertResult = { prealertId: string; trackingNo: string; createdAt: string; alreadyCreated?: boolean };
export type PrealertAttempt = { draft: PrealertDraft; requestId: string; result?: PrealertResult };
export function submitPrealert(attempt: PrealertAttempt) {
  return requestMobileApi<PrealertResult>("/client/prealerts", { method: "POST", body: JSON.stringify(prealertPayload(attempt.draft, attempt.requestId)) });
}
export function prealertError(error: unknown): MessageKey {
  if (error instanceof MobileApiError) {
    if (error.kind === "connection") return "prealertNetwork";
    if (error.status === 403) return "prealertDisabled";
    if (error.status === 400 || error.status === 409 || error.status === 422) return "prealertInvalid";
  }
  return "prealertServer";
}
