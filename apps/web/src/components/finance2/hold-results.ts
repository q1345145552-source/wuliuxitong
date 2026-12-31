/**
 * 扣货名单面板「重新核对」的结果怎么显示（2026-12-30 没分柜不显示 -1 第二批，Codex / dsh 审查第 1～3 轮）。纯函数，单独放好测。
 *
 * 同一票可能先后核对好几次：点「刚才被拦的」那一行（按子单真号问）、又在输入框手输页面上看到的原单号 —— 后台都是按「唛头 + 母单」问财务，
 * 结论是同一件事。原来按输的号各记各的，同一票会同时写着「不能放」和「可以放」。现在同一唛头、同一母单只显示最新那一次。
 * ⚠️ 只认母单不够：挂错订单的脏子单记着别的客户的母单号，只按母单并会把乙的「可以放」显示给甲（第 2 轮）。
 *    两边唛头、母单都知道的，就只按「唛头 + 母单」认（号一样、唛头不一样也不并，第 3 轮）；有一边不知道的（老后端、核对出错）按输的号认。
 * ⚠️ 名单是准的：某一票又出现在「刚才被拦的」里（财务又扣了），它之前那句「可以放」就作废、删掉 —— 不是先藏着、
 *    等它掉出名单又冒出来（名单只列两小时内、最多 200 条，掉出去不等于放了，第 3 轮）。「不能放」不删。
 *    作废用的认法比「认同一票」宽（Codex 第 4 轮）：号一样（真号或页面上写的号，第 5 轮两家补上后者）、唛头变了（号给了别人）的旧「可以放」也作废；
 *    结果里没有唛头母单的（老后台），输的是原单号也算。核对的先后按发请求那一刻算，晚到的旧回话也要拿最新的名单再筛一遍（面板里）。
 * 核对请求、日志、结果的钥匙照旧是真号。
 */
/** shown：核对那一刻这一票写成哪个号（作废时跟名单那一行的号、显示号比 —— 同一个显示号后来换了一张真号、换了唛头又被扣，Codex 第 6 轮第 1 条） */
export type HoldResult = { blocked: boolean; message: string; mother?: string; mark?: string | null; seq: number; shown?: string };

type Who = { mother?: string | null; mark?: string | null };
type Listed = { trackingNo: string; displayTrackingNo?: string; motherTrackingNo?: string; customerMark?: string | null };

const known = (who?: Who | null): boolean => !!who?.mother && !!who.mark;

/** 钥匙是 key 的这条结果，说的是不是「号是 no、唛头母单是 who」的那一票 */
function sameTicket(res: HoldResult, key: string, no: string, who?: Who | null): boolean {
  if (known(res) && known(who)) return res.mother === who!.mother && res.mark === who!.mark;
  return key === no;
}

const groupOf = (key: string, res: HoldResult) => (known(res) ? `${res.mark}\u0000${res.mother}` : `#${key}`);

/** 这个号（唛头母单是 who）最新那次核对的结论 */
export function latestResult(results: Record<string, HoldResult>, no: string, who?: Who): HoldResult | null {
  let best: HoldResult | null = null;
  for (const [key, res] of Object.entries(results)) {
    if (!sameTicket(res, key, no, who)) continue;
    if (!best || res.seq > best.seq) best = res;
  }
  return best;
}

/** 这条结果说的那一票，现在还挂在「刚才被拦的」名单上（名单上有这个号，或者同一唛头同一母单 —— 手输的是页面上的原单号、名单上记的是子单号也算） */
export function onHoldList(res: HoldResult, key: string, recent: Listed[]): boolean {
  return recent.some((r) => sameTicket(res, key, r.trackingNo, { mother: r.motherTrackingNo, mark: r.customerMark }));
}

/** 作废用（比「认同一票」宽，Codex 第 4 轮）：名单上这一行跟这条结果可能说的是同一票 */
function maybeSame(res: HoldResult, key: string, r: Listed): boolean {
  if (sameTicket(res, key, r.trackingNo, { mother: r.motherTrackingNo, mark: r.customerMark })) return true;
  // 号一样（真号、或者页面上写的号）、唛头变了：号给了别人，旧结论不能挂着（第 5 轮两家：员工手输的是页面上的显示号时原来漏了）
  if (key === r.trackingNo || key === r.displayTrackingNo) return true;
  // 核对那一刻这一票写成的号，跟名单那一行的号或显示号一样：页面上看是同一个号，旧结论也不能挂着（Codex 第 6 轮第 1 条）
  if (res.shown && (res.shown === r.trackingNo || res.shown === r.displayTrackingNo)) return true;
  // 老后台回的结果没有唛头母单：输的是原单号也算。两边都知道的不按原单号认 —— 挂错订单的脏子单记着别人的原单号，
  // 按它认会让别人那票正常的「可以放」每次拉名单都被作废
  return !known(res) && key === r.motherTrackingNo;
}

/**
 * 拿到一份新名单（`listedAt`：这次请求发出去时的计数）：名单上可能是同一票的（maybeSame），比这次请求早的「可以放」作废、删掉，
 * 直到员工再核对一次。比请求晚的不动（这份名单可能是核对之前的）。没删就原样还回去（页面不用重画）
 */
export function dropStaleReleases(results: Record<string, HoldResult>, recent: Listed[], listedAt: number): Record<string, HoldResult> {
  let changed = false;
  const out: Record<string, HoldResult> = {};
  for (const [key, res] of Object.entries(results)) {
    if (!res.blocked && res.seq < listedAt && recent.some((r) => maybeSame(res, key, r))) { changed = true; continue; }
    out[key] = res;
  }
  return changed ? out : results;
}

/** 「刚才被拦的」里已经没有的那些核对结果：每个唛头 + 母单只留最新那次；还在名单上的、正在手输框里显示的那组不重复列 */
export function doneResults(
  results: Record<string, HoldResult>,
  recent: Listed[],
  manualNo: string,
): Array<[string, HoldResult]> {
  const manualGroup = manualNo && results[manualNo] ? groupOf(manualNo, results[manualNo]) : null;
  const best = new Map<string, [string, HoldResult]>();
  for (const [key, res] of Object.entries(results)) {
    if (onHoldList(res, key, recent)) continue;
    const group = groupOf(key, res);
    if (group === manualGroup) continue;
    const cur = best.get(group);
    if (!cur || res.seq > cur[1].seq) best.set(group, [key, res]);
  }
  return [...best.values()];
}
