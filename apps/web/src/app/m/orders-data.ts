import { MobileApiError, requestMobileApi } from "./mobile-api";
import type { MessageKey } from "./i18n";
import { classifyStatusGroup, type ClientStatusGroup } from "../../../../../packages/shared-types/shipment-status";

export const ORDER_PAGE_SIZE = 20;
export type OrderFilter = "all" | ClientStatusGroup;
// Keep only customer-visible fields in the in-memory list cache.
// warehouseId (2026-12-01): the China warehouse the customer chose when booking; shown on the card and used as a filter.
// shipDate (2026-12-10): the date the goods reached the China warehouse (YYYY-MM-DD, the admin "到仓日期");
// the shipment list is sorted by it and shows it on each card.
export type MobileOrder = {
  id: string; trackingNo: string; itemName: string; packageCount: number | null;
  packageUnit: string | null; transportMode: string; currentStatus: string | null;
  statusGroup: ClientStatusGroup; updatedAt: string; warehouseId: string; shipDate: string;
};
type ApiOrder = Omit<MobileOrder, "shipDate"> & { shipDate?: string | null; logisticsRecords?: { changedAt: string }[] };
type OrderPage = { items: ApiOrder[]; total: number; page: number; pageSize: number; supportsFuzzySearch?: boolean; appliedSort?: string };

// sort "arrival" (2026-12-10, customers said the list "times are a mess"): the API orders by China-warehouse arrival date,
// newest first, then later-entered first — the same rule as the admin waybill list. The shipment list uses it.
// "created" keeps the API's entry order, which Recent orders on the home page relies on (it reads the last few).
export async function fetchMobileOrders(page: number, filter: OrderFilter, query: string, signal: AbortSignal, pageSize = ORDER_PAGE_SIZE, warehouse = "", sort: "arrival" | "created" = "created") {
  const number = query.trim();
  if (number && number.length < 4) return { items: [], total: 0 };
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (filter !== "all") params.set("statusGroup", filter);
  if (warehouse) params.set("warehouseId", warehouse);
  if (number) params.set("search", number);
  if (sort === "arrival") params.set("sort", "arrival");
  const result = await requestMobileApi<OrderPage>(`/client/orders?${params}`, { signal });
  // During staggered rollout an old API must not show an unfiltered list as search results.
  if (number && result.supportsFuzzySearch !== true) throw new MobileApiError("response");
  // Same for sorting: an API that does not answer appliedSort=arrival (an old one ignores sort and returns entry order)
  // must not feed this list — merging its pages with arrival-ordered pages from the new API would drop shipments —
  // so fail this page (the list keeps what it has and offers Retry) until the API is updated.
  if (sort === "arrival" && result.appliedSort !== "arrival") throw new MobileApiError("response");
  const items = new Map<string, MobileOrder>();
  for (const row of result.items) {
    if (!row.trackingNo) continue;
    // The API filters by warehouse; drop any other warehouse's row too, so an older API that ignores the
    // parameter can never show another warehouse's cargo under this filter. Empty pages keep loading (see the list page).
    if (warehouse && row.warehouseId !== warehouse) continue;
    const timestamps = [row.updatedAt, ...(row.logisticsRecords ?? []).map(log => log.changedAt)]
      .filter(value => Number.isFinite(Date.parse(value)));
    const updatedAt = timestamps.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? "";
    items.set(row.trackingNo, {
      id: row.id, trackingNo: row.trackingNo, itemName: row.itemName,
      packageCount: row.packageCount, packageUnit: row.packageUnit,
      transportMode: row.transportMode, currentStatus: row.currentStatus,
      statusGroup: row.statusGroup ?? classifyStatusGroup(row.currentStatus), updatedAt,
      warehouseId: row.warehouseId ?? "", shipDate: typeof row.shipDate === "string" ? row.shipDate.trim() : "",
    });
  }
  return { items: [...items.values()], total: result.total };
}

// Every Chinese status-table key, including historical container spellings, has a message.
export function mobileStatusKey(status: string | null, group: ClientStatusGroup): MessageKey {
  const key = status?.trim().toLowerCase().replaceAll("_", "") ?? "";
  return statusMessages[key] ?? group;
}

const statusMessages: Record<string, MessageKey> = {
  created: "statusCreated", pickedup: "statusPickedUp", inwarehousecn: "statusInWarehouseCN",
  pendinginbound: "statusPendingInbound", receivedcn: "statusReceivedCN", customspending: "statusCustomsPending",
  holdloading: "statusHoldLoading", loaded: "statusLoaded", customsinspectcn: "statusCustomsInspectCN",
  inspectclearedcn: "statusInspectClearedCN", delaydeparted: "statusDelayDeparted", etaupdated: "statusEtaUpdated",
  portclosed: "statusPortClosed", berthed: "statusBerthed", departed: "statusDeparted",
  customsinspectth: "statusCustomsInspectTH", inspectclearedth: "statusInspectClearedTH",
  deliverybooked: "statusDeliveryBooked", delayintransit: "statusDelayInTransit", arrivedport: "statusArrivedPort",
  intransit: "transit", atportcn: "statusAtPortCN", exportcleared: "statusExportCleared",
  invietnam: "statusInVietnam", laoscleared: "statusLaosCleared", borderdelay: "statusBorderDelay",
  customsinspect: "statusCustomsInspect", customsth: "statusCustomsTH", customscleared: "statusCustomsCleared",
  inwarehouseth: "arrived", warehouseth: "arrived", outfordelivery: "statusOutForDelivery",
  delivered: "delivered", exception: "statusException", returned: "statusReturned", origintransferpending: "statusOriginTransferPending", origintransferred: "statusOriginTransferred", cancelled: "statusCancelled",
  customs: "statusCustomsTH", loading: "statusLoading", sealed: "statusSealed", arrived: "statusArrivedPort",
  unloading: "statusUnloading", signed: "delivered",
};

export function mobileUnitKey(unit: string | null, count?: number | null): MessageKey {
  const plural = ({ "箱": "boxes", box: "boxes", boxes: "boxes", "件": "orderPieces", pcs: "orderPieces", piece: "orderPieces", pieces: "orderPieces",
    "包": "orderPackages", package: "orderPackages", packages: "orderPackages", "袋": "orderBags", bag: "orderBags", bags: "orderBags", "托": "orderPallets", pallet: "orderPallets", pallets: "orderPallets", "托盘": "orderPallets", "个": "orderPieces" } as Record<string, MessageKey>)[unit?.trim().toLowerCase() ?? ""] ?? "orderPackages";
  const singular: Partial<Record<MessageKey, MessageKey>> = {
    boxes: "orderBox", orderBags: "orderBag", orderPieces: "orderPiece",
    orderPackages: "orderPackage", orderPallets: "orderPallet",
  };
  return count === 1 ? singular[plural] ?? plural : plural;
}

// The arrival date a card can show as a date: its leading YYYY-MM-DD when that is a real calendar day — the same
// check as the web list's sort (modules/shipment/waybill-sort.ts arrivalDay: ISO parse, no rollover) — and the year is
// 1900 or later; else "". Display only: sorting still uses the API / web rules (a typo such as 0026-08-07 sorts as typed).
export function displayArrivalDay(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((value ?? "").trim());
  if (!m) return "";
  const text = `${m[1]}-${m[2]}-${m[3]}`;
  const at = new Date(`${text}T00:00:00.000Z`);
  const real = !Number.isNaN(at.getTime()) && at.getUTCFullYear() === Number(m[1])
    && at.getUTCMonth() + 1 === Number(m[2]) && at.getUTCDate() === Number(m[3]);
  return real && Number(m[1]) >= 1900 ? text : "";
}

// China-warehouse arrival date: a plain YYYY-MM-DD with no time, so no time-zone shift. Anything that is not a
// displayable day — a non-existent day (2026-02-31), a short form (2026-8-7), a year typo (0226-06-14, 0026-08-07) —
// is shown as typed, never rolled over to another day, so staff can spot and fix it; empty shows "—".
export function mobileArrivalDate(value: string, language: "th" | "en") {
  const day = displayArrivalDay(value);
  if (!day) return (value ?? "").trim() || "—";
  return new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    timeZone: "UTC", calendar: "gregory", day: "2-digit", month: "short", year: "numeric",
  }).format(new Date(`${day}T00:00:00.000Z`));
}
