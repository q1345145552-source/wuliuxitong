/**
 * 没分柜的货不再显示 -1（2026-12-30，第二批：员工 / 管理员看的）自测。不连数据库、不连外网、不写文件。
 *
 * 老板 12-30：「你改吧，叫codex也一起审查」。第一批（客户看的）12-27 已上线，规矩只有一份：
 * packages/shared-types/display-tracking-no.ts 的五条；后台算好下发 displayTrackingNo，页面只认它。
 * 第二批改员工 / 管理员看的：装柜管理、尾端派送、扣货名单、报关资料、柜子派送清单、报错文字、运单管理 / 装柜候选搜 -1、尾端粘原单号。
 *
 * 盯住这几件事（每条都是「改回老写法就红」）：
 *  A 尾端粘贴：粘 -1 照旧勾；粘没分柜的原单号勾那张子单；真分柜的原单号不替员工挑、列出来；不按「-数字」猜；
 *    原单名下有子单（不在列表里也算）不自动勾原单；按原单号勾的用同一套规则再核（stillWhole）；带空格的号认整段、说不清的列出来
 *  A9～A17 粘贴勾选的整套状态（paste-session.ts，纯函数）：逐条对着 Codex 审查第 3 轮复现的场景 —— 等加载时改字又同号换一张、
 *    取消过的换个号勾回、加载完勾进半截号、改号 / 同号换单一号勾两张、原单拆出部分货、带空格的段后来说不清；提示跟着勾选走；列表不全不撤
 *  A18～A25 第 4 轮两家复现的变体：兄弟子单勾上不算确认过整票、手上不全时一号勾两张、等列表时取消又换个号勾回、
 *    「没加载出来」又好了时勾进半截号、按空格拆的在不全的列表上勾错 / 改字丢来历 / 先后不同结果不同、整段后来干净了按整段勾、勾着却不在列表里要列出来
 *  A26～A32 第 5 轮：改了号的那张勾回去不再替它占旧号、「取消这几张」那张换了一张回来不勾回、撤掉时没取消勾选的号要说一句、
 *    整段认出来的也记着那一段、说不清过 / 对上过的解析这一轮一直按它认、勾原单剩的货不算确认整票、列表不可信时哪些不能建
 *  A33～A44 第 6 轮、A45～A52 第 7 轮（员工勾上一张 ≠ 确认了全部货；列表在拉 / 不全时收到的也是证据）、A53～A55 第 8 轮（分成了几张按号记在会话里）、A56～A62 第 9 轮复查（那份记忆什么时候记、什么时候删）、A63～A65 第 10 次复查（员工记着的号挂在它名下等再比）：手上不全时认定过的解析照旧认（看到的冲突才说不清）、员工自己勾的也记它自己的号（等列表时按唛头全选、后来改了号不另勾）、
 *    只自己勾的那张也跟着记现在的号、「原来对上的那张变了」不被别的号压掉 / 解冻了也说、取消原单剩的货不盖掉整票那句、同一段写两遍、
 *    勾回原来那张只收提示不解冻、「说不清」按单子认、两处保险真跑
 *  B 尾端派送工作台（真组件）：列表、派送单、确认框写显示号；轨迹按显示号开；搜索两样号都认；勾选、提交照旧认 id；
 *    按原单号勾的：不再是整票 / 换了一张 / 不见了就撤、不悄悄勾回；列表在拉时不建；提交带「整票核对」；员工取消的、按唛头全选的、
 *    粘真号的各按各的来历；离开输入框字没改不重比；「清空已选」一起收掉；
 *    建单请求在路上锁住草稿、回来时勾选变了不重发；改派重发带原样的核对；扣货拦下的不弹改派；勾着却不在列表里的列出来（B26～B29）；
 *    请求在路上时列表拉回来勾选先不动、追加时几个会清草稿的入口锁住、列表不可信时带空格那段勾的不建 / 不重发、交后台核的变了不重发（B30～B33）；
 *    「先没勾」那几段在时不建也不重发、请求在路上时中间那份列表看到的说不清也记下、请求在路上不冒「建单会失败」（B35～B37）、回话落在「画了还没核」的空档里也拿最新的列表再核（B38）
 *  C 装柜管理页：柜子明细 / 卸柜框 / 红字 / 撤销名单写显示号；「← 原单号」不重复；原单下面那行写「整票已装」；候选输 -1 能筛到原单
 *  D 扣货：话里写显示号、日志照旧记真号；面板显示显示号，「重新核对」照旧拿真号；核对结果按唛头 + 母单并；名单上又挂着的那一票，
 *    比这次拉名单早的「可以放」作废删掉（手输框、核对过的那几行也不再冒出来）
 *    （面板真组件真跑：显示号缓存跟着名单走；核对、拉名单的回话乱序晚到也不写出过时的「可以放」、不把号改回 -1，D5 ⑦～⑯）
 *  E 报关资料：标题写「物流单号 X」、校验报错写显示号；显示号不进 source（不然老版本全成「货物已变化」）；
 *    装柜记录和家底在同一个只读快照里读（装柜、派送单那几处导出 / 明细也一样，H3）；老版本缺票名单照写真号
 *  F 轨迹弹窗：按子单号打开真分柜的子单，不写「分装：0个子单」
 *  G 后台报错文字：写显示号；撞号（M7）、已删的子单（M10）照旧写真号；「派送中」三个字不能丢
 *  H 运单管理两端：接口带子单号（只用来搜），筛选认它
 * 连库真跑见 test-child-no-display-2-db.ts。
 */
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never?connect_timeout=1";
process.env.NODE_ENV = "test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import { knownNumbers, matchPastedNumbers, shownNo, splitPasted, trackNoOf } from "../apps/web/src/modules/lastmile/display-no";
import {
  initialPaste, pasteChecks, pasteClear, pasteConfirm, pasteDropMany, pasteEdited, pasteListChanged, pasteNeedsFresh, pasteNotes, pasteSelectMany, pasteToggle,
  type PasteSession,
} from "../apps/web/src/modules/lastmile/paste-session";
import { buildLastmileWdGroups, filterLastmileWdGroups } from "../apps/web/src/modules/lastmile/viewModel";
import { productNamesLabel } from "../packages/shared-types/product-names";
import { heldMessage } from "../apps/api/src/modules/finance2-holds/gate";
import { doneResults, dropStaleReleases, latestResult, onHoldList } from "../apps/web/src/components/finance2/hold-results";
import { displayNoOr, displayNosForMessage } from "../apps/api/src/modules/shipments/display-tracking-no";
import { loadChildTrackingNosByParent } from "../apps/api/src/modules/shipments/child-tracking-nos";
import { parseForm, initialForm, type CustomsSource } from "../packages/shared-types/customs-sheet";

const ROOT = path.resolve(__dirname, "..");
const webRequire = createRequire(path.resolve(ROOT, "apps/web/package.json"));
const read = (rel: string) => fs.readFileSync(path.resolve(ROOT, rel), "utf8");
type Row = Record<string, any>;

const failures: string[] = [];
let ran = 0;
async function check(name: string, body: () => void | Promise<void>): Promise<void> {
  ran += 1;
  try {
    await body();
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failures.push(name);
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.log(`  ❌ ${name}\n     ${message.split("\n").slice(0, 10).join("\n     ")}`);
  }
}

/** 从 open（一个左括号）找到跟它配对的右括号，跳过字符串、模板字符串、注释 */
function balanced(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") { i = src.indexOf("\n", i); if (i < 0) break; continue; }
    if (ch === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i + 2) + 1; if (i <= 0) break; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === "\\") i++; continue; }
    if (ch === "(" || ch === "{" || ch === "[") depth++;
    else if (ch === ")" || ch === "}" || ch === "]") { depth--; if (depth === 0) return i; }
  }
  throw new Error(`括号没配上（从第 ${open} 个字开始）`);
}
/** 每一处 readSnapshot(…) 括号里那一整段（回调整个） */
function snapshotBlocks(src: string): string[] {
  const out: string[] = [];
  for (let at = src.indexOf("readSnapshot("); at >= 0; at = src.indexOf("readSnapshot(", at + 1)) {
    const open = at + "readSnapshot".length;
    out.push(src.slice(open, balanced(src, open) + 1));
  }
  return out;
}
/** 函数体（function 名字(…) 后面那对大括号里） */
function fnBody(src: string, name: string): string {
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `源码里没有 function ${name}`);
  const params = balanced(src, src.indexOf("(", at));
  const open = src.indexOf("{", params);
  return src.slice(open, balanced(src, open) + 1);
}

/** 运行时现转现加载（export-filter 引了带页面的组件，直接 import 会让脚本类型检查报「没开 jsx」，照第一批 test-child-no-display.ts） */
function loadModule(rel: string): Record<string, any> {
  const filename = path.resolve(ROOT, rel);
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const moduleObject = { exports: {} as Record<string, any> };
  vm.runInNewContext("(function(exports,require,module){" + output + "\n})", { console }, { filename })(
    moduleObject.exports, createRequire(filename), moduleObject,
  );
  return moduleObject.exports;
}

/* ─────────── 尾端派送工作台真组件：真 hooks 运行时（effect 真跑、改了状态再画一遍，照第一批 test-child-no-display.ts 的 createRuntime；
   审查第 1 轮 Codex：原来 useEffect 是空的，列表刷新以后那几条状态机根本没跑过）。只换 I/O ─────────── */
function workspace(opts: { shipments?: Row[]; orders?: Row[]; answers?: boolean[]; canUnsign?: boolean; replies?: Array<Row | Promise<Row>>; loading?: boolean; loadSetsLoading?: boolean; reloadTo?: Row }) {
  let cursor = 0; const slots: any[] = []; let queued: Array<() => void> = []; let dirty = false;
  const confirms: string[] = []; const toasts: string[] = []; const tracks: Row[] = []; const requests: Array<{ url: string; method: string; body: any }> = [];
  /** 页面叫了几次「重拉可派送运单」 */
  let loads = 0;
  /** 页面叫了几次「重拉派送单列表」 */
  let orderLoads = 0;
  const answers = [...(opts.answers ?? [])]; const replies = [...(opts.replies ?? [])];
  const same = (a?: any[], b?: any[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const react = {
    useState(init: any) {
      const i = cursor++; if (!(i in slots)) slots[i] = { v: typeof init === "function" ? init() : init };
      const rec = slots[i];
      return [rec.v, (v: any) => { const next = typeof v === "function" ? v(rec.v) : v; if (Object.is(next, rec.v)) return; rec.v = next; dirty = true; }];
    },
    useRef(v: any) { const i = cursor++; if (!(i in slots)) slots[i] = { v: { current: v } }; return slots[i].v; },
    useMemo(fn: () => any, deps?: any[]) { const i = cursor++; const rec = slots[i]; if (rec && deps && same(rec.deps, deps)) return rec.v; const v = fn(); slots[i] = { v, deps }; return v; },
    useEffect(fn: () => any, deps?: any[]) {
      const i = cursor++; const rec = slots[i];
      if (rec && deps && same(rec.deps, deps)) return;
      slots[i] = { deps, cleanup: rec?.cleanup, effect: true };
      queued.push(() => { const r = slots[i]; if (typeof r.cleanup === "function") r.cleanup(); r.cleanup = fn(); });
    },
  };
  const jsx = (type: any, props: any, key?: any) => ({ type, props: props ?? {}, key });
  const ctx = vm.createContext({ console, Error, Set, Map, Date, JSON, Promise, requestAnimationFrame: (fn: Function) => fn(),
    confirm: (message: string) => { confirms.push(message); assert.ok(answers.length > 0, `没想到会弹确认框：${message}`); return answers.shift(); } });
  function load(file: string): any {
    const mod = { exports: {} };
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    vm.runInContext(`(function(require,module,exports){${code}\n})`, ctx, { filename: file })((name: string) => {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name.endsWith("core-api")) return { apiBaseUrl: () => "http://fixture", authHeaders: () => ({}),
        fetchWithSession: async (url: string, init: Row = {}) => {
          requests.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined });
          // 回话可以先不回来（给一个 Promise）：测「请求在路上」那一段（Codex 审查第 4 轮第 6 条）
          const r = await replies.shift(); assert.ok(r, `没想到会发请求：${init.method ?? "GET"} ${url}`);
          // 页面会先复制一份回话读原因码（data.reason），再交给 parseApiResponse
          return { ...r, clone: () => ({ json: async () => ({ code: r.status === 200 ? "OK" : "VALIDATION_ERROR", message: r.message, data: r.data }) }) };
        },
        parseApiResponse: async (r: Row) => { if (r.status !== 200) throw new Error(r.message); return r.data; } };
      if (name === "./viewModel") return load(path.resolve(path.dirname(file), "viewModel.ts"));
      if (name === "./display-no") return load(path.resolve(path.dirname(file), "display-no.ts"));
      if (name === "./paste-session") return load(path.resolve(path.dirname(file), "paste-session.ts"));
      if (name.endsWith("request-gate")) return { createRequestGate: () => ({ begin: () => 1, isCurrent: () => true }) };
      if (name.endsWith("ShipmentTrackModal")) return { openShipmentTrack: (arg: Row) => { tracks.push(arg); } };
      if (name.endsWith("exportDispatchWorkbooks")) return { downloadLastmileCustomerWorkbook: () => { throw Error("没想到会导出"); } };
      if (name.endsWith("Finance2HoldPanel")) return { Finance2HoldPanel: () => null };
      if (name.endsWith("image-compress")) return { compressImageForUpload: () => { throw Error("没想到会压图"); } };
      if (name.endsWith("shared-types/sign-photos")) return load(path.resolve(path.dirname(file), name + ".ts"));
      if (name.endsWith("layout/SearchingState")) return load(path.resolve(path.dirname(file), name + ".tsx"));
      throw Error(`没备桩的 import：${name}`);
    }, mod, mod.exports);
    return mod.exports;
  }
  const Component = load(path.resolve(ROOT, "apps/web/src/modules/lastmile/LastmileDispatchWorkspace.tsx")).default;
  let props: Row = { lmOrderList: opts.orders ?? [], lmShipments: opts.shipments ?? [], onToast: (s: string) => toasts.push(s),
    // loadSetsLoading：跟真的父页面一样，一叫重拉就把「在拉」打开（下一次画页面生效；Codex 审查第 7 轮第 9 条）
    // reloadTo：重拉一叫就回来了（下一次画页面就是这份）
    onReloadOrders: () => { orderLoads += 1; }, onLoadShipments: () => { loads += 1; if (opts.loadSetsLoading) props = { ...props, shipmentsLoading: true }; if (opts.reloadTo) props = { ...props, ...opts.reloadTo }; },
    canUnsign: opts.canUnsign === true, shipmentsLoading: opts.loading === true };
  let tree: any = null;
  /** 画了、还没跑的 effect（renderOnly 留下的）：下次 flush 先补跑 */
  let deferred: Array<() => void> = [];
  /** 卸掉了（整柜那一页切页签会卸）：effect 的收尾都跑过，以后不再画 */
  let unmounted = false;
  /** 画一遍、跑 effect；状态变了就再画，直到不变（React 也是这样收敛的） */
  const flush = () => {
    if (unmounted) return tree;
    const late = deferred; deferred = []; late.forEach((e) => e());
    let n = 0;
    do {
      cursor = 0; dirty = false; queued = []; tree = Component(props);
      const run = queued; queued = []; run.forEach((e) => e());
      if (++n > 50) throw new Error("一直在重画，停不下来（effect 互相触发）");
    } while (dirty);
    return tree;
  };
  flush();
  const nodes = (t: any): any[] => Array.isArray(t) ? t.flatMap(nodes) : t && typeof t === "object" ? (typeof t.type === "function" ? nodes(t.type(t.props)) : [t, ...nodes(t.props?.children)]) : [];
  const text = (t: any): string => Array.isArray(t) ? t.map(text).join("") : t && typeof t === "object" ? (typeof t.type === "function" ? text(t.type(t.props)) : text(t.props?.children)) : t == null || typeof t === "boolean" ? "" : String(t);
  const all = () => nodes(tree);
  const button = (pattern: RegExp) => { const node = all().find((n) => n.type === "button" && pattern.test(text(n))); assert.ok(node, `找不到按钮 ${pattern}`); return node; };
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r)); flush(); };
  const submitButton = () => all().find((n) => n.type === "button" && String(n.props.onClick).includes("submitDispatch"));
  const area = () => { const node = all().find((n) => n.type === "textarea"); assert.ok(node, "粘贴框"); return node; };
  return {
    confirms, toasts, tracks, requests, nodes: all, text: () => text(tree), node: (t: any) => text(t), button, settle, flush, submitButton,
    loads: () => loads,
    orderLoads: () => orderLoads,
    /** 卸掉工作台：跑每个 effect 的收尾，以后不再画（真 React 卸掉以后改状态也不画） */
    unmount() { unmounted = true; for (const r of slots) if (r?.effect && typeof r.cleanup === "function") r.cleanup(); },
    /** 「本趟已选 N 票运单」里的 N（勾着、但这份列表里没有的那几张也算） */
    selectedCount() {
      const sum = all().find((n) => String(n.props?.className ?? "") === "lastmile-create-summary"); assert.ok(sum, "已选几票");
      return Number(text(nodes(sum).find((x: any) => x.type === "strong")));
    },
    /** 换一份可派送运单（后台刷新、员工点「重新加载」）：画一遍、跑 effect */
    setProps(next: Row) { props = { ...props, ...next }; flush(); },
    /** 换一份可派送运单、只画不跑 effect：真浏览器里画面和 effect 之间有空档（effect 排在后面的任务里），回话可能正好落在这中间；下次 flush 再补跑 */
    renderOnly(next: Row) { props = { ...props, ...next }; cursor = 0; dirty = false; queued = []; tree = Component(props); deferred.push(...queued); queued = []; },
    async openCreate() { await button(/^创建 WD/).props.onClick(); flush(); },
    type(value: string) { area().props.onChange({ target: { value } }); flush(); },
    /** 离开粘贴框 */
    blur() { area().props.onBlur(); flush(); },
    /** 光标点进粘贴框 */
    focus() { area().props.onFocus(); flush(); },
    clickMatch() { button(/匹配并勾选/).props.onClick(); flush(); },
    /** 浏览器里的真实顺序：打字 → 点按钮时先离开粘贴框 → 再点「匹配并勾选」（Codex 审查第 2 轮：原来没走失焦） */
    paste(value: string) { this.type(value); this.blur(); this.clickMatch(); },
    /** 按唛头快速全选 */
    quickClient(mark: string) { button(new RegExp(`^${mark}$`)).props.onClick(); flush(); },
    clearSelected() { const b = button(/^清空已选$/); assert.equal(b.props.disabled, false, "「清空已选」是灰的"); b.props.onClick(); flush(); },
    search(value: string) {
      const input = all().find((n) => n.type === "input" && n.props.placeholder === "运单号 / 唛头 / 品名 / 地址"); assert.ok(input, "搜索框");
      input.props.onChange({ target: { value } }); flush();
    },
    /** 可派送列表：每一行 [勾没勾, 粗体写的号] */
    options() {
      return all().filter((n) => n.type === "label" && String(n.props.className ?? "").includes("lastmile-shipment-option"))
        .map((n) => { const inner = nodes(n); return { checked: inner.find((x) => x.type === "input")?.props.checked === true, no: text(inner.find((x) => x.type === "strong")) }; });
    },
    /** 点列表上写着这个号的那一行的勾 */
    toggle(no: string) {
      const row = all().find((n) => n.type === "label" && String(n.props.className ?? "").includes("lastmile-shipment-option") && text(nodes(n).find((x) => x.type === "strong")) === no);
      assert.ok(row, `列表上没有 ${no}`);
      nodes(row).find((x) => x.type === "input").props.onChange(); flush();
    },
    checked() { return this.options().filter((o) => o.checked).map((o) => o.no); },
    alert(kind: "note" | "error") { return all().filter((n) => String(n.props?.className ?? "").includes(`lastmile-alert--${kind}`)).map((n) => text(n)).join(" / "); },
  };
}

/* ─────────── 扣货名单面板真组件：同一套真 hooks 运行时（Codex 审查第 2 轮：原来只靠源码正则和纯函数，
   把显示号缓存整个关掉也照样全绿）。只换 I/O：拉名单、重新核对按顺序吐预备好的回话；定时器只记下不跑，tick() 手动轮一次 ─────────── */
function holdPanel(opts: { statuses: Array<Row | Promise<Row>>; rechecks?: Array<Row | Promise<Row>>; refreshes?: Array<Row | Promise<Row>>; role?: string }) {
  let cursor = 0; const slots: any[] = []; let queued: Array<() => void> = []; let dirty = false;
  const statuses = [...opts.statuses]; const rechecks = [...(opts.rechecks ?? [])]; const refreshes = [...(opts.refreshes ?? [])]; const asked: string[] = []; const timers: Array<() => void> = [];
  /** 现在还活着的轮询（clearInterval 真删，第 18 轮 Codex 建议 4：原来只数排过几次，卸掉时不清定时器也照不出来） */
  const active = new Map<number, () => void>();
  /** 拉过几次名单 */
  let fetched = 0;
  /** 「立即更新名单」发过几次 */
  let refreshed = 0;
  const same = (a?: any[], b?: any[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const memo = (fn: () => any, deps?: any[]) => { const i = cursor++; const rec = slots[i]; if (rec && deps && same(rec.deps, deps)) return rec.v; const v = fn(); slots[i] = { v, deps }; return v; };
  const react = {
    useState(init: any) {
      const i = cursor++; if (!(i in slots)) slots[i] = { v: typeof init === "function" ? init() : init };
      const rec = slots[i];
      return [rec.v, (v: any) => { const next = typeof v === "function" ? v(rec.v) : v; if (Object.is(next, rec.v)) return; rec.v = next; dirty = true; }];
    },
    useRef(v: any) { const i = cursor++; if (!(i in slots)) slots[i] = { v: { current: v } }; return slots[i].v; },
    useCallback(fn: any, deps?: any[]) { return memo(() => fn, deps); },
    useEffect(fn: () => any, deps?: any[]) {
      const i = cursor++; const rec = slots[i];
      if (rec && deps && same(rec.deps, deps)) return;
      slots[i] = { deps, cleanup: rec?.cleanup, effect: true };
      queued.push(() => { const r = slots[i]; if (typeof r.cleanup === "function") r.cleanup(); r.cleanup = fn(); });
    },
  };
  const jsx = (type: any, props: any, key?: any) => ({ type, props: props ?? {}, key });
  const ctx = vm.createContext({ console, Error, Set, Map, Date, JSON, Promise,
    window: { setInterval: (fn: () => void) => { timers.push(fn); active.set(timers.length, fn); return timers.length; }, clearInterval: (id: number) => { active.delete(id); }, setTimeout: () => 0, addEventListener() {}, removeEventListener() {} },
    document: { visibilityState: "visible" } });
  const dir = path.resolve(ROOT, "apps/web/src/components/finance2");
  function load(file: string): any {
    const mod = { exports: {} };
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    vm.runInContext(`(function(require,module,exports){${code}\n})`, ctx, { filename: file })((name: string) => {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name.endsWith("auth/auth-session")) return { getOptionalSession: () => ({ role: opts.role ?? "staff" }) };
      if (name === "./hold-results") return load(path.resolve(dir, "hold-results.ts"));
      if (name.endsWith("services/finance2-holds-api")) return {
        FINANCE2_HOLD_EVENT: "finance2-hold-blocked",
        fetchFinance2HoldStatus: async () => { fetched += 1; const next = statuses.shift(); assert.ok(next, "没想到会再拉一次名单"); return next; },
        recheckFinance2Hold: async (no: string) => { asked.push(no); const next = rechecks.shift(); assert.ok(next, `没想到会核对 ${no}`); return next; },
        refreshFinance2HoldList: async () => { refreshed += 1; const next = await refreshes.shift(); assert.ok(next, "没想到会更新名单"); if (next.fail) throw Error(String(next.fail)); return next; },
        fetchFinance2ObserveLog: async () => { throw Error("没想到会拉试运行记录"); },
      };
      throw Error(`没备桩的 import：${name}`);
    }, mod, mod.exports);
    return mod.exports;
  }
  const Panel = load(path.resolve(dir, "Finance2HoldPanel.tsx")).Finance2HoldPanel;
  let tree: any = null;
  const flush = () => {
    let n = 0;
    do {
      cursor = 0; dirty = false; queued = []; tree = Panel({});
      const run = queued; queued = []; run.forEach((e) => e());
      if (++n > 50) throw new Error("一直在重画，停不下来（effect 互相触发）");
    } while (dirty);
  };
  flush();
  const nodes = (t: any): any[] => Array.isArray(t) ? t.flatMap(nodes) : t && typeof t === "object" ? [t, ...nodes(t.props?.children)] : [];
  const text = (t: any): string => Array.isArray(t) ? t.map(text).join("") : t && typeof t === "object" ? text(t.props?.children) : t == null || typeof t === "boolean" ? "" : String(t);
  /** 卸掉了：effect 的收尾都跑过，以后不再画 */
  let gone = false;
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r)); if (!gone) flush(); };
  return {
    asked, settle, text: () => text(tree),
    /** 卸掉面板（员工端、管理员端切到别的菜单，尾端派送整块不画，这一块跟着卸） */
    unmount() { gone = true; for (const r of slots) if (r?.effect && typeof r.cleanup === "function") r.cleanup(); },
    /** 一共排过几次轮询 */
    timerCount: () => timers.length,
    /** 现在还活着的轮询有几个 */
    activeTimers: () => active.size,
    refreshCount: () => refreshed,
    /** 拉过几次名单（拉多了夹具会抛「没想到会再拉一次名单」，可那一下在面板里被接住了，只能数） */
    fetchCount: () => fetched,
    button(pattern: RegExp) { const node = nodes(tree).find((n) => n.type === "button" && pattern.test(text(n))); assert.ok(node, `找不到按钮 ${pattern}`); return node; },
    /** 同名按钮里最后一个（手输框旁边那个「重新核对」在名单那几行后面） */
    lastButton(pattern: RegExp) { const found = nodes(tree).filter((n) => n.type === "button" && pattern.test(text(n))); assert.ok(found.length > 0, `找不到按钮 ${pattern}`); return found[found.length - 1]; },
    /** 在「输运单号重新核对」框里打字 */
    typeManual(value: string) {
      const input = nodes(tree).find((n) => n.type === "input" && n.props.placeholder === "输运单号重新核对"); assert.ok(input, "手输框");
      input.props.onChange({ target: { value } }); flush();
    },
    /** 轮询定时器到点了：再拉一次名单 */
    async tick() { assert.ok(timers.length > 0, "没排轮询"); timers[timers.length - 1](); await settle(); },
  };
}

async function main(): Promise<void> {
  console.log("没分柜的货不显示 -1（第二批：员工 / 管理员）自测");

  /* ─────────── A 尾端粘贴比对（纯函数） ─────────── */
  // X = 没分柜（一张子单、显示原单号、核过的原单号是 X）；Y = 真分柜（两张）；Z = 真分柜但只有一张在列表里；P = 原单自己还剩货又有两张子单；N = 没拆过的
  const cands = [
    { id: "x1", trackingNo: "X-1", displayTrackingNo: "X", familyParentTrackingNo: "X" },
    { id: "y1", trackingNo: "Y-1", displayTrackingNo: "Y-1", familyParentTrackingNo: "Y" },
    { id: "y2", trackingNo: "Y-2", displayTrackingNo: "Y-2", familyParentTrackingNo: "Y" },
    { id: "z2", trackingNo: "Z-2", displayTrackingNo: "Z-2", familyParentTrackingNo: "Z" },
    { id: "p", trackingNo: "P", displayTrackingNo: "P" },
    { id: "p1", trackingNo: "P-1", displayTrackingNo: "P-1", familyParentTrackingNo: "P" },
    { id: "p2", trackingNo: "P-2", displayTrackingNo: "P-2", familyParentTrackingNo: "P" },
    { id: "n", trackingNo: "N", displayTrackingNo: "N" },
    { id: "jl", trackingNo: "JL20260701-3053", displayTrackingNo: "JL20260701-3053" },
    // 挂错订单的脏子单：记着 D 的号，后台没核过（不给 familyParentTrackingNo）
    { id: "d9", trackingNo: "D-9", displayTrackingNo: "D-9", familyParentTrackingNo: null },
  ];
  const own = (id: string, no: string) => ({ id, no, how: "own" });
  const whole = (id: string, no: string) => ({ id, no, how: "shown" });
  await check("A1 粘子单号照旧勾它（柜子派送清单、老打印件是 -1）；粘没分柜的原单号（箱子标签上的号）勾那张子单、记下是按原单号整票勾的；同一个号粘两遍只算一次", () => {
    assert.deepEqual(matchPastedNumbers(["X-1"], cands), { picks: [own("x1", "X-1")], split: [], missing: [] });
    assert.deepEqual(matchPastedNumbers(["X", "X"], cands), { picks: [whole("x1", "X")], split: [], missing: [] });
    assert.deepEqual(matchPastedNumbers(["X", "X-1", "N"], cands).picks, [whole("x1", "X"), own("x1", "X-1"), own("n", "N")]);
  });
  await check("A2 真分柜的原单号：不自动勾，列出可派送的那几张（排好序）；只有一张在列表里也不替员工挑", () => {
    assert.deepEqual(matchPastedNumbers(["Y"], cands), { picks: [], split: [{ no: "Y", children: ["Y-1", "Y-2"] }], missing: [] });
    assert.deepEqual(matchPastedNumbers(["Z"], cands).split, [{ no: "Z", children: ["Z-2"] }]);
    assert.deepEqual(matchPastedNumbers(["Y-2"], cands).picks, [own("y2", "Y-2")]);
  });
  await check("A3 原单自己还剩货、又有可派送的子单（线上 12-30 有 2 票）：不再只勾原单，列出原单剩的货和每张子单让员工挑（Codex 审查第 1 轮）", () => {
    assert.deepEqual(matchPastedNumbers(["P"], cands), { picks: [], split: [{ no: "P", children: ["P（原单剩的货）", "P-1", "P-2"] }], missing: [] });
    assert.deepEqual(matchPastedNumbers(["P-1"], cands).picks, [own("p1", "P-1")], "粘子单号照旧勾");
  });
  await check("A3b 原单名下有子单、子单不在可派送列表里（还没到泰国仓）：也不自动勾原单，写明「原单剩的货」让员工自己勾；后台没说分过的照常勾（Codex 审查第 2 轮）", () => {
    const list = [{ id: "h", trackingNo: "H", displayTrackingNo: "H", hasChildren: true }, { id: "k", trackingNo: "K", displayTrackingNo: "K", hasChildren: false }, { id: "o", trackingNo: "O" }];
    assert.deepEqual(matchPastedNumbers(["H", "K", "O"], list), { picks: [own("k", "K"), own("o", "O")], split: [{ no: "H", children: ["H（原单剩的货）"] }], missing: [] });
  });
  await check("A4 数据前后对不上（翻页拿的时候正好在装卸柜：一张显示原单号、另一张又显示自己的号）、两张都显示原单号、显示原单号却没核过原单号：都不自动勾", () => {
    const odd = [{ id: "a1", trackingNo: "Q-1", displayTrackingNo: "Q", familyParentTrackingNo: "Q" }, { id: "a2", trackingNo: "Q-2", displayTrackingNo: "Q-2", familyParentTrackingNo: "Q" }];
    assert.deepEqual(matchPastedNumbers(["Q"], odd), { picks: [], split: [{ no: "Q", children: ["Q-1", "Q-2"] }], missing: [] });
    const twin = [{ id: "b1", trackingNo: "R-1", displayTrackingNo: "R", familyParentTrackingNo: "R" }, { id: "b2", trackingNo: "R-2", displayTrackingNo: "R", familyParentTrackingNo: "R" }];
    assert.deepEqual(matchPastedNumbers(["R"], twin).picks, []);
    assert.deepEqual(matchPastedNumbers(["S"], [{ id: "s1", trackingNo: "S-1", displayTrackingNo: "S" }]), { picks: [], split: [{ no: "S", children: ["S-1"] }], missing: [] });
    // 原单自己也在列表里、子单又显示原单号（不该有）：不勾
    assert.deepEqual(matchPastedNumbers(["T"], [{ id: "t", trackingNo: "T" }, { id: "t1", trackingNo: "T-1", displayTrackingNo: "T", familyParentTrackingNo: "T" }]).picks, []);
  });
  await check("A5 不按「-数字」猜父子、脏子单不冒充：粘 D 不会说「D 分成了 D-9」；原单号本身带横杠的照常；大小写不忽略；老后端（不给显示号、不给核过的原单号）粘原单号照原来说没找到", () => {
    assert.deepEqual(matchPastedNumbers(["D", "JL20260701", "x"], cands).missing, ["D", "JL20260701", "x"]);
    assert.deepEqual(matchPastedNumbers(["JL20260701-3053"], cands).picks, [own("jl", "JL20260701-3053")]);
    assert.deepEqual(matchPastedNumbers(["X"], [{ id: "x1", trackingNo: "X-1" }]), { picks: [], split: [], missing: ["X"] });
  });
  await check("A6 写哪个号：显示号优先，没有就写自己的号、再没有写内部 id；轨迹按显示号开", () => {
    assert.equal(shownNo({ trackingNo: "X-1", displayTrackingNo: "X" }), "X");
    assert.equal(shownNo({ trackingNo: "X-1" }), "X-1");
    assert.equal(shownNo({ shipmentId: "s_1" }), "s_1");
    assert.equal(trackNoOf({ trackingNo: "X-1", displayTrackingNo: "X" }), "X");
    assert.equal(trackNoOf({ trackingNo: "Y-1", displayTrackingNo: "Y-1" }), "Y-1");
    assert.equal(trackNoOf({ trackingNo: "Y-1" }), "Y-1");
  });
  await check("A7 号本身带空格（线上有「SEA -JL2026xxxx-xx」这种这种）：整段是号就当一个号；整段和拆开的半截都是号、中间连着几截是个带空格的号、空白压完对上好几张 → 说不清、不勾；都不是号照原来按空格拆；逗号、换行照旧分开（Codex 审查第 1、2 轮）", () => {
    const list = [
      { id: "w1", trackingNo: "SEA -JL1-1", displayTrackingNo: "SEA -JL1", familyParentTrackingNo: "SEA -JL1" },
      { id: "a", trackingNo: "YW001 YW002" }, { id: "b", trackingNo: "YW001" }, { id: "c", trackingNo: "YW002" },
      { id: "ab", trackingNo: "AB 01" }, { id: "n", trackingNo: "N" },
      { id: "m1", trackingNo: "M  1" }, { id: "m2", trackingNo: "M 1" },
    ];
    const known = knownNumbers(list);
    assert.deepEqual(known.get("SEA -JL1"), ["SEA -JL1"], "显示号、核过的原单号也算认得的号，同一个号只记一次");
    assert.deepEqual(known.get("M 1"), ["M  1", "M 1"], "空白压完撞上的两个都记着");
    assert.deepEqual(splitPasted("SEA -JL1", known), { numbers: ["SEA -JL1"], ambiguous: [] });
    assert.deepEqual(splitPasted("SEA\t -JL1, X-1\nY-2  Z", known), { numbers: ["SEA -JL1", "X-1", "Y-2", "Z"], ambiguous: [] }, "空白压成一个再比；整段不是号的照原来拆");
    assert.deepEqual(splitPasted("YW001 YW002", known), { numbers: [], ambiguous: ["YW001 YW002"] }, "整段和半截都是号");
    assert.deepEqual(splitPasted("YW001, YW002", known), { numbers: ["YW001", "YW002"], ambiguous: [] }, "用逗号分开的照常是两个号");
    assert.deepEqual(splitPasted("AB 01 N", known), { numbers: [], ambiguous: ["AB 01 N"] }, "整段不是号、前两截连起来是个带空格的号：不能拆成 AB、01、N（N 会勾错）");
    assert.deepEqual(splitPasted("M 1", known), { numbers: ["M 1"], ambiguous: [] }, "原样写法只对得上一张：就是它");
    assert.deepEqual(splitPasted("M\t1", known), { numbers: [], ambiguous: ["M\t1"] }, "空白压完对上两张：说不清");
    // 认得的号有三截（A B C）：粘「A B C D」—— 中间连着三截是个号，说不清；只认两截的话会拆成四个号去比
    assert.deepEqual(splitPasted("A B C D", knownNumbers([{ id: "t", trackingNo: "A B C" }])), { numbers: [], ambiguous: ["A B C D"] });
    const m = matchPastedNumbers(splitPasted("SEA -JL1", known).numbers, list);
    assert.deepEqual(m.picks, [whole("w1", "SEA -JL1")]);
  });
  await check("A8 按原单号勾的那张还算不算整票（列表变了再核，paste-session 的 revalidate，Codex 审查第 2 轮）：还是那一张、还是整票才留；原单又有货、分出第二张、原单自己又出现、那张不见了、同号换成另一张（卸了重装）都撤", () => {
    const x1 = { id: "x1", trackingNo: "X-1", displayTrackingNo: "X", familyParentTrackingNo: "X" };
    const start = pasteConfirm(initialPaste(), "X", "click", [x1], { loading: false, error: "", stale: false });
    assert.deepEqual([...pasteListChanged(start, [x1], { loading: false, error: "", stale: false }).selected], ["x1"]);
    for (const [why, list] of [
      ["原单又有货（显示号变回 -1）", [{ ...x1, displayTrackingNo: "X-1" }]],
      ["分出第二张", [{ ...x1, displayTrackingNo: "X-1" }, { id: "x2", trackingNo: "X-2", displayTrackingNo: "X-2", familyParentTrackingNo: "X" }]],
      ["原单自己又出现、子单数据还没跟上", [x1, { id: "xp", trackingNo: "X", displayTrackingNo: "X", hasChildren: true }]],
      ["那张不见了", []],
      ["同号换成另一张", [{ ...x1, id: "x1b" }]],
    ] as const) {
      const after = pasteListChanged(start, list as any, { loading: false, error: "", stale: false });
      assert.deepEqual([...after.selected], [], why);
      assert.deepEqual(pasteNotes(after, list as any).revoked, ["X"], why);
    }
  });

  /* ─────────── A9～A17 粘贴勾选的整套状态（paste-session.ts，纯函数）：逐条对着 Codex 审查第 3 轮复现的场景 ─────────── */
  const ok = (over: { loading?: boolean; error?: string; stale?: boolean } = {}) => ({ loading: false, error: "", stale: false, ...over });
  const cand = (id: string, trackingNo: string, displayTrackingNo?: string, familyParentTrackingNo?: string | null, hasChildren?: boolean) =>
    ({ id, trackingNo, displayTrackingNo, familyParentTrackingNo, hasChildren });
  const sel = (s: PasteSession) => [...s.selected].sort();
  await check("A9 列表在拉时改了框里的字再确认、拉完正好同号换了一张：先核旧的（撤掉）再比等着的那段 —— 新的那张不会被悄悄勾上，提交也不带它（Codex 审查第 3 轮第 1 条）", () => {
    const before = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    const after = [cand("new_x1", "X-1", "X", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X", "click", before, ok());
    assert.deepEqual(sel(s), ["x1"]);
    s = pasteEdited(s, "X,N");
    s = pasteConfirm(s, "X,N", "blur", before, ok({ loading: true }));
    assert.equal(pasteNotes(s, before).pending, true);
    s = pasteListChanged(s, after, ok());
    assert.deepEqual(sel(s), ["n"], "旧的撤了、新的没勾");
    assert.deepEqual(pasteChecks(s), [{ shipmentId: "n", trackingNo: "N", how: "own" }]);
    assert.deepEqual(pasteNotes(s, after).revoked, ["X"]);
  });
  await check("A10 员工取消过的票：同时粘了原单号和子单号的、按唛头全选过的，取消以后那张单上绑过的号都记成取消过 —— 卸了重装同号换一张，自动重比也不勾回；员工自己点「匹配并勾选」才勾（Codex 审查第 3 轮第 2 条）", () => {
    const L1 = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    const L2 = [cand("x1b", "X-1", "X", "X"), cand("n", "N", "N")];
    let a = pasteConfirm(initialPaste(), "X,X-1,NOPE", "click", L1, ok());
    a = pasteToggle(a, "x1", L1);
    a = pasteListChanged(a, L2, ok());
    assert.deepEqual(sel(a), [], "路径 A：原单号、子单号都粘了");
    a = pasteConfirm(pasteEdited(a, "X,X-1,NOPE"), "X,X-1,NOPE", "blur", L2, ok());
    assert.deepEqual(sel(a), [], "改了字离开输入框再比：两个号都记着取消过，换了一张同号的也不勾");
    assert.deepEqual(pasteNotes(a, L2).skipped, ["X", "X-1"]);
    let b = pasteConfirm(initialPaste(), "X,NOPE", "click", L1, ok());
    b = pasteSelectMany(b, ["x1", "n"], L1);
    b = pasteToggle(b, "x1", L1);
    b = pasteListChanged(b, L2, ok());
    assert.deepEqual(sel(b), ["n"], "路径 B：按唛头全选以后再取消");
    b = pasteConfirm(b, "X,NOPE", "click", L2, ok());
    assert.deepEqual(sel(b), ["n", "x1b"]);
  });
  await check("A11 列表在拉时改了框里的字：照样等着、等的是框里最新的字（2026-12-25 定的；框清空了就不等）；拉完那一刻员工还在框里打字就先不比 —— 不拿正在打的半截号去比，离开框按那时候的字比（Codex 审查第 3 轮第 3 条）", () => {
    const L = [cand("n", "N", "N"), cand("x", "X", "X"), cand("x2", "X2", "X2")];
    let s = pasteConfirm(initialPaste(), "N", "blur", [], ok({ loading: true }));
    s = pasteEdited(s, "X");
    assert.equal(pasteNotes(s, []).pending, true, "改了字照样等着");
    s = pasteListChanged(s, L, ok(), true);
    assert.deepEqual(sel(s), [], "拉完那一刻还在框里打字：半截的 X 不勾");
    assert.equal(pasteNotes(s, L).pending, false);
    s = pasteEdited(s, "X2");
    s = pasteConfirm(s, "X2", "blur", L, ok());
    assert.deepEqual(sel(s), ["x2"], "离开框按那时候的字比");
    let t = pasteConfirm(initialPaste(), "N", "blur", [], ok({ loading: true }));
    t = pasteEdited(t, "X2");
    t = pasteListChanged(t, L, ok(), false);
    assert.deepEqual(sel(t), ["x2"], "改完已经离开框：拉完按框里最新的字比");
    let u = pasteConfirm(initialPaste(), "N", "blur", [], ok({ loading: true }));
    u = pasteEdited(u, "  ");
    assert.equal(pasteNotes(u, []).pending, false, "框清空了就不等了");
  });
  await check("A12 已经对上的号不再拿去对别的单：原来那张改了号、另一张改成这个号 → 撤掉、不一号勾两张；粘子单号以后卸了重装同号换一张也一样（Codex 审查第 3 轮第 4 条）", () => {
    const renamed = [cand("n", "B", "B"), cand("n2", "N", "N")];
    let s = pasteConfirm(initialPaste(), "N,NOPE", "click", [cand("n", "N", "N")], ok());
    s = pasteListChanged(s, renamed, ok());
    assert.deepEqual(sel(s), []);
    assert.deepEqual(pasteNotes(s, renamed).revoked, ["N"]);
    let t = pasteConfirm(initialPaste(), "X-1,NOPE", "click", [cand("x1", "X-1", "X-1", "X")], ok());
    t = pasteListChanged(t, [cand("x1b", "X-1", "X-1", "X")], ok());
    assert.deepEqual(sel(t), []);
    assert.deepEqual(pasteChecks(t), []);
  });
  await check("A13 按自己的号勾的原单，后来拆出了一部分货（名下有了子单）：撤掉；提交时这种也交给后台在锁里再核；员工自己勾的不核、不交（Codex 审查第 3 轮第 5 条）", () => {
    const split = [cand("p", "P", "P", undefined, true)];
    let s = pasteConfirm(initialPaste(), "P", "click", [cand("p", "P", "P", undefined, false)], ok());
    assert.deepEqual(pasteChecks(s), [{ shipmentId: "p", trackingNo: "P", how: "own" }]);
    s = pasteListChanged(s, split, ok());
    assert.deepEqual(sel(s), []);
    assert.deepEqual(pasteNotes(s, split).revoked, ["P"]);
    let m = pasteSelectMany(initialPaste(), ["p"], [cand("p", "P", "P")]);
    m = pasteListChanged(m, split, ok());
    assert.deepEqual(sel(m), ["p"]);
    assert.deepEqual(pasteChecks(m), []);
    // 粘贴勾上以后员工又按唛头全选（算点名要的）：那张从列表里没了，也不核、不撤，不冒「已经取消勾选」（它还勾着）
    let q = pasteConfirm(initialPaste(), "X", "click", [cand("x1", "X-1", "X", "X")], ok());
    q = pasteSelectMany(q, ["x1"], [cand("x1", "X-1", "X", "X")]);
    q = pasteListChanged(q, [cand("n", "N", "N")], ok());
    assert.deepEqual(sel(q), ["x1"]);
    assert.deepEqual(pasteNotes(q, [cand("n", "N", "N")]).revoked, [], "员工自己勾的：不说已经取消勾选");
  });
  await check("A14 带空格的号：当初按空格拆开勾上的半截，列表后来认得整段了 → 撤掉、这段改说说不清；当初就说不清的，列表怎么变都不自动换一种拆法去勾（Codex 审查第 3 轮第 6 条）", () => {
    let s = pasteConfirm(initialPaste(), "AB 01", "click", [cand("ab", "AB", "AB")], ok());
    assert.deepEqual(sel(s), ["ab"]);
    assert.deepEqual(pasteNotes(s, [cand("ab", "AB", "AB")]).missing, ["01"]);
    const full = [cand("ab", "AB", "AB"), cand("w", "AB 01", "AB 01")];
    s = pasteListChanged(s, full, ok());
    assert.deepEqual(sel(s), [], "半截的 AB 撤了");
    const n = pasteNotes(s, full);
    assert.deepEqual([n.ambiguous, n.revoked, n.missing], [["AB 01"], ["AB"], []]);
    const three = [cand("ab", "AB", "AB"), cand("o", "01", "01"), cand("w", "AB 01", "AB 01")];
    let t = pasteConfirm(initialPaste(), "AB 01", "click", three, ok());
    assert.deepEqual(sel(t), []);
    t = pasteListChanged(t, three.slice(0, 2), ok());
    assert.deepEqual(sel(t), [], "整段那张没了也不自动拆开勾 AB、01");
    assert.deepEqual(pasteNotes(t, three.slice(0, 2)).ambiguous, ["AB 01"]);
  });
  await check("A15 提示跟着勾选走：员工自己勾回去、按唛头全选勾上的，「已经取消勾选」「没再勾上」两句里不再写它；自己勾的不交后台再核（两家审查第 3 轮）", () => {
    const L = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    const partial = [cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X", "click", L, ok());
    s = pasteListChanged(s, partial, ok());
    assert.deepEqual(pasteNotes(s, partial).revoked, ["X"]);
    s = pasteToggle(s, "x1", partial);
    assert.deepEqual(pasteNotes(s, partial).revoked, [], "自己勾回去了");
    assert.deepEqual(pasteChecks(s), []);
    let t = pasteConfirm(initialPaste(), "X, N", "click", L, ok());
    t = pasteToggle(t, "x1", L);
    t = pasteEdited(t, "N, X");
    t = pasteConfirm(t, "N, X", "blur", L, ok());
    assert.deepEqual(pasteNotes(t, L).skipped, ["X"]);
    t = pasteSelectMany(t, ["x1", "n"], L);
    assert.deepEqual(pasteNotes(t, L).skipped, []);
  });
  await check("A16 手上这份不全（报错但拿到一部分 / 可能是旧的）：勾上的那张不在这份里不算它没了、不撤；在这份里但已经不是整票的照撤；拉全了还没有才撤（dsh 审查第 3 轮）", () => {
    const L = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X, N", "click", L, ok());
    s = pasteListChanged(s, [cand("n", "N", "N")], ok({ error: "超过上限" }));
    assert.deepEqual(sel(s), ["n", "x1"]);
    s = pasteListChanged(s, [cand("n", "N", "N")], ok({ stale: true }));
    assert.deepEqual(sel(s), ["n", "x1"]);
    assert.deepEqual(sel(pasteListChanged(s, [cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")], ok({ stale: true }))), ["n"], "在这份里、已经不是整票：照撤");
    assert.deepEqual(sel(pasteListChanged(s, [cand("n", "N", "N")], ok())), ["n"], "拉全了还没有：撤");
  });
  await check("A17 交给后台核的：被粘贴勾上的（有自己的号绑着就按自己的号）；「清空已选」全清、框里的字记成比过；一张都没拉到又报错先说「没加载出来」、好了再比", () => {
    const L = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    const s = pasteConfirm(initialPaste(), "X, X-1, N", "click", L, ok());
    assert.deepEqual(pasteChecks(s).sort((a, b) => a.shipmentId.localeCompare(b.shipmentId)), [
      { shipmentId: "n", trackingNo: "N", how: "own" }, { shipmentId: "x1", trackingNo: "X-1", how: "own" }]);
    const cleared = pasteClear("X, X-1, N");
    assert.deepEqual(sel(cleared), []);
    assert.equal(pasteConfirm(cleared, "X, X-1, N", "blur", L, ok()), cleared, "清空以后点一下框再离开：不比");
    let t = pasteConfirm(initialPaste(), "N, ZZ", "click", [], ok({ error: "网络断了" }));
    assert.equal(pasteNotes(t, []).noList, true);
    t = pasteListChanged(t, [cand("n", "N", "N"), cand("zz", "ZZ", "ZZ")], ok());
    assert.deepEqual(sel(t), ["n", "zz"]);
    assert.equal(pasteNotes(t, []).noList, false);
  });
  await check("A18 「分成了几张」「说不清」两句跟着勾选走：列出来的那几张都勾上了、说不清那段整段那张（或拆开的每一截）勾上了，就不说了；「原单剩的货」那一项就是原单自己（dsh 审查第 4 轮建议 4）", () => {
    const Y = [cand("y1", "Y-1", "Y-1", "Y"), cand("y2", "Y-2", "Y-2", "Y")];
    let s = pasteConfirm(initialPaste(), "Y", "click", Y, ok());
    assert.equal(pasteNotes(s, Y).split.length, 1);
    s = pasteToggle(s, "y1", Y);
    assert.equal(pasteNotes(s, Y).split.length, 1, "只勾了一张：照说");
    s = pasteToggle(s, "y2", Y);
    assert.deepEqual(pasteNotes(s, Y).split, [], "都勾上了：不说了");
    const W2 = [cand("a", "YW1 YW2", "YW1 YW2"), cand("b", "YW1", "YW1"), cand("c", "YW2", "YW2")];
    let t = pasteConfirm(initialPaste(), "YW1 YW2", "click", W2, ok());
    assert.deepEqual(pasteNotes(t, W2).ambiguous, ["YW1 YW2"]);
    t = pasteToggle(t, "b", W2);
    assert.deepEqual(pasteNotes(t, W2).ambiguous, ["YW1 YW2"], "只勾了一截：照说");
    t = pasteToggle(t, "a", W2);
    assert.deepEqual(pasteNotes(t, W2).ambiguous, [], "整段那张勾上了");
    const u = pasteSelectMany(pasteConfirm(initialPaste(), "YW1 YW2", "click", W2, ok()), ["b", "c"], W2);
    assert.deepEqual(pasteNotes(u, W2).ambiguous, [], "拆开的每一截都勾上了");
    const P = [cand("p", "P", "P", undefined, true), cand("p1", "P-1", "P-1", "P")];
    assert.deepEqual(pasteNotes(pasteSelectMany(pasteConfirm(initialPaste(), "P", "click", P, ok()), ["p", "p1"], P), P).split, [], "「原单剩的货」那一项就是原单自己");
    assert.equal(pasteNotes(pasteSelectMany(pasteConfirm(initialPaste(), "P", "click", P, ok()), ["p1"], P), P).split.length, 1, "原单剩的货没勾：照说");
  });
  await check("A19 整票后来变成真分柜（卸了一部分、又装进另一个柜）：按原单号勾的撤掉、「已经取消勾选」照说 —— 兄弟子单（粘过它的号）自动勾上了、员工按唛头全选勾上兄弟子单，都不算确认过整票；员工把原来那张勾回去才收掉（Codex 审查第 4 轮第 1 条）", () => {
    const whole1 = [cand("x1", "X-1", "X", "X")];
    let s = pasteConfirm(initialPaste(), "X,X-2", "click", whole1, ok());
    assert.deepEqual(sel(s), ["x1"]);
    assert.deepEqual(pasteNotes(s, whole1).missing, ["X-2"]);
    const split = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X")];
    s = pasteListChanged(s, split, ok());
    assert.deepEqual(sel(s), ["x2"], "粘过的 X-2 拉到了：勾上；X 不再是整票：撤掉");
    assert.deepEqual(pasteNotes(s, split).revoked, ["X"], "兄弟子单勾着也照说（原来被它压掉了，只派第二张）");
    s = pasteSelectMany(s, ["x2"], split);
    assert.deepEqual(pasteNotes(s, split).revoked, ["X"], "员工按唛头全选勾上兄弟子单：也照说");
    s = pasteToggle(s, "x1", split);
    assert.deepEqual(pasteNotes(s, split).revoked, [], "员工把原来那张勾回去：收掉");
    assert.deepEqual(sel(s), ["x1", "x2"]);
    // 勾回去以后员工又取消原来那张：不把兄弟几张共有的原单号 X 记成「取消过」（dsh 审查第 5 轮建议 5）—— 后来只剩兄弟那张、整票了，粘 X 照常认它
    s = pasteToggle(s, "x1", split);
    const onlyX2 = [cand("x2", "X-2", "X", "X")];
    s = pasteListChanged(s, onlyX2, ok());
    s = pasteConfirm(pasteEdited(s, "X"), "X", "blur", onlyX2, ok());
    assert.deepEqual([sel(s), pasteNotes(s, onlyX2).skipped], [["x2"], []]);
  });
  await check("A20 一个号只认一张（Codex 审查第 4 轮第 2 条）：① 手上这份不全时同号换了一张 —— 原来那张还绑着这个号，不另勾新那张；拉全了旧的撤掉、新的也不悄悄换上；② 按唛头全选过的那张改了号、另一张改成这个号 —— 不另勾；③ 手上这份不全、绑着的那张这份里没有：员工改字再比，照旧认它、不说没找到（dsh 审查第 6 轮）", () => {
    const L1 = [cand("x", "X-1", "X", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X", "click", L1, ok());
    s = pasteEdited(s, "X,N");
    s = pasteConfirm(s, "X,N", "blur", L1, ok({ loading: true }));
    const cut = [cand("xNew", "X-1", "X", "X"), cand("n", "N", "N")];
    s = pasteListChanged(s, cut, ok({ error: "超过上限" }));
    assert.deepEqual(sel(s), ["n", "x"], "手上这份不全：旧的先不撤，X 还认它，新那张不勾（原来三张都勾着）");
    s = pasteListChanged(s, cut, ok());
    assert.deepEqual(sel(s), ["n"], "拉全了：旧的撤掉，新的也不悄悄换上");
    assert.deepEqual(pasteNotes(s, cut).revoked, ["X"]);
    assert.deepEqual(pasteChecks(s), [{ shipmentId: "n", trackingNo: "N", how: "own" }]);
    const M1 = [cand("n", "N", "N"), cand("m", "M", "M")];
    let t = pasteConfirm(initialPaste(), "N", "click", M1, ok());
    t = pasteSelectMany(t, ["n", "m"], M1);
    t = pasteEdited(t, "N,M");
    t = pasteConfirm(t, "N,M", "blur", M1, ok({ loading: true }));
    const M2 = [cand("n", "B", "B"), cand("m", "M", "M"), cand("n2", "N", "N")];
    t = pasteListChanged(t, M2, ok());
    assert.deepEqual(sel(t), ["m", "n"], "员工自己勾的那张（现在叫 B）照旧勾着；自动重比不另勾新 N（原来 B、M、N 三张）");
    assert.deepEqual(pasteChecks(t), []);
    assert.deepEqual(pasteNotes(t, M2).revoked, [], "员工自己勾的还勾着：不说已经取消勾选");
    // 员工自己点「匹配并勾选」：要的就是框里的 N —— 勾上现在叫 N 的那张（N 不再替改了号的那张占着），自己勾的 B 照旧勾着
    const t2 = pasteConfirm(t, "N,M", "click", M2, ok());
    assert.deepEqual(sel(t2), ["m", "n", "n2"]);
    assert.deepEqual(pasteChecks(t2), [{ shipmentId: "n2", trackingNo: "N", how: "own" }]);
    const onlyM = [cand("m", "M", "M")];
    let u = pasteConfirm(initialPaste(), "N", "click", M1, ok());
    u = pasteListChanged(u, onlyM, ok({ error: "超过上限" }));
    u = pasteConfirm(pasteEdited(u, "N,M"), "N,M", "blur", onlyM, ok({ error: "超过上限" }));
    assert.deepEqual([sel(u), pasteNotes(u, onlyM, ok({ error: "超过上限" })).missing], [["m", "n"], []], "③ 绑着的那张没拉到：照旧认它、不说没找到");
  });
  await check("A21 员工取消勾的那张：它自己的几种号（真号、显示号）都记成取消过 —— 先粘原单号取消、同号换了一张、再粘子单号（或反过来），等列表时取消、拉回来同号又换了一张，都不悄悄勾回、写「你刚才自己取消过」；真分柜的原单号（兄弟几张共有的）不记，兄弟那张照常（Codex 审查第 4 轮第 3 条、dsh 第 4 轮第 1 条）", () => {
    const L1 = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    const L2 = [cand("x1b", "X-1", "X", "X"), cand("n", "N", "N")];
    for (const [first, second] of [["X", "X-1"], ["X-1", "X"]]) {
      let c = pasteConfirm(initialPaste(), first, "click", L1, ok());
      c = pasteToggle(c, "x1", L1);
      c = pasteListChanged(c, L2, ok());
      c = pasteConfirm(pasteEdited(c, second), second, "blur", L2, ok());
      assert.deepEqual(sel(c), [], `先粘 ${first} 取消、同号换了一张、再粘 ${second}`);
      assert.deepEqual(pasteNotes(c, L2).skipped, [second]);
    }
    let s = pasteConfirm(initialPaste(), "X", "click", L1, ok());
    s = pasteEdited(s, "X,X-1,N");
    s = pasteConfirm(s, "X,X-1,N", "blur", L1, ok({ loading: true }));
    s = pasteToggle(s, "x1", L1);
    s = pasteListChanged(s, L2, ok());
    assert.deepEqual(sel(s), ["n"], "等列表时取消、拉回来同号换了一张：X、X-1 都不勾");
    assert.deepEqual(pasteNotes(s, L2).skipped, ["X", "X-1"]);
    assert.deepEqual(pasteChecks(s), [{ shipmentId: "n", trackingNo: "N", how: "own" }]);
    // 真分柜：取消 Y-1 不记原单号 Y —— 后来 Y-1 卸掉、只剩 Y-2（显示成 Y），粘 Y 照常认 Y-2、不说「你取消过」
    const Y = [cand("y1", "Y-1", "Y-1", "Y"), cand("y2", "Y-2", "Y-2", "Y")];
    let y = pasteConfirm(initialPaste(), "Y-1,Y-2", "click", Y, ok());
    y = pasteToggle(y, "y1", Y);
    const onlyY2 = [cand("y2", "Y-2", "Y", "Y")];
    y = pasteListChanged(y, onlyY2, ok());
    y = pasteConfirm(pasteEdited(y, "Y"), "Y", "blur", onlyY2, ok());
    assert.deepEqual(sel(y), ["y2"]);
    assert.deepEqual(pasteNotes(y, onlyY2).skipped, [], "兄弟那张没被取消过");
  });
  await check("A22 「没加载出来」那条路（两家审查第 4 轮）：加载失败那一刻员工还在框里打字 → 不把半截字记成要比的；又好了那一刻员工还在框里 → 也不比；离开框按那时候的字比", () => {
    const L = [cand("n", "N", "N"), cand("x", "X", "X"), cand("x2", "X2", "X2")];
    let v = pasteConfirm(initialPaste(), "N", "blur", [], ok({ loading: true }));
    v = pasteEdited(v, "X");
    v = pasteListChanged(v, [], ok({ error: "网断了" }), true);
    assert.equal(pasteNotes(v, []).pending, false);
    v = pasteListChanged(v, L, ok(), true);
    assert.deepEqual(sel(v), [], "失败那一刻还在框里：半截的 X 没记下，好了也不勾（原来 X、X2 两张都派）");
    v = pasteConfirm(pasteEdited(v, "X2"), "X2", "blur", L, ok());
    assert.deepEqual(sel(v), ["x2"]);
    let w = pasteConfirm(initialPaste(), "N", "blur", [], ok({ loading: true }));
    w = pasteListChanged(w, [], ok({ error: "网断了" }), false);
    assert.equal(pasteNotes(w, []).noList, true);
    w = pasteListChanged(w, L, ok(), true);
    assert.deepEqual(sel(w), [], "好了那一刻员工点在框里：先不比");
    assert.equal(pasteNotes(w, L).noList, false);
    w = pasteConfirm(w, "N", "blur", L, ok());
    assert.deepEqual(sel(w), ["n"], "离开框按框里的字比");
  });
  await check("A23 带空格的号（Codex 审查第 4 轮第 5 条）：① 手上这份不全时，按空格拆出来的先不勾（整段那张可能只是没拉到），拉全了再比；② 改了字，当初拆开勾上的照样认得来历、照撤；③ 半截号又单独写了一遍的，谁排在前面结果都一样", () => {
    const two = [cand("ab", "AB", "AB"), cand("o", "01", "01")];
    const a = pasteConfirm(initialPaste(), "AB 01", "click", two, ok({ error: "超过上限" }));
    assert.deepEqual(sel(a), [], "手上这份不全：拆出来的不勾");
    assert.deepEqual([pasteNotes(a, two).held, pasteNotes(a, two).missing, pasteNotes(a, two).unsure], [["AB 01"], [], "cut"], "整段单独说一句，不混进「没能确认」");
    const mixed = pasteConfirm(initialPaste(), "AB 01", "click", [cand("ab", "AB", "AB")], ok({ stale: true }));
    assert.deepEqual([sel(mixed), pasteNotes(mixed, two).held, pasteNotes(mixed, two).missing], [[], ["AB 01"], []], "一截在列表上、一截不在：也是整段说一句");
    const three = [...two, cand("w", "AB 01", "AB 01")];
    const a2 = pasteListChanged(a, three, ok());
    assert.deepEqual(sel(a2), [], "拉全了、整段也是号：说不清，不勾");
    assert.deepEqual(pasteNotes(a2, three).ambiguous, ["AB 01"]);
    assert.deepEqual(sel(pasteListChanged(a, two, ok())), ["ab", "o"], "拉全了确实只有两个半截：照常勾");
    const L1 = [cand("ab", "AB", "AB"), cand("n", "N", "N")];
    const L2 = [cand("ab", "AB", "AB"), cand("w", "AB 01", "AB 01"), cand("n", "N", "N")];
    let b = pasteConfirm(initialPaste(), "AB 01", "click", L1, ok());
    assert.deepEqual(sel(b), ["ab"]);
    b = pasteEdited(b, "AB 01,N");
    b = pasteConfirm(b, "AB 01,N", "blur", L1, ok({ loading: true }));
    b = pasteListChanged(b, L2, ok());
    assert.deepEqual(sel(b), ["n"], "改了字：拆开勾上的 AB 照撤（原来留着、提交也带它）");
    const nb = pasteNotes(b, L2);
    assert.deepEqual([nb.ambiguous, nb.revoked], [["AB 01"], ["AB"]]);
    assert.deepEqual(pasteChecks(b), [{ shipmentId: "n", trackingNo: "N", how: "own" }]);
    // 改字把那段删了（离开框比过了），后来列表认得整段了：当初拆开勾上的照样撤 —— 看绑定记的来历，不只看框里现在的字（变异 run6 补）
    let e = pasteConfirm(initialPaste(), "AB 01", "click", L1, ok());
    e = pasteConfirm(pasteEdited(e, "N"), "N", "blur", L1, ok());
    assert.deepEqual(sel(e), ["ab", "n"]);
    e = pasteListChanged(e, L2, ok());
    assert.deepEqual([sel(e), pasteNotes(e, L2).revoked], [["n"], ["AB"]], "框里已经没那段了：拆开勾上的 AB 照撤");
    for (const text of ["AB 01,AB,N", "AB,AB 01,N"]) {
      let c = pasteConfirm(initialPaste(), text, "click", L1, ok());
      c = pasteListChanged(c, L2, ok());
      assert.deepEqual(sel(c), ["ab", "n"], `${text}：单独写的 AB 照旧勾着`);
      const nc = pasteNotes(c, L2);
      assert.deepEqual([nc.ambiguous, nc.revoked], [["AB 01"], []], text);
    }
  });
  await check("A24 拆开的几截都没对上过、后来列表认得整段（干干净净就是一个号）：拉全了按整段勾上；手上这份不全先不动；拆开的有一截勾上过（后来撤了）不自动换成整段那种拆法（dsh 审查第 4 轮建议 3）", () => {
    const u = pasteConfirm(initialPaste(), "AB 01", "click", [cand("n", "N", "N")], ok());
    assert.deepEqual(pasteNotes(u, [cand("n", "N", "N")]).missing, ["AB", "01"]);
    const later = [cand("n", "N", "N"), cand("w", "AB 01", "AB 01")];
    const partly = pasteListChanged(u, later, ok({ error: "超过上限" }));
    assert.deepEqual(sel(partly), [], "手上这份不全：先不动");
    // 手上这份不全：带空格那段对不上的也先不勾、不算「没能确认」，等拉全了再比（Codex 审查第 7 轮第 5 条：原来写成没能确认、还能只派一部分）
    assert.deepEqual([pasteNotes(partly, later).missing, pasteNotes(partly, later).held, pasteNotes(partly, later).ambiguous], [[], ["AB 01"], []]);
    const full = pasteListChanged(partly, later, ok());
    assert.deepEqual(sel(full), ["w"], "拉全了：按整段勾上（原来说「说不清」、怎么刷都不勾）");
    assert.deepEqual(pasteNotes(full, later).missing, []);
    assert.deepEqual(pasteChecks(full), [{ shipmentId: "w", trackingNo: "AB 01", how: "own" }]);
    const heldThenWhole = pasteListChanged(pasteConfirm(initialPaste(), "AB 01", "click", [cand("ab", "AB", "AB")], ok({ stale: true })), [cand("w", "AB 01", "AB 01")], ok());
    assert.deepEqual(sel(heldThenWhole), ["w"], "手上不全时先没勾的那一截不算对上过：拉全了按整段勾");
    let r = pasteConfirm(initialPaste(), "AB 01", "click", [cand("ab", "AB", "AB")], ok());
    r = pasteListChanged(r, [cand("w", "AB 01", "AB 01")], ok());
    assert.deepEqual(sel(r), [], "AB 没了撤掉，也不自动勾整段");
    assert.deepEqual(pasteNotes(r, [cand("w", "AB 01", "AB 01")]).ambiguous, ["AB 01"]);
  });
  await check("A25 勾着、拉全了的列表里却没有的（员工自己勾的，后来派走 / 卸柜…）：列出来是哪几张（写当时的号）；手上这份不全、在拉、可能是旧的都不说；「取消这几张」跟员工取消勾一样记；粘贴勾上的照旧撤、不另说一遍（Codex 审查第 4 轮第 2 条）", () => {
    const L = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    let h = pasteSelectMany(initialPaste(), ["x1", "n"], L);
    const gone = [cand("n", "N", "N")];
    h = pasteListChanged(h, gone, ok());
    assert.deepEqual(sel(h), ["n", "x1"], "员工自己勾的：不撤");
    assert.deepEqual(pasteNotes(h, gone, ok()).hidden, [{ id: "x1", label: "X" }]);
    for (const st of [ok({ stale: true }), ok({ error: "超过上限" }), ok({ loading: true })]) assert.deepEqual(pasteNotes(h, gone, st).hidden, [], JSON.stringify(st));
    assert.deepEqual(pasteNotes(h, gone).hidden, [], "不给列表状态：不说");
    h = pasteDropMany(h, ["x1"], gone);
    assert.deepEqual(sel(h), ["n"]);
    assert.deepEqual(pasteNotes(h, gone, ok()).hidden, []);
    h = pasteConfirm(h, "X", "blur", L, ok());
    assert.deepEqual(sel(h), ["n"], "取消掉的那张又回来了、再粘它的号：不悄悄勾回");
    assert.deepEqual(pasteNotes(h, L).skipped, ["X"]);
    const p = pasteListChanged(pasteConfirm(initialPaste(), "X", "click", L, ok()), gone, ok());
    assert.deepEqual([pasteNotes(p, gone, ok()).hidden, pasteNotes(p, gone, ok()).revoked], [[], ["X"]]);
  });
  await check("A26 改了号的那张被撤掉、员工又自己勾回去（复选框 / 按唛头全选）：旧号不跟着它回来 —— 再点「匹配并勾选」，勾上现在叫这个号的那张（Codex 审查第 5 轮第 1 条）", () => {
    const M1 = [cand("n", "N", "N"), cand("m", "M", "M")];
    const M2 = [cand("n", "B", "B"), cand("m", "M", "M"), cand("n2", "N", "N")];
    for (const how of ["toggle", "many"] as const) {
      let s = pasteConfirm(initialPaste(), "N,M", "click", M1, ok());
      s = pasteListChanged(s, M2, ok());
      assert.deepEqual([sel(s), pasteNotes(s, M2).revoked], [["m"], ["N"]], how);
      s = how === "toggle" ? pasteToggle(s, "n", M2) : pasteSelectMany(s, ["n", "m"], M2);
      assert.deepEqual(pasteNotes(s, M2).revoked, [], `${how}：勾回原来那张，提示收掉`);
      s = pasteConfirm(s, "N,M", "click", M2, ok());
      assert.deepEqual(sel(s), ["m", "n", "n2"], `${how}：点匹配，现在叫 N 的那张勾上（原来旧号替改了号的那张占着）`);
      assert.ok(pasteChecks(s).some((p) => p.shipmentId === "n2" && p.trackingNo === "N"), how);
    }
  });
  await check("A27 按唛头全选的那张后来不在列表里、框里又粘了它的号（没找到）、点「取消这几张」：同号换了一张回来，不悄悄勾上，写「你刚才自己取消过」（Codex 审查第 5 轮第 2 条、dsh 第 5 轮建议 4）", () => {
    const L = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    const gone = [cand("n", "N", "N")];
    for (const typed of ["X", "X-1"]) {
      let s = pasteSelectMany(initialPaste(), ["x1", "n"], L);
      s = pasteListChanged(s, gone, ok());
      s = pasteConfirm(s, `${typed},N`, "click", gone, ok());
      assert.deepEqual(pasteNotes(s, gone).missing, [typed]);
      assert.deepEqual(pasteNotes(s, gone, ok()).hidden.map((h) => h.id), ["x1"]);
      s = pasteDropMany(s, ["x1"], gone);
      const back = [cand("x1new", "X-1", "X", "X"), cand("n", "N", "N")];
      s = pasteListChanged(s, back, ok());
      assert.deepEqual(sel(s), ["n"], `${typed}：同号换了一张回来，不悄悄勾上`);
      assert.deepEqual(pasteNotes(s, back).skipped, [typed]);
    }
  });
  await check("A28 撤掉时没取消勾选的号（那张还被员工单独写的号或者员工自己勾着）：后来那张不勾了、框里又写到这个号，写「原来对上的那张变了、没有自动勾」，不一句不说（Codex 审查第 5 轮第 3 条）；这个号现在指着的那张（几张）都勾着才不说 —— 只是撤掉它的那张还被框里别的号勾着不算（X 分成两张只勾一张照说，Codex 审查第 6 轮第 5 条）", () => {
    // 路径 A：按唛头全选过的那张改了号（撤掉、勾着不动）→ 员工取消它 → 框里写 N：说
    const M1 = [cand("n", "N", "N"), cand("m", "M", "M")];
    const M2 = [cand("n", "B", "B"), cand("m", "M", "M"), cand("n2", "N", "N")];
    let a = pasteConfirm(initialPaste(), "N", "click", M1, ok());
    a = pasteSelectMany(a, ["n", "m"], M1);
    a = pasteListChanged(a, M2, ok());
    assert.deepEqual([sel(a), pasteNotes(a, M2).revoked], [["m", "n"], []], "员工自己勾的：照旧勾着，不说已经取消勾选");
    a = pasteToggle(a, "n", M2);
    a = pasteConfirm(pasteEdited(a, "M,N"), "M,N", "blur", M2, ok());
    assert.deepEqual(sel(a), ["m"]);
    assert.deepEqual(pasteNotes(a, M2).changed, ["N"]);
    // 路径 B：原单号、子单号一起粘，原单号不再是整票（撤掉，子单号照旧勾着）→ X 分成两张、只勾着一张：说；员工取消那张 → 后来又整票 → 框里写 X：说
    const Wl = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    const P2 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    let b = pasteConfirm(initialPaste(), "X,X-1,N", "click", Wl, ok());
    b = pasteListChanged(b, P2, ok());
    // X 现在分成 X-1、X-2 两张，X-1 还被单独写的子单号勾着、X-2 没勾：说一句「原来对上的那张变了」，提醒 X 还有一部分没勾（Codex 审查第 6 轮第 5 条）；
    // 只有 X-1 一张、还勾着（B17 第一种）照旧不说
    assert.deepEqual([sel(b), pasteNotes(b, P2).changed, pasteNotes(b, P2).revoked], [["n", "x1"], ["X"], []], "X 还有一部分没勾：说");
    assert.deepEqual(pasteNotes(b, [cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")]).changed, [], "只有 X-1 一张、勾着：不说");
    b = pasteToggle(b, "x1", P2);
    b = pasteListChanged(b, Wl, ok());
    b = pasteConfirm(pasteEdited(b, "X,N"), "X,N", "blur", Wl, ok());
    assert.deepEqual(sel(b), ["n"]);
    assert.deepEqual(pasteNotes(b, Wl).changed, ["X"]);
  });
  await check("A29 带空格的号整段认出来的也记着那一段（两家审查第 5 轮）：后来列表多了拆开的几截 → 说不清、撤掉；手上这份不全时整段认出来的也先不勾；空白多一个的那段，列表后来有了一模一样的号 → 撤掉原来那张、说不清，点「匹配并勾选」只勾一模一样的那张", () => {
    const n = cand("n", "N", "N");
    const w = cand("w", "AB 01", "AB 01");
    const parts = [cand("ab", "AB", "AB"), cand("o", "01", "01")];
    // dsh：先没找到 → 整段认出来勾上 → 又多了半截
    let a = pasteConfirm(initialPaste(), "AB 01", "click", [n], ok());
    a = pasteListChanged(a, [n, w], ok());
    assert.deepEqual(sel(a), ["w"]);
    a = pasteListChanged(a, [n, w], ok());
    assert.deepEqual(sel(a), ["w"], "列表没变：照旧勾着");
    a = pasteListChanged(a, [n, w, ...parts], ok());
    assert.deepEqual([sel(a), pasteNotes(a, [n, w, ...parts]).ambiguous, pasteNotes(a, [n, w, ...parts]).revoked], [[], ["AB 01"], ["AB 01"]], "多了半截：说不清、撤掉（原来照旧勾着）");
    // 一上来就整段认出来：一样
    let b = pasteConfirm(initialPaste(), "AB 01", "click", [n, w], ok());
    assert.deepEqual(sel(b), ["w"]);
    b = pasteListChanged(b, [n, w, ...parts], ok());
    assert.deepEqual([sel(b), pasteNotes(b, [n, w, ...parts]).ambiguous], [[], ["AB 01"]]);
    // Codex 场景 A：手上这份可能是旧的、只有整段 —— 先不勾；拉全了多了半截 → 说不清；拉全了还是只有整段 → 勾上
    const c = pasteConfirm(initialPaste(), "AB 01,N", "click", [w, n], ok({ stale: true }));
    assert.deepEqual([sel(c), pasteNotes(c, [w, n]).held], [["n"], ["AB 01"]], "手上这份不全：整段认出来的也先不勾");
    const c2 = pasteListChanged(c, [w, n, ...parts], ok());
    assert.deepEqual([sel(c2), pasteNotes(c2, [w, n, ...parts]).ambiguous], [["n"], ["AB 01"]]);
    assert.deepEqual(sel(pasteListChanged(c, [w, n], ok())), ["n", "w"]);
    // Codex 场景 B：空白多一个（「AB  01」）认成「AB 01」勾上；后来列表有了一模一样的「AB  01」→ 撤掉原来那张、说不清；点「匹配并勾选」只勾一模一样那张
    const w2 = cand("w2", "AB  01", "AB  01");
    let d = pasteConfirm(initialPaste(), "AB  01", "click", [w], ok());
    assert.deepEqual(sel(d), ["w"]);
    d = pasteListChanged(d, [w, w2], ok());
    assert.deepEqual([sel(d), pasteNotes(d, [w, w2]).ambiguous], [[], ["AB  01"]]);
    d = pasteConfirm(d, "AB  01", "click", [w, w2], ok());
    assert.deepEqual(sel(d), ["w2"], "一段只勾一张（原来两张都勾上）");
  });
  await check("A30 说不清过的段、对上过东西的那种解析，这一轮一直按它认（Codex 审查第 5 轮第 5 条）：在后面添了别的号、等列表拉完、没加载出来又好了再从头比，都不换一种拆法去勾；员工点「匹配并勾选」才重新认", () => {
    const N = cand("n", "N", "N");
    const L1 = [cand("ab", "AB", "AB"), cand("w", "AB 01", "AB 01"), N];
    const L2 = [cand("ab", "AB", "AB"), cand("o", "01", "01"), N];
    let s = pasteConfirm(initialPaste(), "AB 01", "click", L1, ok());
    assert.deepEqual([sel(s), pasteNotes(s, L1).ambiguous], [[], ["AB 01"]]);
    s = pasteEdited(s, "AB 01,N");
    s = pasteConfirm(s, "AB 01,N", "blur", L1, ok({ loading: true }));
    s = pasteListChanged(s, L2, ok());
    assert.deepEqual([sel(s), pasteNotes(s, L2).ambiguous], [["n"], ["AB 01"]], "等拉完从头比：说不清过的照旧说不清（原来 AB、01、N 全勾上）");
    let t = pasteConfirm(initialPaste(), "AB 01", "click", L1, ok());
    t = pasteListChanged(t, [], ok({ error: "网断了" }));
    t = pasteListChanged(t, L2, ok());
    assert.deepEqual(sel(t), [], "没加载出来又好了：照旧说不清");
    // 当初拆开勾上的（AB、01）→ 添了 N、等拉完 → 列表只剩整段：撤掉半截，也不自动换成整段
    const L3 = [cand("w", "AB 01", "AB 01"), N];
    let u = pasteConfirm(initialPaste(), "AB 01", "click", L2, ok());
    assert.deepEqual(sel(u), ["ab", "o"]);
    u = pasteEdited(u, "AB 01,N");
    u = pasteConfirm(u, "AB 01,N", "blur", L2, ok({ loading: true }));
    u = pasteListChanged(u, L3, ok());
    const nu = pasteNotes(u, L3);
    assert.deepEqual([sel(u), nu.ambiguous, nu.revoked], [["n"], ["AB 01"], ["AB", "01"]], "原来撤掉半截又自动勾上整段");
    u = pasteConfirm(u, "AB 01,N", "click", L3, ok());
    assert.deepEqual(sel(u), ["n", "w"], "员工点「匹配并勾选」：按现在的列表重新认");
  });
  await check("A31 整票被卸了一部分、原单自己又有货（撤掉、说已经取消勾选）：员工只勾原单剩的货不算确认了整票，那句照说；勾回原来那张才收。「分成了几张」按列出来的那几张单都勾上了才收（Codex 审查第 5 轮建议 11）", () => {
    const whole1 = [cand("x1", "X-1", "X", "X")];
    const partial = [cand("p", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X")];
    let s = pasteConfirm(initialPaste(), "X", "click", whole1, ok());
    s = pasteListChanged(s, partial, ok());
    assert.deepEqual([sel(s), pasteNotes(s, partial).revoked], [[], ["X"]]);
    s = pasteToggle(s, "p", partial);
    assert.deepEqual(pasteNotes(s, partial).revoked, ["X"], "只勾原单剩的货：照说");
    s = pasteToggle(s, "x1", partial);
    assert.deepEqual(pasteNotes(s, partial).revoked, [], "勾回原来那张：收掉");
    const P = [cand("pp", "P", "P", undefined, true), cand("p1", "P-1", "P-1", "P")];
    let t = pasteConfirm(initialPaste(), "P", "click", P, ok());
    t = pasteToggle(t, "p1", P);
    assert.equal(pasteNotes(t, P).split.length, 1);
    t = pasteToggle(t, "pp", P);
    assert.deepEqual(pasteNotes(t, P).split, []);
  });
  await check("A32 列表不可信时不能建的：按原单号整票勾的、只靠带空格那段勾上的；单独写过自己的号、员工自己勾的不算（Codex 审查第 5 轮第 6 条）", () => {
    const L = [cand("x1", "X-1", "X", "X"), cand("ab", "AB", "AB"), cand("o", "01", "01"), cand("n", "N", "N")];
    const s = pasteConfirm(initialPaste(), "X, AB 01, N", "click", L, ok());
    assert.deepEqual(pasteNeedsFresh(s), { whole: ["X"], spaced: ["AB", "01"] });
    const t = pasteConfirm(initialPaste(), "X, X-1, AB 01, AB", "click", L, ok());
    assert.deepEqual(pasteNeedsFresh(t), { whole: [], spaced: ["01"] }, "单独写过自己的号的不算");
    assert.deepEqual(pasteNeedsFresh(pasteSelectMany(s, ["x1", "ab", "o"], L)), { whole: [], spaced: [] }, "员工自己勾的不算");
  });
  await check("A33 手上这份不全（报错只拿到一部分 / 可能是旧的）时，带空格的段认定过的解析照旧认、不撤（两家审查第 6 轮）：整段勾上的那张没拉到、拆开的几截倒在这份里 → 照旧勾着；这时点「匹配并勾选」也一样；拉全了再核。只有整段和半截都在这份里（看到的冲突）才说不清", () => {
    const n = cand("n", "N", "N");
    const w = cand("w", "AB 01", "AB 01");
    const ab = cand("ab", "AB", "AB");
    const o = cand("o", "01", "01");
    let a = pasteConfirm(initialPaste(), "AB 01", "click", [w, n], ok());
    assert.deepEqual(sel(a), ["w"]);
    a = pasteListChanged(a, [ab, o, n], ok({ error: "超过上限" }));
    const na = pasteNotes(a, [ab, o, n]);
    assert.deepEqual([sel(a), na.revoked, na.ambiguous, na.held], [["w"], [], [], []], "没拉到整段：照旧勾着、不撤、不说说不清（原来撤掉、永远说不清）");
    const c = pasteConfirm(a, "AB 01", "click", [ab, o, n], ok({ error: "超过上限" }));
    const nc = pasteNotes(c, [ab, o, n]);
    assert.deepEqual([sel(c), nc.held, nc.ambiguous], [["w"], [], []], "这时点「匹配并勾选」：照旧认整段那张，不说先没勾");
    assert.deepEqual(sel(pasteListChanged(a, [w, n], ok())), ["w"], "拉全了还是整段：照旧");
    let b = pasteConfirm(initialPaste(), "AB 01", "click", [ab, o, n], ok());
    assert.deepEqual(sel(b), ["ab", "o"]);
    b = pasteListChanged(b, [w, n], ok({ stale: true }));
    assert.deepEqual([sel(b), pasteNotes(b, [w, n]).ambiguous], [["ab", "o"], []], "拆开勾上的、这份里只有整段：也照旧");
    let d = pasteConfirm(initialPaste(), "AB 01,N", "click", [w, n], ok());
    d = pasteListChanged(d, [n], ok({ stale: true }));
    assert.deepEqual([sel(d), pasteNotes(d, [n]).revoked, pasteNotes(d, [n]).ambiguous], [["n", "w"], [], []]);
    assert.deepEqual(pasteNeedsFresh(d).spaced, ["AB 01"], "列表不可信：这张建不了");
    assert.deepEqual(sel(pasteListChanged(d, [w, n], ok())), ["n", "w"]);
    let e = pasteConfirm(initialPaste(), "AB 01,N", "click", [n], ok());
    e = pasteListChanged(e, [w, ab, n], ok({ error: "超过上限" }));
    assert.deepEqual(pasteNotes(e, [w, ab, n]).ambiguous, ["AB 01"], "不全的这份里整段和半截都在：说不清");
    e = pasteListChanged(e, [ab, o, n], ok());
    assert.deepEqual([sel(e), pasteNotes(e, [ab, o, n]).ambiguous], [["n"], ["AB 01"]], "下一份只剩半截：也不自动拆开勾（原来 AB、01 自动勾上）");
  });
  await check("A34 号在等列表 / 带空格的段先没勾的时候，员工按唛头全选勾上了那几张：后来那张改了号、别的单拿了这个号，也不自动另勾那张，写「原来对上的那张变了」（Codex 审查第 6 轮第 3 条）", () => {
    const M1 = [cand("n", "N", "N"), cand("m", "M", "M")];
    const M2 = [cand("n", "B", "B"), cand("m", "M", "M"), cand("n2", "N", "N")];
    let s = pasteConfirm(initialPaste(), "N M", "click", M1, ok({ stale: true }));
    assert.deepEqual([sel(s), pasteNotes(s, M1).held], [[], ["N M"]]);
    s = pasteSelectMany(s, ["n", "m"], M1);
    s = pasteListChanged(s, M2, ok());
    assert.deepEqual(sel(s), ["m", "n"], "原来 B、M、N 三张");
    assert.deepEqual(pasteNotes(s, M2).changed, ["N"]);
    let t = pasteConfirm(initialPaste(), "N,M", "blur", M1, ok({ loading: true }));
    t = pasteSelectMany(t, ["n", "m"], M1);
    t = pasteListChanged(t, M2, ok());
    assert.deepEqual(sel(t), ["m", "n"], "等列表时按唛头全选：也不另勾新 N");
    assert.deepEqual(pasteNotes(t, M2).changed, ["N"]);
  });
  await check("A35 员工只自己勾了一张（没粘贴）：列表变了也记下它现在写哪个号、自己的号是哪几个 —— 后来它不在列表里了，写的是现在的号（不是旧的 -1）；「取消这几张」以后同号换了一张回来，也不悄悄勾上（Codex 审查第 6 轮第 4 条）", () => {
    let s = pasteToggle(initialPaste(), "x1", [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")]);
    s = pasteListChanged(s, [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")], ok());
    const L3 = [cand("n", "N", "N")];
    s = pasteListChanged(s, L3, ok());
    assert.deepEqual(pasteNotes(s, L3, ok()).hidden, [{ id: "x1", label: "X" }], "写现在的号 X（原来写旧的 X-1）");
    s = pasteConfirm(s, "X,N", "click", L3, ok());
    s = pasteDropMany(s, ["x1"], L3);
    const L4 = [cand("x1new", "X-1", "X", "X"), cand("n", "N", "N")];
    s = pasteListChanged(s, L4, ok());
    assert.deepEqual(sel(s), ["n"], "同号换了一张回来：不悄悄勾上");
    assert.deepEqual(pasteNotes(s, L4).skipped, ["X"]);
    // 自己勾的那张改了号（记着的自己的号对不上了、撤掉，身上一条绑定都不剩）以后又改了一次：照样记下现在的号（原来这时候整个跳过）
    let u = pasteToggle(initialPaste(), "n", [cand("n", "N", "N")]);
    u = pasteListChanged(u, [cand("n", "B", "B")], ok());
    u = pasteListChanged(u, [cand("n", "C", "C")], ok());
    const L5 = [cand("z", "Z", "Z")];
    u = pasteListChanged(u, L5, ok());
    assert.deepEqual(pasteNotes(u, L5, ok()).hidden, [{ id: "n", label: "C" }], "写最新的号 C（原来停在 B）");
  });
  await check("A36 「原来对上的那张变了」不被那张身上别的号压掉（Codex 审查第 6 轮第 5 条）：N 的那张改成了 B、员工又写了 B，N 现在指着另一张没勾的 —— 照说", () => {
    const M1 = [cand("n", "N", "N"), cand("m", "M", "M")];
    const M2 = [cand("n", "B", "B"), cand("m", "M", "M"), cand("n2", "N", "N")];
    let s = pasteConfirm(initialPaste(), "N,M", "click", M1, ok());
    s = pasteSelectMany(s, ["n", "m"], M1);
    s = pasteListChanged(s, M2, ok());
    s = pasteConfirm(pasteEdited(s, "N,M,B"), "N,M,B", "blur", M2, ok());
    assert.deepEqual(sel(s), ["m", "n"]);
    assert.deepEqual(pasteNotes(s, M2).changed, ["N"], "原来 B 也绑在那张上，这句被压掉");
  });
  await check("A37 只勾了原单剩的货、又取消它：整票撤掉那句「已经取消勾选」照说，不被盖掉（Codex 审查第 6 轮第 6 条）", () => {
    const whole1 = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    const partial = [cand("p", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X,N", "click", whole1, ok());
    s = pasteListChanged(s, partial, ok());
    assert.deepEqual(pasteNotes(s, partial).revoked, ["X"]);
    s = pasteToggle(s, "p", partial);
    assert.deepEqual(pasteNotes(s, partial).revoked, ["X"], "只勾原单剩的货：照说");
    s = pasteToggle(s, "p", partial);
    assert.deepEqual([sel(s), pasteNotes(s, partial).revoked], [["n"], ["X"]], "又取消它：照说（原来提示全没了）");
  });
  await check("A38 同一段带空格的号写了两遍（AB 01,AB 01）：还是整段，不当成解析变了撤掉（Codex 审查第 6 轮第 10 条）", () => {
    const L = [cand("w", "AB 01", "AB 01"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "AB 01", "click", L, ok());
    s = pasteConfirm(pasteEdited(s, "AB 01,AB 01,N"), "AB 01,AB 01,N", "blur", L, ok());
    const ns = pasteNotes(s, L);
    assert.deepEqual([sel(s), ns.revoked, ns.ambiguous], [["n", "w"], [], []]);
  });
  await check("A39 改了号被撤掉的那张，员工自己勾回去：只收「已经取消勾选」那句，那个号照旧不自动勾别的单 —— 框里添个逗号离开框，也不悄悄勾上现在叫这个号的那张、写一句；点「匹配并勾选」才勾（Codex 审查第 6 轮建议 12）", () => {
    const M1 = [cand("n", "N", "N"), cand("m", "M", "M")];
    const M2 = [cand("n", "B", "B"), cand("m", "M", "M"), cand("n2", "N", "N")];
    let s = pasteConfirm(initialPaste(), "N,M", "click", M1, ok());
    s = pasteListChanged(s, M2, ok());
    s = pasteToggle(s, "n", M2);
    assert.deepEqual(pasteNotes(s, M2).revoked, []);
    s = pasteConfirm(pasteEdited(s, "N,M,"), "N,M,", "blur", M2, ok());
    assert.deepEqual(sel(s), ["m", "n"], "原来这一下就把现在叫 N 的那张勾上了");
    assert.deepEqual(pasteNotes(s, M2).changed, ["N"]);
    s = pasteConfirm(s, "N,M,", "click", M2, ok());
    assert.deepEqual(sel(s), ["m", "n", "n2"]);
  });
  await check("A40 「说不清」按单子认勾没勾全（Codex 审查第 6 轮建议 13）：整段那张、或者拆开的每一截现在指着的单都勾上了才收 —— 只勾原单剩的货不算 X 那一截勾全了", () => {
    const L = [cand("p", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N"), cand("xn", "X N", "X N")];
    let s = pasteConfirm(initialPaste(), "X N", "click", L, ok());
    assert.deepEqual(pasteNotes(s, L).ambiguous, ["X N"]);
    s = pasteSelectMany(s, ["p", "n"], L);
    assert.deepEqual(pasteNotes(s, L).ambiguous, ["X N"], "只勾原单剩的货和 N：X 还有 X-1 没勾，照说（原来收了）");
    s = pasteToggle(s, "x1", L);
    assert.deepEqual(pasteNotes(s, L).ambiguous, [], "X 的两张和 N 都勾上了");
    const t = pasteToggle(pasteConfirm(initialPaste(), "X N", "click", L, ok()), "xn", L);
    assert.deepEqual(pasteNotes(t, L).ambiguous, [], "整段那张勾上了");
  });
  await check("A41 员工把撤掉的原来那张勾回去以后，框里那个号没算成它的（整票变成了真分柜）：写「原来对上的那张变了」，兄弟那张也勾上了就收；员工取消那张、号记成取消过：写「你刚才自己取消过」；员工又把那张勾回来、号解冻了：改说「原来对上的那张变了」—— 都不一句不说（dsh 审查第 6 轮建议 2）", () => {
    const whole1 = [cand("x1", "X-1", "X", "X")];
    const split = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X")];
    let s = pasteConfirm(initialPaste(), "X", "click", whole1, ok());
    s = pasteListChanged(s, split, ok());
    s = pasteToggle(s, "x1", split);
    const n1 = pasteNotes(s, split);
    assert.deepEqual([n1.revoked, n1.changed], [[], ["X"]], "原来什么都不说，员工只派 X-1 一张");
    s = pasteToggle(s, "x2", split);
    assert.deepEqual(pasteNotes(s, split).changed, [], "X 的两张都勾上了");
    let t = pasteConfirm(initialPaste(), "X,X-1", "click", whole1, ok());
    t = pasteListChanged(t, [cand("x1", "X-1", "X-1", "X")], ok());
    t = pasteListChanged(t, whole1, ok());
    t = pasteToggle(t, "x1", whole1);
    assert.deepEqual(pasteNotes(t, whole1).skipped, ["X"], "原来两句都不说");
    // 员工取消了 X 那张、框里又写到 X（「你刚才自己取消过」）；整票后来分成了两张、员工把 X-1 勾回去 —— X 不再算取消过了，
    // 不能还说「你刚才自己取消过」，改说「原来对上的那张变了」（X-2 还没勾）；X-2 也勾上了就收
    let u = pasteConfirm(initialPaste(), "X", "click", whole1, ok());
    u = pasteToggle(u, "x1", whole1);
    u = pasteConfirm(pasteEdited(u, "X"), "X", "blur", whole1, ok());
    assert.deepEqual([sel(u), pasteNotes(u, whole1).skipped], [[], ["X"]], "取消过：写「你刚才自己取消过」");
    u = pasteListChanged(u, split, ok());
    u = pasteToggle(u, "x1", split);
    const n3 = pasteNotes(u, split);
    assert.deepEqual([sel(u), n3.skipped, n3.changed], [["x1"], [], ["X"]], "勾回来了：改说「原来对上的那张变了」");
    u = pasteToggle(u, "x2", split);
    assert.deepEqual(pasteNotes(u, split).changed, [], "X 的两张都勾上了");
  });
  await check("A43 粘了原单号、又按唛头全选（那张也算员工点名要的，记下它自己的号）；后来原单拆出了一部分货（名下有了子单）：粘贴那条照样核掉、写「原来对上的那张变了」（那张员工点名要的，照旧勾着），子单也勾上就收 —— 原来被记着的自己的号压住，一句不说。之后整票又回来、员工改字再比：认回那张；员工再取消它，不另说（审查第 6 轮变异检查查出）", () => {
    const m0 = [cand("m", "M", "M"), cand("q", "Q", "Q")];
    const split = [cand("m", "M", "M", undefined, true), cand("m1", "M-1", "M-1", "M"), cand("q", "Q", "Q")];
    let s = pasteConfirm(initialPaste(), "M", "click", m0, ok());
    s = pasteSelectMany(s, ["m", "q"], m0);
    s = pasteListChanged(s, split, ok());
    const n1 = pasteNotes(s, split);
    assert.deepEqual([sel(s), n1.changed, n1.revoked], [["m", "q"], ["M"], []], "原单拆出了子单：说（员工点名要的照旧勾着）");
    s = pasteToggle(s, "m1", split);
    assert.deepEqual([sel(s), pasteNotes(s, split).changed], [["m", "m1", "q"], []], "子单也勾上了：收");
    let t = pasteConfirm(initialPaste(), "M", "click", m0, ok());
    t = pasteSelectMany(t, ["m", "q"], m0);
    t = pasteListChanged(t, split, ok());
    t = pasteListChanged(t, m0, ok());
    assert.deepEqual(pasteNotes(t, m0).changed, [], "整票又回来了，m 勾着：不说");
    t = pasteConfirm(pasteEdited(t, "M, Q"), "M, Q", "blur", m0, ok());
    t = pasteToggle(t, "m", m0);
    const n2 = pasteNotes(t, m0);
    assert.deepEqual([sel(t), n2.skipped, n2.changed], [["q"], [], []], "员工自己取消的：不说");
  });
  await check("A44 点「匹配并勾选」只忘掉框里写着的那几段：框外之前说不清的段，后来列表变了、员工又写回来离开框，照旧说不清、不自动换一种拆法勾（Codex 审查第 6 轮第 18 条；规矩 ⑥）", () => {
    const parts = [cand("ab", "AB", "AB"), cand("o", "01", "01"), cand("n", "N", "N")];
    const L1 = [...parts, cand("w", "AB 01", "AB 01")];
    let s = pasteConfirm(initialPaste(), "AB 01", "click", L1, ok());
    assert.deepEqual([sel(s), pasteNotes(s, L1).ambiguous], [[], ["AB 01"]], "整段和半截都在：说不清");
    s = pasteListChanged(s, parts, ok());
    s = pasteConfirm(pasteEdited(s, "N"), "N", "click", parts, ok());
    assert.deepEqual(sel(s), ["n"]);
    s = pasteConfirm(pasteEdited(s, "AB 01, N"), "AB 01, N", "blur", parts, ok());
    assert.deepEqual([sel(s), pasteNotes(s, parts).ambiguous], [["n"], ["AB 01"]], "框外那段这一轮说不清过：照旧说不清，不拆开勾 AB、01");
    s = pasteConfirm(s, "AB 01, N", "click", parts, ok());
    assert.deepEqual(sel(s), ["ab", "n", "o"], "员工对着这一段点「匹配并勾选」：按现在的列表重新认");
  });
  await check("A45 员工勾上一张 ≠ 确认了这个号的全部货（Codex 审查第 7 轮第 2 条）：① 粘了 X、取消又勾回原单 X，后来 X 拆出了子单（原单自己还剩货）—— 写「原来对上的那张变了」（原来只剩员工记的自己的号，一句不说）；② 整票 X 后来变成原单剩货 + 子单，员工勾回子单（说）、又勾上再取消原单剩的货 —— 照说（原来勾上原单剩的货那一下把 X 当成了它的，取消以后一句不说）", () => {
    const L1 = [cand("x", "X", "X"), cand("n", "N", "N")];
    const L2 = [cand("x", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X,N", "click", L1, ok());
    s = pasteToggle(s, "x", L1);
    s = pasteToggle(s, "x", L1);
    assert.deepEqual(sel(s), ["n", "x"]);
    s = pasteListChanged(s, L2, ok());
    assert.deepEqual([sel(s), pasteNotes(s, L2).changed], [["n", "x"], ["X"]], "① X 拆出了子单、X-1 没勾：说");
    const whole1 = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    const partial = [cand("p", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    let t = pasteConfirm(initialPaste(), "X,N", "click", whole1, ok());
    t = pasteListChanged(t, partial, ok());
    t = pasteToggle(t, "x1", partial);
    assert.deepEqual(pasteNotes(t, partial).changed, ["X"], "② 只勾回子单：说");
    t = pasteToggle(t, "p", partial);
    assert.deepEqual(pasteNotes(t, partial).changed, [], "原单剩的货也勾上了：X 的都勾着，收");
    t = pasteToggle(t, "p", partial);
    assert.deepEqual([sel(t), pasteNotes(t, partial).changed], [["n", "x1"], ["X"]], "② 又取消原单剩的货：照说");
  });
  await check("A46 员工取消过的号、它原来那张后来改了号（别的单拿了这个号），员工把改了号的那张勾回去：这个号照旧不自动勾别的单 —— 框里添个逗号离开框也不勾，写「原来对上的那张变了」；点「匹配并勾选」才勾（Codex 审查第 7 轮第 3 条：原来勾回去就解冻，一添逗号多勾一张）", () => {
    const L1 = [cand("n", "N", "N"), cand("m", "M", "M")];
    const L2 = [cand("n", "B", "B"), cand("m", "M", "M"), cand("n2", "N", "N")];
    let s = pasteConfirm(initialPaste(), "N,M", "click", L1, ok());
    s = pasteToggle(s, "n", L1);
    s = pasteListChanged(s, L2, ok());
    s = pasteToggle(s, "n", L2);
    assert.deepEqual([sel(s), pasteNotes(s, L2).changed], [["m", "n"], ["N"]], "勾回去那一下：不再说「你刚才自己取消过」（不说也不对），改说原来对上的那张变了");
    s = pasteConfirm(pasteEdited(s, "N,M,"), "N,M,", "blur", L2, ok());
    const notes = pasteNotes(s, L2);
    assert.deepEqual([sel(s), notes.changed, notes.skipped], [["m", "n"], ["N"], []], "不多勾 n2，写原来对上的那张变了");
    s = pasteConfirm(s, "N,M,", "click", L2, ok());
    assert.deepEqual(sel(s), ["m", "n", "n2"], "员工点「匹配并勾选」：要的就是框里的 N");
  });
  await check("A47 列表在拉、框里的字等着比的时候员工自己勾了一张（Codex 审查第 7 轮第 4 条）：① 勾的是整段那张 AB 01，拉回来它改了号、列表出现拆开的 AB、01 —— 说不清，不自动勾 AB、01；② 反过来勾的是拆开的 AB、01，拉回来出现整段 AB 01 —— 也说不清、不自动勾整段（原来两种都悄悄多勾）", () => {
    const L0 = [cand("w", "AB 01", "AB 01"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "AB 01,N", "click", L0, ok({ loading: true }));
    s = pasteToggle(s, "w", L0);
    const L1 = [cand("w", "B", "B"), cand("ab", "AB", "AB"), cand("o", "01", "01"), cand("n", "N", "N")];
    s = pasteListChanged(s, L1, ok());
    assert.deepEqual([sel(s), pasteNotes(s, L1).ambiguous], [["n", "w"], ["AB 01"]], "① 不自动勾 AB、01");
    const R0 = [cand("ab", "AB", "AB"), cand("o", "01", "01"), cand("n", "N", "N")];
    let r = pasteConfirm(initialPaste(), "AB 01,N", "click", R0, ok({ loading: true }));
    r = pasteToggle(r, "ab", R0);
    r = pasteToggle(r, "o", R0);
    const R1 = [cand("ab", "A1", "A1"), cand("o", "O1", "O1"), cand("w", "AB 01", "AB 01"), cand("n", "N", "N")];
    r = pasteListChanged(r, R1, ok());
    assert.deepEqual([sel(r), pasteNotes(r, R1).ambiguous], [["ab", "n", "o"], ["AB 01"]], "② 不自动勾整段");
    // ③ 勾的时候那份列表里整段和半截都在（说不清）、员工勾了整段那张；拉回来整段那张没了 —— 照旧说不清，不自动勾 AB、01
    const Q0 = [cand("w", "AB 01", "AB 01"), cand("ab", "AB", "AB"), cand("o", "01", "01"), cand("n", "N", "N")];
    let q = pasteConfirm(initialPaste(), "AB 01,N", "click", Q0, ok({ loading: true }));
    q = pasteToggle(q, "w", Q0);
    const Q1 = [cand("ab", "AB", "AB"), cand("o", "01", "01"), cand("n", "N", "N")];
    q = pasteListChanged(q, Q1, ok());
    assert.deepEqual([sel(q), pasteNotes(q, Q1).ambiguous], [["n", "w"], ["AB 01"]], "③ 说不清那段里勾了一张：照旧说不清");
  });
  await check("A48 带空格那段还没认定过怎么拆、手上这份不全（Codex 审查第 7 轮第 5 条）：两份不全的列表一换（第二份里只有整段那张），照旧「先没勾」、不变成「没能确认」—— 不然能只派一部分；「AB 01,AB,N」「AB,N,AB 01」两种写法一样先没勾", () => {
    const C1 = [cand("ab", "AB", "AB"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "AB 01,N", "click", C1, ok({ error: "超过上限" }));
    assert.deepEqual([sel(s), pasteNotes(s, C1).held], [["n"], ["AB 01"]]);
    const C2 = [cand("w", "AB 01", "AB 01"), cand("n", "N", "N")];
    s = pasteListChanged(s, C2, ok({ error: "超过上限" }));
    const n2 = pasteNotes(s, C2, ok({ error: "超过上限" }));
    assert.deepEqual([sel(s), n2.held, n2.missing], [["n"], ["AB 01"], []], "第二份不全的列表：照旧先没勾（原来变成没能确认 AB、01）");
    for (const text of ["AB 01,AB,N", "AB,N,AB 01"]) {
      const t = pasteConfirm(initialPaste(), text, "click", C1, ok({ error: "超过上限" }));
      assert.deepEqual(pasteNotes(t, C1, ok({ error: "超过上限" })).held, ["AB 01"], text);
    }
  });
  await check("A49 手上这份不全时，没拉到的那几张不算没了（Codex 审查第 7 轮第 6 条）：X 分成 X-1、X-2、只勾了 X-1，后来一份不全的列表里只有 X-1 —— 「分成了几张」照说、照旧列 X-2；原来整票的 X 后来分成两张（「原来对上的那张变了」），不全的列表里只有 X-1 —— 也照说；拉全了两张都勾上才收（原来都当成勾全了）", () => {
    const S1 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X,N", "click", S1, ok());
    s = pasteToggle(s, "x1", S1);
    assert.deepEqual(pasteNotes(s, S1).split, [{ no: "X", children: ["X-1", "X-2"] }]);
    const cut = [cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    s = pasteListChanged(s, cut, ok({ error: "超过上限" }));
    assert.deepEqual(pasteNotes(s, cut, ok({ error: "超过上限" })).split, [{ no: "X", children: ["X-1", "X-2"] }], "X-2 没拉到：照说");
    const Wl = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    let b = pasteConfirm(initialPaste(), "X,X-1,N", "click", Wl, ok());
    b = pasteListChanged(b, S1, ok());
    assert.deepEqual(pasteNotes(b, S1).changed, ["X"]);
    b = pasteListChanged(b, cut, ok({ error: "超过上限" }));
    assert.deepEqual(pasteNotes(b, cut, ok({ error: "超过上限" })).changed, ["X"], "不全的列表里只看得到 X-1：照说");
    b = pasteListChanged(b, S1, ok());
    b = pasteToggle(b, "x2", S1);
    assert.deepEqual(pasteNotes(b, S1, ok()).changed, [], "拉全了、两张都勾上：收");
  });
  await check("A50 列表在拉时收到、画在页面上的那份也是证据（Codex 审查第 7 轮第 7 条）：员工自己勾的 X-1 在那份里写成了整票 X，后来拉全了它不见了 —— 「勾着但列表里没有」写 X（原来写旧的 X-1）；点「取消这几张」以后同号整票换了一张回来，也不悄悄勾上", () => {
    let s = pasteToggle(initialPaste(), "x1", [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")]);
    s = pasteListChanged(s, [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")], ok({ loading: true }));
    const L2 = [cand("n", "N", "N")];
    s = pasteListChanged(s, L2, ok());
    assert.deepEqual(pasteNotes(s, L2, ok()).hidden, [{ id: "x1", label: "X" }], "写在拉时那份里的号 X");
    s = pasteConfirm(s, "X,N", "click", L2, ok());
    s = pasteDropMany(s, ["x1"], L2);
    const L3 = [cand("x1new", "X-1", "X", "X"), cand("n", "N", "N")];
    s = pasteListChanged(s, L3, ok());
    assert.deepEqual([sel(s), pasteNotes(s, L3).skipped], [["n"], ["X"]], "同号整票换了一张回来：不悄悄勾上");
    // 在拉时收到的那份只记证据：等着比的字照旧等着、不拿它补勾（拉完才比，2026-12-25 的规矩）
    const p0 = pasteConfirm(initialPaste(), "N", "click", [cand("n", "N", "N")], ok({ loading: true }));
    const p1 = pasteListChanged(p0, [cand("n", "N", "N")], ok({ loading: true }));
    assert.deepEqual([sel(p1), pasteNotes(p1, [cand("n", "N", "N")]).pending], [[], true], "在拉：照旧等着");
  });
  await check("A51 「已经取消勾选」那句：撤掉它的那张后来又被粘的别的号勾上、这个号现在指着的也都勾着了，就收（Codex 审查第 7 轮建议 12）；只勾原单剩的货不收", () => {
    const whole1 = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    const partial = [cand("p", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X,N", "click", whole1, ok());
    s = pasteListChanged(s, partial, ok());
    assert.deepEqual(pasteNotes(s, partial).revoked, ["X"]);
    assert.deepEqual(pasteNotes(pasteToggle(s, "p", partial), partial).revoked, ["X"], "只勾原单剩的货：照说");
    const again = pasteConfirm(pasteEdited(s, "X,N,X-1"), "X,N,X-1", "blur", partial, ok());
    assert.deepEqual([sel(again), pasteNotes(again, partial).revoked], [["n", "x1"], ["X"]], "x1 又被 X-1 勾上，可 X 现在分成两张、原单剩的货没勾：照说");
    s = pasteListChanged(s, whole1, ok());
    s = pasteConfirm(pasteEdited(s, "X,N,X-1"), "X,N,X-1", "blur", whole1, ok());
    assert.deepEqual([sel(s), pasteNotes(s, whole1).revoked], [["n", "x1"], []], "x1 又被 X-1 勾上、X 整票指着它：收（原来还说已经取消勾选）");
  });
  await check("A52 列表不可信时的几处（Codex 审查第 7 轮第 14 条点名「改了也全绿」）：① 在拉时点「匹配并勾选」不忘记框里那一段认定过的解析 —— 拉回来解析变了说不清，不自动勾整段；② 可能是旧的时点也不忘 —— 照记下的认、不说先没勾；③ 认定过解析的段，在不全的列表里看到整段和半截都在 —— 说不清、撤掉拆开勾的；④ 不全的列表也记下勾着那几张现在写哪个号", () => {
    const L1 = [cand("ab", "AB", "AB"), cand("o", "01", "01"), cand("n", "N", "N")];
    let a = pasteConfirm(initialPaste(), "AB 01", "click", L1, ok());
    assert.deepEqual(sel(a), ["ab", "o"]);
    a = pasteConfirm(a, "AB 01", "click", L1, ok({ loading: true }));
    const L2 = [cand("w", "AB 01", "AB 01"), cand("n", "N", "N")];
    a = pasteListChanged(a, L2, ok());
    assert.deepEqual([sel(a), pasteNotes(a, L2).ambiguous], [[], ["AB 01"]], "① 不自动勾整段");
    const onlyW = [cand("w", "AB 01", "AB 01")];
    let b = pasteConfirm(initialPaste(), "AB 01", "click", L1, ok());
    b = pasteConfirm(b, "AB 01", "click", onlyW, ok({ stale: true }));
    assert.deepEqual([sel(b), pasteNotes(b, onlyW, ok({ stale: true })).held], [["ab", "o"], []], "② 照记下的认");
    let c = pasteConfirm(initialPaste(), "AB 01", "click", L1, ok());
    const C2 = [...L1, cand("w", "AB 01", "AB 01")];
    c = pasteListChanged(c, C2, ok({ error: "超过上限" }));
    assert.deepEqual([sel(c), pasteNotes(c, C2).ambiguous], [[], ["AB 01"]], "③ 看到的冲突：说不清、撤掉");
    let d = pasteToggle(initialPaste(), "x1", [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X")]);
    d = pasteListChanged(d, [cand("x1", "X-1", "X", "X")], ok({ stale: true }));
    d = pasteListChanged(d, [cand("n", "N", "N")], ok());
    assert.deepEqual(pasteNotes(d, [cand("n", "N", "N")], ok()).hidden, [{ id: "x1", label: "X" }], "④ 写不全那份里的号");
  });
  await check("A53 只勾了原单剩的货（X 还有子单 X-1 没勾）：一份不全的列表里两张都没拉到、再拉全 —— 「分成了几张」照说（Codex 审查第 8 轮第 1 条：原来员工记着的号把 X 当成勾上了，拉全了也不再比，X-1 悄悄落下）", () => {
    const full = [cand("x", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X,N", "click", full, ok());
    s = pasteToggle(s, "x", full);
    assert.deepEqual(pasteNotes(s, full).split, [{ no: "X", children: ["X（原单剩的货）", "X-1"] }]);
    const cut = [cand("n", "N", "N")];
    s = pasteListChanged(s, cut, ok({ error: "超过上限" }));
    assert.deepEqual(pasteNotes(s, cut, ok({ error: "超过上限" })).split.map((x) => x.no), ["X"], "这份里两张都没拉到：照说");
    s = pasteListChanged(s, full, ok());
    assert.deepEqual([sel(s), pasteNotes(s, full, ok()).split], [["n", "x"], [{ no: "X", children: ["X（原单剩的货）", "X-1"] }]], "拉全了：照说");
  });
  await check("A54 X 分成 X-1、X-2、只勾了 X-1，列表不全（只拉到 X-1）时员工又点「匹配并勾选」/ 改字离开框重新比：「分成了几张」照说、照旧列 X-2（dsh 审查第 8 轮第 1 条、Codex 第 8 轮第 2 条：原来重新解析就丢了，能只派 X-1）", () => {
    const S1 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    const cut = [cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    const bad = ok({ error: "超过上限" });
    let s = pasteConfirm(initialPaste(), "X,N", "click", S1, ok());
    s = pasteToggle(s, "x1", S1);
    s = pasteListChanged(s, cut, bad);
    const clicked = pasteConfirm(s, "X,N", "click", cut, bad);
    assert.deepEqual([sel(clicked), pasteNotes(clicked, cut, bad).split], [["n", "x1"], [{ no: "X", children: ["X-1", "X-2"] }]], "点匹配：照说");
    const blurred = pasteConfirm(pasteEdited(s, "X,N,"), "X,N,", "blur", cut, bad);
    assert.deepEqual(pasteNotes(blurred, cut, bad).split, [{ no: "X", children: ["X-1", "X-2"] }], "改字离开框：照说");
    // 原来整票的 X 后来分成两张（「原来对上的那张变了」），不全的列表里改字再比：照样写出 X 还有 X-2
    const Wl = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    let b = pasteConfirm(initialPaste(), "X,X-1,N", "click", Wl, ok());
    b = pasteListChanged(b, S1, ok());
    b = pasteListChanged(b, cut, bad);
    b = pasteConfirm(pasteEdited(b, "X,X-1,N,"), "X,X-1,N,", "blur", cut, bad);
    assert.deepEqual(pasteNotes(b, cut, bad).split, [{ no: "X", children: ["X-1", "X-2"] }], "改字再比：照样列出 X-2");
  });
  await check("A55 X 分成的两张都勾上了，列表在拉时收到的那份里冒出了第三张 X-3：「分成了几张」照说、列出 X-3；拉完照说，三张都勾上才收（Codex 审查第 8 轮第 2 条：原来在拉时收到的那份不记，X-3 一句不说）", () => {
    const S1 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X,N", "click", S1, ok());
    s = pasteToggle(pasteToggle(s, "x1", S1), "x2", S1);
    assert.deepEqual(pasteNotes(s, S1, ok()).split, []);
    const S3 = [...S1, cand("x3", "X-3", "X-3", "X")];
    s = pasteListChanged(s, S3, ok({ loading: true }));
    assert.deepEqual(pasteNotes(s, S3, ok({ loading: true })).split, [{ no: "X", children: ["X-1", "X-2", "X-3"] }], "在拉时冒出 X-3：照说");
    s = pasteListChanged(s, S3, ok());
    assert.deepEqual(pasteNotes(s, S3, ok()).split, [{ no: "X", children: ["X-1", "X-2", "X-3"] }], "拉完了：照说");
    s = pasteToggle(s, "x3", S3);
    assert.deepEqual(pasteNotes(s, S3, ok()).split, [], "三张都勾上：收");
    // 在拿全的列表上见过、都勾上了，再重拉（在拉那几十秒）：不冒出来（dsh 审查第 8 轮建议 2：原来不全的列表一律不算勾全，提示又挂出来）
    s = pasteListChanged(s, S3, ok({ loading: true }));
    assert.deepEqual(pasteNotes(s, S3, ok({ loading: true })).split, [], "重拉那会儿：不冒出来");
  });
  await check("A56 「分成了几张」那份记忆，框清空了、什么都没勾也照样跟着列表核（dsh 审查第 9 轮第 1 条、Codex 第 9 轮第 2 条）：① 拿全的列表上 X 合回了整票 → 忘掉，后来不全的列表里勾着整票那张、X 没拉到，不说「分成了几张」；② 拿全的列表上 X 多了 X-3 → 记上，后来不全的列表里勾了 X-1、X-2，照说 X-3", () => {
    const S1 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    const bad = ok({ error: "超过上限" });
    let a = pasteConfirm(initialPaste(), "X", "click", S1, ok());
    a = pasteEdited(a, "");
    a = pasteListChanged(a, [cand("xw", "X", "X"), cand("n", "N", "N")], ok());
    a = pasteConfirm(a, "X,N", "click", [cand("xw", "X", "X"), cand("n", "N", "N")], bad);
    a = pasteConfirm(a, "X,N", "click", [cand("n", "N", "N")], bad);
    assert.deepEqual([sel(a), pasteNotes(a, [cand("n", "N", "N")], bad).split], [["n", "xw"], []], "① 整票那张勾着：不说分成了几张");
    let b = pasteConfirm(initialPaste(), "X", "click", S1, ok());
    b = pasteEdited(b, "X,N");
    b = pasteListChanged(b, [...S1, cand("x3", "X-3", "X-3", "X")], ok());
    b = pasteListChanged(b, S1, bad);
    b = pasteConfirm(b, "X,N", "blur", S1, bad);
    b = pasteToggle(pasteToggle(b, "x1", S1), "x2", S1);
    assert.deepEqual(pasteNotes(b, S1, bad).split, [{ no: "X", children: ["X-1", "X-2", "X-3"] }], "② 照说 X-3");
  });
  await check("A57 列表在拉时头一回粘了 X,N、员工勾了原单剩的货 X：在拉时收到的那份里有 X、X-1，后来报错只拿到 N，再拉全 —— 「分成了几张」照说（Codex 审查第 9 轮第 1 条：原来等着比的字里的号不记、员工记着的号又被当成勾上了，X-1 悄悄落下）", () => {
    const L = [cand("p", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X,N", "click", L, ok({ loading: true }));
    s = pasteToggle(s, "p", L);
    s = pasteListChanged(s, L, ok({ loading: true }));
    s = pasteListChanged(s, [cand("n", "N", "N")], ok({ error: "超过上限" }));
    assert.deepEqual(pasteNotes(s, [cand("n", "N", "N")], ok({ error: "超过上限" })).split.map((x) => x.no), ["X"], "报错只拿到 N：照说");
    s = pasteListChanged(s, L, ok());
    assert.deepEqual([sel(s), pasteNotes(s, L, ok()).split], [["n", "p"], [{ no: "X", children: ["X（原单剩的货）", "X-1"] }]], "拉全了：照说");
    // 没勾任何一张、只靠等着比的那段字：在拉时收到的那份里 X 分成了 X-1、X-2，后来报错只拿到 N —— 照说分成了几张，不只说没能确认
    const S1 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    let w = pasteConfirm(initialPaste(), "X,N", "click", S1, ok({ loading: true }));
    w = pasteListChanged(w, S1, ok({ loading: true }));
    w = pasteListChanged(w, [cand("n", "N", "N")], ok({ error: "超过上限" }));
    assert.deepEqual(pasteNotes(w, [cand("n", "N", "N")], ok({ error: "超过上限" })).split, [{ no: "X", children: ["X-1", "X-2"] }], "等着比的字里的号也记");
  });
  await check("A58 拿全过的 X-1、X-2 都勾上了，不全的列表里冒出 X-3、员工也勾上：「分成了几张」照说，等拿全的列表见齐了才收（Codex 审查第 9 轮第 3 条：原来不全的列表里新冒出来的也算见齐过）；头一回就是在不全的列表里看到分成几张的，都勾上也照说", () => {
    const S1 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    const S3 = [...S1, cand("x3", "X-3", "X-3", "X")];
    const bad = ok({ error: "超过上限" });
    let s = pasteConfirm(initialPaste(), "X,N", "click", S1, ok());
    s = pasteToggle(pasteToggle(s, "x1", S1), "x2", S1);
    s = pasteListChanged(s, S3, bad);
    s = pasteToggle(s, "x3", S3);
    assert.deepEqual(pasteNotes(s, S3, bad).split, [{ no: "X", children: ["X-1", "X-2", "X-3"] }], "不全的列表里新冒出来的勾上了：照说");
    s = pasteListChanged(s, S3, ok());
    assert.deepEqual(pasteNotes(s, S3, ok()).split, [], "拿全的列表见齐了、都勾着：收");
    const cut = [cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    let t = pasteConfirm(initialPaste(), "X,N", "click", cut, bad);
    t = pasteToggle(t, "x1", cut);
    assert.deepEqual(pasteNotes(t, cut, bad).split, [{ no: "X", children: ["X-1"] }], "头一回在不全的列表里看到：勾上了也照说");
  });
  await check("A59 原来分成了几张的 X，手上不全时写进一段带空格的新字（X Y）：照旧「先没勾」，离开框再点匹配也不解开（Codex 审查第 9 轮第 4 条：原来记着的分柜让这一段算认定过了拆法，点匹配 Y 就从先没勾变成没能确认）", () => {
    const S1 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    const cut = [cand("n", "N", "N")];
    const bad = ok({ error: "超过上限" });
    let s = pasteConfirm(initialPaste(), "X,N", "click", S1, ok());
    s = pasteListChanged(s, cut, bad);
    s = pasteConfirm(pasteEdited(s, "X Y,N"), "X Y,N", "blur", cut, bad);
    assert.deepEqual(pasteNotes(s, cut, bad).held, ["X Y"], "离开框：先没勾");
    s = pasteConfirm(s, "X Y,N", "click", cut, bad);
    assert.deepEqual(pasteNotes(s, cut, bad).held, ["X Y"], "再点匹配：照旧先没勾");
  });
  await check("A60 原来分成了几张的 X，不全的列表里后台已经说它整票了（X-1 写成 X）、照常勾上；下一份不全的列表里没有 X、再点匹配：照旧勾着、不说「分成了几张」（Codex 审查第 9 轮建议 6：原来旧的记忆压过了真的粘贴绑定）", () => {
    const S1 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    const bad = ok({ error: "超过上限" });
    let s = pasteConfirm(initialPaste(), "X,N", "click", S1, ok());
    const whole = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    s = pasteListChanged(s, whole, bad);
    assert.deepEqual(sel(s), ["n", "x1"]);
    s = pasteConfirm(s, "X,N", "click", [cand("n", "N", "N")], bad);
    assert.deepEqual([sel(s), pasteNotes(s, [cand("n", "N", "N")], bad).split], [["n", "x1"], []]);
    // 没有粘贴绑着也一样：不全的列表里后台说它整票了 → 忘掉；下一份不全的列表里没有 X，再粘 X 只说没能确认，不翻出旧的「分成了几张」
    let t = pasteConfirm(initialPaste(), "X", "click", S1, ok());
    t = pasteEdited(t, "");
    t = pasteListChanged(t, whole, bad);
    t = pasteConfirm(t, "X,N", "click", [cand("n", "N", "N")], bad);
    const nt = pasteNotes(t, [cand("n", "N", "N")], bad);
    assert.deepEqual([nt.split, nt.missing], [[], ["X"]], "后台说过整票：不翻旧账");
  });
  await check("A62 员工自己勾的那张记着的号（claim）：① 它在拿全的列表上拆出了子单，记下分成了几张 —— 后来不全的列表里再粘这个号，照样说分成了几张；② 它在这份不全的列表里没拉到：粘的这个号挂在它名下等再比 —— 不当成勾上了（Codex 审查第 9 轮第 1 条），也不写「没能确认、未加入」（它勾着），它后来改了号说「原来对上的那张变了」、不另勾拿了这个号的那张（第 10 次复查第 2 条），拉全了照常对上它", () => {
    const bad = ok({ error: "超过上限" });
    let a = pasteToggle(initialPaste(), "p", [cand("p", "X", "X"), cand("n", "N", "N")]);
    a = pasteListChanged(a, [cand("p", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")], ok());
    a = pasteConfirm(a, "X,N", "click", [cand("n", "N", "N")], bad);
    assert.deepEqual(pasteNotes(a, [cand("n", "N", "N")], bad).split, [{ no: "X", children: ["X（原单剩的货）", "X-1"] }], "① 照样说分成了几张");
    let b = pasteToggle(initialPaste(), "n", [cand("n", "N", "N"), cand("m", "M", "M")]);
    b = pasteConfirm(b, "N,M", "click", [cand("m", "M", "M")], bad);
    assert.deepEqual([sel(b), pasteNotes(b, [cand("m", "M", "M")], bad).missing], [["m", "n"], []], "② 没拉到：挂在它名下，不写未加入");
    const renamed = [cand("n", "B", "B"), cand("m", "M", "M"), cand("n2", "N", "N")];
    const c = pasteListChanged(b, renamed, ok());
    assert.deepEqual([sel(c), pasteNotes(c, renamed, ok()).changed], [["m", "n"], ["N"]], "它改了号：说原来对上的那张变了，不另勾 n2");
    b = pasteListChanged(b, [cand("n", "N", "N"), cand("m", "M", "M")], ok());
    assert.deepEqual([sel(b), pasteNotes(b, [cand("n", "N", "N"), cand("m", "M", "M")], ok()).missing, pasteChecks(b)], [["m", "n"], [], [{ shipmentId: "m", trackingNo: "M", how: "own" }]], "拉全了：对上它");
  });
  await check("A63 员工自己勾了原单剩的货 X、列表在拉时粘了 X,N；不全的列表里 X-1 这会儿写成 X（挑中的是另一张）：不认原单剩的货已经勾上、也不另勾 X-1；拉全了照说分成了几张（Codex 审查第 10 次复查第 1 条：原来认成勾上了，拉全了不再比）", () => {
    const L = [cand("p", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X,N", "click", L, ok({ loading: true }));
    s = pasteToggle(s, "p", L);
    s = pasteListChanged(s, L, ok({ loading: true }));
    const cut = [cand("n", "N", "N"), cand("x1", "X-1", "X", "X")];
    s = pasteListChanged(s, cut, ok({ error: "超过上限" }));
    assert.deepEqual(sel(s), ["n", "p"], "不另勾 X-1");
    s = pasteListChanged(s, L, ok());
    assert.deepEqual([sel(s), pasteNotes(s, L, ok()).split], [["n", "p"], [{ no: "X", children: ["X（原单剩的货）", "X-1"] }]], "拉全了：照说");
  });
  await check("A64 员工自己勾了 AB、01，不全的列表里粘 AB 01,N（离开框再点匹配）；拉全了 AB、01 改了号、出现整段 AB 01 那张：说不清，不自动多勾整段那张（Codex 审查第 10 次复查第 3 条：原来这一段的拆法没记下，拉全了换成整段勾上）", () => {
    const L = [cand("ab", "AB", "AB"), cand("o", "01", "01"), cand("n", "N", "N")];
    let s = pasteToggle(pasteToggle(initialPaste(), "ab", L), "o", L);
    const cut = [cand("n", "N", "N")];
    const bad = ok({ error: "超过上限" });
    s = pasteListChanged(s, cut, bad);
    s = pasteConfirm(pasteEdited(s, "AB 01,N"), "AB 01,N", "blur", cut, bad);
    s = pasteConfirm(s, "AB 01,N", "click", cut, bad);
    const full = [cand("ab", "A1", "A1"), cand("o", "O1", "O1"), cand("w", "AB 01", "AB 01"), cand("n", "N", "N")];
    s = pasteListChanged(s, full, ok());
    assert.deepEqual([sel(s), pasteNotes(s, full, ok()).ambiguous], [["ab", "n", "o"], ["AB 01"]]);
  });
  await check("A65 「分成了几张」的记忆别的几个时机（Codex 审查第 10 次复查建议 6、7，dsh 第 10 次复查第 3、4 条）：① 列表在拉时头一回粘、中间没再收到别的列表，拉回来报错只拿到一部分 —— 照样列出没拉到的那张；② 拿全的列表里这个号整个找不到了 → 忘掉，后来不全的列表里再粘它只说没能确认；③ 不全的列表里 X-1 卸了重装（同号换了一张）—— 「分成了几张」里 X-1 只写一遍；④ 在拉时后台说 X 又整票了 —— 不说分成了几张；⑤ 粘贴绑着的号在拿全的列表里分开了（绑定撤掉）—— 撤掉之前就记下；⑥ 先没勾那一段里没拉到的那截不混进「没能确认」", () => {
    const S1 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    const bad = ok({ error: "超过上限" });
    let a = pasteConfirm(initialPaste(), "X,N", "click", S1, ok({ loading: true }));
    a = pasteListChanged(a, [cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")], bad);
    assert.deepEqual(pasteNotes(a, [cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")], bad).split, [{ no: "X", children: ["X-1", "X-2"] }], "① 照样列出 X-2");
    let b = pasteConfirm(initialPaste(), "X", "click", S1, ok());
    b = pasteEdited(b, "");
    b = pasteListChanged(b, [cand("n", "N", "N")], ok());
    b = pasteConfirm(b, "X,N", "click", [cand("n", "N", "N")], bad);
    const nb = pasteNotes(b, [cand("n", "N", "N")], bad);
    assert.deepEqual([nb.split, nb.missing], [[], ["X"]], "② 拿全的列表里找不到了：忘掉");
    let c = pasteConfirm(initialPaste(), "X,N", "click", S1, ok());
    c = pasteToggle(c, "x1", S1);
    const swapped = [cand("x1b", "X-1", "X-1", "X"), cand("n", "N", "N")];
    c = pasteListChanged(c, swapped, bad);
    assert.deepEqual(pasteNotes(c, swapped, bad).split.map((x) => x.children), [["X-1", "X-2"]], "③ X-1 只写一遍");
    let d = pasteConfirm(initialPaste(), "X,N", "click", S1, ok());
    d = pasteToggle(pasteToggle(d, "x1", S1), "x2", S1);
    const wholeAgain = [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")];
    d = pasteListChanged(d, wholeAgain, ok({ loading: true }));
    assert.deepEqual(pasteNotes(d, wholeAgain, ok({ loading: true })).split, [], "④ 后台说整票了：不说");
    // ⑤ 原来粘 X 勾上整票、框清空了；拿全的列表里 X 分成了两张（绑定撤掉）—— 撤掉之前就记下 X 分成了几张：后来不全的列表里再粘 X，照样说
    let e = pasteConfirm(initialPaste(), "X", "click", [cand("x1", "X-1", "X", "X"), cand("n", "N", "N")], ok());
    e = pasteEdited(e, "");
    e = pasteListChanged(e, S1, ok());
    e = pasteConfirm(e, "X,N", "click", [cand("n", "N", "N")], bad);
    assert.deepEqual(pasteNotes(e, [cand("n", "N", "N")], bad).split, [{ no: "X", children: ["X-1", "X-2"] }], "⑤ 撤掉绑定之前就记下");
    // ⑥ 认定过拆法的带空格段（AB 01 → AB、01），员工取消了那两张；手上不全时点匹配：AB 拉到了先没勾、01 没拉到 —— 整段说「先没勾」，01 不再混进「没能确认」
    const L1 = [cand("ab", "AB", "AB"), cand("o", "01", "01"), cand("n", "N", "N")];
    let f = pasteConfirm(initialPaste(), "AB 01", "click", L1, ok());
    f = pasteToggle(pasteToggle(f, "ab", L1), "o", L1);
    const cutAB = [cand("ab", "AB", "AB"), cand("n", "N", "N")];
    f = pasteConfirm(f, "AB 01", "click", cutAB, bad);
    const nf = pasteNotes(f, cutAB, bad);
    assert.deepEqual([nf.held, nf.missing], [["AB 01"], []], "⑥ 01 不混进没能确认");
  });
  await check("A61 「分成了几张」的记忆别的几处（Codex 审查第 9 轮建议 8 点名「改了也全绿」）：在拉时点「匹配并勾选」不忘，拉回来报错只拿到一部分，照样列出没拉到的那张", () => {
    const S1 = [cand("x1", "X-1", "X-1", "X"), cand("x2", "X-2", "X-2", "X"), cand("n", "N", "N")];
    let s = pasteConfirm(initialPaste(), "X,N", "click", S1, ok());
    s = pasteToggle(s, "x1", S1);
    s = pasteConfirm(s, "X,N", "click", S1, ok({ loading: true }));
    const cut = [cand("x1", "X-1", "X-1", "X"), cand("n", "N", "N")];
    s = pasteListChanged(s, cut, ok({ error: "超过上限" }));
    assert.deepEqual(pasteNotes(s, cut, ok({ error: "超过上限" })).split, [{ no: "X", children: ["X-1", "X-2"] }]);
  });
  await check("A42 两处保险真跑（Codex 审查第 6 轮第 17 条：原来写成「拆了也不红」）：① 拿一份没核过的列表确认框里的字、那一段说不清了 —— 以前从这段勾上的一起撤掉；② 没记下解析、却有勾着的绑定是从那段来的 —— 跟现在的解析对不上就当说不清。另：只勾了原单剩的货、又刷新了一次同样的列表，整票撤掉那句照说，勾回原来那张才收", () => {
    const ab = cand("ab", "AB", "AB"); const o = cand("o", "01", "01"); const n = cand("n", "N", "N"); const w = cand("w", "AB 01", "AB 01");
    const s = pasteConfirm(initialPaste(), "AB 01", "click", [ab, o, n], ok());
    assert.deepEqual(sel(pasteConfirm(s, "AB 01", "click", [ab, o, w, n], ok())), [], "① 说不清的段不能一边说一边勾着");
    const w2 = cand("w2", "AB  01", "AB  01");
    const t = pasteConfirm(initialPaste(), "AB  01", "click", [w], ok());
    const lost = { ...t, segs: new Map<string, string>() };
    assert.deepEqual(sel(pasteListChanged(lost, [w, w2], ok())), [], "② 原来两张都勾上");
    const whole1 = [cand("x1", "X-1", "X", "X")];
    const partial = [cand("p", "X", "X", undefined, true), cand("x1", "X-1", "X-1", "X")];
    let u = pasteConfirm(initialPaste(), "X", "click", whole1, ok());
    u = pasteListChanged(u, partial, ok());
    u = pasteToggle(u, "p", partial);
    u = pasteListChanged(u, partial, ok());
    assert.deepEqual(pasteNotes(u, partial).revoked, ["X"], "刷新以后照说");
    u = pasteToggle(u, "x1", partial);
    assert.deepEqual(pasteNotes(u, partial).revoked, [], "勾回原来那张：收掉");
  });

  /* ─────────── B 尾端派送工作台（真组件、effect 真跑） ─────────── */
  const opt = (id: string, trackingNo: string, displayTrackingNo?: string, familyParentTrackingNo?: string | null, over: Row = {}) =>
    ({ id, trackingNo, displayTrackingNo, familyParentTrackingNo, clientId: "MM01", itemName: "鞋", packageCount: 5, receiverAddress: "曼谷", ...over });
  const shipments = [opt("x1", "X-1", "X", "X"), opt("y1", "Y-1", "Y-1", "Y"), opt("y2", "Y-2", "Y-2", "Y"), opt("p", "P", "P")];
  // 显示号不是真号的一截（现在的编号规则下不会有，防着以后改编号）：搜显示号也要搜得到
  const oddShipments = [...shipments, opt("odd", "ODD-7", "QQQ", "QQQ")];
  await check("B1 可派送列表写显示号（没分柜的写原单号，一个 -1 都没有）；搜索框输原单号、输 -1、只有显示号对得上的都能搜到那一行", async () => {
    const ui = workspace({ shipments });
    await ui.openCreate();
    assert.deepEqual(ui.options().map((o) => o.no), ["X", "Y-1", "Y-2", "P"]);
    ui.search("X-1");
    assert.deepEqual(ui.options().map((o) => o.no), ["X"], "员工照旧清单输 -1 也要找得到");
    ui.search("X");
    assert.deepEqual(ui.options().map((o) => o.no), ["X"]);
    ui.search("Y");
    assert.deepEqual(ui.options().map((o) => o.no), ["Y-1", "Y-2"]);
    const odd = workspace({ shipments: oddShipments });
    await odd.openCreate();
    odd.search("qqq");
    assert.deepEqual(odd.options().map((o) => o.no), ["QQQ"], "只有显示号对得上也要搜得到");
  });
  await check("B2 粘原单号：没分柜的勾上那张子单；真分柜的出「分成了几张子单」、不勾；不存在的说没找到。提交真发出去：POST 建派送单、只带运单 id", async () => {
    const ui = workspace({ shipments, replies: [{ status: 200, data: { deliveryNo: "WD000009", count: 1, moved: 0, skipped: [] } }] });
    await ui.openCreate();
    ui.paste("X, Y, NOPE");
    assert.match(ui.alert("note"), /1 个原单号分成了几张子单，没有自动勾选/);
    assert.match(ui.alert("note"), /Y：可派送的有 Y-1、Y-2/);
    assert.match(ui.alert("error"), /1 个运单号没找到，未加入：NOPE/);
    assert.deepEqual(ui.checked(), ["X"]);
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.requests[0].method, "POST");
    assert.equal(ui.requests[0].url, "http://fixture/admin/lastmile/orders");
    assert.deepEqual(ui.requests[0].body.shipmentIds, ["x1"], "建派送单照旧传内部 id");
    assert.deepEqual(ui.requests[0].body.pastePicks, [{ shipmentId: "x1", trackingNo: "X", how: "shown" }], "被粘贴勾上的交给后台在锁里再核（Codex 审查第 2、3 轮）");
  });
  await check("B3 改派确认框（还在别的派送单里派送中）写显示号；点取消不发请求", async () => {
    const orders = [{ id: "lm9", deliveryNo: "WD000001", shipmentId: "x1", trackingNo: "X-1", displayTrackingNo: "X", clientId: "MM01", status: "DELIVERING" }];
    const ui = workspace({ shipments, orders, answers: [false] });
    await ui.openCreate();
    ui.paste("X");
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.confirms.length, 1);
    assert.match(ui.confirms[0], /^下面 1 票还在别的派送单里派送中：\nX（WD000001）\n/);
    assert.doesNotMatch(ui.confirms[0], /X-1/);
    assert.equal(ui.requests.length, 0);
  });
  const wd = (over: Row) => ({ id: "lm1", deliveryNo: "WD000002", shipmentId: "x1", trackingNo: "X-1", displayTrackingNo: "X", clientId: "MM01",
    receiverName: "收件人", receiverAddress: "曼谷", itemName: "鞋", packageCount: 5, status: "SIGNED", signPhotoCount: 1, hasSignImage: true, ...over });
  await check("B4 派送单每票写显示号；「物流轨迹」没分柜的开原单那一页、真分柜的开子单自己；老后端不下发照旧写子单号", async () => {
    const ui = workspace({ orders: [wd({}), wd({ id: "lm2", shipmentId: "y1", trackingNo: "Y-1", displayTrackingNo: "Y-1" }), wd({ id: "lm3", shipmentId: "o1", trackingNo: "OLD-1", displayTrackingNo: undefined })] });
    const page = ui.text();
    assert.match(page, /X鞋 · 5件/);
    assert.doesNotMatch(page, /X-1/, "没分柜那票页面上不该再有 -1");
    assert.match(page, /Y-1鞋/);
    assert.match(page, /OLD-1鞋/);
    for (const b of ui.nodes().filter((n) => n.type === "button" && ui.node(n) === "物流轨迹")) b.props.onClick();
    assert.deepEqual(ui.tracks.map((t) => t.trackingNo).sort(), ["OLD-1", "X", "Y-1"]);
  });
  await check("B5 撤销签收、删除：确认框写显示号；点「确定」真发出去 —— 撤销签收 POST /admin/lastmile/unsign 带派送单 id，删除 DELETE 带派送单 id（不是运单号）", async () => {
    const ui = workspace({ orders: [wd({})], canUnsign: true, answers: [true, true],
      replies: [{ status: 200, data: { message: "已撤销" } }, { status: 200, data: { message: "已删除" } }] });
    await ui.nodes().find((n) => n.type === "button" && ui.node(n) === "撤销签收").props.onClick(); await ui.settle();
    await ui.nodes().find((n) => n.type === "button" && ui.node(n) === "删除").props.onClick(); await ui.settle();
    assert.match(ui.confirms[0], /^确定撤销 WD000002 里 X 的签收吗？/);
    assert.equal(ui.confirms[1], "确定从 WD000002 删除运单 X？");
    assert.deepEqual(ui.requests.map((r) => [r.method, r.url, r.body]), [
      ["POST", "http://fixture/admin/lastmile/unsign", { id: "lm1" }],
      ["DELETE", "http://fixture/admin/lastmile/orders?id=lm1", undefined],
    ]);
  });
  await check("B6 看凭证标题、提示、作废确认都写显示号（三处 label 都是 shownNo）；派送单搜索两样号都认", () => {
    const src = read("apps/web/src/modules/lastmile/LastmileDispatchWorkspace.tsx");
    assert.equal((src.match(/const label = shownNo\((?:order|viewer\.order)\);/g) ?? []).length, 3);
    assert.doesNotMatch(src, /order\.trackingNo \|\| order\.shipmentId/, "不能再有直接写真号的地方");
    const groups = buildLastmileWdGroups([wd({}) as any]);
    assert.equal(filterLastmileWdGroups(groups, "X-1", "all").length, 1, "真号照旧搜得到");
    assert.equal(filterLastmileWdGroups(groups, "x", "all").length, 1, "显示号也搜得到");
    assert.equal(filterLastmileWdGroups(buildLastmileWdGroups([wd({ trackingNo: "A-1", displayTrackingNo: "B" }) as any]), "B", "all").length, 1, "只有显示号对得上也算");
  });
  await check("B7 候选整理（真函数）保住显示号、核过的原单号、名下有没有子单；后台 parentTrackingNo 原样不拿来认父子", () => {
    // 经过真的整理函数（Codex 审查第 4 轮建议 12：原来漏传 hasChildren，粘原单号就会把原单剩的货自动勾上，测试照样全绿）。
    // 函数不导出：照 test-small-fixes-1018-source F10，从源码里截出来真跑
    const file = path.resolve(ROOT, "apps/web/src/services/business-api.ts");
    const sf = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    let fnText = "";
    const walk = (n: ts.Node) => { if (!fnText && ts.isFunctionDeclaration(n) && n.name?.text === "toLastmileCandidate") fnText = n.getText(sf); if (!fnText) n.forEachChild(walk); };
    walk(sf);
    assert.ok(fnText, "源码里找不到 toLastmileCandidate");
    const sandbox: Record<string, any> = { module: { exports: {} }, productNamesLabel };
    vm.runInNewContext(ts.transpileModule(`${fnText}\nmodule.exports = toLastmileCandidate;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, sandbox);
    const toLastmileCandidate = sandbox.module.exports as (s: Row) => Row;
    const p = toLastmileCandidate({ id: "p", trackingNo: "P", displayTrackingNo: "P", familyParentTrackingNo: "", parentTrackingNo: "Q", hasChildren: true, clientId: "M1", packageCount: 3 });
    assert.deepEqual([p.displayTrackingNo, p.familyParentTrackingNo, p.hasChildren, "parentTrackingNo" in p], ["P", undefined, true, false]);
    assert.deepEqual(matchPastedNumbers(["P"], [p as any]), { picks: [], split: [{ no: "P", children: ["P（原单剩的货）"] }], missing: [] }, "名下有子单：不自动勾原单剩的货");
    const kid = toLastmileCandidate({ id: "x1", trackingNo: "X-1", displayTrackingNo: "X", familyParentTrackingNo: "X", parentTrackingNo: "X", hasChildren: false });
    assert.deepEqual([kid.displayTrackingNo, kid.familyParentTrackingNo, kid.hasChildren], ["X", "X", false]);
    assert.deepEqual(matchPastedNumbers(["X"], [kid as any]).picks, [whole("x1", "X")]);
    const src = read("apps/web/src/services/business-api.ts");
    const fn = src.slice(src.indexOf("function toLastmileCandidate("), src.indexOf("\n}\n", src.indexOf("function toLastmileCandidate(")));
    assert.match(fn, /displayTrackingNo: s\.displayTrackingNo \|\| undefined,/);
    assert.match(fn, /familyParentTrackingNo: s\.familyParentTrackingNo \|\| undefined,/);
    assert.doesNotMatch(fn, /parentTrackingNo: s\.parentTrackingNo/);
  });
  await check("B8 按原单号自动勾上的那张，列表刷新后不再是整票（卸了一部分，原单又有货）→ 取消勾选、写明请重新确认；提交不会悄悄只派一部分（Codex 审查第 1 轮）", async () => {
    const ui = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")] });
    await ui.openCreate();
    ui.paste("X");
    assert.deepEqual(ui.checked(), ["X"]);
    ui.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("n", "N", "N")] });
    assert.deepEqual(ui.checked(), [], "自动勾的取消了");
    assert.match(ui.alert("note"), /刚才粘贴自动勾上的这几票后来变了（[^）]*），已经取消勾选，请看下面重新确认：X/);
    // 列表再刷一次（没变）：不会反复取消 / 重复提示、也不会自己又勾回去
    ui.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("n", "N", "N")] });
    assert.deepEqual(ui.checked(), []);
    // 员工自己勾上的不算「按原单号勾的」：列表再变也不动它
    ui.toggle("X-1");
    ui.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("n", "N", "N"), opt("m", "M", "M")] });
    assert.deepEqual(ui.checked(), ["X-1"]);
  });
  await check("B9 「分成了几张」的提示跟着列表走：刷新后只剩另一张了就写另一张（Codex / dsh 审查第 1 轮）", async () => {
    const ui = workspace({ shipments: [opt("y1", "Y-1", "Y-1", "Y")] });
    await ui.openCreate();
    ui.paste("Y");
    assert.match(ui.alert("note"), /Y：可派送的有 Y-1/);
    ui.setProps({ lmShipments: [opt("y2", "Y-2", "Y-2", "Y")] });
    assert.match(ui.alert("note"), /Y：可派送的有 Y-2/);
    assert.doesNotMatch(ui.alert("note"), /Y-1/);
    assert.deepEqual(ui.checked(), [], "照旧不自动勾");
  });
  await check("B10 粘的号还在等列表拉完再匹配：「创建」按钮灰着、点了也不建（不然只建手上已经勾的、粘的号悄悄落下）；拉完自动勾上（Codex 审查第 1 轮）", async () => {
    const ui = workspace({ shipments: [opt("a", "A", "A")], replies: [] });
    await ui.openCreate();
    ui.toggle("A");
    ui.setProps({ shipmentsLoading: true });
    ui.paste("X");
    assert.equal(ui.submitButton().props.disabled, true);
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.requests.length, 0);
    assert.match(ui.toasts.join(" / "), /粘贴的运单号还在等可派送运单加载完再匹配/);
    ui.setProps({ shipmentsLoading: false, lmShipments: [opt("a", "A", "A"), opt("x1", "X-1", "X", "X")] });
    assert.deepEqual(ui.checked().sort(), ["A", "X"]);
    assert.equal(ui.submitButton().props.disabled, false);
  });
  await check("B11 员工在等匹配时自己取消勾的、列表没加载出来又好了的：自动重比都不会再勾回来；员工再点「匹配并勾选」才重新勾（Codex 审查第 1 轮）", async () => {
    const base = [opt("xx", "XX", "XX"), opt("yy", "YY", "YY")];
    const ui = workspace({ shipments: base });
    await ui.openCreate();
    ui.toggle("XX");
    ui.setProps({ shipmentsLoading: true });
    ui.paste("XX, YY");
    ui.toggle("XX");
    assert.deepEqual(ui.checked(), []);
    ui.setProps({ shipmentsLoading: false });
    assert.deepEqual(ui.checked(), ["YY"], "等着的那次自动匹配：员工取消的 XX 不勾回来");
    assert.match(ui.alert("note"), /这几个号你刚才自己取消过勾选，没有再自动勾上（要勾就点「匹配并勾选」，或在下面列表里勾）：XX/, "不勾也要写出来，不能悄悄落下（dsh 审查第 2 轮）");
    // 粘 XX 和一个暂时找不到的号，取消 XX；列表变空报错、又恢复 —— 「没加载出来」那句恢复时的重比也不勾回来
    const ui2 = workspace({ shipments: base });
    await ui2.openCreate();
    ui2.paste("XX, ZZ");
    ui2.toggle("XX");
    ui2.setProps({ lmShipments: [], shipmentsError: "网络断了" });
    ui2.setProps({ lmShipments: [...base, opt("zz", "ZZ", "ZZ")], shipmentsError: "" });
    assert.deepEqual(ui2.checked(), ["ZZ"]);
    ui2.clickMatch();
    assert.deepEqual(ui2.checked().sort(), ["XX", "ZZ"], "员工自己点匹配：要的就是这几个号");
  });
  await check("B12 带空格的号：整段认成一个号勾上；整段和半截都对得上的说不清、不勾、列出来", async () => {
    const ui = workspace({ shipments: [opt("w1", "SEA -JL1-1", "SEA -JL1", "SEA -JL1"), opt("a", "YW1 YW2", "YW1 YW2"), opt("b", "YW1", "YW1"), opt("c", "YW2", "YW2")] });
    await ui.openCreate();
    ui.paste("SEA -JL1\nYW1 YW2");
    assert.deepEqual(ui.checked(), ["SEA -JL1"]);
    assert.match(ui.alert("note"), /这几段带空格，说不清是一个号还是几个号，没按它们勾/);
    assert.match(ui.alert("note"), /YW1 YW2/);
    assert.equal(ui.alert("error"), "");
  });

  await check("B13 按原单号勾的那张被卸了重装（同号换成另一张）：撤掉、写明请重新确认，不悄悄换成新那张；后来列表再刷也不自动勾回；员工点「匹配并勾选」才勾、提示收掉（Codex 审查第 2 轮）", async () => {
    const ui = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")] });
    await ui.openCreate();
    ui.paste("X");
    assert.deepEqual(ui.checked(), ["X"]);
    ui.setProps({ lmShipments: [opt("x1b", "X-1", "X", "X"), opt("n", "N", "N")] });
    assert.deepEqual(ui.checked(), [], "不悄悄换成新那张");
    assert.match(ui.alert("note"), /刚才粘贴自动勾上的这几票后来变了（[^）]*），已经取消勾选，请看下面重新确认：X/);
    ui.setProps({ lmShipments: [opt("x1b", "X-1", "X", "X"), opt("n", "N", "N")] });
    assert.deepEqual(ui.checked(), []);
    assert.match(ui.alert("note"), /已经取消勾选/);
    ui.clickMatch();
    assert.deepEqual(ui.checked(), ["X"], "员工自己点匹配：勾上现在那张");
    assert.equal(ui.alert("note"), "", "提示收掉");
  });
  await check("B14 整票 → 卸了一部分 → 又整票：撤掉以后不自动勾回；改了框里的字再比，它照样不勾、那句提示照样在（不能悄悄落下）", async () => {
    const wholeX = [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")];
    const ui = workspace({ shipments: wholeX });
    await ui.openCreate();
    ui.paste("X");
    ui.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("n", "N", "N")] });
    assert.deepEqual(ui.checked(), []);
    ui.setProps({ lmShipments: wholeX });
    assert.deepEqual(ui.checked(), [], "又是整票也不悄悄勾回");
    assert.match(ui.alert("note"), /已经取消勾选，请看下面重新确认：X/);
    ui.type("X, N"); ui.blur();
    assert.deepEqual(ui.checked(), ["N"]);
    assert.match(ui.alert("note"), /已经取消勾选，请看下面重新确认：X/, "改了字那句也不能没");
  });
  await check("B15 按原单号勾的那张从可派送列表里不见了：撤掉勾选、写明请重新确认；提交只带还勾着的（Codex 审查第 2 轮：原来不撤，提交时照样带着那个 id）", async () => {
    const ui = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")], replies: [{ status: 200, data: { deliveryNo: "WD000010", count: 1, moved: 0, skipped: [] } }] });
    await ui.openCreate();
    ui.paste("X, N");
    ui.setProps({ lmShipments: [opt("n", "N", "N")] });
    assert.deepEqual(ui.checked(), ["N"]);
    assert.match(ui.alert("note"), /已经取消勾选，请看下面重新确认：X/);
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.deepEqual(ui.requests[0].body.shipmentIds, ["n"]);
    assert.deepEqual(ui.requests[0].body.pastePicks, [{ shipmentId: "n", trackingNo: "N", how: "own" }]);
  });
  await check("B16 有按原单号勾的：列表正在拉 / 刚才没刷新成功 / 报错时不建（没法确认还是整票）；好了照常建、带「整票核对」；后台锁里核出不是整票（409）→ 原话给员工、不当改派、自动重拉列表并撤掉勾选（Codex 审查第 2 轮）", async () => {
    const list = [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")];
    const conflict = "运单 X 已经不是整票在泰国仓了（刚被卸了一部分、又拆出了一张，或者换了一张），这一车都没有建。请刷新页面后重新确认要派哪几张。";
    const ui = workspace({ shipments: list, replies: [{ status: 409, message: conflict }] });
    await ui.openCreate();
    ui.paste("X, N");
    for (const state of [{ shipmentsLoading: true }, { shipmentsLoading: false, shipmentsStale: true }, { shipmentsStale: false, shipmentsError: "超过上限" }]) {
      ui.setProps(state);
      await ui.submitButton().props.onClick(); await ui.settle();
      assert.equal(ui.requests.length, 0, JSON.stringify(state));
      assert.match(ui.toasts[ui.toasts.length - 1], /^按原单号勾的 X：可派送运单(还在加载|刚才没刷新成功)，没法确认还是整票/, JSON.stringify(state));
    }
    ui.setProps({ shipmentsError: "" });
    assert.deepEqual(ui.checked(), ["X", "N"], "等着的时候没撤");
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.requests.length, 1);
    assert.deepEqual(ui.requests[0].body.pastePicks, [{ shipmentId: "x1", trackingNo: "X", how: "shown" }, { shipmentId: "n", trackingNo: "N", how: "own" }]);
    assert.deepEqual([...ui.requests[0].body.shipmentIds].sort(), ["n", "x1"]);
    assert.equal(ui.toasts[ui.toasts.length - 1], conflict, "后台的话原样给员工");
    assert.equal(ui.confirms.length, 0, "不是改派：不弹确认框");
    assert.equal(ui.loads(), 1, "自动重拉可派送运单");
    ui.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("n", "N", "N")] });
    assert.deepEqual(ui.checked(), ["N"]);
    assert.match(ui.alert("note"), /已经取消勾选/);
  });
  await check("B17 来历各算各的：原单号、子单号一起粘的，按原单号勾上以后员工又按唛头全选的 —— 都算员工点名要的，列表变了不撤、提交不带整票核对（Codex 审查第 2 轮）", async () => {
    const partial = [opt("x1", "X-1", "X-1", "X"), opt("n", "N", "N")];
    const a = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")] });
    await a.openCreate();
    a.paste("X\nX-1");
    a.setProps({ lmShipments: partial });
    assert.deepEqual(a.checked(), ["X-1"], "粘了真号：不撤");
    assert.equal(a.alert("note"), "", "也不该先撤再勾回、冒一句「已经取消勾选」");
    const b = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")], replies: [{ status: 200, data: { deliveryNo: "WD000011", count: 2, moved: 0, skipped: [] } }] });
    await b.openCreate();
    b.paste("X");
    b.quickClient("MM01");
    b.setProps({ lmShipments: partial });
    assert.deepEqual(b.checked(), ["X-1", "N"], "按唛头全选的：不撤");
    await b.submitButton().props.onClick(); await b.settle();
    assert.equal(b.requests[0].body.pastePicks, undefined, "按唛头全选的：员工点名要的，不交后台再核");
    // ③ 先粘子单号（点名要这一张）、后来又粘原单号：照旧算点名要的，卸了一部分也不撤（Codex 审查第 2 轮建议 8）
    const c = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")] });
    await c.openCreate();
    c.paste("X-1");
    c.paste("X");
    c.setProps({ lmShipments: partial });
    assert.deepEqual(c.checked(), ["X-1"]);
    assert.equal(c.alert("note"), "");
  });
  await check("B18 离开粘贴框：字没改就不重比 —— 「清空已选」以后、员工取消勾以后点一下框再离开，都不会又勾回来；改了字再离开才比（员工取消过的照样不勾）；点「匹配并勾选」全勾（Codex / dsh 审查第 2 轮）", async () => {
    const ui = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N"), opt("m", "M", "M")] });
    await ui.openCreate();
    ui.paste("X, N");
    assert.deepEqual(ui.checked(), ["X", "N"]);
    ui.clearSelected();
    ui.blur();
    assert.deepEqual(ui.checked(), [], "清空以后点框再离开：不勾回");
    // 改了字还没离开框就点「清空已选」：清空以后再离开框也不勾回（清空那一下记成「框里这些已经比过」）
    ui.toggle("M"); ui.type("X, N "); ui.clearSelected(); ui.blur();
    assert.deepEqual(ui.checked(), [], "清空以后离开框：不勾回");
    ui.clickMatch();
    ui.toggle("N");
    ui.blur();
    assert.deepEqual(ui.checked(), ["X"], "取消勾的 N：离开框不勾回");
    ui.type("X, N, M"); ui.blur();
    assert.deepEqual(ui.checked(), ["X", "M"], "改了字再比：新加的 M 勾上，取消过的 N 照样不勾");
    assert.match(ui.alert("note"), /自己取消过勾选，没有再自动勾上（[^）]*）：N$/, "没勾的写出来");
    ui.clickMatch();
    assert.deepEqual(ui.checked(), ["X", "N", "M"], "点「匹配并勾选」：要的就是框里这几个");
    assert.equal(ui.alert("note"), "");
    // 取消了又自己勾回去：那句里不再写它（框里的号都对得上，没有别的提示、不会自动重比）
    ui.toggle("N"); ui.type("N, M, X"); ui.blur();
    assert.match(ui.alert("note"), /：N$/);
    ui.toggle("N");
    assert.equal(ui.alert("note"), "", "自己勾回去了");
  });
  await check("B19 员工取消勾的号：列表刷新后同号换成了另一张（卸了重装），自动重比也不勾回（Codex 审查第 2 轮）", async () => {
    const ui = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")] });
    await ui.openCreate();
    ui.paste("X, ZZ");
    ui.toggle("X");
    ui.setProps({ lmShipments: [opt("x1b", "X-1", "X", "X"), opt("n", "N", "N"), opt("zz", "ZZ", "ZZ")] });
    assert.deepEqual(ui.checked(), ["ZZ"], "ZZ 拉到了自动勾上；取消过的 X 换了一张也不勾");
    assert.equal(ui.selectedCount(), 1);
  });
  await check("B20 原单名下有子单、子单还没到泰国仓：粘原单号不自动勾原单剩的货，写明让员工自己勾（Codex 审查第 2 轮）", async () => {
    const ui = workspace({ shipments: [opt("h", "H", "H", undefined, { hasChildren: true })] });
    await ui.openCreate();
    ui.paste("H");
    assert.deepEqual(ui.checked(), []);
    assert.match(ui.alert("note"), /H：可派送的有 H（原单剩的货）/);
  });
  await check("B21 只剩「已经取消勾选」那句提示时，「清空已选」也能点、点了一起收掉；收掉以后再比同号照常勾", async () => {
    const wholeX = [opt("x1", "X-1", "X", "X")];
    const ui = workspace({ shipments: wholeX });
    await ui.openCreate();
    ui.paste("X");
    ui.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X")] });
    ui.setProps({ lmShipments: wholeX });
    assert.deepEqual(ui.checked(), []);
    assert.match(ui.alert("note"), /已经取消勾选/);
    ui.clearSelected();
    assert.equal(ui.alert("note"), "");
    ui.type("X"); ui.blur();
    assert.deepEqual(ui.checked(), ["X"]);
  });
  await check("B22 只有「分成了几张」的提示、一票没勾：「清空已选」能点，点了提示收掉，之后列表刷新也不再按那个号自动勾（Codex 审查第 2 轮建议 8）", async () => {
    const ui = workspace({ shipments: [opt("y1", "Y-1", "Y-1", "Y"), opt("y2", "Y-2", "Y-2", "Y")] });
    await ui.openCreate();
    ui.paste("Y");
    assert.match(ui.alert("note"), /Y：可派送的有 Y-1、Y-2/);
    ui.clearSelected();
    assert.equal(ui.alert("note"), "");
    ui.setProps({ lmShipments: [opt("y1", "Y-1", "Y", "Y")] });
    assert.deepEqual(ui.checked(), [], "清空过了：Y 后来变成整票也不自动勾");
  });
  await check("B23 建派送单 409 认原因码（Codex 审查第 3 轮建议 10）：单号里正好带「派送中」三个字、原因是粘贴勾上的那张变了 → 不弹改派确认；原因是 DELIVERING → 弹（点取消不重发）。没建成就重拉列表（建议 9）", async () => {
    const ui = workspace({ shipments: [opt("p", "派送中-9", "派送中-9")], answers: [false], replies: [
      { status: 409, message: "运单 派送中-9 刚刚变了（拆出了一部分货、改了号，或者换了一张），这一车都没有建。请刷新页面后重新确认要派哪几张。", data: { reason: "PASTE_PICK_CHANGED" } },
      { status: 409, message: "运单 派送中-9 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } },
    ] });
    await ui.openCreate();
    ui.paste("派送中-9");
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.confirms.length, 0, "原因不是派送中：不弹改派");
    assert.equal(ui.loads(), 1, "没建成：重拉列表");
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.confirms.length, 1, "原因是派送中：弹改派确认");
    assert.equal(ui.requests.length, 2, "点了取消：不重发");
  });
  await check("B25 粘贴的号在等列表拉完、员工又点进框里改字：列表拉完那一刻他还在框里打字就先不比（不拿半截号去比），离开框按那时候的字比（Codex 审查第 3 轮第 3 条）", async () => {
    const ui = workspace({ shipments: [] });
    await ui.openCreate();
    ui.setProps({ shipmentsLoading: true });
    ui.paste("N");
    ui.focus(); ui.type("X");
    ui.setProps({ shipmentsLoading: false, lmShipments: [opt("n", "N", "N"), opt("x", "X", "X"), opt("x2", "X2", "X2")] });
    assert.deepEqual(ui.checked(), [], "还在框里打字：半截的 X 不勾");
    ui.type("X2"); ui.blur();
    assert.deepEqual(ui.checked(), ["X2"]);
  });
  await check("B26 粘贴的号在等列表、员工点进框里改字，这时候加载失败、实时推送又重拉好了：他还在框里就不比（不拿半截号去比），离开框按那时候的字比（两家审查第 4 轮）", async () => {
    const ui = workspace({ shipments: [] });
    await ui.openCreate();
    ui.setProps({ shipmentsLoading: true });
    ui.paste("N");
    ui.focus(); ui.type("X");
    ui.setProps({ shipmentsLoading: false, shipmentsError: "网络断了" });
    ui.setProps({ shipmentsError: "", lmShipments: [opt("n", "N", "N"), opt("x", "X", "X"), opt("x2", "X2", "X2")] });
    assert.deepEqual(ui.checked(), [], "还在框里打字：半截的 X 不勾");
    ui.type("X2"); ui.blur();
    assert.deepEqual(ui.checked(), ["X2"]);
  });
  await check("B24 只有「没加载出来」那句时，「清空已选」也能点、点了收掉；清空过的，列表好了也不自动勾（Codex 审查第 3 轮建议 12）", async () => {
    const ui = workspace({ shipments: [] });
    await ui.openCreate();
    ui.setProps({ shipmentsError: "网络断了" });
    ui.paste("X");
    assert.match(ui.alert("error"), /可派送运单没加载出来/);
    ui.clearSelected();
    assert.equal(ui.alert("error"), "");
    ui.setProps({ shipmentsError: "", lmShipments: [opt("x1", "X-1", "X", "X")] });
    assert.deepEqual(ui.checked(), []);
  });
  await check("B27 建单请求在路上：粘贴框、匹配、按唛头全选、勾选、清空都灰着（锁住这次草稿）；等回话这会儿列表重核撤掉了一张，回来说「派送中、要不要改派」—— 不拿第一次那份重发，写明勾选变了请再看一下（Codex 审查第 4 轮第 6 条）", async () => {
    let release!: (reply: Row) => void;
    const slow = new Promise<Row>((resolve) => { release = resolve; });
    const ui = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")], answers: [true], replies: [slow] });
    await ui.openCreate();
    ui.paste("X, N");
    assert.deepEqual(ui.checked(), ["X", "N"]);
    ui.submitButton().props.onClick();
    await ui.settle();
    const locked = ui.nodes().filter((n) => n.type === "textarea" || (n.type === "input" && n.props.type === "checkbox")
      || (n.type === "button" && ["匹配并勾选", "MM01", "清空已选"].includes(ui.node(n))));
    assert.equal(locked.length, 6, "粘贴框、两行勾、三个按钮");
    assert.deepEqual(locked.filter((n) => n.props.disabled !== true).map((n) => `${n.type}:${ui.node(n)}`), [], "请求在路上都灰着");
    const drivers = ui.nodes().filter((n) => n.type === "input" && (["例如：张三", "例如：กท-1234", "司机电话"].includes(n.props.placeholder) || n.props.type === "date"));
    assert.equal(drivers.length, 4);
    assert.ok(drivers.every((n) => n.props.disabled === true), "车辆信息也灰着（Codex 审查第 5 轮第 7 条：原来能改，重发的还是改之前的）");
    // 等回话这会儿列表刷新了：X 卸了一部分、不再是整票 —— 请求在路上时勾选先不动（Codex 审查第 5 轮第 6 条），回话回来再核
    ui.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("n", "N", "N")] });
    assert.deepEqual(ui.checked(), ["X-1", "N"], "请求在路上：勾选不动");
    release({ status: 409, message: "运单 X 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await ui.settle();
    assert.deepEqual(ui.checked(), ["N"], "回话回来先按最新的列表核：X 不再是整票、撤掉");
    assert.equal(ui.confirms.length, 0, "勾选变了：不弹改派确认");
    assert.equal(ui.requests.length, 1, "不拿第一次那份重发（原来第二次照样带着撤掉的那张）");
    assert.match(ui.toasts[ui.toasts.length - 1], /^等回话这会儿勾选变了，这次没建/);
    assert.equal(ui.submitButton().props.disabled, false, "回来以后解锁");
  });
  await check("B28 改派确认点「确定」：第二次 POST 带一样的运单、一样的粘贴核对、挪过来；追加到已有派送单也带粘贴核对和单号；扣货拦下的（新后台 HOLD、老后台【扣货】开头）话里正好有「派送中」也不弹改派、照样重拉列表（Codex 审查第 4 轮建议 10、12）", async () => {
    const list = [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")];
    const ui = workspace({ shipments: list, answers: [true], replies: [
      { status: 409, message: "运单 X 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } },
      { status: 200, data: { deliveryNo: "WD000012", count: 2, moved: 1, skipped: [] } },
    ] });
    await ui.openCreate();
    ui.paste("X, N");
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.confirms.length, 1);
    assert.equal(ui.requests.length, 2);
    const [first, second] = ui.requests.map((r) => r.body);
    assert.deepEqual([first.moveFromDelivering, second.moveFromDelivering], [false, true]);
    assert.deepEqual(second.shipmentIds, first.shipmentIds);
    assert.deepEqual(second.pastePicks, [{ shipmentId: "x1", trackingNo: "X", how: "shown" }, { shipmentId: "n", trackingNo: "N", how: "own" }], "改派重发也交后台再核");
    assert.match(ui.toasts[ui.toasts.length - 1], /^WD000012 已创建（2票运单）；改派 1 票/);
    const app = workspace({ shipments: list, orders: [wd({ status: "DELIVERING", shipmentId: "o1", trackingNo: "O-1", displayTrackingNo: "O-1" })],
      replies: [{ status: 200, data: { count: 1, moved: 0, skipped: [] } }] });
    app.button(/^追加运单$/).props.onClick(); app.flush();
    app.paste("X");
    await app.submitButton().props.onClick(); await app.settle();
    assert.equal(app.requests[0].body.deliveryNo, "WD000002");
    assert.equal(app.requests[0].body.driverName, undefined, "追加不重新填司机");
    assert.deepEqual(app.requests[0].body.pastePicks, [{ shipmentId: "x1", trackingNo: "X", how: "shown" }], "追加也交后台再核");
    assert.match(app.toasts[app.toasts.length - 1], /^已追加 1 票到 WD000002/);
    for (const data of [{ reason: "HOLD" }, undefined]) {
      const held = workspace({ shipments: list, replies: [{ status: 409, message: "【扣货】这家客户有欠款，放货前请联系财务：派送中转（N），不能放货。", data }] });
      await held.openCreate();
      held.paste("N");
      await held.submitButton().props.onClick(); await held.settle();
      assert.equal(held.confirms.length, 0, `扣货拦下不弹改派：${JSON.stringify(data)}`);
      assert.equal(held.requests.length, 1);
      assert.match(held.toasts[held.toasts.length - 1], /^【扣货】/);
      assert.equal(held.loads(), 1, "没建成：重拉列表");
    }
  });
  await check("B29 勾着、拉全了的列表里却没有的（员工按唛头全选的，后来派走 / 卸柜）：写清是哪几张、底下「已选」照算，点「取消这几张」一起取消；列表不全时不说（Codex 审查第 4 轮第 2 条）", async () => {
    let release!: (reply: Row) => void;
    const ui = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await ui.openCreate();
    ui.quickClient("MM01");
    assert.equal(ui.selectedCount(), 2);
    ui.setProps({ lmShipments: [opt("n", "N", "N")], shipmentsError: "超过上限" });
    assert.doesNotMatch(ui.alert("note"), /已经不在可派送运单里/, "手上这份不全：不说");
    ui.setProps({ shipmentsError: "" });
    assert.equal(ui.selectedCount(), 2);
    assert.match(ui.alert("note"), /这几张勾着，但已经不在可派送运单里了（[^）]*），建单会失败：X取消这几张$/);
    // 建单请求在路上：「取消这几张」也灰着（Codex 审查第 5 轮第 17 条：把这道灰去掉原来照样全绿）
    ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.button(/^取消这几张$/).props.disabled, true);
    release({ status: 409, message: "运单 X 现在不在泰国仓", data: { reason: "CONFLICT" } }); await ui.settle();
    assert.equal(ui.button(/^取消这几张$/).props.disabled, false);
    ui.button(/^取消这几张$/).props.onClick(); ui.flush();
    assert.equal(ui.selectedCount(), 1);
    assert.deepEqual(ui.checked(), ["N"]);
    assert.equal(ui.alert("note"), "");
  });
  await check("B30 建单请求在路上时列表拉回来了：勾选、提示先不动 —— 不然这期间自动补勾上的，请求成功那一下又被一起清掉，员工不知道少建了（Codex 审查第 5 轮第 6 条）", async () => {
    let release!: (reply: Row) => void;
    const ui = workspace({ shipments: [opt("n", "N", "N")], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await ui.openCreate();
    ui.paste("S9, N");
    assert.match(ui.alert("error"), /1 个运单号没找到，未加入：S9/);
    ui.submitButton().props.onClick(); await ui.settle();
    ui.setProps({ lmShipments: [opt("n", "N", "N"), opt("s9", "S9", "S9")] });
    assert.deepEqual(ui.checked(), ["N"], "请求在路上：S9 拉到了也先不补勾");
    release({ status: 200, data: { deliveryNo: "WD000013", count: 1, moved: 0, skipped: [] } });
    await ui.settle();
    assert.deepEqual(ui.requests[0].body.shipmentIds, ["n"]);
    assert.match(ui.toasts[ui.toasts.length - 1], /^WD000013 已创建（1票运单）/);
    // 建成了：草稿清掉就是清掉 —— 请求在路上时核过的那份（S9 也补勾上了）不能又放回来（Codex 审查第 6 轮第 9 条那份影子只给没建成用）
    await ui.openCreate();
    assert.deepEqual(ui.checked(), [], "再打开「创建 WD」：一张都没勾");
  });
  await check("B31 追加的请求在路上：「取消追加」灰着、顶上「创建 WD」只切过去不清草稿、别的派送单「追加运单」不换车次（Codex 审查第 5 轮第 7 条：原来这几处会把这次勾的全清掉，请求回来照样建）", async () => {
    let release!: (reply: Row) => void;
    const orders = [wd({ status: "DELIVERING", shipmentId: "o1", trackingNo: "O-1", displayTrackingNo: "O-1" }),
      wd({ id: "lm8", deliveryNo: "WD000008", status: "DELIVERING", shipmentId: "o2", trackingNo: "O-2", displayTrackingNo: "O-2" })];
    const ui = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")], orders, replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    const firstButton = (pattern: RegExp) => { const b = ui.nodes().find((n) => n.type === "button" && pattern.test(ui.node(n))); assert.ok(b, String(pattern)); return b; };
    firstButton(/^追加运单$/).props.onClick(); ui.flush();
    const heading = () => (ui.text().match(/追加到 (WD\d+)/) ?? [])[1];
    const target = heading();
    assert.ok(target, "进了追加");
    ui.paste("X");
    ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.button(/^取消追加$/).props.disabled, true, "取消追加灰着");
    ui.button(/^取消追加$/).props.onClick(); ui.flush();
    assert.deepEqual(ui.checked(), ["X"], "点了也不清");
    firstButton(/^派送任务/).props.onClick(); ui.flush();
    for (const b of ui.nodes().filter((n) => n.type === "button" && ui.node(n) === "追加运单")) b.props.onClick();
    ui.flush();
    assert.match(ui.toasts[ui.toasts.length - 1], /^正在建派送单，等这一趟回来再追加/);
    firstButton(/^创建 WD/).props.onClick(); ui.flush();
    assert.equal(heading(), target, "车次没换");
    assert.deepEqual(ui.checked(), ["X"], "草稿没清");
    release({ status: 200, data: { count: 1, moved: 0, skipped: [] } }); await ui.settle();
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.requests[0].body.deliveryNo, target);
    assert.match(ui.toasts[ui.toasts.length - 1], new RegExp(`^已追加 1 票到 ${target}`));
  });
  await check("B32 列表不可信时：只靠带空格那段勾上的也不建（跟按原单号勾的一样，Codex 审查第 5 轮第 6 条）；请求在路上时列表变成可能是旧的、回来说要改派 → 不重发（建议 12）", async () => {
    const a = workspace({ shipments: [opt("ab", "AB", "AB"), opt("o", "01", "01"), opt("n", "N", "N")], replies: [] });
    await a.openCreate();
    a.paste("AB 01");
    assert.deepEqual(a.checked(), ["AB", "01"]);
    a.setProps({ shipmentsStale: true });
    await a.submitButton().props.onClick(); await a.settle();
    assert.equal(a.requests.length, 0);
    assert.match(a.toasts[a.toasts.length - 1], /^按带空格那段勾的 AB、01：可派送运单刚才没刷新成功，没法确认那段是不是拆对了/);
    // 整段认出来的带空格号（AB 01 就是一张）也一样：列表不可信时不建（Codex 审查第 6 轮第 18 条）
    const w1 = workspace({ shipments: [opt("w", "AB 01", "AB 01"), opt("n", "N", "N")], replies: [] });
    await w1.openCreate();
    w1.paste("AB 01");
    assert.deepEqual(w1.checked(), ["AB 01"]);
    w1.setProps({ shipmentsStale: true });
    await w1.submitButton().props.onClick(); await w1.settle();
    assert.equal(w1.requests.length, 0);
    assert.match(w1.toasts[w1.toasts.length - 1], /^按带空格那段勾的 AB 01：/);
    let release!: (reply: Row) => void;
    const b = workspace({ shipments: [opt("x1", "X-1", "X", "X")], answers: [true], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await b.openCreate();
    b.paste("X");
    b.submitButton().props.onClick(); await b.settle();
    b.setProps({ shipmentsStale: true });
    release({ status: 409, message: "运单 X 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await b.settle();
    assert.equal(b.confirms.length, 0);
    assert.equal(b.requests.length, 1, "不重发");
    assert.match(b.toasts[b.toasts.length - 1], /^按原单号勾的 X：可派送运单刚才没刷新成功，没法确认还是整票/);
  });
  await check("B33 等回话这会儿勾的单没变、交后台核的变了（带空格那段后来说不清，那张改成按另一个号核）：也不重发（Codex 审查第 5 轮第 17 条：只比勾了哪几张原来也照样全绿）", async () => {
    let release!: (reply: Row) => void;
    const L1 = [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")];
    const ui = workspace({ shipments: L1, answers: [true], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await ui.openCreate();
    ui.paste("X-1 N, X, N");
    assert.deepEqual(ui.checked(), ["X", "N"]);
    ui.submitButton().props.onClick(); await ui.settle();
    assert.deepEqual(ui.requests[0].body.pastePicks, [{ shipmentId: "x1", trackingNo: "X-1", how: "own" }, { shipmentId: "n", trackingNo: "N", how: "own" }]);
    ui.setProps({ lmShipments: [...L1, opt("xn", "X-1 N", "X-1 N")] });
    release({ status: 409, message: "运单 X 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await ui.settle();
    assert.deepEqual(ui.checked(), ["X", "N"], "勾的还是那两张");
    assert.equal(ui.confirms.length, 0);
    assert.equal(ui.requests.length, 1, "交后台核的变了：不重发");
    assert.match(ui.toasts[ui.toasts.length - 1], /^等回话这会儿勾选变了/);
  });
  await check("B34 员工按唛头全选的那张改了号（撤掉、勾着不动）、员工后来又取消它：框里再写到这个号，写「原来对上的那张变了，没有自动勾」；只剩这句时「清空已选」也能点（Codex 审查第 5 轮第 3 条：原来一句不说）", async () => {
    const ui = workspace({ shipments: [opt("n", "N", "N")] });
    await ui.openCreate();
    ui.paste("N");
    ui.quickClient("MM01");
    ui.setProps({ lmShipments: [opt("n", "B", "B"), opt("n2", "N", "N", undefined, { clientId: "MM02" })] });
    assert.deepEqual(ui.checked(), ["B"], "员工自己勾的：勾着不动、不另勾新 N");
    ui.toggle("B");
    ui.type("N"); ui.blur();
    assert.deepEqual(ui.checked(), []);
    assert.match(ui.alert("note"), /这几个号原来对上的那张后来变了（[^）]*），没有自动勾，请在下面列表里确认：N$/);
    ui.clearSelected();
    assert.equal(ui.alert("note"), "");
  });
  await check("B35 带空格那几段还在等列表拉全（先没勾）：「创建」灰着、点了也不建（不然只派已经勾的、那几段悄悄落下）；请求在路上时冒出了「先没勾」、回来说要改派 → 也不重发（Codex 审查第 6 轮第 8 条）", async () => {
    const a = workspace({ shipments: [opt("ab", "AB", "AB"), opt("n", "N", "N")], replies: [] });
    await a.openCreate();
    a.setProps({ shipmentsStale: true });
    a.paste("AB 01, N");
    assert.deepEqual(a.checked(), ["N"]);
    assert.match(a.alert("note"), /这几段带空格/);
    assert.equal(a.submitButton().props.disabled, true);
    await a.submitButton().props.onClick(); await a.settle();
    assert.equal(a.requests.length, 0);
    assert.match(a.toasts[a.toasts.length - 1], /^带空格的 AB 01 还没核/);
    let release!: (reply: Row) => void;
    const b = workspace({ shipments: [opt("n", "N", "N")], answers: [true], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await b.openCreate();
    b.paste("AB 01, N");
    assert.deepEqual(b.checked(), ["N"]);
    b.submitButton().props.onClick(); await b.settle();
    b.setProps({ lmShipments: [opt("ab", "AB", "AB"), opt("n", "N", "N")], shipmentsError: "超过上限" });
    release({ status: 409, message: "运单 N 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await b.settle();
    assert.equal(b.confirms.length, 0);
    assert.equal(b.requests.length, 1, "不重发（原来照样只发 N）");
    assert.match(b.toasts[b.toasts.length - 1], /^带空格的 AB 01 还没核/);
  });
  await check("B36 建单请求在路上时列表变了两次：中间那份看到「整段和半截都在」（说不清），后一份又只剩半截 —— 照样记下说不清、撤掉拆开勾的，回来说要改派也不重发；回来是别的错（500）屏上也换成核过的那份（Codex 审查第 6 轮第 9 条：原来只核最后一份）", async () => {
    let release!: (reply: Row) => void;
    const parts = [opt("ab", "AB", "AB"), opt("o", "01", "01"), opt("n", "N", "N")];
    const ui = workspace({ shipments: parts, answers: [true], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await ui.openCreate();
    ui.paste("AB 01, N");
    assert.deepEqual(ui.checked(), ["AB", "01", "N"]);
    ui.submitButton().props.onClick(); await ui.settle();
    ui.setProps({ lmShipments: [...parts, opt("w", "AB 01", "AB 01")] });
    ui.setProps({ lmShipments: parts });
    release({ status: 409, message: "运单 N 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await ui.settle();
    assert.equal(ui.requests.length, 1, "不重发");
    assert.deepEqual(ui.checked(), ["N"], "中间那份看到说不清：拆开勾的 AB、01 撤掉");
    assert.match(ui.alert("note"), /说不清是一个号还是几个号/);
    // 回来是别的错（500）：没建成，屏上一样换成请求在路上时核过的那份（不然 AB、01 又勾着、说不清那句也没了）
    let fail!: (reply: Row) => void;
    const e = workspace({ shipments: parts, replies: [new Promise<Row>((resolve) => { fail = resolve; })] });
    await e.openCreate();
    e.paste("AB 01, N");
    e.submitButton().props.onClick(); await e.settle();
    e.setProps({ lmShipments: [...parts, opt("w", "AB 01", "AB 01")] });
    e.setProps({ lmShipments: parts });
    fail({ status: 500, message: "服务器开小差了" });
    await e.settle();
    assert.equal(e.requests.length, 1);
    assert.equal(e.toasts[e.toasts.length - 1], "服务器开小差了");
    assert.deepEqual(e.checked(), ["N"], "500 回来：屏上是核过的那份");
    assert.match(e.alert("note"), /说不清是一个号还是几个号/);
  });
  await check("B38 列表拉回来、页面画了但还没来得及核（真浏览器里画面和 effect 之间有空档）时回话说要改派：重发前拿最新的列表再核一遍，勾选变了就不重发；回话是别的错（500）落在空档里：屏上换回影子以后，请求结束那一下再按最新的列表核一遍（审查第 6 轮自查：拆了这两步，原来的测试桩照不出 —— 桩里画完马上跑 effect）", async () => {
    let release!: (reply: Row) => void;
    const parts = [opt("ab", "AB", "AB"), opt("o", "01", "01"), opt("n", "N", "N")];
    const ui = workspace({ shipments: parts, answers: [true], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await ui.openCreate();
    ui.paste("AB 01, N");
    assert.deepEqual(ui.checked(), ["AB", "01", "N"]);
    ui.submitButton().props.onClick(); await ui.settle();
    ui.renderOnly({ lmShipments: [...parts, opt("w", "AB 01", "AB 01")] });
    release({ status: 409, message: "运单 N 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await ui.settle();
    assert.equal(ui.confirms.length, 0, "不弹改派");
    assert.equal(ui.requests.length, 1, "不重发");
    assert.match(ui.toasts[ui.toasts.length - 1], /^等回话这会儿勾选变了/);
    assert.deepEqual(ui.checked(), ["N"], "最新那份看到说不清：拆开勾的 AB、01 撤掉");
    let fail!: (reply: Row) => void;
    const e = workspace({ shipments: parts, replies: [new Promise<Row>((resolve) => { fail = resolve; })] });
    await e.openCreate();
    e.paste("AB 01, N");
    e.submitButton().props.onClick(); await e.settle();
    e.renderOnly({ lmShipments: [...parts, opt("w", "AB 01", "AB 01")] });
    fail({ status: 500, message: "服务器开小差了" });
    await e.settle();
    assert.equal(e.requests.length, 1);
    assert.equal(e.toasts[e.toasts.length - 1], "服务器开小差了");
    assert.deepEqual(e.checked(), ["N"], "500 落在空档里：影子还没核到这份，请求结束那一下再核");
    assert.match(e.alert("note"), /说不清是一个号还是几个号/);
    // 500 落在空档里、页面接着重拉了列表（父页面马上把「在拉」打开）：换回影子之前就拿最新画出来的那份核过 ——
    // 原来要等 effect，可那时在拉、整份跳过，重拉回来又只剩半截，说不清就丢了（Codex 审查第 7 轮第 9 条）
    let fail2!: (reply: Row) => void;
    const g = workspace({ shipments: parts, loadSetsLoading: true, replies: [new Promise<Row>((resolve) => { fail2 = resolve; })] });
    await g.openCreate();
    g.paste("AB 01, N");
    g.submitButton().props.onClick(); await g.settle();
    g.renderOnly({ lmShipments: [...parts, opt("w", "AB 01", "AB 01")] });
    fail2({ status: 500, message: "服务器开小差了" });
    await g.settle();
    assert.equal(g.loads(), 1, "重拉了一次");
    g.setProps({ shipmentsLoading: false, lmShipments: parts });
    assert.deepEqual(g.checked(), ["N"], "重拉回来只剩半截：说不清照旧记着、AB、01 不勾");
    assert.match(g.alert("note"), /说不清是一个号还是几个号/);
    // 500 落在空档里、重拉一叫就回来了（下一次画页面已经只剩半截）：空档里那份只有换回影子之前那一下核得到（Codex 审查第 7 轮第 9 条）
    let fail3!: (reply: Row) => void;
    const h = workspace({ shipments: parts, reloadTo: { lmShipments: parts }, replies: [new Promise<Row>((resolve) => { fail3 = resolve; })] });
    await h.openCreate();
    h.paste("AB 01, N");
    h.submitButton().props.onClick(); await h.settle();
    h.renderOnly({ lmShipments: [...parts, opt("w", "AB 01", "AB 01")] });
    fail3({ status: 500, message: "服务器开小差了" });
    await h.settle();
    assert.deepEqual(h.checked(), ["N"], "重拉马上回来只剩半截：空档里那份看到的说不清照旧记着");
    assert.match(h.alert("note"), /说不清是一个号还是几个号/);
  });
  await check("B39 列表刚变、页面画了但还没来得及核（effect 还没跑）就点了建：先拿最新的列表核一遍，勾选变了就不建、屏上换成核过的那份（Codex 审查第 7 轮第 8 条：原来第一次点建不核，直接把 AB、01、N 发出去）", async () => {
    const parts = [opt("ab", "AB", "AB"), opt("o", "01", "01"), opt("n", "N", "N")];
    const ui = workspace({ shipments: parts, replies: [] });
    await ui.openCreate();
    ui.paste("AB 01, N");
    assert.deepEqual(ui.checked(), ["AB", "01", "N"]);
    ui.renderOnly({ lmShipments: [...parts, opt("w", "AB 01", "AB 01")] });
    await ui.submitButton().props.onClick();
    await ui.settle();
    assert.equal(ui.requests.length, 0, "不建");
    assert.match(ui.toasts[ui.toasts.length - 1], /^可派送运单刚刚变了/);
    assert.deepEqual(ui.checked(), ["N"]);
    assert.match(ui.alert("note"), /说不清是一个号还是几个号/);
    // 勾的单、交后台核的都没变，只是原单号 X 刚分成了两张（X-2 没勾）：也不建，先让员工看到那句
    const v = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")], replies: [] });
    await v.openCreate();
    v.paste("X, X-1, N");
    v.renderOnly({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("x2", "X-2", "X-2", "X"), opt("n", "N", "N")] });
    await v.submitButton().props.onClick();
    await v.settle();
    assert.equal(v.requests.length, 0, "原单号分成了两张：不建");
    assert.match(v.alert("note"), /这几个号原来对上的那张后来变了（[^）]*），没有自动勾，请在下面列表里确认：X/);
  });
  await check("B40 建单请求在路上时原单号分成了两张（勾的还是那几张、交后台核的也没变，可另一张没勾）：回来说要改派 → 不重发、不弹改派，写明勾选变了（Codex 审查第 7 轮第 10 条：原来只比勾了哪几张和交后台核的，照样重发，草稿一清员工就看不到了）", async () => {
    let release!: (reply: Row) => void;
    const ui = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")], answers: [true], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await ui.openCreate();
    ui.paste("X, X-1, N");
    assert.deepEqual(ui.checked(), ["X", "N"]);
    ui.submitButton().props.onClick(); await ui.settle();
    ui.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("x2", "X-2", "X-2", "X"), opt("n", "N", "N")] });
    release({ status: 409, message: "运单 N 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await ui.settle();
    assert.equal(ui.confirms.length, 0, "不弹改派");
    assert.equal(ui.requests.length, 1, "不重发");
    assert.match(ui.toasts[ui.toasts.length - 1], /^等回话这会儿勾选变了/);
    assert.match(ui.alert("note"), /这几个号原来对上的那张后来变了（[^）]*），没有自动勾，请在下面列表里确认：X/);
  });
  await check("B41 建单请求在路上、可派送运单在拉（员工点了「重新加载」）或报错只拿到一部分时收到的那份列表：看到的「说不清」也记下（Codex 审查第 7 轮第 7 条、第 14 条）—— 回来说要改派不重发、不弹；回来是别的错（500），屏上也是核过的那份", async () => {
    const parts = [opt("ab", "AB", "AB"), opt("o", "01", "01"), opt("n", "N", "N")];
    const both = [...parts, opt("w", "AB 01", "AB 01")];
    const cases: Array<[string, Row[]]> = [
      ["在拉时收到的那份", [{ shipmentsLoading: true }, { lmShipments: both }, { shipmentsLoading: false, lmShipments: parts }]],
      ["报错只拿到一部分", [{ lmShipments: both, shipmentsError: "超过上限" }, { shipmentsError: "", lmShipments: parts }]],
      ["看到以后又开始重拉", [{ lmShipments: both }, { shipmentsLoading: true }, { shipmentsLoading: false, lmShipments: parts }]],
    ];
    for (const [label, steps] of cases) {
      for (const reply of [{ status: 409, message: "运单 N 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } }, { status: 500, message: "服务器开小差了" }] as Row[]) {
        let release!: (r: Row) => void;
        const ui = workspace({ shipments: parts, answers: [true], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
        await ui.openCreate();
        ui.paste("AB 01, N");
        ui.submitButton().props.onClick(); await ui.settle();
        for (const step of steps) ui.setProps(step);
        release(reply);
        await ui.settle();
        assert.equal(ui.requests.length, 1, `${label}·${reply.status}：不重发`);
        assert.equal(ui.confirms.length, 0, `${label}·${reply.status}：不弹改派`);
        assert.deepEqual(ui.checked(), ["N"], `${label}·${reply.status}：屏上是核过的那份`);
        assert.match(ui.alert("note"), /说不清是一个号还是几个号/, `${label}·${reply.status}`);
      }
    }
  });
  await check("B43 X 分成两张、员工只勾了 X-1（看过「分成了几张」，决定只派这一张）：请求在路上 X 又多了一张 X-3，回来说要改派 → 不重发、不弹（Codex 审查第 8 轮第 7 条：原来只比原单号，X-3 一句不说就重发）；点建前刚冒出 X-3（页面画了还没核）也不建", async () => {
    const S1 = [opt("x1", "X-1", "X-1", "X"), opt("x2", "X-2", "X-2", "X"), opt("n", "N", "N")];
    const S3 = [...S1, opt("x3", "X-3", "X-3", "X")];
    let release!: (reply: Row) => void;
    const ui = workspace({ shipments: S1, answers: [true], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await ui.openCreate();
    ui.paste("X, N");
    ui.toggle("X-1");
    assert.deepEqual(ui.checked(), ["X-1", "N"]);
    ui.submitButton().props.onClick(); await ui.settle();
    ui.setProps({ lmShipments: S3 });
    release({ status: 409, message: "运单 N 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await ui.settle();
    assert.equal(ui.confirms.length, 0, "不弹改派");
    assert.equal(ui.requests.length, 1, "不重发");
    assert.match(ui.toasts[ui.toasts.length - 1], /^等回话这会儿勾选变了/);
    const v = workspace({ shipments: S1, replies: [] });
    await v.openCreate();
    v.paste("X, N");
    v.toggle("X-1");
    v.renderOnly({ lmShipments: S3 });
    await v.submitButton().props.onClick();
    await v.settle();
    assert.equal(v.requests.length, 0, "点建前刚冒出 X-3：不建");
    assert.match(v.toasts[v.toasts.length - 1], /^可派送运单刚刚变了/);
    // 请求在路上时 X-1 卸了重装（同号、内部 id 换了一张）：分成的几张号都一样、张数也一样，也不重发（Codex 审查第 9 轮第 5 条：原来只比写的号）
    let release2!: (reply: Row) => void;
    const u = workspace({ shipments: S1, answers: [true], replies: [new Promise<Row>((resolve) => { release2 = resolve; })] });
    await u.openCreate();
    u.paste("X, N");
    u.toggle("X-1");
    u.submitButton().props.onClick(); await u.settle();
    u.setProps({ lmShipments: [opt("x1b", "X-1", "X-1", "X"), opt("x2", "X-2", "X-2", "X"), opt("n", "N", "N")] });
    release2({ status: 409, message: "运单 N 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await u.settle();
    assert.equal(u.confirms.length, 0, "同号换了一张：不弹改派");
    assert.equal(u.requests.length, 1, "同号换了一张：不重发");
    // 请求在路上收到一份还在拉的列表，X-1 那张（同一个 id）改写成 X-3：也不重发（Codex 审查第 10 次复查第 4 条：原来在拉时只更新记忆、提示还按旧号比）
    let release3!: (reply: Row) => void;
    const r3 = workspace({ shipments: S1, answers: [true], replies: [new Promise<Row>((resolve) => { release3 = resolve; })] });
    await r3.openCreate();
    r3.paste("X, N");
    r3.toggle("X-1");
    r3.submitButton().props.onClick(); await r3.settle();
    r3.setProps({ lmShipments: [opt("x1", "X-3", "X-3", "X"), opt("x2", "X-2", "X-2", "X"), opt("n", "N", "N")], shipmentsLoading: true });
    release3({ status: 409, message: "运单 N 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await r3.settle();
    assert.equal(r3.requests.length, 1, "在拉时同一张改了号：不重发");
    // 正面：请求在路上分成的几张一点没变 —— 照常弹改派确认、确认后重发（Codex 第 10 次复查测试缺口：只要还有分柜提示就一律不重发也会全绿）
    let release4!: (reply: Row) => void;
    const r4 = workspace({ shipments: S1, answers: [true], replies: [new Promise<Row>((resolve) => { release4 = resolve; }), { status: 200, data: { deliveryNo: "WD000020", count: 2, moved: 1, skipped: [] } }] });
    await r4.openCreate();
    r4.paste("X, N");
    r4.toggle("X-1");
    r4.submitButton().props.onClick(); await r4.settle();
    r4.setProps({ lmShipments: [...S1] });
    release4({ status: 409, message: "运单 N 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await r4.settle();
    assert.deepEqual([r4.confirms.length, r4.requests.length], [1, 2], "分成的几张没变：照常确认、重发");
  });
  await check("B44 员工自己勾的 X 这会儿不在可派送里（列表不全）、粘了 X,N 点建；请求在路上 X 那张改了号：回来说要改派 → 不重发（Codex 审查第 10 次复查第 2 条：原来这种号写「没能确认」，改号以后不说、提交照样重发）；点建前刚改了号也不建", async () => {
    let release!: (reply: Row) => void;
    const ui = workspace({ shipments: [opt("p", "X", "X"), opt("n", "N", "N")], answers: [true], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await ui.openCreate();
    ui.toggle("X");
    ui.setProps({ lmShipments: [opt("n", "N", "N")], shipmentsStale: true });
    ui.paste("X, N");
    ui.submitButton().props.onClick(); await ui.settle();
    ui.setProps({ lmShipments: [opt("p", "B", "B"), opt("n", "N", "N")], shipmentsStale: false });
    release({ status: 409, message: "运单 N 正在 WD000001 派送中，派送信息已变化，请重新确认改派。", data: { reason: "DELIVERING" } });
    await ui.settle();
    assert.equal(ui.confirms.length, 0, "不弹改派");
    assert.equal(ui.requests.length, 1, "不重发");
    assert.match(ui.alert("note"), /这几个号原来对上的那张后来变了（[^）]*），没有自动勾，请在下面列表里确认：X/);
    const v = workspace({ shipments: [opt("p", "X", "X"), opt("n", "N", "N")], replies: [] });
    await v.openCreate();
    v.toggle("X");
    v.setProps({ lmShipments: [opt("n", "N", "N")], shipmentsStale: true });
    v.paste("X, N");
    v.renderOnly({ lmShipments: [opt("p", "B", "B"), opt("n", "N", "N")], shipmentsStale: false });
    await v.submitButton().props.onClick();
    await v.settle();
    assert.equal(v.requests.length, 0, "点建前刚改了号：不建");
  });
  await check("B42 带空格那几段先没勾的时候列表开始重拉（在拉）：「创建」照旧灰着、那句照旧在、点了也不建（Codex 审查第 7 轮第 14 条点名「改了也全绿」）", async () => {
    const a = workspace({ shipments: [opt("ab", "AB", "AB"), opt("n", "N", "N")], replies: [] });
    await a.openCreate();
    a.setProps({ shipmentsStale: true });
    a.paste("AB 01, N");
    assert.match(a.alert("note"), /这几段带空格/);
    a.setProps({ shipmentsLoading: true });
    assert.equal(a.submitButton().props.disabled, true);
    assert.match(a.alert("note"), /这几段带空格/);
    await a.submitButton().props.onClick(); await a.settle();
    assert.equal(a.requests.length, 0);
  });
  await check("B37 建单请求在路上时列表里没了勾着的那张：页面先不说「建单会失败」（这次请求可能已经建成了）；回来建成了照常（Codex 审查第 6 轮建议 14）", async () => {
    let release!: (reply: Row) => void;
    const ui = workspace({ shipments: [opt("n", "N", "N"), opt("m", "M", "M")], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await ui.openCreate();
    ui.toggle("N");
    ui.submitButton().props.onClick(); await ui.settle();
    ui.setProps({ lmShipments: [opt("m", "M", "M")] });
    assert.doesNotMatch(ui.alert("note"), /建单会失败/);
    release({ status: 200, data: { deliveryNo: "WD000014", count: 1, moved: 0, skipped: [] } });
    await ui.settle();
    assert.match(ui.toasts[ui.toasts.length - 1], /^WD000014 已创建（1票运单）/);
  });
  /* 被「原单上已经开过派送单」那道拦挡下（后台回话带 blockedShipmentIds）：那句话留在建单按钮下面（2026-12-31 老板「改」：原来 2.2 秒的提示还没看完就收了） */
  const BLOCKED_X = "这票货的原单上已经开过派送单，货可能已经跟着那张派送单送出去了，这一车都没有建：X（派送单 WD000009 已签收，开在原单上）。请先核对货是不是已经送到了：送到了的别再派，从这一车里去掉后再建。";
  const blockedReply = (ids: unknown[] = ["x1"]) => ({ status: 409, message: BLOCKED_X, data: { reason: "CONFLICT", blockedShipmentIds: ids } });
  await check("B45 被「原单上已经开过派送单」挡下：那句话不走提示（2.2 秒就收），留在建单按钮下面、页面怎么重画都在；不弹改派、照旧重拉列表；去掉别的不收，被挡的那张去掉了才收；再点建先收、又被挡又出来；点「知道了」收、勾选不动；建成了没有（2026-12-31 老板「改」）", async () => {
    const list = [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")];
    const ui = workspace({ shipments: list, replies: [blockedReply(), blockedReply(), { status: 200, data: { deliveryNo: "WD000015", count: 1, moved: 0, skipped: [] } }] });
    await ui.openCreate();
    ui.paste("X, N");
    assert.deepEqual(ui.checked(), ["X", "N"]);
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.requests.length, 1);
    assert.ok(!ui.toasts.includes(BLOCKED_X), "不走 2.2 秒的提示");
    assert.equal(ui.alert("error"), `${BLOCKED_X}知道了`, "留在建单按钮下面");
    const note = ui.nodes().find((n) => n.props?.role === "alert");
    assert.ok(note && ui.node(note).startsWith(BLOCKED_X), "读屏软件会念（role=alert）");
    assert.equal(ui.confirms.length, 0, "不是改派：不弹确认框");
    assert.equal(ui.loads(), 1, "没建成：照旧重拉可派送运单");
    ui.setProps({ lmShipments: [...list] }); ui.flush(); ui.flush();
    assert.equal(ui.alert("error"), `${BLOCKED_X}知道了`, "列表拉回来、页面重画：还在");
    assert.deepEqual(ui.checked(), ["X", "N"], "勾选不动");
    ui.toggle("N");
    assert.equal(ui.alert("error"), `${BLOCKED_X}知道了`, "去掉的不是被挡的那张：不收");
    ui.toggle("X");
    assert.equal(ui.alert("error"), "", "被挡的那张去掉了：收");
    ui.toggle("X");
    assert.equal(ui.alert("error"), "", "又勾回来：不会自己冒出来（要再点建）");
    // 再点建：先收掉上一次的；又被挡，又出来
    let release!: (reply: Row) => void;
    const ui2 = workspace({ shipments: list, replies: [blockedReply(), new Promise<Row>((resolve) => { release = resolve; }), { status: 200, data: { deliveryNo: "WD000016", count: 1, moved: 0, skipped: [] } }] });
    await ui2.openCreate();
    ui2.toggle("X");
    await ui2.submitButton().props.onClick(); await ui2.settle();
    assert.equal(ui2.alert("error"), `${BLOCKED_X}知道了`);
    ui2.submitButton().props.onClick(); await ui2.settle();
    assert.equal(ui2.alert("error"), "", "请求在路上：上一次的先收掉");
    release(blockedReply()); await ui2.settle();
    assert.equal(ui2.alert("error"), `${BLOCKED_X}知道了`, "又被挡：又出来");
    ui2.button(/^知道了$/).props.onClick(); ui2.flush();
    assert.equal(ui2.alert("error"), "", "点「知道了」：收");
    assert.deepEqual(ui2.checked(), ["X"], "点「知道了」勾选不动");
    await ui2.submitButton().props.onClick(); await ui2.settle();
    assert.equal(ui2.requests.length, 3);
    assert.match(ui2.toasts[ui2.toasts.length - 1], /^WD000016 已创建（1票运单）/);
    assert.equal(ui2.alert("error"), "", "建成了：没有");
    await ui2.openCreate();
    assert.equal(ui2.alert("error"), "", "建成了、再打开建单那块：也没有（两家审查第 15 轮 Codex 建议 5：原来只在派送任务那块看）");
    assert.ok(!ui2.toasts.includes(BLOCKED_X), "一次都没走提示");
  });
  await check("B46 别的情况照旧弹提示、不留：老后台不带被挡的那几张（只有原因码 / 什么都不带）、带的不是号、被挡的那张等回话这会儿已经不勾了；「清空已选」也收；追加到已有派送单那条路一样留（2026-12-31）", async () => {
    const list = [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")];
    for (const data of [{ reason: "CONFLICT" }, undefined, { reason: "CONFLICT", blockedShipmentIds: [7] }, { reason: "CONFLICT", blockedShipmentIds: ["gone"] }, { reason: "CONFLICT", blockedShipmentIds: "x1" }]) {
      const ui = workspace({ shipments: list, replies: [{ status: 409, message: BLOCKED_X, data }] });
      await ui.openCreate();
      ui.toggle("X");
      await ui.submitButton().props.onClick(); await ui.settle();
      assert.equal(ui.toasts[ui.toasts.length - 1], BLOCKED_X, `照旧弹提示：${JSON.stringify(data)}`);
      assert.equal(ui.alert("error"), "", `不留：${JSON.stringify(data)}`);
      assert.equal(ui.confirms.length, 0);
    }
    // 等回话这会儿被挡的那张已经被核掉了（粘原单号整票勾的，列表上它不再是整票）：留着对不上，照旧弹提示
    let release!: (reply: Row) => void;
    const flying = workspace({ shipments: list, replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await flying.openCreate();
    flying.paste("X");
    assert.deepEqual(flying.checked(), ["X"]);
    flying.submitButton().props.onClick(); await flying.settle();
    flying.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("n", "N", "N")] });
    release(blockedReply()); await flying.settle();
    assert.deepEqual(flying.checked(), [], "核掉了、不勾了");
    assert.equal(flying.toasts[flying.toasts.length - 1], BLOCKED_X, "照旧弹提示");
    assert.equal(flying.alert("error"), "", "不留");
    const cleared = workspace({ shipments: list, replies: [blockedReply(["x1", "n"])] });
    await cleared.openCreate();
    cleared.paste("X, N");
    await cleared.submitButton().props.onClick(); await cleared.settle();
    assert.equal(cleared.alert("error"), `${BLOCKED_X}知道了`);
    cleared.toggle("X");
    assert.equal(cleared.alert("error"), `${BLOCKED_X}知道了`, "被挡的两张还勾着一张：不收");
    cleared.clearSelected();
    assert.equal(cleared.alert("error"), "", "清空已选：收");
    // 追加到已有派送单：同一个建单函数，一样留
    const app = workspace({ shipments: list, orders: [wd({ status: "DELIVERING", shipmentId: "o1", trackingNo: "O-1", displayTrackingNo: "O-1" })], replies: [blockedReply()] });
    app.button(/^追加运单$/).props.onClick(); app.flush();
    app.toggle("X");
    await app.submitButton().props.onClick(); await app.settle();
    assert.equal(app.requests[0].body.deliveryNo, "WD000002");
    assert.equal(app.alert("error"), `${BLOCKED_X}知道了`, "追加也留");
    assert.ok(!app.toasts.includes(BLOCKED_X));
  });

  await check("B47 建单请求在路上时员工切走了（两家审查第 15 轮 Codex 第 3 条）：追加的切到「派送任务」→ 被挡那句照旧弹提示（不留在看不到的地方），再点回「创建 WD」追加的草稿清了、也没有那句；新建的切走再切回来也一样弹过提示、回来不再挂一份、勾选不动；整个尾端派送不在屏上（员工端切到别的菜单）也弹提示；一直在建单那块的照旧留（对照）", async () => {
    const list = [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")];
    const orders = [wd({ status: "DELIVERING", shipmentId: "o1", trackingNo: "O-1", displayTrackingNo: "O-1" })];
    const later = () => { let release!: (reply: Row) => void; const reply = new Promise<Row>((resolve) => { release = resolve; }); return { reply, release: (r: Row) => release(r) }; };
    // 追加：请求在路上 → 切到「派送任务」→ 回话被挡
    const a = later();
    const app = workspace({ shipments: list, orders, replies: [a.reply] });
    app.button(/^追加运单$/).props.onClick(); app.flush();
    app.toggle("X");
    app.submitButton().props.onClick(); await app.settle();
    app.button(/^派送任务/).props.onClick(); app.flush();
    a.release(blockedReply()); await app.settle();
    assert.equal(app.toasts[app.toasts.length - 1], BLOCKED_X, "不在建单那块：照旧弹提示（原来什么都没有）");
    await app.openCreate();
    assert.deepEqual(app.checked(), [], "点回「创建 WD」：追加的草稿清了");
    assert.equal(app.alert("error"), "", "也没有那句（已经弹过提示）");
    assert.equal(app.toasts.filter((t) => t === BLOCKED_X).length, 1, "只弹了一次");
    // 新建：请求在路上 → 切走 → 回话被挡 → 切回来
    const b = later();
    const back = workspace({ shipments: list, replies: [b.reply] });
    await back.openCreate();
    back.toggle("X");
    back.submitButton().props.onClick(); await back.settle();
    back.button(/^派送任务/).props.onClick(); back.flush();
    b.release(blockedReply()); await back.settle();
    assert.equal(back.toasts[back.toasts.length - 1], BLOCKED_X, "不在建单那块：照旧弹提示");
    await back.openCreate();
    assert.deepEqual(back.checked(), ["X"], "新建的草稿不清，勾选不动");
    assert.equal(back.alert("error"), "", "回来不再挂一份（不出两份）");
    // 整个尾端派送不在屏上（员工端切到别的菜单：visible=false，组件不卸、只是不画）
    const c = later();
    const hidden = workspace({ shipments: list, replies: [c.reply] });
    await hidden.openCreate();
    hidden.toggle("X");
    hidden.submitButton().props.onClick(); await hidden.settle();
    hidden.setProps({ visible: false });
    c.release(blockedReply()); await hidden.settle();
    assert.equal(hidden.toasts[hidden.toasts.length - 1], BLOCKED_X, "不在屏上：照旧弹提示");
    hidden.setProps({ visible: true });
    assert.equal(hidden.alert("error"), "", "回来不再挂一份");
    // 整柜那一页切页签会把工作台卸掉：卸掉以后回话被挡 → 照旧弹提示（两家审查第 16 轮建议：原来夹具不会卸，卸掉那条路没人盯）
    const g = later();
    const gone = workspace({ shipments: list, replies: [g.reply] });
    await gone.openCreate();
    gone.toggle("X");
    gone.submitButton().props.onClick(); await gone.settle();
    gone.unmount();
    g.release(blockedReply()); await gone.settle();
    assert.equal(gone.toasts[gone.toasts.length - 1], BLOCKED_X, "卸掉了：照旧弹提示");
    // 三处挂法（两家审查第 16 轮 dsh 第 1 条 / Codex 第 3 条）：员工端、管理员端都把「在不在屏上」传进来（管理员端那一块是外面 display:none 藏的）；整柜那一页切页签直接卸掉
    const adminSrc = read("apps/web/src/app/admin/page.tsx");
    const adminAt = adminSrc.indexOf("<LastmileDispatchWorkspace");
    assert.match(adminSrc.slice(adminAt, adminSrc.indexOf("/>", adminAt)), /visible=\{activeSection === "lastmile"\}/, "管理员端要告诉工作台在不在屏上");
    assert.match(adminSrc, /<section\n?\s*id="lastmile"[\s\S]{0,200}display: activeSection === "lastmile" \? "block" : "none"/, "管理员端那一块是 display:none 藏的");
    assert.match(read("apps/web/src/app/staff/page.tsx"), /<StaffLastmile\n\s*visible=\{activeSection === "staff-lastmile"\}/);
    assert.match(read("apps/web/src/components/fcl/FclContainerWorkbench.tsx"), /\{tab === "lastmile" && \(\n(?:.*\n){0,8}\s*<LastmileDispatchWorkspace/);
    // 对照：一直在建单那块（追加），照旧留在按钮下面
    const d = later();
    const stay = workspace({ shipments: list, orders, replies: [d.reply] });
    stay.button(/^追加运单$/).props.onClick(); stay.flush();
    stay.toggle("X");
    stay.submitButton().props.onClick(); await stay.settle();
    d.release(blockedReply()); await stay.settle();
    assert.equal(stay.alert("error"), `${BLOCKED_X}知道了`);
    assert.ok(!stay.toasts.includes(BLOCKED_X));
  });
  await check("B48 再点建、这次在发请求之前就被拦下来（可派送运单还在加载，粘原单号勾的没法确认还是整票）：上一次被挡那句照样先收掉（老板说的「再点建就收」，两家审查第 15 轮 Codex 第 4 条 / dsh 第 4 条）", async () => {
    const list = [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")];
    const ui = workspace({ shipments: list, loadSetsLoading: true, replies: [blockedReply()] });
    await ui.openCreate();
    ui.paste("X");
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.alert("error"), `${BLOCKED_X}知道了`);
    assert.equal(ui.loads(), 1, "没建成：重拉可派送运单（这会儿「在拉」）");
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.requests.length, 1, "发之前就拦下了");
    assert.equal(ui.toasts[ui.toasts.length - 1], "按原单号勾的 X：可派送运单还在加载，没法确认还是整票，请等列表加载好（或点「重新加载可派送运单」）再建");
    assert.equal(ui.alert("error"), "", "上一次那句先收掉（原来还挂着）");
  });
  await check("B49 那句话的几种组合（两家审查第 15 轮 Codex 建议 5：原来 B45 / B46 照不出这三种改坏）：① 先弹改派、确认了重发才被挡 → 一样留在按钮下面、只确认一次；② 被挡两张、等回话这会儿核掉了一张、另一张还勾着 → 留；③ 留着以后自动重拉撤掉了最后一张被挡的 → 收", async () => {
    const DELIVERING_N = "下面运单还在别的派送单里派送中：\nN（WD000007）\n请确认改派后重试，未送达的货不要点签收。";
    const list = [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")];
    // ①
    const resend = workspace({ shipments: list, answers: [true], replies: [{ status: 409, message: DELIVERING_N, data: { reason: "DELIVERING", delivering: [{ id: "lmN", shipmentId: "n", deliveryNo: "WD000007" }] } }, blockedReply()] });
    await resend.openCreate();
    resend.paste("X, N");
    await resend.submitButton().props.onClick(); await resend.settle();
    assert.equal(resend.confirms.length, 1);
    assert.equal(resend.requests.length, 2);
    assert.equal(resend.requests[0].body.confirmedMoves, undefined, "第一次没确认改派：不交");
    assert.deepEqual(resend.requests[1].body.confirmedMoves, [{ id: "lmN", shipmentId: "n", deliveryNo: "WD000007" }], "确认了：交后台列的那一行");
    assert.equal(resend.alert("error"), `${BLOCKED_X}知道了`, "改派重发后被挡：一样留");
    assert.ok(!resend.toasts.includes(BLOCKED_X));
    // ②
    let release!: (reply: Row) => void;
    const half = workspace({ shipments: [opt("x1", "X-1", "X", "X"), opt("y1", "Y-1", "Y", "Y"), opt("n", "N", "N")], replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await half.openCreate();
    half.paste("X, Y");
    assert.deepEqual(half.checked(), ["X", "Y"]);
    half.submitButton().props.onClick(); await half.settle();
    half.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("y1", "Y-1", "Y", "Y"), opt("n", "N", "N")] });
    release(blockedReply(["x1", "y1"])); await half.settle();
    assert.deepEqual(half.checked(), ["Y"], "X 不再是整票：核掉了");
    assert.equal(half.alert("error"), `${BLOCKED_X}知道了`, "被挡的两张还勾着一张：留");
    // ③
    const gone = workspace({ shipments: list, replies: [blockedReply()] });
    await gone.openCreate();
    gone.paste("X");
    await gone.submitButton().props.onClick(); await gone.settle();
    assert.equal(gone.alert("error"), `${BLOCKED_X}知道了`);
    gone.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("n", "N", "N")] });
    assert.deepEqual(gone.checked(), [], "自动重拉：X 不再是整票，撤掉了");
    assert.equal(gone.alert("error"), "", "被挡的最后一张没了：收");
  });
  await check("B50 确认改派交的是确认框里列的那几行（两家审查第 15 轮 Codex 第 2 条；第 16 轮第 2 条、建议 7）：页面自己看出来要改派 → 交它列的那一行（带派送单行 id）；后台说又变了（带现在的全部）→ 再确认一次、整份换掉上一次的（不合在一起交）；第二次不确认就不发；回话回来时员工不在建单那块 → 不弹改派确认、不重发", async () => {
    const list = [opt("x1", "X-1", "X", "X"), opt("n", "N", "N")];
    const orders = [wd({ id: "lmN", status: "DELIVERING", shipmentId: "n", trackingNo: "N", displayTrackingNo: "N", deliveryNo: "WD000007" })];
    const CHANGED = "确认改派以后，派送信息又变了（可能有人同时在派这几票），请重新确认。\n下面运单还在别的派送单里派送中：\nN（WD000007）\nX（WD000008）\n请确认改派后重试，未送达的货不要点签收。";
    const changed = { status: 409, message: CHANGED, data: { reason: "DELIVERING", delivering: [{ id: "lmN", shipmentId: "n", deliveryNo: "WD000007" }, { id: "lmX", shipmentId: "x1", deliveryNo: "WD000008" }] } };
    const ui = workspace({ shipments: list, orders, answers: [true, true], replies: [changed, { status: 200, data: { deliveryNo: "WD000020", count: 2, moved: 2, skipped: [] } }] });
    await ui.openCreate();
    ui.toggle("X"); ui.toggle("N");
    await ui.submitButton().props.onClick(); await ui.settle();
    assert.equal(ui.confirms.length, 2);
    assert.match(ui.confirms[0], /N（WD000007）/);
    assert.ok(ui.confirms[1].startsWith(CHANGED), "第二次确认框就是后台那句");
    assert.equal(ui.requests[0].body.moveFromDelivering, true);
    assert.deepEqual(ui.requests[0].body.confirmedMoves, [{ id: "lmN", shipmentId: "n", deliveryNo: "WD000007" }], "页面自己看出来的：交确认框里那一行");
    assert.deepEqual(ui.requests[1].body.confirmedMoves, [{ id: "lmN", shipmentId: "n", deliveryNo: "WD000007" }, { id: "lmX", shipmentId: "x1", deliveryNo: "WD000008" }], "再确认一次：交后台这次列的全部");
    assert.match(ui.toasts[ui.toasts.length - 1], /^WD000020 已创建（2票运单）；改派 2 票/);
    const no = workspace({ shipments: list, orders, answers: [true, false], replies: [changed] });
    await no.openCreate();
    no.toggle("X"); no.toggle("N");
    await no.submitButton().props.onClick(); await no.settle();
    assert.equal(no.requests.length, 1, "第二次不确认：不发");
    assert.deepEqual(no.checked(), ["X", "N"], "勾选不动");
    // 整份换掉、不合在一起交：第一次确认的是 N 在 WD000007 那一行，后台说现在 N 在 WD000009（另一行）→ 第二次只交这一行
    const moved = { status: 409, message: "确认改派以后，派送信息又变了（可能有人同时在派这几票），请重新确认。\n下面运单还在别的派送单里派送中：\nN（WD000009）\n请确认改派后重试，未送达的货不要点签收。",
      data: { reason: "DELIVERING", delivering: [{ id: "lmN2", shipmentId: "n", deliveryNo: "WD000009" }] } };
    const swap = workspace({ shipments: list, orders, answers: [true, true], replies: [moved, { status: 200, data: { deliveryNo: "WD000021", count: 1, moved: 1, skipped: [] } }] });
    await swap.openCreate();
    swap.toggle("N");
    await swap.submitButton().props.onClick(); await swap.settle();
    assert.deepEqual(swap.requests[1].body.confirmedMoves, [{ id: "lmN2", shipmentId: "n", deliveryNo: "WD000009" }], "第一次确认的那一行不再交（原来两次合在一起交，那行早没了、同一票又被加回 WD000007 也照样算数）");
    // 回话回来时员工已经切到「派送任务」：不弹改派确认、不重发，说一声没建
    let release!: (reply: Row) => void;
    const away = workspace({ shipments: list, replies: [new Promise<Row>((resolve) => { release = resolve; })] });
    await away.openCreate();
    away.toggle("X");
    away.submitButton().props.onClick(); await away.settle();
    away.button(/^派送任务/).props.onClick(); away.flush();
    release({ status: 409, message: "下面运单还在别的派送单里派送中：\nX（WD000008）\n请确认改派后重试，未送达的货不要点签收。", data: { reason: "DELIVERING", delivering: [{ id: "lmX", shipmentId: "x1", deliveryNo: "WD000008" }] } });
    await away.settle();
    assert.equal(away.confirms.length, 0, "不在建单那块：不弹改派确认（看不到要挪到哪一车）");
    assert.equal(away.requests.length, 1, "不重发");
    const NEW_AWAY = "这一车没有建：有运单还在别的派送单里派送中。要改派请回到「创建 WD」核对勾选、再点一次建，看清确认框再挪";
    assert.equal(away.toasts[away.toasts.length - 1], NEW_AWAY);
    assert.equal(away.loads(), 1, "可派送运单照样重拉（第 17 轮 Codex 建议 3）");
    assert.equal(away.orderLoads(), 1, "派送单列表也重拉（第 18 轮 Codex 可不改 6 / dsh 建议 2：提示叫员工回派送任务看那一车）");
    const deliveringX = () => ({ status: 409, message: "下面运单还在别的派送单里派送中：\nX（WD000008）\n请确认改派后重试，未送达的货不要点签收。", data: { reason: "DELIVERING", delivering: [{ id: "lmX", shipmentId: "x1", deliveryNo: "WD000008" }] } });
    // 尾端派送不在屏上（员工端切到别的菜单 visible=false）、整柜那一页切走（卸掉）：一样不弹不重发（第 17 轮 Codex 建议 8）
    for (const leave of ["hidden", "unmount"] as const) {
      let rel!: (reply: Row) => void;
      const ui = workspace({ shipments: list, replies: [new Promise<Row>((resolve) => { rel = resolve; })] });
      await ui.openCreate(); ui.toggle("X");
      ui.submitButton().props.onClick(); await ui.settle();
      if (leave === "hidden") ui.setProps({ visible: false }); else ui.unmount();
      rel(deliveringX()); await ui.settle();
      assert.equal(ui.confirms.length, 0, leave);
      assert.equal(ui.requests.length, 1, leave);
      assert.equal(ui.toasts[ui.toasts.length - 1], NEW_AWAY, leave);
      assert.deepEqual([ui.loads(), ui.orderLoads()], [1, 1], `${leave}：可派送运单、派送单列表都重拉（第 18 轮 Codex 建议 5、可不改 6）`);
    }
    // 改派重发回来又要改派、这会儿员工切走了：一样（第 17 轮 dsh 建议 2：原来照搬后台那句「请确认改派后重试」）
    let rel2!: (reply: Row) => void;
    const twice = workspace({ shipments: list, answers: [true], replies: [deliveringX(), new Promise<Row>((resolve) => { rel2 = resolve; })] });
    await twice.openCreate(); twice.toggle("X");
    twice.submitButton().props.onClick(); await twice.settle();
    assert.deepEqual([twice.confirms.length, twice.requests.length], [1, 2]);
    twice.button(/^派送任务/).props.onClick(); twice.flush();
    rel2(deliveringX()); await twice.settle();
    assert.deepEqual([twice.confirms.length, twice.requests.length], [1, 2], "不再弹、不再发");
    assert.equal(twice.toasts[twice.toasts.length - 1], NEW_AWAY);
    assert.deepEqual([twice.loads(), twice.orderLoads()], [1, 1]);
    // 追加的：写明是哪一车（再点回「创建 WD」追加的草稿会清掉，要从那一车重新点「追加运单」）
    let rel3!: (reply: Row) => void;
    const app = workspace({ shipments: list, orders: [wd({ status: "DELIVERING", shipmentId: "o1", trackingNo: "O-1", displayTrackingNo: "O-1" })], replies: [new Promise<Row>((resolve) => { rel3 = resolve; })] });
    app.button(/^追加运单$/).props.onClick(); app.flush(); app.toggle("X");
    app.submitButton().props.onClick(); await app.settle();
    app.button(/^派送任务/).props.onClick(); app.flush();
    rel3(deliveringX()); await app.settle();
    assert.equal(app.toasts[app.toasts.length - 1], "追加到 WD000002 的这几票没有加上：有运单还在别的派送单里派送中。要改派请回到「派送任务」，在 WD000002 点「追加运单」重新勾选，看清确认框再挪");
    assert.deepEqual([app.loads(), app.orderLoads()], [1, 1]);
    // 切走时回 409：请求在路上那会儿列表变过的照样用上（影子）—— 粘的 X 等回话时不再是整票、又变回整票：不悄悄勾回，回来只剩 N（第 18 轮 Codex 建议 5）
    let rel4!: (reply: Row) => void;
    const shadow = workspace({ shipments: list, replies: [new Promise<Row>((resolve) => { rel4 = resolve; })] });
    await shadow.openCreate();
    shadow.paste("X, N");
    assert.deepEqual(shadow.checked(), ["X", "N"]);
    shadow.submitButton().props.onClick(); await shadow.settle();
    shadow.setProps({ lmShipments: [opt("x1", "X-1", "X-1", "X"), opt("n", "N", "N")] });
    shadow.setProps({ lmShipments: list });
    shadow.button(/^派送任务/).props.onClick(); shadow.flush();
    rel4(deliveringX()); await shadow.settle();
    await shadow.openCreate();
    assert.deepEqual(shadow.checked(), ["N"], "X 等回话时不再是整票：撤掉了，变回整票也不悄悄勾回");
    // 页面自己看出来的那几行：只列勾着的、还在派送的、不是要追加的这一车（第 17 轮 Codex 建议 8：把这几道筛子去掉哪一道原来都照不出来）
    const rowsOf = [
      wd({ id: "lmT", status: "DELIVERING", shipmentId: "o1", trackingNo: "O-1", displayTrackingNo: "O-1", deliveryNo: "WD000002" }), // 要追加的那一车（别的票）
      wd({ id: "lmPt", status: "SIGNED", shipmentId: "p", trackingNo: "P", displayTrackingNo: "P", deliveryNo: "WD000002" }), // 勾着的 P 已经在要追加的那一车里（签收过）
      wd({ id: "lmP", status: "DELIVERING", shipmentId: "p", trackingNo: "P", displayTrackingNo: "P", deliveryNo: "WD000008" }), // P 又在别的车上派送 → 后台照旧跳过 P，不列（第 18 轮）
      wd({ id: "lmN", status: "DELIVERING", shipmentId: "n", trackingNo: "N", displayTrackingNo: "N", deliveryNo: "WD000007" }), // 勾着的 N 在别的车上派送 → 列
      wd({ id: "lmNs", status: "SIGNED", shipmentId: "n", trackingNo: "N", displayTrackingNo: "N", deliveryNo: "WD000006" }), // 已签收 → 不列
      wd({ id: "lmQ", status: "DELIVERING", shipmentId: "q", trackingNo: "Q", displayTrackingNo: "Q", deliveryNo: "WD000009" }), // 没勾的 → 不列
      wd({ id: "lmRt", status: "DELIVERING", shipmentId: "r", trackingNo: "R", displayTrackingNo: "R", deliveryNo: "WD000002" }), // 勾着的 R 在要追加的那一车里、还在派送（第 19 轮 Codex 建议 5）
      wd({ id: "lmR", status: "DELIVERING", shipmentId: "r", trackingNo: "R", displayTrackingNo: "R", deliveryNo: "WD000011" }), // R 又在别的车上派送（脏数据）→ 后台照旧跳过 R，不列
    ];
    const pick = workspace({ shipments: [...list, opt("q", "Q", "Q"), opt("p", "P", "P"), opt("r", "R", "R")], orders: rowsOf, answers: [true], replies: [{ status: 200, data: { deliveryNo: "WD000002", count: 1, moved: 1, skipped: ["P", "R"] } }] });
    const sub = (t: any): any[] => Array.isArray(t) ? t.flatMap(sub) : t && typeof t === "object" ? (typeof t.type === "function" ? sub(t.type(t.props)) : [t, ...sub(t.props?.children)]) : [];
    const card = pick.nodes().find((n) => n.type === "article" && sub(n).some((x) => x.type === "strong" && pick.node(x) === "WD000002"));
    assert.ok(card, "WD000002 那张卡片");
    sub(card).find((x) => x.type === "button" && pick.node(x) === "追加运单").props.onClick(); pick.flush();
    pick.toggle("N"); pick.toggle("P"); pick.toggle("R");
    await pick.submitButton().props.onClick(); await pick.settle();
    assert.deepEqual([...pick.requests[0].body.shipmentIds].sort(), ["n", "p", "r"], "勾着的都交给后台（已在那一车里的由后台跳过，第 19 轮 Codex 建议 5）");
    assert.equal(pick.requests[0].body.deliveryNo, "WD000002");
    assert.match(pick.confirms[0], /^下面 1 票还在别的派送单里派送中：\nN（WD000007）\n/);
    assert.deepEqual(pick.requests[0].body.confirmedMoves, [{ id: "lmN", shipmentId: "n", deliveryNo: "WD000007" }], "只交确认框里那一行");
    // 新建（不是追加）时，派送单号是空的在途行（线上 1-1 只读核过 0 行，防着）：确认框不列，确认清单也不交 —— 交了后台就会把员工没看到的那一行挪走（第 19 轮 Codex 第 2 条）
    const blankNo = workspace({ shipments: list, orders: [
      wd({ id: "lmX0", status: "DELIVERING", shipmentId: "x1", trackingNo: "X-1", displayTrackingNo: "X", deliveryNo: "" }),
      wd({ id: "lmN", status: "DELIVERING", shipmentId: "n", trackingNo: "N", displayTrackingNo: "N", deliveryNo: "WD000007" }),
    ], answers: [true], replies: [{ status: 200, data: { deliveryNo: "WD000030", count: 2, moved: 1, skipped: [] } }] });
    await blankNo.openCreate();
    blankNo.toggle("X"); blankNo.toggle("N");
    await blankNo.submitButton().props.onClick(); await blankNo.settle();
    assert.match(blankNo.confirms[0], /^下面 1 票还在别的派送单里派送中：\nN（WD000007）\n/);
    assert.deepEqual(blankNo.requests[0].body.confirmedMoves, [{ id: "lmN", shipmentId: "n", deliveryNo: "WD000007" }], "确认框列什么就交什么");
    assert.deepEqual([...blankNo.requests[0].body.shipmentIds].sort(), ["n", "x1"], "勾着的两票都交（第 20 轮 Codex 建议 5）");
    // 真后台：空号那一行没确认过 → 409 带现在的全部（X 空号那一行、N）→ 再确认一次交全部；取消就不发
    const blankRows = [
      wd({ id: "lmX0", status: "DELIVERING", shipmentId: "x1", trackingNo: "X-1", displayTrackingNo: "X", deliveryNo: "" }),
      wd({ id: "lmN", status: "DELIVERING", shipmentId: "n", trackingNo: "N", displayTrackingNo: "N", deliveryNo: "WD000007" }),
    ];
    // 后台这时候已经是「确认改派以后」：话前面带那一句（跟真后台一字不差，第 21 轮 Codex 建议 3）
    const fullList = { status: 409, message: "确认改派以后，派送信息又变了（可能有人同时在派这几票），请重新确认。\n下面运单还在别的派送单里派送中：\nX（）\nN（WD000007）\n请确认改派后重试，未送达的货不要点签收。",
      data: { reason: "DELIVERING", delivering: [{ id: "lmX0", shipmentId: "x1", deliveryNo: "" }, { id: "lmN", shipmentId: "n", deliveryNo: "WD000007" }] } };
    for (const second of [true, false]) {
      const real = workspace({ shipments: list, orders: blankRows, answers: [true, second], replies: second ? [fullList, { status: 200, data: { deliveryNo: "WD000032", count: 2, moved: 2, skipped: [] } }] : [fullList] });
      await real.openCreate();
      real.toggle("X"); real.toggle("N");
      await real.submitButton().props.onClick(); await real.settle();
      assert.equal(real.confirms.length, 2, String(second));
      // 第二次确认框里员工看到的：就是后台那句，X 空号那一行、N 都列着（第 21 轮 Codex 建议 3：原来没核员工第二次看到的是什么）
      assert.ok(real.confirms[1].startsWith(fullList.message), String(second));
      assert.match(real.confirms[1], /\nX（）\n/); assert.match(real.confirms[1], /\nN（WD000007）\n/);
      assert.equal(real.requests.length, second ? 2 : 1, second ? "确认：再发一次" : "取消：不发");
      if (second) {
        assert.deepEqual(real.requests[1].body.confirmedMoves, fullList.data.delivering, "再确认一次：交后台列的全部");
        assert.deepEqual([...real.requests[1].body.shipmentIds].sort(), ["n", "x1"], "重发的还是勾着的两票（第 21 轮 Codex 建议 3）");
        assert.equal(real.requests[1].body.moveFromDelivering, true);
      }
    }
    // 同一票在别的两辆车上都在派送（脏数据）：确认框两个车号都列，清单两行都交（第 20 轮 Codex 建议 5）
    const twoCars = workspace({ shipments: list, orders: [
      wd({ id: "lmNa", status: "DELIVERING", shipmentId: "n", trackingNo: "N", displayTrackingNo: "N", deliveryNo: "WD000007" }),
      wd({ id: "lmNb", status: "DELIVERING", shipmentId: "n", trackingNo: "N", displayTrackingNo: "N", deliveryNo: "WD000010" }),
    ], answers: [true], replies: [{ status: 200, data: { deliveryNo: "WD000033", count: 1, moved: 1, skipped: [] } }] });
    await twoCars.openCreate();
    twoCars.toggle("N");
    await twoCars.submitButton().props.onClick(); await twoCars.settle();
    assert.match(twoCars.confirms[0], /N（WD000007、WD000010）/);
    assert.deepEqual(twoCars.requests[0].body.confirmedMoves, [{ id: "lmNa", shipmentId: "n", deliveryNo: "WD000007" }, { id: "lmNb", shipmentId: "n", deliveryNo: "WD000010" }]);
  });

  /* ─────────── C 装柜管理页（源码） ─────────── */
  const cl = read("apps/web/src/app/staff/container-loading/page.tsx");
  await check("C1 柜子明细每票写显示号；显示号就是原单号时不再写「← 原单号」；物流轨迹按显示号开；卸柜框标题写显示号（卸柜照旧按 itemId）", () => {
    assert.match(cl, /\{b\.displayTrackingNo \|\| b\.trackingNo \|\| "—"\}<\/span>/);
    // 「← 原单号」只写后台核过的（跟原单同一张订单，Codex 审查第 1 轮），显示号就是原单号时不写；老后端照旧写 parentTrackingNo
    assert.match(cl, /const parentNo = b\.familyParentTrackingNo !== undefined \? b\.familyParentTrackingNo : b\.parentTrackingNo;\n\s*return parentNo && \(b\.displayTrackingNo \|\| b\.trackingNo\) !== parentNo \? <span[^>]*>← \{parentNo\}<\/span> : null;/);
    assert.match(cl, /openShipmentTrack\(\{ trackingNo: b\.displayTrackingNo \|\| b\.trackingNo \}\)/);
    assert.match(cl, /setUnloadDialog\(\{kind: "item", itemId: b\.id, trackingNo: b\.displayTrackingNo \|\| b\.trackingNo, loadedPieces: b\.loadedPieces\}\)/);
    assert.doesNotMatch(cl, /\{b\.trackingNo \?\? "—"\}/, "不能再直接写真号");
  });
  await check("C2 运输方式不一致的红字、撤销推进的「不跟着退」名单写显示号", () => {
    assert.match(cl, /t\("clWrongModeItem", \{ no: b\.displayTrackingNo \|\| b\.trackingNo \|\| "—", mode: modeName\(b\.transportMode\) \}\)/);
    assert.match(cl, /`    \$\{k\.displayTrackingNo \|\| k\.trackingNo\}\$\{tn\("clColon"\)\}/);
  });
  await check("C3 候选原单下面那行：没分柜写「整票已装: N件 → 柜号」（中泰两种），真分柜照旧写子单号", () => {
    assert.match(cl, /c\.displayTrackingNo && c\.displayTrackingNo !== c\.trackingNo\s*\? t\("clWholeLoaded", \{ n: c\.packageCount \?\? "—", container: c\.manifestNo \}\)\s*: t\("clChildLoaded", \{ no: c\.trackingNo,/);
    const msgs = read("apps/web/src/modules/staff-i18n/messages/container-loading.ts");
    assert.match(msgs, /clWholeLoaded: "整票已装: \{n\}件 → \{container\}",/);
    assert.match(msgs, /clWholeLoaded: "โหลดทั้งใบแล้ว: \{n\} ชิ้น → \{container\}",/);
    assert.match(cl, /displayTrackingNo: row\.displayTrackingNo, packageCount: row\.packageCount \?\? null, manifestNo: row\.manifestNo/);
  });
  await check("C4 候选「运单号」筛选：输 -1 也能找到原单这一行（子单号来自 childTrackingNos 和「已装子单」两份）；依赖里有「已装子单」", () => {
    const start = cl.indexOf("const filteredShipments = useMemo(");
    const end = cl.indexOf("}, [allShipments, shipSearch, loadedChildrenByParent]);", start);
    assert.ok(start > 0 && end > start && end - start < 2000, "依赖里要有 loadedChildrenByParent，不然「已装子单」拉回来了筛选不跟着变");
    const block = cl.slice(start, end);
    assert.match(block, /const childNos = \[\.\.\.\(s\.childTrackingNos \?\? \[\]\), \.\.\.\(loadedChildrenByParent\[s\.trackingNo\] \?\? \[\]\)\.map\(\(c\) => c\.trackingNo\)\];/);
    assert.match(block, /!childNos\.some\(\(no\) => no\.toLowerCase\(\)\.includes\(kw\)\)/);
  });

  await check("C5 「已装子单」按后台核过的原单号归到原单下面（挂错订单的脏子单不归到别人原单下、也搜不出别人的原单）；老后端照旧按 parentTrackingNo", () => {
    assert.match(cl, /const parentNo = row\.familyParentTrackingNo !== undefined \? row\.familyParentTrackingNo : row\.parentTrackingNo;\n\s*if \(parentNo && row\.trackingNo\) \{\n\s*\(byParent\[parentNo\] \?\?= \[\]\)\.push/);
    assert.doesNotMatch(cl, /byParent\[row\.parentTrackingNo\]/);
  });

  /* ─────────── D 扣货 ─────────── */
  await check("D1 扣货那句话：给了显示号写显示号（同唛头去重）、没给照旧写子单号；只换话里的号", () => {
    const at = new Date("2026-12-30T03:00:00Z");
    const held = [
      { trackingNo: "X-1", motherTrackingNo: "X", customerMark: "M1" },
      { trackingNo: "Y-1", motherTrackingNo: "Y", customerMark: "M1" },
      { trackingNo: "Z", motherTrackingNo: "Z", customerMark: "M2" },
    ];
    const shown = new Map([["X-1", "X"]]);
    assert.match(heldMessage(held, at, "不能放货", shown), /M1（X、Y-1）；M2（Z）/);
    assert.match(heldMessage(held, at), /M1（X-1、Y-1）；M2（Z）/);
    // 换完撞号（同一唛头两张显示成同一个号，不该有）也只写一次
    assert.match(heldMessage([held[0], { ...held[0], trackingNo: "X-2" }], at, "不能放货", new Map([["X-1", "X"], ["X-2", "X"]])), /M1（X）/);
  });
  await check("D2 扣货的三条路都写显示号：尾端出车被拦（报错，带 companyId）、推柜子扣下（提交以后再换）；日志照旧记真号", () => {
    const gate = read("apps/api/src/modules/finance2-holds/gate.ts");
    assert.match(gate, /logHeld\(result, ctx, "block", "拦了"\);\n\s*\/\/[^\n]*\n\s*throw new HoldBlockedError\(result, ctx\.companyId \? await heldDisplayNos\(db, ctx\.companyId, result\.held\) : undefined\);/);
    assert.match(gate, /trackingNo: h\.trackingNo,\n\s*entry: ctx\.entry,/, "日志照旧记真号");
    assert.match(read("apps/api/src/modules/admin-ops/routes.ts"), /assertReleasable\(tx, releasing\.map\(toCandidate\), \{ entry: "尾端派送出车", operatorId: auth\.userId, companyId: auth\.companyId \}\)/);
    const ctn = read("apps/api/src/modules/containers/routes.ts");
    const commit = ctn.indexOf('if (holdLog) logHeldAfterCommit(holdLog, { entry: "柜子推进"');
    const rebuild = ctn.indexOf('holdMessage = heldMessage(held, committedLog.listGeneratedAt, "这几票没跟着推，还在泰国仓", await heldDisplayNos(prisma, auth.companyId, held));');
    assert.ok(commit > 0 && rebuild > commit, "推柜子扣下的那句要在事务提交以后、在外面换号");
  });
  await check("D3 扣货名单面板：显示 displayTrackingNo；key、「重新核对」、结果字典照旧认真号；核对放行后结果那一行还写显示号；试运行记录不重复写「（母单）」", () => {
    const panel = read("apps/web/src/components/finance2/Finance2HoldPanel.tsx");
    assert.match(panel, /<div key=\{r\.trackingNo\}/);
    // 名单那一行按记下的显示号写，记下的得是同一票（唛头、母单对得上，Codex 审查第 7 轮建议 13；真组件见 D5 ⑮、⑱）
    assert.match(panel, />\{shownFor\(r\.trackingNo, \{ mark: r\.customerMark, mother: r\.motherTrackingNo \}, r\.displayTrackingNo \|\| r\.trackingNo\)\}<\/span>/);
    assert.match(panel, /onClick=\{\(\) => recheck\(r\.trackingNo\)\}/);
    // 结果那一行：记下的号说的不是这一票时，写核对那一刻后台给的号（Codex 审查第 8 轮第 8 条；真组件见 D5 ⑲）
    assert.match(panel, /\{shownFor\(no, \{ mark: r\.mark, mother: r\.mother \}, r\.shown \|\| no\)\}：\{r\.message\}/);
    assert.match(panel, /r\.waybillNo !== \(r\.displayTrackingNo \|\| r\.trackingNo\) \? `（母单 \$\{r\.waybillNo\}）` : ""/);
    const api = read("apps/api/src/modules/finance2-holds/routes.ts");
    assert.match(api, /const shown = await heldDisplayNos\(prisma, auth\.companyId, verdict\.held\);/);
    assert.match(api, /displayTrackingNo: l\.trackingNo \? shown\.get\(l\.trackingNo\) \?\? l\.trackingNo : null,/);
  });

  await check("D4 核对结果按「唛头 + 母单」并（同一票点子单那一行、又手输原单号只显示最新那次）；两边唛头母单都知道的只按它们认（号一样、唛头不一样也不并）；有一边不知道的按号认；名单上又挂着的那一票，比这次拉名单早的「可以放」作废删掉、「不能放」不删（Codex 审查第 1～3 轮）", () => {
    const r = (blocked: boolean, seq: number, mother?: string, mark?: string) => ({ blocked, message: blocked ? "不能放" : "可以放", mother, mark, seq });
    const results = { "X-1": r(true, 1, "X", "M1"), X: r(false, 2, "X", "M1"), "Y-1": r(true, 3, "Y", "M1"), OLD: r(true, 4), "D-9": r(false, 5, "X", "M2") };
    const m1x = { mother: "X", mark: "M1" };
    assert.equal(latestResult(results, "X-1", m1x)!.message, "可以放", "那一行显示同一票最新的结论");
    assert.equal(latestResult(results, "X-1", m1x)!.seq, 2, "别的唛头、同一个母单号（脏子单 D-9）不算进来");
    assert.equal(latestResult(results, "D-9", { mother: "X", mark: "M2" })!.seq, 5);
    assert.equal(latestResult(results, "NONE", { mother: null, mark: null }), null);
    assert.equal(latestResult(results, "OLD", { mother: "OLD", mark: null })!.seq, 4, "唛头不知道：只认自己的号");
    assert.equal(latestResult({ "X-1": r(false, 7, "X", "M9") }, "X-1", m1x), null, "号一样、唛头不一样（号后来给了别的客户）：不认");
    const listed = [{ trackingNo: "X-1", motherTrackingNo: "X", customerMark: "M1" }];
    assert.deepEqual(Object.keys(dropStaleReleases(results, listed, 3)).sort(), ["D-9", "OLD", "X-1", "Y-1"], "第 3 次拉的名单上还挂着 X-1：第 2 次那句「可以放」删掉，「不能放」、别的唛头不动");
    assert.equal(dropStaleReleases(results, listed, 2), results, "核对比这次拉名单晚：不删（原样还回去）");
    // 作废比「认同一票」宽（Codex 审查第 4 轮第 9 条）：号一样、唛头变了（号给了别人又被扣）的旧「可以放」也作废；
    // 老后台回的结果没有唛头母单：输的号跟名单那一行的号、显示号、母单号对上任一个都算；两边唛头母单都知道又对不上、号也不一样的照旧不动
    assert.deepEqual(dropStaleReleases({ "X-1": r(false, 2, "X", "M1") }, [{ trackingNo: "X-1", motherTrackingNo: "X", customerMark: "M9" }], 3), {}, "号一样、唛头变了");
    assert.deepEqual(dropStaleReleases({ X: r(false, 2, "X", "M1") }, [{ trackingNo: "X-1", displayTrackingNo: "X", motherTrackingNo: "X", customerMark: "M9" }], 3), {}, "手输的是页面上的显示号、唛头变了（两家审查第 5 轮）");
    assert.deepEqual(dropStaleReleases({ X: r(false, 2) }, [{ trackingNo: "X-1", displayTrackingNo: "X", motherTrackingNo: "X", customerMark: "M1" }], 3), {}, "老后台：输的是显示号");
    assert.deepEqual(dropStaleReleases({ Q: r(false, 2) }, [{ trackingNo: "Q-1", displayTrackingNo: "Q-1", motherTrackingNo: "Q", customerMark: "M1" }], 3), {}, "老后台：输的是母单号（真分柜，显示号是子单号）");
    const known2 = { X: r(false, 2, "X", "M1") };
    assert.equal(dropStaleReleases(known2, [{ trackingNo: "D-9", displayTrackingNo: "D-9", motherTrackingNo: "X", customerMark: "M2" }], 3), known2, "两边都知道、唛头不一样、号也不一样：不动");
    assert.deepEqual(dropStaleReleases({ "X-1": { ...r(false, 2, "X", "M1"), shown: "X" } }, [{ trackingNo: "X-2", displayTrackingNo: "X", motherTrackingNo: "X", customerMark: "M9" }], 3), {},
      "核对时写成 X，后来 X 换了一张真号、换了唛头又被扣（Codex 审查第 6 轮第 1 条）");
    const stillBlocked = { "X-1": r(true, 2, "X", "M1") };
    assert.equal(dropStaleReleases(stillBlocked, [{ trackingNo: "X-1", motherTrackingNo: "X", customerMark: "M9" }], 3), stillBlocked, "「不能放」不删");
    assert.equal(onHoldList(r(false, 2, "X", "M1"), "X-1", [{ trackingNo: "X-1", motherTrackingNo: "X", customerMark: "M9" }]), false, "显示时照旧只认同一票（别的客户那一行不写这一票的结论）");
    assert.equal(onHoldList(results.X, "X", listed), true, "手输原单号、名单上记的是子单号：也算挂着");
    assert.equal(onHoldList(results["D-9"], "D-9", listed), false);
    assert.deepEqual(doneResults(results, [], "").map(([no, res]) => [no, res.message]), [["X", "可以放"], ["Y-1", "不能放"], ["OLD", "不能放"], ["D-9", "可以放"]]);
    assert.deepEqual(doneResults(results, [{ trackingNo: "Y-1", motherTrackingNo: "Y", customerMark: "M1" }], "X").map(([no]) => no), ["OLD", "D-9"], "还在名单上的、手输框正显示的那组不重复列");
    const panel = read("apps/web/src/components/finance2/Finance2HoldPanel.tsx");
    assert.match(panel, /const latest = latestResult\(results, r\.trackingNo, \{ mother: r\.motherTrackingNo, mark: r\.customerMark \}\);/);
    assert.match(panel, /doneResults\(results, recent, manualNo\.trim\(\)\)\.map/);
    assert.match(panel, /const startedAt = \+\+resultSeq\.current;\n\s*try \{\n\s*const next = await fetchFinance2HoldStatus\(\);/, "计数在发请求之前取");
    assert.match(panel, /setResults\(\(cur\) => dropStaleReleases\(cur, shownNow, startedAt\)\);/);
    assert.match(panel, /const latest = res && !onHoldList\(res, no, recent\) \? latestResult\(results, no, \{ mother: res\.mother, mark: res\.mark \}\) : null;/);
    // 核对的计数在发请求那一刻取；晚到的回话拿核对期间拉到的每一份名单再筛一遍（Codex 审查第 4 轮第 8 条、第 5 轮第 9 条；真组件见 D5 ⑦、⑫、⑭）
    assert.match(panel, /const at = \+\+resultSeq\.current;\n\s*listsDuringRef\.current = \[\];\n[^\n]*\n\s*const shownAt = shownNos\[no\];\n\s*try \{\n\s*const r = await recheckFinance2Hold\(no\);/);
    assert.match(panel, /const lists = listsDuringRef\.current \?\? \[\];\n\s*setResults\(\(cur\) => \{\n\s*const next = lists\.reduce\(\n\s*\(acc, l\) => dropStaleReleases\(acc, l\.recent, l\.at\),/);
    // 核对结果记下核对那一刻写成的号：后台给的（Codex 审查第 6 轮第 1 条；真组件见 D5 ⑯）
    assert.match(panel, /const shownForResult = r\.displayTrackingNo \|\| undefined;/);
    // 名单是证据，哪份回来都算（Codex 审查第 6 轮第 2 条）：先作废、记下，再看是不是最新那份（页面上显示的只认最新那份；真组件见 D5 ⑭）
    assert.match(panel, /listsDuringRef\.current\?\.push\(\{ recent: shownNow, at: startedAt \}\);\n\s*setResults\(\(cur\) => dropStaleReleases\(cur, shownNow, startedAt\)\);\n[^\n]*\n\s*if \(mine !== seq\.current\) return;/);
    assert.match(read("apps/api/src/modules/finance2-holds/routes.ts"), /ok\(res, \{ trackingNo, displayTrackingNo: shownNo, motherTrackingNo: mother, customerMark: mark, blocked,/);
  });
  await check("D5 扣货名单面板（真组件、effect 真跑）：「刚才被拦的」写显示号、「重新核对」拿真号去问；放行后那一票掉出名单，结果那一行照旧写显示号（缓存跟着每次名单走，变回 -1 也跟上）；名单上还挂着的那一票旧「可以放」不显示；脏子单不串别的唛头的结论（Codex 审查第 2 轮：原来只靠源码正则，把显示号缓存整个关掉也照样全绿）", async () => {
    const status = (recent: Row[]) => ({ mode: "enforce", listGeneratedAt: "2026-12-30T03:00:00Z", listLabel: "按名单", fetchedAt: null, lastError: null, lastErrorAt: null, lastErrorLabel: null, notice: null, recent });
    const held = (no: string, shown: string, mother: string, mark = "M1") => ({ trackingNo: no, displayTrackingNo: shown, motherTrackingNo: mother, customerMark: mark, entry: "尾端派送出车", at: "2026-12-30T03:00:00Z", observed: false });
    const ok = (no: string, mother: string, mark = "M1") => ({ trackingNo: no, motherTrackingNo: mother, customerMark: mark, blocked: false, message: "可以放", listLabel: null });
    // ① 名单上写 X；核对放行（回话里没给显示号，跟老后端一样）；再拉名单它掉出去 → 结果那一行照旧写 X（名单那份缓存）
    const a = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([])], rechecks: [ok("X-1", "X")] });
    await a.settle();
    assert.match(a.text(), /X唛头 M1/);
    assert.doesNotMatch(a.text(), /X-1/);
    await a.button(/^重新核对$/).props.onClick(); await a.settle();
    assert.deepEqual(a.asked, ["X-1"], "拿真号去问");
    assert.match(a.text(), /X：可以放/);
    assert.doesNotMatch(a.text(), /X-1/);
    // ② 先写 X、下一份名单变回 X-1（卸了一部分）；放行掉出去 → 结果写 X-1（缓存整个跟上，不留旧的 X）
    const b = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([held("X-1", "X-1", "X")]), status([])], rechecks: [ok("X-1", "X")] });
    await b.settle();
    await b.tick();
    assert.match(b.text(), /X-1唛头 M1/);
    await b.button(/^重新核对$/).props.onClick(); await b.settle();
    assert.match(b.text(), /X-1：可以放/);
    // ③ 核对说可以放、可再拉的名单上它还挂着（财务刚又扣了）：那句「可以放」过时了，不显示；同一个母单号的脏子单（别的唛头）也不沾
    const c = holdPanel({ statuses: [status([held("X-1", "X", "X"), held("D-9", "D-9", "X", "M2")]), status([held("X-1", "X", "X"), held("D-9", "D-9", "X", "M2")])], rechecks: [ok("X-1", "X")] });
    await c.settle();
    await c.button(/^重新核对$/).props.onClick(); await c.settle();
    assert.doesNotMatch(c.text(), /可以放/);
    // ④ 同一个母单号、两个唛头（挂错订单的脏子单）：核对甲那票说「不能放」（不重拉名单、不会过时），乙那一行不沾
    const d = holdPanel({ statuses: [status([held("X-1", "X", "X"), held("D-9", "D-9", "X", "M2")])], rechecks: [{ ...ok("X-1", "X"), blocked: true, message: "不能放" }] });
    await d.settle();
    await d.button(/^重新核对$/).props.onClick(); await d.settle();
    assert.equal((d.text().match(/不能放/g) ?? []).length, 1, "只有甲那一行写");
    // ⑤ 名单上没有它、员工照旧清单手输 X-1 核对：回话给了显示号 X，放行后清掉输入框，结果那一行写 X（Codex / dsh 审查第 2 轮建议）
    const e = holdPanel({ statuses: [status([]), status([])], rechecks: [{ ...ok("X-1", "X"), displayTrackingNo: "X" }] });
    await e.settle();
    e.typeManual("X-1");
    await e.button(/^重新核对$/).props.onClick(); await e.settle();
    assert.deepEqual(e.asked, ["X-1"]);
    e.typeManual("");
    assert.match(e.text(), /X：可以放/);
    assert.doesNotMatch(e.text(), /X-1：/);
    // ⑥ 手输页面上的原单号 X 核对 → 放行、掉出名单（手输框下面写可以放）→ 后来又被扣回名单（名单上记的是 X-1）：
    //    哪儿都不再写过时的「可以放」，以后掉出名单也不冒出来（两家审查第 3 轮必须改）
    const f = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([]), status([held("X-1", "X", "X")]), status([])], rechecks: [{ ...ok("X", "X"), displayTrackingNo: "X" }] });
    await f.settle();
    f.typeManual("X");
    await f.lastButton(/^重新核对$/).props.onClick(); await f.settle();
    assert.deepEqual(f.asked, ["X"]);
    assert.match(f.text(), /可以放/, "刚放行、掉出名单：手输框下面写可以放");
    await f.tick();
    assert.match(f.text(), /X唛头 M1/, "又挂回名单了");
    assert.doesNotMatch(f.text(), /可以放/, "又被扣回名单：手输框、名单那一行都不写");
    await f.tick();
    assert.doesNotMatch(f.text(), /可以放/, "又掉出名单（只列两小时内）：作废的不冒出来");
    // ⑦ 核对请求发出去以后、回来以前，又拉到一份名单、这一票还挂着（财务又扣了）：晚到的「可以放」不显示，
    //    自动再拉的那次名单一直没回来也一样（计数按发请求那一刻算，Codex 审查第 4 轮第 8 条）
    let answer!: (reply: Row) => void;
    const g = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([held("X-1", "X", "X")]), new Promise<Row>(() => {})],
      rechecks: [new Promise<Row>((resolve) => { answer = resolve; })] });
    await g.settle();
    g.button(/^重新核对$/).props.onClick();
    await g.settle();
    await g.tick();
    answer(ok("X-1", "X"));
    await g.settle();
    assert.deepEqual(g.asked, ["X-1"]);
    assert.doesNotMatch(g.text(), /可以放/, "旧回话晚到：不写可以放");
    // ⑧ 号一样、唛头变了（号后来给了别的客户，又被扣）：旧的「可以放」作废，不跟新那一票同时挂着（Codex 审查第 4 轮第 9 条）
    const h = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([]), status([held("X-1", "X", "X", "M9")])], rechecks: [ok("X-1", "X")] });
    await h.settle();
    await h.button(/^重新核对$/).props.onClick(); await h.settle();
    assert.match(h.text(), /X：可以放/);
    await h.tick();
    assert.match(h.text(), /X唛头 M9/);
    assert.doesNotMatch(h.text(), /可以放/);
    // ⑨ 老后台（核对回话不带唛头、母单）：手输页面上的号 X 放行，后来名单上又挂着 X-1（显示号 X）→ 旧的「可以放」也作废（同上）
    const k = holdPanel({ statuses: [status([]), status([]), status([held("X-1", "X", "X")])], rechecks: [{ trackingNo: "X", blocked: false, message: "可以放", listLabel: null }] });
    await k.settle();
    k.typeManual("X");
    await k.lastButton(/^重新核对$/).props.onClick(); await k.settle();
    assert.match(k.text(), /可以放/);
    await k.tick();
    assert.doesNotMatch(k.text(), /可以放/);
    // ⑩ 两次拉名单交叉：先发的那次后回来，不能拿旧名单盖掉新的（Codex 审查第 4 轮建议 12：把这道拦去掉原来照样全绿）
    let slowList!: (reply: Row) => void;
    const m = holdPanel({ statuses: [status([]), new Promise<Row>((resolve) => { slowList = resolve; }), status([held("X-1", "X", "X")])] });
    await m.settle();
    await m.tick();
    await m.tick();
    assert.match(m.text(), /X唛头 M1/);
    slowList(status([]));
    await m.settle();
    assert.match(m.text(), /X唛头 M1/, "旧的那份晚到：不理");
    // ⑪ 手输页面上的号 X（回话带唛头、母单）放行，后来同号换了唛头又被扣（名单上 X-1，显示号 X，唛头 M9）：旧的「可以放」作废（两家审查第 5 轮）
    const q2 = holdPanel({ statuses: [status([]), status([]), status([held("X-1", "X", "X", "M9")])], rechecks: [{ ...ok("X", "X"), displayTrackingNo: "X" }] });
    await q2.settle();
    q2.typeManual("X");
    await q2.lastButton(/^重新核对$/).props.onClick(); await q2.settle();
    assert.match(q2.text(), /可以放/);
    await q2.tick();
    assert.match(q2.text(), /X唛头 M9/);
    assert.doesNotMatch(q2.text(), /可以放/);
    // ⑫ 核对请求在路上时拉到两份名单：先一份上它又被扣、后一份它掉出去了（只列两小时内）→ 晚到的「可以放」照样不算（Codex 审查第 5 轮第 9 条）
    let answer2!: (reply: Row) => void;
    const r2 = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([held("X-1", "X", "X")]), status([]), new Promise<Row>(() => {})],
      rechecks: [new Promise<Row>((resolve) => { answer2 = resolve; })] });
    await r2.settle();
    r2.button(/^重新核对$/).props.onClick();
    await r2.settle();
    await r2.tick();
    await r2.tick();
    answer2(ok("X-1", "X"));
    await r2.settle();
    assert.doesNotMatch(r2.text(), /可以放/, "两份名单交叉、旧回话晚到：不写可以放");
    // ⑬ 核对请求在路上时名单把它的号改成了 X（成了整票），晚到的回话还写着 X-1：不把页面上的号改回 -1（Codex 审查第 5 轮第 10 条）
    let answer3!: (reply: Row) => void;
    const v2 = holdPanel({ statuses: [status([held("X-1", "X-1", "X")]), status([held("X-1", "X", "X")]), status([])],
      rechecks: [new Promise<Row>((resolve) => { answer3 = resolve; })] });
    await v2.settle();
    assert.match(v2.text(), /X-1唛头 M1/);
    v2.button(/^重新核对$/).props.onClick();
    await v2.settle();
    await v2.tick();
    assert.match(v2.text(), /X唛头 M1/);
    answer3({ ...ok("X-1", "X"), blocked: true, message: "不能放", displayTrackingNo: "X-1" });
    await v2.settle();
    await v2.tick();
    assert.match(v2.text(), /X：不能放/);
    assert.doesNotMatch(v2.text(), /X-1/);
    // ⑭ 核对请求在路上时发了两次拉名单，先发的那份后回来（被后发的顶掉了）：它上面挂着这一票，照样算证据（Codex 审查第 6 轮第 2 条）
    let answer4!: (reply: Row) => void;
    let list1!: (reply: Row) => void;
    let list2!: (reply: Row) => void;
    const y = holdPanel({ statuses: [status([]), new Promise<Row>((resolve) => { list1 = resolve; }), new Promise<Row>((resolve) => { list2 = resolve; }), status([])],
      rechecks: [new Promise<Row>((resolve) => { answer4 = resolve; })] });
    await y.settle();
    y.typeManual("X");
    y.lastButton(/^重新核对$/).props.onClick();
    await y.settle();
    await y.tick();
    await y.tick();
    list1(status([held("X-1", "X", "X")]));
    await y.settle();
    list2(status([]));
    await y.settle();
    answer4({ ...ok("X", "X"), displayTrackingNo: "X" });
    await y.settle();
    assert.doesNotMatch(y.text(), /可以放/, "被顶掉的那份名单上它被扣着：晚到的「可以放」不算（原来显示）");
    // ⑮ 先发了一次拉名单（慢）、这会儿员工核对回来说已经整票写 X：慢的那份旧名单晚到，名单那一行也不改回 X-1（Codex 审查第 6 轮第 11 条）
    let list3!: (reply: Row) => void;
    const z = holdPanel({ statuses: [status([held("X-1", "X-1", "X")]), new Promise<Row>((resolve) => { list3 = resolve; })],
      rechecks: [{ ...ok("X-1", "X"), blocked: true, message: "不能放", displayTrackingNo: "X" }] });
    await z.settle();
    assert.match(z.text(), /X-1唛头 M1/);
    await z.tick();
    await z.button(/^重新核对$/).props.onClick(); await z.settle();
    list3(status([held("X-1", "X-1", "X")]));
    await z.settle();
    assert.match(z.text(), /X唛头 M1/);
    assert.doesNotMatch(z.text(), /X-1/, "名单那一行按带先后的号写（原来晚到的旧名单把它改回 X-1）");
    // ⑯ 点名单上那一行核对（真号 X-1、写成 X）放行；后来同一个显示号 X 换了一张真号（X-2）、换了唛头又被扣：旧「可以放」作废（Codex 审查第 6 轮第 1 条）
    const q3 = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([]), status([held("X-2", "X", "X", "M9")])], rechecks: [{ ...ok("X-1", "X"), displayTrackingNo: "X" }] });
    await q3.settle();
    await q3.button(/^重新核对$/).props.onClick(); await q3.settle();
    assert.match(q3.text(), /X：可以放/);
    await q3.tick();
    assert.match(q3.text(), /X唛头 M9/);
    assert.doesNotMatch(q3.text(), /可以放/, "原来跟新那一票同时挂着");
    // ⑰ 点名单上那一行核对（真号 X-1、写成 X）放行、掉出名单；后来员工手输 X 核对，回来明确不能放（X 换了一票、唛头 M9）：
    //    旧的「X：可以放」作废，只留「不能放」（Codex 审查第 7 轮第 1 条：原来只在拉名单时作废，同一个号两种说法）
    const q4 = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([])],
      rechecks: [{ ...ok("X-1", "X"), displayTrackingNo: "X" }, { ...ok("X", "X", "M9"), blocked: true, message: "不能放", displayTrackingNo: "X" }] });
    await q4.settle();
    await q4.button(/^重新核对$/).props.onClick(); await q4.settle();
    assert.match(q4.text(), /X：可以放/);
    q4.typeManual("X");
    await q4.lastButton(/^重新核对$/).props.onClick(); await q4.settle();
    q4.typeManual("");
    assert.match(q4.text(), /X：不能放/);
    assert.doesNotMatch(q4.text(), /可以放/, "⑰ 旧的「可以放」作废");
    // ⑱ 名单上 X-1（唛头 M1、写成 X）；核对回来那个真号已经是另一票（M9、写 X-1）、不能放，名单还没重拉：
    //    名单那一行照旧写 X（不把新那票的号套上去），新那票的结论另起一行写 X-1（Codex 审查第 7 轮建议 13）
    const q5 = holdPanel({ statuses: [status([held("X-1", "X", "X")])],
      rechecks: [{ ...ok("X-1", "Y", "M9"), blocked: true, message: "不能放", displayTrackingNo: "X-1" }] });
    await q5.settle();
    await q5.button(/^重新核对$/).props.onClick(); await q5.settle();
    assert.match(q5.text(), /X唛头 M1/, "⑱ 名单那一行照旧写 X");
    assert.match(q5.text(), /X-1：不能放/);
    // ⑲ 名单上 X-1（唛头 M1、写成 X）核对出不能放；后来同一个真号 X-1 换成了另一票（M9）—— 新那票写 X 或者 X-1 都有可能：
    //    旧结果那一行照旧写它核对那一刻的号 X，不露出 X-1（Codex 审查第 8 轮第 8 条：原来身份对不上就退回真号 X-1）
    for (const newShown of ["X", "X-1"]) {
      const q6 = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([held("X-1", newShown, newShown === "X" ? "X" : "Y", "M9")]), status([])],
        rechecks: [{ ...ok("X-1", "X"), blocked: true, message: "不能放", displayTrackingNo: "X" }] });
      await q6.settle();
      await q6.button(/^重新核对$/).props.onClick(); await q6.settle();
      await q6.tick();
      assert.doesNotMatch(q6.text(), /X-1：不能放/, `⑲ 新那票写 ${newShown}、还在名单上：旧结果不露出 X-1（Codex 审查第 9 轮建议 8）`);
      await q6.tick();
      assert.match(q6.text(), /X：不能放/, `⑲ 新那票写 ${newShown}：旧结果照旧写 X`);
      assert.doesNotMatch(q6.text(), /X-1：不能放/, `⑲ 新那票写 ${newShown}：不露出 X-1`);
    }
    // ⑳ 同一个真号 X-1 换成了另一票（M9，页面上写 X）；员工点那一行「重新核对」没成功：结果那一行写核对那一刻页面上的号 X，
    //    不沿用上一票的唛头母单、退回真号露出 X-1（dsh 审查第 9 轮建议 3）
    const failed = { then: (_resolve: unknown, reject: (e: Error) => void) => reject(new Error("核对没成功：连不上")) };
    const q7 = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([held("X-1", "X", "X", "M9")]), status([])],
      rechecks: [{ ...ok("X-1", "X"), blocked: true, message: "不能放", displayTrackingNo: "X" }, failed as unknown as Row] });
    await q7.settle();
    await q7.button(/^重新核对$/).props.onClick(); await q7.settle();
    await q7.tick();
    await q7.button(/^重新核对$/).props.onClick(); await q7.settle();
    await q7.tick();
    assert.match(q7.text(), /X：核对没成功：连不上/, "⑳ 写核对那一刻的号 X");
    assert.doesNotMatch(q7.text(), /X-1：/, "⑳ 不露出 X-1");
    // ⑳-2 核对没成功以后，同一个真号 X-1 换成写 X-1 的另一票（M9，母单 Y）、再清空名单：照旧写核对那一刻的 X（dsh 第 10 次复查第 1 条：原来套上新那票的 X-1）
    const failed2 = { then: (_resolve: unknown, reject: (e: Error) => void) => reject(new Error("核对没成功：连不上")) };
    const q8 = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([held("X-1", "X-1", "Y", "M9")]), status([])], rechecks: [failed2 as unknown as Row] });
    await q8.settle();
    await q8.button(/^重新核对$/).props.onClick(); await q8.settle();
    await q8.tick();
    await q8.tick();
    assert.match(q8.text(), /X：核对没成功：连不上/, "⑳-2 写 X");
    assert.doesNotMatch(q8.text(), /X-1：/, "⑳-2 不露出 X-1");
    // ⑳-3 同一票：点 X-1 那一行核对不能放、手输 X 核对可以放、名单清空；再手输 X-1 核对没成功 —— 只留最新这句，旧的「可以放」不冒出来（Codex 第 10 次复查第 5 条）
    const failed3 = { then: (_resolve: unknown, reject: (e: Error) => void) => reject(new Error("核对没成功：连不上")) };
    const q9 = holdPanel({ statuses: [status([held("X-1", "X", "X")]), status([])],
      rechecks: [{ ...ok("X-1", "X"), blocked: true, message: "不能放", displayTrackingNo: "X" }, { ...ok("X", "X"), displayTrackingNo: "X" }, failed3 as unknown as Row] });
    await q9.settle();
    await q9.button(/^重新核对$/).props.onClick(); await q9.settle();
    q9.typeManual("X");
    await q9.lastButton(/^重新核对$/).props.onClick(); await q9.settle();
    q9.typeManual("X-1");
    await q9.lastButton(/^重新核对$/).props.onClick(); await q9.settle();
    q9.typeManual("");
    assert.match(q9.text(), /X：核对没成功：连不上/, "⑳-3 最新这句");
    assert.doesNotMatch(q9.text(), /可以放/, "⑳-3 旧的可以放不冒出来");
  });

  await check("D7 扣货名单面板卸掉以后（员工端、管理员端切到别的菜单，尾端派送整块不画）：迟到的「重新核对」回来不再拉名单、不再排轮询（第 17 轮 Codex 建议 4：原来卸掉以后又排上一次，一直在后台拉）", async () => {
    const status = (recent: Row[]) => ({ mode: "enforce", listGeneratedAt: "2026-12-30T03:00:00Z", listLabel: "按名单", fetchedAt: null, lastError: null, lastErrorAt: null, lastErrorLabel: null, notice: null, recent });
    let release!: (reply: Row) => void;
    const hp = holdPanel({ statuses: [status([])], rechecks: [new Promise<Row>((resolve) => { release = resolve; })] });
    await hp.settle();
    hp.typeManual("X-1");
    void hp.lastButton(/^重新核对$/).props.onClick(); await hp.settle();
    assert.deepEqual(hp.asked, ["X-1"]);
    const [timersBefore, fetchedBefore] = [hp.timerCount(), hp.fetchCount()];
    assert.equal(hp.activeTimers(), 1, "挂着：一个轮询");
    hp.unmount();
    assert.equal(hp.activeTimers(), 0, "卸掉：轮询清掉（第 18 轮 Codex 建议 4）");
    release({ blocked: false, message: "可以放", trackingNo: "X-1" }); await hp.settle();
    assert.equal(hp.fetchCount(), fetchedBefore, "卸掉了：不再拉名单");
    assert.equal(hp.timerCount(), timersBefore, "卸掉了：不再排轮询");
    assert.equal(hp.activeTimers(), 0);
    // 卸掉那一下正好有一次拉名单在路上：回来（成功 / 失败）也不排轮询（dsh 第 18 轮可不改、Codex 建议 4）
    for (const broke of [false, true]) {
      let back!: (r: Row) => void; let boom!: (e: Error) => void;
      const fly = holdPanel({ statuses: [new Promise<Row>((resolve, reject) => { back = resolve; boom = reject; })] });
      await fly.settle();
      fly.unmount();
      if (broke) boom(new Error("断了")); else back(status([]));
      await fly.settle();
      assert.deepEqual([fly.timerCount(), fly.activeTimers()], [0, 0], broke ? "失败回来" : "成功回来");
    }
    // 管理员挂着时「立即更新名单」：真的发出去一次；成功 → 再拉一次名单、写更新了什么；失败 → 写没取到、不多拉（第 19 轮 Codex 建议 7 / dsh 建议 1：原来只测了卸掉以后，按钮不做事也照样过）
    const held = (no: string, shown: string, mother: string, mark = "M1") => ({ trackingNo: no, displayTrackingNo: shown, motherTrackingNo: mother, customerMark: mark, entry: "尾端派送出车", at: "2026-12-30T03:00:00Z", observed: false });
    const okPanel = holdPanel({ role: "admin", statuses: [status([]), status([held("Z-1", "Z", "Z", "M9")])], refreshes: [{ replaced: true, holds: 2, released: 1 }] });
    await okPanel.settle();
    const okBefore = okPanel.fetchCount();
    await okPanel.button(/^立即更新名单$/).props.onClick(); await okPanel.settle();
    assert.equal(okPanel.refreshCount(), 1, "发了一次更新");
    assert.equal(okPanel.fetchCount(), okBefore + 1, "成功：再拉一次名单");
    assert.match(okPanel.text(), /已更新：扣 2 家，单票放行 1 票/);
    assert.match(okPanel.text(), /Z唛头 M9/, "新名单显示出来了（第 20 轮 Codex 可不改 7：只核拉了几次，拉了不用也照样过）");
    assert.equal(okPanel.activeTimers(), 1, "还是一个轮询");
    const badPanel = holdPanel({ role: "admin", statuses: [status([])], refreshes: [{ fail: "没取到名单" }] });
    await badPanel.settle();
    const badBefore = badPanel.fetchCount();
    await badPanel.button(/^立即更新名单$/).props.onClick(); await badPanel.settle();
    assert.deepEqual([badPanel.refreshCount(), badPanel.fetchCount()], [1, badBefore], "失败：不多拉");
    assert.match(badPanel.text(), /没取到名单/);
    assert.equal(badPanel.activeTimers(), 1, "更新失败以后原来的轮询还在（第 21 轮 Codex 可不改 6）");
    // 管理员「立即更新名单」在路上时卸掉，回来（成功 / 失败）也不拉不排（原来夹具固定员工身份，这条路没走过）
    for (const reply of [{ replaced: true, holds: 1, released: 0 }, { fail: "没取到" }]) {
      let done!: (r: Row) => void;
      const ad = holdPanel({ role: "admin", statuses: [status([])], refreshes: [new Promise<Row>((resolve) => { done = resolve; })] });
      await ad.settle();
      void ad.button(/^立即更新名单$/).props.onClick(); await ad.settle();
      const [t0, f0] = [ad.timerCount(), ad.fetchCount()];
      ad.unmount();
      done(reply); await ad.settle();
      assert.deepEqual([ad.fetchCount(), ad.timerCount(), ad.activeTimers()], [f0, t0, 0], JSON.stringify(reply));
    }
  });

  /* ─────────── E 报关资料 ─────────── */
  const customsSource: CustomsSource = { containerNo: "C1", date: "2026-12-30", bills: [{
    id: "it1", mark: "M1", trackingNo: "X", shipmentNo: "X-1", loaded: 2, kg: 10, volume: 0.1,
    products: [{ id: "p1", name: "鞋", boxes: 2, pcs: 10, kg: 5, length: 10, width: 10, height: 10 }], photos: [],
  }] } as any;
  await check("E1 校验报错开头写给人看的号（页面传 tagOf）；不传照旧写物流子单号；核对本身不变", () => {
    const form = initialForm(customsSource);
    const bad = { ...form, bills: [{ ...form.bills[0], reference: "" }] };
    assert.throws(() => parseForm(customsSource, bad, (b) => (b.shipmentNo === "X-1" ? "X" : b.shipmentNo)), /^Error: X：请填写运单号$/);
    assert.throws(() => parseForm(customsSource, bad), /^Error: X-1：请填写运单号$/);
    assert.deepEqual(parseForm(customsSource, form, () => "X"), parseForm(customsSource, form), "能存的结果一模一样");
    assert.match(read("apps/web/src/modules/customs-sheets/Editor.tsx"), /form: parseForm\(source, form, \(b\) => shownOf\(b\.shipmentNo\)\),/);
  });
  await check("E2 每票标题：没分柜写「物流单号 X」、真分柜写「物流子单 X-1」、预装清单照旧；读屏文字跟着写同一个号", () => {
    const rows = read("apps/web/src/modules/customs-sheets/BillRows.tsx");
    assert.match(rows, /const no = shownNo \|\| base\.shipmentNo;\n\s*const notChild = scope\.kind !== "preload" && \(no !== base\.shipmentNo \|\| ownParent === true\);/);
    assert.match(rows, /<span>\{t\(scope\.kind === "preload" \|\| notChild \? "csLogNo" : "csLogChild"\)\} \{no\}<\/span>/);
    // 原单自己直接进柜的老样子也写「物流单号」（Codex 审查第 1 轮）
    assert.match(read("apps/web/src/modules/customs-sheets/Editor.tsx"), /ownParent=\{view\.parentNos\?\.includes\(base\.shipmentNo\) === true\}/);
    assert.doesNotMatch(rows, /no: base\.shipmentNo/, "读屏文字也换成同一个号");
  });
  await check("E3 显示号不进 source（不然 sourceHash 变、老版本全成「货物已变化」）：单独一张 shownNos，事务提交以后在外面一个只读小事务里查；老版本缺票名单不换", () => {
    const types = read("packages/shared-types/customs-sheet.ts");
    const billType = types.slice(types.indexOf("export type CustomsBill = {"), types.indexOf("};", types.indexOf("export type CustomsBill = {")));
    assert.doesNotMatch(billType, /display|shown/i);
    assert.doesNotMatch(read("apps/api/src/modules/customs-sheets/source.ts"), /display|shown/i);
    const routes = read("apps/api/src/modules/customs-sheets/routes.ts");
    assert.match(routes, /ok\(res, forViewer\(\{ \.\.\.sheet, \.\.\.await shownNosFor\(auth\.companyId, scope, sheet\) \}, auth\.role\)\);/);
    assert.match(routes, /ok\(res, forViewer\(\{ \.\.\.saved, \.\.\.await shownNosFor\(auth\.companyId, scope, saved\) \}, auth\.role\)\);/);
    assert.match(routes, /if \(scope\.sheetKind !== "container" \|\| bills\.length === 0\) return none;/);
    // 只换「那条装柜记录现在还在这个柜里、还是同一张单」的票：按快照里的装柜记录 id 找，不按号找（子单号卸掉后会被重用，Codex 审查第 1、2 轮；连库 8a、8a2 真跑）
    assert.match(routes, /const byItem = new Map\(mine\.map\(\(item\) => \[item\.id, item\.shipment\]\)\);/);
    assert.match(routes, /const shipment = byItem\.get\(bill\.id\);\n\s*if \(shipment && shipment\.trackingNo === bill\.shipmentNo\) rows\.push\(shipment\);/);
    assert.match(routes, /where: \{ containerId: scope\.sheetId, container: \{ companyId \} \},/);
    // 装柜记录和家底在同一个只读快照里读（Codex 审查第 2 轮；快照写法见 read-snapshot.ts，连库 8h 真核只读、可重复读）
    assert.match(routes, /return await readSnapshot\(\(tx\) => shownNosOf\(tx, companyId, scope, v\.source\.bills\), 10_000\);/);
    const snap = read("apps/api/src/modules/shipments/read-snapshot.ts");
    assert.match(snap, /await tx\.\$executeRawUnsafe\("SET TRANSACTION READ ONLY"\);\n\s*return fn\(tx\);/);
    assert.match(snap, /isolationLevel: Prisma\.TransactionIsolationLevel\.RepeatableRead/);
    // 老版本的缺票名单只存了号：后台不换（dsh 审查第 2 轮）
    assert.doesNotMatch(routes.slice(routes.indexOf("async function shownNosOf("), routes.indexOf("async function shownNosFor(")), /omitted/);
    // 后台校验报错：只在报错那条路上换号
    assert.match(routes, /const \{ shownNos \} = await shownNosOf\(tx, scope\.companyId, scope, source\.bills\);\n\s*if \(Object\.keys\(shownNos\)\.length > 0\) \{\n\s*try \{ parseForm\(source, body\.form, \(b\) => shownNos\[b\.shipmentNo\] \?\? b\.shipmentNo\); \}/);
    // 「货物已变化」名单、缺票名单、搜索都用同一张表
    const editor = read("apps/web/src/modules/customs-sheets/Editor.tsx");
    assert.match(editor, /view\.resetBills\.map\(shownOf\)/);
    // 缺票名单照写当时的真号，页面也不换（dsh 审查第 2 轮）
    assert.match(editor, /list: view\.omitted\.join\(t\("csListComma"\)\)/);
    assert.match(editor, /list: stored\.omitted\.join\(staffTextNow\("csListComma"\)\)/);
    assert.doesNotMatch(editor, /omitted\.map/);
    assert.match(editor, /base\.shipmentNo, shownOf\(base\.shipmentNo\),/);
  });

  /* ─────────── F 轨迹弹窗 ─────────── */
  const react = webRequire("react");
  function renderTrack(data: unknown): string {
    const filename = path.resolve(ROOT, "apps/web/src/modules/shipment/ShipmentTrackModal.tsx");
    const source = fs.readFileSync(filename, "utf8") + "\nexport { TrackContent };";
    const js = ts.transpileModule(source, { fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
    const mod = { exports: {} as Record<string, any> };
    const core = { authHeaders: () => ({}), apiBaseUrl: () => "http://fixture.invalid", parseApiResponse: async () => ({}), fetchWithSession: async () => ({}), apiRequest: async () => { throw new Error("渲染时不该发请求"); } };
    const stubs: Record<string, unknown> = {
      "./ChaipaiPhotos": { ChaipaiPhotos: () => null },
      "./SignPhotoStrip": { SignPhotoStrip: () => null },
    };
    vm.runInNewContext(js, {
      module: mod, exports: mod.exports, console, URLSearchParams,
      document: { getElementById: () => null, createElement: () => ({ remove() {} }), body: { appendChild() {} } },
      require: (id: string) => stubs[id] ?? (id === "react-dom/client" ? { createRoot: () => ({ render() {}, unmount() {} }) }
        : id.includes("core-api") ? core : id.startsWith(".") ? createRequire(filename)(id) : webRequire(id)),
    }, { filename });
    return webRequire("react-dom/server").renderToStaticMarkup(react.createElement(mod.exports.TrackContent, { data }));
  }
  const trackData = (over: Row) => ({ viewerRole: "staff", trackingNo: "Y-1", displayTrackingNo: "Y-1", currentStatus: "loaded", itemName: "鞋",
    products: [], containers: [], lastmile: null, timeline: [], children: [], ...over });
  await check("F1 按子单号打开真分柜的子单：不写「分装：0个子单」；原单照旧写「分装：N个子单」；老后端（不说是不是子单）照旧", () => {
    assert.doesNotMatch(renderTrack(trackData({ isChild: true })), /分装/);
    assert.match(renderTrack(trackData({ isChild: false, trackingNo: "P", displayTrackingNo: "P" })), /分装：0个子单/);
    assert.match(renderTrack(trackData({})), /分装：0个子单/);
    const api = read("apps/api/src/modules/containers/routes.ts");
    assert.match(api, /isChild: !!shipment\.parentTrackingNo,/);
    assert.doesNotMatch(api.slice(api.indexOf("isChild: !!shipment.parentTrackingNo,") - 600, api.indexOf("isChild: !!shipment.parentTrackingNo,") + 200), /parentTrackingNo: shipment\.parentTrackingNo/, "只说是不是子单，不给原单号（脏子单会露别的客户的号）");
  });

  /* ─────────── G 后台报错文字 ─────────── */
  await check("G1 报错路上换号的小工具：查出错返回空表（照旧写子单号）、不抛；查到就换", async () => {
    const broken = { $queryRaw: async () => { throw new Error("库忙"); } };
    const empty = await displayNosForMessage(broken, "co", [{ trackingNo: "X-1", parentTrackingNo: "X" }]);
    assert.equal(empty.size, 0);
    assert.equal(displayNoOr(empty, "X-1"), "X-1");
    assert.equal(displayNoOr(new Map([["X-1", "X"]]), "X-1"), "X");
  });
  await check("G2 装柜 / 柜子推进 / 撤销 / 改运输方式 / 卸柜 / 尾端建单 / 撤销签收的报错都写显示号", () => {
    const ctn = read("apps/api/src/modules/containers/routes.ts");
    assert.match(ctn, /const ids = invalidShipments\.map\(\(s\) => `\$\{displayNoOr\(shown, s\.trackingNo\)\}\(\$\{s\.currentStatus\}\)`\)\.join\(", "\);/);
    assert.match(ctn, /`\$\{displayNoOr\(shown, sp\.trackingNo\)\}\(\$\{sp\.currentStatus\}\)`/);
    assert.equal((ctn.match(/await crossFlowUndoMessageShown\(/g) ?? []).length, 4, "撤销预览两条、真撤销两条");
    assert.match(ctn, /keep: skipped\.map\(\(k\) => \(\{ \.\.\.k, displayTrackingNo: displayNoOr\(shownKeep, k\.trackingNo\) \}\)\),/);
    assert.match(read("apps/api/src/modules/loading-manifests/routes.ts"), /`\$\{displayNoOr\(shown, sp\.trackingNo\)\}「\$\{SHIPMENT_STATUS_ZH\[sp\.currentStatus\] \?\? sp\.currentStatus\}」`/);
    const unload = read("apps/api/src/modules/shipments/unload-item.ts");
    assert.match(unload, /const who = trackingNo \? `运单 \$\{displayNoOr\(shown, trackingNo\)\} ` : "这票货";/);
    assert.match(unload, /`运单 \$\{parentTrackingNo\} 已经在尾端派送单 \$\{list\}上（派送单开在原单上），不能卸柜`/);
    const ops = read("apps/api/src/modules/admin-ops/routes.ts");
    assert.match(ops, /`运单 \$\{displayNoOr\(shown, ownShipment\.trackingNo\)\} 现在不在泰国仓/);
    assert.match(ops, /`运单 \$\{displayNoOr\(shown, shipment\.trackingNo\)\} 现在的状态是「/);
    assert.match(ops, /message: `已撤销 \$\{result\.deliveryNo\} 里 \$\{displayNoOr\(shownUnsign, result\.trackingNo\)\} 的签收/);
    assert.match(ops, /`运单 \$\{displayNoOr\(shown, ownShipment\.trackingNo\)\} 还是「待入库」/, "待入库那句也换（dsh 第 1 轮建议）");
    assert.match(ops, /已经整票装柜，换到装柜时拆出的那一张上了，请刷新页面后重新勾选列表里的/);
  });
  await check("G2b 运输方式两句（柜子里有对不上的货、货已装柜不能单改运单）写显示号，句子外壳不动（泰语正则认它）；四个调用处都 await 了（Codex / dsh 审查第 1 轮）", async () => {
    const { assertCargoMode, guardLoadedModeEdit } = await import("../apps/api/src/modules/containers/loading-mode");
    // 假事务：只认家底那一句（X 原单 0 件、名下只有 X-1 这一张、同一张订单）
    const tx: any = {
      async $queryRaw(strings: TemplateStringsArray, ...values: any[]) {
        assert.match(strings.join("?"), /AS parent_tracking_no/);
        return (values[1] as string[]).includes("X") ? [{ parent_tracking_no: "X", parent_package_count: 0, parent_order_id: "o1", parent_in_container: false,
          child_tracking_no: "X-1", child_order_id: "o1", child_has_children: false }] : [];
      },
      shipment: { findFirst: async () => ({ trackingNo: "X-1", parentTrackingNo: "X" }) },
    };
    const items = (no: string, parent: string | null) => [{ shipmentId: "s", shipment: { companyId: "co", trackingNo: no, parentTrackingNo: parent, currentStatus: "loaded", transportMode: "sea", order: { transportMode: "sea" } } }] as any;
    await assert.rejects(assertCargoMode(tx, "co", items("X-1", "X"), "land"), /^BusinessError: X：海运运单不能装入陆运柜，请核对柜内运单$|^Error: X：海运运单不能装入陆运柜，请核对柜内运单$/);
    await assert.rejects(assertCargoMode(tx, "co", items("Y-1", "Y"), "land"), (e: any) => e.message === "Y-1：海运运单不能装入陆运柜，请核对柜内运单");
    await assertCargoMode(tx, "co", items("X-1", "X"), "sea");
    await assert.rejects(guardLoadedModeEdit(tx, "co", "o1", "land", [{ transportMode: "sea", order: { transportMode: "sea" } }]),
      (e: any) => e.message === "X 已装柜，不能单独修改运单运输方式。请核对装柜记录，本次修改未保存。");
    const callers = [read("apps/api/src/modules/containers/routes.ts"), read("apps/api/src/modules/loading-manifests/routes.ts")].join("\n");
    assert.equal((callers.match(/await assertCargoMode\(tx, auth\.companyId, /g) ?? []).length, 4);
    assert.doesNotMatch(callers, /[^t] assertCargoMode\(/, "不许有没 await 的");
  });
  await check("G3 改派那句「派送中」三个字还在（前端见到 409 + 这三个字才弹改派确认）；撞号、已删的子单照旧写真号", () => {
    const ops = read("apps/api/src/modules/admin-ops/routes.ts");
    // 锁完运单以后再看一遍的那一道（12-31 第 16 轮）跟锁前用同一句话（原来循环里逐票那句「运单 X 正在 WD 派送中，派送信息已变化，请重新确认改派。」去掉了）
    assert.ok(!ops.includes("派送信息已变化，请重新确认改派。"), "后台不再说那句（页面照旧认：老后台还会说）");
    // 老后台不带原因码：只认后台真的那两句改派原话（Codex 审查第 5、6 轮建议：原来话里有「派送中」就弹；真组件见尾端规矩第 12 条）
    const wsSrc = read("apps/web/src/modules/lastmile/LastmileDispatchWorkspace.tsx");
    assert.match(wsSrc, /message\.startsWith\("下面运单还在别的派送单里派送中："\) \|\| \/正在 \\S\+ 派送中，派送信息已变化，请重新确认改派。\$\/\.test\(message\)/);
    assert.ok(ops.includes("下面运单还在别的派送单里派送中："), "后台那句原话还在");
    // 建单这条路别的 409 也带原因码（两家审查第 4 轮）：扣货名单拦下的是 HOLD，多级分柜等别的、重复的是 CONFLICT；新页面只认 DELIVERING 才弹改派（连库：扣货 D1、R1，5c、5e）。
    // 老后台不带原因码：照旧看「派送中」三个字，但【扣货】开头的不算（唛头里可能正好有这三个字，B28 真组件）
    assert.match(ops, /if \(isBusinessError\(e\) && e\.httpStatus === 409 && e\.data === undefined\) \{\n\s*fail\(res, 409, e\.code, e\.message, \{ reason: e instanceof HoldBlockedError \? "HOLD" : "CONFLICT" \}\);\n\s*return;\n\s*\}\n\s*throw e;/);
    assert.match(ops, /fail\(res, 409, "VALIDATION_ERROR", "选中的运单里有已经在这张派送单里的，请去掉后重试", \{ reason: "CONFLICT" \}\);/);
    assert.match(wsSrc, /const delivering = reason !== undefined\n\s*\? reason === "DELIVERING"\n\s*: error instanceof Error && isDeliveringConflictText\(error\.message\);/);
    // 事务一开头那道「还在别的派送单里派送中」：页面原样放进改派确认框，号也换成显示号
    assert.match(ops, /const numbers = new Map\(shipments\.map\(\(row\) => \[row\.id, displayNoOr\(shown, row\.trackingNo\)\]\)\);/);
    // 确认改派以后又变了（两家审查第 15 轮 Codex 第 2 条）：前面多一句，只有新页面（交了确认的是哪几张）才碰得上，新页面认原因码
    assert.match(ops, /return new LastmileConflictError\(\n\s*\(moveFromDelivering \? "确认改派以后，派送信息又变了（可能有人同时在派这几票），请重新确认。\\n" : ""\) \+\n\s*"下面运单还在别的派送单里派送中：\\n" \+/);
    assert.match(read("apps/api/src/modules/loading-manifests/routes.ts"), /`拆出来的子单号 \$\{childNo\} 已经被另一张运单占用了|拆出来的子单号 \$\{[a-zA-Z.]+\} 已经被另一张运单占用了/);
    assert.match(read("apps/api/src/modules/shipments/lock-shipments.ts"), /已经不存在了（刚刚被别人卸柜或删掉）/);
    assert.doesNotMatch(read("apps/api/src/modules/shipments/lock-shipments.ts"), /displayNo/, "已删的子单查不到家底，照旧写真号");
  });
  await check("G4 成功路上的提示先提交再换号（在事务里查出错会把整个事务作废）：推柜子扣货、撤销签收成功", () => {
    const ops = read("apps/api/src/modules/admin-ops/routes.ts");
    const commitAt = ops.indexOf('if (!result) { fail(res, 404, "NOT_FOUND", "派送单不存在"); return; }');
    assert.ok(commitAt > 0 && ops.indexOf("const shownUnsign = await displayNosForMessage(prisma,", commitAt) > commitAt);
    const helper = read("apps/api/src/modules/shipments/display-tracking-no.ts");
    assert.match(helper, /export async function displayNosForMessage\([\s\S]*?try \{\n\s*return await loadDisplayTrackingNos\(db, companyId, rows\);\n\s*\} catch \{\n\s*return new Map\(\);/);
  });

  /* ─────────── H 运单管理两端 / 接口下发 ─────────── */
  await check("H1 运单管理两端（/staff/shipments、/admin/orders）每张原单带名下子单号（只用来搜）；尾端候选每张子单带显示号", () => {
    const staff = read("apps/api/src/modules/shipments/routes.ts");
    // 员工列表：子单号复用原来统计子单件数那一句查询（Codex 审查第 1 轮），同一张订单才算；尾端候选不带子单号、带显示号和核过的原单号
    assert.match(staff, /select: \{ parentTrackingNo: true, packageCount: true, trackingNo: true, orderId: true \},\n\s*orderBy: \{ trackingNo: "asc" \},/);
    assert.match(staff, /if \(parentOrderId && c\.orderId === parentOrderId\) childNosByParent\.set\(/);
    assert.match(staff, /items: items\.map\(\(item\) => \(item\.parentTrackingNo \? item : \{ \.\.\.item, childTrackingNos: childNosByParent\.get\(item\.trackingNo\) \?\? \[\] \}\)\),/);
    assert.match(staff, /displayTrackingNo: displayNoFrom\(families, item\),/);
    assert.match(staff, /familyParentTrackingNo: family\?\.parentOrderId && family\.parentOrderId === item\.orderId \? item\.parentTrackingNo : null/);
    assert.doesNotMatch(staff, /loadChildTrackingNosByParent/, "员工列表不另查");
    const admin = read("apps/api/src/modules/admin/routes.ts");
    assert.match(admin, /childTrackingNos: childNosByParent\.get\(item\.trackingNo\) \?\? \[\],/);
    // 筛选认它（两端）
    const { EMPTY_SHIPMENT_FILTER, adminOrderFilterRow, matchesShipmentFilter, staffShipmentFilterRow } = loadModule("apps/web/src/modules/shipment/export-filter.ts");
    for (const rowOf of [staffShipmentFilterRow, adminOrderFilterRow]) {
      const row = rowOf({ trackingNo: "X", childTrackingNos: ["X-1"] });
      assert.equal(matchesShipmentFilter(row, { ...EMPTY_SHIPMENT_FILTER, trackingNo: "x-1" }), true);
      assert.equal(matchesShipmentFilter(row, { ...EMPTY_SHIPMENT_FILTER, trackingNo: "X-2" }), false);
    }
  });
  await check("H2 名下子单号：同一公司、跟原单同一张订单的才算（挂错订单的脏子单不带）、按单号排、一页一句", async () => {
    const calls: Row[] = [];
    const db = { shipment: { findMany: async (args: Row) => { calls.push(args); return [
      { trackingNo: "X-1", parentTrackingNo: "X", orderId: "oX" },
      { trackingNo: "X-9", parentTrackingNo: "X", orderId: "oOther" },
      { trackingNo: "Y-1", parentTrackingNo: "Y", orderId: "oY" },
      { trackingNo: "Y-2", parentTrackingNo: "Y", orderId: "oY" },
    ]; } } };
    const out = await loadChildTrackingNosByParent(db, "co", [{ trackingNo: "X", orderId: "oX" }, { trackingNo: "Y", orderId: "oY" }, { trackingNo: "N", orderId: null }]);
    assert.deepEqual(Object.fromEntries(out), { X: ["X-1"], Y: ["Y-1", "Y-2"] });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].where, { companyId: "co", parentTrackingNo: { in: ["X", "Y", "N"] } });
    assert.deepEqual(calls[0].orderBy, { trackingNo: "asc" });
    assert.equal((await loadChildTrackingNosByParent(db, "co", [])).size, 0);
    assert.equal(calls.length, 1, "没有原单就不查");
  });
  await check("H3 装柜接口三处（柜子明细、已装子单图、柜子派送清单）、派送单列表、撤销预览、预装清单确认装柜的核对名单都下发显示号，一批一句查", () => {
    const lm = read("apps/api/src/modules/loading-manifests/routes.ts");
    assert.match(lm, /const families = await loadDisplayFamilies\(tx, auth\.companyId, \[\.\.\.oldest\.values\(\)\]\.map\(\(v\) => v\.parentTrackingNo\)\);/);
    // 装柜记录 / 派送单和家底在同一个只读快照里读（Codex 审查第 3 轮第 8 条）：已装子单图、柜子明细、整柜派送清单、按客户导出签收单；派送单列表、派送单签收单
    assert.equal((lm.match(/await readSnapshot\(async \(tx\) => \{/g) ?? []).length, 4);
    assert.doesNotMatch(lm, /loadDisplay(?:Families|TrackingNos)\(prisma,/, "装柜这边算显示号不再在快照外面读");
    assert.match(lm, /familyParentTrackingNo: v\.parentTrackingNo && family\?\.parentOrderId && family\.parentOrderId === v\.orderId \? v\.parentTrackingNo : null,/);
    assert.match(lm, /displayTrackingNo: item\.shipment \? displayNoFrom\(families, item\.shipment\) : null,/);
    assert.match(lm, /familyParentTrackingNo: item\.shipment \? familyParentOf\(item\.shipment\) : null,/);
    assert.match(lm, /const displayNos = container \? await loadDisplayTrackingNos\(tx, auth\.companyId, container\.items\.map\(\(item\) => item\.shipment\)\) : new Map<string, string>\(\);/);
    const ops = read("apps/api/src/modules/admin-ops/routes.ts");
    assert.match(ops, /displayTrackingNo: item\.shipment \? displayNos\.get\(item\.shipment\.trackingNo\) \?\? item\.shipment\.trackingNo : item\.shipmentId,/);
    assert.equal((ops.match(/await readSnapshot\(async \(tx\) => \{/g) ?? []).length, 2);
    assert.doesNotMatch(ops, /loadDisplayTrackingNos\(\s*prisma,/, "派送单这边算显示号不再在快照外面读");
    assert.match(read("apps/api/src/modules/container-preloads/routes.ts"), /reset: result\.customs\.reset\.map\(\(no\) => displayNoOr\(resetShown, no\)\)/);
    // 柜子派送清单：印显示号，合并、去重、算票数照旧按真号
    const wb = read("apps/web/src/modules/lastmile/exportDispatchWorkbooks.ts");
    assert.match(wb, /if \(writes\("B", index\)\) xml = setTextCell\(xml, `B\$\{row\}`, line\.displayTrackingNo, strings\);/);
    assert.match(wb, /new Set\(lines\.map\(\(line\) => line\.trackingNo\)\)\.size/);
    // 七处快照里只用快照的 tx（Codex 审查第 4 轮建议 12：原来只数 readSnapshot 出现几次，里面改回全局 prisma 照样绿）：
    // 回调里不许出现 prisma；按 db 读的几个小函数都传 tx；那几个小函数自己也只用传进去的 db
    const customs = read("apps/api/src/modules/customs-sheets/routes.ts");
    const blocks = [...snapshotBlocks(lm), ...snapshotBlocks(ops), ...snapshotBlocks(customs)];
    assert.equal(blocks.length, 7, "七处");
    for (const b of blocks) {
      const head = b.slice(0, 80).replace(/\s+/g, " ");
      assert.doesNotMatch(b, /\bprisma\b/, `快照里用了全局 prisma：${head}`);
      assert.match(b, /\btx\b/, head);
      for (const m of b.matchAll(/\b(loadDisplayFamilies|loadDisplayTrackingNos|shownNosOf)\(\s*([A-Za-z_$][\w$]*)/g)) assert.equal(m[2], "tx", `${m[1]} 没传快照的 tx：${head}`);
      for (const m of b.matchAll(/\bloadContainerForExport\(([^()]*)\)/g)) assert.match(m[1], /,\s*tx\s*$/, `loadContainerForExport 没传快照的 tx：${head}`);
    }
    const viaDb = /\bprisma\.|[(,]\s*prisma\s*[,)]/;
    assert.doesNotMatch(fnBody(lm, "loadContainerForExport"), viaDb, "装柜导出那个函数里只用传进去的 db");
    const shownOf = fnBody(customs, "shownNosOf");
    assert.doesNotMatch(shownOf, viaDb, "报关资料那个函数里只用传进去的 db");
    assert.match(shownOf, /loadDisplayTrackingNos\(db,/);
    const fam = read("apps/api/src/modules/shipments/display-tracking-no.ts");
    for (const name of ["loadDisplayFamilies", "loadDisplayTrackingNos"]) assert.doesNotMatch(fnBody(fam, name), viaDb, `${name} 里只用传进去的 db`);
  });

  console.log(`\n共 ${ran} 项，失败 ${failures.length} 项`);
  if (failures.length) {
    console.log("失败：\n  " + failures.join("\n  "));
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
