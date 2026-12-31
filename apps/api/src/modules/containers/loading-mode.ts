import type { Prisma } from "@prisma/client";
import { isLoadingMode, loadingModeProblem } from "../../../../../packages/shared-types/loading-mode";
import { BusinessError } from "../core/business-error";
import { displayNoOr, displayNosForMessage } from "../shipments/display-tracking-no";

type Tx = Prisma.TransactionClient;
type Operator = { companyId: string; userId: string; role: string };

/** 调用方已持有柜锁，装/卸货和改柜方式串行。先核归属，不下发别家的单号。 */
export async function loadCargoModes(tx: Tx, companyId: string, containerId: string) {
  const items = await tx.shipmentContainerItem.findMany({
    where: { containerId },
    select: { shipmentId: true, shipment: { select: {
      // parentTrackingNo：报错里写对外显示的号要用（2026-12-30 没分柜不显示 -1 第二批）
      companyId: true, trackingNo: true, parentTrackingNo: true, currentStatus: true, transportMode: true, order: { select: { transportMode: true } },
    } } },
  });
  for (const { shipment } of items) {
    if (shipment.companyId !== companyId) throw new BusinessError("柜内运单归属异常，请联系管理员", 409, "VALIDATION_ERROR");
  }
  return items;
}

export async function assertCargoMode(tx: Tx, companyId: string, items: Awaited<ReturnType<typeof loadCargoModes>>, mode: string | null) {
  if (!isLoadingMode(mode)) throw new BusinessError("请先为本柜选择海运或陆运", 409, "VALIDATION_ERROR");
  for (const { shipment } of items) {
    const reason = loadingModeProblem(mode, shipment.transportMode ?? shipment.order.transportMode);
    if (reason) {
      /* 话里写对外显示的号（2026-12-30 没分柜不显示 -1 第二批，Codex / dsh 审查第 1 轮）：没分柜的子单写原单号，跟装柜管理页面上一样。
         只在真要报错时查；接下来就是报错回滚，在事务里多查一句没关系，查不出来照旧写子单号。句子外壳不动（泰语正则认它） */
      const trackingNo = displayNoOr(await displayNosForMessage(tx, companyId, [shipment]), shipment.trackingNo);
      throw new BusinessError(trackingNo + "：" + reason + "，请核对柜内运单", 409, "VALIDATION_ERROR");
    }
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
    select: { trackingNo: true, parentTrackingNo: true },
  });
  if (loaded) {
    // 话里写对外显示的号（2026-12-30 第二批，Codex / dsh 审查第 1 轮）；接下来就是报错回滚。句子外壳不动（泰语正则认它）
    const trackingNo = displayNoOr(await displayNosForMessage(tx, companyId, [loaded]), loaded.trackingNo);
    throw new BusinessError(
      trackingNo + " 已装柜，不能单独修改运单运输方式。请核对装柜记录，本次修改未保存。", 409, "VALIDATION_ERROR",
    );
  }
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
