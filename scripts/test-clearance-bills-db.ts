/**
 * Double H App 尾货清仓第 73 轮（2026-12-14）采购账单、公司收款账户 —— 真 PostgreSQL + 真 HTTP 服务 + 真迁移文件。
 * 不连库的那一半在 test-clearance-bills.ts。
 *
 * 临时建一个空库（db push 刷结构 → 拆掉这次加的三张表 = 上线前的样子 → 这份迁移连跑两遍），跑完整库删掉。
 * 只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。走真 HTTP（登录解析、代理统一闸、全局出错处理都在路上）。
 *
 * 盯（编号对应任务文件 73_后台尾货采购账单接口.md 的验证条目）：
 *   M   迁移：两遍不报错、跟 schema.prisma 零差异、上线体检不报、只多出三张表、只建表加约束；库这一层也挡乱填的状态、对不上的小计
 *   V1  出单：一张账单包含同一个客户的 3 张询单成功，账单号格式对、当天流水递增；混进别的客户的、已到期的、已在别的待确认账单里的都拒；没填收款账户时拒
 *   V2  改数量：改多有货时成功、没货时拒；改少后可选数量马上增加；剩下不够起批量的规矩照样生效
 *   V3  改单价：0 和负数拒；账单总价等于各行小计之和（萨当整数）
 *   V4  抄存：出单后改商品品名和收款账户，已出的账单里还是原来的品名和账户
 *   V5  确认：库存正确减少；库存变 0 的自动下架、原因卖完；询单变 done；重复确认不重复扣；截止时间过了拒；别人的确认不了
 *   V6  确认时其中一件商品库存已经不够（模拟数据被改）：整张不确认，所有数据不变
 *   V7  作废：待确认的作废后询单回到跟进中、冻结照算；已确认的作废后库存加回，卖完下架的自动重新上架，手动下架的保持下架；不写原因拒
 *   V8  失效：截止时间改到过去，读出来就是已失效、不能确认；扫描后真的改状态，不重复写提示
 *   V9  记收款：待确认的记不了；已确认的能记、能撤销，审计各一条
 *   V10 收款账户：员工改拒；账号里有字母拒；admin 改成功，审计里有改前改后
 *   V11 鉴权反面：没登录、代理拒；客户调出单、作废、记收款拒；塞别家公司的编号无效
 *   V12 钱包、余额、充值、财务相关的表数据一条不变
 *   并发：同一张询单同时出账单只成一张；同一张账单连点确认只扣一次
 *
 * 用法：npm run test:clearance-bills-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
process.env.APP_PUSH_SHIPMENT_STATUS = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";

type Row = Record<string, any>;

const CO = "zz_bill_co";
const OTHER_CO = "zz_bill_other";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");
const MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261216_clearance_bills/migration.sql");
const DRIFT = path.join(ROOT, "scripts/check-schema-drift.sql");
const NEW_TABLES = ["clearance_bill_items", "clearance_bills", "clearance_payment_accounts"];
/** 钱包、余额、充值、财务这些表：尾货账单一条都不该碰 */
const MONEY_TABLES = [
  "client_wallet_accounts", "wallet_recharges", "wallet_adjustments", "consolidation_balance_ledger", "payments",
  "finance2_balance_requests", "finance_link_requests", "finance_link_authorizations",
];
const HOUR = 60 * 60_000;

let failures = 0;
let passes = 0;
async function test(label: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); passes++; console.log(`  ✅ ${label}`); }
  catch (e) { failures++; console.log(`  ❌ ${label}\n     ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 12).join("\n     ")}`); }
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function runPrisma(args: string[], dbUrl: string): { code: number; out: string } {
  try {
    const out = execFileSync("npx", ["prisma", ...args], { cwd: ROOT, env: { ...process.env, DATABASE_URL: dbUrl }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (e: any) {
    return { code: typeof e.status === "number" ? e.status : 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

const thaiToday = () => new Date(Date.now() + 7 * HOUR).toISOString().slice(0, 10).replace(/-/g, "");

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!url) { console.log("⚠️ 跳过：没有 DATABASE_URL（CI 没有数据库）—— 这一项等于没测"); return; }
  if (process.env.AGENT_PORTAL_TEST_ALLOW_DB !== "1") {
    console.log("⚠️ 跳过：怕连到生产库不跑（确认是测试库再设 AGENT_PORTAL_TEST_ALLOW_DB=1）—— 这一项等于没测");
    return;
  }
  const base = new URL(url);
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(base.hostname)) {
    console.log("⚠️ 跳过：这一项要临时建库，只在本机 / CI 的一次性库上跑 —— 这一项等于没测");
    return;
  }

  const tmpName = `zz_tmp_clr_bill_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  const raw = new PrismaClient({ datasources: { db: { url: tmpUrl } } });
  const imagesDir = mkdtempSync(path.join(os.tmpdir(), "zz-clr-bill-images-"));

  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }

  try {
    const push = runPrisma(["db", "push", `--schema=${SCHEMA}`, "--skip-generate"], tmpUrl);
    assert.equal(push.code, 0, `临时库建结构失败：${push.out.slice(-400)}`);
    // 回到上线前的样子：拆掉这份迁移自己加的三张表
    await raw.$executeRawUnsafe(`DROP TABLE "clearance_bill_items", "clearance_bills", "clearance_payment_accounts"`);
    const tablesBefore = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
    const migrationRuns: Array<{ code: number; out: string }> = [];
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION], tmpUrl));

    /* ---------- 账号 ---------- */
    const hashes = new Map<string, string>();
    const roles: Record<string, string> = {};
    const companies: Record<string, string> = {};
    const names: Record<string, string> = {};
    const AGENT_ID = "zz_bill_agent";
    await raw.agent.create({ data: { id: AGENT_ID, companyId: CO, name: "测试代理", priceNormal: 100, priceInspection: 120, priceSensitive: 150 } });
    const mkUser = async (id: string, role: string, companyId = CO, agentId: string | null = null, name = `test r73 ${id}`) => {
      hashes.set(id, `zz-hash-${id}-1`);
      roles[id] = role;
      companies[id] = companyId;
      names[id] = name;
      await raw.user.create({ data: { id, companyId, role, name, phone: `0${id}`, status: "active", passwordHash: hashes.get(id)!, agentId } });
    };
    const ADMIN = "zz_bill_admin", STAFF_A = "zz_bill_staff_a", STAFF_B = "zz_bill_staff_b", AGENT = "zz_bill_agentuser";
    const C1 = "ZZBILLC1", C2 = "ZZBILLC2", C3 = "ZZBILLC3", ADMIN_X = "zz_bill_admin_x", STAFF_X = "zz_bill_staff_x", CX = "ZZBILLCX";
    await mkUser(ADMIN, "admin", CO, null, "แอดมิน test r73");
    await mkUser(STAFF_A, "staff", CO, null, "พนักงานเอ test r73");
    await mkUser(STAFF_B, "staff", CO, null, "พนักงานบี test r73");
    await mkUser(AGENT, "agent", CO, AGENT_ID);
    for (const c of [C1, C2, C3]) await mkUser(c, "client");
    await mkUser(ADMIN_X, "admin", OTHER_CO);
    await mkUser(STAFF_X, "staff", OTHER_CO);
    await mkUser(CX, "client", OTHER_CO);
    // 钱包：C1 有一个余额账户（尾货账单不该碰它）
    await raw.clientWalletAccount.create({ data: { clientId: C1, companyId: CO, currency: "THB", balance: "1234.56" } });

    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";
    process.env.IMAGES_DIR = imagesDir;

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { createApp } = await import("../apps/api/src/server");
    const { registerClearanceRoutes } = await import("../apps/api/src/modules/clearance/routes");
    const { signAuthToken } = await import("../apps/api/src/modules/auth/token");
    const bills = await import("../apps/api/src/modules/clearance/bills");
    const expiry = await import("../apps/api/src/modules/clearance/inquiry-expiry");
    const db = prisma as any;

    const PORT = await freePort();
    const app = createApp();
    registerClearanceRoutes(app);
    await new Promise<void>((resolve) => app.listen(PORT, resolve));
    const API = `http://127.0.0.1:${PORT}`;

    const tokenOf = (id: string) => signAuthToken({ userId: id, companyId: companies[id], role: roles[id] as any, userName: names[id], passwordHash: hashes.get(id) });
    async function http(method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<{ status: number; body: Row }> {
      const r = await fetch(`${API}${p}`, {
        method,
        headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${tokenOf(who)}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, body: JSON.parse(await r.text()) as Row };
    }
    const must = async (method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<any> => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, 200, `${method} ${p}（${who}）应该 200，实际 ${r.status}：${r.body?.message}`);
      return r.body.data;
    };
    const expectFail = async (method: "GET" | "POST", p: string, who: string | null, body: unknown, status: number, msg?: RegExp | string) => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, status, `${method} ${p}（${who ?? "没登录"}）应该 ${status}，实际 ${r.status}：${r.body?.message}`);
      if (msg !== undefined) {
        if (typeof msg === "string") assert.equal(r.body.message, msg);
        else assert.match(r.body.message, msg);
      }
    };

    const P = {
      inqCreate: "/client/clearance-inquiries/create",
      cList: "/client/clearance-bills/list", cDetail: "/client/clearance-bills/detail", confirm: "/client/clearance-bills/confirm",
      sList: "/staff/clearance-bills/list", sDetail: "/staff/clearance-bills/detail", create: "/staff/clearance-bills/create",
      void: "/staff/clearance-bills/void", paid: "/staff/clearance-bills/mark-paid", unpaid: "/staff/clearance-bills/unmark-paid",
      accGet: "/staff/clearance-payment-account/get", accSet: "/admin/clearance-payment-account/update",
      staffProd: "/staff/clearance-products/detail", offline: "/staff/clearance-products/offline",
    };
    const billAudits = (where: Row = {}) => db.auditLog.findMany({ where: { resourceType: "ClearanceBill", ...where }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const auditCount = () => db.auditLog.count();
    const billCount = () => db.clearanceBill.count();
    const available = async (productId: string) => (await must("GET", `${P.staffProd}?id=${productId}`, ADMIN)).item.availableQty as number;
    const product = (id: string) => db.clearanceProduct.findUnique({ where: { id } });
    const inquiry = (id: string) => db.clearanceInquiry.findUnique({ where: { id } });
    const msgsOf = (inquiryId: string) => db.clearanceInquiryMessage.findMany({ where: { inquiryId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

    /* ---------- 商品（直接放进库：上架中、admin 发的，带一张图） ---------- */
    const cat = await db.clearanceCategory.create({ data: { companyId: CO, name: "อื่นๆ test r73", sortOrder: 1 } });
    const catX = await db.clearanceCategory.create({ data: { companyId: OTHER_CO, name: "อื่นๆ", sortOrder: 1 } });
    const mkProduct = async (name: string, stock: number, minOrderQty: number, unitPriceSatang: number, companyId = CO) => {
      const p = await db.clearanceProduct.create({
        data: {
          companyId, name: `test r73 ทดสอบ ${name}`, categoryId: companyId === CO ? cat.id : catX.id, unitPriceSatang, unit: "piece", minOrderQty, stock,
          warehouse: "yiwu", status: "listed", createdBy: companyId === CO ? ADMIN : ADMIN_X, listedAt: new Date(),
        },
      });
      await db.clearanceProductImage.create({ data: { productId: p.id, imagePath: `/images/zz_r73_${p.id}.jpg`, sortOrder: 1 } });
      return p.id as string;
    };
    const pA = await mkProduct("เอ", 1000, 10, 5000);
    const pB = await mkProduct("บี", 500, 5, 12345);
    const pC = await mkProduct("ซี", 200, 1, 999);
    const pD = await mkProduct("ดี", 100, 1, 100);
    const pV = await mkProduct("วี", 100, 1, 2000);
    const pExp = await mkProduct("หมด", 100, 1, 100);
    const pQ = await mkProduct("คิว", 100, 10, 1000);
    const pQ2 = await mkProduct("คิวสอง", 100, 10, 1000);
    const pT = await mkProduct("เศษ", 300, 500, 700);
    const pS = await mkProduct("ขายหมด", 40, 40, 2500);
    const pM = await mkProduct("ลงเอง", 60, 30, 2500);
    const pE1 = await mkProduct("อีหนึ่ง", 100, 1, 100);
    const pR1 = await mkProduct("อาร์หนึ่ง", 50, 1, 100);
    const pR2 = await mkProduct("อาร์สอง", 50, 1, 100);
    const pP = await mkProduct("พี", 10, 1, 100);
    const pF1 = await mkProduct("เอฟหนึ่ง", 100, 1, 100);
    const pF2 = await mkProduct("เอฟสอง", 100, 1, 100);
    const pX = await mkProduct("other", 50, 1, 100, OTHER_CO);

    const mkInq = async (who: string, productId: string, qty: number) => (await must("POST", P.inqCreate, who, { productId, qty })).item.id as string;
    const moneyCounts = async () => Object.fromEntries(await Promise.all(MONEY_TABLES.map(async (t) => [t, Number((await raw.$queryRawUnsafe<Row[]>(`SELECT COUNT(*)::int AS n FROM "${t}"`))[0].n)])));
    const moneyBefore = await moneyCounts();

    /* ==================== M 迁移 ==================== */
    console.log("\n【迁移】");
    await test("M 上线前的库上连跑两遍不报错；跟 schema.prisma 零差异；上线体检一行不报；只多出三张表；迁移里只建表 / 加约束", async () => {
      migrationRuns.forEach((r, i) => assert.equal(r.code, 0, `迁移第 ${i + 1} 遍失败：${r.out.slice(-400)}`));
      const diff = runPrisma(["migrate", "diff", "--from-url", tmpUrl, "--to-schema-datamodel", SCHEMA, "--script", "--exit-code"], tmpUrl);
      assert.equal(diff.code, 0, `还差这些：\n${diff.out.split("\n").filter((l) => l.trim() && !l.startsWith("--")).slice(0, 12).join("\n")}`);
      const drift = await raw.$queryRawUnsafe<Row[]>(readFileSync(DRIFT, "utf8"));
      assert.equal(drift.length, 0, `上线体检报了：${JSON.stringify(drift).slice(0, 300)}`);
      const tablesAfter = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
      assert.deepEqual(tablesAfter.filter((t) => !tablesBefore.includes(t)), NEW_TABLES);
      assert.deepEqual(tablesBefore.filter((t) => !tablesAfter.includes(t)), []);
      const sql = readFileSync(MIGRATION, "utf8").replace(/--.*$/gm, "");
      assert.ok(!/\bDROP\s|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(sql), "迁移里有删东西的语句");
      assert.ok(!/\bUPDATE\s+"?\w+"?\s+SET\b|\bINSERT\s+INTO\b/i.test(sql), "迁移里改了 / 放了数据");
      const checks = (await raw.$queryRawUnsafe<Row[]>(`SELECT conname::text AS n FROM pg_constraint WHERE conname IN ('clearance_bills_values_check','clearance_bill_items_values_check') ORDER BY 1`)).map((r) => r.n);
      assert.deepEqual(checks, ["clearance_bill_items_values_check", "clearance_bills_values_check"]);
    });

    await test("M 库这一层也挡：乱填的状态、总价 0、小计对不上数量 × 单价、乱填的单位、同一家公司账单号重复都写不进去", async () => {
      const insBill = (id: string, status: string, total: number, no = id) => raw.$executeRawUnsafe(
        `INSERT INTO clearance_bills (id, company_id, bill_no, client_id, status, total_satang, confirm_deadline, created_by, pay_bank_name, pay_account_name, pay_account_no, updated_at)
         VALUES ('${id}', '${CO}', '${no}', '${C1}', '${status}', ${total}, now(), '${ADMIN}', 'b', 'n', '1', now())`);
      await assert.rejects(insBill("zz_b1", "paid", 100));
      await assert.rejects(insBill("zz_b2", "pending", 0));
      await insBill("zz_bok", "pending", 100, "ZZ-TEST-R73");
      await assert.rejects(insBill("zz_bdup", "pending", 100, "ZZ-TEST-R73"), "同一家公司账单号重复了");
      const inqId = await mkInq(C3, pD, 1);
      const insItem = (id: string, qty: number, price: number, sub: number, unit = "piece") => raw.$executeRawUnsafe(
        `INSERT INTO clearance_bill_items (id, bill_id, inquiry_id, product_id, qty, unit_price_satang, unit, subtotal_satang, product_name, sort_order)
         VALUES ('${id}', 'zz_bok', '${inqId}', '${pD}', ${qty}, ${price}, '${unit}', ${sub}, 'x', 1)`);
      await assert.rejects(insItem("zz_i1", 3, 100, 301));
      await assert.rejects(insItem("zz_i2", 0, 100, 0));
      await assert.rejects(insItem("zz_i3", 3, 100, 300, "ton"));
      await assert.rejects(insItem("zz_i4", 3, 1_000_000_000, 2_147_483_647), "小计按 bigint 乘才对得上");
      // 临时库里拆掉这一张合规的测试账单和那张询单（不留到后面的统计里）
      await raw.$executeRawUnsafe(`DELETE FROM clearance_bills WHERE id = 'zz_bok'`);
      await raw.$executeRawUnsafe(`DELETE FROM audit_logs WHERE resource_id = '${inqId}'`);
      await raw.$executeRawUnsafe(`DELETE FROM clearance_inquiry_messages WHERE inquiry_id = '${inqId}'`);
      await raw.$executeRawUnsafe(`DELETE FROM clearance_inquiries WHERE id = '${inqId}'`);
      assert.equal(await billCount(), 0);
    });

    /* ==================== 询单 ==================== */
    const iA = await mkInq(C1, pA, 100);
    const iB = await mkInq(C1, pB, 50);
    const iC = await mkInq(C1, pC, 20);
    const i2A = await mkInq(C2, pA, 100);

    /* ==================== V1 没填收款账户 / V10 收款账户 ==================== */
    console.log("\n【收款账户】");
    await test("V1 收款账户还没填：出单被拒「请管理员先填写收款账户」，一张账单都没多、审计没写", async () => {
      const before = await auditCount();
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iA }] }, 400, "请管理员先填写收款账户");
      assert.equal(await billCount(), 0);
      assert.equal(await auditCount(), before);
      assert.equal((await inquiry(iA)).status, "open");
      assert.equal((await must("GET", P.accGet, STAFF_A)).account, null);
    });

    const ACC1 = { bankName: "ธนาคารกสิกรไทย test r73", accountName: "บริษัท ทดสอบ จำกัด test r73", accountNo: "123-4-56789-0" };
    const ACC2 = { bankName: "ธนาคารกรุงเทพ test r73", accountName: "บริษัท ทดสอบสอง test r73", accountNo: "999 888 7777" };
    await test("V10 收款账户：员工改 403；账号有字母 / 超 30 个字符 / 缺银行名 400；admin 填成功、审计一条（改前空）；员工读得到但看不到谁改的，admin 看得到", async () => {
      const before = await auditCount();
      await expectFail("POST", P.accSet, STAFF_A, ACC1, 403);
      await expectFail("POST", P.accSet, ADMIN, { ...ACC1, accountNo: "12a-34" }, 400, "账号只能填数字、空格和横线");
      await expectFail("POST", P.accSet, ADMIN, { ...ACC1, accountNo: "1".repeat(31) }, 400, "账号最多 30 个字符");
      await expectFail("POST", P.accSet, ADMIN, { ...ACC1, bankName: "  " }, 400, "请填写银行名");
      await expectFail("POST", P.accSet, ADMIN, { ...ACC1, accountName: "" }, 400, "请填写户名");
      await expectFail("POST", P.accSet, ADMIN, { ...ACC1, accountNo: " - " }, 400, "账号只能填数字、空格和横线");
      assert.equal(await auditCount(), before);
      const acc = (await must("POST", P.accSet, ADMIN, ACC1)).account;
      assert.equal(acc.accountNo, ACC1.accountNo);
      assert.equal(acc.updatedBy, ADMIN);
      const staffView = (await must("GET", P.accGet, STAFF_A)).account;
      assert.deepEqual(Object.keys(staffView).sort(), ["accountName", "accountNo", "bankName", "updatedAt"]);
      assert.equal((await must("GET", P.accGet, ADMIN)).account.updatedByName, "แอดมิน test r73");
      const a = await db.auditLog.findMany({ where: { resourceType: "ClearancePaymentAccount" } });
      assert.equal(a.length, 1);
      assert.equal(a[0].action, "CREATE");
      assert.equal(a[0].beforeJson, null);
      assert.equal(JSON.parse(a[0].afterJson).accountNo, ACC1.accountNo);
      // 一字不差再交一次：什么都不改、不写审计
      await must("POST", P.accSet, ADMIN, ACC1);
      assert.equal(await db.auditLog.count({ where: { resourceType: "ClearancePaymentAccount" } }), 1);
      // 别家公司的 admin 看不到这一家的
      assert.equal((await must("GET", P.accGet, ADMIN_X)).account, null);
    });

    /* ==================== V1 出单 ==================== */
    console.log("\n【出单】");
    let bill1 = "", bill1No = "";
    await test("V1 一张账单包含同一个客户的 3 张询单：账单号 DHC-泰国日期-001、总价 = 小计之和、截止 = 最早冻结到期、询单变 billed、每张询单一条账单卡片；员工看不到谁出的", async () => {
      const item = (await must("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iA }, { inquiryId: iB }, { inquiryId: iC }], companyId: OTHER_CO })).item;
      bill1 = item.id; bill1No = item.billNo;
      assert.equal(item.billNo, `DHC-${thaiToday()}-001`);
      assert.match(item.billNo, /^DHC-\d{8}-\d{3}$/);
      assert.equal(item.status, "pending");
      assert.equal(item.clientMark, C1);
      assert.equal(item.totalSatang, 100 * 5000 + 50 * 12345 + 20 * 999);
      assert.deepEqual(item.items.map((l: Row) => [l.inquiryId, l.qty, l.unitPriceSatang, l.subtotalSatang]), [[iA, 100, 5000, 500000], [iB, 50, 12345, 617250], [iC, 20, 999, 19980]]);
      assert.equal(item.items[0].productName, "test r73 ทดสอบ เอ");
      assert.equal(item.items[0].mainImageUrl, `/images/zz_r73_${pA}.jpg`);
      assert.deepEqual(item.paymentAccount, { bankName: ACC1.bankName, accountName: ACC1.accountName, accountNo: ACC1.accountNo });
      assert.equal(item.createdByMe, true);
      assert.ok(!("createdBy" in item) && !("createdByName" in item), "员工拿到了谁出的");
      const rows = await db.clearanceInquiry.findMany({ where: { id: { in: [iA, iB, iC] } } });
      assert.ok(rows.every((r: Row) => r.status === "billed"));
      const minFrozen = Math.min(...rows.map((r: Row) => r.frozenUntil.getTime()));
      assert.equal(new Date(item.confirmDeadline).getTime(), minFrozen);
      const row = await db.clearanceBill.findUnique({ where: { id: bill1 } });
      assert.equal(row.companyId, CO, "请求里带的公司被认了");
      for (const i of [iA, iB, iC]) {
        const cards = (await msgsOf(i)).filter((m: Row) => m.kind === "bill");
        assert.equal(cards.length, 1);
        assert.equal(cards[0].billId, bill1);
        assert.equal(cards[0].content, bill1No);
        assert.equal(cards[0].senderId, STAFF_A);
      }
      // 客户在询单对话里看到的账单卡片：有账单编号、没有员工名字
      const cm = (await must("GET", `/client/clearance-inquiries/messages?id=${iA}`, C1)).messages.find((m: Row) => m.kind === "bill");
      assert.equal(cm.billId, bill1);
      assert.ok(!JSON.stringify(cm).includes(STAFF_A) && !JSON.stringify(cm).includes("พนักงานเอ"));
      // 冻结还在：pA 的可选数量 = 1000 − 100 − 100
      assert.equal(await available(pA), 800);
    });

    let bill2 = "";
    await test("V1 当天第二张账单流水递增成 002；admin 看得到谁出的（名字）", async () => {
      const iD = await mkInq(C1, pD, 10);
      const item = (await must("POST", P.create, ADMIN, { clientId: C1, items: [{ inquiryId: iD }] })).item;
      bill2 = item.id;
      assert.equal(item.billNo, `DHC-${thaiToday()}-002`);
      assert.equal(item.createdBy, ADMIN);
      assert.equal(item.createdByName, "แอดมิน test r73");
      assert.equal((await must("GET", `${P.sDetail}?id=${bill2}`, STAFF_A)).item.createdByMe, false);
    });

    let iV = "", iExp = "";
    await test("V1 拒：混进别的客户的、已到期的、已在别的待确认账单里的、别家公司的、重复的、空的；一张都没多、询单原样、审计没写", async () => {
      iV = await mkInq(C1, pV, 10);
      iExp = await mkInq(C1, pExp, 5);
      await db.clearanceInquiry.update({ where: { id: iExp }, data: { frozenUntil: new Date(Date.now() - 60_000) } });
      const iCX = await mkInq(CX, pX, 1);
      const before = { bills: await billCount(), audits: await auditCount() };
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iV }, { inquiryId: i2A }] }, 400, "账单里的询单必须都是这个客户的");
      await expectFail("POST", P.create, STAFF_A, { clientId: C2, items: [{ inquiryId: iV }] }, 400, "账单里的询单必须都是这个客户的");
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iExp }] }, 400, "询单已超时，不能出账单");
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iV }, { inquiryId: iA }] }, 400, "询单已在待确认的账单里，不能再出账单");
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iCX }] }, 404, "找不到这张询单");
      await expectFail("POST", P.create, STAFF_X, { clientId: CX, items: [{ inquiryId: iA }] }, 404, "找不到这张询单");
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iV }, { inquiryId: iV }] }, 400, "同一张询单不能重复放进账单");
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [] }, 400, "请至少选一张询单");
      await expectFail("POST", P.create, STAFF_A, { items: [{ inquiryId: iV }] }, 400, "缺少客户编号");
      assert.equal(await billCount(), before.bills);
      assert.equal(await auditCount(), before.audits);
      assert.equal((await inquiry(iV)).status, "open");
      assert.equal((await inquiry(iV)).qty, 10);
    });

    /* ==================== V2 改数量 ==================== */
    console.log("\n【改数量】");
    await test("V2 改多没货时拒（可选 10 + 自己 30 = 40，要 50 拒）；改少到起批量以下拒；改少到 20 成功、可选数量马上从 10 变 20", async () => {
      const iQ = await mkInq(C1, pQ, 30);
      await mkInq(C2, pQ, 60);
      assert.equal(await available(pQ), 10);
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iQ, qty: 50 }] }, 400, "数量不能超过可选数量 40");
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iQ, qty: 5 }] }, 400, "数量不能少于起批量 10");
      assert.equal((await inquiry(iQ)).qty, 30);
      const item = (await must("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iQ, qty: 20 }] })).item;
      assert.equal(item.items[0].qty, 20);
      assert.equal(item.totalSatang, 20 * 1000);
      assert.equal((await inquiry(iQ)).qty, 20);
      assert.equal(await available(pQ), 20);
      const a = await db.auditLog.findFirst({ where: { resourceId: iQ, action: "BILL" } });
      assert.equal(JSON.parse(a.beforeJson).qty, 30);
      assert.equal(JSON.parse(a.afterJson).qty, 20);
    });

    await test("V2 改多有货时成功（30 → 50，可选从 70 变 50）；剩下不够起批量（起批量 500、剩 300）改成 200 拒", async () => {
      const iQ3 = await mkInq(C1, pQ2, 30);
      assert.equal(await available(pQ2), 70);
      const item = (await must("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iQ3, qty: 50 }] })).item;
      assert.equal(item.items[0].qty, 50);
      assert.equal(await available(pQ2), 50);
      const iT = await mkInq(C1, pT, 300);
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iT, qty: 200 }] }, 400, "剩下的不够起批量，只能一次买走剩下的全部 300");
      assert.equal((await inquiry(iT)).status, "open");
    });

    /* ==================== V3 改单价 ==================== */
    console.log("\n【改单价】");
    let billV = "";
    await test("V3 单价 0、负数、小数、字符串都拒；改成 33333 成功，总价 = 各行小计之和（萨当整数）", async () => {
      for (const price of [0, -100, 1.5, "100"]) {
        await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iV, unitPriceSatang: price }] }, 400, "单价必须大于 0（按萨当填整数）");
      }
      await expectFail("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iV, unitPriceSatang: 1_000_000_001 }] }, 400, "单价最多 1000 万泰铢");
      const item = (await must("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iV, unitPriceSatang: 33333 }] })).item;
      billV = item.id;
      assert.equal(item.items[0].unitPriceSatang, 33333);
      assert.equal(item.items[0].subtotalSatang, 333330);
      assert.equal(item.totalSatang, 333330);
      for (const b of await db.clearanceBill.findMany({ include: { items: true } })) {
        assert.equal(b.totalSatang, b.items.reduce((s: number, l: Row) => s + l.subtotalSatang, 0), `${b.billNo} 总价不等于小计之和`);
        for (const l of b.items) assert.equal(l.subtotalSatang, l.qty * l.unitPriceSatang);
        assert.ok(Number.isInteger(b.totalSatang));
      }
    });

    /* ==================== V4 抄存 ==================== */
    console.log("\n【抄存】");
    await test("V4 出单后改商品品名、改收款账户：已出的账单（客户、员工两边）还是原来的品名和账户；收款账户审计有改前改后", async () => {
      await db.clearanceProduct.update({ where: { id: pA }, data: { name: "test r73 ชื่อใหม่" } });
      await must("POST", P.accSet, ADMIN, ACC2);
      for (const [p, who] of [[P.cDetail, C1], [P.sDetail, STAFF_A]] as const) {
        const item = (await must("GET", `${p}?id=${bill1}`, who)).item;
        assert.equal(item.items[0].productName, "test r73 ทดสอบ เอ");
        assert.deepEqual(item.paymentAccount, { bankName: ACC1.bankName, accountName: ACC1.accountName, accountNo: ACC1.accountNo });
      }
      const a = await db.auditLog.findMany({ where: { resourceType: "ClearancePaymentAccount" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
      assert.deepEqual(a.map((r: Row) => r.action), ["CREATE", "UPDATE"]);
      assert.equal(JSON.parse(a[1].beforeJson).accountNo, ACC1.accountNo);
      assert.equal(JSON.parse(a[1].afterJson).accountNo, ACC2.accountNo);
      assert.equal(a[1].actorId, ADMIN);
      // 新出的账单用新账户
      const iC2 = await mkInq(C2, pC, 1);
      const item = (await must("POST", P.create, STAFF_B, { clientId: C2, items: [{ inquiryId: iC2 }] })).item;
      assert.equal(item.paymentAccount.accountNo, ACC2.accountNo);
    });

    /* ==================== V5 确认 ==================== */
    console.log("\n【确认】");
    await test("V5 别人的账单确认不了、看不到（404，别家公司的客户也是）；客户列表只有自己的；员工不能调客户入口", async () => {
      await expectFail("POST", P.confirm, C2, { id: bill1 }, 404, "找不到这张账单");
      await expectFail("POST", P.confirm, CX, { id: bill1 }, 404);
      await expectFail("GET", `${P.cDetail}?id=${bill1}`, C2, undefined, 404);
      await expectFail("POST", P.confirm, STAFF_A, { id: bill1 }, 403);
      const list = await must("GET", P.cList, C2);
      assert.ok(list.items.every((b: Row) => b.id !== bill1));
      assert.equal((await db.clearanceBill.findUnique({ where: { id: bill1 } })).status, "pending");
    });

    await test("V5 确认：库存正确减少、询单变 done、账单 confirmed；客户那边没有员工身份；重复确认 200 不重复扣、不多写审计", async () => {
      const item = (await must("POST", P.confirm, C1, { id: bill1 })).item;
      assert.equal(item.status, "confirmed");
      assert.ok(item.confirmedAt);
      for (const k of ["createdBy", "createdByName", "createdByMe", "voidedBy", "voidReason", "paidBy", "clientMark"]) assert.ok(!(k in item), `客户拿到了 ${k}`);
      assert.equal((await product(pA)).stock, 900);
      assert.equal((await product(pB)).stock, 450);
      assert.equal((await product(pC)).stock, 180);
      for (const i of [iA, iB, iC]) {
        assert.equal((await inquiry(i)).status, "done");
        assert.equal((await msgsOf(i)).filter((m: Row) => m.kind === "system" && m.content === "bill_confirmed").length, 1);
      }
      // 可选数量：pA 库存 900 − C2 的 100 = 800（C1 的冻结随成交解除，库存同时扣掉）
      assert.equal(await available(pA), 800);
      const audits = await auditCount();
      const again = (await must("POST", P.confirm, C1, { id: bill1 })).item;
      assert.equal(again.status, "confirmed");
      assert.equal((await product(pA)).stock, 900);
      assert.equal(await auditCount(), audits, "重复确认又写了审计");
      const a = await billAudits({ resourceId: bill1 });
      assert.deepEqual(a.map((r: Row) => r.action), ["CREATE", "CONFIRM"]);
      assert.equal(a[1].actorId, C1);
      assert.equal(await db.auditLog.count({ where: { resourceId: pA, action: "BILL_DEDUCT" } }), 1);
    });

    let billS = "", billM = "";
    await test("V5 库存变 0 的商品自动下架、原因卖完（写 SOLD_OUT）；没卖完的照样上架", async () => {
      const iS = await mkInq(C3, pS, 40);
      billS = (await must("POST", P.create, STAFF_A, { clientId: C3, items: [{ inquiryId: iS }] })).item.id;
      const iM = await mkInq(C3, pM, 30);
      billM = (await must("POST", P.create, STAFF_A, { clientId: C3, items: [{ inquiryId: iM }] })).item.id;
      await must("POST", P.confirm, C3, { id: billS });
      await must("POST", P.confirm, C3, { id: billM });
      const s = await product(pS);
      assert.equal(s.stock, 0);
      assert.equal(s.status, "offline");
      assert.equal(s.offlineReason, "sold_out");
      assert.equal(await db.auditLog.count({ where: { resourceId: pS, action: "SOLD_OUT" } }), 1);
      const m = await product(pM);
      assert.equal(m.stock, 30);
      assert.equal(m.status, "listed");
    });

    let billE = "";
    await test("V5 截止时间过了：读出来已失效、确认被拒、数据不变", async () => {
      const iE1 = await mkInq(C1, pE1, 10);
      billE = (await must("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iE1 }] })).item.id;
      await db.clearanceBill.update({ where: { id: billE }, data: { confirmDeadline: new Date(Date.now() - 60_000) } });
      const d = (await must("GET", `${P.cDetail}?id=${billE}`, C1)).item;
      assert.equal(d.status, "expired");
      assert.equal(d.confirmRemainingSec, null);
      const audits = await auditCount();
      await expectFail("POST", P.confirm, C1, { id: billE }, 400, "这张账单已过确认期限，请联系客服重新出账单");
      assert.equal((await product(pE1)).stock, 100);
      assert.equal((await inquiry(iE1)).status, "billed");
      assert.equal(await auditCount(), audits);
    });

    await test("并发：5 个客服同时给同一张询单出账单只成一张；客户连点 5 次确认只扣一次库存、只写一次审计", async () => {
      const iK = await mkInq(C2, pD, 5);
      const stockBefore = (await product(pD)).stock;
      const rs = await Promise.all(Array.from({ length: 5 }, (_, k) => http("POST", P.create, k % 2 ? STAFF_A : STAFF_B, { clientId: C2, items: [{ inquiryId: iK }] })));
      assert.equal(rs.filter((r) => r.status === 200).length, 1, rs.map((r) => `${r.status} ${r.body.message ?? ""}`).join(" | "));
      assert.ok(rs.filter((r) => r.status !== 200).every((r) => r.status === 400 && r.body.message === "询单已在待确认的账单里，不能再出账单"));
      const billK = rs.find((r) => r.status === 200)!.body.data.item.id;
      assert.equal(await db.clearanceBillItem.count({ where: { inquiryId: iK } }), 1);
      const cs = await Promise.all(Array.from({ length: 5 }, () => http("POST", P.confirm, C2, { id: billK })));
      assert.ok(cs.every((r) => r.status === 200 && r.body.data.item.status === "confirmed"), cs.map((r) => r.status).join(","));
      assert.equal((await product(pD)).stock, stockBefore - 5);
      assert.equal((await billAudits({ resourceId: billK, action: "CONFIRM" })).length, 1);
    });

    /* ==================== V6 确认时库存不够 ==================== */
    console.log("\n【确认时库存不够】");
    await test("V6 两件商品的账单，其中一件库存被改成不够：整张不确认，两件库存、询单、账单、审计、消息全都不变；改回来再确认成功", async () => {
      const iR1 = await mkInq(C1, pR1, 10);
      const iR2 = await mkInq(C1, pR2, 10);
      const billR = (await must("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iR1 }, { inquiryId: iR2 }] })).item.id;
      await db.clearanceProduct.update({ where: { id: pR2 }, data: { stock: 5 } });
      const before = { audits: await auditCount(), msgs: await db.clearanceInquiryMessage.count() };
      await expectFail("POST", P.confirm, C1, { id: billR }, 400, "有商品库存不够，这张账单确认不了，请联系客服");
      assert.equal((await product(pR1)).stock, 50);
      assert.equal((await product(pR2)).stock, 5);
      assert.equal((await inquiry(iR1)).status, "billed");
      assert.equal((await inquiry(iR2)).status, "billed");
      assert.equal((await db.clearanceBill.findUnique({ where: { id: billR } })).status, "pending");
      assert.equal(await auditCount(), before.audits);
      assert.equal(await db.clearanceInquiryMessage.count(), before.msgs);
      await db.clearanceProduct.update({ where: { id: pR2 }, data: { stock: 50 } });
      await must("POST", P.confirm, C1, { id: billR });
      assert.equal((await product(pR1)).stock, 40);
      assert.equal((await product(pR2)).stock, 40);
    });

    /* ==================== V7 作废 ==================== */
    console.log("\n【作废】");
    await test("V7 不写原因（空、全是空格）拒；客户调作废 403；数据不变", async () => {
      await expectFail("POST", P.void, STAFF_B, { id: billV }, 400, "请填写作废原因");
      await expectFail("POST", P.void, STAFF_B, { id: billV, reason: "   " }, 400, "请填写作废原因");
      await expectFail("POST", P.void, STAFF_B, { id: billV, reason: "ก".repeat(501) }, 400, "作废原因最多 500 个字");
      await expectFail("POST", P.void, C1, { id: billV, reason: "x" }, 403);
      assert.equal((await db.clearanceBill.findUnique({ where: { id: billV } })).status, "pending");
    });

    await test("V7 作废待确认的：询单回到跟进中、冻结到期时间不变（可选数量照样扣着）、写一条系统提示；再作废不报错不改；之后能出新账单", async () => {
      const frozenBefore = (await inquiry(iV)).frozenUntil.getTime();
      const item = (await must("POST", P.void, STAFF_B, { id: billV, reason: "ลูกค้าขอแก้ราคา test r73" })).item;
      assert.equal(item.status, "voided");
      assert.equal(item.voidReason, "ลูกค้าขอแก้ราคา test r73");
      assert.equal(item.voidedByMe, true);
      const r = await inquiry(iV);
      assert.equal(r.status, "following");
      assert.equal(r.frozenUntil.getTime(), frozenBefore);
      assert.equal(await available(pV), 90);
      assert.equal((await msgsOf(iV)).filter((m: Row) => m.content === "bill_voided").length, 1);
      const audits = await auditCount();
      assert.equal((await must("POST", P.void, STAFF_A, { id: billV, reason: "อีกครั้ง" })).item.status, "voided");
      assert.equal(await auditCount(), audits);
      assert.equal((await msgsOf(iV)).filter((m: Row) => m.content === "bill_voided").length, 1);
      assert.equal((await db.clearanceBill.findUnique({ where: { id: billV } })).voidReason, "ลูกค้าขอแก้ราคา test r73");
      // 待确认的被作废之后，客户确认不了
      await expectFail("POST", P.confirm, C1, { id: billV }, 400, "这张账单已作废");
      const again = (await must("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iV, unitPriceSatang: 30000 }] })).item;
      assert.equal(again.status, "pending");
    });

    await test("V7 作废已确认的：库存加回；卖完下架的自动重新上架；手动下架的保持下架；询单变已取消；写审计", async () => {
      await must("POST", P.offline, ADMIN, { id: pM });
      assert.equal((await product(pM)).offlineReason, "manual");
      await must("POST", P.void, STAFF_A, { id: billS, reason: "ลูกค้าไม่จ่าย test r73" });
      const s = await product(pS);
      assert.equal(s.stock, 40);
      assert.equal(s.status, "listed");
      assert.equal(s.offlineReason, null);
      assert.equal(await db.auditLog.count({ where: { resourceId: pS, action: "BILL_RESTOCK_RELIST" } }), 1);
      await must("POST", P.void, STAFF_A, { id: billM, reason: "ลูกค้าไม่จ่าย test r73" });
      const m = await product(pM);
      assert.equal(m.stock, 60);
      assert.equal(m.status, "offline");
      assert.equal(m.offlineReason, "manual");
      assert.equal(await db.auditLog.count({ where: { resourceId: pM, action: "BILL_RESTOCK" } }), 1);
      const items = await db.clearanceBillItem.findMany({ where: { billId: { in: [billS, billM] } } });
      for (const it of items) {
        const r = await inquiry(it.inquiryId);
        assert.equal(r.status, "cancelled");
        assert.equal(r.closeReason, "账单作废：ลูกค้าไม่จ่าย test r73");
      }
      assert.deepEqual((await billAudits({ resourceId: billS })).map((r: Row) => r.action), ["CREATE", "CONFIRM", "VOID"]);
    });

    /* ==================== V8 失效 ==================== */
    console.log("\n【失效】");
    await test("V8 截止时间改到过去：客户列表里是已失效、确认被拒；扫描后真的改成 expired、冻结到期的询单超时、没到期的回到跟进中；每张询单只一条提示，连扫不重复", async () => {
      const iF1 = await mkInq(C1, pF1, 10);
      const iF2 = await mkInq(C1, pF2, 10);
      const billF = (await must("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iF1 }, { inquiryId: iF2 }] })).item.id;
      const past = new Date(Date.now() - 60_000);
      await db.clearanceBill.update({ where: { id: billF }, data: { confirmDeadline: past } });
      await db.clearanceInquiry.update({ where: { id: iF1 }, data: { frozenUntil: past } });
      const closed = await must("GET", `${P.cList}?status=closed`, C1);
      assert.equal(closed.items.find((b: Row) => b.id === billF).status, "expired");
      assert.ok(!(await must("GET", `${P.cList}?status=pending`, C1)).items.some((b: Row) => b.id === billF));
      assert.equal((await must("GET", `${P.sList}?status=expired`, STAFF_A)).items.filter((b: Row) => b.id === billF).length, 1);
      await expectFail("POST", P.confirm, C1, { id: billF }, 400, "这张账单已过确认期限，请联系客服重新出账单");
      assert.equal((await db.clearanceBill.findUnique({ where: { id: billF } })).status, "pending");

      const n = await bills.runBillExpiryOnce();
      assert.equal(n, 2, "billE、billF 两张");
      const f = await db.clearanceBill.findUnique({ where: { id: billF } });
      assert.equal(f.status, "expired");
      assert.ok(f.expiredAt);
      assert.equal((await inquiry(iF1)).status, "expired");
      assert.equal((await inquiry(iF2)).status, "following");
      for (const i of [iF1, iF2]) assert.equal((await msgsOf(i)).filter((m: Row) => m.content === "bill_expired").length, 1);
      assert.equal((await msgsOf(iF1)).filter((m: Row) => m.content === "expired").length, 1);
      const eRow = await db.clearanceBill.findUnique({ where: { id: billE } });
      assert.equal(eRow.status, "expired");
      // 每分钟那一次扫描（先账单后询单）：账单这边已经没有要改的；询单那边把之前改过期的 iExp 超时掉
      assert.ok(await expiry.runInquiryExpiryTick() >= 1);
      assert.equal((await inquiry(iExp)).status, "expired");
      const msgs = await db.clearanceInquiryMessage.count();
      const audits = await auditCount();
      for (let i = 0; i < 3; i++) assert.equal(await bills.runBillExpiryOnce(), 0, `第 ${i + 2} 次扫描又改了`);
      assert.equal(await expiry.runInquiryExpiryTick(), 0);
      assert.equal(await db.clearanceInquiryMessage.count(), msgs);
      assert.equal(await auditCount(), audits);
      const ea = await billAudits({ resourceId: billF, action: "EXPIRE" });
      assert.equal(ea.length, 1);
      assert.equal(ea[0].actorId, C1);
      assert.equal(ea[0].actorRole, "system");
      // 已失效的再作废：不报错、什么都不改；询单回到跟进中以后可以出新账单
      assert.equal((await must("POST", P.void, STAFF_A, { id: billF, reason: "x" })).item.status, "expired");
      assert.equal(await auditCount(), audits);
      assert.equal((await must("POST", P.create, STAFF_A, { clientId: C1, items: [{ inquiryId: iF2 }] })).item.status, "pending");
    });

    await test("V8 读出来已失效、还没扫到的账单被作废：当场按失效处理（不报错，跟扫描写的一样）", async () => {
      const iG = await mkInq(C2, pF1, 5);
      const billG = (await must("POST", P.create, STAFF_A, { clientId: C2, items: [{ inquiryId: iG }] })).item.id;
      await db.clearanceBill.update({ where: { id: billG }, data: { confirmDeadline: new Date(Date.now() - 1000) } });
      const item = (await must("POST", P.void, STAFF_A, { id: billG, reason: "x" })).item;
      assert.equal(item.status, "expired");
      assert.equal((await db.clearanceBill.findUnique({ where: { id: billG } })).status, "expired");
      assert.equal((await inquiry(iG)).status, "following");
      assert.equal(await bills.runBillExpiryOnce(), 0);
    });

    /* ==================== V9 记收款 ==================== */
    console.log("\n【记收款】");
    await test("V9 待确认的记不了；已确认的能记、能撤销，审计各一条；已记收款的作废要先撤销；没记过的撤销什么都不改", async () => {
      const iP = await mkInq(C3, pP, 5);
      const billP = (await must("POST", P.create, STAFF_A, { clientId: C3, items: [{ inquiryId: iP }] })).item.id;
      await expectFail("POST", P.paid, STAFF_A, { id: billP }, 400, "只有已确认的账单能记收款");
      await must("POST", P.confirm, C3, { id: billP });
      const paid = (await must("POST", P.paid, STAFF_B, { id: billP })).item;
      assert.equal(paid.paid, true);
      assert.ok(paid.paidAt);
      assert.equal(paid.paidByMe, true);
      assert.ok(!("paidBy" in paid), "员工拿到了谁记的收款");
      assert.equal((await must("GET", `${P.sDetail}?id=${billP}`, ADMIN)).item.paidBy, STAFF_B);
      assert.equal((await must("GET", `${P.cDetail}?id=${billP}`, C3)).item.paid, true);
      await must("POST", P.paid, STAFF_A, { id: billP });
      assert.equal((await db.clearanceBill.findUnique({ where: { id: billP } })).paidBy, STAFF_B, "再记一次把记的人改了");
      await expectFail("POST", P.void, STAFF_A, { id: billP, reason: "x" }, 400, "已记收款的账单要先撤销收款记录，才能作废");
      const un = (await must("POST", P.unpaid, STAFF_A, { id: billP })).item;
      assert.equal(un.paid, false);
      assert.equal(un.paidAt, null);
      await must("POST", P.unpaid, STAFF_A, { id: billP });
      const a = await billAudits({ resourceId: billP });
      assert.deepEqual(a.map((r: Row) => r.action), ["CREATE", "CONFIRM", "MARK_PAID", "UNMARK_PAID"]);
      assert.equal(JSON.parse(a[3].beforeJson).paidBy, STAFF_B);
      assert.equal(JSON.parse(a[3].afterJson).paid, false);
      assert.equal(a[3].actorId, STAFF_A);
      await expectFail("POST", P.paid, C3, { id: billP }, 403);
      await expectFail("POST", P.unpaid, C3, { id: billP }, 403);
    });

    /* ==================== 列表 ==================== */
    await test("列表：客户按待确认 / 已确认 / 已作废和已失效分开、各组数字对；员工按状态和客户筛；状态乱写 400", async () => {
      const all = await must("GET", `${P.cList}?pageSize=50`, C1);
      const byStatus = (s: string) => all.items.filter((b: Row) => b.status === s).length;
      assert.equal(all.counts.pending, byStatus("pending"));
      assert.equal(all.counts.confirmed, byStatus("confirmed"));
      assert.equal(all.counts.closed, byStatus("voided") + byStatus("expired"));
      assert.equal(all.total, all.items.length);
      for (const g of ["pending", "confirmed", "closed"]) {
        const l = await must("GET", `${P.cList}?status=${g}`, C1);
        assert.equal(l.total, all.counts[g]);
      }
      await expectFail("GET", `${P.cList}?status=paid`, C1, undefined, 400, "状态筛选不对");
      const s = await must("GET", `${P.sList}?clientId=${C3}&pageSize=100`, STAFF_A);
      assert.ok(s.items.length >= 3 && s.items.every((b: Row) => b.clientMark === C3));
      const v = await must("GET", `${P.sList}?status=voided`, ADMIN);
      assert.ok(v.items.every((b: Row) => b.status === "voided") && v.items.length >= 3);
      assert.ok(v.items.every((b: Row) => typeof b.voidedByName === "string"));
      const byInq = await must("GET", `${P.sList}?inquiryId=${iV}`, STAFF_A);
      assert.equal(byInq.total, 2);
      assert.equal((await must("GET", P.sList, STAFF_X)).total, 0, "别家公司看到了");
    });

    /* ==================== V11 鉴权反面 ==================== */
    console.log("\n【鉴权】");
    await test("V11 没登录 401、代理 403；客户调出单 / 作废 / 记收款 / 客服列表 403；员工改收款账户 403；别家公司的员工 / admin 塞编号一律 404；审计不多", async () => {
      const clientEps: Array<["GET" | "POST", string, unknown]> = [["GET", P.cList, undefined], ["GET", `${P.cDetail}?id=${bill1}`, undefined], ["POST", P.confirm, { id: bill1 }]];
      const staffEps: Array<["GET" | "POST", string, unknown]> = [
        ["GET", P.sList, undefined], ["GET", `${P.sDetail}?id=${bill1}`, undefined], ["POST", P.create, { clientId: C1, items: [{ inquiryId: iV }] }],
        ["POST", P.void, { id: bill2, reason: "x" }], ["POST", P.paid, { id: bill1 }], ["POST", P.unpaid, { id: bill1 }], ["GET", P.accGet, undefined],
      ];
      const before = await auditCount();
      for (const [m, p, b] of [...clientEps, ...staffEps, ["POST", P.accSet, ACC1] as ["POST", string, unknown]]) {
        await expectFail(m, p, null, b, 401);
        await expectFail(m, p, AGENT, b, 403);
      }
      for (const [m, p, b] of staffEps) await expectFail(m, p, C1, b, 403);
      for (const [m, p, b] of clientEps) await expectFail(m, p, STAFF_A, b, 403);
      await expectFail("POST", P.accSet, STAFF_A, ACC1, 403);
      await expectFail("POST", P.accSet, C1, ACC1, 403);
      for (const who of [STAFF_X, ADMIN_X]) {
        await expectFail("GET", `${P.sDetail}?id=${bill1}`, who, undefined, 404);
        await expectFail("POST", P.void, who, { id: bill2, reason: "x" }, 404);
        await expectFail("POST", P.paid, who, { id: bill1 }, 404);
        await expectFail("POST", P.unpaid, who, { id: bill1 }, 404);
      }
      await expectFail("GET", `${P.cDetail}?id=${bill1}`, CX, undefined, 404);
      assert.equal(await auditCount(), before);
      assert.equal((await db.clearanceBill.findUnique({ where: { id: bill2 } })).status, "pending");
    });

    /* ==================== V12 钱包、余额、财务 ==================== */
    console.log("\n【钱包】");
    await test("V12 钱包、余额、充值、调整、财务相关的表一条没多一条没少；C1 的余额原样", async () => {
      assert.deepEqual(await moneyCounts(), moneyBefore);
      const w = await raw.clientWalletAccount.findUnique({ where: { clientId_currency: { clientId: C1, currency: "THB" } } });
      assert.equal(String(w!.balance), "1234.56");
      const src = readFileSync(path.join(ROOT, "apps/api/src/modules/clearance/bills.ts"), "utf8");
      assert.ok(!/wallet|balance|finance|payment\b|\.payment\./i.test(src.replace(/clearancePaymentAccount|PaymentAccount|payment-account|paymentAccount|AUDIT_PAYMENT_ACCOUNT|lockClearancePaymentAccount/g, "")), "账单模块碰了钱包 / 财务");
    });

    await test("服务器没出过 500（日志里没有 unhandled error）", async () => {
      assert.ok(!logLines.some((l) => l.includes("unhandled error")), `出过服务器错误：${logLines.filter((l) => l.includes("unhandled error")).slice(0, 2).join(" | ").slice(0, 300)}`);
    });

    await prisma.$disconnect();
  } finally {
    Object.assign(console, origConsole);
    await raw.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${tmpName}" WITH (FORCE)`);
    await admin.$disconnect();
    rmSync(imagesDir, { recursive: true, force: true });
  }

  console.log(`\n通过 ${passes}，失败 ${failures}`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
