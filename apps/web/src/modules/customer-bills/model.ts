import type { CustomerBill, CustomerPayment } from "../../../../../packages/shared-types/customer-bills";

export const BILLS_PATH = "/client/finance2-bills";

// 金额仅插入千位分隔符；不丢小数位，不经 JS 浮点数。
export function money(amount: string, currency: "CNY" | "THB" = "CNY"): string {
  const [whole, fraction] = amount.split(".");
  const digits = whole.replace(/^-/, "");
  const first = digits.length % 3 || 3;
  const groups = [digits.slice(0, first)];
  for (let i = first; i < digits.length; i += 3) groups.push(digits.slice(i, i + 3));
  return (amount.startsWith("-") ? "−" : "") + (currency === "THB" ? "฿" : "¥") + groups.join(",") + "." + fraction;
}

export function positive(amount: string): boolean {
  return !amount.startsWith("-") && /[1-9]/.test(amount);
}

// 财务给的日期是泰国日历日；比较 YYYY-MM-DD 即可，不转时区，保持同一天的原始顺序。
export function visibleBills(bills: CustomerBill[], all: boolean) {
  return bills.filter(b => all || b.status !== "paid").sort((a, b) => b.sentOn.localeCompare(a.sentOn));
}

export function latestPayments(payments: CustomerPayment[]) {
  return payments.slice().sort((a, b) => b.receivedOn.localeCompare(a.receivedOn));
}
