/**
 * 尾端派送「批量粘贴运单号」勾选的整套状态（2026-12-30 没分柜不显示 -1 第二批，Codex 审查第 3～6 轮，dsh 审查第 4～6 轮）。
 *
 * 为什么单拎出来：原来勾选、来历、取消过、撤掉过、等列表、几句提示是十来个各管各的状态，三个 effect 互相抢着改 ——
 * 等加载 / 自动重比 / 员工取消 / 同号换单交叉起来就勾错、勾多、只派一部分。现在全放在一个对象里，每个动作一个纯函数算出下一份；
 * 勾选、提示、提交给后台核的内容都出自同一份。页面（LastmileDispatchWorkspace.tsx）只管把动作交进来、把结果画出来。
 * 全是纯函数，test-child-no-display-2 直接测。
 *
 * 状态分开记（Codex 第 5 轮：几样东西互相顶替，是几轮下来交叉顺序老出漏洞的根子）：
 *   - 员工要什么：selected 勾着的、manual 员工自己勾的、droppedIds 员工自己取消的；
 *   - 号现在绑在哪一张：bindings（粘贴绑上的：是哪个号、怎么对上的、从哪一段字里来的；员工自己勾的：它自己的号，claim）；
 *   - 不再自动勾的号：frozen（取消过 / 撤掉过；noted 撤掉那一下真取消了勾选、还没被员工看过收掉）；
 *   - 带空格的段这一轮怎么解析过：segs（说不清过 / 对上过东西的那种解析）；
 *   - 几句提示：不存，每次按上面几样现算（pasteNotes）。
 *   收起提示不等于解冻、没拉到不等于变了（Codex 第 6 轮）。
 *
 * 几条规矩（逐条对着审查里的场景）：
 *   ① 一个粘贴的号对上一张单，就「绑」在那张单上（own：粘的就是它的号；shown：粘的原单号、没分柜那张），记下这个号是员工单独写的，
 *      还是从哪一段带空格的字里来的（按空格拆出来的一截，或者整段就是这个号）。以后列表变了只核这条绑定（还是那一张、号没改、
 *      还是整票 / 原单还没拆出子单），不对就撤、写明请重新确认。一个号只认一张：这个号已经绑着还勾着的那张，就认它，不另勾一张 ——
 *      改号、卸了重装同号换一张、原单拆出部分货、手上这份不全时那张没拉到，都不会一号勾两张、悄悄换成另一张。
 *   ② 撤掉的号；员工自己取消勾的那张单上绑过的号和它自己的号（真号、显示号 —— 核过的原单号不算，真分柜时那是兄弟几张共有的；
 *      那张已经不在列表里了就用勾着时记下的；别的单撤掉过、还挂着「已经取消勾选」的号不覆盖），记成「不再自动勾」，
 *      直到员工点「匹配并勾选」或「清空已选」；再碰到只写出来，不勾。
 *      撤掉那一下真的取消了勾选，写「已经取消勾选」；框里写着、撤掉过又没勾上的号，写「原来对上的那张变了，没有自动勾」——
 *      它现在指着的那张（几张）都勾着了才不说；只是这个号还绑在某张勾着的单上不算 —— X 分成了两张、只勾着一张，照样说（Codex 第 5、6 轮）。
 *      员工自己勾上一张 ≠ 确认了一个号的全部货（Codex 第 7 轮）：取消过的、撤掉过的号，只在这个号现在确实指着这张时解冻；
 *      勾回原来那张、号却不指着它了（改了号、原单拆出了子单），只收起那句提示、号改记成撤掉过，照旧不自动勾别的单，
 *      写「原来对上的那张变了」（Codex 第 6 轮建议 12、第 7 轮第 2、3 条）；勾兄弟子单、勾原单剩的货都不算确认了整票。
 *      撤掉它的那张后来又勾着了、这个号现在指着的也都勾着了，「已经取消勾选」那句也收（Codex 第 7 轮建议 12）。
 *   ③ 列表变了：先核已经绑上的，再比等着的那段字，最后补还没对上的号 —— 同一次算完，不分几个 effect 先后抢。
 *   ④ 列表在拉时等着比的字：员工又改了框里的字，照样等着、等的是框里最新的字（2026-12-25 定的；框清空了就不等）；
 *      但拉完那一刻员工还在框里打字，就先不比（不拿正在打的半截号去比），等他离开框按那时候的字比。
 *      「没加载出来」那条路一样：加载失败那一刻、又好了那一刻员工还在框里，都不拿框里的字去比。
 *   ⑤ 手上这份不全（报错但拿到一部分、可能是旧的）：列表里找不到那张，不算它没了，等拉全了再核；
 *      带空格的段（按空格拆出来的几截、整段认出来的一个号都算）先不勾（整段那张、拆开的几截可能只是没拉到），拉全了再比 ——
 *      这种单独说一句（held），不混进「没能确认」（还没认定过怎么拆的段，这一截这份里没有也一样，Codex 第 7 轮第 5 条：原来两份不全的列表一换，
 *      先没勾就变成「没能确认」、能只派一部分）；逗号、换行隔开的照常勾（2026-12-25 的规矩，test-search-loading Q5）。
 *      一个号原来分成的那几张，这份里没拉到的不算没了：按号记在会话里（splits，点「匹配并勾选」、改字重新比也不丢），手上不全时列出来的只多不少，
 *      「都勾上了」要在拿全的列表上见过那几张才算（Codex 第 7 轮第 6 条、第 8 轮第 1、2 条，dsh 第 8 轮第 1 条）。
 *      列表在拉时收到、画在页面上的那份也是证据（Codex 第 7 轮第 7 条：原来整份跳过）：跟手上不全一样核勾着的、记看到的说不清、
 *      记勾着那几张现在写哪个号，只是不比等着的字、不补勾还没对上的号。
 *      拉全了还有勾着、列表里却没有的（员工自己勾的，后来被派走 / 卸柜…），列出来给员工看。
 *   ⑥ 带空格那一段（segs）：说不清过的，这一轮一直说不清；对上过东西的（勾上、取消过、撤掉过、分成了几张），这一轮一直按那种解析认 ——
 *      列表变了、员工改了框里别处的字、等列表 / 没加载出来又好了从头再比，解析变了（多了半截、认得整段了、整段变成另一个号）
 *      → 这段勾上的撤掉（员工单独写过的那个号照旧）、说不清，不自动换一种解析去勾（Codex 第 3～5 轮、dsh 第 5 轮）。
 *      从没对上过东西的段（拆出来的都没找到、先没勾的），拉全了按现在的解析再比（整段干干净净就是一个号 → 按整段，dsh 第 4 轮）。
 *      手上这份不全时只认已经看到的冲突（整段和半截都在列表里 → 说不清）；别的「解析变了」可能只是没拉到，不算、不撤，
 *      认定过的照旧认，拉全了再核（dsh、Codex 第 6 轮）。员工点「匹配并勾选」、改了那一段的字，才重新解析（手上不全、在拉时点也不重新解析）。
 *   ⑦ 员工自己勾的（复选框、按唛头全选）算点名要的：不自动撤（不取消勾选、不写「已经取消勾选」）、提交时也不交给后台再核。
 *      它自己的号（真号、显示号）也记成绑在它身上（claim，只核号还在不在它身上）：这些号以后不会被自动分给别的单 ——
 *      在等列表、先没勾的时候员工按唛头全选，后来这张改了号、别的单拿了这个号，也不自动另勾那张，写「原来对上的那张变了」（Codex 第 6 轮第 3 条）。
 *      它身上粘贴绑过的号照样核：对不上了就不再算绑着、记成撤掉过、写出来（这个号也记在 claim 里也一样；点「匹配并勾选」能勾现在那张）。
 *      员工勾它的时候框里写着、现在确实对上它的号，也记成粘贴绑在它身上 —— 以后这个号不再整票指着它（拆出子单），照样核出来（Codex 第 7 轮第 2 条）；
 *      列表在拉、框里的字等着比时勾的：跟它的号有关的带空格的段，按当时那份列表记下解析，拉完解析变了就说不清（Codex 第 7 轮第 4 条）。
 */
import {
  indexCandidates, knownNumbers, maxPartsOf, resolveNumber, splitPastedTokens, type PasteCandidate, type PasteIndex, type PastedToken,
} from "./display-no";

/** 可派送运单现在的样子：在拉、报错（报错时手上可能还有一部分）、悄悄重拉没成功（可能是旧的） */
export type ListStatus = { loading: boolean; error: string; stale: boolean };

/**
 * 粘贴框里拆出来的一个号现在的样子：
 * bound 勾上了（id）；split 分成了几张要员工挑（children / childIds）；missing 对不上；held 带空格的段、手上这份不全先不勾（拉全了再比）；
 * skipped 对上了但员工取消过 / 那张员工取消过，没再勾（写出来）；dropped 勾上以后员工自己取消了（不用再说）；revoked 撤掉过、没再勾（写出来）
 */
export type PasteToken = {
  no: string;
  /** 从哪一段带空格的字里来的（没有就是员工单独写、不带空格的号） */
  segment?: string;
  /** 那一段整段就是这个号（整段认出来的，不是按空格拆出来的） */
  whole?: true;
  state: "bound" | "split" | "missing" | "held" | "skipped" | "dropped" | "revoked";
  id?: string;
  children?: string[];
  /** split：列出来的那几张的内部 id（判断是不是都勾上了按 id 认，Codex 第 5 轮建议 11） */
  childIds?: string[];
};

/**
 * 一条绑定：这张单是哪个号勾上的、怎么对上的；segment：这个号是从哪一段带空格的字里来的（没有就是员工单独写的号）；whole：那一段整段就是这个号；
 * claim：员工自己勾这张时记下的它自己的号（只核号还在不在它身上，规矩 ⑦）
 */
export type Binding = { no: string; how: "own" | "shown"; segment?: string; whole?: true; claim?: true };

/** 不再自动勾的号：dropped 员工取消过、revoked 自动撤掉过；id 从哪一张上取消 / 撤掉的；noted 撤掉那一下真的取消了勾选、还没收（要写「已经取消勾选」） */
export type Frozen = { kind: "dropped" | "revoked"; id?: string; noted: boolean };

export type PasteSession = {
  /** 勾着的单（内部 id） */
  selected: Set<string>;
  /** 每张勾着的单，是哪几个号（哪几条来路）绑上的 */
  bindings: Map<string, Binding[]>;
  /** 员工自己勾的单（复选框勾上、按唛头全选） */
  manual: Set<string>;
  /** 员工自己取消勾的单 */
  droppedIds: Set<string>;
  /** 不再自动勾的号。点「匹配并勾选」「清空已选」才清 */
  frozen: Map<string, Frozen>;
  /** 勾着的单最近一次在列表里时写的号（它后来从列表里没了，还能告诉员工是哪一张） */
  labels: Map<string, string>;
  /** 勾着的单最近一次在列表里时它自己的号（真号、显示号）：它后来从列表里没了、员工点「取消这几张」，照样记成取消过（两家第 5 轮） */
  owns: Map<string, string[]>;
  /**
   * 带空格的段这一轮认定过的解析（点「匹配并勾选」「清空已选」才忘，规矩 ⑥）：
   * "?" 说不清过；"W:号" 整段就是这个号；"S:[号…]" 按空格拆成这几个号 —— 只记对上过东西的那种
   */
  segs: Map<string, string>;
  /**
   * 号 → 它分成了哪几张（dsh 第 8 轮第 1 条、Codex 第 8 轮第 1、2 条：原来只挂在 tokens 上，不全的列表上一重新解析就丢，能只派一部分）：
   * pairs 那几张（id、写给人看的号成对记 —— Codex 第 9 轮第 5 条：分开去重再按下标配会配错）；complete 这几张在拿全了的列表上见齐过
   * （拿全了才证明得了「都勾上了」；不全的列表里冒出新的一张就不算了，第 9 轮第 3 条）。拿全的列表按那份重记；哪一份里后台说它是整票了就删；
   * 手上不全（在拉、报错、可能是旧的）只并进去、不减。只要还记着，列表变了就照样核（第 9 轮第 2 条）。「清空已选」才忘
   */
  splits: Map<string, { pairs: Array<[string, string]>; complete: boolean }>;
  /** 最近一次确认比过的原文（离开输入框 / 点按钮 / 等拉完自动比时的字；员工改了字就清空，离开输入框会再比） */
  source: string;
  tokens: PasteToken[];
  /** 带空格、说不清是一个号还是几个号的那几段 */
  ambiguous: string[];
  /** 列表在拉：拉完要比的字（员工确认那一刻的；之后又改了字就是框里最新的） */
  pending: string | null;
  /** 一张都没拉到又报错：先说「没加载出来」，拉回来再比 source */
  noList: boolean;
  /** 比的时候手上那份不全："cut" 报错但拿到一部分；"stale" 可能是旧的 —— 对不上的号说「没能确认」不说「没找到」 */
  unsure: false | "cut" | "stale";
};

export function initialPaste(): PasteSession {
  return {
    selected: new Set(), bindings: new Map(), manual: new Set(), droppedIds: new Set(), frozen: new Map(), labels: new Map(), owns: new Map(),
    segs: new Map(), splits: new Map(), source: "", tokens: [], ambiguous: [], pending: null, noList: false, unsure: false,
  };
}

function copy(s: PasteSession): PasteSession {
  return {
    ...s,
    selected: new Set(s.selected),
    bindings: new Map([...s.bindings].map(([id, list]) => [id, list.map((b) => ({ ...b }))])),
    manual: new Set(s.manual),
    droppedIds: new Set(s.droppedIds),
    frozen: new Map([...s.frozen].map(([no, f]) => [no, { ...f }])),
    labels: new Map(s.labels),
    owns: new Map([...s.owns].map(([id, nos]) => [id, [...nos]])),
    segs: new Map(s.segs),
    splits: new Map([...s.splits].map(([no, v]) => [no, { pairs: v.pairs.map(([id, label]) => [id, label] as [string, string]), complete: v.complete }])),
    tokens: s.tokens.map((t) => ({ ...t, ...(t.children ? { children: [...t.children] } : {}), ...(t.childIds ? { childIds: [...t.childIds] } : {}) })),
    ambiguous: [...s.ambiguous],
  };
}

const incompleteOf = (list: PasteCandidate[], status: ListStatus): false | "cut" | "stale" =>
  status.error ? (list.length > 0 ? "cut" : false) : status.stale ? "stale" : false;

/** 一张单自己的号：真号、显示号（没分柜的子单显示号就是原单号，算它的号）。核过的原单号不算：真分柜时那是兄弟几张共有的 */
const ownNumbersOf = (row?: PasteCandidate): string[] =>
  row ? [...new Set([row.trackingNo, row.displayTrackingNo].filter((no): no is string => !!no))] : [];

/** 一张单写给人看的号 */
const labelOf = (row: PasteCandidate | undefined, fallback: string): string => row?.displayTrackingNo || row?.trackingNo || fallback;

/**
 * 一段带空格的字这次怎么解析的：W:整段那个号；S:拆开的那几个号（JSON，同一个号写两遍算一个）。
 * 同一段写了两遍（AB 01,AB 01）还是整段（Codex 第 6 轮第 10 条：原来先数个数，两遍就当成拆开的了）
 */
const sigOf = (tokens: Array<{ no: string; whole?: true }>): string => {
  const nos = [...new Set(tokens.map((t) => t.no))];
  return tokens.length > 0 && tokens.every((t) => t.whole) && nos.length === 1 ? `W:${nos[0]}` : `S:${JSON.stringify(nos)}`;
};

/** 按记下的解析还原成那几个号（手上这份不全时照这一轮认定过的解析认） */
const tokensFromSig = (sig: string, segment: string): PastedToken[] =>
  sig.startsWith("W:") ? [{ no: sig.slice(2), segment, whole: true }] : (JSON.parse(sig.slice(2)) as string[]).map((no) => ({ no, segment }));

/** 一次算的时候用的：现在的列表建好的索引；boundNo 号 → 现在绑着它的那张（还勾着的），比号前现建、绑上时跟着记（Codex 第 5 轮建议 16） */
type Ctx = {
  index: PasteIndex;
  byId: Map<string, PasteCandidate>;
  incomplete: false | "cut" | "stale";
  known: Map<string, string[]>;
  maxParts: number;
  boundNo: Map<string, string>;
  /** boundNo 里只是员工自己勾时记着（claim）、没有粘贴绑着的号：这些号只挡着不自动分给别的单，不算「粘的这个号已经勾上了」（Codex 第 9 轮第 1 条） */
  claimOnly: Set<string>;
};

function makeCtx(list: PasteCandidate[], status: ListStatus): Ctx {
  const known = knownNumbers(list);
  return { index: indexCandidates(list), byId: new Map(list.map((c) => [c.id, c])), incomplete: incompleteOf(list, status), known, maxParts: maxPartsOf(known), boundNo: new Map(), claimOnly: new Set() };
}

/** 号 → 现在绑着它的那张（还勾着的；同一个号绑着几张时认先绑的那张） */
function rebuildBoundNo(s: PasteSession, ctx: Ctx): void {
  ctx.boundNo = new Map();
  ctx.claimOnly = new Set();
  // 粘贴绑上的先认；员工自己勾时记着的号（claim）只在没有粘贴绑着时才认，并记下「只是记着」
  for (const [id, list] of s.bindings) if (s.selected.has(id)) for (const b of list) if (!b.claim && !ctx.boundNo.has(b.no)) ctx.boundNo.set(b.no, id);
  for (const [id, list] of s.bindings) {
    if (!s.selected.has(id)) continue;
    for (const b of list) if (b.claim && !ctx.boundNo.has(b.no)) { ctx.boundNo.set(b.no, id); ctx.claimOnly.add(b.no); }
  }
}

/** 一条绑定的来路：都没有是员工单独写的号；segment 从哪一段带空格的字里来的；whole 那一段整段就是这个号 */
type From = { segment?: string; whole?: true };

function addBinding(s: PasteSession, id: string, b: Binding): void {
  const list = s.bindings.get(id) ?? [];
  if (!list.some((x) => x.no === b.no && x.segment === b.segment && !!x.claim === !!b.claim)) list.push(b);
  s.bindings.set(id, list);
}

function bind(s: PasteSession, ctx: Ctx, id: string, no: string, how: "own" | "shown", from: From, row: PasteCandidate | undefined): void {
  s.selected.add(id);
  s.labels.set(id, labelOf(row, no));
  if (row) s.owns.set(id, ownNumbersOf(row));
  addBinding(s, id, { no, how, ...(from.segment ? { segment: from.segment } : {}), ...(from.whole ? { whole: true as const } : {}) });
  if (!ctx.boundNo.has(no)) ctx.boundNo.set(no, id);
  if (ctx.boundNo.get(no) === id) ctx.claimOnly.delete(no);
}

/** 员工自己勾的那张：它现在自己的号都记成绑在它身上（claim，规矩 ⑦）—— 这些号以后不会被自动分给别的单 */
function claimOwn(s: PasteSession, id: string, row: PasteCandidate | undefined): void {
  if (!row) return;
  for (const no of ownNumbersOf(row)) addBinding(s, id, { no, how: no === row.trackingNo ? "own" : "shown", claim: true });
}

/**
 * 从一张单上撤掉几条绑定（pick 挑中的那几条）。撤完：一个号在这张单上一条来路都不剩了，就记成撤掉过（不再自动勾）；
 * 这张单一条绑定都不剩、也不是员工自己勾的，就取消勾选 —— 这时那几个号要写「已经取消勾选」（noted）
 */
function revokeWhere(s: PasteSession, id: string, pick: (b: Binding) => boolean): void {
  const list = s.bindings.get(id) ?? [];
  const removed = list.filter(pick);
  if (removed.length === 0) return;
  const rest = list.filter((b) => !pick(b));
  const deselect = rest.length === 0 && !s.manual.has(id);
  if (rest.length > 0) s.bindings.set(id, rest);
  else s.bindings.delete(id);
  if (deselect) s.selected.delete(id);
  for (const no of new Set(removed.map((b) => b.no))) {
    // 这个号在这张单上还有别的粘贴来路（员工单独写过），照旧绑着。员工自己勾的那张记着的它自己的号（claim）不算 ——
    // 粘贴那条对不上了照样记成撤掉过、写出来（规矩 ⑦；粘了原单号、又按唛头全选，后来原单拆出了子单：原来被 claim 压住，一句不说）
    if (rest.some((b) => b.no === no && !b.claim)) continue;
    s.frozen.set(no, { kind: "revoked", id, noted: deselect });
    for (const t of s.tokens) {
      if (t.no === no && (t.state === "bound" || t.state === "missing") && t.id === id) { t.state = "revoked"; delete t.id; }
    }
  }
}

/** 一个号对现在的列表比一次（还没对上的号用） */
function resolveToken(s: PasteSession, token: PastedToken, ctx: Ctx): PasteToken {
  const base: PasteToken = { no: token.no, state: "missing", ...(token.segment ? { segment: token.segment } : {}), ...(token.whole ? { whole: true as const } : {}) };
  const r = resolveNumber(token.no, ctx.index);
  // 一个号只认一张：这个号已经绑着还勾着的那张，就认它（Codex 第 4 轮第 2 条）—— 手上这份不全、那张不在这份里也一样，
  // 不拿不全的列表另认一张、也不说没找到（dsh 第 6 轮）。列表变了以后 revalidate 先核掉不对的绑定，这里绑着的都是核过的。
  // 这个号现在分成了几张（比如勾的是原单剩的货、原单号还有别的部分）：照说分成了几张，不当成已经勾好了
  const held = ctx.boundNo.get(token.no);
  /** 粘贴绑着这个号的那张（员工自己勾时记着的号不算） */
  const byPaste = held !== undefined && !ctx.claimOnly.has(token.no);
  // 这个号原来分成了几张（记着的），这份不全的列表里一张都没拉到：照旧算分成了几张 —— 员工自己勾的那张记着这个号不算勾上了
  // （Codex 第 8 轮第 1 条）。粘贴绑着它的也一样：哪一份里后台说它整票了，记忆当场就删了（noteSplits，第 9 轮建议 6 那种），
  // 还记着说明是绑上以后才看到它分开的，是更新的证据。带空格、这一轮还没认定过怎么拆的段照旧先不勾，
  // 记着的分柜不算认定了拆法（第 9 轮第 4 条：原来这一下让那一段算认定过了，下一次点匹配另一截就从「先没勾」变成「没能确认」）
  const known = s.splits.get(token.no);
  if (ctx.incomplete && r.kind === "missing" && known && !(token.segment && !s.segs.has(token.segment))) {
    return { ...base, state: "split", children: known.pairs.map(([, label]) => label), childIds: known.pairs.map(([id]) => id) };
  }
  if (held !== undefined && r.kind !== "split") {
    if (byPaste || (r.kind === "pick" && r.id === held)) {
      if (r.kind === "pick" && r.id === held) bind(s, ctx, held, token.no, r.how, token, ctx.byId.get(held)); // 同一张：记下这条来路
      return { ...base, state: "bound", id: held };
    }
    // 只是员工自己勾时记着的号：这份里没拉到它、或者这个号现在挑中的是另一张 —— 不认它已经勾上、也不另勾那张，挂在它名下（id）等拿到再比：
    // 列表变了照样再比（拆出子单照说）；它改了号（记着的号撤掉）就改说「原来对上的那张变了」；它勾着，不写「没能确认、未加入」
    // （Codex 第 9 轮第 1 条；第 10 次复查第 1～3 条：原来当成勾上了以后再也不比，改成没能确认以后改号不说、提交也不拦、带空格那段的拆法也不记了）
    return { ...base, state: "missing", id: held };
  }
  if (r.kind === "split") return { ...base, state: "split", children: r.children, childIds: r.ids };
  // 带空格的段、这一轮还没认定过怎么拆，手上不全时对不上的也先不勾、不算没找到（整段那张、拆开的那几截可能只是没拉到；
  // Codex 第 7 轮第 5 条）。认定过怎么拆的（S:…）照旧是哪一截没拉到就说哪一截「没能确认」（2026-12-25 的规矩，test-search-loading Q5e）
  if (r.kind === "missing") return token.segment && ctx.incomplete && !s.segs.has(token.segment) ? { ...base, state: "held" } : base;
  const frozen = s.frozen.get(token.no);
  if (frozen?.kind === "revoked") return { ...base, state: "revoked" };
  if (frozen?.kind === "dropped" || s.droppedIds.has(r.id)) return { ...base, state: "skipped", id: r.id };
  // 带空格的段（按空格拆出来的几截、整段认出来的一个号都算）：手上这份不全先不勾 —— 整段那张、拆开的几截可能只是没拉到，拉全了再比
  if (token.segment && ctx.incomplete) return { ...base, state: "held" };
  bind(s, ctx, r.id, token.no, r.how, token, ctx.byId.get(r.id));
  return { ...base, state: "bound", id: r.id };
}

/**
 * 要记「分成了哪几张」的号：框里比过的每一个号、勾着的单绑着的号（框清空了也算，dsh 第 9 轮建议 5）、等着比的字里的号
 * （列表在拉、没加载出来时确认的，Codex 第 9 轮第 1 条：首次在加载期间粘贴原来不记）、说不清那几段的每一截和整段、原来记着的
 */
function watchNumbers(s: PasteSession, ctx: Ctx): string[] {
  const nos = new Set<string>(s.splits.keys());
  for (const t of s.tokens) nos.add(t.no);
  for (const list of s.bindings.values()) for (const b of list) nos.add(b.no);
  const segments = [...s.ambiguous];
  const waiting = s.pending ?? (s.noList ? s.source : null);
  if (waiting) {
    const parsed = splitPastedTokens(waiting, ctx.known, ctx.maxParts);
    for (const t of parsed.tokens) nos.add(t.no);
    segments.push(...parsed.ambiguous);
  }
  for (const segment of segments) {
    const parts = segment.split(/\s+/).filter(Boolean);
    for (const no of parts) nos.add(no);
    for (const no of ctx.known.get(parts.join(" ")) ?? []) nos.add(no);
  }
  return [...nos];
}

/**
 * 按这份列表记下这几个号分成了哪几张：这一份里后台说它是整票（挑得出一张）就删；拿全了的按这份重记（不再分了、找不到了都删）；
 * 手上不全的只并进去、不减 —— 并进来的有新的一张，「见齐过」就不算了，等下一份拿全的再认（Codex 第 9 轮第 3 条）
 */
function noteSplits(s: PasteSession, nos: string[], ctx: Ctx): void {
  for (const no of nos) {
    const r = resolveNumber(no, ctx.index);
    if (r.kind === "pick") { s.splits.delete(no); continue; }
    if (r.kind !== "split") {
      if (!ctx.incomplete) s.splits.delete(no);
      continue;
    }
    const seen = r.ids.map((id, i) => [id, r.children[i]] as [string, string]);
    if (!ctx.incomplete) {
      s.splits.set(no, { pairs: seen, complete: true });
      continue;
    }
    const prev = s.splits.get(no);
    const pairs = new Map(prev?.pairs ?? []);
    let grew = false;
    for (const [id, label] of seen) {
      if (!pairs.has(id)) grew = true;
      pairs.set(id, label);
    }
    s.splits.set(no, { pairs: [...pairs], complete: !!prev?.complete && !grew });
  }
}

/** 说「说不清」：这一轮记下这段说不清过 */
function sayAmbiguous(s: PasteSession, segment: string, inText: boolean): void {
  s.segs.set(segment, "?");
  if (inText && !s.ambiguous.includes(segment)) s.ambiguous.push(segment);
}

/** 撤掉从这段带空格的字里勾上的（员工自己勾的不动；员工单独写过的那个号照旧） */
function revokeSegment(s: PasteSession, segment: string): void {
  for (const [id, binds] of [...s.bindings]) {
    if (!s.manual.has(id) && binds.some((b) => b.segment === segment)) revokeWhere(s, id, (b) => b.segment === segment);
  }
}

/** 带空格的段：这次有哪一截对上了东西（勾上、员工取消过、撤掉过、分成了几张都算）→ 记下这种解析，这一轮以后都按它认（规矩 ⑥） */
function recordSegs(s: PasteSession): void {
  const bySeg = new Map<string, PasteToken[]>();
  for (const t of s.tokens) {
    if (!t.segment) continue;
    const list = bySeg.get(t.segment);
    if (list) list.push(t); else bySeg.set(t.segment, [t]);
  }
  for (const [segment, tokens] of bySeg) {
    if (s.segs.get(segment) === "?") continue;
    if (tokens.some((t) => (t.state !== "missing" && t.state !== "held") || (t.id !== undefined && s.selected.has(t.id)))) s.segs.set(segment, sigOf(tokens));
  }
  for (const segment of s.ambiguous) s.segs.set(segment, "?");
}

/** 按一段原文对现在的列表从头比（确认一段字、等拉完、没加载出来又好了的时候） */
function evaluate(s: PasteSession, text: string, ctx: Ctx): void {
  const { tokens, ambiguous } = splitPastedTokens(text, ctx.known, ctx.maxParts);
  s.tokens = [];
  s.ambiguous = [];
  // 按现在的列表说不清的段（整段和半截都在列表里）：说不清 —— 手上这份不全也算，这是已经看到的冲突，不是「没拉到」（Codex 第 6 轮第 7 条）
  for (const segment of ambiguous) sayAmbiguous(s, segment, true);
  // 这一轮认定过的解析（规矩 ⑥，Codex 第 5 轮第 5 条：改了框里别处的字、等列表、没加载出来又好了再从头比，原来会把说不清过的段换一种拆法勾上）：
  // 说不清过的照旧说不清；对上过东西的那种解析变了 → 说不清。手上这份不全时「变了」可能只是没拉到：照认定过的解析认，拉全了再核（dsh 第 6 轮）
  const bySeg = new Map<string, PastedToken[]>();
  for (const t of tokens) {
    if (!t.segment) continue;
    const list = bySeg.get(t.segment);
    if (list) list.push(t); else bySeg.set(t.segment, [t]);
  }
  const blocked = new Set<string>();
  const recorded = new Map<string, PastedToken[]>();
  for (const [segment, list] of bySeg) {
    const rec = s.segs.get(segment);
    if (rec === undefined || rec === sigOf(list)) continue;
    if (rec !== "?" && ctx.incomplete) { recorded.set(segment, tokensFromSig(rec, segment)); continue; }
    blocked.add(segment);
    sayAmbiguous(s, segment, true);
  }
  // 说不清的段：以前从这段勾上的（还勾着的老绑定）一起撤掉、写明 —— 屏上不能一边说「没按它们勾」一边勾着
  for (const segment of s.ambiguous) revokeSegment(s, segment);
  rebuildBoundNo(s, ctx);
  const seen = new Set<string>();
  const push = (t: PastedToken) => {
    // 同一个号单独写一遍、又在带空格的一段里来一遍：两条来路都记（谁排在前面结果都一样）
    const key = `${t.no}\u0000${t.segment ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    s.tokens.push(resolveToken(s, t, ctx));
  };
  for (const t of tokens) if (!(t.segment && (blocked.has(t.segment) || recorded.has(t.segment)))) push(t);
  for (const list of recorded.values()) for (const t of list) push(t);
  s.unsure = ctx.incomplete;
  noteSplits(s, watchNumbers(s, ctx), ctx);
}

/**
 * 已经勾上的，拿现在的列表逐条核：
 *   shown（原单号整票）：同一套规则再比那个原单号，还得是没分柜、同一张（id）；
 *   own（就是它自己的号）：那张还在、号没改、原单还没拆出子单（hasChildren 子单恒为 false）；
 *   claim（员工自己勾的那张自己的号）：那张还在、这个号还是它的。
 * 员工自己勾的也核，只是不取消勾选（规矩 ⑦）。不对就撤（revokeWhere）。手上这份不全时，列表里找不到那张不算它没了（规矩 ⑤）。
 * 再看带空格的段（规矩 ⑥）：框里的、勾着的绑定里的都算（员工改了字，当时的号没了，绑定还在）。
 */
function revalidate(s: PasteSession, ctx: Ctx): void {
  for (const [id, binds] of [...s.bindings]) {
    if (!s.selected.has(id)) { s.bindings.delete(id); continue; }
    const row = ctx.byId.get(id);
    if (!row && ctx.incomplete) continue;
    // 一条一条核、只撤不对的那几条：同一个号还有别的来路是对的（比如员工自己勾的那张记着的号），照旧绑着
    const bad = new Set(binds.filter((b) => {
      if (b.claim) return !(row && ownNumbersOf(row).includes(b.no));
      if (b.how === "own") return !(row && row.trackingNo === b.no && row.hasChildren !== true);
      const r = resolveNumber(b.no, ctx.index);
      return !(r.kind === "pick" && r.how === "shown" && r.id === id);
    }));
    if (bad.size > 0) revokeWhere(s, id, (b) => bad.has(b));
  }
  const segments = new Set<string>();
  for (const t of s.tokens) if (t.segment) segments.add(t.segment);
  for (const [id, binds] of s.bindings) {
    if (s.selected.has(id) && !s.manual.has(id)) for (const b of binds) if (b.segment) segments.add(b.segment);
  }
  for (const segment of segments) {
    const inText = s.tokens.some((t) => t.segment === segment);
    const again = splitPastedTokens(segment, ctx.known, ctx.maxParts);
    const sig = again.ambiguous.length > 0 ? "?" : sigOf(again.tokens);
    // 手上这份不全：只认已经看到的冲突（整段和半截都在这份里 → 说不清）；解析变成别的样子可能只是没拉到，不算、不撤，拉全了再核（dsh、Codex 第 6 轮）
    if (ctx.incomplete && sig !== "?") continue;
    let rec = s.segs.get(segment);
    if (rec === undefined) {
      // 保险：没记下解析、却有勾着的绑定是从这段来的（正常每次比完都记下解析，两样对不上时宁可说不清；A42 ② 拿人造的状态真跑这一段）——
      // 绑定跟现在的解析对得上就按现在的认，对不上当说不清
      const binds = [...s.bindings].filter(([id]) => s.selected.has(id) && !s.manual.has(id)).flatMap(([, list]) => list.filter((b) => b.segment === segment));
      if (binds.length > 0) {
        const parts: string[] = sig.startsWith("S:") ? JSON.parse(sig.slice(2)) : [];
        rec = binds.every((b) => (b.whole ? sig === `W:${b.no}` : parts.includes(b.no))) ? sig : "?";
      }
    }
    if (rec !== undefined) {
      if (rec === sig && rec !== "?") { s.segs.set(segment, rec); continue; } // 还是认定过的那种解析
      // 说不清（过）、或者解析变了：这段勾上的撤掉、说不清；框里已经没这段了就只撤（撤掉那句已经写了）
      revokeSegment(s, segment);
      s.tokens = s.tokens.filter((t) => t.segment !== segment);
      sayAmbiguous(s, segment, inText);
      continue;
    }
    // 从没对上过东西（拆出来的都没找到、先没勾的）：按现在的解析重排，下面那一步再比
    const current = s.tokens.filter((t) => t.segment === segment);
    if (current.length > 0 && sigOf(current) === sig) continue;
    s.tokens = s.tokens.filter((t) => t.segment !== segment);
    if (sig === "?") sayAmbiguous(s, segment, inText);
    else if (inText) for (const t of again.tokens) s.tokens.push({ no: t.no, segment, ...(t.whole ? { whole: true as const } : {}), state: "missing" });
  }
}

/**
 * 员工自己勾上的：算点名要的（规矩 ②、⑦）。它自己的号记成绑在它身上（claim）。
 * 员工勾上一张 ≠ 确认了一个号的全部货（Codex 第 7 轮）：取消过的、撤掉过的号，只在这个号现在确实指着这张时解冻（员工确认过了）；
 * 勾回原来那张、号却不指着它了（改了号、原单拆出了子单）：收起「已经取消勾选」「你刚才自己取消过」，号改记成撤掉过（看过了），
 * 照旧不自动勾别的单、写「原来对上的那张变了」（Codex 第 6 轮建议 12、第 7 轮第 2、3 条）；勾兄弟子单、勾原单剩的货都不算确认了整票。
 * 粘贴里的号改成「已勾上」：只认现在按规矩确实对上它的号（它自己的号也一样 —— 原单剩的货自己的号是原单号，可原单号现在指着好几张），
 * 并记下这条粘贴来路：以后这个号不再整票指着它（拆出子单），照样核出来、写明（Codex 第 7 轮第 2 条）。
 * 列表在拉、框里的字等着比：带空格的那几段跟它的号有关的，按现在这份列表记下解析 —— 拉完解析变了就说不清，不自动换一种拆法勾（Codex 第 7 轮第 4 条）。
 */
function confirmManual(s: PasteSession, ids: string[], list: PasteCandidate[]): void {
  const byId = new Map(list.map((c) => [c.id, c]));
  const index = indexCandidates(list);
  const known = knownNumbers(list);
  for (const id of ids) {
    const row = byId.get(id);
    s.selected.add(id);
    s.manual.add(id);
    s.droppedIds.delete(id);
    if (row) { s.labels.set(id, labelOf(row, id)); s.owns.set(id, ownNumbersOf(row)); }
    const pointsHere = (no: string): boolean => {
      const r = resolveNumber(no, index);
      return r.kind === "pick" && r.id === id;
    };
    for (const [no, f] of [...s.frozen]) {
      if (pointsHere(no)) s.frozen.delete(no);
      else if (f.id === id) s.frozen.set(no, { kind: "revoked", id, noted: false });
    }
    claimOwn(s, id, row);
    if (s.pending !== null && row) recordManualSegs(s, s.pending, row, known);
    for (const t of s.tokens) {
      if (t.state === "bound" || t.state === "split") continue;
      const r = resolveNumber(t.no, index);
      if (r.kind === "pick" && r.id === id) {
        t.state = "bound";
        t.id = id;
        addBinding(s, id, { no: t.no, how: r.how, ...(t.segment ? { segment: t.segment } : {}), ...(t.whole ? { whole: true as const } : {}) });
        continue;
      }
      // 不算它的：取消过的号解冻了、或者改记成撤掉过了 —— 改说「原来对上的那张变了」，写出来让员工看（dsh 第 6 轮建议 2、Codex 第 7 轮第 3 条）
      if ((t.state === "skipped" || t.state === "dropped") && s.frozen.get(t.no)?.kind !== "dropped") { t.state = "revoked"; delete t.id; }
    }
  }
}

/** 列表在拉、员工勾了一张：框里等着比的字里，跟它的号有关的带空格的段，按现在这份列表记下解析（Codex 第 7 轮第 4 条） */
function recordManualSegs(s: PasteSession, text: string, row: PasteCandidate, known: Map<string, string[]>): void {
  const own = new Set(ownNumbersOf(row));
  const { tokens, ambiguous } = splitPastedTokens(text, known, maxPartsOf(known));
  const bySeg = new Map<string, PastedToken[]>();
  for (const t of tokens) {
    if (!t.segment) continue;
    const list = bySeg.get(t.segment);
    if (list) list.push(t); else bySeg.set(t.segment, [t]);
  }
  for (const [segment, list] of bySeg) if (!s.segs.has(segment) && list.some((t) => own.has(t.no))) s.segs.set(segment, sigOf(list));
  // 整段和半截都在这份里（说不清）、员工勾的是其中一张：记成说不清
  for (const segment of ambiguous) {
    if (s.segs.has(segment)) continue;
    const parts = segment.split(/\s+/).filter(Boolean);
    if (parts.some((no) => own.has(no)) || (known.get(parts.join(" ")) ?? []).some((no) => own.has(no))) s.segs.set(segment, "?");
  }
}

/**
 * 员工取消勾的：那张单上绑过的号、它自己的号都记成取消过（规矩 ②）；它已经不在列表里了就用勾着时记下的号（两家第 5 轮）。
 * 别的单撤掉过、还挂着「已经取消勾选」的号不覆盖（Codex 第 6 轮第 6 条：勾了原单剩的货又取消，原来把整票那句盖掉了）
 */
function drop(s: PasteSession, id: string, row: PasteCandidate | undefined): void {
  s.selected.delete(id);
  s.manual.delete(id);
  s.droppedIds.add(id);
  const owns = row ? ownNumbersOf(row) : (s.owns.get(id) ?? []);
  for (const no of new Set([...(s.bindings.get(id) ?? []).map((b) => b.no), ...owns])) {
    const cur = s.frozen.get(no);
    if (cur?.kind === "revoked" && cur.id !== id) continue;
    s.frozen.set(no, { kind: "dropped", id, noted: false });
  }
  s.bindings.delete(id);
  for (const t of s.tokens) if (t.id === id && (t.state === "bound" || t.state === "missing")) t.state = "dropped";
  // 框里写着、原来撤掉过的号，现在记成员工取消过了：写「你刚才自己取消过」（dsh 第 6 轮建议 2）
  for (const t of s.tokens) if (t.state === "revoked" && s.frozen.get(t.no)?.kind === "dropped") t.state = "skipped";
}

/**
 * 员工确认框里的字：离开输入框（blur，字跟最近比过的一样就不比 —— 「清空已选」以后点一下框再离开不会又全勾回）、
 * 点「匹配并勾选」（click，先忘掉取消过的、撤掉过的、框里那几段认定过的解析：他要的就是框里这几个号）。列表在拉就记下这段原文等拉完（规矩 ④）。
 */
export function pasteConfirm(s: PasteSession, text: string, mode: "click" | "blur", list: PasteCandidate[], status: ListStatus): PasteSession {
  if (mode === "blur" && text === s.source) return s;
  const next = copy(s);
  if (mode === "click") {
    next.frozen.clear();
    next.droppedIds.clear();
    // 框里写着的带空格的段重新解析 —— 只在列表拿全了、不在拉时；手上不全没法重新认，照这一轮认定过的认、拉全了再核（dsh 第 6 轮）。
    // 框里没有、还勾着的老绑定那几段照旧按记下的认
    if (!status.loading && !status.error && !status.stale) {
      for (const raw of text.split(/[,\n]+/)) {
        const segment = raw.trim();
        if (/\s/.test(segment)) next.segs.delete(segment);
      }
    }
  }
  next.tokens = [];
  next.ambiguous = [];
  next.pending = null;
  next.noList = false;
  next.unsure = false;
  next.source = text.trim() ? text : "";
  if (!next.source) return next;
  if (status.loading) {
    next.pending = text;
    // 进入等着比的时候，眼前这份列表上看到的「分成了几张」先记下（Codex 第 10 次复查建议 6：原来要等在拉时又收到一份才记）
    const waitCtx = { ...makeCtx(list, status), incomplete: "stale" as const };
    noteSplits(next, watchNumbers(next, waitCtx), waitCtx);
    return next;
  }
  if (list.length === 0 && status.error) { next.noList = true; return next; }
  evaluate(next, text, makeCtx(list, status));
  recordSegs(next);
  return next;
}

/**
 * 员工改了框里的字（`text` 改完的样子）：上一轮的几句话作废，最近比过的原文清空（离开输入框会按新字再比）；
 * 勾着的、取消过的、撤掉过的、这一轮认定过的解析不动。正在等列表拉完的那次照样等着，等的是框里最新的字；框清空了就不等了（规矩 ④）
 */
export function pasteEdited(s: PasteSession, text: string): PasteSession {
  const pending = s.pending !== null && text.trim() ? text : null;
  if (!s.source && s.pending === pending && s.tokens.length === 0 && s.ambiguous.length === 0 && !s.noList && s.unsure === false) return s;
  return { ...s, source: "", pending, tokens: [], ambiguous: [], noList: false, unsure: false };
}

/**
 * 可派送运单变了（拉完、刷新、报错、变成可能是旧的）：先核已经勾上的，再比等着的那段，再补还没对上的号（规矩 ③）。
 * `editing`：员工这会儿正在粘贴框里（光标在框里）—— 等着的那段、「没加载出来」又好了，都先不比，等他离开框按那时候的字比（规矩 ④）
 */
export function pasteListChanged(s: PasteSession, list: PasteCandidate[], status: ListStatus, editing = false): PasteSession {
  if (s.bindings.size === 0 && s.selected.size === 0 && s.tokens.length === 0 && s.ambiguous.length === 0 && s.pending === null && !s.noList && s.splits.size === 0) return s;
  if (status.loading && list.length === 0) return s;
  const next = copy(s);
  if (!status.loading && list.length === 0 && status.error) {
    // 一张都没拉到又报错：勾着的没法核、先不动；等着比的、还没对上的改说「没加载出来」，拉回来再比。
    // 员工这会儿还在框里打字：不把框里的字记成要比的（不然又好了那一刻会拿半截号去比），等他离开框再确认
    if (next.pending !== null && editing) { next.pending = null; next.source = ""; }
    else if (next.pending !== null) { next.source = next.pending; next.pending = null; next.noList = true; }
    else if (next.source && (next.tokens.some((t) => t.state !== "bound" && t.state !== "dropped") || next.ambiguous.length > 0)) next.noList = true;
    return next;
  }
  // 列表在拉（Codex 第 7 轮第 7 条：原来整份跳过）：这份是已经收到、画在页面上的 —— 按手上不全核勾着的、记看到的说不清、
  // 记勾着那几张现在写哪个号；等着比的字照样等着，还没对上的号不拿这份补勾（下面直接返回）
  const ctx = status.loading ? { ...makeCtx(list, status), incomplete: "stale" as const } : makeCtx(list, status);
  // 要记「分成了几张」的号：撤掉绑定之前就拿下来（撤掉以后就看不到了，Codex 第 10 次复查建议 6）
  const watchedBefore = watchNumbers(next, ctx);
  revalidate(next, ctx);
  // 勾着的、这份列表里有的：记下它现在写哪个号、自己的号是哪几个（它后来从列表里没了还能写清是哪一张、取消时照样记，
  // 只自己勾的那张也一样 —— Codex 第 6 轮第 4 条：原来没粘贴的时候这一步整个跳过）
  for (const c of list) {
    if (!next.selected.has(c.id)) continue;
    next.labels.set(c.id, labelOf(c, c.id));
    next.owns.set(c.id, ownNumbersOf(c));
  }
  if (status.loading) {
    noteSplits(next, [...new Set([...watchedBefore, ...watchNumbers(next, ctx)])], ctx);
    recordSegs(next);
    return next;
  }
  if ((next.pending !== null || next.noList) && editing) {
    // 员工还在框里打字：不拿半截的号去比；最近比过的原文清空，他离开框时按那时候的字比
    next.pending = null;
    next.noList = false;
    next.source = "";
    next.tokens = [];
    next.ambiguous = [];
    next.unsure = ctx.incomplete;
  } else if (next.pending !== null) {
    const text = next.pending;
    next.pending = null;
    next.source = text;
    evaluate(next, text, ctx);
  } else if (next.noList) {
    next.noList = false;
    evaluate(next, next.source, ctx);
  } else {
    // 还没对上的号再比（已经对上过的不再拿去对别的单）
    rebuildBoundNo(next, ctx);
    next.tokens = next.tokens.map((t) => (t.state === "missing" || t.state === "split" || t.state === "held" ? resolveToken(next, t, ctx) : t));
    next.unsure = ctx.incomplete;
  }
  noteSplits(next, [...new Set([...watchedBefore, ...watchNumbers(next, ctx)])], ctx);
  recordSegs(next);
  return next;
}

/** 员工点列表上那一行的勾：取消 → 那张单上绑过的号、它自己的号都记成取消过（规矩 ②）；勾上 → 算点名要的 */
export function pasteToggle(s: PasteSession, id: string, list: PasteCandidate[]): PasteSession {
  const next = copy(s);
  if (next.selected.has(id)) drop(next, id, list.find((c) => c.id === id));
  else confirmManual(next, [id], list);
  recordSegs(next);
  return next;
}

/** 员工按唛头全选：都算点名要的 */
export function pasteSelectMany(s: PasteSession, ids: string[], list: PasteCandidate[]): PasteSession {
  const next = copy(s);
  confirmManual(next, ids, list);
  recordSegs(next);
  return next;
}

/** 员工把「勾着、列表里却没有」的那几张取消掉（规矩 ⑤）：跟取消勾一样记（号用勾着时记下的） */
export function pasteDropMany(s: PasteSession, ids: string[], list: PasteCandidate[]): PasteSession {
  const next = copy(s);
  const byId = new Map(list.map((c) => [c.id, c]));
  for (const id of ids) if (next.selected.has(id)) drop(next, id, byId.get(id));
  return next;
}

/** 「清空已选」：全清掉，等着的也取消；框里的字记成「已经比过」，点一下框再离开不会又全勾回 */
export function pasteClear(text: string): PasteSession {
  return { ...initialPaste(), source: text.trim() ? text : "" };
}

/** 提交时交给后台在锁里再核的那几张：被粘贴勾上的（员工自己勾的不算）；一张单有自己的号绑着就按自己的号核 */
export function pasteChecks(s: PasteSession): Array<{ shipmentId: string; trackingNo: string; how: "own" | "shown" }> {
  const out: Array<{ shipmentId: string; trackingNo: string; how: "own" | "shown" }> = [];
  for (const id of s.selected) {
    if (s.manual.has(id)) continue;
    const binds = s.bindings.get(id);
    if (!binds || binds.length === 0) continue;
    const b = binds.find((x) => x.how === "own") ?? binds[0];
    out.push({ shipmentId: id, trackingNo: b.no, how: b.how });
  }
  return out;
}

/**
 * 列表这会儿不可信（在拉、没刷新成功、报错）时不能建的那几张（写粘贴的号）：whole 按原单号整票勾的；spaced 只靠带空格那段勾上的 ——
 * 拆对了没有要拿拉全的列表才确认得了（Codex 第 5 轮第 6 条：原来只拦按原单号勾的）。员工单独写过自己的号、员工自己勾的不算
 */
export function pasteNeedsFresh(s: PasteSession): { whole: string[]; spaced: string[] } {
  const whole: string[] = [];
  const spaced: string[] = [];
  for (const id of s.selected) {
    if (s.manual.has(id)) continue;
    const binds = s.bindings.get(id) ?? [];
    if (binds.length === 0 || binds.some((b) => b.how === "own" && !b.segment)) continue;
    const shown = binds.find((b) => b.how === "shown");
    const target = shown ? whole : spaced;
    const no = (shown ?? binds[0]).no;
    if (!target.includes(no)) target.push(no);
  }
  return { whole, spaced };
}

export type PasteNotes = {
  pending: boolean;
  noList: boolean;
  /** 自动勾上、后来变了、真的取消了勾选的号（员工还没把原来那张勾回去） */
  revoked: string[];
  /** 框里写着、撤掉过、现在没勾上的号（原来对上的那张变了，没自动勾别的单）—— 现在指着的那张（几张）都勾着了才不说 */
  changed: string[];
  /** 对上了、但员工取消过，没再勾的号 */
  skipped: string[];
  ambiguous: string[];
  split: Array<{ no: string; children: string[] }>;
  /** 「分成了几张」那几句连同是哪几张单（id + 写的号）：建单前后一比，同号换了一张也算变了（Codex 第 9 轮第 5 条；不往页面上写） */
  splitKeys: string[];
  missing: string[];
  /** 带空格、手上这份不全先没勾的那几段（整段可能是一个号、拆开的几截可能只是没拉到；拉全了自动再比） */
  held: string[];
  /** 勾着、列表（拿全了的）里却没有的（被派走、卸柜、改了状态…）：写清是哪几张，员工可以一下取消掉 */
  hidden: Array<{ id: string; label: string }>;
  unsure: false | "cut" | "stale";
};

/**
 * 页面上那几句话，按现在的状态现算（手上这份不全时，「分成了几张」「原来对上的那张变了」不因为没拉到的那几张就算勾全了）。「分成了几张」按列出来的那几张勾没勾全收（按 id 认）；「说不清」整段那张或拆开的每一截（按它们现在指着的单）
 * 都勾上了就收；「已经取消勾选」「没再勾上」「原来对上的那张变了」跟着冻结记录、绑定走。「没加载出来」时只说那一句。
 * `status`：列表拿全了（不在拉、没报错、不是旧的）才说「勾着但列表里没有」
 */
export function pasteNotes(s: PasteSession, list: PasteCandidate[], status?: ListStatus): PasteNotes {
  const byId = new Map(list.map((c) => [c.id, c]));
  const index = indexCandidates(list);
  const known = knownNumbers(list);
  /** 手上这份不全（在拉、报错、可能是旧的）：没拉到的那几张不算没了（Codex 第 7 轮第 6 条） */
  const incomplete = !!status && (status.loading || !!status.error || status.stale);
  /**
   * 一个号分成的那几张（id、写的号成对）：拿全了的列表就是这份看到的；手上不全时并上记着的（这份里没拉到的照样列出来）。
   * 手上不全时，记着的那几张要在拿全的列表上见齐过（complete）才证明得了「都勾上了」（Codex 第 8 轮第 2 条、第 9 轮第 3 条；dsh 第 8 轮建议 2）
   */
  const splitPairs = (no: string, ids: string[], labels: string[]): Array<[string, string]> => {
    const pairs = new Map(ids.map((id, i) => [id, labels[i] ?? id] as [string, string]));
    // 记着的是跟着每一份列表（在拉时收到的也算）更新的：同一张以它写的号为准（Codex 第 10 次复查第 4 条：原来在拉时改了号还按旧号比）
    if (incomplete) for (const [id, label] of s.splits.get(no)?.pairs ?? []) pairs.set(id, label);
    return [...pairs];
  };
  const provable = (no: string): boolean => !incomplete || !!s.splits.get(no)?.complete;
  const allSelected = (pairs: Array<[string, string]>): boolean => pairs.length > 0 && pairs.every(([id]) => s.selected.has(id));
  /** 这个号现在指着的那张（几张）都勾着了 */
  const settled = (no: string): boolean => {
    const r = resolveNumber(no, index);
    if (r.kind === "pick") return s.selected.has(r.id);
    return r.kind === "split" && provable(no) && allSelected(splitPairs(no, r.ids, r.children));
  };
  const tokenPairs = (t: PasteToken) => splitPairs(t.no, t.childIds ?? [], t.children ?? []);
  const splitDone = (t: PasteToken) => provable(t.no) && allSelected(tokenPairs(t));
  // 「没加载出来」时只说那一句（跟下面 quiet 一样）
  // 手上不全、这一份里后台已经说它整票了：不再说分成了几张（Codex 第 10 次复查建议 7）
  const wholeNow = (no: string): boolean => incomplete && resolveNumber(no, index).kind === "pick";
  const openSplits = s.noList ? [] : s.tokens.filter((t, i, all) => t.state === "split" && !splitDone(t) && !wholeNow(t.no) && all.findIndex((x) => x.state === "split" && x.no === t.no) === i);
  // 「说不清」那一段：整段那个号（几种写法任一）指着的、或者拆开的每一截指着的都勾上了，算员工挑过了（按单子认，Codex 第 6 轮建议 13）
  const ambiguousDone = (segment: string) => {
    const parts = segment.split(/\s+/).filter(Boolean);
    const wholeNos = known.get(parts.join(" ")) ?? [];
    return wholeNos.some(settled) || parts.every(settled);
  };
  const quiet = s.noList;
  const complete = !!status && !status.loading && !status.error && !status.stale;
  const uniq = (nos: string[]) => [...new Set(nos)];
  // 先没勾的那几段：整段写出来、说清为什么；这几截不再混进「没能确认」
  const heldSegments = new Set(s.tokens.filter((t) => t.state === "held").map((t) => t.segment ?? t.no));
  // 撤掉它的那张后来又勾上了（粘了它别的号）、这个号现在指着的也都勾着了：不再说「已经取消勾选」（Codex 第 7 轮建议 12；只勾兄弟子单不算）
  const revoked = [...s.frozen].filter(([no, f]) => f.kind === "revoked" && f.noted && !(f.id && s.selected.has(f.id) && settled(no))).map(([no]) => no);
  return {
    pending: s.pending !== null,
    noList: s.noList,
    revoked,
    changed: quiet ? [] : uniq(s.tokens.filter((t) => t.state === "revoked").map((t) => t.no))
      .filter((no) => !revoked.includes(no) && !settled(no)),
    skipped: quiet ? [] : uniq(s.tokens.filter((t) => t.state === "skipped").map((t) => t.no)),
    ambiguous: quiet ? [] : s.ambiguous.filter((segment) => !ambiguousDone(segment)),
    // 给人看的号去重（同号换了一张时不写两遍，dsh 第 10 次复查第 4 条）；建单前后比的 splitKeys 照样按 id 成对
    split: openSplits.map((t) => ({ no: t.no, children: [...new Set(tokenPairs(t).map(([, label]) => label))] })),
    splitKeys: openSplits.map((t) => `${t.no}=${tokenPairs(t).map(([id, label]) => `${id}:${label}`).sort().join(",")}`),
    missing: quiet ? [] : uniq(s.tokens.filter((t) => t.state === "missing" && t.id === undefined && !(t.segment && heldSegments.has(t.segment))).map((t) => t.no)),
    held: quiet ? [] : [...heldSegments].filter((segment) => !ambiguousDone(segment)),
    hidden: complete ? [...s.selected].filter((id) => !byId.has(id)).map((id) => ({ id, label: s.labels.get(id) ?? id })) : [],
    unsure: s.unsure,
  };
}
