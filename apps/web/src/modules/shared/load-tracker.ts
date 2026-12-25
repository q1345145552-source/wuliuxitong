/**
 * 一份列表的「在途记账」（2026-12-25「搜运单先显示查询中」，Codex 审查第 1～5 轮）：
 * 还有哪些请求在路上、要不要显示「在拉」、报错现在说不说、手上的是不是可能旧了。
 *
 * 跟 createQueryGate（request-gate.ts 用法三，成功才作废）配着用：
 * - 门闩管「这一份能不能用上」（accept / superseded）；
 * - 这里管「在拉 / 报错 / 可能是旧的」。
 *
 * 规矩：
 * 1. 所有在路上的请求（员工点出来的、推送来的悄悄重拉）都记着；只有员工点出来的才开「在拉」。
 * 2. 用上了一份（门闩 accept 过，完整的或没拿全的都算）：比它早发、还在路上的回来门闩也不认了，划掉（不再撑着「在拉」）；
 *    压着没说的报错，比它早发的那次的作废（比它晚发的那次失败了，它救不了，接着压着）。
 * 3. 要说的失败（员工点的；或者页面要求悄悄的也说）：还有别的在路上（悄悄的也算，它可能救回来）就先压着，
 *    这时「在拉」不收（员工那次还在等结果，不能先拿手上的旧列表下结论）；最后一个也没成再说，只说一次（多次失败说最晚发的那次）。
 * 4. 悄悄重拉失败：不说（10-05 定的「失败不弹提示、不把已有的列表换成报错」），只记「手上可能是旧的」，
 *    并记下它的号：比它早发的成功回来（不一定带着推送以后的变化）不清这个标记，比它晚发的成功才清。
 *    有的页面悄悄重拉失败也要说（整柜派送单）：调 failed 时 loud 传 true，照第 3 条走。
 */
export type LoadTracker = {
  /** 出发：记下这一号；loud = 员工点出来的（要显示「在拉」） */
  start(seq: number, loud: boolean): void;
  /** 这一号的结果用上了。fresh：它比最近一次悄悄失败的那号晚发，「可能是旧的」可以清；idle：可以收「在拉」 */
  applied(seq: number): { fresh: boolean; idle: boolean };
  /** 这一号失败了（门闩说它没被更新的作废，才调）。report：现在要说的报错；stale：手上可能是旧的了 */
  failed(seq: number, loud: boolean, message: string): { report: string | null; stale: boolean };
  /** 回来了（finally 里调，成功失败都调）。idle：可以收「在拉」；report：先前压着、现在该说的那句（最后一个回来也没成） */
  end(seq: number): { idle: boolean; report: string | null };
};

export function createLoadTracker(): LoadTracker {
  /** 在路上、回来还可能用上的（悄悄的也算） */
  const inFlight = new Set<number>();
  /** 其中员工点出来的（开着「在拉」的） */
  const loud = new Set<number>();
  /** 要说的失败、当时还有别的在路上，先压着的那句（记着是哪一号的） */
  let held: { seq: number; message: string } | null = null;
  /** 最近一次悄悄重拉失败的那号（0 = 没有）：比它早发的成功不算「最新」 */
  let staleAfter = 0;
  /** 收不收「在拉」：员工点的都回来了，而且没有「压着一句、还在等别的救」 */
  const idle = () => loud.size === 0 && !(held !== null && inFlight.size > 0);
  return {
    start(seq, isLoud) {
      inFlight.add(seq);
      if (isLoud) loud.add(seq);
    },
    applied(seq) {
      for (const s of [...inFlight]) {
        if (s < seq) { inFlight.delete(s); loud.delete(s); }
      }
      if (held && held.seq < seq) held = null;
      const fresh = seq > staleAfter;
      if (fresh) staleAfter = 0;
      return { fresh, idle: idle() };
    },
    failed(seq, isLoud, message) {
      if (!isLoud) {
        staleAfter = Math.max(staleAfter, seq);
        return { report: null, stale: true };
      }
      if ([...inFlight].some((s) => s !== seq)) {
        if (!held || seq > held.seq) held = { seq, message };
        return { report: null, stale: false };
      }
      const report = held && held.seq > seq ? held.message : message;
      held = null;
      return { report, stale: false };
    },
    end(seq) {
      inFlight.delete(seq);
      loud.delete(seq);
      let report: string | null = null;
      if (inFlight.size === 0 && held) { report = held.message; held = null; }
      return { idle: idle(), report };
    },
  };
}
