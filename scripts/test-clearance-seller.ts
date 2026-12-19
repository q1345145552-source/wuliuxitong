/**
 * Double H App 尾货客户上传第 99 轮（2026-12-18）不连库的那一半（连库的在 test-clearance-seller-db.ts）。
 *
 *   S1 77 个府：键、泰语名、英文名都不重复；迁移 CHECK 里的键跟 packages/shared-types/thai-provinces.ts 一字不差、顺序一样
 *   S2 读请求：卖家新建 / 改 / 改库存、审核填对外价、改动通过 / 退回、举报、结算标记 —— 反面都挡；请求里带的公司、卖家、对外价、状态一概不认
 *   S3 入口：20 个；/client 的只给 client；员工的待审改动 / 结算列表 / 举报要审核权限、标已转只给 admin；都不在页面路径下；改数据的归 clearance；由 registerClearanceRoutes 登记
 *   S4 隐私（源码这一层）：卖家输出逐个字段列出、不读对外价；卖家结算输出不读账单单价 / 账单号 / 买家；买家这边（client.ts / 询单 / 账单）不读卖家的任何一列
 *   S5 迁移 / 设计图 / 体检清单逐列一致；迁移只加不删不改数据；记账号的列登记了；排在 20261222 后面
 *   S6 给第 102 轮留的挂钩：审核通过、退回、改动通过 / 退回、产生结算五处都调 notifySeller，而且在事务提交以后
 *   S7 新文件里没有看不见的字符（CLAUDE.md 第 48 条）
 *
 * 用法：npm run test:clearance-seller
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
const MOD = "apps/api/src/modules/clearance";
const MIGRATION = "apps/api/prisma/migrations/20261223_clearance_seller_upload/migration.sql";

let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
}
const isErr = (r: unknown) => typeof r === "object" && r !== null && "error" in r;
const fn = (src: string, name: string) => src.match(new RegExp(`export async function ${name}[\\s\\S]*?\\n\\}`))![0];

async function main(): Promise<void> {
  const prov = await import("../packages/shared-types/thai-provinces");
  const seller = await import("../apps/api/src/modules/clearance/seller");
  const products = await import("../apps/api/src/modules/clearance/products");
  const revisions = await import("../apps/api/src/modules/clearance/revisions");
  const reports = await import("../apps/api/src/modules/clearance/reports");
  const settlements = await import("../apps/api/src/modules/clearance/settlements");

  await check("S1 77 个府：键 / 泰语名 / 英文名不重复，曼谷排第一；迁移 CHECK 里的键一字不差、顺序一样", () => {
    const list = prov.THAI_PROVINCES;
    assert.equal(list.length, 77);
    for (const k of ["key", "th", "en"] as const) assert.equal(new Set(list.map((p) => p[k])).size, 77, `${k} 有重复`);
    assert.equal(list[0].key, "bangkok");
    for (const p of list) assert.match(p.key, /^[a-z_]+$/);
    assert.ok(prov.isThaiProvinceKey("chiang_mai"));
    assert.ok(!prov.isThaiProvinceKey("Chiang Mai") && !prov.isThaiProvinceKey("") && !prov.isThaiProvinceKey(null));
    assert.equal(prov.thaiProvinceOf("phuket")?.th, "ภูเก็ต");
    const sql = read(MIGRATION);
    const inList = sql.match(/"location_province" IN \(([\s\S]*?)\)\)/)![1];
    assert.deepEqual([...inList.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]), [...prov.THAI_PROVINCE_KEYS]);
  });

  const good = { name: "test r99 ทดสอบ", categoryId: "cat_1", unit: "piece", minOrderQty: 2, stock: 10, specText: " ไซส์ M " };
  await check("S2 卖家新建：品名等照员工那套挡；卖家价 / 府 / 取货信息可以先空、带了就校验；请求里的公司、卖家、对外价、状态、仓库一概不认", () => {
    const ok = seller.parseSellerCreate({ ...good, companyId: "x", sellerId: "y", unitPriceSatang: 1, status: "listed", warehouse: "yiwu", internalNote: "z" });
    assert.deepEqual(ok, {
      name: good.name, categoryId: "cat_1", unit: "piece", minOrderQty: 2, stock: 10, specText: "ไซส์ M",
      sellerPriceSatang: null, locationProvince: null, pickupAddress: null, pickupContactName: null, pickupContactPhone: null,
    });
    const full = seller.parseSellerCreate({ ...good, sellerPriceSatang: 500, locationProvince: "bangkok", pickupAddress: " บ้าน\r\nเลขที่ 1 ", pickupContactName: " คุณเอ ", pickupContactPhone: "+66 81-234-5678" });
    assert.ok(!isErr(full));
    assert.equal((full as { pickupAddress: string }).pickupAddress, "บ้าน\nเลขที่ 1");
    const bad: Array<Record<string, unknown>> = [
      { name: "" }, { name: "ก".repeat(121) }, { name: "a\nb" }, { unit: "bag" }, { minOrderQty: 0 }, { stock: -1 }, { stock: undefined }, { categoryId: undefined },
      { specText: "ข".repeat(1001) }, { sellerPriceSatang: 0 }, { sellerPriceSatang: 1.5 }, { sellerPriceSatang: "100" }, { sellerPriceSatang: 1_000_000_001 },
      { locationProvince: "tokyo" }, { locationProvince: 5 }, { pickupAddress: "ก".repeat(301) }, { pickupAddress: "a\tb" }, { pickupAddress: 5 },
      { pickupContactName: "ก".repeat(61) }, { pickupContactName: "a\nb" }, { pickupContactPhone: "abc" }, { pickupContactPhone: "---" }, { pickupContactPhone: "1".repeat(31) },
    ];
    for (const over of bad) assert.ok(isErr(seller.parseSellerCreate({ ...good, ...over })), `没挡住：${JSON.stringify(over).slice(0, 60)}`);
  });

  await check("S2 卖家改：要编号、至少一项；库存 / 对外价 / 状态 / 卖家带了也不看；可以把卖家价等清空（null）；改库存只收 0 或正整数", () => {
    assert.ok(isErr(seller.parseSellerUpdate({ name: "x" })));
    assert.ok(isErr(seller.parseSellerUpdate({ id: "p", stock: 5, unitPriceSatang: 1, status: "listed", sellerId: "y" })));
    assert.deepEqual(seller.parseSellerUpdate({ id: "p", stock: 5, name: " n ", unitPriceSatang: 9 }), { id: "p", fields: { name: "n" } });
    assert.deepEqual(seller.parseSellerUpdate({ id: "p", sellerPriceSatang: null, pickupAddress: "" }), { id: "p", fields: { sellerPriceSatang: null, pickupAddress: null } });
    assert.deepEqual(seller.parseSetStock({ id: "p", stock: 0 }), { id: "p", stock: 0 });
    for (const stock of [-1, 1.5, "3", null, 100_000_001]) assert.ok(isErr(seller.parseSetStock({ id: "p", stock })), String(stock));
    assert.ok(isErr(seller.parseSellerListQuery({ status: "deleted" })));
    assert.deepEqual(seller.parseSellerListQuery({ status: "sold_out" }), { status: "sold_out", page: 1, pageSize: 30 });
    assert.equal(seller.sellerStatusOf({ status: "offline", offlineReason: "review_rejected" }), "rejected");
    assert.equal(seller.sellerStatusOf({ status: "offline", offlineReason: "sold_out" }), "sold_out");
    assert.equal(seller.sellerStatusOf({ status: "offline", offlineReason: "manual" }), "offline");
    assert.equal(seller.sellerStatusOf({ status: "listed", offlineReason: null }), "listed");
  });

  await check("S2 审核对外价、改动通过 / 退回、举报、结算标记的读请求", () => {
    assert.deepEqual(products.parseApprove({ id: "p" }), { id: "p", listPriceSatang: null });
    assert.deepEqual(products.parseApprove({ id: "p", listPriceSatang: 12000 }), { id: "p", listPriceSatang: 12000 });
    for (const v of [0, -1, 1.5, "100", 1_000_000_001]) assert.ok(isErr(products.parseApprove({ id: "p", listPriceSatang: v })), String(v));
    assert.ok(isErr(products.parseApprove({ listPriceSatang: 1 })));
    assert.deepEqual(revisions.parseRevisionApprove({ revisionId: "r" }), { revisionId: "r", listPriceSatang: null });
    assert.ok(isErr(revisions.parseRevisionApprove({ revisionId: "r", listPriceSatang: 0 })));
    assert.ok(isErr(revisions.parseRevisionReject({ revisionId: "r", comment: "  " })));
    assert.ok(isErr(revisions.parseRevisionReject({ revisionId: "r", comment: "ก".repeat(501) })));
    assert.deepEqual(revisions.parseRevisionReject({ revisionId: "r", comment: " ok " }), { revisionId: "r", comment: "ok" });
    assert.deepEqual(reports.parseReportCreate({ productId: "p", reason: "other", note: "  " }), { productId: "p", reason: "other", note: null });
    for (const b of [{ productId: "p", reason: "spam" }, { productId: "p" }, { reason: "other" }, { productId: "p", reason: "other", note: "ก".repeat(501) }, { productId: "p", reason: "other", note: 5 }]) {
      assert.ok(isErr(reports.parseReportCreate(b)), JSON.stringify(b).slice(0, 60));
    }
    assert.ok(isErr(reports.parseReportResolve({ id: "r", action: "delete" })));
    // 第 100 轮：驳回、下架都必须写备注
    assert.ok(isErr(reports.parseReportResolve({ id: "r", action: "offline" })));
    assert.ok(isErr(reports.parseReportResolve({ id: "r", action: "dismiss", note: "  " })));
    assert.deepEqual(reports.parseReportResolve({ id: "r", action: "offline", note: " ปลอม " }), { id: "r", action: "offline", note: "ปลอม" });
    assert.ok(isErr(reports.parseReportQuery({ status: "x" })));
    assert.equal((reports.parseReportQuery({}) as { status: string }).status, "open");
    assert.ok(isErr(settlements.parseSettlementIds({ ids: [] })));
    assert.ok(isErr(settlements.parseSettlementIds({ ids: ["a", "a"] })));
    assert.ok(isErr(settlements.parseSettlementIds({ ids: Array.from({ length: 101 }, (_, i) => `s${i}`) })));
    assert.deepEqual(settlements.parseSettlementIds({ ids: ["a", "b"] }), { ids: ["a", "b"] });
    assert.ok(isErr(settlements.parseSettlementQuery({ status: "paid" }, true)));
    assert.equal((settlements.parseSettlementQuery({ sellerId: "x" }, false) as { sellerId: string | null }).sellerId, null, "卖家自己那份不认 sellerId");
  });

  const routes = code(`${MOD}/seller-routes.ts`);
  const endpoints = [...routes.matchAll(/app\.(get|post)\("([^"]+)", async \(req, res\) => \{([\s\S]*?)\n  \}\);/g)].map((m) => ({ method: m[1], path: m[2], body: m[3] }));
  await check("S3 入口 20 个：/client 只给 client；员工的要审核权限（现读）、标已转只给 admin；不在页面路径下；改数据的归 clearance；由 registerClearanceRoutes 登记", async () => {
    assert.equal(endpoints.length, 20, endpoints.map((e) => e.path).join("\n"));
    for (const e of endpoints) {
      assert.match(e.path, /^\/(client|staff)\/clearance-[a-z-]+\//, e.path);
      assert.ok(!e.path.startsWith("/staff/clearance/") && !e.path.startsWith("/client/clearance/"), e.path);
      if (e.path.startsWith("/client/")) assert.match(e.body, /const actor = clientActor\(req, res\);\s*if \(!actor\) return;/, e.path);
      else if (/transferred$/.test(e.path)) assert.match(e.body, /const actor = adminActor\(req, res\);/, e.path);
      else assert.match(e.body, /const actor = await reviewerActor\(req, res\);\s*if \(!actor\) return;/, e.path);
    }
    assert.match(routes, /function clientActor[\s\S]{0,120}requireRole\(req, res, \["client"\]\)/);
    assert.match(routes, /async function reviewerActor[\s\S]{0,200}requireRole\(req, res, \["admin", "staff"\]\);\s*if \(!auth\) return null;\s*const perms = await loadClearancePermissions\(auth\);\s*if \(!perms\.has\("clearance_review"\)\)/);
    assert.match(routes, /function adminActor[\s\S]{0,120}requireRole\(req, res, \["admin"\]\)/);
    const { topicForWrite } = await import("../apps/api/src/modules/realtime/topics");
    const writes = endpoints.filter((e) => e.method === "post");
    assert.equal(writes.length, 14);
    for (const e of writes) assert.equal(topicForWrite(e.path), "clearance", e.path);
    assert.match(code(`${MOD}/routes.ts`), /registerClearanceSellerRoutes\(app\);/);
    // 文件头接口清单写全了
    const head = read(`${MOD}/seller-routes.ts`).split("*/")[0];
    for (const e of endpoints) assert.ok(head.includes(e.path), `文件头漏了 ${e.path}`);
    const mainHead = read(`${MOD}/routes.ts`).split("*/")[0];
    for (const w of ["clearance-my-products", "clearance-reports/create", "clearance-revisions", "clearance-settlements", "listPriceSatang"]) assert.ok(mainHead.includes(w), `routes.ts 文件头漏了 ${w}`);
  });

  await check("S4 隐私（源码）：卖家输出逐个字段列出、不读对外价；卖家结算不读账单单价 / 账单号 / 买家；买家这边不读卖家的任何一列", () => {
    const src = code(`${MOD}/seller.ts`);
    const view = src.match(/return rows\.map\(\(r\) => \{[\s\S]*?return \{([\s\S]*?)\n    \};\n  \}\);/)![1];
    assert.deepEqual([...view.matchAll(/^\s+(\w+)(?::|,$)/gm)].map((m) => m[1]), [
      "id", "name", "categoryId", "categoryName", "unit", "minOrderQty", "stock", "frozenQty", "availableQty", "specText", "sellerPriceSatang", "locationProvince",
      "pickupAddress", "pickupContactName", "pickupContactPhone", "status", "rejectComment", "mainImageUrl", "imageCount", "soldQty", "revision", "listedAt", "createdAt", "updatedAt",
    ]);
    const viewSelect = src.match(/const VIEW_SELECT = \{([\s\S]*?)\} as const;/)![1];
    assert.ok(!/unitPriceSatang|internalNote|createdBy|reviewedBy|viewCount/.test(viewSelect), "卖家那份读了对外价等");
    assert.ok(!/\.\.\.r\b|\.\.\.row\b/.test(src), "卖家那份不许整行展开");
    const st = code(`${MOD}/settlements.ts`);
    const sellerList = fn(st, "listSellerSettlements");
    assert.match(sellerList, /clearanceBillItem\.findMany\(\{ where: \{ id: \{ in: rows\.map\(\(r\) => r\.billItemId\) \} \}, select: \{ id: true, productName: true, unit: true \} \}\)/);
    assert.ok(!/clearanceBill\.|billNo|unitPriceSatang|clientId/.test(sellerList), "卖家结算读了账单号 / 单价 / 买家");
    const sv = sellerList.match(/const items: SellerSettlementView\[\] = rows\.map\(\(r\) => \(\{([\s\S]*?)\}\)\);/)![1];
    assert.deepEqual([...sv.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]), ["id", "createdAt", "productId", "productName", "unit", "qty", "sellerPriceSatang", "amountSatang", "status", "transferredAt"]);
    const SELLER_COLS = /sellerId|sellerPriceSatang|pickupAddress|pickupContactName|pickupContactPhone|clearanceProductRevision|clearanceSellerSettlement|clearanceReport/;
    // 买家这边：client.ts 只在「卖家停用就不出现」的筛选里碰 sellerId（visibility.ts），输出里一列都不读
    assert.ok(!SELLER_COLS.test(code(`${MOD}/client.ts`)), "client.ts 读了卖家的列");
    const inq = code(`${MOD}/inquiries.ts`);
    const itemSelect = inq.match(/const ITEM_SELECT = \{[\s\S]*?\} satisfies/)![0];
    assert.ok(!SELLER_COLS.test(itemSelect), "客户询单读了卖家的列");
    assert.ok(!SELLER_COLS.test(inq.replace(/select: \{ id: true, name: true, stock: true, minOrderQty: true, sellerId: true \}/, "").replace(/p\.sellerId === actor\.userId/, "")), "询单里只许在提交时核「是不是自己的」");
    const bills = code(`${MOD}/bills.ts`);
    for (const name of ["lineView", "clientSummary"]) assert.ok(!SELLER_COLS.test(bills.match(new RegExp(`function ${name}[\\s\\S]*?\\n\\}`))![0]), name);
    assert.ok(!SELLER_COLS.test(bills.match(/const VIEW_SELECT = \{[\s\S]*?\} satisfies/)![0]));
    const vis = code(`${MOD}/visibility.ts`);
    assert.match(vis, /return \{ OR: \[\{ sellerId: null \}, \{ sellerId: \{ notIn: hidden \} \}\] \};/);
    assert.match(vis, /status: "active"/);
    for (const f of ["client.ts", "inquiries.ts", "reports.ts"]) assert.match(code(`${MOD}/${f}`), /sellerVisibilityWhere\(/, f);
    // 举报人只在员工那边
    assert.ok(!/clearanceReport/.test(code(`${MOD}/seller.ts`)));
  });

  await check("S5 迁移 / 设计图 / 体检清单逐列一致；只加不删不改数据；记账号的列登记了；排在 20261222 后面", () => {
    const sql = read(MIGRATION);
    const schema = read("apps/api/prisma/schema.prisma");
    const drift = read("scripts/check-schema-drift.sql");
    const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)" \(([\s\S]*?)\n\);/g)];
    assert.deepEqual(tables.map((t) => t[1]), ["clearance_product_revisions", "clearance_seller_settlements", "clearance_reports"]);
    const modelCols = (table: string) => {
      const end = schema.indexOf(`@@map("${table}")`);
      const model = schema.slice(schema.lastIndexOf("\nmodel ", end), end);
      return [...model.matchAll(/^\s+(\w+)\s+(String|Int|DateTime|Boolean)\??[^\n]*$/gm)].map((m) => m[0].match(/@map\("(\w+)"\)/)?.[1] ?? m[1]);
    };
    for (const [, table, body] of tables) {
      const cols = [...body.matchAll(/^\s+"(\w+)" /gm)].map((m) => m[1]);
      assert.deepEqual([...drift.matchAll(new RegExp(`\\('${table}','(\\w+)'\\)`, "g"))].map((m) => m[1]), cols, `${table} 体检清单跟迁移对不上`);
      assert.deepEqual(modelCols(table), cols, `${table} 设计图跟迁移对不上`);
    }
    const added = [...sql.matchAll(/ALTER TABLE "clearance_products" ADD COLUMN IF NOT EXISTS "(\w+)"/g)].map((m) => m[1]);
    const R99 = ["seller_id", "seller_price_satang", "location_province", "pickup_address", "pickup_contact_name", "pickup_contact_phone"];
    assert.deepEqual(added, R99);
    assert.deepEqual(modelCols("clearance_products").slice(-6), R99);
    for (const c of R99) assert.ok(drift.includes(`('clearance_products','${c}')`), c);
    assert.match(drift, /共 103 张表 \/ 1238 个字段（第 99 轮/);
    const plain = sql.replace(/--.*$/gm, "");
    assert.doesNotMatch(plain, /DROP (TABLE|COLUMN|INDEX)|TRUNCATE|DELETE FROM|ALTER COLUMN|RENAME/i);
    assert.ok(!/\bUPDATE\s+"?\w+"?\s+SET\b/i.test(plain), "迁移里改了已有数据");
    // 唯一的 DROP 是同名 CHECK 放宽（删了马上按新的加回）
    assert.deepEqual([...plain.matchAll(/DROP CONSTRAINT IF EXISTS "(\w+)"/g)].map((m) => m[1]), ["clearance_products_values_check"]);
    const relaxed = plain.match(/ADD CONSTRAINT "clearance_products_values_check" CHECK \(([\s\S]*?)\n\);/)![1];
    const r70 = read("apps/api/prisma/migrations/20261214_clearance_products/migration.sql").match(/ADD CONSTRAINT "clearance_products_values_check" CHECK \(([\s\S]*?)\n    \);/)![1];
    const norm = (s: string) => s.replace(/\s+/g, " ").trim();
    assert.equal(norm(relaxed), norm(r70).replace("('yiwu', 'guangzhou')", "('yiwu', 'guangzhou', 'th')"), "放宽只许多认一个 th");
    assert.match(plain, /CREATE UNIQUE INDEX IF NOT EXISTS "clearance_product_revisions_pending_key" ON "clearance_product_revisions"\("product_id"\) WHERE "status" = 'pending';/);
    assert.match(plain, /CREATE UNIQUE INDEX IF NOT EXISTS "clearance_reports_open_key" ON "clearance_reports"\("product_id", "reporter_id"\) WHERE "status" = 'open';/);
    const dirs = fs.readdirSync(path.join(ROOT, "apps/api/prisma/migrations")).filter((d) => /^\d/.test(d)).sort();
    // 排在 20261222 那批后面。原来写死「它是最后一个」，后来再有新迁移（2026-12-19 合进来的 20261223_origin_transfers）就红；只核它前面都是更早的。
    const at = dirs.indexOf("20261223_clearance_seller_upload");
    const before = dirs.slice(0, at);
    assert.ok(at >= 0 && before.some((d) => d.startsWith("20261222")) && before.every((d) => d.slice(0, 8) <= "20261222"), "尾货客户上传的迁移要紧跟在 20261222 那批后面");
    const refs = read("apps/api/src/modules/admin/user-references.ts");
    for (const [t, c] of [["clearance_product_revisions", "submitted_by"], ["clearance_product_revisions", "reviewed_by"], ["clearance_seller_settlements", "transferred_by"], ["clearance_reports", "handled_by"]]) {
      assert.ok(refs.includes(`["${t}", "${c}"]`), `${t}.${c} 没登记`);
    }
  });

  await check("S6 挂钩：审核通过 / 退回、改动通过 / 退回、产生结算五处调 notifySeller，都在事务提交以后；作废账单有已转的拒、作废结算在账单改作废之前", () => {
    const p = code(`${MOD}/products.ts`);
    for (const [name, kind] of [["approveProduct", "product_approved"], ["rejectProduct", "product_rejected"]]) {
      const body = fn(p, name);
      const at = body.indexOf(`notifySeller({ kind: "${kind}"`);
      assert.ok(at > 0 && at > body.indexOf("\n  });\n"), `${name} 的挂钩要在事务提交以后`);
    }
    const r = code(`${MOD}/revisions.ts`);
    for (const [name, kind] of [["approveRevision", "revision_approved"], ["rejectRevision", "revision_rejected"]]) {
      const body = fn(r, name);
      assert.ok(body.indexOf(`notifySeller({ kind: "${kind}"`) > body.indexOf("$transaction("), name);
    }
    const b = code(`${MOD}/bills.ts`);
    const confirm = fn(b, "confirmBill");
    assert.ok(confirm.indexOf('notifySeller({ kind: "settlements_created"') > confirm.indexOf("}, { timeout: 30000, maxWait: 10000 });"));
    assert.ok(confirm.indexOf("createSettlementsLocked(tx") > confirm.indexOf("decrement: qty"));
    const voidB = fn(b, "voidBill");
    assert.ok(voidB.indexOf("assertNoTransferredLocked(tx, bill.id)") > voidB.indexOf("BILL_MSG.voidPaid"));
    assert.ok(voidB.indexOf("voidSettlementsLocked(tx") < voidB.indexOf('data: { status: "voided", voidedAt: now, voidReason: reason'));
    assert.match(voidB, /before\.sellerId === null \|\| \(before\.sellerPriceSatang !== null && before\.unitPriceSatang >= before\.sellerPriceSatang\)/);
    const n = code(`${MOD}/seller-notify.ts`);
    // 第 102 轮接上推送：只走 pushToClients（分类 chatReply），自己不 fetch；详细检查在 test:clearance-push 的 G 组
    assert.match(n, /category: "chatReply"/);
    assert.ok(/pushToClients/.test(n) && !/fetch\(/.test(n));
  });

  await check("S7 新文件里没有看不见的字符 / 没分配的码位 / 特殊空格（CLAUDE.md 第 48 条）", () => {
    const files = [
      ...["seller.ts", "seller-routes.ts", "seller-notify.ts", "revisions.ts", "revision-view.ts", "settlements.ts", "reports.ts", "visibility.ts"].map((f) => `${MOD}/${f}`),
      MIGRATION, "packages/shared-types/thai-provinces.ts", "scripts/test-clearance-seller.ts", "scripts/test-clearance-seller-db.ts",
    ];
    for (const f of files) {
      const text = read(f);
      const bad = [...text].filter((ch) => /[\p{Cf}\p{Cn}\p{Co}\u00a0\u2000-\u200b\u3000]/u.test(ch) || (/\p{Cc}/u.test(ch) && ch !== "\n"));
      assert.deepEqual(bad.map((c) => c.codePointAt(0)!.toString(16)), [], f);
    }
  });

  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
