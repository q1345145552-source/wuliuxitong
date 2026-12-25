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
 *   Q7 员工端 / 管理员端运单列表：没拉到过放「查询中」，第一次就没拉下来写「没加载出来」，都排在「暂无运单数据」前面
 *   Q8 客户端运单查询：没查到过、查询中且手上是空的都是「查询中」；手上有旧结果时条数后面跟「查询中」；底下那张重复的「无匹配订单」去掉了
 *   Q9 装柜「选运单」、预装清单（列表 + 找能放的运单）：没拉到 / 还在查放「查询中」；泰语词条两边都有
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
    const ui = mountWorkspace({ shipmentsLoading: true });
    ui.openCreate();
    let pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("正在加载可派送运单") && !pick.includes("没有匹配"), `一张还没拉到：${pick}`);
    assert.ok(ui.searching(), "要带动画");
    // 手上有旧的一份、正在重拉（点搜索框会重拉）：搜个旧单子里没有的号
    ui.setProps({ lmShipments: [ship("S1")] });
    ui.searchShipments("S9");
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("查询中") && !pick.includes("没有匹配的可派送运单"), `还在拉就说没有匹配：${pick}`);
    ui.setProps({ shipmentsLoading: false, lmShipments: [ship("S1"), ship("S9")] });
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("S9") && !pick.includes("查询中"), `拉完应该搜到 S9：${pick}`);
    ui.searchShipments("S77");
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("没有匹配的可派送运单") && !pick.includes("查询中"), `拉完真没有要照说：${pick}`);
    // 手上有的照样列着（还在拉也不藏）
    ui.setProps({ shipmentsLoading: true });
    ui.searchShipments("S1");
    pick = ui.textOf(ui.picker());
    assert.ok(pick.includes("S1") && !pick.includes("查询中"), `手上搜得到的就照样列：${pick}`);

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
  await check("Q7 员工端 / 管理员端运单列表：没拉到过放「查询中」，第一次就没拉下来写「没加载出来」，都排在「暂无运单数据」前面", () => {
    const staff = read("apps/web/src/app/staff/page.tsx");
    const block = slice(staff, "{!shipmentsReady ? (", "没有匹配结果");
    assert.match(block, /shipmentsLoadFailed\s*\?\s*<EmptyStateCard title="运单列表没加载出来"[^>]*\/>\s*:\s*<SearchingState description="运单还在加载，加载完马上显示结果。" \/>\s*\) : shipments\.length === 0 \? \(\s*<EmptyStateCard title="暂无运单数据"/, "员工端顺序不对");
    // 拉到了才算：跟写列表同一处；第一次没拉下来记一笔
    assert.match(staff, /shownShipmentItemsRef\.current = shipmentItems;\s*setShipments\(shipmentItems\.filter\(s => !s\.parentTrackingNo\)\);\s*setShipmentsReady\(true\);\s*setShipmentsLoadFailed\(false\);/);
    assert.match(slice(staff, "    loadPageData()\n      .catch((error) => {", "});"), /setShipmentsLoadFailed\(true\)/);

    const admin = read("apps/web/src/app/admin/page.tsx");
    const ab = slice(admin, "{!ordersLoaded ? (", "没有匹配结果");
    assert.match(ab, /ordersError\s*\?\s*<EmptyStateCard title="运单列表没拉下来" description="稍后会自动重试，也可以刷新一下页面。" \/>\s*:\s*<SearchingState description="运单还在加载，加载完马上显示结果。" \/>\s*\) : orderList\.length === 0 \? \(\s*<EmptyStateCard title="暂无运单数据"/, "管理员端顺序不对");
    // ordersLoaded / ordersError 是列表加载器写的（成功开、失败记）
    assert.match(admin, /setOrderList\(list\);\s*setOrdersLoaded\(true\);\s*setOrdersError\(false\);/);
  });

  // ---------- Q8 ----------
  await check("Q8 客户端运单查询：没查到过、查询中且手上是空的都是「查询中」；手上有旧结果时条数后面跟「查询中」；底下那张重复的「无匹配订单」去掉了", () => {
    const client = read("apps/web/src/app/client/page.tsx");
    const top = slice(client, "{!hasQueried ? (", "<div className=\"shipment-results\">{exportPanel}</div>");
    assert.match(top, /\{!hasQueried \? \(\s*<SearchingState description=\{queryMode === "all" \? "正在为你加载“全部订单”，你也可调整条件后点击“执行查询”。" : "正在加载这一组运单，马上就好。"\} \/>\s*\) : queriedOrders\.length === 0 && loading \? \(\s*<SearchingState description="正在按你的条件查，马上就好。" \/>\s*\) : queriedOrders\.length === 0 \? \(\s*<>\s*<EmptyStateCard title="无匹配订单"/);
    assert.equal(client.split('title="无匹配订单"').length - 1, 1, "「无匹配订单」只该剩一张（原来底下还叠一张）");
    assert.match(client, /共 \{queriedOrders\.length\} 条 · 第 \{currentPage\}\/\{totalPages\} 页\{loading \? <SearchingState variant="inline" as="span" live=\{false\} \/> : null\}<\/span>/);
    // loading 只给客户自己点的查询（执行查询、切分组）开，10 秒轮询不开（不然表格底下一直闪查询中）
    const opens = client.split("setLoading(true)").length - 1;
    assert.equal(opens, 2, "客户页 setLoading(true) 只该在「执行查询」「切分组」两处");
    assert.ok(slice(client, "const runOrderQuery = async () => {", "const handleOrderSearchKeyDown").includes("setLoading(true)"));
    assert.ok(slice(client, "const changeQueryMode = (mode: ShipmentGroupFilter) => {", ".then((orders) => {").includes("setLoading(true)"));
    assert.ok(!slice(client, "silentOrderRefreshRef.current = async (isStillWanted) => {", "/* 主页、预报单这两栏").includes("setLoading(true)"), "轮询不该开查询中");
  });

  // ---------- Q9 ----------
  await check("Q9 装柜「选运单」、预装清单（列表 + 找能放的运单）：没拉到 / 还在查放「查询中」；泰语词条两边都有", () => {
    const cl = read("apps/web/src/app/staff/container-loading/page.tsx");
    const pickBlock = slice(cl, "{!shipmentsReady ? (", "filteredShipments.map(");
    before(pickBlock, "shipmentsLoadFailed ?", "t(\"clNoMatch\")", "装柜：没拉到的判断要在「暂无匹配运单」前面");
    assert.match(pickBlock, /<SearchingState variant="inline" center title=\{t\("clSearching"\)\} className="cl-ship-searching" \/>/);
    assert.match(pickBlock, /onClick=\{retryShipmentList\}[\s\S]*\{t\("clRetry"\)\}/, "没拉下来要能重试");
    assert.match(cl, /setAllShipments\([^\n]+\);\s*setShipmentsReady\(true\);\s*setShipmentsLoadFailed\(false\);/);
    assert.match(cl, /useEffect\(\(\) => \{\s*loadShipmentList\(\)\.catch\(\(\) => setShipmentsLoadFailed\(true\)\);\s*\}, \[\]\);/);

    const pl = read("apps/web/src/components/staff/ContainerPreloads.tsx");
    assert.match(pl, /\{shownFilter !== filter \? \(\s*listError \? null : <SearchingState variant="inline" center title=\{t\("plSearching"\)\} className=\{s\.empty\} \/>\s*\) : list\.length === 0 \? \(/);
    assert.match(slice(pl, "const loadList = useCallback(async (silent = false) => {", "}, [listGate]);"), /if \(!listGate\.accept\(ticket, filterRef\.current\)\) return;\s*setList\(data\.items\);\s*setTotal\(data\.total\);\s*setShownFilter\(cond\);/);
    const lc = slice(pl, "const loadCands = async (query = candQuery, quiet = false) => {", "\n  };");
    assert.match(lc, /setCandSearching\(!quiet\);/);
    assert.match(lc, /finally \{\s*if \(mine\(\)\) setCandSearching\(false\);\s*\}/);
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

  console.log(`\n${passed} 项通过，${failed} 项失败`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
