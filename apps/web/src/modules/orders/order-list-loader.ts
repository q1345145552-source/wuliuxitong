/**
 * 超管「运单管理」订单列表怎么拉（2026-12-01 复查 Codex / dsh 第 1 轮，从 admin/page.tsx 的 loadOrders 拆出来好真跑测试）。
 *
 * 背景：老板说电脑端也卡 → 推送连着时订单列表不再每 10 秒整份重下（线上 8 页 650KB），只跟着推送刷。复查指出两件事：
 *   ① 门闩原来是「只认最新一次」：开页那次 A 还在路上，推送补拉 B 后发、B 失败、A 成功 —— A 被 B 作废，列表停在旧的 / 空的。
 *      改成「成功才作废」（CLAUDE.md 第 45 条，modules/shared/request-gate.ts 用法三）。
 *   ② 失败了没人再拉：原来 10 秒轮询会自己好，现在推送连着时没有定时，没人改单就一直停在旧的、红字一直挂着。
 *      改成失败才重试：10 秒、20 秒、40 秒，以后最多 60 秒一次，拉成功就停。推送断着时 10 秒一次的兜底本来就在拉，这里不重复拉；
 *      网页在后台先不拉，过一会儿再看。
 *
 * 不依赖 React：页面给几个回调（拉、写进页面、说失败、推送连着没、网页在不在眼前、定时器）。
 */
import { createQueryGate } from "../shared/request-gate";

/** applied = 刷上了（这一次写进去了，或者比它后发的已经写进去、现在显示的不比它旧）；stale = 没刷上也没失败（实际走不到，留给调用方的老分支） */
export type OrderListOutcome = "applied" | "stale";

export interface OrderListLoaderHooks<T> {
  fetchList: () => Promise<T[]>;
  /** 拉到的写进页面（排序、清掉「拉失败」的标记都在这里） */
  apply: (list: T[]) => void;
  /** 拉失败了：页面上标「拉失败」 */
  onFail: () => void;
  /** 自动重试刷上了：页面清掉「列表刷新失败」那类旧话 */
  onRetryApplied?: () => void;
  /** 实时推送现在连着没（连着时没有定时兜底，要靠这里重试） */
  isLive: () => boolean;
  /** 网页在后台（切走了 / 锁屏） */
  isHidden: () => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export const ORDER_RETRY_FIRST_MS = 10_000;
export const ORDER_RETRY_MAX_MS = 60_000;

export function createOrderListLoader<T>(hooks: OrderListLoaderHooks<T>) {
  const gate = createQueryGate<null>();
  const setTimer = hooks.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = hooks.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let retryDelay = ORDER_RETRY_FIRST_MS;
  let retryTimer: unknown = null;
  let stopped = false;

  const cancelRetry = () => {
    if (retryTimer !== null) clearTimer(retryTimer);
    retryTimer = null;
  };

  const scheduleRetry = () => {
    if (stopped || retryTimer !== null) return; // 页面关了 / 已经排上了就不重复排
    const delay = retryDelay;
    retryTimer = setTimer(() => {
      retryTimer = null;
      if (stopped) return;
      retryDelay = Math.min(delay * 2, ORDER_RETRY_MAX_MS);
      if (!hooks.isLive()) return; // 推送断着：页面 10 秒一次的兜底在拉
      if (hooks.isHidden()) { scheduleRetry(); return; }
      load().then((outcome) => { if (outcome === "applied") hooks.onRetryApplied?.(); }).catch(() => { /* 又失败了：load 自己会再排一次 */ });
    }, delay);
  };

  const load = async (): Promise<OrderListOutcome> => {
    const ticket = gate.begin(null);
    let list: T[];
    try {
      list = await hooks.fetchList();
    } catch (error) {
      if (gate.superseded(ticket)) return "applied"; // 比它后发的已经成功显示了：列表是新的，这次的失败不用说
      hooks.onFail();
      scheduleRetry();
      throw error;
    }
    if (!gate.accept(ticket, null)) return gate.covered(ticket, null) ? "applied" : "stale";
    hooks.apply(list);
    retryDelay = ORDER_RETRY_FIRST_MS;
    cancelRetry();
    return "applied";
  };

  return {
    load,
    /** 页面挂上时调（React 开发模式会挂两遍：先 stop 再 start，所以要能重新开） */
    start: () => { stopped = false; },
    /** 页面卸载时调：排着的重试取消，之后不再排 */
    stop: () => { stopped = true; cancelRetry(); },
  };
}
