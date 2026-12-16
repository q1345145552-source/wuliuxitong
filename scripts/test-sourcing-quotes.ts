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
assert.equal(paths.length, 14);
for (const [, method, path] of paths) {
  assert.ok(routes.split("*/")[0].includes(path));
  if (method === "post") assert.equal(topicForWrite(path), "sourcing");
}
console.log("报价金额边界、行校验、泰国日期、接口清单和实时主题通过");
