/**
 * 第 76 轮（2026-12-15）App 尾货栏目：我的询单、询单对话、我的账单（确认、保存图片）。
 *
 * 不连库、不连后台：规则函数直接跑；请求用假 fetch 看发了什么、拿回来的东西里只留该留的；账单图片用假画布真画一遍
 * （量高度、看每一行字都画进去了、10 件商品不被截断）；页面接线看源码。真机上的点击、键盘、系统分享由总控在模拟器里验收。
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import messages from "../apps/web/src/app/m/messages.json";
import { setAuthSession, clearAuthSession } from "../apps/web/src/auth/auth-session";
import { MobileApiError } from "../apps/web/src/app/m/mobile-api";
import * as data from "../apps/web/src/app/m/clearance-orders-data";
import * as image from "../apps/web/src/app/m/clearance/bill-image";
import { formatBaht } from "../apps/web/src/app/m/clearance-data";

const root = "apps/web/src/app/m/";
const read = (path: string) => readFileSync(root + path, "utf8");
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); } catch (error) { console.log(`  ❌ ${name}`); throw error; }
}

/* ─────────── a small browser for the request tests ─────────── */
const store = new Map<string, string>();
const win = {
  location: new URL("http://localhost/m/clearance/inquiries"),
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); }, key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; },
  },
  addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
};
(globalThis as unknown as { window: unknown }).window = win;
const token = `t.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 3600 })).toString("base64url")}.t`;
type Sent = { url: string; init: RequestInit };
let sent: Sent[] = [];
let reply: (url: string) => Response = () => Response.json({ code: "OK", data: {} });
globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => { const url = String(input); sent.push({ url, init }); return reply(url); }) as typeof fetch;
const ok = (body: unknown) => Response.json({ code: "OK", data: body });
const path = (s: Sent) => { const u = new URL(s.url); return u.pathname + u.search; };

const inquiryRow = (over: Record<string, unknown> = {}) => ({
  id: "i1", productId: "p1", productName: "ทดสอบ กระเป๋า", mainImageUrl: "/images/a.png", unit: "box", qty: 10, status: "following",
  frozenRemainingSec: 3600 * 18, unreadCount: 2, createdAt: "2026-12-14T07:00:00.000Z", lastMessageAt: null, ...over,
});
const billRow = (over: Record<string, unknown> = {}) => ({
  id: "b1", billNo: "DHC-20261214-007", status: "pending", totalSatang: 123450, itemCount: 1, firstProductName: "ทดสอบ", firstImageUrl: "/images/a.png",
  confirmDeadline: "2026-12-15T07:00:00.000Z", confirmRemainingSec: 7200, createdAt: "2026-12-14T07:10:00.000Z", confirmedAt: null, paid: false,
  items: [{ inquiryId: "i1", productId: "p1", productName: "ทดสอบ กระเป๋า", mainImageUrl: "/images/a.png", qty: 10, unit: "box", unitPriceSatang: 12345, subtotalSatang: 123450 }],
  paymentAccount: { bankName: "ธนาคารทดสอบ", accountName: "Double H test", accountNo: "123-4-56789-0" }, ...over,
});

async function main() {
  console.log("App 尾货：我的询单、询单对话、我的账单（第 76 轮）");

  await check("页面：我的询单、询单对话 /m/clearance/inquiries/[id]、我的账单、账单详情 /m/clearance/bills/[id]；地址编码", () => {
    for (const file of ["clearance/inquiries/page.tsx", "clearance/inquiries/[id]/page.tsx", "clearance/inquiries/[id]/layout.tsx", "clearance/bills/page.tsx", "clearance/bills/[id]/page.tsx", "clearance/bill-image.ts"]) assert.ok(existsSync(root + file), file);
    assert.equal(data.clearanceInquiryPath("a b/c"), "/m/clearance/inquiries/a%20b%2Fc");
    assert.equal(data.clearanceBillPath("x/y"), "/m/clearance/bills/x%2Fy");
    // The shell titles both deeper pages and still titles the product page and the section like round 75.
    const shell = read("mobile-shell.tsx");
    assert.match(shell, /pathname\.startsWith\("\/m\/clearance\/bills\/"\) \? "clearanceBillTitle" : pathname\.startsWith\("\/m\/clearance\/inquiries\/"\) \? "clearanceChatTitle" : pathname\.startsWith\("\/m\/clearance\/products\/"\) \? "clearanceProductTitle"/);
  });

  await check("询单：状态六种（待接单、跟进中、待你确认账单、已成交、已取消、已超时）泰英都有；只有进行中的算冻结、算未读；结束的输入栏换成说明", () => {
    const words = { th: messages.th as Record<string, string>, en: messages.en as Record<string, string> };
    assert.deepEqual([...data.INQUIRY_STATUSES], ["open", "following", "billed", "done", "cancelled", "expired"]);
    for (const status of data.INQUIRY_STATUSES) for (const lang of ["th", "en"] as const) assert.ok(words[lang][data.inquiryStatusKey(status)], `${status} ${lang}`);
    assert.equal(words.th[data.inquiryStatusKey("billed")], "รอคุณยืนยันบิล");
    assert.deepEqual(data.INQUIRY_STATUSES.filter(data.isInquiryActive), ["open", "following", "billed"]);
    assert.deepEqual(data.INQUIRY_STATUSES.map(data.inquiryClosedNoteKey), [null, null, null, "clearanceChatClosedDone", "clearanceChatClosedCancelled", "clearanceChatClosedExpired"]);
    const now = 1_000_000;
    const active = data.parseInquiry(inquiryRow(), now);
    assert.equal(active.frozenUntil, now + 18 * 3_600_000, "deadline on this phone's clock");
    const closed = data.parseInquiry(inquiryRow({ status: "cancelled", frozenRemainingSec: null, unreadCount: 3 }), now);
    assert.equal(closed.frozenUntil, null);
    assert.equal(data.parseInquiry(inquiryRow({ status: "weird" }), now).status, "expired", "an unknown status is never shown as in progress");
    assert.equal(data.parseInquiry(inquiryRow({ mainImageUrl: "https://evil.example/x.png" }), now).mainImageUrl, null);
    assert.equal(data.inquiryUnreadTotal([active, closed, data.parseInquiry(inquiryRow({ id: "i3", status: "billed", unreadCount: 5 }), now)]), 7, "tab badge counts only inquiries in progress");
  });

  await check("倒计时：剩 2 小时以上按整小时（“剩余 18 小时”），不到 2 小时变红、带分钟，到点不显示", () => {
    const now = 0;
    assert.deepEqual(data.countdown(18 * 3_600_000 + 1000, now), { key: "clearanceLeftHours", values: { h: 18, m: 1 }, urgent: false });
    assert.deepEqual(data.countdown(2 * 3_600_000, now), { key: "clearanceLeftHours", values: { h: 2, m: 0 }, urgent: false });
    assert.deepEqual(data.countdown(85 * 60_000, now), { key: "clearanceLeftHoursMinutes", values: { h: 1, m: 25 }, urgent: true });
    assert.deepEqual(data.countdown(25 * 60_000, now), { key: "clearanceLeftMinutes", values: { h: 0, m: 25 }, urgent: true });
    assert.deepEqual(data.countdown(10_000, now), { key: "clearanceLeftMinutes", values: { h: 0, m: 1 }, urgent: true });
    assert.equal(data.countdown(0, now), null); assert.equal(data.countdown(null, now), null);
    assert.equal(messages.th.clearanceLeftHours, "เหลือ {h} ชั่วโมง"); assert.equal(messages.en.clearanceLeftHours, "{h} hours left");
    const css = read("clearance/clearance.module.css");
    assert.match(css, /\.countdown\[data-urgent="true"\] \{ color: #c2412d; \}/, "red under two hours");
  });

  await check("对话消息：客服一侧没有任何名字（后台多给也丢掉）；系统提示只有事件键；账单卡片带账单编号；合并按编号去重", () => {
    const m = data.parseInquiryMessage({ id: "m1", kind: "text", side: "cs", mine: true, content: "สวัสดี", imageUrl: "/images/x.jpg", billId: "b9", event: "x", createdAt: "2026-12-14T07:00:00.000Z", senderLabel: "Somchai", staffName: "Somchai", senderName: "Somchai" });
    assert.deepEqual(Object.keys(m).sort(), ["billId", "content", "createdAt", "event", "id", "imageUrl", "kind", "mine", "side"]);
    assert.ok(!JSON.stringify(m).includes("Somchai"), "no staff name ever reaches the page");
    assert.equal(m.mine, false, "only the customer's own messages are mine"); assert.equal(m.billId, null); assert.equal(m.event, null);
    const sys = data.parseInquiryMessage({ id: "m2", kind: "system", side: "system", content: "x", event: "claimed", createdAt: "2026-12-14T07:01:00.000Z" });
    assert.equal(sys.side, "system"); assert.equal(sys.content, null); assert.equal(data.inquiryEventKey(sys.event), "clearanceEventClaimed");
    for (const event of ["submitted", "claimed", "extended", "cancelled", "expired", "bill_confirmed", "bill_voided", "bill_expired"]) assert.notEqual(data.inquiryEventKey(event), "clearanceEventOther", event);
    assert.equal(data.inquiryEventKey("something_new"), "clearanceEventOther"); assert.equal(data.inquiryEventKey(null), "clearanceEventOther");
    // Every event the backend writes has words here.
    const backend = readFileSync("apps/api/src/modules/clearance/inquiries.ts", "utf8") + readFileSync("apps/api/src/modules/clearance/bills.ts", "utf8");
    for (const event of ["submitted", "claimed", "extended", "cancelled", "expired"]) assert.match(backend, new RegExp(`INQUIRY_EVENTS = \\[[^\\]]*"${event}"`));
    for (const event of ["bill_confirmed", "bill_voided", "bill_expired"]) assert.match(backend, new RegExp(`BILL_EVENTS = \\[[^\\]]*"${event}"`));
    const bill = data.parseInquiryMessage({ id: "m3", kind: "bill", side: "cs", content: "DHC-20261214-007", billId: "b1", createdAt: "2026-12-14T07:02:00.000Z" });
    assert.equal(bill.billId, "b1"); assert.equal(bill.content, "DHC-20261214-007"); assert.equal(bill.imageUrl, null);
    assert.throws(() => data.parseInquiryMessage({ id: "m4", createdAt: "bad" }), MobileApiError);
    const merged = data.mergeInquiryMessages([sys, bill], [{ ...sys }, m]);
    assert.deepEqual(merged.map(x => x.id), ["m1", "m2", "m3"]);
  });

  await check("日期分段和头像：沿用消息页的 chatTimeline；系统提示打断一串，下一条客服消息重新带“Double H”头像", () => {
    const rows = data.inquiryTimeline([
      { createdAt: "2026-12-14T03:00:00.000Z", mine: false, system: false },
      { createdAt: "2026-12-14T03:01:00.000Z", mine: false, system: false },
      { createdAt: "2026-12-14T03:02:00.000Z", mine: false, system: true },
      { createdAt: "2026-12-14T03:03:00.000Z", mine: false, system: false },
      { createdAt: "2026-12-14T03:04:00.000Z", mine: true, system: false },
    ], "2026-12-14");
    assert.deepEqual(rows.map(row => row.type === "day" ? `day:${row.kind}` : `${row.first ? "first" : "next"}`), ["day:today", "first", "next", "next", "first", "first"]);
  });

  await check("请求：询单列表 / 消息（since、before）/ 发消息（只有文字和图片，没有关联运单）/ 标记已读 / 账单列表（按组）/ 详情 / 确认，全走统一入口带令牌", async () => {
    setAuthSession({ userId: "u_client_001", companyId: "c1", role: "client", token }); sent = [];
    reply = (url) => url.includes("inquiries/list") ? ok({ items: [inquiryRow()], page: 1, pageSize: 20, total: 1, serverTime: "2026-12-14T07:00:00.000Z" })
      : url.includes("inquiries/messages") ? ok({ inquiry: inquiryRow(), messages: [{ id: "m1", kind: "text", side: "client", mine: true, content: "hi", imageUrl: null, billId: null, event: null, createdAt: "2026-12-14T07:00:00.000Z" }], hasMore: false, serverTime: "2026-12-14T07:00:01.000Z", peerReadAt: null })
      : url.includes("inquiries/send") ? ok({ message: { id: "m5", kind: "text", side: "client", mine: true, content: "x", imageUrl: null, createdAt: "2026-12-14T07:00:02.000Z" } })
      : url.includes("inquiries/read") ? ok({})
      : url.includes("bills/list") ? ok({ items: [billRow()], page: 1, pageSize: 20, total: 1, counts: { pending: 1, confirmed: 2, closed: 3 }, serverTime: "2026-12-14T07:00:00.000Z" })
      : ok({ item: billRow() });
    const page = await data.fetchInquiryPage(1);
    const batch = await data.fetchInquiryMessages("i1", { since: "2026-12-14T07:00:00.000Z" });
    await data.fetchInquiryMessages("i1", { before: "2026-12-14T06:00:00.000Z" });
    await data.sendInquiryMessage("i1", "x");
    await data.sendInquiryMessage("i1", "", { mime: "image/jpeg", base64: "AAAA" });
    await data.markInquiryRead("i1", "2026-12-14T07:00:00.000Z");
    const bills = await data.fetchBillPage("closed", 2);
    const bill = await data.fetchBill("b1");
    await data.confirmBill("b1");
    assert.deepEqual(sent.map(path), [
      "/client/clearance-inquiries/list?page=1&pageSize=20",
      "/client/clearance-inquiries/messages?id=i1&since=2026-12-14T07%3A00%3A00.000Z",
      "/client/clearance-inquiries/messages?id=i1&before=2026-12-14T06%3A00%3A00.000Z",
      "/client/clearance-inquiries/send", "/client/clearance-inquiries/send", "/client/clearance-inquiries/read",
      "/client/clearance-bills/list?status=closed&page=2&pageSize=20", "/client/clearance-bills/detail?id=b1", "/client/clearance-bills/confirm",
    ]);
    assert.ok(sent.every(s => new Headers(s.init.headers).get("Authorization") === `Bearer ${token}`));
    assert.deepEqual(JSON.parse(String(sent[3].init.body)), { id: "i1", content: "x" }, "no shipment link in clearance chats");
    assert.deepEqual(JSON.parse(String(sent[4].init.body)), { id: "i1", content: "", image: { mime: "image/jpeg", base64: "AAAA" } });
    assert.deepEqual(JSON.parse(String(sent[5].init.body)), { id: "i1", upTo: "2026-12-14T07:00:00.000Z" });
    assert.deepEqual(JSON.parse(String(sent[8].init.body)), { id: "b1" }); assert.equal(sent[8].init.method, "POST");
    assert.ok(!sent.some(s => /\/client\/chat\/|\/client\/notifications/.test(s.url)), "never touches the support chat or notifications");
    assert.equal(page.items[0].unreadCount, 2); assert.equal(batch.inquiry.id, "i1"); assert.equal(batch.messages[0].mine, true);
    assert.deepEqual(bills.counts, { pending: 1, confirmed: 2, closed: 3 });
    assert.equal(bill.items[0].subtotalSatang, 123450); assert.equal(bill.paymentAccount.accountNo, "123-4-56789-0");
    clearAuthSession();
  });

  await check("账单：只有待确认、没过截止时间才能确认；后台拒绝的原因按原意换成泰 / 英文（每句都还在后台源码里）；其他失败显示通用话", () => {
    const now = 1_000_000;
    const pending = data.parseBillSummary(billRow(), now);
    assert.equal(pending.confirmUntil, now + 7_200_000);
    assert.equal(data.canConfirmBill(pending, now + 7_199_000), true);
    assert.equal(data.canConfirmBill(pending, now + 7_200_000), false, "deadline passed: the button goes away");
    for (const status of ["confirmed", "voided", "expired"]) assert.equal(data.canConfirmBill(data.parseBillSummary(billRow({ status, confirmRemainingSec: null }), now), now), false, status);
    const backend = readFileSync("apps/api/src/modules/clearance/bills.ts", "utf8");
    for (const [sentence, key] of data.BILL_CONFIRM_REASONS) {
      assert.ok(backend.includes(`"${sentence}"`), `backend still says: ${sentence}`);
      assert.equal(data.billConfirmFailure(new MobileApiError("response", 400, sentence)), key);
      assert.ok((messages.th as Record<string, string>)[key] && (messages.en as Record<string, string>)[key], key);
    }
    assert.equal(data.billConfirmFailure(new MobileApiError("response", 500, "数据库挂了")), "clearanceConfirmFailed", "unknown backend text is never shown");
    assert.equal(data.billConfirmFailure(new MobileApiError("connection")), "clearanceErrorNetwork");
    assert.equal(data.billConfirmFailure(new MobileApiError("response", 404)), "clearanceBillNotFound");
    assert.ok(readFileSync("apps/api/src/modules/clearance/inquiries.ts", "utf8").includes(`"${data.INQUIRY_CHAT_CLOSED}"`), "closed-chat sentence still in the backend");
    assert.equal(messages.th.clearanceBillConfirmBody, "เมื่อยืนยันแล้ว ถือว่าคุณตกลงซื้อสินค้าข้างต้น กรุณาชำระเงินโดยโอนเข้าบัญชีรับชำระเงินที่ระบุในบิลนี้ หลังยืนยันแล้วจะยกเลิกเองไม่ได้ หากต้องการเปลี่ยนแปลงกรุณาติดต่อเจ้าหน้าที่");
    assert.match(messages.en.clearanceBillExpiredNote, /confirmation time has passed/);
  });

  await check("账单详情页：确认先弹页面里的框、防连点、成功后状态更新、刷新未读；复制账号照中国仓库页；到点按钮消失、显示已失效", () => {
    const page = read("clearance/bills/[id]/page.tsx");
    assert.match(page, /if \(confirming\.current\) return;\n\s+confirming\.current = true;/, "double taps confirm once");
    assert.match(page, /<ClearanceDialog labelId="bill-confirm-title"/);
    assert.match(page, /\{confirmable && <button type="button" className=\{s\.primaryButton\}/);
    assert.match(page, /const status = bill\.status === "pending" && !confirmable \? "expired" : bill\.status;/);
    assert.match(page, /setFailure\(billConfirmFailure\(error\)\)/);
    assert.match(page, /copyWarehouseText\(bill\.paymentAccount\.accountNo\)/);
    assert.match(page, /t\(copied \? "chinaCopied" : "chinaCopy"\)/);
    assert.match(page, /window\.dispatchEvent\(new Event\(CLEARANCE_BADGES_CHANGED\)\)/);
    assert.match(page, /saveBillImage\(\{ \.\.\.bill, status \}, customerCode\)/);
    assert.match(page, /t\("clearanceBillVoidedNote"\)/); assert.match(page, /t\("clearanceBillExpiredNote"\)/); assert.match(page, /t\("clearanceBillShipping"\)/);
  });

  await check("我的账单：待确认 / 已确认 / 已作废和已失效 分组带数量；每张账单号、日期、件数、总价、状态，待确认的带倒计时；标签上待确认数量", () => {
    const list = read("clearance/bills/page.tsx");
    assert.deepEqual([...data.BILL_GROUPS], ["pending", "confirmed", "closed"]);
    assert.match(list, /data\.counts\[key\]/); assert.match(list, /bill\.billNo/); assert.match(list, /bangkokDateTime\(bill\.createdAt/);
    assert.match(list, /bill\.itemCount/); assert.match(list, /formatBaht\(bill\.totalSatang\)/);
    assert.match(list, /bill\.status === "pending" && <Countdown until=\{bill\.confirmUntil\}/);
    const ui = read("clearance/clearance-ui.tsx");
    assert.match(ui, /fetchInquiryPage\(1, current\.signal, 50\), fetchBillPage\("pending", 1, current\.signal, 1\)/);
    assert.match(ui, /unread: inquiryUnreadTotal\(inquiries\.items\), pending: bills\.counts\.pending/);
    assert.match(ui, /const badges = useClearanceBadges\(!guest\);/, "no requests for a signed-out visitor");
    assert.doesNotMatch(ui, /CHAT_UNREAD_CHANGED|\/client\/chat|useNotifications/, "clearance badges never touch Messages / Notifications");
  });

  await check("我的询单：主图、品名、数量、状态、冻结倒计时、未读数，点进对话；回到前台刷新", () => {
    const list = read("clearance/inquiries/page.tsx");
    assert.match(list, /href=\{clearanceInquiryPath\(item\.id\)\}/);
    assert.match(list, /<ClearanceThumb src=\{item\.mainImageUrl\} \/>/); assert.match(list, /item\.productName/);
    assert.match(list, /<InquiryStatusChip status=\{item\.status\} \/>\{isInquiryActive\(item\.status\) && <Countdown until=\{item\.frozenUntil\}/);
    assert.match(list, /item\.unreadCount > 0/);
    assert.match(list, /watchChatForeground/);
    // Round 75's "Submit inquiry" success button goes straight to the new inquiry's conversation.
    const detail = read("clearance/products/[id]/page.tsx");
    assert.match(detail, /setInquiryId\(await submitClearanceInquiry\(product\.id, Number\(qty\)\)\);/);
    // Round 82 follow-up: the same push, now inside the shell's forward slide (navigateWithTransition).
    assert.match(detail, /navigateWithTransition\("forward", \(\) => router\.push\(inquiryId \? clearanceInquiryPath\(inquiryId\) : CLEARANCE_INQUIRIES_PATH\)\)\}>\{t\("clearanceOpenInquiryChat"\)\}/);
  });

  await check("询单对话：用消息页的组件（输入栏、键盘、日期分段、长按菜单、发图、发送中 / 失败重发）；没有关联运单；菜单只有复制；客服叫 Double H；结束的只能看", () => {
    const chat = read("clearance/inquiries/[id]/page.tsx");
    for (const piece of ['from "../../../messages/composer"', 'from "../../../messages/chat-viewport"', 'from "../../../messages/chat-list"', 'from "../../../messages/long-press"',
      'from "../../../messages/message-menu"', 'from "../../../messages/chat-image"', 'from "../../../messages/attachments"', 'from "../../../messages/messages.module.css"']) assert.ok(chat.includes(piece), piece);
    assert.match(chat, /watchChatViewport\(box, \(\) => document\.activeElement === textarea\.current, stick\)/);
    assert.doesNotMatch(chat, /linkShipment|ShipmentPicker|ShipmentCard/, "no link-shipment button in clearance chats");
    assert.match(chat, /<MessageMenu anchor=\{menu\.anchor\} mine=\{menuMessage\.mine\} copy recall=\{false\}/);
    assert.match(chat, /t\("clearanceSupportName"\)/); assert.equal(messages.th.clearanceSupportName, "Double H"); assert.equal(messages.en.clearanceSupportName, "Double H");
    assert.match(chat, /inquiry && !open \? <p className=\{c\.closed\} role="note">/, "finished: a sentence instead of the input bar");
    assert.match(chat, /className=\{c\.system\}/); assert.match(chat, /t\(inquiryEventKey\(message\.event\)\)/);
    assert.match(chat, /href=\{clearanceBillPath\(billId\)\}/); assert.match(chat, /t\("clearanceViewBill"\)/);
    assert.match(chat, /href=\{clearanceProductPath\(inquiry\.productId\)\}/, "the pinned strip goes back to the product");
    assert.match(chat, /<FailedIcon \/>/); assert.match(chat, /aria-label=\{t\("chatSending"\)\}/);
    assert.match(chat, /const POLL_MS = 3000;/); assert.match(chat, /watchChatForeground\(foreground =>/);
    assert.match(chat, /window\.dispatchEvent\(new Event\(CLEARANCE_BADGES_CHANGED\)\)/);
    assert.doesNotMatch(chat, /CHAT_UNREAD_CHANGED|\/client\/chat\/|senderLabel|staffName/, "never the support chat's unread number, never a staff name");
    assert.match(read("clearance/inquiries/[id]/layout.tsx"), /export const viewport: Viewport = \{ interactiveWidget: "resizes-content" \};/, "input bar rises with the keyboard like Messages");
    // The composer only hides the shipment button when it is not given one: Messages still passes it.
    const composer = read("messages/composer.tsx");
    assert.match(composer, /\{linkShipment && <button type="button" className=\{s\.tool\} disabled=\{preparing\} aria-label=\{t\("linkShipment"\)\} onClick=\{linkShipment\}><ShipmentIcon \/><\/button>\}/);
    assert.match(read("messages/page.tsx"), /linkShipment=\{\(\) => setPicking\(true\)\}/);
  });

  await check("账单图片：全部泰语、文件名用账单号；换行不把泰文元音 / 声调拆到下一行开头；10 件商品图片变长、每行字都画进去、一个不截断；作废 / 失效大字标出", async () => {
    const detail = data.parseBillDetail(billRow(), Date.now());
    const text = image.billImageText(detail, "u_client_001");
    const all = JSON.stringify(text);
    assert.doesNotMatch(all, /[一-鿿]/, "no Chinese on the picture");
    assert.equal(text.title, "ใบสั่งซื้อ"); assert.equal(text.shipping, "ไม่รวมค่าขนส่ง"); assert.equal(text.brand, "Double H Cargo");
    assert.ok(text.rows.some(([, value]) => value === "DHC-20261214-007")); assert.ok(text.rows.some(([, value]) => value === "u_client_001"));
    assert.equal(text.total, "฿1,234.50"); assert.equal(text.lines[0].qty, "10 กล่อง"); assert.equal(text.lines[0].price, "฿123.45");
    for (const value of [text.title, text.totalLabel, text.accountTitle, text.status, ...text.head]) assert.match(value, /[฀-๿]/, `${value} is Thai`);
    assert.equal(text.stamp, null);
    assert.equal(image.billImageText(data.parseBillDetail(billRow({ status: "voided", confirmRemainingSec: null }), 0), "x").stamp, "ยกเลิกแล้ว");
    assert.equal(image.billImageText(data.parseBillDetail(billRow({ status: "expired", confirmRemainingSec: null }), 0), "x").stamp, "หมดอายุ");
    assert.equal(image.billImageFileName("DHC-20261214-007"), "DHC-20261214-007.png");

    const measure = (value: string) => [...value].length * 14;
    const long = "test r75 ทดสอบ กระเป๋าผ้าแคนวาสสะพายไหล่ขนาดใหญ่พิเศษสำหรับใส่ของจำนวนมากสีน้ำตาลเข้ม รุ่นพิเศษ 2026";
    const lines = image.wrapText(long, 330, measure);
    assert.ok(lines.length > 2);
    assert.ok(lines.every(line => measure(line) <= 330), "every line fits");
    assert.ok(lines.every(line => !/^[ัิ-ฺ็-๎]/.test(line)), "no line starts with a Thai mark");
    assert.equal(lines.join("").replace(/\s/g, ""), long.replace(/\s/g, ""), "nothing lost");
    const bracket = image.wrapText("ชุดจานชาม เซรามิก (ชื่อยาวสำหรับทดสอบ)", 200, measure);
    assert.ok(bracket.every(line => !/[(]$/.test(line)), `an opening bracket never ends a line: ${JSON.stringify(bracket)}`);

    // A fake canvas: measureText ~ 14 px a character; records every fillText.
    type Call = { text: string; y: number; canvas: { height: number } };
    const calls: Call[] = [];
    class FakeCanvas {
      width = 0; height = 0;
      getContext() {
        const canvas = this;
        const noop = () => undefined;
        return { canvas, font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left", textBaseline: "top",
          measureText: (value: string) => ({ width: measure(value) }), fillText: (value: string, _x: number, y: number) => { calls.push({ text: value, y, canvas }); },
          strokeText: noop, fillRect: noop, beginPath: noop, moveTo: noop, arcTo: noop, closePath: noop, fill: noop, stroke: noop, save: noop, restore: noop, clip: noop,
          drawImage: noop, translate: noop, rotate: noop };
      }
      toBlob(done: (blob: Blob) => void) { done(new Blob([`png ${this.height}`], { type: "image/png" })); }
    }
    const loaded: string[] = [];
    class FakeImage { onload: (() => void) | null = null; onerror: (() => void) | null = null; decoding = ""; naturalWidth = 400; naturalHeight = 400;
      set src(value: string) { loaded.push(value); setTimeout(() => (value.includes("broken") ? this.onerror : this.onload)?.(), 0); } }
    let fontsAsked = 0;
    Object.assign(globalThis, { Image: FakeImage, document: { createElement: () => new FakeCanvas(), fonts: { load: async () => { fontsAsked++; return []; }, ready: Promise.resolve() } } });
    const heightOf = async (count: number) => {
      calls.length = 0;
      const items = Array.from({ length: count }, (_, n) => ({ ...billRow().items[0], inquiryId: `i${n}`, productName: n % 2 ? long : `สินค้า ${n + 1}`, mainImageUrl: n === 3 ? "/images/broken.png" : `/images/p${n}.png` }));
      const bill = data.parseBillDetail(billRow({ items, itemCount: count, totalSatang: 123450 * count }), Date.now());
      const blob = await image.renderBillImage(bill, "u_client_001");
      const drawn = calls.filter(call => call.canvas.height > 10);
      const height = drawn[0].canvas.height;
      assert.ok(drawn.every(call => call.y >= 0 && call.y + 40 <= height), "nothing drawn past the bottom");
      const textDrawn = drawn.map(call => call.text).join("\n");
      for (const item of items) for (const part of image.wrapText(item.productName, 330, measure)) assert.ok(textDrawn.includes(part), `drawn: ${part}`);
      assert.ok(textDrawn.includes(formatBaht(123450 * count)), "total drawn");
      for (const word of ["ใบสั่งซื้อ", "ไม่รวมค่าขนส่ง", "Double H Cargo", "DHC-20261214-007", "u_client_001", "123-4-56789-0", "ธนาคารทดสอบ"]) assert.ok(textDrawn.includes(word), word);
      assert.equal(blob.type, "image/png");
      return height;
    };
    const one = await heightOf(1);
    const ten = await heightOf(10);
    assert.ok(ten > one + 9 * 150, `ten products make a longer picture (${one} → ${ten})`);
    assert.ok(fontsAsked > 0, "waits for the Thai font before drawing");
    assert.ok(loaded.includes(image.BILL_IMAGE_LOGO) && loaded.includes("/images/p9.png"), "logo and every product picture loaded first");
    assert.ok(existsSync("apps/web/public" + image.BILL_IMAGE_LOGO), "the App's own logo file is served by the website");
    assert.equal(readFileSync("apps/web/public" + image.BILL_IMAGE_LOGO, "utf8"), readFileSync("mobile-doubleh/assets/定稿_B_完整图标.svg", "utf8"), "same file as the App icon");
    const source = readFileSync(root + "clearance/bill-image.ts", "utf8");
    assert.match(source, /link\.download = billImageFileName\(bill\.billNo\)/); assert.match(source, /link\.click\(\)/, "an <a download> click: the App shell's existing download handler takes it over");
    assert.match(source, /export const BILL_IMAGE_WIDTH = 1080;/);
    delete (globalThis as Record<string, unknown>).document; delete (globalThis as Record<string, unknown>).Image;
  });

  await check("文字：新词条泰英两份都有、不空、没有中文、英文里没有泰文；原来的消息页、通知页、外框没有改", () => {
    const keys = Object.keys(messages.th).filter(k => k.startsWith("clearance"));
    assert.deepEqual(keys.sort(), Object.keys(messages.en).filter(k => k.startsWith("clearance")).sort());
    assert.ok(keys.length >= 150);
    for (const key of keys) {
      const th = (messages.th as Record<string, string>)[key], en = (messages.en as Record<string, string>)[key];
      assert.ok(th.trim() && en.trim(), key);
      assert.doesNotMatch(th + en, /[一-鿿]/, key);
      assert.doesNotMatch(en, /[฀-๿]/, `${key}: English has no Thai`);
    }
    const shell = read("mobile-shell.tsx");
    assert.match(shell, /useChatUnread\(pathname, access\.state === "allowed" && !isPrivacy && !guest\)/);
    for (const file of ["use-chat-unread.ts", "notification-provider.tsx", "notification-store.ts"]) assert.doesNotMatch(read(file), /clearance/i, `${file} knows nothing about clearance`);
    for (const file of ["clearance/inquiries/page.tsx", "clearance/inquiries/[id]/page.tsx", "clearance/bills/page.tsx", "clearance/bills/[id]/page.tsx", "clearance/bill-image.ts", "clearance-orders-data.ts", "clearance/clearance-parts.tsx", "clearance/clearance-ui.tsx"]) {
      const source = read(file);
      assert.doesNotMatch(source, /\b(window\.)?(alert|confirm|prompt)\(/, `${file}: no browser dialogs`);
      assert.doesNotMatch(source, /from "(?!react"|next"|next\/|\.)/, `${file}: no new packages`);
    }
  });

  console.log(`\n✅ 全部通过（${passed} 项）`);
}

main().catch((error) => { console.error(error); process.exit(1); });
