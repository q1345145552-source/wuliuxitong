import { fetchMobileOrders, type MobileOrder } from "./orders-data";

export type RecentOrder = Pick<MobileOrder, "trackingNo" | "itemName" | "currentStatus" | "statusGroup" | "updatedAt">;

export async function fetchRecentOrders(signal: AbortSignal): Promise<RecentOrder[]> {
  const fetchPage = async (page: number, pageSize: number) => {
    signal.throwIfAborted();
    const result = await fetchMobileOrders(page, "all", "", signal, pageSize);
    signal.throwIfAborted();
    return result;
  };
  // Use the list's visibility rules and creation order. Probe one row for the total,
  // then read only the tail: at most three requests, regardless of customer size.
  const probe = await fetchPage(1, 1);
  if (probe.total === 0) return [];
  const lastPage = Math.ceil(probe.total / 3);
  const last = probe.total === 1 ? probe : await fetchPage(lastPage, 3);
  const previous = last.items.length < 3 && lastPage > 1 ? await fetchPage(lastPage - 1, 3) : null;
  return [...(previous?.items ?? []), ...last.items].slice(-3).reverse().map(row => ({
    trackingNo: row.trackingNo, itemName: row.itemName, currentStatus: row.currentStatus,
    statusGroup: row.statusGroup, updatedAt: row.updatedAt,
  }));
}
