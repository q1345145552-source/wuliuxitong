/**
 * Double H App 尾货清仓第 77 轮（2026-12-15）尾货推送 —— 真 PostgreSQL + 真迁移文件。不连库的那一半在 test-clearance-push.ts。
 *
 * 临时建一个空库（db push 刷结构 → 拆掉这次加的三张表 = 上线前的样子 → 这份迁移连跑两遍），跑完整库删掉。
 * 只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。两家推送通道用假配置 + 替身（setPushGatewaysForTest），不连真的推送服务；
 * 时间：上新、提醒的扫描直接给一个假的「现在」；60 秒窗口用 setInquiryReplyPushClockForTest 拨钟。
 *
 * 盯（编号对应 77_尾货推送和隐私政策.md 的验证条目）：
 *   M   迁移：两遍不报错、跟 schema.prisma 零差异、上线体检不报、只多出三张表、只建表建索引
 *   V1  上新合并：10 分钟内上架 3 件，1 小时到时只发 1 条「上新 3 件尾货」点开进尾货栏目；只上架 1 件发「上新：品名」点开进详情；按手机语言发泰 / 英
 *   V2  时间（假时钟）：晚上 21:00 上架的到第二天 9:00 才发；8:59 不发、9:00 发
 *   V3  开关：上新开关关着的收不到、打开后收到；卖完下架后因作废自动重新上架的不推
 *   V4  不重复不漏：连扫三次只推一次；两个扫描同时跑只推一次；收件人多到一次发不完时下一次接着发，每人正好一条
 *   V5  询单和账单提醒：客服发消息（60 秒窗口）、出账单、冻结剩 2 小时（只一次）、账单剩 2 小时、超时、取消、作废各推一条，跳转地址对；
 *       客服回复开关关掉后都收不到；客户自己发消息不推；推送里没有消息原文、作废 / 取消原因
 *   V6  推送里的页面地址都过 safePushPath（/m/clearance 下面的四种页面）
 *   V7  第 102 轮给卖家的推送（真 pushToClients）：只到卖家本人、按手机语言、点开 /m、关了客服回复开关收不到
 *
 * 用法：npm run test:clearance-push-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
process.env.APP_PUSH_SHIPMENT_STATUS = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";
import { makeFakeApnsKey, makeFakeServiceAccount } from "./push-test-fakes";

type Row = Record<string, any>;

const CO = "zz_clrpush_co";
const OTHER_CO = "zz_clrpush_other";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");
const MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261217_clearance_notify/migration.sql");
const DRIFT = path.join(ROOT, "scripts/check-schema-drift.sql");
const NEW_TABLES = ["clearance_new_arrival_batches", "clearance_new_arrivals", "clearance_push_marks"];
/** 推送里一个都不许出现的：消息原文、取消 / 作废原因 */
const SECRETS = /原文机密|取消原因机密|作废原因机密/;

let failures = 0;
let passes = 0;
const say = (line: string) => process.stdout.write(`${line}\n`);
async function test(label: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); passes++; say(`  ✅ ${label}`); }
  catch (e) { failures++; say(`  ❌ ${label}\n     ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 12).join("\n     ")}`); }
}

function runPrisma(args: string[], dbUrl: string): { code: number; out: string } {
  try {
    const out = execFileSync("npx", ["prisma", ...args], { cwd: ROOT, env: { ...process.env, DATABASE_URL: dbUrl }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (e: any) {
    return { code: typeof e.status === "number" ? e.status : 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

/** 泰国时间某一刻 → UTC 的 Date（泰国 = UTC+7） */
const thai = (day: string, hhmm: string) => new Date(new Date(`${day}T${hhmm}:00.000Z`).getTime() - 7 * 3600_000);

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

  const tmpName = `zz_tmp_clr_push_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  const raw = new PrismaClient({ datasources: { db: { url: tmpUrl } } });
  const imagesDir = mkdtempSync(path.join(os.tmpdir(), "zz-clr-push-images-"));

  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);

  try {
    const pushed = runPrisma(["db", "push", `--schema=${SCHEMA}`, "--skip-generate"], tmpUrl);
    assert.equal(pushed.code, 0, `临时库建结构失败：${pushed.out.slice(-400)}`);
    // 回到上线前的样子：拆掉这份迁移自己加的三张表
    await raw.$executeRawUnsafe(`DROP TABLE ${NEW_TABLES.map((t) => `"${t}"`).join(", ")}`);
    const tablesBefore = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
    const migrationRuns: Array<{ code: number; out: string }> = [];
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION], tmpUrl));

    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";
    process.env.IMAGES_DIR = imagesDir;
    for (const n of Object.keys(process.env)) if (n.startsWith("APP_PUSH_") && n !== "APP_PUSH_SHIPMENT_STATUS") delete process.env[n];
    Object.assign(process.env, {
      APP_PUSH_FCM_SERVICE_ACCOUNT_B64: makeFakeServiceAccount().b64,
      APP_PUSH_APNS_TEAM_ID: "QGT4FY4CN3", APP_PUSH_APNS_KEY_ID: "ABC123DEFG", APP_PUSH_APNS_PRIVATE_KEY_B64: makeFakeApnsKey().b64,
      APP_PUSH_APNS_BUNDLE_ID: "com.doubleh.logistics", APP_PUSH_APNS_ENVIRONMENT: "production",
    });

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { passwordFingerprint } = await import("../apps/api/src/modules/auth/token");
    const svc = await import("../apps/api/src/modules/push-devices/service");
    const send = await import("../apps/api/src/modules/push-devices/send");
    const { safePushPath } = await import("../apps/api/src/modules/push-devices/message");
    const products = await import("../apps/api/src/modules/clearance/products");
    const inquiries = await import("../apps/api/src/modules/clearance/inquiries");
    const bills = await import("../apps/api/src/modules/clearance/bills");
    const expiry = await import("../apps/api/src/modules/clearance/inquiry-expiry");
    const cpush = await import("../apps/api/src/modules/clearance/push");
    const db = prisma as any;

    /* ---------- 替身：记下发给两家的每一条 ---------- */
    type Call = { platform: "android" | "ios"; token: string; raw: string; title: string; body: string; category: string; path: string | undefined };
    const calls: Call[] = [];
    send.setPushGatewaysForTest({
      android: async (_cfg: unknown, body: string) => {
        const m = JSON.parse(body).message;
        calls.push({ platform: "android", token: m.token, raw: body, title: m.notification?.title ?? "", body: m.notification?.body ?? "", category: m.data?.category, path: m.data?.path });
        return { ok: true };
      },
      ios: async (_cfg: unknown, token: string, payload: string) => {
        const p = JSON.parse(payload);
        calls.push({ platform: "ios", token, raw: payload, title: p.aps?.alert?.title ?? "", body: p.aps?.alert?.body ?? "", category: p.category, path: p.path });
        return { ok: true };
      },
    });
    async function settle(): Promise<void> {
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 40));
        await send.waitForPushSendsForTest();
      }
    }
    /** 取走替身记下的推送；每一条的页面地址都必须过 safePushPath，别家公司的客户一条都不许收到 */
    const take = async (): Promise<Call[]> => {
      await settle();
      const got = calls.splice(0, calls.length);
      for (const c of got) {
        assert.equal(safePushPath(c.path), c.path, `页面地址不合格：${c.path}`);
        // 第 102 轮给卖家的推送点开进 App 首页 /m（App 里没有卖家页面）
        assert.ok(/^\/m\/clearance(\/(products|inquiries|bills)\/[A-Za-z0-9_-]+)?$/.test(c.path ?? "") || (c.path === "/m" && c.category === "chatReply"), `不是尾货的四种页面：${c.path}`);
        assert.notEqual(c.token, tokenOf(CX, "android"), "别家公司的客户收到了");
        assert.doesNotMatch(c.raw, SECRETS);
      }
      return got;
    };

    /* ---------- 账号和手机 ---------- */
    const hashes = new Map<string, string>();
    const mkUser = async (id: string, role: string, companyId = CO) => {
      hashes.set(id, `zz-hash-${id}`);
      await raw.user.create({ data: { id, companyId, role, name: `test r77 ${id}`, phone: `0${id}`, status: "active", passwordHash: hashes.get(id)! } });
    };
    const ADMIN = "zz_clrpush_admin", STAFF = "zz_clrpush_staff", C1 = "ZZCPC1", C2 = "ZZCPC2", C3 = "ZZCPC3", CX = "ZZCPCX";
    await mkUser(ADMIN, "admin");
    await mkUser(STAFF, "staff");
    for (const c of [C1, C2, C3]) await mkUser(c, "client");
    await mkUser(CX, "client", OTHER_CO);
    const tokenOf = (who: string, platform: "android" | "ios") => platform === "ios" ? Buffer.from(`ios-${who}`).toString("hex").padEnd(64, "0").slice(0, 64) : `fcm-${who}-${"x".repeat(40)}`;
    const device = async (who: string, platform: "android" | "ios", locale: "th" | "en", companyId = CO) =>
      svc.registerPushDevice({ companyId, clientId: who }, { platform, token: tokenOf(who, platform), locale, appVersion: "1.1" });
    await device(C1, "android", "th");
    await device(C2, "ios", "en");
    await device(C3, "android", "th");
    await device(CX, "android", "th", OTHER_CO);
    const prefs = (who: string, patch: Record<string, boolean>, companyId = CO) => svc.updatePushPreferences({ companyId, clientId: who }, patch);
    // C1、C3 打开上新；C2 默认关；别家公司的 CX 打开上新（不该收到本公司的）
    await prefs(C1, { newArrivals: true });
    await prefs(C3, { newArrivals: true });
    await prefs(CX, { newArrivals: true }, OTHER_CO);
    const who = (c: Call) => c.token === tokenOf(C1, "android") ? C1 : c.token === tokenOf(C2, "ios") ? C2 : c.token === tokenOf(C3, "android") ? C3 : c.token === tokenOf(CX, "android") ? CX : c.token;

    /* ---------- 商品：待审核（员工发的），管理员审核通过 = 上架 ---------- */
    const cat = await db.clearanceCategory.create({ data: { companyId: CO, name: "อื่นๆ test r77", sortOrder: 1 } });
    const adminActor = { companyId: CO, userId: ADMIN, role: "admin", staffName: "แอดมิน" };
    const staffActor = { companyId: CO, userId: STAFF, role: "staff", staffName: "พนักงาน" };
    const clientActor = (id: string) => ({ companyId: CO, userId: id, role: "client", staffName: "" });
    let seq = 0;
    const mkPending = async (name: string, stock = 100, minOrderQty = 1) => {
      const p = await db.clearanceProduct.create({
        data: {
          companyId: CO, name: `test r77 ${name}`, categoryId: cat.id, unitPriceSatang: 1000, unit: "piece", minOrderQty, stock,
          warehouse: "yiwu", status: "pending", createdBy: STAFF,
        },
      });
      await db.clearanceProductImage.create({ data: { productId: p.id, imagePath: `/images/zz_r77_${++seq}.jpg`, sortOrder: 1 } });
      return p.id as string;
    };
    const approve = (id: string) => products.approveProduct(adminActor, id);
    /** 审核通过后把这一笔待推送的上架时间挪到测试要的时刻（只改这次自己建的表里的测试行） */
    const listedAt = async (productId: string, at: Date) => {
      const n = await db.clearanceNewArrival.updateMany({ where: { productId, batchId: null }, data: { listedAt: at } });
      assert.equal(n.count, 1, "审核通过应该正好记一笔待推送的上新");
    };
    const scan = (now: Date) => cpush.runClearancePushOnce(now);
    await db.clearancePaymentAccount.create({ data: { companyId: CO, bankName: "test r77 bank", accountName: "test r77", accountNo: "123-4", updatedBy: ADMIN } });

    /* ==================== M 迁移 ==================== */
    console.log("\n【迁移】");
    await test("M 上线前的库上连跑两遍不报错；跟 schema.prisma 零差异；上线体检一行不报；只多出三张表；迁移里只建表建索引", async () => {
      migrationRuns.forEach((r, i) => assert.equal(r.code, 0, `迁移第 ${i + 1} 遍失败：${r.out.slice(-400)}`));
      const diff = runPrisma(["migrate", "diff", "--from-url", tmpUrl, "--to-schema-datamodel", SCHEMA, "--script", "--exit-code"], tmpUrl);
      assert.equal(diff.code, 0, `还差这些：\n${diff.out.split("\n").filter((l) => l.trim() && !l.startsWith("--")).slice(0, 12).join("\n")}`);
      const drift = await raw.$queryRawUnsafe<Row[]>(readFileSync(DRIFT, "utf8"));
      assert.equal(drift.length, 0, `上线体检报了：${JSON.stringify(drift).slice(0, 300)}`);
      const tablesAfter = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
      assert.deepEqual(tablesAfter.filter((t) => !tablesBefore.includes(t)), NEW_TABLES);
      assert.deepEqual(tablesBefore.filter((t) => !tablesAfter.includes(t)), []);
      const sql = readFileSync(MIGRATION, "utf8").replace(/--.*$/gm, "");
      assert.ok(!/\bDROP\s|\bTRUNCATE\b|\bDELETE\s+FROM\b|\bALTER\s+TABLE\b/i.test(sql), "迁移里有删 / 改东西的语句");
      assert.ok(!/\bUPDATE\s+"?\w+"?\s+SET\b|\bINSERT\s+INTO\b|\bREFERENCES\b/i.test(sql), "迁移里改了 / 放了数据，或者加了外键");
    });

    /* ==================== V1 上新合并 ==================== */
    console.log("\n【上新】");
    const D1 = "2031-03-10";
    await test("V1 10 分钟内上架 3 件：59 分时不发；1 小时到时只发 1 条「上新 3 件尾货」，点开进尾货栏目；关着上新的、别家公司的收不到", async () => {
      const ids = [await mkPending("เอ"), await mkPending("บี"), await mkPending("ซี")];
      for (const id of ids) await approve(id);
      await listedAt(ids[0], thai(D1, "10:00"));
      await listedAt(ids[1], thai(D1, "10:04"));
      await listedAt(ids[2], thai(D1, "10:09"));
      let r = await scan(thai(D1, "10:59"));
      assert.equal(r.batches, 0);
      assert.equal((await take()).length, 0, "不到 1 小时不发");
      r = await scan(thai(D1, "11:00"));
      assert.equal(r.batches, 1);
      const got = await take();
      assert.deepEqual(got.map(who).sort(), [C1, C3], "只发给本公司打开了上新的");
      for (const c of got) {
        assert.equal(c.category, "newArrivals");
        assert.equal(c.body, "สินค้าโละสต็อกมาใหม่ 3 รายการ");
        assert.equal(c.title, "Double H · สินค้าโละสต็อก");
        assert.equal(c.path, "/m/clearance");
      }
      // 每件只记一笔、都归进了同一批
      const rows = await db.clearanceNewArrival.findMany({ where: { productId: { in: ids } } });
      assert.equal(rows.length, 3);
      assert.equal(new Set(rows.map((x: Row) => x.batchId)).size, 1);
      assert.ok(rows[0].batchId);
    });

    await test("V4 连扫三次只推一次；两个扫描同时跑也只推一次", async () => {
      for (const m of ["11:01", "11:02", "11:03"]) await scan(thai(D1, m));
      assert.equal((await take()).length, 0);
      const id = await mkPending("ดี");
      await approve(id);
      await listedAt(id, thai(D1, "12:00"));
      const both = await Promise.all([scan(thai(D1, "13:00")), scan(thai(D1, "13:00")), scan(thai(D1, "13:00"))]);
      assert.equal(both.reduce((n, x) => n + x.batches, 0), 1, "只归成一批");
      const got = await take();
      assert.deepEqual(got.map(who).sort(), [C1, C3], "每人正好一条");
    });

    await test("V1 只上架 1 件：发「上新：品名」，点开进这件商品的详情；英文手机收英文", async () => {
      await prefs(C2, { newArrivals: true });
      const id = await mkPending("ผ้าห่ม");
      await approve(id);
      await listedAt(id, thai(D1, "14:00"));
      await scan(thai(D1, "15:00"));
      const got = await take();
      assert.deepEqual(got.map(who).sort(), [C1, C2, C3]);
      const th = got.find((c) => who(c) === C1)!;
      assert.equal(th.body, "สินค้าใหม่: test r77 ผ้าห่ม");
      assert.equal(th.path, `/m/clearance/products/${id}`);
      const en = got.find((c) => who(c) === C2)!;
      assert.equal(en.platform, "ios");
      assert.equal(en.title, "Double H · Clearance");
      assert.equal(en.body, "New arrival: test r77 ผ้าห่ม");
      assert.equal(en.path, `/m/clearance/products/${id}`);
      await prefs(C2, { newArrivals: false });
    });

    /* ==================== V2 时间 ==================== */
    await test("V2 晚上 21:00 上架：22:00、第二天 8:59 都不发，9:00 才发（只一条）", async () => {
      const id = await mkPending("กลางคืน");
      await approve(id);
      await listedAt(id, thai(D1, "21:00"));
      for (const [day, hm] of [[D1, "22:00"], [D1, "23:59"], ["2031-03-11", "00:30"], ["2031-03-11", "08:59"]] as const) {
        const r = await scan(thai(day, hm));
        assert.equal(r.batches + r.newArrivals, 0, `${day} ${hm} 不该发`);
      }
      assert.equal((await take()).length, 0);
      await scan(thai("2031-03-11", "09:00"));
      const got = await take();
      assert.deepEqual(got.map(who).sort(), [C1, C3]);
      assert.equal(got[0].body, "สินค้าใหม่: test r77 กลางคืน");
      await scan(thai("2031-03-11", "09:01"));
      assert.equal((await take()).length, 0);
    });

    await test("V2 晚上 19:30 上架：20:30 到点时已过 20:00，留到第二天 9:00；夜里又上架的一起合成一条", async () => {
      const a = await mkPending("ค่ำหนึ่ง");
      const b = await mkPending("ค่ำสอง");
      await approve(a); await listedAt(a, thai("2031-03-11", "19:30"));
      await approve(b); await listedAt(b, thai("2031-03-11", "23:10"));
      await scan(thai("2031-03-11", "20:30"));
      await scan(thai("2031-03-12", "08:59"));
      assert.equal((await take()).length, 0);
      await scan(thai("2031-03-12", "09:00"));
      const got = await take();
      assert.deepEqual(got.map(who).sort(), [C1, C3]);
      assert.equal(got[0].body, "สินค้าโละสต็อกมาใหม่ 2 รายการ");
    });

    /* ==================== V3 开关、作废重新上架 ==================== */
    await test("V3 开关：C1 关掉上新后收不到，C2 打开后收到；这一批里已经下架的不算件数", async () => {
      await prefs(C1, { newArrivals: false });
      await prefs(C2, { newArrivals: true });
      const a = await mkPending("สวิตช์");
      const b = await mkPending("ลงแล้ว");
      await approve(a); await listedAt(a, thai("2031-03-12", "10:00"));
      await approve(b); await listedAt(b, thai("2031-03-12", "10:05"));
      await products.offlineProduct(adminActor, new Set(["clearance_publish", "clearance_review"]) as any, b);
      await scan(thai("2031-03-12", "11:00"));
      const got = await take();
      assert.deepEqual(got.map(who).sort(), [C2, C3]);
      assert.ok(got.every((c) => c.path === `/m/clearance/products/${a}`), "下架的那件不算，只剩 1 件 → 进详情");
      await prefs(C1, { newArrivals: true });
      await prefs(C2, { newArrivals: false });
    });

    let soldProduct = "";
    await test("V3 卖完下架后因账单作废自动重新上架的：不记上新、不推（账单的确认、作废照常）", async () => {
      soldProduct = await mkPending("ขายหมด", 20, 20);
      await approve(soldProduct);
      await db.clearanceNewArrival.updateMany({ where: { productId: soldProduct }, data: { batchId: "zz_done_by_test" } });
      const inq = await inquiries.createInquiry(clientActor(C3), { productId: soldProduct, qty: 20 });
      const bill = await bills.createBill(staffActor, { clientId: C3, items: [{ inquiryId: inq.id, qty: null, unitPriceSatang: null }] });
      await bills.confirmBill(clientActor(C3), bill.id);
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: soldProduct } })).offlineReason, "sold_out");
      await bills.voidBill(staffActor, bill.id, "作废原因机密 r77");
      const p = await db.clearanceProduct.findUnique({ where: { id: soldProduct } });
      assert.equal(p.status, "listed", "作废后重新上架了");
      assert.equal(await db.clearanceNewArrival.count({ where: { productId: soldProduct } }), 1, "重新上架不另记上新");
      calls.splice(0, calls.length);
      await scan(thai("2031-03-12", "15:00"));
      const got = await take();
      assert.ok(got.every((c) => c.category !== "newArrivals"), "没有上新推送");
    });

    /* ==================== V4 收件人多：分几分钟发完，不重不漏 ==================== */
    await test("V4 打开上新的客户超过一次能发的人数：第一次发 150 位，停下再扫接着发剩下的，每人正好一条", async () => {
      const many = Array.from({ length: 170 }, (_, i) => `ZZCPM${String(i).padStart(3, "0")}`);
      await raw.user.createMany({ data: many.map((id) => ({ id, companyId: CO, role: "client", name: `test r77 ${id}`, phone: `0${id}`, status: "active", passwordHash: `zz-hash-${id}` })) });
      await raw.pushDevice.createMany({ data: many.map((id) => ({ companyId: CO, clientId: id, platform: "android", token: `fcm-${id}-${"y".repeat(40)}`, locale: "th", passwordFp: passwordFingerprint(`zz-hash-${id}`) })) });
      await raw.pushPreference.createMany({ data: many.map((id) => ({ id: `pp_${id}`, companyId: CO, clientId: id, shipmentStatus: true, chatReply: true, newArrivals: true })) });
      const id = await mkPending("คนเยอะ");
      await approve(id);
      await listedAt(id, thai("2031-03-13", "10:00"));
      const first = await scan(thai("2031-03-13", "11:00"));
      assert.equal(first.newArrivals, cpush.NEW_ARRIVAL_PER_SCAN);
      const got1 = await take();
      // 「停掉再启动」：下一次扫描是全新的调用，只靠库里记下的「发到哪一位了」接着来
      const second = await scan(thai("2031-03-13", "11:01"));
      const got2 = await take();
      const third = await scan(thai("2031-03-13", "11:02"));
      const got3 = await take();
      assert.equal(third.newArrivals, 0);
      assert.equal(got3.length, 0);
      const all = [...got1, ...got2].map((c) => c.token);
      assert.equal(new Set(all).size, all.length, "没有人收到两条");
      assert.equal(all.length, 170 + 2, `一共 ${all.length} 条（170 位新客户 + C1、C3）`);
      assert.equal(second.newArrivals, 22);
      const batch = await db.clearanceNewArrivalBatch.findFirst({ where: { productId: id } });
      assert.ok(batch.finishedAt, "发完记上完成");
      // 清掉这批大客户，后面的用例不受影响
      await raw.pushPreference.updateMany({ where: { clientId: { in: many } }, data: { newArrivals: false } });
    });

    /* ==================== V5 询单和账单提醒 ==================== */
    console.log("\n【询单和账单提醒】");
    const pInq = await mkPending("สอบถาม", 1000, 1);
    await approve(pInq);
    await db.clearanceNewArrival.updateMany({ where: { productId: pInq }, data: { batchId: "zz_done_by_test" } });
    let inqId = "";
    let clock = 1_000_000;
    cpush.setInquiryReplyPushClockForTest(() => clock);

    await test("V5 客服在询单对话里发消息：推「客服回复了你的询单」进询单对话；60 秒内再发不推，满 60 秒再推；客户自己发不推", async () => {
      inqId = (await inquiries.createInquiry(clientActor(C1), { productId: pInq, qty: 5 })).id;
      calls.splice(0, calls.length);
      await inquiries.sendInquiryMessage(staffActor, "staff", { id: inqId, content: "原文机密 1", image: null });
      let got = await take();
      assert.equal(got.length, 1);
      assert.equal(who(got[0]), C1);
      assert.equal(got[0].category, "chatReply");
      assert.equal(got[0].body, "ฝ่ายบริการลูกค้าตอบกลับคำขอซื้อของคุณ: test r77 สอบถาม");
      assert.equal(got[0].path, `/m/clearance/inquiries/${inqId}`);
      clock += 59_999;
      await inquiries.sendInquiryMessage(staffActor, "staff", { id: inqId, content: "原文机密 2", image: null });
      await inquiries.sendInquiryMessage(clientActor(C1), "client", { id: inqId, content: "原文机密 3", image: null });
      assert.equal((await take()).length, 0);
      clock += 1;
      await inquiries.sendInquiryMessage(staffActor, "staff", { id: inqId, content: "原文机密 4", image: null });
      got = await take();
      assert.equal(got.length, 1);
    });

    let billId = "";
    await test("V5 客服出了账单：推「请确认」进账单详情；账单还剩 2 小时：推一次「账单还剩 2 小时就失效」，再扫不重复", async () => {
      const bill = await bills.createBill(staffActor, { clientId: C1, items: [{ inquiryId: inqId, qty: null, unitPriceSatang: null }] });
      billId = bill.id;
      let got = await take();
      assert.equal(got.length, 1);
      assert.equal(got[0].body, `ฝ่ายบริการลูกค้าออกบิล ${bill.billNo} ให้แล้ว กรุณายืนยัน`);
      assert.equal(got[0].path, `/m/clearance/bills/${billId}`);
      // 冻结 / 确认期限拨到 1 小时 50 分以后（只改测试行）
      const soon = new Date(Date.now() + 110 * 60_000);
      await db.clearanceInquiry.update({ where: { id: inqId }, data: { frozenUntil: soon } });
      await db.clearanceBill.update({ where: { id: billId }, data: { confirmDeadline: soon } });
      const r = await scan(new Date());
      assert.equal(r.reminders, 1);
      got = await take();
      assert.equal(got.length, 1);
      assert.equal(got[0].body, `บิล ${bill.billNo} จะหมดอายุในอีก 2 ชั่วโมง กรุณายืนยัน`);
      assert.equal(got[0].path, `/m/clearance/bills/${billId}`);
      for (let i = 0; i < 3; i++) await scan(new Date());
      assert.equal((await take()).length, 0, "只提醒一次");
      assert.equal(await db.clearancePushMark.count({ where: { markKey: { in: [`bill2h:${billId}`, `inq2h:${inqId}`] } } }), 2, "账单里的询单一并记成已提醒");
    });

    await test("V5 账单被作废：推「账单被作废」进账单详情（不带作废原因）；作废后询单回到跟进中，不再提醒冻结剩 2 小时（每张只一次）", async () => {
      await bills.voidBill(staffActor, billId, "作废原因机密 2");
      let got = await take();
      assert.equal(got.length, 1);
      assert.match(got[0].body, /^บิล DHC-\d{8}-\d{3} ถูกยกเลิกแล้ว$/);
      assert.equal(got[0].path, `/m/clearance/bills/${billId}`);
      await bills.voidBill(staffActor, billId, "再点一次");
      await scan(new Date());
      got = await take();
      assert.equal(got.length, 0, "已作废的再作废不推；这张询单已经提醒过，不再提醒");
    });

    let inq2 = "";
    await test("V5 冻结还剩 2 小时（没出账单）：只推一次，进询单对话；超过 2 小时的不推", async () => {
      inq2 = (await inquiries.createInquiry(clientActor(C2), { productId: pInq, qty: 3 })).id;
      const far = (await inquiries.createInquiry(clientActor(C3), { productId: pInq, qty: 3 })).id;
      await take();
      await db.clearanceInquiry.update({ where: { id: inq2 }, data: { frozenUntil: new Date(Date.now() + 119 * 60_000) } });
      await db.clearanceInquiry.update({ where: { id: far }, data: { frozenUntil: new Date(Date.now() + 135 * 60_000) } });
      await scan(new Date());
      await scan(new Date());
      const got = await take();
      assert.equal(got.length, 1);
      assert.equal(who(got[0]), C2);
      assert.equal(got[0].body, "Your reserved goods will be released in 2 hours: test r77 สอบถาม");
      assert.equal(got[0].path, `/m/clearance/inquiries/${inq2}`);
    });

    await test("V5 询单超时（每分钟扫描）：推「询单已超时」进询单对话，只一次", async () => {
      await db.clearanceInquiry.update({ where: { id: inq2 }, data: { frozenUntil: new Date(Date.now() - 1000) } });
      await expiry.runInquiryExpiryTick(new Date());
      await expiry.runInquiryExpiryTick(new Date());
      const got = await take();
      assert.equal(got.length, 1);
      assert.equal(who(got[0]), C2);
      assert.equal(got[0].body, "Your inquiry has expired: test r77 สอบถาม");
      assert.equal(got[0].path, `/m/clearance/inquiries/${inq2}`);
    });

    /** 每个用例用自己的商品：同一位客户同一件商品同时只能有一张进行中的询单 */
    const freshProduct = async (name: string) => {
      const id = await mkPending(name, 1000, 1);
      await approve(id);
      await db.clearanceNewArrival.updateMany({ where: { productId: id }, data: { batchId: "zz_done_by_test" } });
      return id;
    };

    await test("V5 询单被客服取消：推「询单被取消」进询单对话（不带取消原因）", async () => {
      const id = (await inquiries.createInquiry(clientActor(C1), { productId: await freshProduct("สอบถาม"), qty: 2 })).id;
      await take();
      await inquiries.cancelInquiry(staffActor, id, "取消原因机密");
      const got = await take();
      assert.equal(got.length, 1);
      assert.equal(got[0].body, "คำขอซื้อถูกยกเลิกแล้ว: test r77 สอบถาม");
      assert.equal(got[0].path, `/m/clearance/inquiries/${id}`);
      await assert.rejects(inquiries.cancelInquiry(staffActor, id, "再取消"));
      assert.equal((await take()).length, 0, "没成功的取消不推");
    });

    await test("V5 客服回复开关关掉：发消息、出账单、剩 2 小时、超时、取消、作废全都收不到；上新照常", async () => {
      await prefs(C1, { chatReply: false });
      clock += 120_000;
      const pOff = await freshProduct("ปิดแจ้ง");
      const a = (await inquiries.createInquiry(clientActor(C1), { productId: pOff, qty: 4 })).id;
      await inquiries.sendInquiryMessage(staffActor, "staff", { id: a, content: "原文机密 5", image: null });
      const bill = await bills.createBill(staffActor, { clientId: C1, items: [{ inquiryId: a, qty: null, unitPriceSatang: null }] });
      const soon = new Date(Date.now() + 100 * 60_000);
      await db.clearanceBill.update({ where: { id: bill.id }, data: { confirmDeadline: soon } });
      await db.clearanceInquiry.update({ where: { id: a }, data: { frozenUntil: soon } });
      await scan(new Date());
      await bills.voidBill(staffActor, bill.id, "作废原因机密 3");
      await inquiries.cancelInquiry(staffActor, a, "取消原因机密 2");
      const b = (await inquiries.createInquiry(clientActor(C1), { productId: pOff, qty: 1 })).id;
      await db.clearanceInquiry.update({ where: { id: b }, data: { frozenUntil: new Date(Date.now() - 1000) } });
      await expiry.runInquiryExpiryTick(new Date());
      assert.equal((await take()).filter((c) => who(c) === C1).length, 0);
      const p = await mkPending("ยังได้");
      await approve(p);
      await listedAt(p, thai("2031-03-14", "10:00"));
      await scan(thai("2031-03-14", "11:00"));
      assert.ok((await take()).some((c) => who(c) === C1 && c.category === "newArrivals"), "上新是另一个开关");
      await prefs(C1, { chatReply: true });
    });

    /* ==================== V7 第 102 轮：给卖家的推送走真的 pushToClients ==================== */
    await test("V7 给卖家的推送（第 102 轮）：只到卖家本人的手机、按手机语言发泰 / 英、点开 /m、分类客服回复；卖家关了客服回复收不到；品名不是这位卖家的不推", async () => {
      const notify = await import("../apps/api/src/modules/clearance/seller-notify");
      const sp = await db.clearanceProduct.create({
        data: {
          companyId: CO, name: "test r102 ของผู้ขาย", categoryId: cat.id, unitPriceSatang: 15000, unit: "piece", minOrderQty: 1, stock: 10,
          warehouse: "th", status: "listed", createdBy: C1, sellerId: C1, sellerPriceSatang: 12000, locationProvince: "chonburi",
          pickupAddress: "ที่อยู่ test", pickupContactName: "ผู้ติดต่อ", pickupContactPhone: "0811111111",
        },
      });
      await take();
      notify.notifySeller({ kind: "product_approved", companyId: CO, sellerId: C1, productId: sp.id });
      await notify.waitForSellerPushForTest();
      let got = await take();
      assert.equal(got.length, 1);
      assert.equal(who(got[0]), C1, "只发给卖家本人");
      assert.equal(got[0].category, "chatReply");
      assert.equal(got[0].path, "/m");
      assert.equal(got[0].title, "Double H · สินค้าโละสต็อก");
      assert.equal(got[0].body, "สินค้าของคุณผ่านการตรวจสอบแล้ว: test r102 ของผู้ขาย (ดูได้ที่เว็บไซต์ › สินค้าโละสต็อกของฉัน)");
      assert.doesNotMatch(got[0].raw, /15000|12000|150|120|฿/);
      // 英文手机（C2 是苹果、英文）：成交 2 条
      notify.notifySeller({ kind: "settlements_created", companyId: CO, sellerId: C2, settlementIds: ["s1", "s2"] });
      await notify.waitForSellerPushForTest();
      got = await take();
      assert.equal(got.length, 1);
      assert.equal(who(got[0]), C2);
      assert.equal(got[0].body, "You have 2 new clearance orders (see My clearance on the website)");
      // 商品不是这位卖家的：不推
      notify.notifySeller({ kind: "product_rejected", companyId: CO, sellerId: C2, productId: sp.id });
      await notify.waitForSellerPushForTest();
      assert.equal((await take()).length, 0);
      // 卖家关了「客服回复」：收不到；打开后又收到
      await prefs(C1, { chatReply: false });
      notify.notifySeller({ kind: "product_rejected", companyId: CO, sellerId: C1, productId: sp.id });
      notify.notifySeller({ kind: "settlements_created", companyId: CO, sellerId: C1, settlementIds: ["s3"] });
      await notify.waitForSellerPushForTest();
      assert.equal((await take()).length, 0, "关了客服回复开关不发");
      await prefs(C1, { chatReply: true });
      notify.notifySeller({ kind: "revision_rejected", companyId: CO, sellerId: C1, productId: sp.id, revisionId: "r1" });
      await notify.waitForSellerPushForTest();
      got = await take();
      assert.equal(got.length, 1);
      assert.equal(got[0].body, "การแก้ไขสินค้าของคุณถูกส่งกลับ กรุณาแก้ไขที่เว็บไซต์ › สินค้าโละสต็อกของฉัน: test r102 ของผู้ขาย");
      await db.clearanceProduct.delete({ where: { id: sp.id } });
    });

    /* ==================== V6 和全程 ==================== */
    await test("V6 全程：每条推送的页面地址都过 safePushPath；没有消息原文、作废 / 取消原因；没有漏接的异常；别家公司的客户一条没收到", async () => {
      await settle();
      const everything = [...logLines].join("\n");
      assert.doesNotMatch(everything, SECRETS);
      assert.deepEqual(unhandled, []);
    });
    // 上面每个用例都 take() 过：这里再检查一遍替身里留下的（应该没有）
    await test("V6 留下的推送：页面地址合格", async () => {
      const left = await take();
      for (const c of left) assert.equal(safePushPath(c.path), c.path);
      assert.ok(left.every((c) => who(c) !== CX));
    });
  } finally {
    for (const level of ["debug", "info", "warn", "error"] as const) console[level] = origConsole[level];
    process.off("unhandledRejection", onUnhandled);
    try { const { prisma } = await import("../apps/api/src/db/prisma"); await prisma.$disconnect(); } catch { /* 没连上就算了 */ }
    await raw.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${tmpName}" WITH (FORCE)`);
    await admin.$disconnect();
    rmSync(imagesDir, { recursive: true, force: true });
  }
  say(`\n通过 ${passes}，失败 ${failures}`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
