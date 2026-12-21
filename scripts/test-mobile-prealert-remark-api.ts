/** Real prealert/receive handlers, in-memory Prisma only; never connects to a database. */
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { requireRole, ok, fail } from "../apps/api/src/modules/core/http-utils";
import { validateProductRows } from "../apps/api/src/modules/orders/product-row-guard";
import { buildShipmentOrderEditDraft } from "../apps/web/src/modules/staff/utils";
import type { ShipmentItem } from "../apps/web/src/services/business-api";
import { guardLoadedModeEdit } from "../apps/api/src/modules/containers/loading-mode";
import { BusinessError } from "../apps/api/src/modules/core/business-error";
import { checkSanityAck, orderSanityIssues, recordSanityConfirmation } from "../apps/api/src/modules/core/data-sanity";
import { isOriginTransferStatus, TRANSFER_LOCKED_MESSAGE } from "../packages/shared-types/shipment-status";
type Row = Record<string, any>;
const orders = new Map<string, Row>(), shipments = new Map<string, Row>();
const logs: Row[] = [];
let sequence = 0, dbCalls = 0, race = false;
const tx: Row = {
  $queryRaw: async () => [],
  order: {
    async create({ data }: Row) {
      if (race) { orders.set(data.id, { ...data, createdAt: new Date() }); race = false; throw { code: "P2002" }; }
      assert.ok(!orders.has(data.id)); orders.set(data.id, { ...data, createdAt: new Date() });
    },
    async findFirst({ where }: Row) { const o = orders.get(where.id); return o && o.companyId === where.companyId ? o : null; },
    async update({ where, data }: Row) { Object.assign(orders.get(where.id)!, data); },
  },
  orderProduct: { async createMany() {}, async findMany() { return []; } },
  shipment: {
    async create({ data }: Row) { shipments.set(data.orderId, { ...data }); },
    async findUnique({ where }: Row) {
      const shipment = [...shipments.values()].find(s => s.id === where.id);
      return shipment ? { ...shipment, order: { transportMode: orders.get(shipment.orderId)!.transportMode } } : null;
    },
    async aggregate() { return { _sum: { packageCount: 0, weightKg: 0, volumeM3: 0 }, _count: 0 }; },
    async findMany() { return []; },
    async update({ where, data }: Row) {
      const s = [...shipments.values()].find(s => s.id === where.id)!;
      assert.equal(Object.hasOwn(data, "remark"), false, "receipt must not write shipment remark");
      Object.assign(s, data);
    },
  },
  statusLog: { async create({ data }: Row) { logs.push(data); } },
};
const prisma: Row = {
  $transaction: async (fn: any) => { dbCalls++; return fn(tx); },
  order: {
    async findUnique({ where }: Row) { dbCalls++; return orders.get(where.id); },
    async findFirst({ where }: Row) { dbCalls++; const o = orders.get(where.id); return o && o.companyId === where.companyId ? { ...o, shipments: [shipments.get(o.id)] } : null; },
  },
};
const source = fs.readFileSync("apps/api/src/modules/orders/routes.ts", "utf8");
const start = source.indexOf('  app.post("/client/prealerts",');
const end = source.indexOf('  /**\n   * 客户端删除预报单', start);
const handlers: Row = {};
const deps: Row = {
  app: { post(path: string, fn: any) { handlers[path] = fn; } }, prisma, requireRole, ok, fail, validateProductRows, BusinessError, guardLoadedModeEdit,
  // 国内仓整票转出（2026-12-18）：收货那段真代码会拦转出中的票，用共享里的真判断
  isOriginTransferStatus, TRANSFER_LOCKED_MESSAGE,
  RECEIVE_WAREHOUSE_IDS: ["wh_yiwu_01", "wh_guangzhou_01", "wh_dongguan_01", "wh_shenzhen_01"],
  normalizeDomesticTrackingNos: () => null, orderTotalsIssue: () => null,
  readCargoTypes: (_: any, products: Row[] = []) => ({ order: "normal", products: products.map(() => "normal") }), strictestCargoType: () => "normal",
  generatePrealertNo: async () => `DEMO${++sequence}`, assertClientNotBanned: async () => {}, PENDING_INBOUND: "pendingInbound",
  // 录入数不正常提醒（2026-12-22）：用真的；这里的单数都正常，不会碰到
  checkSanityAck, orderSanityIssues, recordSanityConfirmation,
};
assert.ok(start > 0 && end > start);
new Function(...Object.keys(deps), ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(deps));
const base = { warehouseId: "wh_guangzhou_01", transportMode: "sea", packageUnit: "box", products: [{ itemName: "Cargo", packageCount: 3, cargoType: "normal" }] };
async function call(body: Row, path = "/client/prealerts", userId = "one", companyId = "co", role = "client") {
  let status = 0, result: any;
  await handlers[path]({ body, auth: { userId, companyId, role }, headers: {} }, { status(v: number) { status = v; return this; }, json(v: any) { result = v; } });
  return { status, ...result };
}
async function main() {
  for (const remark of ["ท".repeat(201), "😀".repeat(201), 123, {}, ["text"]]) {
    const before = dbCalls, count = orders.size;
    assert.equal((await call({ ...base, remark })).status, 400);
    assert.equal(dbCalls, before); assert.equal(orders.size, count);
  }
  for (const [i, remark] of [undefined, null, "", " \n\t ", "  ระวังแตก 3 กล่อง\n", "柜号 MSKU1234567 <b>\"' 😀\nnext", "ท".repeat(200), "😀".repeat(200)].entries()) {
    const requestId = `remark-test-request-${i}`;
    const response = await call({ ...base, remark, requestId }); assert.equal(response.status, 200);
    const id = response.data.prealertId, s = shipments.get(id)!;
    const expected = typeof remark === "string" && remark.trim() ? `客户备注：${remark.trim()}` : null;
    assert.equal(s.remark, expected);
    const snapshot = JSON.stringify([...shipments.values()]), count = orders.size, logCount = logs.length;
    const retry = await call({ ...base, remark, requestId });
    const changedRetry = await call({ ...base, remark: "changed during retry", requestId });
    assert.equal(changedRetry.data.alreadyCreated, true); assert.equal(s.remark, expected, "retry never appends or overwrites the first remark");
    assert.equal(retry.data.alreadyCreated, true); assert.equal(retry.data.trackingNo, response.data.trackingNo);
    assert.equal(orders.size, count); assert.equal(logs.length, logCount); assert.equal(JSON.stringify([...shipments.values()]), snapshot);
    // A reused ID can neither disclose nor overwrite another customer's/company's record.
    assert.equal((await call({ ...base, requestId }, "/client/prealerts", "two")).status, 409);
    assert.equal((await call({ ...base, requestId }, "/client/prealerts", "one", "other")).status, 409);
    assert.equal((await call({ orderId: id }, "/staff/prealerts/receive", "staff", "co", "staff")).status, 200);
    assert.equal(shipments.get(id)!.remark, expected);
    assert.ok(logs.filter(l => l.shipmentId === s.id).every(l => l.remark !== expected));
  }
  race = true;
  const raced = await call({ ...base, remark: "original", requestId: "remark-race-request-01" });
  assert.equal(raced.status, 200); assert.equal(raced.data.alreadyCreated, true, "existing P2002 recovery retained");
  // Existing edit rule: omitted remark is untouched; explicit staff edit/clear is still allowed.
  assert.match(source, /remark: body\.remark !== undefined \? body\.remark\?\.trim\(\) \|\| null : undefined/);
  const savedRemark = "客户备注：ระวังแตก 3 กล่อง";
  const editDraft = buildShipmentOrderEditDraft({ remark: savedRemark } as ShipmentItem);
  editDraft.itemName = "Changed cargo";
  assert.equal(editDraft.remark, savedRemark, "editing other fields retains the customer remark");
  const editExpression = source.match(/remark: (body\.remark !== undefined \? body\.remark\?\.trim\(\) \|\| null : undefined)/)![1];
  const editRemark = new Function("body", `return ${editExpression}`);
  assert.equal(editRemark({}), undefined);
  assert.equal(editRemark({ remark: editDraft.remark }), savedRemark);
  assert.equal(editRemark({ remark: "staff edit" }), "staff edit");
  assert.equal(editRemark({ remark: "" }), null);
  assert.equal(editRemark({ remark: null }), null);
  console.log("PASS prealert remark: real create/receive handlers; trim/null/Thai/Unicode/200/201/non-string; atomic create payload; retry/P2002/scope; receipt preserves note; existing edit mapping retained (no DB)");
}
main().catch(e => { console.error(e); process.exitCode = 1; });
