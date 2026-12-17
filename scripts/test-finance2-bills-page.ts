// 客户账单页：复用真实的 React 卡片和财务入口的样例，控制两处选择状态，检查两页签的输出。
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { parseCustomerBills } from "../apps/api/src/modules/finance2-bills/views";
import { labels, type BillLanguage } from "../apps/web/src/modules/customer-bills/labels";
import * as model from "../apps/web/src/modules/customer-bills/model";
import { roleFunctionGroups } from "../apps/web/src/modules/layout/menu-config";
import type { CustomerStatement } from "../packages/shared-types/customer-bills";
import fixtures from "./fixtures/finance2-bills.json";

const samples = fixtures.success.map(sample => {
  const parsed = parseCustomerBills(sample, sample.mark);
  assert.ok(parsed);
  return parsed;
});
const [normal, paid, thai, agent, many, pending] = samples;
const webRequire = createRequire(resolve("apps/web/package.json"));
const React = webRequire("react");
const { renderToStaticMarkup } = webRequire("react-dom/server");
const code = ts.transpileModule(readFileSync("apps/web/src/modules/customer-bills/Statement.tsx", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
function render(data: CustomerStatement, view: "unpaid" | "all" | "payments", language: BillLanguage = "zh"): string {
  const states = [view === "all", view === "payments"];
  const exports: Record<string, unknown> = {};
  runInNewContext(code, {
    exports,
    require(name: string) {
      if (name === "./model") return model;
      if (name === "react") return { useState: () => [states.shift(), () => {}] };
      if (name.endsWith(".css")) return { __esModule: true, default: {} };
      return webRequire(name);
    },
  });
  return renderToStaticMarkup(React.createElement(exports.Statement, { data, t: labels[language] }));
}

test("只有客户菜单加入口，两个客户端取同一路径，不传用户参数", () => {
  for (const [role, groups] of Object.entries(roleFunctionGroups)) {
    const links = groups.flatMap(g => g.items).filter(i => i.href === "/client/bills");
    assert.deepEqual(links.map(i => i.label), role === "client" ? ["我的账单"] : []);
  }
  assert.equal(model.BILLS_PATH, "/client/finance2-bills");
  for (const path of ["client", "m"]) {
    const code = readFileSync("apps/web/src/app/" + path + "/bills/page.tsx", "utf8");
    assert.match(code, /\(BILLS_PATH, \{/);
    assert.doesNotMatch(code, /\?mark|FINANCE2_|localStorage|sessionStorage/);
  }
});

test("湘泰账单标题跟随页内语言，尾货账单和工作台原来的标题不变", async () => {
  const frame = "../apps/web/src/modules/layout/WorkbenchFrame";
  const { resolveWorkbench } = await import(frame);
  for (const lang of ["zh", "th", "en"] as const) {
    assert.deepEqual(resolveWorkbench("/client/bills/", lang), { allowedRole: ["client"], title: labels[lang].title });
    assert.equal(resolveWorkbench("/client", lang).title, "客户端工作台");
    assert.equal(resolveWorkbench("/staff/clearance/bills", lang).title, "尾货账单");
  }
});

test("只统计已发账单；200 空列表不能等同结清，也不丢余额和付款", () => {
  const empty: CustomerStatement = {
    ...paid, bills: [],
    summary: { billed: "0.00", paid: "0.00", reduced: "0.00", fxWriteoff: "0.00", checking: "0.00",
      overdue: "0.00", outstanding: "0.00", credit: "21.05", billCount: 0, unpaidCount: 0 },
    payments: [{ ...paid.payments[0], amount: "21.05", allocations: [], toCredit: "21.05" }],
  };
  const scope = { zh: "仅统计已发送的账单", th: "เฉพาะบิลที่ส่งให้คุณแล้ว", en: "Only bills sent to you" };
  for (const lang of ["zh", "th", "en"] as const) {
    for (const view of ["unpaid", "payments"] as const) {
      const html = render(empty, view, lang);
      assert.ok(html.includes(scope[lang]));
      assert.ok(html.includes("¥21.05") && html.includes("¥0.00"));
      assert.ok(!html.includes(labels[lang].allPaid));
      if (lang !== "zh") assert.doesNotMatch(html, /[\u3400-\u9fff]/);
      if (view === "payments") assert.ok(html.includes(labels[lang].toCredit));
    }
    assert.ok(render(normal, "unpaid", lang).includes(scope[lang]));
    assert.ok(render(paid, "unpaid", lang).includes(scope[lang]));
  }
  assert.match(render(empty, "unpaid"), /不代表全部费用已结清/);
});

test("账单和付款分配使用相同的完整长编号，不截断或插入字符", () => {
  const billNo = "B202612-" + "0123456789".repeat(6);
  const sample = { ...normal, bills: [{ ...normal.bills[0], billNo }],
    payments: [{ ...normal.payments[0], allocations: [{ billNo, amount: "33.45" }] }] };
  for (const view of ["all", "payments"] as const) {
    assert.ok(render(sample, view).includes(billNo));
  }
});

test("字符串显示精度、大额与零值条件", () => {
  assert.equal(model.money("9007199254740993.09"), "¥9,007,199,254,740,993.09");
  assert.equal(model.money("123456.00", "THB"), "฿123,456.00");
  assert.equal(model.money("0.01"), "¥0.01");
  assert.equal(model.positive("0.00"), false);
  assert.equal(model.positive("-13.00"), false);
  assert.equal(model.positive("0.01"), true);
});

test("六份样例的汇总、默认未付清、全部和付款记录；泰/英文字无漏翻", () => {
  for (const sample of samples) {
    for (const lang of ["zh", "th", "en"] as const) {
      const unpaid = render(sample, "unpaid", lang);
      const all = render(sample, "all", lang);
      const payments = render(sample, "payments", lang);
      for (const [html, count] of [[unpaid, sample.summary.unpaidCount], [all, sample.bills.length], [payments, sample.payments.length]] as const) {
        assert.equal((html.match(/<article/g) ?? []).length, count);
        for (const k of ["billed", "paid", "outstanding"] as const) assert.ok(html.includes(model.money(sample.summary[k])));
        if (lang !== "zh") assert.doesNotMatch(html, /[\u3400-\u9fff]/);
      }
      for (const b of sample.bills) {
        assert.equal(unpaid.includes(b.billNo), b.status !== "paid");
        assert.ok(all.includes(b.billNo));
      }
    }
  }
  assert.match(render(paid, "unpaid"), /账单已全部付清/);
  assert.match(render(paid, "payments"), /多付转入余额/);
  assert.doesNotMatch(render(paid, "all"), /其中已过期|核对中/);
  assert.match(render(normal, "unpaid"), /已过期 9 天/);
});

test("日期降序且不改上游数组；一次显示 40 张", () => {
  const before = JSON.stringify(many);
  const sorted = model.visibleBills(many.bills, true);
  assert.equal(sorted.length, 40);
  assert.equal(model.visibleBills(many.bills, false).length, 8);
  assert.ok(sorted.every((b, i) => !i || b.sentOn <= sorted[i - 1].sentOn));
  const payments = model.latestPayments(many.payments);
  assert.ok(payments.every((p, i) => !i || p.receivedOn <= payments[i - 1].receivedOn));
  assert.equal(JSON.stringify(many), before);
});

test("泰铢大字、人民币小字；代理代付与物流余额分别标明，核对中不当到账", () => {
  assert.match(render(thai, "unpaid"), /<strong>฿10,000\.00<\/strong><small>¥2,000\.00/);
  assert.match(render(thai, "payments"), /<strong>฿5,000\.00<\/strong><small>¥1,000\.00/);
  const html = render(agent, "payments");
  assert.match(html, /代理代付/);
  assert.match(html, /物流余额扣款/);
  assert.match(render(agent, "unpaid"), /整柜/);
  assert.match(render(pending, "payments"), /核对中/);
  assert.match(render(pending, "payments"), /待核对分配/);
  assert.doesNotMatch(render(pending, "payments"), /data-tone="received"/);
});

test("多张分配、核对后转余额、两类减免不合算，空日期不显示 null", () => {
  const sample: CustomerStatement = {
    ...agent, summary: { ...agent.summary, reduced: "20.00", fxWriteoff: "0.12" },
    bills: agent.bills.map(b => ({ ...b, month: null, dueDate: null })),
    payments: [{ ...agent.payments[0], kind: "credit", status: "checking", toCredit: "4.10",
      allocations: agent.payments.flatMap(p => p.allocations) }],
  };
  const payments = render(sample, "payments");
  assert.match(payments, /多付款抵扣/);
  assert.match(payments, /核对后转入余额/);
  assert.doesNotMatch(payments, /多付转入余额/);
  for (const a of sample.payments[0].allocations) assert.ok(payments.includes(a.billNo) && payments.includes(model.money(a.amount)));
  assert.match(payments, /¥20\.00/);
  assert.match(payments, /¥0\.12/);
  assert.doesNotMatch(render(sample, "all"), /null|应付|undefined/);
});
