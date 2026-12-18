import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { TRANSFER_METHODS, type TransferCheck, type TransferMethod } from "../../../../../packages/shared-types/origin-transfer";
import { prisma } from "../../db/prisma";
import { parseAuth, type HttpRequest, type MinimalHttpApp } from "../../server";
import { ARRIVAL_WAREHOUSE_IDS } from "../arrival-notices/rules";
import { BusinessError } from "../core/business-error";
import { ok, requireRole } from "../core/http-utils";
import { sniffImageBase64 } from "../core/image-sniff";
import { hideOperatorIdentity } from "../core/operator-visibility";
import { readFinance2Config } from "../finance2/config";
import { WAYBILL_NO_MAX_LEN } from "../finance2/paths";
import { readFinance2Remote } from "../finance2-holds/config";
import { canWithdrawTransfer, checkTransferFinance, preflightTransfer } from "./finance";

type Actor = NonNullable<HttpRequest["auth"]>;
type Tx = Prisma.TransactionClient;
type Fields = Record<string, unknown>;
type Action = "request" | "withdraw" | "complete";
const PENDING = "originTransferPending";
const DONE = "originTransferred";
const IN_CN = "inWarehouseCN";
const STALE = "运单或转出申请已变化，请刷新后重新核对，勿重复交货。";

function field(value: unknown, name: string, max = 128): string {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s || s.length > max || /[\x00-\x08\x0b-\x1f\x7f]/.test(s)) throw new BusinessError(`请填写${name}（最多 ${max} 字）`);
  return s;
}

function jpeg(input: unknown) {
  if (typeof input === "string" && input.length <= 2_800_000 && sniffImageBase64(input) === "image/jpeg") {
    const buf = Buffer.from(input, "base64");
    if (buf.length >= 256 && buf.length <= 2 * 1024 * 1024 && buf.readUInt16BE(buf.length - 2) === 0xffd9
      && buf.includes(Buffer.from([0xff, 0xda])) && buf.toString("base64") === input) return buf;
  }
  throw new BusinessError("请上传交接凭证照片（JPEG，最多 2 MB）");
}

function requestFields(body: Fields) {
  const method = field(body.method, "交接方式") as TransferMethod;
  if (!Object.prototype.hasOwnProperty.call(TRANSFER_METHODS, method)) throw new BusinessError("交接方式不正确");
  return {
    method, reason: field(body.reason, "转出原因", 300), destination: field(body.destination, "接货方和去向", 300),
    instruction: field(body.instruction, "客户指令凭据", 300),
  };
}

function conflict(message = STALE): never {
  throw new BusinessError(message, 409, "VALIDATION_ERROR");
}

// 每次只读取一票的业务快照。公司和原单身份必须完全一致，不能只凭运单号或前端缓存放货。
async function readTicket(tx: Tx, companyId: string, shipmentId: string) {
  const s = await tx.shipment.findFirst({
    where: { id: shipmentId, companyId, order: { companyId, client: { companyId, role: "client" } } },
    select: {
      orderId: true, trackingNo: true, warehouseId: true, currentStatus: true, updatedAt: true, packageCount: true,
      parentTrackingNo: true, containerNo: true, chaipaiState: { select: { shipmentId: true } }, delivery: { select: { id: true } },
      _count: { select: { containerItems: true, lastmileOrders: true } },
      warehouseLocation: { select: { id: true, warehouse: true, status: true } },
      order: { select: { clientId: true, warehouseId: true, approvalStatus: true, packageCount: true, updatedAt: true,
        transportMode: true, _count: { select: { shipments: true } } } },
      statusLogs: { select: { changedAt: true, toStatus: true, internalCorrection: true }, orderBy: [{ changedAt: "desc" }, { id: "desc" }] },
    },
  });
  if (!s) throw new BusinessError("未找到本公司运单", 404, "NOT_FOUND");
  const { order, warehouseLocation: location, statusLogs: logs } = s;
  if (![IN_CN, PENDING, DONE].includes(s.currentStatus) || !["approved", "received"].includes(order.approvalStatus)
    || !["sea", "land"].includes(order.transportMode) || s.warehouseId !== order.warehouseId
    || !(ARRIVAL_WAREHOUSE_IDS as readonly string[]).includes(order.warehouseId)
    || s.chaipaiState || s.delivery || s._count.lastmileOrders || !order.clientId.trim() || !s.trackingNo.trim()) {
    conflict("仅支持国内仓已正式入库、尚未发走的普通散货");
  }
  if (s.trackingNo.trim() !== s.trackingNo || s.trackingNo.length > WAYBILL_NO_MAX_LEN || order.clientId.trim() !== order.clientId
    || order.clientId.length > 128 || /[\x00-\x1f\x7f/]/.test(s.trackingNo) || /[\x00-\x1f\x7f]/.test(order.clientId)) {
    conflict("运单号或唛头无法与财务准确核对，请先处理");
  }
  if (s.parentTrackingNo !== null || s.containerNo || s._count.containerItems || order._count.shipments !== 1
    || !s.packageCount || s.packageCount <= 0 || s.packageCount !== order.packageCount
    || await tx.shipment.findFirst({ where: { parentTrackingNo: s.trackingNo }, select: { id: true } })) {
    conflict("已装柜、分票或件数不符，不能整票转出。确实卸回的货请先办理实际退仓。");
  }
  const receipt = logs.find(log => log.toStatus === IN_CN);
  if (!receipt || receipt.internalCorrection || logs[0].toStatus !== s.currentStatus || logs[0].changedAt.getTime() > Date.now() + 1000
    || logs.some(l => !["created", "pendingInbound", IN_CN, "holdLoading", "loaded", PENDING, DONE].includes(l.toStatus))) {
    conflict("入库记录不完整、仅内部纠错或有发运历史，请人工核对");
  }
  if (location && (location.warehouse !== "CN" || location.status !== "OCCUPIED" || s.currentStatus === DONE)) conflict("库位异常，请先核对实物和库位");
  const transfer = await tx.originTransfer.findFirst({
    where: { companyId, shipmentId, state: { not: "withdrawn" } },
    select: {
      id: true, orderId: true, trackingNo: true, clientId: true, warehouseId: true, packageCount: true,
      reason: true, method: true, instruction: true, destination: true, state: true, requestedAt: true, requestedBy: true,
      resolvedAt: true, resolvedBy: true, carrier: true, externalNo: true,
    },
  });
  if (transfer ? (s.currentStatus !== (transfer.state === "pending" ? PENDING : DONE)
    || transfer.trackingNo !== s.trackingNo || transfer.clientId !== order.clientId || transfer.warehouseId !== s.warehouseId
    || transfer.orderId !== s.orderId || transfer.packageCount !== s.packageCount
    || (transfer.resolvedAt ?? transfer.requestedAt).getTime() !== logs[0].changedAt.getTime()) : s.currentStatus !== IN_CN) conflict();
  return {
    shipmentId, orderId: s.orderId, warehouseId: s.warehouseId, clientId: order.clientId, trackingNo: s.trackingNo,
    packageCount: s.packageCount, transfer, location, currentStatus: s.currentStatus, lastAt: logs[0].changedAt,
    version: [s.updatedAt.getTime(), order.updatedAt.getTime(), logs[0].changedAt.getTime()].join(":"),
  };
}

type Ticket = Awaited<ReturnType<typeof readTicket>>;
function assertVersion(ticket: Ticket, body: Fields, action: Action) {
  if (body.version !== ticket.version || body.trackingNo !== ticket.trackingNo || body.clientId !== ticket.clientId
    || body.packageCount !== ticket.packageCount || (action === "request" ? ticket.transfer !== null
      : ticket.transfer?.state !== "pending" || ticket.transfer.id !== body.transferId)) conflict();
}

async function recheckActor(req: HttpRequest, actor: Actor) {
  const live = await parseAuth(req.headers, req.path);
  if (!live || live.companyId !== actor.companyId || live.userId !== actor.userId || live.role !== actor.role) {
    throw new BusinessError("登录已失效，请重新登录", 401, "UNAUTHORIZED");
  }
}

async function change(req: HttpRequest, actor: Actor, action: Action) {
  const body = (req.body ?? {}) as Fields;
  const shipmentId = field(body.shipmentId, "运单 ID");
  const { companyId, userId } = actor;
  const details = action === "request" ? requestFields(body) : null;
  let handover: { proof: Buffer; carrier: string | null; externalNo: string | null; holdCheckedAt: Date; hasSurcharges: boolean } | null = null;
  if (details) {
    const cfg = readFinance2Config();
    if (!cfg.ok || cfg.cfg.companyId !== companyId || !readFinance2Remote().remote) conflict("本公司尚未接通财务转出核对，请联系管理员");
  }
  const ticket = await readTicket(prisma, companyId, shipmentId);
  assertVersion(ticket, body, action);
  if (action === "request") {
    const check = await preflightTransfer(ticket);
    if (check === "unsent") conflict("未申请成功，尚未暂停装柜。原运费账单还未发出，请先通知仓库留货，由财务核对原账和减项后再申请。");
    if (check !== "ok") conflict("未申请成功，尚未暂停装柜。请先通知仓库留货，待财务同步本票、核对原账后再申请。");
  } else {
    if (!ticket.transfer || companyId !== process.env.FINANCE2_COMPANY_ID) conflict();
    if (action === "withdraw") {
      if (!await canWithdrawTransfer(ticket.transfer)) {
        conflict("财务未确认本次申请可以撤回，仍暂停装柜。如已出账、减免或改号，请先联系财务。");
      }
    } else {
      if (body.actualCount !== ticket.packageCount || body.expensesChecked !== true) conflict("请核对整票实交件数及已发生费用");
      const pickup = ticket.transfer.method === "pickup";
      const carrier = pickup ? null : field(body.carrier, "新承运商");
      const externalNo = pickup ? null : field(body.externalNo, "新运单号");
      const proof = jpeg(body.proof);
      const finance = await checkTransferFinance(ticket.transfer);
      if (finance.state !== "ready" || finance.hasSurcharges === null || !finance.checkedAt
        || finance.hasSurcharges !== body.hasSurcharges) conflict("财务核对未通过或费用已变化，请刷新核对，暂勿交货");
      handover = { carrier, externalNo, proof, holdCheckedAt: new Date(finance.checkedAt), hasSurcharges: finance.hasSurcharges };
    }
  }
  const verifiedAt = Date.now();
  await recheckActor(req, actor);
  return prisma.$transaction(async (tx) => {
    const key = await tx.shipment.findFirst({
      where: { id: shipmentId, companyId, containerItems: { none: { container: { isFcl: true } } } },
      select: { orderId: true },
    });
    if (!key) conflict("运单不存在或属于整柜，不能转出");
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${key.orderId} AND company_id = ${companyId} FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${shipmentId} AND company_id = ${companyId} FOR UPDATE`;
    const ticket = await readTicket(tx, companyId, shipmentId);
    if (ticket.orderId !== key.orderId) conflict();
    assertVersion(ticket, body, action);
    if (Date.now() - verifiedAt > 5000) conflict("财务核对超时，请刷新核对后再操作");
    const { transfer, location, trackingNo, clientId, orderId, warehouseId, packageCount } = ticket;
    const now = new Date(Math.max(Date.now(), ticket.lastAt.getTime() + 1));
    const id = transfer?.id ?? randomUUID();
    let next: typeof PENDING | typeof DONE | typeof IN_CN;
    let remark: string;
    if (details) {
      next = PENDING;
      remark = "已暂停装柜，货物仍在国内仓";
      await tx.originTransfer.create({ data: {
        id, companyId, shipmentId, orderId, trackingNo, clientId, warehouseId, packageCount, ...details,
        state: "pending", requestedAt: now, requestedBy: userId,
      }, select: { id: true } });
    } else {
      if (!transfer) conflict();
      if (handover && location) {
        const released = await tx.warehouseLocation.updateMany({
          where: { id: location.id, shipmentId, warehouse: "CN", status: "OCCUPIED" },
          data: { shipmentId: null, status: "EMPTY", outAt: now, isAlerted: false, agingDays: 0 },
        });
        if (released.count !== 1) conflict();
      }
      next = handover ? DONE : IN_CN;
      remark = handover ? `国内仓整票交接完成（${TRANSFER_METHODS[transfer.method as TransferMethod]}），不再由我司承运` : "已撤回转出，恢复国内仓待装柜";
      const saved = await tx.originTransfer.updateMany({
        where: { id, state: "pending" },
        data: { state: handover ? "completed" : "withdrawn", resolvedAt: now, resolvedBy: userId, ...handover },
      });
      if (saved.count !== 1) conflict();
    }
    await tx.shipment.update({ where: { id: shipmentId }, data: { currentStatus: next, updatedAt: now, ...(handover ? { currentLocation: null } : {}) } });
    await tx.statusLog.create({ data: {
      id: `sl_ot_${randomUUID()}`, companyId, shipmentId, operatorId: userId, operatorRole: actor.role, operatorName: actor.name,
      fromStatus: ticket.currentStatus, toStatus: next, changedAt: now, remark,
    } });
    await tx.auditLog.create({ data: {
      companyId, actorId: userId, actorRole: actor.role, resourceType: "OriginTransfer", resourceId: id,
      action: "STATUS_CHANGE", remark, beforeJson: JSON.stringify({ shipmentId, status: ticket.currentStatus }),
      afterJson: JSON.stringify({ shipmentId, status: next, packageCount, location: location?.id ?? null,
        ...(action === "withdraw" ? { withdrawalVerifiedAt: new Date(verifiedAt), requestedAt: transfer?.requestedAt } : {}) }),
    } });
    return { id, currentStatus: next, changedAt: now };
  });
}

export function registerOriginTransferRoutes(app: MinimalHttpApp) {
  app.get("/staff/origin-transfer/detail", async (req, res) => {
    const actor = requireRole(req, res, ["staff", "admin"]);
    if (!actor) return;
    const ticket = await readTicket(prisma, actor.companyId, field(req.query.shipmentId, "运单 ID"));
    const { shipmentId, trackingNo, clientId, packageCount, version, transfer } = ticket;
    let finance: TransferCheck | null = null;
    if (transfer && actor.companyId === process.env.FINANCE2_COMPANY_ID) {
      finance = await checkTransferFinance(transfer);
      await recheckActor(req, actor);
    }
    ok(res, { shipmentId, trackingNo, clientId, packageCount, version, transfer: transfer ? hideOperatorIdentity(transfer, actor.role) : null, finance });
  });
  app.get("/staff/origin-transfer/proof", async (req, res) => {
    const actor = requireRole(req, res, ["staff", "admin"]);
    if (!actor) return;
    const row = await prisma.originTransfer.findFirst({
      where: { id: field(req.query.id, "申请 ID"), companyId: actor.companyId, state: "completed" }, select: { proof: true },
    });
    if (!row?.proof) throw new BusinessError("交接凭证不存在", 404, "NOT_FOUND");
    ok(res, { proof: row.proof.toString("base64") });
  });
  for (const action of ["request", "withdraw", "complete"] as const) {
    app.post(`/staff/origin-transfer/${action}`, async (req, res) => {
      const actor = requireRole(req, res, ["staff", "admin"]);
      if (actor) ok(res, await change(req, actor, action));
    });
  }
}
