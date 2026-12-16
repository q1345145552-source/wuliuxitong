import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseQuote, priceQuote } from "../apps/api/src/modules/sourcing/quote-rules";
import { calculate, controls, draft, events, groups, kinds, money, requestPhotos, steps } from "../apps/web/src/modules/sourcing-admin/workbench-rules";
import { sourcingError } from "../apps/web/src/modules/sourcing-admin/rules";
import { TH, ZH } from "../apps/web/src/modules/clearance-admin/messages";
import type { Message, Quote } from "../apps/web/src/services/sourcing-workbench-api";

const product = { id: "p", factoryId: "f", nameTh: "ถุง", nameZh: "袋", mainImageUrl: null,
  unit: "piece" as const, minOrderQty: 500, unitPriceFen: 850, images: [] };
const goods = { ...draft(0, "product", product, 600), price: "8.55" };
const sample = { ...draft(1, "sample"), itemName: "样品", price: "3.01" };
const fee = { ...draft(2, "other"), itemName: "包装", price: "0.04" };
assert.equal(draft(1, "sample", product).qty, "1");
assert.equal(draft(1, "product", product).qty, "500");
for (const ratio of ["0", "30", "40", "50", "100"]) {
  const result = calculate([goods, sample, fee], ratio);
  assert.equal(result.error, null);
  const saved = priceQuote(parseQuote({ lines: result.lines, depositPercent: result.depositPercent }), [product]);
  assert.equal(saved.lines[0].name, product.nameTh);
  assert.equal(saved.lines[1].name, sample.itemName);
  assert.equal(saved.totalFen, 513305);
  for (const field of ["totalFen", "depositFen", "balanceFen"] as const) assert.equal(result[field], saved[field]);
}
assert.equal(money(29), "¥0.29");
assert.equal(calculate([], "30").error, "sqNeed");
assert.equal(calculate([fee], "30").error, "sqNeed");
for (const price of ["", "-2", "1e3", "2.356", "0"]) assert.equal(calculate([{ ...goods, price }], "30").error, "sqInvalid");
for (const pct of ["", "-1", "5.5", "101"]) assert.equal(calculate([goods], pct).error, "sqPctError");
assert.equal(calculate([{ ...goods, qty: "999999999" }], "30").error, "sqLimit");
const q = { status: "confirmed", progress: "confirmed", depositPaidAt: null, balancePaidAt: null } as Quote;
assert.equal(controls(q, false).blocked, "sqFirstDeposit");
q.depositPaidAt = "now";
q.progress = "deposit_paid";
for (const next of ["ordered", "producing", "left_factory", "in_warehouse", "shipped"] as const) {
  assert.equal(controls(q, false).next, next);
  assert.equal(controls(q, false).blocked, next === "shipped" ? "sqFirstBalance" : null);
  if (next === "shipped") q.balancePaidAt = "now";
  assert.equal(controls(q, false).blocked, null);
  q.progress = next;
  assert.ok(controls(q, false).voidBlocked);
  assert.ok(!controls(q, true).voidBlocked);
}
assert.equal(controls(q, false).next, undefined);
const photos = [0, 1, 2, 500].map(n => ({ side: "client", imageUrl: String(n), createdAt: new Date(n).toISOString() } as Message));
assert.deepEqual(requestPhotos(photos, photos[0].createdAt), ["0", "1", "2"]);
for (const k of [...Object.values(events), ...Object.values(groups), ...Object.values(kinds), ...Object.values(steps)]) {
  assert.ok(TH[k] && ZH[k]);
  assert.doesNotMatch(TH[k] + ZH[k], /฿|泰铢|汇率|บาท|อัตราแลกเปลี่ยน/);
}
for (const file of ["quotes", "quote-rules"]) {
  const code = readFileSync("apps/api/src/modules/sourcing/" + file + ".ts", "utf8");
  for (const [, cause] of code.matchAll(/new BusinessError\("([^"]+)"/g)) {
    assert.equal(sourcingError(new Error(cause), "zh"), cause);
    assert.doesNotMatch(sourcingError(new Error(cause), "th"), /[\u4e00-\u9fff]/, cause);
  }
}
console.log("货源选品、出单与服务端金额一致、进度和权限、找货图、双语原因通过");
