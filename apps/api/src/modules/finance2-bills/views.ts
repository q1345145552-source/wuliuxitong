import type { CustomerStatement } from "../../../../../packages/shared-types/customer-bills";
import { BILL_KINDS, isMarkShaped } from "../finance2-balance/views";
import { zonedTime } from "../finance2-holds/client";

// 财务 §13。每层独立列出客户可见字段；不转换、累加金额，也不根据本地日期重判状态。
type Row = Record<string, unknown>;

export function canonicalMark(mark: string): string {
  return mark.trim().toLowerCase();
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("客户账单格式不符");
}

function row(value: unknown): Row {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Row;
}

function list(value: unknown): unknown[] {
  check(Array.isArray(value));
  return value;
}

function choice<const T extends string>(value: unknown, choices: readonly T[]): T {
  const match = choices.find(item => item === value);
  check(match !== undefined);
  return match;
}

function count(value: unknown): number {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return value;
}

function amount(value: unknown): string {
  check(typeof value === "string" && /^-?\d+\.\d{2}$/.test(value));
  return value;
}

function day(value: unknown): string {
  check(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value));
  const date = new Date(value + "T00:00:00Z");
  check(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value);
  return value;
}

function settlement(r: Row) {
  return { paid: amount(r.paid), checking: amount(r.checking), outstanding: amount(r.outstanding) };
}

function summary(value: unknown) {
  const s = row(value);
  return {
    billed: amount(s.billed), reduced: amount(s.reduced), fxWriteoff: amount(s.fxWriteoff),
    ...settlement(s), overdue: amount(s.overdue), credit: amount(s.credit),
    billCount: count(s.billCount), unpaidCount: count(s.unpaidCount),
  };
}

function baht(value: unknown) {
  if (value === null) return null;
  const t = row(value);
  check(typeof t.rate === "string" && /^\d+(?:\.\d{1,6})?$/.test(t.rate));
  return { rate: t.rate, total: amount(t.total), ...settlement(t) };
}

function bill(value: unknown) {
  const b = row(value);
  check(typeof b.billNo === "string" && b.billNo.trim() !== "" && !/[\x00-\x1f\x7f]/.test(b.billNo));
  check(b.month === null || (typeof b.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(b.month)));
  return {
    billNo: b.billNo, kind: choice(b.kind, BILL_KINDS), month: b.month,
    sentOn: day(b.sentOn), dueDate: b.dueDate === null ? null : day(b.dueDate),
    currency: choice(b.currency, ["CNY"]), total: amount(b.total),
    reduced: amount(b.reduced), fxWriteoff: amount(b.fxWriteoff), ...settlement(b),
    status: choice(b.status, ["unpaid", "partial", "paid", "overdue"]),
    overdueDays: count(b.overdueDays), thb: baht(b.thb),
  };
}

function payment(value: unknown, visibleBills: ReadonlySet<string>) {
  const p = row(value);
  check(typeof p.paidByAgent === "boolean");
  const allocations = list(p.allocations).map(item => {
    const a = row(item);
    // 付款分配也不能透露未发给该客户的账单号。
    check(typeof a.billNo === "string" && visibleBills.has(a.billNo));
    return { billNo: a.billNo, amount: amount(a.amount) };
  });
  return {
    id: count(p.id), kind: choice(p.kind, ["transfer", "credit", "balance"]),
    receivedOn: day(p.receivedOn), amount: amount(p.amount),
    thbAmount: p.thbAmount === null ? null : amount(p.thbAmount),
    status: choice(p.status, ["checking", "received"]), paidByAgent: p.paidByAgent,
    allocations, toCredit: amount(p.toCredit),
  };
}

/** 全量接口：不把部分列表当整份账交给客户。坏数据返回 null，绝不回传原文。 */
export function parseCustomerBills(body: unknown, expectedMark: string): CustomerStatement | null {
  try {
    const data = row(body);
    check(typeof data.mark === "string" && isMarkShaped(data.mark.trim()));
    check(canonicalMark(data.mark) === canonicalMark(expectedMark));
    check(typeof data.serverTime === "string" && data.serverTime.endsWith("+07:00") && zonedTime(data.serverTime));
    const totals = summary(data.summary);
    const bills = list(data.bills).map(bill);
    const visibleBills = new Set(bills.map(b => b.billNo));
    check(bills.length === totals.billCount && visibleBills.size === bills.length);
    check(totals.unpaidCount <= totals.billCount);
    const payments = list(data.payments).map(p => payment(p, visibleBills));
    check(new Set(payments.map(p => p.id)).size === payments.length);
    return {
      serverTime: data.serverTime, mark: data.mark, currency: choice(data.currency, ["CNY"]),
      summary: totals, bills, payments,
    };
  } catch {
    return null;
  }
}
