/**
 * 预装柜清单的规则（2026-12-20 老板：先做清单、再装柜；同一票货预装中的清单加起来不超过还剩的箱数 —— A；
 * 直接装柜不拦、只提醒 —— B）。这里只放不连库的判断，接口在 routes.ts。
 *
 * 「能不能放进预装清单」跟真正装柜同一套口径（loading-manifests 里 loadShipmentIntoContainer 那几道闸，顺序也一样）：
 * 只收父单；整柜的、待入库的、转出中的、已完结的不收；海陆运要跟清单对得上；父单得还有没装走的箱数。
 * 这里放进去只是「排上」，真正装柜时那几道闸会在锁里再判一遍。
 */
import { isOriginTransferStatus, TRANSFER_LOCKED_MESSAGE } from "../../../../../packages/shared-types/shipment-status";
import { loadingModeProblem } from "../../../../../packages/shared-types/loading-mode";
import { FCL_BLOCKED_MESSAGE } from "../core/fcl-scope";
import { LOADING_TERMINAL_ZH } from "../loading-manifests/loading-rules";

export const PRELOAD_STATUSES = ["open", "loaded", "cancelled"] as const;
export type PreloadStatus = (typeof PRELOAD_STATUSES)[number];
export const PRELOAD_STATUS_ZH: Record<PreloadStatus, string> = { open: "预装中", loaded: "已装柜", cancelled: "已取消" };

/** 清单号：YZ-YYYYMMDD-NNN，当天已有的最大号 + 1（用最大值不用数个数：删过 / 取消过的号不会被重新发出去，教训 13） */
export function nextPreloadNo(dateKey: string, existing: ReadonlyArray<string>): string {
  const prefix = `YZ-${dateKey}-`;
  let max = 0;
  for (const no of existing) {
    if (!no.startsWith(prefix)) continue;
    const n = Number.parseInt(no.slice(prefix.length), 10);
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
}

export type ShipmentFacts = {
  trackingNo: string;
  parentTrackingNo: string | null;
  currentStatus: string;
  /** 父单还没装走的箱数（装柜拆子单时从父单扣掉的就是它） */
  packageCount: number | null;
  /** 运单自己的运输方式，没有就用订单的 */
  transportMode: string | null;
  inFcl: boolean;
};

/** 这票货能不能排进这张清单（不看箱数够不够）；能就返回 null，不能就返回给员工看的原因 */
export function shipmentProblem(s: ShipmentFacts, preloadMode: string): string | null {
  if (s.parentTrackingNo) return "子运单不能放进预装清单，请用父运单号";
  if (s.inFcl) return FCL_BLOCKED_MESSAGE;
  if (isOriginTransferStatus(s.currentStatus)) return TRANSFER_LOCKED_MESSAGE;
  if (LOADING_TERMINAL_ZH[s.currentStatus]) return `这张单已经「${LOADING_TERMINAL_ZH[s.currentStatus]}」，已完结的运单不能再装柜`;
  if (s.currentStatus === "pendingInbound") return "这票货还是「待入库」（资料没补全），请先到「到货通知」里补全资料、转成正式运单";
  const mode = loadingModeProblem(preloadMode, s.transportMode);
  if (mode) return mode;
  if ((s.packageCount ?? 0) <= 0) return "这票货已经全部装柜了，没有可预装的箱数";
  return null;
}

/** 别的预装清单（预装中）各占了几箱 */
export type OtherReservation = { preloadNo: string; pieces: number };

export function reservedTotal(others: ReadonlyArray<OtherReservation>): number {
  return others.reduce((n, r) => n + r.pieces, 0);
}

/** 这张清单最多还能放几箱：父单还剩的，减去别的预装清单已经占的（A 规则） */
export function availablePieces(remaining: number | null, others: ReadonlyArray<OtherReservation>): number {
  return Math.max(0, (remaining ?? 0) - reservedTotal(others));
}

/**
 * 想放 want 箱行不行：不行就返回说明（写清还剩几箱、哪几张清单占了几箱）。
 * want 是 0 = 员工没填箱数、这张清单一箱都放不了（放运单时不填箱数就按最多能放的算），同样要说明。
 */
export function piecesProblem(want: number, remaining: number | null, others: ReadonlyArray<OtherReservation>): string | null {
  const left = remaining ?? 0;
  const can = availablePieces(remaining, others);
  if (want > 0 && want <= can) return null;
  const taken = others.length
    ? `，别的预装清单已经占了 ${reservedTotal(others)} 箱（${others.map((o) => `${o.preloadNo} ${o.pieces} 箱`).join("、")}）`
    : "";
  return can > 0
    ? `最多还能放 ${can} 箱：这票货还剩 ${left} 箱${taken}`
    : `这票货已经没有可预装的箱数了：还剩 ${left} 箱${taken}`;
}

/**
 * 清单里这一行现在还装不装得上（详情页标红、确认装柜前先核一遍，一次把全部问题列出来）。
 * 直接装柜不拦（B），所以父单剩的箱数可能变少：清单里这票放的箱数比现在还剩的多，就是装不上。
 */
export function itemProblem(s: ShipmentFacts, preloadMode: string, pieces: number): string | null {
  const basic = shipmentProblem(s, preloadMode);
  if (basic) return basic;
  const left = s.packageCount ?? 0;
  if (pieces > left) return `清单里放了 ${pieces} 箱，这票货现在只剩 ${left} 箱（可能被直接装柜装走了），请改箱数或移出`;
  return null;
}
