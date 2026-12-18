/**
 * 尾货客户上传：给卖家的提醒挂钩（2026-12-18，第 99 轮）。第 102 轮在这里接手机推送（审核通过、被退回、改动通过 / 退回、有成交）。
 *
 * 本轮只记一行日志（只记事件、条数和编号，不记品名、价格、买家）。所有调用都在改动提交成功以后，
 * 这里出任何错都自己接住，不影响审核、确认账单这些操作本身。
 */
import { logger } from "../core/logger";

export type SellerEvent =
  | { kind: "product_approved" | "product_rejected"; companyId: string; sellerId: string; productId: string }
  | { kind: "revision_approved" | "revision_rejected"; companyId: string; sellerId: string; productId: string; revisionId: string }
  | { kind: "settlements_created"; companyId: string; sellerId: string; settlementIds: string[] };

/** 测试用：拿到最近的几条（只在内存里，最多 50 条） */
const recent: SellerEvent[] = [];

export function notifySeller(event: SellerEvent): void {
  try {
    recent.push(event);
    if (recent.length > 50) recent.shift();
    logger.info("尾货卖家提醒（第 102 轮接推送，本轮只记日志）", {
      module: "clearance",
      kind: event.kind,
      sellerId: event.sellerId,
      ...("settlementIds" in event ? { count: event.settlementIds.length } : { productId: event.productId }),
    });
  } catch {
    /* 挂钩出错不影响主流程 */
  }
}

export function __recentSellerEventsForTest(): SellerEvent[] {
  return [...recent];
}
