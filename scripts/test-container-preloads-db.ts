/**
 * 预装柜清单（真 PostgreSQL、真接口，2026-12-20）。
 *
 * 老板：「但还没柜号，没发创建柜子啊」→ 先做清单、再装柜；规则 A（同一票货，预装中的清单加起来不超过还剩的箱数，取消就放回去）、
 * B（装柜管理直接装柜不拦，只提醒；确认装柜时不够就报错让员工调整）。
 *
 * 盯的事：
 *  - A 规则在锁里核：几张清单同时抢同一票货，加起来绝不超过还剩的箱数；取消、移出就放回去。
 *  - 放不进去的逐票写明原因，不悄悄跳过（教训 19）；子单 / 整柜 / 待入库 / 已完结 / 海陆运不符 / 箱数不对都挡。
 *  - B：直接装柜照装、回一句提醒；之后清单详情标出装不上的、确认装柜一次列全、一票都不装。
 *  - 确认装柜走装柜原来那套（拆子单、扣父单、补轨迹），一个事务：锁里才发现的问题（子单号被占）整个撤掉，柜子都不留。
 *  - 两张清单含同几票货、先后反着排，同时确认不互相等死。
 *  - 报关资料：清单上做的带到柜子（同样的货才带），清单装柜后只读。
 *  - 公司隔离（别家的清单当不存在）；谁建的 / 谁确认的、报关资料谁存的只给超管。
 *
 * 只连本机临时库（AGENT_PORTAL_TEST_ALLOW_DB=1）；测试数据全在假公司 zz_preload_co / zz_preload_co2 下，开跑前、跑完后都清干净。
 * 用法：npm run test:container-preloads-db
 */
import assert from "node:assert/strict";
import { parseForm } from "../packages/shared-types/customs-sheet";

type Row = Record<string, any>;
type Auth = { userId: string; companyId: string; role: string; name: string; agentId: null };

const CO = "zz_preload_co";
const CO2 = "zz_preload_co2";
const P = "zz_pl_";
const WH = `${P}wh`;
const STAFF: Auth = { userId: `${P}staff`, companyId: CO, role: "staff", name: "预装测试员工", agentId: null };
const ADMIN: Auth = { userId: `${P}admin`, companyId: CO, role: "admin", name: "预装测试超管", agentId: null };
const STAFF2: Auth = { userId: `${P}staff2`, companyId: CO2, role: "staff", name: "别家员工", agentId: null };
const CLIENT = `${P}client`;
const CLIENT_CO2 = `${P}client_co2`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let failures = 0;
let passed = 0;
async function test(label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${label}`);
  } catch (e) {
    failures++;
    console.log(`  ❌ ${label}\n     ${e instanceof Error ? (e.stack ?? e.message).split("\n").slice(0, 6).join("\n     ") : String(e)}`);
  }
}

async function main(): Promise<void> {
  const url = new URL(process.env.DATABASE_URL || "postgresql://disabled");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.searchParams.has("host")
      || process.env.AGENT_PORTAL_TEST_ALLOW_DB !== "1") {
    console.log("⚠️ 跳过：只在本机专用临时库运行（AGENT_PORTAL_TEST_ALLOW_DB=1）—— 这一项等于没测");
    return;
  }
  process.env.NODE_ENV = process.env.NODE_ENV || "test";
  const { prisma } = await import("../apps/api/src/db/prisma");
  const { BusinessError } = await import("../apps/api/src/modules/core/business-error");
  const pm: any = prisma;

  const routes = new Map<string, Function>();
  const app: any = { listen() {} };
  for (const m of ["get", "post", "put", "patch", "delete"]) app[m] = (p: string, h: Function) => routes.set(`${m.toUpperCase()} ${p}`, h);
  (await import("../apps/api/src/modules/container-preloads/routes")).registerContainerPreloadRoutes(app);
  (await import("../apps/api/src/modules/loading-manifests/routes")).registerLoadingManifestRoutes(app);
  (await import("../apps/api/src/modules/customs-sheets/routes")).registerCustomsSheetRoutes(app);

  async function call(key: string, auth: Auth, body: Row | undefined = undefined, query: Record<string, string> = {}): Promise<{ status: number; data: any; message: string }> {
    const handler = routes.get(key);
    if (!handler) throw new Error(`没有这个接口：${key}`);
    let status = 200;
    let raw: any;
    const res: any = { status(s: number) { status = s; return res; }, json(p: any) { raw = p; }, setHeader() {} };
    const path = key.split(" ")[1];
    try {
      await handler({ method: key.split(" ")[0], path, body, query, headers: {}, auth }, res);
    } catch (e) {
      if (e instanceof BusinessError) { status = e.httpStatus; raw = { code: e.code, message: e.message }; } else throw e;
    }
    return { status, data: raw?.data, message: raw?.message ?? raw?.data?.message ?? "" };
  }
  async function must(key: string, auth: Auth, body?: Row, query: Record<string, string> = {}): Promise<any> {
    const r = await call(key, auth, body, query);
    assert.equal(r.status, 200, `${key} 失败：${r.status} ${r.message}`);
    return r.data;
  }

  async function cleanup(): Promise<void> {
    for (const companyId of [CO, CO2]) {
      await pm.customsSheetPhoto.deleteMany({ where: { companyId } });
      await pm.customsSheetRevision.deleteMany({ where: { companyId } });
      await pm.containerPreloadItem.deleteMany({ where: { companyId } });
      await pm.containerPreload.deleteMany({ where: { companyId } });
      const boxes = await pm.container.findMany({ where: { companyId }, select: { id: true } });
      await pm.shipmentContainerItem.deleteMany({ where: { containerId: { in: boxes.map((b: Row) => b.id) } } });
      await pm.containerPushEntry.deleteMany({ where: { companyId } });
      await pm.containerPushBatch.deleteMany({ where: { companyId } });
      await pm.container.deleteMany({ where: { companyId } });
      await pm.statusLog.deleteMany({ where: { companyId } });
      await pm.shipment.deleteMany({ where: { companyId } });
      await pm.orderProductImage.deleteMany({ where: { companyId } });
      await pm.orderProduct.deleteMany({ where: { companyId } });
      await pm.order.deleteMany({ where: { companyId } });
      await pm.auditLog.deleteMany({ where: { companyId } });
      await pm.user.deleteMany({ where: { companyId } });
    }
  }

  let seq = 0;
  const uniq = (tag: string) => `ZZPL${tag}${Date.now().toString(36).toUpperCase()}${seq++}`;
  type Seed = { pieces?: number; mode?: string; status?: string; company?: string; client?: string;
    products?: Array<{ boxes: number; kg?: number; name: string }>; image?: boolean; trackingNo?: string; parentTrackingNo?: string };
  async function seed(o: Seed = {}): Promise<{ trackingNo: string; id: string; orderId: string; imageId?: string }> {
    const pieces = o.pieces ?? 5;
    const companyId = o.company ?? CO;
    const trackingNo = o.trackingNo ?? uniq("T");
    const orderId = `${P}o_${trackingNo}`;
    await pm.order.create({ data: {
      id: orderId, companyId, clientId: o.client ?? (companyId === CO ? CLIENT : CLIENT_CO2), warehouseId: WH, itemName: "测试货",
      productQuantity: pieces, packageCount: pieces, packageUnit: "箱", transportMode: o.mode ?? "sea",
      receiverNameTh: "测试收货人", receiverPhoneTh: "000", receiverAddressTh: "测试地址",
    } });
    if (o.products) {
      await pm.orderProduct.createMany({ data: o.products.map((p, i) => ({
        companyId, orderId, sortOrder: i, packageCount: p.boxes, weightKg: p.kg ?? 2, lengthCm: 40, widthCm: 30, heightCm: 20,
        productQuantity: 10, itemName: p.name,
      })) });
    }
    let imageId: string | undefined;
    if (o.image) {
      imageId = `${P}img_${trackingNo}`;
      await pm.orderProductImage.create({ data: { id: imageId, companyId, orderId, fileName: "a.png", mime: "image/png", contentBase64: PNG, uploadedBy: STAFF.userId } });
    }
    const id = `${P}s_${trackingNo}`;
    await pm.shipment.create({ data: {
      id, companyId, orderId, trackingNo, parentTrackingNo: o.parentTrackingNo ?? null, currentStatus: o.status ?? "inWarehouseCN", warehouseId: WH,
      packageCount: pieces, volumeM3: 0.1 * pieces, weightKg: 10 * pieces, transportMode: o.mode ?? "sea",
    } });
    return { trackingNo, id, orderId, imageId };
  }
  const newPreload = async (auth: Auth = STAFF, mode = "sea"): Promise<{ id: string; preloadNo: string }> =>
    (await must("POST /staff/container-preloads", auth, { warehouseId: WH, transportMode: mode, note: "" })).preload;
  const put = (preloadId: string, items: Array<{ trackingNo: string; pieces?: unknown }>, auth: Auth = STAFF) =>
    call("POST /staff/container-preloads/items", auth, { items }, { id: preloadId });
  const detail = async (preloadId: string, auth: Auth = STAFF) => must("GET /staff/container-preloads/detail", auth, undefined, { id: preloadId });
  const pkg = async (id: string): Promise<number> => (await pm.shipment.findUnique({ where: { id }, select: { packageCount: true } })).packageCount;
  const reservedOpen = async (shipmentId: string): Promise<number> =>
    (await pm.containerPreloadItem.findMany({ where: { shipmentId, preload: { status: "open" } }, select: { pieces: true } })).reduce((n: number, r: Row) => n + r.pieces, 0);
  const newBox = async (mode = "sea"): Promise<string> =>
    (await must("POST /staff/loading-manifests", STAFF, { warehouse: WH, transportMode: mode, containerNo: uniq("BOX") })).manifest.id;

  await cleanup();
  try {
    await pm.user.createMany({ data: [
      { id: STAFF.userId, companyId: CO, role: "staff", name: STAFF.name, passwordHash: "x", phone: STAFF.userId, status: "active" },
      { id: ADMIN.userId, companyId: CO, role: "admin", name: ADMIN.name, passwordHash: "x", phone: ADMIN.userId, status: "active" },
      { id: CLIENT, companyId: CO, role: "client", name: "预装测试客户", passwordHash: "x", phone: CLIENT, status: "active" },
      { id: STAFF2.userId, companyId: CO2, role: "staff", name: STAFF2.name, passwordHash: "x", phone: STAFF2.userId, status: "active" },
      { id: CLIENT_CO2, companyId: CO2, role: "client", name: "别家客户", passwordHash: "x", phone: CLIENT_CO2, status: "active" },
    ] });

    console.log("【建清单】");
    await test("P1 仓库、海陆运必选；清单号 YZ-日期-三位、当天往上加；客户 / 代理 / 没登录进不来", async () => {
      assert.equal((await call("POST /staff/container-preloads", STAFF, { transportMode: "sea" })).status, 400);
      assert.equal((await call("POST /staff/container-preloads", STAFF, { warehouseId: WH, transportMode: "air" })).status, 400);
      const a = await newPreload();
      const b = await newPreload();
      assert.match(a.preloadNo, /^YZ-\d{8}-\d{3}$/);
      assert.equal(Number(b.preloadNo.slice(-3)), Number(a.preloadNo.slice(-3)) + 1, `${a.preloadNo} 之后应该是下一个号，实际 ${b.preloadNo}`);
      for (const role of ["client", "agent"]) {
        assert.equal((await call("GET /staff/container-preloads", { ...STAFF, role }, undefined, {})).status, 403);
        assert.equal((await call("POST /staff/container-preloads", { ...STAFF, role }, { warehouseId: WH, transportMode: "sea" })).status, 403);
      }
      assert.equal((await call("GET /staff/container-preloads", undefined as any)).status, 401);
    });

    console.log("【放运单：A 规则】");
    await test("A1 同一票 10 箱：甲放 6、乙不填箱数自动放剩下的 4、丙一箱都放不进（写明哪几张占了几箱）；甲改成 7 不行、改成 5 行", async () => {
      const s = await seed({ pieces: 10 });
      const a = await newPreload(); const b = await newPreload(); const c = await newPreload();
      let r = await put(a.id, [{ trackingNo: s.trackingNo, pieces: 6 }]);
      assert.deepEqual(r.data.results.map((x: Row) => [x.ok, x.pieces]), [[true, 6]]);
      r = await put(b.id, [{ trackingNo: s.trackingNo }]);
      assert.deepEqual(r.data.results.map((x: Row) => [x.ok, x.pieces]), [[true, 4]], "不填箱数 = 这张最多能放的全部");
      r = await put(c.id, [{ trackingNo: s.trackingNo, pieces: 1 }]);
      assert.equal(r.data.results[0].ok, false);
      assert.match(r.data.results[0].message, /没有可预装的箱数/);
      assert.ok(r.data.results[0].message.includes(`${a.preloadNo} 6 箱`) && r.data.results[0].message.includes(`${b.preloadNo} 4 箱`), r.data.results[0].message);
      r = await put(a.id, [{ trackingNo: s.trackingNo, pieces: 7 }]);
      assert.equal(r.data.results[0].ok, false);
      assert.match(r.data.results[0].message, /最多还能放 6 箱/);
      r = await put(a.id, [{ trackingNo: s.trackingNo, pieces: 5 }]);
      assert.deepEqual([r.data.results[0].ok, r.data.results[0].updated, r.data.updated], [true, true, 1], "已经在清单里再放一次 = 改箱数");
      assert.equal(await reservedOpen(s.id), 9);
      assert.equal(await pkg(s.id), 10, "排进清单不动运单");
      const d = await detail(a.id);
      assert.deepEqual([d.items[0].pieces, d.items[0].remaining, d.items[0].reservedOther, d.items[0].maxPieces], [5, 10, 4, 6]);
    });

    await test("A2 放不进去的逐票写明原因、一票不漏：子单、整柜、待入库、已签收、转出中、海陆运不符、查无此号、箱数不是正整数", async () => {
      const pre = await newPreload();
      const parent = await seed({ pieces: 4 });
      const child = await seed({ pieces: 2, trackingNo: `${parent.trackingNo}-9`, parentTrackingNo: parent.trackingNo });
      const fcl = await seed({ pieces: 3 });
      const fclBox = `${P}fclbox_${seq++}`;
      await pm.container.create({ data: { id: fclBox, companyId: CO, containerNo: uniq("FCL"), containerType: "40HQ", warehouseId: WH, isFcl: true } });
      await pm.shipmentContainerItem.create({ data: { containerId: fclBox, shipmentId: fcl.id, loadedPieceCount: 3, loadedVolumeM3: 0.3 } });
      const pending = await seed({ status: "pendingInbound" });
      const done = await seed({ status: "delivered" });
      const moving = await seed({ status: "originTransferPending" });
      const land = await seed({ mode: "land" });
      const ok = await seed({ pieces: 3 });
      const input = [
        { trackingNo: child.trackingNo }, { trackingNo: fcl.trackingNo }, { trackingNo: pending.trackingNo }, { trackingNo: done.trackingNo },
        { trackingNo: moving.trackingNo }, { trackingNo: land.trackingNo }, { trackingNo: "ZZPL-NOPE" },
        { trackingNo: ok.trackingNo, pieces: "abc" }, { trackingNo: ok.trackingNo, pieces: 0 }, { trackingNo: ok.trackingNo, pieces: 1.5 },
        { trackingNo: "" }, { trackingNo: ok.trackingNo, pieces: 2 },
      ];
      const r = await put(pre.id, input);
      assert.equal(r.status, 200);
      const res = r.data.results as Row[];
      assert.equal(res.length, input.length, "每一票都要有结果");
      const expect = [/子运单/, /整柜/, /待入库/, /已签收/, /转出/, /海运|陆运/, /未找到/, /箱数/, /箱数/, /箱数/, /不能为空/];
      expect.forEach((re, i) => { assert.equal(res[i].ok, false, `第 ${i + 1} 票不该放进去`); assert.match(res[i].message, re, `第 ${i + 1} 票：${res[i].message}`); });
      assert.deepEqual([res[11].ok, res[11].pieces], [true, 2]);
      assert.deepEqual([r.data.added, r.data.failed], [1, 11]);
      assert.equal((await call("POST /staff/container-preloads/items", STAFF, { items: Array.from({ length: 201 }, () => ({ trackingNo: "X" })) }, { id: pre.id })).status, 400);
    });

    await test("A3 并发：4 张清单同时抢同一票 8 箱的全部 → 只有 1 张抢到；再 4 张同时各要 3 箱 → 只有 2 张成功，加起来不超过还剩的", async () => {
      const s = await seed({ pieces: 8 });
      const lists = await Promise.all([1, 2, 3, 4].map(() => newPreload()));
      let rs = await Promise.all(lists.map((l) => put(l.id, [{ trackingNo: s.trackingNo, pieces: 8 }])));
      assert.equal(rs.filter((r) => r.data.results[0].ok).length, 1, JSON.stringify(rs.map((r) => r.data.results[0])));
      assert.equal(await reservedOpen(s.id), 8);
      const s2 = await seed({ pieces: 8 });
      rs = await Promise.all(lists.map((l) => put(l.id, [{ trackingNo: s2.trackingNo, pieces: 3 }])));
      assert.equal(rs.filter((r) => r.data.results[0].ok).length, 2, JSON.stringify(rs.map((r) => r.data.results[0])));
      assert.equal(await reservedOpen(s2.id), 6);
    });

    await test("A4 取消就放回去：取消后别的清单能放；取消的清单不能再放 / 移出 / 改备注 / 确认 / 再取消（409）；列表按状态筛得到", async () => {
      const s = await seed({ pieces: 4 });
      const a = await newPreload(); const b = await newPreload();
      assert.equal((await put(a.id, [{ trackingNo: s.trackingNo }])).data.results[0].pieces, 4);
      assert.equal((await put(b.id, [{ trackingNo: s.trackingNo }])).data.results[0].ok, false);
      const itemId = (await detail(a.id)).items[0].id;
      await must("POST /staff/container-preloads/cancel", STAFF, {}, { id: a.id });
      assert.equal((await put(b.id, [{ trackingNo: s.trackingNo }])).data.results[0].pieces, 4, "取消后箱数放回去了");
      assert.equal((await put(a.id, [{ trackingNo: s.trackingNo, pieces: 1 }])).status, 409);
      assert.equal((await call("POST /staff/container-preloads/items/remove", STAFF, { itemId }, { id: a.id })).status, 409);
      assert.equal((await call("POST /staff/container-preloads/note", STAFF, { note: "x" }, { id: a.id })).status, 409);
      assert.equal((await call("POST /staff/container-preloads/confirm", STAFF, { containerNo: uniq("BOX") }, { id: a.id })).status, 409);
      assert.equal((await call("POST /staff/container-preloads/cancel", STAFF, {}, { id: a.id })).status, 409);
      const cancelled = await must("GET /staff/container-preloads", STAFF, undefined, { status: "cancelled" });
      assert.ok(cancelled.items.some((x: Row) => x.id === a.id));
      const open = await must("GET /staff/container-preloads", STAFF, undefined, { status: "open", q: s.trackingNo });
      assert.deepEqual(open.items.map((x: Row) => x.id), [b.id], "按里面的运单号搜得到");
    });

    await test("A5 移出一票：箱数放回去；再移一次 404；备注能改", async () => {
      const s = await seed({ pieces: 3 });
      const a = await newPreload(); const b = await newPreload();
      await put(a.id, [{ trackingNo: s.trackingNo }]);
      const itemId = (await detail(a.id)).items[0].id;
      await must("POST /staff/container-preloads/items/remove", STAFF, { itemId }, { id: a.id });
      assert.equal((await call("POST /staff/container-preloads/items/remove", STAFF, { itemId }, { id: a.id })).status, 404);
      assert.equal((await put(b.id, [{ trackingNo: s.trackingNo }])).data.results[0].pieces, 3);
      await must("POST /staff/container-preloads/note", STAFF, { note: "下周一装" }, { id: a.id });
      assert.equal((await detail(a.id)).note, "下周一装");
    });

    console.log("【B：直接装柜不拦，只提醒】");
    await test("B1 被清单占着照样能直接装：剩的不够 → 提醒「会不够」；够 → 提醒「也排在清单里」；不在清单里 → 没提醒", async () => {
      const s = await seed({ pieces: 5 });
      const a = await newPreload();
      await put(a.id, [{ trackingNo: s.trackingNo, pieces: 5 }]);
      const box = await newBox();
      let r = await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: s.trackingNo, pieceCount: 3 }, { id: box });
      assert.ok(r.warning?.includes(a.preloadNo) && r.warning.includes("只剩 2 箱") && r.warning.includes("不够"), r.warning);
      assert.equal(await pkg(s.id), 2, "照装了");
      const s2 = await seed({ pieces: 6 });
      const b = await newPreload();
      await put(b.id, [{ trackingNo: s2.trackingNo, pieces: 2 }]);
      r = await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: s2.trackingNo, pieceCount: 3 }, { id: box });
      assert.ok(r.warning?.includes(b.preloadNo) && r.warning.includes("还剩 3 箱，够"), r.warning);
      const s3 = await seed({ pieces: 2 });
      r = await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: s3.trackingNo }, { id: box });
      assert.equal(r.warning, null);
    });

    await test("B2 装走以后：清单详情标出装不上的；确认装柜把装不上的几票一次列全、一票不装、柜子不建；改了箱数再确认就成", async () => {
      const s = await seed({ pieces: 5 });
      const t = await seed({ pieces: 4 });
      const ok = await seed({ pieces: 2 });
      const a = await newPreload();
      await put(a.id, [{ trackingNo: ok.trackingNo }, { trackingNo: s.trackingNo, pieces: 5 }, { trackingNo: t.trackingNo, pieces: 4 }]);
      const box = await newBox();
      await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: s.trackingNo, pieceCount: 3 }, { id: box });
      await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: t.trackingNo, pieceCount: 1 }, { id: box });
      const d = await detail(a.id);
      assert.equal(d.problems.length, 2);
      assert.ok(d.problems[0].startsWith(s.trackingNo) && d.problems[0].includes("只剩 2 箱"), d.problems[0]);
      assert.ok(d.problems[1].startsWith(t.trackingNo) && d.problems[1].includes("只剩 3 箱"), d.problems[1]);
      const boxesBefore = await pm.container.count({ where: { companyId: CO } });
      const no = uniq("BOX");
      const r = await call("POST /staff/container-preloads/confirm", STAFF, { containerNo: no }, { id: a.id });
      assert.equal(r.status, 409);
      assert.ok(r.message.includes(s.trackingNo) && r.message.includes(t.trackingNo) && r.message.includes("本次没有装柜"), `两票要一次列全：${r.message}`);
      assert.equal(await pm.container.count({ where: { companyId: CO } }), boxesBefore, "柜子不建");
      assert.equal(await pkg(ok.id), 2, "能装的那票也没装");
      assert.equal((await put(a.id, [{ trackingNo: s.trackingNo, pieces: 2 }, { trackingNo: t.trackingNo, pieces: 3 }])).data.added + 0, 0);
      const done = await must("POST /staff/container-preloads/confirm", STAFF, { containerNo: no }, { id: a.id });
      assert.equal(done.bills, 3);
      assert.deepEqual([await pkg(s.id), await pkg(t.id), await pkg(ok.id)], [0, 0, 0]);
    });

    await test("B3 两张清单各排 3 箱、直接装柜后只剩 4 箱：两张同时确认 → 一张成、一张在锁里发现不够整个撤掉（不多装、不建第二个柜）", async () => {
      const s = await seed({ pieces: 6 });
      const a = await newPreload(); const b = await newPreload();
      await put(a.id, [{ trackingNo: s.trackingNo, pieces: 3 }]);
      await put(b.id, [{ trackingNo: s.trackingNo, pieces: 3 }]);
      await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: s.trackingNo, pieceCount: 2 }, { id: await newBox() });
      const da = await detail(a.id);
      assert.equal(da.problems.length, 0, "单看一张够");
      assert.match(da.items[0].warning ?? "", /加起来超了/);
      const boxesBefore = await pm.container.count({ where: { companyId: CO } });
      const rs = await Promise.all([a, b].map((l) => call("POST /staff/container-preloads/confirm", STAFF, { containerNo: uniq("BOX") }, { id: l.id })));
      assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409], JSON.stringify(rs.map((r) => r.message)));
      assert.match(rs.find((r) => r.status === 409)!.message, /本次没有装柜/);
      assert.equal(await pkg(s.id), 1);
      assert.equal(await pm.container.count({ where: { companyId: CO } }), boxesBefore + 1);
    });

    console.log("【确认装柜】");
    await test("C1 确认装柜：建柜、按清单拆子单装进去（父单扣剩、子单已装柜、有轨迹）、清单标已装柜；报关资料带过去、清单那份变只读", async () => {
      const s6 = await seed({ pieces: 10, products: [{ boxes: 6, name: "杯子" }, { boxes: 4, name: "盘子" }], image: true });
      const s7 = await seed({ pieces: 4, image: true });
      const pre = await newPreload();
      await put(pre.id, [{ trackingNo: s6.trackingNo, pieces: 6 }, { trackingNo: s7.trackingNo }]);
      // 清单上先做报关资料：杯子 6 箱、材质塑料
      const sheet = await must("GET /staff/customs-sheets", STAFF, undefined, { preload: pre.id });
      assert.deepEqual([sheet.sheet.kind, sheet.sheet.no, sheet.sheet.editable, sheet.source.bills.length], ["preload", pre.preloadNo, true, 2]);
      const form = structuredClone(sheet.form);
      form.bills[0].lines[0].boxes = "6"; form.bills[0].lines[1].boxes = "0";
      form.bills[0].lines[0].material = "塑料"; form.bills[0].lines[0].photo = s6.imageId;
      form.bills[1].lines[0].photo = s7.imageId;
      const saved = await must("POST /staff/customs-sheets/save", STAFF, { form, note: "按装箱单 T1", baseVersion: 0, sourceHash: sheet.sourceHash, reviewed: false }, { preload: pre.id });
      assert.equal(saved.version, 1);

      const no = uniq("BOX");
      const r = await must("POST /staff/container-preloads/confirm", STAFF, { containerNo: no, carrierInfo: "测试船" }, { id: pre.id });
      assert.deepEqual([r.containerNo, r.bills, r.partial, r.customs.carried, r.customs.version, r.customs.fromVersion, r.customs.reset], [no, 2, 1, true, 1, 1, []]);
      const box = await pm.container.findUnique({ where: { id: r.containerId } });
      assert.deepEqual([box.containerNo, box.companyId, box.warehouseId, box.transportMode, box.currentStatus, box.carrierName], [no, CO, WH, "sea", "LOADING", "测试船"]);
      const kids = await pm.shipment.findMany({ where: { parentTrackingNo: { in: [s6.trackingNo, s7.trackingNo] } }, orderBy: { trackingNo: "asc" } });
      assert.deepEqual(kids.map((k: Row) => [k.trackingNo, k.packageCount, k.currentStatus]).sort(),
        [[`${s6.trackingNo}-1`, 6, "loaded"], [`${s7.trackingNo}-1`, 4, "loaded"]].sort());
      assert.deepEqual([await pkg(s6.id), await pkg(s7.id)], [4, 0]);
      const items = await pm.shipmentContainerItem.findMany({ where: { containerId: r.containerId } });
      assert.deepEqual(items.map((i: Row) => i.loadedPieceCount).sort(), [4, 6]);
      assert.ok((await pm.statusLog.count({ where: { shipmentId: { in: kids.map((k: Row) => k.id) } } })) >= 2, "子单有轨迹");
      const p = await pm.containerPreload.findUnique({ where: { id: pre.id } });
      assert.deepEqual([p.status, p.containerId, !!p.closedAt, p.closedById], ["loaded", r.containerId, true, STAFF.userId]);

      // 柜子的报关资料：第 1 版就是清单上那份，单号换成了柜里的子单号，备注写明从哪张清单带来
      const boxSheet = await must("GET /staff/customs-sheets", STAFF, undefined, { id: r.containerId });
      assert.deepEqual([boxSheet.version, boxSheet.latest, boxSheet.stale], [1, 1, false]);
      assert.match(boxSheet.history[0].note, new RegExp(`确认装柜时从预装清单 ${pre.preloadNo} 第 1 版带入`));
      const b6 = boxSheet.form.bills.find((_: Row, i: number) => boxSheet.source.bills[i].shipmentNo === `${s6.trackingNo}-1`);
      assert.deepEqual([b6.reference, b6.lines[0].boxes, b6.lines[0].material, b6.lines[0].photo], [`${s6.trackingNo}-1`, "6", "塑料", s6.imageId]);
      assert.equal(await pm.customsSheetPhoto.count({ where: { companyId: CO, sheetKind: "container", sheetId: r.containerId } }), 2, "两张配图留档都抄过去了");
      for (const imageId of [s6.imageId!, s7.imageId!]) {
        const photo = await must("GET /staff/customs-sheets/photo", STAFF, undefined, { id: r.containerId, version: "1", imageId });
        assert.deepEqual([photo.mime, photo.base64], ["image/png", PNG], `${imageId} 读回来的图对不上`);
      }
      // 清单那份只读
      const after = await must("GET /staff/customs-sheets", STAFF, undefined, { preload: pre.id });
      assert.deepEqual([after.sheet.editable, after.sheet.containerNo], [false, no]);
      const again = await call("POST /staff/customs-sheets/save", STAFF, { form, note: "再改", baseVersion: 1, sourceHash: after.sourceHash, reviewed: true }, { preload: pre.id });
      assert.equal(again.status, 409);
      assert.match(again.message, /已经确认装柜/);
      assert.equal((await put(pre.id, [{ trackingNo: s6.trackingNo, pieces: 1 }])).status, 409);
      // 候选：装完的那票不再出现，装了一部分的那票还剩 4 箱
      const next = await newPreload();
      const cand = await must("GET /staff/container-preloads/candidates", STAFF, undefined, { id: next.id, q: "ZZPL" });
      assert.ok(!cand.items.some((c: Row) => c.trackingNo === s7.trackingNo || c.trackingNo.startsWith(`${s6.trackingNo}-`)));
      assert.equal(cand.items.find((c: Row) => c.trackingNo === s6.trackingNo)?.remaining, 4);
    });

    await test("C2 锁里才发现的问题（子单号被别的运单占了）：整个撤掉 —— 柜子不留、前面那票也没装、没有轨迹、清单还是预装中", async () => {
      const s8 = await seed({ pieces: 3 });
      const s9 = await seed({ pieces: 2 });
      await seed({ pieces: 1, trackingNo: `${s9.trackingNo}-1` });
      const pre = await newPreload();
      await put(pre.id, [{ trackingNo: s8.trackingNo }, { trackingNo: s9.trackingNo }]);
      assert.equal((await detail(pre.id)).problems.length, 0, "确认前核不出来");
      const logs = await pm.statusLog.count({ where: { companyId: CO } });
      const no = uniq("BOX");
      const r = await call("POST /staff/container-preloads/confirm", STAFF, { containerNo: no }, { id: pre.id });
      assert.equal(r.status, 409);
      assert.ok(r.message.includes(s9.trackingNo) && r.message.includes("已经被另一张运单占用") && r.message.includes("本次没有装柜"), r.message);
      assert.equal(await pm.container.count({ where: { containerNo: no } }), 0);
      assert.equal(await pkg(s8.id), 3);
      assert.equal(await pm.shipment.count({ where: { parentTrackingNo: s8.trackingNo } }), 0);
      assert.equal(await pm.statusLog.count({ where: { companyId: CO } }), logs);
      assert.equal((await pm.containerPreload.findUnique({ where: { id: pre.id } })).status, "open");
    });

    await test("C3 两张清单含同两票货、先后反着排：同时确认 5 轮，每轮两张都成（不互相等死），箱数一箱不差", async () => {
      for (let round = 0; round < 5; round++) {
        const x = await seed({ pieces: 10 }); const y = await seed({ pieces: 10 });
        const a = await newPreload(); const b = await newPreload();
        await put(a.id, [{ trackingNo: x.trackingNo, pieces: 3 }]); await put(a.id, [{ trackingNo: y.trackingNo, pieces: 3 }]);
        await put(b.id, [{ trackingNo: y.trackingNo, pieces: 3 }]); await put(b.id, [{ trackingNo: x.trackingNo, pieces: 3 }]);
        const rs = await Promise.all([a, b].map((l) => call("POST /staff/container-preloads/confirm", STAFF, { containerNo: uniq("BOX") }, { id: l.id })));
        assert.deepEqual(rs.map((r) => r.status), [200, 200], `第 ${round + 1} 轮：${rs.map((r) => r.message).join(" | ")}`);
        assert.deepEqual([await pkg(x.id), await pkg(y.id)], [4, 4]);
      }
    });

    await test("C4 柜号重复、没填柜号、空清单都不让确认", async () => {
      const s = await seed({ pieces: 1 });
      const pre = await newPreload();
      assert.equal((await call("POST /staff/container-preloads/confirm", STAFF, { containerNo: uniq("BOX") }, { id: pre.id })).status, 400, "空清单");
      await put(pre.id, [{ trackingNo: s.trackingNo }]);
      assert.equal((await call("POST /staff/container-preloads/confirm", STAFF, {}, { id: pre.id })).status, 400);
      const taken = await pm.container.findFirst({ where: { companyId: CO }, select: { containerNo: true } });
      const r = await call("POST /staff/container-preloads/confirm", STAFF, { containerNo: taken.containerNo }, { id: pre.id });
      assert.equal(r.status, 409);
      assert.match(r.message, /已存在/);
      assert.equal(await pkg(s.id), 1);
    });

    await test("C5 两张清单用同一个柜号同时确认（确认前都核不出来）：一张成、另一张在事务里撞柜号整个撤掉，提示说的是柜号", async () => {
      const x = await seed({ pieces: 2 }); const y = await seed({ pieces: 2 });
      const a = await newPreload(); const b = await newPreload();
      await put(a.id, [{ trackingNo: x.trackingNo }]); await put(b.id, [{ trackingNo: y.trackingNo }]);
      const no = uniq("SAME");
      const rs = await Promise.all([a, b].map((l) => call("POST /staff/container-preloads/confirm", STAFF, { containerNo: no }, { id: l.id })));
      assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409], JSON.stringify(rs.map((r) => r.message)));
      assert.match(rs.find((r) => r.status === 409)!.message, new RegExp(`柜号 ${no} 已存在`));
      assert.equal(await pm.container.count({ where: { containerNo: no } }), 1);
      const lost = rs[0].status === 409 ? x : y;
      assert.equal(await pkg(lost.id), 2, "没装成的那张一箱没动");
    });

    await test("C6 报关资料带不过来的票（清单存版后改了箱数、多款产品只装一部分）：柜子第 1 版只存带得过来的、整份过得了校验；打开柜子按「货有变化」列出来，核对后能存第 2 版（dsh 第 1 轮必须修）", async () => {
      const multi = await seed({ pieces: 10, products: [{ boxes: 6, name: "杯子" }, { boxes: 4, name: "盘子" }] });
      const single = await seed({ pieces: 3 });
      const pre = await newPreload();
      await put(pre.id, [{ trackingNo: multi.trackingNo, pieces: 6 }, { trackingNo: single.trackingNo }]);
      const sheet = await must("GET /staff/customs-sheets", STAFF, undefined, { preload: pre.id });
      const form = structuredClone(sheet.form);
      form.bills[0].lines[0].boxes = "6"; form.bills[0].lines[1].boxes = "0";
      form.bills[1].lines[0].material = "棉";
      await must("POST /staff/customs-sheets/save", STAFF, { form, note: "预排", baseVersion: 0, sourceHash: sheet.sourceHash, reviewed: false }, { preload: pre.id });
      // 存完版本又把多款产品那票改成 5 箱：清单上存的那版跟要装的对不上了
      assert.equal((await put(pre.id, [{ trackingNo: multi.trackingNo, pieces: 5 }])).data.results[0].ok, true);
      const r = await must("POST /staff/container-preloads/confirm", STAFF, { containerNo: uniq("BOX") }, { id: pre.id });
      assert.equal(r.customs.carried, true);
      assert.deepEqual(r.customs.reset, [`${multi.trackingNo}-1`]);
      const v1 = await must("GET /staff/customs-sheets", STAFF, undefined, { id: r.containerId, version: "1" });
      assert.deepEqual(v1.source.bills.map((b: Row) => b.shipmentNo), [`${single.trackingNo}-1`], "第 1 版只存带过来的那票");
      assert.doesNotThrow(() => parseForm(v1.source, v1.form), "第 1 版整份要过得了存版本的校验");
      assert.deepEqual(v1.omitted, [`${multi.trackingNo}-1`], "第 1 版记下缺哪几票（查看时提示、不许导出）");
      assert.equal(v1.form.bills[0].lines[0].material, "棉");
      assert.match(v1.history[0].note, /带入 1 票.*没带过来/);
      const now = await must("GET /staff/customs-sheets", STAFF, undefined, { id: r.containerId });
      assert.equal(now.stale, true, "打开柜子：货跟第 1 版对不上 → 请核对");
      assert.deepEqual(now.resetBills, [`${multi.trackingNo}-1`]);
      const mi = now.source.bills.findIndex((b: Row) => b.shipmentNo === `${multi.trackingNo}-1`);
      const si = now.source.bills.findIndex((b: Row) => b.shipmentNo === `${single.trackingNo}-1`);
      assert.deepEqual(now.form.bills[mi].lines.map((l: Row) => l.boxes), ["0", "0"], "没带过来的按柜里原值重起，等员工分配");
      assert.equal(now.form.bills[si].lines[0].material, "棉", "带过来的原样留着");
      const v2form = structuredClone(now.form);
      v2form.bills[mi].lines[0].boxes = "5";
      const v2 = await must("POST /staff/customs-sheets/save", STAFF, { form: v2form, note: "核对过", baseVersion: 1, sourceHash: now.sourceHash, reviewed: true }, { id: r.containerId });
      assert.deepEqual([v2.version, v2.stale], [2, false]);
      assert.ok(!("omitted" in v2), "员工核对后存的新版本不带缺票标记");
    });

    await test("C10 确认装柜等锁有头（数据库自己的等锁上限，Prisma 的时限打断不了等锁的那一句）：别的事务一直锁着清单里的一票，确认装柜几秒内回 409、一票不装，不会拖过 nginx 的 60 秒（dsh 第 2 轮必须修）", async () => {
      const x = await seed({ pieces: 2 }); const y = await seed({ pieces: 2 });
      const pre = await newPreload();
      await put(pre.id, [{ trackingNo: x.trackingNo }, { trackingNo: y.trackingNo }]);
      const no = uniq("BOX");
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      // 最多锁 20 秒就自己放：没有等锁上限时确认装柜会一直等，这里让它变成「等了 20 秒」的红灯，而不是把整个测试卡死
      const deadline = setTimeout(() => release(), 20_000);
      let gotLock!: () => void;
      const locked = new Promise<void>((r) => { gotLock = r; });
      const hold = prisma.$transaction(async (tx: any) => {
        await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${y.id} FOR UPDATE`;
        gotLock(); // 真拿到锁了才让确认装柜出发（不赌 200 毫秒，机器忙时也不会假红）
        await gate;
      }, { timeout: 60_000 });
      hold.catch(() => gotLock()); // 万一锁没拿成就报错了，别让测试一直等在这里（后面的断言会照样红）
      await locked;
      const t0 = Date.now();
      const r = await call("POST /staff/container-preloads/confirm", STAFF, { containerNo: no }, { id: pre.id });
      const waited = Date.now() - t0;
      clearTimeout(deadline);
      release();
      await hold;
      assert.equal(r.status, 409, r.message);
      assert.match(r.message, /等了太久，本次没有装柜/);
      assert.ok(waited < 15_000, `等了 ${waited} 毫秒才回`);
      assert.equal(await pm.container.count({ where: { containerNo: no } }), 0);
      assert.deepEqual([await pkg(x.id), await pkg(y.id)], [2, 2]);
      assert.equal((await pm.containerPreload.findUnique({ where: { id: pre.id } })).status, "open");
    });

    await test("C6c 整票装进柜、货跟清单上存的不一样：回话里「请到柜子的报关资料里核对」那几票写显示号（原单号，跟柜子报关资料页上一样）；柜子那边存的修改记录照旧是真号（2026-12-30 没分柜不显示 -1 第二批，审查第 1 轮）", async () => {
      const whole = await seed({ pieces: 4, products: [{ boxes: 4, name: "碗" }] });
      const same = await seed({ pieces: 2 });
      const pre = await newPreload();
      await put(pre.id, [{ trackingNo: whole.trackingNo }, { trackingNo: same.trackingNo }]);
      const sheet = await must("GET /staff/customs-sheets", STAFF, undefined, { preload: pre.id });
      await must("POST /staff/customs-sheets/save", STAFF, { form: sheet.form, note: "预排", baseVersion: 0, sourceHash: sheet.sourceHash, reviewed: false }, { preload: pre.id });
      // 存完版本，那票的产品名被改了：带不过去
      await pm.orderProduct.updateMany({ where: { orderId: whole.orderId }, data: { itemName: "碗（改过）" } });
      const r = await must("POST /staff/container-preloads/confirm", STAFF, { containerNo: uniq("BOX") }, { id: pre.id });
      assert.equal(r.customs.carried, true);
      assert.deepEqual(r.customs.reset, [whole.trackingNo], "整票装进去的那张子单对外就是原单号");
      const v1 = await must("GET /staff/customs-sheets", STAFF, undefined, { id: r.containerId, version: "1" });
      assert.deepEqual(v1.omitted, [`${whole.trackingNo}-1`], "存进库的缺票名单照旧是真号");
      // 两票都是整票装进去的：带过来的那张显示时现换成原单号；缺的那张只存了号、证明不了还是现在柜里同号那张货，照写真号（dsh 第 2 轮）
      assert.deepEqual(v1.shownNos, { [`${same.trackingNo}-1`]: same.trackingNo }, "带过来的那票显示时现换，缺票名单不换");
      assert.match(v1.history[0].note, new RegExp(`${whole.trackingNo}-1`), "修改记录备注照旧是真号");
    });
    await test("C6b 缺票的那一版：缺的票后来不在柜里了（卸走），柜里的货跟这一版一模一样 → 当「当前资料」就是完整的、不再标缺票、能导出；当历史版本看照旧标缺票（dsh 第 3 轮）", async () => {
      const multi = await seed({ pieces: 10, products: [{ boxes: 6, name: "杯子" }, { boxes: 4, name: "盘子" }] });
      const single = await seed({ pieces: 3 });
      const pre = await newPreload();
      await put(pre.id, [{ trackingNo: multi.trackingNo, pieces: 6 }, { trackingNo: single.trackingNo }]);
      const sheet = await must("GET /staff/customs-sheets", STAFF, undefined, { preload: pre.id });
      const form = structuredClone(sheet.form);
      form.bills[0].lines[0].boxes = "6"; form.bills[0].lines[1].boxes = "0";
      await must("POST /staff/customs-sheets/save", STAFF, { form, note: "预排", baseVersion: 0, sourceHash: sheet.sourceHash, reviewed: false }, { preload: pre.id });
      await put(pre.id, [{ trackingNo: multi.trackingNo, pieces: 5 }]);
      const r = await must("POST /staff/container-preloads/confirm", STAFF, { containerNo: uniq("BOX") }, { id: pre.id });
      assert.deepEqual(r.customs.reset, [`${multi.trackingNo}-1`]);
      // 缺的那票的柜内记录没了（跟卸柜一样，柜里只剩带过来的那票）
      const kid = await pm.shipment.findFirst({ where: { trackingNo: `${multi.trackingNo}-1` }, select: { id: true } });
      await pm.shipmentContainerItem.deleteMany({ where: { containerId: r.containerId, shipmentId: kid.id } });
      const now = await must("GET /staff/customs-sheets", STAFF, undefined, { id: r.containerId });
      assert.deepEqual([now.version, now.stale, now.omitted], [1, false, undefined], "当前资料：完整，不标缺票");
      const v1 = await must("GET /staff/customs-sheets", STAFF, undefined, { id: r.containerId, version: "1" });
      assert.deepEqual(v1.omitted, [`${multi.trackingNo}-1`], "历史版本照旧标缺票");
    });

    await test("C7 报关资料保存撞上同时在改这张清单（RepeatableRead 锁到刚被别人改过的行）：回 409 请重新读取，不是 500（dsh 第 1 轮）", async () => {
      const s1 = await seed({ pieces: 2 });
      const pre = await newPreload();
      await put(pre.id, [{ trackingNo: s1.trackingNo }]);
      const sheet = await must("GET /staff/customs-sheets", STAFF, undefined, { preload: pre.id });
      const form = structuredClone(sheet.form);
      form.bills[0].lines[0].material = "纸";
      // 另一个事务先锁住这张清单、改一下、过一会儿才提交（跟放运单 / 改备注同一种写法）
      const hold = prisma.$transaction(async (tx: any) => {
        await tx.$queryRaw`SELECT id FROM container_preloads WHERE id = ${pre.id} FOR UPDATE`;
        await tx.containerPreload.update({ where: { id: pre.id }, data: { note: "同事刚改" } });
        await new Promise((r) => setTimeout(r, 800));
      });
      await new Promise((r) => setTimeout(r, 150));
      const r = await call("POST /staff/customs-sheets/save", STAFF, { form, note: "T", baseVersion: 0, sourceHash: sheet.sourceHash, reviewed: false }, { preload: pre.id });
      await hold;
      assert.equal(r.status, 409, r.message);
      assert.match(r.message, /重新加载/);
      assert.equal(await pm.customsSheetRevision.count({ where: { companyId: CO, sheetKind: "preload", sheetId: pre.id } }), 0);
    });

    await test("C8 确认装柜核对「看到什么就确认什么」：带的清单内容跟现在的对不上（少一行 / 箱数不同）→ 409 一票不装；对得上就装", async () => {
      const a1 = await seed({ pieces: 4 }); const a2 = await seed({ pieces: 4 });
      const pre = await newPreload();
      await put(pre.id, [{ trackingNo: a1.trackingNo, pieces: 2 }, { trackingNo: a2.trackingNo, pieces: 3 }]);
      const d = await detail(pre.id);
      const seen = d.items.map((i: Row) => ({ id: i.id, pieces: i.pieces }));
      const no = uniq("BOX");
      for (const bad of [seen.slice(0, 1), [{ ...seen[0], pieces: 1 }, seen[1]], [...seen, { id: "cpi_x", pieces: 1 }]]) {
        const r = await call("POST /staff/container-preloads/confirm", STAFF, { containerNo: no, expectedItems: bad }, { id: pre.id });
        assert.equal(r.status, 409, r.message);
        assert.match(r.message, /刚刚被改过/);
      }
      assert.equal((await call("POST /staff/container-preloads/confirm", STAFF, { containerNo: no, expectedItems: "x" }, { id: pre.id })).status, 400);
      assert.equal(await pm.container.count({ where: { containerNo: no } }), 0);
      assert.deepEqual([await pkg(a1.id), await pkg(a2.id)], [4, 4]);
      const ok = await must("POST /staff/container-preloads/confirm", STAFF, { containerNo: no, expectedItems: seen }, { id: pre.id });
      assert.equal(ok.bills, 2);
      assert.deepEqual([await pkg(a1.id), await pkg(a2.id)], [2, 1]);
    });

    await test("C9 候选在查询里就按清单的海陆运筛（运单没写就看订单的）、不列转出中的：陆运清单看得到陆运的货，海运的、转出中的不在里面", async () => {
      const land = await seed({ pieces: 2, mode: "land" });
      const sea = await seed({ pieces: 2, mode: "sea" });
      const moving = await seed({ pieces: 2, mode: "land", status: "originTransferPending" });
      // 运单没写运输方式、订单写的陆运：也算陆运
      const viaOrder = await seed({ pieces: 2, mode: "land" });
      await pm.shipment.update({ where: { id: viaOrder.id }, data: { transportMode: null } });
      const pre = await newPreload(STAFF, "land");
      const cand = await must("GET /staff/container-preloads/candidates", STAFF, undefined, { id: pre.id, q: "ZZPL" });
      const nos = new Set(cand.items.map((c: Row) => c.trackingNo));
      assert.ok(nos.has(land.trackingNo) && nos.has(viaOrder.trackingNo), "陆运的、订单写陆运的要在");
      assert.ok(!nos.has(sea.trackingNo) && !nos.has(moving.trackingNo), "海运的、转出中的不在");
      assert.ok(cand.items.every((c: Row) => c.transportMode === "land"));
    });

    console.log("【公司隔离、操作人】");
    await test("D1 别家公司：看不到、改不了、确认不了本公司的清单（404）；放不进本公司的运单；候选里没有别家的货；报关资料也拿不到", async () => {
      const s = await seed({ pieces: 2 });
      const theirs = await seed({ pieces: 2, company: CO2 });
      const pre = await newPreload();
      await put(pre.id, [{ trackingNo: s.trackingNo }]);
      const itemId = (await detail(pre.id)).items[0].id;
      for (const [key, body] of [
        ["GET /staff/container-preloads/detail", undefined], ["GET /staff/container-preloads/candidates", undefined],
        ["POST /staff/container-preloads/items", { items: [{ trackingNo: s.trackingNo }] }], ["POST /staff/container-preloads/items/remove", { itemId }],
        ["POST /staff/container-preloads/note", { note: "x" }], ["POST /staff/container-preloads/cancel", {}],
        ["POST /staff/container-preloads/confirm", { containerNo: uniq("BOX") }],
      ] as Array<[string, Row | undefined]>) {
        assert.equal((await call(key, STAFF2, body, { id: pre.id })).status, 404, key);
      }
      assert.equal((await call("GET /staff/customs-sheets", STAFF2, undefined, { preload: pre.id })).status, 404);
      const list = await must("GET /staff/container-preloads", STAFF2, undefined, { status: "all" });
      assert.ok(!list.items.some((x: Row) => x.id === pre.id));
      const mine = await newPreload(STAFF2);
      const r = await put(mine.id, [{ trackingNo: s.trackingNo }], STAFF2);
      assert.equal(r.data.results[0].ok, false);
      assert.match(r.data.results[0].message, /未找到/);
      const cand = await must("GET /staff/container-preloads/candidates", STAFF, undefined, { id: pre.id, q: "ZZPL" });
      assert.ok(!cand.items.some((c: Row) => c.trackingNo === theirs.trackingNo));
      assert.equal((await detail(pre.id)).items.length, 1);
      assert.equal(await pkg(s.id), 2);
    });

    await test("D2 谁建的、谁确认 / 取消的只给超管：员工的列表、详情里整个没有这些字段，超管有；报关资料「谁存的」同样", async () => {
      const s = await seed({ pieces: 1 });
      const pre = await newPreload();
      await put(pre.id, [{ trackingNo: s.trackingNo }]);
      const r = await must("POST /staff/container-preloads/confirm", STAFF, { containerNo: uniq("BOX") }, { id: pre.id });
      const staffDetail = await detail(pre.id);
      assert.ok(!("createdByName" in staffDetail) && !("closedByName" in staffDetail), JSON.stringify(Object.keys(staffDetail)));
      const staffList = await must("GET /staff/container-preloads", STAFF, undefined, { status: "all" });
      assert.ok(staffList.items.every((x: Row) => !("createdByName" in x) && !("closedByName" in x)));
      const adminDetail = await detail(pre.id, ADMIN);
      assert.deepEqual([adminDetail.createdByName, adminDetail.closedByName], [STAFF.name, STAFF.name]);
      const sheetStaff = await must("GET /staff/customs-sheets", STAFF, undefined, { id: r.containerId });
      assert.equal(sheetStaff.latest, 0, "清单上没做过报关资料，柜子照原来「待建档」");
      // 柜子上存一版，看员工、超管各拿到什么
      const form = structuredClone(sheetStaff.form);
      form.bills[0].lines[0].material = "纸";
      await must("POST /staff/customs-sheets/save", STAFF, { form, note: "T", baseVersion: 0, sourceHash: sheetStaff.sourceHash, reviewed: false }, { id: r.containerId });
      assert.ok(!("authorName" in (await must("GET /staff/customs-sheets", STAFF, undefined, { id: r.containerId })).history[0]));
      assert.equal((await must("GET /staff/customs-sheets", ADMIN, undefined, { id: r.containerId })).history[0].authorName, STAFF.name);
    });
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
  console.log(`\n通过 ${passed} 项，失败 ${failures} 项`);
  if (failures) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
