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
/** 每条最多等 60 秒：被测代码要是挂住不回（比如到点不断开），这条算失败，别让整个脚本悄悄退出、还报 0（第 3 轮改坏验证时碰到过） */
const CHECK_TIMEOUT_MS = 60_000;
async function check(name: string, fn: () => Promise<void>) {
  checks++;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([fn(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`挂住了：${CHECK_TIMEOUT_MS / 1000} 秒没结束`)), CHECK_TIMEOUT_MS); })]);
    console.log(`✅ ${name}`);
  }
  catch (e) { failures++; console.log(`❌ ${name}\n   ${e instanceof Error ? e.message.split("\n").slice(0, 6).join("\n   ") : String(e)}`); }
  finally { if (timer) clearTimeout(timer); }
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

function loadWebModuleWithTimers(relative: string, fetchImpl: (input: any, init?: RequestInit) => Promise<Response>, timers: { setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (h: unknown) => void }) {
  const ctx = vm.createContext({ console: { ...console, warn: () => {} }, process: { env: {} }, URLSearchParams, URL, Response, Request, Headers, AbortController, atob, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, fetch: fetchImpl, Promise, Set, Map, Math, JSON, Array, Object, String, Number, Error, encodeURIComponent });
  const cache = new Map<string, any>();
  function load(file: string): any {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file);
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const mod = { exports: {} };
    cache.set(file, mod.exports);
    vm.runInContext(`(function(require,module,exports){${code}\n})`, ctx, { filename: file })((name: string) => load(path.resolve(path.dirname(file), name + (path.extname(name) ? "" : ".ts"))), mod, mod.exports);
    return mod.exports;
  }
  return load(relative);
}

/**
 * 慢网假环境：假时钟（到点的定时器才跑）+ 每一页什么时候回话头、内容一块块什么时候到都由测试说了算；能看到哪几页被断了。
 * 只给 S8c～S8g 用（列表每页时限、一轮里一页失败停掉其它页）。
 */
function slowNet(rows: Row[]) {
  let now = 0; let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const flush = () => new Promise((r) => setImmediate(r));
  const ck = {
    setTimeout: (fn: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id: unknown) => { timers.delete(id as number); },
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at; timers.delete(due[0]); due[1].fn(); await flush(); await flush();
      }
      now = target; await flush(); await flush();
    },
  };
  type Pg = { page: number; respond: (status?: number) => void; stream: () => (s: string | null) => void; aborted: boolean };
  const pages = new Map<number, Pg>();
  const enc = new TextEncoder();
  const bodyOf = (page: number) => JSON.stringify({ code: "OK", message: "success", data: { items: rows.slice((page - 1) * 500, page * 500), total: rows.length, appliedOrder: "id" } });
  const fetchImpl = (input: any, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const page = Number(new URL(String(input), "http://fixture").searchParams.get("page"));
    let streamCtl: ReadableStreamDefaultController<Uint8Array> | null = null;
    const pg: Pg = {
      page, aborted: false,
      respond: (status = 200) => resolve(new Response(status === 200 ? bodyOf(page) : JSON.stringify({ code: "ERR", message: "服务器出错了" }), { status })),
      stream: () => {
        const body = new ReadableStream<Uint8Array>({ start(c) { streamCtl = c; } });
        resolve(new Response(body, { status: 200 }));
        return (part) => { if (!streamCtl) return; if (part === null) streamCtl.close(); else streamCtl.enqueue(enc.encode(part)); };
      },
    };
    pages.set(page, pg);
    // 跟浏览器一样：发出去时开关已经拉了，当场就失败（不会挂着）
    if (init?.signal?.aborted) { pg.aborted = true; reject(Object.assign(new Error("aborted"), { name: "AbortError" })); return; }
    init?.signal?.addEventListener("abort", () => {
      pg.aborted = true;
      const err = Object.assign(new Error("aborted"), { name: "AbortError" });
      reject(err);
      try { (streamCtl as ReadableStreamDefaultController<Uint8Array> | null)?.error(err); } catch { /* 已经关了 */ }
    });
  });
  const api = loadWebModuleWithTimers("apps/web/src/services/business-api.ts", fetchImpl, ck);
  return { ck, pages, api, flush, bodyOf };
}

/** 假后端：rows 是全部数据；按 order=id 排或按修改时间倒序；能在某一页之前插一手（模拟拉的过程中有人改单） */
function fakeServer(opts: { rows: Row[]; withTotal?: boolean; totalOverride?: (rows: Row[]) => number; beforePage?: (page: number, attempt: number) => void; delayMs?: number; postFilter?: (row: Row) => boolean; ignoreOrder?: boolean }) {
  const log: Array<{ path: string; page: number; order: string | null; status: string | null }> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let attempt = 0;
  const fetchImpl = async (input: any) => {
    const url = new URL(String(input), "http://fixture");
    const page = Number(url.searchParams.get("page"));
    const pageSize = Number(url.searchParams.get("pageSize"));
    const order = opts.ignoreOrder ? null : url.searchParams.get("order");
    if (page === 1) attempt++;
    log.push({ path: url.pathname, page, order, status: url.searchParams.get("status") });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, opts.delayMs ?? 5));
    opts.beforePage?.(page, attempt);
    const sorted = [...opts.rows].sort(order === "id"
      ? (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      : (a, b) => (a.updatedAt !== b.updatedAt ? (a.updatedAt < b.updatedAt ? 1 : -1) : a.id < b.id ? 1 : -1));
    const items = sorted.slice((page - 1) * pageSize, page * pageSize).filter(opts.postFilter ?? (() => true));
    inFlight--;
    const data: Row = { items };
    if (opts.withTotal !== false) data.total = opts.totalOverride ? opts.totalOverride(opts.rows) : opts.rows.length;
    if (order === "id") data.appliedOrder = "id"; // 新后端认了就说一声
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
  // 没跑到最后（中途挂住、事件都跑完了 Node 自己退出）也算失败
  process.exitCode = 1;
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

  await check("L6 客户运单（先分页再筛状态的老接口，total 是筛之前的数）：回来的比 total 少也不重拉；同样的数据要是开了对总数会重拉", async () => {
    // 1000 条里每 3 条筛掉 1 条（分页之后才筛，total 照旧报 1000）
    const rows = makeRows(1000);
    const postFilter = (r: Row) => Number(r.id.slice(1)) % 3 !== 0;
    const srv = fakeServer({ rows, postFilter });
    const api = loadWebModule(API, srv.fetchImpl, []);
    await api.fetchClientOrders().catch(() => {});
    assert.equal(srv.attempts, 1, "客户运单误开了对总数（筛之前的 total 永远对不上，每次都白拉两遍）");
    // 反过来证明这组数据确实对不上：员工运单（开了对总数）碰上同样的后端会重拉
    const srv2 = fakeServer({ rows, postFilter });
    const api2 = loadWebModule(API, srv2.fetchImpl, []);
    await api2.fetchStaffShipments();
    assert.equal(srv2.attempts, 2, "（这组假数据没造出对不上，L6 等于没测）");
  });

  await check("L7 超过 50 页：按 id 翻页的留最近建的那一批（最早建的不要）；运单列表控制台喊，尾端候选抛 ListTruncatedError", async () => {
    const rows = makeRows(25_400); // id s00000（最早）～ s25399（最新）
    {
      const warns: string[] = [];
      const srv = fakeServer({ rows, delayMs: 1 });
      const api = loadWebModule(API, srv.fetchImpl, warns);
      const list: Row[] = await api.fetchStaffShipments();
      const ids = new Set(Array.from(list, (r) => r.id));
      assert.deepEqual(srv.log.map((x) => x.page).sort((a, b) => a - b), Array.from({ length: 51 }, (_, i) => i + 1), "该拉第 1 页（看总数）+ 最后 50 页");
      assert.ok(ids.has("s25399"), "最新建的那张没拿到（复查 dsh 第 1 轮：原来留的是最早的 2.5 万条）");
      assert.ok(!ids.has("s00000") && !ids.has("s00499"), "最早的第 1 页还留着");
      assert.equal(list.length, 24_900);
      assert.ok(warns.some((w) => w.includes("[列表没拿全]") && w.includes("最早建的 500 条")), warns.join(" | "));
    }
    {
      const warns: string[] = [];
      const srv = fakeServer({ rows, delayMs: 1 });
      const api = loadWebModule(API, srv.fetchImpl, warns);
      let caught: any = null;
      try { await api.fetchLastmileShipments(); } catch (e) { caught = e; }
      assert.ok(caught instanceof api.ListTruncatedError, "尾端候选超了上限没抛 ListTruncatedError（会静默只给一截，全系统审查 F2）");
      assert.equal(caught.total, 25_400);
      assert.equal(caught.items.length, 24_900);
      assert.ok(caught.items.some((c: Row) => c.id === "s25399") && !caught.items.some((c: Row) => c.id === "s00000"), "尾端候选留的不是最近建的那一批");
      assert.ok(caught.items.every((c: Row) => typeof c.trackingNo === "string" && !("updatedAt" in c)), "抛出来的那部分不是工作台用的候选样子");
      assert.match(caught.message, /一共 25400 条.*最早建的 500 条这里看不到/);
    }
  });

  await check("L7c 上线那一刻新前端碰上老后端（不认 order=id、也不说）：超上限时照老办法留前 50 页，不丢第 1 页、不说「最早建的」（复查 dsh 第 2 轮）", async () => {
    const rows = makeRows(25_400);
    const warns: string[] = [];
    const srv = fakeServer({ rows, delayMs: 1, ignoreOrder: true });
    const api = loadWebModule(API, srv.fetchImpl, warns);
    const list: Row[] = await api.fetchStaffShipments();
    assert.deepEqual(srv.log.map((x) => x.page).sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1), "老后端按修改时间给页，应照老办法拉前 50 页");
    assert.equal(list.length, 25_000);
    const w = warns.find((x) => x.includes("[列表没拿全]")) ?? "";
    assert.match(w, /其余 400 条/);
    assert.doesNotMatch(w, /最早建的/, "老后端没认按 id 排，不能说留的是最近建的");
    // 尾端候选碰上老后端：照样抛、照样说
    const srv2 = fakeServer({ rows, delayMs: 1, ignoreOrder: true });
    const api2 = loadWebModule(API, srv2.fetchImpl, []);
    let caught: any = null;
    try { await api2.fetchLastmileShipments(); } catch (e) { caught = e; }
    assert.ok(caught instanceof api2.ListTruncatedError);
    assert.equal(caught.keptNewest, false);
    assert.equal(caught.hidden, 400);
  });

  await check("L7d 尾端候选「看不到」的条数按没拿回来的算，不把按规则筛掉的零件分柜父单算进去（复查 dsh 第 2 轮）", async () => {
    const rows = makeRows(25_400);
    // 最近建的里有 100 张零件分柜父单：按规则本来就不列，但不是「看不到」
    for (let i = 25_300; i < 25_400; i++) Object.assign(rows[i], { hasChildren: true, packageCount: 0, parentTrackingNo: null });
    const srv = fakeServer({ rows, delayMs: 1 });
    const api = loadWebModule(API, srv.fetchImpl, []);
    let caught: any = null;
    try { await api.fetchLastmileShipments(); } catch (e) { caught = e; }
    assert.ok(caught instanceof api.ListTruncatedError);
    assert.equal(caught.items.length, 24_800, "零件分柜父单没筛掉");
    assert.equal(caught.hidden, 500, `看不到的应是最早建的 500 条，不是 ${caught.hidden}`);
    assert.match(caught.message, /最早建的 500 条这里看不到/);
  });

  await check("L7b 不回 total 的接口：正好 25000 条不算没拿全（多探一页是空的）；25001 条才算，提示写「超过」不写「一共 0 条」", async () => {
    {
      const warns: string[] = [];
      const srv = fakeServer({ rows: makeRows(25_000), withTotal: false, delayMs: 0 });
      const api = loadWebModule(API, srv.fetchImpl, warns);
      const list: Row[] = await api.fetchStaffShipments();
      assert.equal(list.length, 25_000);
      assert.ok(!warns.some((w) => w.includes("[列表没拿全]")), "正好 25000 条被误报成没拿全");
      assert.equal(srv.log.length, 51, "第 50 页满了没多探一页");
    }
    {
      const warns: string[] = [];
      const srv = fakeServer({ rows: makeRows(25_001), withTotal: false, delayMs: 0 });
      const api = loadWebModule(API, srv.fetchImpl, warns);
      await api.fetchStaffShipments();
      const w = warns.find((x) => x.includes("[列表没拿全]")) ?? "";
      assert.ok(w, "25001 条没报没拿全");
      assert.match(w, /超过 25000 条/);
      assert.doesNotMatch(w, /一共 0 条/);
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
    // 全文件拉候选 / 派送单的地方（不算注释）：这个 effect 一次 + 尾端推送刷新一次；工作台的按钮是把函数传进去，不是调用
    const code = STAFF.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
    for (const fn of ["loadLmShipments", "loadLmOrders"]) {
      const calls = code.match(new RegExp(`${fn}\\(`, "g")) ?? [];
      assert.equal(calls.length, 2, `${fn}( 出现 ${calls.length} 次（应为：这个 effect 一次 + 尾端推送刷新一次，别的地方一打开就拉了）`);
    }
  });

  await check("S2 三处尾端候选（员工、超管、整柜）超了上限：拿到的那部分照样给、话写出来（静默刷新也写）", async () => {
    for (const [name, src, setErr] of [["员工", STAFF, "setLmShipmentsError(e.message)"], ["超管", ADMIN, "setLmShipmentsError(e.message)"], ["整柜", FCL, "setLmShipmentsError(e.message)"]] as const) {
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

  await check("S2b 整柜：派送单、可派送整柜各报各的错（原来共用一个，派送单刷成功会把「没拿全」抹掉 —— 复查 Codex 第 1 轮 + 全系统审查 B4）", async () => {
    assert.doesNotMatch(FCL, /\blmError\b|setLmError\(/, "还有共用的 lmError");
    const orders = FCL.slice(FCL.indexOf("const loadLmOrders = useCallback("), FCL.indexOf("const loadLmShipments = useCallback("));
    assert.ok(orders.length > 50, "找不到整柜 loadLmOrders");
    assert.doesNotMatch(orders, /setLmShipmentsError/, "派送单那份还在动候选的报错（刷成功会把「没拿全」抹掉）");
    assert.match(orders, /setLmOrdersError\(""\)/);
    const ships = FCL.slice(FCL.indexOf("const loadLmShipments = useCallback("), FCL.indexOf("}, [lmShipmentsGate]);"));
    assert.match(ships, /setLmShipments\(list\);\s*\/\/[^\n]*\n\s*setLmShipmentsError\(""\);/, "候选完整拿全了没清掉上一次的「没拿全」");
    assert.doesNotMatch(ships, /setLmOrdersError/, "候选那份在动派送单的报错");
    assert.match(FCL, /shipmentsError=\{lmShipmentsError\}\s*ordersError=\{lmOrdersError\}/, "工作台两个报错位置没分开传");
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

  await check("S5 手机「运单管理」收紧只认超管、员工两页：客户「我的运单查询」和创建预报单弹窗不吃（复查 Codex / dsh 第 1 轮）", async () => {
    const CLIENT = read("apps/web/src/app/client/page.tsx");
    const at = CSS.indexOf("手机「运单管理」第一屏多放几张单");
    const end = CSS.indexOf("代理「运单」手机上", at);
    assert.ok(at > 0 && end > at, "找不到那一段");
    const block = CSS.slice(at, end);
    const rules = block.split("\n").filter((l) => /\{/.test(l) && !/^\s*(\/\*|\*)/.test(l));
    assert.ok(rules.length >= 10, "那一段的规则没找全");
    for (const r of rules) {
      assert.ok(r.includes(":is(.staff-shipment-workbench, .admin-shipment-workbench)"), `这条规则会碰到别的页：${r.trim()}`);
      assert.doesNotMatch(r, /(^|[^-])\.shipment-workbench/, `这条规则写了通用的 .shipment-workbench（客户页也用）：${r.trim()}`);
    }
    assert.match(ADMIN, /<section id="orders" className="shipment-workbench admin-shipment-workbench"/, "超管运单管理没挂专用类名");
    assert.doesNotMatch(CLIENT, /admin-shipment-workbench|staff-shipment-workbench/, "客户页挂上了超管 / 员工的类名");
  });

  // ---------- 超管订单列表加载器（真跑 modules/orders/order-list-loader.ts，假定时器）----------
  type Timer = { at: number; fn: () => void; id: number };
  function clock() {
    let now = 0; let seq = 0; const timers: Timer[] = [];
    return {
      setTimer: (fn: () => void, ms: number) => { const t = { at: now + ms, fn, id: ++seq }; timers.push(t); return t.id; },
      clearTimer: (id: unknown) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
      pending: () => timers.map((t) => t.at - now).sort((a, b) => a - b),
      /** 往前走 ms 毫秒，到点的定时器按先后跑 */
      async advance(ms: number) {
        const target = now + ms;
        for (;;) {
          timers.sort((a, b) => a.at - b.at);
          const t = timers[0];
          if (!t || t.at > target) break;
          timers.shift(); now = t.at; t.fn();
          await new Promise((r) => setImmediate(r));
        }
        now = target;
        await new Promise((r) => setImmediate(r));
      },
    };
  }
  function deferred<T>() { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
  const LOADER = "apps/web/src/modules/orders/order-list-loader.ts";
  function makeLoader(opts: { live?: () => boolean; hidden?: () => boolean } = {}) {
    const ck = clock();
    const state = { list: null as string[] | null, failCount: 0, recovered: 0, fetches: [] as Array<ReturnType<typeof deferred<string[]>>> };
    const mod = loadWebModule(LOADER, async () => new Response("{}"), []);
    const loader = mod.createOrderListLoader({
      fetchList: () => { const d = deferred<string[]>(); state.fetches.push(d); return d.promise; },
      apply: (list: string[]) => { state.list = list; },
      onFail: () => { state.failCount++; },
      onRecovered: () => { state.recovered++; },
      isLive: opts.live ?? (() => true),
      isHidden: opts.hidden ?? (() => false),
      setTimer: ck.setTimer,
      clearTimer: ck.clearTimer,
    });
    loader.start();
    return { loader, state, ck };
  }
  const flush = () => new Promise((r) => setImmediate(r));

  await check("O1 先发的 A 还在路上、后发的 B 先失败、A 后成功 → A 照样写进列表；但 B 排的重试不取消（A 比 B 旧，可能是删单前的那份），重试成功才停、才清红字（复查 Codex 第 1 轮 + dsh 第 2 轮）", async () => {
    const { loader, state, ck } = makeLoader();
    const a = loader.load(); const b = loader.load().catch((e: unknown) => e);
    state.fetches[1].reject(new Error("断网")); await flush();
    assert.equal(state.failCount, 1);
    assert.deepEqual(ck.pending(), [10_000]);
    state.fetches[0].resolve(["A-删单前"]);
    assert.equal(await a, "applied");
    assert.deepEqual(state.list, ["A-删单前"], "先发成功的那份没写进列表");
    assert.ok((await b) instanceof Error);
    assert.deepEqual(ck.pending(), [10_000], "比失败那次旧的成功把重试取消了（刚删的单会一直留在列表里）");
    assert.equal(state.recovered, 0, "比失败那次旧的成功不能算「补上了」（红字会被提前清掉）");
    await ck.advance(10_000);
    assert.equal(state.fetches.length, 3, "重试没去拉");
    state.fetches[2].resolve(["删单后"]); await flush(); await flush();
    assert.deepEqual(state.list, ["删单后"]);
    assert.equal(state.recovered, 1, "重试刷上了没说「补上了」（红字清不掉）");
    assert.deepEqual(ck.pending(), [], "补上了还在排重试");
  });

  await check("O1c 失败排了重试以后，比那次失败后发的一次（比如推送来的）成功了 → 排着的重试取消，不再白拉", async () => {
    const { loader, state, ck } = makeLoader();
    const b = loader.load().catch(() => {}); state.fetches[0].reject(new Error("断网")); await b;
    assert.deepEqual(ck.pending(), [10_000]);
    const c = loader.load(); state.fetches[1].resolve(["推送来的那次"]); assert.equal(await c, "applied");
    assert.deepEqual(state.list, ["推送来的那次"]);
    assert.deepEqual(ck.pending(), [], "已经补上了，排着的重试没取消（10 秒后还会白拉一遍整份订单）");
    assert.equal(state.recovered, 1, "推送 / 删单 / 保存这些入口刷上了没说「补上了」：重试取消了、红字却没人清（复查 dsh 第 4 轮）");
    await ck.advance(60_000);
    assert.equal(state.fetches.length, 2, "取消了还去拉");
  });

  await check("O1b 后发的还在路上时，先发的失败不报错、不排重试（让后发的那次说了算）；后发的再失败才报、才排（复查 dsh 第 2 轮）", async () => {
    const { loader, state, ck } = makeLoader();
    const a = loader.load(); const b = loader.load().catch((e: unknown) => e);
    state.fetches[0].reject(new Error("开页那次失败"));
    assert.equal(await a, "stale", "后发的还在路上，先发的失败不该抛（开页会写一条清不掉的「加载失败」）");
    assert.equal(state.failCount, 0);
    assert.deepEqual(ck.pending(), []);
    state.fetches[1].reject(new Error("后发的也失败"));
    assert.ok((await b) instanceof Error);
    assert.equal(state.failCount, 1);
    assert.deepEqual(ck.pending(), [10_000]);
  });

  await check("O2 后发的 B 先成功、先发的 A 后成功 → 不拿 A 的旧数盖 B，A 也算刷上了；后发成功以后先发的失败不报错", async () => {
    const { loader, state } = makeLoader();
    const a = loader.load(); const b = loader.load();
    state.fetches[1].resolve(["B"]); assert.equal(await b, "applied");
    state.fetches[0].resolve(["A-旧"]); assert.equal(await a, "applied");
    assert.deepEqual(state.list, ["B"], "旧的盖掉了新的");
    const c = loader.load(); const d = loader.load();
    state.fetches[3].resolve(["D"]); await d;
    state.fetches[2].reject(new Error("超时"));
    assert.equal(await c, "applied", "后发的已经成功显示了，先发那次的失败不该抛出来说「刷新失败」");
    assert.equal(state.failCount, 0);
  });

  await check("O3 推送连着时拉失败：10 秒后自己再拉；又失败 20 秒、40 秒、以后 60 秒；拉成功就停，并清掉旧红字", async () => {
    const { loader, state, ck } = makeLoader();
    const first = loader.load().catch(() => {});
    state.fetches[0].reject(new Error("500")); await first;
    assert.deepEqual(ck.pending(), [10_000]);
    for (const [i, wait] of [[1, 10_000], [2, 20_000], [3, 40_000], [4, 60_000], [5, 60_000]] as const) {
      await ck.advance(wait);
      assert.equal(state.fetches.length, i + 1, `第 ${i} 次重试没拉（等了 ${wait} 毫秒）`);
      state.fetches[i].reject(new Error("还是 500")); await flush(); await flush();
    }
    assert.deepEqual(ck.pending(), [60_000], "重试间隔没封顶在 60 秒");
    await ck.advance(60_000);
    state.fetches[6].resolve(["好了"]); await flush(); await flush();
    assert.deepEqual(state.list, ["好了"]);
    assert.equal(state.recovered, 1, "自动重试刷上了没说「补上了」");
    assert.deepEqual(ck.pending(), [], "成功了还在排重试");
    // 成功以后再失败：从 10 秒重新算
    const again = loader.load().catch(() => {}); state.fetches[7].reject(new Error("x")); await again;
    assert.deepEqual(ck.pending(), [10_000], "成功过一次以后没从 10 秒重新算");
  });

  await check("O4 推送断着时不重复拉（页面 10 秒一次的兜底在拉）；网页在后台先不拉、回到眼前再拉", async () => {
    {
      let live = false;
      const { loader, state, ck } = makeLoader({ live: () => live });
      const p = loader.load().catch(() => {}); state.fetches[0].reject(new Error("x")); await p;
      await ck.advance(10_000);
      assert.equal(state.fetches.length, 1, "推送断着时自动重试也去拉了（跟 10 秒兜底重复）");
      assert.deepEqual(ck.pending(), [], "推送断着时还在一直排");
      live = true;
    }
    {
      let hidden = true;
      const { loader, state, ck } = makeLoader({ hidden: () => hidden });
      const p = loader.load().catch(() => {}); state.fetches[0].reject(new Error("x")); await p;
      await ck.advance(10_000);
      assert.equal(state.fetches.length, 1, "网页在后台也去拉了");
      assert.equal(ck.pending().length, 1, "网页在后台时没接着排");
      hidden = false;
      await ck.advance(20_000);
      assert.equal(state.fetches.length, 2, "回到眼前没拉");
    }
  });

  await check("O5 页面关了（stop）：排着的重试取消、之后不再排；重新挂上（start）照常", async () => {
    const { loader, state, ck } = makeLoader();
    const p = loader.load().catch(() => {}); state.fetches[0].reject(new Error("x")); await p;
    loader.stop();
    assert.deepEqual(ck.pending(), []);
    const q = loader.load().catch(() => {}); state.fetches[1].reject(new Error("x")); await q;
    assert.deepEqual(ck.pending(), [], "页面关了还在排重试");
    loader.start();
    const r = loader.load().catch(() => {}); state.fetches[2].reject(new Error("x")); await r;
    assert.equal(ck.pending().length, 1);
  });

  await check("S6 超管页用这个加载器：推送连着没 / 网页在不在眼前接的是真的，卸载时停", async () => {
    const at = ADMIN.indexOf("const orderListLoader = useMemo(() => createOrderListLoader<");
    assert.ok(at > 0, "超管页没用 createOrderListLoader");
    const body = ADMIN.slice(at, ADMIN.indexOf("const loadOrders = orderListLoader.load;", at));
    assert.match(body, /fetchList: fetchAdminOrders,/);
    assert.match(body, /isLive: isRealtimeLive,/);
    assert.match(body, /isHidden: \(\) => typeof document !== "undefined" && document\.hidden,/);
    assert.match(body, /setTimer: \(fn, ms\) => window\.setTimeout\(fn, ms\),\s*clearTimer: \(handle\) => window\.clearTimeout\(handle as number\),/, "没把浏览器的定时器接进去");
    assert.match(body, /list\.sort\(compareAdminWaybillsByArrival\);\s*setOrderList\(list\);/, "写进列表前没按到仓日期排");
    assert.match(body, /orderListLoader\.start\(\);\s*return \(\) => orderListLoader\.stop\(\);/, "卸载时没停");
    assert.doesNotMatch(ADMIN, /orderListGate|createRequestGate\(\)\)\.current;\s*\n\s*\/\*\*\s*\n\s*\* 返回值告诉调用方/, "还留着老的「只认最新一次」门闩");
    assert.match(ADMIN, /setToast\(`导入完成：成功 \$\{success\}，失败 \$\{fail\}，失败明细见弹窗`\);\s*\}\s*(\/\/[^\n]*\n\s*)*await loadOrders\(\)\.catch\(\(\) => \{ \/\* 见上 \*\/ \}\);/, "批量导入后刷新列表没接住报错（会冒「未处理的错误」；列表没刷上由加载器单独那一行说）");
    const all = ADMIN.slice(ADMIN.indexOf("const loadAll = useCallback("), ADMIN.indexOf("[session, loadOverview, loadOpsOverview, loadStaff, loadClients, loadOrders, loadSessionMemory, loadKnowledgeGaps]"));
    assert.match(all, /loadOrders\(\)\.catch\(\(\) => \{ \/\* 见上 \*\/ \}\),/, "开页时订单列表失败又写回通用「加载失败」了（刷上了清不掉 —— 复查 dsh 第 3 轮；第 4 轮起改由加载器写单独那一行）");
    assert.match(body, /onFail: \(error\) => \{\s*setOrdersError\(true\);\s*setOrderListNotice\(`运单列表这次没拉下来：\$\{error instanceof Error \? error\.message : "未知错误"\}（稍后会自动重试）`\);\s*\},/, "失败时没写单独那一行");
    assert.match(body, /onRecovered: \(\) => \{\s*setOrderListNotice\(""\);\s*setMessage\(\(m\) => \(STALE_ORDER_LIST_MESSAGE\.test\(m\) \? "" : m\)\);\s*\},/, "补上了没清单独那一行 / 通用提示里那两句");
    // 单独那一行只有加载器写：页面别处不许 setOrderListNotice（不然又会被不相干的操作清掉 —— 复查 dsh 第 4 轮）
    assert.equal((ADMIN.match(/setOrderListNotice\(/g) ?? []).length, 2, "单独那一行除了加载器的失败 / 补上了，别处也在写");
    assert.match(ADMIN, /\{orderListNotice \? \(\s*<p role="status" style=\{\{ marginTop: 12, color: "var\(--c-red-deep\)" \}\}>\{orderListNotice\}<\/p>\s*\) : null\}/, "单独那一行没显示出来");
  });

  await check("S8 列表每页的时限分两段：等回话头 90 秒（含排队）、收内容 30 秒一点没收到才断；一轮共用一个开关（复查 dsh 第 3～5 轮）", async () => {
    const API_SRC = read("apps/web/src/services/business-api.ts");
    const fn = API_SRC.slice(API_SRC.indexOf("async function fetchListPage<T>("), API_SRC.indexOf("async function fetchAllPagesOnce<T>("));
    assert.match(API_SRC, /const LIST_PAGE_HEADERS_MS = 90_000;/);
    assert.match(API_SRC, /const LIST_PAGE_IDLE_MS = 30_000;/);
    assert.match(fn, /let timer = arm\(LIST_PAGE_HEADERS_MS\);/, "发出去时用的不是「等回话头」那段时限");
    assert.match(fn, /const stillReceiving = \(\) => \{ clearTimeout\(timer\); timer = arm\(LIST_PAGE_IDLE_MS\); \};/);
    assert.match(fn, /signal: controller\.signal,/);
    assert.match(fn, /stillReceiving\(\);\s*\/\/[^\n]*\n\s*const watch = response\.clone\(\)\.body;/, "收到回话头没换成「收内容」那段时限，或者没另拿一份来看进度");
    assert.match(fn, /const \{ done \} = await reader\.read\(\);\s*if \(done\) break;\s*stillReceiving\(\);/, "收到一块内容没重新计时");
    assert.match(fn, /await parseApiResponse<\{[^}]*\}>\(response\);/, "解析的不是原件（登录失效跳登录页那套认原件）");
    assert.match(fn, /if \(timedOut\) throw new Error\("请求超时，请检查网络后重试"\);/);
    assert.match(fn, /finally \{\s*clearTimeout\(timer\);\s*round\?\.removeEventListener\("abort", onRoundAbort\);\s*\}/);
  });

  await check("S8b 真跑：某一页一直不回 → 到点断开、整份报「请求超时」（不是一直挂着）", async () => {
    // 假的 setTimeout：30 秒那个立刻触发，看到点以后是不是真断、真报
    const pending: Array<() => void> = [];
    const fetchImpl = async (input: any, init?: RequestInit) => {
      const url = new URL(String(input), "http://fixture");
      if (url.searchParams.get("page") === "1") return new Response(JSON.stringify({ code: "OK", message: "success", data: { items: makeRows(500), total: 900, appliedOrder: "id" } }), { status: 200 });
      return new Promise<Response>((_, reject) => { init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))); });
    };
    const ctxTimers = { setTimeout: (fn: () => void, ms: number) => { if (ms >= 30_000) pending.push(fn); return pending.length; }, clearTimeout: () => {} };
    const api = loadWebModuleWithTimers(API, fetchImpl, ctxTimers);
    const p = api.fetchStaffShipments().then(() => "没报错", (e: Error) => e.message);
    await new Promise((r) => setImmediate(r));
    assert.ok(pending.length >= 1, "第 2 页没设 30 秒到点");
    pending.forEach((fn) => fn());
    const outcome = await Promise.race([p, new Promise((r) => setTimeout(() => r("挂住了：到点没断开"), 5000))]);
    assert.equal(outcome, "请求超时，请检查网络后重试");
  });

  await check("S8c 真跑：慢网上一页每 20 秒才来一块、一共 60 秒才收完 → 照样拉下来，不被 30 秒断掉（复查 dsh 第 4 轮）", async () => {
    // 假时钟：setTimeout 记下到点时刻，advance 往前走、到点的才跑
    let now = 0; let seq = 0; const timers = new Map<number, { at: number; fn: () => void }>();
    const ck = {
      setTimeout: (fn: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
      clearTimeout: (id: unknown) => { timers.delete(id as number); },
      advance: async (ms: number) => { now += ms; for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); } await new Promise((r) => setImmediate(r)); },
    };
    const enc = new TextEncoder();
    const page2 = JSON.stringify({ code: "OK", message: "success", data: { items: makeRows(1000).slice(500), total: 1000, appliedOrder: "id" } });
    const parts = [page2.slice(0, 30), page2.slice(30, 60), page2.slice(60)];
    // 放进对象里：变量写在回调里时，TS 会把它当成一直是 null（类型检查报「不能调用」）
    const feed: { push: ((s: string | null) => void) | null } = { push: null };
    const fetchImpl = async (input: any, init?: RequestInit) => {
      const url = new URL(String(input), "http://fixture");
      if (url.searchParams.get("page") === "1") return new Response(JSON.stringify({ code: "OK", message: "success", data: { items: makeRows(1000).slice(0, 500), total: 1000, appliedOrder: "id" } }), { status: 200 });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          feed.push = (s) => { if (s === null) controller.close(); else controller.enqueue(enc.encode(s)); };
          init?.signal?.addEventListener("abort", () => controller.error(Object.assign(new Error("aborted"), { name: "AbortError" })));
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const api = loadWebModuleWithTimers(API, fetchImpl, ck);
    let outcome: unknown = "还没回来";
    const p = api.fetchStaffShipments().then((list: Row[]) => { outcome = list.length; }, (e: Error) => { outcome = e.message; });
    for (let i = 0; i < 10 && !feed.push; i++) await new Promise((r) => setImmediate(r));
    const push = feed.push;
    assert.ok(push, "第 2 页没发出去");
    for (const part of parts) { await ck.advance(20_000); push(part); await new Promise((r) => setImmediate(r)); }
    await ck.advance(20_000); push(null);
    await Promise.race([p, new Promise((r) => setTimeout(r, 5000))]);
    assert.equal(outcome, 1000, `慢网还在收被断了（${outcome}）`);
  });

  await check("S8d 真跑：浏览器排队 / 服务器在算，第 2 页 35 秒才回话头、内容正常 → 照样拉下来（原来 30 秒从发出就算，还没轮上就被断 —— 复查 dsh 第 5 轮）", async () => {
    const net = slowNet(makeRows(1000));
    let outcome: unknown = "还没回来";
    void net.api.fetchStaffShipments().then((l: Row[]) => { outcome = l.length; }, (e: Error) => { outcome = e.message; });
    await net.flush(); net.pages.get(1)!.respond(); await net.flush(); await net.flush();
    assert.ok(net.pages.has(2), "第 2 页没发出去");
    await net.ck.advance(35_000);
    assert.equal(net.pages.get(2)!.aborted, false, "还没收到回话头 35 秒就被断了");
    net.pages.get(2)!.respond(); await net.ck.advance(0);
    assert.equal(outcome, 1000, String(outcome));
  });

  await check("S8e 真跑：回话头到了、内容 31 秒一点没来 → 断开、整份报「请求超时」", async () => {
    const net = slowNet(makeRows(1000));
    let outcome: unknown = "还没回来";
    void net.api.fetchStaffShipments().then((l: Row[]) => { outcome = l.length; }, (e: Error) => { outcome = e.message; });
    await net.flush(); net.pages.get(1)!.respond(); await net.flush(); await net.flush();
    const push = net.pages.get(2)!.stream(); await net.ck.advance(0);
    push(net.bodyOf(2).slice(0, 10)); await net.ck.advance(0);
    await net.ck.advance(31_000);
    assert.equal(net.pages.get(2)!.aborted, true, "内容 31 秒没动没断开");
    assert.equal(outcome, "请求超时，请检查网络后重试");
  });

  await check("S8f 真跑：第 2 页 80 秒才回话头、又过 20 秒才来内容 → 照样拉下来（收到回话头就该换成「收内容」那段时限，不能还按发出时算）", async () => {
    const net = slowNet(makeRows(1000));
    let outcome: unknown = "还没回来";
    void net.api.fetchStaffShipments().then((l: Row[]) => { outcome = l.length; }, (e: Error) => { outcome = e.message; });
    await net.flush(); net.pages.get(1)!.respond(); await net.flush(); await net.flush();
    await net.ck.advance(80_000);
    const push = net.pages.get(2)!.stream(); await net.ck.advance(0);
    await net.ck.advance(20_000);
    assert.equal(net.pages.get(2)!.aborted, false, "收到回话头 20 秒、发出 100 秒时被断了（回话头到了没重新计时）");
    push(net.bodyOf(2)); push(null); await net.ck.advance(0);
    assert.equal(outcome, 1000, String(outcome));
  });

  await check("S8g 真跑：一轮里第 2 页失败 → 还在拉的第 3～5 页一起断掉、第 6～7 页不再发（原来别的页照拉、还接着领后面的页，跟重试叠在一起 —— 复查 dsh 第 5 轮）", async () => {
    const net = slowNet(makeRows(3500)); // 7 页：第 1 页先拉，第 2～5 页同时拉，第 6、7 页排着
    let outcome: unknown = null; // 不用字符串当初值：原来初值本身就是字符串，下面只核「是不是字符串」等于没核（复查 dsh 第 6 轮）
    void net.api.fetchStaffShipments().then((l: Row[]) => { outcome = l.length; }, (e: Error) => { outcome = e.message; });
    await net.flush(); net.pages.get(1)!.respond(); await net.flush(); await net.flush();
    assert.deepEqual([...net.pages.keys()].sort(), [1, 2, 3, 4, 5]);
    const push3 = net.pages.get(3)!.stream(); await net.ck.advance(0); push3(net.bodyOf(3).slice(0, 20)); await net.ck.advance(0);
    net.pages.get(2)!.respond(500); await net.ck.advance(0); await net.ck.advance(0);
    // 报的必须是第 2 页那个原因：不能把它吞掉（最后变成别的报错），也不能一律说成「请求超时」（复查 dsh 第 6 轮：原来只核「是个字符串」，这两种改坏都还是绿）
    assert.equal(outcome, "服务器出错了", `第 2 页失败了整份要报第 2 页的原因，实际：${String(outcome)}`);
    for (const p of [3, 4, 5]) assert.equal(net.pages.get(p)!.aborted, true, `第 ${p} 页还在拉（一轮里一页失败了，其它页要一起断）`);
    assert.ok(!net.pages.has(6) && !net.pages.has(7), "一页失败以后还在领后面的页");
  });

  await check("S7 客户运单接口翻页时有 id 兜底（建单时间并列跨页时一张拿两次、一张拿不到，复查 dsh 第 1 轮）；2026-12-10 加的按到仓日期那种也有", async () => {
    const ORD = read("apps/api/src/modules/orders/routes.ts");
    const at = ORD.indexOf('app.get("/client/orders"');
    assert.ok(at > 0, "找不到 /client/orders");
    const block = ORD.slice(at, ORD.indexOf("app.get(", at + 10) > 0 ? ORD.indexOf("app.get(", at + 10) : at + 6000);
    assert.match(block, /prisma\.order\.findMany\(\{\s*where,[\s\S]{0,400}?orderBy: sortByArrival\s*\?\s*\[\{ shipDate: \{ sort: "desc", nulls: "last" \} \}, \{ createdAt: "desc" \}, \{ id: "desc" \}\]\s*:\s*\[\{ createdAt: "asc" \}, \{ id: "asc" \}\],\s*skip:/, "客户运单翻页排序没有 id 兜底");
  });

  console.log(`\n通过 ${checks - failures} / 失败 ${failures}`);
  process.exitCode = failures ? 1 : 0;
  if (failures) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
