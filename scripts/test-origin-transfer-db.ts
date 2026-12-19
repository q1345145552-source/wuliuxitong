/** 一次性本机库：走真实物流 HTTP、登录、两端权限、轨迹、装柜与运单同步；只模拟财务回执。 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { classifyStatusGroup } from "../packages/shared-types/shipment-status";

type Row = Record<string, any>;
const host = "127.0.0.1";
const co = "zz_ot_" + randomBytes(5).toString("hex");
const clientId = co + "_mark", warehouseId = "wh_yiwu_01";
const password = randomBytes(18).toString("hex"), secret = randomBytes(32).toString("hex"), readKey = randomBytes(32).toString("hex");
const prefix = "/staff/origin-transfer/";
const photo = readFileSync("apps/web/public/images/login-bg.jpg").toString("base64");
const warehouseAt = new Date(Date.now() - 86400_000);
const methods = { reason: "内部测试原因", instruction: "内部测试凭据", destination: "内部测试接货方", method: "carrier" };

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url || process.env.NODE_ENV === "production" || process.env.AGENT_PORTAL_TEST_ALLOW_DB !== "1"
    || ![host, "localhost", "[::1]"].includes(new URL(url).hostname)) {
    console.log("⚠️ 跳过：须显式允许本机测试库"); return;
  }
  let state = "waiting", statusChangedAt = warehouseAt.toISOString(), held = false, hasSurcharges = true, fault = "";
  let canWithdraw = true;
  let onReceipt: (() => Promise<void>) | null = null;
  let intercept: (() => Promise<void>) | null = null;
  let requests = 0;
  const finance = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://localhost");
    const waybillNo = u.searchParams.get("waybillNo");
    assert.equal(req.headers.authorization, "Bearer " + secret);
    assert.equal(req.method, "GET");
    assert.equal(u.searchParams.get("customerMark"), clientId);
    assert.ok(waybillNo?.startsWith("YWOT"));
    requests++;
    if (fault === "down") return res.writeHead(503).end();
    res.setHeader("Content-Type", "application/json");
    if (u.pathname === "/integrations/logistics/v1/origin-transfer/check") {
      const beforeReply = onReceipt; onReceipt = null;
      if (beforeReply) await beforeReply();
      if (fault === "missing") return res.writeHead(404).end();
      return res.end(JSON.stringify({
        customerMark: fault === "mark" ? "other" : clientId, waybillNo: fault === "receiptNo" ? "wrong" : waybillNo,
        state, statusChangedAt: fault === "noStatusTime" ? null : statusChangedAt, hasSurcharges,
        hasUnsentFreightBill: fault === "noPreflight" ? undefined : fault === "unsent",
        canWithdraw: fault === "oldApi" ? undefined : fault === "text" ? "true" : fault === "inconsistent" || (state === "ready" && canWithdraw),
      }));
    }
    assert.equal(u.pathname, "/integrations/logistics/v1/holds/check");
    const check = intercept; intercept = null;
    if (check) await check();
    if (fault === "holdDown") return res.writeHead(503).end();
    res.end(JSON.stringify({
      customerMark: clientId, waybillNo: fault === "wrongNo" ? "other" : waybillNo, blocked: held,
      checkedAt: new Date(Date.now() - (fault === "stale" ? 600_000 : 0)).toISOString(),
    }));
  });
  await new Promise<void>(resolve => finance.listen(0, host, resolve));
  const base = `http://${host}:${(finance.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    AUTH_SECRET: randomBytes(32).toString("hex"), BIND_HOST: host, FINANCE2_COMPANY_ID: co, LOG_LEVEL: "error",
    FINANCE2_API_BASE: base, FINANCE2_HOLDS_SECRET: secret, FINANCE2_HOLDS_MODE: "off",
    FINANCE2_API_KEY_SHA256: createHash("sha256").update(readKey).digest("hex"), FINANCE2_API_KEY_SHA256_PREV: "",
  });
  const { prisma: db } = await import("../apps/api/src/db/prisma");
  const { createApp } = await import("../apps/api/src/server");
  const { hashPassword } = await import("../apps/api/src/modules/auth/crypto-utils");
  const api = createApp();
  (await import("../apps/api/src/modules/auth/routes")).registerAuthRoutes(api);
  (await import("../apps/api/src/modules/origin-transfer/routes")).registerOriginTransferRoutes(api);
  (await import("../apps/api/src/modules/finance2/routes")).registerFinance2Routes(api);
  (await import("../apps/api/src/modules/shipments/routes")).registerShipmentRoutes(api);
  (await import("../apps/api/src/modules/containers/routes")).registerContainerRoutes(api);
  (await import("../apps/api/src/modules/admin/routes")).registerAdminRoutes(api);
  (await import("../apps/api/src/modules/orders/routes")).registerOrderRoutes(api);
  (await import("../apps/api/src/modules/loading-manifests/routes")).registerLoadingManifestRoutes(api);
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, host, resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  await new Promise<void>(resolve => api.listen(port, resolve));
  const local = `http://${host}:${port}`;
  async function call(token: string, path: string, data?: Row, expected: number | number[] = 200): Promise<Row> {
    const res = await fetch(local + path, {
      method: data ? "POST" : "GET", headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) },
      body: data && JSON.stringify(data), signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    assert.ok([expected].flat().includes(res.status), `${path} ${res.status} ${text.slice(0, 240)}`);
    if (path.startsWith(prefix)) assert.match(res.headers.get("cache-control") ?? "", /no-store/);
    assert.ok(!text.includes(secret) && !text.includes(readKey));
    const body = JSON.parse(text);
    return { http: res.status, ...body };
  }
  const login = async (account: string) => (await call("", "/auth/login", { account, password })).data.token as string;
  const passwordHash = hashPassword(password);
  const user = (id: string, role: string, companyId = co) => ({
    id, companyId, name: "测试", phone: randomBytes(10).toString("hex"), role, status: "active", passwordHash,
  });
  const scope = { companyId: co };
  const adminId = co + "_admin", staffId = co + "_staff", outsider = co + "_outsider";
  async function seed(suffix: string) {
    const shipmentId = co + "_s" + suffix, orderId = co + "_o" + suffix;
    const trackingNo = "YWOT" + co.slice(-10).toUpperCase() + suffix;
    await db.order.create({ data: {
      id: orderId, ...scope, clientId, warehouseId, itemName: "测试", productQuantity: 4, packageCount: 4, packageUnit: "box",
      volumeM3: 1, weightKg: 20, transportMode: "sea", receiverNameTh: "", receiverPhoneTh: "", receiverAddressTh: "",
      shipments: { create: {
        id: shipmentId, ...scope, warehouseId, trackingNo, currentStatus: "inWarehouseCN", packageCount: 4, transportMode: "sea", volumeM3: 1,
        statusLogs: { create: { id: shipmentId + "_receipt", ...scope, operatorId: staffId, operatorRole: "staff",
          fromStatus: "created", toStatus: "inWarehouseCN", changedAt: warehouseAt } },
      } },
    } });
    return { shipmentId, trackingNo, orderId, clientId, packageCount: 4 };
  }
  try {
    await db.user.createMany({ data: [user(clientId, "client"), user(adminId, "admin"), user(staffId, "staff"), user(outsider, "staff", outsider)] });
    const [client, staff, admin, other] = await Promise.all([clientId, staffId, adminId, outsider].map(login));
    const s = await seed("A");
    const container = await db.container.create({ data: { ...scope, containerNo: co, containerType: "40HQ", transportMode: "sea", warehouseId } });
    const loc = await db.warehouseLocation.create({ data: { warehouse: "CN", locationCode: co, shipmentId: s.shipmentId, isAlerted: true } });
    const detailPath = (id: string) => prefix + "detail?shipmentId=" + id;
    const detail = async (id = s.shipmentId) => (await call(staff, detailPath(id))).data as Row;
    const waybill = async (no = s.trackingNo) => (await call(readKey, "/integrations/finance2/v1/waybills/" + no)).item as Row;
    const apply = async (id: string, method = "carrier") => {
      const t = await detail(id);
      return (await call(staff, prefix + "request", { ...t, ...methods, method })).data as Row;
    };
    await call("", detailPath(s.shipmentId), undefined, 401);
    await call(client, detailPath(s.shipmentId), undefined, 403);
    await call(other, detailPath(s.shipmentId), undefined, 404);
    await call(client, prefix + "request", methods, 403);
    const initial = await detail();
    await call(staff, prefix + "request", { ...initial, ...methods, reason: "" }, 400);
    await call(staff, prefix + "request", { ...initial, ...methods, packageCount: 3 }, 409);
    assert.equal(requests, 0);
    console.log("PASS 真实登录、角色及公司隔离、禁漏填和部分转出");

    for (fault of ["down", "missing", "mark", "receiptNo", "oldApi", "noPreflight", "unsent", "noStatusTime"]) {
      await call(staff, prefix + "request", { ...initial, ...methods, hasUnsentFreightBill: false }, 409);
    }
    fault = "";
    assert.equal((await waybill()).status, "inWarehouseCN");
    assert.equal(await db.originTransfer.count({ where: scope }), 0);
    console.log("PASS 申请先查未发原账，未知、旧版、串单、未同步或未发账单不写申请，不误报已冻结");

    const concurrent = await Promise.all([admin, staff].map(token => call(token, prefix + "request", { ...initial, ...methods }, [200, 409])));
    assert.deepEqual(concurrent.map(r => r.http).sort(), [200, 409]);
    const ticket = await detail();
    assert.equal(ticket.finance.state, "waiting");
    assert.equal(ticket.transfer.requestedBy, undefined);
    const transferId = ticket.transfer.id;
    const pending = { ...ticket, transferId };
    const first = await waybill();
    assert.equal(first.status, "originTransferPending");
    assert.equal(first.statusChangedAt, ticket.transfer.requestedAt);
    assert.equal(first.warehouseConfirmedAt, warehouseAt.toISOString());
    assert.equal(classifyStatusGroup(first.status), "pending");
    assert.equal((await db.warehouseLocation.findUniqueOrThrow({ where: { id: loc.id } })).shipmentId, s.shipmentId);
    const loading = "/staff/loading-manifests/add-shipment?id=" + container.id;
    await call(staff, loading, { trackingNo: s.trackingNo }, 400);
    await call(staff, "/staff/shipments/set-container", { shipmentId: s.shipmentId, containerNo: "C" }, 400);
    await call(admin, "/admin/orders/delete", { orderId: s.orderId }, 400);
    await call(admin, "/admin/orders/update", { orderId: s.orderId, itemName: "禁止", cargoPerRow: true }, 400);
    await call(staff, "/staff/shipments/track/delete-log", { logId: s.shipmentId + "_receipt" }, 409);
    console.log("PASS 同时申请只留一笔，保留原入库日与库位，拒绝装柜、改删单、删轨迹");

    const withdraw = (expected = 409) => call(admin, prefix + "withdraw", { ...pending, canWithdraw: true }, expected);
    await withdraw(); // 财务未同步；前端伪造许可无效
    statusChangedAt = first.statusChangedAt;
    state = "ready";
    const shown = await detail();
    assert.equal(shown.finance.canWithdraw, true);
    canWithdraw = false; // 开着旧页面，财务已不允许撤回；仅 ready 不能推断
    await withdraw();
    assert.equal((await detail()).finance.canWithdraw, false);
    canWithdraw = true;
    for (fault of ["down", "missing", "mark", "receiptNo", "oldApi", "text"]) await withdraw();
    fault = "inconsistent";
    for (state of ["waiting", "review", "completed", "unknown"]) await withdraw();
    assert.equal((await waybill()).status, "originTransferPending");
    await call(staff, loading, { trackingNo: s.trackingNo }, 400);
    fault = "holdDown"; state = "ready";
    const noRelease = await detail();
    assert.equal(noRelease.finance.state, "unavailable");
    assert.equal(noRelease.finance.canWithdraw, true); // 只有扣货服务中断，撤回许可仍是本次的
    fault = ""; held = true;
    const heldTicket = await detail();
    assert.equal(heldTicket.finance.state, "held");
    assert.equal(heldTicket.finance.canWithdraw, true); // 撤回仍在仓，不是放货
    const beforeWithdraw = requests;
    await withdraw(200);
    assert.equal(requests - beforeWithdraw, 1);
    const changes = await db.auditLog.findMany({
      where: { ...scope, resourceType: "OriginTransfer", resourceId: transferId }, select: { afterJson: true },
    });
    const audit = changes.map(row => JSON.parse(row.afterJson!)).find(row => row.status === "inWarehouseCN");
    assert.equal(audit.requestedAt, first.statusChangedAt);
    assert.ok(Number.isFinite(Date.parse(audit.withdrawalVerifiedAt)));
    assert.equal((await db.warehouseLocation.findUniqueOrThrow({ where: { id: loc.id } })).shipmentId, s.shipmentId);
    held = false;
    console.log("PASS 撤回以本次财务实时许可为准；旧接口、伪造、非布尔、串票、未同步及异常均拦截，撤回不等于放货");
    assert.equal((await waybill()).status, "inWarehouseCN");
    await call(staff, "/staff/shipments/track/delete-log", { logId: s.shipmentId + "_receipt" }, 409);
    await call(staff, prefix + "request", { ...initial, ...methods }, 409);
    await call(staff, prefix + "request", { ...await detail(), ...methods }, 409); // 撤回还未同步
    state = "waiting";
    statusChangedAt = warehouseAt.toISOString(); // 财务仍停在上次入仓。相同的 waiting 不能当作这次许可。
    await call(staff, prefix + "request", { ...await detail(), ...methods }, 409);
    assert.equal((await waybill()).status, "inWarehouseCN");
    statusChangedAt = (await waybill()).statusChangedAt;
    const second = await apply(s.shipmentId);
    assert.notEqual(second.id, transferId);
    state = "ready"; statusChangedAt = first.statusChangedAt;
    const current = await detail();
    assert.equal(current.finance.state, "waiting");
    assert.equal(current.finance.canWithdraw, false);
    await call(staff, prefix + "withdraw", { ...current, transferId: second.id }, 409);
    const complete = { ...s, version: current.version, transferId: second.id, expensesChecked: true, actualCount: 4,
      proof: photo, carrier: "内部承运商", externalNo: "内部新单号", hasSurcharges: true };
    const finish = (extra: Row = {}, expected: number | number[] = 409) => call(staff, prefix + "complete", { ...complete, ...extra }, expected);
    await finish();
    await call(staff, prefix + "withdraw", pending, 409);
    statusChangedAt = second.changedAt;
    for (const error of ["down", "missing", "mark", "receiptNo", "oldApi", "text", "unsent", "noPreflight", "holdDown", "wrongNo", "stale"]) {
      fault = error; await finish();
    }
    fault = ""; state = "review"; await finish();
    state = "ready"; held = true; assert.equal((await detail()).finance.state, "held"); await finish();
    held = false; await finish({ hasSurcharges: false });
    await finish({ expensesChecked: false }); await finish({ actualCount: 3 });
    await finish({ proof: "fake" }, 400); await finish({ externalNo: "" }, 400);
    assert.equal((await waybill()).status, "originTransferPending");
    assert.equal((await detail()).finance.state, "ready");
    console.log("PASS 撤回再申请后旧回执失效；财务异常、扣货、账单待处理、费用变化、件数和凭证不全均拦截");

    canWithdraw = false; // 已核准减项的票可以完成交接，但不能再恢复运输
    const approved = await detail();
    assert.equal(approved.finance.state, "ready");
    assert.equal(approved.finance.canWithdraw, false);
    await call(staff, prefix + "withdraw", complete, 409);
    const both = await Promise.all([finish({}, [200, 409]), finish({}, [200, 409])]);
    assert.deepEqual(both.map(r => r.http).sort(), [200, 409]);
    const done = await waybill();
    assert.equal(done.status, "originTransferred");
    assert.equal(done.signedAt, null);
    assert.equal(done.warehouseConfirmedAt, warehouseAt.toISOString());
    assert.equal(classifyStatusGroup(done.status), "closed");
    assert.equal((await db.warehouseLocation.findUniqueOrThrow({ where: { id: loc.id } })).status, "EMPTY");
    assert.equal(await db.originTransfer.count({ where: { ...scope, state: "completed" } }), 1);
    assert.equal(await db.auditLog.count({ where: { ...scope, resourceType: "OriginTransfer" } }), 4);
    assert.equal(await db.statusLog.count({ where: { ...scope, toStatus: "originTransferred" } }), 1);
    await call(admin, prefix + "withdraw", complete, 409); await finish();
    await call(staff, loading, { trackingNo: s.trackingNo }, 400);
    state = "completed"; statusChangedAt = done.statusChangedAt;
    assert.equal((await detail()).finance.state, "completed");
    const adminDetail = (await call(admin, detailPath(s.shipmentId))).data;
    assert.equal(adminDetail.transfer.resolvedBy, staffId);
    assert.equal((await detail()).transfer.resolvedBy, undefined);
    const proofPath = prefix + "proof?id=" + second.id;
    await call(client, proofPath, undefined, 403); await call(other, proofPath, undefined, 404);
    assert.equal((await call(admin, proofPath)).data.proof, photo);
    const orderList = (await call(client, "/client/orders?trackingNo=" + s.trackingNo)).data;
    const search = (await call(client, "/client/shipments/search?trackingNo=" + s.trackingNo)).data;
    assert.equal(orderList.items[0].currentStatus, "originTransferred");
    assert.equal(orderList.items[0].statusGroup, "closed");
    assert.equal(search.items[0].currentStatus, "originTransferred");
    const track = (await call(client, "/client/shipments/track?trackingNo=" + s.trackingNo)).data;
    assert.match(JSON.stringify(track), /originTransferred/);
    for (const result of [orderList, search, track, done, (await call(staff, "/staff/shipments")).data, (await call(admin, "/admin/orders")).data]) {
      assert.doesNotMatch(JSON.stringify(result), /内部测试|内部承运商|内部新单号|data:image\/jpeg/);
      assert.ok(!JSON.stringify(result).includes(photo.slice(0, 100)));
    }
    console.log("PASS 重复交接仅一次；库位释放、凭证权限、财务原日期和客户轨迹无内部信息，不冒充签收");

    const b = await seed("B");
    state = "waiting"; statusChangedAt = warehouseAt.toISOString();
    await db.order.update({ where: { id: b.orderId }, data: { approvalStatus: "received" } });
    const bStart = await apply(b.shipmentId, "pickup");
    state = "ready"; statusChangedAt = bStart.changedAt; hasSurcharges = false; canWithdraw = true;
    const body = { ...b, version: (await detail(b.shipmentId)).version, transferId: bStart.id, proof: photo, expensesChecked: true, actualCount: 4, hasSurcharges: false };
    intercept = async () => { await call(admin, prefix + "withdraw", body); };
    await call(staff, prefix + "complete", body, 409);
    assert.equal((await waybill(b.trackingNo)).status, "inWarehouseCN");
    state = "waiting"; statusChangedAt = (await waybill(b.trackingNo)).statusChangedAt;
    const bNew = await apply(b.shipmentId, "pickup"); statusChangedAt = bNew.changedAt; state = "ready";
    const bFinal = { ...body, version: (await detail(b.shipmentId)).version, transferId: bNew.id };
    onReceipt = async () => { await call(staff, prefix + "complete", bFinal); };
    await call(admin, prefix + "withdraw", bFinal, 409);
    assert.equal((await waybill(b.trackingNo)).status, "originTransferred");
    console.log("PASS 查扣货期间撤回不放货；查撤回许可期间已交接不恢复装柜；无附加费自提凭证交接");

    const c = await seed("C");
    await db.shipment.create({ data: { ...scope, id: co + "_sub", warehouseId, orderId: c.orderId, trackingNo: c.trackingNo + "-1",
      parentTrackingNo: c.trackingNo, currentStatus: "inWarehouseCN", packageCount: 1 } });
    await call(staff, detailPath(c.shipmentId), undefined, 409);
    await call(staff, detailPath(co + "_sub"), undefined, 409);
    const d = await seed("D");
    await db.shipmentContainerItem.create({ data: { shipmentId: d.shipmentId, containerId: container.id, loadedVolumeM3: 1, loadedPieceCount: 4 } });
    await call(staff, detailPath(d.shipmentId), undefined, 409);
    const race = await seed("R");
    state = "waiting"; statusChangedAt = warehouseAt.toISOString();
    const raceDetails = await detail(race.shipmentId);
    const [loadResult, requestResult] = await Promise.all([
      call(staff, loading, { trackingNo: race.trackingNo }, [200, 400]),
      call(admin, prefix + "request", { ...raceDetails, ...methods }, [200, 409]),
    ]);
    assert.notEqual(loadResult.http === 200, requestResult.http === 200);
    const after = await waybill(race.trackingNo);
    assert.equal(after.status === "originTransferPending", requestResult.http === 200);
    assert.equal(after.containers.length, loadResult.http === 200 ? 1 : 0);
    console.log("PASS 实际装柜与申请并发只有一个能提交");
    await db.container.update({ where: { id: container.id }, data: { isFcl: true } });
    await call(staff, detailPath(d.shipmentId), undefined, 409);
    const e = await seed("E");
    await db.statusLog.update({ where: { id: e.shipmentId + "_receipt" }, data: { internalCorrection: true } });
    await call(staff, detailPath(e.shipmentId), undefined, 409);
    for (const currentStatus of ["pendingInbound", "loaded", "inWarehouseTH", "delivered", "cancelled"]) {
      await db.shipment.update({ where: { id: e.shipmentId }, data: { currentStatus } });
      await call(staff, detailPath(e.shipmentId), undefined, 409);
    }
    console.log("PASS 拆票、已装柜、整柜、内部纠错、待入库、泰国仓与终态均拦截");
    const g = await seed("G");
    const next = await apply(g.shipmentId, "forward");
    state = "ready"; statusChangedAt = next.changedAt;
    const before = await detail(g.shipmentId);
    const logout = async () => { await call(staff, "/auth/logout", {}); };
    onReceipt = async () => { await call(admin, "/auth/logout", {}); };
    await call(admin, prefix + "withdraw", { ...g, transferId: next.id, version: before.version }, 401);
    assert.equal((await waybill(g.trackingNo)).status, "originTransferPending");
    console.log("PASS 撤回等待许可期间退出登录，不恢复装柜");
    intercept = logout;
    await call(staff, prefix + "complete", { ...body, ...g, transferId: next.id, version: before.version, carrier: "测试", externalNo: "X" }, 401);
    assert.equal((await waybill(g.trackingNo)).status, "originTransferPending");
    console.log("PASS 交接等财务回执期间退出登录，未放货");
  } finally {
    finance.close(); finance.closeAllConnections();
    await db.warehouseLocation.deleteMany({ where: { locationCode: co } });
    await db.originTransfer.deleteMany({ where: scope });
    await db.shipment.deleteMany({ where: scope });
    await db.container.deleteMany({ where: scope });
    await db.order.deleteMany({ where: scope });
    await db.auditLog.deleteMany({ where: { companyId: { in: [co, outsider] } } });
    await db.user.deleteMany({ where: { companyId: { in: [co, outsider] } } });
    await db.finance2WaybillChange.deleteMany({ where: scope });
    await db.finance2CustomerAgentChange.deleteMany({ where: scope });
    await db.$disconnect();
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
