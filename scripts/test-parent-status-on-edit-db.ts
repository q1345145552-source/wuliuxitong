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
 *  7 两个人同时（另一个连接先锁住原单、几件事排在后面一起放开）：不报错、不死锁；每轮停下来原单状态都对
 *  2d～2h（审查第 1 轮补）：异常 / 取消不跟子单、暂缓装柜不退、原单没记海陆运看订单、一张订单两张原单不重算、没改箱数的编辑不碰状态
 *  2i～2j（审查第 2 轮补）：老陆运单变 0 箱按陆运流程跟子单、家里有挂错订单的脏子单不动；7 放开之前要看到真在等锁
 *  2k～2l（审查第 3 轮补）：陆运「预约派送」比快慢排在泰国仓和派送中之间；7 认准是被拿锁那个连接卡住的、失败也放开锁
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
  // 连接池开到 12（只影响这个测试进程）：并发那项三件事 + 拿锁的那个连接要同时各占一个，池子太小就会卡在等连接、不是等锁
  if (!/connection_limit=/.test(url)) process.env.DATABASE_URL = `${url}${url.includes("?") ? "&" : "?"}connection_limit=12`;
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

    await check("2d 原单是异常 / 取消、自己还有 1 箱：把整票改成已装的（原单 0 箱）→ 也不跟子单（dsh 审查第 1 轮）", async () => {
      for (const [no, st] of [["ZZPSEQ", "exception"], ["ZZPSER", "cancelled"]] as const) {
        const B = await box();
        await mk(no, 4);
        await load(B, no, 3);
        await pm.shipment.update({ where: { id: `zz_pse_s_${no}` }, data: { currentStatus: st } });
        const r = await edit(no, 3);
        assert.equal(r.status, 200, `${st}：改箱数应该能存（${r.message}）—— 存不了这一项就等于没测`);
        const s2 = await ship(no);
        assert.deepEqual([s2.packageCount, s2.currentStatus], [0, st], `${st}：不动`);
      }
    });

    await check("2e 暂缓装柜（还在国内仓）：原单从 0 箱变成有货也不退（跟全量卸柜「在仓不动」一样，dsh 审查第 1 轮）", async () => {
      const B = await box();
      await mk("ZZPSES", 3);
      await load(B, "ZZPSES");
      await pm.shipment.updateMany({ where: { OR: [{ trackingNo: "ZZPSES" }, { parentTrackingNo: "ZZPSES" }] }, data: { currentStatus: "holdLoading" } });
      assert.equal((await edit("ZZPSES", 4)).status, 200);
      const s2 = await ship("ZZPSES");
      assert.deepEqual([s2.packageCount, s2.currentStatus], [1, "holdLoading"]);
    });

    await check("2f 老数据：原单没记海运陆运、订单记着陆运，原单「过境越南」→ 多出货按陆运流程退回已入库（dsh 审查第 1 轮）", async () => {
      const B = await box();
      await mk("ZZPSET", 3);
      await load(B, "ZZPSET");
      await pm.shipment.update({ where: { id: "zz_pse_s_ZZPSET" }, data: { transportMode: null, currentStatus: "inVietnam" } });
      await pm.order.update({ where: { id: "zz_pse_o_ZZPSET" }, data: { transportMode: "land" } });
      const r = await edit("ZZPSET", 4);
      assert.equal(r.status, 200, r.message);
      assert.equal((await ship("ZZPSET")).currentStatus, "inWarehouseCN");
    });

    await check("2g 一张订单挂了两张原单（历史脏数据，线上 0 张）：编辑运单不重算任何一张的状态（Codex 审查第 1 轮）", async () => {
      const B = await box();
      await mk("ZZPSEP", 4);
      await load(B, "ZZPSEP", 3); // P1 剩 1 箱、已入库
      await pm.shipment.create({ data: { id: "zz_pse_s_ZZPSEP2", companyId: CO, orderId: "zz_pse_o_ZZPSEP", trackingNo: "ZZPSEP2",
        currentStatus: "inWarehouseCN", warehouseId: "wh_yiwu_01", packageCount: 2, packageUnit: "箱", volumeM3: 0.2, weightKg: 20, transportMode: "sea" } });
      await load(B, "ZZPSEP2"); // P2 整票装了、跟子单
      const r = await edit("ZZPSEP", 5); // 整票 = 两家已装的合计 → 原来那句会把 0 写给两张原单
      assert.equal(r.status, 200, r.message);
      assert.equal((await ship("ZZPSEP")).currentStatus, "inWarehouseCN", "P1 不重算");
      assert.equal((await ship("ZZPSEP2")).currentStatus, "loaded", "P2 不动");
    });

    await check("2h 没改箱数的几种编辑不碰状态（Codex 审查第 1 轮）：只改重量、只改产品行、改号被拦、收货不填箱数、打开子单真改它的箱数", async () => {
      const B = await box();
      await mk("ZZPSEM", 4);
      await load(B, "ZZPSEM");
      // 故意造成修好以前那种「原单 0 箱却是已入库」的样子：这些编辑都不该顺手把它改掉（不改老数据）
      await pm.shipment.update({ where: { id: "zz_pse_s_ZZPSEM" }, data: { currentStatus: "inWarehouseCN" } });
      const logs0 = await logCount("ZZPSEM");
      assert.equal((await call("POST /admin/orders/update", STAFF, { orderId: "zz_pse_o_ZZPSEM", weightKg: 41 })).status, 200, "只改重量");
      const prod = await call("POST /admin/orders/update", STAFF, { orderId: "zz_pse_o_ZZPSEM", products: [{ itemName: "测试货", packageCount: 4, cargoType: "normal" }] });
      assert.equal(prod.status, 200, `只改产品行（${prod.message}）`);
      const ren = await call("POST /admin/orders/update", STAFF, { orderId: "zz_pse_o_ZZPSEM", trackingNo: "ZZPSEMX" });
      assert.equal(ren.status, 400, `拆过柜改号要被拦（${ren.message}）`);
      const m = await ship("ZZPSEM");
      assert.deepEqual([m.packageCount, m.currentStatus], [0, "inWarehouseCN"], "这几种编辑都没碰状态");
      assert.equal(await logCount("ZZPSEM"), logs0);
      // 打开子单、真把它的箱数改小：原单不动
      const kid = await pm.shipment.findFirst({ where: { parentTrackingNo: "ZZPSEM" }, select: { id: true, trackingNo: true, packageCount: true } });
      const base = { itemName: "测试货", orderCreatedDate: "2026-12-27", productQuantity: 0 };
      await must("POST /staff/orders/patch-shipment-bundle", ADMIN, { ...base, shipmentId: kid.id, trackingNo: kid.trackingNo, packageCount: kid.packageCount - 1, basePackageCount: kid.packageCount });
      assert.equal((await ship("ZZPSEM")).currentStatus, "inWarehouseCN", "改子单箱数：原单不动");
      // 收货不填箱数：不重算（只走原来那套：已创建 → 已入库）
      const B2 = await box();
      await mk("ZZPSEN", 5, { currentStatus: "created" }, { approvalStatus: "shipped" });
      await load(B2, "ZZPSEN", 3); // 原单剩 2 箱、已创建
      await must("POST /staff/prealerts/receive", STAFF, { orderId: "zz_pse_o_ZZPSEN" });
      const n = await ship("ZZPSEN");
      assert.deepEqual([n.packageCount, n.currentStatus], [2, "inWarehouseCN"]);
    });

    await check("2i 老陆运单：原单没记海陆运、订单是陆运，子单一张已装柜一张过境越南 → 改到原单 0 箱 → 按陆运流程跟最慢的「已装柜」（Codex / dsh 审查第 2 轮）", async () => {
      const BA = await box(); const BB = await box();
      await mk("ZZPSEU", 4);
      await load(BA, "ZZPSEU", 2); await load(BB, "ZZPSEU", 1); // 原单剩 1 箱
      const kids = await pm.shipment.findMany({ where: { parentTrackingNo: "ZZPSEU" }, orderBy: { trackingNo: "asc" }, select: { id: true } });
      await pm.shipment.update({ where: { id: kids[0].id }, data: { currentStatus: "loaded" } });
      await pm.shipment.update({ where: { id: kids[1].id }, data: { currentStatus: "inVietnam" } });
      await pm.shipment.update({ where: { id: "zz_pse_s_ZZPSEU" }, data: { transportMode: null } });
      await pm.order.update({ where: { id: "zz_pse_o_ZZPSEU" }, data: { transportMode: "land" } });
      const r = await edit("ZZPSEU", 3);
      assert.equal(r.status, 200, r.message);
      const u = await ship("ZZPSEU");
      assert.deepEqual([u.packageCount, u.currentStatus], [0, "loaded"], "按陆运流程，已装柜比过境越南慢");
    });

    await check("2j 挂错订单的脏子单（同客户另一张订单上、却记着这张原单号）：改到原单 0 箱也不跟它走（Codex 审查第 2 轮）", async () => {
      const B = await box();
      await mk("ZZPSEV", 4);
      await load(B, "ZZPSEV", 3); // 原单剩 1 箱、已入库，正常子单 ZZPSEV-1 已装柜
      await mk("ZZPSEW", 1); // 同一个客户的另一张订单
      await pm.shipment.create({ data: { id: "zz_pse_s_ZZPSEV-9", companyId: CO, orderId: "zz_pse_o_ZZPSEW", trackingNo: "ZZPSEV-9", parentTrackingNo: "ZZPSEV",
        currentStatus: "departed", warehouseId: "wh_yiwu_01", packageCount: 1, packageUnit: "箱", volumeM3: 0.1, weightKg: 10, transportMode: "sea" } });
      const r = await edit("ZZPSEV", 4); // 「已装走」原来就把脏子单的 1 箱也算进去了（这次没改那句），整票 4 → 原单 0 箱
      assert.equal(r.status, 200, r.message);
      const v = await ship("ZZPSEV");
      assert.deepEqual([v.packageCount, v.currentStatus], [0, "inWarehouseCN"], "家里有挂错订单的子单：不动");
    });

    await check("2k 陆运原单「预约派送」（陆运流程表里没有这一步）：多出货 → 照样算往前走过、退回已入库（Codex 审查第 3 轮）", async () => {
      const B = await box();
      await mk("ZZPSEX", 3);
      await load(B, "ZZPSEX");
      await pm.order.update({ where: { id: "zz_pse_o_ZZPSEX" }, data: { transportMode: "land" } });
      await pm.shipment.updateMany({ where: { OR: [{ trackingNo: "ZZPSEX" }, { parentTrackingNo: "ZZPSEX" }] }, data: { transportMode: "land", currentStatus: "deliveryBooked" } });
      const r = await edit("ZZPSEX", 4);
      assert.equal(r.status, 200, r.message);
      assert.equal((await ship("ZZPSEX")).currentStatus, "inWarehouseCN");
    });

    await check("2l 陆运改到原单 0 箱、子单一张泰国仓一张预约派送 → 跟泰国仓，不是预约派送（Codex 审查第 3 轮）", async () => {
      const BA = await box(); const BB = await box();
      await mk("ZZPSEY", 4);
      await load(BA, "ZZPSEY", 2); await load(BB, "ZZPSEY", 1); // 原单剩 1 箱
      await pm.order.update({ where: { id: "zz_pse_o_ZZPSEY" }, data: { transportMode: "land" } });
      await pm.shipment.updateMany({ where: { OR: [{ trackingNo: "ZZPSEY" }, { parentTrackingNo: "ZZPSEY" }] }, data: { transportMode: "land" } });
      const kids = await pm.shipment.findMany({ where: { parentTrackingNo: "ZZPSEY" }, orderBy: { trackingNo: "asc" }, select: { id: true } });
      await pm.shipment.update({ where: { id: kids[0].id }, data: { currentStatus: "inWarehouseTH" } });
      await pm.shipment.update({ where: { id: kids[1].id }, data: { currentStatus: "deliveryBooked" } });
      const r = await edit("ZZPSEY", 3);
      assert.equal(r.status, 200, r.message);
      const y = await ship("ZZPSEY");
      assert.deepEqual([y.packageCount, y.currentStatus], [0, "inWarehouseTH"]);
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

    await check("5 预报单收货：客户报 5 箱、先装走 3 箱（原单剩 2 箱）→ 实收 3 箱 → 原单 0 箱跟子单；客户报 3 箱整票装了 → 实收 4 箱 → 原单多 1 箱退回已入库", async () => {
      const B = await box();
      await mk("ZZPSEJ", 5, { currentStatus: "created" }, { approvalStatus: "shipped" });
      await load(B, "ZZPSEJ", 3);
      assert.deepEqual(Object.values(await ship("ZZPSEJ")).slice(1), ["created", 2], "收货前：原单剩 2 箱、已创建");
      await must("POST /staff/prealerts/receive", STAFF, { orderId: "zz_pse_o_ZZPSEJ", packageCount: 3 });
      assert.deepEqual(Object.values(await ship("ZZPSEJ")).slice(1), ["loaded", 0], "实收 = 已装：原单 0 箱、跟子单");
      await mk("ZZPSEK", 3, { currentStatus: "created" }, { approvalStatus: "shipped" });
      await load(B, "ZZPSEK");
      assert.equal((await ship("ZZPSEK")).currentStatus, "loaded");
      await must("POST /staff/prealerts/receive", STAFF, { orderId: "zz_pse_o_ZZPSEK", packageCount: 4 });
      assert.deepEqual(Object.values(await ship("ZZPSEK")).slice(1), ["inWarehouseCN", 1], "实收比已装多：退回已入库");
    });

    await check("6 合成一页的那张（12-27 演练那一幕）：卸 1 箱再把整票改成已装的 → 客户打开轨迹，状态是「已装柜」不是「已入库」", async () => {
      routes.size; // 轨迹接口在 containers/routes.ts，上面已注册
      const t = await must("GET /client/shipments/track", CLIENT, {}, { trackingNo: "ZZPSEA" });
      assert.equal(t.currentStatus ?? t.status, "loaded", JSON.stringify({ status: t.currentStatus ?? t.status }));
      assert.equal((t.children ?? []).length, 1);
      assert.equal(t.children[0].displayTrackingNo, "ZZPSEA", "合成一页");
    });

    await check("7 两个人同时（硬造重叠）：另开一个连接先锁住原单，「改箱数」「推柜子」「卸 1 箱再装回」排到后面 —— 放开之前要看到它们真在数据库里等锁、而且一件都没做完；放开后各自要真成功、不许 500 / 死锁 / 不认识的拦截；每轮停下来先核不先修", async () => {
      const { PrismaClient } = await import("@prisma/client");
      const side: any = new PrismaClient(); // 另一个连接池：拿锁、看谁在等锁，不跟接口抢连接
      try {
        const BA = await box(); const BB = await box();
        await mk("ZZPSEL", 6);
        await load(BA, "ZZPSEL", 3); await load(BB, "ZZPSEL", 3); // 原单 0 箱，两张子单
        const parentId = "zz_pse_s_ZZPSEL";
        const okCount: Record<string, number> = {};
        const errors: string[] = [];
        // 并发下每样各自合理的拦截（Codex 第 2 轮：分开写、不共用宽的那句）；别的一律算错，死锁 40P01 会以抛错冒出来
        const allowed: Record<string, RegExp[]> = {
          改箱数: [/不能小于已经装走的/], // 同一轮里卸了再装，装走的可能比这轮开头多 1 箱
          推柜子: [],
          卸柜再装: [],
        };
        const guard = async (label: string, f: () => Promise<{ status: number; message: string } | null>) => {
          try {
            const r = await f();
            if (!r) return;
            if (r.status === 200) { okCount[label] = (okCount[label] ?? 0) + 1; return; }
            if (r.status >= 500 || !allowed[label].some((re) => re.test(r.message))) errors.push(`${label} ${r.status} ${r.message}`);
          } catch (e) { errors.push(`${label} 抛错 ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`); }
        };
        const flow = ["LOADING", "SEALED", "IN_TRANSIT", "ARRIVED", "CUSTOMS_CLEARED", "IN_WAREHOUSE_TH"];
        const loadedSum = async () => (await pm.shipment.findMany({ where: { parentTrackingNo: "ZZPSEL", companyId: CO }, select: { packageCount: true } })).reduce((a: number, k: Row) => a + (k.packageCount ?? 0), 0);
        let advRounds = 0;
        for (let round = 0; round < 8; round++) {
          const advBox = round < 5 ? BA : BB;
          const cur = (await pm.container.findUnique({ where: { id: advBox }, select: { currentStatus: true } })).currentStatus;
          const next = flow[flow.indexOf(cur) + 1] ?? null;
          if (next) advRounds += 1;
          const total = (await loadedSum()) + (round % 2 === 0 ? 1 : 0); // 原单 1 箱 / 0 箱 来回
          const item = await pm.shipmentContainerItem.findFirst({ where: { containerId: BB, shipment: { parentTrackingNo: "ZZPSEL" } }, orderBy: { loadedPieceCount: "desc" }, select: { id: true, loadedPieceCount: true } });
          const unloadThisRound = !!item && item.loadedPieceCount >= 2;
          let release!: () => void; let held!: () => void;
          const gate = new Promise<void>((r) => { release = r; });
          const isHeld = new Promise<void>((r) => { held = r; });
          let holderPid = -1;
          const holder = side.$transaction(async (tx: any) => {
            holderPid = Number((await tx.$queryRaw`SELECT pg_backend_pid() AS pid`)[0].pid);
            await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${parentId} FOR UPDATE`;
            held();
            await gate;
          }, { timeout: 60000 });
          await isHeld;
          const settled: Record<string, boolean> = {};
          const track = (k: string, pr: Promise<void>) => pr.finally(() => { settled[k] = true; });
          const ops = Promise.all([
            track("改箱数", guard("改箱数", () => edit("ZZPSEL", total, round % 2 === 0 ? STAFF : ADMIN))),
            next ? track("推柜子", guard("推柜子", () => call("POST /admin/containers/status", STAFF, { id: advBox, toStatus: next }))) : Promise.resolve(),
            unloadThisRound ? track("卸柜再装", guard("卸柜再装", async () => {
              const r1 = await call("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: item!.id, expectedPieces: item!.loadedPieceCount, pieceCount: 1 }, { id: BB });
              if (r1.status !== 200) return r1;
              return call("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: "ZZPSEL" }, { id: BB });
            })) : Promise.resolve(),
          ]);
          // 放开之前：数据库里真看得到这几件事被「拿锁的那个连接」卡住（pg_blocking_pids 一路追上去能追到它；别的进程在等锁不算 —— Codex / dsh 第 3 轮），
          // 而且一件都没做完。断言失败也一定放开锁、等它们收尾，免得拖到超时（Codex 第 3 轮建议）
          const expectWaiting = 1 + (next ? 1 : 0) + (unloadThisRound ? 1 : 0);
          try {
            let waiting = 0;
            for (let t = 0; t < 20000; t += 100) {
              const rows: Array<{ pid: number; blockers: number[] }> = await side.$queryRaw`
                SELECT pid, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`;
              const blockersOf = new Map(rows.map((r) => [Number(r.pid), (r.blockers ?? []).map(Number)]));
              const reachesHolder = (pid: number, seen = new Set<number>()): boolean => {
                if (seen.has(pid)) return false;
                seen.add(pid);
                const bs = blockersOf.get(pid) ?? [];
                return bs.includes(holderPid) || bs.some((b) => blockersOf.has(b) && reachesHolder(b, seen));
              };
              waiting = rows.filter((r) => reachesHolder(Number(r.pid))).length;
              if (waiting >= expectWaiting) break;
              await new Promise((r) => setTimeout(r, 100));
            }
            assert.ok(waiting >= expectWaiting, `第 ${round + 1} 轮：只看到 ${waiting} 个连接被拿锁那个连接（pid ${holderPid}）卡住（应至少 ${expectWaiting} 个）—— 没真排上队，这一轮等于没测`);
            assert.deepEqual(Object.keys(settled), [], `第 ${round + 1} 轮：放开之前就做完了 ${JSON.stringify(Object.keys(settled))} —— 没卡在原单那把锁上`);
          } finally {
            release();
            await Promise.allSettled([holder, ops]);
          }
          const p = await ship("ZZPSEL");
          const ks = await kidsStatus("ZZPSEL");
          if (p.packageCount === 0) assert.equal(p.currentStatus, pickSlowestStatus(ks, "sea"), `第 ${round + 1} 轮：原单 0 箱应 = 最慢子单 ${JSON.stringify(ks)}`);
          else assert.equal(p.currentStatus, "inWarehouseCN", `第 ${round + 1} 轮：原单还有 ${p.packageCount} 箱应是已入库`);
        }
        assert.deepEqual(errors, [], "不该有 500 / 抛错 / 不认识的拦截（死锁会在这里冒出来）");
        // 成功次数要够（Codex 第 2 轮：只要求一次太松）：推柜子每轮都是合法的下一步，应该次次成功；改箱数、卸柜再装至少一半
        assert.equal(okCount["推柜子"] ?? 0, advRounds, `推柜子应 ${advRounds} 次都成功（${JSON.stringify(okCount)}）`);
        assert.ok((okCount["改箱数"] ?? 0) >= 4, `改箱数成功太少（${JSON.stringify(okCount)}）`);
        assert.ok((okCount["卸柜再装"] ?? 0) >= 2, `卸柜再装成功太少（${JSON.stringify(okCount)}）`);
        // 最后：从有货改回已装的合计（改之前 > 0 → 改完 0）→ 跟最慢子单
        const sum = await loadedSum();
        assert.equal((await edit("ZZPSEL", sum + 1)).status, 200);
        assert.equal((await ship("ZZPSEL")).currentStatus, "inWarehouseCN");
        assert.equal((await edit("ZZPSEL", sum)).status, 200);
        const l = await ship("ZZPSEL");
        assert.equal(l.packageCount, 0);
        assert.equal(l.currentStatus, pickSlowestStatus(await kidsStatus("ZZPSEL"), "sea"));
        console.log(`     （各自真成功的次数：${JSON.stringify(okCount)}）`);
      } finally {
        await side.$disconnect();
      }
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
