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
  return Object.fromEntries(Object.entries(select).map(([key, spec]) => [key,
    spec === true ? row[key] : project(row[key], spec.select)]));
}
const now = Date.now();
const ships: Row[] = [];
const logs: Row[] = [];
function shipment(no: string, options: Row = {}): Row {
  const order: Row = { companyId: "co", clientId: "one", approvalStatus: "approved", shipments: [] };
  const row = { trackingNo: no, parentTrackingNo: null, companyId: "co", order, containerItems: [], statusLogs: [], ...options };
  order.shipments = [row]; ships.push(row); return row;
}
function log(id: string, ship: Row, status: string, age = 1000): void {
  const row = { id, shipment: ship, companyId: ship.companyId, toStatus: status, changedAt: new Date(now - age),
    remark: "员工备注 内部备注 柜号 MSKU1234567 泰国边境 测试员工", nextStop: "secret", operatorId: "secret", operatorName: "secret" };
  logs.push(row); ship.statusLogs.push(row);
}
const normal = shipment("NORMAL");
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
const kids = [shipment("P-1", { parentTrackingNo: "P" }), shipment("P-2", { parentTrackingNo: "P" })];
log("parent-duplicate", parent, "departed"); log("parent-early", parent, "inWarehouseCN");
for (const [i, kid] of kids.entries()) log(`child${i}`, kid, "departed");
for (const status of ["inVietnam", "customsCleared"]) {
  log(`parent-${status}`, parent, status);
  log(`child-${status}`, kids[0], status);
}
log("other-client", shipment("OTHER", { order: { ...normal.order, clientId: "two" } }), "departed");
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
(globalThis as any).__prisma = {
  shipment: { async findMany(args: Row) {
    reads++;
    assert.deepEqual(Object.keys(args.select).sort(), ["parentTrackingNo", "statusLogs"]);
    assert.deepEqual(args.select.statusLogs.select, { toStatus: true });
    return ships.filter((s) => matches(s, args.where)).map((s) => ({ parentTrackingNo: s.parentTrackingNo,
      statusLogs: s.statusLogs.filter((l: Row) => matches(l, args.select.statusLogs.where)).map((l: Row) => ({ toStatus: l.toStatus })) }));
  } },
  statusLog: { async findMany(args: Row) {
    reads++;
    assert.deepEqual(args.select, { id: true, toStatus: true, changedAt: true, shipment: { select: { trackingNo: true, parentTrackingNo: true } } });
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
  const result = await call(); assert.equal(result.status, 200);
  const data = result.payload.data;
  assert.deepEqual(Object.keys(data).sort(), ["items", "serverTime"]);
  assert.ok(Math.abs(Date.parse(data.serverTime) - Date.now()) < 5000);
  const ids = data.items.map((i: Row) => i.id);
  assert.deepEqual(new Set(ids), new Set(["step0", "step1", "step2", "step3", "step4", "step5", "step6", "child-inVietnam", "child-customsCleared", "child0", "child1", "parent-early", "shipped", "received"]));
  for (const item of data.items) {
    assert.deepEqual(Object.keys(item).sort(), ["changedAt", "id", "parentTrackingNo", "status", "trackingNo"]);
    assert.equal(item.parentTrackingNo, item.trackingNo.startsWith("P-") ? "P" : null);
  }
  assert.doesNotMatch(JSON.stringify(result.payload), /员工备注|内部备注|MSKU1234567|泰国边境|测试员工|remark|nextStop|operator|containerNo|batchNo|clientName|secret/);
  assert.deepEqual((await call()).payload.data.items, data.items);
  assert.deepEqual((await call("client", "empty")).payload.data.items, []);
  assert.deepEqual(new Set((await call("client", "two")).payload.data.items.map((i: Row) => i.id)), new Set(["other-client", "other-client-inVietnam", "other-client-customsCleared"]));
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
  assert.match(readFileSync("apps/api/src/main.ts", "utf8"), /registerClientNotificationRoutes\(app\)/);
  delete (globalThis as any).__prisma;
  console.log("PASS notifications: auth, ownership/company, approval/FCL, seven steps (including Vietnam/clearance), excluded steps, 30 days, future exclusion, safe fields, split dedup before limit, stable order, 100 limit, empty, server time, new events");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
