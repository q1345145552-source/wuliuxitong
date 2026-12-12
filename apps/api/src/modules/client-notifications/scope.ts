/**
 * Double H App 通知的口径：哪些步骤、哪些货算一条通知（2026-12-12，手机推送第 53 轮从 routes.ts 提出来）。
 *
 * 两处一起用，保证「通知页里看得到的」和「推到手机上的」是同一批：
 *   · 通知页的查询        client-notifications/routes.ts
 *   · 货物状态推送的检查  push-devices/shipment-status-push.ts
 * 改口径只改这里；改之前先想两边。
 */
import type { Prisma } from "@prisma/client";
import { NOTIFICATION_STATUSES as SHARED_STATUSES } from "../../../../../packages/shared-types/notification-steps";
import { EXCLUDE_FCL_ORDER } from "../core/fcl-scope";

/** 只通知这七个步骤（国内仓已入库、已开船、过境越南、清关已放行、到泰国仓、派送中、已签收）；清单和叫法在 shared-types 那一份里 */
export const NOTIFICATION_STATUSES: string[] = [...SHARED_STATUSES];

/** 哪些订单的货算数：审核通过的（和 /client/orders 一致），并且不是整柜的 */
export const NOTIFIABLE_ORDER = {
  approvalStatus: { in: ["approved", "shipped", "received"] },
  AND: [EXCLUDE_FCL_ORDER],
} satisfies Prisma.OrderWhereInput;

/**
 * 拆了子单的货：子单已有的步骤由子单各自通知，父单同一步不重复。
 * 给一批子单（各自带着已有的步骤），算出「哪一步、哪些父单不用再通知」。子单历史上有过的步骤也算。
 */
export function stepsCoveredByChildren(
  children: ReadonlyArray<{ parentTrackingNo: string | null; statusLogs: ReadonlyArray<{ toStatus: string }> }>,
): Array<{ toStatus: string; parentTrackingNos: string[] }> {
  return NOTIFICATION_STATUSES.map((status) => ({
    toStatus: status,
    parentTrackingNos: [...new Set(children
      .filter((child) => child.parentTrackingNo !== null && child.statusLogs.some((log) => log.toStatus === status))
      .map((child) => child.parentTrackingNo!))],
  })).filter((step) => step.parentTrackingNos.length > 0);
}
