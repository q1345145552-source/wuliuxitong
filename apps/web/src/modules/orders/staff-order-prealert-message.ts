import { StaffOrderPrealertConflict } from "../../services/business-api";

/** 批量入口不放行撞单行，保留其余错误原来的提示。 */
export function staffOrderBatchFailureReason(error: unknown, fallback: string): string {
  if (error instanceof StaffOrderPrealertConflict) {
    const matches = error.matches.map(match => `预报单号 ${match.trackingNo || match.orderId}（唛头 ${match.clientId}）`).join("；");
    return `国内快递单号撞上客户预报单：${matches}。请到预报单审核确认收货；如果确实不是同一批货，请用单张创建订单，在提醒里选仍然新建`;
  }
  return error instanceof Error ? error.message : fallback;
}
