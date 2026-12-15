import type { Prisma } from "@prisma/client";
import { isLoadingMode, loadingModeProblem } from "../../../../../packages/shared-types/loading-mode";
import { BusinessError } from "../core/business-error";

type Tx = Prisma.TransactionClient;
type Operator = { companyId: string; userId: string; role: string };

/** 调用方已持有柜锁，装/卸货和改柜方式串行。先核归属，不下发别家的单号。 */
export async function loadCargoModes(tx: Tx, companyId: string, containerId: string) {
  const items = await tx.shipmentContainerItem.findMany({
    where: { containerId },
    select: { shipmentId: true, shipment: { select: {
      companyId: true, trackingNo: true, currentStatus: true, transportMode: true, order: { select: { transportMode: true } },
    } } },
  });
  for (const { shipment } of items) {
    if (shipment.companyId !== companyId) throw new BusinessError("柜内运单归属异常，请联系管理员", 409, "VALIDATION_ERROR");
  }
  return items;
}

export function assertCargoMode(items: Awaited<ReturnType<typeof loadCargoModes>>, mode: string | null) {
  if (!isLoadingMode(mode)) throw new BusinessError("请先为本柜选择海运或陆运", 409, "VALIDATION_ERROR");
  for (const { shipment } of items) {
    const reason = loadingModeProblem(mode, shipment.transportMode ?? shipment.order.transportMode);
    if (reason) throw new BusinessError(shipment.trackingNo + "：" + reason + "，请核对柜内运单", 409, "VALIDATION_ERROR");
  }
}

/** 改单已经锁住父运单。此时不能倒过来拿柜锁；有装柜关联时拒绝单独改父单方式。 */
export async function guardLoadedModeEdit(
  tx: Tx, companyId: string, orderId: string, next: string | undefined,
  parents: { transportMode: string | null; order: { transportMode: string } }[],
) {
  if (!next || parents.every(p => (p.transportMode ?? p.order.transportMode) === next && p.order.transportMode === next)) return;
  const loaded = await tx.shipment.findFirst({
    where: { companyId, orderId, containerItems: { some: {} } },
    select: { trackingNo: true },
  });
  if (loaded) throw new BusinessError(
    loaded.trackingNo + " 已装柜，不能单独修改运单运输方式。请核对装柜记录，本次修改未保存。", 409, "VALIDATION_ERROR",
  );
}

/** 建柜/改方式与审计一同提交，不往客户轨迹写内部操作。 */
export async function recordContainerMode(
  tx: Tx, auth: Operator, box: { id: string; containerNo: string; transportMode: string | null },
  previous?: string | null,
) {
  const create = previous === undefined;
  await tx.auditLog.create({ data: {
    companyId: auth.companyId, actorId: auth.userId, actorRole: auth.role,
    resourceType: "Container", resourceId: box.id, action: create ? "CREATE" : "UPDATE",
    beforeJson: create ? null : JSON.stringify({ transportMode: previous }),
    afterJson: JSON.stringify({ containerNo: box.containerNo, transportMode: box.transportMode }),
    remark: (create ? "新建柜子 " : "修改运输方式 ") + box.containerNo,
  } });
}
