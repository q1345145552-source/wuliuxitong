// 交接包 §13：样例 1～6 只替换唛头、客户名，另两份是财务 404/401（见连库测试）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { parseCustomerBills } from "../apps/api/src/modules/finance2-bills/views";
import fixtures from "./fixtures/finance2-bills.json";

const [normal, paid, thai, agent] = fixtures.success;

function withoutName<T extends { name: unknown }>({ name: _internal, ...statement }: T) {
  return statement;
}

test("真实入口注册客户账单接口", () => {
  assert.match(readFileSync("apps/api/src/main.ts", "utf8"), /^registerFinance2BillsRoutes\(app\);/m);
});

for (const [index, sample] of fixtures.success.entries()) {
  test(`样例 ${index + 1}：仅去掉内部姓名，金额、币种、顺序、核对中和余额原样保留`, () => {
    assert.deepEqual(parseCustomerBills(sample, sample.mark), withoutName(sample));
  });
}

test("前端只收唛头，财务的内部姓名不参与身份判断，也不进入响应", () => {
  const expected = withoutName(normal);
  for (const input of [expected, ...["PRIVATE_FIXTURE", null, { private: true }].map(name => ({ ...normal, name }))]) {
    const result = parseCustomerBills(input, normal.mark);
    assert.ok(result && !("name" in result));
    assert.deepEqual(result, expected);
  }
});

test("只能查自己；忽略唛头大小写和首尾空格，不接受另一客户或缺少唛头", () => {
  const changed = { ...normal, mark: ` ${normal.mark.toLowerCase()} ` };
  assert.deepEqual(parseCustomerBills(changed, normal.mark), withoutName(changed));
  for (const mark of [paid.mark, "", undefined, null, 42, normal.mark + "x"]) {
    assert.equal(parseCustomerBills({ ...normal, mark }, normal.mark), null);
  }
});

test("每一层只拿客户能看的字段，不透传内部备注、凭证、人员、运费详情", () => {
  const extra = {
    ...thai, operatorName: "私有", summary: { ...thai.summary, note: "私有" },
    bills: thai.bills.map(b => ({ ...b, freight: [1], thb: { ...b.thb, extra: true } })),
    payments: thai.payments.map(p => ({
      ...p, slipImage: "私有", suspiciousReason: "私有",
      allocations: p.allocations.map(a => ({ ...a, internalId: 12 })),
    })),
  };
  assert.deepEqual(parseCustomerBills(extra, thai.mark), withoutName(thai));
});

test("整柜月份和应付日期可空、余额抵扣、同一付款分多张账、汇差字符串", () => {
  const input = {
    ...agent,
    summary: { ...agent.summary, fxWriteoff: "0.01" },
    bills: [{ ...agent.bills[0], month: null, dueDate: null }, agent.bills[1]],
    payments: [{ ...agent.payments[0], kind: "credit", allocations: agent.payments.flatMap(p => p.allocations) }],
  };
  assert.deepEqual(parseCustomerBills(input, agent.mark), withoutName(input));
});

test("200 的空列表仍保留财务余额，不能当作 404 丢掉", () => {
  const input = {
    ...paid, bills: [], payments: [],
    summary: { ...paid.summary, billed: "0.00", paid: "0.00", billCount: 0 },
  };
  assert.deepEqual(parseCustomerBills(input, paid.mark), withoutName(input));
});

test("坏数据整份拒绝，不把部分账、错误币种、作废账、内部状态或不可见账单号发给客户", () => {
  const b = thai.bills[0];
  const p = thai.payments[0];
  const bill = (patch: object) => ({ ...thai, bills: [{ ...b, ...patch }, thai.bills[1]] });
  const payment = (patch: object) => ({ ...thai, payments: [{ ...p, ...patch }] });
  const bad: unknown[] = [
    null, [], {}, { ...thai, currency: "THB" }, { ...thai, serverTime: "2026-12-17" },
    { ...thai, summary: { ...thai.summary, paid: 1550 } }, { ...thai, summary: { ...thai.summary, checking: "0.0" } },
    { ...thai, summary: { ...thai.summary, outstanding: undefined } }, { ...thai, bills: [b] },
    { ...thai, bills: [b, b] }, { ...thai, payments: null },
    { ...thai, payments: [p, p] }, { ...thai, summary: { ...thai.summary, unpaidCount: 3 } },
    bill({ dueDate: "2026-04-31" }), bill({ status: "voided" }), bill({ kind: "draft" }),
    bill({ total: 2000 }), bill({ thb: { ...b.thb, paid: "5,000.00" } }), bill({ currency: "USD" }),
    payment({ status: "suspected" }), payment({ paidByAgent: 1 }), payment({ thbAmount: 5000 }),
    payment({ toCredit: "1e2" }), payment({ allocations: [{ billNo: "未发送", amount: "1.23" }] }),
    payment({ allocations: [{ billNo: b.billNo, amount: 1.23 }] }),
  ];
  for (const [index, input] of bad.entries()) {
    assert.equal(parseCustomerBills(input, thai.mark), null, `未拦下坏数据 #${index + 1}`);
  }
});
