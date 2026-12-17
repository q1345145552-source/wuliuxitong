/** 财务 §13：客户视图。金额一律是十进制字符串，不在物流端计价或抵减。 */
interface Settlement {
  paid: string;
  checking: string;
  outstanding: string;
}

interface Adjustments {
  reduced: string;
  fxWriteoff: string;
}

export interface CustomerBill extends Settlement, Adjustments {
  billNo: string;
  kind: "bulk" | "fcl";
  month: string | null;
  sentOn: string;
  dueDate: string | null;
  currency: "CNY";
  total: string;
  status: "unpaid" | "partial" | "paid" | "overdue";
  overdueDays: number;
  thb: (Settlement & { rate: string; total: string }) | null;
}

export interface CustomerPayment {
  id: number;
  kind: "transfer" | "credit" | "balance";
  receivedOn: string;
  amount: string;
  thbAmount: string | null;
  status: "checking" | "received";
  paidByAgent: boolean;
  allocations: { billNo: string; amount: string }[];
  toCredit: string;
}

export interface CustomerStatement {
  serverTime: string;
  /** 物流客户侧只展示唛头，不含财务内部客户名。 */
  mark: string;
  currency: "CNY";
  summary: Settlement & Adjustments & {
    billed: string;
    overdue: string;
    credit: string;
    billCount: number;
    unpaidCount: number;
  };
  bills: CustomerBill[];
  payments: CustomerPayment[];
}

export type CustomerBillsResponse = ({ state: "ok" } & CustomerStatement)
  | { state: "empty" } | { state: "unavailable" };
