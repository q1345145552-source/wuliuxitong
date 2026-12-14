/**
 * Double H App 尾货清仓第 73 轮（2026-12-14）采购账单、公司收款账户 —— 不连库的那一半（连库的在 test-clearance-bills-db.ts）。
 *
 *   R1 读请求：出账单的明细（客户、询单、数量、单价）、作废原因、收款账户（账号只收数字空格横线、最多 30 个字符）、两边列表的状态筛选
 *   R2 账单号 DHC-泰国日期-三位流水；读的时候的状态（待确认过了截止 = 已失效）、确认剩余秒数
 *   R3 入口一共 11 个：客户 3 个只给 client、客服 7 个给 admin / staff（不要尾货权限）、改收款账户只给 admin；不放在 /staff/clearance/ 下；由 registerClearanceRoutes 登记
 *   R4 实时通道：改数据的入口全部归 clearance、客户也收；失效扫描自己推、只推给那个客户
 *   R5 迁移 / 设计图 / 体检清单 / 记账号的列 / 操作人字段逐列一致；三把新锁 83114–83116 只此一处、登记进 test-lock-order
 *   R6 给出去的样子：客户那边没有任何员工身份；员工只看得到「是不是我」，谁出的 / 谁作废的 / 谁记的收款只给超管
 *   R7 排队：出单 商品 → 询单 → 账单号；确认 / 作废 / 失效 商品 → 询单 → 账单，拿到锁再重读；记收款只拿账单锁；改账户只拿账户锁；
 *      不碰钱包 / 余额 / 财务、不碰原来的客服对话表、不发手机推送
 *   R8 每分钟扫描：同一次先扫账单再扫询单，出错照样不往外抛
 *   R9 后台每一句新提示都有泰语（第 74 轮页面用）
 *   R10 新文件里没有看不见的字符（CLAUDE.md 第 48 条）
 *
 * 用法：npm run test:clearance-bills
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
const MOD = "apps/api/src/modules/clearance";

let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
}

const fn = (src: string, name: string) => {
  const m = src.match(new RegExp(`(?:export )?async function ${name}\\b[\\s\\S]*?\\n\\}`));
  assert.ok(m, `找不到 ${name}`);
  return m[0];
};

async function main(): Promise<void> {
  const bills = await import("../apps/api/src/modules/clearance/bills");
  const isErr = (r: unknown) => typeof r === "object" && r !== null && "error" in r;
  const errOf = (r: unknown) => (r as { error: string }).error;

  await check("R1 出账单：要客户编号、1 到 20 张询单、不重复；数量不带 = 原数量、带了只收正整数；单价不带 = 标价、带了只收 1 到 10 亿萨当的整数；请求里带的公司不进结果", () => {
    assert.deepEqual(bills.parseBillCreate({ clientId: " C1 ", companyId: "x", items: [{ inquiryId: "i1" }, { inquiryId: "i2", qty: 5, unitPriceSatang: 100 }] }), {
      clientId: "C1", items: [{ inquiryId: "i1", qty: null, unitPriceSatang: null }, { inquiryId: "i2", qty: 5, unitPriceSatang: 100 }],
    });
    assert.equal(errOf(bills.parseBillCreate({ items: [{ inquiryId: "i" }] })), "缺少客户编号");
    assert.equal(errOf(bills.parseBillCreate({ clientId: "C", items: [] })), "请至少选一张询单");
    assert.equal(errOf(bills.parseBillCreate({ clientId: "C", items: "i1" })), "请至少选一张询单");
    assert.equal(errOf(bills.parseBillCreate({ clientId: "C", items: Array.from({ length: 21 }, (_, i) => ({ inquiryId: `i${i}` })) })), "一张账单最多 20 张询单");
    assert.equal(errOf(bills.parseBillCreate({ clientId: "C", items: [{ inquiryId: "i" }, { inquiryId: " i " }] })), "同一张询单不能重复放进账单");
    assert.equal(errOf(bills.parseBillCreate({ clientId: "C", items: ["i1"] })), "账单明细的格式不对");
    assert.equal(errOf(bills.parseBillCreate({ clientId: "C", items: [{}] })), "缺少询单编号");
    for (const qty of [0, -1, 1.5, "10", true]) assert.equal(errOf(bills.parseBillCreate({ clientId: "C", items: [{ inquiryId: "i", qty }] })), "数量必须是正整数", String(qty));
    assert.equal(errOf(bills.parseBillCreate({ clientId: "C", items: [{ inquiryId: "i", qty: 100_000_001 }] })), "数量最多 100000000");
    for (const p of [0, -100, 1.5, "100", Number.NaN]) assert.equal(errOf(bills.parseBillCreate({ clientId: "C", items: [{ inquiryId: "i", unitPriceSatang: p }] })), "单价必须大于 0（按萨当填整数）", String(p));
    assert.equal(errOf(bills.parseBillCreate({ clientId: "C", items: [{ inquiryId: "i", unitPriceSatang: 1_000_000_001 }] })), "单价最多 1000 万泰铢");
    assert.ok(!isErr(bills.parseBillCreate({ clientId: "C", items: [{ inquiryId: "i", unitPriceSatang: 1_000_000_000 }] })));
  });

  await check("R1 作废必须写原因（空格不算、最多 500 字）；收款账户三项必填、账号只收数字空格横线且至少一个数字、最多 30 个字符；状态筛选只认几个", () => {
    assert.equal(errOf(bills.parseBillVoid({ id: "b" })), "请填写作废原因");
    assert.equal(errOf(bills.parseBillVoid({ id: "b", reason: "  " })), "请填写作废原因");
    assert.equal(errOf(bills.parseBillVoid({ id: "b", reason: "ก".repeat(501) })), "作废原因最多 500 个字");
    assert.equal(errOf(bills.parseBillVoid({ reason: "x" })), "缺少账单编号");
    assert.deepEqual(bills.parseBillVoid({ id: "b", reason: " ไม่จ่าย " }), { id: "b", reason: "ไม่จ่าย" });
    const ok = { bankName: " ธนาคาร ", accountName: "บริษัท", accountNo: " 123-4 567 " };
    assert.deepEqual(bills.parsePaymentAccount(ok), { bankName: "ธนาคาร", accountName: "บริษัท", accountNo: "123-4 567" });
    assert.equal(errOf(bills.parsePaymentAccount({ ...ok, bankName: "" })), "请填写银行名");
    assert.equal(errOf(bills.parsePaymentAccount({ ...ok, accountName: " " })), "请填写户名");
    assert.equal(errOf(bills.parsePaymentAccount({ ...ok, accountNo: "" })), "请填写账号");
    for (const no of ["12a4", "123.45", "123/45", "--", " - ", "１２３"]) assert.equal(errOf(bills.parsePaymentAccount({ ...ok, accountNo: no })), "账号只能填数字、空格和横线", no);
    assert.equal(errOf(bills.parsePaymentAccount({ ...ok, accountNo: "1".repeat(31) })), "账号最多 30 个字符");
    assert.ok(!isErr(bills.parsePaymentAccount({ ...ok, accountNo: "1".repeat(30) })));
    assert.equal(errOf(bills.parsePaymentAccount({ ...ok, bankName: "ก".repeat(61) })), "银行名最多 60 个字");
    assert.equal(errOf(bills.parsePaymentAccount({ ...ok, accountName: "ก".repeat(101) })), "户名最多 100 个字");
    assert.equal(errOf(bills.parsePaymentAccount({ ...ok, accountName: "a\nb" })), "银行名、户名不能换行");
    for (const s of ["all", "pending", "confirmed", "closed"]) assert.ok(!isErr(bills.parseClientBillQuery({ status: s })), s);
    assert.ok(isErr(bills.parseClientBillQuery({ status: "voided" })));
    for (const s of ["all", "pending", "confirmed", "voided", "expired"]) assert.ok(!isErr(bills.parseStaffBillQuery({ status: s })), s);
    assert.ok(isErr(bills.parseStaffBillQuery({ status: "closed" })));
    assert.equal((bills.parseStaffBillQuery({ pageSize: "999" }) as { pageSize: number }).pageSize, 100);
  });

  await check("R2 账单号：DHC-泰国日期-三位流水（UTC 17:00 起算泰国第二天）；读的时候待确认过了截止 = 已失效、剩余秒数为空；别的状态原样", () => {
    assert.equal(bills.thaiDateKey(new Date("2026-12-14T16:59:59Z")), "20261214");
    assert.equal(bills.thaiDateKey(new Date("2026-12-14T17:00:00Z")), "20261215");
    assert.equal(bills.formatBillNo("20261215", 1), "DHC-20261215-001");
    assert.equal(bills.formatBillNo("20261215", 42), "DHC-20261215-042");
    assert.equal(bills.formatBillNo("20261215", 1000), "DHC-20261215-1000");
    const now = new Date("2026-12-14T10:00:00Z");
    const later = new Date(now.getTime() + 90_500);
    assert.equal(bills.effectiveBillStatus({ status: "pending", confirmDeadline: later }, now), "pending");
    assert.equal(bills.confirmRemainingSec({ status: "pending", confirmDeadline: later }, now), 90);
    assert.equal(bills.effectiveBillStatus({ status: "pending", confirmDeadline: now }, now), "expired");
    assert.equal(bills.confirmRemainingSec({ status: "pending", confirmDeadline: now }, now), null);
    for (const s of ["confirmed", "voided", "expired"] as const) {
      assert.equal(bills.effectiveBillStatus({ status: s, confirmDeadline: new Date(0) }, now), s);
      assert.equal(bills.confirmRemainingSec({ status: s, confirmDeadline: later }, now), null);
    }
    assert.equal(bills.BILL_TOTAL_MAX_SATANG, 2_000_000_000);
    assert.ok(bills.BILL_TOTAL_MAX_SATANG < 2 ** 31, "金额要装得进 PostgreSQL integer");
  });

  const routesSrc = code(`${MOD}/bill-routes.ts`);
  const endpoints = [...routesSrc.matchAll(/app\.(get|post)\("([^"]+)", async \(req, res\) => \{([\s\S]*?)\n  \}\);/g)].map((m) => ({ method: m[1], path: m[2], body: m[3] }));
  await check("R3 入口一共 11 个：客户 3 个只给 client、客服 7 个只给 admin / staff（不看尾货权限）、改收款账户只给 admin；都不在 /staff/clearance/ 下；由 registerClearanceRoutes 登记", () => {
    assert.deepEqual(endpoints.map((e) => `${e.method} ${e.path}`), [
      "get /client/clearance-bills/list", "get /client/clearance-bills/detail", "post /client/clearance-bills/confirm",
      "get /staff/clearance-bills/list", "get /staff/clearance-bills/detail", "post /staff/clearance-bills/create", "post /staff/clearance-bills/void",
      "post /staff/clearance-bills/mark-paid", "post /staff/clearance-bills/unmark-paid", "get /staff/clearance-payment-account/get",
      "post /admin/clearance-payment-account/update",
    ]);
    for (const e of endpoints) {
      const want = e.path.startsWith("/client/") ? "clientActor" : e.path.startsWith("/admin/") ? "adminActor" : "staffActor";
      assert.match(e.body, new RegExp(`^\\s*const actor = ${want}\\(req, res\\);\\s*if \\(!actor\\) return;`), e.path);
      assert.ok(!/loadClearancePermissions|gate\(/.test(e.body), `${e.path} 不该要尾货权限`);
      assert.ok(!e.path.startsWith("/staff/clearance/"), e.path);
    }
    assert.match(routesSrc, /function clientActor[\s\S]{0,120}requireRole\(req, res, \["client"\]\)/);
    assert.match(routesSrc, /function staffActor[\s\S]{0,120}requireRole\(req, res, \["admin", "staff"\]\)/);
    assert.match(routesSrc, /function adminActor[\s\S]{0,120}requireRole\(req, res, \["admin"\]\)/);
    assert.ok(!/req\.body[^;]*companyId|req\.query\.company|clientId: req|userId: req/.test(routesSrc), "入口看了请求里带的公司 / 账号");
    assert.match(code(`${MOD}/routes.ts`), /registerClearanceInquiryRoutes\(app\);\s*registerClearanceBillRoutes\(app\);\n\}/);
  });

  await check("R4 实时通道：6 个改数据的入口全部归 clearance、客户也收；失效扫描自己推，只推给那张账单的客户", async () => {
    const { topicForWrite, CLIENT_TOPICS } = await import("../apps/api/src/modules/realtime/topics");
    const writes = endpoints.filter((e) => e.method === "post");
    assert.equal(writes.length, 6);
    for (const e of writes) assert.equal(topicForWrite(e.path), "clearance", e.path);
    assert.ok(CLIENT_TOPICS.has("clearance"));
    const src = code(`${MOD}/bills.ts`);
    assert.match(fn(src, "runBillExpiryOnce"), /if \(hit\) \{ n\+\+; publishInquiryChange\(hit\.companyId, \[hit\.clientId\]\); \}/);
    assert.match(fn(src, "voidBill"), /if \(expired\) publishInquiryChange\(expired\.companyId, \[expired\.clientId\]\);/);
  });

  await check("R5 迁移 / schema.prisma / 体检清单逐列一致；只建这三张表；CHECK 挡状态、金额、小计、单位；体检清单总数改了；记账号的列、操作人字段登记了", () => {
    const sql = read("apps/api/prisma/migrations/20261216_clearance_bills/migration.sql");
    const schema = read("apps/api/prisma/schema.prisma");
    const drift = read("scripts/check-schema-drift.sql");
    const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)" \(([\s\S]*?)\n\);/g)];
    assert.deepEqual(tables.map((t) => t[1]), ["clearance_bills", "clearance_bill_items", "clearance_payment_accounts"]);
    const counts: number[] = [];
    for (const [, table, body] of tables) {
      const cols = [...body.matchAll(/^\s+"(\w+)" /gm)].map((m) => m[1]);
      counts.push(cols.length);
      assert.deepEqual([...drift.matchAll(new RegExp(`\\('${table}','(\\w+)'\\)`, "g"))].map((m) => m[1]), cols, `${table} 体检清单跟迁移对不上`);
      const end = schema.indexOf(`@@map("${table}")`);
      const model = schema.slice(schema.lastIndexOf("\nmodel ", end), end);
      const mapped = [...model.matchAll(/^\s+(\w+)\s+(String|Int|DateTime|Boolean)\??[^\n]*$/gm)].map((m) => m[0].match(/@map\("(\w+)"\)/)?.[1] ?? m[1]);
      assert.deepEqual(mapped, cols, `${table} 设计图跟迁移对不上`);
    }
    assert.deepEqual(counts, [21, 12, 8]);
    // 第 77 轮又加了三张表，总数往前挪成「加之前共 86 张表 / 1028 个字段；…第 73 轮…」
    assert.match(drift, /共 86 张表 \/ 1028 个字段[（；]2026-12-14 Double H App 尾货清仓（第 73 轮）加三张表 clearance_bills 21 个字段、clearance_bill_items 12 个字段、clearance_payment_accounts 8 个字段，加之前共 83 张表 \/ 987 个字段/);
    assert.match(sql, /"status" IN \('pending', 'confirmed', 'voided', 'expired'\)/);
    assert.match(sql, /"subtotal_satang"::bigint = "qty"::bigint \* "unit_price_satang"::bigint/);
    assert.match(sql, /"unit" IN \('piece', 'box', 'kg'\)/);
    assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS "clearance_bills_company_id_bill_no_key"/);
    assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS "clearance_payment_accounts_company_id_key"/);
    const bare = sql.replace(/--.*$/gm, "");
    assert.ok(!/\bDROP\s|\bTRUNCATE\b|\bDELETE\s+FROM\b|\bUPDATE\s+"?\w+"?\s+SET\b|\bINSERT\s+INTO\b/i.test(bare), "迁移里删了 / 改了 / 放了数据");
    assert.ok(!/ALTER TABLE "(?!clearance_bill_items"|clearance_bills"|clearance_payment_accounts")/.test(bare), "迁移改了别的表");
    const dirs = fs.readdirSync(path.join(ROOT, "apps/api/prisma/migrations")).sort();
    assert.ok(dirs.indexOf("20261216_clearance_bills") > dirs.indexOf("20261215_clearance_inquiries"), "迁移要排在询单表那份后面");
    const refs = read("apps/api/src/modules/admin/user-references.ts");
    for (const [t, c] of [["clearance_bills", "client_id"], ["clearance_bills", "created_by"], ["clearance_bills", "voided_by"], ["clearance_bills", "paid_by"], ["clearance_payment_accounts", "updated_by"]]) {
      assert.ok(refs.includes(`["${t}", "${c}"]`), `${t}.${c} 没登记`);
    }
    const vis = read("apps/api/src/modules/core/operator-visibility.ts");
    for (const f of ["createdBy", "voidedBy", "paidBy", "updatedBy"]) assert.ok(vis.includes(`"${f}"`), `${f} 没登记`);
  });

  await check("R5 三把新锁 83114 / 83115 / 83116 全仓只此一处（common.ts）、登记进 test-lock-order；先后写在 common.ts 文件头", () => {
    const all: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith(".ts")) all.push(...[...fs.readFileSync(full, "utf8").matchAll(/advisory_xact_lock(?:_shared)?\((\d+)/g)].map((m) => `${m[1]}@${path.relative(ROOT, full)}`));
      }
    };
    walk(path.join(ROOT, "apps/api/src"));
    for (const n of ["83114", "83115", "83116"]) assert.deepEqual(all.filter((h) => h.startsWith(`${n}@`)), [`${n}@${MOD}/common.ts`], n);
    const lockOrder = read("scripts/test-lock-order.ts");
    for (const [h, t] of [["lockClearanceBill", "advisory_clearance_bill"], ["lockClearanceBillNo", "advisory_clearance_bill_no"], ["lockClearancePaymentAccount", "advisory_clearance_payment_account"]]) {
      assert.match(lockOrder, new RegExp(`^\\s+${h}: \\["${t}"\\],$`, "m"), h);
    }
    assert.match(read(`${MOD}/common.ts`), /分类 → 商品 → 询单 → 账单 → 账单号/);
  });

  const src = code(`${MOD}/bills.ts`);
  await check("R6 给出去的样子：客户的账单没有任何员工身份 / 作废原因 / 唛头；员工的只有「是不是我」，谁出的 / 作废 / 记收款的账号和名字只给超管；收款账户谁改的只给超管", () => {
    const clientSummary = src.match(/function clientSummary[\s\S]*?\n\}/)![0];
    for (const k of ["createdBy", "voidedBy", "paidBy", "voidReason", "clientId", "clientMark"]) assert.ok(!clientSummary.includes(k), `客户的账单里有 ${k}`);
    const getClient = fn(src, "getClientBill");
    assert.match(getClient, /\{ \.\.\.clientSummary\(r, new Date\(\)\), items: r\.items\.map\(lineView\), paymentAccount: accountOf\(r\) \}/);
    assert.match(getClient, /where: \{ id, companyId: actor\.companyId, clientId: actor\.userId \}/);
    const staffSummary = src.match(/function staffSummary[\s\S]*?\n\}/)![0];
    assert.match(staffSummary, /\.\.\.\(canSeeOperatorIdentity\(viewer\.role\)\s*\?\s*\{[\s\S]*createdBy: r\.createdBy[\s\S]*voidedBy: r\.voidedBy[\s\S]*paidBy: r\.paidBy[\s\S]*\}\s*: \{\}\)/);
    const beforeGate = staffSummary.slice(0, staffSummary.indexOf("canSeeOperatorIdentity"));
    assert.ok(!/(createdBy|voidedBy|paidBy):/.test(beforeGate), "员工那一份在超管判断外面带了操作人");
    const lineView = src.match(/function lineView[\s\S]*?\n\}/)![0];
    assert.match(lineView, /mainImageUrl: safeImageUrl\(l\.mainImageUrl\)/);
    assert.match(fn(src, "getPaymentAccount"), /\.\.\.\(canSeeOperatorIdentity\(viewer\.role\) \? \{ updatedBy: row\.updatedBy/);
    assert.ok(!/\.\.\.row\b|\.\.\.r\b(?!\.)/.test(src.replace(/\.\.\.clientSummary\(r/g, "")), "不许整行展开");
  });

  await check("R7 排队：出单事务第一句起商品锁（排序）→ 询单锁（排序），锁里重读、数冻结，建账单前才拿账单号锁；确认 / 作废 / 失效 商品 → 询单 → 账单再重读；记收款只拿账单锁；改账户第一句拿账户锁", () => {
    const create = fn(src, "createBill");
    assert.match(create, /prisma\.\$transaction\(async \(tx: Tx\) => \{\s*for \(const productId of \[\.\.\.new Set\(heads\.map\(\(h\) => h\.productId\)\)\]\.sort\(byId\)\) \{\s*await lockClearanceProduct\(tx, productId\);\s*\}\s*for \(const inquiryId of \[\.\.\.ids\]\.sort\(byId\)\) \{\s*await lockClearanceInquiry\(tx, inquiryId\);\s*\}/);
    const at = (s: string) => { const i = create.indexOf(s); assert.ok(i >= 0, s); return i; };
    const order = [at("lockClearanceInquiry(tx"), at("tx.clearanceInquiry.findMany("), at("getFrozenQuantity(tx"), at("checkInquiryQty("), at("lockClearanceBillNo(tx"), at("tx.clearanceBill.findMany("), at("tx.clearanceBill.create(")];
    assert.deepEqual([...order].sort((a, b) => a - b), order, "出单的先后不对");
    for (const name of ["confirmBill", "voidBill"]) {
      const body = fn(src, name);
      assert.match(body, /prisma\.\$transaction\(async \(tx: Tx\) => \{\s*for \(const productId of plan\.productIds\.sort\(byId\)\) \{\s*await lockClearanceProduct\(tx, productId\);\s*\}\s*for \(const inquiryId of plan\.inquiryIds\.sort\(byId\)\) \{\s*await lockClearanceInquiry\(tx, inquiryId\);\s*\}\s*await lockClearanceBill\(tx, head\.id\);\s*const now = new Date\(\);\s*const bill = await tx\.clearanceBill\.findFirst\(/, name);
    }
    assert.match(fn(src, "runBillExpiryOnce"), /for \(const productId of plan\.productIds\.sort\(byId\)\) \{\s*await lockClearanceProduct\(tx, productId\);\s*\}\s*for \(const inquiryId of plan\.inquiryIds\.sort\(byId\)\) \{\s*await lockClearanceInquiry\(tx, inquiryId\);\s*\}\s*await lockClearanceBill\(tx, d\.id\);\s*return expireBillLocked\(tx, d\.id, now\);/);
    assert.match(fn(src, "expireBillLocked"), /if \(!bill \|\| bill\.status !== "pending" \|\| bill\.confirmDeadline\.getTime\(\) > now\.getTime\(\)\) return null;/);
    const paid = fn(src, "mutatePaid");
    assert.match(paid, /prisma\.\$transaction\(async \(tx: Tx\) => \{\s*await lockClearanceBill\(tx, id\);/);
    assert.ok(!/lockClearanceProduct|lockClearanceInquiry/.test(paid), "记收款拿着账单锁再去拿商品 / 询单锁会反向");
    assert.match(fn(src, "updatePaymentAccount"), /prisma\.\$transaction\(async \(tx: Tx\) => \{\s*await lockClearancePaymentAccount\(tx, actor\.companyId\);/);
    // 确认：先全部核完再改；扣完库存走第 70 轮的卖完下架
    const confirm = fn(src, "confirmBill");
    assert.ok(confirm.indexOf("BILL_MSG.confirmStock") < confirm.indexOf("decrement: qty"), "先核库存再扣");
    assert.match(confirm, /if \(bill\.status === "confirmed"\) return;/);
    assert.match(confirm, /await offlineIfSoldOut\(tx, actor, productId\);/);
    // 作废已确认的：只有卖完下架的重新上架
    assert.match(fn(src, "voidBill"), /const relist = !before\.deletedAt && before\.status === "offline" && before\.offlineReason === "sold_out"/);
    // 不碰钱包 / 余额 / 财务 / 原来的客服对话；不发推送
    for (const f of ["bills.ts", "bill-routes.ts"]) {
      const s = code(`${MOD}/${f}`);
      assert.ok(!/\b(wallet|clientWalletAccount|walletRecharge|walletAdjustment|consolidationBalanceLedger|payment\.|finance\w*|csMessage|csConversation)\b/i.test(s), `${f} 碰了不该碰的表`);
      assert.ok(!/push-devices|sendPush/.test(s), `${f} 这一轮不该发手机推送`);
    }
  });

  await check("R8 每分钟扫描：同一次先扫账单（runBillExpiryOnce）再扫询单；出错照样接住、返回 -1", () => {
    const tick = code(`${MOD}/inquiry-expiry.ts`).match(/export async function runInquiryExpiryTick[\s\S]*?\n\}/)![0];
    assert.ok(tick.indexOf("runBillExpiryOnce(now)") > 0 && tick.indexOf("runBillExpiryOnce(now)") < tick.indexOf("runInquiryExpiryOnce(now)"));
    assert.match(tick, /try \{[\s\S]*runBillExpiryOnce[\s\S]*\} catch \(e\) \{[\s\S]*return -1;/);
  });

  await check("R9 后台每一句新提示（BILL_MSG、带数字的几句、数量规矩）都对得上泰语；中文照给原话", async () => {
    const errs = await import("../apps/web/src/modules/clearance-admin/server-errors");
    const lines = [...Object.values(bills.BILL_MSG), "数量最多 100000000", "找不到这张询单", "缺少询单编号", "数量不能超过可选数量 40", "剩下的不够起批量，只能一次买走剩下的全部 300"];
    const lits = [...src.matchAll(/(?:error: |BusinessError\(|bad\(res, )("[^"]*"|`[^`]*`)/g)].map((m) => m[1].slice(1, -1).replace(/\$\{[^}]+\}/g, "9"));
    for (const line of new Set([...lines, ...lits])) {
      if (!/\p{Script=Han}/u.test(line)) continue;
      assert.ok(errs.isKnownServerError(line), `后台这句没有泰语：${line}`);
      const th = errs.translateServerError(line, "th");
      assert.ok(/\p{Script=Thai}/u.test(th) && !th.startsWith("ทำรายการไม่สำเร็จ (ข้อความจากระบบ"), `「${line}」没对成泰语：${th}`);
      assert.equal(errs.translateServerError(line, "zh"), line);
    }
    assert.equal(errs.translateServerError("一张账单最多 20 张询单", "th"), "บิลหนึ่งใบใส่คำขอซื้อได้สูงสุด 20 รายการ");
  });

  await check("R10 新文件里没有看不见的字符 / 没分配的码位 / 特殊空格（CLAUDE.md 第 48 条）", () => {
    const files = [
      `${MOD}/bills.ts`, `${MOD}/bill-routes.ts`, "apps/api/prisma/migrations/20261216_clearance_bills/migration.sql",
      "scripts/test-clearance-bills.ts", "scripts/test-clearance-bills-db.ts",
    ];
    for (const f of files) {
      const bad = [...read(f)].filter((ch) => /[\p{Cf}\p{Cn}\p{Co}\u00a0\u2000-\u200b\u3000]/u.test(ch) || (/\p{Cc}/u.test(ch) && ch !== "\n"));
      assert.deepEqual(bad.map((c) => c.codePointAt(0)!.toString(16)), [], f);
    }
  });

  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
