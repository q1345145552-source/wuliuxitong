/**
 * Double H App 手机推送：货物状态推送的定时检查（2026-12-12，手机推送第 53 轮）—— 真 PostgreSQL。
 * 不连库的那一半（文字、状态名共用、页面地址、开关、接线、三处表结构一致）在 test-push-shipment-status.ts。
 *
 * 临时建一个空库（db push 刷成设计图的样子，时区故意设成曼谷），跑完整库删掉；只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。
 * 两家的发送用替身（setPushGatewaysForTest）；检查用 runShipmentStatusPushOnce 手动触发，不等定时器。
 *
 * 盯：
 *   S1  第一次上线：库里已有的 20 条（外加一条未来的）只记不推；25 小时前的不记
 *   S2  一条「派送中」：发一条，类别、泰语 / 英文正文、页面地址都对；再查不重复；两家都没配置时只记不发、配置好了不补发
 *   S3  不在七步里的不发；25 小时前的不发；未来的到点前不发、到点后发一次
 *   S4  拆了两个子单：两个子单各发一条、页面地址是父单的、父单那条不发；子单以前有过这一步，父单后来补记也不发
 *   S5  整柜的、没审核通过的不发（照样记成已处理，审核通过以后也不补发）
 *   S6  同一位客户 3 条逐条发，4 条、5 条合成一条汇总
 *   S7  没登记手机 / 关了这一类时出现的记录，以后登记了 / 打开了也不补发
 *   S8  客户二的货只到客户二的手机；别的公司不串；公司对不上的记录不发
 *   S9  取数据出错、发送出错：不抛、后台别的接口照常、下一次检查照常
 *   S10 一次 500 条 / 50 位客户：跑得完，每条只处理一次；一次发不完的客户整位留给下一次
 *   S11 两次检查同时开始：每条只发一次；不模拟重叠时第二次直接返回 busy
 *   S12 用配置关掉：不检查不发；重新打开不补发关掉期间的
 *   S13 处理过 7 天以上的被清掉；状态记录还在 24 小时窗口里的不清、不重发；「已经开始接管」那一行不清
 *   S14 停下来以后不再检查
 *   S15 发出的内容和日志里搜不到员工备注、内部备注、柜号、下一站、操作人、品名、客户名字；日志里没有运单号和正文
 *
 * 用法：npm run test:push-shipment-status-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";
import { makeFakeApnsKey, makeFakeServiceAccount } from "./push-test-fakes";

type Row = Record<string, any>;

const CO = "zz_shippush_co";
const OTHER_CO = "zz_shippush_other";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const SECRETS = /员工备注|内部备注|MSKU1234567|泰国边境|测试员工|品名机密|客户名字|订单备注/;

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

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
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

  const tmpName = `zz_tmp_shippush_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  // 连接的时区故意不是 UTC：代码里的时间比较不能跟着连接的时区走
  await admin.$executeRawUnsafe(`ALTER DATABASE "${tmpName}" SET timezone TO 'Asia/Bangkok'`);

  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);

  try {
    const push = runPrisma(["db", "push", `--schema=${SCHEMA}`, "--skip-generate"], tmpUrl);
    assert.equal(push.code, 0, `临时库建结构失败：${push.out.slice(-400)}`);
    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";

    const account = makeFakeServiceAccount();
    const apnsKey = makeFakeApnsKey();
    const PUSH_ENV: Record<string, string> = {
      APP_PUSH_FCM_SERVICE_ACCOUNT_B64: account.b64,
      APP_PUSH_APNS_TEAM_ID: "QGT4FY4CN3", APP_PUSH_APNS_KEY_ID: "ABC123DEFG", APP_PUSH_APNS_PRIVATE_KEY_B64: apnsKey.b64,
      APP_PUSH_APNS_BUNDLE_ID: "com.doubleh.logistics", APP_PUSH_APNS_ENVIRONMENT: "production",
    };
    const configure = (on: boolean) => {
      for (const n of Object.keys(PUSH_ENV)) delete process.env[n];
      if (on) Object.assign(process.env, PUSH_ENV);
    };
    configure(true);
    delete process.env.APP_PUSH_SHIPMENT_STATUS;

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { createApp } = await import("../apps/api/src/server");
    const { registerPushDeviceRoutes } = await import("../apps/api/src/modules/push-devices/routes");
    const svc = await import("../apps/api/src/modules/push-devices/service");
    const send = await import("../apps/api/src/modules/push-devices/send");
    const ssp = await import("../apps/api/src/modules/push-devices/shipment-status-push");
    const { signAuthToken } = await import("../apps/api/src/modules/auth/token");
    type GatewayResult = import("../apps/api/src/modules/push-devices/message").PushGatewayResult;
    const db = prisma as any;
    const words = JSON.parse(fs.readFileSync(path.join(ROOT, "apps/web/src/app/m/messages.json"), "utf8")) as Record<"th" | "en", Record<string, string>>;

    /* ---------- 替身 ---------- */
    type Call = { platform: "android" | "ios"; token: string; raw: string; title: string; body: string; category: string; path: string | undefined };
    const calls: Call[] = [];
    let reply: () => GatewayResult | Promise<GatewayResult> = () => ({ ok: true });
    send.setPushGatewaysForTest({
      android: async (_cfg, raw) => {
        const m = JSON.parse(raw).message;
        calls.push({ platform: "android", token: m.token, raw, title: m.notification.title, body: m.notification.body, category: m.data.category, path: m.data.path });
        return reply();
      },
      ios: async (_cfg, token, raw) => {
        const j = JSON.parse(raw);
        calls.push({ platform: "ios", token, raw, title: j.aps.alert.title, body: j.aps.alert.body, category: j.category, path: j.path });
        return reply();
      },
    });
    const allRaw: string[] = [];
    /** 检查一次并等推送发完；返回这一次的结果和这一次发出的推送 */
    const tick = async (options?: { now?: Date; allowOverlap?: boolean; forceClean?: boolean }) => {
      calls.length = 0;
      const r = await ssp.runShipmentStatusPushOnce(options);
      await send.waitForPushSendsForTest();
      allRaw.push(...calls.map((c) => c.raw));
      return r;
    };
    const to = (token: string) => calls.filter((c) => c.token === token);
    const markCount = (): Promise<number> => db.pushStatusLogMark.count({ where: { statusLogId: { not: ssp.SHIPMENT_PUSH_STARTED_ROW } } });
    const marked = async (id: string): Promise<boolean> => (await db.pushStatusLogMark.count({ where: { statusLogId: id } })) === 1;

    /* ---------- 基础数据 ---------- */
    const hashes = new Map<string, string>();
    const mkClient = async (id: string, companyId = CO) => {
      hashes.set(id, `zz-hash-${id}-1`);
      await db.user.create({ data: { id, companyId, role: "client", name: `客户名字${id}`, phone: `0${id}`, status: "active", passwordHash: hashes.get(id) } });
    };
    let seq = 0;
    const mkOrder = async (clientId: string, options: { companyId?: string; approvalStatus?: string } = {}): Promise<string> => {
      const id = `zz_sp_o_${++seq}`;
      await db.order.create({ data: {
        id, companyId: options.companyId ?? CO, clientId, warehouseId: "wh_yiwu", approvalStatus: options.approvalStatus ?? "approved", itemName: "品名机密",
        productQuantity: 1, packageCount: 1, packageUnit: "box", transportMode: "sea", receiverNameTh: "客户名字收件人", receiverPhoneTh: "0", receiverAddressTh: "x",
      } });
      return id;
    };
    const shipmentIds = new Map<string, { id: string; companyId: string }>();
    const mkShipment = async (trackingNo: string, clientId: string, options: { companyId?: string; approvalStatus?: string; orderId?: string; parent?: string } = {}): Promise<string> => {
      const companyId = options.companyId ?? CO;
      const orderId = options.orderId ?? await mkOrder(clientId, options);
      const id = `zz_sp_s_${++seq}`;
      await db.shipment.create({ data: {
        id, companyId, orderId, trackingNo, parentTrackingNo: options.parent ?? null, currentStatus: "created", itemName: "品名机密",
        warehouseId: "wh_yiwu", remark: "订单备注 内部备注", containerNo: "MSKU1234567",
      } });
      shipmentIds.set(trackingNo, { id, companyId });
      return orderId;
    };
    const addLog = async (trackingNo: string, toStatus: string, changedAt: Date = new Date(), companyId?: string): Promise<string> => {
      const s = shipmentIds.get(trackingNo)!;
      const id = `zz_sp_l_${++seq}`;
      await db.statusLog.create({ data: {
        id, companyId: companyId ?? s.companyId, shipmentId: s.id, operatorId: "zz_staff", operatorRole: "staff", operatorName: "测试员工",
        fromStatus: "created", toStatus, remark: "员工备注：内部备注 柜号 MSKU1234567", nextStop: "泰国边境", changedAt,
      } });
      return id;
    };
    const tokens: string[] = [];
    const androidToken = (label: string) => { const t = `zzship-${label}:APA91b${randomBytes(120).toString("base64url")}`.slice(0, 152); tokens.push(t); return t; };
    const iosToken = () => { const t = randomBytes(32).toString("hex"); tokens.push(t); return t; };
    const reg = (clientId: string, platform: "android" | "ios", locale: "th" | "en", token: string, companyId = CO) =>
      svc.registerPushDevice({ companyId, clientId }, { platform, token, locale, appVersion: "1.1.0" });

    const ONE = "ZZSPONE", TWO = "ZZSPTWO", THREE = "ZZSPTHREE", FOUR = "ZZSPFOUR", X = "ZZSPX";
    for (const id of [ONE, TWO, THREE, FOUR]) await mkClient(id);
    await mkClient(X, OTHER_CO);
    const ONE_AND = androidToken("one"), ONE_IOS = iosToken(), TWO_AND = androidToken("two"), X_AND = androidToken("x"), FOUR_AND = androidToken("four");
    await reg(ONE, "android", "th", ONE_AND);
    await reg(ONE, "ios", "en", ONE_IOS);
    await reg(TWO, "android", "th", TWO_AND);
    await reg(X, "android", "th", X_AND, OTHER_CO);
    await reg(FOUR, "android", "th", FOUR_AND);
    for (let i = 1; i <= 30; i++) await mkShipment(`DHZZS1${String(i).padStart(3, "0")}`, ONE);
    await mkShipment("DHZZS2001", TWO);
    await mkShipment("DHZZS3001", THREE);
    await mkShipment("DHZZS4001", FOUR);
    await mkShipment("DHZZSX001", X, { companyId: OTHER_CO });
    const no = (i: number) => `DHZZS1${String(i).padStart(3, "0")}`;

    say("\n【第一次上线】");
    let futureAtLaunch = "";
    await test("S1 库里已有 20 条最近 24 小时的 + 1 条未来的：第一次检查一条都不发，全部记成已处理；25 小时前的不记；到点也不补发", async () => {
      const old: string[] = [];
      for (let i = 1; i <= 20; i++) old.push(await addLog(no(i), "departed", new Date(Date.now() - i * HOUR)));
      futureAtLaunch = await addLog(no(21), "departed", new Date(Date.now() + 2 * HOUR));
      const stale = await addLog(no(22), "departed", new Date(Date.now() - 25 * HOUR));
      const r = await tick();
      assert.deepEqual([r.mode, r.handled, r.messages, calls.length], ["baseline", 21, 0, 0]);
      for (const id of [...old, futureAtLaunch]) assert.ok(await marked(id), `${id} 没记成已处理`);
      assert.equal(await marked(stale), false);
      assert.ok(await marked(ssp.SHIPMENT_PUSH_STARTED_ROW));
      const again = await tick();
      assert.deepEqual([again.mode, again.handled, again.messages, calls.length], ["normal", 0, 0, 0]);
      // 上线那一刻就在库里的未来记录：到点了也不推
      const later = await tick({ now: new Date(Date.now() + 3 * HOUR) });
      assert.deepEqual([later.mode, later.messages, calls.length], ["normal", 0, 0]);
    });

    await test("内部纠错产生的入库记录不发手机推送", async () => {
      const id = await addLog(no(1), "inWarehouseCN");
      await db.statusLog.update({ where: { id }, data: { internalCorrection: true } });
      const r = await tick();
      assert.equal(r.messages, 0); assert.equal(calls.length, 0);
    });

    say("\n【一条一条推】");
    await test("S2 一条「派送中」：安卓泰语、苹果英文各一条，类别 / 正文 / 页面地址都对；再查不重复；没配置通道时只记不发、配好了不补发", async () => {
      const id = await addLog(no(1), "outForDelivery");
      const r = await tick();
      assert.deepEqual([r.mode, r.handled, r.messages, r.merged, r.clients], ["normal", 1, 1, 0, 1]);
      assert.equal(calls.length, 2);
      const [a] = to(ONE_AND), [i] = to(ONE_IOS);
      // 状态名和通知页显示的一字不差（通知页用的词条：outForDelivery → statusOutForDelivery）
      assert.equal(words.th.statusOutForDelivery, "กำลังนำส่ง");
      assert.deepEqual([a.title, a.body, a.category, a.path], ["Double H", `พัสดุ ${no(1)} : ${words.th.statusOutForDelivery}`, "shipmentStatus", `/m/orders/${no(1)}`]);
      assert.deepEqual([i.title, i.body, i.category, i.path], ["Double H", `Shipment ${no(1)}: ${words.en.statusOutForDelivery}`, "shipmentStatus", `/m/orders/${no(1)}`]);
      assert.ok(await marked(id));
      for (let n = 0; n < 3; n++) { const again = await tick(); assert.deepEqual([again.handled, again.messages, calls.length], [0, 0, 0]); }
      // 等于后台重启：内存里的状态清掉再查，靠库里的记录照样不重发
      ssp.resetShipmentStatusPushForTest();
      const afterRestart = await tick();
      assert.deepEqual([afterRestart.mode, afterRestart.handled, calls.length], ["normal", 0, 0]);
      // 两家都没配置
      configure(false);
      const quiet = await addLog(no(2), "delivered");
      const off = await tick();
      assert.deepEqual([off.mode, off.handled, off.messages, calls.length], ["normal", 1, 1, 0]);
      assert.ok(await marked(quiet));
      configure(true);
      const on = await tick();
      assert.deepEqual([on.handled, calls.length], [0, 0]);
    });

    await test("S3 不在七步里的不发；25 小时前的不发也不记；未来的到点前不发不记，到点后发一次，之后不再发", async () => {
      for (const status of ["customsTH", "loaded", "arrivedPort", "unloading", "exception"]) await addLog(no(3), status);
      const stale = await addLog(no(3), "delivered", new Date(Date.now() - 25 * HOUR));
      const future = await addLog(no(3), "inWarehouseTH", new Date(Date.now() + 2 * HOUR));
      const before = await markCount();
      const r = await tick();
      assert.deepEqual([r.handled, r.messages, calls.length], [0, 0, 0]);
      assert.equal(await markCount(), before);
      assert.deepEqual([await marked(stale), await marked(future)], [false, false]);
      const due = await tick({ now: new Date(Date.now() + 3 * HOUR) });
      assert.deepEqual([due.handled, due.messages], [1, 1]);
      assert.equal(to(ONE_AND)[0].body, `พัสดุ ${no(3)} : ${words.th.arrived}`);
      assert.ok(await marked(future));
      const again = await tick({ now: new Date(Date.now() + 4 * HOUR) });
      assert.deepEqual([again.handled, calls.length], [0, 0]);
      // 七步每一步的叫法都跟通知页的词条一样
      const keys: Record<string, string> = { inWarehouseCN: "statusInWarehouseCN", departed: "statusDeparted", inVietnam: "statusInVietnam", customsCleared: "statusCustomsCleared", inWarehouseTH: "arrived", outForDelivery: "statusOutForDelivery", delivered: "delivered" };
      for (const [status, key] of Object.entries(keys)) {
        await addLog(no(4), status);
        await tick();
        assert.deepEqual([to(ONE_AND)[0].body, to(ONE_IOS)[0].body], [`พัสดุ ${no(4)} : ${words.th[key]}`, `Shipment ${no(4)}: ${words.en[key]}`], status);
      }
    });

    say("\n【哪些货不推】");
    await test("S4 拆了两个子单：两个子单各一条、页面地址是父单的、父单那条不发；子单有过这一步，父单后来补记也不发；父单独有的步骤照发", async () => {
      const orderId = await mkShipment("DHZZSP", ONE);
      await mkShipment("DHZZSP-1", ONE, { orderId, parent: "DHZZSP" });
      await mkShipment("DHZZSP-2", ONE, { orderId, parent: "DHZZSP" });
      const ids = [await addLog("DHZZSP", "departed"), await addLog("DHZZSP-1", "departed"), await addLog("DHZZSP-2", "departed")];
      const r = await tick();
      assert.deepEqual([r.handled, r.messages], [3, 2]);
      assert.deepEqual(to(ONE_AND).map((c) => [c.body, c.path]).sort(), [
        [`พัสดุ DHZZSP-1 : ${words.th.statusDeparted}`, "/m/orders/DHZZSP"], [`พัสดุ DHZZSP-2 : ${words.th.statusDeparted}`, "/m/orders/DHZZSP"],
      ]);
      for (const id of ids) assert.ok(await marked(id));
      // 父单后来补记同一步
      await addLog("DHZZSP", "departed");
      const late = await tick();
      assert.deepEqual([late.handled, late.messages, calls.length], [1, 0, 0]);
      // 父单独有的步骤
      await addLog("DHZZSP", "inWarehouseCN");
      const own = await tick();
      assert.deepEqual([own.messages, to(ONE_AND)[0].path, to(ONE_AND)[0].body], [1, "/m/orders/DHZZSP", `พัสดุ DHZZSP : ${words.th.statusInWarehouseCN}`]);
    });

    await test("S5 整柜的单（连同它同一张订单的子单）、待审核 / 被驳回的单：不发，照样记成已处理；后来审核通过也不补发", async () => {
      const fclOrder = await mkShipment("DHZZSFCL", ONE);
      await mkShipment("DHZZSFCL-1", ONE, { orderId: fclOrder, parent: "DHZZSFCL" });
      const ctr = await db.container.create({ data: { companyId: CO, containerNo: "MSKU1234567", containerType: "40HQ", currentStatus: "LOADING", transportMode: "sea", isFcl: true } });
      await db.shipmentContainerItem.create({ data: { shipmentId: shipmentIds.get("DHZZSFCL")!.id, containerId: ctr.id, loadedVolumeM3: 1, loadedPieceCount: 1 } });
      const pendingOrder = await mkShipment("DHZZSPEND", ONE, { approvalStatus: "pending" });
      await mkShipment("DHZZSREJ", ONE, { approvalStatus: "rejected" });
      const ids = [await addLog("DHZZSFCL", "departed"), await addLog("DHZZSFCL-1", "departed"), await addLog("DHZZSPEND", "departed"), await addLog("DHZZSREJ", "departed")];
      const r = await tick();
      assert.deepEqual([r.handled, r.messages, calls.length], [4, 0, 0]);
      for (const id of ids) assert.ok(await marked(id));
      await db.order.update({ where: { id: pendingOrder }, data: { approvalStatus: "approved" } });
      const after = await tick();
      assert.deepEqual([after.handled, calls.length], [0, 0]);
      // 审核通过以后新出现的照发；shipped / received 的单也算数
      await addLog("DHZZSPEND", "inVietnam");
      await mkShipment("DHZZSSHIP", ONE, { approvalStatus: "shipped" });
      await mkShipment("DHZZSRECV", ONE, { approvalStatus: "received" });
      await addLog("DHZZSSHIP", "inWarehouseCN");
      await addLog("DHZZSRECV", "inWarehouseCN");
      const ok = await tick();
      assert.deepEqual([ok.messages, to(ONE_AND).length], [3, 3]);
    });

    say("\n【一次好几票】");
    await test("S6 同一位客户一次 3 条：逐条发 3 条（按发生先后）；4 条、5 条：只发 1 条汇总，数量对，页面地址是通知页", async () => {
      const t0 = Date.now() - 5000;
      await addLog(no(7), "departed", new Date(t0 + 2000));
      await addLog(no(5), "departed", new Date(t0));
      await addLog(no(6), "departed", new Date(t0 + 1000));
      const three = await tick();
      assert.deepEqual([three.handled, three.messages, three.merged], [3, 3, 0]);
      assert.deepEqual(to(ONE_AND).map((c) => c.body), [5, 6, 7].map((i) => `พัสดุ ${no(i)} : ${words.th.statusDeparted}`));
      assert.equal(to(ONE_IOS).length, 3);
      for (const count of [4, 5]) {
        for (let i = 0; i < count; i++) await addLog(no(8 + i), "customsCleared");
        const r = await tick();
        assert.deepEqual([r.handled, r.messages, r.merged, r.clients], [count, 1, 1, 1]);
        assert.equal(calls.length, 2);
        assert.deepEqual([to(ONE_AND)[0].title, to(ONE_AND)[0].body, to(ONE_AND)[0].path, to(ONE_AND)[0].category],
          ["Double H", `พัสดุของคุณ ${count} รายการมีความคืบหน้า`, "/m/notifications", "shipmentStatus"]);
        assert.deepEqual([to(ONE_IOS)[0].title, to(ONE_IOS)[0].body, to(ONE_IOS)[0].path], ["Double H", `${count} of your shipments have updates`, "/m/notifications"]);
        assert.equal((await tick()).handled, 0);
      }
      // 不该推的不算进条数：3 条该推的 + 2 条不该推的（父单被盖掉 / 没审核）还是逐条发 3 条
      await addLog(no(8), "delivered"); await addLog(no(9), "delivered"); await addLog(no(10), "delivered");
      await addLog("DHZZSP", "departed"); await addLog("DHZZSREJ", "delivered");
      const mixed = await tick();
      assert.deepEqual([mixed.handled, mixed.messages, mixed.merged, to(ONE_AND).length], [5, 3, 0, 3]);
    });

    say("\n【不补发】");
    await test("S7 没登记手机时出现的记录，之后登记了也收不到；关了「货物状态」时出现的，之后打开了也收不到；之后新出现的照常收", async () => {
      const first = await addLog("DHZZS3001", "departed");
      await db.pushPreference.create({ data: { companyId: CO, clientId: FOUR, shipmentStatus: false } });
      const muted = await addLog("DHZZS4001", "departed");
      const r = await tick();
      assert.deepEqual([r.handled, r.messages, calls.length], [2, 2, 0]);
      assert.deepEqual([await marked(first), await marked(muted)], [true, true]);
      const THREE_AND = androidToken("three");
      await reg(THREE, "android", "th", THREE_AND);
      await db.pushPreference.update({ where: { companyId_clientId: { companyId: CO, clientId: FOUR } }, data: { shipmentStatus: true } });
      const after = await tick();
      assert.deepEqual([after.handled, calls.length], [0, 0]);
      await addLog("DHZZS3001", "inVietnam"); await addLog("DHZZS4001", "inVietnam");
      await tick();
      assert.deepEqual([to(THREE_AND).length, to(FOUR_AND).length, calls.length], [1, 1, 2]);
    });

    say("\n【不串】");
    await test("S8 客户二的货只到客户二的手机；别的公司的只到那家的；记录和运单公司对不上的不发", async () => {
      await addLog("DHZZS2001", "departed");
      await tick();
      assert.deepEqual([calls.length, to(TWO_AND).length, to(ONE_AND).length, to(ONE_IOS).length, to(X_AND).length], [1, 1, 0, 0, 0]);
      assert.equal(to(TWO_AND)[0].body, `พัสดุ DHZZS2001 : ${words.th.statusDeparted}`);
      await addLog("DHZZSX001", "departed");
      await tick();
      assert.deepEqual([calls.length, to(X_AND).length], [1, 1]);
      // 公司对不上（正常不会有）：状态记录写着本公司，运单是别家的
      const odd = await addLog("DHZZSX001", "delivered", new Date(), CO);
      const r = await tick();
      assert.deepEqual([r.handled, r.messages, calls.length, await marked(odd)], [1, 0, 0, true]);
    });

    say("\n【出错不拖累别的】");
    await test("S9 取数据出错：不抛、返回 error、别的接口照常；恢复后下一次照常发。发送出错 / 抛异常：不抛、照样只处理一次、之后照常", async () => {
      const PORT = await freePort();
      const app = createApp();
      registerPushDeviceRoutes(app);
      await new Promise<void>((resolve) => app.listen(PORT, resolve));
      const auth = signAuthToken({ userId: ONE, companyId: CO, role: "client", userName: ONE, passwordHash: hashes.get(ONE) });
      const prefs = async () => (await fetch(`http://127.0.0.1:${PORT}/client/push/preferences`, { headers: { authorization: `Bearer ${auth}` } })).status;
      assert.equal(await prefs(), 200);
      const id = await addLog(no(11), "departed");
      await db.$executeRawUnsafe(`ALTER TABLE push_status_log_marks RENAME TO push_status_log_marks_gone`);
      try {
        const broken = await tick();
        assert.deepEqual([broken.mode, broken.handled, calls.length], ["error", 0, 0]);
        assert.equal(await prefs(), 200);
        assert.ok(logLines.some((l) => l.includes("货物状态推送检查出错，下一次再来")));
      } finally {
        await db.$executeRawUnsafe(`ALTER TABLE push_status_log_marks_gone RENAME TO push_status_log_marks`);
      }
      const healed = await tick();
      assert.deepEqual([healed.mode, healed.handled, healed.messages, to(ONE_AND).length, await marked(id)], ["normal", 1, 1, 1, true]);
      // 发送那边抛异常 / 回失败
      reply = () => { throw new Error("gateway boom 员工备注"); };
      await addLog(no(12), "departed");
      const thrown = await tick();
      assert.deepEqual([thrown.mode, thrown.handled, thrown.messages], ["normal", 1, 1]);
      reply = () => ({ ok: false, invalid: false, reason: "HTTP 503" });
      await addLog(no(13), "departed");
      assert.equal((await tick()).handled, 1);
      reply = () => ({ ok: true });
      const quiet = await tick();
      assert.deepEqual([quiet.handled, calls.length], [0, 0]);
      await addLog(no(14), "departed");
      await tick();
      assert.equal(to(ONE_AND).length, 1);
      assert.equal(await prefs(), 200);
      assert.deepEqual(unhandled, []);
    });

    say("\n【量大、重叠】");
    await test("S10 一次 500 条 / 50 位客户：一次跑完，每位客户一条汇总，每条只处理一次；发不完的客户整位留给下一次", async () => {
      const bulkClients = Array.from({ length: 50 }, (_, i) => `ZZSPB${String(i).padStart(2, "0")}`);
      await db.user.createMany({ data: bulkClients.map((id) => ({ id, companyId: CO, role: "client", name: `客户名字${id}`, phone: `0${id}`, status: "active", passwordHash: `zz-hash-${id}` })) });
      const bulkTokens = new Map<string, string>();
      for (const id of bulkClients) { hashes.set(id, `zz-hash-${id}`); const t = androidToken(id.toLowerCase()); bulkTokens.set(id, t); await reg(id, "android", "th", t); }
      const orders: Row[] = [], ships: Row[] = [], logs: Row[] = [];
      for (const [ci, clientId] of bulkClients.entries()) {
        for (let k = 0; k < 10; k++) {
          const n = `${ci}_${k}`;
          orders.push({ id: `zz_sp_bo_${n}`, companyId: CO, clientId, warehouseId: "wh_yiwu", itemName: "品名机密", productQuantity: 1, packageCount: 1, packageUnit: "box", transportMode: "sea", receiverNameTh: "x", receiverPhoneTh: "0", receiverAddressTh: "x" });
          ships.push({ id: `zz_sp_bs_${n}`, companyId: CO, orderId: `zz_sp_bo_${n}`, trackingNo: `DHZZSB${n}`, currentStatus: "created", warehouseId: "wh_yiwu" });
          logs.push({ id: `zz_sp_bl_${n}`, companyId: CO, shipmentId: `zz_sp_bs_${n}`, operatorId: "zz_staff", operatorRole: "staff", operatorName: "测试员工", fromStatus: "created", toStatus: "inWarehouseTH", remark: "员工备注", nextStop: "泰国边境", changedAt: new Date() });
        }
      }
      await db.order.createMany({ data: orders });
      await db.shipment.createMany({ data: ships });
      await db.statusLog.createMany({ data: logs });
      const before = await markCount();
      const startedAt = Date.now();
      const r = await tick();
      const took = Date.now() - startedAt;
      assert.deepEqual([r.mode, r.handled, r.messages, r.merged, r.clients, r.deferred], ["normal", 500, 50, 50, 50, 0]);
      assert.equal(await markCount(), before + 500);
      assert.equal(calls.length, 50);
      for (const [, t] of bulkTokens) assert.deepEqual(to(t).map((c) => c.body), ["พัสดุของคุณ 10 รายการมีความคืบหน้า"]);
      assert.ok(took < 20_000, `500 条用了 ${took} 毫秒`);
      const again = await tick();
      assert.deepEqual([again.handled, calls.length], [0, 0]);
      // 发不完：110 位客户每位 3 条 = 330 条推送，超过一次 300 条的上限 → 这一次发 300 条（100 位客户），剩下 10 位整位留到下一次
      const many = Array.from({ length: 110 }, (_, i) => `ZZSPM${String(i).padStart(3, "0")}`);
      await db.user.createMany({ data: many.map((id) => ({ id, companyId: CO, role: "client", name: id, phone: `0${id}`, status: "active", passwordHash: "x" })) });
      const o2: Row[] = [], s2: Row[] = [], l2: Row[] = [];
      for (const [ci, clientId] of many.entries()) for (let k = 0; k < 3; k++) {
        const n = `${ci}_${k}`;
        o2.push({ id: `zz_sp_mo_${n}`, companyId: CO, clientId, warehouseId: "wh_yiwu", itemName: "x", productQuantity: 1, packageCount: 1, packageUnit: "box", transportMode: "sea", receiverNameTh: "x", receiverPhoneTh: "0", receiverAddressTh: "x" });
        s2.push({ id: `zz_sp_ms_${n}`, companyId: CO, orderId: `zz_sp_mo_${n}`, trackingNo: `DHZZSM${n}`, currentStatus: "created", warehouseId: "wh_yiwu" });
        l2.push({ id: `zz_sp_ml_${n}`, companyId: CO, shipmentId: `zz_sp_ms_${n}`, operatorId: "zz_staff", operatorRole: "staff", operatorName: "测试员工", fromStatus: "created", toStatus: "departed", changedAt: new Date() });
      }
      await db.order.createMany({ data: o2 }); await db.shipment.createMany({ data: s2 }); await db.statusLog.createMany({ data: l2 });
      const first = await tick();
      assert.deepEqual([first.handled, first.messages, first.clients, first.deferred], [300, 300, 100, 30]);
      const second = await tick();
      assert.deepEqual([second.handled, second.messages, second.clients, second.deferred], [30, 30, 10, 0]);
      assert.equal((await tick()).handled, 0);
    });

    await test("S11 两次检查同时开始（模拟两个后台重叠）：每条记录只发一次；不模拟重叠时第二次直接返回 busy、不重复发", async () => {
      for (let round = 0; round < 5; round++) {
        const ids = [await addLog(no(15), "departed"), await addLog(no(16), "departed"), await addLog("DHZZS2001", "inVietnam"), await addLog("DHZZS3001", "customsCleared")];
        calls.length = 0;
        const results = await Promise.all([ssp.runShipmentStatusPushOnce({ allowOverlap: true }), ssp.runShipmentStatusPushOnce({ allowOverlap: true }), ssp.runShipmentStatusPushOnce({ allowOverlap: true })]);
        await send.waitForPushSendsForTest();
        assert.equal(results.reduce((sum, r) => sum + r.handled, 0), 4, `第 ${round} 轮`);
        assert.equal(results.reduce((sum, r) => sum + r.messages, 0), 4);
        // 安卓的每条正文只出现一次（客户一 2 条、客户二 1 条、客户三 1 条）
        const bodies = calls.filter((c) => c.platform === "android").map((c) => c.body);
        assert.equal(bodies.length, 4);
        assert.equal(new Set(bodies.map((b, i) => `${calls.filter((c) => c.platform === "android")[i].token}|${b}`)).size, 4);
        for (const id of ids) assert.ok(await marked(id));
      }
      await addLog(no(15), "inVietnam");
      calls.length = 0;
      const [a, b] = await Promise.all([ssp.runShipmentStatusPushOnce(), ssp.runShipmentStatusPushOnce()]);
      await send.waitForPushSendsForTest();
      assert.deepEqual([a.mode, b.mode, a.handled + b.handled, to(ONE_AND).length], ["normal", "busy", 1, 1]);
    });

    say("\n【开关】");
    await test("S12 用配置关掉：不检查也不发、不记；重新打开：关掉期间的不补发，之后新出现的照常发；只有 off 这类写法才是关", async () => {
      for (const v of ["", "on", "1", "true", "anything"]) assert.equal(ssp.shipmentStatusPushEnabled({ APP_PUSH_SHIPMENT_STATUS: v }), true, v);
      for (const v of ["off", " OFF ", "false", "0", "no"]) assert.equal(ssp.shipmentStatusPushEnabled({ APP_PUSH_SHIPMENT_STATUS: v }), false, v);
      process.env.APP_PUSH_SHIPMENT_STATUS = "off";
      const during = await addLog(no(17), "departed");
      const before = await markCount();
      const off = await tick();
      assert.deepEqual([off.mode, off.handled, off.messages, calls.length], ["off", 0, 0, 0]);
      assert.deepEqual([await markCount(), await marked(during), await marked(ssp.SHIPMENT_PUSH_STARTED_ROW)], [before, false, false]);
      delete process.env.APP_PUSH_SHIPMENT_STATUS;
      const back = await tick();
      assert.deepEqual([back.mode, back.messages, calls.length, await marked(during)], ["baseline", 0, 0, true]);
      const next = await tick();
      assert.deepEqual([next.mode, next.handled, calls.length], ["normal", 0, 0]);
      await addLog(no(17), "inVietnam");
      await tick();
      assert.deepEqual(to(ONE_AND).map((c) => c.body), [`พัสดุ ${no(17)} : ${words.th.statusInVietnam}`]);
    });

    say("\n【清理】");
    await test("S13 处理了 7 天以上的被清掉；不到 7 天的留着；状态记录还在 24 小时窗口里的不清也不重发；「已经开始接管」那一行不清", async () => {
      const ago = (ms: number) => new Date(Date.now() - ms);
      const oldLog = await addLog(no(18), "departed", ago(8 * DAY));
      const midLog = await addLog(no(18), "inVietnam", ago(6 * DAY));
      // 状态记录的时间后来被改到了现在：处理记录是 8 天前的，但不能清（清了就会重发）
      const editedLog = await addLog(no(18), "customsCleared", ago(HOUR));
      await db.pushStatusLogMark.createMany({ data: [
        { statusLogId: oldLog, handledAt: ago(8 * DAY) }, { statusLogId: midLog, handledAt: ago(6 * DAY) }, { statusLogId: editedLog, handledAt: ago(8 * DAY) },
        { statusLogId: "zz_sp_log_deleted_long_ago", handledAt: ago(30 * DAY) },
      ] });
      await db.pushStatusLogMark.update({ where: { statusLogId: ssp.SHIPMENT_PUSH_STARTED_ROW }, data: { handledAt: ago(30 * DAY) } });
      const recent = await addLog(no(18), "delivered");
      const r = await tick({ forceClean: true });
      assert.deepEqual([r.mode, r.handled, to(ONE_AND).length], ["normal", 1, 1]);
      assert.deepEqual([await marked(oldLog), await marked("zz_sp_log_deleted_long_ago"), await marked(midLog), await marked(editedLog), await marked(recent), await marked(ssp.SHIPMENT_PUSH_STARTED_ROW)],
        [false, false, true, true, true, true]);
      const again = await tick({ forceClean: true });
      assert.deepEqual([again.mode, again.handled, calls.length], ["normal", 0, 0]);
      // 库里存的处理时刻是 UTC（连接的时区是曼谷也一样）
      const row = await db.pushStatusLogMark.findUnique({ where: { statusLogId: recent } });
      assert.ok(Math.abs(row.handledAt.getTime() - Date.now()) < 60_000, `处理时刻差了 ${row.handledAt.getTime() - Date.now()} 毫秒`);
    });

    say("\n【停】");
    await test("S14 启动再停：定时器清掉；停了以后再调检查直接返回 stopped，什么都不做", async () => {
      ssp.startShipmentStatusPushScheduler();
      ssp.startShipmentStatusPushScheduler();
      await ssp.stopShipmentStatusPushScheduler();
      await addLog(no(19), "departed");
      const r = await tick();
      assert.deepEqual([r.mode, r.handled, calls.length], ["stopped", 0, 0]);
      ssp.resetShipmentStatusPushForTest();
      const resumed = await tick();
      assert.deepEqual([resumed.mode, resumed.handled, to(ONE_AND).length], ["normal", 1, 1]);
      // 配置关着时启动：不起定时器，只记下「已关」
      process.env.APP_PUSH_SHIPMENT_STATUS = "off";
      ssp.startShipmentStatusPushScheduler();
      for (let i = 0; i < 50 && await marked(ssp.SHIPMENT_PUSH_STARTED_ROW); i++) await new Promise((r2) => setTimeout(r2, 20));
      assert.equal(await marked(ssp.SHIPMENT_PUSH_STARTED_ROW), false);
      assert.ok(logLines.some((l) => l.includes("货物状态推送的定时检查已关闭")));
      delete process.env.APP_PUSH_SHIPMENT_STATUS;
      await ssp.stopShipmentStatusPushScheduler();
      ssp.resetShipmentStatusPushForTest();
    });

    say("\n【保密】");
    await test("S15 发出的全部内容和全程日志：搜不到员工备注、内部备注、柜号、下一站、操作人、品名、客户名字；日志里没有运单号、正文、推送地址", async () => {
      assert.ok(allRaw.length >= 100 && logLines.length >= 30, `样本太少：推送 ${allRaw.length} 条、日志 ${logLines.length} 行`);
      const sent = allRaw.join("\n");
      const logs = logLines.join("\n");
      assert.doesNotMatch(sent, SECRETS);
      assert.doesNotMatch(logs, SECRETS);
      assert.doesNotMatch(sent, /remark|nextStop|operator|containerNo|itemName|clientName|zz_staff/);
      assert.doesNotMatch(logs, /DHZZS|พัสดุ|Shipment |of your shipments/);
      for (const t of tokens) assert.ok(!logs.includes(t.slice(0, 16)), "日志里带出了推送地址");
      // 每条推送只有这几样：标题、正文、类别、页面地址
      for (const raw of allRaw) {
        const j = JSON.parse(raw);
        if (j.message) assert.deepEqual([Object.keys(j.message.notification), Object.keys(j.message.data)], [["title", "body"], ["category", "path"]]);
        else assert.deepEqual(Object.keys(j), ["aps", "category", "path"]);
      }
      const summaries = logLines.filter((l) => l.includes("货物状态推送检查 "));
      assert.ok(summaries.length >= 20);
      for (const l of summaries) assert.deepEqual(Object.keys(JSON.parse(l.slice(l.indexOf("{")))), ["module", "handled", "messages", "merged", "clients", "deferred"]);
      assert.deepEqual(unhandled, []);
    });

    send.setPushGatewaysForTest(null);
    await prisma.$disconnect();
  } finally {
    Object.assign(console, origConsole);
    process.off("unhandledRejection", onUnhandled);
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${tmpName}" WITH (FORCE)`);
    await admin.$disconnect();
  }

  console.log(`\n通过 ${passes}，失败 ${failures}`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
