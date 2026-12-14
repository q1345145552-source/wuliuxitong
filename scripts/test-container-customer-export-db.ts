/**
 * 装柜管理「按客户导出派送单」后台接口 —— 连库（真 handler + 真 PostgreSQL），2026-12-14。
 *
 *   E1 只给这个柜里这个客户的货（别的客户一票都不混进来），件数 / 方数用本柜实际装的数
 *   E2 给客户签字的单：柜号一个不给（含备注里员工手写的柜号）、派送日期司机车牌电话留空
 *   E3 收货人：订单没填泰国收货人就用客户默认地址的联系人，不退到客户名字；订单填了就用订单的
 *   E4 这个柜里没有这个客户 → 404；没传唛头 / 拿「未关联客户」导 → 400；别家公司的柜 → 404；客户账号 → 403
 *   E5 只读：导完货的状态、轨迹一条没变
 *   E6 整柜清单（export-data）照旧：两家客户都在、柜号照印、备注原样（内部清单）、合计对
 *   E7 同一客户几票收货人不一样（Codex 12-14）：没填的那票用客户默认地址，不串成第一票的地址；客户这一层也只用默认地址
 *   E8 没填方数的货（运单方数没填、装柜记录 0 占位）印空，不印 0；填了的照旧（Codex 12-14）
 *   E9 备注中分段写的柜号；E10 无默认地址、全未知和真实零
 *   E11 短号、不可见字符；E12 数字短柜号仅在客户单中遮盖
 *
 * 只连本机一次性库，且必须设 AGENT_PORTAL_TEST_ALLOW_DB=1；
 * 没有 DATABASE_URL 打印「跳过」。测试数据全在假公司 zz_cce_co / zz_cce_co2 下，开跑前、跑完后都清干净。
 */
import assert from "node:assert/strict";

type Row = Record<string, any>;
type Auth = { userId: string; companyId: string; role: string; name: string };
const CO = "zz_cce_co";
const CO2 = "zz_cce_co2";
const ADMIN: Auth = { userId: "zz_cce_admin", companyId: CO, role: "admin", name: "导出超管" };
const STAFF: Auth = { userId: "zz_cce_staff", companyId: CO, role: "staff", name: "导出员工" };
const CA: Auth = { userId: "ZZCCE-A", companyId: CO, role: "client", name: "甲客户的名字" };
const CB: Auth = { userId: "ZZCCE-B", companyId: CO, role: "client", name: "乙客户的名字" };
const CC: Auth = { userId: "ZZCCE-C", companyId: CO, role: "client", name: "丙客户的名字" };
const BOX = "ZZCU1234567";
const OTHER_BOX = "ZZCU7654321";

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!url) { console.log("⚠️ 跳过：没有 DATABASE_URL（CI 没有数据库）—— 这一项等于没测"); return; }
  const dbUrl = new URL(url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(dbUrl.hostname) || dbUrl.searchParams.has("host") ||
      process.env.AGENT_PORTAL_TEST_ALLOW_DB !== "1") {
    console.log("⚠️ 跳过：只许连本机一次性库，且必须设 AGENT_PORTAL_TEST_ALLOW_DB=1 —— 这一项等于没测");
    return;
  }
  process.env.NODE_ENV = process.env.NODE_ENV || "test";
  const { prisma } = await import("../apps/api/src/db/prisma");
  const { BusinessError } = await import("../apps/api/src/modules/core/business-error");
  const { clearContainerNosCache } = await import("../apps/api/src/modules/core/container-nos");
  const pm: any = prisma;

  const routes = new Map<string, Function>();
  const app: any = {};
  for (const m of ["get", "post", "put", "patch", "delete"]) app[m] = (p: string, h: Function) => routes.set(`${m.toUpperCase()} ${p}`, h);
  (await import("../apps/api/src/modules/loading-manifests/routes")).registerLoadingManifestRoutes(app);

  async function call(key: string, auth: Auth, query: Record<string, string> = {}): Promise<{ status: number; data: any; message: string }> {
    const handler = routes.get(key);
    if (!handler) return { status: 404, data: undefined, message: `没有这个接口：${key}` };
    let status = 200; let raw: any;
    const res: any = { status(s: number) { status = s; return res; }, json(p: any) { raw = p; }, setHeader() {} };
    try { await handler({ body: {}, query, headers: {}, auth }, res); }
    catch (e) { if (e instanceof BusinessError) { status = e.httpStatus; raw = { code: e.code, message: e.message }; } else throw e; }
    return { status, data: raw?.data, message: raw?.message ?? "" };
  }

  async function cleanup(): Promise<void> {
    const cs = await pm.container.findMany({ where: { companyId: { in: [CO, CO2] } }, select: { id: true } });
    await pm.shipmentContainerItem.deleteMany({ where: { containerId: { in: cs.map((c: Row) => c.id) } } });
    await pm.container.deleteMany({ where: { companyId: { in: [CO, CO2] } } });
    await pm.statusLog.deleteMany({ where: { companyId: CO } });
    await pm.shipment.deleteMany({ where: { companyId: CO } });
    await pm.orderProduct.deleteMany({ where: { companyId: CO2, orderId: "zz_cce_oa1" } });
    await pm.order.deleteMany({ where: { companyId: CO } });
    await pm.clientAddress.deleteMany({ where: { companyId: CO } });
    await pm.auditLog.deleteMany({ where: { companyId: CO } });
    await pm.user.deleteMany({ where: { companyId: CO } });
  }

  let passed = 0, failed = 0;
  async function check(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`✅ ${name}`); }
    catch (e: any) { failed++; console.log(`❌ ${name}\n   ${e?.message ?? e}`); }
  }

  await cleanup();
  clearContainerNosCache?.();
  try {
    for (const u of [ADMIN, STAFF, CA, CB, CC]) {
      await pm.user.create({ data: { id: u.userId, companyId: CO, role: u.role, name: u.name, passwordHash: "x", phone: `0${u.userId}`.slice(0, 20), status: "active" } });
    }
    // 甲：订单上没填泰国收货人 → 用默认地址的联系人（不许退到「甲客户的名字」）
    await pm.clientAddress.create({ data: { id: "zz_cce_addr_a", companyId: CO, clientId: CA.userId, contactName: "甲的收货人", contactPhone: "0811111111", addressDetail: "曼谷甲路 1 号", label: "甲仓", isDefault: 1 } });
    const noRecv = { receiverNameTh: "", receiverPhoneTh: "", receiverAddressTh: "" };
    const mkOrder = (id: string, clientId: string, pieces: number, recv: Row) => pm.order.create({ data: { id, companyId: CO, clientId, warehouseId: "wh_yiwu_01", itemName: "卡箍", productQuantity: 0, packageCount: pieces, packageUnit: "box", transportMode: "sea", weightKg: pieces * 2, volumeM3: pieces * 0.04, approvalStatus: "approved", ...recv } });
    const OA1 = await mkOrder("zz_cce_oa1", CA.userId, 30, noRecv);
    // 外键只有 orderId，异常数据也不能把别家公司的品名发出去。
    await pm.orderProduct.create({ data: { companyId: CO2, orderId: OA1.id, itemName: "错挂产品", packageCount: 30 } });
    const OA2 = await mkOrder("zz_cce_oa2", CA.userId, 22, noRecv);
    const OB1 = await mkOrder("zz_cce_ob1", CB.userId, 10, { receiverNameTh: "乙的收货人", receiverPhoneTh: "0822222222", receiverAddressTh: "清迈乙路 2 号" });
    const mkShip = (id: string, orderId: string, no: string, pieces: number, remark: string | null) => pm.shipment.create({ data: { id, companyId: CO, orderId, trackingNo: no, parentTrackingNo: no.replace(/-1$/, ""), currentStatus: "customsTH", warehouseId: "wh_yiwu_01", transportMode: "sea", packageCount: pieces, weightKg: pieces * 2, volumeM3: pieces * 0.04, remark } });
    const SA1 = await mkShip("zz_cce_sa1", OA1.id, "ZZCCEA1-1", 30, `${BOX} 已到港，等清关`);
    const SA2 = await mkShip("zz_cce_sa2", OA2.id, "ZZCCEA2-1", 22,
      "随柜 l26 0821\u30000909 已开船；柜号：ZZCU 123 456 7，先电话；MSKU 765 432 1");
    const SB1 = await mkShip("zz_cce_sb1", OB1.id, "ZZCCEB1-1", 10, `随 ${BOX} 走`);
    const C1 = await pm.container.create({ data: { companyId: CO, containerNo: BOX, containerType: "40HQ", currentStatus: "CUSTOMS", transportMode: "sea", warehouseId: "wh_yiwu_01" } });
    const C2 = await pm.container.create({ data: { companyId: CO2, containerNo: OTHER_BOX, containerType: "40HQ", currentStatus: "CUSTOMS", transportMode: "sea", warehouseId: "wh_yiwu_01" } });
    await pm.shipmentContainerItem.create({ data: { shipmentId: SA1.id, containerId: C1.id, loadedVolumeM3: 1.2, loadedPieceCount: 30 } });
    await pm.shipmentContainerItem.create({ data: { shipmentId: SA2.id, containerId: C1.id, loadedVolumeM3: 0.88, loadedPieceCount: 22 } });
    await pm.shipmentContainerItem.create({ data: { shipmentId: SB1.id, containerId: C1.id, loadedVolumeM3: 0.4, loadedPieceCount: 10 } });
    await pm.statusLog.create({ data: { id: "zz_cce_log1", companyId: CO, shipmentId: SA1.id, operatorId: STAFF.userId, operatorRole: "staff", fromStatus: "arrivedPort", toStatus: "customsTH", remark: "清关中" } });
    // E7 / E8 用的另一个柜：甲第一票订单写了清迈的收货地址、第二票没填；第三票没填方数
    const OA3 = await mkOrder("zz_cce_oa3", CA.userId, 5, { receiverNameTh: "清迈收货人", receiverPhoneTh: "0833333333", receiverAddressTh: "清迈甲二路 3 号" });
    const OA4 = await mkOrder("zz_cce_oa4", CA.userId, 6, noRecv);
    const OA5 = await pm.order.create({ data: { id: "zz_cce_oa5", companyId: CO, clientId: CA.userId, warehouseId: "wh_yiwu_01", itemName: "卡箍", productQuantity: 0, packageCount: 4, packageUnit: "box", transportMode: "sea", weightKg: 8, volumeM3: null, approvalStatus: "approved", ...noRecv } });
    const SA3 = await mkShip("zz_cce_sa3", OA3.id, "ZZCCEA3-1", 5, null);
    const SA4 = await mkShip("zz_cce_sa4", OA4.id, "ZZCCEA4-1", 6, "随柜 A12 到港，柜号 L26\u200E08210909");
    const SA5 = await pm.shipment.create({ data: { id: "zz_cce_sa5", companyId: CO, orderId: OA5.id, trackingNo: "ZZCCEA5-1", parentTrackingNo: "ZZCCEA5", currentStatus: "customsTH", warehouseId: "wh_yiwu_01", transportMode: "sea", packageCount: 4, weightKg: 8, volumeM3: null } });
    const C3 = await pm.container.create({ data: { companyId: CO, containerNo: "ZZCU3333333", containerType: "20GP", currentStatus: "ARRIVED", transportMode: "sea", warehouseId: "wh_yiwu_01" } });
    await pm.shipmentContainerItem.create({ data: { shipmentId: SA3.id, containerId: C3.id, loadedVolumeM3: 0.2, loadedPieceCount: 5, createdAt: new Date("2026-12-14T01:00:00Z") } });
    await pm.shipmentContainerItem.create({ data: { shipmentId: SA4.id, containerId: C3.id, loadedVolumeM3: 0.24, loadedPieceCount: 6, createdAt: new Date("2026-12-14T01:01:00Z") } });
    await pm.shipmentContainerItem.create({ data: { shipmentId: SA5.id, containerId: C3.id, loadedVolumeM3: 0, loadedPieceCount: 4, createdAt: new Date("2026-12-14T01:02:00Z") } });
    const C4 = await pm.container.create({ data: { companyId: CO, containerNo: "L2608210909", containerType: "20GP", currentStatus: "LOADING", transportMode: "land" } });
    const shortBox = await pm.container.create({ data: { companyId: CO, containerNo: "A12", containerType: "20GP", currentStatus: "SEALED", transportMode: "land" } });
    const hiddenOrder = await mkOrder("zz_cce_oa6", CA.userId, 2, { receiverNameTh: "\u200B", receiverPhoneTh: "\u200D", receiverAddressTh: " \u200E " });
    const hiddenShip = await mkShip("zz_cce_sa6", hiddenOrder.id, "ZZCCEA6-1", 2, "随柜 A12 明天送");
    await pm.shipmentContainerItem.create({ data: { shipmentId: hiddenShip.id, containerId: shortBox.id, loadedVolumeM3: 0.08, loadedPieceCount: 2 } });
    for (const [clientId, volume] of [[CB.userId, null], [CC.userId, 0]] as const) {
      const o = await mkOrder(`zz_cce_o_${clientId}`, clientId, 3, { ...noRecv, volumeM3: volume });
      const s = await pm.shipment.create({ data: { id: `zz_cce_s_${clientId}`, companyId: CO, orderId: o.id, trackingNo: `${clientId}-01`, currentStatus: "customsTH", warehouseId: "wh_yiwu_01", transportMode: "land", packageCount: 3, volumeM3: volume } });
      await pm.shipmentContainerItem.create({ data: { shipmentId: s.id, containerId: C4.id, loadedVolumeM3: 0, loadedPieceCount: 3 } });
    }
    const logsBefore = await pm.statusLog.count({ where: { companyId: CO } });
    const EP = "GET /staff/loading-manifests/customer-export-data";

    await check("E1 只给这个柜里这个客户的货：甲两票（件数、方数用本柜实际装的），乙的一票都不混进来", async () => {
      const r = await call(EP, STAFF, { id: C1.id, clientId: CA.userId });
      assert.equal(r.status, 200, r.message);
      const d = r.data;
      assert.equal(d.scope, "customer");
      assert.equal(d.customers.length, 1);
      assert.equal(d.customers[0].clientId, CA.userId);
      const ships = d.customers[0].shipments;
      assert.deepEqual(ships.map((s: Row) => s.trackingNo).sort(), ["ZZCCEA1-1", "ZZCCEA2-1"]);
      assert.deepEqual(ships.map((s: Row) => s.packageCount).sort(), [22, 30]);
      assert.deepEqual(ships.map((s: Row) => s.volumeM3).sort(), [0.88, 1.2]);
      assert.equal(d.totalPackageCount, 52);
      assert.equal(d.shipmentCount, 2);
      assert.equal(d.customerCount, 1);
      assert.ok(!JSON.stringify(d).includes("ZZCCEB1"), "混进了乙的货");
      assert.ok(!JSON.stringify(d).includes("错挂产品"), "带出了异公司产品");
    });

    await check("E2 给客户签字的单：柜号一个不给（备注里手写的也抹掉），派送日期 / 司机 / 车牌 / 电话留空", async () => {
      for (const who of [CA.userId, CB.userId]) {
        const r = await call(EP, ADMIN, { id: C1.id, clientId: who });
        assert.equal(r.status, 200, r.message);
        const d = r.data;
        assert.ok(!JSON.stringify(d).includes(BOX), `${who} 的单里还有柜号：${JSON.stringify(d).slice(0, 300)}`);
        for (const k of ["containerId", "containerNo", "containerType", "origin", "destination", "carrierInfo", "deliveryNo", "carrierName", "driverName", "licensePlate", "phoneNumber", "deliveryDate", "status"]) {
          assert.equal(d[k], "", `${k} 要空着`);
        }
        assert.deepEqual(d.containerNos, []);
        for (const s of d.customers[0].shipments) assert.deepEqual(s.containerNos, []);
      }
      const a = (await call(EP, STAFF, { id: C1.id, clientId: CA.userId })).data;
      const remark = a.customers[0].shipments.find((s: Row) => s.trackingNo === "ZZCCEA1-1").remark;
      assert.match(remark, /已到港，等清关/, "备注别的字要留着");
    });

    await check("E3 收货人：甲订单没填 → 用默认地址的联系人，不印「甲客户的名字」；乙订单填了 → 用订单上的", async () => {
      const a = (await call(EP, STAFF, { id: C1.id, clientId: CA.userId })).data;
      assert.equal(a.customers[0].contactName, "甲的收货人");
      assert.equal(a.customers[0].contactPhone, "0811111111");
      assert.equal(a.customers[0].address, "曼谷甲路 1 号");
      assert.ok(!JSON.stringify(a).includes(CA.name), "印出了客户名字");
      const b = (await call(EP, STAFF, { id: C1.id, clientId: CB.userId })).data;
      assert.equal(b.customers[0].contactName, "乙的收货人");
      assert.equal(b.customers[0].shipments[0].receiverName, "乙的收货人");
      assert.equal(b.customers[0].shipments[0].receiverPhone, "0822222222");
      assert.equal(b.customers[0].shipments[0].receiverAddress, "清迈乙路 2 号");
      assert.ok(!JSON.stringify(b).includes(CB.name), "印出了客户名字");
    });

    await check("E4 拦得住：柜里没有这个客户 404、没传唛头 400、拿「未关联客户」导 400、别家公司的柜 404、客户账号 403", async () => {
      let r = await call(EP, STAFF, { id: C1.id, clientId: CC.userId });
      assert.equal(r.status, 404); assert.match(r.message, /这个柜里没有这个客户的货/);
      r = await call(EP, STAFF, { id: C1.id });
      assert.equal(r.status, 400);
      r = await call(EP, STAFF, { id: C1.id, clientId: "  " });
      assert.equal(r.status, 400);
      r = await call(EP, STAFF, { id: C1.id, clientId: "未关联客户" });
      assert.equal(r.status, 400);
      r = await call(EP, STAFF, { id: C2.id, clientId: CA.userId });
      assert.equal(r.status, 404); assert.match(r.message, /装柜任务不存在/);
      r = await call(EP, CA, { id: C1.id, clientId: CA.userId });
      assert.equal(r.status, 403);
      r = await call(EP, { ...CA, role: "agent" }, { id: C1.id, clientId: CA.userId });
      assert.equal(r.status, 403);
    });

    await check("E5 只读：导完货的状态、轨迹条数一条没变", async () => {
      const ships = await pm.shipment.findMany({ where: { companyId: CO }, select: { currentStatus: true } });
      assert.ok(ships.every((s: Row) => s.currentStatus === "customsTH"));
      assert.equal(await pm.statusLog.count({ where: { companyId: CO } }), logsBefore);
      assert.equal(await pm.auditLog.count({ where: { companyId: CO } }), 0);
      assert.equal(await pm.adminLastmileOrder.count({ where: { companyId: CO } }), 0);
      assert.equal((await pm.container.findUniqueOrThrow({ where: { id: C1.id } })).currentStatus, "CUSTOMS");
    });

    await check("E6 整柜清单照旧：两家客户都在、柜号照印、备注原样（内部清单不抹）、合计 62 件", async () => {
      const r = await call("GET /staff/loading-manifests/export-data", STAFF, { id: C1.id });
      assert.equal(r.status, 200, r.message);
      const d = r.data;
      assert.equal(d.scope, "container");
      assert.equal(d.containerNo, BOX);
      assert.deepEqual(d.containerNos, [BOX]);
      assert.deepEqual(d.customers.map((c: Row) => c.clientId).sort(), [CA.userId, CB.userId]);
      assert.equal(d.totalPackageCount, 62);
      const a1 = d.customers.flatMap((c: Row) => c.shipments).find((s: Row) => s.trackingNo === "ZZCCEA1-1");
      assert.equal(a1.remark, `${BOX} 已到港，等清关`);
      assert.deepEqual(a1.containerNos, [BOX]);
    });
    await check("E7 同一客户几票收货人不一样：没填的那票用客户默认地址，不串成第一票（清迈）的地址；客户这一层也只用默认地址", async () => {
      const r = await call(EP, STAFF, { id: C3.id, clientId: CA.userId });
      assert.equal(r.status, 200, r.message);
      const c = r.data.customers[0];
      const by = new Map(c.shipments.map((s: Row) => [s.trackingNo, s]));
      assert.equal((by.get("ZZCCEA3-1") as Row).receiverAddress, "清迈甲二路 3 号");
      assert.equal((by.get("ZZCCEA3-1") as Row).receiverName, "清迈收货人");
      assert.equal((by.get("ZZCCEA4-1") as Row).receiverAddress, "曼谷甲路 1 号", "没填的那票串成了第一票的地址");
      assert.equal((by.get("ZZCCEA4-1") as Row).receiverName, "甲的收货人");
      assert.equal((by.get("ZZCCEA4-1") as Row).receiverPhone, "0811111111");
      assert.equal(c.address, "曼谷甲路 1 号");
      assert.equal(c.contactName, "甲的收货人");
    });

    await check("E8 没填方数的货（运单方数没填、装柜记录 0 占位）印空不印 0；填了的照旧；整柜清单（内部）照旧印 0", async () => {
      const r = await call(EP, STAFF, { id: C3.id, clientId: CA.userId });
      const by = new Map(r.data.customers[0].shipments.map((s: Row) => [s.trackingNo, s]));
      assert.equal((by.get("ZZCCEA5-1") as Row).volumeM3, null);
      assert.equal((by.get("ZZCCEA3-1") as Row).volumeM3, 0.2);
      assert.equal((by.get("ZZCCEA4-1") as Row).volumeM3, 0.24);
      assert.equal(r.data.totalVolumeM3, 0.44);
      const whole = await call("GET /staff/loading-manifests/export-data", STAFF, { id: C3.id });
      const w = new Map(whole.data.customers.flatMap((c: Row) => c.shipments).map((s: Row) => [s.trackingNo, s]));
      assert.equal((w.get("ZZCCEA5-1") as Row).volumeM3, 0, "整柜清单的老样子不该变");
    });

    await check("E9 分段、全角空格、本公司其他柜和没登记的标准号都遮，保留派送说明", async () => {
      const r = await call(EP, STAFF, { id: C1.id, clientId: CA.userId });
      const note = r.data.customers[0].shipments.find((s: Row) => s.trackingNo === "ZZCCEA2-1").remark;
      assert.doesNotMatch(note.replace(/\s/g, ""), /L2608210909|ZZCU1234567|MSKU7654321/i);
      assert.match(note, /已开船/);
      assert.match(note, /先电话/);
      const other = await call(EP, STAFF, { id: C3.id, clientId: CA.userId });
      const split = other.data.customers[0].shipments.find((s: Row) => s.trackingNo === "ZZCCEA4-1");
      assert.equal(split.remark, "随柜 柜号已隐藏 到港，柜号 柜号已隐藏");
    });

    await check("E10 装柜中：没默认地址、没收货人留空；全未知方数与真实零有区别", async () => {
      for (const [client, expectVolume] of [[CB, null], [CC, 0]] as const) {
        const r = await call(EP, STAFF, { id: C4.id, clientId: client.userId });
        assert.equal(r.status, 200, r.message);
        const c = r.data.customers[0];
        assert.equal(c.contactName, "");
        assert.equal(c.shipments[0].receiverName, "");
        assert.equal(c.shipments[0].receiverAddress, "");
        assert.equal(c.shipments[0].volumeM3, expectVolume);
        assert.equal(r.data.totalVolumeM3, expectVolume);
      }
    });

    await check("E11 手填短柜号不外发；单票只有不可见字符也按未填回退", async () => {
      const r = await call(EP, STAFF, { id: shortBox.id, clientId: CA.userId });
      const c = r.data.customers[0];
      assert.equal(c.shipments[0].remark, "随柜 柜号已隐藏 明天送");
      assert.equal(c.address, "曼谷甲路 1 号");
      assert.equal(c.shipments[0].receiverAddress, c.address);
      assert.equal(c.shipments[0].receiverName, "甲的收货人");
      assert.equal(c.shipments[0].receiverPhone, "0811111111");
    });

    await check("E12 数字短柜号：两种语序都遮，保留件数和电话，内部清单仍是原文", async () => {
      const box = await pm.container.create({ data: { companyId: CO, containerNo: "123", containerType: "20GP", currentStatus: "LOADING", transportMode: "land" } });
      // ZZCCE123-1 同时是本客户运单号和本公司另一柜的编号；不能把尾段当成短柜号 1。
      await pm.container.createMany({ data: ["1", "ZZCCE123-1"].map((containerNo) => ({
        companyId: CO, containerNo, containerType: "20GP", currentStatus: "LOADING", transportMode: "land",
      })) });
      const original = "123号柜，柜号是123，123件，先电话 08 123，随ZZCCE123- 1号柜到港";
      const order = await mkOrder("zz_cce_numeric", CA.userId, 123, noRecv);
      const ship = await mkShip("zz_cce_numeric_ship", order.id, "ZZCCE123-1", 123, original);
      await pm.shipmentContainerItem.create({ data: { shipmentId: ship.id, containerId: box.id, loadedVolumeM3: 4.92, loadedPieceCount: 123 } });
      const r = await call(EP, STAFF, { id: box.id, clientId: CA.userId });
      assert.equal(r.status, 200, r.message);
      const row = r.data.customers[0].shipments[0];
      assert.equal(row.remark, "柜号已隐藏，柜号已隐藏，123件，先电话 08 123，随ZZCCE123- 1号柜到港");
      assert.equal(row.trackingNo, "ZZCCE123-1");
      assert.equal(row.packageCount, 123);
      const internal = await call("GET /staff/loading-manifests/export-data", STAFF, { id: box.id });
      assert.equal(internal.status, 200, internal.message);
      assert.equal(internal.data.customers[0].shipments[0].remark, original);
    });
  } finally {
    await cleanup();
    await pm.$disconnect();
  }
  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
