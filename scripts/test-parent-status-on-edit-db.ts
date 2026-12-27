/**
 * 改了原单「还剩几箱」以后，原单状态跟着重算（2026-12-27，计划书 #1；老板「改吧，不推送」）连库自测：真数据库、真接口处理函数。
 *
 * 只连测试库：DATABASE_URL 不带 neon.tech 的不跑（一次性空库设 AGENT_PORTAL_TEST_ALLOW_DB=1）；没有 DATABASE_URL 打印「跳过」。
 * 测试数据全在假公司 zz_pse_co 下，开跑前、跑完后都清干净。
 *
 * 盯住（规矩见 apps/api/src/modules/shipments/parent-status.ts 的 resyncParentStatusAfterPieceEdit）：
 *  1 编辑运单（/admin/orders/update）：改完原单 0 箱 → 跟最慢的子单走；原单从 0 箱变成有货 → 退回已入库；都不写轨迹（不推送）
 *  2 没子单、原单本来就有货、异常 / 取消、原单自己上过派送单 → 一律不动
 *  3 真分柜：原单变 0 箱 → 跟最慢的那张子单
 *  4 管理员旧编辑框（/staff/orders/patch-shipment-bundle）：同样两种；打开子单改箱数，原单不动
 *  5 预报单收货（/staff/prealerts/receive）：先装柜后收货，实收 = 已装 → 跟子单；实收比已装多 → 已入库
 *  6 合成一页的那张：客户轨迹接口给的状态是对的（12-27 演练撞见的那一幕）
 *  7 两个人同时：一边改箱数、一边推柜子 / 卸柜 —— 不报错、不死锁，最后原单状态 = 最慢的子单
 */
import assert from "node:assert/strict";

type Row = Record<string, any>;
type Auth = { userId: string; companyId: string; role: string; name: string; agentId: string | null };
const CO = "zz_pse_co";
const STAFF: Auth = { userId: "zz_pse_staff", companyId: CO, role: "staff", name: "员工小周", agentId: null };
const ADMIN: Auth = { userId: "zz_pse_admin", companyId: CO, role: "admin", name: "管理员", agentId: null };
const CLIENT: Auth = { userId: "ZZPSE01", companyId: CO, role: "client", name: "客户甲", agentId: null };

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
  const { pickSlowestStatus } = await import("../apps/api/src/modules/shipments/parent-status");
  const pm: any = prisma;

  const routes = new Map<string, Function>();
  const app: any = {};
  for (const m of ["get", "post", "put", "patch", "delete"]) app[m] = (p: string, h: Function) => routes.set(`${m.toUpperCase()} ${p}`, h);
  (await import("../apps/api/src/modules/admin/routes")).registerAdminRoutes(app);
  (await import("../apps/api/src/modules/orders/routes")).registerOrderRoutes(app);
  (await import("../apps/api/src/modules/loading-manifests/routes")).registerLoadingManifestRoutes(app);
  (await import("../apps/api/src/modules/containers/routes")).registerContainerRoutes(app);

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
    const ids = (await pm.container.findMany({ where: { companyId: CO }, select: { id: true } })).map((c: Row) => c.id);
    await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO } });
    await pm.shipmentContainerItem.deleteMany({ where: { containerId: { in: ids } } });
    for (const model of ["containerPushEntry", "containerPushBatch", "dataSanityConfirmation"]) {
      if (pm[model]?.deleteMany) await pm[model].deleteMany({ where: { companyId: CO } }).catch(() => undefined);
    }
    await pm.container.deleteMany({ where: { companyId: CO } });
    await pm.statusLog.deleteMany({ where: { companyId: CO } });
    await pm.auditLog.deleteMany({ where: { companyId: CO } });
    await pm.orderProduct.deleteMany({ where: { companyId: CO } });
    await pm.shipment.deleteMany({ where: { companyId: CO } });
    await pm.order.deleteMany({ where: { companyId: CO } });
    await pm.user.deleteMany({ where: { companyId: CO } });
  }

  try {
    await clean();
    for (const u of [STAFF, ADMIN, CLIENT]) {
      await pm.user.create({ data: { id: u.userId, companyId: CO, role: u.role, name: u.name, passwordHash: "x", phone: `0${u.userId}`, status: "active" } });
    }
    // 一票货 = 一张订单 + 一张原单（已入库）
    const mk = async (no: string, pieces: number, over: Row = {}, orderOver: Row = {}) => {
      await pm.order.create({ data: {
        id: `zz_pse_o_${no}`, companyId: CO, clientId: CLIENT.userId, warehouseId: "wh_yiwu_01", itemName: "测试货", productQuantity: 0,
        packageCount: pieces, packageUnit: "箱", transportMode: "sea", approvalStatus: "approved", volumeM3: 0.1 * pieces, weightKg: 10 * pieces,
        receiverNameTh: "收件人", receiverPhoneTh: "0811111111", receiverAddressTh: "曼谷", ...orderOver,
      } });
      await pm.shipment.create({ data: { id: `zz_pse_s_${no}`, companyId: CO, orderId: `zz_pse_o_${no}`, trackingNo: no,
        currentStatus: "inWarehouseCN", warehouseId: "wh_yiwu_01", packageCount: pieces, packageUnit: "箱", volumeM3: 0.1 * pieces, weightKg: 10 * pieces, transportMode: "sea", ...over } });
    };
    let boxN = 0;
    const box = async () => (await pm.container.create({ data: { companyId: CO, containerNo: `ZZPSEBOX${++boxN}`, containerType: "40HQ", currentStatus: "LOADING", transportMode: "sea" } })).id as string;
    const load = (boxId: string, no: string, pieces?: number) =>
      must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: no, ...(pieces ? { pieceCount: pieces } : {}) }, { id: boxId });
    const unload = async (boxId: string, no: string, pieces?: number) => {
      const item = await pm.shipmentContainerItem.findFirst({ where: { containerId: boxId, shipment: { trackingNo: no } }, select: { id: true, loadedPieceCount: true } });
      return must("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: item.id, expectedPieces: item.loadedPieceCount, ...(pieces ? { pieceCount: pieces } : {}) }, { id: boxId });
    };
    const edit = (no: string, total: number, auth: Auth = STAFF) => call("POST /admin/orders/update", auth, { orderId: `zz_pse_o_${no}`, packageCount: total });
    const ship = async (no: string) => pm.shipment.findFirst({ where: { trackingNo: no, companyId: CO }, select: { id: true, currentStatus: true, packageCount: true } });
    const logCount = async (no: string) => pm.statusLog.count({ where: { shipment: { trackingNo: no }, companyId: CO } });
    const kidsStatus = async (no: string) => (await pm.shipment.findMany({ where: { parentTrackingNo: no, companyId: CO }, select: { currentStatus: true } })).map((k: Row) => k.currentStatus);

    await check("1 编辑运单：整票装柜 → 卸下 1 箱（原单退回已入库）→ 把整票改成已装的 3 箱 → 原单 0 箱、状态跟子单走「已装柜」；不写轨迹", async () => {
      const B = await box();
      await mk("ZZPSEA", 4);
      await load(B, "ZZPSEA");
      assert.equal((await ship("ZZPSEA")).currentStatus, "loaded", "整票装柜后原单跟着子单（原来就这样）");
      await unload(B, "ZZPSEA-1", 1);
      const mid = await ship("ZZPSEA");
      assert.deepEqual([mid.packageCount, mid.currentStatus], [1, "inWarehouseCN"], "卸下 1 箱：原单 1 箱、退回已入库（原来就这样）");
      const logsBefore = await logCount("ZZPSEA");
      assert.equal((await edit("ZZPSEA", 3)).status, 200);
      const after = await ship("ZZPSEA");
      assert.deepEqual([after.packageCount, after.currentStatus], [0, "loaded"], "改完原单 0 箱：跟子单走");
      assert.equal(await logCount("ZZPSEA"), logsBefore, "不写轨迹（不推送）");
    });

    await check("1b 编辑运单：整票装柜后发现其实是 5 箱 → 原单多出 1 箱 → 退回「已入库」；不写轨迹", async () => {
      const B = await box();
      await mk("ZZPSEB", 4);
      await load(B, "ZZPSEB");
      const logsBefore = await logCount("ZZPSEB");
      assert.equal((await edit("ZZPSEB", 5)).status, 200);
      const after = await ship("ZZPSEB");
      assert.deepEqual([after.packageCount, after.currentStatus], [1, "inWarehouseCN"]);
      assert.equal(await logCount("ZZPSEB"), logsBefore, "不写轨迹（不推送）");
      // 再改回 4 → 原单 0 箱 → 又跟子单走
      assert.equal((await edit("ZZPSEB", 4)).status, 200);
      assert.equal((await ship("ZZPSEB")).currentStatus, "loaded");
    });

    await check("2 不动的几种：没子单；原单本来就有货（改了还是有货）；箱数没变（只改别的）", async () => {
      await mk("ZZPSEC", 3);
      await pm.shipment.update({ where: { id: "zz_pse_s_ZZPSEC" }, data: { currentStatus: "departed" } }); // 没子单的单状态是它自己的
      assert.equal((await edit("ZZPSEC", 5)).status, 200);
      assert.equal((await ship("ZZPSEC")).currentStatus, "departed", "没子单：不动");
      const B = await box();
      await mk("ZZPSED", 5);
      await load(B, "ZZPSED", 2); // 原单还剩 3 箱、已入库
      await pm.shipment.update({ where: { id: "zz_pse_s_ZZPSED" }, data: { currentStatus: "departed" } }); // 假装原单自己那批货另有状态（parent-status 那段说的 3 张老单）
      assert.equal((await edit("ZZPSED", 6)).status, 200);
      const d = await ship("ZZPSED");
      assert.deepEqual([d.packageCount, d.currentStatus], [4, "departed"], "原单本来就有货：改了还是有货，状态不动");
      const r = await call("POST /admin/orders/update", STAFF, { orderId: "zz_pse_o_ZZPSED", remark: "只改备注" });
      assert.equal(r.status, 200, r.message);
      assert.equal((await ship("ZZPSED")).currentStatus, "departed", "只改备注：不动");
    });

    await check("2b 异常、取消的原单：多出货也不退回已入库（不把问题藏起来、不把作废的单救活）", async () => {
      for (const [no, st] of [["ZZPSEE", "exception"], ["ZZPSEF", "cancelled"]] as const) {
        const B = await box();
        await mk(no, 3);
        await load(B, no);
        await pm.shipment.update({ where: { id: `zz_pse_s_${no}` }, data: { currentStatus: st } });
        const r = await edit(no, 4);
        assert.equal(r.status, 200, `${st} 的单改箱数应该能存（${r.message}）—— 存不了这一项就等于没测`);
        assert.equal((await ship(no)).currentStatus, st, `${st}：不动`);
      }
    });

    await check("2c 原单自己上过派送单（9-17 那 10 票的样子）：改箱数，状态不动", async () => {
      const B = await box();
      await mk("ZZPSEG", 3);
      await load(B, "ZZPSEG");
      await pm.shipment.update({ where: { id: "zz_pse_s_ZZPSEG" }, data: { currentStatus: "delivered" } });
      await pm.adminLastmileOrder.create({ data: { id: "zz_pse_lm_G", companyId: CO, deliveryNo: "ZZPSEWD1", shipmentId: "zz_pse_s_ZZPSEG", carrierName: "车队", externalTrackingNo: "ZZPSEG", status: "SIGNED" } });
      const r = await edit("ZZPSEG", 4);
      assert.equal(r.status, 200, `原单上过派送单的单改箱数应该能存（${r.message}）—— 存不了这一项就等于没测`);
      assert.equal((await ship("ZZPSEG")).currentStatus, "delivered", "原单上过派送单：不动");
    });

    await check("3 真分柜：两张子单一张已发运、一张已装柜 → 改到原单 0 箱 → 跟最慢的那张（已装柜）", async () => {
      const BA = await box(); const BB = await box();
      await mk("ZZPSEH", 6);
      await load(BA, "ZZPSEH", 2); await load(BB, "ZZPSEH", 2); // 原单剩 2 箱
      for (const to of ["SEALED", "IN_TRANSIT"]) await must("POST /admin/containers/status", STAFF, { id: BA, toStatus: to });
      assert.deepEqual((await kidsStatus("ZZPSEH")).sort(), ["departed", "loaded"]);
      assert.equal((await edit("ZZPSEH", 4)).status, 200);
      const h = await ship("ZZPSEH");
      assert.deepEqual([h.packageCount, h.currentStatus], [0, "loaded"]);
    });

    await check("4 管理员旧编辑框：剩余箱数 1 → 0 跟子单走、0 → 1 退回已入库；都不写轨迹；打开子单改箱数，原单不动", async () => {
      const B = await box();
      await mk("ZZPSEI", 4);
      await load(B, "ZZPSEI", 3); // 原单剩 1 箱、已入库
      const base = { itemName: "测试货", orderCreatedDate: "2026-12-27", productQuantity: 0 };
      const logs0 = await logCount("ZZPSEI");
      await must("POST /staff/orders/patch-shipment-bundle", ADMIN, { ...base, shipmentId: "zz_pse_s_ZZPSEI", trackingNo: "ZZPSEI", packageCount: 0, basePackageCount: 1 });
      assert.deepEqual(Object.values(await ship("ZZPSEI")).slice(1), ["loaded", 0], "剩 0：跟子单");
      await must("POST /staff/orders/patch-shipment-bundle", ADMIN, { ...base, shipmentId: "zz_pse_s_ZZPSEI", trackingNo: "ZZPSEI", packageCount: 1, basePackageCount: 0 });
      assert.deepEqual(Object.values(await ship("ZZPSEI")).slice(1), ["inWarehouseCN", 1], "0 → 1：退回已入库");
      assert.equal(await logCount("ZZPSEI"), logs0, "不写轨迹（不推送）");
      // 打开子单改它的箱数：原单不动
      await must("POST /staff/orders/patch-shipment-bundle", ADMIN, { ...base, shipmentId: "zz_pse_s_ZZPSEI", trackingNo: "ZZPSEI", packageCount: 0, basePackageCount: 1 });
      const kid = await pm.shipment.findFirst({ where: { parentTrackingNo: "ZZPSEI" }, select: { id: true, trackingNo: true, packageCount: true } });
      await pm.shipment.update({ where: { id: "zz_pse_s_ZZPSEI" }, data: { currentStatus: "loaded" } });
      await must("POST /staff/orders/patch-shipment-bundle", ADMIN, { ...base, shipmentId: kid.id, trackingNo: kid.trackingNo, packageCount: kid.packageCount, basePackageCount: kid.packageCount });
      assert.equal((await ship("ZZPSEI")).currentStatus, "loaded", "改子单：原单不动");
    });

    await check("5 预报单收货：先装柜后收货 —— 实收 = 已装 → 原单 0 箱跟子单；实收比已装多 → 已入库", async () => {
      for (const [no, recv, want] of [["ZZPSEJ", 3, ["loaded", 0]], ["ZZPSEK", 4, ["inWarehouseCN", 1]]] as const) {
        const B = await box();
        await mk(no, 3, { currentStatus: "created" }, { approvalStatus: "shipped" });
        await load(B, no); // 客户报的 3 箱先整票装了（created 也能装）
        assert.equal((await ship(no)).currentStatus, "loaded");
        await must("POST /staff/prealerts/receive", STAFF, { orderId: `zz_pse_o_${no}`, packageCount: recv });
        const s = await ship(no);
        assert.deepEqual([s.currentStatus, s.packageCount], want, `${no} 实收 ${recv}`);
      }
    });

    await check("6 合成一页的那张（12-27 演练那一幕）：卸 1 箱再把整票改成已装的 → 客户打开轨迹，状态是「已装柜」不是「已入库」", async () => {
      routes.size; // 轨迹接口在 containers/routes.ts，上面已注册
      const t = await must("GET /client/shipments/track", CLIENT, {}, { trackingNo: "ZZPSEA" });
      assert.equal(t.currentStatus ?? t.status, "loaded", JSON.stringify({ status: t.currentStatus ?? t.status }));
      assert.equal((t.children ?? []).length, 1);
      assert.equal(t.children[0].displayTrackingNo, "ZZPSEA", "合成一页");
    });

    await check("7 两个人同时：一边改箱数（原单在 0 和 1 箱之间来回）、一边推柜子、一边卸柜再装 —— 不报错、不死锁，最后原单 = 最慢的子单", async () => {
      const BA = await box(); const BB = await box();
      await mk("ZZPSEL", 6);
      await load(BA, "ZZPSEL", 3); await load(BB, "ZZPSEL", 3); // 原单 0 箱，两张子单
      const errors: string[] = [];
      const guard = async (label: string, f: () => Promise<{ status: number; message: string }>) => {
        try { const r = await f(); if (r.status >= 500) errors.push(`${label} ${r.status} ${r.message}`); }
        catch (e) { errors.push(`${label} 抛错 ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`); }
      };
      const flows = ["SEALED", "IN_TRANSIT", "ARRIVED", "CUSTOMS_CLEARED"];
      for (let round = 0; round < 6; round++) {
        await Promise.all([
          guard("改箱数", () => edit("ZZPSEL", round % 2 === 0 ? 7 : 6)),
          guard("推柜子", () => call("POST /admin/containers/status", STAFF, { id: BA, toStatus: flows[Math.min(round, flows.length - 1)] })),
          guard("改箱数（管理员）", () => edit("ZZPSEL", round % 2 === 0 ? 6 : 7, ADMIN)),
          guard("卸 1 箱再装回", async () => {
            const item = await pm.shipmentContainerItem.findFirst({ where: { containerId: BB, shipment: { parentTrackingNo: "ZZPSEL" } }, select: { id: true, loadedPieceCount: true } });
            if (!item || item.loadedPieceCount < 2) return { status: 200, message: "" };
            const r1 = await call("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: item.id, expectedPieces: item.loadedPieceCount, pieceCount: 1 }, { id: BB });
            if (r1.status >= 500 || r1.status !== 200) return r1;
            return call("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: "ZZPSEL" }, { id: BB });
          }),
        ]);
      }
      assert.deepEqual(errors, [], "不该有 500 / 抛错（死锁会在这里冒出来）");
      // 停下来以后：把整票箱数定在「已装走的合计」（原单 0 箱）→ 原单 = 最慢的子单
      const loadedSum = (await pm.shipment.findMany({ where: { parentTrackingNo: "ZZPSEL", companyId: CO }, select: { packageCount: true } })).reduce((a: number, k: Row) => a + (k.packageCount ?? 0), 0);
      assert.equal((await edit("ZZPSEL", loadedSum)).status, 200);
      const ks = await kidsStatus("ZZPSEL");
      const l = await ship("ZZPSEL");
      assert.equal(l.packageCount, 0);
      assert.equal(l.currentStatus, pickSlowestStatus(ks, "sea"), `子单 ${JSON.stringify(ks)}`);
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
