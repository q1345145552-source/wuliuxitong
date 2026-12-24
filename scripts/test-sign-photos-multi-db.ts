/**
 * 2026-12-24 签收图多张（老板「签收图也可以多张」→「签收单本来就是给客户看的啊」→「改」）—— 真库 + 真路由。
 * 规则在 apps/api/src/modules/admin-ops/sign-photos.ts：一票（一张派送单行）最多 5 张；第一张还在老那一列，补传的进新表（bytea）；
 * 作废不真删、谁都看不到、至少留一张；轨迹只给编号，图单张取（客户只能取自己的）。
 *
 *   M0 迁移文件：拆掉新表、照迁移文件重建，跟 schema.prisma 一点差异都没有
 *   A1～A4 补传：签收 1 张 + 补传 4 张 = 5 张，第 6 张挡；编号顺序、字节原样、存生图；没签收 / 不存在 / 别家 / 角色 / 不是图都挡；没图的老行补到老那一列
 *   B1～B3 看图：轨迹只给编号不带图；客户只能取自己的（父单 + 子单），别人的 / 作废的 / 编号配错单号一律 404；员工同公司都能取
 *   C1～C3 作废：员工不行；补传的作废后谁都取不到、记了谁；第一张作废要编号版本对得上、最早补传的挪上来、原图留底不重复；至少留一张
 *   D1 撤销误签收图都留着，重新签收只换第一张；D2 删派送单补传的跟着删
 *   E1 只剩 4 个空位时 6 个人同时补传：正好 4 个成功；E2 作废第一张和补传同时来：不重复不丢
 *   G1～G5 同一张图只存一份（补传重复当传过了、重新签收删掉重复的补传）；客户看不到别家的脏子单；给老一趟补图 / 作废不改更新时间、轨迹照旧显示新一趟；第一张编号跟着图走
 *   H1 老接口作废挪位后给新的第一张、没图给 null；H2 撤销签收以后不能作废；E3 两人同时作废第一张只成一个；H3 作废第一张和再交一张第一张同时来
 *   F1 真 HTTP：客户令牌取自己的图 200，签收图的读接口都不许缓存，不带令牌 401
 *
 * 只连一次性库：DATABASE_URL 不是 Neon 时要 AGENT_PORTAL_TEST_ALLOW_DB=1。测试数据前缀 zz_smp_，跑完清到 0。
 */
process.env.TZ = process.env.TZ || "UTC";
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test-only-secret-for-this-script";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { AddressInfo } from "node:net";

type Auth = { userId: string; companyId: string; role: "admin" | "staff" | "client" | "agent"; name: string };
type Row = Record<string, any>;

const CO = "zz_smp_co";
const OTHER_CO = "zz_smp_co2";
const ADMIN: Auth = { userId: "zz_smp_admin", companyId: CO, role: "admin", name: "多图超管" };
const STAFF: Auth = { userId: "zz_smp_staff", companyId: CO, role: "staff", name: "多图员工" };
const CLIENT: Auth = { userId: "ZZSMPC1", companyId: CO, role: "client", name: "多图客户" };
const CLIENT2: Auth = { userId: "ZZSMPC2", companyId: CO, role: "client", name: "别的客户" };
const OTHER_STAFF: Auth = { userId: "zz_smp_staff2", companyId: OTHER_CO, role: "staff", name: "别家员工" };

/** 认得出的 jpg（文件头 FF D8 FF E0），n 不一样内容就不一样 */
const img = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(28, n)]).toString("base64");
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => { const p = (srv.address() as AddressInfo).port; srv.close(() => resolve(p)); });
  });
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!url || url.includes("blocked")) { console.log("⚠️ 跳过：没有 DATABASE_URL（CI 没有数据库）—— 这一项等于没测"); return; }
  if (!url.includes("neon.tech") && process.env.AGENT_PORTAL_TEST_ALLOW_DB !== "1") {
    console.log("⚠️ 跳过：DATABASE_URL 不是 Neon 测试库，怕连到生产库不跑（确认是测试库可设 AGENT_PORTAL_TEST_ALLOW_DB=1）—— 这一项等于没测");
    return;
  }
  process.env.NODE_ENV = process.env.NODE_ENV || "test";
  process.env.BIND_HOST = "127.0.0.1";
  const { prisma } = await import("../apps/api/src/db/prisma");
  const { BusinessError } = await import("../apps/api/src/modules/core/business-error");
  const { signAuthToken } = await import("../apps/api/src/modules/auth/token");
  const { createApp } = await import("../apps/api/src/server");
  const adminOps = await import("../apps/api/src/modules/admin-ops/routes");
  const containers = await import("../apps/api/src/modules/containers/routes");
  const agentPortal = await import("../apps/api/src/modules/agent-portal/routes");
  const pm: any = prisma;

  const routes = new Map<string, Function>();
  const app: any = {};
  for (const m of ["get", "post", "put", "patch", "delete"]) app[m] = (p: string, h: Function) => routes.set(`${m.toUpperCase()} ${p}`, h);
  adminOps.registerAdminOpsRoutes(app);
  containers.registerContainerRoutes(app);
  agentPortal.registerAgentPortalRoutes(app);

  async function call(key: string, auth: Auth, body: Row = {}, query: Record<string, string> = {}): Promise<{ status: number; data: any; message: string; text: string }> {
    const handler = routes.get(key);
    if (!handler) return { status: 404, data: undefined, message: `没有这个接口：${key}`, text: "" };
    let status = 200; let raw: any;
    const res: any = { status(s: number) { status = s; return res; }, json(p: any) { raw = p; }, setHeader() {} };
    try { await handler({ body, query, headers: {}, auth: { agentId: null, ...auth } }, res); }
    catch (e) {
      if (e instanceof BusinessError) { status = e.httpStatus; raw = { code: e.code, message: e.message }; }
      else { status = 500; raw = { message: `【未翻成业务错误的异常】${(e as Error)?.message ?? e}` }; }
    }
    return { status, data: raw?.data, message: raw?.message ?? "", text: JSON.stringify(raw ?? null) };
  }
  const sign = (id: string, b64: string, auth: Auth = STAFF) => call("POST /admin/lastmile/status", auth, { id, status: "SIGNED", signImageBase64: b64 });
  const add = (id: string, b64: unknown, auth: Auth = STAFF) => call("POST /admin/lastmile/sign-photos", auth, { id, imageBase64: b64 });
  const voidRef = (id: string, ref: string, auth: Auth = ADMIN) => call("POST /admin/lastmile/sign-photos/void", auth, { id, ref });
  const refsOf = async (id: string): Promise<string[]> => {
    const r = await call("GET /admin/lastmile/sign-photos", STAFF, {}, { id });
    assert.equal(r.status, 200, r.message);
    return r.data.refs;
  };
  const photoOf = (id: string, ref: string, auth: Auth = STAFF) => call("GET /admin/lastmile/sign-photo", auth, {}, { id, ref });
  const track = (trackingNo: string, auth: Auth) => call("GET /client/shipments/track", auth, {}, { trackingNo });
  const clientPhoto = (trackingNo: string, ref: string, auth: Auth) => call("GET /client/shipments/sign-photo", auth, {}, { trackingNo, ref });
  const extrasOf = (lm: string) => pm.adminLastmileSignPhoto.findMany({ where: { lastmileOrderId: lm }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const mainOf = async (lm: string) => (await pm.adminLastmileOrder.findUnique({ where: { id: lm }, select: { signImageBase64: true } }))?.signImageBase64 ?? null;

  async function cleanup(): Promise<void> {
    for (const co of [CO, OTHER_CO]) {
      await pm.adminLastmileSignPhoto.deleteMany({ where: { companyId: co } });
      await pm.adminLastmileOrder.deleteMany({ where: { companyId: co } });
      await pm.statusLog.deleteMany({ where: { companyId: co } });
      await pm.shipment.deleteMany({ where: { companyId: co, parentTrackingNo: { not: null } } });
      await pm.shipment.deleteMany({ where: { companyId: co } });
      await pm.order.deleteMany({ where: { companyId: co } });
      await pm.auditLog.deleteMany({ where: { companyId: co } });
      await pm.user.deleteMany({ where: { companyId: co } });
    }
  }

  let seq = 0;
  /** 一张订单 + 一票运单（父单），可带子单；返回运单号和 id */
  async function seedShipment(opts: { co?: string; client?: string; status?: string; children?: number } = {}): Promise<{ no: string; id: string; children: Array<{ no: string; id: string }> }> {
    seq += 1;
    const co = opts.co ?? CO;
    const o = `zz_smp_o${seq}`; const s = `zz_smp_s${seq}`; const no = `ZZSMP${seq}`;
    await pm.order.create({ data: {
      id: o, companyId: co, clientId: opts.client ?? CLIENT.userId, warehouseId: "wh_yiwu_01", itemName: "鞋", productQuantity: 0, packageCount: 1, packageUnit: "box",
      transportMode: "sea", weightKg: 1, volumeM3: 0.1, approvalStatus: "approved", receiverNameTh: "r", receiverPhoneTh: "0", receiverAddressTh: "曼谷",
    } });
    await pm.shipment.create({ data: {
      id: s, companyId: co, orderId: o, trackingNo: no, currentStatus: opts.status ?? "outForDelivery", warehouseId: "wh_yiwu_01", transportMode: "sea", packageCount: 1, weightKg: 1, volumeM3: 0.1,
    } });
    const children: Array<{ no: string; id: string }> = [];
    for (let i = 1; i <= (opts.children ?? 0); i++) {
      const cid = `${s}c${i}`; const cno = `${no}-${i}`;
      await pm.shipment.create({ data: {
        id: cid, companyId: co, orderId: o, trackingNo: cno, parentTrackingNo: no, currentStatus: opts.status ?? "outForDelivery", warehouseId: "wh_yiwu_01", transportMode: "sea", packageCount: 1, weightKg: 1, volumeM3: 0.1,
      } });
      children.push({ no: cno, id: cid });
    }
    return { no, id: s, children };
  }
  async function seedLastmile(shipmentId: string, opts: { co?: string; status?: string; main?: string | null } = {}): Promise<string> {
    seq += 1;
    const lm = `zz_smp_lm${seq}`;
    await pm.adminLastmileOrder.create({ data: {
      id: lm, companyId: opts.co ?? CO, deliveryNo: `ZZSMPD${seq}`, shipmentId, carrierName: "车队", externalTrackingNo: "X",
      status: opts.status ?? "DELIVERING", ...(opts.main !== undefined ? { signImageBase64: opts.main } : {}),
    } });
    return lm;
  }
  /** 一票派送中的货 + 派送单，员工签收时带 1 张（img(1)），再补传 extra 张（img(2)…） */
  async function signedWith(extra: number, shipment?: { id: string }): Promise<{ lm: string; ship: { id: string } }> {
    const ship = shipment ?? await seedShipment();
    const lm = await seedLastmile(ship.id);
    const s = await sign(lm, img(1));
    assert.equal(s.status, 200, s.message);
    for (let i = 0; i < extra; i++) {
      const r = await add(lm, img(2 + i));
      assert.equal(r.status, 200, r.message);
    }
    return { lm, ship };
  }

  let passed = 0, failed = 0;
  async function check(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`✅ ${name}`); }
    catch (e: any) { failed++; console.log(`❌ ${name}\n   ${e?.message ?? e}`); }
  }

  console.log("签收图多张（真库 + 真路由）");
  await cleanup();
  try {
    for (const u of [ADMIN, STAFF, OTHER_STAFF]) await pm.user.create({ data: { id: u.userId, companyId: u.companyId, role: u.role, name: u.name, passwordHash: "x", phone: "000", status: "active" } });
    for (const u of [CLIENT, CLIENT2]) await pm.user.create({ data: { id: u.userId, companyId: CO, role: "client", name: u.name, passwordHash: "x", phone: "000", status: "active" } });

    await check("M0 迁移文件：拆掉新表、照迁移文件重建，跟 schema.prisma 一点差异都没有", async () => {
      const sql = fs.readFileSync(path.resolve("apps/api/prisma/migrations/20261229_lastmile_sign_photos/migration.sql"), "utf8");
      assert.ok(!/ALTER TABLE "admin_lastmile_orders"/.test(sql) && !/DROP /.test(sql), "迁移只许新建一张表，不许动已有表");
      await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "admin_lastmile_sign_photos"`);
      for (const stmt of sql.split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await prisma.$executeRawUnsafe(stmt);
      const diff = spawnSync("npx", ["prisma", "migrate", "diff", "--from-url", url, "--to-schema-datamodel", "apps/api/prisma/schema.prisma", "--exit-code"], { encoding: "utf8" });
      assert.equal(diff.status, 0, `迁移建出来的表跟 schema 不一样：\n${diff.stdout}\n${diff.stderr}`);
    });

    await check("A1 签收带 1 张 + 补传 4 张 = 5 张；第 6 张 400 且不多存；派送单列表张数 5", async () => {
      const { lm } = await signedWith(4);
      assert.equal((await refsOf(lm)).length, 5);
      const r = await add(lm, img(9));
      assert.equal(r.status, 400);
      assert.match(r.message, /最多 5 张/);
      assert.equal((await extrasOf(lm)).length, 4, "第 6 张被存进去了");
      const list = await call("GET /admin/lastmile/orders", STAFF);
      const row = list.data.items.find((x: Row) => x.id === lm);
      assert.equal(row?.signPhotoCount, 5);
      assert.equal(row?.hasSignImage, true);
      assert.ok(!list.text.includes(img(2)), "派送单列表把图本身带回来了");
    });

    await check("A2 编号：第一张在前、补传按先后；单张取回来字节原样；新表存生图（bytea）、类型按文件头认", async () => {
      const { lm } = await signedWith(0);
      assert.equal((await add(lm, PNG)).status, 200);
      assert.equal((await add(lm, img(3))).status, 200);
      const refs = await refsOf(lm);
      assert.equal(refs.length, 3);
      assert.match(refs[0], new RegExp(`^m\\.${lm}\\.[0-9a-f]{16}$`), "第一张的编号不对");
      const want = [img(1), PNG, img(3)];
      for (let i = 0; i < 3; i++) {
        const p = await photoOf(lm, refs[i]);
        assert.equal(p.status, 200, p.message);
        assert.equal(p.data.base64, want[i], `第 ${i + 1} 张取回来不一样`);
      }
      const rows = await extrasOf(lm);
      assert.deepEqual(rows.map((r: Row) => r.mime), ["image/png", "image/jpeg"]);
      assert.equal(Buffer.from(rows[0].content).length, Buffer.from(PNG, "base64").length, "新表存的不是生图");
      assert.deepEqual([rows[0].uploadedBy, rows[0].uploadedByName, rows[0].voidedAt], [STAFF.userId, STAFF.name, null]);
    });

    await check("A3 补传挡：没签收 400、不存在 404、别家公司 404、客户 / 代理 403、不是图 400 —— 一样都不存", async () => {
      const ship = await seedShipment();
      const lm = await seedLastmile(ship.id);
      const r1 = await add(lm, img(1));
      assert.deepEqual([r1.status, /还没签收/.test(r1.message)], [400, true], r1.message);
      assert.equal((await add("zz_smp_nope", img(1))).status, 404);
      const { lm: signed } = await signedWith(0);
      assert.equal((await add(signed, img(2), OTHER_STAFF)).status, 404, "别家公司的员工补传进来了");
      assert.equal((await add(signed, img(2), CLIENT)).status, 403);
      assert.equal((await add(signed, img(2), { ...STAFF, role: "agent" })).status, 403);
      for (const bad of ["A", "普通文字", `data:image/jpeg;base64,${img(2)}`, 123, "", null]) {
        const r = await add(signed, bad);
        assert.equal(r.status, 400, `不是图也收了：${String(bad).slice(0, 20)}`);
      }
      assert.equal((await extrasOf(signed)).length, 0);
    });

    await check("A4 签收了却没有图的老行：补的第一张放回老那一列，新表不多一行；再补就进新表", async () => {
      const ship = await seedShipment({ status: "delivered" });
      const lm = await seedLastmile(ship.id, { status: "SIGNED", main: null });
      assert.equal((await add(lm, img(5))).status, 200);
      assert.equal(await mainOf(lm), img(5));
      assert.equal((await extrasOf(lm)).length, 0);
      assert.equal((await add(lm, img(6))).status, 200);
      assert.equal((await extrasOf(lm)).length, 1);
      assert.equal((await refsOf(lm)).length, 2);
    });

    await check("B1 轨迹（客户自己的单）：父单、子单各给编号，不再带 signImageBase64，整份响应里没有图", async () => {
      const fam = await seedShipment({ children: 2 });
      const { lm: parentLm } = await signedWith(1, fam);
      const { lm: childLm } = await signedWith(2, fam.children[0]);
      const r = await track(fam.no, CLIENT);
      assert.equal(r.status, 200, r.message);
      assert.ok(!("signImageBase64" in r.data.lastmile), "轨迹还带着 signImageBase64");
      assert.deepEqual(r.data.lastmile.signPhotos, await refsOf(parentLm));
      const child = r.data.children.find((c: Row) => c.trackingNo === fam.children[0].no);
      assert.deepEqual(child.lastmile.signPhotos, await refsOf(childLm));
      assert.equal(r.data.children.find((c: Row) => c.trackingNo === fam.children[1].no).lastmile, null);
      for (const n of [1, 2, 3]) assert.ok(!r.text.includes(img(n)), "轨迹响应里带着图");
    });

    await check("B2 客户单张取：自己的 200 字节对；别的客户 404；编号配错单号 404；作废的 404；子单的图用父单单号取 200；直接开子单拿父单那行 404", async () => {
      const fam = await seedShipment({ children: 1 });
      const { lm: parentLm } = await signedWith(1, fam);
      const { lm: childLm } = await signedWith(1, fam.children[0]);
      const pRefs = await refsOf(parentLm);
      const cRefs = await refsOf(childLm);
      const mine = await clientPhoto(fam.no, pRefs[1], CLIENT);
      assert.equal(mine.status, 200, mine.message);
      assert.equal(mine.data.base64, img(2));
      const other = await clientPhoto(fam.no, pRefs[1], CLIENT2);
      assert.equal(other.status, 404, "别的客户取到了");
      assert.ok(!other.text.includes(img(2)));
      // 别的客户拿自己的单号配上这张图的编号
      const theirs = await seedShipment({ client: CLIENT2.userId });
      assert.equal((await clientPhoto(theirs.no, pRefs[0], CLIENT2)).status, 404, "编号配别的单号取到了");
      // 同一个客户另一票货的单号配这张图的编号
      const mineOther = await seedShipment();
      assert.equal((await clientPhoto(mineOther.no, pRefs[0], CLIENT)).status, 404, "编号配自己另一票的单号取到了");
      assert.equal((await clientPhoto(fam.no, cRefs[1], CLIENT)).status, 200, "子单的图用父单单号取不到");
      assert.equal((await clientPhoto(fam.children[0].no, pRefs[0], CLIENT)).status, 404, "直接开子单取到了父单那行的图");
      assert.equal((await voidRef(parentLm, pRefs[1])).status, 200);
      assert.equal((await clientPhoto(fam.no, pRefs[1], CLIENT)).status, 404, "作废的还取得到");
      assert.equal((await clientPhoto(fam.no, "m.乱写", CLIENT)).status, 400);
    });

    await check("B3 员工 / 管理员同公司都能取；别家公司的员工 404", async () => {
      const fam = await seedShipment();
      const { lm } = await signedWith(1, fam);
      const refs = await refsOf(lm);
      for (const a of [STAFF, ADMIN]) assert.equal((await clientPhoto(fam.no, refs[1], a)).status, 200);
      assert.equal((await clientPhoto(fam.no, refs[1], OTHER_STAFF)).status, 404);
      assert.equal((await photoOf(lm, refs[1], OTHER_STAFF)).status, 404);
    });

    await check("C1 作废：员工 403；管理员作废补传那张 → 张数 -1、编号里没了、谁都取不到、库里记了谁什么时候（不真删）", async () => {
      const { lm } = await signedWith(2);
      const refs = await refsOf(lm);
      assert.equal((await voidRef(lm, refs[1], STAFF)).status, 403);
      const r = await voidRef(lm, refs[1]);
      assert.equal(r.status, 200, r.message);
      assert.equal(r.data.count, 2);
      const after = await refsOf(lm);
      assert.deepEqual(after, [refs[0], refs[2]]);
      assert.equal((await photoOf(lm, refs[1])).status, 404);
      const row = (await extrasOf(lm)).find((x: Row) => `p.${x.id}` === refs[1]);
      assert.ok(row?.voidedAt, "作废的那张被真删了或没记时间");
      assert.deepEqual([row.voidedBy, row.voidedByName], [ADMIN.userId, ADMIN.name]);
    });

    await check("C2 作废第一张：编号版本对不上 409 什么都不动；对上了 → 最早补传的挪上来当第一张、原图留底（was_main）、新表不重复、编号版本变了", async () => {
      const { lm } = await signedWith(2);
      const refs = await refsOf(lm);
      const stale = refs[0].slice(0, -1) + (refs[0].endsWith("0") ? "1" : "0");
      const r0 = await voidRef(lm, stale);
      assert.equal(r0.status, 409, r0.message);
      assert.equal(await mainOf(lm), img(1));
      const r = await voidRef(lm, refs[0]);
      assert.equal(r.status, 200, r.message);
      assert.equal(await mainOf(lm), img(2), "最早那张补传的没挪上来");
      const rows = await extrasOf(lm);
      const live = rows.filter((x: Row) => !x.voidedAt);
      assert.deepEqual(live.map((x: Row) => Buffer.from(x.content).toString("base64")), [img(3)], "挪上去的那张在新表里还留着（重复了）");
      const archived = rows.filter((x: Row) => x.voidedAt);
      assert.equal(archived.length, 1);
      assert.equal(archived[0].wasMain, true);
      assert.equal(Buffer.from(archived[0].content).toString("base64"), img(1), "原来那张没留底");
      const after = await refsOf(lm);
      assert.equal(after.length, 2);
      assert.notEqual(after[0], refs[0], "第一张换了，编号版本没变（弹窗不会重取）");
      assert.equal((await photoOf(lm, after[0])).data.base64, img(2));
    });

    await check("C3 至少留一张：只剩一张时作废 400；作废过的再作废 404；不是这一行的编号 404", async () => {
      const { lm } = await signedWith(1);
      const refs = await refsOf(lm);
      assert.equal((await voidRef(lm, refs[1])).status, 200);
      const last = await voidRef(lm, (await refsOf(lm))[0]);
      assert.equal(last.status, 400);
      assert.match(last.message, /至少要留一张/);
      assert.equal((await voidRef(lm, refs[1])).status, 404);
      const { lm: other } = await signedWith(1);
      const otherRefs = await refsOf(other);
      assert.equal((await voidRef(lm, otherRefs[1])).status, 404, "拿别的行的编号作废成了");
      assert.equal((await refsOf(lm)).length, 1);
    });

    await check("D1 撤销误签收：图都留着；重新签收只换第一张，补传的不动，张数不变", async () => {
      const { lm } = await signedWith(2);
      const un = await call("POST /admin/lastmile/unsign", ADMIN, { id: lm });
      assert.equal(un.status, 200, un.message);
      assert.equal((await refsOf(lm)).length, 3, "撤销签收把图弄没了");
      assert.equal((await add(lm, img(8))).status, 400, "撤销后（派送中）还能补传");
      assert.equal((await sign(lm, img(7))).status, 200);
      assert.equal(await mainOf(lm), img(7));
      const refs = await refsOf(lm);
      assert.equal(refs.length, 3);
      assert.equal((await photoOf(lm, refs[1])).data.base64, img(2));
    });

    await check("D2 删派送单：补传的图跟着删（外键级联）", async () => {
      const { lm } = await signedWith(2);
      assert.equal((await extrasOf(lm)).length, 2);
      const del = await call("DELETE /admin/lastmile/orders", STAFF, {}, { id: lm });
      assert.equal(del.status, 200, del.message);
      assert.equal(await pm.adminLastmileSignPhoto.count({ where: { lastmileOrderId: lm } }), 0);
    });

    await check("E1 只剩 4 个空位时 6 个人同时补传：正好 4 个成功、2 个 400，最后 5 张", async () => {
      const { lm } = await signedWith(0);
      const results = await Promise.all([10, 11, 12, 13, 14, 15].map((n) => add(lm, img(n))));
      const ok = results.filter((r) => r.status === 200).length;
      const full = results.filter((r) => r.status === 400 && /最多 5 张/.test(r.message)).length;
      assert.deepEqual([ok, full], [4, 2], JSON.stringify(results.map((r) => [r.status, r.message])));
      assert.equal((await refsOf(lm)).length, 5);
    });

    await check("E2 作废第一张和补传同时来：不重复、不丢，张数对得上", async () => {
      const { lm } = await signedWith(1);
      const refs = await refsOf(lm);
      const [v, a] = await Promise.all([voidRef(lm, refs[0]), add(lm, img(20))]);
      assert.equal(a.status, 200, a.message);
      const after = await refsOf(lm);
      const contents = await Promise.all(after.map(async (r) => (await photoOf(lm, r)).data.base64));
      assert.equal(new Set(contents).size, contents.length, "有重复的图");
      if (v.status === 200) {
        assert.equal(after.length, 2);
        assert.ok(!contents.includes(img(1)), "作废的第一张还看得到");
      } else {
        // 补传先提交、第一张的编号版本没变（补传不改派送单那一行），作废照样能成；走到这里说明是别的原因
        assert.fail(`作废没成：${v.status} ${v.message}`);
      }
      assert.ok(contents.includes(img(2)) && contents.includes(img(20)), "补传的图丢了");
    });

    await check("G1 同一张图只存一份：补传一张跟第一张 / 补传的一模一样 → 200 当成传过了、不多占；满 5 张以后重传已有的也不报错", async () => {
      const { lm } = await signedWith(1);
      const d1 = await add(lm, img(1));
      assert.deepEqual([d1.status, d1.data?.duplicate, d1.data?.count], [200, true, 2], d1.message);
      const d2 = await add(lm, img(2));
      assert.deepEqual([d2.status, d2.data?.duplicate, d2.data?.count], [200, true, 2], d2.message);
      assert.equal((await extrasOf(lm)).length, 1, "重复的图被存进去了");
      for (const n of [3, 4, 5]) assert.equal((await add(lm, img(n))).status, 200);
      const again = await add(lm, img(4));
      assert.deepEqual([again.status, again.data?.duplicate], [200, true], "满 5 张以后重传已有的那张报错了（网断了重传会被当成失败）");
      assert.equal((await add(lm, img(6))).status, 400, "满 5 张还能传新的");
      assert.equal((await refsOf(lm)).length, 5);
    });

    await check("G2 撤销签收后重新签收，第一张选了跟某张补传的一模一样：那张补传的删掉（图还在第一张里），不重复", async () => {
      const { lm } = await signedWith(2);
      assert.equal((await call("POST /admin/lastmile/unsign", ADMIN, { id: lm })).status, 200);
      assert.equal((await sign(lm, img(2))).status, 200);
      assert.equal(await mainOf(lm), img(2));
      const live = (await extrasOf(lm)).filter((x: Row) => !x.voidedAt).map((x: Row) => Buffer.from(x.content).toString("base64"));
      assert.deepEqual(live, [img(3)], "跟第一张一样的那张补传的还在（重复了）");
      assert.equal((await refsOf(lm)).length, 2);
    });

    await check("G3 客户看轨迹：挂在别家订单上的脏子单不给（连签收图编号也不给）；员工照旧看得到", async () => {
      const fam = await seedShipment({ children: 1 });
      const other = await seedShipment({ client: CLIENT2.userId });
      const otherOrder = (await pm.shipment.findUnique({ where: { id: other.id }, select: { orderId: true } })).orderId;
      const dirtyId = `zz_smp_dirty${seq}`;
      await pm.shipment.create({ data: {
        id: dirtyId, companyId: CO, orderId: otherOrder, trackingNo: `${fam.no}-9`, parentTrackingNo: fam.no, currentStatus: "outForDelivery",
        warehouseId: "wh_yiwu_01", transportMode: "sea", packageCount: 1, weightKg: 1, volumeM3: 0.1,
      } });
      const { lm: dirtyLm } = await signedWith(1, { id: dirtyId });
      const mine = await track(fam.no, CLIENT);
      assert.equal(mine.status, 200, mine.message);
      assert.deepEqual(mine.data.children.map((c: Row) => c.trackingNo), [fam.children[0].no], "客户看到了挂在别家订单上的子单");
      assert.ok(!mine.text.includes(`${fam.no}-9`), "响应里带出了脏子单");
      const staffView = await track(fam.no, STAFF);
      assert.ok(staffView.data.children.some((c: Row) => c.trackingNo === `${fam.no}-9`), "员工反而看不到了");
      // 客户拿脏子单的编号、配自己父单的单号直接取图：也是 404（dsh 审查第 1 轮补的）
      for (const r of await refsOf(dirtyLm)) assert.equal((await clientPhoto(fam.no, r, CLIENT)).status, 404, `客户取到了别家脏子单的图：${r}`);
    });

    await check("G4 一票送了两趟：给老一趟补第一张、作废老一趟的第一张，都不改那一行的更新时间，轨迹照旧显示新一趟", async () => {
      const ship = await seedShipment({ status: "delivered" });
      const old1 = await seedLastmile(ship.id, { status: "SIGNED", main: null });
      const old2 = await seedLastmile(ship.id, { status: "SIGNED", main: img(1) });
      await pm.adminLastmileSignPhoto.create({ data: {
        id: `zz_smp_x${seq}`, companyId: CO, lastmileOrderId: old2, mime: "image/jpeg", content: Buffer.from(img(2), "base64"), uploadedBy: STAFF.userId, uploadedByName: STAFF.name,
      } });
      await new Promise((r) => setTimeout(r, 20));
      const cur = await seedLastmile(ship.id, { status: "SIGNED", main: img(3) });
      await pm.adminLastmileOrder.update({ where: { id: cur }, data: { driverName: "新一趟司机" } });
      const before = await pm.adminLastmileOrder.findMany({ where: { id: { in: [old1, old2] } }, select: { id: true, updatedAt: true } });
      assert.equal((await add(old1, img(4))).status, 200);
      assert.equal((await voidRef(old2, (await refsOf(old2))[0])).status, 200);
      const after = await pm.adminLastmileOrder.findMany({ where: { id: { in: [old1, old2] } }, select: { id: true, updatedAt: true } });
      for (const b of before) assert.equal(after.find((a: Row) => a.id === b.id).updatedAt.getTime(), b.updatedAt.getTime(), `${b.id} 的更新时间被改了`);
      assert.equal(await mainOf(old1), img(4));
      assert.equal(await mainOf(old2), img(2));
      const t = await track(ship.no, CLIENT);
      assert.equal(t.data.lastmile.driverName, "新一趟司机", "轨迹变成显示老一趟了");
      assert.deepEqual(t.data.lastmile.signPhotos, await refsOf(cur));
    });

    await check("G5 第一张的编号跟着图走：派送单别的字段改了编号不变、照样能作废；第一张换了以后旧编号取不到（404）、作废 409", async () => {
      const { lm, ship } = await signedWith(1);
      const refs = await refsOf(lm);
      await pm.adminLastmileOrder.update({ where: { id: lm }, data: { driverName: "改了司机" } });
      assert.deepEqual(await refsOf(lm), refs, "改司机把第一张的编号改了（管理员作废会误报 409）");
      assert.equal((await photoOf(lm, refs[0])).status, 200);
      assert.equal((await sign(lm, img(9))).status, 200);
      const now = await refsOf(lm);
      assert.notEqual(now[0], refs[0]);
      assert.equal((await photoOf(lm, refs[0])).status, 404, "第一张换了，旧编号还取得到（编号和图对不上）");
      const no = (await pm.shipment.findUnique({ where: { id: ship.id }, select: { trackingNo: true } })).trackingNo;
      assert.equal((await clientPhoto(no, refs[0], CLIENT)).status, 404, "客户拿旧编号还取得到");
      assert.equal((await voidRef(lm, refs[0])).status, 409);
      assert.equal((await voidRef(lm, now[0])).status, 200, "用现在的编号作废不成");
    });

    await check("H1 老接口 /admin/lastmile/sign-image（上线那一刻开着的老页面用）：作废第一张挪位以后给的是新的第一张；没图的老行给 null", async () => {
      const { lm } = await signedWith(1);
      assert.equal((await call("GET /admin/lastmile/sign-image", STAFF, {}, { id: lm })).data.signImageBase64, img(1));
      assert.equal((await voidRef(lm, (await refsOf(lm))[0])).status, 200);
      assert.equal((await call("GET /admin/lastmile/sign-image", STAFF, {}, { id: lm })).data.signImageBase64, img(2), "老接口还在给作废了的那张");
      const ship = await seedShipment({ status: "delivered" });
      const bare = await seedLastmile(ship.id, { status: "SIGNED", main: null });
      assert.equal((await call("GET /admin/lastmile/sign-image", STAFF, {}, { id: bare })).data.signImageBase64, null);
    });

    await check("H2 撤销签收以后不能作废（图要留着等重新签收）：400、一张不少", async () => {
      const { lm } = await signedWith(2);
      const refs = await refsOf(lm);
      assert.equal((await call("POST /admin/lastmile/unsign", ADMIN, { id: lm })).status, 200);
      const r = await voidRef(lm, refs[1]);
      assert.equal(r.status, 400, r.message);
      assert.match(r.message, /撤销签收/);
      assert.equal((await refsOf(lm)).length, 3);
    });

    await check("E3 两个管理员同时作废第一张：只成一个（另一个 409，图刚被换过），不会连作废两张", async () => {
      const { lm } = await signedWith(2);
      const refs = await refsOf(lm);
      const rs = await Promise.all([voidRef(lm, refs[0]), voidRef(lm, refs[0])]);
      assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409], JSON.stringify(rs.map((r) => [r.status, r.message])));
      assert.equal((await refsOf(lm)).length, 2);
    });

    await check("H3 作废第一张和「已签收的再交一张第一张」同时来：排队进行，不重复、不出 500，第一张是最后交的那张", async () => {
      const { lm } = await signedWith(2);
      const refs = await refsOf(lm);
      const [v, sgn] = await Promise.all([voidRef(lm, refs[0]), sign(lm, img(9))]);
      assert.ok([200, 409].includes(v.status), `${v.status} ${v.message}`);
      assert.equal(sgn.status, 200, sgn.message);
      const now = await refsOf(lm);
      const contents = await Promise.all(now.map(async (r) => (await photoOf(lm, r)).data.base64));
      assert.equal(new Set(contents).size, contents.length, "有重复的图");
      assert.equal(await mainOf(lm), img(9), "第一张不是最后交的那张");
    });

    await check("F1 真 HTTP（createApp）：客户令牌取自己的图 200；不带令牌 401", async () => {
      const real = createApp();
      containers.registerContainerRoutes(real);
      adminOps.registerAdminOpsRoutes(real);
      agentPortal.registerAgentPortalRoutes(real);
      const port = await freePort();
      await new Promise<void>((resolve) => real.listen(port, () => resolve()));
      const fam = await seedShipment();
      const { lm } = await signedWith(1, fam);
      const refs = await refsOf(lm);
      const token = signAuthToken({ userId: CLIENT.userId, companyId: CO, role: "client", userName: CLIENT.name, passwordHash: "x", expiresInSeconds: 600 });
      const u = `http://127.0.0.1:${port}/client/shipments/sign-photo?trackingNo=${fam.no}&ref=${encodeURIComponent(refs[1])}`;
      const r1 = await fetch(u, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
      const b1 = await r1.json() as Row;
      assert.equal(r1.status, 200, JSON.stringify(b1).slice(0, 200));
      assert.equal(b1.data.base64, img(2));
      assert.equal(r1.headers.get("cache-control"), "private, no-store", "签收图响应没写「不许缓存」");
      const r2 = await fetch(u, { signal: AbortSignal.timeout(10_000) });
      assert.equal(r2.status, 401);
      // 签收图的读接口都不许缓存：员工 / 管理员那几个、老的 sign-image、代理那个（dsh 审查第 1 轮补的）
      const adminToken = signAuthToken({ userId: ADMIN.userId, companyId: CO, role: "admin", userName: ADMIN.name, passwordHash: "x", expiresInSeconds: 600 });
      const base = `http://127.0.0.1:${port}`;
      for (const pth of [`/admin/lastmile/sign-photo?id=${lm}&ref=${encodeURIComponent(refs[0])}`, `/admin/lastmile/sign-photos?id=${lm}`, `/admin/lastmile/sign-image?id=${lm}`]) {
        const r = await fetch(base + pth, { headers: { authorization: `Bearer ${adminToken}` }, signal: AbortSignal.timeout(10_000) });
        assert.equal(r.status, 200, pth);
        assert.equal(r.headers.get("cache-control"), "private, no-store", `${pth} 没写「不许缓存」`);
      }
      const agentNoToken = await fetch(`${base}/agent/shipments/sign-photo?trackingNo=${fam.no}&ref=${encodeURIComponent(refs[0])}`, { signal: AbortSignal.timeout(10_000) });
      assert.equal(agentNoToken.status, 401);
      assert.equal(agentNoToken.headers.get("cache-control"), "private, no-store", "代理取图那个接口没写「不许缓存」");
    });
  } finally {
    await cleanup();
    const left = (await pm.adminLastmileOrder.count({ where: { companyId: { in: [CO, OTHER_CO] } } }))
      + (await pm.adminLastmileSignPhoto.count({ where: { companyId: { in: [CO, OTHER_CO] } } }))
      + (await pm.shipment.count({ where: { companyId: { in: [CO, OTHER_CO] } } }))
      + (await pm.user.count({ where: { companyId: { in: [CO, OTHER_CO] } } }));
    if (left) { failed++; console.log(`❌ 测试数据没清干净：还剩 ${left} 行`); }
    await prisma.$disconnect();
  }
  console.log(`\n签收图多张：通过 ${passed}，不通过 ${failed}`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
