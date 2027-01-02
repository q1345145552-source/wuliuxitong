/**
 * 推进账本 + 整柜撤销 + 轨迹删除（真 PostgreSQL，2026-09-17）。
 *
 * 为什么有这份：老板 9-17 定「第 7 种做法」。原来整柜撤销靠柜子时间表的日期和轨迹记录去「猜」上一步和货原来的状态，
 * 7 个对抗子代理 + 本机 8 个版本对照实测：同一天推几步、日期填倒了、员工删过记录、柜里有已签收的货、
 * 开船后才装进来的货，撤销都会退错或把柜子卡死（线上老代码、送审版 94ddf0e、办法 1 都有）。
 * 现在推柜子状态时记一笔账（container_push_batches / container_push_entries），撤销按账把最近一笔倒回去。
 * 原型 v7e 经随机乱点 640 次 0 次柜货对不上（办法 1 同测法 41 次）。
 *
 * 全部走真实接口：新建装柜单、装柜、推状态、撤销（含预览）、卸柜、派送签收、查轨迹、删记录、管理员查删除记录/恢复。
 * 只连测试库：DATABASE_URL 不带 neon.tech 的不跑（IPv4 连测试库时核实后设 AGENT_PORTAL_TEST_ALLOW_DB=1）；
 * 没有 DATABASE_URL（CI）打印「跳过」。测试数据全在假公司 zz_ledger_co 下，开跑前、跑完后都清干净。
 * 用法：npm run test:push-ledger-db
 */
process.env.TZ = "UTC"; // 线上服务器是 UTC；推柜子状态时填的日期按服务器时区解析
import assert from "node:assert/strict";

type Row = Record<string, any>;
type Auth = { userId: string; companyId: string; role: string; name: string };

const CO = "zz_ledger_co";
const P = "zz_ledger_";
const STAFF: Auth = { userId: `${P}staff`, companyId: CO, role: "staff", name: "测试员工" };
const ADMIN: Auth = { userId: `${P}admin`, companyId: CO, role: "admin", name: "测试管理员" };
/** 签收照片（2026-10-23 安全审查 S3 起签收必须带图、后端认文件头）：1×1 的 PNG */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const MAP: Record<string, string> = {
  LOADING: "loaded", SEALED: "loaded", IN_TRANSIT: "departed", ARRIVED: "arrivedPort", CUSTOMS: "customsTH",
  CUSTOMS_CLEARED: "customsCleared", UNLOADING: "unloading", IN_WAREHOUSE_TH: "inWarehouseTH",
};

let failures = 0;
function expect(label: string, fn: () => void): void {
  try {
    fn();
    console.log(`  ✅ ${label}`);
  } catch (e) {
    failures++;
    console.log(`  ❌ ${label}\n     ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!url || url.includes("blocked")) {
    console.log("⚠️ 跳过：没有 DATABASE_URL（CI 没有数据库）—— 这一项等于没测");
    return;
  }
  if (!url.includes("neon.tech") && process.env.AGENT_PORTAL_TEST_ALLOW_DB !== "1") {
    console.log("⚠️ 跳过：DATABASE_URL 不是 Neon 测试库，怕连到生产库不跑（确认是测试库可设 AGENT_PORTAL_TEST_ALLOW_DB=1）—— 这一项等于没测");
    return;
  }
  process.env.NODE_ENV = process.env.NODE_ENV || "test";
  const { prisma } = await import("../apps/api/src/db/prisma");
  const { BusinessError } = await import("../apps/api/src/modules/core/business-error");
  const pm: any = prisma;

  const routes = new Map<string, Function>();
  const app: any = {};
  for (const m of ["get", "post", "put", "patch", "delete"]) app[m] = (p: string, h: Function) => routes.set(`${m.toUpperCase()} ${p}`, h);
  (await import("../apps/api/src/modules/admin/routes")).registerAdminRoutes(app);
  (await import("../apps/api/src/modules/orders/routes")).registerOrderRoutes(app);
  (await import("../apps/api/src/modules/client-notifications/routes")).registerClientNotificationRoutes(app);
  (await import("../apps/api/src/modules/shipments/routes")).registerShipmentRoutes(app);
  (await import("../apps/api/src/modules/containers/routes")).registerContainerRoutes(app);
  (await import("../apps/api/src/modules/loading-manifests/routes")).registerLoadingManifestRoutes(app);
  (await import("../apps/api/src/modules/admin-ops/routes")).registerAdminOpsRoutes(app);

  async function call(key: string, auth: Auth, body: Row = {}, query: Record<string, string> = {}): Promise<{ status: number; data: any; message: string }> {
    const handler = routes.get(key);
    if (!handler) return { status: 404, data: undefined, message: `没有这个接口：${key}` };
    let status = 200;
    let raw: any;
    const res: any = { status(s: number) { status = s; return res; }, json(p: any) { raw = p; }, setHeader() {} };
    try {
      await handler({ body, query, headers: {}, auth }, res);
    } catch (e) {
      if (e instanceof BusinessError) { status = e.httpStatus; raw = { code: e.code, message: e.message }; } else throw e;
    }
    return { status, data: raw?.data, message: raw?.message ?? "" };
  }
  async function must(key: string, auth: Auth, body: Row = {}, query: Record<string, string> = {}): Promise<any> {
    const r = await call(key, auth, body, query);
    assert.equal(r.status, 200, `${key} 失败：${r.status} ${r.message}`);
    return r.data;
  }

  async function cleanup(): Promise<void> {
    const containers = await pm.container.findMany({ where: { companyId: CO }, select: { id: true } });
    const ids = containers.map((c: Row) => c.id);
    await pm.adminLastmileOrder.deleteMany({ where: { companyId: CO } });
    await pm.shipmentContainerItem.deleteMany({ where: { containerId: { in: ids } } });
    if (pm.containerPushEntry) await pm.containerPushEntry.deleteMany({ where: { companyId: CO } });
    if (pm.containerPushBatch) await pm.containerPushBatch.deleteMany({ where: { companyId: CO } });
    await pm.container.deleteMany({ where: { companyId: CO } });
    await pm.statusLog.deleteMany({ where: { companyId: CO } });
    await pm.shipment.deleteMany({ where: { companyId: CO } });
    await pm.order.deleteMany({ where: { companyId: CO } });
    await pm.auditLog.deleteMany({ where: { companyId: CO } });
    await pm.user.deleteMany({ where: { companyId: CO } });
  }

  let seq = 0;
  const uniq = (tag: string) => `ZZLG${tag}${Date.now().toString(36).toUpperCase()}${seq++}`;
  async function seedShipment(pieces = 3, mode = "sea"): Promise<string> {
    const trackingNo = uniq("T");
    const orderId = `${P}o_${trackingNo}`;
    await pm.order.create({ data: {
      id: orderId, companyId: CO, clientId: `${P}client`, warehouseId: `${P}wh`, itemName: "测试鞋",
      productQuantity: pieces, packageCount: pieces, packageUnit: "箱", transportMode: mode,
      receiverNameTh: "测试收货人", receiverPhoneTh: "000", receiverAddressTh: "测试地址",
    } });
    const id = `${P}s_${trackingNo}`;
    await pm.shipment.create({ data: {
      id, companyId: CO, orderId, trackingNo, currentStatus: "inWarehouseCN", warehouseId: `${P}wh`,
      packageCount: pieces, volumeM3: 0.2 * pieces, weightKg: 10 * pieces, transportMode: mode,
    } });
    await pm.statusLog.create({ data: {
      id: `sl_new_${Date.now()}_${seq++}_${P}`, companyId: CO, shipmentId: id, operatorId: STAFF.userId, operatorRole: "staff", operatorName: STAFF.name,
      fromStatus: "created", toStatus: "inWarehouseCN", remark: "货已到国内仓，等待装柜", changedAt: new Date("2026-08-20T02:00:00.000Z"),
    } });
    return trackingNo;
  }
  const newBox = async (mode = "sea"): Promise<{ id: string; no: string }> => {
    const no = uniq("BOX");
    const id = (await must("POST /staff/loading-manifests", STAFF, { warehouse: `${P}wh`, transportMode: mode, containerNo: no })).manifest.id;
    return { id, no };
  };
  async function load(boxId: string, trackingNo: string): Promise<string> {
    const before = await pm.shipment.findMany({ where: { parentTrackingNo: trackingNo, companyId: CO }, select: { trackingNo: true } });
    await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo }, { id: boxId });
    const after = await pm.shipment.findMany({ where: { parentTrackingNo: trackingNo, companyId: CO }, select: { trackingNo: true } });
    return after.map((c: Row) => c.trackingNo).find((t: string) => !before.some((b: Row) => b.trackingNo === t))!;
  }
  const push = (boxId: string, toStatus: string, date?: string) => call("POST /admin/containers/status", ADMIN, { id: boxId, toStatus, ...(date ? { date } : {}) });
  async function pushAll(boxId: string, steps: Array<[string, string]>): Promise<void> {
    for (const [s, d] of steps) {
      const r = await push(boxId, s, d);
      assert.equal(r.status, 200, `推 ${s} 失败：${r.status} ${r.message}`);
    }
  }
  const undo = (boxId: string, expectStatus?: string) => call("POST /admin/containers/status/undo", ADMIN, { id: boxId, ...(expectStatus ? { expectStatus } : {}) });
  const statusOf = async (trackingNo: string) => (await pm.shipment.findFirst({ where: { trackingNo, companyId: CO }, select: { currentStatus: true } }))?.currentStatus ?? null;
  const boxStatus = async (id: string) => (await pm.container.findUnique({ where: { id }, select: { currentStatus: true } }))?.currentStatus ?? null;
  async function timeline(trackingNo: string, role: "staff" | "client" = "staff"): Promise<Row[]> {
    const who = role === "staff" ? STAFF : { userId: `${P}client`, companyId: CO, role: "client", name: "测试客户" };
    const t = await must("GET /client/shipments/track", who, {}, { trackingNo });
    return [...t.timeline].reverse();
  }
  /** 柜子和这几票货对得上（货 = 柜子状态对应的货状态） */
  async function consistent(boxId: string, nos: string[]): Promise<string> {
    const b = (await boxStatus(boxId))!;
    const want = MAP[b];
    const got = await Promise.all(nos.map((n) => statusOf(n)));
    return got.every((g) => g === want) ? "" : `柜子 ${b}（货应为 ${want}），实际 ${got.join(",")}`;
  }

  console.log("推进账本 + 整柜撤销 + 轨迹删除（真库）");
  try {
    await cleanup();
    for (const u of [STAFF, ADMIN]) await pm.user.create({ data: { id: u.userId, companyId: CO, role: u.role, name: u.name, phone: "000", status: "active" } });
    await pm.user.create({ data: { id: `${P}client`, companyId: CO, role: "client", name: "测试客户", phone: "000", status: "active" } });

    console.log("\n【客户轨迹与内部明细分离】");
    {
      const client = { userId: P + "client", companyId: CO, role: "client" as const, name: "测试客户" };
      const track = (trackingNo: string, who: Auth = client) => must("GET /client/shipments/track", who, {}, { trackingNo });
      const no = await seedShipment();
      const box = await newBox();
      const child = await load(box.id, no);
      await must("POST /admin/containers/status", ADMIN, { id: box.id, toStatus: "SEALED", remark: "预计17号到港" });
      const pub = await track(no);
      const direct = await track(child);
      const staff = await track(no, STAFF); const admin = await track(no, ADMIN);
      const loaded = (logs: Row[]) => logs.filter(t => t.toStatus === "loaded");
      expect("父单合并页、子单页、直接查子单均只显示一次装柜并保留船期；内部仍两条", () => {
        for (const logs of [pub.timeline, pub.children[0].timeline, direct.timeline]) {
          assert.equal(loaded(logs).length, 1); assert.equal(loaded(logs)[0].remark, "预计17号到港");
          assert.equal(loaded(logs)[0].nextStop, "装船开船");
          assert.ok(!JSON.stringify(logs).includes(box.no));
        }
        for (const full of [staff, admin]) assert.equal(loaded(full.timeline).length, 2);
      });
      await must("POST /admin/containers/status/undo", ADMIN, { id: box.id });
      const afterUndo = await track(no);
      expect("撤封后装入柜子的基础记录仍在，已撤船期消失", () => {
        assert.equal(loaded(afterUndo.timeline).length, 1); assert.ok(!JSON.stringify(afterUndo).includes("预计17号到港"));
      });
      const detail = await must("GET /staff/loading-manifests/detail", STAFF, {}, { id: box.id });
      const stale = await call("DELETE /admin/containers", ADMIN, {}, { id: box.id, reason: "correction", cargoRevision: "outdated" });
      expect("删柜前核对已确认过的货物，不能将新增的货一起标为纠错", () => {
        assert.ok(detail.cargoRevision); assert.equal(stale.status, 409);
      });
      await must("DELETE /admin/containers", ADMIN, {}, { id: box.id, reason: "correction", cargoRevision: detail.cargoRevision });
      const stored = await pm.statusLog.findFirst({ where: { shipmentId: P + "s_" + no, fromStatus: "loaded", toStatus: "inWarehouseCN" } });
      const corrected = await track(no);
      const internal = await Promise.all([track(no, STAFF), track(no, ADMIN)]);
      const orders = await must("GET /client/orders", client, {}, { trackingNo: no });
      const notifications = await must("GET /client/notifications", client);
      expect("纠错退仓只给内部，客户订单备注、轨迹、通知不泄露，真实入库保留", () => {
        assert.ok(stored?.internalCorrection);
        assert.ok(!("corrections" in corrected));
        for (const full of internal) {
          const unloaded = full.corrections.find((c: Row) => c.kind === "unload");
          const undone = full.corrections.find((c: Row) => c.kind === "undo");
          assert.equal(unloaded.trackingNo, child);
          assert.equal(unloaded.events[0].toStatus, "loaded");
          assert.equal(undone.trackingNo, child);
          assert.equal(undone.events[0].remark, "预计17号到港");
          assert.ok(!JSON.stringify(full.corrections).includes("operatorId"));
        }
        assert.equal(corrected.currentStatus, "inWarehouseCN"); assert.equal(corrected.timeline.length, 1);
        assert.ok(orders.items.length > 0); assert.ok(!JSON.stringify(orders).includes("已从柜子卸下"));
        assert.ok(!notifications.items.some((n: Row) => n.id === stored.id));
        for (const full of internal) assert.ok(full.timeline.some((t: Row) => t.id === stored.id && t.internalCorrection));
      });
      const next = await newBox();
      const second = await load(next.id, no);
      await must("POST /admin/containers/status", ADMIN, { id: next.id, toStatus: "SEALED", remark: "预计21号到" });
      const fresh = await track(no);
      expect("纠错后重新装柜：只剩真实入库及新船期，内部纠错不穿透", () => {
        assert.deepEqual(fresh.timeline.map((t: Row) => t.toStatus), ["inWarehouseCN", "loaded"]);
        assert.ok(!JSON.stringify(fresh).includes("预计17号到港"));
        assert.equal(fresh.timeline[1].trackingNo, second); assert.equal(fresh.timeline[1].remark, "预计21号到");
      });
      await must("POST /admin/containers/status/undo", ADMIN, { id: next.id });
      const item = await pm.shipmentContainerItem.findFirst({ where: { containerId: next.id } });
      const remove = (reason: string) => call("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: item.id, reason }, { id: next.id });
      const bad = await remove("other");
      const ok = await remove("return");
      const real = await track(no);
      expect("非法原因不能卸柜；真实退仓不被历史纠错误伤", () => {
        assert.equal(bad.status, 400); assert.equal(ok.status, 200);
        assert.equal(real.timeline.filter((t: Row) => t.remark.includes("卸下")).length, 1);
      });

      const split = await seedShipment(5);
      const a = await newBox(); const b = await newBox();
      await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: split, pieceCount: 2 }, { id: a.id });
      await load(b.id, split);
      for (const id of [a.id, b.id]) await must("POST /admin/containers/status", ADMIN, { id, toStatus: "SEALED" });
      const separate = await track(split);
      expect("两柜的装柜分别合并，不把不同子单合并为一条", () => {
        assert.equal(separate.children.length, 2);
        assert.equal(new Set(loaded(separate.timeline).map(t => t.trackingNo)).size, 2);
        assert.equal(loaded(separate.timeline).length, 2);
        for (const c of separate.children) assert.equal(loaded(c.timeline).length, 1);
      });
      await must("POST /admin/containers/status/undo", ADMIN, { id: b.id });
      const part = await pm.shipmentContainerItem.findFirst({ where: { containerId: b.id } });
      const partial = (expectedPieces: number) => call("POST /staff/loading-manifests/remove-shipment", STAFF, {
        itemId: part.id, reason: "correction", pieceCount: 1, expectedPieces,
      }, { id: b.id });
      const changed = await partial(99);
      const accepted = await partial(3);
      const outside = await track(split); const inside = await track(split, STAFF);
      expect("件数变化必须重新核对；部分纠错保留两张子单，只有内部看到退回明细", () => {
        assert.notEqual(changed.status, 200); assert.equal(accepted.status, 200);
        assert.equal(outside.children.length, 2);
        assert.equal(outside.children.reduce((sum: number, c: Row) => sum + c.packageCount, 0), 4);
        assert.ok(!outside.timeline.some((t: Row) => t.fromStatus === "loaded" && t.toStatus === "inWarehouseCN"));
        assert.ok(inside.timeline.some((t: Row) => t.internalCorrection));
        assert.equal(inside.corrections.find((c: Row) => c.kind === "partial").removedPieces, 1);
        assert.ok(!("corrections" in outside));
      });
    }
    console.log("\n【柜货海陆运强校验】");
    const add = (id: string, trackingNo: string, who = STAFF) =>
      call("POST /staff/loading-manifests/add-shipment", who, { trackingNo, pieceCount: 1, force: true }, { id });
    const changeMode = (id: string, transportMode: string) =>
      call("POST /staff/loading-manifests/transport-mode", ADMIN, { id, transportMode });
    for (const [boxMode, cargoMode] of [["land", "sea"], ["sea", "land"]]) {
      const b = await newBox(boxMode);
      const no = await seedShipment(3, cargoMode);
      const snapshot = () => pm.shipment.findMany({
        where: { companyId: CO, OR: [{ trackingNo: no }, { parentTrackingNo: no }] },
        include: { statusLogs: true, containerItems: true },
      });
      const before = await snapshot();
      for (const who of [STAFF, ADMIN]) {
        const r = await add(b.id, no, who);
        const after = await snapshot();
        expect(who.role + "：异运输方式不能分装或强行放行，父单、子单、柜内明细、轨迹不变", () => {
          assert.equal(r.status, 409, r.message);
          assert.match(r.message, /海运/); assert.match(r.message, /陆运/);
          assert.deepEqual(after, before);
        });
      }
      const valid = await seedShipment(3, boxMode);
      const child = await load(b.id, valid);
      const sw = await changeMode(b.id, cargoMode);
      const edit = await call("POST /admin/orders/update", ADMIN, { orderId: P + "o_" + valid, transportMode: cargoMode });
      const current = await pm.shipment.findMany({ where: { trackingNo: { in: [valid, child] } } });
      expect("同方式可装柜，装后不能改单或改柜制造不一致", () => {
        assert.equal(sw.status, 409, sw.message); assert.equal(edit.status, 409, edit.message);
        assert.ok(current.length === 2 && current.every((row: Row) => row.transportMode === boxMode));
      });
    }
    {
      const b = await newBox();
      const p = await seedShipment();
      await pm.shipment.update({ where: { trackingNo: p }, data: { transportMode: null } });
      await pm.container.update({ where: { id: b.id }, data: { transportMode: null } });
      const noMode = await add(b.id, p);
      const set = await changeMode(b.id, "sea");
      const child = await load(b.id, p);
      await pm.container.update({ where: { id: b.id }, data: { transportMode: "land" } });
      const seal = await call("POST /staff/loading-manifests/seal", STAFF, {}, { id: b.id });
      const viaPush = await push(b.id, "SEALED");
      const skip = await push(b.id, "AT_PORT_CN");
      const status = await boxStatus(b.id);
      const n = await pm.containerPushBatch.count({ where: { containerId: b.id } });
      const fix = await changeMode(b.id, "sea");
      const childMode = (await pm.shipment.findUnique({ where: { trackingNo: child } })).transportMode;
      expect("未标柜先补方式；旧票按订单取值；错配不能封柜、跳步，允许纠正为一致", () => {
        for (const r of [noMode, seal, viaPush, skip]) assert.equal(r.status, 409, r.message);
        assert.equal(set.status, 200); assert.equal(childMode, "sea"); assert.equal(status, "LOADING");
        assert.equal(n, 0); assert.equal(fix.status, 200, fix.message);
      });
    }

    {
      const b = await newBox();
      const no = await seedShipment();
      const [added, changed] = await Promise.all([add(b.id, no), changeMode(b.id, "land")]);
      const after = await pm.container.findUnique({ where: { id: b.id }, select: { transportMode: true } });
      const count = await pm.shipmentContainerItem.count({ where: { containerId: b.id } });
      const logs = await pm.auditLog.findMany({ where: { companyId: CO, resourceId: b.id, resourceType: "Container" } });
      expect("装货与改柜并发只有一个成功，柜货一致且仅记录有效建柜/改柜", () => {
        assert.deepEqual([added.status, changed.status].sort(), [200, 409]);
        assert.equal(after.transportMode, added.status === 200 ? "sea" : "land");
        assert.equal(count, added.status === 200 ? 1 : 0);
        assert.equal(logs.filter((r: Row) => r.action === "CREATE" && r.actorId === STAFF.userId).length, 1);
        assert.equal(logs.filter((r: Row) => r.action === "UPDATE" && r.actorId === ADMIN.userId).length, changed.status === 200 ? 1 : 0);
      });
    }
    {
      const b = await newBox();
      const no = await seedShipment();
      await pm.shipment.update({ where: { trackingNo: no }, data: { transportMode: "land" } });
      const ownMode = await add(b.id, no);
      await pm.shipment.update({ where: { trackingNo: no }, data: { transportMode: null } });
      await pm.order.update({ where: { id: P + "o_" + no }, data: { transportMode: "unknown" } });
      const missing = await add(b.id, no);
      expect("按运单自身方式校验；运单和订单均无有效方式时不猜海运", () => {
        assert.equal(ownMode.status, 409); assert.match(ownMode.message, /陆运/);
        assert.equal(missing.status, 409); assert.match(missing.message, /补齐/);
      });
    }

    {
      const b = await must("POST /admin/containers", ADMIN, { containerNo: uniq("OLD"), containerType: "40HQ", transportMode: "land" });
      const no = await seedShipment(3, "land");
      const orderId = P + "o_" + no;
      await pm.order.update({ where: { id: orderId }, data: { approvalStatus: "shipped" } });
      await load(b.id, no);
      const receive = await call("POST /staff/prealerts/receive", STAFF, { orderId, packageCount: 3, transportMode: "sea" });
      const patch = await call("POST /staff/orders/patch-shipment-bundle", ADMIN, {
        shipmentId: P + "s_" + no, trackingNo: no, itemName: "测试鞋", productQuantity: 3, packageCount: 0, packageUnit: "箱",
        weightKg: 0, volumeM3: 0, orderCreatedDate: "2026-10-08", transportMode: "sea",
      });
      const before = await pm.order.findUnique({ where: { id: orderId } });
      const audit = await pm.auditLog.findFirst({ where: { companyId: CO, resourceId: b.id, action: "CREATE" } });
      expect("旧建柜接口记人；装后补收货和旧改单接口都不能改运输方式", () => {
        assert.equal(audit?.actorId, ADMIN.userId);
        assert.equal(receive.status, 409, receive.message); assert.equal(patch.status, 409, patch.message);
        assert.equal(before.approvalStatus, "shipped"); assert.equal(before.transportMode, "land");
      });
      // 模拟旧柜：错配仍可卸，完整卸下后允许纠正原运单。
      await pm.container.update({ where: { id: b.id }, data: { transportMode: "sea" } });
      const item = await pm.shipmentContainerItem.findFirst({ where: { containerId: b.id } });
      await must("POST /staff/loading-manifests/remove-shipment", STAFF, { itemId: item.id });
      const edit = await call("POST /admin/orders/update", ADMIN, { orderId, transportMode: "sea" });
      const after = await pm.shipment.findUnique({ where: { trackingNo: no } });
      expect("历史错配可以卸柜，完整卸下后可按实际纠正原单", () => {
        assert.equal(edit.status, 200, edit.message);
        assert.equal(after.transportMode, "sea"); assert.equal(after.packageCount, 3);
      });
    }

    console.log("\n【1 删中间「已开船」被挡，连撤到底柜货一直对得上，还能重推（Codex P1）】");
    try {
      const p = await seedShipment(); const box = await newBox(); const c = await load(box.id, p);
      await pushAll(box.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-09-13"]]);
      const dep = (await timeline(p)).find((t) => t.trackingNo === c && t.toStatus === "departed");
      const d = await call("POST /staff/shipments/track/delete-log", STAFF, { logId: dep!.id });
      expect("删「已开船」推进记录 → 409，提示去装柜管理撤销；弹窗里不给删并写明原因", () => {
        assert.equal(d.status, 409, d.message);
        assert.match(d.message, /装柜管理/);
        assert.equal(dep!.canDelete, false);
        assert.equal(dep!.deleteBlockedReason, "containerPush");
      });
      const bad: string[] = [];
      for (let i = 1; i <= 3; i++) { const u = await undo(box.id); if (u.status !== 200) bad.push(`撤${i} ${u.status}`); const x = await consistent(box.id, [p, c]); if (x) bad.push(`撤${i}：${x}`); }
      const r = await push(box.id, "SEALED", "2026-08-25");
      expect("连撤三步每步柜货一致，撤到装柜中后能重推封柜", () => { assert.deepEqual(bad, []); assert.equal(r.status, 200, r.message); });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【2 好几步填同一天，连撤四步（线上老代码/送审版都会退错、柜子往前走）】");
    try {
      const p = await seedShipment(); const box = await newBox(); const c = await load(box.id, p);
      await pushAll(box.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-09-13"], ["CUSTOMS", "2026-09-14"], ["CUSTOMS_CLEARED", "2026-09-16"], ["UNLOADING", "2026-09-16"], ["IN_WAREHOUSE_TH", "2026-09-16"]]);
      const path: string[] = []; const bad: string[] = [];
      for (let i = 1; i <= 4; i++) { await undo(box.id); path.push((await boxStatus(box.id))!); const x = await consistent(box.id, [p, c]); if (x) bad.push(`撤${i}：${x}`); }
      expect("柜子按推的顺序一步步退（卸柜中→放行→清关中→到港），货每步跟上", () => {
        assert.deepEqual(path, ["UNLOADING", "CUSTOMS_CLEARED", "CUSTOMS", "ARRIVED"]);
        assert.deepEqual(bad, []);
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【3 到港日期填得比开船还早，连撤后还能重推（送审版会卡死）；撤回后柜子的日期跟没推过一样，再装进来的货不会补出撤掉的步骤】");
    try {
      const p = await seedShipment(); const box = await newBox(); const c = await load(box.id, p);
      const dates = async () => JSON.stringify(await pm.container.findUnique({ where: { id: box.id }, select: { statusDates: true, departureDate: true, ata: true } }));
      await pushAll(box.id, [["SEALED", "2026-08-25"]]);
      const sealedDates = await dates();
      await pushAll(box.id, [["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-08-30"]]);
      const bad: string[] = [];
      for (let i = 1; i <= 2; i++) { await undo(box.id); const x = await consistent(box.id, [p, c]); if (x) bad.push(`撤${i}：${x}`); }
      const undoneDates = await dates();
      const p2 = await seedShipment(); const c2 = await load(box.id, p2); const s2 = await statusOf(c2);
      const r = await push(box.id, "IN_TRANSIT", "2026-09-01");
      expect("撤到已封柜柜货一致，重推运输中成功", () => { assert.deepEqual(bad, []); assert.equal(r.status, 200, r.message); });
      expect("撤回已封柜后，柜子时间表、开船/到港日期跟刚封柜时一模一样；这时装进来的货是已装柜", () => {
        assert.equal(undoneDates, sealedDates);
        assert.equal(s2, "loaded");
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【4 柜里一票已签收：撤两步不动它，另一票跟着退，再往前推不被它挡住】");
    try {
      const p1 = await seedShipment(); const p2 = await seedShipment(); const box = await newBox();
      const c1 = await load(box.id, p1); const c2 = await load(box.id, p2);
      await pushAll(box.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-09-13"], ["CUSTOMS", "2026-09-14"], ["CUSTOMS_CLEARED", "2026-09-15"], ["UNLOADING", "2026-09-16"], ["IN_WAREHOUSE_TH", "2026-09-17"]]);
      const s1 = await pm.shipment.findFirst({ where: { trackingNo: c1, companyId: CO }, select: { id: true } });
      await must("POST /admin/lastmile/orders", ADMIN, { shipmentIds: [s1.id] });
      const lm = await pm.adminLastmileOrder.findFirst({ where: { shipmentId: s1.id }, select: { id: true } });
      await must("POST /admin/lastmile/status", ADMIN, { id: lm.id, status: "SIGNED", signImageBase64: PNG }); // 10-23 起签收必须带图
      const signedLogsBefore = await pm.statusLog.count({ where: { shipmentId: s1.id } });
      const u1 = await undo(box.id); const u2 = await undo(box.id);
      const after = { box: await boxStatus(box.id), c1: await statusOf(c1), c2: await statusOf(c2), signedLogs: await pm.statusLog.count({ where: { shipmentId: s1.id } }) };
      const r = await push(box.id, "UNLOADING", "2026-09-16");
      expect("撤两步：柜子到清关放行、没签收的那票跟着退、已签收那票不动且轨迹一条没删；撤销结果列出它", () => {
        assert.equal(u1.status, 200, u1.message); assert.equal(u2.status, 200, u2.message);
        assert.equal(after.box, "CUSTOMS_CLEARED"); assert.equal(after.c2, "customsCleared"); assert.equal(after.c1, "delivered");
        assert.equal(after.signedLogs, signedLogsBefore);
        assert.ok((u1.data.skippedShipments ?? []).some((s: Row) => s.trackingNo === c1), JSON.stringify(u1.data.skippedShipments));
      });
      expect("再往前推正在卸柜成功，已签收的货被跳过并在结果里列出", () => {
        assert.equal(r.status, 200, r.message);
        assert.ok((r.data.skippedShipments ?? []).some((s: Row) => s.trackingNo === c1), JSON.stringify(r.data.skippedShipments));
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【5 开船后才装进来的货：撤到底跟着退，补记删掉、「装入柜子」留着，能重推】");
    try {
      const p1 = await seedShipment(); const p2 = await seedShipment(); const box = await newBox();
      const c1 = await load(box.id, p1);
      await pushAll(box.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"]]);
      const c2 = await load(box.id, p2);
      // 刚装进来时：一条「装入柜子」（已装柜）+ 已封柜、运输中两条随柜补记，不能出现两条「装入柜子」
      const justLoaded = await pm.statusLog.findMany({ where: { shipment: { trackingNo: c2 } }, orderBy: { changedAt: "asc" }, select: { toStatus: true, remark: true } });
      expect("开船后装进来：一条「装入柜子」（已装柜）+ 两条随柜补记", () => {
        assert.deepEqual(justLoaded.map((l: Row) => [l.toStatus, /^装入柜子 /.test(String(l.remark)), /随柜 .* 补记/.test(String(l.remark))]),
          [["loaded", true, false], ["loaded", false, true], ["departed", false, true]], JSON.stringify(justLoaded));
      });
      await pushAll(box.id, [["ARRIVED", "2026-09-13"]]);
      const bad: string[] = [];
      for (let i = 1; i <= 3; i++) { await undo(box.id); const x = await consistent(box.id, [c1, c2]); if (x) bad.push(`撤${i}：${x}`); }
      const lateLogs = await pm.statusLog.findMany({ where: { shipment: { trackingNo: c2 } }, select: { toStatus: true, remark: true } });
      const r = await push(box.id, "SEALED", "2026-08-25");
      expect("每步柜货一致；后装那票只剩「装入柜子」一条；重推封柜成功", () => {
        assert.deepEqual(bad, []);
        assert.equal(lateLogs.length, 1, JSON.stringify(lateLogs));
        assert.match(String(lateLogs[0].remark), /^装入柜子 /);
        assert.equal(r.status, 200, r.message);
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【6 9-15 形状：删「装入柜子」能删、客户顶上正常；连撤到装柜中自动放回它，每步客户轨迹都有当前状态】");
    try {
      const p = await seedShipment(); const box = await newBox(); const c = await load(box.id, p);
      await pushAll(box.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-09-13"], ["CUSTOMS", "2026-09-14"]]);
      const loadLog = (await timeline(p)).find((t) => t.trackingNo === c && String(t.remark).startsWith("装入柜子"));
      const d = await call("POST /staff/shipments/track/delete-log", STAFF, { logId: loadLog!.id });
      const top = (await timeline(p, "client"))[0];
      expect("删「装入柜子」200；客户最上面变成「清关中」", () => { assert.equal(d.status, 200, d.message); assert.equal(top.toStatus, "customsTH"); });
      const missing: string[] = [];
      for (let i = 1; i <= 4; i++) {
        const u = await undo(box.id);
        const st = await statusOf(c);
        const tl = await timeline(p, "client");
        if (u.status !== 200 || !tl.some((t) => t.toStatus === st)) missing.push(`撤${i}(${u.status}) 状态 ${st} 在客户轨迹里找不到`);
      }
      const restored = await pm.statusLog.findUnique({ where: { id: loadLog!.id } });
      expect("每步客户轨迹都有当前状态；撤到装柜中时原来那条「装入柜子」被原样放回", () => {
        assert.deepEqual(missing, []);
        assert.ok(restored, "没放回");
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【7 自动放回只认装柜时写的「装入柜子 本柜号」整号：写错柜号的、柜号撞开头的、推进记录「已封柜」、推柜子时备注里手填「装入柜子 本柜号」的都不放回】");
    try {
      const p = await seedShipment(); const box = await newBox(); const c = await load(box.id, p);
      await pushAll(box.id, [["SEALED", "2026-08-25"]]);
      const cs = await pm.shipment.findFirst({ where: { trackingNo: c, companyId: CO }, select: { id: true } });
      const wrongId = `sl_mnf_${Date.now()}_wrong_${P}`;
      await pm.statusLog.create({ data: { id: wrongId, companyId: CO, shipmentId: cs.id, operatorId: STAFF.userId, operatorRole: "staff", operatorName: STAFF.name, fromStatus: "loaded", toStatus: "loaded", remark: "装入柜子 WRONG123", changedAt: new Date("2026-09-30T00:00:00Z") } });
      await pushAll(box.id, [["IN_TRANSIT", "2026-09-01"]]);
      // 柜号撞开头：另一个柜号是本柜号后面多一位（线上真有一对柜号一个是另一个的开头）
      const prefixId = `sl_mnf_${Date.now()}_prefix_${P}`;
      await pm.statusLog.create({ data: { id: prefixId, companyId: CO, shipmentId: cs.id, operatorId: STAFF.userId, operatorRole: "staff", operatorName: STAFF.name, fromStatus: "loaded", toStatus: "loaded", remark: `装入柜子 ${box.no}9`, changedAt: new Date("2026-09-29T00:00:00Z") } });
      // 推柜子时员工在备注里手填了「装入柜子 本柜号」：备注一模一样，但不是装柜写的那条（id 不是 sl_mnf_），不能当它放回
      const fakeId = `sl_ctn_${Date.now()}_fake_${P}`;
      await pm.statusLog.create({ data: { id: fakeId, companyId: CO, shipmentId: cs.id, operatorId: STAFF.userId, operatorRole: "staff", operatorName: STAFF.name, fromStatus: "loaded", toStatus: "loaded", remark: `装入柜子 ${box.no}`, changedAt: new Date("2026-08-26T00:00:00Z") } });
      const logs = await timeline(p);
      const right = logs.find((t) => t.trackingNo === c && t.remark === `装入柜子 ${box.no}` && t.id !== fakeId);
      const sealed = logs.find((t) => t.trackingNo === c && t.toStatus === "loaded" && !String(t.remark).startsWith("装入柜子"));
      // 手填备注那条、撞开头那条最后删（放回时按最近删的优先：不认 id 会先挑中手填那条，只比开头会先挑中撞开头那条）
      for (const id of [right!.id, sealed!.id, wrongId, fakeId, prefixId]) {
        const r = await call("POST /staff/shipments/track/delete-log", STAFF, { logId: id });
        assert.equal(r.status, 200, `删 ${id} 失败 ${r.message}`);
      }
      await undo(box.id); await undo(box.id);
      const left = await pm.statusLog.findMany({ where: { shipmentId: cs.id }, select: { id: true } });
      expect("撤到装柜中只放回对的「装入柜子」这一条", () => {
        assert.deepEqual(left.map((l: Row) => l.id), [right!.id]);
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【8 删除存底：管理员按父单号查到子单删掉的记录；已撤销那一步不许恢复；员工不能恢复】");
    try {
      const p = await seedShipment(); const box = await newBox(); const c = await load(box.id, p);
      await pushAll(box.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"]]);
      const loadLog = (await timeline(p)).find((t) => t.trackingNo === c && String(t.remark).startsWith("装入柜子"));
      await must("POST /staff/shipments/track/delete-log", STAFF, { logId: loadLog!.id });
      const list = await call("GET /admin/shipments/track/deleted-logs", ADMIN, {}, { trackingNo: p });
      const item = (list.data?.items ?? []).find((i: Row) => i.log?.id === loadLog!.id);
      const staffTry = await call("POST /admin/shipments/track/restore-log", STAFF, { auditId: item?.auditId ?? "x" });
      expect("按父单号查到子单那条，写着谁删的；员工调恢复 403", () => {
        assert.equal(list.status, 200, list.message);
        assert.ok(item, JSON.stringify(list.data));
        assert.equal(item.deletedBy, STAFF.userId);
        assert.equal(staffTry.status, 403);
      });
      const ok1 = await call("POST /admin/shipments/track/restore-log", ADMIN, { auditId: item.auditId });
      const st = await statusOf(c);
      const again = await call("POST /admin/shipments/track/restore-log", ADMIN, { auditId: item.auditId });
      expect("管理员恢复 200、状态不变、重复恢复 409", () => { assert.equal(ok1.status, 200, ok1.message); assert.equal(st, "departed"); assert.equal(again.status, 409); });

      // 删「已开船」挡住了，换一条能删的记录来测「已撤销那一步不许恢复」：先推到港，删自环的重复记录没有，就造一条
      const cs = await pm.shipment.findFirst({ where: { trackingNo: c, companyId: CO }, select: { id: true } });
      const extraId = `sl_mnf_${Date.now()}_extra_${P}`;
      await pm.statusLog.create({ data: { id: extraId, companyId: CO, shipmentId: cs.id, operatorId: STAFF.userId, operatorRole: "staff", operatorName: STAFF.name, fromStatus: "departed", toStatus: "departed", remark: "重复的开船备注", changedAt: new Date("2026-09-02T00:00:00Z") } });
      await must("POST /staff/shipments/track/delete-log", STAFF, { logId: extraId });
      await undo(box.id);
      const list2 = await call("GET /admin/shipments/track/deleted-logs", ADMIN, {}, { trackingNo: c });
      const extra = (list2.data?.items ?? []).find((i: Row) => i.log?.id === extraId);
      const blocked = await call("POST /admin/shipments/track/restore-log", ADMIN, { auditId: extra?.auditId ?? "x" });
      expect("柜子已撤回封柜后，恢复「已开船」那条 409（这一步已经撤销了）", () => { assert.equal(blocked.status, 409, blocked.message); });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【9 撤销核对页面上看到的状态；撤销预览告诉员工会退到哪、谁不跟着退】");
    try {
      const p1 = await seedShipment(); const p2 = await seedShipment(); const box = await newBox();
      const c1 = await load(box.id, p1); const c2 = await load(box.id, p2);
      await pushAll(box.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"]]);
      await pm.shipment.update({ where: { trackingNo: c2 }, data: { currentStatus: "returned" } });
      const preview = await call("GET /admin/containers/status/undo-preview", ADMIN, {}, { id: box.id });
      const wrong = await undo(box.id, "ARRIVED");
      const ok = await undo(box.id, "IN_TRANSIT");
      expect("预览：退回已封柜、1 票跟着退、退回的那票列出来不动", () => {
        assert.equal(preview.status, 200, preview.message);
        assert.equal(preview.data.prevStatus, "SEALED");
        assert.equal(preview.data.revertCount, 1);
        assert.ok((preview.data.keep ?? []).some((k: Row) => k.trackingNo === c2), JSON.stringify(preview.data));
      });
      expect("expectStatus 不对 409、对 200", () => { assert.equal(wrong.status, 409); assert.equal(ok.status, 200, ok.message); });
      void c1;

      // 柜子状态被系统以外改过（直接改库），跟账本最后一笔对不上：预览和撤销都拒绝，什么都不动
      const p3 = await seedShipment(); const box3 = await newBox(); const c3 = await load(box3.id, p3);
      await pushAll(box3.id, [["SEALED", "2026-08-25"]]);
      // 撤封柜货的状态不变（已装柜→已装柜），预览不能说「1 票跟着退」
      const pvSealed = await call("GET /admin/containers/status/undo-preview", ADMIN, {}, { id: box3.id });
      expect("预览撤封柜：0 票跟着退（状态本来就没变）", () => { assert.equal(pvSealed.status, 200, pvSealed.message); assert.equal(pvSealed.data.revertCount, 0); });
      await pushAll(box3.id, [["IN_TRANSIT", "2026-09-01"]]);
      await pm.container.update({ where: { id: box3.id }, data: { currentStatus: "ARRIVED" } });
      const pv3 = await call("GET /admin/containers/status/undo-preview", ADMIN, {}, { id: box3.id });
      const u3 = await undo(box3.id);
      const after3 = { box: await boxStatus(box3.id), c3: await statusOf(c3), batches: await pm.containerPushBatch.count({ where: { containerId: box3.id } }) };
      expect("柜子状态跟账本对不上：预览、撤销都 409，柜子、货、账本都没动", () => {
        assert.equal(pv3.status, 409, pv3.message);
        assert.equal(u3.status, 409, u3.message);
        assert.deepEqual(after3, { box: "ARRIVED", c3: "departed", batches: 2 });
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【10 推柜子状态：柜里有退回的货跳过它，不挡整柜（已签收的货跳过见场景 4）】");
    try {
      const p1 = await seedShipment(); const p2 = await seedShipment(); const box = await newBox();
      const c1 = await load(box.id, p1); const c2 = await load(box.id, p2);
      await pushAll(box.id, [["SEALED", "2026-08-25"]]);
      await pm.shipment.update({ where: { trackingNo: c2 }, data: { currentStatus: "returned" } });
      const r = await push(box.id, "IN_TRANSIT", "2026-09-01");
      expect("退回的货跳过", () => {
        assert.equal(r.status, 200, r.message);
        assert.ok((r.data.skippedShipments ?? []).some((s: Row) => s.trackingNo === c2), JSON.stringify(r.data));
      });
      const s1 = await statusOf(c1); const s2 = await statusOf(c2);
      expect("没退回的那票到已开船，退回那票还是退回", () => { assert.equal(s1, "departed"); assert.equal(s2, "returned"); });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【11 上线前推过的老柜子（没有账本）：同一天 / 日期倒序撤销按流程顺序找上一步】");
    try {
      const p = await seedShipment(); const box = await newBox(); const c = await load(box.id, p);
      await pushAll(box.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-08-30"]]);
      if (pm.containerPushBatch) await pm.containerPushBatch.deleteMany({ where: { containerId: box.id } });
      const path: string[] = []; const bad: string[] = [];
      for (let i = 1; i <= 2; i++) { await undo(box.id); path.push((await boxStatus(box.id))!); const x = await consistent(box.id, [p, c]); if (x) bad.push(`撤${i}：${x}`); }
      expect("没有账本也按流程顺序退：到港→运输中→已封柜，柜货一致", () => {
        assert.deepEqual(path, ["IN_TRANSIT", "SEALED"]);
        assert.deepEqual(bad, []);
      });

      // 上线前推到运输中（没账本）、上线后推到港（有账本）、再后装一票：撤到港，后装那票退回「已开船」，不是「已装柜」
      const q1 = await seedShipment(); const q2 = await seedShipment(); const box2 = await newBox(); const d1 = await load(box2.id, q1);
      await pushAll(box2.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"]]);
      if (pm.containerPushBatch) await pm.containerPushBatch.deleteMany({ where: { containerId: box2.id } });
      await pushAll(box2.id, [["ARRIVED", "2026-09-13"]]);
      const d2 = await load(box2.id, q2);
      const u = await undo(box2.id);
      const mixed = { box: await boxStatus(box2.id), d1: await statusOf(d1), d2: await statusOf(d2) };
      expect("上线前后各推几步的柜子里后装的货：撤到港后跟柜子一起回到「已开船」", () => {
        assert.equal(u.status, 200, u.message);
        assert.deepEqual(mixed, { box: "IN_TRANSIT", d1: "departed", d2: "departed" });
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【12 员工删过的重复「已封柜」：那一步被整柜撤销后，管理员不能再恢复它（有账本 / 老柜子都挡）】");
    try {
      for (const legacy of [false, true]) {
        const p = await seedShipment(); const box = await newBox(); const c = await load(box.id, p);
        await pushAll(box.id, [["SEALED", "2026-08-25"]]);
        if (legacy && pm.containerPushBatch) await pm.containerPushBatch.deleteMany({ where: { containerId: box.id } });
        const sealed = (await timeline(p)).find((t) => t.trackingNo === c && String(t.id).startsWith("sl_ctn_") && t.toStatus === "loaded");
        const d = await call("POST /staff/shipments/track/delete-log", STAFF, { logId: sealed!.id });
        const u = await undo(box.id);
        const list = await call("GET /admin/shipments/track/deleted-logs", ADMIN, {}, { trackingNo: c });
        const item = (list.data?.items ?? []).find((i: Row) => i.log?.id === sealed!.id);
        const r = await call("POST /admin/shipments/track/restore-log", ADMIN, { auditId: item?.auditId ?? "x" });
        const back = await pm.statusLog.count({ where: { id: sealed!.id } });
        expect(`${legacy ? "老柜子" : "有账本"}：删重复「已封柜」200，撤回装柜中后恢复它 409，轨迹里没有它`, () => {
          assert.equal(d.status, 200, d.message);
          assert.equal(u.status, 200, u.message);
          assert.ok(item, JSON.stringify(list.data));
          assert.equal(r.status, 409, r.message);
          assert.match(r.message, /撤销/);
          assert.equal(back, 0);
        });
      }
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【13 后装货只在柜子有推进账本时多写补记：「封柜」按钮封柜再推开船、后装、连撤到底，后装那票只剩「装入柜子」；没账本的老柜子后装货照原来只写两条】");
    try {
      const p1 = await seedShipment(); const box = await newBox(); const c1 = await load(box.id, p1);
      await must("POST /staff/loading-manifests/seal", STAFF, {}, { id: box.id });
      await pushAll(box.id, [["IN_TRANSIT", "2026-09-01"]]);
      const p2 = await seedShipment(); const c2 = await load(box.id, p2);
      const u1 = await undo(box.id); const u2 = await undo(box.id);
      const left = (await timeline(p2)).filter((t) => t.trackingNo === c2);
      const b = await boxStatus(box.id); const s1 = await statusOf(c1); const s2 = await statusOf(c2);
      expect("封柜按钮封柜、再推开船、再后装一票：连撤两步回装柜中；后装那票只剩「装入柜子」一条，两票都是已装柜", () => {
        assert.equal(u1.status, 200, u1.message); assert.equal(u2.status, 200, u2.message);
        assert.equal(b, "LOADING");
        assert.deepEqual(left.filter((t) => String(t.id).startsWith("sl_mnf_")).map((t) => [t.toStatus, String(t.remark).startsWith("装入柜子")]), [["loaded", true]]);
        assert.equal(s1, "loaded"); assert.equal(s2, "loaded");
      });

      const p3 = await seedShipment(); const p4 = await seedShipment(); const box2 = await newBox(); await load(box2.id, p3);
      await pushAll(box2.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"]]);
      if (pm.containerPushBatch) await pm.containerPushBatch.deleteMany({ where: { containerId: box2.id } });
      const c4 = await load(box2.id, p4);
      const mnf = (await timeline(p4)).filter((t) => t.trackingNo === c4 && String(t.id).startsWith("sl_mnf_"));
      expect("没账本的老柜子后装货：一条「已封柜」补记 + 一条「装入柜子」（已开船），跟上线前一样", () => {
        assert.equal(mnf.length, 2, JSON.stringify(mnf.map((t) => [t.toStatus, t.remark])));
        const load4 = mnf.filter((t) => String(t.remark).startsWith("装入柜子"));
        assert.equal(load4.length, 1);
        assert.equal(load4[0].toStatus, "departed");
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【14 改运输方式：柜子走过另一种运输方式才有的步骤就不许改（Codex 第三批 P1-1）；撤回去只剩两边都有的步骤后能改，改完推、后装、撤都对得上】");
    try {
      const p = await seedShipment(); const box = await newBox(); const c = await load(box.id, p);
      await pushAll(box.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-09-13"], ["CUSTOMS", "2026-09-14"]]);
      const sw = await call("POST /staff/loading-manifests/transport-mode", STAFF, { id: box.id, transportMode: "land" });
      const mode1 = (await pm.container.findUnique({ where: { id: box.id }, select: { transportMode: true } }))?.transportMode;
      expect("走过「运输中」「已到港」、停在清关中的海运柜：改陆运被拒，还是海运", () => {
        assert.notEqual(sw.status, 200, sw.message);
        assert.match(sw.message, /运输中|已到港/);
        assert.equal(mode1, "sea");
      });
      // 时间表坏了 / 没了，推进账本里也记着走过的步骤，照样挡住
      const pB = await seedShipment(); const boxB = await newBox(); await load(boxB.id, pB);
      await pushAll(boxB.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-09-13"], ["CUSTOMS", "2026-09-14"]]);
      await pm.container.update({ where: { id: boxB.id }, data: { statusDates: null } });
      const swB = await call("POST /staff/loading-manifests/transport-mode", STAFF, { id: boxB.id, transportMode: "land" });
      expect("时间表清空的同样柜子：按推进账本照样拒绝改陆运", () => { assert.notEqual(swB.status, 200, swB.message); assert.match(swB.message, /运输中|已到港/); });

      // 上线前推的老柜子（Codex 第三批第 2 轮 P1）：没有时间表、没有账本、未标注运输方式。
      // 开船 / 到港日期是柜子自己身上的证据，只剩其中一样也挡住改陆运；只走过两边都有的步骤也要核对柜货
      const legacyBox = async (steps: Array<[string, string]>): Promise<{ id: string; nos: string[]; ships: string[] }> => {
        const pp = await seedShipment(); const bx = await newBox(); const cc = await load(bx.id, pp);
        await pushAll(bx.id, steps);
        await pm.containerPushBatch.deleteMany({ where: { containerId: bx.id } });
        await pm.container.update({ where: { id: bx.id }, data: { statusDates: null, transportMode: null } });
        const ids = (await pm.shipment.findMany({ where: { trackingNo: { in: [pp, cc] }, companyId: CO }, select: { id: true } })).map((x: Row) => x.id);
        return { id: bx.id, nos: [pp, cc], ships: ids };
      };
      const seaSteps: Array<[string, string]> = [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-09-13"], ["CUSTOMS", "2026-09-14"]];
      const onlyDeparture = await legacyBox(seaSteps);
      await pm.container.update({ where: { id: onlyDeparture.id }, data: { ata: null } });
      await pm.statusLog.deleteMany({ where: { shipmentId: { in: onlyDeparture.ships }, id: { startsWith: "sl_ctn_" } } });
      const onlyAta = await legacyBox(seaSteps);
      await pm.container.update({ where: { id: onlyAta.id }, data: { departureDate: null } });
      await pm.statusLog.deleteMany({ where: { shipmentId: { in: onlyAta.ships }, id: { startsWith: "sl_ctn_" } } });
      const sharedOnly = await legacyBox([["SEALED", "2026-08-25"], ["CUSTOMS", "2026-09-14"]]);
      const toLand = (id: string) => call("POST /staff/loading-manifests/transport-mode", STAFF, { id, transportMode: "land" });
      const toSea = (id: string) => call("POST /staff/loading-manifests/transport-mode", STAFF, { id, transportMode: "sea" });
      const rDep = await toLand(onlyDeparture.id); const rAta = await toLand(onlyAta.id); const rShared = await toLand(sharedOnly.id);
      expect("老柜子只剩开船日期 / 只剩到港日期：改陆运都被拒；只走过两边都有的步骤也不能把海运货标成陆运", () => {
        assert.notEqual(rDep.status, 200, `只剩开船日期：${rDep.message}`); assert.match(rDep.message, /运输中/);
        assert.notEqual(rAta.status, 200, `只剩到港日期：${rAta.message}`); assert.match(rAta.message, /已到港/);
        assert.equal(rShared.status, 409, rShared.message); assert.match(rShared.message, /海运运单/);
      });
      // 线上真有：陆运老柜子带着早年按海运推时写的开船日期。原样保存「陆运」不算改，不能被拦
      await pm.container.update({ where: { id: onlyDeparture.id }, data: { transportMode: "land" } });
      const rSame = await toLand(onlyDeparture.id);
      expect("陆运老柜子带开船日期：原样保存陆运 200（没改就不查）", () => { assert.equal(rSame.status, 200, rSame.message); });

      // 撤销以后开船日期没清掉的老柜子（Opus 第 6 轮复核报的）：柜子已经退回「已封柜」，还没开船，
      // 这时候改陆运不该被那个残留的开船日期拦住。柜子真的走到「运输中」之后（上面 onlyDeparture 那个停在清关中的）照样拦
      const staleDate = (await must("POST /staff/loading-manifests", STAFF, { warehouse: `${P}wh`, transportMode: "sea", containerNo: uniq("BOX") })).manifest.id;
      await pm.container.update({ where: { id: staleDate }, data: { currentStatus: "SEALED", statusDates: null, departureDate: new Date("2026-09-01T00:00:00Z") } });
      const rStale = await toLand(staleDate);
      const staleMode = (await pm.container.findUnique({ where: { id: staleDate }, select: { transportMode: true } }))?.transportMode;
      expect("撤回「已封柜」后开船日期还留着的老柜子：改陆运 200（柜子还没走到运输中）", () => {
        assert.equal(rStale.status, 200, rStale.message);
        assert.equal(staleMode, "land");
      });

      // 没标运输方式的柜子本来就按海运走，标成海运什么都不会变，柜里有陆运状态的货也不该拦（Opus 第 6 轮复核报的）；标陆运照样按规矩查
      const unlabeled = async (shipStatus: string): Promise<{ id: string; child: string }> => {
        const pp = await seedShipment();
        const bid = (await must("POST /staff/loading-manifests", STAFF, { warehouse: `${P}wh`, transportMode: "sea", containerNo: uniq("BOX") })).manifest.id;
        const cc = await load(bid, pp);
        await pushAll(bid, [["SEALED", "2026-08-25"]]);
        await pm.shipment.update({ where: { trackingNo: cc }, data: { currentStatus: shipStatus } });
        await pm.container.update({ where: { id: bid }, data: { transportMode: null } });
        return { id: bid, child: cc };
      };
      const unlabeledLandShip = await unlabeled("atPortCn");
      const rLabelSea = await toSea(unlabeledLandShip.id);
      const labeledMode = (await pm.container.findUnique({ where: { id: unlabeledLandShip.id }, select: { transportMode: true } }))?.transportMode;
      const unlabeledSeaShip = await unlabeled("departed");
      const rLabelLand = await toLand(unlabeledSeaShip.id);
      expect("没标运输方式的柜子：柜里有「到达凭祥口岸」的货也能标成海运；柜里有「已开船」的货标陆运照样被拒", () => {
        assert.equal(rLabelSea.status, 200, rLabelSea.message);
        assert.equal(labeledMode, "sea");
        assert.notEqual(rLabelLand.status, 200, rLabelLand.message);
        assert.match(rLabelLand.message, /已开船/);
      });

      // 老柜子只剩货的推进记录（sl_ctn_ 上没记是哪个柜推的，按时间猜归属两头都错 —— Codex 第三批第 3、4 轮）：
      // 改运输方式不再放行；直接造历史错柜，保留撤销那一刻核对，货要退回「已到港」（海运才有）而柜子现在是陆运 → 预览、撤销都不撤，什么都不动；改回海运再撤就正常
      const onlyLogs = await legacyBox(seaSteps);
      await pm.container.update({ where: { id: onlyLogs.id }, data: { departureDate: null, ata: null } });
      const logCount = () => pm.statusLog.count({ where: { shipmentId: { in: onlyLogs.ships }, id: { startsWith: "sl_ctn_" } } });
      const logsBefore = await logCount();
      const rLogs = await toLand(onlyLogs.id);
      await pm.container.update({ where: { id: onlyLogs.id }, data: { transportMode: "land" } }); // 模拟旧版留下的错配
      const pvLogs = await call("GET /admin/containers/status/undo-preview", ADMIN, {}, { id: onlyLogs.id });
      const uLogs = await undo(onlyLogs.id);
      const blockedState = { box: await boxStatus(onlyLogs.id), ships: await Promise.all(onlyLogs.nos.map((n) => statusOf(n))), logs: await logCount() };
      const rBack = await toSea(onlyLogs.id);
      const uLogs2 = await undo(onlyLogs.id);
      const backBad = await consistent(onlyLogs.id, onlyLogs.nos);
      expect("只剩货的推进记录：海运货改陆运被拒；模拟历史错柜，预览、撤销都 409 提示改回海运，柜子、货、推进记录都没动；改回海运再撤：柜子到港、货到港", () => {
        assert.equal(rLogs.status, 409, rLogs.message);
        assert.equal(pvLogs.status, 409, pvLogs.message); assert.match(pvLogs.message, /改回海运/);
        assert.equal(uLogs.status, 409, uLogs.message); assert.match(uLogs.message, /改回海运/);
        assert.deepEqual(blockedState, { box: "CUSTOMS", ships: ["customsTH", "customsTH"], logs: logsBefore });
        assert.equal(rBack.status, 200, rBack.message);
        assert.equal(uLogs2.status, 200, uLogs2.message);
        assert.equal(backBad, "");
      });

      // 有账本的柜子也核：柜子只走过两边都有的步骤（旧版能改陆运），但柜里一票货是单独到了「已到港」时跟着推的，撤销要把它退回「已到港」
      const pL = await seedShipment(); const boxL = await newBox(); const cL = await load(boxL.id, pL);
      await pushAll(boxL.id, [["SEALED", "2026-08-25"]]);
      await pm.shipment.update({ where: { trackingNo: cL }, data: { currentStatus: "arrivedPort" } });
      await pushAll(boxL.id, [["CUSTOMS", "2026-09-14"]]);
      const rL = await toLand(boxL.id);
      await pm.container.update({ where: { id: boxL.id }, data: { transportMode: "land" } }); // 模拟旧版留下的错配
      const pvL = await call("GET /admin/containers/status/undo-preview", ADMIN, {}, { id: boxL.id });
      const uL = await undo(boxL.id);
      const stateL = { box: await boxStatus(boxL.id), c: await statusOf(cL), batches: await pm.containerPushBatch.count({ where: { containerId: boxL.id } }) };
      expect("有账本、货要退回海运才有的「已到港」而柜子已改陆运：预览、撤销 409，柜子、货、账本都没动", () => {
        assert.equal(rL.status, 409, rL.message);
        assert.equal(pvL.status, 409, pvL.message);
        assert.equal(uL.status, 409, uL.message); assert.match(uL.message, /改回海运/);
        assert.deepEqual(stateL, { box: "CUSTOMS", c: "customsTH", batches: 2 });
      });

      // 先撤销、后改运输方式（Codex 第三批第 5 轮）：撤销把一票货退回「已到港」（海运才有），柜子回到已封柜；
      // 这时改陆运，柜子和货就在两条流程里了 → 看柜里货现在的状态，不许改。陆运柜里货在「到达凭祥口岸」改海运同理
      const hazard = async (mode: "sea" | "land", aheadStatus: string): Promise<{ id: string; child: string }> => {
        const pp = await seedShipment();
        const s0 = await pm.shipment.findFirst({ where: { trackingNo: pp, companyId: CO }, select: { id: true, orderId: true } });
        await pm.order.update({ where: { id: s0.orderId }, data: { transportMode: mode } });
        await pm.shipment.update({ where: { id: s0.id }, data: { transportMode: mode } });
        const bid = (await must("POST /staff/loading-manifests", STAFF, { warehouse: `${P}wh`, transportMode: mode, containerNo: uniq("BOX") })).manifest.id;
        const cc = await load(bid, pp);
        await pushAll(bid, [["SEALED", "2026-08-25"]]);
        await pm.shipment.update({ where: { trackingNo: cc }, data: { currentStatus: aheadStatus } });
        await pushAll(bid, [["CUSTOMS", "2026-09-14"]]);
        const uu = await undo(bid);
        assert.equal(uu.status, 200, uu.message);
        return { id: bid, child: cc };
      };
      const hzSea = await hazard("sea", "arrivedPort");
      const swHzSea = await toLand(hzSea.id);
      const hzLand = await hazard("land", "atPortCn");
      const swHzLand = await toSea(hzLand.id);
      const hzState = {
        sea: { mode: (await pm.container.findUnique({ where: { id: hzSea.id }, select: { transportMode: true } }))?.transportMode, ship: await statusOf(hzSea.child) },
        land: { mode: (await pm.container.findUnique({ where: { id: hzLand.id }, select: { transportMode: true } }))?.transportMode, ship: await statusOf(hzLand.child) },
      };
      expect("撤销后柜里货停在「已到港」：改陆运被拒；陆运柜里货停在「到达凭祥口岸」：改海运被拒；运输方式和货都没动", () => {
        assert.notEqual(swHzSea.status, 200, swHzSea.message); assert.match(swHzSea.message, /已到港/);
        assert.notEqual(swHzLand.status, 200, swHzLand.message); assert.match(swHzLand.message, /凭祥/);
        assert.deepEqual(hzState, { sea: { mode: "sea", ship: "arrivedPort" }, land: { mode: "land", ship: "atPortCn" } });
      });

      // 柜子自己要退到对方流程才有的步骤（直接改库造出来的乱数据：陆运柜的时间表 / 账本里有「已到港」）：不撤，什么都不动
      const mixLegacy = await legacyBox(seaSteps);
      await pm.statusLog.deleteMany({ where: { shipmentId: { in: mixLegacy.ships }, id: { startsWith: "sl_ctn_" } } });
      await pm.container.update({ where: { id: mixLegacy.id }, data: { transportMode: "land", statusDates: JSON.stringify({ SEALED: "2026-08-25T00:00:00.000Z", ARRIVED: "2026-09-13T00:00:00.000Z", CUSTOMS: "2026-09-14T00:00:00.000Z" }) } });
      const uMixLegacy = await undo(mixLegacy.id);
      const pMixL = await seedShipment(); const mixLedger = await newBox(); await load(mixLedger.id, pMixL);
      await pushAll(mixLedger.id, seaSteps);
      // 货先卸掉（直接删装柜关系），只剩柜子自己要退到「已到港」这一条对不上
      await pm.shipmentContainerItem.deleteMany({ where: { containerId: mixLedger.id } });
      await pm.container.update({ where: { id: mixLedger.id }, data: { transportMode: "land" } });
      const uMixLedger = await undo(mixLedger.id);
      const mixState = { legacy: await boxStatus(mixLegacy.id), ledger: await boxStatus(mixLedger.id) };
      expect("陆运柜要退回「已到港」（老柜子按时间表 / 有账本按账本）：撤销都 409，柜子不动", () => {
        assert.equal(uMixLegacy.status, 409, uMixLegacy.message); assert.match(uMixLegacy.message, /已到港/);
        assert.equal(uMixLedger.status, 409, uMixLedger.message); assert.match(uMixLedger.message, /已到港/);
        assert.deepEqual(mixState, { legacy: "CUSTOMS", ledger: "CUSTOMS" });
      });
      // 改运输方式功能出现之前就乱了的老柜子：标着陆运、却停在海运才有的「已到港」（线上真有标陆运停在「运输中」的）。
      // 当前状态本身就不在自己流程里，这道核对不管，照原来的老路子撤
      const odd = await legacyBox([["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-09-13"]]);
      await pm.container.update({ where: { id: odd.id }, data: { transportMode: "land" } });
      const uOdd = await undo(odd.id);
      const oddBox = await boxStatus(odd.id);
      expect("标陆运却停在「已到港」的乱数据老柜子：照原来撤一步到「运输中」", () => { assert.equal(uOdd.status, 200, uOdd.message); assert.equal(oddBox, "IN_TRANSIT"); });

      // 货带着别的柜的推进记录挪进来（Codex 第三批第 3 轮 P2，线上 1 个柜子有这种形状）：遗留整票用同一个运单从柜 A 挪进柜 B，
      // 柜 A 推过「运输中」。立刻挪、不改装柜时间，柜 B 自己只封过柜，改陆运 200
      const pOld = await seedShipment(); const boxA = await newBox(); const moved = await load(boxA.id, pOld);
      await pushAll(boxA.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"]]);
      const movedId = (await pm.shipment.findFirst({ where: { trackingNo: moved, companyId: CO }, select: { id: true } })).id;
      const boxB2 = await newBox();
      await pm.shipmentContainerItem.deleteMany({ where: { containerId: boxA.id, shipmentId: movedId } });
      await pm.shipmentContainerItem.create({ data: { id: `sci_moved_${P}`, containerId: boxB2.id, shipmentId: movedId, loadedVolumeM3: 0.2, loadedPieceCount: 1 } });
      await pm.container.update({ where: { id: boxB2.id }, data: { currentStatus: "SEALED", statusDates: null, transportMode: "sea" } });
      // 货现在的状态跟柜 B 一致（已装柜，两边都有）；它还停在「已开船」的话会被上面「货现在的状态」那道拦住，那是对的
      await pm.shipment.update({ where: { id: movedId }, data: { currentStatus: "loaded" } });
      // 直接造历史数据：运单已核实为陆运，允许把 B 纠正为陆运，不能拿 A 的推进记录误拦。
      async function seedLegacyLandShipment(parent: string) {
        const orderId = P + "o_" + parent;
        await pm.order.update({ where: { id: orderId }, data: { transportMode: "land" } });
        await pm.shipment.updateMany({ where: { companyId: CO, orderId }, data: { transportMode: "land" } });
      }
      await seedLegacyLandShipment(pOld);
      const rMoved = await toLand(boxB2.id);
      expect("货带着柜 A 的「运输中」记录立刻挪进只封过柜的柜 B、货现在是已装柜：柜 B 改陆运 200", () => { assert.equal(rMoved.status, 200, rMoved.message); });
      for (let i = 0; i < 3; i++) await undo(box.id);
      const blockedSwitch = await toLand(box.id);
      expect("撤回已封柜后仍不能将海运货改装陆运", () => { assert.equal(blockedSwitch.status, 409, blockedSwitch.message); });
      await seedLegacyLandShipment(p);
      const sw2 = await call("POST /staff/loading-manifests/transport-mode", STAFF, { id: box.id, transportMode: "land" });
      const r = await push(box.id, "AT_PORT_CN", "2026-08-27");
      const p2 = await seedShipment(3, "land"); const c2 = await load(box.id, p2);
      const u = await undo(box.id);
      const after = { box: await boxStatus(box.id), c: await statusOf(c), c2: await statusOf(c2), mode: (await pm.container.findUnique({ where: { id: box.id }, select: { transportMode: true } }))?.transportMode };
      expect("柜内全部为陆运后改陆运 200；推到达凭祥口岸、后装一票、撤一步：柜子已封柜、两票都是已装柜、还是陆运", () => {
        assert.equal(sw2.status, 200, sw2.message);
        assert.equal(r.status, 200, r.message);
        assert.equal(u.status, 200, u.message);
        assert.deepEqual(after, { box: "SEALED", c: "loaded", c2: "loaded", mode: "land" });
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【15 恢复删过的记录：老数据运单没填运输方式、订单后来改成陆运，撤回已装柜后不能把「已开船」的重复记录恢复回来（Codex 第三批 P1-2）】");
    try {
      const p = await seedShipment(); const box = await newBox(); const c = await load(box.id, p);
      await pushAll(box.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"]]);
      const cs = await pm.shipment.findFirst({ where: { trackingNo: c, companyId: CO }, select: { id: true, orderId: true } });
      const dupId = `sl_mnf_${Date.now()}_dup_${P}`;
      await pm.statusLog.create({ data: { id: dupId, companyId: CO, shipmentId: cs.id, operatorId: STAFF.userId, operatorRole: "staff", operatorName: STAFF.name, fromStatus: "departed", toStatus: "departed", remark: "重复的开船记录", changedAt: new Date("2026-09-02T00:00:00Z") } });
      await must("POST /staff/shipments/track/delete-log", STAFF, { logId: dupId });
      await pm.shipment.updateMany({ where: { trackingNo: { in: [p, c] }, companyId: CO }, data: { transportMode: null } });
      await pm.order.update({ where: { id: cs.orderId }, data: { transportMode: "land" } });
      const u = await undo(box.id);
      const list = await call("GET /admin/shipments/track/deleted-logs", ADMIN, {}, { trackingNo: p });
      const item = (list.data?.items ?? []).find((i: Row) => i.log?.id === dupId);
      const r = await call("POST /admin/shipments/track/restore-log", ADMIN, { auditId: item?.auditId ?? "x" });
      const back = await pm.statusLog.count({ where: { id: dupId } });
      const st = await statusOf(c);
      expect("撤回已装柜后恢复「已开船」重复记录 409，记录没放回，货还是已装柜", () => {
        assert.equal(u.status, 200, u.message);
        assert.ok(item, JSON.stringify(list.data));
        assert.equal(r.status, 409, r.message);
        assert.equal(back, 0);
        assert.equal(st, "loaded");
      });
      // 货现在是陆运才有的「到达凭祥口岸」，记录是海运才有的「已开船」：两条流程都比不出先后，不许恢复
      await pm.shipment.update({ where: { id: cs.id }, data: { currentStatus: "atPortCn" } });
      const r2 = await call("POST /admin/shipments/track/restore-log", ADMIN, { auditId: item?.auditId ?? "x" });
      const back2 = await pm.statusLog.count({ where: { id: dupId } });
      expect("记录「已开船」、货「到达凭祥口岸」比不出先后：恢复 409，记录没放回", () => {
        assert.equal(r2.status, 409, r2.message);
        assert.match(r2.message, /比不出先后/);
        assert.equal(back2, 0);
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【16 管理员「删过的记录」：运单号改了按新号也查得到；超过 200 条全列出来并给总数（Codex 第三批 P2-1）】");
    try {
      const p = await seedShipment();
      const s = await pm.shipment.findFirst({ where: { trackingNo: p, companyId: CO }, select: { id: true } });
      const dupId = `sl_new_${Date.now()}_dup_${P}`;
      await pm.statusLog.create({ data: { id: dupId, companyId: CO, shipmentId: s.id, operatorId: STAFF.userId, operatorRole: "staff", operatorName: STAFF.name, fromStatus: "created", toStatus: "inWarehouseCN", remark: "重复的入库记录", changedAt: new Date("2026-08-20T03:00:00Z") } });
      await must("POST /staff/shipments/track/delete-log", STAFF, { logId: dupId });
      const newNo = `${p}X`;
      await pm.shipment.update({ where: { id: s.id }, data: { trackingNo: newNo } });
      const byNew = await call("GET /admin/shipments/track/deleted-logs", ADMIN, {}, { trackingNo: newNo });
      await pm.auditLog.createMany({ data: Array.from({ length: 205 }, (_, i) => ({
        companyId: CO, actorId: STAFF.userId, actorRole: "staff", action: "DELETE", resourceType: "StatusLog", resourceId: `sl_new_bulk${i}_${P}`,
        beforeJson: JSON.stringify({ id: `sl_new_bulk${i}_${P}`, companyId: CO, shipmentId: s.id, operatorId: STAFF.userId, operatorRole: "staff", operatorName: STAFF.name, fromStatus: "created", toStatus: "inWarehouseCN", remark: "批量", nextStop: null, changedAt: "2026-08-20T03:00:00.000Z", trackingNo: newNo }),
        remark: `删除物流轨迹 ${newNo}`,
      })) });
      const all = await call("GET /admin/shipments/track/deleted-logs", ADMIN, {}, { trackingNo: newNo });
      expect("改号后按新号查到那 1 条；再存 205 条后 206 条全列出来、总数 206", () => {
        assert.equal(byNew.status, 200, byNew.message);
        assert.deepEqual((byNew.data?.items ?? []).map((i: Row) => i.log?.id), [dupId]);
        assert.equal(all.status, 200, all.message);
        assert.equal(all.data.items.length, 206);
        assert.equal(all.data.total, 206);
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【17 陆运柜里有「预约派送」的货：推前面的步骤跳过它，不挡整柜（Codex 第三批 P2-2）】");
    try {
      const p1 = await seedShipment(); const p2 = await seedShipment();
      for (const t of [p1, p2]) {
        const s = await pm.shipment.findFirst({ where: { trackingNo: t, companyId: CO }, select: { id: true, orderId: true } });
        await pm.order.update({ where: { id: s.orderId }, data: { transportMode: "land" } });
        await pm.shipment.update({ where: { id: s.id }, data: { transportMode: "land" } });
      }
      const boxId = (await must("POST /staff/loading-manifests", STAFF, { warehouse: `${P}wh`, transportMode: "land", containerNo: uniq("BOX") })).manifest.id;
      const c1 = await load(boxId, p1); const c2 = await load(boxId, p2);
      await pushAll(boxId, [["SEALED", "2026-08-25"]]);
      await pm.shipment.update({ where: { trackingNo: c2 }, data: { currentStatus: "deliveryBooked" } });
      const r = await push(boxId, "AT_PORT_CN", "2026-08-27");
      const s1 = await statusOf(c1); const s2 = await statusOf(c2);
      expect("推到达凭祥口岸 200；预约派送那票跳过并列出，另一票到口岸", () => {
        assert.equal(r.status, 200, r.message);
        assert.ok((r.data?.skippedShipments ?? []).some((x: Row) => x.trackingNo === c2), JSON.stringify(r.data));
        assert.equal(s1, "atPortCn");
        assert.equal(s2, "deliveryBooked");
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【18 改状态填时间（2026-10-14 老板：默认现在、可以改，常差一两天）：北京时间带时分照填进柜子、轨迹、账本；只给日期的老写法照旧；不填 = 现在；将来 / 乱填 400 一个字不动；详情给出当前这一步的时间】");
    try {
      const t18 = await seedShipment(2);
      const box18 = await newBox();
      const child18 = await load(box18.id, t18);
      const bj = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 16); // 北京时间「2026-10-14T15:30」
      const box = async () => pm.container.findUnique({ where: { id: box18.id }, select: { currentStatus: true, statusDates: true, departureDate: true } });
      const lastBatch = async () => pm.containerPushBatch.findFirst({ where: { containerId: box18.id }, orderBy: { seq: "desc" }, select: { changedAt: true, toContainerStatus: true } });
      const childLogAt = async (at: string) => pm.statusLog.count({ where: { companyId: CO, shipment: { trackingNo: child18 }, changedAt: new Date(at) } });

      const r1 = await push(box18.id, "SEALED", "2026-10-10T14:30");
      const b1 = await box();
      expect("带时分的北京时间照填：北京 10-10 14:30 → 柜子记 UTC 06:30（轨迹里显示 10-10 14:30）", () => {
        assert.equal(r1.status, 200, r1.message);
        assert.equal(JSON.parse(b1.statusDates ?? "{}").SEALED, "2026-10-10T06:30:00.000Z");
      });
      const batch1 = await lastBatch();
      const log1 = await childLogAt("2026-10-10T06:30:00.000Z");
      expect("推进账本和这票的轨迹也是这个时间", () => {
        assert.equal(batch1?.changedAt.toISOString(), "2026-10-10T06:30:00.000Z");
        assert.ok(log1 >= 1, "这票没有 10-10 06:30Z 的轨迹");
      });
      const d1 = await must("GET /staff/loading-manifests/detail", STAFF, {}, { id: box18.id });
      expect("详情给出当前这一步（已封柜）的时间", () => assert.equal(d1.statusChangedAt, "2026-10-10T06:30:00.000Z"));

      const r2 = await push(box18.id, "IN_TRANSIT", "2026-10-11 09:05");
      const b2 = await box();
      expect("日期和时分之间用空格也认；开船时间跟着填", () => {
        assert.equal(r2.status, 200, r2.message);
        assert.equal(JSON.parse(b2.statusDates ?? "{}").IN_TRANSIT, "2026-10-11T01:05:00.000Z");
        assert.equal(b2.departureDate?.toISOString(), "2026-10-11T01:05:00.000Z");
      });

      // 将来、乱填、不是字符串：400，柜子、时间表、账本、轨迹一个字不动（Codex 10-14 第 1 轮：原来只看了状态）
      const snapshot = async () => JSON.stringify({
        box: await pm.container.findUnique({ where: { id: box18.id }, select: { currentStatus: true, statusDates: true, departureDate: true, ata: true, updatedAt: true } }),
        batches: await pm.containerPushBatch.count({ where: { containerId: box18.id } }),
        logs: await pm.statusLog.count({ where: { companyId: CO, shipment: { trackingNo: child18 } } }),
      });
      const before3 = await snapshot();
      const future: unknown[] = [bj(Date.now() + 60 * 60_000), bj(Date.now() + 26 * 3600_000).slice(0, 10), "2026-10-10T24:00", "2026-10-10T14:60", "2026-02-30T10:00",
        "2026-10-10T1:00", "2026-10-10T14:30:60", "2026/10/10 14:30", 1760000000000, ["2026-10-10"], { date: "2026-10-10" }, true];
      const bad: Array<[string, number]> = [];
      for (const date of future) bad.push([JSON.stringify(date), (await call("POST /admin/containers/status", ADMIN, { id: box18.id, toStatus: "ARRIVED", date })).status]);
      const after3 = await snapshot();
      expect("填成将来（1 小时后、明天的日期）、乱填（24 点、60 分、60 秒、2 月 30、少位数、斜杠）、不是字符串（数字、数组、对象、true）→ 400，柜子 / 时间表 / 账本 / 轨迹一个字不动", () => {
        for (const [date, status] of bad) assert.equal(status, 400, `${date} 没被拦，拿到 ${status}`);
        assert.equal(after3, before3);
      });

      // 电脑时钟快几分钟：5 分钟后还收
      const r4 = await push(box18.id, "ARRIVED", bj(Date.now() + 5 * 60_000));
      expect("比现在晚 5 分钟以内照收（员工电脑时钟可能快一点）", () => assert.equal(r4.status, 200, r4.message));

      // 老写法：只给日期 → 那天 0 点（服务器时区，线上 UTC）；北京今天的日期不算将来
      const r45 = await push(box18.id, "CUSTOMS_INSPECT_TH", "2026-10-12T20:15:45");
      const b45 = await box();
      expect("带秒的也认，秒丢掉（北京 10-12 20:15:45 → UTC 12:15:00）", () => {
        assert.equal(r45.status, 200, r45.message);
        assert.equal(JSON.parse(b45.statusDates ?? "{}").CUSTOMS_INSPECT_TH, "2026-10-12T12:15:00.000Z");
      });
      const r5 = await push(box18.id, "CUSTOMS", "2026-10-12");
      const today = bj(Date.now()).slice(0, 10);
      const r6 = await push(box18.id, "CUSTOMS_CLEARED", today);
      const b5 = await box();
      expect("只给日期的老写法照旧记那天 0 点；北京今天的日期照收", () => {
        assert.equal(r5.status, 200, r5.message);
        assert.equal(JSON.parse(b5.statusDates ?? "{}").CUSTOMS, new Date("2026-10-12T00:00:00").toISOString());
        assert.equal(r6.status, 200, r6.message);
      });

      // 不填 = 现在
      const before = Date.now();
      const r7 = await push(box18.id, "IN_WAREHOUSE_TH");
      const b7 = await box();
      const at7 = Date.parse(JSON.parse(b7.statusDates ?? "{}").IN_WAREHOUSE_TH ?? "");
      expect("不填时间 = 现在", () => {
        assert.equal(r7.status, 200, r7.message);
        assert.ok(at7 >= before - 1000 && at7 <= Date.now() + 1000, `记的是 ${new Date(at7).toISOString()}`);
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【19 带上页面看到的柜子状态（expectStatus，2026-10-14 Codex 第 5 轮）：对不上就 409 一个字不写 —— 页面超时后其实已经推上去、员工再点一次不会多一条；同状态续写照旧】");
    try {
      const t19 = await seedShipment(1);
      const box19 = await newBox();
      const child19 = await load(box19.id, t19);
      const snap19 = async () => JSON.stringify({
        box: await pm.container.findUnique({ where: { id: box19.id }, select: { currentStatus: true, statusDates: true, departureDate: true, updatedAt: true } }),
        batches: await pm.containerPushBatch.count({ where: { containerId: box19.id } }),
        logs: await pm.statusLog.count({ where: { companyId: CO, shipment: { trackingNo: child19 } } }),
      });
      const req = { id: box19.id, toStatus: "SEALED", expectStatus: "LOADING", date: "2026-10-12T09:00" };
      const first = await call("POST /admin/containers/status", ADMIN, req);
      const afterFirst = await snap19();
      const retry = await call("POST /admin/containers/status", ADMIN, req); // 页面超时后员工又点了一次，原样再发
      const afterRetry = await snap19();
      expect("第一次推上去；同一个请求再发（页面看到的还是装柜中）→ 409，柜子 / 账本 / 轨迹一个字不多", () => {
        assert.equal(first.status, 200, first.message);
        assert.equal(retry.status, 409, `重发没被拦：${retry.status} ${retry.message}`);
        assert.match(String(retry.message), /现在是「已封柜」.*页面上看到的「装柜中」/);
        assert.equal(afterRetry, afterFirst);
      });
      const same = await call("POST /admin/containers/status", ADMIN, { id: box19.id, toStatus: "SEALED", expectStatus: "SEALED", remark: "补一句" });
      const next = await call("POST /admin/containers/status", ADMIN, { id: box19.id, toStatus: "IN_TRANSIT", expectStatus: "SEALED" });
      const noExpect = await call("POST /admin/containers/status", ADMIN, { id: box19.id, toStatus: "ARRIVED" });
      expect("页面看到的跟柜子一样：同状态续写、往前推都照旧；不带 expectStatus 的老写法照旧", () => {
        assert.equal(same.status, 200, same.message);
        assert.equal(next.status, 200, next.message);
        assert.equal(noExpect.status, 200, noExpect.message);
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }

    console.log("\n【20 撤销预览给的记号（undoToken，2027-01-02 装柜管理撤销 Codex 第 3 轮）：预览之后别人撤了又推回同一个状态 —— 带旧记号撤 409 一个字不动，重新预览拿新记号才撤；没账本的老柜子同理；进门核对完、加锁之前那一下被改也挡；不带记号的老页面照旧】");
    try {
      const undoTok = (boxId: string, expectStatus: string, undoToken: unknown) =>
        call("POST /admin/containers/status/undo", ADMIN, { id: boxId, expectStatus, undoToken });
      const preview = (boxId: string) => call("GET /admin/containers/status/undo-preview", ADMIN, {}, { id: boxId });
      const snap = async (boxId: string, nos: string[]) => ({
        box: await boxStatus(boxId),
        ships: await Promise.all(nos.map((n) => statusOf(n))),
        batches: await pm.containerPushBatch.count({ where: { containerId: boxId } }),
        logs: await pm.statusLog.count({ where: { companyId: CO, shipment: { trackingNo: { in: nos } } } }),
        dates: (await pm.container.findUnique({ where: { id: boxId }, select: { statusDates: true } }))?.statusDates ?? null,
        logIds: (await pm.statusLog.findMany({ where: { companyId: CO, shipment: { trackingNo: { in: nos } } }, select: { id: true }, orderBy: { id: "asc" } })).map((x: Row) => x.id),
        batchIds: (await pm.containerPushBatch.findMany({ where: { containerId: boxId }, select: { id: true }, orderBy: { seq: "asc" } })).map((x: Row) => x.id),
        when: await pm.container.findUnique({ where: { id: boxId }, select: { departureDate: true, ata: true, sealedAt: true } }).then((c: Row) => [c?.departureDate?.toISOString() ?? null, c?.ata?.toISOString() ?? null, c?.sealedAt?.toISOString() ?? null]),
      });
      /** 上线前推的老柜子：正常推几步再把账本删掉（时间表、运输方式留着，老柜子撤销就按这两样找上一步） */
      const legacyAt = async (steps: Array<[string, string]>) => {
        const pp = await seedShipment(); const bx = await newBox(); const cc = await load(bx.id, pp);
        await pushAll(bx.id, steps);
        await pm.containerPushBatch.deleteMany({ where: { containerId: bx.id } });
        return { id: bx.id, nos: [pp, cc] };
      };
      /** 下一次开事务（撤销加锁那一下）之前先做 fn —— 模拟「进门核对完记号、还没加锁」时别人动了柜子。返回 fn 真跑过没有 */
      const beforeNextTx = (fn: () => Promise<unknown>) => {
        const own = Object.prototype.hasOwnProperty.call(pm, "$transaction");
        const real = pm.$transaction;
        const restore = () => { if (own) pm.$transaction = real; else delete pm.$transaction; };
        let ran = false;
        pm.$transaction = async (...args: any[]) => {
          restore();
          ran = true;
          await fn();
          return real.apply(pm, args);
        };
        return () => { restore(); return ran; };
      };
      const sea3: Array<[string, string]> = [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"], ["ARRIVED", "2026-09-13"]];

      // ① 有账本：已封柜 → 运输中。甲点撤销，预览说「退回已封柜」；乙撤了这一步、又推延迟开船、运输中 —— 状态又是运输中
      const p1 = await seedShipment(); const box1 = await newBox(); const c1 = await load(box1.id, p1);
      await pushAll(box1.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"]]);
      const pv1 = await preview(box1.id);
      const byOther = await undo(box1.id, "IN_TRANSIT");
      await pushAll(box1.id, [["DELAY_DEPARTED", "2026-09-02"], ["IN_TRANSIT", "2026-09-03"]]);
      const before1 = await snap(box1.id, [p1, c1]);
      const stale1 = await undoTok(box1.id, "IN_TRANSIT", pv1.data?.undoToken);
      const after1 = await snap(box1.id, [p1, c1]);
      const pv1b = await preview(box1.id);
      const fresh1 = await undoTok(box1.id, "IN_TRANSIT", pv1b.data?.undoToken);
      const box1Now = await boxStatus(box1.id);
      expect("有账本：别人撤了又推回运输中，带旧记号撤 409、柜子 / 货 / 账本 / 轨迹 / 时间表一个没动；重新预览说退回延迟开船，带新记号撤 200、柜子延迟开船", () => {
        assert.equal(pv1.status, 200, pv1.message);
        assert.equal(pv1.data.prevStatus, "SEALED");
        assert.match(String(pv1.data.undoToken), /^ledger:cpb_/);
        assert.equal(byOther.status, 200, byOther.message);
        assert.equal(stale1.status, 409, stale1.message);
        assert.match(stale1.message, /记录刚刚变了/);
        assert.deepEqual(after1, before1);
        assert.equal(pv1b.status, 200, pv1b.message);
        assert.equal(pv1b.data.prevStatus, "DELAY_DEPARTED");
        assert.notEqual(pv1b.data.undoToken, pv1.data.undoToken);
        assert.equal(fresh1.status, 200, fresh1.message);
        assert.equal(fresh1.data.currentStatus, "DELAY_DEPARTED");
        assert.equal(box1Now, "DELAY_DEPARTED");
      });

      // ② 老柜子：预览是 legacy 记号；别人在这个柜上同状态续写了一句（记进账本、时间表这一格也更新）—— 柜子还是已到港，可已经不是预览认的那一步
      const l2 = await legacyAt(sea3);
      const pv2 = await preview(l2.id);
      const rSame = await push(l2.id, "ARRIVED");
      const before2 = await snap(l2.id, l2.nos);
      const stale2 = await undoTok(l2.id, "ARRIVED", pv2.data?.undoToken);
      const after2 = await snap(l2.id, l2.nos);
      expect("老柜子：预览给 legacy 记号（退回运输中）；别人同状态续写了一笔，带旧记号撤 409、一个没动", () => {
        assert.equal(pv2.status, 200, pv2.message);
        assert.equal(pv2.data.mode, "legacy");
        assert.equal(pv2.data.prevStatus, "IN_TRANSIT");
        assert.match(String(pv2.data.undoToken), /^legacy:[0-9a-f]{32}$/);
        assert.equal(rSame.status, 200, rSame.message);
        assert.equal(stale2.status, 409, stale2.message);
        assert.match(stale2.message, /记录刚刚变了/);
        assert.deepEqual(after2, before2);
      });

      // ③ 老柜子，预览之后时间表变了（直接改库模拟；状态没变、还是没账本）→ 带旧记号撤 409；重新预览、带新记号撤 200，退回运输中
      const l3 = await legacyAt(sea3);
      const pv3 = await preview(l3.id);
      const d3 = JSON.parse((await pm.container.findUnique({ where: { id: l3.id }, select: { statusDates: true } })).statusDates);
      d3.SEALED = "2026-08-24T00:00:00.000Z";
      await pm.container.update({ where: { id: l3.id }, data: { statusDates: JSON.stringify(d3) } });
      const before3 = await snap(l3.id, l3.nos);
      const stale3 = await undoTok(l3.id, "ARRIVED", pv3.data?.undoToken);
      const after3 = await snap(l3.id, l3.nos);
      const pv3b = await preview(l3.id);
      const fresh3 = await undoTok(l3.id, "ARRIVED", pv3b.data?.undoToken);
      const l3Now = await boxStatus(l3.id);
      expect("老柜子：预览之后时间表变了，带旧记号撤 409、一个没动；重新预览带新记号撤 200，柜子退回运输中", () => {
        assert.equal(stale3.status, 409, stale3.message);
        assert.deepEqual(after3, before3);
        assert.equal(pv3b.data.mode, "legacy");
        assert.notEqual(pv3b.data.undoToken, pv3.data.undoToken);
        assert.equal(fresh3.status, 200, fresh3.message);
        assert.equal(l3Now, "IN_TRANSIT");
      });

      // ④ 进门核对记号时还对得上，加锁之前那一下别人撤了又推回来（有账本）：锁里也核出来，不撤，409（第 5 轮审查 Codex 5：原来锁里这句默认 400）
      const p4 = await seedShipment(); const box4 = await newBox(); const c4 = await load(box4.id, p4);
      await pushAll(box4.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"]]);
      const pv4 = await preview(box4.id);
      const done4 = beforeNextTx(async () => { await undo(box4.id, "IN_TRANSIT"); await pushAll(box4.id, [["IN_TRANSIT", "2026-09-02"]]); });
      const race4 = await undoTok(box4.id, "IN_TRANSIT", pv4.data?.undoToken);
      const ran4 = done4();
      const state4 = await snap(box4.id, [p4, c4]);
      const pv4b = await preview(box4.id);
      expect("有账本、加锁前那一下被撤了又推回运输中：409 不撤（锁里核出最近一笔变了），柜子还是运输中、账本还是 2 笔", () => {
        assert.ok(ran4, "没插进去（测试本身没测到）");
        assert.equal(race4.status, 409, race4.message);
        assert.match(race4.message, /刚刚被别人改过/);
        assert.equal(state4.box, "IN_TRANSIT");
        assert.equal(state4.batches, 2);
        assert.equal(pv4b.data.prevStatus, "SEALED");
      });

      // ⑤ 老柜子：进门核对时还对得上，加锁之前那一下 ——
      //   a 只改了时间表（没推、没账本）→ 锁里按锁后读到的重算，记号对不上 409（第 5 轮审查 Codex 8：单独证明时间表那道）
      //   b 同状态续写、日期填得跟原来一样（时间表一个字没变，账本多了一笔）→ 409（单独证明「有账本了」那道）
      //   c 跟 b 一样但页面没带记号（老页面）→ 也 409，不拿进门时算的旧计划撤（第 5 轮审查 Codex 3）
      const l5a = await legacyAt(sea3);
      const pv5a = await preview(l5a.id);
      const done5a = beforeNextTx(async () => {
        const row = await pm.container.findUnique({ where: { id: l5a.id }, select: { statusDates: true } });
        const d = JSON.parse(row.statusDates); d.SEALED = "2026-08-24T00:00:00.000Z";
        await pm.container.update({ where: { id: l5a.id }, data: { statusDates: JSON.stringify(d) } });
      });
      const race5a = await undoTok(l5a.id, "ARRIVED", pv5a.data?.undoToken);
      const ran5a = done5a();
      const state5a = await snap(l5a.id, l5a.nos);
      expect("老柜子、加锁前那一下只改了时间表：409，柜子还是已到港、没有账本、货没动", () => {
        assert.ok(ran5a, "没插进去（测试本身没测到）");
        assert.equal(race5a.status, 409, race5a.message);
        assert.match(race5a.message, /记录刚刚变了/);
        assert.equal(state5a.box, "ARRIVED");
        assert.equal(state5a.batches, 0);
        assert.deepEqual(state5a.ships, ["arrivedPort", "arrivedPort"]);
      });
      for (const withToken of [true, false]) {
        const l5 = await legacyAt(sea3);
        const pv5 = await preview(l5.id);
        const datesBefore = (await snap(l5.id, l5.nos)).dates;
        const done5 = beforeNextTx(async () => { const r = await push(l5.id, "ARRIVED", "2026-09-13"); assert.equal(r.status, 200, r.message); });
        const race5 = withToken ? await undoTok(l5.id, "ARRIVED", pv5.data?.undoToken) : await undo(l5.id, "ARRIVED");
        const ran5 = done5();
        const state5 = await snap(l5.id, l5.nos);
        expect(`老柜子、加锁前那一下同状态续写（日期一样，时间表没变、账本多一笔），${withToken ? "带记号" : "老页面不带记号"}：409，柜子还是已到港、账本那 1 笔还在（没撤成「运输中 + 账本对不上」）`, () => {
          assert.ok(ran5, "没插进去（测试本身没测到）");
          assert.equal(state5.dates, datesBefore, "这个用例要的是时间表一个字没变（才单独证明「有账本了」那道）");
          assert.equal(race5.status, 409, race5.message);
          assert.match(race5.message, /记录刚刚变了/);
          assert.equal(state5.box, "ARRIVED");
          assert.equal(state5.batches, 1);
          assert.deepEqual(state5.ships, ["arrivedPort", "arrivedPort"]);
        });
      }

      // ⑤d 空柜（柜里没货）的老柜子：加锁前那一下同状态续写、日期一样 —— 没货就没有推进记录、时间表也没变，只多了一笔账本，
      //    只有「这期间有没有推出账本」那道认得出（第 7 轮：改坏检查照出来 ⑤b 里推进记录那道也能挡，单独补空柜这种）
      for (const withToken of [true, false]) {
        const bx = await newBox();
        await pushAll(bx.id, sea3);
        await pm.containerPushBatch.deleteMany({ where: { containerId: bx.id } });
        const pv5d = await preview(bx.id);
        const before5d = await snap(bx.id, []);
        const done5d = beforeNextTx(async () => { const r = await push(bx.id, "ARRIVED", "2026-09-13"); assert.equal(r.status, 200, r.message); });
        const race5d = withToken ? await undoTok(bx.id, "ARRIVED", pv5d.data?.undoToken) : await undo(bx.id, "ARRIVED");
        const ran5d = done5d();
        const state5d = await snap(bx.id, []);
        expect(`空柜老柜子、加锁前那一下同状态续写（没有推进记录、时间表没变，只多一笔账本），${withToken ? "带记号" : "老页面不带记号"}：409，柜子还是已到港、账本那 1 笔还在`, () => {
          assert.equal(pv5d.status, 200, pv5d.message);
          assert.ok(ran5d, "没插进去（测试本身没测到）");
          assert.equal(state5d.dates, before5d.dates, "这个用例要的是时间表一个字没变");
          assert.equal(race5d.status, 409, race5d.message);
          assert.equal(state5d.box, "ARRIVED");
          assert.equal(state5d.batches, 1);
        });
      }

      // ⑥ 不带记号的老页面（上线那一刻还开着的）：照旧只核对状态，能撤
      const p6 = await seedShipment(); const box6 = await newBox(); await load(box6.id, p6);
      await pushAll(box6.id, [["SEALED", "2026-08-25"], ["IN_TRANSIT", "2026-09-01"]]);
      const old6 = await undo(box6.id, "IN_TRANSIT");
      const box6Now = await boxStatus(box6.id);
      expect("不带记号（老页面）照旧撤：200、柜子退回已封柜", () => {
        assert.equal(old6.status, 200, old6.message);
        assert.equal(box6Now, "SEALED");
      });

      // ⑦⑧ 第 5 轮审查 Codex 2：老柜子时间表是空的（线上老柜子大多这样），「这次推进是什么时候」是去柜里货的推进记录里找最后一条。
      //   柜里那票货有两条到港记录：真推的（运输中 → 已到港，9-13）和后来一条重复的（已到港 → 已到港，9-14）。预览认的是 9-14 那条（0 票跟着退）；
      //   别人删掉重复那条（状态没变、还剩一条到港，删得掉）—— 柜子身上什么都没变，再撤就会删掉 9-13 那条真的、把货退回运输中
      const legacyNoDates = async () => {
        const bx = await legacyAt(sea3);
        await pm.container.update({ where: { id: bx.id }, data: { statusDates: null } });
        const child = await pm.shipment.findFirst({ where: { trackingNo: bx.nos[1], companyId: CO }, select: { id: true } });
        const dupId = `sl_ctn_${Date.now()}_${seq++}_dup_${P}`;
        await pm.statusLog.create({ data: {
          id: dupId, companyId: CO, shipmentId: child.id, operatorId: STAFF.userId, operatorRole: "staff", operatorName: STAFF.name,
          fromStatus: "arrivedPort", toStatus: "arrivedPort", remark: "重复的到港记录", changedAt: new Date("2026-09-14T00:00:00.000Z"),
        } });
        return { ...bx, dupId };
      };
      const l7 = await legacyNoDates();
      const pv7 = await preview(l7.id);
      const del7 = await call("POST /staff/shipments/track/delete-log", STAFF, { logId: l7.dupId });
      const before7 = await snap(l7.id, l7.nos);
      const stale7 = await undoTok(l7.id, "ARRIVED", pv7.data?.undoToken);
      const after7 = await snap(l7.id, l7.nos);
      const pv7b = await preview(l7.id);
      const fresh7 = await undoTok(l7.id, "ARRIVED", pv7b.data?.undoToken);
      const end7 = await snap(l7.id, l7.nos);
      expect("老柜子时间表空：预览认重复那条（0 票跟着退）；别人删掉重复那条后带旧记号撤 409、一个没动；重新预览 1 票跟着退，带新记号撤成、柜子运输中、那票货退回运输中", () => {
        assert.equal(pv7.status, 200, pv7.message);
        assert.equal(pv7.data.mode, "legacy");
        assert.equal(pv7.data.revertCount, 0, JSON.stringify(pv7.data));
        assert.equal(del7.status, 200, del7.message);
        assert.equal(stale7.status, 409, stale7.message);
        assert.match(stale7.message, /记录刚刚变了/);
        assert.deepEqual(after7, before7);
        assert.equal(pv7b.data.revertCount, 1, JSON.stringify(pv7b.data));
        assert.notEqual(pv7b.data.undoToken, pv7.data.undoToken);
        assert.equal(fresh7.status, 200, fresh7.message);
        assert.equal(end7.box, "IN_TRANSIT");
        assert.equal(end7.ships[1], "departed");
      });
      for (const withToken of [true, false]) {
        const l8 = await legacyNoDates();
        const pv8 = await preview(l8.id);
        const done8 = beforeNextTx(async () => { const r = await call("POST /staff/shipments/track/delete-log", STAFF, { logId: l8.dupId }); assert.equal(r.status, 200, r.message); });
        const race8 = withToken ? await undoTok(l8.id, "ARRIVED", pv8.data?.undoToken) : await undo(l8.id, "ARRIVED");
        const ran8 = done8();
        const state8 = await snap(l8.id, l8.nos);
        const realLeft = await pm.statusLog.count({ where: { companyId: CO, shipment: { trackingNo: l8.nos[1] }, toStatus: "arrivedPort", id: { startsWith: "sl_ctn_" } } });
        expect(`老柜子时间表空、进门核完加锁前那一下别人删掉了重复那条，${withToken ? "带记号" : "老页面不带记号"}：409 不撤（锁里按锁后读到的重算，推进时间变了），9-13 那条真记录还在、货还是已到港`, () => {
          assert.ok(ran8, "没插进去（测试本身没测到）");
          assert.equal(race8.status, 409, race8.message);
          assert.match(race8.message, /记录刚刚变了/);
          assert.equal(state8.box, "ARRIVED");
          assert.deepEqual(state8.ships, ["arrivedPort", "arrivedPort"]);
          assert.equal(realLeft, 1, "真推的那条到港记录被删了");
        });
      }

      // ⑨ 带了记号却是空的 / 不是字符串：400，一个字不动（第 5 轮审查 Codex 3：不当成老页面悄悄放过）
      const l9 = await legacyAt(sea3);
      const before9 = await snap(l9.id, l9.nos);
      const bad9 = [await undoTok(l9.id, "ARRIVED", ""), await undoTok(l9.id, "ARRIVED", "   "), await undoTok(l9.id, "ARRIVED", 123), await undoTok(l9.id, "ARRIVED", null)];
      const after9 = await snap(l9.id, l9.nos);
      expect("记号是空串 / 空格 / 数字 / null：都 400、一个字不动", () => {
        assert.deepEqual(bad9.map((r) => r.status), [400, 400, 400, 400], bad9.map((r) => r.message).join(" | "));
        assert.deepEqual(after9, before9);
      });

      // ⑩ 整柜（第 6 轮审查 Codex 1）：最近一笔账本原来分两次查 —— 整柜唯一那笔（同状态续写）正好在两次中间被别人撤掉，第二次查到空就掉进老柜子那条路、
      //    整柜被撤回「装柜中」。现在只查一次：测试里让撤销第一次查完账本、别人马上把那笔撤掉（替换 containerPushBatch.findFirst 插一手），老页面不带记号
      const fcl = await pm.container.create({ data: {
        companyId: CO, containerNo: uniq("FCL"), containerType: "40HQ", currentStatus: "SEALED", transportMode: "sea", isFcl: true,
        statusDates: JSON.stringify({ SEALED: "2026-08-25T00:00:00.000Z" }),
      } });
      const rFcl = await push(fcl.id, "SEALED", "2026-08-25");
      const afterFirstBatchRead = (fn: () => Promise<unknown>) => {
        const d = pm.containerPushBatch;
        const own = Object.prototype.hasOwnProperty.call(d, "findFirst");
        const real = d.findFirst;
        const restore = () => { if (own) d.findFirst = real; else delete d.findFirst; };
        let ran = false;
        d.findFirst = async (...args: any[]) => { const r = await real.apply(d, args); if (!ran) { ran = true; restore(); await fn(); } return r; };
        return () => { restore(); return ran; };
      };
      const done10 = afterFirstBatchRead(async () => { const r = await undo(fcl.id, "SEALED"); assert.equal(r.status, 200, r.message); });
      const race10 = await undo(fcl.id, "SEALED");
      const ran10 = done10();
      const fcl10 = await pm.container.findUnique({ where: { id: fcl.id }, select: { currentStatus: true } });
      const fclBatches = await pm.containerPushBatch.count({ where: { containerId: fcl.id } });
      expect("整柜：撤销第一次查完账本、唯一那笔就被别人撤了 —— 这次撤销不撤（不掉进老柜子那条路），整柜还是已封柜", () => {
        assert.equal(rFcl.status, 200, rFcl.message);
        assert.ok(ran10, "没插进去（测试本身没测到）");
        assert.equal(race10.status, 409, race10.message);
        assert.equal(fcl10?.currentStatus, "SEALED");
        assert.equal(fclBatches, 0);
      });

      // ⑪ 单独的「封柜」接口（不记账本、不写时间表、不写推进记录，第 6 轮审查 Codex 2）：封 → 撤 → 再封（时间表成了 "{}"）→ 预览 →
      //    别人撤了又重新封（只有封柜时间不一样）→ 旧记号 409；新预览新记号撤成
      const p11 = await seedShipment(); const box11 = await newBox(); await load(box11.id, p11);
      const seal11 = async () => { await new Promise((r) => setTimeout(r, 5)); return call("POST /staff/loading-manifests/seal", STAFF, {}, { id: box11.id }); };
      const steps11 = [await seal11(), await undo(box11.id, "SEALED"), await seal11()];
      const pv11 = await preview(box11.id);
      steps11.push(await undo(box11.id, "SEALED"), await seal11());
      const before11 = await snap(box11.id, [p11]);
      const stale11 = await undoTok(box11.id, "SEALED", pv11.data?.undoToken);
      const after11 = await snap(box11.id, [p11]);
      const pv11b = await preview(box11.id);
      const fresh11 = await undoTok(box11.id, "SEALED", pv11b.data?.undoToken);
      const box11Now = await boxStatus(box11.id);
      expect("单独封柜接口撤了又重新封：时间表、状态都一样，只有封柜时间变了 —— 旧记号 409、一个没动；新预览新记号撤成、柜子装柜中", () => {
        assert.deepEqual(steps11.map((r) => r.status), [200, 200, 200, 200, 200], steps11.map((r) => r.message).join(" | "));
        assert.equal(pv11.status, 200, pv11.message);
        assert.equal(pv11.data.mode, "legacy");
        assert.equal(before11.dates, "{}", "这个用例要的是时间表一样（才单独证明封柜时间那一项）");
        assert.equal(stale11.status, 409, stale11.message);
        assert.match(stale11.message, /记录刚刚变了/);
        assert.deepEqual(after11, before11);
        assert.notEqual(pv11b.data.undoToken, pv11.data.undoToken);
        assert.equal(fresh11.status, 200, fresh11.message);
        assert.equal(box11Now, "LOADING");
      });

      // ⑫ 同一个推进时间两条记录（dsh 第 6 轮）：老柜子时间表空，柜里那票货有两条时间完全一样的到港记录 —— 真推的（运输中 → 已到港）和一条重复的（已到港 → 已到港），
      //    重复那条 id 排在前面：预览按 id 取到重复那条（0 票跟着退）；别人删掉重复那条，推进时间没变、退到哪没变，旧记号也得 409
      const l12 = await legacyAt(sea3);
      await pm.container.update({ where: { id: l12.id }, data: { statusDates: null } });
      const child12 = await pm.shipment.findFirst({ where: { trackingNo: l12.nos[1], companyId: CO }, select: { id: true } });
      const real12 = await pm.statusLog.findFirst({ where: { shipmentId: child12.id, toStatus: "arrivedPort", id: { startsWith: "sl_ctn_" } }, select: { id: true, changedAt: true } });
      const dup12 = `sl_ctn_0000_dup_${seq++}_${P}`;
      await pm.statusLog.create({ data: {
        id: dup12, companyId: CO, shipmentId: child12.id, operatorId: STAFF.userId, operatorRole: "staff", operatorName: STAFF.name,
        fromStatus: "arrivedPort", toStatus: "arrivedPort", remark: "同一时间的重复到港记录", changedAt: real12.changedAt,
      } });
      const pv12 = await preview(l12.id);
      const del12 = await call("POST /staff/shipments/track/delete-log", STAFF, { logId: dup12 });
      const before12 = await snap(l12.id, l12.nos);
      const stale12 = await undoTok(l12.id, "ARRIVED", pv12.data?.undoToken);
      const after12 = await snap(l12.id, l12.nos);
      expect("同一推进时间两条到港记录、重复那条 id 在前：预览 0 票跟着退；删掉重复那条后推进时间、退到哪都没变，旧记号照样 409、一个没动", () => {
        assert.ok(real12 && dup12 < real12.id, "测试要的是重复那条 id 排在真记录前面");
        assert.equal(pv12.data.revertCount, 0, JSON.stringify(pv12.data));
        assert.equal(del12.status, 200, del12.message);
        assert.equal(stale12.status, 409, stale12.message);
        assert.deepEqual(after12, before12);
      });

      // ⑬ 对照（第 6 轮审查 Codex 6）：⑦ 那样的数据没人删重复那条，员工照预览确认 —— 老柜子原来的推算规则：认最后那条（重复的），0 票跟着退
      const l13 = await legacyNoDates();
      const pv13 = await preview(l13.id);
      const ok13 = await undoTok(l13.id, "ARRIVED", pv13.data?.undoToken);
      const end13 = await snap(l13.id, l13.nos);
      const left13 = await pm.statusLog.findMany({ where: { companyId: CO, shipment: { trackingNo: l13.nos[1] }, toStatus: "arrivedPort", id: { startsWith: "sl_ctn_" } }, select: { id: true } });
      expect("对照：没人删重复那条，照预览确认 —— 预览 0 票跟着退、撤成，柜子运输中、那票货还是已到港（跟预览说的一样），删的是重复那条、真推的那条还在", () => {
        assert.equal(pv13.data.revertCount, 0, JSON.stringify(pv13.data));
        assert.equal(ok13.status, 200, ok13.message);
        assert.equal(end13.box, "IN_TRANSIT");
        assert.equal(end13.ships[1], "arrivedPort");
        assert.equal(left13.length, 1);
        assert.notEqual(left13[0].id, l13.dupId);
      });

      // ⑬b 进门核完、加锁之前管理员把一条更晚的推进记录从删除存底里恢复回来（第 7 轮：锁里重算计划那一道，单独只有它认得出）：
      //     先删掉 9-14 那条重复的（现在推进时间是 9-13、1 票跟着退）→ 预览 → 加锁前恢复 9-14 那条 → 推进时间又成了 9-14，不撤
      const l13b = await legacyNoDates();
      const del13b = await call("POST /staff/shipments/track/delete-log", STAFF, { logId: l13b.dupId });
      const pv13b = await preview(l13b.id);
      const list13b = await call("GET /admin/shipments/track/deleted-logs", ADMIN, {}, { trackingNo: l13b.nos[1] });
      const audit13b = (list13b.data?.items ?? []).find((i: Row) => i.log?.id === l13b.dupId);
      const done13b = beforeNextTx(async () => { const r = await call("POST /admin/shipments/track/restore-log", ADMIN, { auditId: audit13b?.auditId ?? "x" }); assert.equal(r.status, 200, r.message); });
      const race13b = await undoTok(l13b.id, "ARRIVED", pv13b.data?.undoToken);
      const ran13b = done13b();
      const state13b = await snap(l13b.id, l13b.nos);
      const back13b = await pm.statusLog.count({ where: { id: l13b.dupId } });
      expect("加锁前管理员恢复了一条更晚的推进记录：推进时间变了（9-13 → 9-14），409 不撤，货还是已到港、两条到港记录都在", () => {
        assert.equal(del13b.status, 200, del13b.message);
        assert.equal(pv13b.data.revertCount, 1, JSON.stringify(pv13b.data));
        assert.ok(audit13b, JSON.stringify(list13b.data));
        assert.ok(ran13b, "没插进去（测试本身没测到）");
        assert.equal(race13b.status, 409, race13b.message);
        assert.equal(state13b.box, "ARRIVED");
        assert.deepEqual(state13b.ships, ["arrivedPort", "arrivedPort"]);
        assert.equal(back13b, 1, "9-14 那条该已经恢复回来");
      });

      // ⑭ 时间表里这一步的时间认不出来（线上只读查过 0 个柜，Codex 第 6 轮：原来算撤销记号直接 500）：预览、撤销都说清楚、不撤
      const l14 = await legacyAt(sea3);
      const d14 = JSON.parse((await pm.container.findUnique({ where: { id: l14.id }, select: { statusDates: true } })).statusDates);
      d14.ARRIVED = "bad";
      await pm.container.update({ where: { id: l14.id }, data: { statusDates: JSON.stringify(d14) } });
      const before14 = await snap(l14.id, l14.nos);
      const pv14 = await preview(l14.id);
      const u14 = await undo(l14.id, "ARRIVED");
      const after14 = await snap(l14.id, l14.nos);
      expect("时间认不出来：预览、撤销都 409「时间记录认不出来」，不 500、一个没动", () => {
        assert.equal(pv14.status, 409, pv14.message);
        assert.match(pv14.message, /时间记录认不出来/);
        assert.equal(u14.status, 409, u14.message);
        assert.match(u14.message, /时间记录认不出来/);
        assert.deepEqual(after14, before14);
      });

      // ⑮ 进门核完、加锁之前别人改了到港日期（第 6 轮审查 Codex 8）：到港日期不在记号里，照撤；但按锁后读到的日期判断要不要清，不拿进门时那份把别人新填的清掉
      const l15 = await legacyAt(sea3);
      const ata15Before = (await pm.container.findUnique({ where: { id: l15.id }, select: { ata: true } }))?.ata ?? null;
      const pv15 = await preview(l15.id);
      const newAta = new Date("2026-09-20T00:00:00.000Z");
      const done15 = beforeNextTx(async () => { await pm.container.update({ where: { id: l15.id }, data: { ata: newAta } }); });
      const r15 = await undoTok(l15.id, "ARRIVED", pv15.data?.undoToken);
      const ran15 = done15();
      const ata15 = (await pm.container.findUnique({ where: { id: l15.id }, select: { ata: true } }))?.ata ?? null;
      expect("进门后别人改了到港日期：照撤，但别人新填的到港日期留着（没拿进门时那份清掉）", () => {
        assert.ok(ran15, "没插进去（测试本身没测到）");
        assert.equal(ata15Before?.toISOString(), "2026-09-13T00:00:00.000Z", "测试要的是推到港时写的到港日期正好是这次推进的时间（不改的话撤销会清掉它）");
        assert.equal(r15.status, 200, r15.message);
        assert.equal(ata15?.toISOString(), newAta.toISOString());
      });
    } catch (e) { failures++; console.log(`  ❌ 这个场景中途出错，后面几步没跑完：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }
  } finally {
    await cleanup();
    const left = (await pm.shipment.count({ where: { companyId: CO } })) + (await pm.container.count({ where: { companyId: CO } }))
      + (await pm.statusLog.count({ where: { companyId: CO } })) + (await pm.user.count({ where: { companyId: CO } }))
      + (await pm.auditLog.count({ where: { companyId: CO } }));
    console.log(`\n测试数据清理：剩 ${left} 行`);
    await pm.$disconnect();
  }
  console.log(`\nFAILURES ${failures}`);
  if (failures) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
