import { MobileApiError, requestMobileApi } from "./mobile-api";
import { mobileStatusKey } from "./orders-data";
import type { MessageKey } from "./i18n";

type Event = { toStatus: string; changedAt: string };
type ApiEvent = Event & { trackingNo?: string };
// displayTrackingNo (2026-12-26): the number people see. A child that holds the whole shipment (no real split) shows its parent's number.
type Child = { trackingNo: string; displayTrackingNo?: string; currentStatus: string; packageCount: number | null; lastmile?: { status: string } | null };
type TrackResponse = {
  trackingNo: string; displayTrackingNo?: string; currentStatus: string; itemName: string | null;
  products?: { itemName: string; packageCount: number | null }[];
  packageUnit: string | null; receiverNameTh: string | null; receiverAddressTh: string | null;
  partialAhead?: string; timeline: ApiEvent[]; children?: Child[]; lastmile?: { status: string } | null;
};
type OrderSummary = { trackingNo: string; transportMode: string; packageCount: number | null; warehouseId?: string };
export type MobileTracking = Omit<TrackResponse, "lastmile" | "timeline"> & {
  timeline: Event[];
  // warehouseId (2026-12-01): the order's China warehouse (a child shipment shares its parent's order).
  parentTrackingNo: string | null; transportMode: string | null; packageCount: number | null; warehouseId: string | null;
  lastmile: { status: MessageKey; changedAt: string | null } | null;
};

export function trackingTime(value: string) {
  if (!Number.isFinite(Date.parse(value))) return "—";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", calendar: "gregory",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(value));
  const part = (name: string) => parts.find(p => p.type === name)?.value;
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}
export function trackingStatus(status: string): MessageKey { return mobileStatusKey(status, "pending"); }

/**
 * 回原单页：从这张原单的「子运单」点进来的就退回去（不在返回记录里多压一页原单），别的都换成原单页。
 * cameFromParent = 这一页进来时记下的来源（进页时读一次、马上清掉的那个；Codex 审查第 2 轮：
 * 全局那份不清会一直留着，下次从老链接、直接输网址进来也被当成「从原单点进来」，一退就退到不相干的页面）。
 * 「父运单」按钮和下面的自动换页共用这一条。
 */
export function backToParent(parentTrackingNo: string, cameFromParent: string | null): boolean {
  return cameFromParent !== null && cameFromParent === parentTrackingNo;
}

/**
 * 这一下点链接会不会在新标签页 / 新窗口打开（当前这一页不走）：不是左键、按住 Ctrl / Cmd / Shift / Alt、链接写了别的 target、或者是下载。
 * 跟手机外壳（mobile-shell.tsx）放行点击的条件、Next 的 Link 一样。点「子运单」时用它决定记不记来源（2026-12-26 审查第 3、4 轮）。
 * ⚠️ 不看 event.defaultPrevented：手机外壳在捕获阶段把普通点击也拦下（preventDefault）、自己跳，那正是要记的情况
 */
export function opensElsewhere(event: {
  button?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean;
  nativeEvent?: { which?: number } | null;
  currentTarget?: { getAttribute?: (name: string) => string | null; hasAttribute?: (name: string) => boolean } | null;
}): boolean {
  if ((event.button ?? 0) !== 0 || event.nativeEvent?.which === 2) return true;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return true;
  const target = event.currentTarget?.getAttribute?.("target");
  if (target && target !== "_self") return true;
  return event.currentTarget?.hasAttribute?.("download") === true;
}

/** 打开的是没分柜的子单（2026-12-26）：对外就是原单，换到原单页看合在一起的那份。要换就给去哪、退回去还是换页；不用换是 null */
export function wholeChildRedirect(
  data: { parentTrackingNo: string | null; displayTrackingNo?: string },
  cameFromParent: string | null,
): { to: string; back: boolean } | null {
  if (!data.parentTrackingNo || data.displayTrackingNo !== data.parentTrackingNo) return null;
  return { to: data.parentTrackingNo, back: backToParent(data.parentTrackingNo, cameFromParent) };
}

export async function fetchMobileTracking(trackingNo: string, signal: AbortSignal): Promise<MobileTracking> {
  const track = (number: string) => requestMobileApi<TrackResponse>(`/client/shipments/track?${new URLSearchParams({ trackingNo: number })}`, { signal });
  // Authorize this exact shipment before looking up supplementary order information.
  const raw = await track(trackingNo);
  if (raw.trackingNo !== trackingNo) throw new MobileApiError("response");
  const summary = await requestMobileApi<{ items: OrderSummary[] }>(`/client/orders?${new URLSearchParams({ trackingNo, page: "1", pageSize: "20" })}`, { signal });
  const order = summary.items[0];
  let parentTrackingNo: string | null = null;
  let packageCount = order?.packageCount ?? null;
  if (order && order.trackingNo !== trackingNo) {
    const parent = await track(order.trackingNo);
    const child = parent.children?.find(row => row.trackingNo === trackingNo);
    if (child) { parentTrackingNo = parent.trackingNo; packageCount = child.packageCount; }
    else packageCount = null;
  }
  // Explicit allowlist: never retain remarks, next stops, containers, operators, photos or contact details.
  const timeline = (raw.timeline ?? []).map(row => ({ toStatus: row.toStatus, changedAt: row.changedAt }))
    .sort((a, b) => Date.parse(a.changedAt) - Date.parse(b.changedAt));
  // 没分柜（2026-12-26）：一张子单、整票都在里面，后端给它的显示号就是原单号。原单页把它当自己：
  // 派送信息开在这张子单上，派送状态和时间取它的；不再列「子运单」。判断只认后端下发的 displayTrackingNo。
  const wholeChild = raw.children?.length === 1 && raw.children[0].displayTrackingNo === raw.trackingNo ? raw.children[0] : null;
  // 派送单从哪张来，状态和时间就都从哪张取（Codex 审查第 1 轮：原来父子两边的记录都认，会拼出「子单的状态 + 原单的时间」）。
  // 子单有派送单用子单的；没有就退回原单自己那张（8 月底以前有过开在空父单上的老单）
  const lastmileFromChild = !!wholeChild?.lastmile;
  const lastmile = lastmileFromChild ? wholeChild!.lastmile! : (raw.lastmile ?? null);
  const lastmileNo = lastmileFromChild ? wholeChild!.trackingNo : trackingNo;
  const deliveryStatus = ({ pending: "deliveryPending", dispatched: "statusOutForDelivery", delivering: "statusOutForDelivery",
    outfordelivery: "statusOutForDelivery", signed: "delivered", delivered: "delivered", cancelled: "statusCancelled" } as Record<string, MessageKey>)[lastmile?.status.toLowerCase() ?? ""] ?? "deliveryPending";
  const deliveryEvent = (raw.timeline ?? [])
    .filter(row => (row.trackingNo ? row.trackingNo === lastmileNo : lastmileNo === trackingNo) && trackingStatus(row.toStatus) === deliveryStatus)
    .sort((a, b) => Date.parse(a.changedAt) - Date.parse(b.changedAt)).at(-1);
  return {
    trackingNo: raw.trackingNo, displayTrackingNo: raw.displayTrackingNo || raw.trackingNo,
    currentStatus: raw.currentStatus, itemName: raw.itemName,
    products: (raw.products ?? []).map(row => ({ itemName: row.itemName, packageCount: row.packageCount })),
    packageUnit: raw.packageUnit, receiverNameTh: raw.receiverNameTh, receiverAddressTh: raw.receiverAddressTh,
    partialAhead: raw.partialAhead ? "partial" : undefined, timeline,
    children: wholeChild ? [] : (raw.children ?? []).map(row => ({ trackingNo: row.trackingNo, currentStatus: row.currentStatus, packageCount: row.packageCount })),
    parentTrackingNo, transportMode: order?.transportMode ?? null, packageCount, warehouseId: order?.warehouseId ?? null,
    lastmile: lastmile ? { status: deliveryStatus, changedAt: deliveryEvent?.changedAt ?? null } : null,
  };
}
