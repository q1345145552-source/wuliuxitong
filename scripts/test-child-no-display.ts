/**
 * 没分柜的货不再显示 -1（2026-12-26，第一批：客户看的）自测。不连数据库、不连外网、不写文件。
 *
 * 老板：「不应该只有分柜的才有-1这种吗？」→ 方案一：系统里照旧记 -1，只改给人看的号；老货也换显示，数据库一个字不改。
 * 第一批只改客户看的：物流轨迹弹窗、手机端运单详情、手机端通知、手机推送、客户签收单中文页、客户网页搜 -1、客服对话选运单搜 -1。
 *
 * 盯住这几件事（每条都是「改回老写法就红」）：
 *  A 规矩只在一个地方（packages/shared-types/display-tracking-no.ts 的五条：一张子单、原单 0 件、原单不在柜里、同一张订单、子单下面没有子单）
 *    → 显示原单号；别的照旧；认父子只看原单号字段，不按「-数字」猜
 *  B 后台取家底：一页一句查完（同一个时刻的数据）、只取要用的几样、按公司、查不到照旧
 *  C 推送：正文写显示号、点开地址照旧；查显示号出错照样发
 *  D 轨迹弹窗：没分柜合成一页、派送信息搬过来、不出现 -1、件数还在；真分柜和老后端照旧分页签
 *  E 手机端详情：没分柜的原单页带上派送信息（状态时间同一张）、不列「子运单」；打开没分柜的子单换到原单页（真组件：从原单点进来的退回去，别的换页）
 *  F 签收单：中文页单号印显示号；柜子派送清单 12-30 第二批起也印显示号
 *  G 客户网页「运单号」框、导出筛选：输 -1 也能找到原单那一行；员工 / 管理员端 12-30 第二批起也一样
 *  H 几个接口确实下发了显示号 / 子单号；客服对话选运单照字面搜、子单找到的原单排最前（连库真跑见 test-child-no-display-db.ts）
 */
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never?connect_timeout=1";
process.env.NODE_ENV = "test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import JSZip from "../apps/web/node_modules/jszip";
import { displayTrackingNoOf, isWholeSingleChildFamily, type DisplayNoFamily } from "../packages/shared-types/display-tracking-no";
import { displayNoFrom, loadDisplayFamilies, loadDisplayTrackingNos } from "../apps/api/src/modules/shipments/display-tracking-no";
import { buildShipmentStepPush } from "../apps/api/src/modules/push-devices/shipment-status-push";
import { buildLastmileTemplateWorkbook, expandTemplateLines, type LastmileExportData } from "../apps/web/src/modules/lastmile/exportDispatchWorkbooks";
import { backToParent, fetchMobileTracking, opensElsewhere, wholeChildRedirect } from "../apps/web/src/app/m/tracking-data";
import { saveCustomerSession } from "../apps/web/src/app/m/customer-session";

const ROOT = path.resolve(__dirname, "..");
const webRequire = createRequire(path.resolve(ROOT, "apps/web/package.json"));
const read = (rel: string) => fs.readFileSync(path.resolve(ROOT, rel), "utf8");

/** 运行时现转现加载（照 test-branch-review-0928-source.ts）：export-filter 引了带页面的 ShipmentTableGrid.tsx，直接 import 会让脚本类型检查报「没开 jsx」 */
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

const failures: string[] = [];
let ran = 0;
async function check(name: string, body: () => void | Promise<void>): Promise<void> {
  ran += 1;
  try {
    await body();
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failures.push(name);
    const message = error instanceof Error ? error.message : String(error);
    console.log(`  ❌ ${name}\n     ${message.split("\n").slice(0, 12).join("\n     ")}`);
  }
}

/* ─────────── 假数据库：只认家底那一句查询（按那句 SQL 的意思在假数据上算） ─────────── */
type ShipRow = { trackingNo: string; parentTrackingNo: string | null; packageCount: number | null; companyId?: string; items?: number; orderId?: string; containerNo?: string | null };
function fakeDb(rows: ShipRow[]) {
  const calls: Array<{ sql: string; values: any[] }> = [];
  const co = (r: ShipRow) => r.companyId ?? "co";
  // 没写订单的：原单自己一张单，子单跟它的原单同一张
  const orderOf = (r: ShipRow) => r.orderId ?? `o_${r.parentTrackingNo ?? r.trackingNo}`;
  return {
    calls,
    async $queryRaw(strings: TemplateStringsArray, ...values: any[]) {
      const sql = strings.join("?");
      calls.push({ sql, values });
      const companyId = values[0] as string;
      // 原单号整批一个数组参数（2026-12-30 第二批改成 = ANY(数组)；以前是 IN (…) 展开）
      const parents: string[] = Array.isArray(values[1]) ? values[1] : values[1]?.values ?? [];
      const out: Array<Record<string, unknown>> = [];
      for (const p of rows.filter((r) => co(r) === companyId && r.parentTrackingNo === null && parents.includes(r.trackingNo))) {
        const base = { parent_tracking_no: p.trackingNo, parent_package_count: p.packageCount, parent_order_id: orderOf(p),
          parent_in_container: (p.items ?? 0) > 0 || (p.containerNo ?? "").trim() !== "" };
        const kids = rows.filter((c) => co(c) === co(p) && c.parentTrackingNo === p.trackingNo);
        if (kids.length === 0) out.push({ ...base, child_tracking_no: null, child_order_id: null, child_has_children: null });
        for (const c of kids) {
          out.push({ ...base, child_tracking_no: c.trackingNo, child_order_id: orderOf(c),
            child_has_children: rows.some((g) => co(g) === co(c) && g.parentTrackingNo === c.trackingNo) });
        }
      }
      return out;
    },
  };
}

/* ─────────── 真跑页面组件：最小 hooks 运行时（照 test-search-loading.ts） ─────────── */
type Rec = { value?: any; deps?: any[]; cleanup?: any };
function createRuntime() {
  let hooks: Rec[] = []; let cursor = 0; let effects: Array<() => void> = []; let dirty = false; let strictFirst = false;
  const same = (a?: any[], b?: any[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const react: any = {
    useState(init: any) {
      const i = cursor++; if (!(i in hooks)) hooks[i] = { value: typeof init === "function" ? init() : init };
      const rec = hooks[i];
      return [rec.value, (v: any) => { const next = typeof v === "function" ? v(rec.value) : v; if (Object.is(next, rec.value)) return; rec.value = next; dirty = true; }];
    },
    useRef(v: any) { const i = cursor++; if (!(i in hooks)) hooks[i] = { value: { current: v } }; return hooks[i].value; },
    useEffect(fn: () => any, deps?: any[]) {
      const i = cursor++; const rec = hooks[i];
      if (rec && deps && same(rec.deps, deps)) return;
      if (!rec) hooks[i] = { deps }; else rec.deps = deps;
      effects.push(() => {
        const r = hooks[i]; if (typeof r.cleanup === "function") r.cleanup(); r.cleanup = fn();
        // React 严格模式：第一次挂上去的 effect 会马上拆掉再装一遍
        if (strictFirst) { if (typeof r.cleanup === "function") r.cleanup(); r.cleanup = fn(); }
      });
    },
  };
  function mount(Component: (p: any) => any, opts: { strict?: boolean } = {}) {
    hooks = []; let tree: any = null; let first = true;
    const once = () => {
      cursor = 0; dirty = false; effects = []; tree = Component({}); const run = effects; effects = [];
      strictFirst = first && opts.strict === true; first = false;
      try { run.forEach((e) => e()); } finally { strictFirst = false; }
    };
    const flush = () => { let n = 0; do { once(); if (++n > 30) throw new Error("一直在重画，停不下来"); } while (dirty); };
    flush();
    const all = (node: any): any[] => (Array.isArray(node) ? node.flatMap(all) : node && typeof node === "object" ? [node, ...all(node.props?.children)] : []);
    return {
      flush,
      nodes: () => all(tree),
      async settle() { for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r)); flush(); },
    };
  }
  return { react, mount };
}
/** 把手机端详情页装进 vm：它 import 的东西全换成桩（stubs 按 import 写的字符串认） */
function loadPage(react: any, stubs: Record<string, any>) {
  const file = path.resolve(ROOT, "apps/web/src/app/m/orders/[id]/page.tsx");
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  const jsx = (type: any, props: any, key?: any) => ({ type, props: props ?? {}, key });
  const mod = { exports: {} as any };
  const ctx = vm.createContext({ console, Error, Promise, Map, Set, JSON, Object, Array, String, Number, Boolean, RegExp, encodeURIComponent, AbortController });
  vm.runInContext(`(function(require,module,exports){${code}\n})`, ctx, { filename: file })((name: string) => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
    if (name in stubs) return stubs[name];
    throw new Error(`没备桩的 import：${name}`);
  }, mod, mod.exports);
  return mod.exports.default;
}

async function main(): Promise<void> {
  console.log("没分柜的货不显示 -1（第一批）自测");

  /* ─────────── A 规矩 ─────────── */
  const only = (over: Partial<NonNullable<DisplayNoFamily["onlyChild"]>> = {}) => ({ trackingNo: "YW0001500-1", orderId: "o1", hasChildren: false, ...over });
  const fam = (over: Partial<DisplayNoFamily> = {}): DisplayNoFamily =>
    ({ parentTrackingNo: "YW0001500", parentPackageCount: 0, parentInContainer: false, parentOrderId: "o1", childCount: 1, onlyChild: only(), ...over });
  const kid = { trackingNo: "YW0001500-1", parentTrackingNo: "YW0001500" };

  await check("A1 原单（没有原单号字段）显示它自己的号", () => {
    assert.equal(displayTrackingNoOf({ trackingNo: "YW0001500", parentTrackingNo: null }, fam()), "YW0001500");
    assert.equal(displayTrackingNoOf({ trackingNo: "YW0001500" }, undefined), "YW0001500");
  });
  await check("A2 一张子单、原单 0 件、原单不在柜里 → 子单显示原单号", () => {
    assert.equal(displayTrackingNoOf(kid, fam()), "YW0001500");
    assert.equal(isWholeSingleChildFamily(fam()), true);
  });
  await check("A3 两张子单 / 0 张 / 原单剩货 / 件数没记（null 不当 0）/ 原单自己在柜里 / 子单跟原单不是同一张订单 / 子单下面还有子单 → 照旧显示子单号", () => {
    for (const over of [{ childCount: 2, onlyChild: null }, { childCount: 0, onlyChild: null }, { childCount: 2 }, { onlyChild: null }, { parentPackageCount: 3 }, { parentPackageCount: null }, { parentPackageCount: -1 },
      { parentInContainer: true }, { onlyChild: only({ orderId: "o2" }) }, { onlyChild: only({ orderId: null }) }, { parentOrderId: null }, { parentOrderId: null, onlyChild: only({ orderId: null }) },
      { onlyChild: only({ hasChildren: true }) }] as Array<Partial<DisplayNoFamily>>) {
      assert.equal(displayTrackingNoOf(kid, fam(over)), "YW0001500-1", JSON.stringify(over));
      assert.equal(isWholeSingleChildFamily(fam(over)), false, JSON.stringify(over));
    }
    assert.equal(isWholeSingleChildFamily(null), false);
    // 家里唯一那张合格的子单不是它（比如它是别家订单上的脏子单、只是同号原单）：照旧显示它自己的号
    assert.equal(displayTrackingNoOf({ trackingNo: "YW0001500-9", parentTrackingNo: "YW0001500" }, fam()), "YW0001500-9");
  });
  await check("A4 家底查不到、或者家底不是它这一家的 → 照旧显示子单号（宁可多一个 -1 也不显示错）", () => {
    assert.equal(displayTrackingNoOf(kid, null), "YW0001500-1");
    assert.equal(displayTrackingNoOf(kid, undefined), "YW0001500-1");
    assert.equal(displayTrackingNoOf(kid, fam({ parentTrackingNo: "YW0001501" })), "YW0001500-1");
  });
  await check("A5 认父子只看原单号字段、不按「-数字」猜：原单号自带横杠也对；源码里没有按后缀猜的写法", () => {
    assert.equal(displayTrackingNoOf({ trackingNo: "JL20260701-3053-1", parentTrackingNo: "JL20260701-3053" }, fam({ parentTrackingNo: "JL20260701-3053", onlyChild: only({ trackingNo: "JL20260701-3053-1" }) })), "JL20260701-3053");
    assert.equal(displayTrackingNoOf({ trackingNo: "JL20260701-3053", parentTrackingNo: null }, fam({ parentTrackingNo: "JL20260701" })), "JL20260701-3053");
    // 子单号不是「原单号-数字」的老样子：照样按字段认
    assert.equal(displayTrackingNoOf({ trackingNo: "ODD-CHILD", parentTrackingNo: "YW0001500" }, fam({ onlyChild: only({ trackingNo: "ODD-CHILD" }) })), "YW0001500");
    const guess = /-\\d\+\$|-\[0-9\]\+\$|\.replace\(\/-|\.split\("-"\)|lastIndexOf\("-"\)/;
    for (const rel of ["packages/shared-types/display-tracking-no.ts", "apps/api/src/modules/shipments/display-tracking-no.ts",
      "apps/web/src/modules/shipment/ShipmentTrackModal.tsx", "apps/web/src/app/m/tracking-data.ts"]) {
      assert.doesNotMatch(read(rel), guess, `${rel} 里有按「-数字」猜父子的写法`);
    }
  });
  await check("A6 规矩只写一份：显示原单号的那几条只在共享文件里出现，前端只认后端下发的 displayTrackingNo", () => {
    const rule = /childCount\s*===\s*1/;
    assert.match(read("packages/shared-types/display-tracking-no.ts"), rule);
    for (const rel of ["apps/web/src/modules/shipment/ShipmentTrackModal.tsx", "apps/web/src/app/m/tracking-data.ts", "apps/web/src/modules/lastmile/exportDispatchWorkbooks.ts",
      "apps/web/src/app/m/notifications-data.ts", "apps/api/src/modules/push-devices/shipment-status-push.ts"]) {
      const src = read(rel);
      assert.doesNotMatch(src, /packageCount\s*===\s*0[\s\S]{0,80}parentInContainer|parentInContainer[\s\S]{0,80}packageCount\s*===\s*0/, `${rel} 自己又算了一遍规矩`);
    }
  });

  /* ─────────── B 后台取家底 ─────────── */
  const rowsB: ShipRow[] = [
    { trackingNo: "W", parentTrackingNo: null, packageCount: 0 }, { trackingNo: "W-1", parentTrackingNo: "W", packageCount: 5 },
    { trackingNo: "S", parentTrackingNo: null, packageCount: 0 }, { trackingNo: "S-1", parentTrackingNo: "S", packageCount: 2 }, { trackingNo: "S-2", parentTrackingNo: "S", packageCount: 3 },
    { trackingNo: "L", parentTrackingNo: null, packageCount: 4 }, { trackingNo: "L-1", parentTrackingNo: "L", packageCount: 1 },
    { trackingNo: "N", parentTrackingNo: null, packageCount: null }, { trackingNo: "N-1", parentTrackingNo: "N", packageCount: 1 },
    { trackingNo: "C", parentTrackingNo: null, packageCount: 0, items: 1 }, { trackingNo: "C-1", parentTrackingNo: "C", packageCount: 1 },
    { trackingNo: "JL-3053", parentTrackingNo: null, packageCount: 0 }, { trackingNo: "JL-3053-1", parentTrackingNo: "JL-3053", packageCount: 7 },
    // 别家公司同号：不能算进来
    { trackingNo: "W-1X", parentTrackingNo: "W", packageCount: 1, companyId: "else" },
    { trackingNo: "S", parentTrackingNo: null, packageCount: 9, companyId: "else" },
    // 多级（线上没有）：M 只有一张子单 M-1，但 M-1 下面又拆了 M-1-1
    { trackingNo: "M", parentTrackingNo: null, packageCount: 0 }, { trackingNo: "M-1", parentTrackingNo: "M", packageCount: 2 },
    { trackingNo: "M-1-1", parentTrackingNo: "M-1", packageCount: 1 },
    // 历史脏数据（线上 0 张）：D 名下唯一一张子单 D-9 挂在别的订单上
    { trackingNo: "D", parentTrackingNo: null, packageCount: 0 }, { trackingNo: "D-9", parentTrackingNo: "D", packageCount: 1, orderId: "o_somebody_else" },
    // 原单只填了旧的「柜号」那一格（没有装柜记录）：也算在柜里
    { trackingNo: "K", parentTrackingNo: null, packageCount: 0, containerNo: "OLD123" }, { trackingNo: "K-1", parentTrackingNo: "K", packageCount: 5 },
    { trackingNo: "P", parentTrackingNo: null, packageCount: 3 },
  ];
  await check("B1 混着原单、没分柜、真分柜、剩货、件数没记、原单在柜、原单号带横杠、多级、挂错订单的脏子单：各显示各的", async () => {
    const db = fakeDb(rowsB);
    const all = rowsB.filter((r) => (r.companyId ?? "co") === "co");
    const shown = await loadDisplayTrackingNos(db, "co", all);
    const want: Record<string, string> = {
      W: "W", "W-1": "W", S: "S", "S-1": "S-1", "S-2": "S-2", L: "L", "L-1": "L-1", N: "N", "N-1": "N-1", C: "C", "C-1": "C-1",
      "JL-3053": "JL-3053", "JL-3053-1": "JL-3053", M: "M", "M-1": "M-1", "M-1-1": "M-1-1", D: "D", "D-9": "D-9", K: "K", "K-1": "K-1", P: "P",
    };
    assert.deepEqual(Object.fromEntries(shown), want);
  });
  await check("B2 一页一起查、而且只有一句（同一个时刻的数据，审查第 1 轮）：带公司、原单自己不是子单、子单和孙单也按公司认", async () => {
    const db = fakeDb(rowsB);
    await loadDisplayTrackingNos(db, "co", rowsB.filter((r) => (r.companyId ?? "co") === "co"));
    assert.equal(db.calls.length, 1, "家底必须一句查完");
    const { sql, values } = db.calls[0];
    assert.equal(values[0], "co");
    // 原单号整批一个数组参数（2026-12-30 第二批 Codex 第 1 轮：IN (…) 一个号一个参数，全公司几千个号迟早碰到 65535 的上限）
    assert.match(sql, /WHERE p\.company_id = \?\s+AND p\.parent_tracking_no IS NULL\s+AND p\.tracking_no = ANY\(\?::text\[\]\)/);
    assert.match(sql, /LEFT JOIN shipments AS c ON c\.parent_tracking_no = p\.tracking_no AND c\.company_id = p\.company_id/);
    assert.match(sql, /g\.parent_tracking_no = c\.tracking_no AND g\.company_id = c\.company_id/);
    assert.match(sql, /p\.order_id AS parent_order_id/);
    assert.match(sql, /c\.order_id AS child_order_id/);
    // 原单号去重：W 出现两次也只问一次
    assert.ok(Array.isArray(values[1]), "原单号要整批作为一个数组参数");
    assert.deepEqual([...values[1]].sort(), ["C", "D", "JL-3053", "K", "L", "M", "M-1", "N", "S", "W"]);
    // 原单在柜里：装柜记录，或者旧的「柜号」那一格填了（柜号只拿来判断填没填，不拿回来）
    assert.match(sql, /\(NULLIF\(btrim\(p\.container_no\), ''\) IS NOT NULL\s+OR EXISTS \(SELECT 1 FROM shipment_container_items AS i WHERE i\.shipment_id = p\.id\)\) AS parent_in_container/);
    assert.equal((sql.match(/container_no/g) ?? []).length, 1, "柜号只出现在判断里");
    // 源码里只有这一句，不再分两句查
    const src = read("apps/api/src/modules/shipments/display-tracking-no.ts");
    assert.equal((src.match(/\$queryRaw/g) ?? []).length, 1);
    assert.doesNotMatch(src, /findMany|findFirst|groupBy|\.count\b|\$queryRawUnsafe|\$executeRaw/, "家底文件里不许有第二种查询");
  });
  await check("B3 别家公司同号的原单、子单不算进家底", async () => {
    const fams = await loadDisplayFamilies(fakeDb(rowsB), "co", ["W", "S", "M", "D"]);
    assert.deepEqual(fams.get("W"), { parentTrackingNo: "W", parentPackageCount: 0, parentInContainer: false, parentOrderId: "o_W", childCount: 1,
      onlyChild: { trackingNo: "W-1", orderId: "o_W", hasChildren: false } });
    assert.equal(fams.get("S")!.parentPackageCount, 0);
    assert.equal(fams.get("S")!.childCount, 2);
    assert.equal(fams.get("S")!.onlyChild, null, "不止一张就不记唯一那张");
    assert.equal(fams.get("M")!.onlyChild!.hasChildren, true);
    assert.equal(fams.get("D")!.onlyChild!.orderId, "o_somebody_else");
  });
  await check("B4 没有子单要查（空 / 全是原单）：一句都不查", async () => {
    for (const rows of [[], [{ trackingNo: "P", parentTrackingNo: null }], [{ trackingNo: "Q", parentTrackingNo: "" }]]) {
      const db = fakeDb(rowsB);
      const shown = await loadDisplayTrackingNos(db, "co", rows);
      assert.equal(db.calls.length, 0, JSON.stringify(rows));
      for (const r of rows) assert.equal(shown.get(r.trackingNo), r.trackingNo);
    }
  });
  await check("B5 已有家底时按单号取：查不到照旧", async () => {
    const fams = await loadDisplayFamilies(fakeDb(rowsB), "co", ["W"]);
    assert.equal(displayNoFrom(fams, { trackingNo: "W-1", parentTrackingNo: "W" }), "W");
    assert.equal(displayNoFrom(fams, { trackingNo: "S-1", parentTrackingNo: "S" }), "S-1");
    assert.equal(displayNoFrom(fams, { trackingNo: "W" }), "W");
  });

  /* ─────────── C 推送 ─────────── */
  await check("C1 正文写显示号、点开的地址照旧；没给显示号照旧写子单号", () => {
    const whole = buildShipmentStepPush("YW0001500-1", "YW0001500", "departed", "YW0001500")!;
    assert.match(whole.en.body, /^Shipment YW0001500: /);
    assert.match(whole.th.body, /^พัสดุ YW0001500 : /);
    assert.equal(whole.path, "/m/orders/YW0001500");
    for (const missing of [undefined, null, ""]) assert.match(buildShipmentStepPush("YW0001500-1", "YW0001500", "departed", missing)!.en.body, /^Shipment YW0001500-1: /);
  });
  await check("C2 查显示号出错（库忙、断线）：返回空表、记一条警告，推送照旧写子单号照发", async () => {
    const src = read("apps/api/src/modules/push-devices/shipment-status-push.ts");
    const start = src.indexOf("async function displayNosForPush(");
    const end = src.indexOf("\n}\n", start);
    assert.ok(start > 0 && end > start, "找不到 displayNosForPush");
    const js = ts.transpileModule(src.slice(start, end + 2) + "\nreturn displayNosForPush;", { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const warns: unknown[] = [];
    const make = (loader: unknown) => new Function("loadDisplayTrackingNos", "prisma", "logger", "errorCode", js)(
      loader, {}, { warn: (...a: unknown[]) => warns.push(a) }, () => "E");
    const broken = make(async () => { throw new Error("库断了"); });
    const out = await broken([{ id: "1", companyId: "co", clientId: "c", trackingNo: "W-1", parentTrackingNo: "W", toStatus: "departed", changedAt: new Date() }]);
    assert.equal(out.size, 0);
    assert.equal(warns.length, 1);
    // 正常时按公司分开查，原单不查
    const seen: Array<[string, string[]]> = [];
    const fine = make(async (_db: unknown, companyId: string, rows: Array<{ trackingNo: string }>) => {
      seen.push([companyId, rows.map((r) => r.trackingNo)]);
      return new Map(rows.map((r) => [r.trackingNo, r.trackingNo.replace(/-1$/, "")]));
    });
    const got = await fine([
      { id: "1", companyId: "co", clientId: "c", trackingNo: "W-1", parentTrackingNo: "W", toStatus: "departed", changedAt: new Date() },
      { id: "2", companyId: "co2", clientId: "c", trackingNo: "V-1", parentTrackingNo: "V", toStatus: "departed", changedAt: new Date() },
      { id: "3", companyId: "co", clientId: "c", trackingNo: "P", parentTrackingNo: null, toStatus: "departed", changedAt: new Date() },
    ]);
    assert.deepEqual(seen, [["co", ["W-1"]], ["co2", ["V-1"]]]);
    assert.deepEqual(Object.fromEntries(got), { "W-1": "W", "V-1": "V" });
  });
  await check("C3 显示号在占位之前查好，逐条推时带上；汇总那条不受影响", () => {
    const src = read("apps/api/src/modules/push-devices/shipment-status-push.ts");
    const lookup = src.indexOf("const displayNos = await displayNosForPush(");
    const claimAt = src.indexOf("const claimed = await claim(");
    assert.ok(lookup > 0 && claimAt > lookup, "显示号要在占位之前查");
    assert.match(src, /buildShipmentStepPush\(c\.trackingNo, c\.parentTrackingNo, c\.toStatus, displayNos\.get\(c\.trackingNo\)\)/);
    assert.match(src, /path: `\/m\/orders\/\$\{encodeURIComponent\(parentTrackingNo \|\| trackingNo\)\}`/);
  });

  /* ─────────── D 轨迹弹窗（真组件渲染） ─────────── */
  const react = webRequire("react");
  function renderTrack(data: unknown): string {
    const filename = path.resolve(ROOT, "apps/web/src/modules/shipment/ShipmentTrackModal.tsx");
    const source = fs.readFileSync(filename, "utf8") + "\nexport { TrackContent };";
    const js = ts.transpileModule(source, { fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
    const mod = { exports: {} as Record<string, any> };
    const core = {
      authHeaders: () => ({}), apiBaseUrl: () => "http://fixture.invalid", parseApiResponse: async () => ({}),
      fetchWithSession: async () => ({}), apiRequest: async () => { throw new Error("渲染时不该发请求"); },
    };
    // 拆派仓照片、签收图换成只把参数印出来的小桩：看「按哪张单取」「拿到哪几张图」
    const stubs: Record<string, unknown> = {
      "./ChaipaiPhotos": { ChaipaiPhotos: ({ trackingNo }: { trackingNo: string }) => react.createElement("i", { "data-chaipai": trackingNo }) },
      "./SignPhotoStrip": { SignPhotoStrip: ({ refs }: { refs: string[] }) => react.createElement("i", { "data-sign": refs.join(",") }) },
    };
    vm.runInNewContext(js, {
      module: mod, exports: mod.exports, console, URLSearchParams,
      document: { getElementById: () => null, createElement: () => ({ remove() {} }), body: { appendChild() {} } },
      require: (id: string) => stubs[id] ?? (id === "react-dom/client"
        ? { createRoot: () => ({ render() {}, unmount() {} }) }
        : id.includes("core-api") ? core : id.startsWith(".") ? createRequire(filename)(id) : webRequire(id)),
    }, { filename });
    return webRequire("react-dom/server").renderToStaticMarkup(react.createElement(mod.exports.TrackContent, { data }));
  }
  const log = (trackingNo: string, toStatus: string, day: number) => ({ trackingNo, fromStatus: "", toStatus, remark: "", changedAt: `2026-12-${String(day).padStart(2, "0")}T02:00:00.000Z` });
  const wholeData = (over: Record<string, unknown> = {}) => ({
    viewerRole: "client", trackingNo: "YW0001500", displayTrackingNo: "YW0001500", currentStatus: "delivered", itemName: "鞋",
    products: [], containers: [], lastmile: null,
    timeline: [log("YW0001500", "inWarehouseCN", 1), log("YW0001500-1", "loaded", 2), log("YW0001500-1", "delivered", 9)],
    children: [{ trackingNo: "YW0001500-1", displayTrackingNo: "YW0001500", batchNo: null, itemName: "鞋", packageCount: 5, currentStatus: "delivered",
      timeline: [log("YW0001500-1", "loaded", 2), log("YW0001500-1", "delivered", 9)],
      lastmile: { carrierName: "车队", driverName: "司机甲", licensePlate: "1กข", status: "SIGNED", signPhotos: ["sp1", "sp2"] } }],
    ...over,
  });
  await check("D1 没分柜：合成一页（没有页签）、页面上一个 -1 都没有、司机和签收图在这一页、不写「分装：1个子单」", () => {
    const html = renderTrack(wholeData());
    assert.doesNotMatch(html, /YW0001500-1/, "合成一页后不该再出现 -1");
    assert.doesNotMatch(html, /<button[^>]*>YW0001500<\/button>/, "只有一页，不该有页签按钮");
    assert.match(html, /司机：司机甲/);
    assert.match(html, /data-sign="sp1,sp2"/);
    assert.doesNotMatch(html, /分装：/);
    assert.match(html, /件数：5 件/, "原来 -1 页签里的件数，合成一页后要还在");
    assert.match(html, /状态变更记录/);
    assert.equal((html.match(/已装柜/g) ?? []).length >= 1, true);
  });
  await check("D2 没分柜 + 员工打开：拆派仓照片拿那张子单的号去取（回传按子单认票）", () => {
    assert.match(renderTrack(wholeData({ viewerRole: "staff" })), /data-chaipai="YW0001500-1"/);
    assert.doesNotMatch(renderTrack(wholeData({ viewerRole: "client" })), /data-chaipai/, "客户看不到拆派仓照片");
  });
  await check("D3 没分柜但子单没有派送单（8 月底以前开在空父单上的老单）：退回原单那张", () => {
    const data = wholeData({ lastmile: { carrierName: "车队", driverName: "司机乙", status: "SIGNED", signPhotos: ["old"] } });
    (data.children as any[])[0].lastmile = null;
    const html = renderTrack(data);
    assert.match(html, /司机：司机乙/);
    assert.match(html, /data-sign="old"/);
  });
  await check("D4 真分柜（两张子单）：照旧分页签，页签和每条旁边写 -1、-2，写「分装：2个子单」", () => {
    const data = {
      ...wholeData(), trackingNo: "YW0001600", displayTrackingNo: "YW0001600",
      timeline: [log("YW0001600", "inWarehouseCN", 1), log("YW0001600-1", "loaded", 2), log("YW0001600-2", "loaded", 3)],
      children: ["YW0001600-1", "YW0001600-2"].map((no, i) => ({ trackingNo: no, displayTrackingNo: no, batchNo: null, itemName: "鞋", packageCount: 2 + i,
        currentStatus: "loaded", timeline: [log(no, "loaded", 2 + i)], lastmile: null })),
    };
    const html = renderTrack(data);
    for (const no of ["YW0001600", "YW0001600-1", "YW0001600-2"]) assert.match(html, new RegExp(`<button[^>]*>${no}</button>`), `少了页签 ${no}`);
    assert.match(html, /分装：2个子单/);
    assert.doesNotMatch(html, /件数：/);
    assert.match(html, /<span[^>]*>YW0001600-1<\/span>/, "原单页签里每条旁边要标出是哪张子单");
  });
  await check("D5 老后端（不下发 displayTrackingNo）：照旧两个页签、照旧「分装：1个子单」", () => {
    const data = wholeData({ displayTrackingNo: undefined });
    delete (data.children as any[])[0].displayTrackingNo;
    const html = renderTrack(data);
    assert.match(html, /<button[^>]*>YW0001500-1<\/button>/);
    assert.match(html, /分装：1个子单/);
  });
  await check("D6 原单还剩货（只装了一部分，后端给子单的显示号是它自己）：照旧分页签", () => {
    const data = wholeData();
    (data.children as any[])[0].displayTrackingNo = "YW0001500-1";
    assert.match(renderTrack(data), /<button[^>]*>YW0001500-1<\/button>/);
  });
  await check("D7 单独打开没分柜的子单（员工从装柜管理 / 尾端派送按子单号打开，第二批）：弹窗照旧 —— 标题写子单自己的号，记录旁不标号", () => {
    const data = { ...wholeData(), trackingNo: "YW0001500-1", displayTrackingNo: "YW0001500", children: undefined,
      timeline: [log("YW0001500-1", "loaded", 2), log("YW0001500-1", "delivered", 9)] };
    assert.doesNotMatch(renderTrack(data), /YW0001500-1/);
    // dsh 审查第 3 轮：那份数据只有子单那半截轨迹，标题写原单号就对不上了 —— 照旧写打开的这张自己的号
    assert.match(read("apps/web/src/modules/shipment/ShipmentTrackModal.tsx"), /\{data\?\.trackingNo \|\| trackingNo \|\| shipmentId\}/);
    assert.doesNotMatch(read("apps/web/src/modules/shipment/ShipmentTrackModal.tsx"), /data\?\.displayTrackingNo/);
  });

  /* ─────────── E 手机端运单详情 ─────────── */
  const storage = new Map<string, string>();
  (globalThis as any).window = { location: new URL("http://localhost/m"), dispatchEvent: () => true,
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k),
      key: (i: number) => [...storage.keys()][i], get length() { return storage.size; } } };
  saveCustomerSession({ userId: "test", companyId: "test", role: "client", token: "test" });
  let trackBody: Record<string, Record<string, unknown>> = {};
  let orderNo = "P";
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/client/orders") return Response.json({ code: "OK", data: { items: [{ trackingNo: orderNo, transportMode: "sea", packageCount: 5, warehouseId: null }] } });
    return Response.json({ code: "OK", data: trackBody[url.searchParams.get("trackingNo") ?? ""] });
  };
  const signal = new AbortController().signal;
  const mobileWhole = (over: Record<string, unknown> = {}) => ({
    trackingNo: "P", displayTrackingNo: "P", currentStatus: "delivered", itemName: "鞋", packageUnit: "box", receiverNameTh: null, receiverAddressTh: null,
    timeline: [{ trackingNo: "P", toStatus: "inWarehouseCN", changedAt: "2026-12-01T00:00:00Z" }, { trackingNo: "P-1", toStatus: "delivered", changedAt: "2026-12-09T00:00:00Z" }],
    children: [{ trackingNo: "P-1", displayTrackingNo: "P", currentStatus: "delivered", packageCount: 5, lastmile: { status: "SIGNED" } }],
    lastmile: null, ...over,
  });
  await check("E1 没分柜的原单页：派送信息、签收时间取那张子单的；不再列「子运单」；显示号是原单号", async () => {
    // 原单自己也有一条更晚的「已签收」（9-17 那 10 票就是派送单开在原单上）：子单有派送单，时间只认子单那条
    const body = mobileWhole();
    (body.timeline as any[]).push({ trackingNo: "P", toStatus: "delivered", changedAt: "2026-12-10T00:00:00Z" });
    trackBody = { P: body };
    const got = await fetchMobileTracking("P", signal);
    assert.deepEqual(got.children, []);
    assert.deepEqual(got.lastmile, { status: "delivered", changedAt: "2026-12-09T00:00:00Z" });
    assert.equal(got.displayTrackingNo, "P");
    assert.equal(got.parentTrackingNo, null);
  });
  await check("E2 子单没派送单、原单有（老单）：退回原单那张，时间也只认原单那条（子单那边更晚的同一状态不算）", async () => {
    const body = mobileWhole({ lastmile: { status: "DELIVERING" } });
    (body.children as any[])[0].lastmile = null;
    (body.timeline as any[]).push({ trackingNo: "P", toStatus: "outForDelivery", changedAt: "2026-12-05T00:00:00Z" },
      { trackingNo: "P-1", toStatus: "outForDelivery", changedAt: "2026-12-07T00:00:00Z" });
    trackBody = { P: body };
    assert.deepEqual((await fetchMobileTracking("P", signal)).lastmile, { status: "statusOutForDelivery", changedAt: "2026-12-05T00:00:00Z" });
  });
  await check("E3 真分柜 / 原单剩货 / 老后端：照旧列子运单、派送信息只看原单自己的", async () => {
    const split = mobileWhole({ children: [
      { trackingNo: "P-1", displayTrackingNo: "P-1", currentStatus: "delivered", packageCount: 2, lastmile: { status: "SIGNED" } },
      { trackingNo: "P-2", displayTrackingNo: "P-2", currentStatus: "loaded", packageCount: 3, lastmile: null }] });
    const legacy = mobileWhole({ displayTrackingNo: undefined });
    delete (legacy.children as any[])[0].displayTrackingNo;
    for (const body of [split, legacy]) {
      trackBody = { P: body };
      const got = await fetchMobileTracking("P", signal);
      assert.ok(got.children!.length >= 1, "子运单要照旧列出来");
      assert.equal(got.lastmile, null, "原单自己没有派送单，就不显示派送那块");
    }
  });
  await check("E4 打开没分柜的子单：取回来的显示号是原单号、原单号也带着", async () => {
    trackBody = {
      "P-1": { ...mobileWhole(), trackingNo: "P-1", displayTrackingNo: "P", children: [], lastmile: { status: "SIGNED" } },
      P: mobileWhole(),
    };
    const got = await fetchMobileTracking("P-1", signal);
    assert.equal(got.parentTrackingNo, "P");
    assert.equal(got.displayTrackingNo, "P");
  });
  await check("E5 换到原单页的判断（纯函数）：只有这一页是从这张原单「子运单」点进来的才退回去，别的都换页；不是没分柜的子单不换", () => {
    const whole = { parentTrackingNo: "P", displayTrackingNo: "P" };
    assert.deepEqual(wholeChildRedirect(whole, "P"), { to: "P", back: true });
    assert.deepEqual(wholeChildRedirect(whole, null), { to: "P", back: false });
    assert.deepEqual(wholeChildRedirect(whole, "Q"), { to: "P", back: false });
    assert.equal(wholeChildRedirect({ parentTrackingNo: "P", displayTrackingNo: "P-1" }, "P"), null, "真分柜的子单不换");
    assert.equal(wholeChildRedirect({ parentTrackingNo: null, displayTrackingNo: "P" }, "P"), null, "原单自己不换");
    assert.equal(wholeChildRedirect({ parentTrackingNo: "P" }, "P"), null, "老后台不给显示号不换");
    assert.equal(backToParent("P", "P"), true);
    assert.equal(backToParent("P", null), false);
    assert.equal(backToParent("P", "Q"), false);
  });
  await check("E5b 点链接会不会在别处打开（纯函数，跟手机外壳、Next 的 Link 同一组条件）：普通左键不会；改键、中键、新窗口、下载都会；拦没拦过（defaultPrevented）不看", () => {
    const a = (attrs: Record<string, string> = {}) => ({ getAttribute: (n: string) => attrs[n] ?? null, hasAttribute: (n: string) => n in attrs });
    assert.equal(opensElsewhere({ button: 0, currentTarget: a() }), false);
    assert.equal(opensElsewhere({ button: 0, currentTarget: a({ target: "_self" }) }), false);
    assert.equal(opensElsewhere({ button: 0, currentTarget: a(), defaultPrevented: true } as any), false, "手机外壳拦下的普通点击照样算当前页");
    // 键盘回车点链接、手指点出来的 click 也是当前页（Codex 审查第 5 轮建议：以后别加 which / detail / pointerType 的判断把它们挡掉）
    assert.equal(opensElsewhere({ button: 0, nativeEvent: { which: 0 }, detail: 0, currentTarget: a() } as any), false, "键盘回车");
    assert.equal(opensElsewhere({ button: 0, nativeEvent: { which: 1 }, detail: 1, pointerType: "touch", currentTarget: a() } as any), false, "手指点");
    for (const e of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { button: 2 }, { nativeEvent: { which: 2 } }]) {
      assert.equal(opensElsewhere({ button: 0, currentTarget: a(), ...e }), true, JSON.stringify(e));
    }
    assert.equal(opensElsewhere({ button: 0, currentTarget: a({ target: "_blank" }) }), true);
    assert.equal(opensElsewhere({ button: 0, currentTarget: a({ download: "" }) }), true);
  });

  // 真挂手机端详情页：路由、全局的「从哪张原单点进来」、取数据都换成桩，看它退回去还是换页
  function pageHarness(opts: { strict?: boolean } = {}) {
    const rt = createRuntime();
    const demo = { parentEntry: null as string | null };
    const calls: string[] = [];
    const data: Record<string, unknown> = {};
    let refresh: ((signal: AbortSignal, silent: boolean) => Promise<void>) | null = null;
    const router = { back: () => calls.push("back"), replace: (to: string) => calls.push(`replace ${to}`) };
    const route = { id: "P-1" };
    // 跟真的一样是同一个函数（页面拿它当取数据 effect 的依赖，每次换新的就会一直重拉、一直转圈）
    const setCache = () => {};
    const LinkStub = (props: any) => ({ type: "a", props });
    const Page = loadPage(rt.react, {
      "next/link": { __esModule: true, default: LinkStub },
      "next/navigation": { useParams: () => route, useRouter: () => router },
      "../../demo-state": { useDemoState: () => ({ parentEntry: demo.parentEntry, setParentEntry: (v: string | null) => { demo.parentEntry = v; }, list: { filter: "all" } }) },
      "../../language-provider": { useLanguage: () => ({ t: (k: string) => k }) },
      "../../mobile-shell": { navigateWithTransition: (_dir: string, go: () => void) => go() },
      "../../../../modules/shipment/watch-tracking": { watchTracking: (fn: any) => { refresh = fn; void fn(new AbortController().signal, false); return () => {}; } },
      "../../chat": { watchChatForeground: () => () => {} },
      "../../mobile-api": { MobileApiError: class extends Error {} },
      "../../orders-data": { mobileUnitKey: () => "unitBox" },
      "../../orders-state": { useOrdersState: () => ({ setCache }), emptyOrdersCache: () => ({}) },
      "../../../../../../../packages/shared-types/shipment-status": { classifyStatusGroup: () => "transit" },
      "../../prealert-data": { warehouseKeys: {} },
      "../../tracking-data": { backToParent, opensElsewhere, wholeChildRedirect, fetchMobileTracking: async (id: string) => data[id], trackingStatus: (v: string) => v, trackingTime: (v: string) => v },
      // 样式表：引进来是 default 导出，类名就用键名
      "../../subpages.module.css": { __esModule: true, default: new Proxy({}, { get: (_t, k) => String(k) }) },
    });
    const base = { currentStatus: "departed", itemName: "鞋", products: [], packageUnit: "box", receiverNameTh: null, receiverAddressTh: null, timeline: [],
      transportMode: "sea", packageCount: 5, warehouseId: null, lastmile: null };
    let view: ReturnType<typeof rt.mount> | null = null;
    return {
      demo, calls,
      /** 子单 P-1：显示号给 P-1 = 真分柜；给 P = 没分柜 */
      setChild(displayTrackingNo: string) { data["P-1"] = { ...base, trackingNo: "P-1", displayTrackingNo, parentTrackingNo: "P", children: [] }; },
      /** 原单 P（真分柜，有「子运单」栏） */
      setParent() {
        data.P = { ...base, trackingNo: "P", displayTrackingNo: "P", parentTrackingNo: null,
          children: [{ trackingNo: "P-1", currentStatus: "departed", packageCount: 2 }, { trackingNo: "P-2", currentStatus: "loaded", packageCount: 3 }] };
      },
      /** 新挂一个页面（重新打开） */
      open(id: string) { route.id = id; calls.length = 0; view = rt.mount(Page, { strict: opts.strict }); return view; },
      /** 同一个页面换单号（Next 动态路由不重新挂载，只换参数） */
      async goTo(id: string) { route.id = id; view!.flush(); await view!.settle(); },
      settle() { return view!.settle(); },
      /**
       * 照真实顺序点「子运单」（审查第 4 轮：原来少了手机外壳那一步，测试是假绿）：
       *  手机外壳（默认）：document 捕获阶段先跑 —— 普通左键它先 preventDefault、自己跳；改键 / 中键 / 新窗口 / 下载它不管
       *    → React 冒泡到 Link：先跑页面自己的 onClick → Next 看到拦过（defaultPrevented）就不往下走、不调 onNavigate → 外壳跳过去
       *  电脑浏览器、外壳没接手（shell: false）：页面 onClick → Next：在别处打开的交给浏览器；普通点调 onNavigate、自己跳
       * 「在别处打开」这里自己照 mobile-shell.tsx / Next 的 link.js 判断，不用被测的 opensElsewhere。返回当前这一页有没有走
       * by：鼠标点（默认）/ 键盘回车（which 0、detail 0）/ 手指点（which 1、pointerType touch）—— 浏览器给的 click 长得不一样（Codex 审查第 5 轮建议）
       */
      clickChild(no: string, how: { shell?: boolean; by?: "mouse" | "enter" | "touch"; button?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; target?: string; download?: boolean } = {}): boolean {
        const link = view!.nodes().find((n) => n.type === LinkStub && n.props.href === `/m/orders/${no}`);
        assert.ok(link, `「子运单」里没有 ${no}`);
        const anchor = { getAttribute: (n: string) => (n === "target" ? how.target ?? null : null), hasAttribute: (n: string) => n === "download" && how.download === true };
        const which = (how.button ?? 0) === 1 ? 2 : how.by === "enter" ? 0 : 1;
        const e: any = { button: how.button ?? 0, metaKey: !!how.metaKey, ctrlKey: !!how.ctrlKey, shiftKey: !!how.shiftKey, altKey: !!how.altKey,
          detail: how.by === "enter" ? 0 : 1, ...(how.by === "touch" ? { pointerType: "touch" } : {}),
          nativeEvent: { which }, currentTarget: anchor, defaultPrevented: false, preventDefault() { e.defaultPrevented = true; } };
        const elsewhere = e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (!!how.target && how.target !== "_self") || how.download === true;
        if (how.shell !== false && !elsewhere) e.preventDefault(); // 手机外壳：捕获阶段先拦下普通点击
        link.props.onClick?.(e);                                    // React 冒泡到 Link：页面自己的 onClick
        if (e.defaultPrevented) return true;                        // Next 看到拦过就不往下走（不调 onNavigate）；外壳自己跳
        if (elsewhere) return false;                                // 交给浏览器在别处打开，当前页不走
        link.props.onNavigate?.({ preventDefault() {} });           // Next 自己跳
        return true;
      },
      async liveRefresh() { await refresh!(new AbortController().signal, true); await view!.settle(); },
      parentButton() { return view!.nodes().find((n) => n.type === "button" && n.props.className === "secondary"); },
    };
  }
  await check("E6 真组件：从原单「子运单」点进来（当时真分柜），看着看着另一个柜卸掉了 → 退回原单页；进页那一下就把全局的来源清掉", async () => {
    const h = pageHarness();
    h.demo.parentEntry = "P";
    h.setChild("P-1");
    h.open("P-1");
    await h.settle();
    assert.equal(h.demo.parentEntry, null, "进页就要清掉，不然会一直留着");
    assert.deepEqual(h.calls, [], "真分柜的时候不换页");
    h.setChild("P");
    await h.liveRefresh();
    assert.deepEqual(h.calls, ["back"]);
  });
  await check("E7 真组件：以前从原单点进过这张子单，后来从老链接 / 直接输网址又进来 → 换成原单页，不退到不相干的页面（审查第 2 轮）", async () => {
    const h = pageHarness();
    h.demo.parentEntry = "P";
    h.setChild("P-1");
    h.open("P-1");
    await h.settle();
    // 离开了，这回不是从原单点进来的
    h.setChild("P");
    h.open("P-1");
    await h.settle();
    assert.deepEqual(h.calls, ["replace /m/orders/P"]);
  });
  await check("E8 真组件：直接打开没分柜的子单 → 换成原单页", async () => {
    const h = pageHarness();
    h.setChild("P");
    h.open("P-1");
    await h.settle();
    assert.deepEqual(h.calls, ["replace /m/orders/P"]);
  });
  await check("E9 真组件：「父运单」按钮也只认这一页进来时记下的来源 —— 从原单点进来的退回去，别的换页；子单页标题照旧写它自己的号", async () => {
    const h = pageHarness();
    h.demo.parentEntry = "P";
    h.setChild("P-1");
    h.open("P-1");
    await h.settle();
    const btn = h.parentButton();
    assert.ok(btn, "页面上要有「父运单」按钮");
    btn.props.onClick();
    assert.deepEqual(h.calls, ["back"]);
    // 再进一次（全局来源已经清了）：按钮换页
    h.open("P-1");
    await h.settle();
    const btn2 = h.parentButton();
    assert.ok(btn2, "页面上要有「父运单」按钮");
    btn2.props.onClick();
    assert.deepEqual(h.calls, ["replace /m/orders/P"]);
    const page = read("apps/web/src/app/m/orders/[id]/page.tsx");
    // 打开子单时标题照旧写它自己的号（dsh 审查第 3 轮：没分柜的会自动换到原单页；换不过去时标题跟内容对得上）
    assert.match(page, /<small>\{order\.trackingNo\}<\/small>/);
  });
  await check("E10 真组件（手机外壳 + 同一个页面换单号）：在原单页点「子运单」（外壳先拦下、自己跳；鼠标点、键盘回车、手指点都一样）→ 照样记下来源 → 「父运单」按钮退回去；子单变成没分柜也退回去（审查第 4、5 轮）", async () => {
    for (const by of ["mouse", "enter", "touch"] as const) {
      const h = pageHarness();
      h.setParent();
      h.setChild("P-1");
      h.open("P");
      await h.settle();
      assert.equal(h.clickChild("P-1", { by }), true, by);
      assert.equal(h.demo.parentEntry, "P", `当前页要跳了，得记上来源：${by}`);
      await h.goTo("P-1");
      assert.equal(h.demo.parentEntry, null, "进了子单页就清掉");
      assert.deepEqual(h.calls, []);
      const btn = h.parentButton();
      assert.ok(btn, "页面上要有「父运单」按钮");
      btn.props.onClick();
      assert.deepEqual(h.calls, ["back"], by);
      h.calls.length = 0;
      h.setChild("P");
      await h.liveRefresh();
      assert.deepEqual(h.calls, ["back"], by);
    }
  });
  // 订单详情页只在外壳就绪（shown）时才挂出来，页面看得见时外壳都会拦普通点击；这条是外壳因为别的原因没拦时的兜底（dsh 审查第 5 轮：原标题写成「电脑浏览器」不准）
  await check("E10b 真组件（兜底：外壳没拦时 Next 自己跳）：普通点「子运单」→ 记下来源 → 「父运单」按钮退回去", async () => {
    for (const by of ["mouse", "enter"] as const) {
      const h = pageHarness();
      h.setParent();
      h.setChild("P-1");
      h.open("P");
      await h.settle();
      assert.equal(h.clickChild("P-1", { shell: false, by }), true, by);
      assert.equal(h.demo.parentEntry, "P", by);
      await h.goTo("P-1");
      const btn = h.parentButton();
      assert.ok(btn, "页面上要有「父运单」按钮");
      btn.props.onClick();
      assert.deepEqual(h.calls, ["back"], by);
    }
  });
  await check("E11 真组件：按住 Ctrl / Cmd / Shift / Alt、中键、链接要在新窗口开、下载 —— 在别处打开、当前页没走 → 一律不记来源（手机外壳和电脑浏览器都一样）；当前页以后从老链接进子单 → 换页，不退错页", async () => {
    const ways = [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { target: "_blank" }, { download: true }];
    for (const shell of [true, false]) {
      for (const way of ways) {
        const h = pageHarness();
        h.setParent();
        h.open("P");
        await h.settle();
        assert.equal(h.clickChild("P-1", { shell, ...way }), false, JSON.stringify({ shell, way }));
        assert.equal(h.demo.parentEntry, null, `不能记来源：${JSON.stringify({ shell, way })}`);
        h.setChild("P");
        await h.goTo("P-1");
        assert.deepEqual(h.calls, ["replace /m/orders/P"], JSON.stringify({ shell, way }));
      }
    }
    const page = read("apps/web/src/app/m/orders/[id]/page.tsx");
    assert.match(page, /href=\{`\/m\/orders\/\$\{encodeURIComponent\(child\.trackingNo\)\}`\} onClick=\{event => \{[\s\S]{0,600}?if \(opensElsewhere\(event\)\) return;\s*setParentEntry\(order\.trackingNo\);/, "点的时候记，先排除在别处打开的");
    // 只看代码（注释里提到这两个词不算）
    assert.doesNotMatch(page, /onNavigate=\{/, "不能放 onNavigate：手机外壳拦下普通点击后 Next 不调它");
    assert.doesNotMatch(page, /event\.defaultPrevented|\.defaultPrevented\)/, "不能看拦没拦过：手机外壳拦普通点击是故意的");
  });
  // ⚠️ 只是近似：这里只把第一次挂上去的 effect 装、拆、再装一遍，没有模拟严格模式下组件函数多跑一遍、Context 更新的调度（审查第 4 轮）
  await check("E12 页面组件（近似 React 严格模式：effect 装、拆、再装一遍）：从原单点进来的来源不会被第二遍冲掉，照样退回去", async () => {
    const h = pageHarness({ strict: true });
    h.demo.parentEntry = "P";
    h.setChild("P-1");
    h.open("P-1");
    await h.settle();
    assert.equal(h.demo.parentEntry, null);
    h.setChild("P");
    await h.liveRefresh();
    assert.deepEqual(h.calls, ["back"]);
  });

  /* ─────────── F 签收单 ─────────── */
  function sharedText(shared: string, index: number): string {
    const blocks = [...shared.matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => m[1]);
    return [...(blocks[index] ?? "").matchAll(/<(?:\w+:)?t[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => m[1]).join("");
  }
  async function cellOf(data: LastmileExportData, template: string, sheet: string, ref: string): Promise<string> {
    const zip = await JSZip.loadAsync(await buildLastmileTemplateWorkbook(data, fs.readFileSync(path.resolve(ROOT, template))));
    const xml = await zip.file(`xl/worksheets/${sheet}.xml`)!.async("string");
    const sharedFile = zip.file("xl/sharedStrings.xml");
    const shared = sharedFile ? await sharedFile.async("string") : "";
    const cell = xml.match(new RegExp(`<(?:\\w+:)?c\\b[^>]*?\\br="${ref}"[^>]*?(?:/>|>[\\s\\S]*?</(?:\\w+:)?c>)`))?.[0] ?? "";
    const v = cell.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1];
    if (v === undefined) return cell.match(/<(?:\w+:)?t[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/)?.[1] ?? "";
    return /t="s"/.test(cell) ? sharedText(shared, Number(v)) : v;
  }
  const exportData = (scope: "customer" | "container", shipmentOver: Record<string, unknown> = {}): LastmileExportData => ({
    scope, containerNo: scope === "container" ? "CN2026001" : "", origin: "", destination: "", carrierInfo: "", deliveryNo: "",
    carrierName: "", driverName: "", licensePlate: "", phoneNumber: "", deliveryDate: "", status: "", signedCount: 0, containerNos: [],
    customers: [{ clientId: "XHH-9", contactName: "客户", contactPhone: "0800000000", address: "曼谷", addressLabel: "",
      shipments: [{ lastmileOrderId: "lm1", trackingNo: "YW0001500-1", parentTrackingNo: "YW0001500", itemName: "鞋", packageCount: 5, packageUnit: "box",
        weightKg: 10, volumeM3: 0.5, lengthCm: 60, widthCm: 40, heightCm: 30, products: [], receiverName: "", receiverPhone: "", receiverAddress: "", remark: "", status: "", ...shipmentOver }] }],
  } as unknown as LastmileExportData);
  await check("F1 客户签收单中文页「单号」印显示号（没分柜 = 原单号）", async () => {
    assert.equal(await cellOf(exportData("customer", { displayTrackingNo: "YW0001500" }), "apps/web/public/templates/lastmile/customer-receipt-template.xlsx", "sheet1", "C6"), "YW0001500");
  });
  await check("F2 老接口（不下发 displayTrackingNo）、真分柜（显示号就是自己）：照旧印子单号", async () => {
    assert.equal(await cellOf(exportData("customer"), "apps/web/public/templates/lastmile/customer-receipt-template.xlsx", "sheet1", "C6"), "YW0001500-1");
    assert.equal(await cellOf(exportData("customer", { displayTrackingNo: "YW0001500-1" }), "apps/web/public/templates/lastmile/customer-receipt-template.xlsx", "sheet1", "C6"), "YW0001500-1");
  });
  await check("F3 柜子派送清单（12-30 第二批起）：「运单号」印显示号（没分柜 = 原单号）；老接口不下发照旧印子单号", async () => {
    const internal = "apps/web/public/templates/lastmile/internal-dispatch-template.xlsx";
    assert.equal(await cellOf(exportData("container", { displayTrackingNo: "YW0001500" }), internal, "sheet1", "B10"), "YW0001500");
    assert.equal(await cellOf(exportData("container"), internal, "sheet1", "B10"), "YW0001500-1");
    assert.equal(await cellOf(exportData("container", { displayTrackingNo: "YW0001500-1" }), internal, "sheet1", "B10"), "YW0001500-1");
  });
  await check("F4 展开成行：displayTrackingNo 跟着走，没给就用 trackingNo；合并、去重、序号照旧认 trackingNo", () => {
    const [line] = expandTemplateLines(exportData("customer", { displayTrackingNo: "YW0001500" }));
    assert.equal(line.trackingNo, "YW0001500-1");
    assert.equal(line.displayTrackingNo, "YW0001500");
    assert.equal(expandTemplateLines(exportData("customer"))[0].displayTrackingNo, "YW0001500-1");
    const src = read("apps/web/src/modules/lastmile/exportDispatchWorkbooks.ts");
    assert.match(src, /setTextCell\(xml, `C\$\{row\}`, line\.displayTrackingNo, strings\)/);
    assert.match(src, /setTextCell\(xml, `B\$\{row\}`, line\.displayTrackingNo, strings\)/, "派送清单 B 列印显示号（12-30 第二批）");
    assert.match(src, /new Set\(lines\.map\(\(line\) => line\.trackingNo\)\)\.size/, "总票数照旧按内部号数");
  });

  /* ─────────── G 客户网页搜 -1 ─────────── */
  await check("G1 「运单号」框：原单号或子单号包含输入的就算，不分大小写；老缓存没有子单号就只比原单号", () => {
    const src = read("apps/web/src/app/client/page.tsx");
    const start = src.indexOf("function orderTrackingNoMatches(");
    const end = src.indexOf("\n}\n", start);
    assert.ok(start > 0 && end > start, "找不到 orderTrackingNoMatches");
    const match = new Function(ts.transpileModule(src.slice(start, end + 2) + "\nreturn orderTrackingNoMatches;", { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)();
    const row = { trackingNo: "YW0001500", childTrackingNos: ["YW0001500-1"] };
    assert.equal(match(row, "YW0001500-1"), true);
    assert.equal(match(row, "yw0001500-1"), true);
    assert.equal(match(row, "0001500"), true);
    assert.equal(match(row, "YW0001500-2"), false);
    assert.equal(match({ trackingNo: "YW0001500" }, "YW0001500-1"), false);
    assert.equal(match({ trackingNo: null, childTrackingNos: [] }, "Y"), false);
    assert.match(src, /\.filter\(\(item\) => !search\.batchNo \|\| orderTrackingNoMatches\(item, search\.batchNo\)\)/);
  });
  await check("G2 导出筛选：客户那一行输 -1 也能筛出原单；员工 / 管理员那两行（12-30 第二批起）带了子单号也一样，老后端不带照旧只比原单号", () => {
    const { EMPTY_SHIPMENT_FILTER, adminOrderFilterRow, clientOrderFilterRow, matchesShipmentFilter, staffShipmentFilterRow } = loadModule("apps/web/src/modules/shipment/export-filter.ts");
    const filter = { ...EMPTY_SHIPMENT_FILTER, trackingNo: " YW0001500-1 " };
    assert.equal(matchesShipmentFilter(clientOrderFilterRow({ trackingNo: "YW0001500", childTrackingNos: ["YW0001500-1"] }), filter), true);
    assert.equal(matchesShipmentFilter(clientOrderFilterRow({ trackingNo: "YW0001500", childTrackingNos: [] }), filter), false);
    assert.equal(matchesShipmentFilter(clientOrderFilterRow({ trackingNo: "YW0001500" }), filter), false);
    assert.equal(matchesShipmentFilter(clientOrderFilterRow({ trackingNo: "YW0001500", childTrackingNos: ["YW0001500-1"] }), { ...EMPTY_SHIPMENT_FILTER, trackingNo: "YW0001500" }), true);
    assert.equal(matchesShipmentFilter(staffShipmentFilterRow({ trackingNo: "YW0001500" } as any), filter), false);
    assert.equal(matchesShipmentFilter(staffShipmentFilterRow({ trackingNo: "YW0001500", childTrackingNos: ["YW0001500-1"] } as any), filter), true);
    assert.equal(matchesShipmentFilter(adminOrderFilterRow({ trackingNo: "YW0001500" } as any), filter), false);
    assert.equal(matchesShipmentFilter(adminOrderFilterRow({ trackingNo: "YW0001500", childTrackingNos: ["YW0001500-1"] } as any), filter), true);
  });

  /* ─────────── H 接口下发（源码；连库真跑见 test-child-no-display-db.ts） ─────────── */
  await check("H1 客户、代理两个轨迹接口：打开的这张和每张子单都下发 displayTrackingNo，家底一次查", () => {
    for (const rel of ["apps/api/src/modules/containers/routes.ts", "apps/api/src/modules/agent-portal/routes.ts"]) {
      const src = read(rel);
      assert.match(src, /const displayFamilies = await loadDisplayFamilies\(prisma, auth\.companyId, \[shipment\.parentTrackingNo \?\? shipment\.trackingNo\]\);/, rel);
      assert.match(src, /displayTrackingNo: displayNoFrom\(displayFamilies, shipment\),/, rel);
    }
    // 每张子单那一行（dsh 第 1 轮：只钉打开的这张不够，删掉子单那行纯逻辑测试照样绿）
    assert.match(read("apps/api/src/modules/containers/routes.ts"), /trackingNo: cs\.trackingNo,\n\s*displayTrackingNo: displayNoFrom\(displayFamilies, cs\),/);
    assert.match(read("apps/api/src/modules/agent-portal/routes.ts"), /displayTrackingNo: displayNoFrom\(displayFamilies, \{ trackingNo: cs\.trackingNo, parentTrackingNo: shipment\.trackingNo \}\),/);
  });
  await check("H2 通知、两个签收单接口、客户订单列表：一页一起查，不在循环里查", () => {
    assert.match(read("apps/api/src/modules/client-notifications/routes.ts"), /const displayNos = await loadDisplayTrackingNos\(prisma, auth\.companyId, logs\.map\(\(log\) => log\.shipment\)\);/);
    // 两个签收单接口 12-30 第二批起放进只读快照里读（派送单 / 装柜记录和家底同一个时刻，Codex 审查第 3 轮），还是一页一句
    assert.match(read("apps/api/src/modules/admin-ops/routes.ts"), /const displayNos = picked\.length > 0 \? await loadDisplayTrackingNos\(tx, auth\.companyId, picked\.map\(\(row\) => row\.shipment\)\) : new Map<string, string>\(\);/);
    assert.match(read("apps/api/src/modules/loading-manifests/routes.ts"), /const displayNos = items\.length > 0 \? await loadDisplayTrackingNos\(tx, auth\.companyId, items\.map\(\(item\) => item\.shipment\)\) : new Map<string, string>\(\);/);
    const orders = read("apps/api/src/modules/orders/routes.ts");
    assert.match(orders, /where: \{ companyId: auth\.companyId, parentTrackingNo: \{ in: pageParentNos \}, order: \{ clientId: auth\.userId \} \}/, "子单号也要按「是自己的单」过滤");
  });
  await check("H3 客服对话选运单：搜索全部照字面；子单找到的原单（同一客户、同一张订单）单独查、排最前面；对得上的子单太多单独标出来", () => {
    const src = read("apps/api/src/modules/cs-chat/routes.ts");
    assert.match(src, /const like = \{ contains: q\.replace\(\/\[\\\\%_\]\/g, "\\\\\$&"\), mode: "insensitive" as const \};/, "% _ \\ 一律照字面搜");
    // 只看选运单这个函数（同文件第 893 行左右按唛头搜客服对话是别的功能）
    const fnStart = src.indexOf("async function listChatRefs(");
    const fnBody = src.slice(fnStart, src.indexOf("\n}\n", fnStart));
    assert.ok(fnStart > 0 && fnBody.length > 100);
    assert.equal((fnBody.match(/contains: q[,}]/g) ?? []).length, 0, "选运单里不许再有没转义的 contains");
    assert.match(src, /where: \{ companyId, parentTrackingNo: \{ not: null \}, order: \{ clientId \}, trackingNo: like \},\s*select: \{ parentTrackingNo: true, orderId: true \},\s*orderBy: \{ trackingNo: "asc" \},\s*take: REF_CHILD_MATCH_LIMIT \+ 1,/);
    assert.match(src, /const viaChild = viaChildRaw\.filter\(\(s\) => sameOrder\.has\(`\$\{s\.trackingNo\}\\u0000\$\{s\.orderId\}`\)\);/, "子单跟原单同一张订单才算");
    assert.match(src, /const merged = \[\.\.\.viaChild, \.\.\.ships\.filter\(\(s\) => !viaChildIds\.has\(s\.id\)\)\];\s*const shown = merged\.slice\(0, REF_LIST_LIMIT\);/, "子单找到的原单排最前面");
    assert.match(src, /shipmentsTruncated: ships\.length > REF_LIST_LIMIT \|\| merged\.length > REF_LIST_LIMIT,/);
    assert.match(src, /shipmentMatchesTruncated: childMatchesTruncated,/);
  });
  await check("H4 「对得上的太多」的提示：桌面说「请把单号打全一点」、手机端英泰两种都有；不再说成「只列了最近」", () => {
    const picker = read("apps/web/src/modules/cs-chat/ChatRefPicker.tsx");
    assert.match(picker, /matchesTruncated\s*\?\s*<div[^>]*>对得上的单号太多，只列了一部分，请把单号打全一点<\/div>\s*: truncated \?/);
    assert.match(picker, /section\("运单", "shipment", result\.data\.shipments, result\.data\.shipmentsTruncated, result\.data\.shipmentMatchesTruncated === true\)/);
    const mobile = read("apps/web/src/app/m/messages/attachments.tsx");
    assert.match(mobile, /\{result\.shipmentMatchesTruncated === true \? <p>\{t\("chatRefTooMany"\)\}<\/p> : result\.shipmentsTruncated && <p>\{t\("chatRefTruncated"\)\}<\/p>\}/);
    const messages = JSON.parse(read("apps/web/src/app/m/messages.json"));
    assert.match(messages.en.chatRefTooMany, /Type more of the shipment number/);
    assert.match(messages.th.chatRefTooMany, /พิมพ์เลขพัสดุให้ครบขึ้น/);
  });

  console.log(`\n共 ${ran} 项，失败 ${failures.length} 项`);
  if (failures.length) {
    console.log("失败：\n  " + failures.join("\n  "));
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
