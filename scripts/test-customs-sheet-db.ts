/** 真实 PostgreSQL、真实路由；只用随机前缀的合成数据。 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../apps/api/src/server";
import type { SheetView } from "../packages/shared-types/customs-sheet";
import { BusinessError } from "../apps/api/src/modules/core/business-error";

type Handler = Parameters<MinimalHttpApp["get"]>[1];
type Auth = NonNullable<HttpRequest["auth"]>;
async function run() {
  const url = new URL(process.env.DATABASE_URL || "postgresql://disabled");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.searchParams.has("host")
      || process.env.AGENT_PORTAL_TEST_ALLOW_DB !== "1") {
    console.log("⚠️ 跳过：只在本机专用临时库运行"); return;
  }
  const { prisma: db } = await import("../apps/api/src/db/prisma");
  const { registerCustomsSheetRoutes } = await import("../apps/api/src/modules/customs-sheets/routes");
  const routes = new Map<string, Handler>();
  const add = (path: string, h: Handler) => { routes.set(path, h); };
  registerCustomsSheetRoutes({ get: add, post: add, delete: add, listen() {} });
  const companyId = "test_cs_" + randomUUID().slice(0, 8);
  const id = companyId + "_container";
  const photo = companyId + "_img";
  const userId = companyId + "_user";
  const staff: Auth = { userId, companyId, role: "staff", name: "测试员工", agentId: null };
  const admin: Auth = { ...staff, userId: companyId + "_admin", role: "admin", name: "测试管理" };
  const scope = { companyId, sheetKind: "container", sheetId: id };
  const other = { ...staff, companyId: companyId + "_other" };
  async function call(auth: Auth | undefined, suffix = "", body?: unknown, query: Record<string, string> = {}, expected = 200) {
    const path = "/staff/customs-sheets" + suffix;
    let status = 0;
    let result: any;
    const response: HttpResponse = { status(code) { status = code; return this; }, json(v) { result = v; } };
    try {
      await routes.get(path)!({ method: body ? "POST" : "GET", path, query: { id, ...query }, body, auth, headers: {} }, response);
    } catch (e) {
      if (!(e instanceof BusinessError)) throw e;
      status = e.httpStatus; result = { message: e.message };
    }
    if (expected) assert.equal(status, expected, suffix + " " + (result.message ?? ""));
    return expected ? result.data : status;
  }
  const save = (v: SheetView, note = "") => ({ form: structuredClone(v.form), note, baseVersion: v.latest, sourceHash: v.sourceHash, reviewed: false });
  const img = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  async function logistics() {
    return Promise.all([
      db.container.findMany({ where: { companyId } }), db.order.findMany({ where: { companyId } }),
      db.orderProduct.findMany({ where: { companyId }, orderBy: { id: "asc" } }),
      db.shipment.findMany({ where: { companyId }, orderBy: { id: "asc" } }),
      db.shipmentContainerItem.findMany({ where: { containerId: id } }), db.statusLog.count({ where: { companyId } }),
    ]);
  }
  try {
    await db.user.create({ data: { id: userId, companyId, role: "staff", name: staff.name, passwordHash: "local", phone: userId, status: "active" } });
    const warehouseId = "wh_yiwu_01";
    const orderId = companyId + "_order";
    await db.container.create({ data: { id, companyId, containerNo: id, containerType: "40HQ", warehouseId } });
    await db.order.create({ data: {
      id: orderId, companyId, clientId: userId, warehouseId, itemName: "杯子", productQuantity: 0,
      packageCount: 4, weightKg: 8, packageUnit: "箱", transportMode: "sea",
      receiverAddressTh: "不外发", receiverNameTh: "不外发", receiverPhoneTh: "不外发",
    } });
    await db.orderProduct.createMany({ data: [0, 1].map(i => ({
      companyId, orderId, sortOrder: i, packageCount: 2, weightKg: 2, lengthCm: 10, widthCm: 20, heightCm: 30, itemName: "杯" + i,
    })) });
    await db.orderProductImage.create({ data: {
      id: photo, companyId, orderId, fileName: "sample.png", mime: "image/png", contentBase64: img, uploadedBy: userId,
    } });
    const common = { companyId, orderId, currentStatus: "loaded", packageCount: 2, weightKg: 4, warehouseId };
    await db.shipment.createMany({ data: [
      { ...common, id: id + "P", trackingNo: id + "P" },
      { ...common, id: id + "C", trackingNo: id + "P-1", parentTrackingNo: id + "P" },
    ] });
    await db.shipmentContainerItem.create({ data: { containerId: id, shipmentId: id + "C", loadedPieceCount: 2, loadedVolumeM3: .012 } });
    const before = await logistics();
    const first: SheetView = await call(staff);
    assert.equal(first.latest, 0);
    assert.deepEqual(first.form.bills[0].lines.map(l => l.boxes), ["0", "0"]);
    assert(!JSON.stringify(first).includes("不外发") && !JSON.stringify(first).includes(img));
    await call(undefined, "", undefined, {}, 401);
    for (const role of ["client", "agent"] as const) {
      for (const path of ["", "/save", "/photo"]) await call({ ...staff, role }, path, {}, {}, 403);
    }
    await call(other, "", undefined, {}, 404);
    await call(other, "/photo", undefined, { imageId: photo }, 404);
    await call(other, "/save", save(first), {}, 404);
    await call(staff, "/save", save(first), {}, 400);
    assert.equal((await call(staff, "/photo", undefined, { imageId: photo })).base64, img);
    console.log("PASS 公司隔离、客户与代理拒绝、禁止超装、图片按需读取");
    const body = save(first);
    const a = body.form.bills[0].lines[0];
    a.boxes = "2"; a.photo = "other"; a.pcs = "100";
    await call(staff, "/save", body, {}, 400);
    a.photo = photo; a.kg = "1.9";
    await call(staff, "/save", body, {}, 400);
    body.note = "复核记录 T01";
    const one: SheetView = await call(staff, "/save", body);
    assert.equal(one.version, 1);
    // 谁存的只给超管（老板 2026-09-15）：员工的返回里整个没有这个字段，库里照记
    assert.ok(!("authorName" in one.history[0]), "员工拿到了谁存的");
    assert.equal((await db.customsSheetRevision.findFirst({ where: { ...scope, version: 1 }, select: { authorName: true } }))?.authorName, staff.name);
    assert.equal(one.source.bills[0].products[0].kg, 2);
    assert.equal(one.form.bills[0].lines[0].kg, "1.9");
    await call(staff, "/save", body, {}, 409);
    await call(staff, "/save", save(one, "重复"), {}, 400);
    const next = save(one, "装箱单 T02"); next.form.bills[0].lines[0].material = "玻璃";
    const statuses = await Promise.all([1, 2].map(() => call(admin, "/save", next, {}, 0)));
    assert.deepEqual(statuses.sort(), [200, 409]);
    const two: SheetView = await call(staff);
    assert.equal(two.version, 2); assert.equal(two.history.length, 2);
    assert.ok(two.history.every((r) => !("authorName" in r)), "员工拿到了谁存的");
    const twoAdmin: SheetView = await call(admin);
    assert.deepEqual(twoAdmin.history.map((r) => r.authorName), [admin.name, staff.name]);
    assert.match(two.changes.join(" "), /材质.*玻璃/);
    const firstHistory: SheetView = await call(admin, "", undefined, { version: "1" });
    assert.equal(firstHistory.form.bills[0].lines[0].material, "");
    assert.equal(await db.customsSheetPhoto.count({ where: scope }), 1);
    assert.deepEqual(await logistics(), before);
    console.log("PASS 独立版本、同存冲突、历史回读、图片去重、物流和轨迹不变");
    await db.orderProductImage.delete({ where: { id: photo } });
    await call(staff, "/photo", undefined, { imageId: photo }, 404);
    assert.equal((await call(staff, "/photo", undefined, { imageId: photo, version: "1" })).base64, img);
    await call(other, "/photo", undefined, { imageId: photo, version: "1" }, 404);
    await call(staff, "/save", save(two, "旧版"), {}, 409);
    const stale: SheetView = await call(staff);
    assert(stale.stale && stale.version === 0 && stale.latest === 2);
    assert.equal(stale.resetBills.length, 1);
    const accept = save(stale, "复核柜货");
    accept.form.bills[0].lines[0].boxes = "2";
    await call(staff, "/save", accept, {}, 400);
    accept.reviewed = true;
    assert.equal((await call(staff, "/save", accept)).version, 3);
    await call(staff, "/photo", undefined, { imageId: photo, version: "3" }, 404);
    await call(staff, "", undefined, { version: "42" }, 404);
    await db.container.update({ where: { id }, data: { isFcl: true } });
    await call(staff, "", undefined, {}, 404);
    await call(staff, "", undefined, { version: "1" }, 404);
    console.log("PASS 货物变化重核、原图删除仍可重导历史、整柜管理隔离");
  } finally {
    await db.customsSheetPhoto.deleteMany({ where: scope });
    await db.customsSheetRevision.deleteMany({ where: scope });
    await db.shipmentContainerItem.deleteMany({ where: { containerId: id } });
    await db.shipment.deleteMany({ where: { companyId } });
    await db.order.deleteMany({ where: { companyId } });
    await db.container.deleteMany({ where: { companyId } });
    await db.user.deleteMany({ where: { companyId } });
    await db.$disconnect();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
