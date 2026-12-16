import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { prisma } from "../apps/api/src/db/prisma";
import { listStaffProducts, approveProduct, offlineProduct, rejectProduct, submitProduct, updateProduct, parseProductCreate, parseProductUpdate, parseReject } from "../apps/api/src/modules/sourcing/products";
import { factoryFields, listFactories } from "../apps/api/src/modules/sourcing/factories";
import { loadSourcingPermissions, parsePermissionChange } from "../apps/api/src/modules/sourcing/permissions";
import { loadClearancePermissions } from "../apps/api/src/modules/clearance/permissions";
import { parseImageUpload, parseImageOrder } from "../apps/api/src/modules/clearance/products";
import { getClientSourcingDetail, listPublicSourcing, listClientSourcing } from "../apps/api/src/modules/sourcing/client";
import { parseClientListQuery } from "../apps/api/src/modules/clearance/client";
import type { MinimalHttpApp } from "../apps/api/src/server";
import { registerSourcingRoutes } from "../apps/api/src/modules/sourcing/routes";
import { topicForWrite } from "../apps/api/src/modules/realtime/topics";

async function main() {
  const f = { factoryName: "内部工厂", city: "เซี่ยงไฮ้", foundedYear: 1900 };
  assert.deepEqual(factoryFields({ ...f, companyId: "other", createdBy: "other" }), f);
  for (const city of ["", " ", "ก".repeat(41), null]) assert.throws(() => factoryFields({ ...f, city }));
  for (const foundedYear of [1899, new Date().getFullYear() + 1, 2000.1, "2000"]) assert.throws(() => factoryFields({ ...f, foundedYear }));
  const good = { nameTh: "กระเป๋า", categoryId: "cat", factoryId: "f", unitPriceFen: 850, unit: "piece", minOrderQty: 1 };
  for (const unit of ["piece", "set", "box", "kg", "meter"]) {
    assert.deepEqual(parseProductCreate({ ...good, unit, companyId: "x", status: "listed" }), { ...good, unit, nameZh: null, specText: null, internalNote: null });
  }
  for (const [key, values] of Object.entries({
    unit: ["bag", ""], minOrderQty: [0, -1, 1.5, 2147483648], unitPriceFen: [0, -1, 8.5, 100000001, "850"],
    nameTh: ["", "ก".repeat(121)], categoryId: [""], factoryId: [null, ""], specText: ["a".repeat(1001)], internalNote: ["a".repeat(1001)],
  })) for (const v of values) {
    assert.ok("error" in parseProductCreate({ ...good, [key]: v }));
    assert.ok("error" in parseProductUpdate({ id: "p", [key]: v }));
  }
  assert.ok("error" in parseReject({ id: "p", comment: " " }));
  for (const base64 of ["", "!", "R0lGODlh", "dGV4dA==", Buffer.alloc(2097153).toString("base64")]) {
    assert.ok("error" in parseImageUpload({ productId: "p", image: { mime: "image/jpeg", base64 } }));
  }
  assert.ok("error" in parseImageOrder({ productId: "p", ids: ["x", "x"] }));
  const actor = { companyId: "c", userId: "u", role: "staff" };
  const db = { staffPermission: { findMany: async () => [{ permission: "clearance_publish" }, { permission: "sourcing_review" }] } } as never;
  Object.assign(prisma.staffPermission, { findMany: async () => assert.fail("货源不应查员工权限表") });
  for (const role of ["staff", "admin", "agent", "client"]) {
    assert.deepEqual([...(await loadSourcingPermissions({ ...actor, role }))],
      ["staff", "admin"].includes(role) ? ["sourcing_publish", "sourcing_review"] : []);
  }
  assert.deepEqual([...(await loadClearancePermissions(actor, db))], ["clearance_publish"]);
  assert.ok("error" in parsePermissionChange({ userId: "u", permission: "clearance_publish", enabled: true }));

  const routes = readFileSync("apps/api/src/modules/sourcing/routes.ts", "utf8");
  const endpoints = [...routes.matchAll(/app\.(get|post)\("([^"]+)"/g)];
  assert.equal(endpoints.length, 35);
  for (const [, method, url] of endpoints) {
    assert.ok(routes.split("*/")[0].includes(url));
    if (method === "post") assert.equal(topicForWrite(url), "sourcing");
  }
  const handlers = new Map<string, Parameters<MinimalHttpApp["post"]>[1]>();
  const register: MinimalHttpApp["post"] = (path, handler) => { handlers.set(path, handler); };
  registerSourcingRoutes({ get: register, post: register, delete: register, listen() {} });
  assert.equal(handlers.size, 64); // 产品等 32 个、运价表 3 个、询价 14 个、报价 15 个
  assert.ok(handlers.has("/staff/sourcing-quotes/products"));
  async function status(path: string, role: "admin" | "staff" | "client" | "agent") {
    let result = 0;
    const auth = { ...actor, role, name: "test", agentId: null };
    await handlers.get(path)!({ auth, method: "POST", path, query: {}, headers: {}, body: {} },
      { status(code) { result = code; return this; }, json() {} });
    return result;
  }
  for (const role of ["staff", "client", "agent"] as const) {
    assert.equal(await status("/admin/sourcing-permissions/set", role), 403);
  }
  // 传空表单，只有具备权限的角色才会到达字段校验。
  for (const path of ["products/create", "review/approve"]) {
    const url = "/staff/sourcing-" + path;
    for (const role of ["admin", "staff", "client", "agent"] as const) {
      assert.equal(await status(url, role), role === "staff" || role === "admin" ? 400 : 403);
    }
  }
  const sql = readFileSync("apps/api/prisma/migrations/20261218_sourcing_products/migration.sql", "utf8");
  const drift = readFileSync("scripts/check-schema-drift.sql", "utf8");
  const models = Prisma.dmmf.datamodel.models.filter(m => m.name.startsWith("Sourcing"));
  assert.equal(models.length, 11);
  const arrivalSql = readFileSync("apps/api/prisma/migrations/20261221_sourcing_arrivals/migration.sql", "utf8");
  const inquirySql = readFileSync("apps/api/prisma/migrations/20261219_sourcing_inquiries/migration.sql", "utf8");
  const quoteSql = readFileSync("apps/api/prisma/migrations/20261220_sourcing_quotes/migration.sql", "utf8");
  const freightSql = readFileSync("apps/api/prisma/migrations/20261222_sourcing_freight/migration.sql", "utf8");
  for (const m of models) {
    const columns = m.fields.filter(x => x.kind === "scalar").map(x => x.dbName || x.name);
    const body = (sql + inquirySql + quoteSql + arrivalSql + freightSql).split(`CREATE TABLE IF NOT EXISTS "${m.dbName}" (`)[1].split("\n);")[0];
    // 后来的迁移用 ADD COLUMN 补的列（第 95 轮装箱规格）
    const added = [...freightSql.matchAll(new RegExp(`ALTER TABLE "${m.dbName}" ADD COLUMN IF NOT EXISTS "(\\w+)"`, "g"))].map(x => x[1]);
    assert.deepEqual([...[...body.matchAll(/^    "(\w+)"/gm)].map(x => x[1]), ...added].sort(), columns.sort());
    for (const col of columns) assert.ok(drift.includes(`('${m.dbName}','${col}')`));
  }
  assert.equal(sql.split("CROSS JOIN (VALUES")[1], readFileSync("apps/api/prisma/migrations/20261214_clearance_products/migration.sql", "utf8").split("CROSS JOIN (VALUES")[1] + "\nCOMMIT;\n");

  // 模拟数据库即使多给了内部字段，客户输出仍必须严格收窄。
  const row = { ...good, id: "p", factory: { ...f, phone: "13800000000", wechat: "secret", internalNote: "secret" },
    nameZh: "secret", internalNote: "secret", createdBy: "secret", reviewedBy: "secret", viewCount: 8,
    category: { categoryName: "หมวด" }, images: [{ imagePath: "/images/a.png" }], specText: null, priceUpdatedAt: new Date() };
  let views = 0;
  Object.assign(prisma.sourcingProduct, { count: async () => 1, findMany: async () => [row], findFirst: async () => row });
  Object.assign(prisma, { $transaction: async (fn: (tx: unknown) => unknown) => fn({
    $queryRaw: async () => [{ view_count: ++views }], auditLog: { create: async () => undefined },
  }) });
  const q = parseClientListQuery({ pageSize: "500" });
  assert.equal(q.pageSize, 30);
  const pub = (await listPublicSourcing("c", q)).items[0];
  assert.deepEqual(Object.keys(pub).sort(), ["id", "mainImageUrl", "minOrderQty", "name", "unit", "unitPriceFen"]);
  assert.deepEqual((await listClientSourcing("c", q)).items[0], { ...pub, categoryId: "cat", categoryName: "หมวด" });
  for (const now of [1, 2, 600001]) {
    const detail = await getClientSourcingDetail("c", "user", "p", now);
    assert.deepEqual(detail.factory, { city: f.city, foundedYear: 1900 });
    assert.doesNotMatch(JSON.stringify(detail), /内部工厂|13800000000|secret|internalNote|nameZh|createdBy|reviewedBy|viewCount/);
  }
  assert.equal(views, 2);
  // 在内存中跑真实业务函数。权限、并发锁和落盘另有 HTTP 连库测试。
  const publisher = { ...actor, userId: "publisher" };
  const reviewer = { ...actor, userId: "reviewer" };
  const publish = await loadSourcingPermissions(publisher);
  // 工厂件数看全公司未删除产品，产品搜索保留公司范围、状态和分页。
  Object.assign(prisma.sourcingFactory, {
    count: async () => 1,
    findMany: async ({ select }: { select: { _count: { select: { products: { where: unknown } } } } }) => {
      assert.deepEqual(select._count.select.products.where, { companyId: "c", deletedAt: null });
      return [{ ...f, id: "f", _count: { products: 7 } }];
    },
  });
  const factory = (await listFactories(publisher, {})).items[0];
  assert.equal(factory.productCount, 7);
  assert.ok(!("_count" in factory));
  const search = { contains: "中文", mode: "insensitive" };
  const filter = {
    companyId: "c", deletedAt: null, status: "draft",
    OR: [{ nameTh: search }, { nameZh: search }],
  };
  Object.assign(prisma.sourcingProduct, {
    count: async ({ where }: { where: unknown }) => { assert.deepEqual(where, filter); return 0; },
    findMany: async ({ where, take, skip }: { where: unknown; take: number; skip: number }) => {
      assert.deepEqual(where, filter);
      assert.equal(take, 20);
      assert.equal(skip, 40);
      return [];
    },
    groupBy: async () => [],
  });
  await listStaffProducts(publisher, publish, { status: "draft", q: "中文", page: 3, pageSize: 20 });

  const events: string[] = [];
  let images = 0;
  const product = {
    ...row, cartonLengthCm: 60, cartonWidthCm: 40, cartonHeightCm: 35.5, unitsPerCarton: 100, cargoType: "normal", shipWarehouseId: "wh_yiwu_01",
    companyId: actor.companyId, manufacturerId: good.factoryId, status: "draft", createdBy: publisher.userId,
    createdAt: new Date(), updatedAt: new Date(), priceUpdatedAt: new Date(0), _count: { images: 1 },
  };
  const productDb = {
    findFirst: async () => ({ ...product }),
    update: async ({ data }: { data: Record<string, unknown> }) => {
      Object.assign(product, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)));
      return { ...product };
    },
  };
  const tx = {
    clearanceNewArrival: { create: async ({ data }: { data: { id: string; productId: string } }) => {
      assert.match(data.id, /^sna_/);
      assert.equal(data.productId, "p");
      events.push("ARRIVAL");
    } },
    sourcingProduct: productDb, sourcingProductImage: { count: async () => images },
    $executeRaw: async () => 1,
    auditLog: { create: async ({ data }: { data: { action: string } }) => events.push(data.action) },
  };
  Object.assign(prisma.sourcingProduct, productDb);
  Object.assign(prisma, { $transaction: async (fn: (db: unknown) => unknown) => fn(tx) });
  await assert.rejects(submitProduct(publisher, publish, "p"), /至少要有 1 张图片/);
  images = 1;
  assert.equal((await submitProduct(publisher, publish, "p")).status, "pending");
  await assert.rejects(approveProduct(publisher, "p"), /不能审核自己发布的产品/);
  await assert.rejects(rejectProduct(publisher, "p", "意见"), /不能审核自己发布的产品/);
  assert.equal((await rejectProduct(reviewer, "p", "意见")).rejectComment, "意见");
  await submitProduct(publisher, publish, "p");
  const admin = { ...publisher, role: "admin" };
  const approved = await approveProduct(admin, "p");
  assert.equal(approved.status, "listed");
  assert.ok(approved.listedAt && approved.priceStale);
  for (const fields of [{ nameTh: "ใหม่" }, { categoryId: "x" }, { unit: "kg" as const }, { minOrderQty: 2 }, { factoryId: "other" }]) {
    await assert.rejects(updateProduct(publisher, publish, "p", fields), /先下架/);
  }
  assert.equal((await updateProduct(publisher, publish, "p", { unitPriceFen: 850, nameZh: "中文名" })).priceUpdatedAt, new Date(0).toISOString());
  const priced = await updateProduct(publisher, publish, "p", { unitPriceFen: 900 });
  assert.ok(!priced.priceStale && priced.unitPriceFen === 900);
  await assert.rejects(offlineProduct(reviewer, publish, "p"), /只能改自己/);
  await assert.rejects(updateProduct(reviewer, publish, "p", { unitPriceFen: 10 }), /只能改自己/);
  assert.equal((await offlineProduct({ ...admin, userId: "other" }, publish, "p")).offlineReason, "manual");
  assert.deepEqual(events, ["SUBMIT", "REJECT", "SUBMIT", "APPROVE", "ARRIVAL", "UPDATE", "UPDATE", "OFFLINE"]);
  console.log("货源校验、权限隔离、35 个接口、迁移字段、客户响应和浏览去重通过");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
