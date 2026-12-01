/**
 * 超管「运单管理」订单列表怎么拉（2026-12-01 复查 Codex / dsh 第 1 轮，从 admin/page.tsx 的 loadOrders 拆出来好真跑测试）。
 *
 * 背景：老板说电脑端也卡 → 推送连着时订单列表不再每 10 秒整份重下（线上 8 页 650KB），只跟着推送刷。复查指出两件事：
 *   ① 门闩原来是「只认最新一次」：开页那次 A 还在路上，推送补拉 B 后发、B 失败、A 成功 —— A 被 B 作废，列表停在旧的 / 空的。
 *      改成「成功才作废」（CLAUDE.md 第 45 条，modules/shared/request-gate.ts 用法三）。
 *   ② 失败了没人再拉：原来 10 秒轮询会自己好，现在推送连着时没有定时，没人改单就一直停在旧的、红字一直挂着。
 *      改成失败才重试：10 秒、20 秒、40 秒，以后最多 60 秒一次，拉成功就停。推送断着时 10 秒一次的兜底本来就在拉，这里不重复拉；
 *      网页在后台先不拉，过一会儿再看。
 *   ③ 「列表没刷上」那句话交给页面单独一行显示：失败时 onFail 写，补上了 onRecovered 清（第 4 轮：原来跟页面别的提示共用一行，
 *      会被不相干的操作清掉、被别的报错盖掉，或者重试已经取消了还挂着「稍后会自动重试」）。
 *
 * 不依赖 React：页面给几个回调（拉、写进页面、说失败、推送连着没、网页在不在眼前、定时器）。
 */
import { createQueryGate } from "../shared/request-gate";

/**
 * applied = 刷上了（这一次写进去了，或者比它后发的已经写进去、现在显示的不比它旧）；
 * stale = 这一次失败了、但比它后发的还在路上 —— 让后发的那次说了算，这次不报错、不排重试（调用方说「被较新的请求替代」）。
 */
export type OrderListOutcome = "applied" | "stale";

export interface OrderListLoaderHooks<T> {
  fetchList: () => Promise<T[]>;
  /** 拉到的写进页面（排序、清掉「拉失败」的标记都在这里） */
  apply: (list: T[]) => void;
  /** 拉失败了（这一次是最新的那次）：页面上标「拉失败」、写一句专门的话（带原因） */
  onFail: (error: unknown) => void;
  /**
   * 补上了：比排着重试的那次失败新的一次成功了（不管是自动重试、推送、手动刷新，还是删单 / 保存 / 导入以后的刷新）。
   * 页面在这里清掉「列表没刷上」那句话 —— 2026-12-02 复查 dsh 第 4 轮：原来只有自动重试刷上才清，别的入口刷上了会把重试取消、红字却没人清，
   * 一直说「稍后会自动重试」，其实已经不会再试了。
   */
  onRecovered?: () => void;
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
  /** 最近一次出发的号 */
  let latestSeq = 0;
  /** 排着重试的那次失败的号（0 = 没排）：只有不比它旧的成功才算「补上了」 */
  let failureSeq = 0;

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
      load().catch(() => { /* 又失败了：load 自己会再排一次；刷上了 load 自己会说「补上了」 */ });
    }, delay);
  };

  const load = async (): Promise<OrderListOutcome> => {
    const ticket = gate.begin(null);
    latestSeq = ticket.seq;
    let list: T[];
    try {
      list = await hooks.fetchList();
    } catch (error) {
      if (gate.superseded(ticket)) return "applied"; // 比它后发的已经成功显示了：列表是新的，这次的失败不用说
      // 比它后发的还在路上：让后发的那次说了算（成功就刷上了；失败它自己报、自己排重试），这次不报错、不排重试
      //（复查 dsh 第 2 轮：开页那次失败、断线重连补拉的那次还在路上，原来会写一条清不掉的「加载失败」）
      if (ticket.seq !== latestSeq) return "stale";
      hooks.onFail(error);
      failureSeq = ticket.seq;
      scheduleRetry();
      throw error;
    }
    if (!gate.accept(ticket, null)) return gate.covered(ticket, null) ? "applied" : "stale";
    hooks.apply(list);
    // 只有不比那次失败旧的成功才算补上了：更早发出的成功（比如删单前就在路上的那次）照样写进列表，
    // 但不能把删单后失败排的重试取消 —— 不然刚删的单又出现、也没人再拉（复查 dsh 第 2 轮）
    if (ticket.seq >= failureSeq) {
      const recovered = failureSeq > 0;
      failureSeq = 0;
      retryDelay = ORDER_RETRY_FIRST_MS;
      cancelRetry();
      if (recovered) hooks.onRecovered?.();
    }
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
