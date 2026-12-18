import type { TransferCheck } from "../../../../../packages/shared-types/origin-transfer";
import { checkHold, CHECK_TIMEOUT_MS, getFinance2Json } from "../finance2-holds/client";
import { readFinance2Remote } from "../finance2-holds/config";

type Ticket = { clientId: string; trackingNo: string; requestedAt: Date; resolvedAt: Date | null };
const UNKNOWN: TransferCheck = { state: "unavailable", hasSurcharges: null, checkedAt: null };
const WAITING: TransferCheck = { ...UNKNOWN, state: "waiting" };

// 不能用观察模式、缓存的未扣货或另一轮申请的回执代替放行。网络请求在事务外做。
export async function checkTransferFinance(ticket: Ticket): Promise<TransferCheck> {
  const { remote } = readFinance2Remote();
  if (!remote) return UNKNOWN;
  const { clientId: customerMark, trackingNo: waybillNo } = ticket;
  const query = new URLSearchParams({ customerMark, waybillNo });
  const response = await getFinance2Json(remote, `${remote.apiBase}/origin-transfer/check?${query}`, CHECK_TIMEOUT_MS, 8192);
  if (response.kind !== "ok") return response.status === 404 ? WAITING : UNKNOWN;
  const body = response.value as Record<string, unknown> | null;
  if (!body || body.customerMark !== customerMark || body.waybillNo !== waybillNo
    || typeof body.hasSurcharges !== "boolean") return UNKNOWN;
  if (body.state === "waiting") return WAITING;
  if (body.statusChangedAt !== (ticket.resolvedAt ?? ticket.requestedAt).toISOString()) return WAITING;
  const { hasSurcharges } = body;
  if (body.state === "review") return { ...UNKNOWN, state: "review", hasSurcharges };
  if (ticket.resolvedAt) return body.state === "completed" ? { ...UNKNOWN, state: "completed", hasSurcharges } : UNKNOWN;
  if (body.state !== "ready") return UNKNOWN;

  const hold = await checkHold(remote, customerMark, waybillNo);
  if (hold.kind !== "ok" || Math.abs(Date.now() - hold.value.checkedAt.getTime()) > 90_000) return UNKNOWN;
  return { state: hold.value.blocked ? "held" : "ready", hasSurcharges, checkedAt: hold.value.checkedAt.toISOString() };
}
