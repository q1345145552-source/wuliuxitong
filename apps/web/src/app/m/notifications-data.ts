import { MobileApiError, requestMobileApi } from "./mobile-api";

export type MobileNotification = {
  id: string;
  trackingNo: string;
  parentTrackingNo: string | null;
  status: string;
  changedAt: string;
};
const statuses = new Set(["inWarehouseCN", "departed", "inVietnam", "customsCleared", "inWarehouseTH", "outForDelivery", "delivered"]);

export async function fetchMobileNotifications(signal: AbortSignal): Promise<MobileNotification[]> {
  const data = await requestMobileApi<{ items: MobileNotification[] }>("/client/notifications", { signal });
  if (!Array.isArray(data.items)) throw new MobileApiError("response");
  // Keep only the notification contract, even if a future response gains internal fields.
  return data.items.map(row => {
    if (typeof row.id !== "string" || typeof row.trackingNo !== "string" || !row.trackingNo ||
        !(row.parentTrackingNo === null || typeof row.parentTrackingNo === "string") ||
        !statuses.has(row.status) || !Number.isFinite(Date.parse(row.changedAt))) throw new MobileApiError("response");
    return { id: row.id, trackingNo: row.trackingNo, parentTrackingNo: row.parentTrackingNo,
      status: row.status, changedAt: row.changedAt };
  }).sort((a, b) => Date.parse(b.changedAt) - Date.parse(a.changedAt) || b.id.localeCompare(a.id));
}

export function notificationTrackingPath(row: MobileNotification): string {
  return `/m/orders/${encodeURIComponent(row.parentTrackingNo || row.trackingNo)}`;
}
