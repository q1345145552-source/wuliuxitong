// 第 95 轮 工厂货源运费估算：共用算法、取值清单、接口参数校验（不连库）。连库部分在 test-sourcing-db.ts --freight。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CARGO_TYPES, CARTON_SPEC_KEYS, FREIGHT_MIN_CBM, SOURCING_WAREHOUSES, TRANSPORT_MODES,
  estimateFreight, formatYuan, goodsAmountFen, isCartonCm, landedTotal, type FreightEstimateInput,
} from "../packages/shared-types/sourcing-freight";
import { parseFreightChange } from "../apps/api/src/modules/sourcing/freight";
import { missingCartonSpec, parseProductCreate, parseProductUpdate } from "../apps/api/src/modules/sourcing/products";

let passes = 0;
function test(label: string, fn: () => void) {
  fn();
  passes++;
  console.log(`  ✅ ${label}`);
}

const base: FreightEstimateInput = { qty: 1000, unitsPerCarton: 100, lengthCm: 60, widthCm: 40, heightCm: 50, pricePerCbmFen: 55_000, minCbm: FREIGHT_MIN_CBM.sea };

test("清单：两个仓、两种运输方式、四种货型、低消海运 0.5 陆运 0.3", () => {
  assert.deepEqual([...SOURCING_WAREHOUSES], ["wh_yiwu_01", "wh_guangzhou_01"]);
  assert.deepEqual([...TRANSPORT_MODES], ["sea", "land"]);
  assert.deepEqual([...CARGO_TYPES], ["normal", "inspection", "sensitive", "special"]);
  assert.deepEqual(FREIGHT_MIN_CBM, { sea: 0.5, land: 0.3 });
  assert.deepEqual([...CARTON_SPEC_KEYS], ["cartonLengthCm", "cartonWidthCm", "cartonHeightCm", "unitsPerCarton", "cargoType", "shipWarehouseId"]);
});

test("整除：1000 个 / 每箱 100 = 10 箱，60×40×50 → 1.2 方 × ¥550 = ¥660", () => {
  assert.deepEqual(estimateFreight(base), { cartons: 10, cbm: 1.2, billableCbm: 1.2, freightFen: 66_000 });
});

test("有余数：1001 个 → 11 箱、1.32 方", () => {
  assert.deepEqual(estimateFreight({ ...base, qty: 1001 }), { cartons: 11, cbm: 1.32, billableCbm: 1.32, freightFen: 72_600 });
  assert.equal(estimateFreight({ ...base, qty: 1 })!.cartons, 1);
});

test("方数小于低消：海运按 0.5、陆运按 0.3", () => {
  // 1 箱 0.12 方
  assert.deepEqual(estimateFreight({ ...base, qty: 50 }), { cartons: 1, cbm: 0.12, billableCbm: 0.5, freightFen: 27_500 });
  assert.deepEqual(estimateFreight({ ...base, qty: 50, minCbm: FREIGHT_MIN_CBM.land, pricePerCbmFen: 80_000 }),
    { cartons: 1, cbm: 0.12, billableCbm: 0.3, freightFen: 24_000 });
  // 正好等于低消
  assert.equal(estimateFreight({ ...base, qty: 100, lengthCm: 50, widthCm: 50, heightCm: 200 })!.billableCbm, 0.5);
});

test("长宽高带 1 位小数，方数四舍五入到 3 位", () => {
  // 45.5 × 33.3 × 28.7 = 43484.805 cm³/箱；3 箱 = 0.130454415 方 → 0.130
  assert.deepEqual(estimateFreight({ ...base, qty: 3, unitsPerCarton: 1, lengthCm: 45.5, widthCm: 33.3, heightCm: 28.7, minCbm: 0 }),
    { cartons: 3, cbm: 0.13, billableCbm: 0.13, freightFen: 7150 });
  // 0.0005 方正好进位：10 × 10 × 5 cm = 500 cm³ = 0.0005 → 0.001
  assert.equal(estimateFreight({ ...base, qty: 1, unitsPerCarton: 1, lengthCm: 10, widthCm: 10, heightCm: 5, minCbm: 0 })!.cbm, 0.001);
  // 0.0004999 → 0
  assert.equal(estimateFreight({ ...base, qty: 1, unitsPerCarton: 1, lengthCm: 9.9, widthCm: 10, heightCm: 5, minCbm: 0 })!.cbm, 0);
});

test("浮点边界：0.1 + 0.2 等按定点算", () => {
  const odd = 0.1 + 0.2; // 0.30000000000000004
  assert.ok(isCartonCm(odd));
  assert.ok(!isCartonCm(0.15) && !isCartonCm(0) && !isCartonCm(-1) && !isCartonCm(10000) && !isCartonCm(Number.NaN));
  assert.ok(isCartonCm(9999.9) && isCartonCm(0.1));
  const a = estimateFreight({ ...base, qty: 1_000_000, unitsPerCarton: 1, lengthCm: odd * 100, widthCm: 10, heightCm: 10, minCbm: 0 })!;
  // 30 × 10 × 10 = 3000 cm³ × 100 万 = 3000 方整
  assert.equal(a.cbm, 3000);
  assert.equal(a.freightFen, 3000 * 55_000);
  // 计费方数 × 单价出 .5 分：0.001 方 × 500 分 = 0.5 分 → 1 分（四舍五入）；0.003 × 1.5 元同理
  assert.equal(estimateFreight({ ...base, qty: 2, unitsPerCarton: 1, lengthCm: 10, widthCm: 10, heightCm: 5, pricePerCbmFen: 500, minCbm: 0 })!.freightFen, 1);
  assert.equal(estimateFreight({ ...base, qty: 1, unitsPerCarton: 1, lengthCm: 10, widthCm: 10, heightCm: 30, pricePerCbmFen: 150, minCbm: 0 })!.freightFen, 0);
  assert.equal(estimateFreight({ ...base, qty: 1, unitsPerCarton: 1, lengthCm: 10, widthCm: 10, heightCm: 30, pricePerCbmFen: 167, minCbm: 0 })!.freightFen, 1);
  // 低消 0.1+0.2 也按 0.3
  assert.equal(estimateFreight({ ...base, qty: 1, minCbm: odd })!.billableCbm, 0.3);
});

test("大数量：100 万个，结果仍是精确整数", () => {
  const r = estimateFreight({ ...base, qty: 1_000_000, unitsPerCarton: 7, lengthCm: 33.3, widthCm: 22.2, heightCm: 11.1 })!;
  // ceil(1e6/7) = 142858 箱；333×222×111 = 8205786 个 (0.1cm)³/箱；× 142858 = 1172262176388 → 千分之一方 1172262.176388 → 1172262 → 1172.262 方
  assert.equal(r.cartons, 142_858);
  assert.equal(r.cbm, 1172.262);
  assert.equal(r.freightFen, 64_474_410); // 1172262 × 55000 / 1000
  assert.ok(Number.isSafeInteger(r.freightFen));
});

test("输入不合法返回 null", () => {
  for (const bad of [{ qty: 0 }, { qty: 1.5 }, { qty: -1 }, { unitsPerCarton: 0 }, { unitsPerCarton: 1_000_001 }, { lengthCm: 0 }, { widthCm: 10000 },
    { heightCm: 0.15 }, { pricePerCbmFen: 0 }, { pricePerCbmFen: 1.5 }, { minCbm: -0.1 }, { minCbm: Number.NaN }]) {
    assert.equal(estimateFreight({ ...base, ...bad }), null, JSON.stringify(bad));
  }
});

test("货款、合计、每个均摊（分，四舍五入）", () => {
  assert.equal(goodsAmountFen(1000, 850), 850_000);
  assert.equal(goodsAmountFen(1_000_000, 100_000_000), 100_000_000_000_000);
  assert.deepEqual(landedTotal(1000, 850_000, 66_000), { totalFen: 916_000, perUnitFen: 916 });
  assert.deepEqual(landedTotal(3, 100, 0), { totalFen: 100, perUnitFen: 33 }); // 33.33 → 33
  assert.deepEqual(landedTotal(3, 101, 0), { totalFen: 101, perUnitFen: 34 }); // 33.67 → 34
  assert.deepEqual(landedTotal(2, 1, 0), { totalFen: 1, perUnitFen: 1 }); // 0.5 → 1
  assert.deepEqual(landedTotal(4, 1, 1), { totalFen: 2, perUnitFen: 1 }); // 0.5 → 1
  assert.throws(() => landedTotal(0, 1, 1));
  assert.throws(() => goodsAmountFen(1.5, 1));
  assert.equal(formatYuan(55_000), "¥550");
  assert.equal(formatYuan(55_050), "¥550.50");
  assert.equal(formatYuan(1), "¥0.01");
});

test("产品接口：6 项可不带；带了按格式校验；null 清空；缺哪项按顺序列", () => {
  const good = { nameTh: "กระเป๋า", categoryId: "cat", factoryId: "f", unitPriceFen: 850, unit: "piece", minOrderQty: 1 };
  const spec = { cartonLengthCm: 60, cartonWidthCm: 40.5, cartonHeightCm: 0.1 + 0.2, unitsPerCarton: 100, cargoType: "inspection", shipWarehouseId: "wh_guangzhou_01" };
  const created = parseProductCreate({ ...good, ...spec });
  assert.ok(!("error" in created));
  assert.equal((created as unknown as Record<string, unknown>).cartonHeightCm, 0.3);
  assert.equal((created as unknown as Record<string, unknown>).cargoType, "inspection");
  assert.ok(!("cartonLengthCm" in (parseProductCreate(good) as object)));
  for (const [key, values] of Object.entries({
    cartonLengthCm: [0, -1, 10000, 12.34, "60", Number.NaN, Infinity], cartonWidthCm: [0], cartonHeightCm: [99999.9],
    unitsPerCarton: [0, 1.5, 1_000_001, "10"], cargoType: ["", "Normal", "danger"], shipWarehouseId: ["wh_shenzhen_01", "", "WH_YIWU_01"],
  })) for (const v of values) {
    assert.ok("error" in parseProductCreate({ ...good, [key]: v }), `${key}=${String(v)} 没被拒`);
    assert.ok("error" in parseProductUpdate({ id: "p", [key]: v }), `${key}=${String(v)} 没被拒`);
  }
  assert.deepEqual(parseProductUpdate({ id: "p", unitsPerCarton: null }), { id: "p", fields: { unitsPerCarton: null } });
  assert.deepEqual(missingCartonSpec({}), ["外箱长", "外箱宽", "外箱高", "每箱个数", "货型", "发货仓"]);
  assert.deepEqual(missingCartonSpec({ ...spec, unitsPerCarton: null, shipWarehouseId: undefined }), ["每箱个数", "发货仓"]);
  assert.deepEqual(missingCartonSpec(spec), []);
});

test("运价表参数：单价 1 分到 100 万元或 null；时效都填 1≤min≤max≤365 或都清空；重复、非白名单拒", () => {
  const cell = { warehouseId: "wh_yiwu_01", transportMode: "sea", cargoType: "normal" };
  assert.deepEqual(parseFreightChange({ rates: [{ ...cell, pricePerCbmFen: 58_000 }] }),
    { rates: [{ ...cell, pricePerCbmFen: 58_000 }], transit: [] });
  assert.ok(!("error" in parseFreightChange({ rates: [{ ...cell, pricePerCbmFen: null }] })));
  assert.ok(!("error" in parseFreightChange({ rates: [{ ...cell, pricePerCbmFen: 1 }, { ...cell, cargoType: "special", pricePerCbmFen: 100_000_000 }] })));
  for (const p of [0, -1, 100_000_001, 1.5, "580", undefined]) {
    assert.ok("error" in parseFreightChange({ rates: [{ ...cell, pricePerCbmFen: p }] }), `单价 ${String(p)} 没被拒`);
  }
  for (const bad of [{ warehouseId: "wh_shenzhen_01" }, { transportMode: "air" }, { cargoType: "danger" }]) {
    assert.ok("error" in parseFreightChange({ rates: [{ ...cell, ...bad, pricePerCbmFen: 1 }] }));
  }
  assert.match((parseFreightChange({ rates: [{ ...cell, pricePerCbmFen: 1 }, { ...cell, pricePerCbmFen: 2 }] }) as { error: string }).error, /重复/);
  const t = { warehouseId: "wh_guangzhou_01", transportMode: "land" };
  assert.ok(!("error" in parseFreightChange({ transit: [{ ...t, daysMin: 7, daysMax: 10 }] })));
  assert.ok(!("error" in parseFreightChange({ transit: [{ ...t, daysMin: 5, daysMax: 5 }] })));
  assert.ok(!("error" in parseFreightChange({ transit: [{ ...t, daysMin: null, daysMax: null }] })));
  for (const [daysMin, daysMax] of [[10, 7], [0, 5], [1, 366], [null, 5], [5, null], [1.5, 3], ["1", "3"]]) {
    assert.ok("error" in parseFreightChange({ transit: [{ ...t, daysMin, daysMax }] }), `时效 ${daysMin}–${daysMax} 没被拒`);
  }
  for (const body of [{}, { rates: [] }, { rates: "x" }, null]) assert.ok("error" in parseFreightChange(body));
});

test("迁移只加列加表，名字对", () => {
  const sql = readFileSync("apps/api/prisma/migrations/20261222_sourcing_freight/migration.sql", "utf8").replace(/--.*$/gm, "");
  assert.doesNotMatch(sql, /DROP (TABLE|COLUMN)|TRUNCATE|DELETE FROM|\bUPDATE\s+"?\w+"?\s+SET\b/i);
  for (const name of ["carton_length_cm", "carton_width_cm", "carton_height_cm", "units_per_carton", "cargo_type", "ship_warehouse_id",
    "sourcing_freight_rates", "sourcing_freight_transit"]) assert.ok(sql.includes(`"${name}"`), name);
  // 报价单不加运费：报价相关文件不引用运费模块
  for (const f of ["quotes.ts", "quote-routes.ts", "quote-rules.ts", "quote-products.ts"]) {
    assert.doesNotMatch(readFileSync(`apps/api/src/modules/sourcing/${f}`, "utf8"), /freight|sourcing-freight/i, f);
  }
});

console.log(`货源运费估算：${passes} 项通过`);
