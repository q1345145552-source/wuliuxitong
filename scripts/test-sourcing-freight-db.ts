// 第 95 轮 工厂货源运费估算（连库）。npm run test:sourcing-freight-db → test-sourcing-db.ts --freight，
// 复用第 84 轮的独立临时库（迁移连跑两遍）、真实 HTTP 服务和测试账号。
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import type { testSourcingInquiries } from "./test-sourcing-inquiries-db";

type Fixtures = Parameters<typeof testSourcingInquiries>[0] & { raw: PrismaClient; ADMIN_X: string; CX: string };
type Row = Record<string, any>;

export async function testSourcingFreight(f: Fixtures) {
  const { db, raw, test, must, expectFail, CO, OTHER_CO, ADMIN, ADMIN_X, C1, CX, STAFF_N, STAFF_R, AGENT, CAT1 } = f;
  const RATES = "/staff/sourcing-freight/rates", SET = "/admin/sourcing-freight/rates/set", HIST = "/admin/sourcing-freight/history";
  const P = {
    create: "/staff/sourcing-products/create", update: "/staff/sourcing-products/update", submit: "/staff/sourcing-products/submit",
    approve: "/staff/sourcing-review/approve", detail: "/staff/sourcing-products/detail", history: "/staff/sourcing-products/history",
    cDetail: "/client/sourcing-products/detail",
  };
  const spec = { cartonLengthCm: 60, cartonWidthCm: 40, cartonHeightCm: 35.5, unitsPerCarton: 100, cargoType: "inspection", shipWarehouseId: "wh_guangzhou_01" };
  const factory = await db.sourcingFactory.create({ data: { ...f.factory, createdBy: ADMIN, companyId: CO } });
  const base = { nameTh: "test r95 ทดสอบ ค่าขนส่ง", nameZh: "内部中文名", categoryId: CAT1, factoryId: factory.id, unitPriceFen: 850, unit: "piece", minOrderQty: 10 };
  const freightAudits = (companyId = CO) => db.auditLog.findMany({ where: { companyId, resourceType: "SourcingFreightRate" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  /** 直接在库里放一件上架中的老产品（没有装箱规格），带一张图 */
  const listedProduct = (data: Row = {}) => db.sourcingProduct.create({ data: {
    companyId: CO, status: "listed", listedAt: new Date(), nameTh: "test r95 ทดสอบ เก่า", nameZh: "老产品", manufacturerId: factory.id,
    categoryId: CAT1, createdBy: STAFF_N, unit: "piece", unitPriceFen: 1200, minOrderQty: 1,
    images: { create: { sortOrder: 1, imagePath: "/images/r95.jpg" } }, ...data,
  } });

  /* ==================== 产品装箱规格 ==================== */
  console.log("\n【装箱规格】");
  let draft = "";
  await test("草稿不填规格能保存；提交审核缺哪项报哪项；补齐后能提交", async () => {
    const item = (await must("POST", P.create, STAFF_N, base)).item;
    draft = item.id;
    for (const k of Object.keys(spec)) assert.equal(item[k], null, `${k} 应该是 null`);
    await db.sourcingProductImage.create({ data: { productId: draft, imagePath: "/images/r95-a.jpg", sortOrder: 1 } });
    await expectFail("POST", P.submit, STAFF_N, { id: draft }, 400, "装箱规格没填齐：缺 外箱长、外箱宽、外箱高、每箱个数、货型、发货仓");
    await must("POST", P.update, STAFF_N, { id: draft, cartonLengthCm: 60, cartonWidthCm: 40, cargoType: "normal" });
    await expectFail("POST", P.submit, STAFF_N, { id: draft }, 400, "装箱规格没填齐：缺 外箱高、每箱个数、发货仓");
    for (const k of Object.keys(spec)) {
      const partial = { ...spec, [k]: null };
      await must("POST", P.update, STAFF_N, { id: draft, ...partial });
      await expectFail("POST", P.submit, STAFF_N, { id: draft }, 400, /^装箱规格没填齐：缺 [^、]+$/);
    }
    const filled = (await must("POST", P.update, STAFF_N, { id: draft, ...spec })).item;
    for (const [k, v] of Object.entries(spec)) assert.equal(filled[k], v, k);
    assert.equal((await must("POST", P.submit, STAFF_N, { id: draft })).item.status, "pending");
  });

  await test("审核通过时再核一次：待审核的老数据缺规格 → 400 不上架；齐了能通过", async () => {
    const old = await db.sourcingProduct.create({ data: {
      companyId: CO, status: "pending", nameTh: "test r95 ทดสอบ รอตรวจ", manufacturerId: factory.id, categoryId: CAT1, createdBy: STAFF_N,
      unit: "piece", unitPriceFen: 100, minOrderQty: 1, unitsPerCarton: 5, images: { create: { sortOrder: 1, imagePath: "/images/r95-b.jpg" } },
    } });
    await expectFail("POST", P.approve, STAFF_R, { id: old.id }, 400, "装箱规格没填齐：缺 外箱长、外箱宽、外箱高、货型、发货仓");
    assert.equal((await db.sourcingProduct.findUniqueOrThrow({ where: { id: old.id } })).status, "pending");
    assert.equal((await must("POST", P.approve, STAFF_R, { id: draft })).item.status, "listed");
  });

  await test("格式不对的都拒（0、负数、超大、两位小数、字符串、非白名单仓库 / 货型），库里不变", async () => {
    const before = await db.sourcingProduct.findUniqueOrThrow({ where: { id: draft } });
    const cases: Row[] = [
      { cartonLengthCm: 0 }, { cartonWidthCm: -5 }, { cartonHeightCm: 10000 }, { cartonLengthCm: 12.34 }, { cartonLengthCm: "60" },
      { unitsPerCarton: 0 }, { unitsPerCarton: -1 }, { unitsPerCarton: 1_000_001 }, { unitsPerCarton: 2.5 },
      { cargoType: "danger" }, { cargoType: "" }, { shipWarehouseId: "wh_shenzhen_01" }, { shipWarehouseId: "wh_dongguan_01" },
    ];
    for (const c of cases) {
      await expectFail("POST", P.update, STAFF_N, { id: draft, ...c }, 400);
      await expectFail("POST", P.create, STAFF_N, { ...base, ...c }, 400);
    }
    assert.deepEqual(await db.sourcingProduct.findUniqueOrThrow({ where: { id: draft } }), before);
    // 数据库这一层也挡
    await assert.rejects(raw.$executeRawUnsafe(`UPDATE sourcing_products SET ship_warehouse_id = 'wh_shenzhen_01' WHERE id = '${draft}'`));
    await assert.rejects(raw.$executeRawUnsafe(`UPDATE sourcing_products SET carton_length_cm = 0 WHERE id = '${draft}'`));
    await assert.rejects(raw.$executeRawUnsafe(`UPDATE sourcing_products SET units_per_carton = 1000001 WHERE id = '${draft}'`));
  });

  await test("上架中的老产品能补规格（不用下架），操作记录里看得到；已填的不能清空", async () => {
    const old = await listedProduct();
    const item = (await must("POST", P.update, STAFF_N, { id: old.id, ...spec })).item;
    assert.equal(item.status, "listed");
    assert.equal(item.cartonHeightCm, 35.5);
    const hist = (await must("GET", `${P.history}?id=${old.id}`, ADMIN)).items;
    assert.equal(hist[0].action, "UPDATE");
    const audit = await db.auditLog.findFirstOrThrow({ where: { resourceType: "SourcingProduct", resourceId: old.id, action: "UPDATE" } });
    assert.match(audit.remark ?? "", /cartonLengthCm.*shipWarehouseId/);
    assert.equal(JSON.parse(audit.beforeJson!).cartonLengthCm, null);
    assert.equal(JSON.parse(audit.afterJson!).cartonHeightCm, 35.5);
    assert.equal(JSON.parse(audit.afterJson!).shipWarehouseId, "wh_guangzhou_01");
    // 改规格能改
    assert.equal((await must("POST", P.update, STAFF_N, { id: old.id, unitsPerCarton: 120 })).item.unitsPerCarton, 120);
    // 同样的值再带一次不算改
    const n = await db.auditLog.count({ where: { resourceId: old.id } });
    await must("POST", P.update, STAFF_N, { id: old.id, ...spec, unitsPerCarton: 120 });
    assert.equal(await db.auditLog.count({ where: { resourceId: old.id } }), n);
    await expectFail("POST", P.update, STAFF_N, { id: old.id, cargoType: null }, 400, "上架中的产品装箱规格只能改、不能清空");
    // 品名等仍然要先下架
    await expectFail("POST", P.update, STAFF_N, { id: old.id, nameTh: "x" }, 400, /先下架/);
  });

  /* ==================== 运价表 ==================== */
  console.log("\n【估算运价表】");
  await test("空表：16 格单价 + 4 组时效全是 null，低消 0.5 / 0.3；staff 看不到修改人，admin 有这一项", async () => {
    const t = await must("GET", RATES, STAFF_N);
    assert.equal(t.rates.length, 16);
    assert.equal(t.transit.length, 4);
    assert.ok(t.rates.every((r: Row) => r.pricePerCbmFen === null && r.updatedAt === null));
    assert.ok(t.transit.every((r: Row) => r.daysMin === null && r.daysMax === null));
    assert.deepEqual(t.minCbm, { sea: 0.5, land: 0.3 });
    assert.equal(t.updatedAt, null);
    assert.deepEqual(t.rates[0], { warehouseId: "wh_yiwu_01", transportMode: "sea", cargoType: "normal", pricePerCbmFen: null, updatedAt: null });
    assert.ok(!("updatedByName" in t));
    const a = await must("GET", RATES, ADMIN);
    assert.ok("updatedByName" in a);
  });

  const cell = (warehouseId: string, transportMode: string, cargoType: string, pricePerCbmFen: number | null) => ({ warehouseId, transportMode, cargoType, pricePerCbmFen });
  await test("权限：staff 能读不能写（403）；client / agent 三个接口都 403；没登录 401；history 只有 admin", async () => {
    const body = { rates: [cell("wh_yiwu_01", "sea", "normal", 55_000)] };
    await expectFail("POST", SET, STAFF_N, body, 403);
    await expectFail("GET", HIST, STAFF_N, undefined, 403);
    for (const who of [C1, AGENT]) {
      await expectFail("GET", RATES, who, undefined, 403);
      await expectFail("POST", SET, who, body, 403);
      await expectFail("GET", HIST, who, undefined, 403);
    }
    await expectFail("GET", RATES, null, undefined, 401);
    await expectFail("POST", SET, null, body, 401);
    assert.equal(await db.sourcingFreightRate.count(), 0);
    assert.equal((await freightAudits()).length, 0);
  });

  await test("admin 整张表提交：16 格 + 4 组都写上，每格一条审计，备注人能看懂", async () => {
    const rates = [];
    let price = 50_000;
    for (const w of ["wh_yiwu_01", "wh_guangzhou_01"]) for (const m of ["sea", "land"]) for (const c of ["normal", "inspection", "sensitive", "special"]) {
      rates.push(cell(w, m, c, price));
      price += 1_000;
    }
    const transit = [
      { warehouseId: "wh_yiwu_01", transportMode: "sea", daysMin: 18, daysMax: 25 }, { warehouseId: "wh_yiwu_01", transportMode: "land", daysMin: 7, daysMax: 10 },
      { warehouseId: "wh_guangzhou_01", transportMode: "sea", daysMin: 15, daysMax: 20 }, { warehouseId: "wh_guangzhou_01", transportMode: "land", daysMin: 5, daysMax: 8 },
    ];
    const r = await must("POST", SET, ADMIN, { rates, transit });
    assert.equal(r.changed, 20);
    assert.equal(r.rates.find((x: Row) => x.warehouseId === "wh_yiwu_01" && x.transportMode === "sea" && x.cargoType === "normal").pricePerCbmFen, 50_000);
    assert.equal(r.updatedByName, `名字${ADMIN}`);
    const audits = await freightAudits();
    assert.equal(audits.length, 20);
    assert.equal(audits[0].remark, "义乌·海运·普货 未设 → ¥500/方");
    assert.ok(audits.some((a: Row) => a.remark === "广州·陆运 时效 未设 → 约 5–8 天"));
    assert.ok(audits.every((a: Row) => a.actorId === ADMIN && a.action === "UPDATE"));
    const t = await must("GET", RATES, STAFF_N);
    assert.ok(t.rates.every((x: Row) => typeof x.pricePerCbmFen === "number" && x.updatedAt && !("updatedByName" in x)));
    assert.ok(t.updatedAt && !("updatedByName" in t));
  });

  await test("只改一格只记一条；同值再交不记；清空成 null 正常", async () => {
    const r = await must("POST", SET, ADMIN, { rates: [cell("wh_yiwu_01", "sea", "normal", 58_050), cell("wh_yiwu_01", "sea", "inspection", 51_000)] });
    assert.equal(r.changed, 1);
    let audits = await freightAudits();
    assert.equal(audits.length, 21);
    assert.equal(audits.at(-1)!.remark, "义乌·海运·普货 ¥500/方 → ¥580.50/方");
    assert.equal((await must("POST", SET, ADMIN, { rates: [cell("wh_yiwu_01", "sea", "normal", 58_050)] })).changed, 0);
    assert.equal((await freightAudits()).length, 21);
    assert.equal((await must("POST", SET, ADMIN, { rates: [cell("wh_yiwu_01", "land", "special", null)] })).changed, 1);
    audits = await freightAudits();
    assert.equal(audits.at(-1)!.remark, "义乌·陆运·特货 ¥570/方 → 未设");
    const t = await must("GET", RATES, STAFF_N);
    assert.equal(t.rates.find((x: Row) => x.warehouseId === "wh_yiwu_01" && x.transportMode === "land" && x.cargoType === "special").pricePerCbmFen, null);
    assert.equal((await must("POST", SET, ADMIN, { transit: [{ warehouseId: "wh_yiwu_01", transportMode: "land", daysMin: null, daysMax: null }] })).changed, 1);
    assert.equal((await freightAudits()).at(-1)!.remark, "义乌·陆运 时效 约 7–10 天 → 未设");
  });

  await test("格式不对的整批拒、一格都不写：min>max、超 365、单价 0 / 超上限、非白名单、重复格子", async () => {
    const before = await db.sourcingFreightRate.findMany({ orderBy: [{ warehouseId: "asc" }, { transportMode: "asc" }, { cargoType: "asc" }] });
    const n = (await freightAudits()).length;
    const good = cell("wh_guangzhou_01", "sea", "normal", 1);
    for (const body of [
      { rates: [good], transit: [{ warehouseId: "wh_yiwu_01", transportMode: "sea", daysMin: 10, daysMax: 7 }] },
      { rates: [good], transit: [{ warehouseId: "wh_yiwu_01", transportMode: "sea", daysMin: 1, daysMax: 366 }] },
      { rates: [good], transit: [{ warehouseId: "wh_yiwu_01", transportMode: "sea", daysMin: 5, daysMax: null }] },
      { rates: [good, cell("wh_yiwu_01", "sea", "normal", 0)] },
      { rates: [good, cell("wh_yiwu_01", "sea", "normal", 100_000_001)] },
      { rates: [good, cell("wh_shenzhen_01", "sea", "normal", 100)] },
      { rates: [good, cell("wh_yiwu_01", "air", "normal", 100)] },
      { rates: [good, cell("wh_yiwu_01", "sea", "danger", 100)] },
      { rates: [good, good] },
      {},
    ]) await expectFail("POST", SET, ADMIN, body, 400);
    assert.deepEqual(await db.sourcingFreightRate.findMany({ orderBy: [{ warehouseId: "asc" }, { transportMode: "asc" }, { cargoType: "asc" }] }), before);
    assert.equal((await freightAudits()).length, n);
    // 数据库这一层也挡
    await assert.rejects(raw.$executeRawUnsafe(`UPDATE sourcing_freight_transit SET days_min = 9, days_max = 3 WHERE company_id = '${CO}'`));
    await assert.rejects(raw.$executeRawUnsafe(`UPDATE sourcing_freight_rates SET price_per_cbm_fen = 0 WHERE company_id = '${CO}'`));
  });

  await test("history：admin 看得到、时间倒序、分页、有名字；别家公司的改动看不到", async () => {
    await must("POST", SET, ADMIN_X, { rates: [cell("wh_guangzhou_01", "sea", "inspection", 99_900)] });
    const h = await must("GET", `${HIST}?pageSize=5`, ADMIN);
    assert.equal(h.total, 23);
    assert.equal(h.items.length, 5);
    assert.equal(h.items[0].remark, "义乌·陆运 时效 约 7–10 天 → 未设");
    assert.equal(h.items[0].actorName, `名字${ADMIN}`);
    assert.deepEqual(Object.keys(h.items[0]).sort(), ["actorName", "createdAt", "id", "remark"]);
    const p2 = await must("GET", `${HIST}?pageSize=5&page=5`, ADMIN);
    assert.equal(p2.items.length, 3);
    assert.ok(!JSON.stringify(h).includes("¥999"));
    assert.equal((await must("GET", HIST, ADMIN_X)).total, 1);
  });

  /* ==================== 客户详情 ==================== */
  console.log("\n【客户详情 freight】");
  await test("规格齐 + 海运陆运都设价 → sea、land 都有；只给本仓 + 本货型，没有别的价和内部字段", async () => {
    const d = (await must("GET", `${P.cDetail}?id=${draft}`, C1)).item;
    // draft 已上架，规格是 spec（广州、商检货）
    assert.deepEqual(d.freight, {
      cartonLengthCm: 60, cartonWidthCm: 40, cartonHeightCm: 35.5, unitsPerCarton: 100, cargoType: "inspection", warehouseId: "wh_guangzhou_01",
      sea: { pricePerCbmFen: 59_000, minCbm: 0.5, daysMin: 15, daysMax: 20 },
      land: { pricePerCbmFen: 63_000, minCbm: 0.3, daysMin: 5, daysMax: 8 },
    });
    const json = JSON.stringify(d);
    assert.doesNotMatch(json, /updatedBy|updatedAt|shipWarehouseId|wh_yiwu_01|99900|内部中文名|内部/);
    // 别的格子的价都不在里面（只出现本仓本货型的两格）
    const others = (await db.sourcingFreightRate.findMany({ where: { companyId: CO } }))
      .filter((r: Row) => !(r.warehouseId === "wh_guangzhou_01" && r.cargoType === "inspection") && r.pricePerCbmFen !== null)
      .map((r: Row) => r.pricePerCbmFen);
    for (const p of others) assert.ok(!json.includes(String(p)), `出现了别的格子的价 ${p}`);
  });

  await test("只设了海运 → land 为 null；时效没设 → days 为 null", async () => {
    await must("POST", SET, ADMIN, {
      rates: [cell("wh_guangzhou_01", "land", "inspection", null)],
      transit: [{ warehouseId: "wh_guangzhou_01", transportMode: "sea", daysMin: null, daysMax: null }],
    });
    const d = (await must("GET", `${P.cDetail}?id=${draft}`, C1)).item;
    assert.deepEqual(d.freight.sea, { pricePerCbmFen: 59_000, minCbm: 0.5, daysMin: null, daysMax: null });
    assert.equal(d.freight.land, null);
  });

  await test("规格不齐 → freight: null；公开列表、客户列表不加字段", async () => {
    const old = await listedProduct({ nameTh: "test r95 ทดสอบ ไม่มีสเปก", unitsPerCarton: 10 });
    const d = (await must("GET", `${P.cDetail}?id=${old.id}`, C1)).item;
    assert.equal(d.freight, null);
    const pub = (await must("GET", "/client/sourcing-products/public", null)).items[0];
    assert.deepEqual(Object.keys(pub).sort(), ["id", "mainImageUrl", "minOrderQty", "name", "unit", "unitPriceFen"]);
    const list = (await must("GET", "/client/sourcing-products/list", C1)).items[0];
    assert.deepEqual(Object.keys(list).sort(), ["categoryId", "categoryName", "id", "mainImageUrl", "minOrderQty", "name", "unit", "unitPriceFen"]);
  });

  await test("按公司隔离：别家公司设的同一格价不会串过来；别家客户看不到这件产品", async () => {
    await must("POST", SET, ADMIN_X, { rates: [cell("wh_guangzhou_01", "land", "inspection", 77_700)] });
    const d = (await must("GET", `${P.cDetail}?id=${draft}`, C1)).item;
    assert.equal(d.freight.land, null);
    assert.equal(d.freight.sea.pricePerCbmFen, 59_000);
    await expectFail("GET", `${P.cDetail}?id=${draft}`, CX, undefined, 404);
    const x = await must("GET", RATES, ADMIN_X);
    assert.equal(x.rates.filter((r: Row) => r.pricePerCbmFen !== null).length, 2);
    assert.equal((await must("GET", RATES, STAFF_N)).rates.find((r: Row) => r.warehouseId === "wh_guangzhou_01" && r.transportMode === "land" && r.cargoType === "inspection").pricePerCbmFen, null);
    assert.equal((await freightAudits(OTHER_CO)).length, 2);
  });
}
