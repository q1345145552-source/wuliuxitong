/**
 * Double H App 手机推送：客服回复推送（2026-12-12，手机推送第 54 轮）—— 真 PostgreSQL，真的走员工 / 客户的发消息、撤回接口。
 * 不连库的那一半（文字、60 秒窗口的算法、接线）在 test-push-chat-reply.ts。
 *
 * 临时建一个空库（db push 刷成设计图的样子），跑完整库删掉；只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。
 * 两家的发送用替身（setPushGatewaysForTest）；60 秒用 setChatReplyPushClockForTest 拨钟，不真等。
 *
 * 盯：
 *   R1  员工发一条文字：客户一的安卓（泰语）、苹果（英文）各收到一条，类别 chatReply、正文固定、页面地址 /m/messages；
 *       发送的返回和不推的那一次一模一样的形状
 *   R2  发图片、发带运单卡片的消息：同样的文字，不带原文、不带单号
 *   R3  60 秒内连发 5 条只推 1 次；59.999 秒还不推；满 60 秒再发又推 1 次
 *   R4  客户自己发：不给客户推，也不占掉那 60 秒；员工撤回：不推
 *   R5  客户一关掉「客服回复」：不推；货物状态的推送不受影响；打开后照常
 *   R6  发给客户二：只到客户二的手机；别的公司同一个编号的客户收不到
 *   R7  被拒绝的发送（空消息、没有这个客户、代理名下的客户、发太快、选的运单不是他的 = 没存下来）：不推，也不占掉那 60 秒
 *   R8  两位员工同时各发一条、十条同时发：只推 1 次
 *   R9  发推送的地方抛异常、一直不回、取手机清单出错：员工发消息照常成功，耗时没有明显变长，没有漏接的异常
 *   R10 浏览器系统通知没配置时手机推送照发；配置了两边各发各的（浏览器那条还是原来的内容）；任何一边出错另一边照发
 *   R11 发出的全部内容和全程日志里搜不到消息原文、员工编号和名字、客户名字、运单号；每条推送只有标题、正文、类别、页面地址
 *
 * 用法：npm run test:push-chat-reply-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";
import { makeFakeApnsKey, makeFakeServiceAccount } from "./push-test-fakes";

type Row = Record<string, any>;
type Auth = { userId: string; companyId: string; role: string; name: string; agentId: string | null };

const CO = "zz_chatpush_co";
const OTHER_CO = "zz_chatpush_other";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");
const PNG_1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const TH_BODY = "ฝ่ายบริการลูกค้าตอบกลับคุณแล้ว";
const EN_BODY = "Customer service has replied to you";
/** 消息原文、员工 / 客户的名字、运单号、品名：推送和日志里一个都不许出现 */
const SECRETS = /原文机密|员工真名|管理员真名|客户真名|zz_chatpush_staff|zz_chatpush_admin|DHZZCP|品名机密/;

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

  const tmpName = `zz_tmp_chatpush_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  const imagesDir = fs.mkdtempSync(path.join(os.tmpdir(), "zz-chatpush-img-"));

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
    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";
    process.env.IMAGES_DIR = imagesDir;
    // 浏览器系统通知：一开始没配置
    for (const n of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) delete process.env[n];
    for (const n of Object.keys(process.env)) if (n.startsWith("APP_PUSH_")) delete process.env[n];
    Object.assign(process.env, {
      APP_PUSH_FCM_SERVICE_ACCOUNT_B64: makeFakeServiceAccount().b64,
      APP_PUSH_APNS_TEAM_ID: "QGT4FY4CN3", APP_PUSH_APNS_KEY_ID: "ABC123DEFG", APP_PUSH_APNS_PRIVATE_KEY_B64: makeFakeApnsKey().b64,
      APP_PUSH_APNS_BUNDLE_ID: "com.doubleh.logistics", APP_PUSH_APNS_ENVIRONMENT: "production",
    });

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { BusinessError } = await import("../apps/api/src/modules/core/business-error");
    const svc = await import("../apps/api/src/modules/push-devices/service");
    const send = await import("../apps/api/src/modules/push-devices/send");
    const crp = await import("../apps/api/src/modules/push-devices/chat-reply-push");
    const webPush = await import("../apps/api/src/modules/cs-chat/push");
    type GatewayResult = import("../apps/api/src/modules/push-devices/message").PushGatewayResult;
    const db = prisma as any;

    const routes = new Map<string, Function>();
    const app: any = {};
    for (const m of ["get", "post", "put", "patch", "delete"]) app[m] = (p: string, h: Function) => routes.set(`${m.toUpperCase()} ${p}`, h);
    (await import("../apps/api/src/modules/cs-chat/routes")).registerCsChatRoutes(app);
    async function call(key: string, auth: Auth, body: Row = {}): Promise<{ status: number; data: any; message: string }> {
      const handler = routes.get(key);
      assert.ok(handler, `没有这个接口：${key}`);
      let status = 200; let raw: any;
      const res: any = { status(s: number) { status = s; return res; }, json(p: any) { raw = p; }, setHeader() {} };
      try { await handler({ body, query: {}, headers: {}, auth, path: key.split(" ")[1] }, res); }
      catch (e) { if (e instanceof BusinessError) { status = e.httpStatus; raw = { code: e.code, message: e.message }; } else throw e; }
      return { status, data: raw?.data, message: raw?.message ?? "" };
    }

    /* ---------- 替身 ---------- */
    type Call = { platform: "android" | "ios"; token: string; raw: string; title: string; body: string; category: string; path: string | undefined };
    const calls: Call[] = [];
    const allRaw: string[] = [];
    let reply: () => GatewayResult | Promise<GatewayResult> = () => ({ ok: true });
    const fakes = {
      android: async (_cfg: unknown, raw: string) => {
        const m = JSON.parse(raw).message;
        calls.push({ platform: "android" as const, token: m.token, raw, title: m.notification.title, body: m.notification.body, category: m.data.category, path: m.data.path });
        allRaw.push(raw);
        return reply();
      },
      ios: async (_cfg: unknown, token: string, raw: string) => {
        const j = JSON.parse(raw);
        calls.push({ platform: "ios" as const, token, raw, title: j.aps.alert.title, body: j.aps.alert.body, category: j.category, path: j.path });
        allRaw.push(raw);
        return reply();
      },
    };
    send.setPushGatewaysForTest(fakes);
    let now = Date.now();
    crp.setChatReplyPushClockForTest(() => now);
    /** 钟往后拨 61 秒：上一轮留下的 60 秒窗口过去了 */
    const nextWindow = () => { now += 61_000; };
    const settle = async () => { await send.waitForPushSendsForTest(); await webPush.waitForPushesForTest(); };
    const to = (token: string) => calls.filter((c) => c.token === token);

    /* ---------- 基础数据 ---------- */
    const mkUser = async (u: Auth) => {
      await db.user.create({ data: { id: u.userId, companyId: u.companyId, role: u.role, name: u.name, phone: `0${u.userId}`, status: "active", passwordHash: `zz-hash-${u.userId}`, agentId: u.agentId } });
      return u;
    };
    const client = (userId: string, companyId = CO, agentId: string | null = null): Auth => ({ userId, companyId, role: "client", name: `客户真名${userId}`, agentId });
    // 每位员工一分钟只能发 30 条：分给好几位员工发
    const staffSeq = { n: 0 };
    const mkStaff = () => mkUser({ userId: `zz_chatpush_staff${++staffSeq.n}`, companyId: CO, role: "staff", name: "员工真名小李", agentId: null });
    const STAFF = await mkStaff();
    const STAFF2 = await mkStaff();
    const ADMIN = await mkUser({ userId: "zz_chatpush_admin", companyId: CO, role: "admin", name: "管理员真名老王", agentId: null });
    const ONE = await mkUser(client("ZZCPONE"));
    const TWO = await mkUser(client("ZZCPTWO"));
    const NOPHONE = await mkUser(client("ZZCPNOPHONE"));
    const X_ONE = await mkUser(client("ZZCPONE2", OTHER_CO));
    await db.agent.create({ data: { id: "zz_chatpush_agent", companyId: CO, name: "测试代理", priceNormal: 100, priceInspection: 120, priceSensitive: 150 } });
    const AGENT_CLIENT = await mkUser(client("ZZCPAGC", CO, "zz_chatpush_agent"));

    const tokens: string[] = [];
    const androidToken = (label: string) => { const t = `zzchat-${label}:APA91b${randomBytes(120).toString("base64url")}`.slice(0, 152); tokens.push(t); return t; };
    const iosToken = () => { const t = randomBytes(32).toString("hex"); tokens.push(t); return t; };
    const reg = (c: Auth, platform: "android" | "ios", locale: "th" | "en", token: string) =>
      svc.registerPushDevice({ companyId: c.companyId, clientId: c.userId }, { platform, token, locale, appVersion: "1.1.0" });
    const ONE_AND = androidToken("one"), ONE_IOS = iosToken(), TWO_AND = androidToken("two"), X_AND = androidToken("x");
    await reg(ONE, "android", "th", ONE_AND);
    await reg(ONE, "ios", "en", ONE_IOS);
    await reg(TWO, "android", "th", TWO_AND);
    await reg(X_ONE, "android", "th", X_AND);

    const mkShipment = async (trackingNo: string, c: Auth): Promise<string> => {
      const orderId = `zz_cp_o_${trackingNo}`;
      await db.order.create({ data: {
        id: orderId, companyId: c.companyId, clientId: c.userId, warehouseId: "wh_yiwu", approvalStatus: "approved", itemName: "品名机密",
        productQuantity: 1, packageCount: 1, packageUnit: "box", transportMode: "sea", receiverNameTh: "x", receiverPhoneTh: "0", receiverAddressTh: "x",
      } });
      const id = `zz_cp_s_${trackingNo}`;
      await db.shipment.create({ data: { id, companyId: c.companyId, orderId, trackingNo, currentStatus: "inWarehouseCN", itemName: "品名机密", warehouseId: "wh_yiwu" } });
      return id;
    };
    const SHIP_ONE = await mkShipment("DHZZCP1001", ONE);
    const SHIP_TWO = await mkShipment("DHZZCP2001", TWO);

    /** 员工给客户发一条并等推送发完；返回接口的结果和这一次发出的推送 */
    const staffSend = async (staff: Auth, c: Auth, body: Row) => {
      calls.length = 0;
      const r = await call("POST /staff/chat/send", staff, { clientId: c.userId, ...body });
      await settle();
      return r;
    };
    const msgCount = (): Promise<number> => db.csMessage.count();

    say("\n【谁收到、收到什么】");
    await test("R1 员工发一条文字：安卓泰语、苹果英文各一条，类别 / 正文 / 页面地址都对；接口返回的样子和不推的那一次一样", async () => {
      assert.equal(webPush.currentPushConfig(), null, "这一段要在浏览器系统通知没配置的情况下跑");
      const r = await staffSend(STAFF, ONE, { content: "原文机密：您的货明天到" });
      assert.equal(r.status, 200, r.message);
      assert.equal(calls.length, 2);
      const [a] = to(ONE_AND), [i] = to(ONE_IOS);
      assert.deepEqual([a.title, a.body, a.category, a.path], ["Double H", TH_BODY, "chatReply", "/m/messages"]);
      assert.deepEqual([i.title, i.body, i.category, i.path], ["Double H", EN_BODY, "chatReply", "/m/messages"]);
      // 60 秒里再发一条：不推；两次的返回一个样（只有编号、时间、文字不同）
      const again = await staffSend(STAFF, ONE, { content: "原文机密：第二句" });
      assert.equal(again.status, 200);
      assert.equal(calls.length, 0);
      const shape = (m: Row) => ({ ...m, id: "", createdAt: "", content: "" });
      assert.deepEqual(shape(r.data.message), shape(again.data.message));
      assert.deepEqual(Object.keys(r.data), ["message"]);
      assert.deepEqual(r.data.message, {
        id: r.data.message.id, side: "cs", mine: true, senderLabel: "我", content: "原文机密：您的货明天到", imageUrl: null,
        createdAt: r.data.message.createdAt, recalled: false, ref: null,
      });
      // 管理员发的也一样推
      nextWindow();
      const byAdmin = await staffSend(ADMIN, ONE, { content: "原文机密：管理员回的" });
      assert.deepEqual([byAdmin.status, calls.length, to(ONE_AND)[0]?.body], [200, 2, TH_BODY]);
    });

    await test("R2 发图片、发带运单卡片的消息：同样的文字，不带原文、不带单号、不带图片地址", async () => {
      nextWindow();
      const img = await staffSend(STAFF, ONE, { image: { fileName: "原文机密.png", mime: "image/png", base64: PNG_1x1 } });
      assert.equal(img.status, 200, img.message);
      assert.ok(img.data.message.imageUrl, "图片没存下来");
      assert.deepEqual(calls.map((c) => [c.platform, c.body, c.category, c.path]).sort(), [["android", TH_BODY, "chatReply", "/m/messages"], ["ios", EN_BODY, "chatReply", "/m/messages"]]);
      for (const c of calls) assert.ok(!c.raw.includes(img.data.message.imageUrl) && !/\.png|image/.test(c.raw));
      nextWindow();
      const card = await staffSend(STAFF, ONE, { content: "原文机密：看这张单", ref: { type: "shipment", id: SHIP_ONE } });
      assert.equal(card.status, 200, card.message);
      assert.equal(card.data.message.ref.no, "DHZZCP1001");
      assert.deepEqual(calls.map((c) => [c.platform, c.body, c.category, c.path]).sort(), [["android", TH_BODY, "chatReply", "/m/messages"], ["ios", EN_BODY, "chatReply", "/m/messages"]]);
      for (const c of calls) assert.doesNotMatch(c.raw, SECRETS);
      // 只有卡片、没有文字的也一样
      nextWindow();
      const onlyCard = await staffSend(STAFF, ONE, { ref: { type: "shipment", id: SHIP_ONE } });
      assert.deepEqual([onlyCard.status, calls.length], [200, 2]);
      for (const c of calls) assert.doesNotMatch(c.raw, SECRETS);
    });

    say("\n【60 秒一次】");
    await test("R3 60 秒内连发 5 条只推 1 次；59.999 秒还不推；满 60 秒再发又推 1 次", async () => {
      const S3 = await mkStaff();
      nextWindow();
      const start = now;
      const before = await msgCount();
      let total = 0;
      for (let n = 1; n <= 5; n++) {
        const r = await staffSend(S3, ONE, { content: `原文机密：连发第 ${n} 条` });
        assert.equal(r.status, 200);
        total += calls.length;
        assert.equal(calls.length, n === 1 ? 2 : 0, `第 ${n} 条`);
        now += 5000;
      }
      assert.equal(total, 2, "五条只该推一次（两台手机各一条）");
      assert.equal(await msgCount(), before + 5, "五条消息都要存下来");
      now = start + 59_999;
      await staffSend(S3, ONE, { content: "原文机密：差一毫秒" });
      assert.equal(calls.length, 0);
      now = start + 60_000;
      await staffSend(S3, ONE, { content: "原文机密：过了 60 秒" });
      assert.equal(calls.length, 2);
      assert.deepEqual([to(ONE_AND).length, to(ONE_IOS).length], [1, 1]);
    });

    say("\n【不推的几种】");
    await test("R4 客户自己发：不推，也不占掉那 60 秒；员工撤回：不推", async () => {
      nextWindow();
      calls.length = 0;
      const mine = await call("POST /client/chat/send", ONE, { content: "原文机密：客户自己说的" });
      await settle();
      assert.deepEqual([mine.status, calls.length], [200, 0]);
      // 客户那一条没有占掉名额：员工马上回，照样推
      const r = await staffSend(STAFF, ONE, { content: "原文机密：发错了要撤回" });
      assert.deepEqual([r.status, calls.length], [200, 2]);
      // 撤回（钟拨过 60 秒，证明不推不是因为还在窗口里）
      nextWindow();
      calls.length = 0;
      const recalled = await call("POST /staff/chat/recall", STAFF, { clientId: ONE.userId, messageId: r.data.message.id });
      await settle();
      assert.equal(recalled.status, 200, recalled.message);
      assert.equal(recalled.data.message.recalled, true);
      assert.equal(calls.length, 0, "撤回也推了");
      // 客户撤回自己的也不推
      const clientRecall = await call("POST /client/chat/recall", ONE, { messageId: mine.data.message.id });
      await settle();
      assert.deepEqual([clientRecall.status, calls.length], [200, 0]);
      // 撤回没有占掉名额
      const after = await staffSend(STAFF, ONE, { content: "原文机密：重新发" });
      assert.deepEqual([after.status, calls.length], [200, 2]);
    });

    await test("R5 客户一关掉「客服回复」：不推；货物状态的推送不受影响；打开后照常", async () => {
      const S5 = await mkStaff();
      const owner = { companyId: CO, clientId: ONE.userId };
      await svc.updatePushPreferences(owner, { chatReply: false });
      try {
        nextWindow();
        const r = await staffSend(S5, ONE, { content: "原文机密：他关了这一类" });
        assert.deepEqual([r.status, calls.length], [200, 0]);
        // 货物状态那一类照常
        calls.length = 0;
        send.sendPushToClient({ ...owner, category: "shipmentStatus", th: { title: "Double H", body: "th" }, en: { title: "Double H", body: "en" }, path: "/m/notifications" });
        await settle();
        assert.deepEqual(calls.map((c) => c.category), ["shipmentStatus", "shipmentStatus"]);
        // 客户二没关：照常收
        const other = await staffSend(S5, TWO, { content: "原文机密：给客户二" });
        assert.deepEqual([other.status, calls.length, to(TWO_AND).length], [200, 1, 1]);
      } finally {
        await svc.updatePushPreferences(owner, { chatReply: true });
      }
      assert.deepEqual(await svc.getPushPreferences(owner), { shipmentStatus: true, chatReply: true, newArrivals: false });
      nextWindow();
      const back = await staffSend(S5, ONE, { content: "原文机密：他又打开了" });
      assert.deepEqual([back.status, calls.length], [200, 2]);
    });

    await test("R6 发给客户二：只到客户二的手机，客户一和别的公司的客户收不到；没登记手机的客户：发送照常、什么都不推", async () => {
      nextWindow();
      const r = await staffSend(STAFF2, TWO, { content: "原文机密：只给客户二", ref: { type: "shipment", id: SHIP_TWO } });
      assert.equal(r.status, 200, r.message);
      assert.deepEqual(calls.map((c) => [c.token, c.body]), [[TWO_AND, TH_BODY]]);
      assert.deepEqual([to(ONE_AND).length, to(ONE_IOS).length, to(X_AND).length], [0, 0, 0]);
      // 客户二刚推过，不影响客户一
      const one = await staffSend(STAFF2, ONE, { content: "原文机密：给客户一" });
      assert.deepEqual([one.status, calls.length, to(TWO_AND).length, to(X_AND).length], [200, 2, 0, 0]);
      const none = await staffSend(STAFF2, NOPHONE, { content: "原文机密：他没装 App" });
      assert.deepEqual([none.status, calls.length], [200, 0]);
    });

    await test("R7 被拒绝的发送（空消息、没有这个客户、代理名下的、运单不是他的、发太快）：不推、没存下来，也不占掉那 60 秒", async () => {
      nextWindow();
      const before = await msgCount();
      const empty = await staffSend(STAFF2, ONE, { content: "   " });
      assert.deepEqual([empty.status, calls.length], [400, 0]);
      const nobody = await staffSend(STAFF2, client("ZZCPNOBODY"), { content: "原文机密：查无此人" });
      assert.deepEqual([nobody.status, calls.length], [404, 0]);
      const otherCo = await staffSend(STAFF2, X_ONE, { content: "原文机密：别家公司的客户" });
      assert.deepEqual([otherCo.status, calls.length], [404, 0]);
      const agentClient = await staffSend(STAFF2, AGENT_CLIENT, { content: "原文机密：代理名下的" });
      assert.deepEqual([agentClient.status, calls.length], [400, 0]);
      // 进了事务才失败、没存下来：选了客户二的运单发给客户一
      const wrongRef = await staffSend(STAFF2, ONE, { content: "原文机密：选错单", ref: { type: "shipment", id: SHIP_TWO } });
      assert.deepEqual([wrongRef.status, calls.length], [404, 0]);
      // 发太快：这位员工一分钟 30 条，第 31 条被拦
      const FAST = await mkStaff();
      let pushedTimes = 0;
      for (let n = 1; n <= 30; n++) {
        const r = await staffSend(FAST, NOPHONE, { content: `原文机密：刷第 ${n} 条` });
        assert.equal(r.status, 200, `第 ${n} 条：${r.message}`);
        pushedTimes += calls.length;
      }
      const limited = await staffSend(FAST, ONE, { content: "原文机密：第 31 条" });
      assert.deepEqual([limited.status, calls.length, pushedTimes], [429, 0, 0]);
      assert.equal(await msgCount(), before + 30, "被拒绝的不该存下来");
      // 上面几次被拒绝的都没占掉客户一的名额：正常发一条照样推
      const good = await staffSend(STAFF2, ONE, { content: "原文机密：这条是好的" });
      assert.deepEqual([good.status, calls.length], [200, 2]);
    });

    say("\n【同时发】");
    await test("R8 两位员工同时给客户一各发一条：只推 1 次；十条同时发也只推 1 次，十条都存下来", async () => {
      nextWindow();
      calls.length = 0;
      const pair = await Promise.all([
        call("POST /staff/chat/send", STAFF, { clientId: ONE.userId, content: "原文机密：员工甲同时发" }),
        call("POST /staff/chat/send", STAFF2, { clientId: ONE.userId, content: "原文机密：员工乙同时发" }),
      ]);
      await settle();
      assert.deepEqual(pair.map((r) => r.status), [200, 200]);
      assert.deepEqual([calls.length, to(ONE_AND).length, to(ONE_IOS).length], [2, 1, 1]);

      nextWindow();
      calls.length = 0;
      const before = await msgCount();
      const crew = [STAFF, STAFF2, ADMIN, await mkStaff(), await mkStaff()];
      const burst = await Promise.all(Array.from({ length: 10 }, (_, n) => call("POST /staff/chat/send", crew[n % crew.length], { clientId: ONE.userId, content: `原文机密：一起发 ${n}` })));
      await settle();
      assert.deepEqual(burst.map((r) => r.status), Array(10).fill(200));
      assert.equal(await msgCount(), before + 10);
      assert.deepEqual([calls.length, to(ONE_AND).length, to(ONE_IOS).length], [2, 1, 1]);
    });

    say("\n【出错不拖累客服】");
    await test("R9 发推送的地方抛异常、一直不回、取手机清单出错：员工发消息照常成功、不变慢，没有漏接的异常", async () => {
      const S = await mkStaff();
      const timed = async (content: string) => {
        calls.length = 0;
        const t0 = performance.now();
        const r = await call("POST /staff/chat/send", S, { clientId: ONE.userId, content });
        return { r, ms: performance.now() - t0 };
      };
      // 先量正常的：这一条在窗口里、不推
      nextWindow();
      await staffSend(S, ONE, { content: "原文机密：热身" });
      const baseline: number[] = [];
      for (let n = 0; n < 3; n++) baseline.push((await timed(`原文机密：不推的 ${n}`)).ms);
      await settle();
      const normal = Math.max(...baseline);
      const limit = Math.max(1500, normal * 20);

      // ① 替身抛异常（同步抛、异步抛各一家）
      send.setPushGatewaysForTest({
        android: () => { calls.push({ platform: "android", token: "", raw: "", title: "", body: "", category: "", path: undefined }); throw new Error("boom 原文机密"); },
        ios: async () => { calls.push({ platform: "ios", token: "", raw: "", title: "", body: "", category: "", path: undefined }); throw new Error("boom 原文机密"); },
      });
      nextWindow();
      const thrown = await timed("原文机密：替身会抛异常");
      assert.equal(thrown.r.status, 200, thrown.r.message);
      assert.ok(thrown.ms < limit, `抛异常时发消息用了 ${Math.round(thrown.ms)} 毫秒（平时最多 ${Math.round(normal)}）`);
      await settle();
      assert.equal(calls.length, 2, "替身没被调到，这一段等于没测");

      // ② 替身一直不回：发消息马上返回；总时限到了发送那边自己收场
      let hung = 0;
      send.setPushGatewaysForTest({
        android: () => { hung++; return new Promise<GatewayResult>(() => { /* 永远不回 */ }); },
        ios: () => { hung++; return new Promise<GatewayResult>(() => { /* 永远不回 */ }); },
      }, { guardMs: 2000 });
      nextWindow();
      const stuck = await timed("原文机密：替身一直不回");
      assert.equal(stuck.r.status, 200, stuck.r.message);
      assert.ok(stuck.ms < 1500, `不回时发消息用了 ${Math.round(stuck.ms)} 毫秒 —— 在等推送`);
      // 推送还挂着的时候，别的员工照常发、照常撤回
      const meanwhile = await call("POST /staff/chat/send", STAFF2, { clientId: ONE.userId, content: "原文机密：推送还挂着" });
      assert.equal(meanwhile.status, 200);
      assert.equal((await call("POST /staff/chat/recall", STAFF2, { clientId: ONE.userId, messageId: meanwhile.data.message.id })).status, 200);
      await settle();
      assert.equal(hung, 2, "替身没被调到，这一段等于没测");

      // ③ 取手机清单就出错（把登记表暂时改个名字）
      send.setPushGatewaysForTest(fakes);
      await db.$executeRawUnsafe(`ALTER TABLE push_devices RENAME TO push_devices_zz_away`);
      try {
        nextWindow();
        const broken = await timed("原文机密：取清单会出错");
        assert.equal(broken.r.status, 200, broken.r.message);
        assert.ok(broken.ms < limit);
        await settle();
        assert.equal(calls.length, 0);
        assert.ok(logLines.some((l) => l.includes("手机推送出错")), "取清单出错没记日志，这一段等于没测");
      } finally {
        await db.$executeRawUnsafe(`ALTER TABLE push_devices_zz_away RENAME TO push_devices`);
      }
      // 恢复以后照常
      nextWindow();
      const ok = await staffSend(S, ONE, { content: "原文机密：恢复了" });
      assert.deepEqual([ok.status, calls.length], [200, 2]);
      assert.deepEqual(unhandled, []);
    });

    say("\n【和浏览器系统通知互不影响】");
    await test("R10 浏览器通知没配置时手机推送照发（上面全是）；配置了两边各发各的、浏览器那条内容没变；一边出错另一边照发", async () => {
      const webSent: Array<{ endpoint: string; payload: Row }> = [];
      let webFails = false;
      const S10 = await mkStaff();
      const cfg = { publicKey: "BPubKeyForTest", privateKey: "priv", subject: "mailto:test@example.com" };
      webPush.setPushSenderForTest(async (t, payload) => {
        if (webFails) throw new Error("web push down");
        webSent.push({ endpoint: t.endpoint, payload: JSON.parse(payload) });
        return { statusCode: 201 };
      }, cfg);
      try {
        const endpoint = "https://fcm.googleapis.com/fcm/send/zzchatpush-one";
        const sub = await call("POST /client/chat/push/subscribe", ONE, { endpoint, keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } });
        assert.equal(sub.status, 200, sub.message);
        // 两边都发：浏览器那条还是原来的标题 + 消息摘要，手机那条是固定文字
        nextWindow();
        const both = await staffSend(S10, ONE, { content: "浏览器摘要照旧" });
        assert.equal(both.status, 200);
        assert.deepEqual(webSent, [{ endpoint, payload: { title: "客服给你发来消息", body: "浏览器摘要照旧", url: "/client/chat", tag: "cs-self" } }]);
        assert.deepEqual(calls.map((c) => [c.platform, c.body]).sort(), [["android", TH_BODY], ["ios", EN_BODY]]);
        // 60 秒里第二条：浏览器照常每条都发（它原来就是这样），手机不再推
        webSent.length = 0;
        const second = await staffSend(S10, ONE, { content: "浏览器第二条" });
        assert.deepEqual([second.status, webSent.length, webSent[0]?.payload.body, calls.length], [200, 1, "浏览器第二条", 0]);
        // 撤回：浏览器照常换掉通知栏那条，手机不推
        webSent.length = 0;
        calls.length = 0;
        assert.equal((await call("POST /staff/chat/recall", S10, { clientId: ONE.userId, messageId: second.data.message.id })).status, 200);
        await settle();
        assert.deepEqual([webSent.map((w) => [(w.payload as Row).body, (w.payload as Row).silent]), calls.length], [[["撤回了一条消息", true]], 0]);
        // 客户发：浏览器那套照旧发给员工（这里没有员工订阅，所以 0 条），手机不推
        webSent.length = 0;
        assert.equal((await call("POST /client/chat/send", ONE, { content: "客户说话" })).status, 200);
        await settle();
        assert.deepEqual([webSent.length, calls.length], [0, 0]);
        // 浏览器那边出错：手机照发
        webFails = true;
        nextWindow();
        const webDown = await staffSend(S10, ONE, { content: "浏览器那边坏了" });
        assert.deepEqual([webDown.status, webSent.length, calls.length], [200, 0, 2]);
        webFails = false;
        // 手机那边出错：浏览器照发
        reply = () => { throw new Error("fcm down"); };
        nextWindow();
        const mobileDown = await staffSend(S10, ONE, { content: "手机那边坏了" });
        assert.deepEqual([mobileDown.status, webSent.map((w) => w.payload.body)], [200, ["手机那边坏了"]]);
        reply = () => ({ ok: true });
        // 手机那一类关掉：浏览器照发
        webSent.length = 0;
        await svc.updatePushPreferences({ companyId: CO, clientId: ONE.userId }, { chatReply: false });
        nextWindow();
        const off = await staffSend(S10, ONE, { content: "手机关了这一类" });
        assert.deepEqual([off.status, webSent.length, calls.length], [200, 1, 0]);
        await svc.updatePushPreferences({ companyId: CO, clientId: ONE.userId }, { chatReply: true });
      } finally {
        reply = () => ({ ok: true });
        webPush.setPushSenderForTest(null);
      }
      // 换回没配置：手机照发
      assert.equal(webPush.currentPushConfig(), null);
      nextWindow();
      const noWeb = await staffSend(STAFF2, ONE, { content: "原文机密：浏览器没配置" });
      assert.deepEqual([noWeb.status, calls.length], [200, 2]);
      assert.deepEqual(unhandled, []);
    });

    say("\n【保密】");
    await test("R11 发出的全部内容和全程日志：搜不到消息原文、员工编号和名字、客户名字、运单号；每条只有标题、正文、类别、页面地址", async () => {
      const chat = allRaw.filter((raw) => raw.includes("chatReply"));
      assert.ok(chat.length >= 30 && logLines.length >= 15, `样本太少：推送 ${chat.length} 条、日志 ${logLines.length} 行`);
      const logs = logLines.join("\n");
      assert.doesNotMatch(allRaw.join("\n"), SECRETS);
      assert.doesNotMatch(logs, SECRETS);
      assert.doesNotMatch(logs, /ฝ่ายบริการ|Customer service has replied|浏览器摘要|员工真名|senderName/);
      for (const t of tokens) assert.ok(!logs.includes(t.slice(0, 16)), "日志里带出了推送地址");
      for (const raw of chat) {
        const j = JSON.parse(raw);
        if (j.message) {
          assert.deepEqual([Object.keys(j.message.notification), Object.keys(j.message.data)], [["title", "body"], ["category", "path"]]);
          assert.deepEqual([j.message.notification.title, j.message.notification.body, j.message.data.path], ["Double H", TH_BODY, "/m/messages"]);
        } else {
          assert.deepEqual(Object.keys(j), ["aps", "category", "path"]);
          assert.deepEqual([j.aps.alert.title, j.aps.alert.body, j.path], ["Double H", EN_BODY, "/m/messages"]);
        }
      }
      // 手机推送的日志只有这几样
      const pushLogs = logLines.filter((l) => /^.*手机推送 \{/.test(l) && l.includes('"chatReply"'));
      assert.ok(pushLogs.length >= 10);
      for (const l of pushLogs) assert.deepEqual(Object.keys(JSON.parse(l.slice(l.indexOf("{")))), ["module", "clientId", "category", "android", "ios"]);
      assert.deepEqual(unhandled, []);
    });

    crp.setChatReplyPushClockForTest(null);
    crp.resetChatReplyPushForTest();
    send.setPushGatewaysForTest(null);
    await prisma.$disconnect();
  } finally {
    Object.assign(console, origConsole);
    process.off("unhandledRejection", onUnhandled);
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${tmpName}" WITH (FORCE)`);
    await admin.$disconnect();
    fs.rmSync(imagesDir, { recursive: true, force: true });
  }

  console.log(`\n通过 ${passes}，失败 ${failures}`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
