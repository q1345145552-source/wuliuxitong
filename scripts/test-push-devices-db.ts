/**
 * Double H App 手机推送：设备登记 + 通知开关（2026-12-12，手机推送第 51 轮）—— 真 PostgreSQL + 真 HTTP 服务 + 真迁移文件。
 * 不连库的那一半在 test-push-devices.ts。
 *
 * 临时建一个空库（db push 刷结构 → 拆掉这次加的两张表 = 上线前的样子 → 迁移连跑两遍），跑完整库删掉；
 * 只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。走真 HTTP（server.ts 的登录解析、代理统一闸、全局出错处理都在路上）。
 *
 * 盯：
 *   迁移   M1 两遍不报错、跟 schema.prisma 零差异、上线体检不报、索引对；迁移只建不删
 *   登记   D1 登记成功，公司 / 客户 / 平台 / 语言 / 版本 / 时间都对   D2 同一个地址再登记：还是一条，语言、最近使用时间更新，登记时间不变
 *          D3 换一位客户登记同一个地址：改归新客户   D4 注销自己的：没了   D5 注销别人的 / 不存在的：回成功、别人的还在
 *          D6 12 个不同地址只留最近 10 个   D7 同一个地址并发 10 次只有一条；同一位客户并发 15 个地址不超过 10 条
 *          D8 平台 / 地址不合格全部 400、库里不多行；语言给错按泰语、版本太长截短
 *   开关   P1 默认开、开、关；只改一项另外两项不动   P2 不是真假值 400、原来的不变   P3 读不到、改不了别人的；塞别的客户 / 公司编号不生效
 *   内部   L1 两台 → 关掉这一类 0 台、另一类照旧 → 改密码后都是 0 → 重新登记 1 台   L2 被封 0 台、解封恢复   L3 只在本公司范围
 *   权限   A1 不登录 401；员工 / 管理员 / 代理 403；代理名下的客户照常能用
 *   保密   S1 所有返回和后台日志里都搜不到完整的推送地址
 *   老路   O1 浏览器系统通知那张表没被动过（结构还在、行没变）
 *
 * 用法：npm run test:push-devices-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";

type Row = Record<string, any>;

const CO = "zz_pushdev_co";
const OTHER_CO = "zz_pushdev_other";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");
const MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261212_push_devices/migration.sql");
const DRIFT = path.join(ROOT, "scripts/check-schema-drift.sql");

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function runPrisma(args: string[], dbUrl: string): { code: number; out: string } {
  try {
    const out = execFileSync("npx", ["prisma", ...args], { cwd: ROOT, env: { ...process.env, DATABASE_URL: dbUrl }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (e: any) {
    return { code: typeof e.status === "number" ? e.status : 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

/** 测试用的推送地址：像谷歌给的那种，152 个字，每个都不一样。全部记下来，最后查返回和日志里有没有漏出去 */
const usedTokens: string[] = [];
function newToken(label: string): string {
  const t = `zzpush-${label}:APA91b${randomBytes(120).toString("base64url")}`.slice(0, 152);
  usedTokens.push(t);
  return t;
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

  const tmpName = `zz_tmp_pushdev_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  const raw = new PrismaClient({ datasources: { db: { url: tmpUrl } } });

  // 后台日志全部接下来（logger 走 console，Prisma 的报错走标准错误），最后查里面有没有完整的推送地址
  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }
  const origStderrWrite = process.stderr.write.bind(process.stderr);
  (process.stderr as any).write = (chunk: any, ...rest: any[]) => { logLines.push(String(chunk)); return origStderrWrite(chunk, ...rest); };
  const responseTexts: string[] = [];

  try {
    const push = runPrisma(["db", "push", `--schema=${SCHEMA}`, "--skip-generate"], tmpUrl);
    assert.equal(push.code, 0, `临时库建结构失败：${push.out.slice(-400)}`);
    // 回到上线前的样子：拆掉这份迁移自己加的两张表；浏览器系统通知那张表放一行老数据
    await raw.$executeRawUnsafe(`DROP TABLE "push_devices"`);
    await raw.$executeRawUnsafe(`DROP TABLE "push_preferences"`);
    // 第 53 轮在同一份迁移里加的第三张表（货物状态推送「处理过的状态记录」）
    await raw.$executeRawUnsafe(`DROP TABLE "push_status_log_marks"`);
    await raw.$executeRawUnsafe(`INSERT INTO cs_push_subscriptions (id, company_id, user_id, role, endpoint, p256dh, auth, password_fp, created_at, updated_at)
      VALUES ('zz_pushdev_old', '${CO}', 'ZZPUSHA', 'client', 'https://fcm.googleapis.com/fcm/send/zz-pushdev-old', 'p', 'a', 'fp', '2026-10-02 01:02:03', '2026-10-02 01:02:03')`);
    const oldWebPush = await raw.$queryRawUnsafe<Row[]>(`SELECT * FROM cs_push_subscriptions ORDER BY id`);
    const tablesBefore = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
    const migrationRuns: Array<{ code: number; out: string }> = [];
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION], tmpUrl));

    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { createApp } = await import("../apps/api/src/server");
    const { registerPushDeviceRoutes } = await import("../apps/api/src/modules/push-devices/routes");
    const { listPushTargets, PUSH_DEVICES_PER_CLIENT } = await import("../apps/api/src/modules/push-devices/service");
    const { signAuthToken, passwordFingerprint } = await import("../apps/api/src/modules/auth/token");
    const db = prisma as any;

    const PORT = await freePort();
    const app = createApp();
    registerPushDeviceRoutes(app);
    await new Promise<void>((resolve) => app.listen(PORT, resolve));
    const API = `http://127.0.0.1:${PORT}`;

    /* ---------- 基础数据 ---------- */
    const hashes = new Map<string, string>();
    const AGENT_ID = "zz_pushdev_agent";
    await db.agent.create({ data: { id: AGENT_ID, companyId: CO, name: "测试代理", priceNormal: 100, priceInspection: 120, priceSensitive: 150 } });
    const mkUser = async (id: string, role: string, companyId = CO, agentId: string | null = null) => {
      hashes.set(id, `zz-hash-${id}-1`);
      await db.user.create({ data: { id, companyId, role, name: `名字${id}`, phone: `0${id}`, status: "active", passwordHash: hashes.get(id), agentId } });
    };
    const A = "ZZPUSHA", B = "ZZPUSHB", STAFF = "zz_pushdev_staff", ADMIN = "zz_pushdev_admin", AGENT = "zz_pushdev_agentuser", AC = "ZZPUSHAC", X = "ZZPUSHX", L = "ZZPUSHL", M = "ZZPUSHM", K = "ZZPUSHK";
    for (const id of [A, B, L, M, K]) await mkUser(id, "client");
    await mkUser(STAFF, "staff");
    await mkUser(ADMIN, "admin");
    await mkUser(AGENT, "agent", CO, AGENT_ID);
    await mkUser(AC, "client", CO, AGENT_ID);
    await mkUser(X, "client", OTHER_CO);
    const roles: Record<string, string> = { [STAFF]: "staff", [ADMIN]: "admin", [AGENT]: "agent" };
    const companies: Record<string, string> = { [X]: OTHER_CO };
    /** 这个号现在的登录令牌（带现在的密码指纹，跟真登录一样） */
    const tokenOf = (id: string) => signAuthToken({ userId: id, companyId: companies[id] ?? CO, role: (roles[id] ?? "client") as any, userName: id, passwordHash: hashes.get(id) });
    async function http(method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<{ status: number; body: Row }> {
      const r = await fetch(`${API}${p}`, {
        method,
        headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${tokenOf(who)}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await r.text();
      responseTexts.push(text);
      return { status: r.status, body: JSON.parse(text) as Row };
    }
    const must = async (method: "GET" | "POST", p: string, who: string, body?: unknown): Promise<any> => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, 200, `${method} ${p} 应该 200，实际 ${r.status}：${r.body?.message}`);
      assert.equal(r.body.code, "OK");
      return r.body.data;
    };
    const REG = "/client/push/devices/register", UNREG = "/client/push/devices/unregister", PREF = "/client/push/preferences", PREF_UP = "/client/push/preferences/update";
    const devicesOf = (clientId: string): Promise<Row[]> => db.pushDevice.findMany({ where: { clientId }, orderBy: [{ lastUsedAt: "asc" }, { id: "asc" }] });
    const deviceCount = (): Promise<number> => db.pushDevice.count();

    /* ==================== 迁移 ==================== */
    console.log("\n【迁移文件】");
    await test("M1 上线前的库上连跑两遍不报错；跟 schema.prisma 零差异；上线体检一行不报；索引对；只多出三张表（第 53 轮加了一张）、别的表没动；迁移里只建不删", async () => {
      migrationRuns.forEach((r, i) => assert.equal(r.code, 0, `迁移第 ${i + 1} 遍失败：${r.out.slice(-400)}`));
      const diff = runPrisma(["migrate", "diff", "--from-url", tmpUrl, "--to-schema-datamodel", SCHEMA, "--script", "--exit-code"], tmpUrl);
      assert.equal(diff.code, 0, `还差这些：\n${diff.out.split("\n").filter((l) => l.trim() && !l.startsWith("--")).slice(0, 12).join("\n")}`);
      const drift = await raw.$queryRawUnsafe<Row[]>(readFileSync(DRIFT, "utf8"));
      assert.equal(drift.length, 0, `上线体检报了：${JSON.stringify(drift).slice(0, 300)}`);
      const idx = await raw.$queryRawUnsafe<Row[]>(`SELECT indexname::text AS n, indexdef::text AS d FROM pg_indexes WHERE tablename IN ('push_devices', 'push_preferences', 'push_status_log_marks') ORDER BY 1`);
      assert.deepEqual(idx.map((i) => i.n), [
        "push_devices_company_id_client_id_idx", "push_devices_pkey", "push_devices_token_key",
        "push_preferences_company_id_client_id_key", "push_preferences_pkey",
        "push_status_log_marks_handled_at_idx", "push_status_log_marks_pkey",
      ]);
      assert.match(idx.find((i) => i.n === "push_devices_token_key")!.d, /UNIQUE/);
      assert.match(idx.find((i) => i.n === "push_preferences_company_id_client_id_key")!.d, /UNIQUE/);
      const tablesAfter = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
      assert.deepEqual(tablesAfter.filter((t) => !tablesBefore.includes(t)), ["push_devices", "push_preferences", "push_status_log_marks"]);
      assert.deepEqual(tablesBefore.filter((t) => !tablesAfter.includes(t)), []);
      const sql = readFileSync(MIGRATION, "utf8").replace(/--.*$/gm, "");
      assert.ok(!/\b(DROP|TRUNCATE|DELETE|UPDATE|ALTER|INSERT)\b/i.test(sql), "迁移里有建表建索引以外的语句");
      assert.equal((sql.match(/CREATE TABLE IF NOT EXISTS/g) ?? []).length, 3);
    });

    /* ==================== 登记 / 注销 ==================== */
    console.log("\n【登记和注销】");
    const T1 = newToken("t1");
    await test("D1 客户一登记一台安卓手机：成功；库里多一条，公司 / 客户 / 平台 / 语言 / 版本 / 密码指纹 / 时间都对；返回里没有地址", async () => {
      const before = Date.now();
      const out = await must("POST", REG, A, { platform: "android", token: T1, locale: "th", appVersion: "1.1.0" });
      assert.deepEqual(out, { ok: true });
      const rows = await devicesOf(A);
      assert.equal(rows.length, 1);
      const d = rows[0];
      assert.deepEqual([d.companyId, d.clientId, d.platform, d.token, d.locale, d.appVersion], [CO, A, "android", T1, "th", "1.1.0"]);
      assert.equal(d.passwordFp, passwordFingerprint(hashes.get(A)));
      for (const t of [d.createdAt, d.lastUsedAt]) assert.ok(Math.abs(t.getTime() - before) < 60_000, `时间不是现在（UTC）：${t.toISOString()}`);
    });
    await test("D2 同一个地址再登记、语言换成英文：仍然只有一条，语言、版本、最近使用时间更新，登记时间不变", async () => {
      const [old] = await devicesOf(A);
      await sleep(15);
      await must("POST", REG, A, { platform: "android", token: T1, locale: "en", appVersion: "1.1.1" });
      const rows = await devicesOf(A);
      assert.equal(rows.length, 1);
      assert.equal(await deviceCount(), 1);
      assert.deepEqual([rows[0].id, rows[0].locale, rows[0].appVersion], [old.id, "en", "1.1.1"]);
      assert.ok(rows[0].lastUsedAt.getTime() > old.lastUsedAt.getTime(), "最近使用时间没更新");
      assert.equal(rows[0].createdAt.getTime(), old.createdAt.getTime());
    });
    await test("D3 客户二用同一个地址登记：这一条改归客户二，客户一名下不再有；别家公司的客户登记同一个地址也是改归、不多行", async () => {
      await must("POST", REG, B, { platform: "android", token: T1 });
      assert.equal((await devicesOf(A)).length, 0);
      const rows = await devicesOf(B);
      assert.deepEqual([rows.length, rows[0].token, rows[0].companyId, rows[0].locale], [1, T1, CO, "th"]);
      assert.equal(rows[0].passwordFp, passwordFingerprint(hashes.get(B)));
      await must("POST", REG, X, { platform: "ios", token: T1 });
      assert.equal(await deviceCount(), 1);
      const moved = await devicesOf(X);
      assert.deepEqual([moved.length, moved[0].companyId, moved[0].platform], [1, OTHER_CO, "ios"]);
      await must("POST", REG, B, { platform: "android", token: T1 });
      assert.deepEqual([(await devicesOf(X)).length, (await devicesOf(B)).length], [0, 1]);
    });
    await test("D4 往请求里塞别的客户编号、公司编号不生效：登记的还是自己名下", async () => {
      const t = newToken("stuff");
      await must("POST", REG, A, { platform: "ios", token: t, clientId: B, userId: B, companyId: OTHER_CO, company_id: OTHER_CO, client_id: B });
      const row = await db.pushDevice.findUnique({ where: { token: t } });
      assert.deepEqual([row.clientId, row.companyId], [A, CO]);
      await must("POST", UNREG, A, { token: t });
      assert.equal(await db.pushDevice.count({ where: { token: t } }), 0);
    });
    await test("D5 客户一去注销客户二的地址 / 一个不存在的地址：都回成功，客户二那一条还在；客户二注销自己的：没了", async () => {
      assert.deepEqual(await must("POST", UNREG, A, { token: T1 }), { ok: true });
      assert.equal((await devicesOf(B)).length, 1);
      // 塞上客户二的编号也没用
      assert.deepEqual(await must("POST", UNREG, A, { token: T1, clientId: B, companyId: CO }), { ok: true });
      assert.equal((await devicesOf(B)).length, 1);
      assert.deepEqual(await must("POST", UNREG, A, { token: newToken("ghost") }), { ok: true });
      assert.deepEqual(await must("POST", UNREG, B, { token: T1 }), { ok: true });
      assert.equal(await deviceCount(), 0);
      // 再注销一次（已经没了）也回成功
      assert.deepEqual(await must("POST", UNREG, B, { token: T1 }), { ok: true });
    });
    await test("D6 同一位客户连续登记 12 个不同地址：只留最近的 10 个（最早的两个没了）；别的客户的不受影响", async () => {
      const keep = newToken("b-keep");
      await must("POST", REG, B, { platform: "ios", token: keep });
      const tokens: string[] = [];
      for (let i = 0; i < 12; i++) {
        tokens.push(newToken(`many${i}`));
        await must("POST", REG, K, { platform: i % 2 ? "ios" : "android", token: tokens[i] });
        await sleep(3);
      }
      const rows = await devicesOf(K);
      assert.equal(rows.length, PUSH_DEVICES_PER_CLIENT);
      assert.deepEqual(rows.map((r) => r.token).sort(), tokens.slice(2).sort());
      // 最久没用的那台再登记一次就变成最新的：再加一台时删的是下一台
      await must("POST", REG, K, { platform: "android", token: tokens[2] });
      await sleep(3);
      const extra = newToken("many-extra");
      await must("POST", REG, K, { platform: "android", token: extra });
      const after = (await devicesOf(K)).map((r) => r.token);
      assert.equal(after.length, PUSH_DEVICES_PER_CLIENT);
      assert.ok(after.includes(tokens[2]) && after.includes(extra) && !after.includes(tokens[3]));
      assert.equal((await devicesOf(B)).length, 1);
      await db.pushDevice.deleteMany({ where: { clientId: { in: [K, B] } } });
    });
    await test("D7 同一个地址并发登记 10 次：没有服务器错误、只有一条；两位客户并发抢同一个地址：只有一条；同一位客户并发 15 个地址：不超过 10 条", async () => {
      const t = newToken("race");
      const same = await Promise.all(Array.from({ length: 10 }, (_, i) => http("POST", REG, A, { platform: "android", token: t, locale: i % 2 ? "en" : "th" })));
      assert.deepEqual(same.map((r) => r.status), Array(10).fill(200));
      assert.equal(await db.pushDevice.count({ where: { token: t } }), 1);
      const two = await Promise.all(Array.from({ length: 10 }, (_, i) => http("POST", REG, i % 2 ? A : B, { platform: "android", token: t })));
      assert.deepEqual(two.map((r) => r.status), Array(10).fill(200));
      assert.equal(await db.pushDevice.count({ where: { token: t } }), 1);
      await db.pushDevice.deleteMany({ where: { clientId: { in: [A, B] } } });
      const many = await Promise.all(Array.from({ length: 15 }, (_, i) => http("POST", REG, A, { platform: "ios", token: newToken(`burst${i}`) })));
      assert.deepEqual(many.map((r) => r.status), Array(15).fill(200));
      assert.equal((await devicesOf(A)).length, PUSH_DEVICES_PER_CLIENT);
      await db.pushDevice.deleteMany({ where: { clientId: A } });
    });
    await test("D8 平台填别的值、地址为空 / 5 个字 / 5000 个字 / 带空格 / 带换行 / 是数字 / 是数组 / 没给、整个请求不是对象：全部 400、不是服务器错误、库里不多行；注销同样", async () => {
      const good = newToken("shape");
      const before = await deviceCount();
      const bads: unknown[] = [
        { platform: "web", token: good }, { platform: "Android", token: good }, { platform: "", token: good }, { token: good },
        { platform: 1, token: good }, { platform: ["android"], token: good }, { platform: null, token: good },
        { platform: "android", token: "" }, { platform: "android", token: "abcde" }, { platform: "android", token: "a".repeat(5000) },
        { platform: "android", token: `${good.slice(0, 60)} ${good.slice(60)}` }, { platform: "android", token: `${good}\n` },
        { platform: "android", token: ` ${good}` }, { platform: "android", token: `${good.slice(0, 60)}\t${good.slice(60)}` },
        { platform: "android", token: `${good.slice(0, 60)}\u3000${good.slice(60)}` }, { platform: "android", token: `${good.slice(0, 60)}\u200B${good.slice(60)}` },
        { platform: "android", token: `${good}\u0000` }, { platform: "android", token: `${good}泰` },
        { platform: "android", token: 1234567890123456 }, { platform: "android", token: [good] }, { platform: "android", token: { a: good } },
        { platform: "android", token: null }, { platform: "android", token: true }, { platform: "android" },
        [], [{ platform: "android", token: good }], "android", 5, null, {},
      ];
      for (const bad of bads) {
        const r = await http("POST", REG, A, bad);
        assert.equal(r.status, 400, `登记应该 400：${JSON.stringify(bad).slice(0, 80)} → ${r.status}`);
        assert.equal(r.body.code, "VALIDATION_ERROR");
      }
      // 一个字都不带的请求
      const empty = await fetch(`${API}${REG}`, { method: "POST", headers: { authorization: `Bearer ${tokenOf(A)}` } });
      assert.equal(empty.status, 400);
      assert.equal(await deviceCount(), before);
      for (const bad of [{ token: "" }, { token: "abcde" }, { token: "a".repeat(5000) }, { token: `${good} ` }, { token: 5 }, { token: [good] }, {}, [], null]) {
        const r = await http("POST", UNREG, A, bad);
        assert.equal(r.status, 400, `注销应该 400：${JSON.stringify(bad).slice(0, 80)} → ${r.status}`);
      }
      // 边界上的两个长度是收的：32 个字、2048 个字
      for (const edge of ["e".repeat(32), "f".repeat(2048)]) {
        usedTokens.push(edge);
        await must("POST", REG, A, { platform: "ios", token: edge });
        await must("POST", UNREG, A, { token: edge });
      }
      for (const edge of ["e".repeat(31), "f".repeat(2049)]) assert.equal((await http("POST", REG, A, { platform: "ios", token: edge })).status, 400);
      assert.equal(await deviceCount(), before);
    });
    await test("D9 语言没给 / 给错按泰语，只认 th 和 en；版本只是记录：太长截到 32 个字、不是文字就不记", async () => {
      const t = newToken("locale");
      const cases: Array<[unknown, string]> = [[undefined, "th"], ["zh", "th"], ["EN", "th"], [5, "th"], [null, "th"], [["en"], "th"], ["en", "en"], ["th", "th"]];
      for (const [locale, want] of cases) {
        await must("POST", REG, A, { platform: "android", token: t, ...(locale === undefined ? {} : { locale }) });
        assert.equal((await db.pushDevice.findUnique({ where: { token: t } })).locale, want, `locale=${JSON.stringify(locale)}`);
      }
      const versions: Array<[unknown, string | null]> = [["9".repeat(500), "9".repeat(32)], [123, null], [["1.0"], null], ["", null], [" 1.2.3\n", "1.2.3"], ["1.1.0+12", "1.1.0+12"]];
      for (const [appVersion, want] of versions) {
        await must("POST", REG, A, { platform: "android", token: t, appVersion });
        assert.equal((await db.pushDevice.findUnique({ where: { token: t } })).appVersion, want, `appVersion=${JSON.stringify(appVersion).slice(0, 40)}`);
      }
      await must("POST", UNREG, A, { token: t });
    });

    /* ==================== 通知开关 ==================== */
    console.log("\n【通知开关】");
    const DEFAULTS = { shipmentStatus: true, chatReply: true, newArrivals: false };
    await test("P1 从没改过：货物状态开、客服回复开、上新关，而且读一下不会建记录；只把客服回复改成关：再读是开、关、关", async () => {
      assert.deepEqual(await must("GET", PREF, A), DEFAULTS);
      assert.equal(await db.pushPreference.count(), 0);
      assert.deepEqual(await must("POST", PREF_UP, A, { chatReply: false }), { shipmentStatus: true, chatReply: false, newArrivals: false });
      assert.deepEqual(await must("GET", PREF, A), { shipmentStatus: true, chatReply: false, newArrivals: false });
      const row = await db.pushPreference.findUnique({ where: { companyId_clientId: { companyId: CO, clientId: A } } });
      assert.deepEqual([row.shipmentStatus, row.chatReply, row.newArrivals], [true, false, false]);
      // 再只改上新：客服回复保持关
      assert.deepEqual(await must("POST", PREF_UP, A, { newArrivals: true }), { shipmentStatus: true, chatReply: false, newArrivals: true });
      // 一次改两项；每位客户只有一行
      assert.deepEqual(await must("POST", PREF_UP, A, { shipmentStatus: false, chatReply: true }), { shipmentStatus: false, chatReply: true, newArrivals: true });
      assert.equal(await db.pushPreference.count({ where: { clientId: A } }), 1);
      assert.deepEqual(await must("POST", PREF_UP, A, { shipmentStatus: true, chatReply: false, newArrivals: false }), { shipmentStatus: true, chatReply: false, newArrivals: false });
    });
    await test("P2 开关传不是真假值的东西（字符串、数字、空值、数组）、一项都没提、整个请求不是对象：400，原来的开关不变", async () => {
      const before = await must("GET", PREF, A);
      const rowBefore = await db.pushPreference.findUnique({ where: { companyId_clientId: { companyId: CO, clientId: A } } });
      for (const bad of [
        { chatReply: "false" }, { chatReply: "true" }, { chatReply: 0 }, { chatReply: 1 }, { chatReply: null }, { chatReply: [] }, { chatReply: {} },
        { shipmentStatus: "on" }, { newArrivals: 1 }, { shipmentStatus: false, chatReply: "x" }, { newArrivals: true, shipmentStatus: null },
        {}, { other: true }, { clientId: B }, [], [true], "true", 1, null,
      ]) {
        const r = await http("POST", PREF_UP, A, bad);
        assert.equal(r.status, 400, `应该 400：${JSON.stringify(bad)} → ${r.status}`);
        assert.equal(r.body.code, "VALIDATION_ERROR");
      }
      assert.deepEqual(await must("GET", PREF, A), before);
      const rowAfter = await db.pushPreference.findUnique({ where: { companyId_clientId: { companyId: CO, clientId: A } } });
      assert.equal(rowAfter.updatedAt.getTime(), rowBefore.updatedAt.getTime(), "被拒绝的请求动了记录");
      // 还没有记录的客户被拒绝：也不会建出记录
      assert.equal((await http("POST", PREF_UP, M, { chatReply: "false" })).status, 400);
      assert.equal(await db.pushPreference.count({ where: { clientId: M } }), 0);
    });
    await test("P3 客户二读不到、改不了客户一的开关；往请求里塞别的客户编号、公司编号不生效；别家公司的客户互不相干", async () => {
      // 客户一现在是 开、关、关
      assert.deepEqual(await must("GET", PREF, B), DEFAULTS);
      assert.deepEqual(await must("GET", `${PREF}?clientId=${A}&companyId=${CO}&userId=${A}`, B), DEFAULTS);
      assert.deepEqual(await must("POST", PREF_UP, B, { newArrivals: true, clientId: A, userId: A, companyId: OTHER_CO, client_id: A }), { shipmentStatus: true, chatReply: true, newArrivals: true });
      assert.deepEqual(await must("GET", PREF, A), { shipmentStatus: true, chatReply: false, newArrivals: false });
      const rowB = await db.pushPreference.findMany({ where: { clientId: B } });
      assert.deepEqual([rowB.length, rowB[0].companyId, rowB[0].newArrivals], [1, CO, true]);
      assert.deepEqual(await must("GET", PREF, X), DEFAULTS);
      assert.deepEqual(await must("POST", PREF_UP, X, { shipmentStatus: false }), { shipmentStatus: false, chatReply: true, newArrivals: false });
      assert.deepEqual(await must("GET", PREF, A), { shipmentStatus: true, chatReply: false, newArrivals: false });
      assert.equal(await db.pushPreference.count({ where: { companyId: OTHER_CO } }), 1);
    });
    await test("P4 同一位客户第一次改开关就并发 10 次（各改各的）：没有服务器错误、只有一行、三项都是最后要的值", async () => {
      const bodies = Array.from({ length: 10 }, (_, i) => [{ shipmentStatus: false }, { chatReply: false }, { newArrivals: true }][i % 3]);
      const rs = await Promise.all(bodies.map((b) => http("POST", PREF_UP, M, b)));
      assert.deepEqual(rs.map((r) => r.status), Array(10).fill(200));
      assert.equal(await db.pushPreference.count({ where: { clientId: M } }), 1);
      assert.deepEqual(await must("GET", PREF, M), { shipmentStatus: false, chatReply: false, newArrivals: true });
    });

    /* ==================== 内部功能 ==================== */
    console.log("\n【内部功能：取该发的手机清单】");
    const L1 = newToken("l1"), L2 = newToken("l2"), L3 = newToken("l3");
    await test("L1 两台手机：货物状态 2 台；关掉货物状态 0 台、客服回复仍 2 台；改密码后两类都 0 台；重新登记一台后 1 台", async () => {
      await must("POST", REG, L, { platform: "android", token: L1, locale: "en" });
      await sleep(5);
      await must("POST", REG, L, { platform: "ios", token: L2 });
      const first = await listPushTargets(CO, L, "shipmentStatus");
      assert.deepEqual(first.map((d) => [d.platform, d.token, d.locale]).sort(), [["android", L1, "en"], ["ios", L2, "th"]]);
      assert.deepEqual(Object.keys(first[0]).sort(), ["id", "lastUsedAt", "locale", "platform", "token", "unreadCount"]);
      assert.equal((await listPushTargets(CO, L, "chatReply")).length, 2);
      // 上新默认关
      assert.equal((await listPushTargets(CO, L, "newArrivals")).length, 0);
      await must("POST", PREF_UP, L, { shipmentStatus: false });
      assert.equal((await listPushTargets(CO, L, "shipmentStatus")).length, 0);
      assert.equal((await listPushTargets(CO, L, "chatReply")).length, 2);
      await must("POST", PREF_UP, L, { shipmentStatus: true, newArrivals: true });
      assert.equal((await listPushTargets(CO, L, "newArrivals")).length, 2);
      // 改密码（库里的密码哈希换了）：旧令牌失效，登记时的指纹对不上
      const oldToken = tokenOf(L);
      hashes.set(L, `zz-hash-${L}-2`);
      await db.user.update({ where: { id: L }, data: { passwordHash: hashes.get(L) } });
      for (const c of ["shipmentStatus", "chatReply", "newArrivals"] as const) assert.equal((await listPushTargets(CO, L, c)).length, 0, c);
      // 只读：那两台的记录还在，没被删
      assert.equal((await devicesOf(L)).length, 2);
      // 旧令牌（改密码前登录的那台手机）已经不能再登记
      const stale = await fetch(`${API}${REG}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${oldToken}` }, body: JSON.stringify({ platform: "android", token: L3 }) });
      assert.equal(stale.status, 401);
      assert.equal(await db.pushDevice.count({ where: { token: L3 } }), 0);
      // 用新密码重新登录后登记一台（同一台手机、同一个地址）：1 台
      await must("POST", REG, L, { platform: "android", token: L1, locale: "en" });
      assert.deepEqual((await listPushTargets(CO, L, "shipmentStatus")).map((d) => d.token), [L1]);
      assert.deepEqual((await listPushTargets(CO, L, "chatReply")).map((d) => d.token), [L1]);
    });
    await test("L2 被封的客户 0 台，解封恢复；不认识的类别、不存在的客户、不是客户的号 0 台", async () => {
      await db.user.update({ where: { id: L }, data: { status: "inactive" } });
      for (const c of ["shipmentStatus", "chatReply", "newArrivals"] as const) assert.equal((await listPushTargets(CO, L, c)).length, 0, c);
      await db.user.update({ where: { id: L }, data: { status: "active" } });
      assert.equal((await listPushTargets(CO, L, "shipmentStatus")).length, 1);
      assert.deepEqual(await listPushTargets(CO, L, "nope" as any), []);
      assert.deepEqual(await listPushTargets(CO, L, "__proto__" as any), []);
      assert.deepEqual(await listPushTargets(CO, "ZZPUSHNOBODY", "shipmentStatus"), []);
      assert.deepEqual(await listPushTargets(CO, STAFF, "shipmentStatus"), []);
    });
    await test("L3 只在本公司范围内：拿别家公司的编号去取本公司客户的 0 台；一行记录的公司跟账号对不上也不给", async () => {
      assert.deepEqual(await listPushTargets(OTHER_CO, L, "shipmentStatus"), []);
      assert.deepEqual(await listPushTargets(CO, X, "shipmentStatus"), []);
      // 造一行「客户是本公司的、记录却挂在别家公司」的脏数据：不给
      await raw.$executeRawUnsafe(`INSERT INTO push_devices (id, company_id, client_id, platform, token, locale, password_fp) VALUES ('zz_pushdev_dirty', '${OTHER_CO}', '${L}', 'android', '${newToken("dirty")}', 'th', '${passwordFingerprint(hashes.get(L))}')`);
      assert.deepEqual((await listPushTargets(CO, L, "shipmentStatus")).map((d) => d.token), [L1]);
      assert.deepEqual(await listPushTargets(OTHER_CO, L, "shipmentStatus"), []);
      // 别家公司的开关也不算到本公司头上
      await raw.$executeRawUnsafe(`INSERT INTO push_preferences (id, company_id, client_id, shipment_status, chat_reply, new_arrivals, updated_at) VALUES ('zz_pushdev_dirtyp', '${OTHER_CO}', '${L}', false, false, false, CURRENT_TIMESTAMP)`);
      assert.equal((await listPushTargets(CO, L, "shipmentStatus")).length, 1);
      await raw.$executeRawUnsafe(`DELETE FROM push_devices WHERE id = 'zz_pushdev_dirty'`);
      await raw.$executeRawUnsafe(`DELETE FROM push_preferences WHERE id = 'zz_pushdev_dirtyp'`);
    });

    /* ==================== 权限 ==================== */
    console.log("\n【权限】");
    await test("A1 不登录调四个入口 401；员工、管理员、代理 403；库里一行不多；代理名下的客户照常能用", async () => {
      const t = newToken("auth");
      const devicesBefore = await deviceCount();
      const prefsBefore = await db.pushPreference.count();
      const four: Array<["GET" | "POST", string, unknown]> = [
        ["POST", REG, { platform: "android", token: t }], ["POST", UNREG, { token: L1 }], ["GET", PREF, undefined], ["POST", PREF_UP, { chatReply: false }],
      ];
      for (const [method, p, body] of four) {
        const anon = await http(method, p, null, body);
        assert.equal(anon.status, 401, `不登录 ${method} ${p} → ${anon.status}`);
        const junk = await fetch(`${API}${p}`, { method, headers: { "content-type": "application/json", authorization: "Bearer not.a.token" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        assert.equal(junk.status, 401);
        for (const who of [STAFF, ADMIN, AGENT]) {
          const r = await http(method, p, who, body);
          assert.equal(r.status, 403, `${who} ${method} ${p} → ${r.status}`);
          assert.equal(r.body.data, undefined);
        }
      }
      assert.equal(await deviceCount(), devicesBefore);
      assert.equal(await db.pushPreference.count(), prefsBefore);
      assert.equal((await devicesOf(L)).filter((d) => d.token === L1).length, 1);
      // 代理名下的客户（Double H 的客户多数是这种）：四个入口照常
      await must("POST", REG, AC, { platform: "android", token: t });
      assert.deepEqual(await must("GET", PREF, AC), DEFAULTS);
      assert.deepEqual(await must("POST", PREF_UP, AC, { chatReply: false }), { shipmentStatus: true, chatReply: false, newArrivals: false });
      assert.deepEqual((await listPushTargets(CO, AC, "shipmentStatus")).map((d) => d.token), [t]);
      await must("POST", UNREG, AC, { token: t });
      assert.equal(await db.pushDevice.count({ where: { clientId: AC } }), 0);
      // 被封的客户：登录状态当场失效，四个入口都进不来
      await db.user.update({ where: { id: M }, data: { status: "inactive" } });
      assert.equal((await http("POST", REG, M, { platform: "android", token: t })).status, 401);
      await db.user.update({ where: { id: M }, data: { status: "active" } });
    });

    /* ==================== 保密 / 老路 ==================== */
    console.log("\n【保密和老路】");
    await test("S1 四个入口的全部返回、后台全部日志里都搜不到任何一个完整的推送地址（也搜不到它的前 40 个字）", async () => {
      assert.ok(usedTokens.length >= 40 && responseTexts.length >= 150, `样本太少：地址 ${usedTokens.length} 个、返回 ${responseTexts.length} 份`);
      const allResponses = responseTexts.join("\n");
      const allLogs = logLines.join("\n");
      for (const t of usedTokens) {
        assert.ok(!allResponses.includes(t.slice(0, 40)), "返回里带出了推送地址");
        assert.ok(!allLogs.includes(t.slice(0, 40)), "日志里带出了推送地址");
      }
      // 对照：日志确实接到了（上面那些 401 / 403 会记「认证失败」「代理账号统一闸拦截」）
      assert.ok(logLines.some((l) => l.includes("认证失败")) && logLines.some((l) => l.includes("代理账号统一闸拦截")), "日志没接到，这一项等于没测");
      assert.ok(!logLines.some((l) => l.includes("unhandled error")), `出过服务器错误：${logLines.filter((l) => l.includes("unhandled error")).slice(0, 2).join(" | ").slice(0, 300)}`);
    });
    await test("O1 浏览器系统通知那张表：迁移和这一轮的全部操作之后，老的那一行一个字没变、也没多出行", async () => {
      const now = await raw.$queryRawUnsafe<Row[]>(`SELECT * FROM cs_push_subscriptions ORDER BY id`);
      assert.deepEqual(now, oldWebPush);
      assert.equal(now.length, 1);
    });

    await prisma.$disconnect();
  } finally {
    Object.assign(console, origConsole);
    (process.stderr as any).write = origStderrWrite;
    await raw.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${tmpName}" WITH (FORCE)`);
    await admin.$disconnect();
  }

  console.log(`\n通过 ${passes}，失败 ${failures}`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
