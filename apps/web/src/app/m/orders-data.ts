import { requestMobileApi } from "./mobile-api";
import type { MessageKey } from "./i18n";
import { classifyStatusGroup, type ClientStatusGroup } from "../../../../../packages/shared-types/shipment-status";

export const ORDER_PAGE_SIZE = 20;
export type OrderFilter = "all" | ClientStatusGroup;
// Keep only customer-visible fields in the in-memory list cache.
// warehouseId (2026-12-01): the China warehouse the customer chose when booking; shown on the card and used as a filter.
export type MobileOrder = {
  id: string; trackingNo: string; itemName: string; packageCount: number | null;
  packageUnit: string | null; transportMode: string; currentStatus: string | null;
  statusGroup: ClientStatusGroup; updatedAt: string; warehouseId: string;
};
type ApiOrder = MobileOrder & { logisticsRecords?: { changedAt: string }[] };
type OrderPage = { items: ApiOrder[]; total: number; page: number; pageSize: number };

export async function fetchMobileOrders(page: number, filter: OrderFilter, query: string, signal: AbortSignal, pageSize = ORDER_PAGE_SIZE, warehouse = "") {
  const number = query.trim();
  const fetchPage = (field?: "trackingNo" | "domesticTrackingNo") => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (filter !== "all") params.set("statusGroup", filter);
    if (warehouse) params.set("warehouseId", warehouse);
    if (number && field) params.set(field, number);
    return requestMobileApi<OrderPage>(`/client/orders?${params}`, { signal });
  };
  // The API combines these fields with AND, so use separate exact searches for OR.
  // Domestic-number filtering also happens after pagination: scan to its total.
  const results = await Promise.all(number ? [fetchPage("trackingNo"), fetchPage("domesticTrackingNo")] : [fetchPage()]);
  const items = new Map<string, MobileOrder>();
  for (const result of results) for (const row of result.items) {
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
      warehouseId: row.warehouseId ?? "",
    });
  }
  return { items: [...items.values()], total: Math.max(...results.map(result => result.total)) };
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
  delivered: "delivered", exception: "statusException", returned: "statusReturned", cancelled: "statusCancelled",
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

export function mobileOrderDate(value: string, language: "th" | "en") {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  return new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    timeZone: "Asia/Bangkok", calendar: "gregory", day: "2-digit", month: "short", year: "numeric",
  }).format(new Date(value));
}
