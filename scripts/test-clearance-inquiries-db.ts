/**
 * Double H App 尾货清仓第 72 轮（2026-12-14）询单、冻结、询单对话 —— 真 PostgreSQL + 真 HTTP 服务 + 真迁移文件 + 真落盘。
 * 不连库的那一半在 test-clearance-inquiries.ts。
 *
 * 临时建一个空库（db push 刷结构 → 拆掉这次加的两张表 = 上线前的样子 → 这份迁移连跑两遍），跑完整库删掉；图片落到临时目录，跑完删掉。
 * 只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。走真 HTTP（登录解析、封号检查、代理统一闸、全局出错处理都在路上）。
 *
 * 盯（编号对应任务文件 72_后台尾货询单和冻结接口.md 的验证条目）：
 *   M   迁移：两遍不报错、跟 schema.prisma 零差异、上线体检不报、只多出两张表、只建表加约束；库这一层也挡乱填的状态
 *   V1  提交：数量小于起批量、大于可选数量、0、负数、小数、字符串被拒；下架的、别家公司的、不存在的商品被拒；
 *       成功后可选数量马上减少（客户列表、详情、员工那边都是），冻结到期时间是 24 小时后，询单里有一条系统提示
 *   V2  剩下不够起批量：起批量 500、可选 300 时，提交 200 被拒、300 成功
 *   V3  同一个客户同一件商品第二次被拒（「这件商品你已有进行中的询单」）；另一件可以
 *   V4  并发：10 个不同客户同时抢最后一批货，只有一个成功，可选数量不会变成负数（两种：够起批量的、不够起批量一次买走的）
 *   V5  冻结解除：到期时间改到过去，不用等扫描，可选数量就恢复、显示已超时；扫描后状态 expired、只写一条系统提示；连扫三次不重复写；
 *       第 70 轮「已有 X 件被冻结」用真询单补测
 *   V6  延长：第一次成功（+24 小时）、第二次「只能延长一次」；已到期的不能延长。取消：不写原因被拒，取消后冻结马上解除
 *   V7  接单：A 接、B 再接，接单人变成 B；客户看到的系统提示里没有员工名字
 *   V8  消息：互发文字、图片成功；客户读不到员工名字；别的客户读不到这张询单；已取消的只能看不能发；未读条数和已读标记对；菜单数字对
 *   V9  鉴权反面：没登录、代理调客户入口和客服入口都被拒；客户调客服入口被拒；被封号的被拒；员工、admin 塞别家公司的询单编号无效
 *   V10 原来的客服对话表里没有多出任何一条
 *   V11 每个改数据的操作在审计表里各一条、内容对；被拒的不写
 *   V12 第 74 轮补的（总控批准）：客服的询单带商品现在的标价 / 单位 / 起批量 / 可选数量 / 状态，没有尾货权限的员工也有；
 *       /staff/clearance-inquiries/product 凭询单编号只读商品后台详情（含内部备注），发布人 / 审核人只给 admin；
 *       别家公司的询单、不是这张询单的商品一律「找不到」；客户那边的询单字段一个不多（逐个断言）
 *
 * 用法：npm run test:clearance-inquiries-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
process.env.APP_PUSH_SHIPMENT_STATUS = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";

type Row = Record<string, any>;

const CO = "zz_inq_co";
const OTHER_CO = "zz_inq_other";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");
const MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261215_clearance_inquiries/migration.sql");
const DRIFT = path.join(ROOT, "scripts/check-schema-drift.sql");
const NEW_TABLES = ["clearance_inquiries", "clearance_inquiry_messages"];
// 第 73 轮的三张账单表（外键指着询单表）先一起拆掉，这份迁移跑完再跑第 73 轮那份补回来（那份自己的测试在 test-clearance-bills-db.ts）
const MIGRATION_R73 = path.join(ROOT, "apps/api/prisma/migrations/20261216_clearance_bills/migration.sql");
const R73_TABLES = ["clearance_bill_items", "clearance_bills", "clearance_payment_accounts"];
const DAY = 24 * 60 * 60_000;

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

let seq = 0;
function fakeJpeg(size = 400): string {
  const out = Buffer.alloc(size, 0x41 + (seq++ % 26));
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]).copy(out, 0);
  out.writeUInt32BE(seq, size - 4);
  return out.toString("base64");
}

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

  const tmpName = `zz_tmp_clr_inq_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  const raw = new PrismaClient({ datasources: { db: { url: tmpUrl } } });
  const imagesDir = mkdtempSync(path.join(os.tmpdir(), "zz-clr-inq-images-"));

  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }

  try {
    const push = runPrisma(["db", "push", `--schema=${SCHEMA}`, "--skip-generate"], tmpUrl);
    assert.equal(push.code, 0, `临时库建结构失败：${push.out.slice(-400)}`);
    // 回到上线前的样子：拆掉这份迁移自己加的两张表
    await raw.$executeRawUnsafe(`DROP TABLE "clearance_bill_items", "clearance_bills", "clearance_payment_accounts", "clearance_inquiry_messages", "clearance_inquiries"`);
    const tablesBefore = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
    const migrationRuns: Array<{ code: number; out: string }> = [];
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION], tmpUrl));
    migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION_R73], tmpUrl));

    /* ---------- 账号 ---------- */
    const hashes = new Map<string, string>();
    const roles: Record<string, string> = {};
    const companies: Record<string, string> = {};
    const AGENT_ID = "zz_inq_agent";
    await raw.agent.create({ data: { id: AGENT_ID, companyId: CO, name: "测试代理", priceNormal: 100, priceInspection: 120, priceSensitive: 150 } });
    const mkUser = async (id: string, role: string, companyId = CO, agentId: string | null = null, name = `名字${id}`) => {
      hashes.set(id, `zz-hash-${id}-1`);
      roles[id] = role;
      companies[id] = companyId;
      await raw.user.create({ data: { id, companyId, role, name, phone: `0${id}`, status: "active", passwordHash: hashes.get(id)!, agentId } });
    };
    const ADMIN = "zz_inq_admin", STAFF_A = "zz_inq_staff_a", STAFF_B = "zz_inq_staff_b", AGENT = "zz_inq_agentuser";
    const C1 = "ZZINQC1", C2 = "ZZINQC2", C3 = "ZZINQC3", BANNED = "ZZINQBAN", ADMIN_X = "zz_inq_admin_x", STAFF_X = "zz_inq_staff_x", CX = "ZZINQCX";
    const STAFF_A_NAME = "พนักงานเอ test r72", STAFF_B_NAME = "พนักงานบี test r72", ADMIN_NAME = "แอดมิน test r72";
    await mkUser(ADMIN, "admin", CO, null, ADMIN_NAME);
    await mkUser(STAFF_A, "staff", CO, null, STAFF_A_NAME);
    await mkUser(STAFF_B, "staff", CO, null, STAFF_B_NAME);
    await mkUser(AGENT, "agent", CO, AGENT_ID);
    for (const c of [C1, C2, C3, BANNED]) await mkUser(c, "client");
    await mkUser(ADMIN_X, "admin", OTHER_CO);
    await mkUser(STAFF_X, "staff", OTHER_CO);
    await mkUser(CX, "client", OTHER_CO);
    const RACERS = Array.from({ length: 10 }, (_, i) => `ZZINQR${i}`);
    for (const r of RACERS) await mkUser(r, "client");
    const STAFF_IDENTITIES = [STAFF_A, STAFF_B, ADMIN, STAFF_A_NAME, STAFF_B_NAME, ADMIN_NAME];

    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";
    process.env.IMAGES_DIR = imagesDir;

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { createApp } = await import("../apps/api/src/server");
    const { registerClearanceRoutes } = await import("../apps/api/src/modules/clearance/routes");
    const { signAuthToken } = await import("../apps/api/src/modules/auth/token");
    const inq = await import("../apps/api/src/modules/clearance/inquiries");
    const db = prisma as any;

    const PORT = await freePort();
    const app = createApp();
    registerClearanceRoutes(app);
    await new Promise<void>((resolve) => app.listen(PORT, resolve));
    const API = `http://127.0.0.1:${PORT}`;

    const tokenOf = (id: string) => signAuthToken({ userId: id, companyId: companies[id], role: roles[id] as any, userName: id === STAFF_A ? STAFF_A_NAME : id === STAFF_B ? STAFF_B_NAME : id === ADMIN ? ADMIN_NAME : id, passwordHash: hashes.get(id) });
    async function http(method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<{ status: number; body: Row; text: string }> {
      const r = await fetch(`${API}${p}`, {
        method,
        headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${tokenOf(who)}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await r.text();
      return { status: r.status, body: JSON.parse(text) as Row, text };
    }
    const must = async (method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<any> => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, 200, `${method} ${p}（${who}）应该 200，实际 ${r.status}：${r.body?.message}`);
      assert.equal(r.body.code, "OK");
      return r.body.data;
    };
    const expectFail = async (method: "GET" | "POST", p: string, who: string | null, body: unknown, status: number, msg?: RegExp | string) => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, status, `${method} ${p}（${who ?? "没登录"}）应该 ${status}，实际 ${r.status}：${r.body?.message}`);
      if (msg !== undefined) {
        if (typeof msg === "string") assert.equal(r.body.message, msg);
        else assert.match(r.body.message, msg);
      }
      return r;
    };

    const P = {
      create: "/client/clearance-inquiries/create", cList: "/client/clearance-inquiries/list", cMsgs: "/client/clearance-inquiries/messages",
      cSend: "/client/clearance-inquiries/send", cRead: "/client/clearance-inquiries/read",
      sList: "/staff/clearance-inquiries/list", badge: "/staff/clearance-inquiries/badge", sMsgs: "/staff/clearance-inquiries/messages",
      sSend: "/staff/clearance-inquiries/send", sProduct: "/staff/clearance-inquiries/product", sRead: "/staff/clearance-inquiries/read", claim: "/staff/clearance-inquiries/claim",
      extend: "/staff/clearance-inquiries/extend", cancel: "/staff/clearance-inquiries/cancel",
      prodDetail: "/client/clearance-products/detail", prodList: "/client/clearance-products/list", staffUpdate: "/staff/clearance-products/update",
      staffDetail: "/staff/clearance-products/detail",
    };
    const audits = (where: Row = {}) => db.auditLog.findMany({ where: { resourceType: "ClearanceInquiry", ...where }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const auditCount = async () => db.auditLog.count({ where: { resourceType: "ClearanceInquiry" } });
    const inquiryCount = () => db.clearanceInquiry.count();
    const available = async (productId: string, who = C3) => (await must("GET", `${P.prodDetail}?id=${productId}`, who)).item.availableQty as number;

    /* ---------- 商品（直接放进库：上架中、admin 发的，带一张图） ---------- */
    const cat = await db.clearanceCategory.create({ data: { companyId: CO, name: "อื่นๆ test r72", sortOrder: 1 } });
    const catX = await db.clearanceCategory.create({ data: { companyId: OTHER_CO, name: "อื่นๆ", sortOrder: 1 } });
    const mkProduct = async (name: string, stock: number, minOrderQty: number, over: Row = {}) => {
      const p = await db.clearanceProduct.create({
        data: {
          companyId: CO, name: `test r72 ทดสอบ ${name}`, categoryId: cat.id, unitPriceSatang: 5000, unit: "piece", minOrderQty, stock,
          warehouse: "yiwu", status: "listed", createdBy: ADMIN, reviewedBy: STAFF_A, reviewedAt: new Date(), listedAt: new Date(), ...over,
        },
      });
      await db.clearanceProductImage.create({ data: { productId: p.id, imagePath: `/images/zz_r72_${p.id}.jpg`, sortOrder: 1 } });
      return p.id as string;
    };
    const pMain = await mkProduct("หลัก", 1000, 100);
    const pSecond = await mkProduct("สอง", 1000, 10);
    const pTail = await mkProduct("เศษ", 300, 500);
    const pRace = await mkProduct("แย่ง", 100, 10);
    const pRaceTail = await mkProduct("แย่งเศษ", 30, 50);
    const pOffline = await mkProduct("ลง", 100, 1, { status: "offline", offlineReason: "manual" });
    const pExp = await mkProduct("หมดเวลา", 500, 10);
    const pCancel = await mkProduct("ยกเลิก", 500, 10);
    const pX = (await db.clearanceProduct.create({
      data: { companyId: OTHER_CO, name: "test r72 other", categoryId: catX.id, unitPriceSatang: 100, unit: "box", minOrderQty: 1, stock: 50, warehouse: "guangzhou", status: "listed", createdBy: ADMIN_X, listedAt: new Date() },
    })).id as string;

    /* ==================== M 迁移 ==================== */
    console.log("\n【迁移】");
    await test("M 上线前的库上连跑两遍不报错；跟 schema.prisma 零差异；上线体检一行不报；只多出两张表；迁移里只建表 / 加约束", async () => {
      migrationRuns.forEach((r, i) => assert.equal(r.code, 0, `迁移第 ${i + 1} 遍失败：${r.out.slice(-400)}`));
      const diff = runPrisma(["migrate", "diff", "--from-url", tmpUrl, "--to-schema-datamodel", SCHEMA, "--script", "--exit-code"], tmpUrl);
      assert.equal(diff.code, 0, `还差这些：\n${diff.out.split("\n").filter((l) => l.trim() && !l.startsWith("--")).slice(0, 12).join("\n")}`);
      const drift = await raw.$queryRawUnsafe<Row[]>(readFileSync(DRIFT, "utf8"));
      assert.equal(drift.length, 0, `上线体检报了：${JSON.stringify(drift).slice(0, 300)}`);
      const tablesAfter = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
      assert.deepEqual(tablesAfter.filter((t) => !tablesBefore.includes(t)), [...NEW_TABLES, ...R73_TABLES].sort());
      assert.deepEqual(tablesBefore.filter((t) => !tablesAfter.includes(t)), []);
      const sql = readFileSync(MIGRATION, "utf8").replace(/--.*$/gm, "");
      assert.ok(!/\bDROP\s|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(sql), "迁移里有删东西的语句");
      assert.ok(!/\bUPDATE\s+"?\w+"?\s+SET\b|\bINSERT\s+INTO\b/i.test(sql), "迁移里改了 / 放了数据");
      const checks = (await raw.$queryRawUnsafe<Row[]>(`SELECT conname::text AS n FROM pg_constraint WHERE conname IN ('clearance_inquiries_values_check','clearance_inquiry_messages_values_check') ORDER BY 1`)).map((r) => r.n);
      assert.deepEqual(checks, ["clearance_inquiries_values_check", "clearance_inquiry_messages_values_check"]);
    });

    await test("M 库这一层也挡：乱填的状态、数量 0、乱填的消息类型 / 发送人角色写不进去", async () => {
      const ins = (status: string, qty: number) => raw.$executeRawUnsafe(
        `INSERT INTO clearance_inquiries (id, company_id, client_id, product_id, qty, status, frozen_until, updated_at) VALUES ('zz_bad', '${CO}', '${C1}', '${pMain}', ${qty}, '${status}', now(), now())`);
      await assert.rejects(ins("paid", 1));
      await assert.rejects(ins("open", 0));
      assert.equal(await inquiryCount(), 0);
      // 消息：先放一张合规的询单，再往里塞乱填的类型 / 角色；最后连询单一起拆掉（临时库）
      await raw.$executeRawUnsafe(`INSERT INTO clearance_inquiries (id, company_id, client_id, product_id, qty, status, frozen_until, updated_at) VALUES ('zz_ok', '${CO}', '${C1}', '${pMain}', 1, 'open', now(), now())`);
      const msg = (kind: string, role: string) => raw.$executeRawUnsafe(
        `INSERT INTO clearance_inquiry_messages (id, company_id, inquiry_id, sender_id, sender_role, kind) VALUES ('zz_m_${kind}_${role}', '${CO}', 'zz_ok', '${C1}', '${role}', '${kind}')`);
      await assert.rejects(msg("voice", "client"));
      await assert.rejects(msg("text", "agent"));
      await assert.rejects(raw.$executeRawUnsafe(`INSERT INTO clearance_inquiry_messages (id, company_id, inquiry_id, sender_id, sender_role, kind) VALUES ('zz_m_fk', '${CO}', 'nope', '${C1}', 'client', 'text')`), "外键没挡住不存在的询单");
      assert.equal(await raw.clearanceInquiryMessage.count(), 0);
      await raw.$executeRawUnsafe(`DELETE FROM clearance_inquiries WHERE id = 'zz_ok'`);
      assert.equal(await inquiryCount(), 0);
    });

    /* ==================== V1 提交 ==================== */
    console.log("\n【提交询单】");
    let iMain = "";
    await test("V1 数量小于起批量、大于可选数量、0、负数、小数、字符串、没带都 400；下架的、别家公司的、不存在的商品 404；表里一张都没多、审计一条没写", async () => {
      const cases: Array<[unknown, RegExp | string]> = [
        [99, "数量不能少于起批量 100"], [1001, "数量不能超过可选数量 1000"], [0, "数量必须是正整数"], [-5, "数量必须是正整数"],
        [100.5, "数量必须是正整数"], ["200", "数量必须是正整数"], [undefined, "数量必须是正整数"], [null, "数量必须是正整数"],
      ];
      for (const [qty, msg] of cases) await expectFail("POST", P.create, C1, { productId: pMain, qty }, 400, msg);
      await expectFail("POST", P.create, C1, { qty: 100 }, 400, "缺少商品编号");
      await expectFail("POST", P.create, C1, { productId: pOffline, qty: 5 }, 404, "找不到这件商品");
      await expectFail("POST", P.create, C1, { productId: pX, qty: 5 }, 404, "找不到这件商品");
      await expectFail("POST", P.create, C1, { productId: "nope_r72", qty: 5 }, 404);
      // 请求里带的公司、客户一概不认
      await expectFail("POST", P.create, CX, { productId: pMain, qty: 100, companyId: CO }, 404);
      assert.equal(await inquiryCount(), 0);
      assert.equal(await auditCount(), 0, "被拒的写了审计");
    });

    await test("V1 成功：状态待接单、冻结到期 = 现在 + 24 小时；客户列表 / 详情 / 员工那边的可选数量马上减少；询单里一条系统提示 submitted", async () => {
      const before = Date.now();
      const item = (await must("POST", P.create, C1, { productId: pMain, qty: 300, clientId: C2 })).item;
      const after = Date.now();
      iMain = item.id;
      assert.equal(item.status, "open");
      assert.equal(item.qty, 300);
      assert.equal(item.productId, pMain);
      assert.ok(item.frozenRemainingSec > DAY / 1000 - 10 && item.frozenRemainingSec <= DAY / 1000, `剩余秒数 ${item.frozenRemainingSec}`);
      const row = await db.clearanceInquiry.findUnique({ where: { id: iMain } });
      assert.equal(row.clientId, C1, "请求里带的 clientId 被认了");
      assert.equal(row.companyId, CO);
      assert.ok(row.frozenUntil.getTime() >= before + DAY && row.frozenUntil.getTime() <= after + DAY, "冻结到期不是 24 小时后");
      assert.equal(row.extended, false);
      assert.equal(await available(pMain), 700);
      const list = (await must("GET", P.prodList, C3)).items.find((x: Row) => x.id === pMain);
      assert.equal(list.availableQty, 700);
      const staff = (await must("GET", `${P.staffDetail}?id=${pMain}`, ADMIN)).item;
      assert.equal(staff.frozenQty, 300);
      assert.equal(staff.availableQty, 700);
      const msgs = await db.clearanceInquiryMessage.findMany({ where: { inquiryId: iMain } });
      assert.equal(msgs.length, 1);
      assert.equal(msgs[0].kind, "system");
      assert.equal(msgs[0].content, "submitted");
      assert.equal(msgs[0].senderRole, "client");
      assert.equal(msgs[0].senderName, null);
    });

    /* ==================== V2 剩下不够起批量 ==================== */
    await test("V2 起批量 500、可选 300：提交 200 被拒（只能一次买走全部 300），提交 300 成功；之后再提交「没有可选数量」", async () => {
      await expectFail("POST", P.create, C1, { productId: pTail, qty: 200 }, 400, "剩下的不够起批量，只能一次买走剩下的全部 300");
      await expectFail("POST", P.create, C1, { productId: pTail, qty: 500 }, 400, "剩下的不够起批量，只能一次买走剩下的全部 300");
      const item = (await must("POST", P.create, C1, { productId: pTail, qty: 300 })).item;
      assert.equal(item.qty, 300);
      assert.equal(await available(pTail), 0);
      await expectFail("POST", P.create, C2, { productId: pTail, qty: 300 }, 400, "这件商品已经没有可选数量了");
    });

    /* ==================== V3 同一件商品只能一张 ==================== */
    await test("V3 同一个客户同一件商品第二次被拒；同一个客户另一件商品可以；另一个客户同一件商品可以", async () => {
      await expectFail("POST", P.create, C1, { productId: pMain, qty: 100 }, 400, "这件商品你已有进行中的询单");
      const second = (await must("POST", P.create, C1, { productId: pSecond, qty: 10 })).item;
      assert.equal(second.status, "open");
      const other = (await must("POST", P.create, C2, { productId: pMain, qty: 100 })).item;
      assert.equal(other.status, "open");
      assert.equal(await available(pMain), 600);
    });

    /* ==================== V4 并发 ==================== */
    console.log("\n【并发】");
    await test("V4 库存 100、起批量 10：10 个客户同时各要 60，只有 1 个成功；可选数量 40、冻结之和不超过库存", async () => {
      const rs = await Promise.all(RACERS.map((r) => http("POST", P.create, r, { productId: pRace, qty: 60 })));
      const okN = rs.filter((r) => r.status === 200).length;
      assert.equal(okN, 1, `成功了 ${okN} 个：${rs.map((r) => r.status).join(",")}`);
      for (const r of rs.filter((x) => x.status !== 200)) assert.equal(r.status, 400, `并发里出了 ${r.status}：${r.body.message}`);
      assert.equal(await available(pRace), 40);
      const sum = await db.clearanceInquiry.aggregate({ where: { productId: pRace, status: { in: ["open", "following", "billed"] } }, _sum: { qty: true } });
      assert.equal(sum._sum.qty, 60);
    });

    await test("V4 最后一批（库存 30 < 起批量 50，只能一次买走全部）：10 个客户同时各要 30，只有 1 个成功；可选数量 0、不是负数", async () => {
      const rs = await Promise.all(RACERS.map((r) => http("POST", P.create, r, { productId: pRaceTail, qty: 30 })));
      assert.equal(rs.filter((r) => r.status === 200).length, 1, rs.map((r) => `${r.status}:${r.body.message}`).join(" | "));
      assert.equal(await available(pRaceTail), 0);
      const sum = await db.clearanceInquiry.aggregate({ where: { productId: pRaceTail, status: { in: ["open", "following", "billed"] } }, _sum: { qty: true } });
      assert.equal(sum._sum.qty, 30);
    });

    /* ==================== V5 冻结解除 ==================== */
    console.log("\n【冻结到期】");
    let iExp = "";
    await test("V5 第 70 轮「已有 X 件被冻结」真测：员工把库存改到冻结数以下被拒（400、库存不变）；改成正好等于冻结数可以，再改回来", async () => {
      iExp = (await must("POST", P.create, C1, { productId: pExp, qty: 200 })).item.id;
      await expectFail("POST", P.staffUpdate, ADMIN, { id: pExp, stock: 199 }, 400, "已有 200 件被冻结");
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: pExp } })).stock, 500);
      await must("POST", P.staffUpdate, ADMIN, { id: pExp, stock: 200 });
      assert.equal(await available(pExp), 0);
      await must("POST", P.staffUpdate, ADMIN, { id: pExp, stock: 500 });
      assert.equal(await available(pExp), 300);
    });

    await test("V5 把到期时间改到过去：不用等扫描，详情里可选数量马上恢复；客户 / 员工列表都显示已超时、剩余秒数为空；改库存不再受它限制；不能再发消息", async () => {
      await raw.$executeRawUnsafe(`UPDATE clearance_inquiries SET frozen_until = now() AT TIME ZONE 'UTC' - interval '1 minute' WHERE id = '${iExp}'`);
      assert.equal(await available(pExp), 500);
      const c = (await must("GET", P.cList, C1)).items.find((x: Row) => x.id === iExp);
      assert.equal(c.status, "expired");
      assert.equal(c.frozenRemainingSec, null);
      const s = (await must("GET", `${P.sList}?status=expired`, STAFF_A)).items.find((x: Row) => x.id === iExp);
      assert.equal(s.status, "expired");
      assert.ok(!(await must("GET", P.sList, STAFF_A)).items.some((x: Row) => x.id === iExp), "已超时的还在进行中列表里");
      assert.equal((await db.clearanceInquiry.findUnique({ where: { id: iExp } })).status, "open", "读的时候不该改库");
      await expectFail("POST", P.cSend, C1, { id: iExp, content: "test r72" }, 400, "这张询单已结束，只能查看消息，不能再发");
      await expectFail("POST", P.extend, STAFF_A, { id: iExp }, 400, "已到期的询单不能延长");
      await expectFail("POST", P.claim, STAFF_A, { id: iExp }, 400, "这张询单已结束");
    });

    await test("V5 扫描：状态改成 expired、记超时时间和原因、只写一条系统提示和一条审计；连扫三次不重复写", async () => {
      const n = await inq.runInquiryExpiryOnce();
      assert.ok(n >= 1, `扫描改了 ${n} 张`);
      const row = await db.clearanceInquiry.findUnique({ where: { id: iExp } });
      assert.equal(row.status, "expired");
      assert.ok(row.closedAt);
      assert.equal(row.closeReason, "冻结到期");
      for (let i = 0; i < 3; i++) assert.equal(await inq.runInquiryExpiryOnce(), 0, `第 ${i + 2} 次扫描又改了`);
      const sys = await db.clearanceInquiryMessage.findMany({ where: { inquiryId: iExp, kind: "system", content: "expired" } });
      assert.equal(sys.length, 1);
      assert.equal(sys[0].senderRole, "system");
      assert.equal(sys[0].senderId, "system");
      const a = await audits({ resourceId: iExp, action: "EXPIRE" });
      assert.equal(a.length, 1);
      assert.equal(a[0].actorId, C1);
      assert.equal(a[0].actorRole, "system");
      assert.equal(JSON.parse(a[0].beforeJson).status, "open");
      assert.equal(JSON.parse(a[0].afterJson).status, "expired");
      // 超时以后同一个客户可以对这件商品重新提交
      const again = (await must("POST", P.create, C1, { productId: pExp, qty: 10 })).item;
      assert.equal(again.status, "open");
    });

    await test("V5 提交询单时顺手把这件商品上已到期、还没扫到的询单改掉（不挡同一个客户重新提交），也只写一条提示", async () => {
      const id = (await must("POST", P.create, C2, { productId: pExp, qty: 20 })).item.id;
      await raw.$executeRawUnsafe(`UPDATE clearance_inquiries SET frozen_until = now() AT TIME ZONE 'UTC' - interval '1 minute' WHERE id = '${id}'`);
      const again = (await must("POST", P.create, C2, { productId: pExp, qty: 20 })).item;
      assert.notEqual(again.id, id);
      assert.equal((await db.clearanceInquiry.findUnique({ where: { id } })).status, "expired");
      assert.equal(await inq.runInquiryExpiryOnce(), 0);
      assert.equal(await db.clearanceInquiryMessage.count({ where: { inquiryId: id, content: "expired" } }), 1);
      assert.equal((await audits({ resourceId: id, action: "EXPIRE" })).length, 1);
    });

    /* ==================== V6 延长 / 取消 ==================== */
    console.log("\n【延长、取消】");
    await test("V6 延长：第一次成功（到期时间 +24 小时、记已延长、写一条提示）；第二次「只能延长一次」，到期时间不变", async () => {
      const before = (await db.clearanceInquiry.findUnique({ where: { id: iMain } })).frozenUntil.getTime();
      const item = (await must("POST", P.extend, STAFF_A, { id: iMain })).item;
      assert.equal(item.extended, true);
      const after = (await db.clearanceInquiry.findUnique({ where: { id: iMain } })).frozenUntil.getTime();
      assert.equal(after - before, DAY);
      await expectFail("POST", P.extend, STAFF_B, { id: iMain }, 400, "只能延长一次");
      assert.equal((await db.clearanceInquiry.findUnique({ where: { id: iMain } })).frozenUntil.getTime(), after);
      assert.equal(await db.clearanceInquiryMessage.count({ where: { inquiryId: iMain, content: "extended" } }), 1);
    });

    let iCancel = "";
    await test("V6 取消：不写原因 / 只写空格被拒；写了原因 → 已取消、冻结马上解除、写一条提示；再取消回「这张询单已结束」", async () => {
      iCancel = (await must("POST", P.create, C1, { productId: pCancel, qty: 100 })).item.id;
      assert.equal(await available(pCancel), 400);
      await expectFail("POST", P.cancel, STAFF_A, { id: iCancel }, 400, "请填写取消原因");
      await expectFail("POST", P.cancel, STAFF_A, { id: iCancel, reason: "   " }, 400, "请填写取消原因");
      await expectFail("POST", P.cancel, STAFF_A, { id: iCancel, reason: "ก".repeat(501) }, 400);
      assert.equal(await available(pCancel), 400);
      const item = (await must("POST", P.cancel, STAFF_A, { id: iCancel, reason: "ลูกค้าเปลี่ยนใจ test r72" })).item;
      assert.equal(item.status, "cancelled");
      assert.equal(item.closeReason, "ลูกค้าเปลี่ยนใจ test r72");
      assert.equal(await available(pCancel), 500);
      const row = await db.clearanceInquiry.findUnique({ where: { id: iCancel } });
      assert.equal(row.cancelledBy, STAFF_A);
      assert.ok(row.closedAt);
      await expectFail("POST", P.cancel, STAFF_B, { id: iCancel, reason: "again" }, 400, "这张询单已结束");
      await expectFail("POST", P.extend, STAFF_B, { id: iCancel }, 400, "这张询单已结束");
      assert.equal(await db.clearanceInquiryMessage.count({ where: { inquiryId: iCancel, content: "cancelled" } }), 1);
    });

    await test("V6 已出账单（billed，第 73 轮才会有，这里直接改库模拟）的不能直接取消；能延长", async () => {
      const id = (await must("POST", P.create, C3, { productId: pCancel, qty: 10 })).item.id;
      await raw.$executeRawUnsafe(`UPDATE clearance_inquiries SET status = 'billed' WHERE id = '${id}'`);
      await expectFail("POST", P.cancel, STAFF_A, { id, reason: "x" }, 400, "已出账单的询单要先作废账单，才能取消");
      assert.equal((await must("POST", P.extend, STAFF_A, { id })).item.status, "billed");
      assert.equal(await available(pCancel), 490, "billed 的照样算冻结");
    });

    /* ==================== V7 接单 ==================== */
    console.log("\n【接单】");
    await test("V7 A 接 → 跟进中、接单人 A；A 再点不改不写；B 再接 → 接单人 B；后台看得到名字，客户看到的系统提示里没有员工名字 / 账号", async () => {
      const a = (await must("POST", P.claim, STAFF_A, { id: iMain })).item;
      assert.equal(a.status, "following");
      assert.deepEqual(a.handler, { id: STAFF_A, name: STAFF_A_NAME, isMe: true });
      const nAudit = await auditCount();
      await must("POST", P.claim, STAFF_A, { id: iMain });
      assert.equal(await auditCount(), nAudit, "自己已经在跟的再点一次写了审计");
      const b = (await must("POST", P.claim, STAFF_B, { id: iMain })).item;
      assert.equal(b.status, "following");
      assert.deepEqual(b.handler, { id: STAFF_B, name: STAFF_B_NAME, isMe: true });
      const fromA = (await must("GET", P.sList, STAFF_A)).items.find((x: Row) => x.id === iMain);
      assert.deepEqual(fromA.handler, { id: STAFF_B, name: STAFF_B_NAME, isMe: false });
      const row = await db.clearanceInquiry.findUnique({ where: { id: iMain } });
      assert.equal(row.claimedBy, STAFF_B);
      const staffView = await must("GET", `${P.sMsgs}?id=${iMain}`, ADMIN);
      const claims = staffView.messages.filter((m: Row) => m.event === "claimed");
      assert.deepEqual(claims.map((m: Row) => m.senderLabel), [STAFF_A_NAME, STAFF_B_NAME]);
      const r = await http("GET", `${P.cMsgs}?id=${iMain}`, C1);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.data.messages.filter((m: Row) => m.event === "claimed").length, 2);
      for (const s of STAFF_IDENTITIES) assert.ok(!r.text.includes(s), `客户拿到了员工身份：${s}`);
      for (const m of r.body.data.messages) assert.ok(!("senderLabel" in m) && !("senderName" in m) && !("senderId" in m), "客户的消息里有发送人字段");
      assert.ok(!("handler" in r.body.data.inquiry) && !("closeReason" in r.body.data.inquiry), "客户的询单里有后台字段");
    });

    /* ==================== V8 消息 ==================== */
    console.log("\n【询单对话】");
    await test("V8 客户和客服互发文字、图片：都成功、图片落盘、地址是 /images/…；客户那边每条都没有员工名字；后台看得到是谁发的", async () => {
      const filesBefore = readdirSync(imagesDir).length;
      const m1 = (await must("POST", P.cSend, C1, { id: iMain, content: "สวัสดีครับ test r72 ลดได้ไหม" })).message;
      assert.equal(m1.kind, "text");
      assert.equal(m1.side, "client");
      assert.equal(m1.mine, true);
      const m2 = (await must("POST", P.cSend, C1, { id: iMain, image: { fileName: "a.jpg", mime: "image/jpeg", base64: fakeJpeg() } })).message;
      assert.match(m2.imageUrl, /^\/images\/clr_[A-Za-z0-9_]+_[0-9a-f]+\.jpg$/);
      const s1 = (await must("POST", P.sSend, STAFF_B, { id: iMain, content: "ลดได้ 5% test r72" })).message;
      assert.equal(s1.side, "cs");
      assert.equal(s1.mine, true);
      assert.equal(s1.senderLabel, STAFF_B_NAME);
      const s2 = (await must("POST", P.sSend, ADMIN, { id: iMain, image: { mime: "image/jpeg", base64: fakeJpeg() } })).message;
      assert.ok(s2.imageUrl);
      assert.equal(readdirSync(imagesDir).length, filesBefore + 2);
      const r = await http("GET", `${P.cMsgs}?id=${iMain}`, C1);
      const texts = r.body.data.messages.filter((m: Row) => m.kind === "text");
      assert.deepEqual(texts.map((m: Row) => m.side), ["client", "client", "cs", "cs"]);
      assert.deepEqual(texts.map((m: Row) => m.mine), [true, true, false, false]);
      for (const s of STAFF_IDENTITIES) assert.ok(!r.text.includes(s), `客户拿到了员工身份：${s}`);
      const staff = await must("GET", `${P.sMsgs}?id=${iMain}`, STAFF_A);
      const st = staff.messages.filter((m: Row) => m.kind === "text");
      assert.deepEqual(st.map((m: Row) => m.senderLabel), [C1, C1, STAFF_B_NAME, ADMIN_NAME]);
      // 最新的在后、分页：before 取更早的
      const times = staff.messages.map((m: Row) => m.createdAt);
      assert.deepEqual([...times].sort(), times);
      const older = await must("GET", `${P.sMsgs}?id=${iMain}&before=${encodeURIComponent(times[1])}`, STAFF_A);
      assert.ok(older.messages.every((m: Row) => m.createdAt < times[1]));
      await expectFail("GET", `${P.sMsgs}?id=${iMain}&since=abc`, STAFF_A, undefined, 400);
    });

    await test("V8 发消息反面：空消息、关联运单、假图片（文字冒充 JPG）、类型不对都 400，磁盘不多文件、表里不多一条", async () => {
      const filesBefore = readdirSync(imagesDir).length;
      const before = await db.clearanceInquiryMessage.count();
      await expectFail("POST", P.cSend, C1, { id: iMain }, 400, "不能发空消息");
      await expectFail("POST", P.cSend, C1, { id: iMain, content: "x", ref: { type: "shipment", id: "s1" } }, 400, "询单对话不能关联运单");
      await expectFail("POST", P.cSend, C1, { id: iMain, image: { mime: "image/jpeg", base64: Buffer.from("not an image at all").toString("base64") } }, 400);
      await expectFail("POST", P.cSend, C1, { id: iMain, image: { mime: "application/pdf", base64: fakeJpeg() } }, 400);
      await expectFail("POST", P.cSend, C1, { id: iMain, content: "ก".repeat(2001) }, 400);
      assert.equal(readdirSync(imagesDir).length, filesBefore);
      assert.equal(await db.clearanceInquiryMessage.count(), before);
    });

    await test("V8 别的客户读不到、发不了、标不了这张询单（404）；他自己的列表里也没有", async () => {
      await expectFail("GET", `${P.cMsgs}?id=${iMain}`, C2, undefined, 404, "找不到这张询单");
      await expectFail("POST", P.cSend, C2, { id: iMain, content: "test r72" }, 404);
      await expectFail("POST", P.cRead, C2, { id: iMain }, 404);
      assert.ok(!(await must("GET", P.cList, C2)).items.some((x: Row) => x.id === iMain));
    });

    await test("V8 已取消的询单：客户、客服都还能看消息，都不能再发", async () => {
      const c = await must("GET", `${P.cMsgs}?id=${iCancel}`, C1);
      assert.equal(c.inquiry.status, "cancelled");
      assert.ok(c.messages.some((m: Row) => m.event === "cancelled"));
      await must("GET", `${P.sMsgs}?id=${iCancel}`, STAFF_B);
      await expectFail("POST", P.cSend, C1, { id: iCancel, content: "test r72" }, 400, "这张询单已结束，只能查看消息，不能再发");
      await expectFail("POST", P.sSend, STAFF_A, { id: iCancel, content: "test r72" }, 400, "这张询单已结束，只能查看消息，不能再发");
    });

    await test("V8 未读：客户这边 = 客服的消息 + 员工操作的系统提示（自己提交那条不算）；标已读后 0；客服这边只算客户的普通消息；peerReadAt 跟着变", async () => {
      // iMain 到这里客户没读过：延长 1、A 接 1、B 接 1、客服文字 1、admin 图片 1 = 5
      const c = (await must("GET", P.cList, C1)).items.find((x: Row) => x.id === iMain);
      assert.equal(c.unreadCount, 5);
      const s = (await must("GET", P.sList, STAFF_A)).items.find((x: Row) => x.id === iMain);
      assert.equal(s.unreadCount, 2);
      await must("POST", P.cRead, C1, { id: iMain });
      assert.equal((await must("GET", P.cList, C1)).items.find((x: Row) => x.id === iMain).unreadCount, 0);
      assert.ok((await must("GET", `${P.sMsgs}?id=${iMain}`, STAFF_A)).peerReadAt, "客服看不到客户读到哪");
      // 标到更早的时间不会往回退
      const readAt = (await db.clearanceInquiry.findUnique({ where: { id: iMain } })).clientReadAt.getTime();
      await must("POST", P.cRead, C1, { id: iMain, upTo: new Date(readAt - 60_000).toISOString() });
      assert.equal((await db.clearanceInquiry.findUnique({ where: { id: iMain } })).clientReadAt.getTime(), readAt);
      await must("POST", P.sRead, STAFF_B, { id: iMain });
      assert.equal((await must("GET", P.sList, STAFF_A)).items.find((x: Row) => x.id === iMain).unreadCount, 0, "客服一侧共用一个已读");
      await must("POST", P.cSend, C1, { id: iMain, content: "ok test r72" });
      assert.equal((await must("GET", P.sList, STAFF_A)).items.find((x: Row) => x.id === iMain).unreadCount, 1);
      assert.equal((await must("GET", P.cList, C1)).items.find((x: Row) => x.id === iMain).unreadCount, 0, "自己发的算成了未读");
      await expectFail("POST", P.cRead, C1, { id: iMain, upTo: "abc" }, 400);
    });

    await test("V8 菜单数字 = 待接单的 + 有客户未读消息的进行中询单（同一张只算一次）；客户 / 别家公司调被拒", async () => {
      const b = await must("GET", P.badge, STAFF_A);
      const active = await db.clearanceInquiry.findMany({ where: { companyId: CO, status: { in: ["open", "following", "billed"] }, frozenUntil: { gt: new Date() } } });
      const open = active.filter((r: Row) => r.status === "open").length;
      assert.equal(b.pendingClaim, open);
      assert.equal(b.withUnread, 1, "只有 iMain 有客户没读的消息");
      assert.equal(b.count, open + 1, "iMain 是跟进中，不该跟待接单重复算");
      await must("POST", P.cSend, C2, { id: (await db.clearanceInquiry.findFirst({ where: { clientId: C2, productId: pMain } })).id, content: "test r72" });
      const b2 = await must("GET", P.badge, ADMIN);
      assert.equal(b2.withUnread, 2);
      assert.equal(b2.count, open + 1, "待接单那张又有未读，只算一次");
      assert.equal((await must("GET", P.badge, STAFF_X)).count, 0, "别家公司看到了");
      await expectFail("GET", P.badge, C1, undefined, 403);
    });

    await test("V8 客服列表排序：冻结剩不到 2 小时、还没出账单的在最前面（快到期的在前）；billed 的不算急；按状态筛对", async () => {
      const u1 = (await must("POST", P.create, C3, { productId: pSecond, qty: 10 })).item.id;
      const u2 = (await must("POST", P.create, C2, { productId: pSecond, qty: 10 })).item.id;
      const billed = (await db.clearanceInquiry.findFirst({ where: { clientId: C3, productId: pCancel } })).id;
      await raw.$executeRawUnsafe(`UPDATE clearance_inquiries SET frozen_until = now() AT TIME ZONE 'UTC' + interval '90 minutes' WHERE id = '${u1}'`);
      await raw.$executeRawUnsafe(`UPDATE clearance_inquiries SET frozen_until = now() AT TIME ZONE 'UTC' + interval '30 minutes' WHERE id IN ('${u2}', '${billed}')`);
      const items = (await must("GET", P.sList, STAFF_A)).items;
      assert.deepEqual(items.slice(0, 2).map((x: Row) => x.id), [u2, u1]);
      assert.notEqual(items[2].id, billed);
      assert.ok(items.some((x: Row) => x.id === billed));
      for (const x of items) assert.ok(["open", "following", "billed"].includes(x.status));
      assert.ok((await must("GET", `${P.sList}?status=open`, STAFF_A)).items.every((x: Row) => x.status === "open"));
      assert.deepEqual((await must("GET", `${P.sList}?status=cancelled`, STAFF_A)).items.map((x: Row) => x.id), [iCancel]);
      assert.ok((await must("GET", `${P.sList}?status=all&pageSize=100`, STAFF_A)).items.length >= items.length + 2);
      await expectFail("GET", `${P.sList}?status=paid`, STAFF_A, undefined, 400);
      // 客户列表：进行中的在前
      const mine = (await must("GET", P.cList, C1)).items;
      const firstClosed = mine.findIndex((x: Row) => !["open", "following", "billed"].includes(x.status));
      assert.ok(firstClosed > 0 && mine.slice(firstClosed).every((x: Row) => !["open", "following", "billed"].includes(x.status)), "已结束的排到了进行中的前面");
      assert.ok(mine.every((x: Row) => typeof x.productName === "string" && x.mainImageUrl?.startsWith("/images/")));
      for (const k of ["clientMark", "handler", "closeReason", "frozenUntil"]) assert.ok(!(k in mine[0]), `客户列表里有 ${k}`);
    });

    /* ==================== V9 鉴权反面 ==================== */
    console.log("\n【鉴权】");
    await test("V9 没登录 401；代理调客户入口和客服入口 403；客户调客服入口 403；员工 / admin 调客户入口 403；被封号的客户 401", async () => {
      const clientEps: Array<["GET" | "POST", string, unknown]> = [
        ["POST", P.create, { productId: pMain, qty: 100 }], ["GET", P.cList, undefined], ["GET", `${P.cMsgs}?id=${iMain}`, undefined],
        ["POST", P.cSend, { id: iMain, content: "x" }], ["POST", P.cRead, { id: iMain }],
      ];
      const staffEps: Array<["GET" | "POST", string, unknown]> = [
        ["GET", P.sList, undefined], ["GET", P.badge, undefined], ["GET", `${P.sMsgs}?id=${iMain}`, undefined], ["POST", P.sSend, { id: iMain, content: "x" }],
        ["POST", P.sRead, { id: iMain }], ["POST", P.claim, { id: iMain }], ["POST", P.extend, { id: iMain }], ["POST", P.cancel, { id: iMain, reason: "x" }],
      ];
      const before = await auditCount();
      for (const [m, p, b] of [...clientEps, ...staffEps]) {
        await expectFail(m, p, null, b, 401);
        await expectFail(m, p, AGENT, b, 403);
      }
      for (const [m, p, b] of staffEps) await expectFail(m, p, C1, b, 403);
      for (const [m, p, b] of clientEps) { await expectFail(m, p, STAFF_A, b, 403); await expectFail(m, p, ADMIN, b, 403); }
      await db.user.update({ where: { id: BANNED }, data: { status: "banned" } });
      await expectFail("POST", P.create, BANNED, { productId: pSecond, qty: 10 }, 401);
      await expectFail("GET", P.cList, BANNED, undefined, 401);
      assert.equal(await auditCount(), before);
      assert.equal((await db.clearanceInquiry.findUnique({ where: { id: iMain } })).claimedBy, STAFF_B, "被拒的请求改了数据");
    });

    await test("V9 别家公司的员工、admin、客户塞这家的询单编号一律「找不到」，什么都不改；这家的员工也碰不到别家的询单", async () => {
      const xi = (await must("POST", P.create, CX, { productId: pX, qty: 5 })).item.id;
      const before = await auditCount();
      for (const who of [STAFF_X, ADMIN_X]) {
        await expectFail("GET", `${P.sMsgs}?id=${iMain}`, who, undefined, 404, "找不到这张询单");
        await expectFail("POST", P.sSend, who, { id: iMain, content: "x" }, 404);
        await expectFail("POST", P.sRead, who, { id: iMain }, 404);
        await expectFail("POST", P.claim, who, { id: iMain }, 404);
        await expectFail("POST", P.extend, who, { id: iMain }, 404);
        await expectFail("POST", P.cancel, who, { id: iMain, reason: "x" }, 404);
        assert.ok(!(await must("GET", `${P.sList}?status=all`, who)).items.some((x: Row) => x.id === iMain));
      }
      await expectFail("GET", `${P.cMsgs}?id=${iMain}`, CX, undefined, 404);
      for (const who of [STAFF_A, ADMIN]) {
        await expectFail("POST", P.claim, who, { id: xi }, 404);
        await expectFail("GET", `${P.sMsgs}?id=${xi}`, who, undefined, 404);
      }
      assert.equal(await auditCount(), before);
      assert.equal((await db.clearanceInquiry.findUnique({ where: { id: xi } })).companyId, OTHER_CO);
      assert.equal((await db.auditLog.findFirst({ where: { resourceId: xi } })).companyId, OTHER_CO);
    });

    /* ==================== V10 不碰原来的客服对话 ==================== */
    await test("V10 原来的客服对话两张表一条都没多（尾货的消息只在 clearance_inquiry_messages）", async () => {
      assert.equal(await db.csConversation.count(), 0);
      assert.equal(await db.csMessage.count(), 0);
      assert.ok(await db.clearanceInquiryMessage.count() > 10);
    });

    /* ==================== V11 审计 ==================== */
    console.log("\n【审计】");
    await test("V11 主测询单的审计从头到尾一条不少、顺序对、谁做的对；内容对；标已读不写", async () => {
      const a = await audits({ resourceId: iMain });
      assert.deepEqual(a.map((r: Row) => r.action), ["CREATE", "EXTEND", "CLAIM", "CLAIM", "MESSAGE", "MESSAGE", "MESSAGE", "MESSAGE", "MESSAGE"]);
      assert.deepEqual(a.map((r: Row) => r.actorId), [C1, STAFF_A, STAFF_A, STAFF_B, C1, C1, STAFF_B, ADMIN, C1]);
      assert.ok(a.every((r: Row) => r.companyId === CO && r.resourceType === "ClearanceInquiry"));
      const create = JSON.parse(a[0].afterJson);
      assert.equal(create.qty, 300);
      assert.equal(create.status, "open");
      assert.equal(create.availableBefore, 1000);
      const claimB = a[3];
      assert.equal(JSON.parse(claimB.beforeJson).claimedBy, STAFF_A);
      assert.equal(JSON.parse(claimB.afterJson).claimedBy, STAFF_B);
      const ext = a[1];
      assert.equal(new Date(JSON.parse(ext.afterJson).frozenUntil).getTime() - new Date(JSON.parse(ext.beforeJson).frozenUntil).getTime(), DAY);
      assert.equal(JSON.parse(ext.afterJson).extended, true);
      assert.ok(JSON.parse(a[5].afterJson).imageUrl.startsWith("/images/"));
      const cancel = await audits({ resourceId: iCancel, action: "CANCEL" });
      assert.equal(cancel.length, 1);
      assert.equal(cancel[0].actorId, STAFF_A);
      assert.equal(JSON.parse(cancel[0].afterJson).closeReason, "ลูกค้าเปลี่ยนใจ test r72");
      assert.equal(cancel[0].remark, "取消询单：ลูกค้าเปลี่ยนใจ test r72");
    });

    /* ==================== V12 第 74 轮：客服的询单带商品信息、凭询单读商品详情 ==================== */
    console.log("\n【第 74 轮补的接口】");
    const NOTE = "หมายเหตุภายใน test r74 内部备注";
    await db.clearanceProduct.update({ where: { id: pMain }, data: { internalNote: NOTE, specText: "สเปก test r74" } });

    await test("V12a 员工（第 100 轮前没有尾货权限的那位）、admin 的询单（列表、消息里那张、接单返回的）都带标价 / 单位 / 起批量 / 可选数量 / 商品状态，值对", async () => {
      // 第 100 轮起所有员工都有尾货权限（按角色给，不再看勾选），STAFF_A 直接读商品详情也是 200；这里照旧验询单这条路带的商品信息
      assert.equal((await http("GET", `${P.staffDetail}?id=${pMain}`, STAFF_A)).status, 200);
      const avail = await available(pMain);
      const check = (x: Row) => {
        assert.equal(x.unitPriceSatang, 5000);
        assert.equal(x.unit, "piece");
        assert.equal(x.minOrderQty, 100);
        assert.equal(x.availableQty, avail, "可选数量要跟客户看到的一样（库存 − 全部冻结）");
        assert.equal(x.productStatus, "listed");
      };
      for (const who of [STAFF_A, ADMIN]) {
        const listed = (await must("GET", `${P.sList}?status=all&pageSize=100`, who)).items.find((x: Row) => x.id === iMain);
        assert.ok(listed, "列表里没有主测询单");
        check(listed);
        check((await must("GET", `${P.sMsgs}?id=${iMain}`, who)).inquiry);
      }
      // 下架以后状态跟着变（只读这一下，马上改回来）
      await db.clearanceProduct.update({ where: { id: pMain }, data: { status: "offline", offlineReason: "manual" } });
      assert.equal((await must("GET", `${P.sMsgs}?id=${iMain}`, STAFF_A)).inquiry.productStatus, "offline");
      await db.clearanceProduct.update({ where: { id: pMain }, data: { status: "listed", offlineReason: null } });
    });

    await test("V12b 凭询单编号读商品后台详情：没有尾货权限的员工拿得到全部图片、栏目、内部备注，拿不到发布人 / 审核人；admin 拿得到", async () => {
      const before = await auditCount();
      const staffItem = (await must("GET", `${P.sProduct}?id=${iMain}`, STAFF_A)).item;
      assert.equal(staffItem.id, pMain);
      assert.equal(staffItem.internalNote, NOTE);
      assert.equal(staffItem.specText, "สเปก test r74");
      assert.equal(staffItem.unitPriceSatang, 5000);
      assert.equal(staffItem.minOrderQty, 100);
      assert.equal(staffItem.availableQty, await available(pMain));
      assert.equal(staffItem.warehouse, "yiwu");
      assert.ok(Array.isArray(staffItem.images) && staffItem.images.length === 1 && staffItem.images[0].imageUrl.startsWith("/images/"));
      for (const k of ["createdBy", "createdByName", "reviewedBy", "reviewedByName"]) assert.ok(!(k in staffItem), `员工拿到了 ${k}`);
      assert.ok(!JSON.stringify(staffItem).includes(ADMIN_NAME), "员工拿到了发布人的名字");
      // 带上对的 productId 也一样
      assert.equal((await must("GET", `${P.sProduct}?id=${iMain}&productId=${pMain}`, STAFF_B)).item.internalNote, NOTE);
      const adminItem = (await must("GET", `${P.sProduct}?id=${iMain}`, ADMIN)).item;
      assert.equal(adminItem.createdBy, ADMIN);
      assert.equal(adminItem.createdByName, ADMIN_NAME);
      assert.equal(adminItem.reviewedBy, STAFF_A);
      assert.equal(adminItem.reviewedByName, STAFF_A_NAME);
      // 跟要尾货权限的那个详情接口内容一样（除了只给 admin 的四项，admin 两边都有）
      const viaProducts = (await must("GET", `${P.staffDetail}?id=${pMain}`, ADMIN)).item;
      assert.deepEqual({ ...adminItem, viewCount: 0 }, { ...viaProducts, viewCount: 0 });
      assert.equal(await auditCount(), before, "只读的入口写了审计");
    });

    await test("V12c 别家公司的询单、不是这张询单的商品、乱填的编号一律「找不到」；没登录 401；客户、代理 403", async () => {
      const xi = (await db.clearanceInquiry.findFirst({ where: { companyId: OTHER_CO }, select: { id: true } })).id;
      for (const who of [STAFF_A, ADMIN]) {
        await expectFail("GET", `${P.sProduct}?id=${xi}`, who, undefined, 404, "找不到这张询单");
        await expectFail("GET", `${P.sProduct}?id=${iMain}&productId=${pSecond}`, who, undefined, 404, "找不到这件商品");
        await expectFail("GET", `${P.sProduct}?id=${iMain}&productId=${pX}`, who, undefined, 404, "找不到这件商品");
        await expectFail("GET", `${P.sProduct}?id=${pMain}`, who, undefined, 404, "找不到这张询单");
        await expectFail("GET", P.sProduct, who, undefined, 404);
      }
      for (const who of [STAFF_X, ADMIN_X]) {
        await expectFail("GET", `${P.sProduct}?id=${iMain}`, who, undefined, 404, "找不到这张询单");
        const r = await http("GET", `${P.sProduct}?id=${iMain}`, who);
        assert.ok(!r.text.includes(NOTE), "别家公司读到了内部备注");
      }
      await expectFail("GET", `${P.sProduct}?id=${iMain}`, null, undefined, 401);
      await expectFail("GET", `${P.sProduct}?id=${iMain}`, C1, undefined, 403);
      await expectFail("GET", `${P.sProduct}?id=${iMain}`, AGENT, undefined, 403);
    });

    await test("V12d 客户那边的询单字段一个不多：列表、消息里那张、提交返回的逐个断言；消息接口最外层也不多", async () => {
      const CLIENT_KEYS = ["createdAt", "frozenRemainingSec", "id", "lastMessageAt", "mainImageUrl", "productId", "productName", "qty", "status", "unit", "unreadCount"];
      const listed = (await must("GET", P.cList, C1)).items;
      assert.ok(listed.length > 0);
      for (const x of listed) assert.deepEqual(Object.keys(x).sort(), CLIENT_KEYS);
      const m = await must("GET", `${P.cMsgs}?id=${iMain}`, C1);
      assert.deepEqual(Object.keys(m).sort(), ["hasMore", "inquiry", "messages", "peerReadAt", "serverTime"]);
      assert.deepEqual(Object.keys(m.inquiry).sort(), CLIENT_KEYS);
      const C74 = "ZZINQC74";
      await mkUser(C74, "client");
      const created = (await must("POST", P.create, C74, { productId: pSecond, qty: 10 })).item;
      assert.deepEqual(Object.keys(created).sort(), CLIENT_KEYS);
      for (const x of [...listed, m.inquiry, created]) {
        for (const k of ["unitPriceSatang", "minOrderQty", "availableQty", "productStatus", "internalNote"]) assert.ok(!(k in x), `客户的询单里有 ${k}`);
      }
      assert.ok(!JSON.stringify(m).includes(NOTE), "客户读到了内部备注");
      await must("POST", P.cancel, STAFF_A, { id: created.id, reason: "test r74 ทดสอบ 清理" });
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
