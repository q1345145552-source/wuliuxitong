export const TRANSFER_METHODS = {
  pickup: "客户自提",
  carrier: "转交其他物流",
  forward: "代客转寄",
} as const;
export type TransferMethod = keyof typeof TRANSFER_METHODS;

export interface TransferCheck {
  state: "waiting" | "review" | "ready" | "completed" | "held" | "unavailable";
  /** 只表示能否撤回本次申请、恢复运输。与交接放货是两个独立判断。 */
  canWithdraw: boolean;
  hasSurcharges: boolean | null;
  checkedAt: string | null;
}

export interface TransferDetail {
  shipmentId: string;
  trackingNo: string;
  clientId: string;
  packageCount: number;
  version: string;
  transfer: null | {
    id: string;
    method: TransferMethod;
    reason: string;
    destination: string;
    instruction: string;
    state: "pending" | "completed";
    requestedAt: string;
    requestedBy?: string;
    resolvedAt: string | null;
    resolvedBy?: string | null;
    carrier: string | null;
    externalNo: string | null;
  };
  finance: TransferCheck | null;
}
