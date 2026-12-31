/**
 * 2026-12-25「搜运单时先显示查询中」（老板：「搜索运单的时候应该显示查询中，而不是直接显示没搜到这个单号，然后又突然查到了，
 * 会很懵，如果再久一点可能会认为这个单号搜不出来」→「都要，你优化就行了」「只是显示查询中而已，最好加个交互动画」）。
 *
 *   Q1 「查询中」组件真跑：默认写「查询中」、是播报区；卡片 / 一行两种；能居中；放进一行字里不再套一层播报区
 *   Q2 样式：晚 0.2 秒才显出来（回得快不闪）、放大镜绕小圈 + 三个点跳；系统「减少动态效果」时都不动
 *   Q3 客服对话「选运单」真跑：打了新词、新结果没回来只显示「查询中」，不摆上一个词的单子、不说「没搜到」；
 *      回来是空的才说「没搜到」；没取到说没取到；晚到的旧结果不顶上来
 *   Q4 尾端派送真跑：可派送运单还在拉、手上又搜不到写「查询中」，拉完真没有才写「没有匹配」；派送任务刷新中搜不到也是「查询中」
 *   Q5 尾端派送真跑：粘贴单号时列表还在拉 → 不说「没找到」，拉完自动匹配并勾选；拉失败说没加载出来；拉完了照旧列出没找到的号
 *   Q6 代理端运单真跑 LoadState：传了「查询中」放带动画的那个；别的页面不传，照旧一行「加载中…」
 *   Q7 员工端 / 管理员端运单列表：没拉到过放「查询中」，第一次就没拉下来写「没加载出来」，都排在「暂无运单数据」前面；条数写「—」不写「共 0 条」
 *   Q8 客户端运单查询：没查到过、查询中且手上是空的都是「查询中」；手上有旧结果时条数后面跟「查询中」；底下那张重复的「无匹配订单」去掉了
 *   Q9 装柜「选运单」、预装清单（列表 + 找能放的运单）：没拉到 / 还在查放「查询中」；泰语词条两边都有
 *
 * Codex 审查第 1 轮（2026-12-25）补的：
 *   Q4b 尾端派送手上那份不全（超过上限没拿全 / 刷新没成功）：搜不到只说「已拿到的里没有」，粘贴对不上说「没能确认」，不说「没找到」
 *   Q8b 客户端查询没成功：一次都没查到过 / 上一次是空的写「查询没成功」，不一直「查询中」、不挂「无匹配订单」；表里还是上一次的结果要说
 *   Q9b 装柜「选运单」用「成功才作废」的门闩：先发的成功、后发的失败，不会一直「查询中」
 *   Q10 预装清单真跑：放完 / 移出后的悄悄重查不抢员工自己点的查询（等它回来再照它的条件查）；员工点的查询失败了不拿上一次的结果冒充
 *   Q11 尾端派送三处拉取（员工 / 管理员 / 整柜）：按在途个数算「在拉」、先回来的失败了还有别的在路上就不报、用上了就清报错；整柜派送单也传「在拉」、推送重拉是悄悄的
 *   Q12 到货通知：搜索框里的字一变就算「新的还没回来」（停手 0.3 秒那一会儿也是），真跑在 test-arrival-notice-warehouse 的 W16
 *
 * Codex 审查第 2 轮（2026-12-25）补的：
 *   Q8c 客户端查询失败只写列表那块的「查询没成功」，不再往页面底下共用的提示里写（轮询恢复以后那句红字没人清）
 *   Q11b 员工 / 管理员派送单走 apiRequest（30 秒超时，不会一次挂住就永远「在拉」）；整柜推送来的悄悄重拉失败照样报错
 *   Q13 三处拉取函数 + 装柜「可选运单」原文截出来真跑（能控制先后的假请求）：先回来的失败、后一个成功 / 也失败；悄悄的成功清报错；没拿全
 *   到货通知：报错只在它那个条件下显示、同一个条件同时两趟先回来的失败不闪 —— 真跑在 test-arrival-notice-warehouse 的 W17 / W18
 *
 * Codex 审查第 3 轮（2026-12-25）补的：
 *   Q4c / Q5c 悄悄重拉没成功、手上可能是旧的（shipmentsStale）：搜不到 / 粘贴对不上不说「没有」，说「可能不是最新的」
 *   Q13b 在途按门闩号记：新的一趟先用上了，比它早发、还在路上的不再撑着「在拉」；悄悄重拉失败只记「可能是旧的」，用上了一份就清
 *   Q14 apiRequest 真跑（假计时器 + 假请求）：429 等 2 秒、4 秒再试；一直 429 最后报错；挂住 30 秒超时报「请求超时」
 *   到货通知：切走再切回 / 最后一页删空往前退 —— 真跑在 test-arrival-notice-warehouse 的 W19 / W20
 *
 * Codex 审查第 4 轮（2026-12-25）补的：在途记账收到 modules/shared/load-tracker.ts（六个拉取函数共用）
 *   Q4d / Q5d 手上是空的、又「可能是旧的」：照样不说没有
 *   Q5e 粘贴以后列表变了：变旧了升级成「没能确认」；新拉回来一份就再核先前没找到的号（新冒出来的勾上，员工取消勾的不勾回去）
 *   Q13c 推送来的悄悄重拉也记在途：员工点的先失败、悄悄的还在路上不报不弹，悄悄的也失败了再说；
 *        新的悄悄重拉失败了、更早的员工请求后成功：不清「可能是旧的」
 *   Q15 load-tracker 本身的规矩
 *
 * Codex 审查第 5 轮（2026-12-25）补的：
 *   Q13d 员工点的失败压着、悄悄那趟还在路上：「在拉」不收（原来先收了，粘贴的号拿旧列表比、先说没找到，随后又突然勾上）；
 *        整柜：更晚发的那次先失败、更早发的后成功，那句报错不被吞
 *   Q5f 粘贴以后改了框里的号 / 点了「清空已选」：上一轮没找到的号不再被后台刷新自动勾上
 *   Q5g 说了「没加载出来」以后列表好了：按框里现在的号自动再比，红字不再挂着
 *
 * dsh 审查第 1 轮（2026-12-25）补的：
 *   Q4c / Q5c「可能不是最新的」旁边直接放「重新加载」（原来叫人点右上角「刷新数据」，管理员端没有那个按钮）
 *   Q5h 等着拉完自动匹配时点「清空已选」：取消等待，拉完不再把号勾回去
 *   Q7b 员工端第一次没加载出来：原因直接写进卡片（原来写「上面写了原因」，原因在页面最下面）
 *   Q16 整柜柜子列表：查的时候「查询中」，没拉下来写原因，有条件没查到说「没有匹配的整柜」
 *
 * dsh 审查第 2 轮（2026-12-25）补的：
 *   Q4e「重新加载」点了又失败（可能是旧的 → 报错）按钮还在；一张都没拉到又报错时也有；拉的时候灰着写「加载中…」
 *   Q5i 粘贴那句的「重新加载可派送运单」真能点；一票没勾、在等着自动匹配时「清空已选」也能点来取消；清空粘贴框也不再等
 *   Q16b 整柜：手上有旧结果、这次没查成，条数旁边说「下面还是上一次的结果」+「重新查询」；一打开就是查询中（不先冒一帧「还没有整柜」）
 *   空原因不卡「查询中」、原因末尾带句号不叠成「。。」（员工端卡片、客户端卡片、整柜卡片）
 *
 * dsh 审查第 3 轮（2026-12-25）补的：
 *   Q13e 员工点重拉时原来的报错先不清（重拉期间手上还是不全 / 旧的），拉成功才清；报错原因是空的也有一句
 *   Q4f 列表搜得到、又报错 / 可能是旧的：底下有提示和重拉，重拉期间灰着写「加载中…」；粘贴那块已经带着一个时下面不再重复出
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const read = (rel: string) => fs.readFileSync(path.resolve(rel), "utf8");
let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e: any) { failed++; console.log(`❌ ${name}\n   ${e?.stack ?? e}`); }
}
/** 截一段源码：从 start 到它后面第一次出现的 end */
function slice(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  assert.ok(i >= 0, `源码里找不到：${start}`);
  const j = src.indexOf(end, i + start.length);
  assert.ok(j > i, `找不到 ${start} 那一段的结尾`);
  return src.slice(i, j);
}
/** a 在 b 前面（同一段源码里） */
function before(src: string, a: string, b: string, why: string): void {
  const i = src.indexOf(a), j = src.indexOf(b);
  assert.ok(i >= 0, `找不到：${a}`);
  assert.ok(j >= 0, `找不到：${b}`);
  assert.ok(i < j, why);
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

// ---------- 一个最小的 hooks 实现：真跑页面组件（渲染完跑 effect，依赖变了才重跑；setState 值没变不重画） ----------
type Rec = { value?: any; deps?: any[]; cleanup?: any };
function createRuntime() {
  let hooks: Rec[] = []; let cursor = 0; let effects: Array<() => void> = []; let dirty = false; let scratch = false;
  const same = (a?: any[], b?: any[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const react: any = {
    useState(init: any) {
      if (scratch) return [typeof init === "function" ? init() : init, () => {}];
      const i = cursor++; if (!(i in hooks)) hooks[i] = { value: typeof init === "function" ? init() : init };
      const rec = hooks[i];
      return [rec.value, (v: any) => { const next = typeof v === "function" ? v(rec.value) : v; if (Object.is(next, rec.value)) return; rec.value = next; dirty = true; }];
    },
    useRef(v: any) { if (scratch) return { current: v }; const i = cursor++; if (!(i in hooks)) hooks[i] = { value: { current: v } }; return hooks[i].value; },
    useMemo(fn: () => any, deps: any[]) {
      if (scratch) return fn();
      const i = cursor++; const rec = hooks[i];
      if (rec && same(rec.deps, deps)) return rec.value;
      hooks[i] = { value: fn(), deps }; return hooks[i].value;
    },
    useCallback(fn: any, deps: any[]) { return react.useMemo(() => fn, deps); },
    useEffect(fn: () => any, deps?: any[]) {
      if (scratch) return;
      const i = cursor++; const rec = hooks[i];
      if (rec && deps && same(rec.deps, deps)) return;
      if (!rec) hooks[i] = { deps }; else rec.deps = deps;
      effects.push(() => { const r = hooks[i]; if (typeof r.cleanup === "function") r.cleanup(); r.cleanup = fn(); });
    },
  };
  react.useLayoutEffect = react.useEffect;
  react.Fragment = "fragment";
  function mount(Component: (p: any) => any, props: any) {
    hooks = []; let tree: any = null; let current = props;
    const once = () => { cursor = 0; dirty = false; effects = []; tree = Component(current); const run = effects; effects = []; run.forEach((e) => e()); };
    const flush = () => { let n = 0; do { once(); if (++n > 30) throw new Error("一直在重画，停不下来"); } while (dirty); };
    flush();
    // 函数组件（「查询中」这类只管画的）展开成标签再查；里面的 hooks 用一次性的，不碰页面自己的
    const expand = (node: any): any => {
      if (Array.isArray(node)) return node.map(expand);
      if (!node || typeof node !== "object") return node;
      if (typeof node.type === "function") { scratch = true; let out: any; try { out = node.type(node.props); } finally { scratch = false; } return expand(out); }
      return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
    };
    const all = (node: any): any[] => (Array.isArray(node) ? node.flatMap(all) : node && typeof node === "object" ? [node, ...all(node.props?.children)] : []);
    const textOf = (node: any): string => (Array.isArray(node) ? node.map(textOf).join("") : node && typeof node === "object" ? textOf(node.props?.children) : node == null || typeof node === "boolean" ? "" : String(node));
    const api = {
      setProps(p: any) { current = { ...current, ...p }; flush(); },
      flush,
      nodes: () => all(expand(tree)),
      text: () => textOf(expand(tree)),
      textOf,
      find: (pred: (n: any) => boolean) => all(expand(tree)).find(pred),
      /** 屏上的「查询中」（.searching-state）；没有就是 undefined */
      searching: () => all(expand(tree)).find((n) => typeof n.props?.className === "string" && n.props.className.split(" ").includes("searching-state")),
      async settle() { for (let i = 0; i < 4; i++) await tick(); flush(); },
    };
    return api;
  }
  return { react, mount };
}

/** 把一个 TSX / TS 文件装进 vm：相对路径照真文件加载，stubs 返回非 undefined 的就用桩 */
function loadModule(entry: string, globals: Record<string, any>, react: any, stubs: (name: string) => any) {
  const ctx = vm.createContext({ console, Error, TypeError, Map, Set, WeakMap, Promise, JSON, Date, Math, Object, Array, String, Number, Boolean, RegExp, Symbol, ...globals });
  const cache = new Map<string, { exports: any }>();
  const jsx = (type: any, props: any, key?: any) => ({ type, props: props ?? {}, key });
  const resolveFile = (from: string, name: string): string => {
    const base = path.resolve(path.dirname(from), name);
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    throw new Error(`找不到 ${name}（从 ${path.basename(from)}）`);
  };
  const load = (file: string): any => {
    const hit = cache.get(file); if (hit) return hit.exports;
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} as any }; cache.set(file, mod);
    vm.runInContext(`(function(require,module,exports){${code}\n})`, ctx, { filename: file })((name: string) => {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      const stub = stubs(name);
      if (stub !== undefined) return stub;
      if (!name.startsWith(".")) throw new Error(`没备桩的 import：${name}（${path.basename(file)}）`);
      return load(resolveFile(file, name));
    }, mod, mod.exports);
    return mod.exports;
  };
  return load(path.resolve(entry));
}

/** 假定时器：先记下，测试里手动拨 */
function fakeTimers() {
  const list: Array<{ id: number; fn: () => void; ms: number; done: boolean }> = []; let seq = 0;
  return {
    setTimeout: (fn: () => void, ms = 0) => { const t = { id: ++seq, fn, ms, done: false }; list.push(t); return t.id; },
    clearTimeout: (id: number) => { const t = list.find((x) => x.id === id); if (t) t.done = true; },
    /** 把到点的都跑了 */
    run() { for (const t of list.filter((x) => !x.done)) { t.done = true; t.fn(); } },
    pending: () => list.filter((x) => !x.done),
  };
}

async function main(): Promise<void> {
  // ---------- Q1 ----------
  await check("Q1 「查询中」组件真跑：默认写「查询中」、是播报区；卡片 / 一行两种；能居中；放进一行字里不再套一层播报区", () => {
    const rt = createRuntime();
    const S = loadModule("apps/web/src/modules/layout/SearchingState.tsx", {}, rt.react, () => undefined).default;
    const card = rt.mount(S, { description: "运单还在加载" });
    const root = card.nodes()[0];
    assert.equal(root.type, "div");
    assert.deepEqual(root.props.className.split(" ").slice(0, 3), ["empty-card", "searching-state", "searching-state--card"], "卡片要跟「暂无…」那张一样的底（empty-card）");
    assert.equal(root.props.role, "status"); assert.equal(root.props["aria-live"], "polite");
    assert.ok(card.text().includes("查询中") && card.text().includes("运单还在加载"), card.text());
    assert.ok(card.find((n) => n.props?.className === "searching-icon" && n.props["aria-hidden"] === "true"), "没有放大镜（或者读屏会念它）");
    assert.equal(card.find((n) => n.props?.className === "searching-dots")?.props.children.length, 3, "要三个跳的点");

    const inline = rt.mount(S, { variant: "inline", title: "正在加载可派送运单", center: true, className: "lastmile-picker-state" });
    const r2 = inline.nodes()[0];
    assert.equal(r2.props.className, "searching-state searching-state--inline searching-state--center lastmile-picker-state");
    assert.ok(inline.text().startsWith("正在加载可派送运单"), inline.text());

    const inText = rt.mount(S, { variant: "inline", as: "span", live: false });
    const r3 = inText.nodes()[0];
    assert.equal(r3.type, "span", "放进一行字里要用 span");
    assert.equal(r3.props.role, undefined, "外面已经是播报区，里面不该再套一层");
    assert.equal(r3.props.className, "searching-state searching-state--inline");
  });

  // ---------- Q2 ----------
  await check("Q2 样式：晚 0.2 秒才显出来（回得快不闪）、放大镜绕小圈 + 三个点跳；系统「减少动态效果」时都不动", () => {
    const css = read("apps/web/src/app/globals.css");
    assert.match(css, /\.searching-state \{\s*animation: searching-in 0\.18s ease 0\.2s both;\s*\}/, "要晚 0.2 秒、先透明再淡入（both）");
    assert.match(css, /\.searching-icon \{[^}]*animation: searching-orbit 1\.4s linear infinite;/);
    assert.match(css, /@keyframes searching-in \{\s*from \{ opacity: 0; \}\s*to \{ opacity: 1; \}\s*\}/, "淡入的关键帧没了（dsh 第 1 轮：原来只查了用到它）");
    assert.match(css, /@keyframes searching-orbit \{\s*from \{ transform: rotate\(0deg\) translateX\(3px\) rotate\(0deg\); \}\s*to \{ transform: rotate\(360deg\) translateX\(3px\) rotate\(-360deg\); \}\s*\}/, "放大镜绕小圈（自己不转）");
    assert.match(css, /\.searching-dots > span \{[^}]*animation: typingDot 1s infinite;/);
    assert.match(css, /\.searching-state--center \{\s*justify-content: center;\s*\}/);
    const reduce = slice(css, "@media (prefers-reduced-motion: reduce) {\n  .searching-state,", "\n}\n");
    assert.match(reduce, /\.searching-state,\s*\.searching-icon,\s*\.searching-dots > span \{\s*animation: none;/, "减少动态效果时三样都要停（淡入也不要，直接显示）");
  });

  // ---------- Q3 ----------
  await check("Q3 客服对话「选运单」真跑：新词的结果没回来只显示「查询中」，不摆上一个词的单子、不说「没搜到」；空的才说「没搜到」；没取到说没取到；晚到的旧结果不顶上来", async () => {
    const rt = createRuntime();
    const timers = fakeTimers();
    const calls: Array<{ q: string; resolve: (v: any) => void; reject: (e: any) => void }> = [];
    const Picker = loadModule("apps/web/src/modules/cs-chat/ChatRefPicker.tsx", { window: timers }, rt.react, (name) =>
      name.endsWith("services/cs-chat-api") ? { fetchChatRefs: (_scope: any, q: string) => new Promise((resolve, reject) => calls.push({ q, resolve, reject })) } : undefined,
    ).default;
    const list = (nos: string[]) => ({ shipments: nos.map((no, i) => ({ id: `s${i}`, no, title: "品名", status: "inWarehouseCN", packageCount: 1, packageUnit: "box" })), fcl: [], shipmentsTruncated: false, fclTruncated: false });
    const h = rt.mount(Picker, { scope: { kind: "client" }, onPick() {}, onClose() {} });
    assert.ok(h.searching(), "一打开、单子还没取回来，要显示加载中（带动画）");
    assert.ok(h.text().includes("加载中") && !h.text().includes("没有"), h.text());
    timers.run(); h.flush();
    assert.equal(calls.length, 1); assert.equal(calls[0].q, "");
    calls[0].resolve(list(["XT001"])); await h.settle();
    assert.equal(h.searching(), undefined, "取回来了还挂着查询中");
    assert.ok(h.text().includes("XT001"), h.text());

    const type = (v: string) => { h.find((n) => n.type === "input" && n.props["aria-label"] === "搜运单").props.onChange({ target: { value: v } }); h.flush(); };
    type("YW1");
    assert.ok(h.searching(), "打了新词、还在等（停手 0.3 秒）：要显示查询中");
    assert.ok(h.text().includes("查询中"), h.text());
    assert.ok(!h.text().includes("XT001"), "还摆着上一个词的单子（会以为新词就搜出这些）");
    timers.run(); h.flush();
    assert.equal(calls[1]?.q, "YW1", "停手后没去问后端");
    assert.ok(h.searching() && !h.text().includes("没搜到"), "问后端还没回来，不能说没搜到");
    calls[1].resolve(list([])); await h.settle();
    assert.equal(h.searching(), undefined);
    assert.ok(h.text().includes("没搜到"), `真没搜到要说：${h.text()}`);

    // 上一个词真没搜到：再打新词，原来「没搜到」会一直挂到新结果回来（老板说的那种）
    type("YW2");
    assert.ok(h.searching() && !h.text().includes("没搜到"), `上一个词的「没搜到」还挂着：${h.text()}`);
    timers.run(); h.flush();
    calls[2].reject(new Error("网断了")); await h.settle();
    assert.equal(h.searching(), undefined, "没取到还一直写查询中");
    assert.ok(h.text().includes("单子没取到：网断了"), h.text());

    // 晚到的旧结果：A 还没回来又打了 AB，A 回来不许顶上来
    type("A"); timers.run(); h.flush();
    type("AB"); timers.run(); h.flush();
    assert.deepEqual(calls.slice(3).map((c) => c.q), ["A", "AB"]);
    calls[3].resolve(list(["AAA1"])); await h.settle();
    assert.ok(h.searching() && !h.text().includes("AAA1"), `A 的结果顶到 AB 头上了：${h.text()}`);
    calls[4].resolve(list(["AB01"])); await h.settle();
    assert.ok(!h.searching() && h.text().includes("AB01") && !h.text().includes("AAA1"), h.text());
  });

  // ---------- Q4 / Q5：尾端派送工作台真跑 ----------
  const mountWorkspace = (props: any) => {
    const rt = createRuntime();
    const timers = fakeTimers();
    const W = loadModule("apps/web/src/modules/lastmile/LastmileDispatchWorkspace.tsx", {
      window: { ...timers, addEventListener() {}, removeEventListener() {} },
      requestAnimationFrame: (fn: () => void) => fn(),
      confirm: () => { throw new Error("不该弹确认框"); },
      setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    }, rt.react, (name) => {
      if (name.endsWith("services/core-api")) return { apiBaseUrl: () => "http://fixture", authHeaders: () => ({}), fetchWithSession: async () => { throw new Error("不该发请求"); }, parseApiResponse: async () => ({}) };
      if (name.endsWith("ShipmentTrackModal")) return { openShipmentTrack: () => { throw new Error("不该开轨迹"); } };
      if (name.endsWith("Finance2HoldPanel")) return { Finance2HoldPanel: () => null };
      if (name.endsWith("image-compress")) return { compressImageForUpload: async () => { throw new Error("不该压图"); } };
      if (name.endsWith("exportDispatchWorkbooks")) return { downloadLastmileCustomerWorkbook: () => { throw new Error("不该导出"); } };
      return undefined;
    }).default;
    const h = rt.mount(W, { lmOrderList: [], lmShipments: [], onToast() {}, onReloadOrders() {}, onLoadShipments() {}, canUnsign: false, ...props });
    const ui = {
      ...h,
      openCreate() { const b = h.find((n) => n.type === "button" && h.textOf(n).startsWith("创建 WD")); assert.ok(b, "找不到「创建 WD」"); b.props.onClick(); h.flush(); },
      searchShipments(v: string) { h.find((n) => n.type === "input" && n.props.placeholder === "运单号 / 唛头 / 品名 / 地址").props.onChange({ target: { value: v } }); h.flush(); },
      searchWd(v: string) { h.find((n) => n.type === "input" && n.props.placeholder === "搜索 WD / 运单 / 客户 / 地址 / 司机…").props.onChange({ target: { value: v } }); h.flush(); },
      paste(v: string) {
        const area = () => h.find((n) => n.type === "textarea" && n.props.placeholder === "用逗号、空格或换行分隔");
        area().props.onChange({ target: { value: v } }); h.flush();
        area().props.onBlur(); h.flush();
      },
      picker() { return h.find((n) => n.props?.className === "lastmile-picker-list"); },
      checked() { return h.nodes().filter((n) => n.type === "input" && n.props.type === "checkbox" && n.props.checked).length; },
    };
    return ui;
  };
  const ship = (id: string) => ({ id, trackingNo: id, clientId: "客户", itemName: "鞋", packageCount: 2 });
  const wd = (id: string, sid: string, no: string) => ({ id, companyId: "c", shipmentId: sid, trackingNo: sid, deliveryNo: no, status: "DELIVERING", driverName: "司机", phoneNumber: "123", licensePlate: "车", deliveryDate: "2026-12-25", signImageBase64: null });

  await check("Q4 尾端派送真跑：可派送运单还在拉、手上又搜不到写「查询中」，拉完真没有才写「没有匹配」；派送任务刷新中搜不到也是「查询中」", () => {
    const loadCalls = { n: 0 };
    const ui = mountWorkspace({ shipmentsLoading: true, onLoadShipments() { loadCalls.n += 1; } });
    ui.openCreate();
    let pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("正在加载可派送运单") && !pick.includes("没有匹配"), `一张还没拉到：${pick}`);
    assert.ok(ui.searching(), "要带动画");
    const footer = () => ui.textOf(ui.find((n) => n.props?.className === "lastmile-picker-footer"));
    assert.ok(footer().includes("当前列出 — 票") && !footer().includes("0 / 0"), `一张还没拉到，底下写成了：${footer()}`);
    // 手上有旧的一份、正在重拉（点搜索框会重拉）：搜个旧单子里没有的号
    ui.setProps({ lmShipments: [ship("S1")] });
    ui.searchShipments("S9");
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("查询中") && !pick.includes("没有匹配的可派送运单"), `还在拉就说没有匹配：${pick}`);
    ui.setProps({ shipmentsLoading: false, lmShipments: [ship("S1"), ship("S9")] });
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("S9") && !pick.includes("查询中"), `拉完应该搜到 S9：${pick}`);
    assert.ok(footer().includes("当前列出 1 / 2 票"), footer());
    ui.searchShipments("S77");
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("没有匹配的可派送运单") && !pick.includes("查询中"), `拉完真没有要照说：${pick}`);
    // 手上有的照样列着（还在拉也不藏）
    ui.setProps({ shipmentsLoading: true });
    ui.searchShipments("S1");
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("S1") && !pick.includes("查询中"), `手上搜得到的就照样列：${pick}`);

    // Q4b 手上那份不全（超过上限没拿全 / 刷新没成功、手上是旧的）：搜不到只能说「已拿到的里没有」
    ui.setProps({ shipmentsLoading: false, shipmentsError: "可派送运单超过上限，只拿到前 1 票", lmShipments: [ship("S1")] });
    ui.searchShipments("S9");
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("已拿到的可派送运单里没有匹配的") && !pick.includes("没有匹配的可派送运单"), `列表不全还说没有：${pick}`);

    // Q4c 悄悄重拉没成功、手上可能是旧的（不显示报错）：也不能说没有
    ui.setProps({ shipmentsError: "", shipmentsStale: true, lmShipments: [ship("S1")] });
    ui.searchShipments("S9");
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("这份刚才没刷新成功，可能不是最新的") && !pick.includes("没有匹配的可派送运单"), `手上可能是旧的还说没有：${pick}`);
    assert.ok(!pick.includes("刷新数据"), "还在叫人点右上角「刷新数据」（管理员端没有那个按钮）");
    const reloadBtn = ui.find((n) => n.type === "button" && ui.textOf(n) === "重新加载");
    assert.ok(reloadBtn, "「可能不是最新的」旁边要有「重新加载」");
    reloadBtn.props.onClick();
    assert.equal(loadCalls.n, 1, "点「重新加载」没去重拉可派送运单");
    // Q4e 拉的时候按钮灰着、写「加载中…」；拉完又失败（报了错）按钮还在（dsh 第 2 轮）
    ui.setProps({ shipmentsLoading: true });
    ui.setProps({ shipmentsLoading: false, shipmentsError: "可派送运单加载失败：网断了", shipmentsStale: true });
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("可能不全或不是最新的"), pick);
    const again = ui.find((n) => n.type === "button" && ui.textOf(n) === "重新加载");
    assert.ok(again, "点了「重新加载」又失败，按钮就没了（管理员端没地方再试）");
    assert.equal(ui.nodes().filter((n) => n.type === "button" && /^重新加载/.test(ui.textOf(n))).length, 1, "搜不到那句和列表底下各出一个重拉按钮，重复了");
    ui.searchShipments("S1"); // 搜得到：搜不到那句没了，底下那个出来
    assert.ok(ui.find((n) => n.type === "button" && ui.textOf(n) === "重新加载可派送运单"), "列表有东西又报错、搜得到时，底下要有重拉");
    ui.searchShipments("S9");
    ui.setProps({ shipmentsLoading: true });
    const busyBtn = ui.find((n) => n.type === "button" && ui.textOf(n) === "加载中…");
    assert.ok(!busyBtn || busyBtn.props.disabled === true, "拉的时候按钮要灰着");
    // 一张都没拉到又报错：也要有按钮
    ui.setProps({ shipmentsLoading: false, lmShipments: [], shipmentsError: "可派送运单加载失败：网断了", shipmentsStale: false });
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("可派送运单加载失败") && ui.find((n) => n.type === "button" && ui.textOf(n) === "重新加载"), `一张都没拉到又报错，没地方重拉：${pick}`);
    // Q4f 列表搜得到、又报错：底下有重拉，重拉期间灰着写「加载中…」（dsh 第 3 轮：原来一点就跟报错一起没了）
    ui.setProps({ lmShipments: [ship("S1"), ship("S2")], shipmentsError: "可派送运单超过上限，只拿到前 2 票" });
    ui.searchShipments("S1");
    assert.ok(ui.find((n) => n.type === "button" && ui.textOf(n) === "重新加载可派送运单"), "搜得到、又报错：底下要有重拉");
    ui.setProps({ shipmentsLoading: true });
    const busy = ui.find((n) => n.type === "button" && ui.textOf(n) === "加载中…");
    assert.ok(busy && busy.props.disabled === true, "重拉期间按钮要灰着写「加载中…」");
    assert.ok(ui.text().includes("可派送运单超过上限"), "重拉期间原来的报错不该先没了");
    // 可能是旧的（没报错）、搜得到：底下也说、也给重拉
    ui.setProps({ shipmentsLoading: false, shipmentsError: "", shipmentsStale: true });
    assert.ok(ui.text().includes("这份刚才没刷新成功，可能不是最新的") && ui.find((n) => n.type === "button" && ui.textOf(n) === "重新加载可派送运单"), "可能是旧的、搜得到时屏上看着完全正常（照着勾可能漏勾）");
    ui.setProps({ shipmentsStale: false });
    ui.searchShipments("S9");
    ui.setProps({ shipmentsError: "", lmShipments: [ship("S1")] });
    ui.setProps({ shipmentsStale: false });
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("没有匹配的可派送运单"), `刷新成功了就照常说：${pick}`);
    // Q4d 手上是空的、又可能是旧的：也不说没有（原来空列表就当真）
    ui.setProps({ lmShipments: [], shipmentsStale: true });
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("可能不是最新的") && !pick.includes("没有匹配的可派送运单"), `空的旧列表还说没有：${pick}`);
    ui.setProps({ shipmentsStale: false, lmShipments: [ship("S1")] });

    // 派送任务那一栏
    const tasks = mountWorkspace({ ordersLoading: true });
    assert.ok(tasks.text().includes("正在加载派送任务") && tasks.searching(), tasks.text());
    tasks.setProps({ lmOrderList: [wd("lm1", "S1", "WD000001")] });
    tasks.searchWd("ZZZ");
    assert.ok(tasks.searching() && tasks.text().includes("查询中") && !tasks.text().includes("没有匹配的 WD"), `刷新中就说没有匹配的 WD：${tasks.text()}`);
    tasks.setProps({ ordersLoading: false });
    assert.ok(tasks.text().includes("没有匹配的 WD") && !tasks.searching(), tasks.text());
  });

  await check("Q5 尾端派送真跑：粘贴单号时列表还在拉 → 不说「没找到」，拉完自动匹配并勾选；拉失败说没加载出来；拉完了照旧列出没找到的号", () => {
    const ui = mountWorkspace({ shipmentsLoading: true });
    ui.openCreate();
    ui.paste("S1 S9\nS404");
    assert.ok(!ui.text().includes("没找到"), `还在拉就说没找到：${ui.text()}`);
    assert.ok(ui.text().includes("可派送运单还在加载，加载完自动匹配并勾选"), ui.text());
    ui.setProps({ shipmentsLoading: false, lmShipments: [ship("S1"), ship("S9")] });
    assert.equal(ui.checked(), 2, "拉完没自动勾上");
    assert.ok(ui.text().includes("1 个运单号没找到") && ui.text().includes("S404"), `拉完真没有的照样要列出来：${ui.text()}`);
    assert.ok(!ui.text().includes("加载完自动匹配"), "拉完了等待那句还挂着");

    // 拉失败、一张都没有：不说「没找到」，说没加载出来
    const bad = mountWorkspace({ shipmentsLoading: true });
    bad.openCreate();
    bad.paste("S1");
    bad.setProps({ shipmentsLoading: false, shipmentsError: "可派送运单加载失败：网断了", lmShipments: [] });
    assert.ok(!bad.text().includes("没找到") && bad.text().includes("可派送运单没加载出来"), bad.text());

    // 手上那份不全：对得上的照勾，对不上的说「没能确认」，不说「没找到」
    // （用换行隔开：用空格隔开的、手上那份不全时按空格拆开的先不勾，见 Q5f）
    const part = mountWorkspace({ lmShipments: [ship("S1")], shipmentsError: "可派送运单超过上限，只拿到前 1 票" });
    part.openCreate();
    part.paste("S1\nS9");
    assert.equal(part.checked(), 1);
    assert.ok(part.text().includes("1 个运单号没能确认，未加入") && part.text().includes("不一定不能派送") && !part.text().includes("没找到"), part.text());

    // Q5c 悄悄重拉没成功、手上可能是旧的：对不上的说「没能确认」、说清可能不是最新的
    const staleLoads = { n: 0 };
    const stale = mountWorkspace({ lmShipments: [ship("S1")], shipmentsStale: true, onLoadShipments() { staleLoads.n += 1; } });
    stale.openCreate();
    stale.paste("S1\nS9");
    assert.equal(stale.checked(), 1);
    assert.ok(stale.text().includes("1 个运单号没能确认") && stale.text().includes("刚才没刷新成功，可能不是最新的") && !stale.text().includes("没找到"), stale.text());
    stale.searchShipments("S9");
    assert.equal(stale.nodes().filter((n) => n.type === "button" && /^重新加载/.test(stale.textOf(n))).length, 1, "粘贴那块带着一个重拉，下面搜不到那句又出一个（dsh 第 3 轮）");
    stale.searchShipments("");
    const staleAlert = stale.find((n) => n.props?.className === "lastmile-alert lastmile-alert--error");
    assert.ok(staleAlert && !stale.textOf(staleAlert).includes("刷新数据"), "粘贴那句还在叫人找右上角「刷新数据」（管理员端没有）");
    const batchReload = stale.find((n) => n.type === "button" && stale.textOf(n) === "重新加载可派送运单");
    assert.ok(batchReload, "粘贴那句要直接给「重新加载可派送运单」");
    batchReload.props.onClick();
    assert.equal(staleLoads.n, 1, "点粘贴那句的「重新加载可派送运单」没去重拉");

    // Q5f 用空格隔开粘、手上那份不全（2026-12-30 没分柜不显示 -1 第二批 Codex 审查第 4 轮第 5 条）：按空格拆开的先一个都不勾 ——
    //     整段可能是一个带空格的号（线上有「SEA -JL…」这种）、只是没拉到；单独说一句、带重拉，不说「没找到」、也不混进「没能确认」；拉全了自动再核、照常勾
    const spaced = mountWorkspace({ lmShipments: [ship("S1")], shipmentsError: "可派送运单超过上限，只拿到前 1 票" });
    spaced.openCreate();
    spaced.paste("S1 S9");
    assert.equal(spaced.checked(), 0);
    assert.ok(spaced.text().includes("这几段带空格，可派送运单这次可能不全或不是最新的") && spaced.text().includes("S1 S9") && !spaced.text().includes("没找到") && !spaced.text().includes("没能确认"), spaced.text());
    assert.equal(spaced.nodes().filter((n) => n.type === "button" && /^重新加载/.test(spaced.textOf(n))).length, 1, "那句带一个重拉，下面不重复出");
    const clearSpaced = spaced.find((n) => n.type === "button" && spaced.textOf(n) === "清空已选");
    assert.ok(clearSpaced && clearSpaced.props.disabled === false, "只有这句、一票没勾：「清空已选」能点（两家审查第 5 轮）");
    spaced.setProps({ shipmentsError: "", lmShipments: [ship("S1"), ship("S9")] });
    assert.equal(spaced.checked(), 2, "拉全了：照常勾");
    assert.ok(!spaced.text().includes("这几段带空格"), spaced.text());
    // 先没勾的那段和「没能确认」的号一起在：重拉按钮只出一个（两家审查第 5 轮）
    const both = mountWorkspace({ lmShipments: [ship("S1")], shipmentsError: "可派送运单超过上限，只拿到前 1 票" });
    both.openCreate();
    both.paste("S1 S9\nS404");
    assert.ok(both.text().includes("这几段带空格") && both.text().includes("1 个运单号没能确认") && both.text().includes("S404"), both.text());
    assert.equal(both.nodes().filter((n) => n.type === "button" && /^重新加载/.test(both.textOf(n))).length, 1, "两句都在：重拉按钮只出一个");

    // Q5d 手上是空的、又可能是旧的：粘贴照样说「没能确认」
    const emptyStale = mountWorkspace({ lmShipments: [], shipmentsStale: true });
    emptyStale.openCreate();
    emptyStale.paste("S9");
    assert.ok(emptyStale.text().includes("1 个运单号没能确认") && !emptyStale.text().includes("没找到"), emptyStale.text());

    // Q5e 先粘贴（列表是全的，S9 真没有）→ 后来列表变成可能是旧的：升级成「没能确认」→ 新拉回来一份带着 S9：补勾上；员工取消勾的不勾回去
    const later = mountWorkspace({ lmShipments: [ship("S1"), ship("S2")] });
    later.openCreate();
    later.paste("S1 S2 S9");
    assert.equal(later.checked(), 2);
    assert.ok(later.text().includes("1 个运单号没找到"), later.text());
    later.find((n) => n.type === "input" && n.props.type === "checkbox" && n.props.checked).props.onChange(); later.flush(); // 员工取消勾第一个
    assert.equal(later.checked(), 1);
    later.setProps({ shipmentsStale: true });
    assert.ok(later.text().includes("1 个运单号没能确认") && later.text().includes("可能不是最新的") && !later.text().includes("没找到"), `列表变旧了还说没找到：${later.text()}`);
    later.setProps({ shipmentsStale: false, lmShipments: [ship("S1"), ship("S2"), ship("S9")] });
    assert.ok(!later.text().includes("没能确认") && !later.text().includes("没找到"), `新列表里有 S9 了，提示还挂着：${later.text()}`);
    assert.equal(later.checked(), 2, "新冒出来的 S9 要补勾上，员工取消勾的那个不能勾回去");

    // Q5f 粘贴以后改了框里的号（还没离开框）：上一轮没找到的 S9 不再被后台刷新勾上
    const edited = mountWorkspace({ lmShipments: [ship("S1")] });
    edited.openCreate();
    edited.paste("S1 S9");
    assert.ok(edited.text().includes("1 个运单号没找到"));
    const area = () => edited.find((n) => n.type === "textarea" && n.props.placeholder === "用逗号、空格或换行分隔");
    area().props.onChange({ target: { value: "S1" } }); edited.flush();
    assert.ok(!edited.text().includes("没找到"), "改了框里的号，上一轮那句还挂着");
    edited.setProps({ lmShipments: [ship("S1"), ship("S9")] });
    assert.equal(edited.checked(), 1, "员工从框里删掉的 S9 被后台刷新勾上了");
    // 点了「清空已选」：也不再自动勾
    const cleared = mountWorkspace({ lmShipments: [ship("S1")] });
    cleared.openCreate();
    cleared.paste("S1 S9");
    cleared.find((n) => n.type === "button" && cleared.textOf(n) === "清空已选").props.onClick(); cleared.flush();
    assert.equal(cleared.checked(), 0);
    cleared.setProps({ lmShipments: [ship("S1"), ship("S9")] });
    assert.equal(cleared.checked(), 0, "点了清空已选，后台刷新又把 S9 勾上了");

    // Q5f（Codex 第 6 轮建议）说了「没加载出来」以后改框：红字收起来
    const noted = mountWorkspace({ lmShipments: [], shipmentsError: "可派送运单加载失败：网断了" });
    noted.openCreate();
    noted.paste("S1");
    assert.ok(noted.text().includes("可派送运单没加载出来"));
    noted.find((n) => n.type === "textarea" && n.props.placeholder === "用逗号、空格或换行分隔").props.onChange({ target: { value: "S2" } }); noted.flush();
    assert.ok(!noted.text().includes("没加载出来"), "改了框里的号，「没加载出来」还挂着");
    // 等着列表拉完的时候改框：照样等着，拉完只按框里最新的号比
    const waiting = mountWorkspace({ shipmentsLoading: true });
    waiting.openCreate();
    waiting.paste("S1");
    assert.ok(waiting.text().includes("加载完自动匹配并勾选"));
    waiting.find((n) => n.type === "textarea" && n.props.placeholder === "用逗号、空格或换行分隔").props.onChange({ target: { value: "S2" } }); waiting.flush();
    assert.ok(waiting.text().includes("加载完自动匹配并勾选"), "等着的时候改了框，就不等了");
    waiting.setProps({ shipmentsLoading: false, lmShipments: [ship("S1"), ship("S2")] });
    assert.equal(waiting.checked(), 1, "拉完要只按框里最新的号（S2）比");
    assert.ok(waiting.find((n) => n.type === "input" && n.props.type === "checkbox" && n.props.checked) !== undefined);

    // Q5h 等着拉完自动匹配时点「清空已选」：取消等待，拉完不再把号勾回去（dsh 第 1 轮）
    const clearWaiting = mountWorkspace({ lmShipments: [ship("S1")] });
    clearWaiting.openCreate();
    clearWaiting.paste("S1");
    assert.equal(clearWaiting.checked(), 1);
    clearWaiting.setProps({ shipmentsLoading: true });
    clearWaiting.paste("S1 S2");
    assert.ok(clearWaiting.text().includes("加载完自动匹配并勾选"));
    clearWaiting.find((n) => n.type === "button" && clearWaiting.textOf(n) === "清空已选").props.onClick(); clearWaiting.flush();
    assert.ok(!clearWaiting.text().includes("加载完自动匹配并勾选"), "点了清空已选还在等着自动匹配");
    clearWaiting.setProps({ shipmentsLoading: false, lmShipments: [ship("S1"), ship("S2")] });
    assert.equal(clearWaiting.checked(), 0, "点了清空已选，拉完又把号勾回来了");

    // Q5i 一票没勾、在等着自动匹配：「清空已选」也能点，用来取消（dsh 第 2 轮）
    const cancelOnly = mountWorkspace({ shipmentsLoading: true });
    cancelOnly.openCreate();
    cancelOnly.paste("S1");
    const clearBtn = cancelOnly.find((n) => n.type === "button" && cancelOnly.textOf(n) === "清空已选");
    assert.equal(clearBtn.props.disabled, false, "一票没勾、在等着自动匹配时「清空已选」点不了（取消不了）");
    clearBtn.props.onClick(); cancelOnly.flush();
    cancelOnly.setProps({ shipmentsLoading: false, lmShipments: [ship("S1")] });
    assert.equal(cancelOnly.checked(), 0, "点了清空已选，拉完又勾上了");
    // 等着的时候把框清空：不再等
    const emptied = mountWorkspace({ shipmentsLoading: true });
    emptied.openCreate();
    emptied.paste("S1");
    emptied.find((n) => n.type === "textarea" && n.props.placeholder === "用逗号、空格或换行分隔").props.onChange({ target: { value: "  " } }); emptied.flush();
    assert.ok(!emptied.text().includes("加载完自动匹配并勾选"), "框都清空了还写着「加载完自动匹配并勾选」");

    // Q5g 说了「没加载出来」以后列表好了：按框里现在的号自动再比，红字不挂着
    const recover = mountWorkspace({ lmShipments: [], shipmentsError: "可派送运单加载失败：网断了" });
    recover.openCreate();
    recover.paste("S1 S9");
    assert.ok(recover.text().includes("可派送运单没加载出来"));
    // 重新拉、还没回来（Codex 第 6 轮建议）：不能先拿空列表说「没找到」
    recover.setProps({ shipmentsError: "", shipmentsLoading: true });
    assert.ok(!recover.text().includes("没找到"), `重新拉还没回来就说没找到：${recover.text()}`);
    recover.setProps({ shipmentsLoading: false, lmShipments: [ship("S1")] });
    assert.ok(!recover.text().includes("没加载出来"), `列表好了红字还挂着：${recover.text()}`);
    assert.equal(recover.checked(), 1, "列表好了要按框里的号自动再比");
    assert.ok(recover.text().includes("1 个运单号没找到") && recover.text().includes("S9"), recover.text());

    // 没在拉：跟原来一样当场比
    const done = mountWorkspace({ lmShipments: [ship("S1")] });
    done.openCreate();
    done.paste("S1, S2");
    assert.equal(done.checked(), 1);
    assert.ok(done.text().includes("1 个运单号没找到") && done.text().includes("S2"), done.text());
  });

  // ---------- Q6 ----------
  await check("Q6 代理端运单真跑 LoadState：传了「查询中」放带动画的那个；别的页面不传，照旧一行「加载中…」", () => {
    const rt = createRuntime();
    const ui = loadModule("apps/web/src/components/agent/agent-ui.tsx", {}, rt.react, (name) => {
      if (name.endsWith("modules/staff/utils")) return { formatBeijingTime: () => "" };
      if (name.endsWith("realtime/useRealtime")) return { useLiveRefresh: () => {} };
      if (name.endsWith("realtime/yield-guard")) return { createYieldGuard: () => ({}) };
      return undefined;
    });
    const searching = rt.mount(ui.LoadState, { loading: true, error: "", searchingLabel: "查询中" });
    assert.ok(searching.searching(), "代理搜运单时没有带动画的查询中");
    assert.ok(searching.text().includes("查询中"));
    const plain = rt.mount(ui.LoadState, { loading: true, error: "" });
    assert.equal(plain.searching(), undefined);
    assert.equal(plain.text(), "加载中…", "别的代理页面不该跟着变");
    const err = rt.mount(ui.LoadState, { loading: true, error: "网断了", searchingLabel: "查询中" });
    assert.ok(err.text().includes("加载失败：网断了") && !err.searching(), "报错优先");
    assert.match(read("apps/web/src/components/agent/AgentShipments.tsx"), /<LoadState loading=\{loading\} error=\{error\} onRetry=\{reload\} searchingLabel="查询中" \/>/);
  });

  // ---------- Q7 ----------
  await check("Q7 员工端 / 管理员端运单列表：没拉到过放「查询中」，第一次就没拉下来写「没加载出来」，都排在「暂无运单数据」前面；条数写「—」不写「共 0 条」", () => {
    const staff = read("apps/web/src/app/staff/page.tsx");
    const block = slice(staff, "{!shipmentsReady ? (", "没有匹配结果");
    assert.match(block, /shipmentsLoadFailed\s*\?\s*<EmptyStateCard title="运单列表没加载出来"[^>]*\/>\s*:\s*<SearchingState description="运单还在加载，加载完马上显示结果。" \/>\s*\) : shipments\.length === 0 \? \(\s*<EmptyStateCard title="暂无运单数据"/, "员工端顺序不对");
    // 拉到了才算：跟写列表同一处；第一次没拉下来记一笔
    assert.match(staff, /shownShipmentItemsRef\.current = shipmentItems;\s*setShipments\(shipmentItems\.filter\(s => !s\.parentTrackingNo\)\);\s*setShipmentsReady\(true\);\s*setShipmentsLoadFailed\(""\);/);
    assert.match(slice(staff, "    loadPageData()\n      .catch((error) => {", "});"), /setShipmentsLoadFailed\(text\.trim\(\) \|\| "加载失败"\)/, "原因是空的也要有一句（不然一直查询中）");
    // Q7b 原因直接写进卡片（dsh 第 1 轮：原来写「上面写了原因」，原因在页面最下面）
    assert.match(staff, /<EmptyStateCard title="运单列表没加载出来" description=\{`\$\{shipmentsLoadFailed\.replace\(\/\[。\.\]\\s\*\$\/, ""\)\}。刷新一下页面再试。`\} \/>/, "原因末尾带句号会叠成「。。」");
    assert.ok(!staff.includes('description="上面写了原因'), "卡片还写着「上面写了原因」");

    const admin = read("apps/web/src/app/admin/page.tsx");
    const ab = slice(admin, "{!ordersLoaded ? (", "没有匹配结果");
    assert.match(ab, /ordersError\s*\?\s*<EmptyStateCard title="运单列表没拉下来" description="稍后会自动重试，也可以刷新一下页面。" \/>\s*:\s*<SearchingState description="运单还在加载，加载完马上显示结果。" \/>\s*\) : orderList\.length === 0 \? \(\s*<EmptyStateCard title="暂无运单数据"/, "管理员端顺序不对");
    // ordersLoaded / ordersError 是列表加载器写的（成功开、失败记）
    assert.match(admin, /setOrderList\(list\);\s*setOrdersLoaded\(true\);\s*setOrdersError\(false\);/);
    // 还没拉到过：条数那行写「—」（原来跟「查询中」一起写「共 0 条」）
    assert.match(staff, /共 <strong>\{shipmentsReady \? filteredShipmentList\.length : "—"\}<\/strong> 条/);
    assert.match(admin, /共 <strong>\{ordersLoaded \? filteredOrderList\.length : "—"\}<\/strong> 条/);
  });

  // ---------- Q8 ----------
  await check("Q8 客户端运单查询：没查到过、查询中且手上是空的都是「查询中」；手上有旧结果时条数后面跟「查询中」；底下那张重复的「无匹配订单」去掉了", () => {
    const client = read("apps/web/src/app/client/page.tsx");
    const top = slice(client, "{orderQueryError && !loading && (!hasQueried", "<div className=\"shipment-results\">{exportPanel}</div>");
    assert.match(top, /\) : !hasQueried \? \(\s*<SearchingState description=\{queryMode === "all" \? "正在为你加载“全部订单”，你也可调整条件后点击“执行查询”。" : "正在加载这一组运单，马上就好。"\} \/>\s*\) : queriedOrders\.length === 0 && loading \? \(\s*<SearchingState description="正在按你的条件查，马上就好。" \/>\s*\) : queriedOrders\.length === 0 \? \(\s*<>\s*<EmptyStateCard title="无匹配订单"/);
    assert.equal(client.split('title="无匹配订单"').length - 1, 1, "「无匹配订单」只该剩一张（原来底下还叠一张）");
    assert.match(client, /共 \{queriedOrders\.length\} 条 · 第 \{currentPage\}\/\{totalPages\} 页\{loading \? <SearchingState variant="inline" as="span" live=\{false\} \/> : null\}<\/span>/);
    // loading 只给客户自己点的查询（执行查询、切分组）开，10 秒轮询不开（不然表格底下一直闪查询中）
    const opens = client.split("setLoading(true)").length - 1;
    assert.equal(opens, 2, "客户页 setLoading(true) 只该在「执行查询」「切分组」两处");
    assert.ok(slice(client, "const runOrderQuery = async () => {", "const handleOrderSearchKeyDown").includes("setLoading(true)"));
    assert.ok(slice(client, "const changeQueryMode = (mode: ShipmentGroupFilter) => {", ".then((orders) => {").includes("setLoading(true)"));
    assert.ok(!slice(client, "silentOrderRefreshRef.current = async (isStillWanted) => {", "/* 主页、预报单这两栏").includes("setLoading(true)"), "轮询不该开查询中");

    // Q8b 查询没成功（Codex 审查第 1 轮）：一次都没查到过 / 上一次是空的，写「查询没成功」（排在「查询中」「无匹配订单」前面）
    assert.match(top, /\{orderQueryError && !loading && \(!hasQueried \|\| queriedOrders\.length === 0\) \? \(\s*<EmptyStateCard title="查询没成功" description=\{`\$\{orderQueryError\.replace\(\/\[。\.\]\\s\*\$\/, ""\)\}。可以再点“执行查询”试一次。`\} \/>\s*\) : !hasQueried \? \(/);
    // 表里还是上一次的结果：说出来
    assert.match(client, /\{orderQueryError && !loading \? <span className="shipment-query-stale" role="alert">这次查询没成功（\{orderQueryError\}），下面还是上一次的结果<\/span> : null\}/);
    // 客户点的查询 / 切分组：一开始清掉，失败了记下（只认还是这一号的）
    const run = slice(client, "const runOrderQuery = async () => {", "const handleOrderSearchKeyDown");
    before(run, 'setOrderQueryError("");', "const ticket = orderListGate.begin();", "执行查询出发前要先清掉上一次的「没查成」");
    assert.match(run, /if \(!orderListGate\.isCurrent\(ticket\)\) return;[\s\S]{0,300}?setOrderQueryError\(orderQueryFailReason\(error\)\);/, "执行查询没成功没记下");
    // 断网时浏览器给的英文「Failed to fetch」换成中文
    assert.match(client, /function orderQueryFailReason\(error: unknown\): string \{[^}]*return error instanceof TypeError \? "网络连接异常，请检查网络后重试" : \(error instanceof Error && error\.message\.trim\(\)\) \|\| "查询失败";\s*\}/, "原因是空的也要有一句（不然一直查询中）");
    const mode = slice(client, "const changeQueryMode = (mode: ShipmentGroupFilter) => {", "const runAiSearch");
    before(mode, 'setOrderQueryError("");', "const ticket = orderListGate.begin();", "切分组出发前要先清掉");
    assert.match(mode, /if \(queryModeRef\.current !== mode\) return;\s*setOrderQueryError\(orderQueryFailReason\(error\)\);/, "切分组没成功没记下");
    // 一打开就没查到、也没缓存：记下（原来吞掉，一直「查询中」）；有缓存摆着不说
    const mount = slice(client, "const cached = loadOrdersFromCache();", "}, []);");
    assert.match(mount, /\.catch\(\(error\) => \{[\s\S]*if \(!orderListGate\.isCurrent\(ticket\) \|\| hasQueriedRef\.current \|\| queryModeRef\.current !== "all"\) return;\s*if \(cached && cached\.length > 0\) return;\s*setOrderQueryError\(orderQueryFailReason\(error\)\);/);
    assert.ok(!/\.catch\(\(\) => \{\}\)/.test(mount), "一打开没查到还在吞");
    // 轮询按现在的条件查到了：收起来
    assert.match(slice(client, "silentOrderRefreshRef.current = async (isStillWanted) => {", "/* 主页、预报单这两栏"), /setHasQueried\(true\);\s*setOrderQueryError\(""\);/);
    // Q8c 查询失败只写列表那块自己的（Codex 第 2 轮）：不再往页面底下共用的提示里写「查询失败」（轮询恢复以后没人清）
    assert.ok(!client.includes("setMessage(`查询失败："), "还在往共用提示里写「查询失败」");
  });

  // ---------- Q9 ----------
  await check("Q9 装柜「选运单」、预装清单（列表 + 找能放的运单）：没拉到 / 还在查放「查询中」；泰语词条两边都有", () => {
    const cl = read("apps/web/src/app/staff/container-loading/page.tsx");
    const pickBlock = slice(cl, "{!shipmentsReady ? (", "filteredShipments.map(");
    before(pickBlock, "shipmentsLoadFailed ?", "t(\"clNoMatch\")", "装柜：没拉到的判断要在「暂无匹配运单」前面");
    assert.match(pickBlock, /<SearchingState variant="inline" center title=\{t\("clSearching"\)\} className="cl-ship-searching" \/>/);
    assert.match(pickBlock, /onClick=\{retryShipmentList\}[\s\S]*\{t\("clRetry"\)\}/, "没拉下来要能重试");
    assert.match(cl, /setAllShipments\([^\n]+\);\s*setShipmentsReady\(true\);\s*setShipmentsLoadFailed\(false\);/);
    assert.match(cl, /useEffect\(\(\) => \{\s*loadShipmentList\(\)\.catch\(\(\) => \{\}\);[^\n]*\n\s*\}, \[\]\);/);
    // Q9b「成功才作废」（Codex 审查第 1 轮）：原来「只认最新一次」的序号 —— 一打开那次还没回来、推送又拉一次失败了被吞，前一次成功回来却被扔掉，一直「查询中」
    assert.ok(!cl.includes("shipmentListSeqRef"), "还留着只认最新一次的序号");
    assert.match(cl, /const shipmentListGate = useRef\(createQueryGate<null>\(\)\)\.current;/);
    assert.match(slice(cl, "const loadShipmentList = async () => {", "setLoadedShipments(mapping);"), /const ticket = shipmentListGate\.begin\(null\);[\s\S]*\[shipments, map\] = await Promise\.all\(\[fetchStaffShipments\(\), fetchLoadingShipmentMap\(\)\]\);[\s\S]*if \(!shipmentListGate\.accept\(ticket, null\)\) return;/);
    // 没拉下来写不写「没加载出来」由 loadShipmentList 自己看还有没有别的在路上（Codex 第 2 轮；真跑在 Q13）；挂载 / 重试不再各自 catch 了就写
    assert.ok(!cl.includes(".catch(() => setShipmentsLoadFailed(true))"), "挂载 / 重试还在各自写「没加载出来」");

    const pl = read("apps/web/src/components/staff/ContainerPreloads.tsx");
    assert.match(pl, /\{shownFilter !== filter \? \(\s*listError \? null : <SearchingState variant="inline" center title=\{t\("plSearching"\)\} className=\{s\.empty\} \/>\s*\) : list\.length === 0 \? \(/);
    assert.match(slice(pl, "const loadList = useCallback(async (silent = false) => {", "}, [listGate]);"), /if \(!listGate\.accept\(ticket, filterRef\.current\)\) return;\s*setList\(data\.items\);\s*setTotal\(data\.total\);\s*setShownFilter\(cond\);/);
    const lc = slice(pl, "const loadCands = async (query = candQuery, quiet = false) => {", "\n  };");
    // 员工点的才开「查询中」；回来（成功或失败）只收自己那一次的（行为在 Q10 真跑）
    assert.match(lc, /if \(!quiet\) \{ userCandTicketRef\.current = ticket; candRequeryAfterRef\.current = false; setCandSearching\(true\); \}/);
    assert.match(lc, /if \(!quiet && userCandTicketRef\.current === ticket\) \{\s*userCandTicketRef\.current = null;\s*if \(mine\(\)\) setCandSearching\(false\);/);
    assert.match(pl, /if \(candShownRef\.current\?\.id === id\) void loadCands\(candShownRef\.current\.q, true\);/, "放完 / 移出后的重查要悄悄的（不闪查询中）");
    assert.match(pl, /\{candSearching \? <SearchingState variant="inline" title=\{t\("plSearching"\)\} className=\{s\.hint\} \/> : cands && \(/);
    assert.match(pl, /setCands\(null\); setCandError\(""\); setCandSearching\(false\);/, "换清单要把查询中收掉");

    // 泰语词条：两边都有（test-staff-i18n 也核键一样）
    const cm = read("apps/web/src/modules/staff-i18n/messages/container-loading.ts");
    assert.match(cm, /clSearching: "查询中",\s*clShipListFailed: "运单没加载出来",/);
    assert.match(cm, /clSearching: "กำลังค้นหา",\s*clShipListFailed: "โหลดใบขนส่งไม่สำเร็จ",/);
    const pm = read("apps/web/src/modules/staff-i18n/messages/preloads.ts");
    assert.match(pm, /plSearching: "查询中",/);
    assert.match(pm, /plSearching: "กำลังค้นหา",/);
  });

  // ---------- Q10 预装清单真跑 ----------
  await check("Q10 预装清单真跑：放完 / 移出后的悄悄重查不抢员工自己点的查询（等它回来再照它的条件查）；员工点的查询失败了不拿上一次的结果冒充", async () => {
    const rt = createRuntime();
    type Pending = { args: any[]; resolve: (v: any) => void; reject: (e: any) => void };
    const pend = (list: Pending[]) => (...args: any[]) => new Promise((resolve, reject) => list.push({ args, resolve, reject }));
    const lists: Pending[] = [], details: Pending[] = [], cands: Pending[] = [], notes: Pending[] = [];
    const msgs = loadModule("apps/web/src/modules/staff-i18n/messages/index.ts", {}, rt.react, () => undefined);
    const zh = (k: string, v?: any) => msgs.staffText("zh", k, v);
    const P = loadModule("apps/web/src/components/staff/ContainerPreloads.tsx", { window: { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} }, setTimeout, clearTimeout, Intl }, rt.react, (name) => {
      if (name.endsWith("layout/Toast")) return { __esModule: true, default: () => null };
      if (name.endsWith("layout/useIsPhone")) return { useIsPhone: () => false };
      if (name.endsWith("realtime/useRealtime")) return { useLiveRefresh: () => {} };
      if (name.endsWith("staff-i18n/useStaffLang")) return {
        useStaffLang: () => ({ lang: "zh", setLang() {}, t: zh }), staffTextNow: zh, staffNoticeNow: (raw: string) => raw,
        staffErrorNow: (e: unknown, fb: string) => (e instanceof Error ? e.message : zh(fb)),
      };
      if (name.endsWith("services/container-preloads-api")) return {
        PRELOAD_STATUS_ZH: { open: "预装中", loaded: "已装柜", cancelled: "已取消" },
        fetchPreloads: pend(lists), fetchPreloadDetail: pend(details), fetchPreloadCandidates: pend(cands), savePreloadNote: pend(notes),
        putPreloadItems: () => { throw new Error("不该放运单"); }, removePreloadItem: () => { throw new Error("不该移出"); },
        cancelPreload: () => { throw new Error("不该取消"); }, confirmPreload: () => { throw new Error("不该确认"); }, createPreload: () => { throw new Error("不该新建"); },
      };
      if (name.endsWith(".module.css")) return { __esModule: true, default: new Proxy({}, { get: (_t, k) => String(k) }) };
      return undefined;
    }).default;
    const head = { id: "p1", preloadNo: "YZ-1", warehouseId: "wh_yiwu_01", transportMode: "sea", status: "open", note: "", createdAt: "2026-12-25T00:00:00.000Z", updatedAt: "2026-12-25T00:00:00.000Z", closedAt: null, containerId: null, containerNo: null };
    const detail = { ...head, items: [], totals: { bills: 0, pieces: 0, weightKg: null, volumeM3: null }, customsVersion: 0, problems: [] };
    const cand = (no: string) => ({ shipmentId: `s-${no}`, trackingNo: no, clientId: "C1", itemNames: "鞋", currentStatus: "inWarehouseCN", transportMode: "sea", remaining: 5, reservedOther: 0, others: [], inThisPreload: 0, maxPieces: 5 });
    const candReply = (...nos: string[]) => ({ items: nos.map(cand), truncated: false, limit: 200 });
    const h = rt.mount(P, {});
    assert.ok(h.searching(), "清单列表还没回来：要显示查询中");
    assert.ok(!h.text().includes("还没有预装中的清单"), "还没回来就说没有清单");
    lists[0].resolve({ items: [{ ...head, bills: 0, pieces: 0 }], total: 1 }); await h.settle();
    assert.ok(!h.searching() && h.text().includes("YZ-1"), h.text().slice(0, 200));
    h.find((n) => n.type === "button" && h.textOf(n).includes("YZ-1")).props.onClick(); h.flush();
    details[0].resolve(detail); await h.settle();
    const candInput = () => h.find((n) => n.type === "input" && n.props.placeholder === "搜运单号、唛头、品名");
    const findBtn = () => h.find((n) => n.type === "button" && h.textOf(n) === "找能放的运单");
    const search = (q: string) => { candInput().props.onChange({ target: { value: q } }); h.flush(); findBtn().props.onClick(); h.flush(); };
    search("A");
    assert.equal(cands.length, 1); assert.deepEqual(cands[0].args, ["p1", "A"]);
    assert.ok(h.searching(), "点了找运单：要显示查询中");
    cands[0].resolve(candReply("A001")); await h.settle();
    assert.ok(!h.searching() && h.text().includes("A001"));
    // 改备注（一个会改清单的操作）还在路上，员工又查 B
    h.find((n) => n.type === "button" && h.textOf(n) === "改备注").props.onClick(); h.flush();
    h.find((n) => n.type === "button" && h.textOf(n) === "保存").props.onClick(); h.flush();
    assert.equal(notes.length, 1, "保存备注没发出去");
    search("B");
    assert.deepEqual(cands[1].args, ["p1", "B"]);
    assert.ok(h.searching() && !h.text().includes("A001"), "查 B 的时候还摆着 A 的结果");
    // 备注存好了：原来这时会悄悄按 A 重查、把员工查 B 的那次作废，最后输入框是 B、下面是 A
    notes[0].resolve(undefined); await h.settle();
    assert.equal(cands.length, 2, `员工查 B 还在路上，悄悄重查不该抢着发：${cands.map((c) => c.args[1]).join(",")}`);
    assert.ok(h.searching(), "员工查 B 还没回来，查询中被关了");
    for (const x of [...lists.slice(1), ...details.slice(1)]) x.resolve(x === lists[1] ? { items: [{ ...head, bills: 0, pieces: 0 }], total: 1 } : detail);
    cands[1].resolve(candReply("B001")); await h.settle();
    assert.ok(!h.searching() && h.text().includes("B001") && !h.text().includes("A001"), h.text().slice(-300));
    assert.equal(cands.length, 3, "B 回来以后没有照 B 补一次悄悄重查（箱数可能没算上刚才那一下）");
    assert.deepEqual(cands[2].args, ["p1", "B"], "补的那次不是按 B 查的");
    assert.equal(h.searching(), undefined, "补的那次是悄悄的，不该闪查询中");
    cands[2].resolve(candReply("B001")); await h.settle();
    // 员工点的查询失败了：只说没查到，不把 B 的结果摆回来冒充 C 的
    search("C");
    cands[3].reject(new Error("网断了")); await h.settle();
    assert.ok(h.text().includes("网断了") && !h.text().includes("B001") && !h.searching(), h.text().slice(-300));
  });

  // ---------- Q11 尾端派送三处拉取 ----------
  await check("Q11 尾端派送三处拉取（员工 / 管理员 / 整柜）：按在途个数算「在拉」、先回来的失败了还有别的在路上就不报、用上了就清报错；整柜派送单也传「在拉」、推送重拉是悄悄的", () => {
    const files: Array<[string, string, string, string]> = [
      ["员工", "apps/web/src/app/staff/page.tsx", "loadLmShipments", "setLmShipmentsLoading"],
      ["管理员", "apps/web/src/app/admin/page.tsx", "loadLmShipments", "setLmShipmentsLoading"],
      ["整柜", "apps/web/src/components/fcl/FclContainerWorkbench.tsx", "loadLmShipments", "setLmLoading"],
    ];
    for (const [who, file, fn, setLoading] of files) {
      const src = read(file);
      const body = slice(src, `const ${fn} = `, "\n  };").length > 200 ? slice(src, `const ${fn} = `, who === "整柜" ? "}, [lmShipmentsGate]);" : "\n  };") : "";
      assert.match(body, /lmShipmentsTrack\.start\(ticket\.seq, !silent\);/, `${who}：拉取没记在途（悄悄的也要记）`);
      assert.match(body, /if \(!lmShipmentsGate\.accept\(ticket, null\)\) return;\s*setLmShipments\(list\);[^\n]*\n(\s*\/\/[^\n]*\n)?\s*setLmShipmentsError\(""\);\s*used\(\);/, `${who}：用上了完整的一份没清报错`);
      assert.match(body, new RegExp(`const r = lmShipmentsTrack\\.applied\\(ticket\\.seq\\);\\s*if \\(r\\.fresh\\) setLmShipmentsStale\\(false\\);\\s*if \\(r\\.idle\\) ${setLoading}\\(false\\);`), `${who}：用上了没按记账清「可能是旧的」/ 收「在拉」`);
      assert.match(body, /const r = lmShipmentsTrack\.failed\(ticket\.seq, !silent, [^\n]+\);\s*if \(r\.stale\) setLmShipmentsStale\(true\);/, `${who}：失败没交给记账定（压着 / 记旧）`);
      assert.match(body, new RegExp(`finally \\{\\s*const r = lmShipmentsTrack\\.end\\(ticket\\.seq\\);\\s*if \\(r\\.idle\\) ${setLoading}\\(false\\);`), `${who}：回来了没按记账收「在拉」`);
      assert.ok(!/if \(!silent\) set\w*Loading\(false\);/.test(body), `${who}：还有谁先回来谁关「在拉」的老写法`);
    }
    for (const [who, file, fn] of [["员工", "apps/web/src/app/staff/page.tsx", "loadLmOrders"], ["管理员", "apps/web/src/app/admin/page.tsx", "loadLastmileOrders"], ["整柜", "apps/web/src/components/fcl/FclContainerWorkbench.tsx", "loadLmOrders"]] as const) {
      const src = read(file);
      const body = slice(src, `const ${fn} = `, who === "整柜" ? "}, [lmOrdersGate]);" : "\n  };");
      assert.match(body, /lmOrdersTrack\.start\(ticket\.seq, !silent\);/, `${who}：派送单没记在途`);
      assert.match(body, /const r = lmOrdersTrack\.end\(ticket\.seq\);\s*if \(r\.idle\) setLmOrdersLoading\(false\);/, `${who}：派送单不是都回来了才关「在拉」`);
      assert.match(body, /lmOrdersTrack\.failed\(ticket\.seq, (!silent|true), /, `${who}：派送单失败没交给记账定`);
      assert.match(body, /if \(!lmOrdersGate\.accept\(ticket, null\)\) return;[^\n]*\n\s*setLmOrder\w*\([^\n]+\);\s*setLmOrdersError\(""\);/, `${who}：派送单用上了没清报错`);
    }
    const fcl = read("apps/web/src/components/fcl/FclContainerWorkbench.tsx");
    assert.match(fcl, /ordersError=\{lmOrdersError\}\s*ordersLoading=\{lmOrdersLoading\}\s*shipmentsStale=\{lmShipmentsStale\}/, "整柜没把派送单「在拉」/「可能是旧的」传给工作台");
    for (const f of ["apps/web/src/app/staff/page.tsx", "apps/web/src/app/admin/page.tsx"]) assert.match(read(f), /shipmentsStale=\{lmShipmentsStale\}/, `${f} 没把「可能是旧的」传给工作台`);
    assert.match(read("apps/web/src/components/staff/StaffLastmile.tsx"), /shipmentsStale\?: boolean;/);
    // Q11b 员工 / 管理员派送单走 apiRequest（单次 30 秒超时）：原来的裸 fetch 没超时，挂住一次「在拉」就永远关不掉（Codex 第 2 轮）
    for (const [who, file, fn] of [["员工", "apps/web/src/app/staff/page.tsx", "loadLmOrders"], ["管理员", "apps/web/src/app/admin/page.tsx", "loadLastmileOrders"]] as const) {
      const body = slice(read(file), `const ${fn} = `, "\n  };");
      assert.match(body, /const data = await apiRequest<\{ items: LastmileOrderItem\[\] \}>\(`\$\{apiBaseUrl\(\)\}\/admin\/lastmile\/orders`, \{ method: "GET" \}\);/, `${who}：派送单没走 apiRequest`);
      assert.ok(!/await fetch\(/.test(body), `${who}：派送单还是裸 fetch`);
    }
    assert.match(read("apps/web/src/services/core-api.ts"), /const timeout = setTimeout\(\(\) => controller\.abort\(\), 30_000\);/, "apiRequest 的超时没了");
    assert.match(fcl, /tab === "lastmile" \? loadLmOrders\(\{ silent: true \}\) : null,/, "推送来的重拉要悄悄的，不然每次推送都闪查询中");
  });

  // ---------- Q12 到货通知 ----------
  await check("Q12 到货通知：搜索框里的字一变就算「新的还没回来」（停手 0.3 秒那一会儿也是）；在搜时空列表放带动画的「查询中」（真跑在 test-arrival-notice-warehouse W16）", () => {
    const an = read("apps/web/src/modules/arrival-notice/ArrivalNoticesView.tsx");
    assert.match(an, /const typingPending = keywordInput\.trim\(\) !== keyword;\s*const currentListKey = JSON\.stringify\(\[tab, keyword, page, warehouse\]\);\s*const showingOther = data !== null && \(typingPending \|\| shownKeyRef\.current !== currentListKey\);/);
    // 报错只在它那个条件下、没在打字时显示（Codex 第 2 轮；真跑在 W17）
    // 按「这一轮条件」（listKey 这个对象，跟门闩认的一样）比：切走再切回来是新的一轮，上一轮的报错不压新一轮（Codex 第 3 轮；真跑在 W19）
    assert.match(an, /const shownLoadError = loadError && loadErrorKey === listKey && !typingPending \? loadError : "";/);
    assert.match(an, /const flightRef = useRef\(new Map<object, \{ seqs: Set<number>; failure: string \| null \}>\(\)\);/, "同一轮多趟的账要按 listKey 对象记");
    assert.match(an, /if \(res\.items\.length === 0 && page > 1 && !outdated\) \{ setPage\(\(p\) => \(p === page \? Math\.max\(1, page - 1\) : p\)\); return; \}/, "最后一页删空往前退：不算数的不许动、同一页只退一次（真跑在 W20）");
    assert.match(an, /typingPending \|\| keyword \? <SearchingState variant="inline" className="an-muted an-pad" \/> : <p className="an-muted an-pad an-late">正在加载…<\/p>/);
    const wt = read("scripts/test-arrival-notice-warehouse.ts");
    for (const w of ['await check("W16 搜索框打了新字', 'await check("W17 上一个条件没取到', 'await check("W18 同一个条件员工点的和推送来的', 'await check("W19 切走再切回同一个条件', 'await check("W20 最后一页删空往前退']) assert.ok(wt.includes(w), `真跑那项不在了：${w}`);
  });

  // ---------- Q13 拉取函数原文真跑 ----------
  await check("Q13 三处拉取函数 + 装柜「可选运单」原文截出来真跑：先回来的失败、后一个成功 / 也失败；悄悄的成功清报错；没拿全；整柜推送重拉失败照样报", async () => {
    const { createQueryGate } = await import("../apps/web/src/modules/shared/request-gate");
    const { createLoadTracker } = await import("../apps/web/src/modules/shared/load-tracker");
    class ListTruncatedError extends Error { items: unknown[]; constructor(message: string, items: unknown[]) { super(message); this.items = items; } }
    type Deferred = { resolve: (v: any) => void; reject: (e: any) => void };
    /** 页面里一个拉取函数的原文（页面几千行装不起来，函数本身原样跑），env 给它用到的东西 */
    const snippet = (file: string, start: string, end: string, env: Record<string, unknown>) => {
      const src = read(file);
      const at = src.indexOf(start);
      assert.ok(at >= 0, `${file} 里找不到 ${start}`);
      const code = src.slice(at, src.indexOf(end, at) + end.length);
      const name = /const (\w+) = /.exec(code)![1];
      const js = ts.transpileModule(`${code}\nmodule.exports = ${name};`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
      const mod = { exports: null as any };
      vm.runInContext(js, vm.createContext({ ...env, module: mod, Promise, Error, TypeError, console: { error() {}, log() {} }, useCallback: (fn: unknown) => fn }));
      return mod.exports as (opts?: { silent?: boolean }) => Promise<void>;
    };
    /** 记下每个 setter 最后的值和调了几次 */
    const recorder = () => {
      const now: Record<string, any> = {}; const count: Record<string, number> = {};
      const setter = (k: string) => (v: any) => { now[k] = v; count[k] = (count[k] ?? 0) + 1; };
      return { now, count, setter };
    };
    const settle = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r)); };
    const ok = (p: Promise<unknown>) => p.catch(() => {});

    const shipmentLoaders: Array<[string, string, string, string, string]> = [
      ["员工", "apps/web/src/app/staff/page.tsx", "const loadLmShipments = async (opts?: { silent?: boolean }) => {", "\n  };", "setLmShipmentsLoading"],
      ["管理员", "apps/web/src/app/admin/page.tsx", "const loadLmShipments = async (opts?: { silent?: boolean }) => {", "\n  };", "setLmShipmentsLoading"],
      ["整柜", "apps/web/src/components/fcl/FclContainerWorkbench.tsx", "const loadLmShipments = useCallback(async (opts?: { silent?: boolean }) => {", "}, [lmShipmentsGate]);", "setLmLoading"],
    ];
    for (const [who, file, start, end, loadingSetter] of shipmentLoaders) {
      const r = recorder(); const calls: Deferred[] = [];
      const fetcher = () => new Promise((resolve, reject) => calls.push({ resolve, reject }));
      const load = snippet(file, start, end, {
        ListTruncatedError, lmShipmentsGate: createQueryGate<null>(), lmShipmentsTrack: createLoadTracker(),
        fetchLastmileShipments: fetcher, fetchFclLastmileShipments: fetcher,
        setLmShipments: r.setter("list"), setLmShipmentsError: r.setter("error"), [loadingSetter]: r.setter("loading"), setToast: r.setter("toast"),
        setLmShipmentsStale: r.setter("stale"),
      });
      // 进这一栏一趟、点搜索框又一趟；先回来的失败了：还在拉、不报
      void load(); void load();
      calls[0].reject(new TypeError("Failed to fetch")); await settle();
      assert.equal(r.now.loading, true, `${who}：先回来的失败了就把「在拉」关了（粘贴单号会提前比）`);
      assert.ok(!r.now.error, `${who}：还有一趟在路上就报错了`);
      assert.equal(r.count.toast ?? 0, 0, `${who}：还有一趟在路上就弹了提示`);
      calls[1].resolve([{ id: "S1" }]); await settle();
      assert.equal(r.now.loading, false, `${who}：都回来了「在拉」要关`);
      assert.deepEqual(r.now.list, [{ id: "S1" }]); assert.equal(r.now.error, "");
      // 两趟都失败：后一趟回来时报一次
      void load(); void load();
      calls[2].reject(new Error("第一趟坏了")); await settle();
      calls[3].reject(new Error("第二趟也坏了")); await settle();
      assert.equal(r.now.loading, false);
      assert.match(String(r.now.error), /第二趟也坏了/, `${who}：两趟都失败没报`);
      // 悄悄重拉成功：之前的报错清掉
      void load({ silent: true });
      calls[4].resolve([{ id: "S2" }]); await settle();
      assert.equal(r.now.error, "", `${who}：悄悄重拉成功没清掉之前的报错`);
      assert.equal(r.now.loading, false, `${who}：悄悄重拉不该动「在拉」`);
      // 超过上限没拿全：拿到的照样用、话写出来
      void load();
      calls[5].reject(new ListTruncatedError("超过上限，只拿到前 1 票", [{ id: "S3" }])); await settle();
      assert.deepEqual(r.now.list, [{ id: "S3" }]); assert.equal(r.now.error, "超过上限，只拿到前 1 票");
      assert.equal(r.now.loading, false);
      // Q13b 新的一趟先用上了：比它早发、还在路上的不再撑着「在拉」（原来要等它回来，429 重试最坏要一分半）
      void load(); void load();
      assert.equal(r.now.error, "超过上限，只拿到前 1 票", `${who}：员工点重拉时就把原来的报错清了（重拉期间手上还是不全的，屏上会像已经好了，dsh 第 3 轮）`);
      calls[7].resolve([{ id: "S4" }]); await settle();
      assert.equal(r.now.loading, false, `${who}：新的一趟已经用上了，还在等早发的那趟才关「在拉」`);
      assert.deepEqual(r.now.list, [{ id: "S4" }]);
      calls[6].resolve([{ id: "OLD" }]); await settle();
      assert.deepEqual(r.now.list, [{ id: "S4" }], `${who}：早发的那趟晚回来盖掉了新的`);
      // Q13b 悄悄重拉失败：不报、不弹，只记「手上可能是旧的」；用上了一份就清
      void load({ silent: true });
      calls[8].reject(new Error("推送重拉坏了")); await settle();
      assert.equal(r.now.stale, true, `${who}：悄悄重拉失败没记「可能是旧的」`);
      assert.equal(r.now.error, "", `${who}：悄悄重拉失败不该报（10-05 定的）`);
      void load({ silent: true });
      calls[9].resolve([{ id: "S5" }]); await settle();
      assert.equal(r.now.stale, false, `${who}：用上了一份，「可能是旧的」没清`);
      // Q13c 员工点的先失败、推送来的悄悄重拉还在路上：不报、不弹，等它；它成功了就算了
      const toasts = r.count.toast ?? 0;
      void load(); void load({ silent: true });
      calls[10].reject(new Error("员工那趟坏了")); await settle();
      assert.equal(r.now.error, "", `${who}：悄悄那趟还在路上就报错了`);
      assert.equal(r.count.toast ?? 0, toasts, `${who}：悄悄那趟还在路上就弹了提示`);
      assert.equal(r.now.loading, true, `${who}：员工那趟失败了还在等推送那趟救，「在拉」不能先收（粘贴的号会拿旧列表先说没找到）`);
      calls[11].resolve([{ id: "S6" }]); await settle();
      assert.equal(r.now.error, ""); assert.deepEqual(r.now.list, [{ id: "S6" }]);
      assert.equal(r.now.loading, false, `${who}：推送那趟救回来了，「在拉」要收`);
      // 悄悄那趟也失败了：把员工那趟的报错说出来（一次）
      void load(); void load({ silent: true });
      calls[12].reject(new Error("员工那趟又坏了")); await settle();
      assert.equal(r.now.error, "");
      calls[13].reject(new Error("推送那趟也坏了")); await settle();
      assert.match(String(r.now.error), /员工那趟又坏了/, `${who}：两趟都没成，员工那趟的报错没说`);
      if (who !== "整柜") assert.equal((r.count.toast ?? 0) - toasts, 1, `${who}：提示弹了不止一次`);
      // 新的悄悄重拉失败了、更早的员工请求后成功：它不一定带着推送以后的变化，不清「可能是旧的」
      void load(); void load({ silent: true });
      calls[15].reject(new Error("推送坏了")); await settle();
      assert.equal(r.now.stale, true);
      calls[14].resolve([{ id: "S7" }]); await settle();
      assert.equal(r.now.stale, true, `${who}：更早发的成功把「可能是旧的」清了`);
      void load(); calls[16].resolve([{ id: "S8" }]); await settle();
      assert.equal(r.now.stale, false, `${who}：更晚发的成功了还没清`);
      // Q13e 报错原因是空的：也得有一句（原来整句被吞，一张都没拉到时还会说「没有匹配」）
      void load(); calls[17].reject(new Error("")); await settle();
      assert.ok(String(r.now.error ?? "").trim(), `${who}：原因是空的，报错被吞了：${JSON.stringify(r.now.error)}`);
      if (who !== "整柜") assert.ok(!/可派送运单加载失败：可派送运单加载失败/.test(String(r.now.toast)), `${who}：兜底那句跟提示前缀叠成重复话（dsh 第 4 轮）`);
      void load(); calls[18].reject(new Error("   ")); await settle();
      assert.ok(String(r.now.error ?? "").trim(), `${who}：原因只有空格，报错成了一段空白`);
    }

    const orderLoaders: Array<[string, string, string, string, string]> = [
      ["员工", "apps/web/src/app/staff/page.tsx", "const loadLmOrders = async (opts?: { silent?: boolean }) => {", "\n  };", "setLmOrderList"],
      ["管理员", "apps/web/src/app/admin/page.tsx", "const loadLastmileOrders = async (opts?: { silent?: boolean }) => {", "\n  };", "setLmOrders"],
      ["整柜", "apps/web/src/components/fcl/FclContainerWorkbench.tsx", "const loadLmOrders = useCallback(async (opts?: { silent?: boolean }) => {", "}, [lmOrdersGate]);", "setLmOrders"],
    ];
    for (const [who, file, start, end, listSetter] of orderLoaders) {
      const r = recorder(); const calls: Deferred[] = [];
      const fetcher = () => new Promise((resolve, reject) => calls.push({ resolve, reject }));
      const load = snippet(file, start, end, {
        lmOrdersGate: createQueryGate<null>(), lmOrdersTrack: createLoadTracker(),
        apiBaseUrl: () => "", apiRequest: () => fetcher().then((items) => ({ items })), fetchFclLastmileOrders: fetcher,
        [listSetter]: r.setter("list"), setLmOrdersError: r.setter("error"), setLmOrdersLoading: r.setter("loading"),
      });
      void load(); void load();
      calls[0].reject(new Error("第一趟坏了")); await settle();
      assert.equal(r.now.loading, true, `${who}：派送单先回来的失败了就关「在拉」`);
      assert.ok(!r.now.error, `${who}：派送单还有一趟在路上就报错`);
      calls[1].resolve([{ id: "L1" }]); await settle();
      assert.equal(r.now.loading, false); assert.equal(r.now.error, ""); assert.deepEqual(r.now.list, [{ id: "L1" }]);
      void load(); calls[2].reject(new Error("坏了")); await settle();
      assert.match(String(r.now.error), /坏了/, `${who}：派送单只有一趟、失败了没报`);
      // 推送来的悄悄重拉
      void load({ silent: true }); calls[3].reject(new Error("推送重拉也坏了")); await settle();
      if (who === "整柜") assert.match(String(r.now.error), /推送重拉也坏了/, "整柜：推送重拉失败要照样报（原来就报，改成悄悄以后不能吞掉）");
      else assert.match(String(r.now.error), /^坏了$/, `${who}：悄悄重拉失败照旧不报（10-05 定的），手上那句不动`);
      void load({ silent: true }); calls[4].resolve([{ id: "L2" }]); await settle();
      assert.equal(r.now.error, "", `${who}：悄悄重拉成功要清掉报错`);
      assert.equal(r.now.loading, false);
      // 新的一趟先用上了：早发的那趟还在路上也不撑着「在拉」
      void load(); void load();
      calls[6].resolve([{ id: "L3" }]); await settle();
      assert.equal(r.now.loading, false, `${who}：派送单新的一趟已经用上了，还在等早发的那趟`);
      calls[5].resolve([{ id: "OLD" }]); await settle();
      assert.deepEqual(r.now.list, [{ id: "L3" }]);
      // 员工点的先失败、推送那趟还在路上：不报；推送那趟成功了就算了
      void load(); void load({ silent: true });
      calls[7].reject(new Error("员工那趟坏了")); await settle();
      assert.equal(r.now.error, "", `${who}：派送单推送那趟还在路上就报错了`);
      calls[8].resolve([{ id: "L4" }]); await settle();
      assert.equal(r.now.error, ""); assert.deepEqual(r.now.list, [{ id: "L4" }]);
      // 两趟都没成：说
      void load(); void load({ silent: true });
      calls[9].reject(new Error("员工那趟又坏了")); await settle();
      calls[10].reject(new Error("推送那趟也坏了")); await settle();
      assert.match(String(r.now.error), /坏了/, `${who}：派送单两趟都没成没说`);
      // Q13d 更早发的员工那趟还在路上、更晚发的推送那趟先失败，然后员工那趟成功
      void load(); void load({ silent: true });
      calls[12].reject(new Error("推送那趟坏了")); await settle();
      assert.ok(!/推送那趟坏了/.test(String(r.now.error ?? "")), `${who}：更早发的员工那趟还在路上，推送那趟的失败要先压着（Codex 第 6 轮建议）`);
      assert.equal(r.now.loading, true, `${who}：员工那趟还在路上，「在拉」不能收`);
      calls[11].resolve([{ id: "L5" }]); await settle();
      assert.deepEqual(r.now.list, [{ id: "L5" }]);
      if (who === "整柜") assert.match(String(r.now.error), /推送那趟坏了/, "整柜：更晚发的推送那趟失败了，被更早发的成功吞掉（屏上是推送以前的旧列表）");
      else assert.equal(r.now.error, "", `${who}：悄悄那趟失败照旧不报`);
      assert.equal(r.now.loading, false);
      // 员工点重拉：原来的报错先不清（dsh 第 4 轮建议），拉成功才清
      { const i = calls.length; void load(); calls[i].reject(new Error("又坏了")); await settle(); }
      assert.match(String(r.now.error), /又坏了/);
      { const i = calls.length; void load();
        assert.match(String(r.now.error), /又坏了/, `${who}：派送单员工点重拉时就把报错清了（重拉期间屏上像已经好了）`);
        calls[i].resolve([{ id: "LX" }]); await settle(); }
      assert.equal(r.now.error, "", `${who}：派送单重拉成功了没清报错`);
    }

    // 装柜「可选运单」
    {
      const r = recorder(); const ships: Deferred[] = []; const maps: Deferred[] = [];
      const gate = createQueryGate<null>();
      const load = snippet("apps/web/src/app/staff/container-loading/page.tsx", "const loadShipmentList = async () => {", "\n  };", {
        shipmentListGate: gate, shipmentListInflight: { current: 0 },
        fetchStaffShipments: () => new Promise((resolve, reject) => ships.push({ resolve, reject })),
        fetchLoadingShipmentMap: () => new Promise((resolve, reject) => maps.push({ resolve, reject })),
        setAllShipments: r.setter("list"), setShipmentsReady: r.setter("ready"), setShipmentsLoadFailed: r.setter("failed"),
        setLoadedShipments: r.setter("map"), setLoadedChildrenByParent: r.setter("children"),
      }) as unknown as () => Promise<void>;
      // 一打开那趟先失败、推送那趟还在路上：不写「没加载出来」；后一趟成功了就出来
      const a = load(); const b = load();
      ships[0].reject(new Error("网断了")); maps[0].resolve([]);
      await assert.rejects(a, /网断了/, "调用方照旧要拿到报错（操作后的刷新要说刷新失败）");
      await settle();
      assert.notEqual(r.now.failed, true, "推送那趟还在路上就写了「运单没加载出来」");
      ships[1].resolve([{ id: "s1", trackingNo: "A1" }]); maps[1].resolve([]); await b; await settle();
      assert.equal(r.now.ready, true); assert.equal(r.now.failed, false);
      // 只有一趟、失败了：写
      const c = load(); ships[2].reject(new Error("又断了")); maps[2].resolve([]);
      await ok(c); await settle();
      assert.equal(r.now.failed, true, "只有一趟、失败了要写「运单没加载出来」");
      // 成功才作废：先发的成功、后发的失败 —— 先发的照样用上（原来只认最新一次，一直「查询中」）
      const r2 = recorder(); const s2: Deferred[] = []; const m2: Deferred[] = [];
      const load2 = snippet("apps/web/src/app/staff/container-loading/page.tsx", "const loadShipmentList = async () => {", "\n  };", {
        shipmentListGate: createQueryGate<null>(), shipmentListInflight: { current: 0 },
        fetchStaffShipments: () => new Promise((resolve, reject) => s2.push({ resolve, reject })),
        fetchLoadingShipmentMap: () => new Promise((resolve, reject) => m2.push({ resolve, reject })),
        setAllShipments: r2.setter("list"), setShipmentsReady: r2.setter("ready"), setShipmentsLoadFailed: r2.setter("failed"),
        setLoadedShipments: r2.setter("map"), setLoadedChildrenByParent: r2.setter("children"),
      }) as unknown as () => Promise<void>;
      const first = load2(); const second = load2();
      s2[1].reject(new Error("后一趟坏了")); m2[1].resolve([]); await ok(second); await settle();
      s2[0].resolve([{ id: "s9", trackingNo: "Z9" }]); m2[0].resolve([]); await first; await settle();
      assert.equal(r2.now.ready, true, "先发的成功被扔掉了（只认最新一次的老毛病）");
      assert.deepEqual(r2.now.list, [{ id: "s9", trackingNo: "Z9" }]);
    }
  });

  // ---------- Q16 整柜柜子列表 ----------
  await check("Q16 整柜柜子列表：查的时候「查询中」，没拉下来写原因，有条件没查到说「没有匹配的整柜」，都排在「还没有整柜」前面（dsh 第 1 轮）", () => {
    const fcl = read("apps/web/src/components/fcl/FclContainerWorkbench.tsx");
    const block = slice(fcl, "{rows.length === 0 && loading ? (", "<div style={card}>");
    assert.match(block, /\{rows\.length === 0 && loading \? \(\s*<SearchingState description="正在查整柜，马上就好。" \/>\s*\) : rows\.length === 0 && listError \? \(\s*<EmptyStateCard title="整柜列表没加载出来"[^>]*\/>\s*\) : rows\.length === 0 && \(search\.clientId\.trim\(\) \|\| search\.containerNo\.trim\(\) \|\| search\.trackingNo\.trim\(\)\) \? \(\s*<EmptyStateCard title="没有匹配的整柜"[^>]*\/>\s*\) : rows\.length === 0 \? \(\s*<EmptyStateCard title="还没有整柜"/);
    assert.match(fcl, /共 \{rows\.length\} 个整柜\{loading \? <SearchingState variant="inline" as="span" className="fcl-count-searching" \/> : null\}/);
    const loader = slice(fcl, "const loadList = useCallback(async (opts?: { silent?: boolean }) => {", "}, [search, listGate]);");
    assert.match(loader, /setToast\(\(prev\) => \(prev\.startsWith\(LIST_LOAD_FAILED\) \? "" : prev\)\);\s*setListError\(""\);/, "成功了要清掉「没加载出来」");
    assert.match(loader, /&& !listGate\.superseded\(ticket\)\) setListError\(\(e instanceof Error && e\.message\.trim\(\)\) \|\| "请稍后重试"\);/, "没拉下来要记原因（空原因也要有一句）");
    // Q16b 手上有旧结果、这次没查成：条数旁边说清楚 +「重新查询」（dsh 第 2 轮：原来只在页面最底下弹一句）
    assert.match(fcl, /\{listError && !loading \? <span className="shipment-query-stale" role="alert"[^>]*>这次查询没成功（\{listError\.replace\(\/\[。\.\]\\s\*\$\/, ""\)\}），下面还是上一次的结果<button type="button" className="workbench-button"[^>]*onClick=\{\(\) => void loadList\(\)\}>重新查询<\/button><\/span> : null\}/);
    // 一打开就是查询中（第一次在 useEffect 里才发，原来第一帧先写「还没有整柜」）
    assert.match(fcl, /const \[loading, setLoading\] = useState\(true\);/);
    assert.match(fcl, /<EmptyStateCard title="整柜列表没加载出来" description=\{`\$\{listError\.replace\(\/\[。\.\]\\s\*\$\/, ""\)\}。点「查询」再试一次。`\} \/>/);
    assert.match(read("apps/web/src/app/globals.css"), /\.fcl-count-searching \{\s*display: inline-flex;/);
  });

  // ---------- Q15 load-tracker 本身 ----------
  await check("Q15 load-tracker 本身的规矩：员工点的才开在拉；用上了就划掉早发的、作废压着的报错；员工点的失败有别的在路上就压着；悄悄失败只记旧、按号清", async () => {
    const { createLoadTracker } = await import("../apps/web/src/modules/shared/load-tracker");
    let t = createLoadTracker();
    t.start(1, true); t.start(2, false);
    assert.deepEqual(t.failed(1, true, "坏了"), { report: null, stale: false }, "悄悄那趟还在路上：员工点的失败要压着");
    assert.deepEqual(t.end(1), { idle: false, report: null }, "员工点的回来了、但失败压着在等悄悄那趟救：不收在拉、也不说");
    assert.deepEqual(t.applied(2), { fresh: true, idle: true }, "悄悄那趟用上了");
    assert.deepEqual(t.end(2), { idle: true, report: null }, "用上了一份，压着的那句作废");
    t = createLoadTracker();
    t.start(1, true); t.start(2, false);
    t.failed(1, true, "坏了"); t.end(1);
    assert.deepEqual(t.failed(2, false, "推送坏了"), { report: null, stale: true });
    assert.deepEqual(t.end(2), { idle: true, report: "坏了" }, "最后一个也没成：说压着的那句");
    t = createLoadTracker();
    t.start(1, true); t.start(2, true);
    assert.equal(t.applied(2).idle, false, "自己还没回来，不收在拉");
    assert.deepEqual(t.end(2), { idle: true, report: null }, "早发的那趟被划掉了：不用等它");
    t = createLoadTracker();
    t.start(1, true); t.start(2, false);
    t.failed(2, false, "推送坏了"); t.end(2);
    assert.equal(t.applied(1).fresh, false, "比悄悄失败那趟早发的成功：不算最新");
    t.end(1);
    t.start(3, false);
    assert.equal(t.applied(3).fresh, true, "比它晚发的成功：算最新");
    t = createLoadTracker();
    t.start(1, true);
    assert.deepEqual(t.failed(1, true, "坏了"), { report: "坏了", stale: false }, "只有自己：当场说");
    assert.deepEqual(t.end(1), { idle: true, report: null }, "不说第二遍");
    // 更晚发的那次先失败（压着），更早发的后成功：救不了更晚那次，压着的接着压，最后说
    t = createLoadTracker();
    t.start(1, true); t.start(2, true);
    assert.deepEqual(t.failed(2, true, "后一趟坏了"), { report: null, stale: false }, "更早发的还在路上：先压着（Codex 第 6 轮建议）");
    assert.deepEqual(t.end(2), { idle: false, report: null }, "压着、还在等：不说、不收在拉");
    assert.equal(t.applied(1).idle, false, "压着一句、自己还没回来：不收在拉");
    assert.deepEqual(t.end(1), { idle: true, report: "后一趟坏了" }, "更早发的成功救不了更晚发的失败：要说");
    // 两次失败都压着：说最晚发的那次
    t = createLoadTracker();
    t.start(1, true); t.start(2, true); t.start(3, false);
    t.failed(2, true, "第二趟坏了"); t.end(2);
    t.failed(1, true, "第一趟坏了"); t.end(1);
    t.failed(3, false, "推送坏了");
    assert.deepEqual(t.end(3), { idle: true, report: "第二趟坏了" });
  });

  // ---------- Q14 apiRequest 真跑 ----------
  await check("Q14 apiRequest 真跑（假计时器 + 假请求）：429 等 2 秒、4 秒再试；一直 429 最后报错；挂住 30 秒超时报「请求超时」—— 派送单最坏一分半一定有个结果，「在拉」不会永远挂着", async () => {
    const rt = createRuntime();
    const timers: Array<{ id: number; fn: () => void; ms: number; done: boolean }> = []; let tid = 0;
    const setT = (fn: () => void, ms = 0) => { const t = { id: ++tid, fn, ms, done: false }; timers.push(t); return t.id; };
    const clearT = (id: number) => { const t = timers.find((x) => x.id === id); if (t) t.done = true; };
    const fire = (ms: number) => { const t = timers.find((x) => !x.done && x.ms === ms); assert.ok(t, `没有 ${ms} 毫秒的计时器：${timers.filter((x) => !x.done).map((x) => x.ms).join(",")}`); t.done = true; t.fn(); };
    type Call = { url: string; init: any; resolve: (r: Response) => void; reject: (e: unknown) => void };
    const calls: Call[] = [];
    const fakeFetch = (url: string, init: any) => new Promise<Response>((resolve, reject) => {
      calls.push({ url, init, resolve, reject });
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    });
    const core = loadModule("apps/web/src/services/core-api.ts", {
      fetch: fakeFetch, setTimeout: setT, clearTimeout: clearT, AbortController, Response, Headers, Request, URL, URLSearchParams, TextEncoder, Blob,
      window: { location: { href: "", pathname: "/staff" }, dispatchEvent() {}, addEventListener() {} }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    }, rt.react, (name) => {
      if (name.endsWith("auth/auth-session")) return { getOptionalSession: () => ({ token: "t" }), clearAuthSession() {}, clearClientOrderCaches() {} };
      if (name.endsWith("data-sanity/sanity-fetch")) return { handleSanityConfirm: async (res: Response) => res };
      return undefined;
    });
    const ok200 = (data: unknown) => new Response(JSON.stringify({ code: "OK", data }), { status: 200, headers: { "Content-Type": "application/json" } });
    const busy = () => new Response(JSON.stringify({ code: "RATE_LIMITED", message: "请求太频繁" }), { status: 429, headers: { "Content-Type": "application/json" } });
    const tickN = async () => { for (let i = 0; i < 6; i++) await tick(); };
    // 一、429 → 等 2 秒 → 429 → 等 4 秒 → 成功
    let p1 = core.apiRequest("/admin/lastmile/orders", { method: "GET" });
    await tickN(); calls[0].resolve(busy()); await tickN();
    fire(2000); await tickN();
    assert.equal(calls.length, 2, "429 以后没等 2 秒再试");
    calls[1].resolve(busy()); await tickN();
    fire(4000); await tickN();
    assert.equal(calls.length, 3, "第二次 429 以后没等 4 秒再试");
    calls[2].resolve(ok200({ items: [{ id: "L1" }] }));
    assert.deepEqual(await p1, { items: [{ id: "L1" }] });
    // 二、一直 429：第三次照样回来，报错（不会无限重试）
    const p2 = core.apiRequest("/admin/lastmile/orders", { method: "GET" }).then(() => "成功了？", (e: Error) => e.message);
    await tickN(); calls[3].resolve(busy()); await tickN(); fire(2000); await tickN();
    calls[4].resolve(busy()); await tickN(); fire(4000); await tickN();
    calls[5].resolve(busy());
    assert.match(String(await p2), /请求太频繁|请求没有成功/, "一直 429 最后没报错");
    assert.equal(calls.length, 6, "一直 429 不该再发第四次");
    // 三、挂住不回：30 秒到点就断，报「请求超时」
    const p3 = core.apiRequest("/admin/lastmile/orders", { method: "GET" }).then(() => "成功了？", (e: Error) => e.message);
    await tickN();
    assert.equal(calls.length, 7);
    fire(30_000);
    assert.equal(await p3, "请求超时，请检查网络后重试");
    void p1;
  });

  console.log(`\n${passed} 项通过，${failed} 项失败`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
