/**
 * 没分柜的货不再显示 -1（2026-12-26，第一批：客户看的）连库自测：真数据库、真接口处理函数。
 *
 * 只连测试库：DATABASE_URL 不带 neon.tech 的不跑（一次性空库设 AGENT_PORTAL_TEST_ALLOW_DB=1）；没有 DATABASE_URL 打印「跳过」。
 * 测试数据全在假公司 zz_cnd_co / zz_cnd_co2 下，开跑前、跑完后都清干净。
 *
 * 盯住：
 *  1 家底那一句查询在真库上算得对（装柜记录 / 旧柜号、订单、子单下面的子单、按公司）
 *  2 客户 / 员工轨迹接口：没分柜的子单显示号 = 原单号；真分柜、剩货、原单在柜照旧；单独打开没分柜的子单也给原单号
 *  3 客户通知：没分柜的子单写原单号
 *  4 客户订单列表：每票带子单号（只用来搜），别的客户的子单不带
 *  5 客服对话选运单：输子单号能找到原单；别的客户的找不到
 *  6 两个「按客户导出签收单」接口：每票带显示号
 *  7 真装柜、真卸柜照常工作；显示号跟着情况变（整票 → 原单号；卸一部分 → -1；再装 → -1、-2）
 */
import assert from "node:assert/strict";

type Row = Record<string, any>;
type Auth = { userId: string; companyId: string; role: string; name: string; agentId: string | null };
const CO = "zz_cnd_co";
const CO2 = "zz_cnd_co2";
const STAFF: Auth = { userId: "zz_cnd_staff", companyId: CO, role: "staff", name: "员工小李", agentId: null };
const CLIENT: Auth = { userId: "ZZCND01", companyId: CO, role: "client", name: "客户甲", agentId: null };
const CLIENT_B: Auth = { userId: "ZZCND02", companyId: CO, role: "client", name: "客户乙", agentId: null };
const OTHER: Auth = { userId: "ZZCND09", companyId: CO2, role: "client", name: "别家客户", agentId: null };
const AGENT_ID = "zz_cnd_agent";
const AGENT: Auth = { userId: "zz_cnd_agent_u", companyId: CO, role: "agent", name: "测试代理", agentId: AGENT_ID };
const AGENT_CLIENT: Auth = { userId: "ZZCNDAG", companyId: CO, role: "client", name: "代理的客户", agentId: AGENT_ID };

const failures: string[] = [];
let ran = 0;
async function check(name: string, body: () => Promise<void>): Promise<void> {
  ran += 1;
  try {
    await body();
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failures.push(name);
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.log(`  ❌ ${name}\n     ${message.split("\n").slice(0, 10).join("\n     ")}`);
  }
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!url) { console.log("⚠️ 跳过：没有 DATABASE_URL（CI 没有数据库）—— 这一项等于没测"); return; }
  if (!url.includes("neon.tech") && process.env.AGENT_PORTAL_TEST_ALLOW_DB !== "1") {
    console.log("⚠️ 跳过：DATABASE_URL 不是 Neon 测试库，怕连到生产库不跑（确认是测试库可设 AGENT_PORTAL_TEST_ALLOW_DB=1）—— 这一项等于没测");
    return;
  }
  process.env.NODE_ENV = process.env.NODE_ENV || "test";
  const { prisma } = await import("../apps/api/src/db/prisma");
  const { BusinessError } = await import("../apps/api/src/modules/core/business-error");
  const { loadDisplayFamilies } = await import("../apps/api/src/modules/shipments/display-tracking-no");
  const pm: any = prisma;

  const routes = new Map<string, Function>();
  const app: any = {};
  for (const m of ["get", "post", "put", "patch", "delete"]) app[m] = (p: string, h: Function) => routes.set(`${m.toUpperCase()} ${p}`, h);
  (await import("../apps/api/src/modules/containers/routes")).registerContainerRoutes(app);
  (await import("../apps/api/src/modules/client-notifications/routes")).registerClientNotificationRoutes(app);
  (await import("../apps/api/src/modules/orders/routes")).registerOrderRoutes(app);
  (await import("../apps/api/src/modules/cs-chat/routes")).registerCsChatRoutes(app);
  (await import("../apps/api/src/modules/admin-ops/routes")).registerAdminOpsRoutes(app);
  (await import("../apps/api/src/modules/loading-manifests/routes")).registerLoadingManifestRoutes(app);
  (await import("../apps/api/src/modules/agent-portal/routes")).registerAgentPortalRoutes(app);

  async function call(key: string, auth: Auth, body: Row = {}, query: Record<string, string> = {}): Promise<{ status: number; data: any; message: string }> {
    const handler = routes.get(key);
    if (!handler) return { status: 404, data: undefined, message: `没有这个接口：${key}` };
    let status = 200; let raw: any;
    const res: any = { status(s: number) { status = s; return res; }, json(p: any) { raw = p; }, setHeader() {} };
    try { await handler({ body, query, headers: {}, auth, path: key.split(" ")[1] }, res); }
    catch (e) { if (e instanceof BusinessError) { status = (e as any).httpStatus; raw = { message: e.message }; } else throw e; }
    return { status, data: raw?.data, message: raw?.message ?? "" };
  }
  async function must(key: string, auth: Auth, body: Row = {}, query: Record<string, string> = {}): Promise<any> {
    const r = await call(key, auth, body, query);
    assert.equal(r.status, 200, `${key} 应该成功，实际 ${r.status}：${r.message}`);
    return r.data;
  }

  async function clean(): Promise<void> {
    for (const co of [CO, CO2]) {
      const ids = (await pm.container.findMany({ where: { companyId: co }, select: { id: true } })).map((c: Row) => c.id);
      await pm.adminLastmileOrder.deleteMany({ where: { companyId: co } });
      await pm.shipmentContainerItem.deleteMany({ where: { containerId: { in: ids } } });
      for (const model of ["containerPushEntry", "containerPushBatch", "dataSanityConfirmation"]) {
        if (pm[model]?.deleteMany) await pm[model].deleteMany({ where: { companyId: co } }).catch(() => undefined);
      }
      await pm.container.deleteMany({ where: { companyId: co } });
      await pm.statusLog.deleteMany({ where: { companyId: co } });
      await pm.auditLog.deleteMany({ where: { companyId: co } });
      await pm.orderProduct.deleteMany({ where: { companyId: co } });
      await pm.shipment.deleteMany({ where: { companyId: co } });
      await pm.order.deleteMany({ where: { companyId: co } });
      await pm.user.deleteMany({ where: { companyId: co } });
    }
    await pm.agent.deleteMany({ where: { id: AGENT_ID } });
  }

  try {
    await clean();
    for (const u of [STAFF, CLIENT, CLIENT_B, OTHER]) {
      await pm.user.create({ data: { id: u.userId, companyId: u.companyId, role: u.role, name: u.name, passwordHash: "x", phone: `0${u.userId}`, status: "active" } });
    }
    await pm.agent.create({ data: { id: AGENT_ID, companyId: CO, name: "测试代理", priceNormal: 100, priceInspection: 120, priceSensitive: 150 } });
    await pm.user.create({ data: { id: AGENT_CLIENT.userId, companyId: CO, role: "client", name: AGENT_CLIENT.name, passwordHash: "x", phone: "0zzcndag", status: "active", agentId: AGENT_ID } });
    // 一票货 = 一张订单 + 一张原单
    const mk = async (client: Auth, no: string, pieces: number | null, over: Row = {}) => {
      await pm.order.create({ data: {
        id: `zz_cnd_o_${no}`, companyId: client.companyId, clientId: client.userId, warehouseId: "wh_yiwu_01", itemName: "测试货", productQuantity: 1,
        packageCount: 5, packageUnit: "箱", transportMode: "sea", approvalStatus: "approved", volumeM3: 0.5, weightKg: 50,
        receiverNameTh: "收件人", receiverPhoneTh: "0811111111", receiverAddressTh: "曼谷",
      } });
      await pm.shipment.create({ data: { id: `zz_cnd_s_${no}`, companyId: client.companyId, orderId: `zz_cnd_o_${no}`, trackingNo: no,
        currentStatus: "loaded", warehouseId: "wh_yiwu_01", packageCount: pieces, packageUnit: "箱", volumeM3: 0, weightKg: 0, transportMode: "sea", ...over } });
    };
    const box = async (co: string, no: string) => (await pm.container.create({ data: { companyId: co, containerNo: no, containerType: "40HQ", currentStatus: "LOADING", transportMode: "sea" } })).id as string;
    const put = async (shipNo: string, containerId: string, pieces: number) => {
      const s = await pm.shipment.findFirst({ where: { trackingNo: shipNo }, select: { id: true } });
      return (await pm.shipmentContainerItem.create({ data: { shipmentId: s.id, containerId, loadedPieceCount: pieces, loadedVolumeM3: 0.1 } })).id as string;
    };
    const kid = async (client: Auth, parentNo: string, n: number, pieces: number, containerId: string, status = "departed") => {
      const no = `${parentNo}-${n}`;
      await pm.shipment.create({ data: { id: `zz_cnd_s_${no}`, companyId: client.companyId, orderId: `zz_cnd_o_${parentNo}`, trackingNo: no, parentTrackingNo: parentNo,
        currentStatus: status, warehouseId: "wh_yiwu_01", packageCount: pieces, packageUnit: "箱", volumeM3: 0.1, weightKg: 10, transportMode: "sea" } });
      await put(no, containerId, pieces);
      return no;
    };
    const logAt = async (shipNo: string, toStatus: string, minutesAgo = 10) => {
      const s = await pm.shipment.findFirst({ where: { trackingNo: shipNo }, select: { id: true, companyId: true } });
      await pm.statusLog.create({ data: { id: `zz_cnd_l_${shipNo}_${toStatus}`, companyId: s.companyId, shipmentId: s.id, operatorId: "system", operatorRole: "system",
        fromStatus: "loaded", toStatus, remark: "", changedAt: new Date(Date.now() - minutesAgo * 60000) } });
    };

    const CA = await box(CO, "ZZCNDCA01");
    const CB = await box(CO, "ZZCNDCB01");
    const CX = await box(CO2, "ZZCNDCX01");
    // 没分柜：原单 0 件 + 一张子单
    await mk(CLIENT, "ZZCNDW", 0); await kid(CLIENT, "ZZCNDW", 1, 5, CA);
    // 真分柜：原单 0 件 + 两张子单在两个柜
    await mk(CLIENT, "ZZCNDS", 0); await kid(CLIENT, "ZZCNDS", 1, 2, CA); await kid(CLIENT, "ZZCNDS", 2, 3, CB);
    // 只装了一部分：原单还剩 3 件
    await mk(CLIENT, "ZZCNDL", 3); await kid(CLIENT, "ZZCNDL", 1, 2, CA);
    // 原单自己在柜里（6 月以前的老样子）+ 一张子单
    await mk(CLIENT, "ZZCNDC", 0); await put("ZZCNDC", CA, 1); await kid(CLIENT, "ZZCNDC", 1, 4, CB);
    // 原单号本身以「-数字」结尾
    await mk(CLIENT, "ZZCND-3053", 0); await kid(CLIENT, "ZZCND-3053", 1, 5, CA);
    // 原单件数没记
    await mk(CLIENT, "ZZCNDN", null); await kid(CLIENT, "ZZCNDN", 1, 5, CB);
    // 别的客户、别家公司
    await mk(CLIENT_B, "ZZCNDB", 0); await kid(CLIENT_B, "ZZCNDB", 1, 5, CA);
    await mk(OTHER, "ZZCNDX", 0); await kid(OTHER, "ZZCNDX", 1, 5, CX);
    // 代理名下客户：一票没分柜、一票真分柜
    await mk(AGENT_CLIENT, "ZZCNDA", 0); await kid(AGENT_CLIENT, "ZZCNDA", 1, 5, CA);
    await mk(AGENT_CLIENT, "ZZCNDAS", 0); await kid(AGENT_CLIENT, "ZZCNDAS", 1, 2, CA); await kid(AGENT_CLIENT, "ZZCNDAS", 2, 3, CB);
    // 子单挂在别的订单上（历史脏数据 / 多级），自己指定订单
    const kidOn = async (orderOf: string, parentNo: string, no: string, containerId: string | null) => {
      const order = await pm.order.findFirst({ where: { id: `zz_cnd_o_${orderOf}` }, select: { companyId: true } });
      await pm.shipment.create({ data: { id: `zz_cnd_s_${no}`, companyId: order.companyId, orderId: `zz_cnd_o_${orderOf}`, trackingNo: no, parentTrackingNo: parentNo,
        currentStatus: "departed", warehouseId: "wh_yiwu_01", packageCount: 1, packageUnit: "箱", volumeM3: 0.1, weightKg: 10, transportMode: "sea" } });
      if (containerId) await put(no, containerId, 1);
    };
    // 多级（线上没有）：ZZCNDM 只有一张子单 ZZCNDM-1，但 ZZCNDM-1 下面又拆了 ZZCNDM-1-1
    await mk(CLIENT, "ZZCNDM", 0); await kid(CLIENT, "ZZCNDM", 1, 4, CB); await kidOn("ZZCNDM", "ZZCNDM-1", "ZZCNDM-1-1", null);
    // 只有一张脏子单（线上 0 张）：客户乙的原单 ZZCNDD 名下唯一一张子单 ZZCNDD-9，挂在客户甲的订单上，在柜 CA、有通知、上了派送单 ZZCNDD2
    await mk(CLIENT_B, "ZZCNDD", 0); await kidOn("ZZCNDW", "ZZCNDD", "ZZCNDD-9", CA);
    // 同样的脏数据挂在代理名下客户的订单上：原单 ZZCNDE 是客户乙的
    await mk(CLIENT_B, "ZZCNDE", 0); await kidOn("ZZCNDA", "ZZCNDE", "ZZCNDE-9", CA);
    // 同一个客户、不同订单（审查第 2 轮）：ZZCNDV 一张正常子单，另一张 ZZCNDV-9 记着 ZZCNDV、却挂在客户甲另一张订单（ZZCNDL 的）上
    await mk(CLIENT, "ZZCNDV", 0); await kid(CLIENT, "ZZCNDV", 1, 5, CA); await kidOn("ZZCNDL", "ZZCNDV", "ZZCNDV-9", null);
    // 原单只填了旧的「柜号」那一格（dsh 审查第 2 轮）：也算在柜里
    await mk(CLIENT, "ZZCNDK", 0, { containerNo: "OLD-ZZCNDK" }); await kid(CLIENT, "ZZCNDK", 1, 5, CB);
    for (const no of ["ZZCNDW-1", "ZZCNDS-1", "ZZCNDL-1", "ZZCND-3053-1", "ZZCNDD-9"]) await logAt(no, "departed");
    // 一张派送单里有没分柜的 W-1 和真分柜的 S-1
    for (const no of ["ZZCNDW-1", "ZZCNDS-1"]) {
      const s = await pm.shipment.findFirst({ where: { trackingNo: no }, select: { id: true } });
      await pm.adminLastmileOrder.create({ data: { id: `zz_cnd_lm_${no}`, companyId: CO, deliveryNo: "ZZCNDD1", shipmentId: s.id, carrierName: "车队", externalTrackingNo: no, status: "delivering" } });
    }
    {
      const s = await pm.shipment.findFirst({ where: { trackingNo: "ZZCNDD-9" }, select: { id: true } });
      await pm.adminLastmileOrder.create({ data: { id: "zz_cnd_lm_dirty", companyId: CO, deliveryNo: "ZZCNDD2", shipmentId: s.id, carrierName: "车队", externalTrackingNo: "ZZCNDD-9", status: "delivering" } });
    }

    await check("1 家底：真库上装柜记录条数、原单号字段、按公司都算得对", async () => {
      const fams = await loadDisplayFamilies(prisma, CO, ["ZZCNDW", "ZZCNDS", "ZZCNDL", "ZZCNDC", "ZZCND-3053", "ZZCNDN", "ZZCNDX", "ZZCNDW-1", "ZZCNDM", "ZZCNDD"]);
      assert.deepEqual(fams.get("ZZCNDW"), { parentTrackingNo: "ZZCNDW", parentPackageCount: 0, parentInContainer: false, parentOrderId: "zz_cnd_o_ZZCNDW", childCount: 1,
        onlyChild: { trackingNo: "ZZCNDW-1", orderId: "zz_cnd_o_ZZCNDW", hasChildren: false } });
      assert.equal(fams.get("ZZCNDS")!.childCount, 2);
      assert.equal(fams.get("ZZCNDS")!.onlyChild, null);
      assert.equal(fams.get("ZZCNDM")!.onlyChild!.hasChildren, true, "子单下面还有子单，真库上要认出来");
      assert.equal(fams.get("ZZCNDD")!.onlyChild!.orderId, "zz_cnd_o_ZZCNDW", "脏子单挂的是客户甲的订单");
      assert.equal(fams.get("ZZCNDD")!.parentOrderId, "zz_cnd_o_ZZCNDD");
      assert.equal(fams.get("ZZCNDL")!.parentPackageCount, 3);
      assert.equal(fams.get("ZZCNDC")!.parentInContainer, true);
      assert.equal(fams.get("ZZCND-3053")!.childCount, 1);
      assert.equal(fams.get("ZZCNDN")!.parentPackageCount, null);
      assert.equal(fams.has("ZZCNDX"), false, "别家公司的不该查到");
      assert.equal(fams.has("ZZCNDW-1"), false, "子单不能当原单");
    });

    const trackOf = async (auth: Auth, no: string) => must("GET /client/shipments/track", auth, {}, { trackingNo: no });
    await check("2 客户轨迹：没分柜的子单显示原单号；真分柜、剩货、原单在柜、件数没记照旧；原单号带横杠也对", async () => {
      const w = await trackOf(CLIENT, "ZZCNDW");
      assert.equal(w.displayTrackingNo, "ZZCNDW");
      assert.deepEqual(w.children.map((c: Row) => [c.trackingNo, c.displayTrackingNo]), [["ZZCNDW-1", "ZZCNDW"]]);
      assert.deepEqual((await trackOf(CLIENT, "ZZCNDS")).children.map((c: Row) => c.displayTrackingNo), ["ZZCNDS-1", "ZZCNDS-2"]);
      for (const no of ["ZZCNDL", "ZZCNDC", "ZZCNDN"]) {
        assert.deepEqual((await trackOf(CLIENT, no)).children.map((c: Row) => c.displayTrackingNo), [`${no}-1`], no);
      }
      assert.deepEqual((await trackOf(CLIENT, "ZZCND-3053")).children.map((c: Row) => c.displayTrackingNo), ["ZZCND-3053"]);
    });
    await check("2b 单独打开没分柜的子单：给原单号；打开真分柜的子单：给它自己的号", async () => {
      assert.equal((await trackOf(CLIENT, "ZZCNDW-1")).displayTrackingNo, "ZZCNDW");
      assert.equal((await trackOf(CLIENT, "ZZCNDS-2")).displayTrackingNo, "ZZCNDS-2");
    });
    await check("2c 员工打开同一个接口：一样", async () => {
      const w = await trackOf(STAFF, "ZZCNDW");
      assert.deepEqual(w.children.map((c: Row) => c.displayTrackingNo), ["ZZCNDW"]);
    });

    await check("2d 代理看名下客户的货：没分柜的显示原单号、真分柜照旧；单独打开没分柜的子单给原单号；别人的单一律找不到", async () => {
      const a = await must("GET /agent/shipments/track", AGENT, {}, { trackingNo: "ZZCNDA" });
      assert.equal(a.displayTrackingNo, "ZZCNDA");
      assert.deepEqual(a.children.map((c: Row) => [c.trackingNo, c.displayTrackingNo]), [["ZZCNDA-1", "ZZCNDA"]]);
      const split = await must("GET /agent/shipments/track", AGENT, {}, { trackingNo: "ZZCNDAS" });
      assert.deepEqual(split.children.map((c: Row) => c.displayTrackingNo), ["ZZCNDAS-1", "ZZCNDAS-2"]);
      assert.equal((await must("GET /agent/shipments/track", AGENT, {}, { trackingNo: "ZZCNDA-1" })).displayTrackingNo, "ZZCNDA");
      for (const no of ["ZZCNDW", "ZZCNDW-1", "ZZCNDX"]) assert.equal((await call("GET /agent/shipments/track", AGENT, {}, { trackingNo: no })).status, 404, no);
    });

    await check("3 客户通知：没分柜的子单写原单号，真分柜、剩货照旧；点开的地址还是按原单号", async () => {
      const items = (await must("GET /client/notifications", CLIENT)).items as Row[];
      const byNo = Object.fromEntries(items.map((i) => [i.trackingNo, [i.displayTrackingNo, i.parentTrackingNo]]));
      assert.deepEqual(byNo["ZZCNDW-1"], ["ZZCNDW", "ZZCNDW"]);
      assert.deepEqual(byNo["ZZCNDS-1"], ["ZZCNDS-1", "ZZCNDS"]);
      assert.deepEqual(byNo["ZZCNDL-1"], ["ZZCNDL-1", "ZZCNDL"]);
      assert.deepEqual(byNo["ZZCND-3053-1"], ["ZZCND-3053", "ZZCND-3053"]);
    });

    await check("4 客户订单列表：每票带子单号（按单号排），别的客户、别家公司的不带", async () => {
      const items = (await must("GET /client/orders", CLIENT, {}, { page: "1", pageSize: "100" })).items as Row[];
      const byNo = Object.fromEntries(items.map((i) => [i.trackingNo, i.childTrackingNos]));
      assert.deepEqual(byNo.ZZCNDW, ["ZZCNDW-1"]);
      assert.deepEqual(byNo.ZZCNDS, ["ZZCNDS-1", "ZZCNDS-2"]);
      assert.deepEqual(byNo["ZZCND-3053"], ["ZZCND-3053-1"]);
      assert.equal("ZZCNDB" in byNo, false);
      const mine = (await must("GET /client/orders", CLIENT_B, {}, { page: "1", pageSize: "100" })).items as Row[];
      // 客户乙的 ZZCNDD / ZZCNDE 名下那张子单挂在别人订单上（脏数据）：子单号不带出来
      assert.deepEqual(mine.map((i) => [i.trackingNo, i.childTrackingNos]), [["ZZCNDB", ["ZZCNDB-1"]], ["ZZCNDD", []], ["ZZCNDE", []]]);
      assert.doesNotMatch(JSON.stringify(mine), /ZZCNDW|ZZCNDS|ZZCNDX|ZZCNDD-9|ZZCNDE-9/);
    });

    await check("5 客服对话选运单：输子单号能找到原单；别的客户输同一个号找不到", async () => {
      const nosOf = async (auth: Auth, q: string) => ((await must("GET /client/chat/refs", auth, {}, { q })).shipments as Row[]).map((s) => s.no);
      assert.deepEqual(await nosOf(CLIENT, "ZZCNDW-1"), ["ZZCNDW"]);
      assert.deepEqual(await nosOf(CLIENT, "ZZCNDS-2"), ["ZZCNDS"]);
      assert.deepEqual(await nosOf(CLIENT, "zzcnd-3053-1"), ["ZZCND-3053"]);
      assert.deepEqual(await nosOf(CLIENT_B, "ZZCNDW-1"), [], "别人的子单号不能把别人的原单带出来");
      // _ 照字面搜（不当成「任意一个字」）：ZZCNDW_1 不能对上 ZZCNDW-1
      assert.deepEqual(await nosOf(CLIENT, "ZZCNDW_1"), []);
      // 原单号照样能搜到（原来的路不受影响）
      assert.ok((await nosOf(CLIENT, "ZZCNDW")).includes("ZZCNDW"));
    });

    await check("6 尾端派送「按客户导出签收单」：每票带显示号（没分柜 = 原单号，真分柜照旧）", async () => {
      const data = await must("GET /admin/lastmile/customer-export-data", STAFF, {}, { deliveryNo: "ZZCNDD1", clientId: CLIENT.userId });
      const byNo = Object.fromEntries((data.customers[0].shipments as Row[]).map((s) => [s.trackingNo, s.displayTrackingNo]));
      assert.deepEqual(byNo, { "ZZCNDW-1": "ZZCNDW", "ZZCNDS-1": "ZZCNDS-1" });
    });
    await check("6b 装柜管理「按客户导出签收单」：每票带显示号", async () => {
      const data = await must("GET /staff/loading-manifests/customer-export-data", STAFF, {}, { id: CA, clientId: CLIENT.userId });
      const byNo = Object.fromEntries((data.customers[0].shipments as Row[]).map((s) => [s.trackingNo, s.displayTrackingNo]));
      assert.equal(byNo["ZZCNDW-1"], "ZZCNDW");
      assert.equal(byNo["ZZCNDS-1"], "ZZCNDS-1");
      assert.equal(byNo["ZZCNDL-1"], "ZZCNDL-1");
      assert.equal(byNo["ZZCND-3053-1"], "ZZCND-3053");
      assert.equal(byNo.ZZCNDC, "ZZCNDC", "原单自己在柜里那条就是原单号");
    });

    await check("7 真装柜、真卸柜照常；显示号跟着变：整票 → 原单号；卸下一部分 → -1；剩下的再装 → -1、-2", async () => {
      const CC = await box(CO, "ZZCNDCC01");
      await mk(CLIENT, "ZZCNDR", 5, { currentStatus: "inWarehouseCN", volumeM3: 0.5, weightKg: 50 });
      const loaded = await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: "ZZCNDR" }, { id: CC });
      assert.equal(loaded.trackingNo, "ZZCNDR-1", "系统里照旧拆出 -1");
      const parent = await pm.shipment.findFirst({ where: { trackingNo: "ZZCNDR" } });
      assert.equal(parent.packageCount, 0, "整票装柜后原单件数照旧扣到 0");
      assert.deepEqual((await trackOf(CLIENT, "ZZCNDR")).children.map((c: Row) => c.displayTrackingNo), ["ZZCNDR"]);
      // 纠错卸下 2 件：原单剩 2 → 子单照旧显示 -1
      const item = await pm.shipmentContainerItem.findFirst({ where: { containerId: CC }, select: { id: true, loadedPieceCount: true } });
      await must("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: item.id, pieceCount: 2, expectedPieces: item.loadedPieceCount }, { id: CC });
      assert.equal((await pm.shipment.findFirst({ where: { trackingNo: "ZZCNDR" } })).packageCount, 2, "卸下的件数照旧还回原单");
      assert.deepEqual((await trackOf(CLIENT, "ZZCNDR")).children.map((c: Row) => c.displayTrackingNo), ["ZZCNDR-1"]);
      // 剩下 2 件再装：两张子单 → 各显示各的
      const again = await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: "ZZCNDR" }, { id: CB });
      assert.equal(again.trackingNo, "ZZCNDR-2");
      assert.deepEqual((await trackOf(CLIENT, "ZZCNDR")).children.map((c: Row) => c.displayTrackingNo), ["ZZCNDR-1", "ZZCNDR-2"]);
    });

    await check("8 历史脏数据（线上 0 张，防着）：子单记着客户乙的原单号、却挂在客户甲的订单上 —— 谁也不会因此看到别人的单", async () => {
      await pm.shipment.create({ data: { id: "zz_cnd_s_dirty", companyId: CO, orderId: "zz_cnd_o_ZZCNDW", trackingNo: "ZZCNDB-9", parentTrackingNo: "ZZCNDB",
        currentStatus: "departed", warehouseId: "wh_yiwu_01", packageCount: 1, packageUnit: "箱", transportMode: "sea" } });
      // 客户乙的列表：子单号只带挂在自己订单上的
      const mine = (await must("GET /client/orders", CLIENT_B, {}, { page: "1", pageSize: "100" })).items as Row[];
      assert.deepEqual(mine.map((i) => [i.trackingNo, i.childTrackingNos]), [["ZZCNDB", ["ZZCNDB-1"]], ["ZZCNDD", []], ["ZZCNDE", []]]);
      // 选运单：客户乙输脏子单号找不到；客户甲输脏子单号也带不出客户乙的原单
      const nosOf = async (auth: Auth, q: string) => ((await must("GET /client/chat/refs", auth, {}, { q })).shipments as Row[]).map((x) => x.no);
      assert.deepEqual(await nosOf(CLIENT_B, "ZZCNDB-9"), []);
      assert.deepEqual(await nosOf(CLIENT, "ZZCNDB-9"), []);
      // 家底按原单号认：ZZCNDB 现在有两张子单 → B-1 照旧显示自己的号（宁可多一个 -1）
      assert.deepEqual((await trackOf(CLIENT_B, "ZZCNDB")).children.map((c: Row) => [c.trackingNo, c.displayTrackingNo]), [["ZZCNDB-1", "ZZCNDB-1"]]);
    });

    await check("9 只有一张脏子单（线上 0 张，审查第 1 轮）：客户甲点开挂在自己订单上的 ZZCNDD-9，看到的是它自己的号，不是客户乙的原单号 —— 轨迹、通知、两种签收单、代理都一样", async () => {
      assert.equal((await trackOf(CLIENT, "ZZCNDD-9")).displayTrackingNo, "ZZCNDD-9");
      const notes = (await must("GET /client/notifications", CLIENT)).items as Row[];
      assert.deepEqual(notes.filter((i) => i.trackingNo === "ZZCNDD-9").map((i) => i.displayTrackingNo), ["ZZCNDD-9"]);
      const lm = await must("GET /admin/lastmile/customer-export-data", STAFF, {}, { deliveryNo: "ZZCNDD2", clientId: CLIENT.userId });
      assert.deepEqual((lm.customers[0].shipments as Row[]).map((x) => [x.trackingNo, x.displayTrackingNo]), [["ZZCNDD-9", "ZZCNDD-9"]]);
      const box = await must("GET /staff/loading-manifests/customer-export-data", STAFF, {}, { id: CA, clientId: CLIENT.userId });
      assert.deepEqual((box.customers[0].shipments as Row[]).filter((x) => x.trackingNo === "ZZCNDD-9").map((x) => x.displayTrackingNo), ["ZZCNDD-9"]);
      assert.equal((await must("GET /agent/shipments/track", AGENT, {}, { trackingNo: "ZZCNDE-9" })).displayTrackingNo, "ZZCNDE-9");
      // 客户乙的原单号一处都不该作为显示号出现
      for (const payload of [notes, lm, box]) assert.doesNotMatch(JSON.stringify(payload), /"displayTrackingNo":"ZZCND[DE]"/);
    });

    await check("10 多级（线上没有，审查第 1 轮）：原单只有一张子单、但那张子单下面又拆了子单 —— 中间那层照旧显示自己的号，不合成一页", async () => {
      assert.deepEqual((await trackOf(CLIENT, "ZZCNDM")).children.map((c: Row) => [c.trackingNo, c.displayTrackingNo]), [["ZZCNDM-1", "ZZCNDM-1"]]);
      assert.equal((await trackOf(CLIENT, "ZZCNDM-1")).displayTrackingNo, "ZZCNDM-1");
    });

    await check("11 客服对话选运单（审查第 2 轮）：子单找到的原单排最前面，31 张更新的、单号也对得上的原单挤不掉它；% \\ 照字面；对得上的子单太多单独标出来", async () => {
      // 31 张客户甲的原单，单号里也有「W-1」、比 ZZCNDW 新 —— 原来跟别的模糊结果一起按更新时间排、取前 31，ZZCNDW 会被挤出去
      const noise = Array.from({ length: 31 }, (_, i) => `ZZCNDQW-1${String(i).padStart(2, "0")}`);
      await pm.order.createMany({ data: noise.map((no) => ({ id: `zz_cnd_o_${no}`, companyId: CO, clientId: CLIENT.userId, warehouseId: "wh_yiwu_01", itemName: "碰撞货", productQuantity: 1,
        packageCount: 1, packageUnit: "箱", transportMode: "sea", approvalStatus: "approved", receiverNameTh: "收件人", receiverPhoneTh: "0811111111", receiverAddressTh: "曼谷" })) });
      await pm.shipment.createMany({ data: noise.map((no) => ({ id: `zz_cnd_s_${no}`, companyId: CO, orderId: `zz_cnd_o_${no}`, trackingNo: no, currentStatus: "inWarehouseCN",
        warehouseId: "wh_yiwu_01", packageCount: 1, packageUnit: "箱", transportMode: "sea" })) });
      const refs = async (q: string) => must("GET /client/chat/refs", CLIENT, {}, { q });
      const hit = await refs("W-1");
      assert.equal(hit.shipments[0].no, "ZZCNDW", "子单 ZZCNDW-1 找到的原单要排第一");
      assert.equal(hit.shipments.length, 30);
      assert.equal(hit.shipmentsTruncated, true);
      assert.equal(hit.shipmentMatchesTruncated, false);
      // % \ 照字面：没有哪个号、品名里真有这几个字
      for (const q of ["ZZCND%W", "ZZCND\\W", "ZZCND_W"]) assert.deepEqual((await refs(q)).shipments, [], q);
      // 输的号太短、对得上的子单超过 200 张：单独标出来（让人把号打全）
      await pm.order.create({ data: { id: "zz_cnd_o_ZZCNDT", companyId: CO, clientId: CLIENT.userId, warehouseId: "wh_yiwu_01", itemName: "很多子单", productQuantity: 1,
        packageCount: 201, packageUnit: "箱", transportMode: "sea", approvalStatus: "approved", receiverNameTh: "收件人", receiverPhoneTh: "0811111111", receiverAddressTh: "曼谷" } });
      await pm.shipment.create({ data: { id: "zz_cnd_s_ZZCNDT", companyId: CO, orderId: "zz_cnd_o_ZZCNDT", trackingNo: "ZZCNDT", currentStatus: "loaded", warehouseId: "wh_yiwu_01", packageCount: 0, packageUnit: "箱", transportMode: "sea" } });
      await pm.shipment.createMany({ data: Array.from({ length: 201 }, (_, i) => ({ id: `zz_cnd_s_ZZCNDT-${i + 1}`, companyId: CO, orderId: "zz_cnd_o_ZZCNDT", trackingNo: `ZZCNDT-${i + 1}`,
        parentTrackingNo: "ZZCNDT", currentStatus: "departed", warehouseId: "wh_yiwu_01", packageCount: 1, packageUnit: "箱", transportMode: "sea" })) });
      const many = await refs("ZZCNDT-");
      assert.equal(many.shipmentMatchesTruncated, true);
      assert.deepEqual(many.shipments.map((x: Row) => x.no), ["ZZCNDT"]);
      // 正好 200 张以内不标
      assert.equal((await refs("ZZCNDT-1")).shipmentMatchesTruncated, false);
    });

    await check("12 同一个客户、不同订单的脏子单（审查第 2 轮）：网页的子单号不带它，客服对话输它也不把原单带出来；正常那张照旧", async () => {
      const items = (await must("GET /client/orders", CLIENT, {}, { page: "1", pageSize: "200" })).items as Row[];
      assert.deepEqual(items.find((i) => i.trackingNo === "ZZCNDV")!.childTrackingNos, ["ZZCNDV-1"]);
      const nosOf = async (q: string) => ((await must("GET /client/chat/refs", CLIENT, {}, { q })).shipments as Row[]).map((x) => x.no);
      assert.deepEqual(await nosOf("ZZCNDV-9"), []);
      assert.deepEqual(await nosOf("ZZCNDV-1"), ["ZZCNDV"]);
      // 显示号：ZZCNDV 名下两张子单（一张是脏的；轨迹本来就把同一客户名下记着这个原单号的子单都列出来）→ 都照旧显示自己的号、不合页
      assert.deepEqual((await trackOf(CLIENT, "ZZCNDV")).children.map((c: Row) => [c.trackingNo, c.displayTrackingNo]), [["ZZCNDV-1", "ZZCNDV-1"], ["ZZCNDV-9", "ZZCNDV-9"]]);
    });

    await check("13 原单只填了旧的「柜号」那一格（dsh 审查第 2 轮）：也算在柜里，子单照旧显示自己的号", async () => {
      assert.deepEqual((await trackOf(CLIENT, "ZZCNDK")).children.map((c: Row) => [c.trackingNo, c.displayTrackingNo]), [["ZZCNDK-1", "ZZCNDK-1"]]);
      const fams = await loadDisplayFamilies(prisma, CO, ["ZZCNDK"]);
      assert.equal(fams.get("ZZCNDK")!.parentInContainer, true);
    });

    await check("14 客服对话照字面搜以后，原来那几种搜法照样搜得到（审查第 3 轮）：国内快递单号、产品行的国内快递单号、订单品名、产品品名、号里本身带 % _ \\ 的；搜原单号时原单只出一次；30 张普通结果 + 1 张子单带出的也算截断", async () => {
      // 一票各种字段都填了的货
      await mk(CLIENT, "ZZCNDF", 3);
      await pm.shipment.update({ where: { id: "zz_cnd_s_ZZCNDF" }, data: { domesticTrackingNo: "ZZSF_9%\\X" } });
      await pm.order.update({ where: { id: "zz_cnd_o_ZZCNDF" }, data: { itemName: "ZZ订单品名甲" } });
      await pm.orderProduct.create({ data: { id: "zz_cnd_p_ZZCNDF", companyId: CO, orderId: "zz_cnd_o_ZZCNDF", itemName: "ZZ产品品名乙", sortOrder: 0, domesticTrackingNo: "ZZPD777" } });
      const refs = async (q: string) => must("GET /client/chat/refs", CLIENT, {}, { q });
      const nosOf = async (q: string) => ((await refs(q)).shipments as Row[]).map((x) => x.no);
      // 这一句只证明原来几种字段照样搜得到（号里带 % _ \\ 的目标自己总能对上）；真正证明「照字面、不当通配符」的是下面的干扰单号和第 5、11 项
      for (const q of ["ZZSF_9%\\X", "zzsf_9%\\x", "ZZPD777", "ZZ订单品名甲", "ZZ产品品名乙"]) assert.deepEqual(await nosOf(q), ["ZZCNDF"], q);
      // 三个特殊字符各配一张长得像的干扰单（审查第 4 轮）：没转义的话 _ 会对上 X、% 会对上 XY、\\1 会被当成 1 —— 干扰单就跟着出来了
      for (const [target, decoy] of [["ZZSPA_1", "ZZSPAX1"], ["ZZSPB%1", "ZZSPBXY1"], ["ZZSPC\\1", "ZZSPC1"]]) {
        const tNo = `ZZCNDT_${target.slice(4, 5)}`;
        const dNo = `ZZCNDD_${target.slice(4, 5)}`;
        await mk(CLIENT, tNo, 1, { domesticTrackingNo: target });
        await mk(CLIENT, dNo, 1, { domesticTrackingNo: decoy });
        assert.deepEqual(await nosOf(target), [tNo], `${target} 只该找到目标，不该带出 ${decoy}`);
      }
      // 搜原单号：原单号本身、它的子单 ZZCNDW-1 都对得上 —— 原单只出现一次（去重）
      assert.deepEqual(await nosOf("ZZCNDW"), ["ZZCNDW"]);
      // 30 张普通结果（原单那句没超 30）+ 1 张只靠子单带出的原单 = 31 张 → 也算截断，子单带出的那张排第一
      const noise = Array.from({ length: 30 }, (_, i) => `ZZCNDMRGX${String(i).padStart(2, "0")}`);
      await pm.order.createMany({ data: noise.map((no) => ({ id: `zz_cnd_o_${no}`, companyId: CO, clientId: CLIENT.userId, warehouseId: "wh_yiwu_01", itemName: "碰撞货", productQuantity: 1,
        packageCount: 1, packageUnit: "箱", transportMode: "sea", approvalStatus: "approved", receiverNameTh: "收件人", receiverPhoneTh: "0811111111", receiverAddressTh: "曼谷" })) });
      await pm.shipment.createMany({ data: noise.map((no) => ({ id: `zz_cnd_s_${no}`, companyId: CO, orderId: `zz_cnd_o_${no}`, trackingNo: no, currentStatus: "inWarehouseCN",
        warehouseId: "wh_yiwu_01", packageCount: 1, packageUnit: "箱", transportMode: "sea" })) });
      await mk(CLIENT, "ZZCNDMG", 0); await kidOn("ZZCNDMG", "ZZCNDMG", "ZZCNDMG-MRGX", null);
      const merged = await refs("MRGX");
      assert.equal(merged.shipments.length, 30);
      assert.equal(merged.shipments[0].no, "ZZCNDMG");
      assert.equal(merged.shipmentsTruncated, true, "原单那句没超、合起来超了也要标");
      assert.equal(merged.shipmentMatchesTruncated, false);
    });
  } finally {
    await clean();
    await pm.$disconnect();
  }

  console.log(`\n共 ${ran} 项，失败 ${failures.length} 项`);
  if (failures.length) {
    console.log("失败：\n  " + failures.join("\n  "));
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
