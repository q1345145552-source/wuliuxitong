/** 真注册只读路由、用内存 Prisma 替身跑；不连库，不写数据。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../apps/api/src/server";

process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never?connect_timeout=1";
process.env.NODE_ENV = "test";
type Row = Record<string, any>;
// 通用 where 解释器（不抄接口业务过滤），让缺任一过滤条件都会真漏出测试数据。
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "AND") return (Array.isArray(value) ? value : [value]).every((v) => matches(row, v));
    if (key === "NOT") return (Array.isArray(value) ? value : [value]).every((v) => !matches(row, v));
    const actual = row[key];
    if (value === null || typeof value !== "object") return actual === value;
    return Object.entries(value).every(([op, operand]) => {
      if (op === "in") return (operand as unknown[]).includes(actual);
      if (op === "not") return actual !== operand;
      if (op === "gte") return actual >= (operand as Date);
      if (op === "lte") return actual <= (operand as Date);
      if (op === "none") return !actual.some((v: Row) => matches(v, operand as Row));
      if (op === "some") return actual.some((v: Row) => matches(v, operand as Row));
      return matches(actual, { [op]: operand });
    });
  });
}
function project(row: Row, select: Row): Row {
  return Object.fromEntries(Object.entries(select).map(([key, spec]) => {
    const value = row[key];
    if (spec === true || value === null || value === undefined) return [key, value ?? null];
    if (!Array.isArray(value)) return [key, project(value, spec.select)];
    // 库按 orderBy 排好再给；这里故意倒着给，接口不能依赖返回顺序以外的东西。
    return [key, [...value].reverse().map((item: Row) => project(item, spec.select))];
  }));
}
const now = Date.now();
const ships: Row[] = [];
const logs: Row[] = [];
function shipment(no: string, options: Row = {}): Row {
  // 内部内容全放上，证明品名之外的东西一项都带不出来。
  const order: Row = { companyId: "co", clientId: "one", approvalStatus: "approved", shipments: [], itemName: "鞋",
    remark: "secret 订单备注", receiverNameTh: "secret 收件人", receiverPhoneTh: "secret", receiverAddressTh: "secret", clientName: "secret",
    products: [
      { itemName: "包", sortOrder: 2, remark: "secret", domesticTrackingNo: "secret" },
      { itemName: " 鞋 ", sortOrder: 1, remark: "secret", domesticTrackingNo: "secret" },
      { itemName: "鞋", sortOrder: 3, remark: "secret", domesticTrackingNo: "secret" },
    ] };
  const row = { trackingNo: no, parentTrackingNo: null, companyId: "co", order, containerItems: [], statusLogs: [],
    itemName: "鞋", remark: "secret 运单备注", containerNo: "MSKU1234567", batchNo: "secret", ...options };
  if (row.order === order) order.shipments = [row];
  ships.push(row); return row;
}
function log(id: string, ship: Row, status: string, age = 1000): void {
  const row = { id, internalCorrection: false, shipment: ship, companyId: ship.companyId, toStatus: status, changedAt: new Date(now - age),
    remark: "员工备注 内部备注 柜号 MSKU1234567 泰国边境 测试员工", nextStop: "secret", operatorId: "secret", operatorName: "secret" };
  logs.push(row); ship.statusLogs.push(row);
}
const normal = shipment("NORMAL");
log("internal-only", normal, "inWarehouseCN");
logs[logs.length - 1].internalCorrection = true; // 即便事件类型在通知白名单，也不能推纠错入库。
for (const [i, status] of ["inWarehouseCN", "departed", "inVietnam", "customsCleared", "inWarehouseTH", "outForDelivery", "delivered"].entries()) log(`step${i}`, normal, status);
const excludedStatuses = ["loaded", "atPortCN", "exportCleared", "laosCleared", "unloading", "customsInspectCN", "borderDelay", "customsTH"];
for (const status of excludedStatuses) log(`not-allowed-${status}`, normal, status);
// 新增步骤同样受时间、客户、公司和整柜范围限制。
for (const status of ["inVietnam", "customsCleared"]) {
  log(`old-${status}`, normal, status, 31 * 86400000);
  log(`future-${status}`, normal, status, -86400000);
  log(`other-client-${status}`, shipment(`OTHER-${status}`, { order: { ...normal.order, clientId: "two" } }), status);
  log(`other-company-${status}`, shipment(`OTHERCO-${status}`, { companyId: "else", order: { ...normal.order, companyId: "else" } }), status);
}
log("old", normal, "departed", 31 * 86400000);
log("future", normal, "departed", -86400000);
const parent = shipment("P");
// 子单和父单是同一张订单：品名取订单的全部产品名，不取子单自己那一格。
parent.order.itemName = "茶叶"; parent.order.products = [{ itemName: "茶叶", sortOrder: 0 }, { itemName: "茶具", sortOrder: 1 }];
const kids = [shipment("P-1", { parentTrackingNo: "P", order: parent.order, itemName: "子单自己的品名" }), shipment("P-2", { parentTrackingNo: "P", order: parent.order, itemName: null })];
parent.order.shipments.push(...kids);
log("parent-duplicate", parent, "departed"); log("parent-early", parent, "inWarehouseCN");
for (const [i, kid] of kids.entries()) log(`child${i}`, kid, "departed");
for (const status of ["inVietnam", "customsCleared"]) {
  log(`parent-${status}`, parent, status);
  log(`child-${status}`, kids[0], status);
}
log("other-client", shipment("OTHER", { order: { ...normal.order, clientId: "two", itemName: "二号客户的货", products: [] } }), "departed");
// 品名边界：没有产品行的老单用订单品名；订单品名也空用运单自己的；都没有就是 null。
log("name-order", shipment("NAME-ORDER", { order: { ...normal.order, itemName: " 老单品名 ", products: [] } }), "departed");
log("name-shipment", shipment("NAME-SHIPMENT", { itemName: "运单品名", order: { ...normal.order, itemName: "", products: [] } }), "departed");
log("name-none", shipment("NAME-NONE", { itemName: null, order: { ...normal.order, itemName: "", products: [{ itemName: "  ", sortOrder: 0 }] } }), "departed");
log("name-long", shipment("NAME-LONG", { order: { ...normal.order, products: [{ itemName: "长".repeat(200), sortOrder: 0 }] } }), "departed");
log("other-company", shipment("OTHERCO", { companyId: "else", order: { ...normal.order, companyId: "else" } }), "departed");
for (const status of ["pending", "rejected"]) log(status, shipment(status, { order: { ...normal.order, approvalStatus: status } }), "departed");
for (const status of ["shipped", "received"]) log(status, shipment(status, { order: { ...normal.order, approvalStatus: status } }), "departed");
const fcl = shipment("FCL", { containerItems: [{ container: { isFcl: true } }] });
log("fcl", fcl, "departed");
for (const status of ["inVietnam", "customsCleared"]) log(`fcl-${status}`, fcl, status);
// 同订单的普通子单也必须一起被整柜规则排除。
const fclKid = shipment("FCL-1", { parentTrackingNo: "FCL", order: fcl.order });
fcl.order.shipments.push(fclKid); log("fcl-kid", fclKid, "departed");
let reads = 0;
let displayReads = 0;
// 同一个订单对象 = 同一张订单（造数据时子单直接拿原单的 order 对象）
const orderIds = new Map<Row, string>();
const orderIdOf = (s: Row) => { if (!orderIds.has(s.order)) orderIds.set(s.order, `o${orderIds.size}`); return orderIds.get(s.order)!; };
(globalThis as any).__prisma = {
  // 对外显示的号（2026-12-26）：一页一起查家底，一句查完（shipments/display-tracking-no.ts）。按那句 SQL 的意思在假数据上算
  async $queryRaw(strings: TemplateStringsArray, ...values: any[]) {
    reads++; displayReads++;
    const sql = strings.join("?").replace(/\s+/g, " ");
    assert.match(sql, /FROM shipments AS p LEFT JOIN shipments AS c ON c\.parent_tracking_no = p\.tracking_no AND c\.company_id = p\.company_id WHERE p\.company_id = \? AND p\.parent_tracking_no IS NULL AND p\.tracking_no = ANY\(\?::text\[\]\)/);
    // 只取单号、件数、订单、在不在柜里、子单下面有没有子单 —— 别的（备注、收件人、品名）一概不取；
    // 柜号只拿来判断「填没填」，不作为结果拿回来（2026-12-26 dsh 审查第 2 轮加的）
    assert.doesNotMatch(sql, /remark|receiver|item_name|batch_no/);
    assert.equal((sql.match(/container_no/g) ?? []).length, 1);
    assert.match(sql, /\(NULLIF\(btrim\(p\.container_no\), ''\) IS NOT NULL OR EXISTS/);
    const [companyId, list] = values;
    // 原单号整批一个数组参数（2026-12-30 第二批改成 = ANY(数组)；以前是 IN (…) 展开，那时是 Prisma.join 的 values）
    const parents: string[] = Array.isArray(list) ? list : list.values;
    const out: Row[] = [];
    for (const p of ships.filter((r) => r.companyId === companyId && r.parentTrackingNo === null && parents.includes(r.trackingNo))) {
      const base = { parent_tracking_no: p.trackingNo, parent_package_count: p.packageCount ?? null, parent_order_id: orderIdOf(p),
        parent_in_container: (p.containerItems ?? []).length > 0 || String(p.containerNo ?? "").trim() !== "" };
      const kids = ships.filter((c) => c.companyId === p.companyId && c.parentTrackingNo === p.trackingNo);
      if (kids.length === 0) out.push({ ...base, child_tracking_no: null, child_order_id: null, child_has_children: null });
      for (const c of kids) out.push({ ...base, child_tracking_no: c.trackingNo, child_order_id: orderIdOf(c), child_has_children: ships.some((g) => g.companyId === c.companyId && g.parentTrackingNo === c.trackingNo) });
    }
    return out;
  },
  shipment: { async findMany(args: Row) {
    reads++;
    assert.deepEqual(Object.keys(args.select).sort(), ["parentTrackingNo", "statusLogs"]);
    assert.deepEqual(args.select.statusLogs.select, { toStatus: true });
    return ships.filter((s) => matches(s, args.where)).map((s) => ({ parentTrackingNo: s.parentTrackingNo,
      statusLogs: s.statusLogs.filter((l: Row) => matches(l, args.select.statusLogs.where)).map((l: Row) => ({ toStatus: l.toStatus })) }));
  } },
  statusLog: { async findMany(args: Row) {
    reads++;
    // 明着写的 select：品名只带名字和排序，一次查询带出，不逐条再查。
    assert.deepEqual(args.select, { id: true, toStatus: true, changedAt: true, shipment: { select: { trackingNo: true, parentTrackingNo: true, itemName: true,
      order: { select: { itemName: true, products: { select: { itemName: true, sortOrder: true }, orderBy: { sortOrder: "asc" } } } } } } });
    assert.deepEqual(args.orderBy, [{ changedAt: "desc" }, { id: "desc" }]);
    assert.equal(args.take, 100);
    assert.equal(args.where.changedAt.lte.getTime() - args.where.changedAt.gte.getTime(), 30 * 86400000);
    return logs.filter((l) => matches(l, args.where)).sort((a, b) => b.changedAt - a.changedAt || b.id.localeCompare(a.id))
      .slice(0, args.take).map((l) => project(l, args.select));
  } },
};
async function main() {
  let handler: ((req: HttpRequest, res: HttpResponse) => unknown) | undefined;
  const { registerClientNotificationRoutes } = await import("../apps/api/src/modules/client-notifications/routes");
  registerClientNotificationRoutes({ get(path, h) { assert.equal(path, "/client/notifications"); handler = h; } } as MinimalHttpApp);
  async function call(role: string | null = "client", userId = "one", companyId = "co") {
    let status = 0; let payload: any;
    const res = { status(s: number) { status = s; return res; }, json(p: unknown) { payload = p; } };
    await handler!({ method: "GET", path: "/client/notifications", headers: {}, query: { clientId: "two", companyId: "else", pageSize: "999" },
      auth: role ? { role, userId, companyId, name: "secret", agentId: null } : undefined } as HttpRequest, res);
    return { status, payload };
  }
  for (const role of [null, "staff", "admin", "agent"]) {
    const before = reads; assert.equal((await call(role)).status, role ? 403 : 401); assert.equal(reads, before);
  }
  const readsBefore = reads;
  const displayBefore = displayReads;
  const result = await call(); assert.equal(result.status, 200);
  // 查通知两次 + 对外显示的号最多一句（一页一起查，2026-12-26）：条数再多也是这几次
  assert.equal(reads - readsBefore - (displayReads - displayBefore), 2, "品名不能造成每条通知查一次库");
  assert.ok(displayReads - displayBefore <= 1, "显示号一页一句查完，不能每条通知查一次库");
  const data = result.payload.data;
  assert.deepEqual(Object.keys(data).sort(), ["items", "serverTime"]);
  assert.ok(Math.abs(Date.parse(data.serverTime) - Date.now()) < 5000);
  const ids = data.items.map((i: Row) => i.id);
  assert.deepEqual(new Set(ids), new Set(["step0", "step1", "step2", "step3", "step4", "step5", "step6", "child-inVietnam", "child-customsCleared", "child0", "child1", "parent-early", "shipped", "received", "name-order", "name-shipment", "name-none", "name-long"]));
  for (const item of data.items) {
    assert.deepEqual(Object.keys(item).sort(), ["changedAt", "displayTrackingNo", "id", "itemName", "parentTrackingNo", "status", "trackingNo"]);
    assert.equal(item.parentTrackingNo, item.trackingNo.startsWith("P-") ? "P" : null);
    // P 拆成了 P-1、P-2（真分柜）：照旧显示子单自己的号；原单就是它自己的号
    assert.equal(item.displayTrackingNo, item.trackingNo);
    assert.ok(item.itemName === null || (typeof item.itemName === "string" && item.itemName === item.itemName.trim() && item.itemName));
  }
  const nameOf = (id: string) => data.items.find((i: Row) => i.id === id).itemName;
  // 多款产品：全部名字按录入顺序、同名只出现一次（和轨迹接口同一个 productNamesLabel）。
  for (let i = 0; i < 7; i++) assert.equal(nameOf(`step${i}`), "鞋 / 包");
  // 子单显示所属订单的品名，父单同一张订单也一样。
  for (const id of ["child0", "child1", "child-inVietnam", "child-customsCleared", "parent-early"]) assert.equal(nameOf(id), "茶叶 / 茶具");
  assert.equal(nameOf("name-order"), "老单品名");
  assert.equal(nameOf("name-shipment"), "运单品名");
  assert.equal(nameOf("name-none"), null);
  assert.equal(nameOf("name-long"), "长".repeat(200));
  assert.doesNotMatch(JSON.stringify(result.payload), /员工备注|内部备注|MSKU1234567|泰国边境|测试员工|remark|nextStop|operator|containerNo|batchNo|clientName|receiver|收件人|订单备注|运单备注|子单自己的品名|二号客户的货|secret/);
  assert.deepEqual((await call()).payload.data.items, data.items);
  assert.deepEqual((await call("client", "empty")).payload.data.items, []);
  const second = (await call("client", "two")).payload.data.items;
  assert.deepEqual(new Set(second.map((i: Row) => i.id)), new Set(["other-client", "other-client-inVietnam", "other-client-customsCleared"]));
  // 客户二只拿到自己那票的品名，拿不到客户一的。
  assert.equal(second.find((i: Row) => i.id === "other-client").itemName, "二号客户的货");
  assert.doesNotMatch(JSON.stringify(second), /茶叶|茶具|老单品名|运单品名|长长/);
  // 最新事件、非白名单不增加、超过 100 条和并列时间顺序。
  log("new", normal, "outForDelivery", 0);
  assert.equal((await call()).payload.data.items[0].id, "new");
  for (const status of excludedStatuses) log(`ignored-${status}`, normal, status, 0);
  assert.equal((await call()).payload.data.items[0].id, "new");
  for (let i = 0; i < 120; i++) log(`bulk${String(i).padStart(3, "0")}`, normal, "departed", 500);
  const limited = (await call()).payload.data.items;
  assert.equal(limited.length, 100); assert.equal(limited[1].id, "bulk119"); assert.equal(limited[99].id, "bulk021");
  // 两个新增步骤都能排到最新，且不依赖运输方式字段。
  for (const [i, status] of ["inVietnam", "customsCleared"].entries()) {
    const id = `zz-latest-${i}`;
    log(id, normal, status, 0);
    assert.equal((await call()).payload.data.items[0].id, id);
  }
  // 没分柜（2026-12-26）：原单 0 件、只拆出一张子单 → 子单的通知显示原单号；点开的地址照旧按原单号
  const wholeOrder: Row = { ...normal.order, clientId: "three", shipments: [] };
  const wholeParent = shipment("W", { order: wholeOrder, packageCount: 0, containerNo: null });
  const wholeKid = shipment("W-1", { parentTrackingNo: "W", order: wholeOrder, packageCount: 5 });
  wholeOrder.shipments = [wholeParent, wholeKid];
  log("whole-kid", wholeKid, "departed");
  const shownFor = async () => (await call("client", "three")).payload.data.items.map((i: Row) => [i.id, i.trackingNo, i.displayTrackingNo, i.parentTrackingNo]);
  assert.deepEqual(await shownFor(), [["whole-kid", "W-1", "W", "W"]]);
  // 原单还剩货（只装了一部分）：照旧显示子单号
  wholeParent.packageCount = 2;
  assert.deepEqual(await shownFor(), [["whole-kid", "W-1", "W-1", "W"]]);
  // 原单件数没记：不当 0，照旧显示子单号
  wholeParent.packageCount = null;
  assert.deepEqual(await shownFor(), [["whole-kid", "W-1", "W-1", "W"]]);
  // 原单只填了旧的「柜号」那一格：也算在柜里，照旧显示子单号
  wholeParent.packageCount = 0;
  wholeParent.containerNo = "OLD123";
  assert.deepEqual(await shownFor(), [["whole-kid", "W-1", "W-1", "W"]]);
  wholeParent.containerNo = null;
  // 原单自己在柜里（6 月以前的老样子）：照旧显示子单号
  wholeParent.containerItems = [{ container: { isFcl: false } }];
  assert.deepEqual(await shownFor(), [["whole-kid", "W-1", "W-1", "W"]]);
  wholeParent.containerItems = [];
  // 子单下面又拆了子单（多级，线上没有）：中间那层照旧显示自己的号
  const grandKid = shipment("W-1-1", { parentTrackingNo: "W-1", order: wholeOrder, packageCount: 1 });
  wholeOrder.shipments.push(grandKid);
  assert.deepEqual(await shownFor(), [["whole-kid", "W-1", "W-1", "W"]]);
  ships.splice(ships.indexOf(grandKid), 1); wholeOrder.shipments.pop();
  assert.deepEqual(await shownFor(), [["whole-kid", "W-1", "W", "W"]]);
  // 历史脏数据：客户三的子单 V-9 记着客户一的原单号 V（V 名下只有它这一张）—— 不能把客户一的原单号显示给客户三
  // 原单不带旧柜号（造数据默认塞了一个）：只靠「同一张订单」这一条挡住，才测得出这一条
  const victim = shipment("V", { packageCount: 0, containerNo: null });
  const dirty = shipment("V-9", { parentTrackingNo: "V", order: wholeOrder, packageCount: 1 });
  wholeOrder.shipments.push(dirty);
  log("dirty-kid", dirty, "departed", 950);
  const withDirty = await shownFor();
  assert.deepEqual(withDirty.find((r: unknown[]) => r[0] === "dirty-kid"), ["dirty-kid", "V-9", "V-9", "V"]);
  assert.doesNotMatch(JSON.stringify((await call("client", "three")).payload), /"displayTrackingNo":"V"/);
  void victim;
  logs.splice(logs.findIndex((l) => l.id === "dirty-kid"), 1); dirty.statusLogs.length = 0;
  // 又装了第二张子单（真分柜）：两张都显示自己的号
  const wholeKid2 = shipment("W-2", { parentTrackingNo: "W", order: wholeOrder, packageCount: 1 });
  wholeOrder.shipments.push(wholeKid2);
  log("whole-kid2", wholeKid2, "departed", 900);
  assert.deepEqual(await shownFor(), [["whole-kid2", "W-2", "W-2", "W"], ["whole-kid", "W-1", "W-1", "W"]]);
  assert.match(readFileSync("apps/api/src/main.ts", "utf8"), /registerClientNotificationRoutes\(app\)/);
  delete (globalThis as any).__prisma;
  console.log("PASS notifications: auth, ownership/company, approval/FCL, seven steps (including Vietnam/clearance), excluded steps, 30 days, future exclusion, safe fields, item names (all products, child uses order, fallbacks, empty, one query), split dedup before limit, stable order, 100 limit, empty, server time, new events");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
