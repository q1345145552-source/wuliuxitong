import { apiBaseUrl, apiRequest, authHeaders, fetchWithSession, parseApiResponse } from "./core-api";

/**
 * 预装柜清单（2026-12-20 老板：还没柜号时先做清单、再装柜）。后端 apps/api/src/modules/container-preloads/routes.ts。
 * A：同一票货，预装中的清单加起来不超过还剩的箱数；B：装柜管理直接装柜不拦，只提醒。
 */

export type PreloadStatus = "open" | "loaded" | "cancelled";
export const PRELOAD_STATUS_ZH: Record<string, string> = { open: "预装中", loaded: "已装柜", cancelled: "已取消" };

export interface PreloadHead {
  id: string;
  preloadNo: string;
  warehouseId: string;
  transportMode: string;
  status: string;
  note: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  containerId: string | null;
  containerNo: string | null;
  /** 谁建的、谁确认装柜 / 取消的：只有超级管理员拿得到（老板 2026-09-15），员工的回包里没有这两个字段 */
  createdByName?: string;
  closedByName?: string | null;
}
export interface PreloadListItem extends PreloadHead { bills: number; pieces: number }
export interface PreloadReservation { preloadNo: string; pieces: number }
export interface PreloadItem {
  id: string;
  shipmentId: string;
  trackingNo: string;
  /** 唛头 */
  clientId: string;
  itemNames: string;
  currentStatus: string;
  transportMode: string | null;
  /** 这张清单打算装几箱 */
  pieces: number;
  /** 父单现在还剩几箱 */
  remaining: number;
  /** 别的预装中清单一共占了几箱 */
  reservedOther: number;
  others: PreloadReservation[];
  /** 这张清单最多能放几箱 */
  maxPieces: number;
  weightKg: number | null;
  volumeM3: number | null;
  /** 现在装不上的原因（确认装柜会被挡） */
  problem: string | null;
  /** 跟别的清单加起来超了（单看这张够，先确认的先装） */
  warning: string | null;
}
export interface PreloadDetail extends PreloadHead {
  items: PreloadItem[];
  totals: { bills: number; pieces: number; weightKg: number | null; volumeM3: number | null };
  /** 清单上的报关资料存到第几版（0 = 还没做） */
  customsVersion: number;
  problems: string[];
}
export interface PreloadCandidate {
  shipmentId: string;
  trackingNo: string;
  clientId: string;
  itemNames: string;
  currentStatus: string;
  transportMode: string | null;
  remaining: number;
  reservedOther: number;
  others: PreloadReservation[];
  inThisPreload: number;
  maxPieces: number;
}
export interface PreloadPutResult { trackingNo: string; ok: boolean; pieces?: number; updated?: boolean; message?: string }
export interface PreloadConfirmResult {
  message: string;
  containerId: string;
  containerNo: string;
  bills: number;
  partial: number;
  customs: { carried: boolean; version?: number; fromVersion?: number; reset: string[] };
}

const base = () => `${apiBaseUrl()}/staff/container-preloads`;
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const q = (id: string) => `?id=${encodeURIComponent(id)}`;

export function fetchPreloads(status: string, search: string): Promise<{ total: number; items: PreloadListItem[] }> {
  const params = new URLSearchParams({ status, ...(search.trim() ? { q: search.trim() } : {}) });
  return apiRequest(`${base()}?${params}`, { method: "GET", cache: "no-store" });
}

export function createPreload(input: { warehouseId: string; transportMode: string; note: string }): Promise<{ message: string; preload: { id: string; preloadNo: string } }> {
  return apiRequest(base(), post(input));
}

export function fetchPreloadDetail(id: string): Promise<PreloadDetail> {
  return apiRequest(`${base()}/detail${q(id)}`, { method: "GET", cache: "no-store" });
}

export function fetchPreloadCandidates(id: string, search: string): Promise<{ truncated: boolean; limit: number; items: PreloadCandidate[] }> {
  return apiRequest(`${base()}/candidates${q(id)}${search.trim() ? `&q=${encodeURIComponent(search.trim())}` : ""}`, { method: "GET", cache: "no-store" });
}

/** 放运单（已经在清单里的再放一次 = 改箱数）；pieces 不填 = 这张清单最多能放的全部。每票各自成败，逐票带原因 */
export function putPreloadItems(id: string, items: Array<{ trackingNo: string; pieces?: number }>): Promise<{ results: PreloadPutResult[]; added: number; updated: number; failed: number }> {
  return apiRequest(`${base()}/items${q(id)}`, post({ items }));
}

export function removePreloadItem(id: string, itemId: string): Promise<{ message: string }> {
  return apiRequest(`${base()}/items/remove${q(id)}`, post({ itemId }));
}

export function savePreloadNote(id: string, note: string): Promise<{ message: string }> {
  return apiRequest(`${base()}/note${q(id)}`, post({ note }));
}

export function cancelPreload(id: string): Promise<{ message: string }> {
  return apiRequest(`${base()}/cancel${q(id)}`, post({}));
}

/**
 * 确认装柜：票多的时候要装一阵子，不走 30 秒就掐断的 apiRequest（掐断了后台照样会装完，员工却看到「超时」）。
 * 后台：等连接最多 3 秒、事务最多 35 秒、每次等锁最多 5 秒、每一句最多 10 秒、超时后回查最多 2.5 秒（最坏约 50.5 秒，线上 nginx 默认 60 秒断开前回话），这里等到 75 秒。
 * 真等不到就让员工刷新看清单状态，不让他再点一次。expectedItems = 屏幕上的清单（每行 id + 箱数），后台对不上就不装。
 */
export async function confirmPreload(id: string, input: { containerNo: string; carrierInfo?: string; expectedItems: Array<{ id: string; pieces: number }> }): Promise<PreloadConfirmResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 75_000);
  try {
    const response = await fetchWithSession(`${base()}/confirm${q(id)}`, {
      method: "POST",
      signal: controller.signal,
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (response.status >= 500) throw new Error("服务器繁忙，没装成；请刷新页面看这张清单是不是还在「预装中」再决定要不要重试");
    return await parseApiResponse<PreloadConfirmResult>(response);
  } catch (e) {
    if (typeof e === "object" && e !== null && "name" in e && e.name === "AbortError") {
      throw new Error("等了很久没有回音：可能已经装好了，请刷新页面看这张清单的状态，别直接再点一次");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
