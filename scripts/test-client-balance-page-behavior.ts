/**
 * 管理员「客户余额」页（/admin/client-balance）的「真跑」行为测试（2026-12-01：财务页「客户余额」卡片点进去看是哪几个客户 + 复审）。
 *
 * 做法照 test-cs-chat-ui-behavior：极简「假 React」把**仓库里的真页面**跑起来，直接调元素上的 onClick / onChange。
 * 页面、client-list-loader、request-gate、submit-keys、流水面板模块（只用到它的金额格式）都是真代码；
 * 只换掉网址（next/navigation）、接口（services/business-api，改成手动放行的假请求）、实时刷新、窄屏测量。
 *
 * 从整页默认导出开始画（复审第 3 轮 dsh / Codex 建议）：默认导出 → Suspense → 里面的组件，沿着「只有一个孩子」的那条链往下画；
 * 链上的组件（含默认导出自己）按「身份」（上面 Suspense 的 key、组件函数本身、自己的 key）认，身份变了就像真 React 一样卸载重建
 * （hooks 全扔掉）—— 谁再在**这个页面文件里**把「按网址整页重建」加回去（加在 Suspense 上或里面那个组件上），P3～P7 都会红。
 * 页面外面的包装层（app/layout、WorkbenchFrame）这里画不到；流水面板只看它拿到的 props，不跑它自己。
 *
 * 钉住的（每条把修复改回去就红）：
 *   P1 网址带 ?onlyNonZero=1（财务页卡片点进来）→ 一进来就勾上、按「只看有余额的」拉；不带（左边菜单）→ 不勾，照 11-27 的默认
 *   P2 网址变了（同一页只换参数 Next 不重建）：勾跟网址、搜索词清空、选中的客户清掉、按新条件重拉（复审第 1 轮 Codex 必须修 2）
 *   P3 加金额提交到一半网址变了：弹窗、「提交中」、选中的客户都还在；回话来了照常提示、关弹窗、流水重拉；再换网址提示还在
 *      （复审第 2 轮 Codex / dsh 必须修：第 1 轮改成按网址整页重建，这些全没了，再交一次就是第二笔）
 *   P4 「不知道办成没有」以后网址变了、原样再交：用的还是原来那个提交编号（后端认得出是同一笔，不会加两遍）
 *   P5 弹窗开着时网址变了、然后没交就取消：选中的客户跟着清掉，不用再换一次网址（复审第 3 轮 Codex 必须修）；
 *      交过的（办成 / 不知道办成没有）关了弹窗还留着，正要看它的流水
 *   P6 / P7 减金额、冲掉提交到一半网址变了：跟加金额一样，弹窗和「提交中」都在、只发一次、回话来了照常提示
 *   P8 冲掉弹窗没写原因就点「确认冲掉」：一个请求都没发、不算交过 —— 换过网址再取消照样清（复审第 4 轮必须修）
 *   P9 弹窗开着时网址变两次再取消：清；清完再开一个弹窗、网址不变就取消：不清（「关了再清」那笔只用一次）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

// ---------- 极简假 React（照 test-cs-chat-ui-behavior） ----------
let hooks: any[] = [];
let idx = 0;
let dirty = false;
let tree: any = null;
let Comp: ((p: any) => any) | null = null;
let compProps: any = {};
let pendingEffects: Array<() => void> = [];
let pendingLayout: Array<() => void> = [];
function depsChanged(a: unknown[] | undefined, b: unknown[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return true;
  return a.some((x, i) => !Object.is(x, b[i]));
}
function effectHook(fn: any, deps: unknown[] | undefined, queue: Array<() => void>) {
  const i = idx++;
  const store = hooks; // 记住是哪一层组件的 hooks（链上不止一个组件）
  const h = store[i];
  if (!h || depsChanged(h.deps, deps)) {
    const prevCleanup = h?.cleanup;
    store[i] = { deps, cleanup: undefined };
    queue.push(() => {
      if (typeof prevCleanup === "function") prevCleanup();
      store[i].cleanup = fn();
    });
  }
}
const FakeReact = {
  useState(init: any) {
    const i = idx++;
    if (!(i in hooks)) hooks[i] = { v: typeof init === "function" ? init() : init };
    const h = hooks[i];
    const set = (nv: any) => {
      const val = typeof nv === "function" ? nv(h.v) : nv;
      if (!Object.is(val, h.v)) { h.v = val; dirty = true; }
    };
    return [h.v, set];
  },
  useRef(init: any) {
    const i = idx++;
    if (!(i in hooks)) hooks[i] = { current: init };
    return hooks[i];
  },
  useCallback(fn: any, deps: unknown[]) {
    const i = idx++;
    if (!hooks[i] || depsChanged(hooks[i].deps, deps)) hooks[i] = { fn, deps };
    return hooks[i].fn;
  },
  useMemo(fn: any, deps: unknown[]) {
    const i = idx++;
    if (!hooks[i] || depsChanged(hooks[i].deps, deps)) hooks[i] = { v: fn(), deps };
    return hooks[i].v;
  },
  useEffect(fn: any, deps?: unknown[]) { effectHook(fn, deps, pendingEffects); },
  useLayoutEffect(fn: any, deps?: unknown[]) { effectHook(fn, deps, pendingLayout); },
  Suspense: "Suspense",
};
const jsxRuntime = {
  jsx: (type: any, props: any, key?: any) => ({ type, props, key }),
  jsxs: (type: any, props: any, key?: any) => ({ type, props, key }),
  Fragment: "Fragment",
};
type Level = { type: Function; key: unknown; prefix: string; hooks: any[] };
let levels: Level[] = [];
function unmountFrom(depth: number) {
  for (let d = levels.length - 1; d >= depth; d--) for (const h of levels[d].hooks) if (h && typeof h.cleanup === "function") h.cleanup();
  levels = levels.slice(0, depth);
}
function renderOnce() {
  dirty = false;
  let node: any = { type: Comp, props: compProps, key: null }; // 默认导出自己也算一层（它以后要是用了 hook 也有自己的格子）
  let depth = 0;
  let prefix = "";
  // 沿着「只有一个孩子」的那条链往下画：Suspense 透明，函数组件按身份（上面 Suspense 的 key、组件函数本身、自己的 key）认，
  // 身份变了就卸载重建（跟真 React 一样）
  for (;;) {
    if (node && node.type === "Suspense") { prefix += `Suspense(${String(node.key ?? "")})>`; node = node.props.children; continue; }
    if (!node || typeof node.type !== "function") break;
    const lv = levels[depth];
    if (lv && (lv.type !== node.type || lv.key !== (node.key ?? null) || lv.prefix !== prefix)) unmountFrom(depth);
    if (!levels[depth]) levels[depth] = { type: node.type, key: node.key ?? null, prefix, hooks: [] };
    hooks = levels[depth].hooks;
    idx = 0;
    node = node.type(node.props ?? {});
    depth++;
    prefix = "";
  }
  if (levels.length > depth) unmountFrom(depth);
  tree = node;
  const lay = pendingLayout; pendingLayout = [];
  lay.forEach((f) => f());
  const eff = pendingEffects; pendingEffects = [];
  eff.forEach((f) => f());
}
function flush() {
  let n = 0;
  while (dirty) { renderOnce(); if (++n > 50) throw new Error("render loop"); }
}
/** 外部条件变了（网址）要求重画一次 —— 同一页只换参数时 Next 也是这样：从根重画，组件身份没变就不重建 */
function rerender() { dirty = true; flush(); }
function mount(c: (p: any) => any, p: any) {
  levels = []; hooks = []; pendingLayout = []; pendingEffects = []; Comp = c; compProps = p;
  renderOnce();
  flush();
}
function unmount() {
  unmountFrom(0);
  hooks = [];
}
function findAll(pred: (n: any) => boolean, root?: any): any[] {
  const out: any[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.type !== undefined && pred(node)) out.push(node);
    walk(node.props?.children);
  };
  walk(root === undefined ? tree : root);
  return out;
}
function textOf(node: any): string {
  if (node == null || node === false || node === true) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.props?.children);
}
async function settle() { for (let i = 0; i < 20; i++) await Promise.resolve(); flush(); }

// ---------- 假网址、假接口 ----------
let search = "";
type Call = { fn: string; args: any[]; resolve: (v: any) => void; reject: (e: any) => void; done?: boolean };
const calls: Call[] = [];
const pending = (fn: string) => (...args: any[]) => new Promise((resolve, reject) => { calls.push({ fn, args, resolve, reject }); });
const fakeBusinessApi = {
  __esModule: true,
  fetchStaffWalletClients: pending("list"),
  adminWalletTopup: pending("topup"),
  adminWalletDeduct: pending("deduct"),
  adminWalletReverse: pending("reverse"),
  fetchStaffWalletLedger: pending("ledger"),
  fetchAdminAdjustmentProof: pending("proof"),
};

// ---------- 模块加载（真代码） ----------
const SRC = path.join(process.cwd(), "apps/web/src");
const OVERRIDES: Record<string, any> = {
  "next/navigation": { useSearchParams: () => new URLSearchParams(search) },
  [path.join(SRC, "services/business-api.ts")]: fakeBusinessApi,
  [path.join(SRC, "modules/realtime/useRealtime.ts")]: { useLiveRefresh: () => {} },
  [path.join(SRC, "modules/wallet/useNarrowBox.ts")]: { useNarrowBox: () => ({ ref: { current: null }, narrow: false }) },
};
const modCache = new Map<string, any>();
function loadModule(abs: string): any {
  if (modCache.has(abs)) return modCache.get(abs).exports;
  const out = ts.transpileModule(fs.readFileSync(abs, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: abs,
  }).outputText;
  const mod = { exports: {} as any };
  modCache.set(abs, mod);
  const req = (spec: string) => {
    if (spec in OVERRIDES) return OVERRIDES[spec];
    if (spec === "react") return FakeReact;
    if (spec === "react/jsx-runtime") return jsxRuntime;
    if (spec.startsWith(".")) {
      const base = path.resolve(path.dirname(abs), spec);
      for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
        const p = base + ext;
        if (fs.existsSync(p) && fs.statSync(p).isFile()) return p in OVERRIDES ? OVERRIDES[p] : loadModule(p);
      }
      throw new Error(`cannot resolve ${spec} from ${abs}`);
    }
    throw new Error(`unmocked external ${spec} from ${abs}`);
  };
  new Function("exports", "require", "module", out)(mod.exports, req, mod);
  return mod.exports;
}

const pageMod = loadModule(path.join(SRC, "app/admin/client-balance/page.tsx"));
const { SubmitOutcomeUnknownError } = loadModule(path.join(SRC, "modules/wallet/submit-keys.ts"));
const LedgerPanel = loadModule(path.join(SRC, "modules/wallet/ClientLedgerPanel.tsx")).default;
// 从整页默认导出开始画（外面那层 Suspense 是 Next 16 用 useSearchParams 的规矩）
const Page = pageMod.default;

// ---------- 小工具 ----------
const CLIENTS = [
  { clientId: "ZZB", status: "active", balance: -120.5, updatedAt: "2026-12-01T01:00:00.000Z" },
  { clientId: "ZZA", status: "active", balance: 500, updatedAt: "2026-12-01T01:00:00.000Z" },
  { clientId: "ZZC", status: "active", balance: 0, updatedAt: null },
];
const listBody = (onlyNonZero: boolean) => {
  const shown = onlyNonZero ? CLIENTS.filter((c) => c.balance !== 0) : CLIENTS;
  return { clients: shown, total: shown.length, matched: CLIENTS.length, positiveCount: 1, negativeCount: 1 };
};
const open = (fn: string) => calls.filter((c) => c.fn === fn && !c.done);
async function answerLists() {
  for (const c of open("list")) { c.done = true; c.resolve(listBody(c.args[1] === true)); }
  await settle();
}
const checkbox = () => findAll((n) => n.type === "input" && n.props.type === "checkbox")[0];
const searchBox = () => findAll((n) => n.type === "input" && n.props["aria-label"] === "按唛头搜客户")[0];
const button = (text: string) => {
  const b = findAll((n) => n.type === "button" && textOf(n) === text)[0];
  assert.ok(b, `页面上没有「${text}」按钮`);
  return b;
};
const rowButton = (clientId: string) => findAll((n) => n.type === "button", findAll((n) => n.type === "tr" && n.key === clientId)[0])[0];
const dialogs = () => findAll((n) => n.props?.role === "dialog");
const panelFor = () => findAll((n) => n.type === LedgerPanel).map((n) => n.props.clientId);
const panelReloadKey = () => findAll((n) => n.type === LedgerPanel)[0]?.props.reloadKey;
const toastText = () => findAll((n) => n.props?.role === "status").map(textOf).join(" | ");
/** 选中客户 → 打开「给客户加金额」→ 填金额 → 下一步：核对 → 确认加金额（停在等回话） */
async function startTopup(clientId: string, amount: string) {
  rowButton(clientId).props.onClick();
  flush();
  button("给客户加金额").props.onClick();
  flush();
  findAll((n) => n.type === "input" && n.props.inputMode === "decimal")[0].props.onChange({ target: { value: amount } });
  flush();
  button("下一步：核对").props.onClick();
  flush();
  await button("确认加金额").props.onClick();
}

let passed = 0, failed = 0;
async function check(name: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e: any) { failed++; console.log(`❌ ${name}\n   ${(e?.stack ?? String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
  finally { unmount(); calls.length = 0; }
}

async function main(): Promise<void> {
  assert.equal(typeof Page, "function", "页面没有默认导出");

  await check("P1 网址带 ?onlyNonZero=1（财务页卡片点进来）一进来就勾上、按「只看有余额的」拉；不带（左边菜单）不勾", async () => {
    search = "?onlyNonZero=1";
    mount(Page, {});
    assert.deepEqual(open("list").map((c) => c.args), [["", true]], "一进来就按「只看有余额的」拉");
    assert.equal(checkbox().props.checked, true);
    await answerLists();
    assert.deepEqual(findAll((n) => n.type === "tr" && n.key).map((n) => n.key), ["ZZB", "ZZA"]);
    unmount(); calls.length = 0;
    search = "";
    mount(Page, {});
    assert.deepEqual(open("list").map((c) => c.args), [["", false]], "从菜单进来不勾");
    assert.equal(checkbox().props.checked, false);
  });

  await check("P2 网址变了（点菜单 / 后退，同一页不重建）：勾跟网址、搜索词清空、选中的客户清掉、按新条件重拉", async () => {
    search = "?onlyNonZero=1";
    mount(Page, {});
    await answerLists();
    searchBox().props.onChange({ target: { value: "ZZ" } });
    flush();
    button("搜索").props.onClick();
    assert.deepEqual(open("list").map((c) => c.args), [["ZZ", true]]);
    await answerLists();
    rowButton("ZZA").props.onClick();
    flush();
    assert.deepEqual(panelFor(), ["ZZA"], "选中了 ZZA，下面出它的流水");
    search = ""; // 点左边菜单「客户余额」
    rerender();
    assert.equal(checkbox().props.checked, false, "勾跟着网址去掉");
    assert.equal(searchBox().props.value, "", "搜索词清空");
    assert.deepEqual(panelFor(), [], "选中的客户清掉");
    assert.deepEqual(open("list").map((c) => c.args), [["", false]], "按新条件重拉（不带之前搜的唛头）");
    await answerLists();
    search = "?onlyNonZero=1"; // 浏览器后退
    rerender();
    assert.equal(checkbox().props.checked, true);
    assert.deepEqual(open("list").map((c) => c.args), [["", true]]);
    await answerLists();
    // 勾本来就跟新网址一样（带参数时手动去了勾、再点菜单）：勾不变，但搜索词清了，照样得按新条件重拉
    searchBox().props.onChange({ target: { value: "ZZ" } });
    flush();
    checkbox().props.onChange({ target: { checked: false } });
    flush();
    assert.deepEqual(open("list").map((c) => c.args), [["ZZ", false]], "手动去勾：按输入框里的唛头重拉");
    await answerLists();
    search = ""; // 点左边菜单「客户余额」：勾还是不勾，搜索词清空
    rerender();
    assert.equal(searchBox().props.value, "");
    assert.deepEqual(open("list").map((c) => c.args), [["", false]], "勾没变也要重拉（不然列表还是按 ZZ 搜出来的）");
  });

  await check("P3 加金额提交到一半网址变了：弹窗、「提交中」、选中的客户都还在；回话来了照常提示、关弹窗；再换网址提示还在", async () => {
    search = "";
    mount(Page, {});
    await answerLists();
    await startTopup("ZZA", "100");
    assert.equal(open("topup").length, 1, "加金额的请求发出去了、还没回话");
    flush();
    assert.ok(findAll((n) => n.type === "button" && textOf(n) === "提交中…").length === 1, "按钮是「提交中…」");
    search = "?onlyNonZero=1"; // 提交到一半按了浏览器后退
    rerender();
    assert.equal(dialogs().length, 1, "弹窗还在（原来整页重建，弹窗没了）");
    assert.ok(findAll((n) => n.type === "button" && textOf(n) === "提交中…").length === 1, "「提交中…」还在，挡着再点");
    assert.deepEqual(panelFor(), ["ZZA"], "弹窗开着时选中的客户不清（正在办的就是它）");
    assert.equal(checkbox().props.checked, true, "列表那一块照样跟着网址");
    await answerLists(); // 换网址那次的重拉先答掉，下面才看得出「办完」自己有没有重拉（复审第 4 轮 Codex 建议 1）
    const listCallsBefore = calls.filter((c) => c.fn === "list").length;
    const keyBefore = panelReloadKey();
    const t = open("topup")[0];
    t.done = true;
    t.resolve({ adjustment: { id: "adj1", kind: "topup", clientId: "ZZA", amount: 100, remark: "", hasProof: false, createdAt: "2026-12-01T01:00:00.000Z" }, balanceAfter: 600, duplicate: false });
    await settle();
    assert.equal(dialogs().length, 0, "办完关弹窗");
    assert.match(toastText(), /已给 ZZA 加 ¥100\.00，现在余额 ¥600\.00/, "办完的提示看得到");
    assert.equal(panelReloadKey(), keyBefore + 1, "办完下面的流水重拉一次（看得到刚加的那一笔）");
    assert.equal(calls.filter((c) => c.fn === "list").length, listCallsBefore + 1, "办完列表正好重拉一次（余额变了）");
    assert.deepEqual(open("list").map((c) => c.args), [["", true]], "按现在的条件重拉");
    await answerLists();
    search = ""; // 刚办完就点了左边菜单「客户余额」
    rerender();
    assert.match(toastText(), /已给 ZZA 加 ¥100\.00/, "换了网址，办完的提示还在（原来整页重建就没了，容易以为没办成再交一次）");
    assert.deepEqual(panelFor(), [], "弹窗关了，换网址就清掉选中的客户");
    assert.equal(open("topup").length, 0, "只发了一次加金额");
    assert.equal(calls.filter((c) => c.fn === "topup").length, 1, "只发了一次加金额");
  });

  await check("P4 「不知道办成没有」以后网址变了、原样再交：还是原来那个提交编号（后端认得出是同一笔，不会加两遍）", async () => {
    search = "";
    mount(Page, {});
    await answerLists();
    await startTopup("ZZA", "50");
    const first = open("topup")[0];
    const firstKey = first.args[0].submitKey;
    first.done = true;
    first.reject(new SubmitOutcomeUnknownError("20 秒没回话"));
    await settle();
    assert.equal(dialogs().length, 1, "不知道办成没有：弹窗留着让人看提示");
    await answerLists();
    search = "?onlyNonZero=1";
    rerender();
    assert.equal(dialogs().length, 1, "换了网址弹窗还在");
    await button("确认加金额").props.onClick();
    const again = open("topup");
    assert.equal(again.length, 1, "原样再点了一次");
    assert.equal(again[0].args[0].submitKey, firstKey, "还是原来那个提交编号（换成新编号就是第二笔）");
    assert.equal(again[0].args[0].amount, "50");
  });

  await check("P5 弹窗开着时网址变了、没交就取消：选中的客户跟着清掉（不用再换一次网址）；交过的关了弹窗还留着", async () => {
    search = "";
    mount(Page, {});
    await answerLists();
    rowButton("ZZC").props.onClick(); // 余额 0 的客户
    flush();
    button("给客户加金额").props.onClick();
    flush();
    search = "?onlyNonZero=1"; // 弹窗开着时浏览器前进到卡片那一页
    rerender();
    await answerLists();
    assert.equal(dialogs().length, 1, "弹窗还在");
    assert.deepEqual(panelFor(), ["ZZC"], "弹窗开着时先不清");
    assert.ok(!findAll((n) => n.type === "tr" && n.key).some((n) => n.key === "ZZC"), "列表里已经没有 ZZC（只看有余额的）");
    button("取消").props.onClick();
    flush();
    assert.equal(dialogs().length, 0);
    assert.deepEqual(panelFor(), [], "没交就取消：选中的客户跟着清掉，下面不再挂着一个名单里没有的客户");
    // 交过的：不知道办成没有 → 关掉弹窗还留着（提示写着「关掉这个框就能看到流水」）
    rowButton("ZZA").props.onClick();
    flush();
    await startTopup("ZZA", "20");
    search = "";
    rerender();
    const t = open("topup")[0];
    t.done = true;
    t.reject(new SubmitOutcomeUnknownError("20 秒没回话"));
    await settle();
    assert.match(textOf(dialogs()[0]), /关掉这个框就能看到流水/);
    button("返回修改").props.onClick();
    flush();
    button("取消").props.onClick();
    flush();
    assert.equal(dialogs().length, 0);
    assert.deepEqual(panelFor(), ["ZZA"], "交过的（不知道办成没有）关了弹窗还留着，好看它的流水");
  });

  await check("P6 减金额提交到一半网址变了：弹窗和「提交中」都在、只发一次；回话来了照常提示；交过的关了还留着", async () => {
    search = "?onlyNonZero=1";
    mount(Page, {});
    await answerLists();
    rowButton("ZZA").props.onClick();
    flush();
    button("减金额").props.onClick();
    flush();
    findAll((n) => n.type === "input" && n.props.inputMode === "decimal")[0].props.onChange({ target: { value: "30" } });
    findAll((n) => n.type === "textarea")[0].props.onChange({ target: { value: "退给客户" } });
    flush();
    button("下一步：核对").props.onClick();
    flush();
    await button("确认减金额").props.onClick();
    flush();
    assert.equal(open("deduct").length, 1);
    search = "";
    rerender();
    assert.equal(dialogs().length, 1, "弹窗还在");
    assert.ok(findAll((n) => n.type === "button" && textOf(n) === "提交中…").length === 1, "「提交中…」还在");
    const d = open("deduct")[0];
    d.done = true;
    d.resolve({ adjustment: { id: "adj2", kind: "deduct", clientId: "ZZA", amount: 30, remark: "退给客户", hasProof: false, createdAt: "2026-12-01T01:00:00.000Z" }, balanceAfter: 470, duplicate: false });
    await settle();
    assert.equal(dialogs().length, 0);
    assert.match(toastText(), /已从 ZZA 的余额减 ¥30\.00，现在余额 ¥470\.00/);
    assert.deepEqual(panelFor(), ["ZZA"], "交过的（办成了）关了弹窗还留着");
    assert.equal(calls.filter((c) => c.fn === "deduct").length, 1, "只发了一次减金额");
  });

  await check("P7 冲掉提交到一半网址变了：弹窗和「提交中」都在、只发一次；回话来了照常提示", async () => {
    search = "";
    mount(Page, {});
    await answerLists();
    rowButton("ZZA").props.onClick();
    flush();
    const row = { id: "L1", type: "admin_topup", typeLabel: "管理员充值", amount: 100, balanceAfter: 600, source: "后台调整", refNo: "", remark: "", createdAt: "2026-12-01T01:00:00.000Z", adjustment: { id: "adj9", kind: "topup", canReverse: true, hasProof: false, reversed: null } };
    findAll((n) => n.type === LedgerPanel)[0].props.onReverse(row);
    flush();
    findAll((n) => n.type === "textarea")[0].props.onChange({ target: { value: "加错了" } });
    flush();
    await button("确认冲掉").props.onClick();
    flush();
    assert.equal(open("reverse").length, 1);
    assert.equal(open("reverse")[0].args[0].adjustmentId, "adj9");
    search = "?onlyNonZero=1";
    rerender();
    assert.equal(dialogs().length, 1, "弹窗还在");
    assert.ok(findAll((n) => n.type === "button" && textOf(n) === "提交中…").length === 1, "「提交中…」还在");
    const r = open("reverse")[0];
    r.done = true;
    r.resolve({ adjustmentId: "adj9", clientId: "ZZA", amount: 100, reason: "加错了", reversedAt: "2026-12-01T02:00:00.000Z", balanceAfter: 400, duplicate: false });
    await settle();
    assert.equal(dialogs().length, 0);
    assert.match(toastText(), /已冲掉那一笔 ¥100\.00，现在余额 ¥400\.00/);
    assert.equal(calls.filter((c) => c.fn === "reverse").length, 1, "只发了一次冲掉");
  });

  await check("P8 冲掉弹窗没写原因就点「确认冲掉」：一个请求都没发、不算交过 —— 换过网址再取消照样清", async () => {
    search = "";
    mount(Page, {});
    await answerLists();
    rowButton("ZZC").props.onClick();
    flush();
    const row = { id: "L2", type: "admin_topup", typeLabel: "管理员充值", amount: 10, balanceAfter: 0, source: "后台调整", refNo: "", remark: "", createdAt: "2026-12-01T01:00:00.000Z", adjustment: { id: "adj7", kind: "topup", canReverse: true, hasProof: false, reversed: null } };
    findAll((n) => n.type === LedgerPanel)[0].props.onReverse(row);
    flush();
    search = "?onlyNonZero=1"; // 弹窗开着时前进到卡片那一页，ZZC 被筛掉
    rerender();
    await answerLists();
    await button("确认冲掉").props.onClick(); // 原因空着
    flush();
    assert.equal(calls.filter((c) => c.fn === "reverse").length, 0, "没写原因：一个冲掉请求都没发");
    assert.match(textOf(dialogs()[0]), /请写冲掉的原因/);
    assert.equal(findAll((n) => n.type === "button" && textOf(n) === "提交中…").length, 0, "停在「确认冲掉」，没进提交中（这条看的是点完以后的样子；中间闪不闪这里测不到，React 本来就一次画完）");
    button("取消").props.onClick();
    flush();
    assert.equal(dialogs().length, 0);
    assert.deepEqual(panelFor(), [], "没真交过：取消后选中的客户照样清掉");
  });

  await check("P9 弹窗开着时网址变两次再取消：清；清完再开一个弹窗、网址不变就取消：不清（「关了再清」那笔只用一次）", async () => {
    search = "";
    mount(Page, {});
    await answerLists();
    rowButton("ZZA").props.onClick();
    flush();
    button("给客户加金额").props.onClick();
    flush();
    search = "?onlyNonZero=1";
    rerender();
    search = "";
    rerender();
    await answerLists();
    assert.deepEqual(panelFor(), ["ZZA"], "弹窗开着时先不清");
    button("取消").props.onClick();
    flush();
    assert.deepEqual(panelFor(), [], "网址变过：取消就清");
    rowButton("ZZB").props.onClick();
    flush();
    button("给客户加金额").props.onClick();
    flush();
    button("取消").props.onClick();
    flush();
    assert.deepEqual(panelFor(), ["ZZB"], "这次网址没变：取消不清（上一笔「关了再清」已经用掉了）");
  });

  console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
