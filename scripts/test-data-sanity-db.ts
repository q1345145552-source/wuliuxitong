/**
 * 录入「数不太正常」提醒（2026-12-22 老板）—— 连库那一半：在本机专用临时库上真跑各个保存接口。
 * 每个口子都看四件事：不带确认 → 409 + 提醒清单、一个字不写；带错的确认 → 409；带对的确认 → 存进去 + 记下谁确认的；
 * 只改备注这类不动数的保存 → 不提醒。柜子：装完合计超 85 方 → 409、这票没装进去；带确认 → 装进去 + 记一条。
 */
import assert from "node:assert/strict";
import { sanityKey, waybillSanityIssues } from "../packages/shared-types/waybill-sanity";

type Row = Record<string, any>;
type Auth = { userId: string; companyId: string; role: string; name: string; agentId: null };

const CO = "zz_sanity_co";
const P = "zz_sn_";
const WH = "wh_yiwu_01";
const ADMIN: Auth = { userId: `${P}admin`, companyId: CO, role: "admin", name: "提醒测试超管", agentId: null };
const STAFF: Auth = { userId: `${P}staff`, companyId: CO, role: "staff", name: "提醒测试员工", agentId: null };
const CLIENT_ID = `${P}client`;
const CLIENT: Auth = { userId: CLIENT_ID, companyId: CO, role: "client", name: "提醒测试客户", agentId: null };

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
  (await import("../apps/api/src/modules/orders/routes")).registerOrderRoutes(app);
  (await import("../apps/api/src/modules/admin/routes")).registerAdminRoutes(app);
  (await import("../apps/api/src/modules/arrival-notices/routes")).registerArrivalNoticeRoutes(app);
  (await import("../apps/api/src/modules/loading-manifests/routes")).registerLoadingManifestRoutes(app);
  (await import("../apps/api/src/modules/container-preloads/routes")).registerContainerPreloadRoutes(app);

  /** 跟线上最外层一样：业务错误 → 状态码 + message + data（server.ts） */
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
      if (e instanceof BusinessError) { status = e.httpStatus; raw = { code: e.code, message: e.message, data: e.data }; } else throw e;
    }
    return { status, data: raw?.data, message: raw?.message ?? raw?.data?.message ?? "" };
  }
  async function must(key: string, auth: Auth, body?: Row, query: Record<string, string> = {}): Promise<any> {
    const r = await call(key, auth, body, query);
    assert.equal(r.status, 200, `${key} 失败：${r.status} ${r.message}`);
    return r.data;
  }
  /** 要的是「要确认」那种 409：返回指纹和问题代码 */
  function expectConfirm(r: { status: number; data: any; message: string }, codes: string): string {
    assert.equal(r.status, 409, `应该要确认（409），实际 ${r.status} ${r.message}`);
    assert.equal(r.data?.sanityConfirm, true, `409 里没带提醒清单：${r.message}`);
    assert.equal(r.data.sanityIssues.map((i: Row) => i.code).sort().join(","), codes, `提醒的项不对：${JSON.stringify(r.data.sanityIssues)}`);
    assert.ok(/刷新页面/.test(r.message), `老页面看到的话里要写「刷新页面再存」：${r.message}`);
    return r.data.sanityKey;
  }
  const confirmations = (where: Row = {}) => pm.dataSanityConfirmation.findMany({ where: { companyId: CO, ...where }, orderBy: { createdAt: "asc" } });

  async function cleanup(): Promise<void> {
    await pm.dataSanityConfirmation.deleteMany({ where: { companyId: CO } });
    await pm.containerPreloadItem.deleteMany({ where: { companyId: CO } });
    await pm.containerPreload.deleteMany({ where: { companyId: CO } });
    const boxes = await pm.container.findMany({ where: { companyId: CO }, select: { id: true } });
    await pm.shipmentContainerItem.deleteMany({ where: { containerId: { in: boxes.map((b: Row) => b.id) } } });
    await pm.containerPushEntry.deleteMany({ where: { companyId: CO } });
    await pm.containerPushBatch.deleteMany({ where: { companyId: CO } });
    await pm.container.deleteMany({ where: { companyId: CO } });
    await pm.arrivalNoticeProduct.deleteMany({ where: { companyId: CO } });
    await pm.arrivalNoticeImage.deleteMany({ where: { companyId: CO } });
    await pm.arrivalNoticeSnapshot.deleteMany({ where: { companyId: CO } });
    await pm.arrivalNotice.deleteMany({ where: { companyId: CO } });
    await pm.statusLog.deleteMany({ where: { companyId: CO } });
    await pm.shipment.deleteMany({ where: { companyId: CO } });
    await pm.orderProductImage.deleteMany({ where: { companyId: CO } });
    await pm.orderProduct.deleteMany({ where: { companyId: CO } });
    await pm.order.deleteMany({ where: { companyId: CO } });
    await pm.auditLog.deleteMany({ where: { companyId: CO } });
    await pm.user.deleteMany({ where: { companyId: CO } });
  }

  let seq = 0;
  const uniq = (tag: string) => `ZZSN${tag}${Date.now().toString(36).toUpperCase()}${seq++}`;
  type Prod = { name: string; boxes: number; l: number; w: number; h: number; kg: number };
  const orderBody = (trackingNo: string, products: Prod[], extra: Row = {}) => ({
    clientId: CLIENT_ID, warehouseId: WH, trackingNo, arrivedAt: "2026-12-01", itemName: products[0].name,
    packageCount: products.reduce((s, p) => s + p.boxes, 0), packageUnit: "box",
    weightKg: products.reduce((s, p) => s + p.kg * p.boxes, 0),
    volumeM3: products.reduce((s, p) => s + (p.l * p.w * p.h * p.boxes) / 1_000_000, 0),
    domesticTrackingNo: "货拉拉", cargoType: "normal", transportMode: "sea",
    products: products.map((p) => ({ itemName: p.name, packageCount: p.boxes, lengthCm: p.l, widthCm: p.w, heightCm: p.h, weightKg: p.kg, cargoType: "normal", domesticTrackingNo: "货拉拉" })),
    ...extra,
  });
  const WELD_500: Prod = { name: "焊条", boxes: 500, l: 110, w: 83, h: 110, kg: 2000 };
  const NORMAL: Prod = { name: "衣服", boxes: 3, l: 40, w: 30, h: 20, kg: 10 };
  /** 30 方、3,000 公斤（每方 100 公斤）：单看一票正常，三票装一个柜就 90 方 */
  const BIG30: Prod = { name: "沙发", boxes: 30, l: 100, w: 100, h: 100, kg: 100 };
  const orderOf = (trackingNo: string) => pm.shipment.findFirst({ where: { companyId: CO, trackingNo }, select: { id: true, orderId: true, order: { select: { packageCount: true, weightKg: true, volumeM3: true, updatedAt: true } } } });

  await cleanup();
  try {
    await pm.user.createMany({ data: [
      { id: ADMIN.userId, companyId: CO, role: "admin", name: ADMIN.name, passwordHash: "x", phone: ADMIN.userId, status: "active" },
      { id: STAFF.userId, companyId: CO, role: "staff", name: STAFF.name, passwordHash: "x", phone: STAFF.userId, status: "active" },
      { id: CLIENT_ID, companyId: CO, role: "client", name: CLIENT.name, passwordHash: "x", phone: CLIENT_ID, status: "active" },
    ] });

    console.log("【员工 / 超管建单 POST /staff/orders】");
    const weldNo = uniq("W");
    let weldKey = "";
    await test("D1 YW0001826 原来那份数（500 箱 × 2000 公斤、110×83×110）：409 要确认（整票方数 + 比重），一个字没写", async () => {
      weldKey = expectConfirm(await call("POST /staff/orders", ADMIN, orderBody(weldNo, [WELD_500])), "DENSITY_HIGH,VOLUME_HIGH");
      assert.equal(await orderOf(weldNo), null, "没确认却建了单");
      assert.equal((await confirmations()).length, 0);
    });
    await test("D2 带错的确认 → 还是 409；带对的确认 → 建好，记下超管、什么时候、哪票、当时的数", async () => {
      expectConfirm(await call("POST /staff/orders", ADMIN, { ...orderBody(weldNo, [WELD_500]), sanityAck: "DENSITY_HIGH::1991" }), "DENSITY_HIGH,VOLUME_HIGH");
      await must("POST /staff/orders", ADMIN, { ...orderBody(weldNo, [WELD_500]), sanityAck: weldKey });
      const s = await orderOf(weldNo);
      assert.ok(s, "带了对的确认还是没建");
      const rows = await confirmations();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].targetType, "order");
      assert.equal(rows[0].targetId, s.orderId);
      assert.equal(rows[0].label, weldNo);
      assert.equal(rows[0].actorId, ADMIN.userId);
      assert.equal(rows[0].actorName, ADMIN.name);
      assert.equal(rows[0].source, "staff_orders");
      assert.equal(rows[0].sanityKey, weldKey);
      assert.deepEqual(rows[0].issues.map((i: Row) => i.code).sort(), ["DENSITY_HIGH", "VOLUME_HIGH"]);
    });
    await test("D3 数正常的单：员工建单不弹、不记", async () => {
      const no = uniq("N");
      await must("POST /staff/orders", STAFF, orderBody(no, [NORMAL]));
      assert.equal((await confirmations({ label: no })).length, 0);
    });

    console.log("【改运单 POST /admin/orders/update】");
    await test("D4 只改备注（数没动，问题跟原来一样）：不提醒、直接存", async () => {
      const s = await orderOf(weldNo);
      await must("POST /admin/orders/update", ADMIN, { orderId: s.orderId, remark: "只改个备注" });
      assert.equal((await confirmations()).length, 1, "只改备注不该再记确认");
    });
    await test("D5 改成 5 托（整票 5.02 方、每方 1,991 公斤）：问题变了 → 409、库里原样不动；带确认 → 存成 5 箱、记一条（员工改的）", async () => {
      const s = await orderOf(weldNo);
      const p0 = await pm.orderProduct.findFirst({ where: { orderId: s.orderId }, select: { id: true } });
      const body = {
        orderId: s.orderId, cargoPerRow: true, packageCount: 5, weightKg: 10000, volumeM3: 5.0215,
        products: [{ id: p0.id, itemName: "焊条", packageCount: 5, lengthCm: 110, widthCm: 83, heightCm: 110, weightKg: 2000, cargoType: "normal" }],
      };
      const key = expectConfirm(await call("POST /admin/orders/update", STAFF, body), "DENSITY_HIGH");
      const after409 = await orderOf(weldNo);
      assert.equal(after409.order.packageCount, 500, "409 了库里却被改了（要整个回滚）");
      assert.equal(Number(after409.order.volumeM3), 502.15);
      assert.equal((await pm.orderProduct.findFirst({ where: { id: p0.id } })).packageCount, 500, "产品行被改了");
      await must("POST /admin/orders/update", STAFF, { ...body, sanityAck: key });
      const done = await orderOf(weldNo);
      assert.equal(done.order.packageCount, 5);
      const rows = await confirmations({ source: "admin_orders_update" });
      assert.equal(rows.length, 1);
      assert.equal(rows[0].actorId, STAFF.userId);
      assert.equal(rows[0].label, weldNo);
    });
    await test("D6 改好以后再只改备注：问题还是那一条比重 → 不提醒", async () => {
      const s = await orderOf(weldNo);
      await must("POST /admin/orders/update", ADMIN, { orderId: s.orderId, remark: "改好了" });
      assert.equal((await confirmations({ source: "admin_orders_update" })).length, 1);
    });

    console.log("【客户报预报单 POST /client/prealerts、员工确认收货 /staff/prealerts/receive】");
    const prealertBody = (products: Prod[]) => ({
      warehouseId: WH, transportMode: "sea", packageUnit: "box",
      products: products.map((p) => ({ itemName: p.name, packageCount: p.boxes, lengthCm: p.l, widthCm: p.w, heightCm: p.h, weightKg: p.kg, cargoType: "normal", domesticTrackingNo: `ZZDN${p.name}${seq++}` })),
    });
    await test("D7 客户报 3 托、每托 2 万公斤：409（比重 + 单件），标签写品名；带确认 → 建好、记下是客户自己确认的", async () => {
      const body = prealertBody([{ name: "重焊条", boxes: 3, l: 110, w: 83, h: 110, kg: 20000 }]);
      const r = await call("POST /client/prealerts", CLIENT, body);
      const key = expectConfirm(r, "DENSITY_HIGH,PIECE_WEIGHT_HIGH");
      assert.equal(r.data.sanityLabel, "重焊条");
      assert.equal(await pm.order.count({ where: { companyId: CO, clientId: CLIENT_ID, approvalStatus: "shipped" } }), 0, "没确认却建了预报单");
      const ok = await must("POST /client/prealerts", CLIENT, { ...body, sanityAck: key });
      const rows = await confirmations({ source: "client_prealerts" });
      assert.equal(rows.length, 1);
      assert.equal(rows[0].targetId, ok.prealertId);
      assert.equal(rows[0].actorRole, "client");
    });
    await test("D8 收货：客户报的数正常、实收重量填成 6 万公斤 → 409、订单不动；带确认 → 存进去、记一条；客户报时就确认过的那张原样收货不再问", async () => {
      const ok = await must("POST /client/prealerts", CLIENT, prealertBody([{ name: "小件", boxes: 2, l: 50, w: 50, h: 40, kg: 5 }]));
      const body = { orderId: ok.prealertId, packageCount: 2, weightKg: 60000, volumeM3: 0.2 };
      const key = expectConfirm(await call("POST /staff/prealerts/receive", STAFF, body), "DENSITY_HIGH");
      const o = await pm.order.findUnique({ where: { id: ok.prealertId }, select: { approvalStatus: true, weightKg: true } });
      assert.equal(o.approvalStatus, "shipped", "409 了却收了货");
      assert.equal(Number(o.weightKg), 10);
      await must("POST /staff/prealerts/receive", STAFF, { ...body, sanityAck: key });
      assert.equal((await confirmations({ source: "staff_prealerts_receive" })).length, 1);
      // D7 那张（客户确认过同一份数）：原样收货，问题跟原来一样，不再问
      const heavy = (await confirmations({ source: "client_prealerts" }))[0].targetId;
      await must("POST /staff/prealerts/receive", STAFF, { orderId: heavy });
      assert.equal((await confirmations({ source: "staff_prealerts_receive" })).length, 1);
    });

    console.log("【超管在员工页直接改 /staff/orders/patch-shipment-bundle】");
    await test("D9 把一票 0.07 方的单方数改成 70 → 409（整票方数 + 比重太低）、不动；带确认 → 存进去、记一条", async () => {
      const no = uniq("B");
      await must("POST /staff/orders", ADMIN, orderBody(no, [NORMAL]));
      const s = await orderOf(no);
      const body = {
        shipmentId: s.id, trackingNo: no, itemName: "衣服", productQuantity: 3, packageCount: 3, packageUnit: "box",
        weightKg: 30, volumeM3: 70, domesticTrackingNo: "货拉拉", transportMode: "sea", warehouseId: WH, orderCreatedDate: "2026-12-01",
      };
      const key = expectConfirm(await call("POST /staff/orders/patch-shipment-bundle", ADMIN, body), "DENSITY_LOW,VOLUME_HIGH");
      assert.equal(Number((await orderOf(no)).order.volumeM3), 0.072);
      await must("POST /staff/orders/patch-shipment-bundle", ADMIN, { ...body, sanityAck: key });
      assert.equal(Number((await orderOf(no)).order.volumeM3), 70);
      assert.equal((await confirmations({ source: "staff_patch_shipment_bundle" })).length, 1);
    });

    console.log("【到货通知 POST /staff/arrival-notices/save】");
    await test("D10 新登记一款 5000 公斤 1 方：409（比重 + 单件）、没插进去；带确认 → 登记好、记一条；只改备注不问；把单件改成 4000 → 又问", async () => {
      const no = uniq("A");
      const body: Row = {
        trackingNo: no, clientId: CLIENT_ID, warehouseId: WH, transportMode: "sea", arrivedAt: "2026-12-01",
        products: [{ itemName: "钢锭", packageCount: 1, lengthCm: 100, widthCm: 100, heightCm: 100, weightKg: 5000, cargoType: "normal", domesticTrackingNo: "货拉拉" }],
      };
      const key = expectConfirm(await call("POST /staff/arrival-notices/save", STAFF, body), "DENSITY_HIGH,PIECE_WEIGHT_HIGH");
      assert.equal(await pm.arrivalNotice.count({ where: { companyId: CO, trackingNo: no } }), 0, "没确认却登记了");
      const saved = (await must("POST /staff/arrival-notices/save", STAFF, { ...body, sanityAck: key })).item;
      assert.equal((await confirmations({ source: "arrival_notices_save" })).length, 1);
      // 只改备注（页面会把整份带上 + 打开时的版本）
      const edit = { ...body, id: saved.id, remark: "备注" };
      const r1 = await call("POST /staff/arrival-notices/save", STAFF, edit);
      assert.equal(r1.status, 200, `只改备注却没存上：${r1.status} ${r1.message}`);
      assert.equal((await confirmations({ source: "arrival_notices_save" })).length, 1);
      const lighter = { ...edit, products: [{ ...body.products[0], weightKg: 4000 }] };
      const key2 = expectConfirm(await call("POST /staff/arrival-notices/save", STAFF, lighter), "DENSITY_HIGH,PIECE_WEIGHT_HIGH");
      assert.notEqual(key2, key);
      await must("POST /staff/arrival-notices/save", STAFF, { ...lighter, sanityAck: key2 });
      assert.equal((await confirmations({ source: "arrival_notices_save" })).length, 2);
    });

    console.log("【柜子合计（装柜管理加一票、预装柜清单确认装柜）】");
    const bigs: string[] = [];
    for (let i = 0; i < 6; i++) {
      const no = uniq(`C${i}`);
      await must("POST /staff/orders", ADMIN, orderBody(no, [BIG30]));
      bigs.push(no);
    }
    await test("D11 一个柜装两票 30 方（60 方）不问；第三票装完 90 方 → 409、这票没装进去；带确认 → 装进去、记柜号", async () => {
      const box = (await must("POST /staff/loading-manifests", STAFF, { warehouse: WH, transportMode: "sea", containerNo: uniq("BOX") })).manifest;
      for (const no of bigs.slice(0, 2)) await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: no }, { id: box.id });
      const r = await call("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: bigs[2] }, { id: box.id });
      const key = expectConfirm(r, "CONTAINER_VOLUME_HIGH");
      assert.equal(r.data.sanityIssues[0].value, 90);
      assert.equal(await pm.shipmentContainerItem.count({ where: { containerId: box.id } }), 2, "409 了这票却装进去了");
      await must("POST /staff/loading-manifests/add-shipment", STAFF, { trackingNo: bigs[2], sanityAck: key }, { id: box.id });
      assert.equal(await pm.shipmentContainerItem.count({ where: { containerId: box.id } }), 3);
      const rows = await confirmations({ targetType: "container" });
      assert.equal(rows.length, 1);
      assert.equal(rows[0].targetId, box.id);
      assert.equal(rows[0].source, "loading_manifests_add_shipment");
    });
    await test("D12 预装柜清单三票 90 方确认装柜 → 409、一票没装（清单还是预装中）；带确认 → 装好、记一条", async () => {
      const pre = (await must("POST /staff/container-preloads", STAFF, { warehouseId: WH, transportMode: "sea", note: "" })).preload;
      await must("POST /staff/container-preloads/items", STAFF, { items: bigs.slice(3).map((trackingNo) => ({ trackingNo })) }, { id: pre.id });
      const containerNo = uniq("PBOX");
      const r = await call("POST /staff/container-preloads/confirm", STAFF, { containerNo }, { id: pre.id });
      const key = expectConfirm(r, "CONTAINER_VOLUME_HIGH");
      assert.equal((await pm.containerPreload.findUnique({ where: { id: pre.id } })).status, "open", "409 了清单却变成已装柜");
      assert.equal(await pm.container.count({ where: { containerNo } }), 0, "409 了柜子却建了");
      await must("POST /staff/container-preloads/confirm", STAFF, { containerNo, sanityAck: key }, { id: pre.id });
      assert.equal((await pm.containerPreload.findUnique({ where: { id: pre.id } })).status, "loaded");
      assert.equal((await confirmations({ source: "container_preloads_confirm" })).length, 1);
    });

    console.log("【dsh 第 1 轮补的：到货通知转运单、件数没填的单件重、按库里精度判断、第二个确认人也记】");
    const noticeBody = (no: string, kgEach = 5000): Row => ({
      trackingNo: no, clientId: CLIENT_ID, warehouseId: WH, transportMode: "sea", arrivedAt: "2026-12-01",
      products: [{ itemName: "钢锭", packageCount: 1, lengthCm: 100, widthCm: 100, heightCm: 100, weightKg: kgEach, cargoType: "normal", domesticTrackingNo: `ZZDN${no}` }],
    });
    async function savedNotice(no: string): Promise<string> {
      const key = expectConfirm(await call("POST /staff/arrival-notices/save", STAFF, noticeBody(no)), "DENSITY_HIGH,PIECE_WEIGHT_HIGH");
      return (await must("POST /staff/arrival-notices/save", STAFF, { ...noticeBody(no), sanityAck: key })).item.id;
    }
    await test("D13 登记时确认过同一份数的 → 转正式不再问；确认记录没有（上线前登记的老通知）→ 转的时候 409、没建运单；带确认 → 转好、记一条", async () => {
      const a = await savedNotice(uniq("CV"));
      await must("POST /staff/arrival-notices/convert", STAFF, { id: a, to: "formal" });
      assert.equal((await confirmations({ source: "arrival_notices_convert" })).length, 0, "登记时确认过的转的时候又问了");
      const noB = uniq("CV");
      const b = await savedNotice(noB);
      await pm.dataSanityConfirmation.deleteMany({ where: { companyId: CO, targetId: b } }); // 装成上线前登记、没确认过的老通知
      const key = expectConfirm(await call("POST /staff/arrival-notices/convert", STAFF, { id: b, to: "formal" }), "DENSITY_HIGH,PIECE_WEIGHT_HIGH");
      assert.equal(await pm.shipment.count({ where: { companyId: CO, trackingNo: noB } }), 0, "409 了却建了运单");
      assert.equal((await pm.arrivalNotice.findUnique({ where: { id: b } })).convertedTo, null, "409 了通知却记成转过");
      await must("POST /staff/arrival-notices/convert", STAFF, { id: b, to: "formal", sanityAck: key });
      assert.equal(await pm.shipment.count({ where: { companyId: CO, trackingNo: noB } }), 1);
      assert.equal((await confirmations({ source: "arrival_notices_convert", targetId: b })).length, 1);
    });
    await test("D14 到货通知一款单件重 5000、件数先空着：也问（单件重已经存进去了）", async () => {
      const no = uniq("NC");
      expectConfirm(await call("POST /staff/arrival-notices/save", STAFF, {
        trackingNo: no, clientId: CLIENT_ID, warehouseId: WH, transportMode: "sea", arrivedAt: "2026-12-01",
        products: [{ itemName: "钢锭", packageCount: null, weightKg: 5000, cargoType: "normal", domesticTrackingNo: `ZZDN${no}` }],
      }), "PIECE_WEIGHT_HIGH");
    });
    await test("D15 尺寸算出来 60.0004 方（存进库是 60.000）：不问、照常建；60.01 方：问", async () => {
      const okNo = uniq("E");
      await must("POST /staff/orders", ADMIN, orderBody(okNo, [{ name: "板材", boxes: 10, l: 100, w: 100, h: 600.004, kg: 1000 }]));
      assert.equal(Number((await orderOf(okNo)).order.volumeM3), 60);
      assert.equal((await confirmations({ label: okNo })).length, 0);
      expectConfirm(await call("POST /staff/orders", ADMIN, orderBody(uniq("E"), [{ name: "板材", boxes: 10, l: 100, w: 100, h: 600.1, kg: 1000 }])), "VOLUME_HIGH");
      // 单件 3000.4 公斤：问，弹框写 3000.4（不写成 3,000）
      const r = await call("POST /staff/orders", ADMIN, orderBody(uniq("E"), [{ name: "铸件", boxes: 1, l: 120, w: 100, h: 100, kg: 3000.4 }]));
      expectConfirm(r, "DENSITY_HIGH,PIECE_WEIGHT_HIGH");
      assert.equal(r.data.sanityIssues.find((i: Row) => i.code === "PIECE_WEIGHT_HIGH").value, 3000.4);
    });
    await test("D16 两个人前后脚确认同一份数：第二个人带着确认来、数跟库里一样 → 也记一条；不带确认、数没变 → 不问不记", async () => {
      const s = await orderOf(weldNo); // D5 以后：5 托、每方 1,991
      const p0 = await pm.orderProduct.findFirst({ where: { orderId: s.orderId }, select: { id: true } });
      const body = {
        orderId: s.orderId, cargoPerRow: true, packageCount: 5, weightKg: 10000, volumeM3: 5.0215,
        products: [{ id: p0.id, itemName: "焊条", packageCount: 5, lengthCm: 110, widthCm: 83, heightCm: 110, weightKg: 2000, cargoType: "normal" }],
      };
      const before = (await confirmations({ source: "admin_orders_update" })).length;
      await must("POST /admin/orders/update", ADMIN, body);
      assert.equal((await confirmations({ source: "admin_orders_update" })).length, before);
      const key = sanityKey(waybillSanityIssues({ volumeM3: 5.022, weightKg: 10000, products: [{ itemName: "焊条", packageCount: 5, weightKg: 2000 }] }));
      await must("POST /admin/orders/update", ADMIN, { ...body, sanityAck: key });
      const rows = await confirmations({ source: "admin_orders_update" });
      assert.equal(rows.length, before + 1);
      assert.equal(rows[rows.length - 1].actorId, ADMIN.userId);
    });
    await test("D17 没确认过的老通知先转待入库：问一次、带确认转好；再转正式不再问（同一份数已经确认过）", async () => {
      const no = uniq("IB");
      const id = await savedNotice(no);
      await pm.dataSanityConfirmation.deleteMany({ where: { companyId: CO, targetId: id } }); // 装成上线前登记的
      const key = expectConfirm(await call("POST /staff/arrival-notices/convert", STAFF, { id, to: "inbound" }), "DENSITY_HIGH,PIECE_WEIGHT_HIGH");
      assert.equal(await pm.shipment.count({ where: { companyId: CO, trackingNo: no } }), 0, "409 了却建了待入库运单");
      await must("POST /staff/arrival-notices/convert", STAFF, { id, to: "inbound", sanityAck: key });
      assert.equal((await pm.shipment.findFirst({ where: { companyId: CO, trackingNo: no } })).currentStatus, "pendingInbound");
      await must("POST /staff/arrival-notices/convert", STAFF, { id, to: "formal" });
      assert.equal((await pm.shipment.findFirst({ where: { companyId: CO, trackingNo: no } })).currentStatus, "inWarehouseCN");
      assert.equal((await confirmations({ source: "arrival_notices_convert", targetId: id })).length, 1, "转正式又问 / 又记了");
    });
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
  console.log(`\n${passed} 项通过，${failures} 项没过`);
  if (failures > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
