// 第 91 轮。复用货源独立临时库、HTTP 服务和两家公司账号，手机通道只用替身。
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import type { testSourcingInquiries } from "./test-sourcing-inquiries-db";
import { makeFakeServiceAccount } from "./push-test-fakes";
import { registerPushDevice, updatePushPreferences } from "../apps/api/src/modules/push-devices/service";
import { setPushGatewaysForTest, waitForPushSendsForTest } from "../apps/api/src/modules/push-devices/send";
import { runClearancePushOnce as scan, NEW_ARRIVAL_PER_SCAN } from "../apps/api/src/modules/clearance/push";
import { runQuoteExpiryOnce } from "../apps/api/src/modules/sourcing/quote-expiry";

type Call = { token: string; notification: { body: string }; data: { path: string; category: string } };

function installFakeGateway() {
  for (const key of Object.keys(process.env)) if (key.startsWith("APP_PUSH_")) delete process.env[key];
  process.env.APP_PUSH_FCM_SERVICE_ACCOUNT_B64 = makeFakeServiceAccount().b64;
  const calls: Call[] = [];
  setPushGatewaysForTest({ android: async (_, raw) => {
    calls.push(JSON.parse(raw).message);
    return { ok: true };
  } });
  return calls;
}

// 新进程只有临时库中的批次和游标，没有上次扫描的内存。
async function resume() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.pathname.startsWith("/zz_tmp_sourcing_"));
  assert.equal(process.env.AGENT_PORTAL_TEST_ALLOW_DB, "1");
  const calls = installFakeGateway();
  await scan(new Date(process.argv[3]));
  await waitForPushSendsForTest();
  console.log("RESUMED=" + JSON.stringify(calls));
}
if (process.argv[2] === "--resume") resume().catch(e => { console.error(e); process.exitCode = 1; });

export async function testSourcingPush(f: Parameters<typeof testSourcingInquiries>[0]) {
  const { db, test, must, CO: companyId, ADMIN, STAFF_N, C1, C2 } = f;
  const calls = installFakeGateway();
  const owner = (clientId: string) => ({ companyId, clientId });
  const device = async (clientId: string, locale: "en" | "th" = "en") =>
    registerPushDevice(owner(clientId), { platform: "android", locale, token: "fake-r91-" + clientId.padEnd(50, "0"), appVersion: "1.1" });
  await device(C1);
  await device(C2, "th");
  const take = async () => {
    await waitForPushSendsForTest();
    const sent = calls.splice(0);
    assert.doesNotMatch(JSON.stringify(sent), /THB|baht|บาท|฿|exchange rate|อัตราแลกเปลี่ยน|秘密|内部/i);
    return sent;
  };
  const post = (path: string, body: object, who = ADMIN) => must("POST", path, who, body);
  await post("/admin/sourcing-permissions/set", { userId: STAFF_N, permission: "sourcing_publish", enabled: true });
  const factory = await db.sourcingFactory.create({ data: { ...f.factory, companyId, createdBy: STAFF_N } });
  const approve = (id: string) => post("/staff/sourcing-review/approve", { id });
  const listed = async (nameTh: string) => {
    const p = await db.sourcingProduct.create({ data: {
      companyId, manufacturerId: factory.id, categoryId: f.CAT1, nameTh, nameZh: "内部", status: "pending",
      createdBy: STAFF_N, unitPriceFen: 100, minOrderQty: 1, unit: "piece",
      cartonLengthCm: 50, cartonWidthCm: 40, cartonHeightCm: 30, unitsPerCarton: 10, cargoType: "normal", shipWarehouseId: "wh_yiwu_01",
      images: { create: { imagePath: "/images/r91.jpg", sortOrder: 0 } },
    } });
    await approve(p.id);
    return p.id;
  };
  const at = (hhmm: string, day = "01") => new Date(`2031-05-${day}T${hhmm}:00+07:00`);
  const move = async (productId: string, listedAt: Date) => {
    assert.equal((await db.clearanceNewArrival.updateMany({ where: { productId, batchId: null }, data: { listedAt } })).count, 1);
  };
  const id = await listed("เสื้อ");
  await test("审核记一笔，价格更新不记，上新默认关", async () => {
    await post("/staff/sourcing-products/update", { id, unitPriceFen: 200 }, STAFF_N);
    await move(id, at("09:00"));
    assert.equal((await scan(at("10:00"))).batches, 1);
    assert.deepEqual(await take(), []);
  });
  await updatePushPreferences(owner(C1), { newArrivals: true });
  await test("下架后重新审核也记，21:00 到次日 9:00，单件进产品详情", async () => {
    for (const action of ["offline", "submit"]) await post("/staff/sourcing-products/" + action, { id }, STAFF_N);
    await approve(id);
    await move(id, at("21:00"));
    for (const now of [at("22:00"), at("08:59", "02")]) assert.equal((await scan(now)).batches, 0);
    await scan(at("09:00", "02"));
    const sent = await take();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].notification.body, "New arrival: เสื้อ");
    assert.equal(sent[0].data.path, "/m/sourcing/products/" + id);
  });
  await updatePushPreferences(owner(C2), { newArrivals: true });
  await test("货源先到，10 分钟内 2+1，同一小时合并，双语，扫三次和并发都只一条", async () => {
    const cat = await db.clearanceCategory.findFirstOrThrow({ where: { companyId } });
    const c = await db.clearanceProduct.create({ data: { companyId, categoryId: cat.id, unitPriceSatang: 100,
      unit: "piece", warehouse: "yiwu", name: "尾货", stock: 1, minOrderQty: 1, status: "pending", createdBy: STAFF_N,
      images: { create: { imagePath: "/images/c.jpg", sortOrder: 0 } } } });
    await post("/staff/clearance-review/approve", { id: c.id });
    await move(await listed("A"), at("10:00", "02"));
    await move(c.id, at("10:05", "02"));
    await move(await listed("B"), at("10:09", "02"));
    assert.equal((await scan(at("10:59", "02"))).batches, 0);
    const tick = () => scan(at("11:00", "02"));
    await Promise.all([tick(), tick()]);
    await tick();
    const sent = await take();
    assert.deepEqual(sent.map(x => x.notification.body).sort(), ["3 new items", "สินค้าใหม่ 3 รายการ"]);
    assert.ok(sent.every(x => x.data.path === "/m" && x.data.category === "newArrivals"));
  });
  await test("三件货源，跨扫描继续从持久游标发送，所有设备各一次", async () => {
    for (const name of ["C", "D", "E"]) await move(await listed(name), at("12:00", "02"));
    for (let i = 0; i < NEW_ARRIVAL_PER_SCAN; i++) {
      const clientId = "r91_" + i.toString().padStart(3, "0");
      await db.user.create({ data: { id: clientId, companyId, role: "client", name: clientId, phone: clientId, status: "active", passwordHash: "fake" } });
      await device(clientId);
      await updatePushPreferences(owner(clientId), { newArrivals: true });
    }
    await scan(at("13:00", "02"));
    const first = await take();
    assert.equal(first.length, NEW_ARRIVAL_PER_SCAN);
    const batch = await db.clearanceNewArrivalBatch.findFirstOrThrow({ where: { companyId, finishedAt: null } });
    assert.ok(batch.recipientCursor);
    const output = execFileSync(process.execPath, ["--import", "tsx", __filename, "--resume", at("13:01", "02").toISOString()],
      { encoding: "utf8", timeout: 30000 });
    const resumed: Call[] = JSON.parse(output.match(/^RESUMED=(.+)$/m)![1]);
    const all = [...first, ...resumed];
    assert.equal(all.length, NEW_ARRIVAL_PER_SCAN + 2);
    assert.equal(new Set(all.map(c => c.token)).size, all.length);
    assert.ok(all.every(c => c.data.path === "/m/sourcing" && /3/.test(c.notification.body)));
  });
  for (const enabled of [true, false]) await test("询价、报价和三个跟单步骤，客服回复开关 " + enabled, async () => {
    if (!enabled) await updatePushPreferences(owner(C1), { chatReply: false });
    const inquiry = async () => (await post("/client/sourcing-inquiries/create", { productId: id, qty: 1 }, C1)).item.id;
    const i = await inquiry();
    const chat = "/m/sourcing/inquiries/" + i;
    const expect = async (path: string, match: RegExp) => {
      const sent = await take();
      assert.equal(sent.length, Number(enabled), match.source);
      if (!enabled) return;
      assert.equal(sent[0].data.category, "chatReply");
      assert.equal(sent[0].data.path, path);
      assert.match(sent[0].notification.body, match);
    };
    await post("/client/sourcing-inquiries/send", { id: i, content: "秘密" }, C1);
    assert.deepEqual(await take(), []);
    for (let n = 0; n < 2; n++) await post("/staff/sourcing-inquiries/send", { id: i, content: "秘密" });
    await expect(chat, /replied/);
    const quote = (action: string, data: object) => post("/staff/sourcing-quotes/" + action, data);
    const create = async (inquiryId: string) => (await quote("create", { inquiryId, lines: [{ type: "product", qty: 1, productId: id }] })).item;
    const q = await create(i);
    const path = "/m/sourcing/quotes/" + q.id;
    await expect(path, /confirm/);
    const due = Date.parse(q.expiresAt) - 86400000;
    await runQuoteExpiryOnce(new Date(due - 1));
    assert.deepEqual(await take(), []);
    await Promise.all([0, 0, 1].map(ms => runQuoteExpiryOnce(new Date(due + ms))));
    await expect(path, /1 day/);
    for (let n = 0; n < 2; n++) await quote("void", { id: q.id, reason: "秘密" });
    await expect(path, /voided/);
    await post("/staff/sourcing-inquiries/cancel", { id: i, reason: "秘密" });
    await expect(chat, /cancelled/);
    const next = await create(await inquiry());
    const detail = "/m/sourcing/quotes/" + next.id;
    await expect(detail, /confirm/);
    await post("/client/sourcing-quotes/confirm", { id: next.id }, C1);
    await quote("mark-deposit", { id: next.id });
    for (const [progress, pattern] of [["ordered", /placed/], ["producing", null], ["left_factory", /Left/], ["in_warehouse", /Double H warehouse/]] as const) {
      await quote("advance", { id: next.id, progress });
      if (pattern) await expect(detail, pattern);
      else assert.deepEqual(await take(), []);
    }
  });
}
