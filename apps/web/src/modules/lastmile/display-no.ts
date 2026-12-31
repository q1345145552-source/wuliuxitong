/**
 * 尾端派送里「给人看的号」和「粘贴运单号」（2026-12-30 没分柜不显示 -1 第二批：员工 / 管理员看的）。
 *
 * 规矩只在 packages/shared-types/display-tracking-no.ts 一份：后台算好下发 `displayTrackingNo`
 * （没分柜的子单 = 原单号，跟箱子标签一样；真分柜的、原单还剩货的照旧是 -1、-2），这里只认这个字段，不自己再算。
 * ⚠️ 只给人看。勾选、建派送单、签收、撤销、删除、看凭证照旧认 id；搜索两样号都认（员工手上的旧清单印的是 -1）。
 * 这里全是纯函数：一个号怎么对上、粘贴的字怎么拆。粘贴以后勾选怎么跟着列表变，见 paste-session.ts（也是纯函数）。
 */

type NoLike = { trackingNo?: string | null; displayTrackingNo?: string | null; shipmentId?: string | null };

/** 页面上写哪个号：后台给的显示号；老后端不下发就照旧写自己的号（再没有就写内部 id，同原来） */
export function shownNo(row: NoLike): string {
  return row.displayTrackingNo || row.trackingNo || row.shipmentId || "";
}

/**
 * 「物流轨迹」按哪个号开。没分柜的子单开原单那一页（显示号就是原单号）：第一批起原单那一页把唯一那张子单合成一页，
 * 整段轨迹、派送信息、签收图都在；按子单号开只有装柜以后那半截。真分柜的子单照旧开它自己。
 * ⚠️ 不能让后台把子单号换成原单号回 —— 弹窗回来的号跟传进去的不一样会报「未找到该运单」，只能在打开这头换。
 */
export function trackNoOf(row: NoLike): string {
  return row.displayTrackingNo || row.trackingNo || "";
}

/**
 * 可派送运单里粘贴比对要用的几样。
 * `familyParentTrackingNo`：后台核过的原单号 —— 跟原单同一张订单才给（Codex 审查第 1 轮：挂错订单的脏子单不能让粘原单号时
 * 提示成「别人的原单分成了这几张」）。老后端不下发就当没有。
 * `hasChildren`：这张原单名下有子单（后台 all=1 一直给，老后端也有；子单恒为 false）—— 子单不在列表里（还没到泰国仓）也知道它分过（Codex 第 2 轮）。
 */
export type PasteCandidate = {
  id: string; trackingNo: string; displayTrackingNo?: string; familyParentTrackingNo?: string | null; hasChildren?: boolean;
};

/** 一张被粘贴勾上的单：哪个号对上的、怎么对上的（own：就是它自己的号；shown：没分柜，粘的是原单号） */
export type PastePick = { id: string; no: string; how: "own" | "shown" };

/** 一个号对现在这份可派送运单的结果：能勾哪一张 / 分成了几张要员工挑 / 对不上 */
export type Resolution =
  | { kind: "pick"; id: string; how: "own" | "shown" }
  /** ids：列出来的那几张的内部 id（跟 children 一一对应）—— 判断员工是不是都勾上了按 id 认，不按号的写法认（Codex 审查第 5 轮建议 11） */
  | { kind: "split"; children: string[]; ids: string[] }
  | { kind: "missing" };

/** 可派送运单按三种号各建一份索引：一份列表建一次，粘几百个号、再核几百张都不用每个号重新扫一遍（两家审查第 3 轮） */
export type PasteIndex = {
  byOwnNo: Map<string, PasteCandidate>;
  byShownNo: Map<string, PasteCandidate[]>;
  kidsOf: Map<string, PasteCandidate[]>;
};

export function indexCandidates(candidates: PasteCandidate[]): PasteIndex {
  const byOwnNo = new Map<string, PasteCandidate>();
  const byShownNo = new Map<string, PasteCandidate[]>();
  const kidsOf = new Map<string, PasteCandidate[]>();
  const push = (map: Map<string, PasteCandidate[]>, key: string, c: PasteCandidate) => {
    const list = map.get(key);
    if (list) list.push(c); else map.set(key, [c]);
  };
  for (const c of candidates) {
    if (!byOwnNo.has(c.trackingNo)) byOwnNo.set(c.trackingNo, c);
    if (c.displayTrackingNo && c.displayTrackingNo !== c.trackingNo) push(byShownNo, c.displayTrackingNo, c);
    if (c.familyParentTrackingNo) push(kidsOf, c.familyParentTrackingNo, c);
  }
  return { byOwnNo, byShownNo, kidsOf };
}

/**
 * 一个粘贴的号对可派送运单（精确，大小写照原来不忽略）：
 *   ① 它就是某一张单自己的号、名下又没有子单（列表里没有、后台也没说分过）→ 勾它（粘 -1 照旧能勾）；
 *   ② 没分柜：名下只有一张可派送的子单、那张的显示号就是它（箱子标签上的号）、原单自己不在列表里 → 勾那张子单；
 *   ③ 别的凡是对得上好几张的 —— 真分柜、原单自己还剩货又有子单（线上 12-30 有 2 票；子单还没到泰国仓、不在列表里也算）、
 *      数据前后对不上（翻页拿的时候正好在装卸柜）→ 不自动勾，列出来员工自己选（老板 12-26 计划书：「真分柜的原单号粘进去要明说分成哪几张、让员工自己选」）；
 *   ④ 都对不上 → missing。
 * 认父子只看后台核过的原单号和 hasChildren，不按「-数字」后缀猜。
 */
export function resolveNumber(no: string, { byOwnNo, byShownNo, kidsOf }: PasteIndex): Resolution {
  const own = byOwnNo.get(no);
  const kids = kidsOf.get(no) ?? [];
  const shown = byShownNo.get(no) ?? [];
  if (kids.length === 0 && shown.length === 0) {
    if (!own) return { kind: "missing" };
    if (own.hasChildren !== true) return { kind: "pick", id: own.id, how: "own" };
  } else if (!own && shown.length === 1 && kids.length === 1 && kids[0].id === shown[0].id) {
    return { kind: "pick", id: shown[0].id, how: "shown" };
  }
  const rows = [...new Map([...kids, ...shown].filter((c) => c.trackingNo !== no).map((c) => [c.trackingNo, c])).values()]
    .sort((a, b) => (a.trackingNo < b.trackingNo ? -1 : a.trackingNo > b.trackingNo ? 1 : 0));
  const children = rows.map((c) => c.trackingNo);
  const ids = rows.map((c) => c.id);
  return own
    ? { kind: "split", children: [`${no}（原单剩的货）`, ...children], ids: [own.id, ...ids] }
    : { kind: "split", children, ids };
}

export type PasteMatch = {
  /** 能直接勾上的 */
  picks: PastePick[];
  /** 原单号对应好几张（真分柜、原单自己还剩货又有子单、数据前后对不上）：不替员工挑，列出可派送的那几张让他自己勾 */
  split: Array<{ no: string; children: string[] }>;
  /** 对不上的号（照原来的说法：没找到 / 没能确认） */
  missing: string[];
};

/** 一串号一起比（同一个号粘两遍只算一次），规则见 resolveNumber */
export function matchPastedNumbers(numbers: string[], candidates: PasteCandidate[]): PasteMatch {
  const index = indexCandidates(candidates);
  const picks: PastePick[] = [];
  const split: PasteMatch["split"] = [];
  const missing: string[] = [];
  for (const no of [...new Set(numbers)]) {
    const r = resolveNumber(no, index);
    if (r.kind === "pick") picks.push({ id: r.id, no, how: r.how });
    else if (r.kind === "split") split.push({ no, children: r.children });
    else missing.push(no);
  }
  return { picks, split, missing };
}

/** 可派送运单的号（自己的号、显示号、核过的原单号）：钥匙是空白压成一个空格的样子，值是号本来的写法（压完撞上的不止一个） */
export function knownNumbers(candidates: PasteCandidate[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const c of candidates) {
    for (const no of [c.trackingNo, c.displayTrackingNo, c.familyParentTrackingNo]) {
      if (!no) continue;
      const key = squash(no);
      const list = out.get(key);
      if (!list) out.set(key, [no]);
      else if (!list.includes(no)) list.push(no);
    }
  }
  return out;
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** 认得的号里最多有几截（按空格算）：列表里没有带空格的号就是 1。拆分时连着几截最多看这么长；一份列表算一次就行（Codex 审查第 4 轮建议 14） */
export function maxPartsOf(known: ReadonlyMap<string, string[]>): number {
  let max = 1;
  for (const key of known.keys()) {
    const n = key.split(" ").length;
    if (n > max) max = n;
  }
  return max;
}

/**
 * 拆出来的一个号；`segment`：它是从哪一段带空格的字里来的（列表后来认得整段了要回头撤，Codex 审查第 3 轮）；
 * `whole`：那一段整段就是这个号（整段认出来的，不是按空格拆出来的）—— 也记着 segment，列表后来变了要回头核（两家审查第 5 轮）
 */
export type PastedToken = { no: string; segment?: string; whole?: true };

/**
 * 粘贴框里的字拆成一个个号（2026-12-30 第二批，Codex 审查第 1、2、3 轮）。
 * 原来一律按逗号、空格、换行拆；可是线上有单号本身带空格（「SEA -JL2026xxxx-xx」这种，前缀后面多一个空格；12-30 线上有一票原单 + 一张子单），
 * 拆开以后要么对不上，要么拆出来的半截正好碰上别的单、勾错。现在先按换行、逗号分段，一段里带空格的：
 *   - 整段正好是一张单的号（原样写法对得上，或者空白压完只对得上一张），拆开的几截又都不是号 → 当一个号；
 *   - 整段是号、拆开的某几截也是号；空白压完对得上好几张；整段不是号、但中间连着几截是个带空格的号（「AB 01 N」里的「AB 01」）
 *     → 说不清，不勾，列出来让员工用逗号或换行分开；
 *   - 别的照原来按空格拆开（每个号记下是从哪一段拆的）。
 * 连着几截最多看到「认得的号里最多有几截」那么长；列表里没有带空格的号就不用看（两家审查第 3 轮：长段落原来是三重循环）。
 * `maxParts` 算过了就传进来（同一份列表反复拆的时候），不传现算。
 */
export function splitPastedTokens(input: string, known: ReadonlyMap<string, string[]>, maxParts = maxPartsOf(known)): { tokens: PastedToken[]; ambiguous: string[] } {
  const tokens: PastedToken[] = [];
  const ambiguous: string[] = [];
  const isKnown = (text: string) => (known.get(squash(text)) ?? []).length > 0;
  for (const raw of input.split(/[,\n]+/)) {
    const segment = raw.trim();
    if (!segment) continue;
    const parts = segment.split(/\s+/).filter(Boolean);
    if (parts.length <= 1) { tokens.push({ no: segment }); continue; }
    const same = known.get(squash(segment)) ?? [];
    const exact = same.filter((no) => no === segment);
    const whole = exact.length === 1 ? exact : same;
    // 中间连着的几截（不是整段、至少两截）是不是一个带空格的号
    let runKnown = false;
    for (let i = 0; i < parts.length && !runKnown; i += 1) {
      for (let j = i + 2; j <= Math.min(parts.length, i + maxParts) && !runKnown; j += 1) {
        if (j - i === parts.length) continue;
        if (isKnown(parts.slice(i, j).join(" "))) runKnown = true;
      }
    }
    const partKnown = parts.some((part) => isKnown(part));
    if (whole.length === 1 && !runKnown && !partKnown) { tokens.push({ no: whole[0], segment, whole: true }); continue; }
    if (whole.length > 0 || runKnown) { ambiguous.push(segment); continue; }
    for (const part of parts) tokens.push({ no: part, segment });
  }
  return { tokens, ambiguous };
}

/** 同上，只要拆出来的号（老写法，测试和简单场合用） */
export function splitPasted(input: string, known: ReadonlyMap<string, string[]>): { numbers: string[]; ambiguous: string[] } {
  const { tokens, ambiguous } = splitPastedTokens(input, known);
  return { numbers: tokens.map((t) => t.no), ambiguous };
}
