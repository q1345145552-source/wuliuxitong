/**
 * 客户查运单的列表按到仓日期排（2026-12-10，老板：「今天有客户反馈查询运单的时间很乱」「把管理员的改动逻辑同步到客户端」）。
 *
 * 员工 / 管理员「运单管理」11-23 起：到仓日期新的在上 → 同一天后录入的在上 → 运单号兜底（waybill-sort.ts）。
 * 这次同步到客户两处：
 *   ① 湘泰客户网页「我的运单」：拿全量后在页面上用同一份比较函数排；表格加「到仓日期」一列；手机宽度灰字「发货」改叫「到仓」；
 *   ② Double H 手机端运单列表：一页一页加载，后台 /client/orders 传 sort=arrival 才按到仓日期排（不传照旧按录入先后）。
 * 不连库：后台真路由（从源码截出来，内存桩按 Prisma 的排序意思排）；网页那页的接线看源码（同一份比较函数、两处分页都取排好的那份、
 * 表头 / 格子 / 列宽三处对得上）。PostgreSQL 真排序另在线上只读核过（见 docs/sessions/2026-12-10-client-waybill-sort.md）。
 */
import assert from "node:assert/strict";
import { customerTimeline } from "../apps/api/src/modules/shipments/customer-timeline";
import fs from "node:fs";
import ts from "typescript";
import { requireRole, ok, fail } from "../apps/api/src/modules/core/http-utils";
import { EXCLUDE_FCL_ORDER } from "../apps/api/src/modules/core/fcl-scope";
import { classifyStatusGroup, matchesShipmentListFilter } from "../packages/shared-types/shipment-status";
import { compareWaybillsByArrival } from "../apps/web/src/modules/shipment/waybill-sort";

type Row = Record<string, any>;
let pass = 0;
let failCount = 0;
const cases: Array<[string, () => void | Promise<void>]> = [];
const check = (name: string, fn: () => void | Promise<void>) => cases.push([name, fn]);
const read = (p: string) => fs.readFileSync(p, "utf8");

/* ─────────── 内存里的订单：到仓日期、录入时间各不相同，再放几张同一天的、没填的、空串的 ─────────── */
const rows: Row[] = [];
function add(no: string, shipDate: string | null, createdAt: string, extra: Row = {}) {
  const row: Row = {
    id: `o_${no}`, orderNo: no, companyId: "co", clientId: "one", approvalStatus: "approved", warehouseId: "wh_yiwu_01",
    domesticTrackingNo: null, itemName: "货", transportMode: "sea", products: [], shipDate,
    createdAt: new Date(createdAt), updatedAt: new Date(createdAt), ...extra,
  };
  row.shipments = [{ id: `s_${no}`, trackingNo: no, companyId: "co", parentTrackingNo: null, domesticTrackingNo: null,
    currentStatus: "inWarehouseCN", statusLogs: [], containerItems: [] }];
  rows.push(row);
  return row;
}
// 录入先后跟到仓日期不一致（补录）：这正是客户觉得「乱」的样子
add("YW0001900", "2026-12-05", "2026-12-07T02:53:00Z");
add("SZ261200588", "2026-12-05", "2026-12-07T09:00:00Z"); // 同一天到仓、后录入 → 排在上面
add("GZ8027774", "2026-12-10", "2026-12-10T03:00:00Z");
add("JL20260701-3051", "2026-07-01", "2026-12-08T01:00:00Z"); // 很晚才补录的老货
add("YW0001100", "2026-06-01", "2026-06-01T01:00:00Z");
add("SZ260702773", "2026-12-30", "2026-07-31T01:00:00Z"); // 线上真有的年份手误：照填的排
add("NODATE1", null, "2026-12-09T01:00:00Z"); // 没填 → 最后
add("GZ8027700", "2026-11-20", "2026-11-20T05:00:00Z");
add("GZ8027701", "2026-11-20", "2026-11-21T05:00:00Z");
add("OTHER1", "2026-12-31", "2026-12-10T01:00:00Z", { clientId: "two" }); // 别家客户的，不许出现
// 另一位客户：到仓日期写得不规范。线上 12-10 没有 2 月 31 日、99-99、前后空格、带时间、空串、短写法这几种；
// 有年份手误（0226-06-14、0026-08-07，两边排法一样）。管理员改单那一格原来收得进「2 月 31 日」，12-11 起拦住了
// （test-audit-0927-fixes-db.ts #13）；万一老数据里有，两边排法见 A5
add("DIRTY1", "2026-12-06", "2026-12-01T01:00:00Z", { clientId: "dirty" });
add("DIRTY2", "2026-02-31", "2026-12-02T01:00:00Z", { clientId: "dirty" });
add("DIRTY3", "2026-99-99", "2026-12-03T01:00:00Z", { clientId: "dirty" });
add("DIRTY4", " 2026-12-05", "2026-12-04T01:00:00Z", { clientId: "dirty" });
add("DIRTY5", "2026-12-05 00:00:00", "2026-12-05T01:00:00Z", { clientId: "dirty" });
add("DIRTY6", "", "2026-12-06T01:00:00Z", { clientId: "dirty" });
add("DIRTY7", null, "2026-12-07T01:00:00Z", { clientId: "dirty" });
add("DIRTY8", "2026-8-7", "2026-12-08T01:00:00Z", { clientId: "dirty" });
add("DIRTY9", "0026-08-07", "2026-12-09T01:00:00Z", { clientId: "dirty" });

/** Prisma orderBy 的意思：字符串按码点比；desc + nulls last 时 null 放最后 */
function prismaCompare(a: Row, b: Row, orderBy: Row[]): number {
  for (const ord of orderBy) {
    const [key, spec] = Object.entries(ord)[0] as [string, any];
    const dir = typeof spec === "string" ? spec : spec.sort;
    const nulls = typeof spec === "string" ? (dir === "desc" ? "first" : "last") : spec.nulls; // PostgreSQL 默认：desc 时 null 在前
    const av = a[key] instanceof Date ? a[key].getTime() : a[key];
    const bv = b[key] instanceof Date ? b[key].getTime() : b[key];
    if (av == null || bv == null) {
      if (av == null && bv == null) continue;
      return (av == null) === (nulls === "first") ? -1 : 1;
    }
    if (av === bv) continue;
    const d = av < bv ? -1 : 1;
    return dir === "desc" ? -d : d;
  }
  return 0;
}
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]: [string, any]) => {
    if (k === "AND") return (Array.isArray(v) ? v : [v]).every((w) => matches(row, w));
    if (k === "OR") return v.some((w: Row) => matches(row, w));
    const actual = row[k];
    if (v && typeof v === "object") {
      if ("some" in v) return (actual ?? []).some((r: Row) => matches(r, v.some));
      if ("none" in v) return !(actual ?? []).some((r: Row) => matches(r, v.none));
      if ("in" in v) return v.in.includes(actual);
      if ("contains" in v) {
        // 搜索词里的 % _ \ 后台转义过（LIKE 字面量），这里去掉转义后当普通子串比，不分大小写
        const needle = String(v.contains).replace(/\\(.)/g, "$1").toLowerCase();
        return typeof actual === "string" && actual.toLowerCase().includes(needle);
      }
      return actual != null && matches(actual, v);
    }
    return actual === v;
  });
}
const seenOrderBy: Row[][] = [];
const prisma = {
  order: {
    async count({ where }: Row) { return rows.filter((r) => matches(r, where)).length; },
    async findMany({ where, skip, take, orderBy, include }: Row) {
      seenOrderBy.push(orderBy);
      assert.equal(include.shipments.take, 1);
      return rows.filter((r) => matches(r, where)).sort((a, b) => prismaCompare(a, b, orderBy)).slice(skip, skip + take);
    },
  },
  // 子单号（2026-12-26，只给网页「运单号」框搜 -1 用）：一页一起查一次，子单也按「是自己的单」过滤
  shipment: {
    async findMany({ where, select, orderBy }: Row) {
      // 子单的订单也要（跟原单同一张订单才算，2026-12-26 审查第 2 轮）
      assert.deepEqual(select, { trackingNo: true, parentTrackingNo: true, orderId: true });
      assert.deepEqual(orderBy, { trackingNo: "asc" });
      assert.equal(typeof where.order?.clientId, "string", "子单也要按客户过滤");
      return rows.flatMap((r) => r.shipments.map((s: Row) => ({ ...s, orderId: r.id, order: { clientId: r.clientId } })))
        .filter((s) => matches(s, where)).map((s) => ({ trackingNo: s.trackingNo, parentTrackingNo: s.parentTrackingNo, orderId: s.orderId }));
    },
  },
};
const source = read("apps/api/src/modules/orders/routes.ts");
const start = source.indexOf('  app.get("/client/orders",');
const end = source.indexOf("  // ===== 客户端付款 =====", start);
assert.ok(start > 0 && end > start, "找不到 /client/orders 那一段");
const compiled = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
let handler: any;
const deps: Row = {
  app: { get(path: string, fn: any) { assert.equal(path, "/client/orders"); handler = fn; } }, prisma, requireRole, ok, fail, EXCLUDE_FCL_ORDER,
  classifyClientStatusGroup: classifyStatusGroup, matchesShipmentListFilter,
  loadOrderTotalMetrics: async () => new Map(), loadPartialAhead: async () => new Map(), companyContainerNosForMasking: async () => [],
  customerTimeline, sanitizeRemarkForClient: (v: any) => v, decToNumber: (v: any) => v, loadProductImagesForOrders: async () => new Map(), loadOrderProducts: async () => new Map(),
};
new Function(...Object.keys(deps), compiled)(...Object.values(deps));
async function call(query: Row, userId = "one") {
  let status = 0;
  let body: any;
  await handler({ query, auth: { role: "client", userId, companyId: "co" }, headers: {} },
    { status(s: number) { status = s; return this; }, json(b: any) { body = b; } });
  assert.equal(status, 200, JSON.stringify(body));
  return body.data;
}
async function allPages(query: Row, pageSize: number): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; page <= 20; page++) {
    const d = await call({ ...query, page: String(page), pageSize: String(pageSize) });
    out.push(...d.items.map((r: Row) => r.trackingNo));
    if (page * pageSize >= d.total) break;
  }
  return out;
}
/** 员工页「运单管理」那份比较函数排出来的先后（客户网页这次也用它；管理员页同一套规则，只是没填到仓日期时退到建单日期） */
const staffOrder = rows.filter((r) => r.clientId === "one")
  .map((r) => ({ trackingNo: r.shipments[0].trackingNo, shipDate: r.shipDate, createdAt: r.createdAt.toISOString() }))
  .sort(compareWaybillsByArrival).map((r) => r.trackingNo);

/* ─────────── 一、后台 /client/orders ─────────── */

check("A1 不传 sort：照旧按录入先后（最早的在前）—— 湘泰网页、手机首页「最近运单」、客服卡片都靠它；回包一个字段都不多", async () => {
  seenOrderBy.length = 0;
  const d = await call({});
  assert.deepEqual(seenOrderBy[0], [{ createdAt: "asc" }, { id: "asc" }]);
  assert.deepEqual(Object.keys(d), ["items", "page", "pageSize", "total", "supportsShipmentIdQuery"], "回包字段、先后都跟原来一样");
  const s = await call({ search: "GZ80" });
  assert.deepEqual(Object.keys(s), ["items", "page", "pageSize", "total", "supportsShipmentIdQuery", "supportsFuzzySearch"], "不传 sort 的搜索也一样");
  assert.equal(d.items[0].trackingNo, "YW0001100");
  for (const v of ["created", "ARRIVAL", "arrival2", " "]) {
    seenOrderBy.length = 0;
    await call({ sort: v });
    assert.deepEqual(seenOrderBy[0], [{ createdAt: "asc" }, { id: "asc" }], `sort=${JSON.stringify(v)} 不该改先后`);
  }
});

check("A2 sort=arrival：到仓日期新的在上 → 同一天后录入的在上 → 编号兜底；没填的排最后；跟员工页（客户网页）那份排出来一模一样；回包明说按到仓日期排了", async () => {
  seenOrderBy.length = 0;
  const d = await call({ sort: "arrival", pageSize: "50" });
  assert.deepEqual(seenOrderBy[0], [{ shipDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }]);
  assert.equal(d.appliedSort, "arrival");
  const got = d.items.map((r: Row) => r.trackingNo);
  assert.deepEqual(got, staffOrder);
  assert.deepEqual(got.slice(0, 4), ["SZ260702773", "GZ8027774", "SZ261200588", "YW0001900"]);
  assert.equal(got.at(-1), "NODATE1");
  assert.ok(!got.includes("OTHER1"), "别家客户的单不许出现");
});

check("A3 sort=arrival 一页一页往下拿（手机端那样）：不重、不漏、先后跟一次拿全一样", async () => {
  for (const size of [1, 2, 3, 4]) {
    const paged = await allPages({ sort: "arrival" }, size);
    assert.deepEqual(paged, staffOrder, `每页 ${size} 张`);
    assert.equal(new Set(paged).size, paged.length);
  }
});

check("A4 sort=arrival 跟按单号模糊搜（手机端搜索框）一起用：搜到的照样按到仓日期排，回包还带 supportsFuzzySearch", async () => {
  seenOrderBy.length = 0;
  const d = await call({ sort: "arrival", search: "GZ80", pageSize: "50" });
  assert.equal(d.supportsFuzzySearch, true);
  assert.equal(d.appliedSort, "arrival");
  assert.deepEqual(seenOrderBy[0], [{ shipDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }]);
  assert.deepEqual(d.items.map((r: Row) => r.trackingNo), ["GZ8027774", "GZ8027701", "GZ8027700"]);
});

check("A5 已知差别（老数据才会有：12-11 起管理员改单也拦住不存在的日子，各条写入的路都拦了）：网页去空格、只看开头 10 位，不存在的日子 / 短写法 / 空串 / null 当没填排最后；数据库按整串排 —— 这几种写法两边先后不一样，规范的一样", async () => {
  const d = await call({ sort: "arrival", pageSize: "50" }, "dirty");
  const db = d.items.map((r: Row) => r.trackingNo);
  assert.deepEqual(db, ["DIRTY3", "DIRTY8", "DIRTY1", "DIRTY5", "DIRTY2", "DIRTY9", "DIRTY4", "DIRTY6", "DIRTY7"], "数据库：按整串从大到小（这里按字符码比），空串在 null 前");
  const web = rows.filter((r) => r.clientId === "dirty")
    .map((r) => ({ trackingNo: r.shipments[0].trackingNo, shipDate: r.shipDate, createdAt: r.createdAt.toISOString() }))
    .sort(compareWaybillsByArrival).map((r) => r.trackingNo);
  assert.deepEqual(web, ["DIRTY1", "DIRTY5", "DIRTY4", "DIRTY9", "DIRTY8", "DIRTY7", "DIRTY6", "DIRTY3", "DIRTY2"], "网页：去空格、看开头 10 位的真实日子排（年份手误 0026 照填的排），别的当没填按录入倒序排最后");
  // 规范的那张（2026-12-06）两边都排在其他规范日子前面；年份手误 0026-08-07 两边都在 2026 年的后面
  const tidy = (list: string[]) => list.filter((x) => ["DIRTY1", "DIRTY9"].includes(x));
  assert.deepEqual(tidy(db), ["DIRTY1", "DIRTY9"]);
  assert.deepEqual(tidy(web), ["DIRTY1", "DIRTY9"]);
});

/* ─────────── 二、湘泰客户网页「我的运单」 ─────────── */

const client = read("apps/web/src/app/client/page.tsx");

check("B1 网页用的就是员工 / 管理员那一份比较函数，在显示这一步排（写 queriedOrders 的入口不用各改一遍）", () => {
  assert.match(client, /import \{ compareWaybillsByArrival \} from "\.\.\/\.\.\/modules\/shipment\/waybill-sort";/);
  assert.match(client, /const sortedOrders = useMemo\(\(\) => \[\.\.\.queriedOrders\]\.sort\(compareWaybillsByArrival\), \[queriedOrders\]\);/);
  // 电脑宽表、手机宽度两处分页都取排好的那份；不许再有直接切 queriedOrders 显示的
  assert.equal((client.match(/sortedOrders\.slice\(\(currentPage - 1\) \* pageSize, currentPage \* pageSize\)/g) ?? []).length, 2);
  assert.doesNotMatch(client, /queriedOrders\.slice\(/);
});

check("B2 表格加「到仓日期」一列：表头、每行格子、列宽三处对得上（物流状态后面、品名前面）", () => {
  // 「我的运单」那张表（页面上更前面还有预报单那张）：从它的列宽那一行往后找表头
  const at = client.indexOf("<GridColgroup widths={CLIENT_COL_WIDTHS}");
  assert.ok(at > 0);
  const head = client.slice(client.indexOf("<thead><tr", at), client.indexOf("</tr></thead>", at));
  const titles = [...head.matchAll(/<th[^>]*>([^<]+)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(titles, ["唛头", "运单号", "物流状态", "到仓日期", "品名", "尺寸(cm)", "体积 (m³)", "重量 (kg)", "总箱数", "运输", "备注", "操作"]);
  const widths = /const CLIENT_COL_WIDTHS = \[([^\]]+)\] as const;/.exec(client)![1]!.split(",").map((x) => x.trim());
  const detail = /const CLIENT_DETAIL_COL_WIDTHS = \[([^\]]+)\] as const;/.exec(client)![1]!.split(",").map((x) => x.trim());
  const expanded = widths.flatMap((w) => (w === "...CLIENT_DETAIL_COL_WIDTHS" ? detail : [w]));
  assert.equal(expanded.length, titles.length, "列宽个数 = 表头个数");
  assert.deepEqual(expanded.slice(4, 6), detail, "品名 / 尺寸两格的宽度跟明细块一致");
  assert.equal(expanded[3], "100", "新加的 100 宽就在「到仓日期」那一格");
  assert.match(client, /<td colSpan=\{CLIENT_COL_WIDTHS\.length\} style=\{\{ padding: 0, border: "none" \}\}>/, "展开详情那一行横跨全部列");
  assert.equal(Number(/const CLIENT_FLEX_COL_INDEX = (\d+);/.exec(client)![1]), titles.indexOf("备注"), "弹性列还是「备注」");
  // 每行：状态格后面紧跟到仓日期格，再是品名 / 尺寸那块
  assert.match(client, /shipmentStatusWithPartialZh\(st, item\.partialAhead, CLIENT_STATUS_ZH_OVERRIDES\)\}<\/td>\s*\{\/\*[^*]*\*\/\}\s*<td style=\{gridTdStyle\}>\{item\.shipDate \|\| "—"\}<\/td>\s*\{\/\*[^*]*\*\/\}\s*<ProductDetailCell widths=\{CLIENT_DETAIL_COL_WIDTHS\}/);
});

check("B3 手机宽度下灰字：「发货」改叫「到仓」，跟员工 / 管理员手机列表同一个说法", () => {
  assert.match(client, /meta: item\.shipDate \? `\$\{warehouseLabel\(item\.warehouseId\)\} · 到仓 \$\{item\.shipDate\}` : warehouseLabel\(item\.warehouseId\),/);
  assert.doesNotMatch(client, /· 发货 \$\{/);
});

check("B4 导出 Excel 跟页面同一个先后（2026-12-11 老板「改到仓日期」）：重新拉回来的是录入先后，筛完用同一份比较函数排，再一行行写进表", () => {
  const start = client.indexOf("const exportMyOrders = async () => {");
  assert.ok(start > 0, "找不到 exportMyOrders");
  const body = client.slice(start, client.indexOf("const handleExport = async () => {", start));
  assert.match(body, /const matched = all\s*\.filter\(\(item\) => matchesShipmentFilter\(clientOrderFilterRow\(item as any, CLIENT_STATUS_ZH_OVERRIDES\), exportFilter\)\)\s*\.sort\(compareWaybillsByArrival\);/);
  // 写表用的就是排好的 matched，中间没有别的地方再按别的先后重排（Codex 12-11 建议：连写表那一句一起钉住、不许倒过来）
  assert.match(body, /const rows = matched\.map\(\(o: any\) => \(\{/);
  assert.match(body, /const ws = XLSX\.utils\.json_to_sheet\(rows\);/);
  assert.equal((body.match(/\.sort\(/g) ?? []).length, 1, "导出里只排这一次");
  assert.doesNotMatch(body, /\.reverse\(|\.toReversed\(|\.toSorted\(/, "排好以后不许再倒过来或另排");
  // 跟页面那份是同一个比较函数：用它排一份乱序的单，跟页面显示的一样
  const shuffled = [
    { trackingNo: "A1", shipDate: "2026-07-01", createdAt: "2026-12-08T01:00:00Z" },
    { trackingNo: "A2", shipDate: null, createdAt: "2026-12-09T01:00:00Z" },
    { trackingNo: "A3", shipDate: "2026-12-05", createdAt: "2026-12-07T02:53:00Z" },
    { trackingNo: "A4", shipDate: "2026-12-05", createdAt: "2026-12-07T09:00:00Z" },
    { trackingNo: "A5", shipDate: "2026-12-10", createdAt: "2026-12-10T03:00:00Z" },
  ];
  assert.deepEqual([...shuffled].sort(compareWaybillsByArrival as any).map((r) => r.trackingNo), ["A5", "A4", "A3", "A1", "A2"]);
});

/* ─────────── 三、Double H 手机端 ─────────── */

check("C1 手机运单列表要后台按到仓日期排；首页「最近运单」不传（它读录入顺序的最后几张）", () => {
  const page = read("apps/web/src/app/m/orders/page.tsx");
  assert.match(page, /fetchMobileOrders\(page, filter, query, controller\.signal, ORDER_PAGE_SIZE, warehouse, "arrival"\)/);
  const recent = read("apps/web/src/app/m/recent-orders-data.ts");
  assert.match(recent, /fetchMobileOrders\(page, "all", "", signal, pageSize\)/);
  assert.doesNotMatch(recent, /arrival/);
});

async function main() {
  for (const [name, fn] of cases) {
    try {
      await fn();
      pass += 1;
      console.log(`✅ ${name}`);
    } catch (e) {
      failCount += 1;
      console.log(`❌ ${name}\n   ${e instanceof Error ? e.message.split("\n").slice(0, 6).join("\n   ") : String(e)}`);
    }
  }
  console.log(`\n共 ${pass + failCount} 项，通过 ${pass}，失败 ${failCount}`);
  if (failCount > 0) process.exit(1);
}
void main();
