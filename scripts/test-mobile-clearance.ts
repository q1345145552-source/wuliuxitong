/**
 * 第 75 轮（2026-12-15）App 尾货栏目：宫格入口、商品列表和详情、没登录只能看列表、提交询单、轮播图跳转。
 * 第 102 轮（2026-12-18）：详情页「货在哪个府」、「举报这件商品」（规则、请求、真弹层组件）。
 *
 * 不连库、不连后台：规则函数直接跑；请求用假 fetch 看发了什么；登录拦截用真 hook + 假 React 跑（照 test-mobile-session.ts 的做法）。
 * 页面上真的点一遍（滑图、全屏、数量、提交、未登录提示）由总控在模拟器 / 浏览器里验收。
 */
import assert from "node:assert/strict";
import { checkGuestCatalog } from "./mobile-guest-catalog-check";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import messages from "../apps/web/src/app/m/messages.json";
import { setAuthSession, clearAuthSession } from "../apps/web/src/auth/auth-session";
import * as customerSession from "../apps/web/src/app/m/customer-session";
import { MOBILE_SESSION_INVALID, MobileApiError, requestMobileApi } from "../apps/web/src/app/m/mobile-api";
import * as data from "../apps/web/src/app/m/clearance-data";
import { mobileServices } from "../apps/web/src/app/m/services";
import { bannerHref, BANNER_LINK_PATHS } from "../apps/web/src/app/m/home-banner-data";
import { APP_BANNER_LINK_TARGETS } from "../packages/shared-types/app-banner-links";
import { APP_BANNER_LINK_LABELS } from "../apps/web/src/modules/app-banners/admin-banner-rules";

const root = "apps/web/src/app/m/";
const read = (path: string) => readFileSync(root + path, "utf8");
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); } catch (error) { console.log(`  ❌ ${name}`); throw error; }
}

/* ─────────── a small browser for the request tests ─────────── */
const store = new Map<string, string>();
const win = {
  location: new URL("http://localhost/m/clearance"),
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); }, key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; },
  },
  addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
};
(globalThis as unknown as { window: unknown }).window = win;
const token = `t.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 3600 })).toString("base64url")}.t`;
const signIn = () => setAuthSession({ userId: "u_client_001", companyId: "c1", role: "client", token });
type Sent = { url: string; init: RequestInit };
let sent: Sent[] = [];
let reply: (url: string) => Response = () => Response.json({ code: "OK", data: { items: [], page: 1, pageSize: 20, total: 0 } });
globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => { const url = String(input); sent.push({ url, init }); return reply(url); }) as typeof fetch;

async function main() {
  console.log("App 尾货栏目（第 75 轮）");

  await check("宫格：第 3 格是尾货清仓（开放、绿色、自己的图标），其他格子顺序不变", () => {
    assert.deepEqual(mobileServices.map(s => s.path), ["orders", "china-warehouse", "clearance", "sourcing", "bills", "addresses", "prealert", "recharge", "consolidation", "containers"]);
    const entry = mobileServices[2];
    assert.equal(entry.key, "clearance"); assert.equal(entry.open, true); assert.equal(entry.icon, "clearance"); assert.equal(entry.tone, "green");
    assert.equal(messages.th.clearance, "สินค้าโละสต็อก"); assert.equal(messages.en.clearance, "Clearance");
    assert.match(read("home-art.tsx"), /clearance: <>/);
  });

  await check("页面：列表 /m/clearance、我的询单 / 我的账单（第 76 轮补上）、商品详情 /m/clearance/products/[id]", () => {
    for (const path of ["clearance/page.tsx", "clearance/inquiries/page.tsx", "clearance/bills/page.tsx", "clearance/products/[id]/page.tsx", "clearance/layout.tsx"]) assert.ok(existsSync(root + path), path);
    assert.equal(data.CLEARANCE_PATH, "/m/clearance");
    assert.equal(data.clearanceProductPath("a b/c"), "/m/clearance/products/a%20b%2Fc");
    // Round 76 filled the two tabs in (scripts/test-mobile-clearance-orders.ts checks them).
    for (const path of ["clearance/inquiries/page.tsx", "clearance/bills/page.tsx"]) assert.doesNotMatch(read(path), /ClearanceComingSoon/);
    // The shell titles every clearance page and shows no "sample data" strip there.
    const shell = read("mobile-shell.tsx");
    assert.match(shell, /pathname\.startsWith\("\/m\/clearance\/products\/"\) \? "clearanceProductTitle" : pathname\.startsWith\("\/m\/clearance"\) \? "clearance"/);
    assert.match(shell, /!pathname\.startsWith\("\/m\/clearance"\) && <div className=\{styles\.demo\}>/);
  });

  await check("价格和单位：萨当换泰铢（整数不带小数）；英文界面单位是 piece / box / kg，带数量时用复数", () => {
    assert.equal(data.formatBaht(3500), "฿35");
    assert.equal(data.formatBaht(125000), "฿1,250");
    assert.equal(data.formatBaht(1250), "฿12.50");
    assert.equal(data.formatBaht(4555), "฿45.55");
    const en = (key: keyof typeof messages.en) => messages.en[key];
    const th = (key: keyof typeof messages.th) => messages.th[key];
    assert.deepEqual(["piece", "box", "kg"].map(u => en(data.clearanceUnitKey(u))), ["piece", "box", "kg"]);
    assert.deepEqual(["piece", "box", "kg"].map(u => th(data.clearanceUnitKey(u))), ["ชิ้น", "กล่อง", "กิโลกรัม"]);
    assert.deepEqual(["piece", "box", "kg"].map(u => en(data.clearanceUnitKey(u, 500))), ["pieces", "boxes", "kg"]);
    assert.equal(en(data.clearanceUnitKey("piece", 1)), "piece");
    assert.equal(en(data.clearanceUnitKey("__proto__")), "piece", "unknown unit never shows a raw key");
    assert.equal(data.fill(th("clearanceMinOrder"), { qty: data.formatQty(500), unit: th("clearanceUnitPiece") }), "500 ชิ้นขึ้นไป");
    assert.equal(data.clearanceWarehouseKey("yiwu"), "warehouseYiwu");
    assert.equal(data.clearanceWarehouseKey("guangzhou"), "warehouseGuangzhou");
    assert.equal(data.clearanceWarehouseKey("constructor"), null);
  });

  await check("数量规则（和后台 checkInquiryQty 一样）：默认 = 起批量；剩余不足起批量时锁定为全部剩余；不合规则说明原因", () => {
    assert.equal(data.defaultClearanceQty(500, 2400), 500);
    assert.equal(data.defaultClearanceQty(50, 30), 30);
    assert.equal(data.clearanceQtyLocked(50, 30), true);
    assert.equal(data.clearanceQtyLocked(50, 50), false);
    assert.equal(data.clearanceQtyLocked(50, 0), false);
    assert.equal(data.clearanceQtyIssue("500", 500, 2400), null);
    assert.equal(data.clearanceQtyIssue("2400", 500, 2400), null);
    assert.deepEqual(data.clearanceQtyIssue("499", 500, 2400), { key: "clearanceQtyBelowMin", qty: 500 });
    assert.deepEqual(data.clearanceQtyIssue("2401", 500, 2400), { key: "clearanceQtyOverAvailable", qty: 2400 });
    assert.deepEqual(data.clearanceQtyIssue("", 500, 2400), { key: "clearanceQtyRequired" });
    assert.deepEqual(data.clearanceQtyIssue("0", 500, 2400), { key: "clearanceQtyRequired" });
    assert.deepEqual(data.clearanceQtyIssue("1e3", 500, 2400), { key: "clearanceQtyRequired" });
    assert.equal(data.clearanceQtyIssue("30", 50, 30), null);
    assert.deepEqual(data.clearanceQtyIssue("20", 50, 30), { key: "clearanceQtyTakeAll", qty: 30 });
    assert.deepEqual(data.clearanceQtyIssue("10", 5, 0), { key: "clearanceSoldOut" });
    assert.equal(data.stepClearanceQty("500", 1, 500, 2400), "501");
    assert.equal(data.stepClearanceQty("500", -1, 500, 2400), "500", "never below the minimum");
    assert.equal(data.stepClearanceQty("2400", 1, 500, 2400), "2400", "never above what is available");
    assert.equal(data.stepClearanceQty("3", 1, 500, 2400), "500");
    assert.equal(data.stepClearanceQty("", 1, 500, 2400), "501");
  });

  await check("提交被拒：后台的中文原因换成客户语言（带后台给的数字）；404 = 商品已下架；断网、太快、别的原因各有说明；原因原文都还在后台代码里", () => {
    const fail = (message: string, status = 400) => data.clearanceSubmitFailure(new MobileApiError("response", status, message));
    assert.deepEqual(fail("这件商品你已有进行中的询单"), { kind: "reason", key: "clearanceErrorDuplicate" });
    assert.deepEqual(fail("这件商品已经没有可选数量了"), { kind: "reason", key: "clearanceSoldOut" });
    assert.deepEqual(fail("数量不能少于起批量 500"), { kind: "reason", key: "clearanceQtyBelowMin", qty: 500 });
    assert.deepEqual(fail("数量不能超过可选数量 120"), { kind: "reason", key: "clearanceQtyOverAvailable", qty: 120 });
    assert.deepEqual(fail("剩下的不够起批量，只能一次买走剩下的全部 30"), { kind: "reason", key: "clearanceQtyTakeAll", qty: 30 });
    assert.deepEqual(fail("提交得太快了，请稍等一会儿再提交（每分钟最多 20 张）", 429), { kind: "reason", key: "clearanceErrorTooFast" });
    assert.deepEqual(fail("找不到这件商品", 404), { kind: "offline" });
    assert.deepEqual(fail("别的原因"), { kind: "reason", key: "clearanceErrorServer" });
    assert.deepEqual(data.clearanceSubmitFailure(new MobileApiError("connection")), { kind: "reason", key: "clearanceErrorNetwork" });
    // Each sentence the App recognises still comes out of the backend (apps/api/src/modules/clearance/inquiries.ts).
    const backend = readFileSync("apps/api/src/modules/clearance/inquiries.ts", "utf8");
    const produced = ["这件商品你已有进行中的询单", "这件商品已经没有可选数量了", "数量必须是正整数", "数量不能少于起批量 ${min}", "数量不能超过可选数量 ${available}", "剩下的不够起批量，只能一次买走剩下的全部 ${available}", "提交得太快了，请稍等一会儿再提交"];
    for (const sentence of produced) assert.ok(backend.includes(sentence), `backend still says: ${sentence}`);
    for (const [pattern] of data.CLEARANCE_SERVER_REASONS) assert.ok(produced.some(sentence => pattern.test(sentence.replace(/\$\{\w+\}/, "123").replace(/，请稍等.*$/, "，请稍等一会儿再提交"))), String(pattern));
  });

  await check("没登录：只用两个不用登录的接口、不带令牌；每件只留五个字段（后台多给也不收）", async () => {
    clearAuthSession(); sent = [];
    reply = (url) => url.includes("categories") ? Response.json({ code: "OK", data: { items: [{ id: "c1", name: "ของใช้ในบ้าน" }] } })
      : Response.json({ code: "OK", data: { items: [{ id: "p1", mainImageUrl: "/images/a.png", name: "ทดสอบ", unitPriceSatang: 3500, unit: "piece", minOrderQty: 9, availableQty: 9, internalNote: "x" }], page: 1, pageSize: 20, total: 1 } });
    const controller = new AbortController();
    const page = await data.fetchClearancePage(false, "c1", 2, controller.signal);
    const cats = await data.fetchClearanceCategories(false, controller.signal);
    assert.deepEqual(sent.map(s => s.url), ["/client/clearance-products/public?categoryId=c1&page=2&pageSize=20", "/client/clearance-categories/public"]);
    assert.ok(sent.every(s => !new Headers(s.init.headers).has("Authorization")));
    assert.deepEqual(Object.keys(page.items[0]).sort(), ["id", "mainImageUrl", "name", "unit", "unitPriceSatang"]);
    assert.deepEqual(cats, [{ id: "c1", name: "ของใช้ในบ้าน" }]);
    // Only /images/... pictures are shown.
    reply = () => Response.json({ code: "OK", data: { items: [{ id: "p2", mainImageUrl: "https://evil.example/a.png", name: "x", unitPriceSatang: 1, unit: "box" }], page: 1, pageSize: 20, total: 1 } });
    assert.equal((await data.fetchClearancePage(false, "", 1, controller.signal)).items[0].mainImageUrl, null);
  });

  await check("旧浏览器游客可读清仓列表和分类，切换分类时能中止响应体", () =>
    checkGuestCatalog("clearance", signal => data.fetchClearancePage(false, "c1", 1, signal),
      signal => data.fetchClearanceCategories(false, signal)));

  await check("登录后：列表、分类、详情、提交询单都走统一入口（带令牌）；详情从 { item } 取；提交只带商品和数量", async () => {
    signIn(); sent = [];
    reply = (url) => url.includes("/detail") ? Response.json({ code: "OK", data: { item: { id: "p1", images: ["/images/a.png", "javascript:x", "/images/b.png"], name: "ทดสอบ", unitPriceSatang: 3500, unit: "piece", minOrderQty: 500, availableQty: 2400, specText: "  ", warehouse: "yiwu", categoryId: "c1", categoryName: "อื่นๆ" } } })
      : url.includes("inquiries/create") ? Response.json({ code: "OK", data: { item: { id: "i1" } } })
      : url.includes("categories") ? Response.json({ code: "OK", data: { items: [] } })
      : Response.json({ code: "OK", data: { items: [{ id: "p1", mainImageUrl: null, name: "ทดสอบ", unitPriceSatang: 3500, unit: "piece", minOrderQty: 500, availableQty: 2400, categoryId: "c1", categoryName: "อื่นๆ" }], page: 1, pageSize: 20, total: 1 } });
    const controller = new AbortController();
    const page = await data.fetchClearancePage(true, "", 1, controller.signal);
    await data.fetchClearanceCategories(true, controller.signal);
    const detail = await data.fetchClearanceDetail("p1");
    await data.submitClearanceInquiry("p1", 500);
    assert.deepEqual(sent.map(s => new URL(s.url).pathname + new URL(s.url).search), [
      "/client/clearance-products/list?page=1&pageSize=20", "/client/clearance-categories/list", "/client/clearance-products/detail?id=p1", "/client/clearance-inquiries/create",
    ]);
    assert.ok(sent.every(s => new Headers(s.init.headers).get("Authorization") === `Bearer ${token}`));
    assert.equal(page.items[0].minOrderQty, 500); assert.equal(page.items[0].availableQty, 2400);
    assert.deepEqual(detail.images, ["/images/a.png", "/images/b.png"]);
    assert.equal(detail.specText, null);
    assert.equal(sent[3].init.method, "POST"); assert.deepEqual(JSON.parse(String(sent[3].init.body)), { productId: "p1", qty: 500 });
    // A refused request keeps the backend's reason for the page to translate.
    reply = () => Response.json({ code: "BAD_REQUEST", message: "这件商品你已有进行中的询单" }, { status: 400 });
    await assert.rejects(data.submitClearanceInquiry("p1", 500), (error: unknown) => error instanceof MobileApiError && error.status === 400 && error.serverMessage === "这件商品你已有进行中的询单");
    reply = () => new Response("not json", { status: 404 });
    await assert.rejects(data.fetchClearanceDetail("gone"), (error: unknown) => error instanceof MobileApiError && error.status === 404 && error.serverMessage === undefined);
    clearAuthSession();
  });

  await check("登录拦截：只有列表页 /m/clearance 不用登录（没登录不跳走、不发确认请求）；详情、我的询单、我的账单照旧带 next 去登录；登录了照常确认", async () => {
    const guestList = await accessScenario("/m/clearance", false);
    assert.equal(guestList.result().state, "allowed"); assert.equal(guestList.result().guest, true);
    assert.deepEqual(guestList.redirects, []); assert.equal(guestList.calls(), 0);
    guestList.close();
    for (const path of ["/m/clearance/products/p1", "/m/clearance/inquiries", "/m/clearance/bills", "/m/clearance/", "/m/clearancex"]) {
      const guest = await accessScenario(path, false);
      assert.notEqual(guest.result().state, "allowed", path);
      assert.equal(guest.redirects[0], `/m/login?${new URLSearchParams({ next: path })}`, path);
      guest.close();
    }
    const client = await accessScenario("/m/clearance", true);
    assert.equal(client.result().state, "checking"); assert.equal(client.result().guest, false); assert.equal(client.calls(), 1);
    client.complete(); await client.settle();
    assert.equal(client.result().state, "allowed"); assert.equal(client.result().guest, false); assert.deepEqual(client.redirects, []);
    client.close();
    assert.equal(customerSession.isGuestBrowsePath("/m/clearance"), true);
    assert.equal(customerSession.isGuestBrowsePath("/m/clearance/products/x"), false);
    assert.equal(customerSession.safeMobileNext("/m/clearance/products/p1"), "/m/clearance/products/p1", "login comes back to the product");
  });

  await check("外框：没登录逛列表时不开通知 / 未读 / 推送，不垫首页；左上返回没有来路时回登录页", () => {
    const shell = read("mobile-shell.tsx");
    assert.match(shell, /useChatUnread\(pathname, access\.state === "allowed" && !isPrivacy && !guest\)/);
    assert.match(shell, /<NotificationProvider allowed=\{access\.state === "allowed" && !isPrivacy && !isLogin && !guest\}>/);
    assert.match(shell, /setPushContext\(access\.state === "allowed" && !isPrivacy && !isLogin && !guest, language\)/);
    assert.match(shell, /if \(guest\) \{\n\s+initialized\.current = false;\n\s+pendingEntry\.current = null;\n\s+setReady\(true\);/);
    assert.match(shell, /else if \(guest && !guestFrom\.current\) router\.replace\("\/m\/login"\);/);
  });

  await check("登录页：多一个次要按钮“先逛逛尾货”进列表，在表单外、不是提交按钮；原来的登录按钮和文字不变", () => {
    const login = read("login/page.tsx");
    assert.match(login, /<button className=\{styles\.browse\} type="button" disabled=\{busy\} onClick=\{\(\) => \{[\s\S]*?router\.push\("\/m\/clearance"\);[\s\S]*?\}\}>\{t\("clearanceBrowse"\)\}<\/button>/);
    assert.ok(login.indexOf("styles.browse") > login.indexOf("</form>"), "outside the form");
    assert.match(login, /<button className=\{styles\.submit\} type="submit" disabled=\{busy\}>\{t\(busy \? "loginPending" : "loginSignIn"\)\}<\/button>/);
    assert.equal(messages.th.clearanceBrowse, "ดูสินค้าโละสต็อกก่อน"); assert.equal(messages.en.clearanceBrowse, "Browse clearance first");
    const css = read("login/page.module.css");
    assert.match(css, /\.login \.browse \{[^}]*background: transparent !important/, "weaker than the gold sign-in button");
  });

  await check("页面写法：没登录的卡片是按钮（弹页面里的登录提示，next = 这件商品），登录后才是链接；弹层都是 <dialog>，没有浏览器自带弹窗；防连点；读屏文字", () => {
    const list = read("clearance/page.tsx");
    assert.match(list, /signedIn\s*\n?\s*\? <Link key=\{item\.id\} className=\{s\.card\} href=\{clearanceProductPath\(item\.id\)\}/);
    assert.match(list, /<button key=\{item\.id\} type="button" className=\{s\.card\} aria-haspopup="dialog" onClick=\{\(\) => setPrompt\(clearanceProductPath\(item\.id\)\)\}>/);
    assert.match(list, /new IntersectionObserver/, "loads the next page at the bottom");
    assert.match(list, /t\("clearanceRefresh"\)/);
    const ui = read("clearance/clearance-ui.tsx");
    assert.match(ui, /router\.push\(`\/m\/login\?\$\{new URLSearchParams\(\{ next: safeMobileNext\(next\) \}\)\}`\)/);
    assert.match(ui, /<dialog ref=\{dialog\}/);
    assert.match(ui, /if \(guest && href !== CLEARANCE_PATH\) \{ setPrompt\(href\); return; \}/, "guests get the prompt for My inquiries / My bills");
    const detail = read("clearance/products/[id]/page.tsx");
    assert.match(detail, /if \(submitting\.current \|\| issue\) return;\n\s+submitting\.current = true;/, "double taps submit once");
    assert.match(detail, /aria-label=\{t\("clearanceQtyDecrease"\)\}/); assert.match(detail, /aria-label=\{t\("clearanceQtyIncrease"\)\}/);
    assert.match(read("clearance/product-gallery.tsx"), /aria-roledescription="slide" aria-label=\{fill\(t\("clearanceImageOf"\), \{ n: n \+ 1, total \}\)\}/);
    assert.match(detail, /error\.status === 404 \? "offline"/);
    assert.equal(messages.th.clearanceImageOf, "รูปที่ {n} จาก {total}"); assert.equal(messages.en.clearanceImageOf, "Image {n} of {total}");
    for (const file of walk(root + "clearance").concat(root + "clearance-data.ts")) {
      const source = readFileSync(file, "utf8");
      assert.doesNotMatch(source, /\b(window\.)?(alert|confirm|prompt)\(/, `${file}: no browser dialogs`);
      assert.doesNotMatch(source, /from "(?!react"|next"|next\/|\.)/, `${file}: no new packages`);
    }
    assert.match(readFileSync(root + "clearance/products/layout.tsx", "utf8"), /interactiveWidget: "resizes-content"/, "the bottom bar rises with the keyboard");
  });

  await check("文字：新词条泰英两份都有、不空、没有中文；固定提示和确认话照需求", () => {
    const keys = Object.keys(messages.th).filter(k => k.startsWith("clearance"));
    assert.deepEqual(keys.sort(), Object.keys(messages.en).filter(k => k.startsWith("clearance")).sort());
    assert.ok(keys.length >= 60);
    for (const key of keys) {
      const th = (messages.th as Record<string, string>)[key], en = (messages.en as Record<string, string>)[key];
      assert.ok(th.trim() && en.trim(), key);
      assert.doesNotMatch(th + en, /[一-鿿]/, key);
      assert.doesNotMatch(en, /[฀-๿]/, `${key}: English has no Thai`);
    }
    assert.match(messages.th.clearanceNotice, /ค่าขนส่งคิดแยก/); assert.match(messages.en.clearanceNotice, /Shipping is charged separately/);
    assert.match(messages.th.clearanceConfirmBody, /\{qty\} \{unit\}.*24 ชั่วโมง/); assert.match(messages.en.clearanceConfirmBody, /\{qty\} \{unit\} will be held for you for 24 hours/);
    assert.equal(messages.th.clearanceLoginPrompt, "เข้าสู่ระบบเพื่อดูรายละเอียดและสั่งซื้อ");
  });

  await check("轮播图：共享清单多一个 clearance，App 点了去 /m/clearance，后台下拉中文名“尾货清仓”", () => {
    assert.equal(APP_BANNER_LINK_TARGETS.at(-2), "clearance");
    assert.equal(bannerHref("clearance"), "/m/clearance");
    assert.equal(BANNER_LINK_PATHS.clearance, "/m/clearance");
    assert.equal(APP_BANNER_LINK_LABELS.clearance, "尾货清仓");
  });

  /* ─────────── Round 102: where the goods are, and "Report this item" ─────────── */
  await check("第 102 轮 府：详情多收 locationProvince（只认 77 个府的键）；泰语「จ.府名」（曼谷不加 จ.）、英文「Name, Thailand」；员工发的（null）照旧显示中国仓", async () => {
    signIn(); sent = [];
    const item = { id: "p9", images: [], name: "ทดสอบ", unitPriceSatang: 3500, unit: "piece", minOrderQty: 1, availableQty: 5, specText: null, warehouse: "th", categoryId: "c1", categoryName: "x" };
    reply = () => Response.json({ code: "OK", data: { item: { ...item, locationProvince: "chonburi" } } });
    assert.equal((await data.fetchClearanceDetail("p9")).locationProvince, "chonburi");
    for (const bad of ["atlantis", "", 5, null, undefined, "CHONBURI"]) {
      reply = () => Response.json({ code: "OK", data: { item: { ...item, locationProvince: bad } } });
      assert.equal((await data.fetchClearanceDetail("p9")).locationProvince, null, String(bad));
    }
    assert.equal(data.clearanceProvinceText("chonburi", "th"), "จ.ชลบุรี");
    assert.equal(data.clearanceProvinceText("chonburi", "en"), "Chonburi, Thailand");
    assert.equal(data.clearanceProvinceText("bangkok", "th"), "กรุงเทพมหานคร");
    assert.equal(data.clearanceProvinceText("bangkok", "en"), "Bangkok, Thailand");
    assert.equal(data.clearanceProvinceText("chiang_mai", "th"), "จ.เชียงใหม่");
    assert.equal(data.clearanceProvinceText(null, "th"), null);
    assert.equal(data.clearanceProvinceText("nowhere", "en"), null);
    assert.equal(messages.th.clearanceLocatedInLabel, "สินค้าอยู่ที่"); assert.equal(messages.en.clearanceLocatedInLabel, "Located in");
    const detail = read("clearance/products/[id]/page.tsx");
    assert.match(detail, /const province = clearanceProvinceText\(product\.locationProvince, language\);/);
    assert.match(detail, /\{province \? <div><dt>\{t\("clearanceLocatedInLabel"\)\}<\/dt><dd>\{province\}<\/dd><\/div>\n\s+: warehouseKey && <div><dt>\{t\("clearanceWarehouseLabel"\)\}<\/dt><dd>\{t\(warehouseKey\)\}<\/dd><\/div>\}/);
    clearAuthSession();
  });

  await check("第 102 轮 举报规则：五个原因（跟后台一样、泰英都有）；说明按字数（跟后台一样去掉首尾空白、\\r\\n 算一个）最多 500；后台拒绝的原因换成客户语言，原文都还在后台代码里", () => {
    const backend = readFileSync("apps/api/src/modules/clearance/common.ts", "utf8");
    assert.match(backend, /export const REPORT_REASONS = \["prohibited", "counterfeit", "misleading", "offensive", "other"\] as const;/);
    assert.deepEqual([...data.CLEARANCE_REPORT_REASONS], ["prohibited", "counterfeit", "misleading", "offensive", "other"]);
    assert.match(backend, /export const REPORT_NOTE_MAX = 500;/);
    assert.equal(data.CLEARANCE_REPORT_NOTE_MAX, 500);
    for (const r of data.CLEARANCE_REPORT_REASONS) for (const lang of ["th", "en"] as const) assert.ok((messages[lang] as Record<string, string>)[data.clearanceReportReasonKey(r)], `${lang} ${r}`);
    assert.equal(data.clearanceReportIssue(null, ""), "clearanceReportChooseReason");
    assert.equal(data.clearanceReportIssue("other", ""), null);
    assert.equal(data.clearanceReportIssue("other", "ก".repeat(500)), null);
    assert.equal(data.clearanceReportIssue("other", "ก".repeat(501)), "clearanceReportNoteTooLong");
    assert.equal(data.clearanceReportIssue("other", `  ${"a".repeat(500)}  \n`), null, "trimmed like the backend");
    assert.equal(data.clearanceReportNoteLength("😀".repeat(3)), 3, "counted in characters like the backend");
    assert.equal(data.clearanceReportNoteLength("a\r\nb"), 3);
    const fail = (message: string, status = 400) => data.clearanceReportFailure(new MobileApiError("response", status, message));
    assert.equal(fail("你已经举报过这件商品，我们正在处理"), "clearanceReportDuplicate");
    assert.equal(fail("说明最多 500 个字"), "clearanceReportNoteTooLong");
    assert.equal(fail("请选择举报原因"), "clearanceReportChooseReason");
    assert.equal(fail("举报得太快了，请稍后再试", 429), "clearanceErrorTooFast");
    assert.equal(fail("找不到这件商品", 404), "clearanceOffline");
    assert.equal(fail("别的原因"), "clearanceReportFailed");
    assert.equal(data.clearanceReportFailure(new MobileApiError("connection")), "clearanceErrorNetwork");
    assert.equal(data.clearanceReportFailure(new Error("x")), "clearanceReportFailed");
    const reports = readFileSync("apps/api/src/modules/clearance/reports.ts", "utf8");
    const produced = ["你已经举报过这件商品，我们正在处理", "说明最多 ${REPORT_NOTE_MAX} 个字", "请选择举报原因", "举报得太快了，请稍后再试"];
    for (const sentence of produced) assert.ok(reports.includes(sentence), `backend still says: ${sentence}`);
    for (const [pattern] of data.CLEARANCE_REPORT_SERVER_REASONS) assert.ok(produced.some(sentence => pattern.test(sentence.replace("${REPORT_NOTE_MAX}", "500"))), String(pattern));
    assert.equal(messages.th.clearanceReportDone, "ได้รับรายงานแล้ว ทีมงานจะตรวจสอบ");
    assert.equal(messages.en.clearanceReportDone, "Thanks, our team will review it");
    assert.equal(messages.th.clearanceReportLink, "รายงานสินค้านี้"); assert.equal(messages.en.clearanceReportLink, "Report this item");
  });

  await check("第 102 轮 举报请求：走统一入口（带令牌）POST /client/clearance-reports/create，只带商品、原因、说明（空说明不带，首尾空白去掉）", async () => {
    signIn(); sent = [];
    reply = () => Response.json({ code: "OK", data: { item: { id: "r1", status: "open", createdAt: "2026-12-18T00:00:00.000Z" } } });
    await data.reportClearanceProduct("p1", "counterfeit", "  ของปลอม  ");
    await data.reportClearanceProduct("p1", "other", "   ");
    assert.deepEqual(sent.map(x => new URL(x.url).pathname), ["/client/clearance-reports/create", "/client/clearance-reports/create"]);
    assert.ok(sent.every(x => x.init.method === "POST" && new Headers(x.init.headers).get("Authorization") === `Bearer ${token}`));
    assert.deepEqual(JSON.parse(String(sent[0].init.body)), { productId: "p1", reason: "counterfeit", note: "ของปลอม" });
    assert.deepEqual(JSON.parse(String(sent[1].init.body)), { productId: "p1", reason: "other" });
    reply = () => Response.json({ code: "BAD_REQUEST", message: "你已经举报过这件商品，我们正在处理" }, { status: 400 });
    await assert.rejects(data.reportClearanceProduct("p1", "other", ""), (error: unknown) => data.clearanceReportFailure(error) === "clearanceReportDuplicate");
    clearAuthSession();
  });

  for (const language of ["th", "en"] as const) {
    await check(`第 102 轮 举报弹层（${language}，真组件 + 假 React）：没选原因点提交只提示不发请求；说明超长提交按钮变灰并提示；提交成功显示「已收到」；重复举报显示对应提示`, async () => {
      signIn();
      const t = (key: string) => (messages[language] as Record<string, string>)[key];
      // 1) no reason → only the hint
      sent = [];
      let sheet = mountSheet(language);
      sheet.button(t("clearanceReportSubmit")).props.onClick();
      await sheet.flush();
      assert.equal(sent.length, 0);
      assert.ok(sheet.text().includes(t("clearanceReportChooseReason")));
      // five radio choices with the translated words, in a fieldset; a textarea with the counter
      const radios = sheet.all().filter(e => e.type === "input" && e.props.type === "radio");
      assert.equal(radios.length, 5);
      for (const r of data.CLEARANCE_REPORT_REASONS) assert.ok(sheet.text().includes(t(data.clearanceReportReasonKey(r))));
      assert.ok(sheet.text().includes("0/500"));
      // 2) too long → Send greyed out + hint
      radios[1].props.onChange();
      sheet.all().find(e => e.type === "textarea")!.props.onChange({ target: { value: "ก".repeat(501) } });
      await sheet.flush();
      assert.equal(sheet.button(t("clearanceReportSubmit")).props.disabled, true);
      assert.ok(sheet.text().includes(t("clearanceReportNoteTooLong")));
      assert.ok(sheet.text().includes("501/500"));
      // 3) shorter → sent, "Thanks" shown
      reply = () => Response.json({ code: "OK", data: { item: { id: "r1", status: "open", createdAt: "x" } } });
      sheet.all().find(e => e.type === "textarea")!.props.onChange({ target: { value: "ของปลอม" } });
      await sheet.flush();
      sheet.button(t("clearanceReportSubmit")).props.onClick();
      await sheet.flush();
      assert.equal(sent.length, 1);
      assert.deepEqual(JSON.parse(String(sent[0].init.body)), { productId: "p1", reason: "counterfeit", note: "ของปลอม" });
      assert.ok(sheet.text().includes(t("clearanceReportDone")));
      assert.equal(sheet.all().filter(e => e.type === "textarea").length, 0, "the form is gone");
      // 4) duplicate → its own hint, the form stays
      sent = [];
      reply = () => Response.json({ code: "BAD_REQUEST", message: "你已经举报过这件商品，我们正在处理" }, { status: 400 });
      sheet = mountSheet(language);
      sheet.all().filter(e => e.type === "input" && e.props.type === "radio")[0].props.onChange();
      await sheet.flush();
      sheet.button(t("clearanceReportSubmit")).props.onClick();
      await sheet.flush();
      assert.equal(sent.length, 1);
      assert.ok(sheet.text().includes(t("clearanceReportDuplicate")));
      assert.ok(!sheet.text().includes(t("clearanceReportDone")));
      clearAuthSession();
    });
  }

  await check("第 102 轮 页面写法：举报入口是详情页底部的小字按钮（不显眼），弹层是 <dialog> 底部弹层（安全区留白、不横向溢出、输入框 16px 防 iPhone 放大）；词条泰英齐全", () => {
    const detail = read("clearance/products/[id]/page.tsx");
    assert.match(detail, /<p className=\{s\.notice\}>\{t\("clearanceNotice"\)\}<\/p>\n\s+<ReportLink productId=\{product\.id\} \/>/);
    const sheet = read("clearance/report-sheet.tsx");
    assert.match(sheet, /<button type="button" className=\{s\.reportLink\} aria-haspopup="dialog"/);
    assert.match(sheet, /<ClearanceDialog labelId="clearance-report-title" describedBy="clearance-report-intro" className=\{s\.sheet\}/);
    assert.match(sheet, /if \(sending\.current \|\| issue \|\| !reason\) return;\n\s+sending\.current = true;/, "double taps send once");
    const css = read("clearance/clearance.module.css");
    const rule = css.match(/\.sheet \{[^}]*\}/)![0];
    assert.match(rule, /margin: auto auto 0/);
    assert.match(rule, /max-width: 480px/);
    assert.match(rule, /width: 100%/);
    assert.match(rule, /box-sizing: border-box/);
    assert.match(rule, /env\(safe-area-inset-bottom, 0px\)/);
    assert.match(rule, /env\(safe-area-inset-left\)/);
    assert.match(css, /\.reportNote textarea \{[^}]*font-size: 16px/);
    assert.match(css, /\.content \.reportLink \{[^}]*font-size: 12px/);
  });

  console.log(`\n✅ 全部通过（${passed} 项）`);
}

/** Round 102: the real ReportSheet with a tiny fake React (only useState / useRef; ClearanceDialog just shows its children). */
type El = { type: unknown; props: Record<string, any> };
function mountSheet(language: "th" | "en") {
  const code = ts.transpileModule(readFileSync(root + "clearance/report-sheet.tsx", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const slots: any[] = [];
  let idx = 0;
  let dirty = false;
  const react = {
    useState(init: unknown) {
      const i = idx++;
      if (!(i in slots)) slots[i] = init;
      return [slots[i], (v: unknown) => { const next = typeof v === "function" ? (v as (x: unknown) => unknown)(slots[i]) : v; if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true; } }];
    },
    useRef(init: unknown) { const i = idx++; if (!(i in slots)) slots[i] = { current: init }; return slots[i]; },
  };
  const jsx = (type: unknown, p: Record<string, any> | null) => ({ type, props: p ?? {} });
  const exportsObj: Record<string, any> = {};
  const t = (key: string) => (messages[language] as Record<string, string>)[key] ?? key;
  runInNewContext(code, {
    exports: exportsObj, Promise,
    require: (id: string) => {
      if (id === "react") return react;
      if (id === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (id === "./clearance.module.css") return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      if (id === "../language-provider") return { useLanguage: () => ({ language, t }) };
      if (id === "../clearance-data") return data;
      if (id === "./clearance-ui") return { ClearanceDialog: (p: { children: unknown }) => ({ type: "dialog", props: { children: p.children } }) };
      throw new Error(`没给这个模块：${id}`);
    },
  });
  let tree: unknown = null;
  const expand = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(expand);
    if (node && typeof node === "object" && "type" in (node as El)) {
      const el = node as El;
      if (typeof el.type === "function") return expand((el.type as (p: unknown) => unknown)(el.props));
      return { type: el.type, props: { ...el.props, children: expand(el.props.children) } };
    }
    return node;
  };
  const render = () => { for (let n = 0; n < 20; n++) { idx = 0; dirty = false; tree = expand(exportsObj.ReportSheet({ productId: "p1", close: () => undefined })); if (!dirty) return; } throw new Error("一直在重新渲染"); };
  render();
  const all = (node: unknown, out: El[] = []): El[] => {
    if (Array.isArray(node)) node.forEach(n => all(n, out));
    else if (node && typeof node === "object" && "type" in (node as El)) { out.push(node as El); all((node as El).props.children, out); }
    return out;
  };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(n => text(n)).join("")
    : node && typeof node === "object" && "type" in (node as El) ? text((node as El).props.children)
    : typeof node === "string" || typeof node === "number" ? String(node) : "";
  return {
    all: () => all(tree), text: () => text(tree),
    button: (label: string) => all(tree).find(e => e.type === "button" && text(e) === label) ?? assert.fail(`没有按钮：${label}`),
    async flush() { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); render(); },
  };
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? walk(path) : [path]; });
}

/** The real use-customer-access hook with a fake React and router (same approach as test-mobile-session.ts). */
async function accessScenario(path: string, signedIn: boolean) {
  const source = ts.transpileModule(readFileSync(root + "use-customer-access.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const redirects: string[] = [];
  win.location = new URL(`http://localhost${path}`);
  store.clear();
  if (signedIn) signIn();
  let calls = 0;
  let complete!: () => void;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (() => { calls++; return new Promise<Response>(resolve => { complete = () => resolve(Response.json({ code: "OK", data: { brand: null } })); }); }) as typeof fetch;
  const slots: any[] = [];
  let cursor = 0, dirty = false, effects: (() => void)[] = [];
  let result: { state: string; guest: boolean };
  const react = {
    useRef: (initial: unknown) => { const i = cursor++; return slots[i] ??= { current: initial }; },
    useState: (initial: unknown) => {
      const i = cursor++; slots[i] ??= { value: initial };
      return [slots[i].value, (next: any) => { const value = typeof next === "function" ? next(slots[i].value) : next; if (!Object.is(value, slots[i].value)) { slots[i].value = value; dirty = true; } }];
    },
    useEffect: (effect: () => (() => void) | undefined, deps: unknown[]) => {
      const i = cursor++; const previous = slots[i];
      if (!previous || deps.some((dep, n) => !Object.is(dep, previous.deps[n]))) effects.push(() => { previous?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; });
    },
  };
  const exports: any = {};
  const doc = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  runInNewContext(source, { exports, window: win, document: doc, AbortController, Promise, require: (name: string) => {
    if (name === "react") return react;
    if (name === "next/navigation") return { useRouter: () => ({ replace: (url: string) => { redirects.push(url); } }) };
    if (name === "./customer-session") return customerSession;
    if (name === "./mobile-api") return { MOBILE_SESSION_INVALID, MobileApiError, requestMobileApi };
    throw new Error(`Unexpected module: ${name}`);
  } });
  const render = () => { do { dirty = false; cursor = 0; effects = []; result = exports.useCustomerAccess(win.location.pathname); effects.forEach(e => e()); } while (dirty); };
  const settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(r => setImmediate(r)); if (dirty) render(); } };
  render();
  await settle();
  return {
    redirects, result: () => result, calls: () => calls, complete: () => complete(), settle,
    close: () => { slots.forEach(slot => slot?.cleanup?.()); globalThis.fetch = oldFetch; clearAuthSession(); },
  };
}

main().catch((error) => { console.error(error); process.exit(1); });
