import { prisma } from "../apps/api/src/db/prisma";
import type { MinimalHttpApp } from "../apps/api/src/server";
import { registerSourcingQuoteRoutes } from "../apps/api/src/modules/sourcing/quote-routes";
import { productWindow, quoteProductFilter } from "../apps/api/src/modules/sourcing/quote-products";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseQuote, priceQuote } from "../apps/api/src/modules/sourcing/quote-rules";
import { topicForWrite } from "../apps/api/src/modules/realtime/topics";
import { thaiDateKey } from "../apps/api/src/modules/clearance/bills";

const line = { type: "sample", itemName: "样品", unitPriceFen: 833333, qty: 1 };
const calc = (lines: unknown[], depositPercent?: unknown) => priceQuote(parseQuote({ lines, depositPercent }), []);
assert.equal(calc([line]).depositFen, 250000);
assert.equal(calc([line]).balanceFen, 583333);
assert.equal(calc([{ ...line, unitPriceFen: 1 }], 50).depositFen, 1);
assert.equal(calc([line], 0).balanceFen, 833333);
assert.equal(calc([line], 100).balanceFen, 0);
assert.equal(calc(Array(20).fill({ ...line, unitPriceFen: 50000000 })).totalFen, 1000000000);
for (const v of [-1, 101, 1.5, null, "30"]) assert.throws(() => calc([line], v));
for (const v of [0, -1, 1.5, null, "2", Number.MAX_SAFE_INTEGER]) {
  assert.throws(() => calc([{ ...line, qty: v }]));
  assert.throws(() => calc([{ ...line, unitPriceFen: v }]));
}
for (const lines of [[], [null], Array(21).fill(line), [{ ...line, type: "other" }], [{ ...line, type: "bad" }],
  [{ ...line, qty: 1000000000 }], [{ ...line, productId: "missing" }]]) assert.throws(() => calc(lines));
for (const extra of [{ deliveryNote: "a".repeat(201) }, { remark: "b".repeat(1001) }])
  assert.throws(() => parseQuote({ lines: [line], ...extra }));
assert.equal(thaiDateKey(new Date("2026-12-31T16:59:59Z")), "20261231");
assert.equal(thaiDateKey(new Date("2026-12-31T17:00:00Z")), "20270101");
const routes = readFileSync("apps/api/src/modules/sourcing/quote-routes.ts", "utf8");
const paths = [...routes.matchAll(/app\.(get|post)\("([^"]+)"/g)];
assert.equal(paths.length, 15);
const filter = quoteProductFilter("myCompany", "  品  ");
assert.equal(filter.status, "listed");
assert.equal(filter.companyId, "myCompany");
assert.equal(filter.deletedAt, null);
assert.deepEqual(filter.OR?.map(x => Object.keys(x)[0]), ["nameTh", "nameZh"]);
assert.deepEqual(productWindow(0, 10, 12), { first: 10, rest: 0, offset: 0 });
assert.deepEqual(productWindow(10, 10, 12), { first: 2, rest: 8, offset: 0 });
assert.deepEqual(productWindow(20, 10, 12), { first: 0, rest: 10, offset: 8 });
for (const [, method, path] of paths) {
  assert.ok(routes.split("*/")[0].includes(path));
  if (method === "post") assert.equal(topicForWrite(path), "sourcing");
}
console.log("报价金额边界、行校验、泰国日期、接口清单和实时主题通过");

async function checkPicker() {
  const routes = new Map<string, Parameters<MinimalHttpApp["get"]>[1]>();
  registerSourcingQuoteRoutes({ get(path, handler) { routes.set(path, handler); }, post() {}, delete() {}, listen() {} });
  const path = "/staff/sourcing-quotes/products";
  const rows = [
    ["foreign", "other", "listed", "f"], ["offline", "mine", "offline", "f"],
    ["otherFactory", "mine", "listed", "g"], ["preferred", "mine", "listed", "f"],
  ].map(([id, companyId, status, manufacturerId]) => ({ id, companyId, status, manufacturerId, images: [] }));
  type Filter = { companyId: string; status: string; manufacturerId?: string | { not: string } };
  function select({ companyId, status, manufacturerId: factory }: Filter) {
    return rows.filter(r => r.companyId === companyId && r.status === status &&
      (!factory || (typeof factory === "string" ? factory === r.manufacturerId : factory.not !== r.manufacturerId)));
  }
  const tx = { sourcingProduct: {
    count: ({ where }: { where: Filter }) => select(where).length,
    findMany: ({ where, skip, take }: { where: Filter; skip: number; take: number }) => select(where).slice(skip, skip + take),
  } };
  const original = prisma.$transaction;
  try {
    Object.assign(prisma, { $transaction: (run: (db: typeof tx) => unknown) => run(tx) });
    for (const role of ["staff", "admin", "client", "agent"] as const) {
      let status = 0;
      let response: unknown;
      await routes.get(path)!({ path, method: "GET", headers: {}, body: {}, query: { companyId: "other", factoryId: "f" },
        auth: { companyId: "mine", userId: "without-grants", name: "staff", role, agentId: null } },
      { status(code) { status = code; return this; }, json(body) { response = body; } });
      if (role === "staff" || role === "admin") {
        assert.equal(status, 200);
        const { data } = response as { data: { items: { id: string }[]; total: number } };
        assert.equal(data.total, 2);
        assert.deepEqual(data.items.map(r => r.id), ["preferred", "otherFactory"]);
      } else assert.equal(status, 403);
    }
  } finally { Object.assign(prisma, { $transaction: original }); }
}
checkPicker().then(() => console.log("选品入口权限、公司隔离、上架条件和同厂优先通过"), e => { console.error(e); process.exitCode = 1; });
