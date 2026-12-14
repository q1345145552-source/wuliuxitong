/**
 * Double H App 尾货清仓第 74 轮（2026-12-14）：系统后台「询单工作台、账单、收款账户」页面。不连库、不起服务。
 * 页面真点一遍的验收在 Chrome 里做（见第 74 轮回复）；这里钉住规则和源码约定：
 *
 *   W1 词条：新加的标签 / 状态 / 系统提示 / 账单状态每个键两种语言都有；任务原文要求的几句中文一字不差
 *   W2 跟后端一致：状态、事件键、上限照后端；数量规则逐条跟后端 checkInquiryQty 比（提示意思一样）；收款账户检查逐条跟后端 parsePaymentAccount 比
 *   W3 规则：倒计时（到分钟、剩不到 2 小时变红、服务器时间差）、五个标签怎么分、搜索、按钮能不能点（接单 / 接手 / 延长一次 / 已出账单锁 / 结束只读）、
 *      出账单每一行（起批量、可选数量 = 现在可选 + 自己冻结的、单价两位小数、小计和总价不经过浮点）、能一起出单的询单、账单按钮、出单人显示、消息合并去重
 *   W4 菜单：管理员六项、员工四项（没有分类、收款账户）；询单工作台、账单对所有员工都显示（权限还没取到也显示）；询单工作台旁边挂「待接单 + 有未读」数字
 *   W5 页面：三页借员工端网址、外壳 staff+admin、顶栏标题跟语言切；要的权限（any / any / admin）；接口都在后端、不在 /staff/clearance/ 下；实时通道 clearance；
 *      没有浏览器自带弹窗
 *   W6 防连点 / 失败回原样 / 必填原因 / 先确认：源码约定
 *   W7 询单对话发消息的后台提示（照客服对话的那几句）都有泰语
 *   W8 CI 登记、新文件没有看不见的字符
 *
 * 用法：npm run test:clearance-workbench-pages
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as msgs from "../apps/web/src/modules/clearance-admin/messages";
import * as errs from "../apps/web/src/modules/clearance-admin/server-errors";
import * as rules from "../apps/web/src/modules/clearance-admin/rules";
import * as wr from "../apps/web/src/modules/clearance-admin/workbench-rules";
import * as backend from "../apps/api/src/modules/clearance/common";
import { roleFunctionGroups } from "../apps/web/src/modules/layout/menu-config";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
const WEB = "apps/web/src/modules/clearance-admin";
const API = "apps/api/src/modules/clearance";
const NEW_FILES = [
  `${WEB}/InquiryWorkbenchView.tsx`, `${WEB}/InquiryThread.tsx`, `${WEB}/BillComposer.tsx`, `${WEB}/BillDetails.tsx`, `${WEB}/BillsView.tsx`,
  `${WEB}/PaymentAccountView.tsx`, `${WEB}/Countdown.tsx`, `${WEB}/workbench-rules.ts`, "apps/web/src/services/clearance-workbench-api.ts",
  "apps/web/src/app/staff/clearance/inquiries/page.tsx", "apps/web/src/app/staff/clearance/bills/page.tsx", "apps/web/src/app/staff/clearance/payment-account/page.tsx",
  "scripts/test-clearance-workbench-pages.ts",
];
const THAI = /[฀-๿]/;
const CJK = /[一-鿿]/;

let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
}

const zh = (key: msgs.ClearanceMsgKey, vars?: Record<string, string | number>) => msgs.clearanceText("zh", key, vars);

async function main() {
  console.log("尾货清仓第 74 轮：询单工作台、账单、收款账户页面");
  const inq = await import("../apps/api/src/modules/clearance/inquiries");
  const bills = await import("../apps/api/src/modules/clearance/bills");
  const cs = await import("../apps/api/src/modules/cs-chat/routes");

  await check("W1 词条：标签 / 状态 / 事件 / 账单状态都有，任务原文的几句一字不差", () => {
    const th = msgs.TH as Record<string, string>;
    const all: string[] = [
      ...wr.INQUIRY_TABS.map((k) => `itab_${k}`), ...wr.INQUIRY_STATUSES.map((k) => `istatus_${k}`),
      ...wr.INQUIRY_EVENTS.map((k) => `ev_${k}`), ...wr.BILL_STATUSES.map((k) => `bill_${k}`),
      "inquiriesTitle", "billsTitle", "accountTitle", "countdown", "countdownOver",
    ];
    for (const k of all) {
      assert.ok(k in th && k in msgs.ZH, `少了词条 ${k}`);
      assert.ok(THAI.test(th[k]) && !CJK.test(th[k]), `泰语 ${k} 不对：${th[k]}`);
    }
    assert.equal(msgs.ZH.voidWarnConfirmed, "作废后数量会退回库存，商品会重新上架");
    assert.equal(msgs.ZH.needAccount, "请管理员先填写收款账户");
    assert.equal(msgs.ZH.accountHint, "修改只影响以后出的账单，已经出的账单不变");
    assert.equal(msgs.ZH.shippingExtra, "运费另算");
    assert.equal(msgs.ZH.takeover, "接手");
    assert.equal(msgs.ZH.claim, "接单");
    assert.equal(msgs.ZH.extend24h, "延长 24 小时");
    assert.deepEqual([msgs.ZH.itab_open, msgs.ZH.itab_following, msgs.ZH.itab_billed, msgs.ZH.itab_done, msgs.ZH.itab_closed], ["待接单", "跟进中", "待客户确认", "已成交", "已取消或超时"]);
    assert.deepEqual([msgs.ZH.bill_pending, msgs.ZH.bill_confirmed, msgs.ZH.bill_voided, msgs.ZH.bill_expired], ["待确认", "已确认", "已作废", "已失效"]);
    assert.equal(msgs.clearanceText("th", "countdown", { h: 1, m: 5 }), "เหลือ 1 ชม. 5 นาที");
    assert.equal(zh("countdown", { h: 23, m: 59 }), "剩 23 小时 59 分");
  });

  await check("W2a 状态、事件键、上限跟后端一样", () => {
    assert.deepEqual(wr.INQUIRY_STATUSES, backend.INQUIRY_STATUSES);
    assert.deepEqual(wr.INQUIRY_ACTIVE_STATUSES, backend.INQUIRY_ACTIVE_STATUSES);
    assert.deepEqual(wr.BILL_STATUSES, backend.BILL_STATUSES);
    assert.deepEqual([...wr.INQUIRY_EVENTS], [...inq.INQUIRY_EVENTS, ...bills.BILL_EVENTS], "系统提示事件键要跟后端两份合起来一样");
    assert.equal(wr.INQUIRY_URGENT_MS, inq.INQUIRY_URGENT_MS);
    assert.equal(wr.CANCEL_REASON_MAX, inq.CANCEL_REASON_MAX);
    assert.equal(wr.VOID_REASON_MAX, bills.VOID_REASON_MAX);
    assert.equal(wr.BILL_ITEMS_MAX, bills.BILL_ITEMS_MAX);
    assert.equal(wr.BILL_TOTAL_MAX_SATANG, bills.BILL_TOTAL_MAX_SATANG);
    assert.equal(wr.BANK_NAME_MAX, bills.BANK_NAME_MAX);
    assert.equal(wr.ACCOUNT_NAME_MAX, bills.ACCOUNT_NAME_MAX);
    assert.equal(wr.ACCOUNT_NO_MAX, bills.ACCOUNT_NO_MAX);
    assert.equal(wr.CHAT_TEXT_MAX, cs.CS_MAX_TEXT);
  });

  await check("W2b 数量规则逐条跟后端 checkInquiryQty 比", () => {
    let n = 0;
    for (const available of [0, 1, 3, 5, 10, 11, 50]) {
      for (const min of [1, 5, 10]) {
        for (const qty of [-1, 0, 1, 2.5, 3, 5, 9, 10, 11, 50, 51]) {
          const back = inq.checkInquiryQty(qty, min, available);
          const front = wr.checkQty(qty, min, available);
          const frontZh = front ? zh(front.key, { n: front.n ?? "" }) : null;
          assert.equal(frontZh, back, `qty=${qty} min=${min} available=${available}：页面「${frontZh}」后端「${back}」`);
          n++;
        }
      }
    }
    assert.ok(n > 200);
  });

  await check("W2c 收款账户检查逐条跟后端 parsePaymentAccount 比", () => {
    const cases: wr.AccountForm[] = [
      { bankName: "", accountName: "a", accountNo: "1" },
      { bankName: "ก".repeat(61), accountName: "a", accountNo: "1" },
      { bankName: "b", accountName: " ", accountNo: "1" },
      { bankName: "b", accountName: "ก".repeat(101), accountNo: "1" },
      { bankName: "b\nx", accountName: "a", accountNo: "1" },
      { bankName: "b", accountName: "a\tx", accountNo: "1" },
      { bankName: "b", accountName: "a", accountNo: "" },
      { bankName: "b", accountName: "a", accountNo: "12AB" },
      { bankName: "b", accountName: "a", accountNo: "- -" },
      { bankName: "b", accountName: "a", accountNo: "1".repeat(31) },
      { bankName: " ธนาคาร ", accountName: " บริษัท ", accountNo: " 123-4 5 " },
    ];
    for (const c of cases) {
      const back = bills.parsePaymentAccount(c);
      const front = wr.checkAccountForm(c);
      if ("error" in back) {
        assert.ok(!front.ok, `${JSON.stringify(c)} 后端拒（${back.error}），页面放过了`);
        if (!front.ok) assert.equal(zh(front.key), back.error, `${JSON.stringify(c)} 提示意思不一样`);
      } else {
        assert.ok(front.ok, `${JSON.stringify(c)} 后端收，页面拒了`);
        if (front.ok) assert.deepEqual(front.value, back);
      }
    }
    assert.ok(wr.sameAccount({ bankName: "a", accountName: "b", accountNo: "1" }, { bankName: " a", accountName: "b ", accountNo: "1" }));
    assert.ok(!wr.sameAccount(null, { bankName: "a", accountName: "b", accountNo: "1" }));
  });

  await check("W3a 倒计时：到分钟、剩不到 2 小时变红、服务器时间差、到期", () => {
    const now = Date.parse("2026-12-14T10:00:00Z");
    const until = (ms: number) => new Date(now + ms).toISOString();
    assert.equal(wr.remainingMs(until(60_000), now), 60_000);
    assert.equal(wr.remainingMs(until(60_000), now, 30_000), 30_000, "服务器比本机快 30 秒");
    assert.equal(wr.remainingMs(until(-5), now), 0);
    assert.equal(wr.remainingMs("乱写", now), 0);
    assert.deepEqual(wr.countdownParts(24 * 3600_000), { key: "countdown", h: 24, m: 0 });
    assert.deepEqual(wr.countdownParts(90 * 60_000 + 59_999), { key: "countdown", h: 1, m: 30 }, "按分钟往下取整");
    assert.deepEqual(wr.countdownParts(59_000), { key: "countdown", h: 0, m: 0 });
    assert.deepEqual(wr.countdownParts(0), { key: "countdownOver", h: 0, m: 0 });
    assert.ok(wr.isUrgent(2 * 3600_000 - 1) && !wr.isUrgent(2 * 3600_000) && !wr.isUrgent(0));
    const cd = read(`${WEB}/Countdown.tsx`);
    assert.match(cd, /const red = isUrgent\(ms\) \|\| ms <= 0;/);
    assert.match(cd, /color: red \? "var\(--c-red\)"/);
    const view = code(`${WEB}/InquiryWorkbenchView.tsx`);
    assert.match(view, /const TICK_MS = 15_000;/, "倒计时要至少每分钟重算");
    assert.match(view, /remainingMs\(x\.frozenUntil, now, skew\) <= 0 && !expiredSeen\.current\.has\(x\.id\)/, "到期了要重拉列表（移到已取消或超时）");
  });

  await check("W3b 标签、搜索、合并已取消和已超时", () => {
    assert.deepEqual(wr.INQUIRY_STATUSES.map(wr.inquiryTabOf), ["open", "following", "billed", "done", "closed", "closed"]);
    const it = { clientMark: "U_Client_002", productName: "test r74 ทดสอบ เสื้อยืด" };
    assert.ok(wr.matchesInquirySearch(it, " client_002 ") && wr.matchesInquirySearch(it, "เสื้อ") && wr.matchesInquirySearch(it, "") && !wr.matchesInquirySearch(it, "xyz"));
    assert.ok(wr.matchesBillSearch({ billNo: "DHC-20261214-002", clientMark: "u_client_002" }, "14-002") && wr.matchesBillSearch({ billNo: "DHC-1", clientMark: "u_client_002" }, "CLIENT"));
    const mk = (id: string, closedAt: string | null) => ({ id, closedAt, lastMessageAt: null, createdAt: "2026-12-01T00:00:00Z" });
    assert.deepEqual(wr.mergeClosedInquiries([mk("a", "2026-12-10T00:00:00Z"), mk("b", "2026-12-12T00:00:00Z")], [mk("c", "2026-12-11T00:00:00Z"), mk("a", "2026-12-10T00:00:00Z")]).map((x) => x.id), ["b", "c", "a"]);
    const m = (id: string, at: string) => ({ id, createdAt: at });
    assert.deepEqual(wr.mergeMessages([m("1", "2026-12-14T00:00:01Z"), m("2", "2026-12-14T00:00:02Z")], [m("2", "2026-12-14T00:00:02Z"), m("3", "2026-12-14T00:00:03Z"), m("0", "2026-12-14T00:00:00Z")]).map((x) => x.id), ["0", "1", "2", "3"]);
  });

  await check("W3c 按钮：接单 / 接手 / 我在跟进、延长一次、已出账单锁、结束只读", () => {
    const base = { status: "open", extended: false, handler: null };
    assert.deepEqual(wr.inquiryActions(base, 1000), { claim: "claim", extend: true, extendedAlready: false, cancel: true, billedLock: false, bill: true, readOnly: false });
    assert.equal(wr.inquiryActions({ ...base, status: "following", handler: { isMe: false } }, 1000).claim, "takeover");
    assert.equal(wr.inquiryActions({ ...base, status: "following", handler: { isMe: true } }, 1000).claim, "mine");
    const ext = wr.inquiryActions({ ...base, extended: true }, 1000);
    assert.ok(!ext.extend && ext.extendedAlready, "延长过的变灰并写明");
    const billed = wr.inquiryActions({ ...base, status: "billed", handler: { isMe: true } }, 1000);
    assert.ok(!billed.cancel && !billed.bill && billed.billedLock && !billed.readOnly);
    for (const s of ["done", "cancelled", "expired"]) assert.ok(wr.inquiryActions({ ...base, status: s }, 1000).readOnly, `${s} 只能看`);
    assert.ok(wr.inquiryActions({ ...base, status: "following" }, 0).readOnly, "冻结到期了还没扫到的也只能看");
    assert.deepEqual(wr.checkReason("  ", 500, "vCancelReason", "vCancelReasonLong"), { ok: false, error: "vCancelReason" });
    assert.deepEqual(wr.checkReason("ก".repeat(501), 500, "vCancelReason", "vCancelReasonLong"), { ok: false, error: "vCancelReasonLong" });
    assert.deepEqual(wr.checkReason(" ลูกค้าไม่เอา\r\n ", 500, "vCancelReason", "vCancelReasonLong"), { ok: true, reason: "ลูกค้าไม่เอา" });
  });

  await check("W3d 出账单：每一行的数量和单价、小计和总价、能一起出单的询单", () => {
    const product = { unitPriceSatang: 2500, minOrderQty: 10, availableQty: 180 };
    const row = (qty: string, price: string, p: typeof product = product): wr.BillRowInput => ({ inquiryId: "i1", originalQty: 20, qty, price, product: p });
    assert.deepEqual(wr.checkBillRow(row("20", "25.00")), { ok: true, qty: 20, unitPriceSatang: 2500, subtotalSatang: 50000 });
    assert.deepEqual(wr.checkBillRow(row("30", "23.50")), { ok: true, qty: 30, unitPriceSatang: 2350, subtotalSatang: 70500 });
    assert.deepEqual(wr.checkBillRow(row("5", "25")), { ok: false, field: "qty", key: "vBelowMin", n: 10 });
    assert.deepEqual(wr.checkBillRow(row("201", "25")), { ok: false, field: "qty", key: "vOverAvailable", n: 200 }, "可选数量 = 现在可选 + 自己冻结的");
    assert.ok(wr.checkBillRow(row("200", "25")).ok);
    assert.deepEqual(wr.checkBillRow(row("0", "25")), { ok: false, field: "qty", key: "vQtyInvalid" });
    assert.deepEqual(wr.checkBillRow(row("1.5", "25")), { ok: false, field: "qty", key: "vQtyInvalid" });
    assert.deepEqual(wr.checkBillRow(row("20", "0")), { ok: false, field: "price", key: "vPrice" });
    assert.deepEqual(wr.checkBillRow(row("20", "1.234")), { ok: false, field: "price", key: "vPrice" });
    assert.deepEqual(wr.checkBillRow(row("20", "10000000.01")), { ok: false, field: "price", key: "vPriceMax" });
    assert.deepEqual(wr.checkBillRow(row("20", "")), { ok: false, field: "price", key: "vPrice" }, "单价清空了要提示");
    const small = { unitPriceSatang: 100, minOrderQty: 10, availableQty: 0 };
    assert.deepEqual(wr.checkBillRow({ inquiryId: "x", originalQty: 6, qty: "5", price: "1", product: small }), { ok: false, field: "qty", key: "vMustTakeAll", n: 6 }, "剩下不够起批量只能全买");
    assert.ok(wr.checkBillRow({ inquiryId: "x", originalQty: 6, qty: "6", price: "1", product: small }).ok, "没改数量不核");
    const t = wr.billTotal([row("30", "23.50"), { inquiryId: "i2", originalQty: 5, qty: "5", price: "12.50", product: { unitPriceSatang: 1250, minOrderQty: 5, availableQty: 25 } }]);
    assert.equal(t.total, 76750, "705.00 + 62.50 = 767.50");
    assert.equal(rules.formatSatang(t.total!), "767.50");
    assert.equal(wr.billTotal([row("3", "0.10"), row("3", "0.20")]).first?.key, "vBelowMin");
    assert.equal(wr.billTotal([{ ...row("100000000", "100000.00"), originalQty: 100000000 }]).overMax, true);
    const now = Date.parse("2026-12-14T10:00:00Z");
    const mk = (id: string, mark: string, status: string, leftMs: number, created: string) => ({ id, clientMark: mark, status, frozenUntil: new Date(now + leftMs).toISOString(), createdAt: created });
    const cur = mk("cur", "c1", "following", 3600_000, "2026-12-14T05:00:00Z");
    const list = [mk("b", "c1", "open", 3600_000, "2026-12-14T03:00:00Z"), cur, mk("a", "c1", "following", 3600_000, "2026-12-14T01:00:00Z"),
      mk("billed", "c1", "billed", 3600_000, "2026-12-14T00:00:00Z"), mk("due", "c1", "open", -1, "2026-12-14T00:00:00Z"), mk("other", "c2", "open", 3600_000, "2026-12-14T00:00:00Z")];
    assert.deepEqual(wr.billCandidates(list, cur, now).map((x) => x.id), ["cur", "a", "b"], "当前这张在前；别的客户、待确认、已到期的不列");
  });

  await check("W3e 账单按钮和出单人", () => {
    assert.deepEqual(wr.billActions({ status: "pending", paid: false }), { void: true, voidBlockedByPaid: false, voidWarnStock: false, markPaid: false, unmarkPaid: false });
    assert.deepEqual(wr.billActions({ status: "confirmed", paid: false }), { void: true, voidBlockedByPaid: false, voidWarnStock: true, markPaid: true, unmarkPaid: false });
    assert.deepEqual(wr.billActions({ status: "confirmed", paid: true }), { void: false, voidBlockedByPaid: true, voidWarnStock: true, markPaid: false, unmarkPaid: true });
    for (const s of ["voided", "expired"]) assert.deepEqual(Object.values(wr.billActions({ status: s, paid: false })).filter(Boolean), [], `${s} 没有按钮`);
    assert.deepEqual(wr.billCreatorLabel({ createdByMe: false, createdByName: "Staff One", createdBy: "u_staff_001" }, true), { name: "Staff One" });
    assert.deepEqual(wr.billCreatorLabel({ createdByMe: true }, false), { key: "byMe" });
    assert.deepEqual(wr.billCreatorLabel({ createdByMe: false }, false), { key: "byColleague" }, "员工看不到别人名字");
  });

  await check("W4 菜单：管理员六项、员工四项；询单工作台和账单对所有员工都显示；挂数字", () => {
    const admin = roleFunctionGroups.admin.find((g) => g.groupLabel === "尾货清仓")!;
    assert.deepEqual(admin.items.map((i) => [i.id, i.label, i.href]), [
      ["admin-func-clearance-products", "商品", "/staff/clearance/products"],
      ["admin-func-clearance-review", "审核", "/staff/clearance/review"],
      ["admin-func-clearance-categories", "分类", "/staff/clearance/categories"],
      ["admin-func-clearance-inquiries", "询单工作台", "/staff/clearance/inquiries"],
      ["admin-func-clearance-bills", "账单", "/staff/clearance/bills"],
      ["admin-func-clearance-payment-account", "收款账户", "/staff/clearance/payment-account"],
    ]);
    const staff = roleFunctionGroups.staff.find((g) => g.groupLabel === "尾货清仓")!;
    assert.deepEqual(staff.items.map((i) => [i.id, i.href]), [
      ["staff-func-clearance-products", "/staff/clearance/products"],
      ["staff-func-clearance-review", "/staff/clearance/review"],
      ["staff-func-clearance-inquiries", "/staff/clearance/inquiries"],
      ["staff-func-clearance-bills", "/staff/clearance/bills"],
    ]);
    const visible = (perms: rules.ClearancePermission[] | null) => {
      const hidden = new Set(rules.clearanceHiddenMenuIds("staff", perms ? new Set(perms) : null));
      return staff.items.map((i) => i.id).filter((id) => !hidden.has(id));
    };
    assert.deepEqual(visible([]), ["staff-func-clearance-inquiries", "staff-func-clearance-bills"], "没有尾货权限的员工只看到询单工作台和账单");
    assert.deepEqual(visible(null), ["staff-func-clearance-inquiries", "staff-func-clearance-bills"], "权限还没取到也先给这两项");
    assert.deepEqual(visible(["clearance_publish", "clearance_review"]), staff.items.map((i) => i.id));
    assert.deepEqual(rules.clearanceHiddenMenuIds("admin", null), [], "admin 全都能看到");
    assert.ok(rules.clearanceHiddenMenuIds("staff", new Set(["clearance_publish", "clearance_review"])).includes("admin-func-clearance-payment-account"), "收款账户只给 admin");
    assert.ok(rules.canUseClearancePage("any", { role: "staff", perms: new Set() }) && !rules.canUseClearancePage("any", { role: "client", perms: new Set() }));
    assert.deepEqual(rules.CLEARANCE_INQUIRY_MENU_IDS, ["admin-func-clearance-inquiries", "staff-func-clearance-inquiries"]);
    const shell = code("apps/web/src/modules/layout/RoleShell.tsx");
    assert.match(shell, /CLEARANCE_INQUIRY_MENU_IDS\.includes\(item\.id\) && clearanceMenu\.inquiries > 0/, "询单工作台旁边没挂数字");
    assert.match(shell, /!isExpanded && clearanceMenu\.inquiries > 0 && items\.some\(\(it\) => CLEARANCE_INQUIRY_MENU_IDS\.includes\(it\.id\)\)/, "组收起来时组名旁边没有红点");
    const hook = code(`${WEB}/useClearanceMenu.ts`);
    assert.match(hook, /fetchInquiryBadge\(\)\.then\(\(b\) => Number\(b\.count\) \|\| 0, \(\) => null\)/, "菜单数字要用 badge 的 count（待接单 + 有未读）");
    assert.match(hook, /subscribeRealtime\(\["clearance"\]/);
    assert.match(code(`${WEB}/InquiryThread.tsx`), /await markInquiryRead\(id\);\s*notifyClearanceMenu\(\);/, "标了已读要让菜单马上重问");
  });

  await check("W5 页面：网址、外壳、标题、权限、接口、实时、没有浏览器自带弹窗", async () => {
    // 路径放变量里动态取：WorkbenchFrame 是 .tsx，测试脚本那份 tsconfig 没开 jsx（同 test-staff-perms-source）
    const framePath = "../apps/web/src/modules/layout/WorkbenchFrame";
    const { resolveWorkbench } = (await import(framePath)) as { resolveWorkbench: (p: string) => { allowedRole: string[]; title: string } | null };
    const wf = code("apps/web/src/modules/layout/WorkbenchFrame.tsx");
    for (const [dir, view, need, key] of [["inquiries", "InquiryWorkbenchView", "any", "inquiriesTitle"], ["bills", "BillsView", "any", "billsTitle"], ["payment-account", "PaymentAccountView", "admin", "accountTitle"]]) {
      const r = resolveWorkbench(`/staff/clearance/${dir}`)!;
      assert.deepEqual(r.allowedRole, ["staff", "admin"]);
      assert.ok(CJK.test(r.title) && !THAI.test(r.title), `兜底标题只用中文：${r.title}`);
      assert.match(read(`apps/web/src/app/staff/clearance/${dir}/page.tsx`), new RegExp(`modules/clearance-admin/${view}"`));
      assert.match(code(`${WEB}/${view}.tsx`), new RegExp(`<ClearanceFrame need="${need}"`), `${view} 要的权限不对`);
      assert.ok(wf.includes(`"/staff/clearance/${dir}": "${key}"`), `顶栏标题 ${dir} 没跟着语言切换`);
    }
    assert.match(code(`${WEB}/PaymentAccountView.tsx`), /deniedHint="accountAdminOnly"/);
    const routes = read(`${API}/inquiry-routes.ts`) + read(`${API}/bill-routes.ts`);
    const used = [...read("apps/web/src/services/clearance-workbench-api.ts").matchAll(/["`](\/(?:staff|admin)\/clearance-[a-z-]+\/[a-z-]+)/g)].map((m) => m[1]);
    assert.ok(new Set(used).size >= 16, `只找到 ${new Set(used).size} 个接口`);
    for (const u of new Set(used)) {
      assert.ok(routes.includes(`"${u}"`), `后端没有 ${u}`);
      assert.ok(!u.startsWith("/staff/clearance/"), `${u} 落在页面网址下面`);
    }
    for (const f of ["InquiryWorkbenchView", "InquiryThread", "BillsView"]) assert.match(code(`${WEB}/${f}.tsx`), /subscribeRealtime\(\["clearance"\]/, `${f} 没收实时推送`);
    for (const f of NEW_FILES.filter((x) => !x.startsWith("scripts/"))) {
      const src = code(f);
      assert.ok(!/\b(window\.)?(alert|confirm|prompt)\(/.test(src.replace(/ConfirmDialog|setConfirm\w*\(/g, "")), `${f} 里有浏览器自带的弹窗`);
    }
  });

  await check("W6 源码约定：防连点、失败回原样、必填原因、先确认、只读", () => {
    const th = code(`${WEB}/InquiryThread.tsx`);
    assert.match(th, /if \(busyRef\.current\) return false;\s*busyRef\.current = true;/, "询单操作没挡连点");
    assert.match(th, /const m = await sendInquiryMessage\(id, \{ content \}\);[\s\S]{0,200}setText\(""\);/, "发文字要成功才清输入框");
    assert.equal(th.match(/setText\(""\)/g)?.length, 1, "别的地方不该清输入框");
    assert.match(th, /if \(acts\.claim === "takeover"\) setConfirmTakeover\(true\); else claim\(\);/, "接手前要先确认");
    assert.match(th, /<ConfirmDialog\s+title=\{t\("takeoverTitle"\)\}/);
    assert.match(th, /disabled=\{isBusy \|\| !acts\.extend\}/, "延长过的要灰");
    assert.match(th, /disabled=\{isBusy \|\| !reasonCheck\.ok\}/, "取消没填原因要点不了");
    assert.match(th, /acts\.readOnly \? \(\s*<div data-readonly/, "结束的询单要只能看");
    const bc = code(`${WEB}/BillComposer.tsx`);
    assert.match(bc, /const canSubmit = !busy && account !== undefined && !noAccount && checked\.length > 0 && !tooMany && summary\.total !== null && !summary\.overMax;/);
    assert.match(bc, /\{noAccount \? t\("needAccount"\) : t\("createBill"\)\}/, "没有收款账户按钮上要写明");
    assert.match(bc, /onClick=\{\(\) => setConfirming\(true\)\}/, "出单前要先再显示一遍总价");
    assert.match(bc, /if \(!canSubmit \|\| busyRef\.current\) return;/, "出单没挡连点");
    assert.match(bc, /checked: c\.id === current\.id/, "默认要勾上当前这张");
    const bd = code(`${WEB}/BillDetails.tsx`);
    assert.match(bd, /disabled=\{isBusy \|\| !reasonCheck\.ok\}/, "作废没填原因要点不了");
    assert.match(bd, /acts\.voidWarnStock \? \(\s*<div data-void-warn/, "已确认的作废前要提示退回库存");
    assert.match(bd, /if \(busyRef\.current\) return;\s*busyRef\.current = true;/, "账单操作没挡连点");
    const pa = code(`${WEB}/PaymentAccountView.tsx`);
    assert.match(pa, /setConfirming\(c\.value\)/, "收款账户保存前要先确认");
    assert.match(pa, /const c = checkAccountForm\(form\);/, "收款账户保存前要先在页面里核");
    assert.match(pa, /t\("accountHint"\)/);
    assert.match(pa, /t\("accountUpdated", \{ time: formatTime\(saved\.updatedAt\)/, "要显示最后谁改的、什么时候改的");
    for (const f of ["InquiryThread", "BillComposer", "BillDetails", "BillsView", "PaymentAccountView", "InquiryWorkbenchView"]) {
      const src = code(`${WEB}/${f}.tsx`);
      assert.ok(!/const \[(error|toast), set\w+\] = useState\(""\)/.test(src), `${f} 的提示存成了文字（切语言不会跟着换）`);
      for (const m of src.matchAll(/set(?:Toast|Error)\(([^;\n]*?)\);/g)) assert.ok(!/(^|[^\w.])(t|err)\(/.test(m[1]), `${f} 存进提示的是翻好的文字：${m[0]}`);
    }
  });

  await check("W7 询单对话发消息的后台提示（照客服对话）都有泰语", () => {
    const src = code("apps/api/src/modules/cs-chat/routes.ts");
    const fn = src.slice(src.indexOf("export function parseSendBody"), src.indexOf("function sendRateLimited"));
    const lines = [...fn.matchAll(/error: ("[^"]*"|`[^`]*`)/g)].map((m) => m[1].slice(1, -1).replace(/\$\{[^}]+\}/g, "9"));
    assert.ok(lines.length >= 6, `只找到 ${lines.length} 句`);
    lines.push(inq.inquirySendRateLimited("__nobody__", false) ?? "发得太快了，请稍等一会儿再发（每分钟最多 30 条）");
    const inqSrc = code(`${API}/inquiries.ts`);
    for (const m of inqSrc.matchAll(/return `([^`]*)`;/g)) lines.push(m[1].replace(/\$\{[^}]+\}/g, "9"));
    for (const line of new Set(lines)) {
      if (!CJK.test(line)) continue;
      assert.ok(errs.isKnownServerError(line), `这句没有泰语：${line}`);
      assert.equal(errs.translateServerError(line, "zh"), line);
    }
  });

  await check("W9 标价、起批量、可选数量用询单里带的（所有员工一样）；商品详情凭询单编号读；搜索框旁写明只搜当前列表", () => {
    const api = read("apps/web/src/services/clearance-workbench-api.ts");
    for (const f of ["unitPriceSatang: number;", "minOrderQty: number;", "availableQty: number;", "productStatus: string;"]) assert.ok(api.includes(f), `前端询单类型少了 ${f}`);
    assert.match(api, /\/staff\/clearance-inquiries\/product\?/);
    assert.match(read(`${API}/inquiry-routes.ts`), /app\.get\("\/staff\/clearance-inquiries\/product"/, "后端没有凭询单读商品详情的入口");
    for (const f of ["InquiryThread", "BillComposer", "InquiryWorkbenchView"]) {
      const src = code(`${WEB}/${f}.tsx`);
      assert.ok(!src.includes("fetchClearanceProduct"), `${f} 还在用要尾货权限的商品详情接口`);
      assert.ok(!/canSeeProducts|ctx\.perms/.test(src), `${f} 还按尾货权限区分员工`);
    }
    const thread = code(`${WEB}/InquiryThread.tsx`);
    assert.match(thread, /fetchInquiryProduct\(id, productId\)/, "点品名要凭询单编号读商品详情");
    assert.match(thread, /formatSatang\(inquiry\.unitPriceSatang\)/);
    assert.match(thread, /inquiry\.availableQty\.toLocaleString/);
    assert.match(thread, /inquiry\.minOrderQty\.toLocaleString/);
    const composer = code(`${WEB}/BillComposer.tsx`);
    assert.match(composer, /price: satangToInput\(c\.unitPriceSatang\)/, "单价默认要填标价");
    assert.match(composer, /product: \{ unitPriceSatang: c\.unitPriceSatang, minOrderQty: c\.minOrderQty, availableQty: c\.availableQty \}/, "每一行都要按起批量 / 可选数量先核");
    assert.match(composer, /<div data-list-price=\{c\.id\}[^>]*>\{t\("listPriceWas", \{ price: `฿\$\{formatSatang\(c\.unitPriceSatang\)\}` \}\)\}<\/div>/, "每一行下面一直写「标价 ฿xx」");
    assert.equal(msgs.ZH.searchScope, "只搜当前列表");
    for (const f of ["InquiryWorkbenchView", "BillsView"]) assert.match(code(`${WEB}/${f}.tsx`), /data-search-scope[^>]*>\{t\("searchScope"\)\}/, `${f} 搜索框旁边没写只搜当前列表`);
  });

  await check("W8 CI 登记了这个测试（build 任务）；新文件没有看不见的字符", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.scripts["test:clearance-workbench-pages"], "tsx scripts/test-clearance-workbench-pages.ts");
    const ci = read(".github/workflows/ci.yml");
    const buildJob = ci.slice(ci.indexOf("\n  build:"), ci.indexOf("\n  test-db:") > 0 ? ci.indexOf("\n  test-db:") : undefined);
    assert.match(buildJob, /run: npm run test:clearance-workbench-pages/);
    for (const f of NEW_FILES) {
      const src = read(f);
      assert.ok(!/[\u200B-\u200D\u2060\uFEFF\u00AD]/.test(src), `${f} 里有零宽字符`);
      assert.ok(![...src].some((ch) => [0x0E3B, 0x0E3C, 0x0E3D, 0x0E3E, 0x0E5C, 0x0E5D].includes(ch.codePointAt(0)!)), `${f} 里有没分配的泰文码位`);
    }
  });

  console.log(`\n${passed} 通过，${failed} 失败`);
  if (failed > 0) process.exit(1);
}

void main();
