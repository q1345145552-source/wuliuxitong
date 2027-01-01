/**
 * 没分柜的货不再显示 -1（2026-12-30，第二批：员工 / 管理员看的）连库自测：真数据库、真接口处理函数。
 *
 * 只连测试库：DATABASE_URL 不带 neon.tech 的不跑（一次性空库设 AGENT_PORTAL_TEST_ALLOW_DB=1）；没有 DATABASE_URL 打印「跳过」。
 * 测试数据全在假公司 zz_cnd2_co / zz_cnd2_co2 下，开跑前、跑完后都清干净。
 *
 * 盯住：
 *  1 运单管理两端：每张原单带名下子单号（同一张订单的才算、按单号排）；尾端候选每张子单带显示号
 *  2 装柜管理：柜子明细、已装子单图、柜子派送清单都带显示号；原单自己在柜里那条照旧
 *  3 尾端派送单列表：每票带显示号
 *  4 报关资料：shownNos 只列没分柜的那张；显示号不进 sourceHash —— 存完再打开不会变成「货物已变化」
 *  5 报错写显示号：卸柜时已在派送单上（子单 / 原单两种）、建派送单不在泰国仓 / 还在别的派送单派送中 / 零件原单、撤销签收成功和状态不对
 *  6 扣货那句话：被扣的票换成显示号；脏子单照旧
 *  7 真装柜、真卸柜：显示号跟着变（整票 → 原单号；卸一部分 → -1）；尾端候选（all=1）也一样
 *  8 审查第 1 轮补的：核过的原单号（脏子单不认）、报关老版本只换「那条装柜记录还在」的票（子单号重用）、原单直接进柜那票写「物流单号」、
 *    改柜子运输方式 / 超管改订单运输方式的报错、撤销预览「不跟着退」名单、柜子派送清单两家客户都在
 *    审查第 2 轮补的：建派送单带「按原单号整票勾的」锁后再核（5e）、报关老版本同柜卸了重装（8a2）、老版本里原单直接进柜后来卸出（8e）、
 *    保存报错写显示号（8f）、推柜子预检查报错写显示号（8g）
 *    审查第 3 轮补的：粘贴勾上的交给后台再核改成 pastePicks（按原单号整票 / 按自己的号两种，5e、5e2）、追加和改派两条路（5f）、
 *    冲突回话带原因码（5c、5e）、只读快照真是只读可重复读（8h）
 */
import assert from "node:assert/strict";

type Row = Record<string, any>;
type Auth = { userId: string; companyId: string; role: string; name: string; agentId: string | null };
const CO = "zz_cnd2_co";
const CO2 = "zz_cnd2_co2";
const STAFF: Auth = { userId: "zz_cnd2_staff", companyId: CO, role: "staff", name: "员工小王", agentId: null };
const ADMIN: Auth = { userId: "zz_cnd2_admin", companyId: CO, role: "admin", name: "管理员", agentId: null };
const CLIENT: Auth = { userId: "ZZCNDB01", companyId: CO, role: "client", name: "客户甲", agentId: null };
const CLIENT_B: Auth = { userId: "ZZCNDB02", companyId: CO, role: "client", name: "客户乙", agentId: null };
const OTHER: Auth = { userId: "ZZCNDB09", companyId: CO2, role: "client", name: "别家客户", agentId: null };
const STAFF2: Auth = { userId: "zz_cnd2_staff2", companyId: CO2, role: "staff", name: "别家员工", agentId: null };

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
  const { heldDisplayNos, heldMessage } = await import("../apps/api/src/modules/finance2-holds/gate");
  const { digest } = await import("../apps/api/src/modules/customs-sheets/source");
  const { initialForm } = await import("../packages/shared-types/customs-sheet");
  const pm: any = prisma;

  const routes = new Map<string, Function>();
  const app: any = {};
  for (const m of ["get", "post", "put", "patch", "delete"]) app[m] = (p: string, h: Function) => routes.set(`${m.toUpperCase()} ${p}`, h);
  (await import("../apps/api/src/modules/shipments/routes")).registerShipmentRoutes(app);
  (await import("../apps/api/src/modules/admin/routes")).registerAdminRoutes(app);
  (await import("../apps/api/src/modules/admin-ops/routes")).registerAdminOpsRoutes(app);
  (await import("../apps/api/src/modules/loading-manifests/routes")).registerLoadingManifestRoutes(app);
  (await import("../apps/api/src/modules/customs-sheets/routes")).registerCustomsSheetRoutes(app);
  (await import("../apps/api/src/modules/containers/routes")).registerContainerRoutes(app);

  async function call(key: string, auth: Auth, body: Row = {}, query: Record<string, string> = {}): Promise<{ status: number; data: any; message: string }> {
    const handler = routes.get(key);
    if (!handler) return { status: 404, data: undefined, message: `没有这个接口：${key}` };
    let status = 200; let raw: any;
    const res: any = { status(s: number) { status = s; return res; }, json(p: any) { raw = p; }, setHeader() {} };
    try { await handler({ body, query, headers: {}, auth, path: key.split(" ")[1] }, res); }
    catch (e) { if (e instanceof BusinessError) { status = (e as any).httpStatus; raw = { message: e.message }; } else throw e; }
    return { status, data: raw?.data, message: raw?.message ?? raw?.error?.message ?? "" };
  }
  async function must(key: string, auth: Auth, body: Row = {}, query: Record<string, string> = {}): Promise<any> {
    const r = await call(key, auth, body, query);
    assert.equal(r.status, 200, `${key} 应该成功，实际 ${r.status}：${r.message}`);
    return r.data;
  }

  /** 第 5 组每项跑完（红了也一样）把派送单、轨迹、改过的状态还原，不连累后面 */
  async function resetLastmile(): Promise<void> {
    await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO } });
    await pm.statusLog.deleteMany({ where: { companyId: CO } });
    await pm.shipment.updateMany({ where: { companyId: CO, trackingNo: { startsWith: "ZZCN2" }, currentStatus: { not: "inWarehouseTH" } }, data: { currentStatus: "inWarehouseTH" } });
  }
  async function clean(): Promise<void> {
    for (const co of [CO, CO2]) {
      const ids = (await pm.container.findMany({ where: { companyId: co }, select: { id: true } })).map((c: Row) => c.id);
      await pm.adminLastmileOrder.deleteMany({ where: { companyId: co } });
      await pm.shipmentContainerItem.deleteMany({ where: { containerId: { in: ids } } });
      for (const model of ["customsSheetRevision", "containerPushEntry", "containerPushBatch", "dataSanityConfirmation"]) {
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
  }

  try {
    await clean();
    for (const u of [STAFF, ADMIN, CLIENT, CLIENT_B, OTHER, STAFF2]) {
      await pm.user.create({ data: { id: u.userId, companyId: u.companyId, role: u.role, name: u.name, passwordHash: "x", phone: `0${u.userId}`, status: "active" } });
    }
    // 一票货 = 一张订单 + 一张原单
    const mk = async (client: Auth, no: string, pieces: number | null, over: Row = {}) => {
      await pm.order.create({ data: {
        id: `zz_cnd2_o_${no}`, companyId: client.companyId, clientId: client.userId, warehouseId: "wh_yiwu_01", itemName: "测试货", productQuantity: 1,
        packageCount: 5, packageUnit: "箱", transportMode: "sea", approvalStatus: "approved", volumeM3: 0.5, weightKg: 50,
        receiverNameTh: "收件人", receiverPhoneTh: "0811111111", receiverAddressTh: "曼谷",
      } });
      await pm.shipment.create({ data: { id: `zz_cnd2_s_${no}`, companyId: client.companyId, orderId: `zz_cnd2_o_${no}`, trackingNo: no,
        currentStatus: "inWarehouseTH", warehouseId: "wh_yiwu_01", packageCount: pieces, packageUnit: "箱", volumeM3: 0, weightKg: 0, transportMode: "sea", ...over } });
    };
    const box = async (co: string, no: string, status = "ARRIVED") => (await pm.container.create({ data: { companyId: co, containerNo: no, containerType: "40HQ", currentStatus: status, transportMode: "sea" } })).id as string;
    const put = async (shipNo: string, containerId: string, pieces: number) => {
      const s = await pm.shipment.findFirst({ where: { trackingNo: shipNo }, select: { id: true } });
      return (await pm.shipmentContainerItem.create({ data: { shipmentId: s.id, containerId, loadedPieceCount: pieces, loadedVolumeM3: 0.1 } })).id as string;
    };
    const kid = async (client: Auth, parentNo: string, n: number, pieces: number, containerId: string, status = "inWarehouseTH", orderOf = parentNo) => {
      const no = `${parentNo}-${n}`;
      await pm.shipment.create({ data: { id: `zz_cnd2_s_${no}`, companyId: client.companyId, orderId: `zz_cnd2_o_${orderOf}`, trackingNo: no, parentTrackingNo: parentNo,
        currentStatus: status, warehouseId: "wh_yiwu_01", packageCount: pieces, packageUnit: "箱", volumeM3: 0.1, weightKg: 10, transportMode: "sea" } });
      await put(no, containerId, pieces);
      return no;
    };
    const sid = async (no: string) => (await pm.shipment.findFirst({ where: { trackingNo: no }, select: { id: true } })).id as string;
    const lm = async (no: string, deliveryNo: string, status = "DELIVERING") =>
      pm.adminLastmileOrder.create({ data: { id: `zz_cnd2_lm_${no}_${deliveryNo}`, companyId: CO, deliveryNo, shipmentId: await sid(no), carrierName: "车队", externalTrackingNo: no, status } });

    const CA = await box(CO, "ZZCND2CA01");
    const CB = await box(CO, "ZZCND2CB01");
    const CX = await box(CO2, "ZZCND2CX01");
    // W 没分柜；S 真分柜（两个柜）；L 原单还剩货；C 原单自己在柜里（老样子）；V 同一客户不同订单的脏子单（V-9 挂在 L 的订单上）
    await mk(CLIENT, "ZZCN2W", 0); await kid(CLIENT, "ZZCN2W", 1, 5, CA);
    await mk(CLIENT, "ZZCN2S", 0); await kid(CLIENT, "ZZCN2S", 1, 2, CA); await kid(CLIENT, "ZZCN2S", 2, 3, CB);
    await mk(CLIENT, "ZZCN2L", 3); await kid(CLIENT, "ZZCN2L", 1, 2, CA);
    await mk(CLIENT, "ZZCN2C", 0); await put("ZZCN2C", CA, 1); await kid(CLIENT, "ZZCN2C", 1, 4, CB);
    await mk(CLIENT, "ZZCN2V", 0); await kid(CLIENT, "ZZCN2V", 1, 5, CB); await kid(CLIENT, "ZZCN2V", 9, 1, CB, "inWarehouseTH", "ZZCN2L");
    // 客户乙也有一票没分柜的在 CA（柜子派送清单就有两家客户，审查第 1 轮：只回第一家也得测得出来）
    await mk(CLIENT_B, "ZZCN2B", 0); await kid(CLIENT_B, "ZZCN2B", 1, 2, CA);
    // 只有一张、但挂在客户甲订单上的客户乙的子单（脏）：照旧显示自己的号
    await mk(CLIENT_B, "ZZCN2D", 0); await kid(CLIENT, "ZZCN2D", 9, 1, CA, "inWarehouseTH", "ZZCN2W");
    // 别家公司同样的没分柜
    await mk(OTHER, "ZZCN2X", 0); await kid(OTHER, "ZZCN2X", 1, 5, CX);
    // 别家公司的脏子单记着本公司原单的号（线上 0 张，防着）：本公司的子单号、家底都不该算它
    await kid(OTHER, "ZZCN2W", 8, 1, CX, "inWarehouseTH", "ZZCN2X");

    await check("1 运单管理（员工 /staff/shipments、管理员 /admin/orders）：每张原单带名下子单号，按单号排；挂在别的订单上的脏子单不带；别家公司的看不到", async () => {
      for (const [key, auth] of [["GET /staff/shipments", STAFF], ["GET /admin/orders", ADMIN]] as const) {
        const items = (await must(key, auth, {}, { page: "1", pageSize: "500" })).items as Row[];
        const byNo = Object.fromEntries(items.filter((i) => String(i.trackingNo).startsWith("ZZCN2")).map((i) => [i.trackingNo, i.childTrackingNos]));
        assert.deepEqual(byNo.ZZCN2W, ["ZZCN2W-1"], key);
        assert.deepEqual(byNo.ZZCN2S, ["ZZCN2S-1", "ZZCN2S-2"], key);
        assert.deepEqual(byNo.ZZCN2V, ["ZZCN2V-1"], `${key}：V-9 挂在 L 的订单上，不算 V 的`);
        assert.deepEqual(byNo.ZZCN2L, ["ZZCN2L-1"], key);
        assert.deepEqual(byNo.ZZCN2D, [], `${key}：唯一那张挂在别人订单上`);
        assert.equal("ZZCN2X" in byNo, false, key);
        assert.equal(Object.keys(byNo).some((no) => no.includes("-")), false, `${key} 列表里照旧只有原单`);
      }
    });
    await check("1b 尾端候选（all=1，原单子单混着）：没分柜的子单显示号是原单号；真分柜、剩货、原单在柜、脏子单照旧；原单行照旧是自己的号", async () => {
      const items = (await must("GET /staff/shipments", STAFF, {}, { all: "1", pageSize: "500", status: "inWarehouseTH" })).items as Row[];
      const shown = Object.fromEntries(items.filter((i) => String(i.trackingNo).startsWith("ZZCN2")).map((i) => [i.trackingNo, i.displayTrackingNo]));
      assert.equal(shown["ZZCN2W-1"], "ZZCN2W");
      for (const no of ["ZZCN2S-1", "ZZCN2S-2", "ZZCN2L-1", "ZZCN2C-1", "ZZCN2V-1", "ZZCN2V-9", "ZZCN2D-9"]) assert.equal(shown[no], no, no);
      for (const no of ["ZZCN2W", "ZZCN2S", "ZZCN2L"]) assert.equal(shown[no], no, no);
      assert.equal(items.find((i) => i.trackingNo === "ZZCN2W-1")!.parentTrackingNo, "ZZCN2W", "原单号字段照旧原样给");
      // 核过的原单号（审查第 1 轮）：跟原单同一张订单才给 —— 脏子单（D-9 挂在 W 的订单上、V-9 挂在 L 的订单上）不给，粘原单号不会把它当成别人原单的子单
      const fam = Object.fromEntries(items.filter((i) => i.parentTrackingNo && String(i.trackingNo).startsWith("ZZCN2")).map((i) => [i.trackingNo, i.familyParentTrackingNo]));
      assert.equal(fam["ZZCN2W-1"], "ZZCN2W");
      assert.equal(fam["ZZCN2S-2"], "ZZCN2S");
      assert.equal(fam["ZZCN2D-9"], null);
      assert.equal(fam["ZZCN2V-9"], null);
      assert.equal(fam["ZZCN2V-1"], "ZZCN2V");
      assert.equal(items.some((i) => !i.parentTrackingNo && "childTrackingNos" in i), false, "尾端候选不带搜索用的子单号");
    });

    await check("2 装柜管理：柜子明细、已装子单图、柜子派送清单都带显示号；原单自己在柜里那条照旧是原单号", async () => {
      const detail = await must("GET /staff/loading-manifests/detail", STAFF, {}, { id: CA });
      const bills = Object.fromEntries((detail.bills as Row[]).map((b) => [b.trackingNo, b.displayTrackingNo]));
      assert.deepEqual(bills, { "ZZCN2W-1": "ZZCN2W", "ZZCN2S-1": "ZZCN2S-1", "ZZCN2L-1": "ZZCN2L-1", ZZCN2C: "ZZCN2C", "ZZCN2D-9": "ZZCN2D-9", "ZZCN2B-1": "ZZCN2B" });
      // 「← 原单号」只写核过的（审查第 1 轮）：脏子单 D-9 不写 ← ZZCN2D（那是客户乙的号）
      const famBills = Object.fromEntries((detail.bills as Row[]).map((b) => [b.trackingNo, b.familyParentTrackingNo]));
      assert.deepEqual(famBills, { "ZZCN2W-1": "ZZCN2W", "ZZCN2S-1": "ZZCN2S", "ZZCN2L-1": "ZZCN2L", ZZCN2C: null, "ZZCN2D-9": null, "ZZCN2B-1": "ZZCN2B" });
      const map = (await must("GET /staff/loading-manifests/shipment-map", STAFF)).items as Row[];
      const m = Object.fromEntries(map.filter((r) => String(r.trackingNo).startsWith("ZZCN2")).map((r) => [r.trackingNo, r.displayTrackingNo]));
      assert.equal(m["ZZCN2W-1"], "ZZCN2W");
      assert.equal(m["ZZCN2S-2"], "ZZCN2S-2");
      assert.equal(m["ZZCN2C-1"], "ZZCN2C-1", "原单在柜里：子单照旧");
      const fm = Object.fromEntries(map.filter((r) => String(r.trackingNo).startsWith("ZZCN2")).map((r) => [r.trackingNo, r.familyParentTrackingNo]));
      assert.equal(fm["ZZCN2W-1"], "ZZCN2W");
      assert.equal(fm["ZZCN2D-9"], null, "脏子单不归到客户乙的原单下面");
      assert.equal(Object.keys(m).some((no) => no.startsWith("ZZCN2X")), false, "别家公司的柜不该出现");
      const exp = await must("GET /staff/loading-manifests/export-data", STAFF, {}, { id: CA });
      const lines = (exp.customers as Row[]).flatMap((c) => c.shipments as Row[]);
      assert.deepEqual(Object.fromEntries(lines.map((s) => [s.trackingNo, s.displayTrackingNo])), bills, "派送清单跟柜子明细同一个号");
      assert.deepEqual((exp.customers as Row[]).map((c) => c.clientId).sort(), [CLIENT.userId, CLIENT_B.userId].sort(), "两家客户都在");
    });

    await check("3 尾端派送单列表：每票带显示号（没分柜写原单号），真号照旧也在", async () => {
      await lm("ZZCN2W-1", "ZZWD000001"); await lm("ZZCN2S-1", "ZZWD000001");
      const items = (await must("GET /admin/lastmile/orders", STAFF)).items as Row[];
      const mine = items.filter((i) => i.deliveryNo === "ZZWD000001");
      assert.deepEqual(Object.fromEntries(mine.map((i) => [i.trackingNo, i.displayTrackingNo])), { "ZZCN2W-1": "ZZCN2W", "ZZCN2S-1": "ZZCN2S-1" });
      await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO } });
    });

    await check("4 报关资料：shownNos 只列没分柜的那张；显示号不进 sourceHash（跟 source 的 digest 一样）；存一版再打开不会变成「货物已变化」", async () => {
      const view = await must("GET /staff/customs-sheets", STAFF, {}, { id: CA });
      assert.deepEqual(view.shownNos, { "ZZCN2W-1": "ZZCN2W", "ZZCN2B-1": "ZZCN2B" });
      assert.deepEqual(view.parentNos, ["ZZCN2C"], "原单自己直接进柜那票（老样子）：标题写「物流单号」");
      assert.equal(view.sourceHash, digest(view.source), "sourceHash 只按 source 算");
      assert.doesNotMatch(JSON.stringify(view.source), /displayTrackingNo|shownNos/);
      const saved = await must("POST /staff/customs-sheets/save", STAFF, {
        form: initialForm(view.source), baseVersion: view.latest, sourceHash: view.sourceHash, note: "测试存一版", reviewed: true,
      }, { id: CA });
      assert.equal(saved.version, 1);
      assert.deepEqual(saved.shownNos, { "ZZCN2W-1": "ZZCN2W", "ZZCN2B-1": "ZZCN2B" }, "存完回来的那份也带");
      const again = await must("GET /staff/customs-sheets", STAFF, {}, { id: CA });
      assert.equal(again.stale, false, "存完再打开不能是「货物已变化」");
      assert.equal(again.version, 1);
      assert.deepEqual(again.resetBills, []);
    });

    await check("5a 卸柜时这票已在派送单上：话里写显示号（没分柜的写原单号）；真分柜照旧写子单号", async () => {
      try {
      await lm("ZZCN2W-1", "ZZWD000002"); await lm("ZZCN2S-1", "ZZWD000002");
      const itemOf = async (no: string) => pm.shipmentContainerItem.findFirst({ where: { shipment: { trackingNo: no } }, select: { id: true, loadedPieceCount: true } });
      const w = await itemOf("ZZCN2W-1");
      const r = await call("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: w.id, expectedPieces: w.loadedPieceCount }, { id: CA });
      assert.notEqual(r.status, 200, "已在派送单上不许卸");
      assert.match(r.message, /^运单 ZZCN2W 已经在尾端派送单 ZZWD000002/);
      const s = await itemOf("ZZCN2S-1");
      const r2 = await call("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: s.id, expectedPieces: s.loadedPieceCount }, { id: CA });
      assert.notEqual(r2.status, 200);
      assert.match(r2.message, /^运单 ZZCN2S-1 已经在尾端派送单 ZZWD000002/);
      } finally { await resetLastmile(); }
    });
    await check("5b 卸柜时原单自己在派送单上（派送单开在原单上）：没分柜的不写成「运单 X 的父运单 X」，直接说原单；真分柜照旧", async () => {
      try {
      await lm("ZZCN2W", "ZZWD000003"); await lm("ZZCN2S", "ZZWD000003");
      const itemOf = async (no: string) => pm.shipmentContainerItem.findFirst({ where: { shipment: { trackingNo: no } }, select: { id: true, loadedPieceCount: true } });
      const w = await itemOf("ZZCN2W-1");
      const r = await call("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: w.id, expectedPieces: w.loadedPieceCount }, { id: CA });
      assert.notEqual(r.status, 200);
      assert.match(r.message, /^运单 ZZCN2W 已经在尾端派送单 ZZWD000003（派送中）上（派送单开在原单上），不能卸柜/);
      assert.doesNotMatch(r.message, /父运单|ZZCN2W-1/);
      const s = await itemOf("ZZCN2S-1");
      const r2 = await call("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: s.id, expectedPieces: s.loadedPieceCount }, { id: CA });
      assert.match(r2.message, /^运单 ZZCN2S-1 的父运单 ZZCN2S 已经在尾端派送单/);
      assert.equal(await pm.shipmentContainerItem.count({ where: { containerId: CA } }), 6, "两次都没卸");
      } finally { await resetLastmile(); }
    });

    const dispatch = (ids: string[], over: Row = {}) => call("POST /admin/lastmile/orders", STAFF,
      { shipmentIds: ids, driverName: "司机", licensePlate: "1กข", phoneNumber: "0800000000", deliveryDate: "2026-12-30", ...over });
    await check("5c 建派送单：不在泰国仓 / 还在别的派送单派送中（开事务前就查出来的那一道）—— 话里写显示号，「派送中」三个字还在；零件原单：没分柜的不说「已分柜」", async () => {
      try {
      await pm.shipment.update({ where: { id: await sid("ZZCN2W-1") }, data: { currentStatus: "departed" } });
      const r = await dispatch([await sid("ZZCN2W-1")]);
      assert.equal(r.status, 409);
      assert.match(r.message, /^运单 ZZCN2W 现在不在泰国仓/);
      await pm.shipment.update({ where: { id: await sid("ZZCN2W-1") }, data: { currentStatus: "inWarehouseTH" } });
      await lm("ZZCN2W-1", "ZZWD000004");
      const busy = await dispatch([await sid("ZZCN2W-1"), await sid("ZZCN2S-1")]);
      assert.equal(busy.status, 409);
      assert.equal(busy.message.split("\n")[1], "ZZCN2W（ZZWD000004）", "改派确认框里写显示号");
      assert.match(busy.message, /派送中/);
      assert.equal(busy.data?.reason, "DELIVERING", "回话带原因码，前端按它弹改派（Codex 审查第 3 轮建议 10）");
      await resetLastmile();
      const parentW = await dispatch([await sid("ZZCN2W")]);
      assert.equal(parentW.status, 409);
      assert.match(parentW.message, /^运单 ZZCN2W 的货已经整票装柜，换到装柜时拆出的那一张上了，请刷新页面后重新勾选列表里的 ZZCN2W$/);
      const parentS = await dispatch([await sid("ZZCN2S")]);
      assert.match(parentS.message, /^运单 ZZCN2S 已分柜、货都在子单上，请勾选它的子单$/);
      assert.equal(await pm.adminLastmileOrder.count({ where: { companyId: CO } }), 0, "全都没建");
      } finally { await resetLastmile(); }
    });
    await check("5e 建派送单带「被粘贴勾上的」按原单号整票那种（审查第 2、3 轮）：页面刷新以后原单又有货 / 那张是真分柜的 / 号对不上 → 409 整车不建、话里没有「派送中」、原因码 PASTE_PICK_CHANGED；格式不对 400（重复、空白号、how 不对）；还是整票照常建；不带（老页面）照旧", async () => {
      try {
      const W1 = await sid("ZZCN2W-1");
      const S1 = await sid("ZZCN2S-1");
      const whole = (id: string, no: string) => ({ shipmentId: id, trackingNo: no, how: "shown" });
      await pm.shipment.update({ where: { id: await sid("ZZCN2W") }, data: { packageCount: 2 } });
      const partial = await dispatch([W1], { pastePicks: [whole(W1, "ZZCN2W")] });
      assert.equal(partial.status, 409, partial.message);
      assert.equal(partial.message, "运单 ZZCN2W 已经不是整票在泰国仓了（刚被卸了一部分、又拆出了一张，或者换了一张），这一车都没有建。请刷新页面后重新确认要派哪几张。");
      assert.equal(partial.data?.reason, "PASTE_PICK_CHANGED");
      assert.doesNotMatch(partial.message, /派送中/, "不能让前端当成改派弹确认框");
      await pm.shipment.update({ where: { id: await sid("ZZCN2W") }, data: { packageCount: 0 } });
      const split = await dispatch([S1], { pastePicks: [whole(S1, "ZZCN2S")] });
      assert.equal(split.status, 409, split.message);
      const wrong = await dispatch([W1], { pastePicks: [whole(W1, "ZZCN2S")] });
      assert.equal(wrong.status, 409, wrong.message);
      const mixed = await dispatch([W1, S1], { pastePicks: [whole(W1, "ZZCN2W"), whole(S1, "ZZCN2S")] });
      assert.equal(mixed.status, 409, mixed.message);
      assert.match(mixed.message, /^运单 ZZCN2S 已经不是整票/, "只列不整的那张");
      assert.equal(await pm.adminLastmileOrder.count({ where: { companyId: CO } }), 0, "全都没建");
      const bads: unknown[] = ["x", [whole("zz_nope", "ZZCN2W")], [{ shipmentId: W1, trackingNo: "ZZCN2W" }], [whole(W1, "")], [whole(W1, "   ")], [{ ...whole(W1, "ZZCN2W"), how: "x" }]];
      for (const bad of bads) {
        const r = await dispatch([W1], { pastePicks: bad });
        assert.equal(r.status, 400, JSON.stringify(bad));
        assert.equal(r.message, "粘贴核对的格式不对");
      }
      const dup = await dispatch([W1, S1], { pastePicks: [whole(W1, "ZZCN2W"), whole(W1, "ZZCN2W")] });
      assert.equal(dup.status, 400, "两张单、同一张交两遍：查重复，不是靠条数挡（Codex 审查第 3 轮建议 11）");
      const good = await dispatch([W1], { pastePicks: [whole(W1, "ZZCN2W")] });
      assert.equal(good.status, 200, good.message);
      const plain = await dispatch([S1]);
      assert.equal(plain.status, 200, `不带照旧：${plain.message}`);
      assert.equal(await pm.adminLastmileOrder.count({ where: { companyId: CO } }), 2);
      } finally { await resetLastmile(); }
    });
    await check("5e2 建派送单带「被粘贴勾上的」按自己的号那种（审查第 3 轮第 5 条）：原单勾的时候还没拆，点建之前拆出了一部分货（名下有了子单）→ 409「刚刚变了」整车不建；子单改了号也一样；号对、没变的照常", async () => {
      try {
      const own = (id: string, no: string) => ({ shipmentId: id, trackingNo: no, how: "own" });
      await mk(CLIENT, "ZZCN2N", 3);
      const N = await sid("ZZCN2N");
      await kid(CLIENT, "ZZCN2N", 1, 1, await box(CO, "ZZCND2CN01"), "loaded");
      const split = await dispatch([N], { pastePicks: [own(N, "ZZCN2N")] });
      assert.equal(split.status, 409, split.message);
      assert.equal(split.message, "运单 ZZCN2N 刚刚变了（拆出了一部分货、改了号，或者换了一张），这一车都没有建。请刷新页面后重新确认要派哪几张。");
      assert.equal(split.data?.reason, "PASTE_PICK_CHANGED");
      assert.equal(split.data?.blockedShipmentIds, undefined, "只有「原单上已经开过派送单」那道拦带被挡的那几张");
      const L1 = await sid("ZZCN2L-1");
      const renamed = await dispatch([L1], { pastePicks: [own(L1, "ZZCN2L-OLD")] });
      assert.equal(renamed.status, 409, renamed.message);
      assert.match(renamed.message, /^运单 ZZCN2L-OLD 刚刚变了/);
      assert.equal(await pm.adminLastmileOrder.count({ where: { companyId: CO } }), 0, "都没建");
      const fine = await dispatch([L1], { pastePicks: [own(L1, "ZZCN2L-1")] });
      assert.equal(fine.status, 200, fine.message);
      } finally { await resetLastmile(); }
    });
    await check("5f 粘贴核对在「追加到已有派送单」「改派（还在别的派送单派送中）」两条路上一样管用：原单又有货 → 409、一张不加、旧派送单那行不挪；还是整票照常（两家审查第 3 轮）", async () => {
      try {
      const W1 = await sid("ZZCN2W-1");
      const S1 = await sid("ZZCN2S-1");
      const whole = [{ shipmentId: W1, trackingNo: "ZZCN2W", how: "shown" }];
      const parentGoods = (n: number) => pm.shipment.update({ where: { id: "zz_cnd2_s_ZZCN2W" }, data: { packageCount: n } });
      const first = await dispatch([S1]);
      assert.equal(first.status, 200, first.message);
      const wd = first.data.deliveryNo as string;
      const append = () => call("POST /admin/lastmile/orders", STAFF, { shipmentIds: [W1], deliveryNo: wd, pastePicks: whole });
      const rowsIn = (no: string) => pm.adminLastmileOrder.count({ where: { companyId: CO, deliveryNo: no } });
      await parentGoods(2);
      const bad = await append();
      assert.equal(bad.status, 409, bad.message);
      assert.match(bad.message, /^运单 ZZCN2W 已经不是整票在泰国仓了/);
      assert.equal(await rowsIn(wd), 1, "追加：一张没加");
      await parentGoods(0);
      const good = await append();
      assert.equal(good.status, 200, good.message);
      assert.equal(await rowsIn(wd), 2, "追加：还是整票照常加");
      await parentGoods(2);
      // 确认改派带上确认的是哪几行（派送单行 id + 哪票货 + 哪张派送单；12-31 两家审查第 15、16 轮；只交「挪」的是老页面，见 5k）
      const confirmed = [{ id: (await pm.adminLastmileOrder.findFirst({ where: { companyId: CO, shipmentId: W1, deliveryNo: wd }, select: { id: true } })).id as string, shipmentId: W1, deliveryNo: wd }];
      const moveBad = await dispatch([W1], { moveFromDelivering: true, confirmedMoves: confirmed, pastePicks: whole });
      assert.equal(moveBad.status, 409, moveBad.message);
      assert.match(moveBad.message, /已经不是整票在泰国仓了/);
      assert.equal(moveBad.data?.reason, "PASTE_PICK_CHANGED");
      assert.equal(await pm.adminLastmileOrder.count({ where: { companyId: CO, shipmentId: W1, deliveryNo: wd } }), 1, "改派：旧派送单那行没挪");
      assert.equal(await pm.adminLastmileOrder.count({ where: { companyId: CO, shipmentId: W1 } }), 1, "改派：也没新建");
      await parentGoods(0);
      const moveGood = await dispatch([W1], { moveFromDelivering: true, confirmedMoves: confirmed, pastePicks: whole });
      assert.equal(moveGood.status, 200, moveGood.message);
      assert.equal(await pm.adminLastmileOrder.count({ where: { companyId: CO, shipmentId: W1, deliveryNo: wd } }), 0, "改派：挪到新单了");
      // 往已经全部签收的派送单里追加：409、原因码 CONFLICT —— 不是改派，新页面不弹改派确认（Codex 审查第 5 轮第 17 条：写成 DELIVERING 原来照样全绿）
      const doneWd = moveGood.data.deliveryNo as string;
      await pm.adminLastmileOrder.updateMany({ where: { companyId: CO, deliveryNo: doneWd }, data: { status: "SIGNED" } });
      const free = await sid("ZZCN2L-1");
      const signedAppend = await call("POST /admin/lastmile/orders", STAFF, { shipmentIds: [free], deliveryNo: doneWd });
      assert.equal(signedAppend.status, 409, signedAppend.message);
      assert.match(signedAppend.message, /已经全部签收（或已经删空了），不能再往里加运单/);
      assert.equal(signedAppend.data?.reason, "CONFLICT");
      assert.equal(signedAppend.data?.blockedShipmentIds, undefined, "别的 CONFLICT 不带被挡的那几张（新页面照旧弹提示）");
      } finally { await pm.shipment.update({ where: { id: "zz_cnd2_s_ZZCN2W" }, data: { packageCount: 0 } }); await resetLastmile(); }
    });
    /* 补拦（5g、5h）共用：话的头尾、数派送单行、读状态、「被挡下来」的样子 */
    const TAIL = "。请先核对货是不是已经送到了：送到了的别再派，从这一车里去掉后再建。";
    const HEAD = (n: number) => `${n > 1 ? `这 ${n} 票` : "这票货"}的原单上已经开过派送单，货可能已经跟着那张派送单送出去了，这一车都没有建：`;
    const rows = (where: Row = {}) => pm.adminLastmileOrder.count({ where: { companyId: CO, ...where } });
    const logs = () => pm.statusLog.count({ where: { companyId: CO } });
    const statusOf = async (no: string) => (await pm.shipment.findFirst({ where: { trackingNo: no }, select: { currentStatus: true } })).currentStatus as string;
    /** ids：被挡的那几张（回话 data.blockedShipmentIds，按单号排）—— 新页面认它把那句话留在建单按钮下面（2026-12-31） */
    const blocked = (r: { status: number; data: any; message: string }, message: string, ids: string[]) => {
      assert.equal(r.status, 409, r.message);
      assert.equal(r.message, message);
      assert.equal(r.data?.reason, "CONFLICT", "前端只提示、重拉列表，不弹改派");
      assert.deepEqual(r.data?.blockedShipmentIds, ids, "被挡的那几张");
      assert.doesNotMatch(r.message, /派送中/, "老页面见到 409 + 这三个字会当成改派弹确认框");
    };
    await check("5g 原单 0 件、原单上已经开过派送单、子单自己一张派送单都没有的不许再派（2026-12-31 老板「1，补一道拦」；线上 9-17 定了不动的那 10 票）：新建（自己勾 / 粘原单号勾）、追加都 409 整车不建、一行不写、状态不动、话里没有「派送中」、回话带被挡的那几张；原单派送单已签收、还在派送都挡；真分柜原单 0 件也挡；原单还有货的不挡；已经在这张派送单里的照旧跳过；子单自己在别的车上派送、确认改派的不挡（12-31 老板「改」，见 5i）；原单没派送单的照常", async () => {
      try {
      const W1 = await sid("ZZCN2W-1");
      const S1 = await sid("ZZCN2S-1");
      const L1 = await sid("ZZCN2L-1");
      const whole = [{ shipmentId: W1, trackingNo: "ZZCN2W", how: "shown" }];
      const W_SIGNED = "这票货的原单上已经开过派送单，货可能已经跟着那张派送单送出去了，这一车都没有建：ZZCN2W（派送单 ZZWD000071 已签收，开在原单上）" + TAIL;
      // 线上那 10 票的样子：派送单开在 0 件的原单上、已签收，原单已签收；子单还在泰国仓、自己没有派送单
      await lm("ZZCN2W", "ZZWD000071", "SIGNED");
      await pm.shipment.update({ where: { id: await sid("ZZCN2W") }, data: { currentStatus: "delivered" } });
      blocked(await dispatch([W1]), W_SIGNED, [W1]);
      blocked(await dispatch([W1], { pastePicks: whole }), W_SIGNED, [W1]); // 粘原单号自动勾上的那条路（第二批新开的）
      // 原单件数为空也算 0 件（跟「已分柜、货都在子单上」那道同一口径）；这时显示号规则不算没分柜，话里写子单自己的号
      await pm.shipment.update({ where: { id: await sid("ZZCN2W") }, data: { packageCount: null } });
      blocked(await dispatch([W1]), "这票货的原单上已经开过派送单，货可能已经跟着那张派送单送出去了，这一车都没有建：ZZCN2W-1（原单 ZZCN2W：派送单 ZZWD000071 已签收）" + TAIL, [W1]);
      await pm.shipment.update({ where: { id: await sid("ZZCN2W") }, data: { packageCount: 0 } });
      // 原单还有货（L 原单 3 件）就算原单上有派送单也不挡；跟挡的那张一车：整车不建，话里只列挡的那张、回话也只带它
      await lm("ZZCN2L", "ZZWD000074", "SIGNED");
      blocked(await dispatch([L1, W1]), W_SIGNED, [W1]);
      assert.equal(await rows(), 2, "一行没写（只有原单上那两张）");
      assert.equal(await logs(), 0, "一条轨迹没写");
      assert.deepEqual([await statusOf("ZZCN2W-1"), await statusOf("ZZCN2L-1"), await statusOf("ZZCN2W")], ["inWarehouseTH", "inWarehouseTH", "delivered"], "状态都没动");
      const first = await dispatch([L1]);
      assert.equal(first.status, 200, `原单还有货的不挡：${first.message}`);
      const wd = first.data.deliveryNo as string;
      // 追加
      blocked(await call("POST /admin/lastmile/orders", STAFF, { shipmentIds: [W1], deliveryNo: wd }), W_SIGNED, [W1]);
      assert.equal(await rows({ deliveryNo: wd }), 1, "追加：一张没加");
      // 已经在这张派送单里的：照旧跳过，不挡（不写东西）
      await lm("ZZCN2W-1", wd);
      const again = await call("POST /admin/lastmile/orders", STAFF, { shipmentIds: [W1], deliveryNo: wd });
      assert.equal(again.status, 200, again.message);
      assert.deepEqual([again.data.count, again.data.skipped], [0, ["ZZCN2W-1"]]);
      await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO, deliveryNo: wd, shipmentId: W1 } });
      // 原单那张还在派送（没签收）也挡
      await pm.adminLastmileOrder.updateMany({ where: { companyId: CO, deliveryNo: "ZZWD000071" }, data: { status: "DELIVERING" } });
      const W_DELIVERING = "ZZCN2W（派送单 ZZWD000071 还在派送，开在原单上）";
      blocked(await dispatch([W1]), `这票货的原单上已经开过派送单，货可能已经跟着那张派送单送出去了，这一车都没有建：${W_DELIVERING}${TAIL}`, [W1]);
      // 真分柜、原单 0 件、原单上有派送单、子单自己没派过：也挡，话里写子单自己的号和原单号；两张一起挡写「这 2 票」、按单号排，回话也按单号排
      await lm("ZZCN2S", "ZZWD000073", "SIGNED");
      const S_SIGNED = "ZZCN2S-1（原单 ZZCN2S：派送单 ZZWD000073 已签收）";
      blocked(await dispatch([S1]), `这票货的原单上已经开过派送单，货可能已经跟着那张派送单送出去了，这一车都没有建：${S_SIGNED}${TAIL}`, [S1]);
      blocked(await dispatch([W1, S1]), `这 2 票的原单上已经开过派送单，货可能已经跟着那张派送单送出去了，这一车都没有建：${S_SIGNED}；${W_DELIVERING}${TAIL}`, [S1, W1]);
      assert.equal(await pm.statusLog.count({ where: { companyId: CO, shipmentId: { in: [W1, S1] } } }), 0, "挡下来的子单一条轨迹没写");
      assert.equal(await statusOf("ZZCN2W-1"), "inWarehouseTH");
      // 原单上的派送单没了：照常（粘原单号整票那条也照常）
      await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO, shipmentId: { in: [await sid("ZZCN2W"), await sid("ZZCN2S")] } } });
      const fine = await dispatch([W1, S1], { pastePicks: whole });
      assert.equal(fine.status, 200, fine.message);
      assert.equal(fine.data.count, 2);
      } finally { await pm.shipment.update({ where: { id: "zz_cnd2_s_ZZCN2W" }, data: { packageCount: 0 } }); await resetLastmile(); }
    });
    await check("5h 补拦的边角（两家审查第 13 轮建议）：子单直接加进原单所在的那一车也挡；追加时混着「已在这车」「该挡」「正常」三种照样整车不建；同一原单两张子单都列出来；原单上两张派送单按单号列、用「、」隔开；别家公司的子单记着本公司原单号照常建（子单自己派过的不挡，12-31 老板「改」，见 5i）", async () => {
      const W = await sid("ZZCN2W");
      const W1 = await sid("ZZCN2W-1");
      const S1 = await sid("ZZCN2S-1");
      const S2 = await sid("ZZCN2S-2");
      const L1 = await sid("ZZCN2L-1");
      const V1 = await sid("ZZCN2V-1");
      const W8 = await sid("ZZCN2W-8"); // 别家公司（CO2）的脏子单，原单号记着本公司的 ZZCN2W
      try {
        // ① 原单在哪一车，子单直接追加进那一车：照样挡（原单那张就是这一车）
        const first = await dispatch([L1]);
        assert.equal(first.status, 200, first.message);
        const wd = first.data.deliveryNo as string;
        await lm("ZZCN2W", wd);
        const W_HERE = `ZZCN2W（派送单 ${wd} 还在派送，开在原单上）`;
        blocked(await call("POST /admin/lastmile/orders", STAFF, { shipmentIds: [W1], deliveryNo: wd }), `${HEAD(1)}${W_HERE}${TAIL}`, [W1]);
        // ⑤ 追加时一车里混着三种：已经在这车的（L-1，照旧跳过）、该挡的（W-1）、正常的（V-1）→ 整车不建，话里只列挡的那张、回话也只带它
        blocked(await call("POST /admin/lastmile/orders", STAFF, { shipmentIds: [L1, W1, V1], deliveryNo: wd }), `${HEAD(1)}${W_HERE}${TAIL}`, [W1]);
        assert.equal(await rows({ deliveryNo: wd }), 2, "一张没加（只有 L-1 和原单那两行）");
        assert.equal(await statusOf("ZZCN2V-1"), "inWarehouseTH", "正常那张也没派");
        await resetLastmile();
        // 别家公司的子单记着本公司原单号（本公司原单上有派送单）：不算它的原单，照常建
        await lm("ZZCN2W", "ZZWD000081", "SIGNED");
        const other = await call("POST /admin/lastmile/orders", STAFF2, { shipmentIds: [W8], driverName: "司机", deliveryDate: "2026-12-30" });
        assert.equal(other.status, 200, `别家公司照常：${other.message}`);
        assert.equal(other.data.count, 1);
        await resetLastmile();
        // ④ 真分柜、子单自己都没派过，原单上开过一张：同一原单两张一起勾，两张都列出来
        await lm("ZZCN2S", "ZZWD000083", "SIGNED");
        const S_ONE = "原单 ZZCN2S：派送单 ZZWD000083 已签收";
        blocked(await dispatch([S1]), `${HEAD(1)}ZZCN2S-1（${S_ONE}）${TAIL}`, [S1]);
        blocked(await dispatch([S2, S1]), `${HEAD(2)}ZZCN2S-1（${S_ONE}）；ZZCN2S-2（${S_ONE}）${TAIL}`, [S1, S2]);
        // 原单上两张派送单（一张已签收、一张还在派送）：按单号列，用「、」隔开
        await lm("ZZCN2S", "ZZWD000080");
        blocked(await dispatch([S2]), `${HEAD(1)}ZZCN2S-2（原单 ZZCN2S：派送单 ZZWD000080 还在派送、ZZWD000083 已签收）${TAIL}`, [S2]);
        assert.equal(await rows(), 2, "一行没多（只有原单那两张）");
        assert.equal(await pm.statusLog.count({ where: { companyId: CO, shipmentId: { in: [W, W1, S1, S2, V1] } } }), 0, "挡下来的一条轨迹没写");
      } finally {
        await resetLastmile();
        await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO2 } });
        await pm.statusLog.deleteMany({ where: { companyId: CO2, shipmentId: W8 } });
        await pm.shipment.update({ where: { id: W8 }, data: { currentStatus: "inWarehouseTH" } });
      }
    });
    await check("5i 子单自己有派送单的不挡（2026-12-31 老板「改」：08-14 定的「签收完再派一趟要放行」；线上一票真分柜的两张子单原来也被挡了）：子单自己派过、已签收 → 照常再派一趟、写轨迹；一车里混着自己派过的和没派过的 → 只挡没派过的那张、回话只带它；子单自己那张删掉了 → 又算没派过、照样挡；子单还在别的车上派送 → 不确认弹改派（DELIVERING，不是这道拦）、确认改派照常挪过来；别的 409 回话里没有 blockedShipmentIds。原单状态跟着子单（两家审查第 15 轮 dsh 建议 2）：再派以后原单变派送中、被挡时原单不动；别家公司挂在这张子单上的派送单不算它自己派过（dsh 建议 3）", async () => {
      const S = await sid("ZZCN2S");
      const S1 = await sid("ZZCN2S-1");
      const S2 = await sid("ZZCN2S-2");
      const W1 = await sid("ZZCN2W-1");
      try {
        // ① 线上那一票真分柜的样子：原单 0 件、原单上多开过一张（已签收），两张子单自己也各派过、都已签收 → 再派一趟照常
        const yw = async () => {
          await lm("ZZCN2S", "ZZWD000090", "SIGNED");
          await pm.shipment.update({ where: { id: S }, data: { currentStatus: "delivered" } });
          for (const [no, wdNo] of [["ZZCN2S-1", "ZZWD000091"], ["ZZCN2S-2", "ZZWD000092"]]) {
            await lm(no, wdNo, "SIGNED");
            await pm.shipment.update({ where: { id: await sid(no) }, data: { currentStatus: "delivered" } });
          }
        };
        await yw();
        const again = await dispatch([S1, S2]);
        assert.equal(again.status, 200, `签收完再派一趟：${again.message}`);
        assert.equal(again.data.count, 2);
        const wd = again.data.deliveryNo as string;
        assert.equal(await rows({ deliveryNo: wd }), 2, "新派送单两行");
        assert.equal(await rows({ shipmentId: { in: [S1, S2] }, status: "SIGNED" }), 2, "自己原来那两张照旧在、照旧已签收");
        assert.deepEqual([await statusOf("ZZCN2S-1"), await statusOf("ZZCN2S-2")], ["outForDelivery", "outForDelivery"]);
        assert.equal(await pm.statusLog.count({ where: { companyId: CO, shipmentId: { in: [S1, S2] }, toStatus: "outForDelivery" } }), 2, "轨迹照常写");
        assert.equal(await statusOf("ZZCN2S"), "outForDelivery", "原单跟着子单（最慢的那张）变派送中");
        await resetLastmile();
        // ② 一车里混着自己派过的（S-1）和没派过的（S-2）：只挡 S-2，整车不建、一行不写
        await yw();
        await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO, shipmentId: S2 } });
        await pm.shipment.update({ where: { id: S2 }, data: { currentStatus: "inWarehouseTH" } });
        const S_ONE = "原单 ZZCN2S：派送单 ZZWD000090 已签收";
        blocked(await dispatch([S1, S2]), `${HEAD(1)}ZZCN2S-2（${S_ONE}）${TAIL}`, [S2]);
        assert.equal(await rows(), 2, "一行没多（原单那张 + S-1 自己那张）");
        assert.equal(await logs(), 0, "一条轨迹没写");
        assert.deepEqual([await statusOf("ZZCN2S-1"), await statusOf("ZZCN2S-2"), await statusOf("ZZCN2S")], ["delivered", "inWarehouseTH", "delivered"], "状态都没动（原单也没动）");
        // ③ 子单自己那张派送单删掉了：又算没派过，照样挡
        await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO, shipmentId: S1 } });
        blocked(await dispatch([S1]), `${HEAD(1)}ZZCN2S-1（${S_ONE}）${TAIL}`, [S1]);
        // 别家公司的派送单挂在这张子单上（脏数据，线上没有，防着）：不算它自己派过，照样挡
        await pm.adminLastmileOrder.create({ data: { id: "zz_cnd2_lm_co2_S1", companyId: CO2, deliveryNo: "ZZWD000099", shipmentId: S1, carrierName: "车队", externalTrackingNo: "x", status: "SIGNED" } });
        blocked(await dispatch([S1]), `${HEAD(1)}ZZCN2S-1（${S_ONE}）${TAIL}`, [S1]);
        await resetLastmile();
        // ④ 子单还在别的车上派送（原单 0 件、原单上那张已签收）：不确认 → 弹改派（DELIVERING），回话不带被挡的那几张；确认改派 → 照常挪过来
        await lm("ZZCN2W", "ZZWD000093", "SIGNED");
        await lm("ZZCN2W-1", "ZZWD000094");
        await pm.shipment.update({ where: { id: W1 }, data: { currentStatus: "outForDelivery" } });
        const ask = await dispatch([W1]);
        assert.equal(ask.status, 409, ask.message);
        assert.equal(ask.data?.reason, "DELIVERING", "走改派那条路，不是这道拦");
        assert.equal(ask.data?.blockedShipmentIds, undefined);
        assert.match(ask.message, /^下面运单还在别的派送单里派送中：\nZZCN2W（ZZWD000094）/);
        assert.deepEqual(ask.data?.delivering, [{ id: "zz_cnd2_lm_ZZCN2W-1_ZZWD000094", shipmentId: W1, deliveryNo: "ZZWD000094" }], "回话带现在查到的在途派送单（带派送单行 id，两家审查第 15、16 轮）");
        const moved = await dispatch([W1], { moveFromDelivering: true, confirmedMoves: ask.data.delivering });
        assert.equal(moved.status, 200, `确认改派照常：${moved.message}`);
        assert.equal(moved.data.moved, 1);
        assert.equal(await rows({ shipmentId: W1, deliveryNo: "ZZWD000094" }), 0, "旧车那行挪走了");
        assert.equal(await rows({ shipmentId: W1, deliveryNo: moved.data.deliveryNo }), 1, "挪到新车");
        assert.equal(await pm.statusLog.count({ where: { companyId: CO, shipmentId: W1, remark: { startsWith: "改派：从 ZZWD000094 转到" } } }), 1, "轨迹记一条改派");
      } finally {
        await resetLastmile();
        await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO2, shipmentId: S1 } });
      }
    });
    await check("5j 删派送单走真接口（两家审查第 15 轮 Codex 第 1 条 / dsh 第 1 条）：原单 0 件、货在子单上，子单再派一趟以后 —— ① 删原单上那张旧的已签收派送单：原单跟着子单还是派送中，不退回已到仓、不写「退回已到仓」轨迹，回话说清；子单不动 ② 删子单新开的那张：子单回已签收（自己原来那张还在），原单跟着回已签收 ③ 那 10 票那种（子单还在仓里、货跟着原单那张走了）：删原单那张还在派送的 → 照旧退回已到仓、写轨迹（不拿子单的状态去改原单） ④ 子单都签收了、原单自己那张还在派送：删了原单跟着子单变已签收、不写轨迹 ⑤ 取消了的子单不算：另一张在派送 → 原单照旧跟着子单。两家审查第 16 轮补：⑥ 退回的子单也不算 ⑦ 子单一张在外一张在仓 → 照旧退仓 ⑧ 子单全都取消 / 退回 → 照旧退仓 ⑨ 原单自己还有货 → 照旧退仓 ⑩ 原单件数为空 → 跟 0 件一样跟着子单 ⑪ 原单自己还有另一张在途派送单 → 照旧保持派送中、话里说在哪一张", async () => {
      const S = await sid("ZZCN2S");
      const S1 = await sid("ZZCN2S-1");
      const S2 = await sid("ZZCN2S-2");
      const W = await sid("ZZCN2W");
      const del = (id: string) => call("DELETE /admin/lastmile/orders", STAFF, {}, { id });
      const rowId = async (shipmentId: string, deliveryNo: string) => (await pm.adminLastmileOrder.findFirst({ where: { companyId: CO, shipmentId, deliveryNo }, select: { id: true } })).id as string;
      try {
        await lm("ZZCN2S", "ZZWD000110", "SIGNED");
        for (const [no, wdNo] of [["ZZCN2S-1", "ZZWD000111"], ["ZZCN2S-2", "ZZWD000112"]]) {
          await lm(no, wdNo, "SIGNED");
          await pm.shipment.update({ where: { id: await sid(no) }, data: { currentStatus: "delivered" } });
        }
        await pm.shipment.update({ where: { id: S }, data: { currentStatus: "delivered" } });
        const again = await dispatch([S1]);
        assert.equal(again.status, 200, again.message);
        const wd = again.data.deliveryNo as string;
        assert.deepEqual([await statusOf("ZZCN2S-1"), await statusOf("ZZCN2S-2"), await statusOf("ZZCN2S")], ["outForDelivery", "delivered", "outForDelivery"]);
        const logsBefore = await logs();
        // ① 删原单上那张旧的已签收派送单
        const one = await del(await rowId(S, "ZZWD000110"));
        assert.equal(one.status, 200, one.message);
        assert.equal(one.data.reverted, false);
        assert.equal(one.data.message, "已删除。这票货的货都在子单上，子单都已经派出去了或签收了，原单状态跟着子单（现在是「派送中」），没有退回「已到仓」。");
        assert.equal(await statusOf("ZZCN2S"), "outForDelivery", "原单跟着子单：还是派送中（原来被写成已到泰国仓）");
        assert.deepEqual([await statusOf("ZZCN2S-1"), await statusOf("ZZCN2S-2")], ["outForDelivery", "delivered"], "子单不动");
        assert.equal(await logs(), logsBefore, "一条轨迹没写（原来写「删除派送单（ZZWD000110），退回已到仓」）");
        assert.equal(await rows({ shipmentId: S }), 0, "那张是真删了");
        // ② 删子单新开的那张：子单自己原来那张签收单还在 → 回已签收；原单跟着回已签收
        const two = await del(await rowId(S1, wd));
        assert.equal(two.status, 200, two.message);
        assert.match(two.data.message, /在派送单 ZZWD000111 里已经签收/);
        assert.deepEqual([await statusOf("ZZCN2S-1"), await statusOf("ZZCN2S")], ["delivered", "delivered"]);
        await resetLastmile();
        // ③ 那 10 票那种：派送单开在 0 件的原单上、还在派送，原单派送中；子单还在泰国仓、自己没派过 → 删原单那张照旧退回已到仓、写轨迹
        await lm("ZZCN2W", "ZZWD000113");
        await pm.shipment.update({ where: { id: W }, data: { currentStatus: "outForDelivery" } });
        const three = await del(await rowId(W, "ZZWD000113"));
        assert.equal(three.status, 200, three.message);
        assert.equal(three.data.reverted, true);
        assert.equal(await statusOf("ZZCN2W"), "inWarehouseTH");
        assert.equal(await pm.statusLog.count({ where: { companyId: CO, shipmentId: W, remark: "删除派送单（ZZWD000113），退回已到仓" } }), 1, "轨迹照旧写");
        assert.equal(await statusOf("ZZCN2W-1"), "inWarehouseTH", "子单不动");
        await resetLastmile();
        // ④ 子单都签收了（各自的签收单在），原单自己那张还在派送：删了 → 原单跟着子单变已签收，不写轨迹
        for (const [no, wdNo] of [["ZZCN2S-1", "ZZWD000114"], ["ZZCN2S-2", "ZZWD000115"]]) {
          await lm(no, wdNo, "SIGNED");
          await pm.shipment.update({ where: { id: await sid(no) }, data: { currentStatus: "delivered" } });
        }
        await lm("ZZCN2S", "ZZWD000116");
        await pm.shipment.update({ where: { id: S }, data: { currentStatus: "outForDelivery" } });
        const four = await del(await rowId(S, "ZZWD000116"));
        assert.equal(four.status, 200, four.message);
        assert.equal(four.data.message, "已删除。这票货的货都在子单上，子单都已经派出去了或签收了，原单状态跟着子单（现在是「已签收」），没有退回「已到仓」。");
        assert.equal(await statusOf("ZZCN2S"), "delivered", "原单跟着子单变已签收");
        assert.equal(await logs(), 0, "不写轨迹");
        await resetLastmile();
        // ⑤ 取消了的子单不算（货不会再往前走了）：S-2 取消、S-1 再派一趟 → 删原单那张旧的已签收派送单，原单照旧跟着 S-1
        await lm("ZZCN2S", "ZZWD000117", "SIGNED");
        await lm("ZZCN2S-1", "ZZWD000118", "SIGNED");
        await pm.shipment.update({ where: { id: S1 }, data: { currentStatus: "delivered" } });
        await pm.shipment.update({ where: { id: S2 }, data: { currentStatus: "cancelled" } });
        await pm.shipment.update({ where: { id: S }, data: { currentStatus: "delivered" } });
        const five = await dispatch([S1]);
        assert.equal(five.status, 200, five.message);
        assert.equal(await statusOf("ZZCN2S"), "outForDelivery");
        const gone = await del(await rowId(S, "ZZWD000117"));
        assert.equal(gone.status, 200, gone.message);
        assert.equal(gone.data.reverted, false);
        assert.equal(await statusOf("ZZCN2S"), "outForDelivery", "取消的那张不算：原单照旧跟着在派送的 S-1");
        await resetLastmile();
        /** 原单自己开一张还在派送的派送单、原单派送中，子单的样子按 kids 摆（status、自己有没有派送单），删原单那张，回话 + 原单状态 + 退仓轨迹条数 */
        const parentRowDeleted = async (wdNo: string, kids: Array<[string, string, string | null]>) => {
          for (const [no, kidStatus, kidWd] of kids) {
            if (kidWd) await lm(no, kidWd, kidStatus === "delivered" ? "SIGNED" : "DELIVERING");
            await pm.shipment.update({ where: { id: await sid(no) }, data: { currentStatus: kidStatus } });
          }
          await lm("ZZCN2S", wdNo);
          await pm.shipment.update({ where: { id: S }, data: { currentStatus: "outForDelivery" } });
          const r = await del(await rowId(S, wdNo));
          assert.equal(r.status, 200, r.message);
          const back = await pm.statusLog.count({ where: { companyId: CO, shipmentId: S, remark: `删除派送单（${wdNo}），退回已到仓` } });
          const result = { reverted: r.data.reverted, message: r.data.message ?? null, parent: await statusOf("ZZCN2S"), back };
          await resetLastmile();
          return result;
        };
        const backToWarehouse = { reverted: true, message: null, parent: "inWarehouseTH", back: 1 };
        const followKids = (shown: string, parent: string) => ({ reverted: false, message: `已删除。这票货的货都在子单上，子单都已经派出去了或签收了，原单状态跟着子单（现在是「${shown}」），没有退回「已到仓」。`, parent, back: 0 });
        // ⑥ 退回的子单也不算（跟取消一样）：另一张在派送 → 跟着子单
        assert.deepEqual(await parentRowDeleted("ZZWD000130", [["ZZCN2S-1", "outForDelivery", "ZZWD000131"], ["ZZCN2S-2", "returned", null]]), followKids("派送中", "outForDelivery"), "⑥");
        // ⑦ 子单一张在外一张在仓：不全在外 → 照旧退仓（不拿子单的状态改原单）
        assert.deepEqual(await parentRowDeleted("ZZWD000132", [["ZZCN2S-1", "outForDelivery", "ZZWD000133"], ["ZZCN2S-2", "inWarehouseTH", null]]), backToWarehouse, "⑦");
        // ⑧ 子单全都取消 / 退回（没有还会往前走的）→ 照旧退仓（原来按子单算会把原单写成「退回」）
        assert.deepEqual(await parentRowDeleted("ZZWD000134", [["ZZCN2S-1", "cancelled", null], ["ZZCN2S-2", "returned", null]]), backToWarehouse, "⑧");
        // ⑨ 原单自己还有货（不是汇总出来的状态）→ 照旧退仓，子单不动
        await pm.shipment.update({ where: { id: S }, data: { packageCount: 2 } });
        assert.deepEqual(await parentRowDeleted("ZZWD000135", [["ZZCN2S-1", "outForDelivery", "ZZWD000136"], ["ZZCN2S-2", "delivered", "ZZWD000137"]]), backToWarehouse, "⑨");
        // ⑩ 原单件数为空：跟 0 件一样（件数为空也算 0，跟补拦同一口径）
        await pm.shipment.update({ where: { id: S }, data: { packageCount: null } });
        assert.deepEqual(await parentRowDeleted("ZZWD000138", [["ZZCN2S-1", "outForDelivery", "ZZWD000139"], ["ZZCN2S-2", "delivered", "ZZWD000140"]]), followKids("派送中", "outForDelivery"), "⑩");
        await pm.shipment.update({ where: { id: S }, data: { packageCount: 0 } });
        // ⑪ 原单自己还有另一张在途派送单：照旧保持派送中，话里说在哪一张（放在「跟着子单」前面，原来的口径）
        await lm("ZZCN2S", "ZZWD000141");
        const kept = await parentRowDeleted("ZZWD000142", [["ZZCN2S-1", "outForDelivery", "ZZWD000143"], ["ZZCN2S-2", "delivered", "ZZWD000144"]]);
        assert.deepEqual(kept, { reverted: false, message: "已删除。这票货还在派送单 ZZWD000141 里派送中，所以运单状态保持「派送中」。", parent: "outForDelivery", back: 0 }, "⑪");
      } finally {
        await resetLastmile();
        await pm.shipment.update({ where: { id: "zz_cnd2_s_ZZCN2S-2" }, data: { currentStatus: "inWarehouseTH" } });
        await pm.shipment.update({ where: { id: "zz_cnd2_s_ZZCN2S" }, data: { packageCount: 0 } });
      }
    });
    await check("5k 确认改派只挪确认过的那几行（两家审查第 15 轮 Codex 第 2 条；第 16 轮按派送单行 id 认）：① 回话带现在的在途派送单（带行 id） ② 员工点确定之前别人把另一张派上了别的车，带着确认的（只有一张）重发 → 409 重新确认、话里说派送信息又变了、按派送单号列全部、一行不写 ③ 同一票换了一辆车也不算确认过；③b 同一行被原地改了车号也不算 ④ 带着现在的全部重发 → 照常挪、两条改派轨迹 ⑤ 老页面只交「挪」不带确认的是哪几张：碰上要改派的整车不建、叫刷新、原因码 CONFLICT、话里没有「派送中」；没碰上的照常建 ⑥ 格式不对 400 ⑦ 一车里混着确认改派的和该挡的子单：确认了也整车不建、旧车那行没挪", async () => {
      const L1 = await sid("ZZCN2L-1");
      const V1 = await sid("ZZCN2V-1");
      const W1 = await sid("ZZCN2W-1");
      /** 确认的一行：lm() 建的派送单行 id 是 zz_cnd2_lm_<单号>_<派送单号> */
      const pair = (no: string, shipmentId: string, deliveryNo: string) => ({ id: `zz_cnd2_lm_${no}_${deliveryNo}`, shipmentId, deliveryNo });
      const out = async (no: string, wdNo: string) => {
        await lm(no, wdNo);
        await pm.shipment.update({ where: { id: await sid(no) }, data: { currentStatus: "outForDelivery" } });
      };
      try {
        await out("ZZCN2L-1", "ZZWD000121");
        // ① 第一次没确认：409 DELIVERING，回话带它
        const ask = await dispatch([L1, V1]);
        assert.equal(ask.status, 409, ask.message);
        assert.equal(ask.data?.reason, "DELIVERING");
        assert.deepEqual(ask.data?.delivering, [pair("ZZCN2L-1", L1, "ZZWD000121")]);
        // ② 点确定之前，别人把 V-1 派上了 ZZWD000122：带着确认的（只有 L-1 那张）重发 → 重新确认，一行不写
        await out("ZZCN2V-1", "ZZWD000122");
        const changed = await dispatch([L1, V1], { moveFromDelivering: true, confirmedMoves: ask.data.delivering });
        assert.equal(changed.status, 409, changed.message);
        assert.equal(changed.data?.reason, "DELIVERING", "页面照旧弹改派确认");
        // 按派送单号排（第 16 轮起：原来跟着库里查出来的顺序，每次可能不一样）
        assert.equal(changed.message, "确认改派以后，派送信息又变了（可能有人同时在派这几票），请重新确认。\n下面运单还在别的派送单里派送中：\nZZCN2L-1（ZZWD000121）\nZZCN2V-1（ZZWD000122）\n请确认改派后重试，未送达的货不要点签收。", "列现在的全部");
        assert.deepEqual(changed.data.delivering, [pair("ZZCN2L-1", L1, "ZZWD000121"), pair("ZZCN2V-1", V1, "ZZWD000122")], "回话也是全部");
        assert.equal(await rows(), 2, "一行没写（两张旧车都还在）");
        assert.equal(await logs(), 0, "一条轨迹没写");
        // ③ 同一票换了一辆车：确认的是 ZZWD000121，现在它在 ZZWD000123 → 也不算确认过
        await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO, shipmentId: L1 } });
        await lm("ZZCN2L-1", "ZZWD000123");
        const moved1 = await dispatch([L1], { moveFromDelivering: true, confirmedMoves: [pair("ZZCN2L-1", L1, "ZZWD000121")] });
        assert.equal(moved1.status, 409, moved1.message);
        assert.deepEqual(moved1.data?.delivering, [pair("ZZCN2L-1", L1, "ZZWD000123")]);
        assert.equal(await rows({ shipmentId: L1, deliveryNo: "ZZWD000123" }), 1, "没挪");
        // ③b 同一行被原地改了车号（拆派仓回传会这样并车，行 id 不变）：确认的是 ZZWD000123，现在这一行在 ZZWD000128 → 也不算确认过（第 16 轮 Codex 第 1 条）
        await pm.adminLastmileOrder.update({ where: { id: "zz_cnd2_lm_ZZCN2L-1_ZZWD000123" }, data: { deliveryNo: "ZZWD000128" } });
        const inPlace = await dispatch([L1], { moveFromDelivering: true, confirmedMoves: [pair("ZZCN2L-1", L1, "ZZWD000123")] });
        assert.equal(inPlace.status, 409, inPlace.message);
        assert.deepEqual(inPlace.data?.delivering, [{ id: "zz_cnd2_lm_ZZCN2L-1_ZZWD000123", shipmentId: L1, deliveryNo: "ZZWD000128" }]);
        assert.equal(await rows({ shipmentId: L1, deliveryNo: "ZZWD000128" }), 1, "没挪");
        await pm.adminLastmileOrder.update({ where: { id: "zz_cnd2_lm_ZZCN2L-1_ZZWD000123" }, data: { deliveryNo: "ZZWD000123" } });
        // ④ 带着现在的全部重发（多交一张已经不在派送的也不要紧）→ 照常挪
        const ok = await dispatch([L1, V1], { moveFromDelivering: true, confirmedMoves: [pair("ZZCN2L-1", L1, "ZZWD000123"), pair("ZZCN2V-1", V1, "ZZWD000122"), pair("ZZCN2L-1", L1, "ZZWD000121")] });
        assert.equal(ok.status, 200, ok.message);
        assert.deepEqual([ok.data.count, ok.data.moved], [2, 2]);
        assert.equal(await rows({ deliveryNo: { in: ["ZZWD000122", "ZZWD000123"] } }), 0, "旧车那两行挪走了");
        assert.equal(await rows({ deliveryNo: ok.data.deliveryNo }), 2);
        assert.equal(await pm.statusLog.count({ where: { companyId: CO, remark: { startsWith: "改派：从 ZZWD00012" } } }), 2, "两条改派轨迹");
        await resetLastmile();
        // ⑤ 老页面：只交「挪」、不带确认的是哪几张
        await out("ZZCN2L-1", "ZZWD000124");
        const old = await dispatch([L1, V1], { moveFromDelivering: true });
        assert.equal(old.status, 409, old.message);
        assert.equal(old.message, "这个页面是旧版的，要改派得先刷新页面（按 F5），刷新后重新勾选再建。这一车都没有建。");
        assert.equal(old.data?.reason, "CONFLICT", "老页面只提示，不弹改派");
        assert.doesNotMatch(old.message, /派送中/, "老页面见到 409 + 这三个字会当成改派弹确认框");
        assert.equal(old.data?.delivering, undefined);
        assert.equal(await rows(), 1, "一行没写");
        assert.equal(await statusOf("ZZCN2V-1"), "inWarehouseTH");
        const oldFine = await dispatch([V1], { moveFromDelivering: true });
        assert.equal(oldFine.status, 200, `没碰上要改派的照常建：${oldFine.message}`);
        await resetLastmile();
        // ⑥ 格式不对 400
        for (const bad of ["x", [pair("ZZCN2L-1", L1, "ZZWD000121"), { shipmentId: L1 }], [{ id: "x", shipmentId: L1, deliveryNo: 121 }], [{ shipmentId: L1, deliveryNo: "ZZWD000121" }], [null]]) {
          const r = await dispatch([L1], { moveFromDelivering: true, confirmedMoves: bad });
          assert.equal(r.status, 400, JSON.stringify(bad));
          assert.equal(r.message, "改派确认的格式不对");
        }
        // ⑦ 一车里混着「在别的车上派送、确认了」的（L-1）和该挡的子单（W-1：原单 0 件、原单上开过派送单、自己没派过）：确认了也整车不建
        await out("ZZCN2L-1", "ZZWD000125");
        await lm("ZZCN2W", "ZZWD000126", "SIGNED");
        const mixed = await dispatch([L1, W1], { moveFromDelivering: true, confirmedMoves: [pair("ZZCN2L-1", L1, "ZZWD000125")] });
        blocked(mixed, `${HEAD(1)}ZZCN2W（派送单 ZZWD000126 已签收，开在原单上）${TAIL}`, [W1]);
        assert.equal(await rows({ shipmentId: L1, deliveryNo: "ZZWD000125" }), 1, "旧车那行没挪");
        assert.equal(await logs(), 0, "一条轨迹没写");
      } finally {
        await resetLastmile();
      }
    });
    await check("5d 撤销签收：成功那句写显示号；运单状态不对的报错也写显示号", async () => {
      try {
      await lm("ZZCN2W-1", "ZZWD000005", "SIGNED");
      await pm.shipment.update({ where: { id: await sid("ZZCN2W-1") }, data: { currentStatus: "delivered" } });
      const row = await pm.adminLastmileOrder.findFirst({ where: { deliveryNo: "ZZWD000005" }, select: { id: true } });
      const ok1 = await must("POST /admin/lastmile/unsign", ADMIN, { id: row.id });
      assert.match(ok1.message, /^已撤销 ZZWD000005 里 ZZCN2W 的签收/);
      assert.equal(ok1.trackingNo, "ZZCN2W-1", "回包里的真号照旧");
      await pm.adminLastmileOrder.update({ where: { id: row.id }, data: { status: "SIGNED" } });
      await pm.shipment.update({ where: { id: await sid("ZZCN2W-1") }, data: { currentStatus: "inWarehouseTH" } });
      const bad = await call("POST /admin/lastmile/unsign", ADMIN, { id: row.id });
      assert.equal(bad.status, 409);
      assert.match(bad.message, /^运单 ZZCN2W 现在的状态是「inWarehouseTH」，不是已签收/);
      } finally { await resetLastmile(); }
    });

    await check("6 扣货那句话：被扣的票换成显示号（母单当原单查家底）；真分柜、脏子单照旧；别家公司的号查不到照旧", async () => {
      const held = [
        { trackingNo: "ZZCN2W-1", motherTrackingNo: "ZZCN2W", customerMark: CLIENT.userId },
        { trackingNo: "ZZCN2S-2", motherTrackingNo: "ZZCN2S", customerMark: CLIENT.userId },
        { trackingNo: "ZZCN2D-9", motherTrackingNo: "ZZCN2D", customerMark: CLIENT.userId },
        { trackingNo: "ZZCN2X-1", motherTrackingNo: "ZZCN2X", customerMark: OTHER.userId },
      ];
      const shown = await heldDisplayNos(prisma, CO, held);
      assert.deepEqual(Object.fromEntries(shown), { "ZZCN2W-1": "ZZCN2W", "ZZCN2S-2": "ZZCN2S-2", "ZZCN2D-9": "ZZCN2D-9", "ZZCN2X-1": "ZZCN2X-1" });
      assert.match(heldMessage(held.slice(0, 2), new Date(), "不能放货", shown), new RegExp(`${CLIENT.userId}（ZZCN2W、ZZCN2S-2）`));
    });

    await check("7 真装柜、真卸柜：整票装进去 → 柜子明细 / 尾端候选写原单号；卸下一部分 → 照旧写 -1", async () => {
      const CC = await box(CO, "ZZCND2CC01", "LOADING");
      await mk(CLIENT, "ZZCN2R", 5, { currentStatus: "inWarehouseCN", volumeM3: 0.5, weightKg: 50 });
      const loaded = await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: "ZZCN2R" }, { id: CC });
      assert.equal(loaded.trackingNo, "ZZCN2R-1", "系统里照旧拆出 -1");
      const billsOf = async () => Object.fromEntries(((await must("GET /staff/loading-manifests/detail", STAFF, {}, { id: CC })).bills as Row[]).map((b) => [b.trackingNo, b.displayTrackingNo]));
      assert.deepEqual(await billsOf(), { "ZZCN2R-1": "ZZCN2R" });
      const lastmileOf = async () => (((await must("GET /staff/shipments", STAFF, {}, { all: "1", pageSize: "500" })).items as Row[]).find((i) => i.trackingNo === "ZZCN2R-1") ?? {}).displayTrackingNo;
      assert.equal(await lastmileOf(), "ZZCN2R", "尾端候选也写原单号");
      const parents = (await must("GET /staff/shipments", STAFF, {}, { page: "1", pageSize: "500" })).items as Row[];
      assert.deepEqual(parents.find((i) => i.trackingNo === "ZZCN2R")!.childTrackingNos, ["ZZCN2R-1"]);
      const item = await pm.shipmentContainerItem.findFirst({ where: { containerId: CC }, select: { id: true, loadedPieceCount: true } });
      await must("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: item.id, pieceCount: 2, expectedPieces: item.loadedPieceCount }, { id: CC });
      assert.deepEqual(await billsOf(), { "ZZCN2R-1": "ZZCN2R-1" }, "原单又有货了：照旧写 -1");
      assert.equal(await lastmileOf(), "ZZCN2R-1", "尾端候选也跟着变回 -1");
    });

    await check("8a 报关资料老版本：只换「那条装柜记录现在还在这个柜里、还是同一张单」的票 —— 子单卸掉后同号重建在别的柜，老版本照旧写当时的真号（审查第 1 轮）", async () => {
      const CH = await box(CO, "ZZCND2CH01");
      const CK = await box(CO, "ZZCND2CK01");
      await mk(CLIENT, "ZZCN2H", 0); await kid(CLIENT, "ZZCN2H", 1, 5, CH);
      const view = await must("GET /staff/customs-sheets", STAFF, {}, { id: CH });
      assert.deepEqual(view.shownNos, { "ZZCN2H-1": "ZZCN2H" });
      await must("POST /staff/customs-sheets/save", STAFF, { form: initialForm(view.source), baseVersion: 0, sourceHash: view.sourceHash, note: "存一版", reviewed: true }, { id: CH });
      // 模拟卸柜（装柜记录和那张子单一起删掉），之后又整票装进 CK：系统重新拆出同号的 ZZCN2H-1
      await pm.shipmentContainerItem.deleteMany({ where: { containerId: CH } });
      await pm.shipment.delete({ where: { id: "zz_cnd2_s_ZZCN2H-1" } });
      await kid(CLIENT, "ZZCN2H", 1, 5, CK);
      const v1 = await must("GET /staff/customs-sheets", STAFF, {}, { id: CH, version: "1" });
      assert.deepEqual(v1.source.bills.map((b: Row) => b.shipmentNo), ["ZZCN2H-1"], "老版本里还是当时那张");
      assert.deepEqual(v1.shownNos, {}, "那条装柜记录已经没了：不拿后来同号那张的家底换号");
      assert.deepEqual((await must("GET /staff/customs-sheets", STAFF, {}, { id: CK })).shownNos, { "ZZCN2H-1": "ZZCN2H" }, "新柜那张照常换");
      assert.deepEqual(v1.parentNos, [], "按号查到的是后来那张子单：不当成原单");
    });
    await check("8a2 报关资料老版本：同一个柜卸了又装回去（系统重新拆出同号的子单、装柜记录换了一条）—— 老版本照旧写当时的真号；当前资料照常换（dsh 审查第 2 轮）", async () => {
      const CJ = await box(CO, "ZZCND2CJ01");
      await mk(CLIENT, "ZZCN2J", 0); await kid(CLIENT, "ZZCN2J", 1, 5, CJ);
      const view = await must("GET /staff/customs-sheets", STAFF, {}, { id: CJ });
      assert.deepEqual(view.shownNos, { "ZZCN2J-1": "ZZCN2J" });
      await must("POST /staff/customs-sheets/save", STAFF, { form: initialForm(view.source), baseVersion: 0, sourceHash: view.sourceHash, note: "存一版", reviewed: true }, { id: CJ });
      await pm.shipmentContainerItem.deleteMany({ where: { containerId: CJ } });
      await pm.shipment.delete({ where: { id: "zz_cnd2_s_ZZCN2J-1" } });
      await kid(CLIENT, "ZZCN2J", 1, 5, CJ);
      const v1 = await must("GET /staff/customs-sheets", STAFF, {}, { id: CJ, version: "1" });
      assert.deepEqual(v1.source.bills.map((b: Row) => b.shipmentNo), ["ZZCN2J-1"]);
      assert.deepEqual(v1.shownNos, {}, "那条装柜记录已经没了：同柜同号的新子单也不拿来换");
      assert.deepEqual(v1.parentNos, []);
      const now = await must("GET /staff/customs-sheets", STAFF, {}, { id: CJ });
      assert.equal(now.version, 0, "装柜记录换了一条：当前资料不是那一版");
      assert.deepEqual(now.shownNos, { "ZZCN2J-1": "ZZCN2J" }, "当前资料照常换");
    });
    await check("8e 报关资料老版本：原单自己直接进柜（老样子）、后来卸出柜 —— 老版本那票标题照旧写「物流单号」（按号查现在那张单还是原单；dsh 审查第 2 轮）；号照写真号", async () => {
      const CP = await box(CO, "ZZCND2CP01");
      await mk(CLIENT, "ZZCN2P", 2); await put("ZZCN2P", CP, 2);
      const view = await must("GET /staff/customs-sheets", STAFF, {}, { id: CP });
      assert.deepEqual(view.parentNos, ["ZZCN2P"]);
      await must("POST /staff/customs-sheets/save", STAFF, { form: initialForm(view.source), baseVersion: 0, sourceHash: view.sourceHash, note: "存一版", reviewed: true }, { id: CP });
      await pm.shipmentContainerItem.deleteMany({ where: { containerId: CP } });
      const v1 = await must("GET /staff/customs-sheets", STAFF, {}, { id: CP, version: "1" });
      assert.deepEqual(v1.parentNos, ["ZZCN2P"]);
      assert.deepEqual(v1.shownNos, {});
    });
    await check("8f 报关资料保存：表单不对（运单号那格空着）→ 400，报错开头写页面上那票标题的号（没分柜写原单号、真分柜照旧写子单号）；一版都没存", async () => {
      const CQ = await box(CO, "ZZCND2CQ01");
      await mk(CLIENT, "ZZCN2Q", 0); await kid(CLIENT, "ZZCN2Q", 1, 5, CQ);
      await mk(CLIENT, "ZZCN2U", 0); await kid(CLIENT, "ZZCN2U", 1, 2, CQ); await kid(CLIENT, "ZZCN2U", 2, 3, CB);
      const view = await must("GET /staff/customs-sheets", STAFF, {}, { id: CQ });
      for (const [no, shown] of [["ZZCN2Q-1", "ZZCN2Q"], ["ZZCN2U-1", "ZZCN2U-1"]]) {
        const form = initialForm(view.source);
        form.bills[(view.source.bills as Row[]).findIndex((b) => b.shipmentNo === no)].reference = "";
        const r = await call("POST /staff/customs-sheets/save", STAFF, { form, baseVersion: 0, sourceHash: view.sourceHash, note: "存一版", reviewed: true }, { id: CQ });
        assert.equal(r.status, 400, r.message);
        assert.equal(r.message, `${shown}：请填写运单号`);
      }
      assert.equal(await pm.customsSheetRevision.count({ where: { companyId: CO, sheetKind: "container", sheetId: CQ } }), 0);
    });

    await check("8b 改柜子运输方式（柜里有对不上的货）、超管改订单运输方式（货已装柜）：报错写显示号，句子照旧（泰语认得）", async () => {
      const CM = await box(CO, "ZZCND2CM01", "LOADING");
      await mk(CLIENT, "ZZCN2M", 0); await kid(CLIENT, "ZZCN2M", 1, 3, CM, "loaded");
      const r = await call("POST /staff/loading-manifests/transport-mode", STAFF, { id: CM, transportMode: "land" });
      assert.notEqual(r.status, 200);
      assert.equal(r.message, "ZZCN2M：海运运单不能装入陆运柜，请核对柜内运单");
      assert.equal((await pm.container.findUnique({ where: { id: CM } })).transportMode, "sea", "没改");
      // 客户乙那票没分柜的（W 的订单上还挂着脏子单 D-9，挑哪张装柜的不一定，换一票干净的）
      const r2 = await call("POST /admin/orders/update", ADMIN, { orderId: "zz_cnd2_o_ZZCN2B", transportMode: "land", cargoPerRow: true });
      assert.notEqual(r2.status, 200);
      assert.equal(r2.message, "ZZCN2B 已装柜，不能单独修改运单运输方式。请核对装柜记录，本次修改未保存。");
      const r3 = await call("POST /admin/orders/update", ADMIN, { orderId: "zz_cnd2_o_ZZCN2S", transportMode: "land", cargoPerRow: true });
      assert.match(r3.message, /^ZZCN2S-[12] 已装柜，不能单独修改运单运输方式/, "真分柜照旧写子单号");
    });

    await check("8d 单号本身带空格（线上有「SEA -JL2026xxxx-xx」这种这种）：家底那一句（原单号整批一个数组参数）照样认得；尾端候选写原单号、核过的原单号对", async () => {
      const CS = await box(CO, "ZZCND2CS01");
      await mk(CLIENT, "ZZCN2 SP-81", 0); await kid(CLIENT, "ZZCN2 SP-81", 1, 3, CS);
      const items = (await must("GET /staff/shipments", STAFF, {}, { all: "1", pageSize: "500", status: "inWarehouseTH" })).items as Row[];
      const row = items.find((i) => i.trackingNo === "ZZCN2 SP-81-1")!;
      assert.equal(row.displayTrackingNo, "ZZCN2 SP-81");
      assert.equal(row.familyParentTrackingNo, "ZZCN2 SP-81");
      const detail = await must("GET /staff/loading-manifests/detail", STAFF, {}, { id: CS });
      assert.deepEqual((detail.bills as Row[]).map((b) => b.displayTrackingNo), ["ZZCN2 SP-81"]);
    });

    await check("8c 撤销柜子推进的预览：「不跟着退」那几票带显示号（没分柜写原单号、真分柜照旧）", async () => {
      await pm.containerPushBatch.create({ data: { id: "zz_cnd2_pb1", companyId: CO, containerId: CA, seq: 1, fromContainerStatus: "IN_TRANSIT", toContainerStatus: "ARRIVED",
        changedAt: new Date(), operatorId: STAFF.userId } });
      for (const no of ["ZZCN2W-1", "ZZCN2S-1"]) {
        await pm.containerPushEntry.create({ data: { id: `zz_cnd2_pe_${no}`, companyId: CO, batchId: "zz_cnd2_pb1", shipmentId: await sid(no), fromStatus: "departed", toStatus: "arrivedPort", kind: "shipment" } });
      }
      try {
        const preview = await must("GET /admin/containers/status/undo-preview", STAFF, {}, { id: CA });
        const keep = Object.fromEntries((preview.keep as Row[]).map((k) => [k.trackingNo, k.displayTrackingNo]));
        assert.deepEqual(keep, { "ZZCN2W-1": "ZZCN2W", "ZZCN2S-1": "ZZCN2S-1" });
      } finally {
        await pm.containerPushEntry.deleteMany({ where: { batchId: "zz_cnd2_pb1" } });
        await pm.containerPushBatch.deleteMany({ where: { id: "zz_cnd2_pb1" } });
      }
    });
    await check("8g 推柜子：柜里有不能跟着推的货（已经比这一步靠后）→ 预检查那句报错写显示号（没分柜写原单号、真分柜照旧）；柜子没推（Codex 审查第 2 轮：那一句查询得带原单号）", async () => {
      const CG = await box(CO, "ZZCND2CG01", "ARRIVED");
      await mk(CLIENT, "ZZCN2G", 0); await kid(CLIENT, "ZZCN2G", 1, 5, CG);
      await mk(CLIENT, "ZZCN2T", 0); await kid(CLIENT, "ZZCN2T", 1, 2, CG); await kid(CLIENT, "ZZCN2T", 2, 3, CB);
      const r = await call("POST /admin/containers/status", STAFF, { id: CG, toStatus: "CUSTOMS" });
      assert.equal(r.status, 400, r.message);
      assert.match(r.message, /^以下运单不允许从当前状态流转到 customsTH：/);
      assert.match(r.message, /ZZCN2G\(inWarehouseTH\)/);
      assert.match(r.message, /ZZCN2T-1\(inWarehouseTH\)/);
      assert.doesNotMatch(r.message, /ZZCN2G-1/);
      assert.equal((await pm.container.findUnique({ where: { id: CG } })).currentStatus, "ARRIVED", "没推");
    });
    await check("8h 只读快照（read-snapshot.ts，装柜记录 / 派送单和家底同一个时刻读）：里面真是只读、可重复读，写一个字就报错（Codex 审查第 2、3 轮）", async () => {
      const { readSnapshot } = await import("../apps/api/src/modules/shipments/read-snapshot");
      const got = await readSnapshot(async (tx: any) => ({
        ro: (await tx.$queryRawUnsafe("SHOW transaction_read_only"))[0].transaction_read_only,
        iso: (await tx.$queryRawUnsafe("SHOW transaction_isolation"))[0].transaction_isolation,
      }));
      assert.deepEqual(got, { ro: "on", iso: "repeatable read" });
      await assert.rejects(readSnapshot((tx: any) => tx.shipment.updateMany({ where: { id: "zz_cnd2_none" }, data: { currentStatus: "inWarehouseTH" } })), /read-only/);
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
