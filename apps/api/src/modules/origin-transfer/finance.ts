import type { TransferCheck } from "../../../../../packages/shared-types/origin-transfer";
import { checkHold, CHECK_TIMEOUT_MS, getFinance2Json } from "../finance2-holds/client";
import { readFinance2Remote, type Finance2Remote } from "../finance2-holds/config";

type Ticket = { clientId: string; trackingNo: string; requestedAt: Date; resolvedAt: Date | null };
const UNKNOWN: TransferCheck = { state: "unavailable", canWithdraw: false, hasSurcharges: null, checkedAt: null };
const WAITING: TransferCheck = { ...UNKNOWN, state: "waiting" };

type Identity = Pick<Ticket, "clientId" | "trackingNo">;

async function receipt(remote: Finance2Remote, ticket: Identity) {
  const { clientId: customerMark, trackingNo: waybillNo } = ticket;
  const query = new URLSearchParams({ customerMark, waybillNo });
  const response = await getFinance2Json(remote, `${remote.apiBase}/origin-transfer/check?${query}`, CHECK_TIMEOUT_MS, 8192);
  if (response.kind !== "ok") return response.status === 404 ? "missing" : null;
  const body = response.value as Record<string, unknown> | null;
  if (!body || body.customerMark !== customerMark || body.waybillNo !== waybillNo
    || typeof body.hasSurcharges !== "boolean" || typeof body.canWithdraw !== "boolean"
    || typeof body.hasUnsentFreightBill !== "boolean"
    || (body.canWithdraw && body.state !== "ready") || (body.state === "ready" && body.hasUnsentFreightBill)) return null;
  return { state: body.state, statusChangedAt: body.statusChangedAt, canWithdraw: body.canWithdraw,
    hasSurcharges: body.hasSurcharges, hasUnsentFreightBill: body.hasUnsentFreightBill };
}

// 未发原账可能还含其他票已批的减项，无法作废。先处理账单，不能先锁住货再发现两边都退不回。
// 财务回的状态时间要跟这票现在最后一条状态的时间一模一样，才算财务已经同步到眼前这一步（财务那边就是存的我们推过去的这个时间）：
// 空的 = 财务从没同步过这票；对不上 = 财务还停在以前（比如刚撤回、财务还没收到）—— 原账、减项都可能是旧的，一律不写申请。
// （2026-12-19 接手 Codex 12-18 复审：测试已加「noStatusTime」和「撤回后财务仍停在上次入仓」，代码没跟上）
export async function preflightTransfer(ticket: Identity & { lastAt: Date }) {
  const { remote } = readFinance2Remote();
  const body = remote && await receipt(remote, ticket);
  if (!body || body === "missing") return "unavailable";
  if (body.statusChangedAt !== ticket.lastAt.toISOString()) return "unavailable";
  if (body.hasUnsentFreightBill) return "unsent";
  return body.state === "waiting" ? "ok" : "unavailable";
}

// 只认本次申请的新版回执。旧版 ready 可能只是一句处理说明，不足以交接或撤回。
async function readDecision(remote: Finance2Remote, ticket: Ticket): Promise<TransferCheck> {
  const body = await receipt(remote, ticket);
  if (body === "missing") return WAITING;
  if (!body) return UNKNOWN;
  if (body.state === "waiting") return WAITING;
  if (body.statusChangedAt !== (ticket.resolvedAt ?? ticket.requestedAt).toISOString()) return WAITING;
  const { hasSurcharges } = body;
  if (body.state === "review") return { ...UNKNOWN, state: "review", hasSurcharges };
  if (ticket.resolvedAt) return body.state === "completed" ? { ...UNKNOWN, state: "completed", hasSurcharges } : UNKNOWN;
  return body.state === "ready" ? { state: "ready", canWithdraw: body.canWithdraw, hasSurcharges, checkedAt: null } : UNKNOWN;
}

// 撤回后货仍在仓，既不消除扣货也不需要放货许可。不能使用客户端或上次详情里的值。
export async function canWithdrawTransfer(ticket: Ticket): Promise<boolean> {
  const { remote } = readFinance2Remote();
  if (!remote || ticket.resolvedAt) return false;
  return (await readDecision(remote, ticket)).canWithdraw;
}

// 交接还需要实时核对扣货，观察模式和上次的缓存一律不能代替。
export async function checkTransferFinance(ticket: Ticket): Promise<TransferCheck> {
  const { remote } = readFinance2Remote();
  if (!remote) return UNKNOWN;
  const decision = await readDecision(remote, ticket);
  if (decision.state !== "ready") return decision;
  const hold = await checkHold(remote, ticket.clientId, ticket.trackingNo);
  if (hold.kind !== "ok" || Math.abs(Date.now() - hold.value.checkedAt.getTime()) > 90_000) {
    return { ...decision, state: "unavailable" };
  }
  return { ...decision, state: hold.value.blocked ? "held" : "ready", checkedAt: hold.value.checkedAt.toISOString() };
}
