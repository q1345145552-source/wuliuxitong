/**
 * 代理「运单」页（/agent#shipments，apps/web/src/components/agent/AgentShipments.tsx）的「真跑」行为测试
 * （2026-12-01 老板「代理功能好像没分仓库」→ 加仓库；Codex + dsh 审查第 2 轮两家同一条必须修）。
 *
 * 做法照 test-client-balance-page-behavior：极简「假 React」把**仓库里的真页面**跑起来，直接调元素上的 onClick / onChange。
 * 页面、agent-ui 的 useAgentLoad（含 realtime/yield-guard）、staff/utils、shared-types、beijing-date 都是真代码；
 * isStaleWarehouseBackend、knownPackageCount 从各自文件里抽真函数（那两个文件的其余 import 在这里加载不了）。
 * 只换掉：接口（fetchAgentShipments / fetchAgentShipmentExportData 改成手动放行的假请求）、实时推送（记下 refresh 手动触发）、
 * 轨迹弹窗、xlsx（记下写了什么）、三个纯展示组件（EmptyStateCard / ShipmentExportPanel / ExportConditionFields 不执行，只看它们拿到的 props）。
 *
 * 钉住的（每条把修复改回去就红）：
 *   A1 换条件（仓库）等新结果时：表格不摆上一个条件的单，只「加载中」；不误报「请刷新页面」「没有运单」；两个客户下拉都不变空
 *   A2 换条件取数失败：只报错 + 重试，不摆上一个条件的单、不说「没有运单」；重试成功才显示；清空条件后没取到也一样
 *   A3 连着换两次条件（仓库、再点「在途」），先发的晚回来：不显示
 *   A4 实时推送悄悄重拉（同一个条件）：等的时候、失败了都照旧显示手上的、不开加载中不报错；成功了换新的
 *   A5 旧后台（回包没有 appliedWarehouseId）：不选仓照常显示；选了仓先没取到只报错，取到了不显示、写「请刷新页面」（附「选回全部仓库」）
 *   A8 后台说按的不是选的这个仓（说没筛 / 说的别的仓）：也不显示、叫刷新；对上了照常（审查第 3 轮加固）
 *   A6 翻页：等的时候不摆上一页、不清勾选；换仓：回第 1 页、清掉勾选
 *   A7 导出：带上列表选的仓、真传给后端；旧后台 / 后台说的仓对不上都不写文件、提示刷新；新后台写文件，「所属仓库」是中文仓名
 *   A9 手机上一单一块（12-02 合进手机卡顿那次）：卡片第一行灰字「仓库 · 到仓 日期 · 货型」、换仓等结果时不摆旧卡片、行里没仓不写
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

// ---------- 极简假 React（照 test-client-balance-page-behavior，只画一层组件：页面自己） ----------
let hooks: any[] = [];
let idx = 0;
let dirty = false;
let tree: any = null;
let Comp: ((p: any) => any) | null = null;
let pendingEffects: Array<() => void> = [];
function depsChanged(a: unknown[] | undefined, b: unknown[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return true;
  return a.some((x, i) => !Object.is(x, b[i]));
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
  useEffect(fn: any, deps?: unknown[]) {
    const i = idx++;
    const h = hooks[i];
    if (!h || depsChanged(h.deps, deps)) {
      const prevCleanup = h?.cleanup;
      hooks[i] = { deps, cleanup: undefined };
      const store = hooks;
      pendingEffects.push(() => {
        if (typeof prevCleanup === "function") prevCleanup();
        store[i].cleanup = fn();
      });
    }
  },
};
const jsxRuntime = {
  jsx: (type: any, props: any, key?: any) => ({ type, props, key }),
  jsxs: (type: any, props: any, key?: any) => ({ type, props, key }),
  Fragment: "Fragment",
};
function renderOnce() {
  dirty = false;
  idx = 0;
  tree = Comp!({});
  const eff = pendingEffects; pendingEffects = [];
  eff.forEach((f) => f());
}
function flush() {
  let n = 0;
  while (dirty) { renderOnce(); if (++n > 50) throw new Error("render loop"); }
}
function mount(c: (p: any) => any) {
  hooks = []; pendingEffects = []; Comp = c;
  renderOnce();
  flush();
}
function unmount() {
  for (const h of hooks) if (h && typeof h.cleanup === "function") h.cleanup();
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
async function settle() { for (let i = 0; i < 30; i++) await Promise.resolve(); flush(); }

// ---------- 从文件里只抽一个顶层函数编译来调（那个文件别的 import 在这里加载不了时用） ----------
const ROOT = process.cwd();
const SRC = path.join(ROOT, "apps/web/src");
function loadFunction(abs: string, name: string): (...args: any[]) => any {
  const sf = ts.createSourceFile(abs, fs.readFileSync(abs, "utf8"), ts.ScriptTarget.Latest, true, abs.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let text = "";
  sf.forEachChild((node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) text = node.getText(sf).replace(/^export\s+/, "");
  });
  assert.ok(text, `${abs} 里找不到函数 ${name}`);
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return vm.runInNewContext(`${js}\n${name}`, {});
}

// ---------- 假接口、假推送、假 xlsx、展示组件占位 ----------
type Call = { fn: string; args: any[]; resolve: (v: any) => void; reject: (e: any) => void };
const calls: Call[] = [];
const pending = (fn: string) => (...args: any[]) => new Promise((resolve, reject) => { calls.push({ fn, args, resolve, reject }); });
const lastCall = (fn: string): Call => {
  const c = [...calls].reverse().find((x) => x.fn === fn);
  assert.ok(c, `没发 ${fn} 请求`);
  return c!;
};
const countCalls = (fn: string) => calls.filter((x) => x.fn === fn).length;
let liveRefresh: (() => unknown) | null = null;
const written: Array<{ name: string; rows: any[] }> = [];
const EmptyStub = (props: any) => ({ type: "empty-stub", props });
const PanelStub = (props: any) => ({ type: "panel-stub", props });
const FieldsStub = (props: any) => ({ type: "fields-stub", props });
/** 手机上一单一块（12-02 合进手机卡顿那次带进来的）：占位只记它拿到的 rows；手机 / 电脑由 phoneMode 切（真的 useIsPhone 要看浏览器窗口宽度） */
const PhoneListStub = (props: any) => ({ type: "phone-list-stub", props });
let phoneMode = false;

const OVERRIDES: Record<string, any> = {
  [path.join(SRC, "services/agent-api.ts")]: {
    __esModule: true,
    fetchAgentShipments: pending("list"),
    fetchAgentShipmentExportData: pending("export"),
    isStaleWarehouseBackend: loadFunction(path.join(SRC, "services/agent-api.ts"), "isStaleWarehouseBackend"),
  },
  [path.join(SRC, "modules/realtime/useRealtime.ts")]: { __esModule: true, useLiveRefresh: (o: { refresh: () => unknown }) => { liveRefresh = o.refresh; } },
  [path.join(SRC, "modules/shipment/ShipmentTrackModal.tsx")]: { __esModule: true, openShipmentTrack: () => undefined },
  [path.join(SRC, "modules/shipment/ShipmentTableGrid.tsx")]: {
    __esModule: true,
    knownPackageCount: loadFunction(path.join(SRC, "modules/shipment/ShipmentTableGrid.tsx"), "knownPackageCount"),
  },
  [path.join(SRC, "modules/layout/EmptyStateCard.tsx")]: { __esModule: true, default: EmptyStub },
  [path.join(SRC, "modules/shipment/ShipmentExportPanel.tsx")]: { __esModule: true, default: PanelStub },
  [path.join(SRC, "modules/shipment/ExportConditionFields.tsx")]: { __esModule: true, default: FieldsStub },
  [path.join(SRC, "modules/layout/useIsPhone.ts")]: { __esModule: true, useIsPhone: () => phoneMode },
  [path.join(SRC, "modules/shipment/ShipmentPhoneList.tsx")]: { __esModule: true, default: PhoneListStub },
  xlsx: {
    __esModule: true,
    utils: {
      json_to_sheet: (rows: any[]) => ({ rows }),
      book_new: () => ({ sheets: [] as any[] }),
      book_append_sheet: (wb: { sheets: any[] }, ws: any) => { wb.sheets.push(ws); },
    },
    writeFile: (wb: { sheets: Array<{ rows: any[] }> }, name: string) => { written.push({ name, rows: wb.sheets[0].rows }); },
  },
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

const agentUi = loadModule(path.join(SRC, "components/agent/agent-ui.tsx"));
const AgentShipments = loadModule(path.join(SRC, "components/agent/AgentShipments.tsx")).default;

// ---------- 假数据 ----------
const CLIENTS = [{ clientId: "ZZK01", name: "测试客户一" }, { clientId: "ZZK02", name: "测试客户二" }];
const row = (id: string, trackingNo: string, warehouseId: string) => ({
  id, clientId: "ZZK01", clientName: "测试客户一", orderNo: null, approvalStatus: "approved", shipmentId: `s_${id}`, trackingNo,
  currentStatus: "loaded", statusGroup: "transit", itemName: "货", productNames: "货", productQuantity: 1, packageCount: 2, packageUnit: "box",
  weightKg: 1, volumeM3: 0.1, totalWeightKg: 1, totalVolumeM3: 0.1, lengthCm: null, widthCm: null, heightCm: null, transportMode: "sea",
  domesticTrackingNo: null, cargoType: "normal", shipDate: "2026-11-20", warehouseId, receiverNameTh: "", receiverPhoneTh: "", receiverAddressTh: "",
  products: [], createdAt: "2026-11-20T00:00:00.000Z", updatedAt: "2026-11-20T00:00:00.000Z",
});
const YW1 = row("o1", "YW1", "wh_yiwu_01");
const SZ1 = row("o2", "SZ1", "wh_shenzhen_01");
const SZ2 = row("o3", "SZ2", "wh_shenzhen_01");
const GZ1 = row("o4", "GZ1", "wh_guangzhou_01");
const ALL = [YW1, SZ1, SZ2, GZ1];
/** 新后台的回包：带 appliedWarehouseId */
const reply = (items: any[], appliedWarehouseId: string | null, extra: Record<string, unknown> = {}) =>
  ({ items, page: 1, pageSize: 50, total: items.length, clients: CLIENTS, appliedWarehouseId, ...extra });
/** 旧后台的回包：没有 appliedWarehouseId（也不认仓库，给的是全部仓的） */
const oldReply = (items: any[]) => ({ items, page: 1, pageSize: 50, total: items.length, clients: CLIENTS });

// ---------- 看页面 ----------
const shownIds = () => findAll((n) => n.type === "tr" && n.key != null).map((n) => String(n.key));
const loadState = () => findAll((n) => n.type === agentUi.LoadState)[0]?.props;
const emptyTitles = () => findAll((n) => n.type === EmptyStub).map((n) => n.props.title);
const selectWith = (label: string) => findAll((n) => n.type === "select" && textOf(n).includes(label))[0];
const buttons = (label: string) => findAll((n) => n.type === "button" && textOf(n) === label);
const pickWarehouse = async (value: string) => { selectWith("全部仓库").props.onChange({ target: { value } }); flush(); await settle(); };

let failures = 0;
async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`  ✅ ${name}`);
  } catch (e) {
    failures++;
    console.log(`  ❌ ${name}\n     ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n     ")}`);
  }
}

(async () => {
  console.log("代理「运单」页真跑（换条件 / 失败 / 旧后台 / 翻页 / 导出）");

  // 同一个页面从头连着走 A1～A4（跟人真用一样）
  mount(AgentShipments);
  await settle();

  await check("A1 换仓等新结果时：不摆上一个条件的单，只加载中；不说「没有运单」「请刷新页面」；两个客户下拉都不变空；回来了只显示这个仓的", async () => {
    const first = lastCall("list");
    assert.deepEqual(first.args[0], { page: 1, pageSize: 50, statusGroup: "all" });
    assert.deepEqual(shownIds(), [], "第一次还没回来");
    first.resolve(reply(ALL, null));
    await settle();
    assert.deepEqual(shownIds(), ["o1", "o2", "o3", "o4"]);
    await pickWarehouse("wh_shenzhen_01");
    const c = lastCall("list");
    assert.equal(c.args[0].warehouseId, "wh_shenzhen_01");
    assert.equal(c.args[0].page, 1);
    assert.deepEqual(shownIds(), [], "等深圳仓的结果时，不许还摆着全部仓库那 4 张");
    assert.equal(loadState().loading, true);
    assert.deepEqual(emptyTitles(), [], "等的时候不说「没有运单」「请刷新页面」");
    assert.ok(textOf(selectWith("全部客户")).includes("ZZK02"), "客户下拉不许变空");
    // 导出弹窗那个客户下拉也是（dsh 审查第 3 轮：只查了查询那排的）
    const exportClient = findAll((n) => n.type === FieldsStub)[0].props.common.find((f: any) => f.key === "clientId");
    assert.ok(exportClient.options.some((o: any) => o.value === "ZZK02"), "导出弹窗的客户下拉也不许变空");
    c.resolve(reply([SZ1, SZ2], "wh_shenzhen_01"));
    await settle();
    assert.deepEqual(shownIds(), ["o2", "o3"]);
    assert.equal(loadState().loading, false);
  });

  await check("A2 换仓没取到：只报错 + 重试，不摆上一个仓的单、不说「没有运单」；重试成功才显示；清空条件后没取到也一样", async () => {
    await pickWarehouse("wh_guangzhou_01");
    lastCall("list").reject(new Error("网断了"));
    await settle();
    assert.equal(loadState().error, "网断了");
    assert.deepEqual(shownIds(), [], "没取到广州仓：不许还摆着深圳那 2 张（下拉已经是广州仓）");
    assert.deepEqual(emptyTitles(), [], "没取到不等于没有运单");
    loadState().onRetry();
    flush();
    await settle();
    const retry = lastCall("list");
    assert.equal(retry.args[0].warehouseId, "wh_guangzhou_01");
    retry.resolve(reply([GZ1], "wh_guangzhou_01"));
    await settle();
    assert.deepEqual(shownIds(), ["o4"]);
    assert.equal(loadState().error, "");
    buttons("清空条件")[0].props.onClick();
    flush();
    await settle();
    const cleared = lastCall("list");
    assert.equal(cleared.args[0].warehouseId, undefined, "清空条件把仓库也清了");
    cleared.reject(new Error("超时"));
    await settle();
    assert.deepEqual(shownIds(), [], "清空条件后没取到：不许还摆着广州那张");
    assert.equal(selectWith("全部仓库").props.value, "");
  });

  await check("A3 连着换两次条件（选深圳仓、再点「在途」）：先发的晚回来不显示，只认对得上现在条件的", async () => {
    await pickWarehouse("wh_shenzhen_01");
    const first = lastCall("list");
    buttons("在途")[0].props.onClick();
    flush();
    await settle();
    const second = lastCall("list");
    assert.equal(second.args[0].warehouseId, "wh_shenzhen_01");
    assert.equal(second.args[0].statusGroup, "transit");
    second.resolve(reply([SZ2], "wh_shenzhen_01"));
    await settle();
    assert.deepEqual(shownIds(), ["o3"]);
    first.resolve(reply([SZ1, SZ2], "wh_shenzhen_01"));
    await settle();
    assert.deepEqual(shownIds(), ["o3"], "先发的晚回来不许盖掉");
  });

  await check("A4 实时推送悄悄重拉（同一个条件）：等的时候、失败了都照旧显示手上的，不开加载中不报错；成功了换新的", async () => {
    assert.ok(liveRefresh, "页面没接实时推送");
    const before = countCalls("list");
    void liveRefresh!();
    await settle();
    assert.equal(countCalls("list"), before + 1);
    const c = lastCall("list");
    assert.equal(c.args[0].statusGroup, "transit");
    assert.equal(c.args[0].warehouseId, "wh_shenzhen_01");
    assert.deepEqual(shownIds(), ["o3"], "悄悄重拉还没回：同一个条件，照旧显示");
    assert.equal(loadState().loading, false, "悄悄重拉不开加载中");
    c.reject(new Error("推送重拉失败"));
    await settle();
    assert.deepEqual(shownIds(), ["o3"], "悄悄重拉失败：接着显示手上的");
    assert.equal(loadState().error, "", "悄悄重拉失败不报错");
    void liveRefresh!();
    await settle();
    lastCall("list").resolve(reply([SZ1, SZ2], "wh_shenzhen_01"));
    await settle();
    assert.deepEqual(shownIds(), ["o2", "o3"]);
  });
  unmount();

  await check("A5 旧后台（回包没有 appliedWarehouseId）：不选仓照常显示；选了仓先没取到只报错，取到了不显示它给的全部仓的单、写「请刷新页面」并说选回全部仓库", async () => {
    mount(AgentShipments);
    await settle();
    lastCall("list").resolve(oldReply(ALL));
    await settle();
    assert.deepEqual(shownIds(), ["o1", "o2", "o3", "o4"], "不选仓：旧后台照常显示");
    assert.deepEqual(emptyTitles(), []);
    await pickWarehouse("wh_shenzhen_01");
    assert.deepEqual(emptyTitles(), [], "还没回来时不叫刷新");
    // 先没取到（dsh 审查第 3 轮）：只报错，不叫刷新、不说没有运单、不摆不选仓时那 4 张
    lastCall("list").reject(new Error("网断了"));
    await settle();
    assert.equal(loadState().error, "网断了");
    assert.deepEqual(shownIds(), []);
    assert.deepEqual(emptyTitles(), [], "没取到时只报错，不叫刷新也不说没有运单");
    loadState().onRetry();
    flush();
    await settle();
    lastCall("list").resolve(oldReply(ALL));
    await settle();
    assert.deepEqual(shownIds(), [], "旧后台给的是全部仓的单，不许当深圳仓的显示");
    assert.deepEqual(emptyTitles(), ["请刷新页面"]);
    const tip = String(findAll((n) => n.type === EmptyStub)[0].props.description);
    assert.ok(tip.includes("刷新") && tip.includes("全部仓库"), `提示要说先刷新、刷新后还这样就选回全部仓库：${tip}`);
    unmount();
  });

  await check("A8 后台说按的不是选的这个仓（说没筛 / 说的别的仓）：也不显示、叫刷新；对上了照常（审查第 3 轮加固）", async () => {
    mount(AgentShipments);
    await settle();
    lastCall("list").resolve(reply(ALL, null));
    await settle();
    await pickWarehouse("wh_shenzhen_01");
    lastCall("list").resolve(reply(ALL, null));
    await settle();
    assert.deepEqual(shownIds(), [], "选了深圳仓、后台说没筛：回来的是全部仓的");
    assert.deepEqual(emptyTitles(), ["请刷新页面"]);
    await pickWarehouse("wh_guangzhou_01");
    lastCall("list").resolve(reply([SZ1], "wh_shenzhen_01"));
    await settle();
    assert.deepEqual(shownIds(), [], "选了广州仓、后台说按的深圳：不是这个仓的单");
    assert.deepEqual(emptyTitles(), ["请刷新页面"]);
    await pickWarehouse("wh_yiwu_01");
    lastCall("list").resolve(reply([YW1], "wh_yiwu_01"));
    await settle();
    assert.deepEqual(shownIds(), ["o1"]);
    assert.deepEqual(emptyTitles(), []);
    unmount();
  });

  await check("A6 翻页：等的时候不摆上一页、不清勾选；换仓：回第 1 页、清掉勾选", async () => {
    mount(AgentShipments);
    await settle();
    lastCall("list").resolve(reply([YW1, SZ1], null, { total: 60 }));
    await settle();
    const box = findAll((n) => n.type === "input" && n.props["aria-label"] === "勾选 YW1")[0];
    box.props.onChange();
    flush();
    assert.ok(textOf(tree).includes("已勾选 1 条"));
    findAll((n) => n.type === agentUi.Pager)[0].props.onPage(2);
    flush();
    await settle();
    const p2 = lastCall("list");
    assert.equal(p2.args[0].page, 2);
    assert.deepEqual(shownIds(), [], "等第 2 页时不许摆第 1 页");
    assert.ok(textOf(tree).includes("已勾选 1 条"), "翻页不清勾选（原来就这样）");
    p2.resolve(reply([SZ2], null, { page: 2, total: 60 }));
    await settle();
    assert.deepEqual(shownIds(), ["o3"]);
    await pickWarehouse("wh_yiwu_01");
    const c = lastCall("list");
    assert.equal(c.args[0].page, 1, "换仓回第 1 页");
    assert.equal(c.args[0].warehouseId, "wh_yiwu_01");
    assert.ok(!textOf(tree).includes("已勾选"), "换仓要清掉勾选（别把别的仓勾的单带进导出）");
    c.resolve(reply([YW1], "wh_yiwu_01"));
    await settle();
    assert.deepEqual(shownIds(), ["o1"]);
  });

  await check("A7 导出：带上列表选的仓、真传给后端；旧后台 / 后台说的仓对不上都不写文件、提示刷新（附选回全部）；新后台写文件，「所属仓库」是中文仓名", async () => {
    findAll((n) => n.type === PanelStub)[0].props.onOpen();
    flush();
    assert.equal(findAll((n) => n.type === FieldsStub)[0].props.value.warehouseId, "wh_yiwu_01", "打开导出带上列表选的仓");
    const exportButton = () => buttons("导出 Excel")[0];
    exportButton().props.onClick();
    flush();
    await settle();
    let e = lastCall("export");
    assert.equal(e.args[0].warehouseId, "wh_yiwu_01");
    e.resolve({ items: [YW1, SZ1], total: 2 });
    await settle();
    assert.equal(written.length, 0, "旧后台没按仓筛：不许写文件");
    assert.ok(textOf(tree).includes("按仓库导出要先刷新"), "要提示刷新");
    assert.ok(textOf(tree).includes("先把仓库选回「全部」再导"), "刷新后还这样怎么办也要说（dsh 审查第 3 轮）");
    exportButton().props.onClick();
    flush();
    await settle();
    lastCall("export").resolve({ items: [YW1, SZ1], total: 2, appliedWarehouseId: null });
    await settle();
    assert.equal(written.length, 0, "后台说没按仓筛（值对不上）：也不许写文件");
    exportButton().props.onClick();
    flush();
    await settle();
    e = lastCall("export");
    e.resolve({ items: [YW1], total: 1, appliedWarehouseId: "wh_yiwu_01" });
    await settle();
    assert.equal(written.length, 1);
    assert.equal(written[0].rows[0]["所属仓库"], "义乌仓");
    assert.deepEqual(Object.keys(written[0].rows[0]).slice(14, 16), ["所属仓库", "到仓日期"], "「所属仓库」在到仓日期前面");
    // 创建 / 更新时间写北京时间（2026-12-02 老板「要」：原来原样写接口时间串 2026-11-20T00:00:00.000Z，比北京时间慢 8 小时）
    assert.deepEqual([written[0].rows[0]["创建时间"], written[0].rows[0]["更新时间"]], ["2026-11-20 08:00", "2026-11-20 08:00"], "代理导出的时间不是北京时间");
    assert.ok(textOf(tree).includes("已导出 1 条"));
    unmount();
  });

  await check("A9 手机上一单一块（12-02 合进手机卡顿那次时补的仓库）：卡片第一行灰字「仓库 · 到仓 日期 · 货型」；换仓等结果时不摆上一个仓的卡片；行里没仓就不写", async () => {
    phoneMode = true;
    try {
      mount(AgentShipments);
      await settle();
      lastCall("list").resolve(reply([SZ1, YW1], null));
      await settle();
      const list = () => findAll((n) => n.type === PhoneListStub)[0];
      assert.ok(list(), "手机上要用一单一块");
      assert.equal(findAll((n) => n.type === "table").length, 0, "手机上不画那张大表");
      const firstLine = (id: string) => String(list().props.rows.find((r: any) => r.id === id).meta).split("\n")[0];
      assert.equal(firstLine("o2"), "深圳仓 · 到仓 2026-11-20 · 普货");
      assert.equal(firstLine("o1"), "义乌仓 · 到仓 2026-11-20 · 普货");
      await pickWarehouse("wh_shenzhen_01");
      assert.equal(list(), undefined, "等深圳仓的结果时，手机上也不许摆着刚才那两张");
      lastCall("list").resolve(reply([SZ1], "wh_shenzhen_01"));
      await settle();
      assert.deepEqual(list().props.rows.map((r: any) => r.id), ["o2"]);
      unmount();
      // 行里没有仓（上线那一刻的老后台、没选仓时照常显示）：卡片不写仓库，不显示成「—」
      mount(AgentShipments);
      await settle();
      lastCall("list").resolve(oldReply([{ ...YW1, warehouseId: undefined }]));
      await settle();
      assert.equal(String(list().props.rows[0].meta).split("\n")[0], "到仓 2026-11-20 · 普货");
      unmount();
    } finally {
      phoneMode = false;
    }
  });

  if (failures > 0) {
    console.log(`❌ 失败 ${failures} 项`);
    process.exit(1);
  }
  console.log("✅ 代理运单页真跑：9 项全部通过");
})().catch((e) => { console.error(e); process.exit(1); });
