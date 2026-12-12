/**
 * Double H App 手机推送：发推送功能（2026-12-12，手机推送第 52 轮）—— 真 PostgreSQL。
 * 不连库的那一半（配置、页面地址、截短、签令牌、两家的请求和回话）在 test-push-send.ts。
 *
 * 临时建一个空库（db push 刷成设计图的样子），跑完整库删掉；只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。
 * 两家的发送大部分用替身（setPushGatewaysForTest）；最后一段换回真的发送代码，对着本机假的谷歌 / 苹果服务走一遍全链路。
 * 钥匙现场生成，只在内存里。
 *
 * 盯：
 *   N1  两家都没配置：调用不报错、什么都不发、未读数字不动
 *   N2  只配谷歌：安卓发、苹果不发；只配苹果：反过来；都不报错
 *   N3  一台泰语安卓 + 一台英文苹果：安卓收到泰语、苹果收到英文；两条都带通知类别和页面地址；苹果带角标和存到期时刻
 *   N4  关掉这一类 / 改过密码 / 被封：一条都不发；别的类别、恢复以后照常
 *   N5  连发三条：苹果角标 1、2、3，库里未读 3；走真入口重新登记一次后清零，下一条角标 1
 *   N6  谷歌 / 苹果说地址作废：登记被删、别的手机不受影响；苹果说的作废时刻比登记还早、或者发的过程中刚重新登记过：不删
 *   N7  超时、服务器错误、限速：登记不删、未读不加、不重发、日志里有原因；调用的地方马上返回
 *   N8  页面地址传外部网址、两个斜杠开头、不在 /m 下：推送里没有页面地址
 *   N9  替身抛各种异常、回怪东西、永远不回：调用的地方不受影响、没有漏掉的异常；之后照常能发
 *   N10 一位客户 10 台手机：同时在路上的不超过上限，全部发完；三位客户同时发也不超过
 *   N11 标题正文特别长（泰文 + 表情）：两家的正文都不超过 4096 字节，不乱码
 *   N12 同一位客户连发三条按顺序一条一条来；排队太多时新来的不发，只记日志
 *   N13 全链路：真的发送代码对着本机假服务，安卓 / 苹果各收到一条符合文档的请求；假服务回地址作废，登记被删
 *   N14 全程日志里搜不到任何一个推送地址（连前 16 个字都没有）、搜不到钥匙和令牌、搜不到标题和正文；该有的客户、类别、台数、原因都有
 *
 * 用法：npm run test:push-send-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";
import { makeFakeApnsKey, makeFakeServiceAccount, readJwt, startFakeApns, startFakeGoogle } from "./push-test-fakes";

type Row = Record<string, any>;

const CO = "zz_pushsend_co";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");

let failures = 0;
let passes = 0;
const say = (line: string) => process.stdout.write(`${line}\n`);
async function test(label: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); passes++; say(`  ✅ ${label}`); }
  catch (e) { failures++; say(`  ❌ ${label}\n     ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 12).join("\n     ")}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

function runPrisma(args: string[], dbUrl: string): { code: number; out: string } {
  try {
    const out = execFileSync("npx", ["prisma", ...args], { cwd: ROOT, env: { ...process.env, DATABASE_URL: dbUrl }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (e: any) {
    return { code: typeof e.status === "number" ? e.status : 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

/** 测试用的推送地址，全部记下来，最后查日志里有没有漏出去 */
const usedTokens: string[] = [];
function androidToken(label: string): string {
  const t = `zzsend-${label}:APA91b${randomBytes(120).toString("base64url")}`.slice(0, 152);
  usedTokens.push(t);
  return t;
}
function iosToken(): string {
  const t = randomBytes(32).toString("hex");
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

  const tmpName = `zz_tmp_pushsend_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);

  // 后台日志全部接下来（logger 走 console），最后查里面有没有不该有的东西
  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);

  const google = await startFakeGoogle();
  const apple = await startFakeApns();

  try {
    const push = runPrisma(["db", "push", `--schema=${SCHEMA}`, "--skip-generate"], tmpUrl);
    assert.equal(push.code, 0, `临时库建结构失败：${push.out.slice(-400)}`);
    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";

    const account = makeFakeServiceAccount();
    const apnsKey = makeFakeApnsKey();
    const FCM_ENV: Record<string, string> = { APP_PUSH_FCM_SERVICE_ACCOUNT_B64: account.b64 };
    const APNS_ENV: Record<string, string> = {
      APP_PUSH_APNS_TEAM_ID: "QGT4FY4CN3", APP_PUSH_APNS_KEY_ID: "ABC123DEFG", APP_PUSH_APNS_PRIVATE_KEY_B64: apnsKey.b64,
      APP_PUSH_APNS_BUNDLE_ID: "com.doubleh.logistics", APP_PUSH_APNS_ENVIRONMENT: "production",
    };
    const configure = (which: "none" | "fcm" | "apns" | "both") => {
      for (const n of [...Object.keys(FCM_ENV), ...Object.keys(APNS_ENV)]) delete process.env[n];
      if (which === "fcm" || which === "both") Object.assign(process.env, FCM_ENV);
      if (which === "apns" || which === "both") Object.assign(process.env, APNS_ENV);
    };
    configure("both");

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { createApp } = await import("../apps/api/src/server");
    const { registerPushDeviceRoutes } = await import("../apps/api/src/modules/push-devices/routes");
    const svc = await import("../apps/api/src/modules/push-devices/service");
    const send = await import("../apps/api/src/modules/push-devices/send");
    const fcm = await import("../apps/api/src/modules/push-devices/fcm");
    const apns = await import("../apps/api/src/modules/push-devices/apns");
    const msg = await import("../apps/api/src/modules/push-devices/message");
    const { signAuthToken } = await import("../apps/api/src/modules/auth/token");
    type GatewayResult = import("../apps/api/src/modules/push-devices/message").PushGatewayResult;
    const db = prisma as any;

    /* ---------- 基础数据 ---------- */
    const hashes = new Map<string, string>();
    const mkClient = async (id: string) => {
      hashes.set(id, `zz-hash-${id}-1`);
      await db.user.create({ data: { id, companyId: CO, role: "client", name: `名字${id}`, phone: `0${id}`, status: "active", passwordHash: hashes.get(id) } });
    };
    const A = "ZZSENDA", B = "ZZSENDB", C = "ZZSENDC", D = "ZZSENDD", E = "ZZSENDE", F = "ZZSENDF", G = "ZZSENDG";
    for (const id of [A, B, C, D, E, F, G]) await mkClient(id);
    const reg = (clientId: string, platform: "android" | "ios", locale: "th" | "en", token: string) =>
      svc.registerPushDevice({ companyId: CO, clientId }, { platform, token, locale, appVersion: "1.1.0" });
    const deviceByToken = (token: string): Promise<Row | null> => db.pushDevice.findUnique({ where: { token } });
    const unreadOf = async (token: string): Promise<number | null> => (await deviceByToken(token))?.unreadCount ?? null;

    const TH = { title: "สินค้าถึงโกดังไทยแล้ว", body: "พัสดุ DHZZ9001 ถึงโกดังกรุงเทพฯ แล้ว 📦" };
    const EN = { title: "Arrived at Thailand warehouse", body: "Parcel DHZZ9001 has arrived in Bangkok 📦" };
    /** 发过的标题和正文都记下来，最后查日志里有没有 */
    const usedTexts: string[] = [TH.title, TH.body, EN.title, EN.body];
    const request = (clientId: string, extra: Record<string, unknown> = {}) =>
      ({ companyId: CO, clientId, category: "shipmentStatus" as const, th: TH, en: EN, path: "/m/orders/DHZZ9001", ...extra });

    /* ---------- 替身 ---------- */
    type Call = { platform: "android" | "ios"; token: string; raw: string; json: any; expiresAt?: number; startedAt: number };
    const calls: Call[] = [];
    let inflight = 0, peak = 0;
    let reply: (call: Call) => GatewayResult | Promise<GatewayResult> = () => ({ ok: true });
    let delayMs = 0;
    const through = async (call: Call): Promise<GatewayResult> => {
      calls.push(call);
      inflight++; peak = Math.max(peak, inflight);
      try {
        if (delayMs > 0) await sleep(delayMs);
        return await reply(call);
      } finally { inflight--; }
    };
    const useStubs = (guardMs?: number) => send.setPushGatewaysForTest({
      android: (_cfg, body) => { const json = JSON.parse(body); return through({ platform: "android", token: json.message.token, raw: body, json, startedAt: Date.now() }); },
      ios: (_cfg, token, payload, expiresAt) => through({ platform: "ios", token, raw: payload, json: JSON.parse(payload), expiresAt, startedAt: Date.now() }),
    }, guardMs ? { guardMs } : undefined);
    // inflight 也归零：N9 里「永远不回」的那两个替身调用永远不会自己减回去
    const reset = () => { calls.length = 0; inflight = 0; peak = 0; reply = () => ({ ok: true }); delayMs = 0; };
    const fire = async (...reqs: Array<ReturnType<typeof request>>) => { for (const r of reqs) send.sendPushToClient(r); await send.waitForPushSendsForTest(); };
    /** 最近一条「手机推送」汇总日志（JSON 部分） */
    const lastSummary = (clientId: string): Row => {
      const line = [...logLines].reverse().find((l) => /手机推送( |有没发出去的)/.test(l) && l.includes(`"clientId":"${clientId}"`));
      assert.ok(line, `没找到 ${clientId} 的推送日志`);
      return JSON.parse(line.slice(line.indexOf("{")));
    };
    useStubs();

    const A_AND = androidToken("a-th"), A_IOS = iosToken();
    await reg(A, "android", "th", A_AND);
    await reg(A, "ios", "en", A_IOS);

    say("\n【配置】");
    await test("N1 两家都没配置：调用不报错、什么都不发、不记日志、未读数字不动", async () => {
      configure("none");
      reset();
      const logsBefore = logLines.length;
      assert.equal(send.sendPushToClient(request(A)), undefined);
      await send.waitForPushSendsForTest();
      assert.equal(calls.length, 0);
      assert.equal(logLines.length, logsBefore);
      assert.deepEqual([await unreadOf(A_AND), await unreadOf(A_IOS)], [0, 0]);
    });
    await test("N2 只配谷歌：安卓发得出去、苹果不发、不报错；只配苹果：反过来", async () => {
      configure("fcm");
      reset();
      await fire(request(A));
      assert.deepEqual(calls.map((c) => c.platform), ["android"]);
      let s = lastSummary(A);
      assert.deepEqual([s.android, s.ios], [{ sent: 1, failed: 0, removed: 0, skipped: 0 }, { sent: 0, failed: 0, removed: 0, skipped: 1 }]);
      assert.deepEqual([await unreadOf(A_AND), await unreadOf(A_IOS)], [1, 0]);
      configure("apns");
      reset();
      await fire(request(A));
      assert.deepEqual(calls.map((c) => c.platform), ["ios"]);
      s = lastSummary(A);
      assert.deepEqual([s.android, s.ios], [{ sent: 0, failed: 0, removed: 0, skipped: 1 }, { sent: 1, failed: 0, removed: 0, skipped: 0 }]);
      assert.deepEqual([await unreadOf(A_AND), await unreadOf(A_IOS)], [1, 1]);
      assert.ok(!logLines.some((l) => l.includes("[ERROR]") || l.includes("手机推送出错")));
      configure("both");
    });

    say("\n【内容】");
    await test("N3 一台泰语安卓 + 一台英文苹果：安卓是泰语、苹果是英文；两条都带通知类别和页面地址；苹果带角标和存到期时刻", async () => {
      reset();
      const before = Math.floor(Date.now() / 1000);
      await fire(request(A, { category: "chatReply", path: "/m/chat" }));
      assert.equal(calls.length, 2);
      const and = calls.find((c) => c.platform === "android")!, ios = calls.find((c) => c.platform === "ios")!;
      assert.equal(and.token, A_AND);
      assert.deepEqual(and.json, {
        message: { token: A_AND, notification: { title: TH.title, body: TH.body }, data: { category: "chatReply", path: "/m/chat" }, android: { priority: "high", ttl: "86400s" } },
      });
      assert.equal(ios.token, A_IOS);
      assert.deepEqual(ios.json, { aps: { alert: { title: EN.title, body: EN.body }, badge: 2, sound: "default" }, category: "chatReply", path: "/m/chat" });
      assert.ok(ios.expiresAt! >= before + 86_400 - 2 && ios.expiresAt! <= before + 86_400 + 5);
      // 英文没给文字的时候，英文手机用泰语（总比不发强）
      reset();
      await fire(request(A, { en: { title: "", body: "" } }));
      assert.deepEqual(calls.find((c) => c.platform === "ios")!.json.aps.alert, { title: TH.title, body: TH.body });
      // 两种语言都没文字：不发
      reset();
      await fire(request(A, { th: { title: " ", body: "" }, en: { title: "", body: "" } }));
      assert.equal(calls.length, 0);
      assert.deepEqual(lastSummary(A).reasons, { "没有标题和正文": 2 });
    });
    await test("N4 关掉这一类 / 改过密码 / 被封：一条都不发；别的类别、恢复以后照常", async () => {
      const T1 = androidToken("b-1"), T2 = iosToken();
      await reg(B, "android", "en", T1);
      await reg(B, "ios", "th", T2);
      reset();
      await svc.updatePushPreferences({ companyId: CO, clientId: B }, { shipmentStatus: false });
      await fire(request(B));
      assert.equal(calls.length, 0, "关掉了货物状态还在发");
      await fire(request(B, { category: "chatReply" }));
      assert.equal(calls.length, 2, "客服回复没关，应该照发");
      // 上新默认关
      reset();
      await fire(request(B, { category: "newArrivals" }));
      assert.equal(calls.length, 0);
      await svc.updatePushPreferences({ companyId: CO, clientId: B }, { shipmentStatus: true });
      // 改过密码：登记时的密码指纹对不上
      await db.user.update({ where: { id: B }, data: { passwordHash: "zz-hash-changed" } });
      for (const category of ["shipmentStatus", "chatReply", "newArrivals"] as const) await fire(request(B, { category }));
      assert.equal(calls.length, 0, "改过密码还在发");
      await db.user.update({ where: { id: B }, data: { passwordHash: hashes.get(B) } });
      await fire(request(B));
      assert.equal(calls.length, 2);
      // 被封
      reset();
      await db.user.update({ where: { id: B }, data: { status: "banned" } });
      for (const category of ["shipmentStatus", "chatReply"] as const) await fire(request(B, { category }));
      assert.equal(calls.length, 0, "被封了还在发");
      await db.user.update({ where: { id: B }, data: { status: "active" } });
      await fire(request(B));
      assert.equal(calls.length, 2);
      // 别家公司的同名客户、不存在的客户：不发
      reset();
      await fire(request(B, { companyId: "zz_pushsend_other" }), request("ZZSENDNOBODY"));
      assert.equal(calls.length, 0);
      // 没发的那些次，未读数字一下都没动（只有真发出去的 3 次）
      assert.deepEqual([await unreadOf(T1), await unreadOf(T2)], [3, 3]);
    });

    say("\n【未读数字】");
    await test("N5 连发三条：苹果角标依次 1、2、3；走真入口重新登记一次后清零，下一条角标是 1", async () => {
      const IOS = iosToken(), AND = androidToken("c-1");
      await reg(C, "ios", "th", IOS);
      await reg(C, "android", "th", AND);
      reset();
      for (let i = 0; i < 3; i++) await fire(request(C));
      const badges = calls.filter((c) => c.platform === "ios").map((c) => c.json.aps.badge);
      assert.deepEqual(badges, [1, 2, 3]);
      assert.deepEqual([await unreadOf(IOS), await unreadOf(AND)], [3, 3]);
      // 安卓不带未读数字
      assert.ok(calls.filter((c) => c.platform === "android").every((c) => !/badge|notification_count/.test(c.raw)));
      // 取清单时带出来的就是库里的数
      assert.deepEqual((await svc.listPushTargets(CO, C, "shipmentStatus")).map((t) => t.unreadCount), [3, 3]);
      // 手机上的 App 打开 → 走真的登记入口重新登记一次
      const app = createApp();
      registerPushDeviceRoutes(app);
      const probe = createServer();
      await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
      const { port } = probe.address() as AddressInfo;
      await new Promise<void>((resolve) => probe.close(() => resolve()));
      await new Promise<void>((resolve) => app.listen(port, resolve));
      const auth = signAuthToken({ userId: C, companyId: CO, role: "client", userName: C, passwordHash: hashes.get(C) });
      const r = await fetch(`http://127.0.0.1:${port}/client/push/devices/register`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${auth}` },
        body: JSON.stringify({ platform: "ios", token: IOS, locale: "th", appVersion: "1.1.0" }),
      });
      assert.equal(r.status, 200);
      const out = await r.json() as Row;
      assert.deepEqual([out.code, out.data], ["OK", { ok: true }]);
      assert.deepEqual([await unreadOf(IOS), await unreadOf(AND)], [0, 3], "只清重新登记的那一台");
      reset();
      await fire(request(C));
      assert.equal(calls.find((c) => c.platform === "ios")!.json.aps.badge, 1);
      assert.deepEqual([await unreadOf(IOS), await unreadOf(AND)], [1, 4]);
    });

    say("\n【地址作废和其他失败】");
    await test("N6 谷歌 / 苹果说地址作废：登记被删、别的手机照常；作废时刻比登记还早、或者发的过程中刚重新登记过：不删", async () => {
      const AND1 = androidToken("d-1"), AND2 = androidToken("d-2"), IOS1 = iosToken(), IOS2 = iosToken();
      await reg(D, "android", "th", AND1);
      await reg(D, "android", "th", AND2);
      await reg(D, "ios", "th", IOS1);
      await reg(D, "ios", "th", IOS2);
      reset();
      reply = (c) => (c.token === AND1 ? { ok: false, invalid: true, reason: "谷歌 HTTP 404 UNREGISTERED" }
        : c.token === IOS1 ? { ok: false, invalid: true, reason: "苹果 HTTP 410 Unregistered", staleSince: new Date(Date.now() + 60_000) } : { ok: true });
      await fire(request(D));
      assert.equal(calls.length, 4);
      assert.deepEqual([await deviceByToken(AND1), await deviceByToken(IOS1)], [null, null], "作废的登记没删掉");
      assert.deepEqual([await unreadOf(AND2), await unreadOf(IOS2)], [1, 1]);
      const s = lastSummary(D);
      assert.deepEqual([s.android, s.ios], [{ sent: 1, failed: 0, removed: 1, skipped: 0 }, { sent: 1, failed: 0, removed: 1, skipped: 0 }]);
      // 下一条只发剩下的两台
      reset();
      await fire(request(D));
      assert.deepEqual(calls.map((c) => c.token).sort(), [AND2, IOS2].sort());

      // 苹果说「一小时前就作废了」，可这台手机是刚刚才登记的：按苹果文档，登记比作废时刻晚的不删
      reset();
      reply = (c) => (c.token === IOS2 ? { ok: false, invalid: true, reason: "苹果 HTTP 410 Unregistered", staleSince: new Date(Date.now() - 3_600_000) } : { ok: true });
      await fire(request(D));
      assert.ok(await deviceByToken(IOS2), "登记比作废时刻还晚，不该删");
      assert.match(JSON.stringify(lastSummary(D).reasons), /地址作废但刚重新登记过，没删/);
      // 发的过程中这台手机又重新登记了一次（App 刚好打开）：读出来时的那一行已经变了，不删
      reset();
      reply = async (c) => {
        if (c.token !== AND2) return { ok: true };
        await sleep(5);
        await reg(D, "android", "en", AND2);
        return { ok: false, invalid: true, reason: "谷歌 HTTP 404 UNREGISTERED" };
      };
      await fire(request(D));
      const kept = await deviceByToken(AND2);
      assert.ok(kept, "刚重新登记过的不该删");
      assert.equal(kept.locale, "en");
      // 同一个地址换给了另一位客户（同一台手机换人登录）：按原来那位读出来的记录去删 / 去加一，都不会动到新主人的这一行
      reset();
      reply = async (c) => {
        if (c.token !== AND2) return { ok: true };
        await reg(E, "android", "th", AND2);
        return { ok: false, invalid: true, reason: "谷歌 HTTP 404 UNREGISTERED" };
      };
      await fire(request(D));
      const moved = await deviceByToken(AND2);
      assert.deepEqual([moved?.clientId, moved?.unreadCount], [E, 0]);
      reset();
      reply = async (c) => { if (c.token === IOS2) await reg(E, "ios", "th", IOS2); return { ok: true }; };
      await fire(request(D));
      assert.deepEqual([(await deviceByToken(IOS2))?.clientId, await unreadOf(IOS2)], [E, 0], "换了主人以后不该给新主人加未读");
      await db.pushDevice.deleteMany({ where: { clientId: E } });
    });
    await test("N7 超时、服务器错误、限速：登记不删、未读不加、不重发、日志里有原因；调用的地方马上返回", async () => {
      const AND = androidToken("e-1"), IOS = iosToken();
      await reg(E, "android", "th", AND);
      await reg(E, "ios", "th", IOS);
      const kinds: Array<[string, string]> = [
        ["谷歌超时", "苹果超时"], ["谷歌 HTTP 503 UNAVAILABLE", "苹果 HTTP 503 ServiceUnavailable"], ["谷歌 HTTP 500 INTERNAL", "苹果 HTTP 500 InternalServerError"],
        ["谷歌 HTTP 429 QUOTA_EXCEEDED", "苹果 HTTP 429 TooManyRequests"], ["谷歌连不上 ECONNREFUSED", "苹果连不上 ECONNRESET"], ["谷歌 HTTP 400 INVALID_ARGUMENT", "苹果 HTTP 400 BadDeviceToken"],
      ];
      for (const [g, a] of kinds) {
        reset();
        delayMs = 120;
        reply = (c) => ({ ok: false, invalid: false, reason: c.platform === "android" ? g : a });
        const started = Date.now();
        send.sendPushToClient(request(E));
        assert.ok(Date.now() - started < 50, "调用的地方被拖住了");
        assert.equal(calls.length, 0, "应该是先返回、后面再发");
        await send.waitForPushSendsForTest();
        assert.equal(calls.length, 2, `${g}：每台只许请求一次，不重发`);
        const s = lastSummary(E);
        assert.deepEqual([s.android, s.ios], [{ sent: 0, failed: 1, removed: 0, skipped: 0 }, { sent: 0, failed: 1, removed: 0, skipped: 0 }]);
        assert.deepEqual(s.reasons, { [g]: 1, [a]: 1 });
        assert.ok(logLines.at(-1)!.includes("[WARN] 手机推送有没发出去的"));
      }
      assert.deepEqual([await unreadOf(AND), await unreadOf(IOS)], [0, 0], "没发出去不该加未读");
      assert.equal(await db.pushDevice.count({ where: { clientId: E } }), 2, "这些失败不该删登记");
      // 之后恢复正常：照常发，未读从 1 开始
      reset();
      await fire(request(E));
      assert.equal(calls.find((c) => c.platform === "ios")!.json.aps.badge, 1);
    });
    await test("N8 页面地址传外部网址、两个斜杠开头、不在 /m 下：推送里没有页面地址，通知照发；合格的照带", async () => {
      const badPaths = ["https://evil.example.com/m/orders", "//evil.example.com/m", "/admin/orders", "/client/chat", "/m/../admin", "/m\\evil", "javascript:alert(1)", "/mx", "m/orders", "/m//evil.example.com"];
      for (const p of badPaths) {
        reset();
        await fire(request(E, { path: p }));
        assert.equal(calls.length, 2, `${p}：通知本身应该照发`);
        for (const c of calls) {
          assert.ok(!c.raw.includes("evil") && !c.raw.includes("admin") && !c.raw.includes("javascript"), `${p}：外部地址被发出去了`);
          if (c.platform === "android") assert.deepEqual(c.json.message.data, { category: "shipmentStatus" });
          else assert.deepEqual(Object.keys(c.json), ["aps", "category"]);
        }
        assert.equal(lastSummary(E).pathDropped, true);
      }
      for (const p of [undefined, null, ""]) {
        reset();
        await fire(request(E, { path: p }));
        assert.deepEqual(calls.find((c) => c.platform === "android")!.json.message.data, { category: "shipmentStatus" });
        assert.equal(lastSummary(E).pathDropped, undefined);
      }
      reset();
      await fire(request(E, { path: "/m/orders/DHQAC10061-1?from=push" }));
      assert.equal(calls.find((c) => c.platform === "android")!.json.message.data.path, "/m/orders/DHQAC10061-1?from=push");
      assert.equal(calls.find((c) => c.platform === "ios")!.json.path, "/m/orders/DHQAC10061-1?from=push");
    });
    await test("N9 替身抛各种异常、回怪东西、永远不回：调用的地方不受影响、没有漏掉的异常、登记不删；之后照常能发", async () => {
      const before = await db.pushDevice.count({ where: { clientId: E } });
      const secretInError = usedTokens.at(-1)!;
      const misbehave: Array<[string, () => any]> = [
        ["同步抛错", () => { throw new Error(`boom ${secretInError}`); }],
        ["抛出不是 Error 的东西", () => { throw `string ${secretInError}`; }],
        ["抛出 null", () => { throw null; }],
        ["拒绝", () => Promise.reject(new Error(`rejected ${secretInError}`))],
        ["拒绝 undefined", () => Promise.reject(undefined)],
        ["回 undefined", () => undefined],
        ["回 null", () => null],
        ["回字符串", () => "ok"],
        ["回空对象", () => ({})],
        ["回 ok 不是真假值", () => ({ ok: "yes" })],
        ["失败但没写原因", () => ({ ok: false })],
        ["原因里带着推送地址", () => ({ ok: false, invalid: false, reason: `server said ${secretInError} is bad` })],
        ["原因里带着别人的推送地址和一长串令牌", () => ({ ok: false, invalid: false, reason: `bad ${usedTokens[0]} eyJhbGciOiJFUzI1NiIsImtpZCI6IkFCQzEyM0RFRkcifQ.eyJpc3MiOiJR` })],
        ["原因是个对象", () => ({ ok: false, invalid: "yes", reason: { a: 1 } })],
      ];
      for (const [name, fn] of misbehave) {
        reset();
        reply = fn;
        assert.doesNotThrow(() => send.sendPushToClient(request(E)), name);
        await send.waitForPushSendsForTest();
        assert.equal(calls.length, 2, name);
        const s = lastSummary(E);
        assert.deepEqual([s.android.failed, s.ios.failed, s.android.sent, s.ios.sent, s.android.removed, s.ios.removed], [1, 1, 0, 0, 0, 0], name);
      }
      // 永远不回：总时限到了按失败算，名额放出来
      useStubs(300);
      reset();
      reply = () => new Promise<GatewayResult>(() => undefined);
      const started = Date.now();
      send.sendPushToClient(request(E));
      await send.waitForPushSendsForTest();
      assert.ok(Date.now() - started >= 250 && Date.now() - started < 3000);
      assert.deepEqual(lastSummary(E).reasons, { "超过总时限没回来": 2 });
      useStubs();
      await sleep(20);
      assert.deepEqual(unhandled, [], "有没人接的异常漏出去了");
      assert.equal(await db.pushDevice.count({ where: { clientId: E } }), before);
      // 库出问题（查清单时报错）：同样只记日志
      reset();
      const realFindMany = db.pushDevice.findMany;
      db.pushDevice.findMany = () => Promise.reject(new Error(`db down ${secretInError}`));
      try {
        assert.doesNotThrow(() => send.sendPushToClient(request(E)));
        await send.waitForPushSendsForTest();
      } finally { db.pushDevice.findMany = realFindMany; }
      assert.ok(logLines.at(-1)!.includes("手机推送出错") && logLines.at(-1)!.includes(`"clientId":"${E}"`));
      assert.equal(calls.length, 0);
      // 之后照常
      reset();
      await fire(request(E));
      assert.equal(calls.length, 2);
      assert.deepEqual([lastSummary(E).android.sent, lastSummary(E).ios.sent], [1, 1]);
      assert.deepEqual(unhandled, []);
    });

    say("\n【同时发的上限、超长、顺序】");
    await test("N10 一位客户 10 台手机：同时在路上的不超过上限、全部发完；三位客户同时发也不超过", async () => {
      const tokens: string[] = [];
      for (let i = 0; i < 10; i++) {
        const t = i % 2 ? iosToken() : androidToken(`f-${i}`);
        tokens.push(t);
        await reg(F, i % 2 ? "ios" : "android", i % 3 ? "th" : "en", t);
      }
      assert.equal(send.PUSH_SEND_CONCURRENCY, 4);
      reset();
      delayMs = 40;
      send.takePushPeakForTest();
      await fire(request(F));
      assert.equal(calls.length, 10);
      assert.deepEqual(calls.map((c) => c.token).sort(), [...tokens].sort());
      assert.equal(peak, send.PUSH_SEND_CONCURRENCY, `同时在路上的最多到过 ${peak} 个`);
      assert.equal(send.takePushPeakForTest(), send.PUSH_SEND_CONCURRENCY);
      const s = lastSummary(F);
      assert.deepEqual([s.android.sent, s.ios.sent, s.android.failed, s.ios.failed], [5, 5, 0, 0]);
      for (const t of tokens) assert.equal(await unreadOf(t), 1);
      // 三位客户同时发（F 10 台、E 2 台、A 2 台）：全后台加起来也不超过
      reset();
      delayMs = 25;
      await fire(request(F), request(E), request(A), request(F));
      assert.equal(calls.length, 10 + 2 + 2 + 10);
      assert.ok(peak <= send.PUSH_SEND_CONCURRENCY, `同时在路上的最多到过 ${peak} 个`);
      assert.ok(send.takePushPeakForTest() <= send.PUSH_SEND_CONCURRENCY);
    });
    await test("N11 标题正文特别长（泰文 + 表情）：两家的正文都不超过 4096 字节、解析回来不乱码、是原文的开头", async () => {
      const longTh = { title: "แจ้งเตือนสถานะพัสดุ📦".repeat(60), body: "พัสดุของท่านถึงโกดังกรุงเทพฯ เรียบร้อยแล้ว 🚚✨ ".repeat(400) };
      const longEn = { title: "Parcel status update 📦 ".repeat(60), body: "Your parcel has arrived at the Bangkok warehouse 🚚✨ ".repeat(400) };
      usedTexts.push(longTh.title.slice(0, 40), longTh.body.slice(0, 40), longEn.title.slice(0, 40), longEn.body.slice(0, 40));
      reset();
      await fire(request(A, { th: longTh, en: longEn }));
      assert.equal(calls.length, 2);
      for (const c of calls) {
        assert.ok(bytes(c.raw) <= 4096, `${c.platform} 正文 ${bytes(c.raw)} 字节`);
        const n = c.platform === "android" ? c.json.message.notification : c.json.aps.alert;
        const src = c.platform === "android" ? longTh : longEn;
        assert.ok(n.title.endsWith("…") && n.body.endsWith("…"));
        assert.ok(src.title.startsWith(n.title.slice(0, -1).trimEnd()) && src.body.startsWith(n.body.slice(0, -1).trimEnd()));
        assert.ok(bytes(n.body) > 1000 && bytes(n.title) > 100, "截得太狠");
        assert.ok(!/[\uD800-\uDFFF]/u.test(n.title + n.body) && !(n.title + n.body).includes("�"), "截出了乱码");
        assert.equal(Buffer.from(c.raw, "utf8").toString("utf8"), c.raw);
      }
    });
    await test("N12 同一位客户连发三条：按调用顺序一条发完再发下一条；排队太多时新来的不发、只记日志", async () => {
      reset();
      delayMs = 30;
      const titles = ["first-zz", "second-zz", "third-zz"];
      for (const t of titles) send.sendPushToClient(request(C, { en: { title: t, body: "b" }, th: { title: t, body: "b" } }));
      await send.waitForPushSendsForTest();
      const seen = calls.map((c) => (c.platform === "android" ? c.json.message.notification.title : c.json.aps.alert.title));
      assert.deepEqual(seen.filter((_, i) => i % 2 === 0), titles);
      assert.deepEqual(seen.filter((_, i) => i % 2 === 1), titles);
      assert.ok(calls[2].startedAt - calls[0].startedAt >= 25, "第二条没等第一条发完");
      // 排队上限：一口气塞进去超过上限的条数（都是没有手机的客户，很快就过）
      reset();
      const logsBefore = logLines.length;
      for (let i = 0; i < send.PUSH_QUEUE_MAX + 7; i++) send.sendPushToClient(request(`ZZSENDQ${i}`));
      await send.waitForPushSendsForTest();
      const dropped = logLines.slice(logsBefore).filter((l) => l.includes("手机推送没发：排队的太多了"));
      assert.equal(dropped.length, 7);
      assert.equal(calls.length, 0);
      // 排空以后照常
      await fire(request(C));
      assert.equal(calls.length, 2);
    });

    say("\n【全链路：真的发送代码 + 本机假的谷歌 / 苹果】");
    await test("N13 安卓、苹果各收到一条符合文档的请求（令牌验签通过）；假服务回地址作废，登记被删；回服务器错误，登记还在", async () => {
      send.setPushGatewaysForTest(null);
      fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: google.fcmOrigin });
      apns.setApnsOriginForTest({ origin: apple.origin });
      const AND = androidToken("g-1"), IOS = iosToken();
      await reg(G, "android", "th", AND);
      await reg(G, "ios", "en", IOS);
      await fire(request(G), request(G));
      assert.equal(google.tokenRequests.length, 1);
      assert.equal(google.sendRequests.length, 2);
      assert.equal(apple.requests.length, 2);
      const g = google.sendRequests[0];
      assert.deepEqual([g.method, g.path, g.headers.authorization], ["POST", "/v1/projects/doubleh-test-push/messages:send", `Bearer ${google.issued[0]}`]);
      assert.deepEqual(JSON.parse(g.body).message, {
        token: AND, notification: { title: TH.title, body: TH.body }, data: { category: "shipmentStatus", path: "/m/orders/DHZZ9001" }, android: { priority: "high", ttl: "86400s" },
      });
      const assertion = new URLSearchParams(google.tokenRequests[0].body).get("assertion")!;
      assert.equal(readJwt(assertion, account.publicKey, "RS256").signatureOk, true);
      const a = apple.requests[0];
      assert.deepEqual([a.method, a.path, a.headers["apns-topic"], a.headers["apns-push-type"], a.headers["apns-priority"]], ["POST", `/3/device/${IOS}`, "com.doubleh.logistics", "alert", "10"]);
      const jwt = readJwt(String(a.headers.authorization).slice("bearer ".length), apnsKey.publicKey, "ES256");
      assert.deepEqual([jwt.signatureOk, jwt.header.kid, jwt.claims.iss], [true, "ABC123DEFG", "QGT4FY4CN3"]);
      assert.deepEqual(apple.requests.map((r) => JSON.parse(r.body).aps.badge), [1, 2]);
      assert.deepEqual(JSON.parse(a.body), { aps: { alert: { title: EN.title, body: EN.body }, badge: 1, sound: "default" }, category: "shipmentStatus", path: "/m/orders/DHZZ9001" });
      assert.deepEqual([await unreadOf(AND), await unreadOf(IOS)], [2, 2]);
      // 服务器错误：登记还在、不重发
      google.onSend = () => ({ status: 503, json: { error: { code: 503, status: "UNAVAILABLE", details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNAVAILABLE" }] } } });
      apple.onRequest = () => ({ status: 429, json: { reason: "TooManyRequests" } });
      await fire(request(G));
      assert.deepEqual([google.sendRequests.length, apple.requests.length], [3, 3]);
      assert.deepEqual(lastSummary(G).reasons, { "谷歌 HTTP 503 UNAVAILABLE": 1, "苹果 HTTP 429 TooManyRequests": 1 });
      assert.deepEqual([await unreadOf(AND), await unreadOf(IOS)], [2, 2]);
      // 地址作废：两家各自的说法
      google.onSend = () => ({ status: 404, json: { error: { code: 404, message: "Requested entity was not found.", status: "NOT_FOUND", details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }] } } });
      apple.onRequest = () => ({ status: 410, json: { reason: "Unregistered", timestamp: Date.now() + 1000 } });
      await fire(request(G));
      assert.deepEqual([await deviceByToken(AND), await deviceByToken(IOS)], [null, null]);
      const s = lastSummary(G);
      assert.deepEqual([s.android.removed, s.ios.removed], [1, 1]);
      fcm.setFcmEndpointsForTest(null);
      apns.setApnsOriginForTest(null);
      useStubs();
    });

    say("\n【保密】");
    await test("N14 全程日志：搜不到任何推送地址（连前 16 个字）、钥匙、令牌、标题和正文；客户、类别、台数、原因都在", async () => {
      const all = logLines.join("\n");
      assert.ok(usedTokens.length >= 20 && logLines.length >= 60, `样本太少：地址 ${usedTokens.length} 个、日志 ${logLines.length} 行`);
      for (const t of usedTokens) assert.ok(!all.includes(t.slice(0, 16)), "日志里带出了推送地址");
      for (const piece of [account.b64.slice(0, 32), apnsKey.b64.slice(0, 32), account.privatePem.split("\n")[2].slice(0, 24), apnsKey.privatePem.split("\n")[1].slice(0, 24), "ya29.", "eyJ", "BEGIN PRIVATE"]) {
        assert.ok(!all.includes(piece), `日志里带出了钥匙 / 令牌：${piece.slice(0, 6)}…`);
      }
      for (const text of usedTexts) assert.ok(!all.includes(text), `日志里带出了标题或正文：${text.slice(0, 10)}…`);
      for (const word of ["DHZZ9001", "สินค้า", "พัสดุ", "Parcel", "first-zz", "/m/orders"]) assert.ok(!all.includes(word), `日志里带出了推送内容：${word}`);
      // 该有的都有
      const summary = logLines.filter((l) => /手机推送( |有没发出去的)/.test(l));
      assert.ok(summary.length >= 40);
      for (const l of summary) {
        const d = JSON.parse(l.slice(l.indexOf("{")));
        assert.deepEqual(Object.keys(d).filter((k) => !["reasons", "pathDropped"].includes(k)), ["module", "clientId", "category", "android", "ios"]);
        assert.deepEqual(Object.keys(d.android), ["sent", "failed", "removed", "skipped"]);
      }
      assert.deepEqual(unhandled, []);
    });

    await prisma.$disconnect();
  } finally {
    Object.assign(console, origConsole);
    process.off("unhandledRejection", onUnhandled);
    await google.close().catch(() => undefined);
    await apple.close().catch(() => undefined);
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${tmpName}" WITH (FORCE)`);
    await admin.$disconnect();
  }

  console.log(`\n通过 ${passes}，失败 ${failures}`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
