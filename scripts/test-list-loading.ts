/**
 * 「整份拉完」的列表怎么拉（2026-12-01，老板「手机端不好用」「电脑端也是…很卡顿」+ 全系统审查 A3 / F2）
 *
 * 真前端 apps/web/src/services/business-api.ts，只把 fetch 换成假的（按网址里的 page / order 回假数据），不连库、不起服务：
 *   L1 第 1 页先回来，剩下的同时拉（最多 4 个一起），不再一页一页排队
 *   L2 员工 / 超管运单、尾端候选带 order=id（按 id 翻页，拉的过程中有人改单不挪位置）；客户运单不带
 *   L3 拿回来排回线上原来的顺序：修改时间倒序、一样再按 id 倒序
 *   L4 页与页交界拿到同一张两次 → 去重；条数跟总数对不上 → 整份重拉一次
 *   L5 重拉还对不上 → 用去重后的那份、控制台记一笔，不死循环（正好拉两遍）
 *   L6 「先分页再筛」的老接口（客户运单）total 对不上不重拉
 *   L7 超过 50 页上限：运单列表照旧给前 2.5 万条 + 控制台喊；尾端候选抛 ListTruncatedError（页面上要明说），带着拿到的那部分
 *   L8 不回 total 的接口照老办法一页页拉到不满 500 条为止
 *   L9 尾端候选：筛掉零件分柜父单（普通），整柜照旧不筛
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

type Row = Record<string, any>;
let failures = 0;
let checks = 0;
async function check(name: string, fn: () => Promise<void>) {
  checks++;
  try { await fn(); console.log(`✅ ${name}`); }
  catch (e) { failures++; console.log(`❌ ${name}\n   ${e instanceof Error ? e.message.split("\n").slice(0, 6).join("\n   ") : String(e)}`); }
}

function loadWebModule(relative: string, fetchImpl: (input: any, init?: RequestInit) => Promise<Response>, warns: string[]) {
  const quietConsole = { ...console, warn: (...a: unknown[]) => { warns.push(a.map(String).join(" ")); } };
  const ctx = vm.createContext({ console: quietConsole, process: { env: {} }, URLSearchParams, URL, Response, Request, Headers, AbortController, atob, setTimeout, clearTimeout, fetch: fetchImpl, Promise, Set, Map, Math, JSON, Array, Object, String, Number, Error, encodeURIComponent });
  const cache = new Map<string, any>();
  function load(file: string): any {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file);
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const mod = { exports: {} };
    cache.set(file, mod.exports);
    vm.runInContext(`(function(require,module,exports){${code}\n})`, ctx, { filename: file })((name: string) => {
      assert.ok(name.startsWith("."), `只认相对路径的引用：${name}`);
      return load(path.resolve(path.dirname(file), name + (path.extname(name) ? "" : ".ts")));
    }, mod, mod.exports);
    return mod.exports;
  }
  return load(relative);
}

/** 假后端：rows 是全部数据；按 order=id 排或按修改时间倒序；能在某一页之前插一手（模拟拉的过程中有人改单） */
function fakeServer(opts: { rows: Row[]; withTotal?: boolean; totalOverride?: (rows: Row[]) => number; beforePage?: (page: number, attempt: number) => void; delayMs?: number }) {
  const log: Array<{ path: string; page: number; order: string | null; status: string | null }> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let attempt = 0;
  const fetchImpl = async (input: any) => {
    const url = new URL(String(input), "http://fixture");
    const page = Number(url.searchParams.get("page"));
    const pageSize = Number(url.searchParams.get("pageSize"));
    const order = url.searchParams.get("order");
    if (page === 1) attempt++;
    log.push({ path: url.pathname, page, order, status: url.searchParams.get("status") });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, opts.delayMs ?? 5));
    opts.beforePage?.(page, attempt);
    const sorted = [...opts.rows].sort(order === "id"
      ? (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      : (a, b) => (a.updatedAt !== b.updatedAt ? (a.updatedAt < b.updatedAt ? 1 : -1) : a.id < b.id ? 1 : -1));
    const items = sorted.slice((page - 1) * pageSize, page * pageSize);
    inFlight--;
    const data: Row = { items };
    if (opts.withTotal !== false) data.total = opts.totalOverride ? opts.totalOverride(opts.rows) : opts.rows.length;
    return new Response(JSON.stringify({ code: "OK", message: "success", data }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { fetchImpl, log, get maxInFlight() { return maxInFlight; }, get attempts() { return attempt; } };
}

const pad = (n: number) => String(n).padStart(5, "0");
function makeRows(n: number, prefix = "s"): Row[] {
  // 修改时间故意跟 id 顺序不一样：每 7 张一个时间，后建的不一定后改
  return Array.from({ length: n }, (_, i) => ({ id: `${prefix}${pad(i)}`, trackingNo: `T${pad(i)}`, updatedAt: new Date(Date.UTC(2026, 10, 1) + ((i * 37) % 7) * 60_000).toISOString(), parentTrackingNo: null, hasChildren: false, packageCount: 3, products: [], itemName: "灯具" }));
}
const API = "apps/web/src/services/business-api.ts";

async function main() {
  await check("L1 第 1 页先回来，剩下 3 页同时拉（最多 4 个一起），一共拉 4 次", async () => {
    const srv = fakeServer({ rows: makeRows(1700) });
    const api = loadWebModule(API, srv.fetchImpl, []);
    const list = await api.fetchStaffShipments();
    assert.equal(list.length, 1700);
    assert.deepEqual(srv.log.map((x) => x.page), [1, 2, 3, 4]);
    assert.ok(srv.maxInFlight >= 2, `剩下几页没有同时拉（同时在路上最多 ${srv.maxInFlight} 个）`);
  });

  await check("L1b 页再多也最多 4 个一起拉（浏览器对一个网站最多 6 条连接，实时推送占 1 条）", async () => {
    const srv = fakeServer({ rows: makeRows(5200), delayMs: 15 });
    const api = loadWebModule(API, srv.fetchImpl, []);
    const list = await api.fetchAdminOrders();
    assert.equal(list.length, 5200);
    assert.equal(srv.log.length, 11);
    assert.ok(srv.maxInFlight <= 4, `同时在路上 ${srv.maxInFlight} 个，超过 4 个`);
    assert.ok(srv.maxInFlight >= 3, `同时在路上最多 ${srv.maxInFlight} 个，没真并发`);
  });

  await check("L2 员工运单、超管订单、尾端候选（普通 + 整柜）带 order=id；客户运单不带", async () => {
    for (const [fn, expectOrder] of [["fetchStaffShipments", "id"], ["fetchAdminOrders", "id"], ["fetchLastmileShipments", "id"], ["fetchFclLastmileShipments", "id"]] as const) {
      const srv = fakeServer({ rows: makeRows(600) });
      const api = loadWebModule(API, srv.fetchImpl, []);
      await api[fn]();
      assert.ok(srv.log.length > 0 && srv.log.every((x) => x.order === expectOrder), `${fn} 没带 order=${expectOrder}：${JSON.stringify(srv.log.map((x) => x.order))}`);
    }
    const srv = fakeServer({ rows: makeRows(600) });
    const api = loadWebModule(API, srv.fetchImpl, []);
    await api.fetchClientOrders?.();
    if (api.fetchClientOrders) assert.ok(srv.log.every((x) => x.order === null), "客户运单也带了 order=id（客户页按后端顺序显示，不能换）");
  });

  await check("L3 按 id 翻页拿回来，排回线上原来的顺序：修改时间倒序、一样再按 id 倒序", async () => {
    const rows = makeRows(1200);
    const srv = fakeServer({ rows });
    const api = loadWebModule(API, srv.fetchImpl, []);
    const list: Row[] = await api.fetchStaffShipments();
    const expected = [...rows].sort((a, b) => (a.updatedAt !== b.updatedAt ? (a.updatedAt < b.updatedAt ? 1 : -1) : a.id < b.id ? 1 : -1)).map((r) => r.id);
    assert.deepEqual(Array.from(list, (r) => r.id), expected); // Array.from：页面模块跑在另一个沙箱里，它的数组跟这边不是同一个原型
  });

  await check("L4 拉的过程中有人建了一张单（交界处拿到同一张两次）→ 去重 + 总数变了 → 整份重拉一次，第二遍对上就用", async () => {
    const rows = makeRows(1100);
    let inserted = false;
    const srv = fakeServer({
      rows,
      // 第一遍拉第 3 页之前，在最前面插一张 id 最小的（按 id 排在第 1 页，后面整体往后错一格）
      beforePage: (page, attempt) => { if (attempt === 1 && page === 3 && !inserted) { inserted = true; rows.push({ ...rows[0], id: "a0000", trackingNo: "NEW" }); } },
    });
    const api = loadWebModule(API, srv.fetchImpl, []);
    const list: Row[] = await api.fetchStaffShipments();
    assert.equal(srv.attempts, 2, `拉了 ${srv.attempts} 遍（应该第一遍对不上、重拉一遍）`);
    assert.equal(list.length, 1101);
    assert.equal(new Set(list.map((r) => r.id)).size, 1101, "有重复的");
    assert.ok(list.some((r) => r.id === "a0000"), "新建的那张没拿到");
  });

  await check("L4b 两遍都有人在建单（每遍交界处都拿到同一张两次）→ 用第二遍那份，同一张也只出现一次", async () => {
    const rows = makeRows(1100);
    let n = 0;
    const warns: string[] = [];
    const srv = fakeServer({ rows, beforePage: (page) => { if (page === 3) { n++; rows.push({ ...rows[0], id: `a${pad(n)}`, trackingNo: `NEW${n}` }); } } });
    const api = loadWebModule(API, srv.fetchImpl, warns);
    const list: Row[] = await api.fetchStaffShipments();
    assert.equal(srv.attempts, 2);
    assert.equal(new Set(Array.from(list, (r) => r.id)).size, list.length, `有重复的：${list.length} 条里只有 ${new Set(Array.from(list, (r) => r.id)).size} 个不同的`);
    assert.ok(warns.some((w) => w.includes("[列表对不上]")));
  });

  await check("L5 一直有人在改、重拉还对不上 → 用去重后的那份 + 控制台记一笔，正好拉两遍、不死循环", async () => {
    const rows = makeRows(1100);
    const warns: string[] = [];
    // 后端报的总数比实际多 3（模拟每遍都有人在删 / 建单），永远对不上
    const srv = fakeServer({ rows, totalOverride: (r) => r.length + 3 });
    const api = loadWebModule(API, srv.fetchImpl, warns);
    const list: Row[] = await api.fetchStaffShipments();
    assert.equal(srv.attempts, 2);
    assert.equal(list.length, 1100);
    assert.ok(warns.some((w) => w.includes("[列表对不上]")), "对不上没在控制台记");
  });

  await check("L6 客户运单（先分页再筛状态的老接口，total 是筛之前的数）对不上也不重拉", async () => {
    const srv = fakeServer({ rows: makeRows(700), totalOverride: () => 700 });
    const api = loadWebModule(API, srv.fetchImpl, []);
    if (!api.fetchClientOrders) return;
    // 客户运单接口返回的样子跟员工的不一样，这里只看拉了几遍
    await api.fetchClientOrders().catch(() => {});
    assert.equal(srv.attempts, 1);
  });

  await check("L7 超过 50 页：运单列表给前 2.5 万条 + 控制台喊；尾端候选抛 ListTruncatedError（带着拿到的那部分、已排好已筛好）", async () => {
    const rows = makeRows(25_400);
    {
      const warns: string[] = [];
      const srv = fakeServer({ rows, delayMs: 1 });
      const api = loadWebModule(API, srv.fetchImpl, warns);
      const list: Row[] = await api.fetchStaffShipments();
      assert.equal(srv.log.length, 50, `拉了 ${srv.log.length} 页`);
      assert.equal(list.length, 25_000);
      assert.ok(warns.some((w) => w.includes("[列表没拿全]")));
    }
    {
      const warns: string[] = [];
      const srv = fakeServer({ rows, delayMs: 1 });
      const api = loadWebModule(API, srv.fetchImpl, warns);
      let caught: any = null;
      try { await api.fetchLastmileShipments(); } catch (e) { caught = e; }
      assert.ok(caught instanceof api.ListTruncatedError, "尾端候选超了上限没抛 ListTruncatedError（会静默只给前一截，全系统审查 F2）");
      assert.equal(caught.total, 25_400);
      assert.equal(caught.items.length, 25_000);
      assert.ok(caught.items.every((c: Row) => typeof c.trackingNo === "string" && !("updatedAt" in c)), "抛出来的那部分不是工作台用的候选样子");
      assert.match(caught.message, /一共 25400 条/);
    }
  });

  await check("L8 不回 total 的接口：照老办法一页页拉到不满 500 条为止", async () => {
    const srv = fakeServer({ rows: makeRows(1234), withTotal: false });
    const api = loadWebModule(API, srv.fetchImpl, []);
    const list: Row[] = await api.fetchStaffShipments();
    assert.equal(list.length, 1234);
    assert.deepEqual(srv.log.map((x) => x.page), [1, 2, 3]);
  });

  await check("L9 尾端候选：普通的筛掉零件分柜父单，整柜照旧不筛", async () => {
    const rows: Row[] = [
      ...makeRows(3, "k"),
      { id: "p_zero", trackingNo: "PZ", updatedAt: "2026-11-01T00:00:00.000Z", parentTrackingNo: null, hasChildren: true, packageCount: 0, products: [] },
    ];
    const srv = fakeServer({ rows });
    const api = loadWebModule(API, srv.fetchImpl, []);
    const normal: Row[] = await api.fetchLastmileShipments();
    assert.ok(!normal.some((r) => r.id === "p_zero"), "普通尾端没筛掉零件分柜父单");
    const srv2 = fakeServer({ rows });
    const api2 = loadWebModule(API, srv2.fetchImpl, []);
    const fcl: Row[] = await api2.fetchFclLastmileShipments();
    assert.ok(fcl.some((r) => r.id === "p_zero"), "整柜原来不筛，现在被筛了");
    assert.ok(srv2.log.every((x) => x.path === "/staff/shipments"));
  });

  // ---------- 页面那头（源码）----------
  const read = (f: string) => fs.readFileSync(f, "utf8");
  const STAFF = read("apps/web/src/app/staff/page.tsx");
  const ADMIN = read("apps/web/src/app/admin/page.tsx");
  const FCL = read("apps/web/src/components/fcl/FclContainerWorkbench.tsx");
  const WS = read("apps/web/src/modules/lastmile/LastmileDispatchWorkspace.tsx");
  const CSS = read("apps/web/src/app/globals.css");

  await check("S1 员工端：派送单和可派送运单切到「尾端派送」才拉，打开页面不拉（原来一打开就拉 13 页）", async () => {
    assert.doesNotMatch(STAFF, /useEffect\(\(\) => \{ loadLmOrders\(\); loadLmShipments\(\); \}, \[\]\);/, "还留着打开页面就拉的老写法");
    const at = STAFF.indexOf('if (activeSection !== "staff-lastmile") return;');
    assert.ok(at > 0, "找不到「不在尾端派送这一栏就不拉」");
    const effect = STAFF.slice(STAFF.lastIndexOf("useEffect(", at), STAFF.indexOf("}, [activeSection]);", at) + 20);
    assert.match(effect, /void loadLmOrders\(\);\s*void loadLmShipments\(\);/);
    assert.match(effect, /\}, \[activeSection\]\);$/, "依赖不是「切了哪一栏」");
    // 全文件拉候选的地方：这个 effect、推送刷新、工作台的重试按钮（onLoadShipments）
    const calls = STAFF.match(/loadLmShipments\(/g) ?? [];
    assert.equal(calls.length, 2, `loadLmShipments( 出现 ${calls.length} 次（应为：这个 effect 一次 + 尾端推送刷新一次）`);
  });

  await check("S2 三处尾端候选（员工、超管、整柜）超了上限：拿到的那部分照样给、话写出来（静默刷新也写）", async () => {
    for (const [name, src, setErr] of [["员工", STAFF, "setLmShipmentsError(e.message)"], ["超管", ADMIN, "setLmShipmentsError(e.message)"], ["整柜", FCL, "setLmError(e.message)"]] as const) {
      const at = src.indexOf("if (e instanceof ListTruncatedError) {");
      assert.ok(at > 0, `${name}：没接住 ListTruncatedError`);
      const body = src.slice(at, src.indexOf("return;\n      }", at) + 8);
      assert.match(body, /if \(!lmShipmentsGate\.accept\(ticket, null\)\) return;/, `${name}：没过门闩就写（旧的会盖新的）`);
      assert.match(body, /setLmShipments\(e\.items as LastmileShipmentOption\[\]\);/, `${name}：没把拿到的那部分给页面`);
      assert.ok(body.includes(setErr), `${name}：没把「没拿全」写出来`);
      // 接住它这一段要在「静默刷新不报错」那句前面，不然静默刷新时话就丢了
      const silentAt = src.indexOf("if (silent", at);
      assert.ok(silentAt < 0 || silentAt > at, `${name}：静默刷新时「没拿全」被吞了`);
    }
  });

  await check("S3 派送工作台：列表有东西时，「没拿全」那句话照样显示在列表下面（原来只在列表空的时候显示）", async () => {
    assert.match(WS, /\{props\.shipmentsError && props\.lmShipments\.length > 0 \? \(\s*<div className="lastmile-picker-state lastmile-picker-state--error">\{props\.shipmentsError\}<\/div>/);
  });

  await check("S4 手机宽度：打字的框统一 16 号字（小于 16 号苹果手机一点就放大），勾选框不动、电脑上不变", async () => {
    const at = CSS.lastIndexOf("@media (max-width: 640px) {");
    const blockText = CSS.slice(at);
    assert.match(blockText, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\)[^{]*,\s*select,\s*textarea \{\s*font-size: 16px !important;/);
    // 这条选择器全文件只这一处，而且就在最后那个「640 以下」里（写到外面去电脑上也会变）
    const sel = 'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"])';
    assert.equal(CSS.split(sel).length - 1, 1, "这条规则不止一处");
    assert.ok(CSS.indexOf(sel) > at, "这条规则不在最后那个手机宽度段里");
  });

  console.log(`\n通过 ${checks - failures} / 失败 ${failures}`);
  if (failures) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
