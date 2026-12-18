/**
 * 第 101 轮（2026-12-18）网站客户后台「我的尾货」（/client/my-clearance）。不连库、不起服务。
 * 页面真点一遍的验收（截图、手机 390px、泰中两种界面）见第 101 轮回复；这里钉住规则和源码约定：
 *
 *   C1 词条：my 开头的新词条两份都有、不空；泰语是泰文且没混中文、中文没混泰文（฿ 除外）；任务书指定的几句原文一字不差；默认中文、跟后台分开记
 *   C2 后端提示：卖家这一侧会碰到的每一句中文提示（seller.ts SELLER_MSG、settlements.ts SETTLEMENT_MSG、common.ts MSG、带数字的模板）都对得上泰语；中文照给原话
 *   C3 规则：存草稿的格式检查（每个栏目的反面）、提交审核缺项一次全列出来、改库存不能低于冻结、有冻结时下架灰掉、能重新提交的状态、
 *      改动那一行（审核中 / 被退回 / 下架时自动作废的那条重新上架后不再显示）、只发变了的栏目、上限和状态跟后端一致
 *   C4 菜单和外壳：客户菜单「尾货 → 我的尾货」指 /client/my-clearance；员工、管理员、代理菜单里没有；/client 外壳只放 client；顶栏标题登记、跟着这一页的语言
 *   C5 源码：页面里没有浏览器自带的弹窗；接口网址都在后端 seller-routes.ts / routes.ts、都是 /client/clearance-…、不在页面网址下；
 *      页面再核一次 role=client；绝不出现对外价、买家、账单号的字段；提示语都画出来了；App（/m）里没有上传入口；府用共用的 77 个府
 *   C6 CI 登记了这个测试（build 任务）
 *   C7 新文件里没有看不见的字符
 *
 * 用法：npm run test:client-clearance-pages
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as msgs from "../apps/web/src/modules/clearance-admin/messages";
import * as errs from "../apps/web/src/modules/clearance-admin/server-errors";
import { provinceLabel } from "../apps/web/src/modules/clearance-admin/rules";
import * as rules from "../apps/web/src/modules/client-clearance/rules";
import * as backend from "../apps/api/src/modules/clearance/common";
import { THAI_PROVINCES } from "../packages/shared-types/thai-provinces";
import { phoneTabs, roleFunctionGroups } from "../apps/web/src/modules/layout/menu-config";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
const WEB = "apps/web/src/modules/client-clearance";
const API = "apps/api/src/modules/clearance";
const SERVICE = "apps/web/src/services/client-clearance-api.ts";
const PAGE = "apps/web/src/app/client/my-clearance/page.tsx";
const THAI = /[฀-๿]/;
const CJK = /[一-鿿]/;

let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
}

/** 从源码里抠出一个 `export const X = { k: "…", … }` 里的全部字符串值（不 import 后端 seller.ts：它会连 prisma） */
function constStrings(rel: string, name: string): string[] {
  const src = read(rel);
  const start = src.indexOf(`export const ${name} = {`);
  assert.ok(start >= 0, `${rel} 里找不到 ${name}`);
  const body = src.slice(start, src.indexOf("\n}", start));
  return [...body.matchAll(/:\s*("[^"]*"|`[^`]*`)/g)].map((m) => m[1].slice(1, -1));
}

const fill = (over: Partial<rules.SellerForm> = {}): rules.SellerForm => ({
  name: "เสื้อยืด", categoryId: "cat1", unit: "piece", minOrderQty: "10", stock: "100", sellerPrice: "120", specText: "",
  locationProvince: "bangkok", pickupAddress: "123 ถนนสุขุมวิท", pickupContactName: "Somchai", pickupContactPhone: "081-234-5678", ...over,
});

async function main() {
  console.log("第 101 轮：网站客户后台「我的尾货」");

  await check("C1 词条：my 开头的两份都有、泰语是泰文、中文没泰文；任务书原文；默认中文、单独记", () => {
    const th = msgs.TH as Record<string, string>;
    const zh = msgs.ZH as Record<string, string>;
    const keys = Object.keys(th).filter((k) => k.startsWith("my"));
    assert.ok(keys.length >= 80, `my 开头的词条只有 ${keys.length} 条`);
    const neutral = new Set(["myMissingItem"]);
    for (const k of keys) {
      assert.ok(zh[k]?.trim(), `中文 ${k} 是空的`);
      assert.ok(th[k].trim(), `泰语 ${k} 是空的`);
      assert.ok(!CJK.test(th[k]), `泰语 ${k} 里混了中文：${th[k]}`);
      assert.ok(!THAI.test(zh[k].replace(/฿/g, "")), `中文 ${k} 里混了泰文：${zh[k]}`);
      if (!neutral.has(k)) assert.ok(THAI.test(th[k]), `泰语 ${k} 里没有泰文：${th[k]}`);
    }
    assert.equal(msgs.ZH.myThaiNotice, "商品品名和说明请用泰语填写，买家都是泰国客户");
    assert.equal(msgs.ZH.myPickupHint, "取货地址和联系人只给 Double H 员工看，买家看不到");
    assert.equal(msgs.ZH.mySellerPriceHint, "卖家价是你想拿到手的价格，Double H 会在此基础上定对外售价");
    assert.ok(msgs.ZH.myListedNotice.startsWith("修改后需要重新审核，审核期间买家看到的还是原来的内容"));
    assert.equal(msgs.ZH.myStlNotice, "买家付款给 Double H 后，由 Double H 按卖家价线下转给你");
    assert.equal(msgs.ZH.myRevPending, "改动审核中");
    assert.equal(msgs.clearanceText("zh", "myRevRejected", { reason: "图片不清楚" }), "改动被退回：图片不清楚");
    assert.equal(msgs.clearanceText("zh", "myStockBelowFrozen", { n: 3 }), "有 3 件正在被客户询价，库存不能低于 3");
    for (const s of rules.SELLER_TABS) assert.ok(`myStatus_${s}` in msgs.ZH, `少了状态 ${s} 的词条`);
    for (const s of rules.SETTLEMENT_TABS) assert.ok(`myStlTab_${s}` in msgs.ZH, `少了结算 ${s} 的词条`);
    assert.deepEqual([msgs.ZH.myStatus_all, msgs.ZH.myStatus_draft, msgs.ZH.myStatus_pending, msgs.ZH.myStatus_listed, msgs.ZH.myStatus_rejected, msgs.ZH.myStatus_offline, msgs.ZH.myStatus_sold_out],
      ["全部", "草稿", "待审核", "已上架", "被退回", "已下架", "已售完"]);
    assert.deepEqual([msgs.ZH.myStlTab_pending, msgs.ZH.myStlTab_transferred, msgs.ZH.myStlTab_voided], ["待结算", "已结算", "作废"]);
    assert.equal(rules.MY_CLEARANCE_DEFAULT_LANG, "zh");
    assert.notEqual(rules.MY_CLEARANCE_LANG_KEY, msgs.LANG_STORAGE_KEY, "要跟后台（默认泰语）分开记");
    for (const f of Object.values(rules.MISSING_LABEL)) assert.ok(f in msgs.ZH, `缺项名 ${f} 没有词条`);
  });

  await check("C2 后端提示：卖家会碰到的每一句都对得上泰语；中文照给原话", () => {
    const lines = [
      ...constStrings(`${API}/seller.ts`, "SELLER_MSG"),
      ...constStrings(`${API}/settlements.ts`, "SETTLEMENT_MSG"),
      ...Object.values(backend.MSG),
      backend.frozenMessage(5),
    ].map((s) => s.replace(/\$\{[^}]+\}/g, "9"));
    for (const f of ["seller.ts", "seller-routes.ts", "settlements.ts"]) {
      for (const m of code(`${API}/${f}`).matchAll(/(?:error: |BusinessError\(|fail\(res, \d+, "[A-Z_]+", |bad\(res, )("[^"]*"|`[^`]*`)/g)) lines.push(m[1].slice(1, -1).replace(/\$\{[^}]+\}/g, "9"));
    }
    assert.ok(lines.length >= 40, `只找到 ${lines.length} 句`);
    for (const line of new Set(lines)) {
      if (!CJK.test(line)) continue;
      assert.ok(errs.isKnownServerError(line), `后台这句没有泰语：${line}`);
      const th = errs.translateServerError(line, "th");
      assert.ok(THAI.test(th) && !CJK.test(th), `「${line}」没对成泰语：${th}`);
      assert.equal(errs.translateServerError(line, "zh"), line, "中文要照给原话");
    }
    assert.equal(errs.translateServerError("联系电话最多 30 个字符", "th"), "เบอร์โทรยาวได้ไม่เกิน 30 ตัวอักษร");
  });

  await check("C3a 存草稿的格式检查：每个栏目的反面", () => {
    const ok = rules.checkSellerForm(fill());
    assert.ok(ok.ok);
    if (ok.ok) {
      assert.deepEqual(ok.payload, {
        name: "เสื้อยืด", categoryId: "cat1", unit: "piece", minOrderQty: 10, stock: 100, specText: null, sellerPriceSatang: 12000,
        locationProvince: "bangkok", pickupAddress: "123 ถนนสุขุมวิท", pickupContactName: "Somchai", pickupContactPhone: "081-234-5678",
      });
    }
    // 草稿可以先不填卖家价、府、取货信息
    const draft = rules.checkSellerForm(fill({ sellerPrice: "", locationProvince: "", pickupAddress: "", pickupContactName: "", pickupContactPhone: "" }));
    assert.ok(draft.ok && draft.payload.sellerPriceSatang === null && draft.payload.locationProvince === null && draft.payload.pickupAddress === null);
    const bad: Array<[Partial<rules.SellerForm>, string, string]> = [
      [{ name: " " }, "vName", "name"],
      [{ name: "ก".repeat(121) }, "vNameLong", "name"],
      [{ name: "a\nb" }, "vNameLine", "name"],
      [{ categoryId: "" }, "vCategory", "categoryId"],
      [{ unit: "set" }, "vUnit", "unit"],
      [{ minOrderQty: "0" }, "vMinQty", "minOrderQty"],
      [{ minOrderQty: "1.5" }, "vMinQty", "minOrderQty"],
      [{ minOrderQty: "100000001" }, "vQtyMax", "minOrderQty"],
      [{ stock: "-1" }, "vStock", "stock"],
      [{ stock: "" }, "vStock", "stock"],
      [{ sellerPrice: "0" }, "mySellerPriceInvalid", "sellerPrice"],
      [{ sellerPrice: "1.234" }, "mySellerPriceInvalid", "sellerPrice"],
      [{ sellerPrice: "abc" }, "mySellerPriceInvalid", "sellerPrice"],
      [{ sellerPrice: "10000000.01" }, "mySellerPriceMax", "sellerPrice"],
      [{ specText: "ก".repeat(1001) }, "vSpecLong", "specText"],
      [{ locationProvince: "yiwu" }, "myProvinceInvalid", "locationProvince"],
      [{ pickupAddress: "ก".repeat(301) }, "myAddressLong", "pickupAddress"],
      [{ pickupAddress: "a\tb" }, "myAddressChars", "pickupAddress"],
      [{ pickupContactName: "ก".repeat(61) }, "myContactLong", "pickupContactName"],
      [{ pickupContactName: "a\nb" }, "myContactLine", "pickupContactName"],
      [{ pickupContactPhone: "abc" }, "myPhoneInvalid", "pickupContactPhone"],
      [{ pickupContactPhone: "+-()" }, "myPhoneInvalid", "pickupContactPhone"],
      [{ pickupContactPhone: "1".repeat(31) }, "myPhoneLong", "pickupContactPhone"],
    ];
    for (const [over, error, field] of bad) {
      const r = rules.checkSellerForm(fill(over));
      assert.ok(!r.ok, `应该拦：${JSON.stringify(over)}`);
      if (!r.ok) { assert.equal(r.error, error, JSON.stringify(over)); assert.equal(r.field, field); }
    }
    // 地址可以换行；10,000,000.00 正好到上限
    assert.ok(rules.checkSellerForm(fill({ pickupAddress: "บรรทัด 1\r\nบรรทัด 2", sellerPrice: "10,000,000" })).ok);
  });

  await check("C3b 提交审核缺项一次全列出来", () => {
    assert.deepEqual(rules.missingForSubmit(fill(), 1), []);
    assert.deepEqual(rules.missingForSubmit(rules.EMPTY_SELLER_FORM, 0),
      ["images", "name", "categoryId", "minOrderQty", "stock", "sellerPrice", "locationProvince", "pickupAddress", "pickupContactName", "pickupContactPhone"]);
    assert.deepEqual(rules.missingForSubmit(fill({ stock: "0", pickupContactPhone: " " }), 2), ["stock", "pickupContactPhone"]);
    // 存过的商品看后端的库存（表单里那格是灰的）
    assert.deepEqual(rules.missingForSubmit(fill({ stock: "100" }), 1, 0), ["stock"]);
    assert.deepEqual(rules.missingForSubmit(fill({ stock: "0" }), 1, 5), []);
  });

  await check("C3c 改库存 / 下架 / 重新提交 / 能不能编辑", () => {
    assert.deepEqual(rules.checkNewStock("5", 3), { ok: true, stock: 5 });
    assert.deepEqual(rules.checkNewStock("3", 3), { ok: true, stock: 3 });
    assert.deepEqual(rules.checkNewStock("2", 3), { ok: false, error: "myStockBelowFrozen", vars: { n: 3 } });
    assert.deepEqual(rules.checkNewStock("0", 0), { ok: true, stock: 0 });
    assert.equal((rules.checkNewStock("-1", 0) as { error: string }).error, "vStock");
    assert.equal((rules.checkNewStock("1.5", 0) as { error: string }).error, "vStock");
    assert.equal((rules.checkNewStock("100000001", 0) as { error: string }).error, "vQtyMax");
    assert.deepEqual(rules.offlineState({ status: "listed", frozenQty: 0 }), { show: true, blocked: null });
    assert.deepEqual(rules.offlineState({ status: "listed", frozenQty: 4 }), { show: true, blocked: { key: "myOfflineFrozen", n: 4 } });
    assert.deepEqual(rules.offlineState({ status: "pending", frozenQty: 0 }), { show: true, blocked: null });
    for (const s of ["draft", "rejected", "offline", "sold_out"]) assert.deepEqual(rules.offlineState({ status: s, frozenQty: 0 }), { show: false });
    assert.deepEqual(rules.SELLER_STATUSES.filter(rules.canResubmit), ["rejected", "offline", "sold_out"]);
    assert.deepEqual(rules.SELLER_STATUSES.filter((s) => !rules.canEditContent(s)), ["pending"]);
  });

  await check("C3d 改动那一行：只在上架中显示；下架时自动作废的那条重新上架后不显示", () => {
    const rev = (status: string, reviewedAt: string | null, rejectComment: string | null = null) => ({ status, reviewedAt, rejectComment });
    assert.deepEqual(rules.revisionBadge({ status: "listed", listedAt: "2026-12-18T01:00:00Z", revision: rev("pending", null) }), { kind: "pending" });
    assert.deepEqual(rules.revisionBadge({ status: "listed", listedAt: "2026-12-18T01:00:00Z", revision: rev("rejected", "2026-12-18T02:00:00Z", "图太糊") }), { kind: "rejected", reason: "图太糊" });
    assert.equal(rules.revisionBadge({ status: "listed", listedAt: "2026-12-18T03:00:00Z", revision: rev("rejected", "2026-12-18T02:00:00Z", "商品已下架") }), null);
    assert.equal(rules.revisionBadge({ status: "listed", listedAt: "2026-12-18T01:00:00Z", revision: rev("approved", "2026-12-18T02:00:00Z") }), null);
    assert.equal(rules.revisionBadge({ status: "offline", listedAt: null, revision: rev("pending", null) }), null);
    assert.equal(rules.revisionBadge({ status: "listed", listedAt: "2026-12-18T01:00:00Z", revision: null }), null);
  });

  await check("C3e 表单 ↔ 商品、只发变了的栏目、跟后端一致的上限和状态", () => {
    const content = {
      name: "ก", categoryId: "c", unit: "box", minOrderQty: 2, specText: null, sellerPriceSatang: 12345, locationProvince: "chonburi",
      pickupAddress: "a", pickupContactName: "b", pickupContactPhone: "1",
    };
    const f = rules.sellerToForm(content, 7);
    assert.equal(f.sellerPrice, "123.45");
    assert.equal(f.stock, "7");
    assert.equal(rules.sellerToForm({ ...content, sellerPriceSatang: null }, 0).sellerPrice, "");
    const a = rules.checkSellerForm(f);
    const b = rules.checkSellerForm({ ...f, name: "ข", sellerPrice: "130", stock: "99" });
    assert.ok(a.ok && b.ok);
    if (a.ok && b.ok) assert.deepEqual(rules.changedFields(a.payload, b.payload), { name: "ข", sellerPriceSatang: 13000 });
    assert.ok(rules.sameSellerForm(f, { ...f, sellerPrice: "123.450".slice(0, 6) }));
    assert.ok(!rules.sameSellerForm(f, { ...f, pickupAddress: "x" }));
    assert.equal(rules.PICKUP_ADDRESS_MAX, backend.PICKUP_ADDRESS_MAX);
    assert.equal(rules.PICKUP_NAME_MAX, backend.PICKUP_NAME_MAX);
    assert.equal(rules.PICKUP_PHONE_MAX, backend.PICKUP_PHONE_MAX);
    const sellerSrc = read(`${API}/seller.ts`);
    const m = /SELLER_STATUSES = \[([^\]]+)\]/.exec(sellerSrc);
    assert.ok(m);
    assert.deepEqual(m![1].split(",").map((s) => s.trim().replace(/"/g, "")).filter(Boolean), [...rules.SELLER_STATUSES], "状态要跟后端 seller.ts 一样");
    assert.equal(THAI_PROVINCES.length, 77);
    assert.equal(provinceLabel("zh", "chonburi"), "ชลบุรี（Chonburi）");
    assert.equal(provinceLabel("th", "chonburi"), "ชลบุรี");
  });

  await check("C4 菜单和外壳：只有客户有「我的尾货」，指 /client/my-clearance；顶栏标题跟语言", () => {
    const client = roleFunctionGroups.client;
    const group = client.find((g) => g.items.some((i) => i.id === "client-func-my-clearance"));
    assert.ok(group, "客户菜单里没有我的尾货");
    assert.equal(group!.groupLabel, "尾货");
    assert.deepEqual(group!.items, [{ id: "client-func-my-clearance", label: "我的尾货", href: rules.MY_CLEARANCE_PATH }]);
    assert.equal(rules.MY_CLEARANCE_PATH, "/client/my-clearance");
    for (const role of ["admin", "staff", "agent"] as const) {
      for (const g of roleFunctionGroups[role]) for (const i of g.items) assert.ok(!i.href.includes("my-clearance") && !i.id.includes("my-clearance"), `${role} 菜单里不该有：${i.id}`);
    }
    assert.ok(!JSON.stringify(phoneTabs).includes("my-clearance"), "手机底部入口不动");
    const frame = code("apps/web/src/modules/layout/WorkbenchFrame.tsx");
    assert.match(frame, /client: \["client"\]/, "/client 外壳只放 client");
    assert.match(frame, /"\/client\/my-clearance": "我的尾货"/);
    assert.match(frame, /"\/client\/my-clearance": "myTitle"/);
    assert.match(frame, /useMyClearanceLang\(\)/);
    // 页面网址跟接口不重名：接口一律 /client/clearance-…，页面不在那下面，也不是接口的前缀
    assert.ok(!rules.MY_CLEARANCE_PATH.startsWith("/client/clearance"));
  });

  await check("C5 源码约定", () => {
    const files = fs.readdirSync(path.join(ROOT, WEB)).map((f) => `${WEB}/${f}`);
    const all = [...files, SERVICE, PAGE];
    for (const f of all) {
      const src = code(f);
      assert.ok(!/\b(window\.)?(alert|confirm|prompt)\(/.test(src.replace(/setConfirm\(|ConfirmDialog|onConfirm/g, "")), `${f} 用了浏览器自带弹窗`);
      // 对外价、买家、账单号：卖家这边一个字段都不留
      for (const bad of ["unitPriceSatang", "listPriceSatang", "listPrice", "billNo", "billId", "buyer", "clientId", "createdByName", "\"/staff/", "\"/admin/", "`/staff/", "`/admin/"]) {
        assert.ok(!src.includes(bad), `${f} 里出现了 ${bad}`);
      }
    }
    // 接口：都在后端登记过、都是 /client/clearance-…
    const service = code(SERVICE);
    const urls = [...service.matchAll(/"(\/client\/[^"?`]+)/g), ...service.matchAll(/`(\/client\/[^`?$]+)/g)].map((m) => m[1]);
    assert.ok(urls.length >= 11, `接口只找到 ${urls.length} 个`);
    const backendRoutes = read(`${API}/seller-routes.ts`) + read(`${API}/routes.ts`);
    for (const u of new Set(urls)) {
      assert.ok(u.startsWith("/client/clearance-"), `接口网址不对：${u}`);
      assert.ok(backendRoutes.includes(`"${u}"`), `后端没有这个接口：${u}`);
      assert.ok(!u.startsWith(rules.MY_CLEARANCE_PATH));
    }
    const page = code(PAGE);
    assert.match(page, /MyClearanceView/);
    const view = code(`${WEB}/MyClearanceView.tsx`);
    assert.match(view, /role !== "client"/, "页面要再核一次是客户");
    assert.match(view, /t\("myThaiNotice"\)/);
    assert.match(view, /t\("myRevPending"\)|RevisionLine/);
    assert.match(view, /data-row-reject/);
    for (const k of ["colImage", "colName", "myColSellerPrice", "colStock", "myColFrozen", "myColAvailable", "myColSold", "colStatus"]) assert.match(view, new RegExp(`t\\("${k}"\\)`), `列表少了 ${k}`);
    const editor = code(`${WEB}/SellerEditor.tsx`);
    for (const k of ["myPickupHint", "mySellerPriceHint", "myListedNotice", "myPendingLock", "myFProvince", "myFPickupAddress", "myFContactName", "myFContactPhone", "myFSpec", "myFName", "myFSellerPrice", "saveDraft", "submitReview", "mySubmitChanges", "myMissingHead"]) {
      assert.match(editor, new RegExp(`"${k}"`), `编辑页少了 ${k}`);
    }
    assert.match(editor, /THAI_PROVINCES\.map/, "府要用共用的 77 个府");
    assert.match(editor, /prepareClearanceImage/, "图片要照后台那样先压");
    const stl = code(`${WEB}/SettlementsPanel.tsx`);
    for (const k of ["myStlPendingTotal", "myStlDoneTotal", "myStlNotice", "myStlColTime", "myStlColAmount"]) assert.match(stl, new RegExp(`"${k}"`), `结算页少了 ${k}`);
    const parts = code(`${WEB}/parts.tsx`);
    assert.match(parts, /myStockBelowFrozen|checkNewStock/);
    // App（/m）里没有上传入口
    const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(`${dir}/${d.name}`) : [`${dir}/${d.name}`]));
    for (const f of walk("apps/web/src/app/m")) {
      const src = read(f);
      assert.ok(!src.includes("clearance-my-products") && !src.includes("my-clearance") && !src.includes("client-clearance"), `App 页面不该有上传入口：${f}`);
    }
  });

  await check("C6 CI 登记了这个测试（build 任务）", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.scripts["test:client-clearance-pages"], "tsx scripts/test-client-clearance-pages.ts");
    const ci = read(".github/workflows/ci.yml");
    const buildJob = ci.slice(ci.indexOf("\n  build:"), ci.indexOf("\n  test-db:") > 0 ? ci.indexOf("\n  test-db:") : undefined);
    assert.match(buildJob, /run: npm run test:client-clearance-pages/);
  });

  await check("C7 新文件里没有看不见的字符", () => {
    const files = [...fs.readdirSync(path.join(ROOT, WEB)).map((f) => `${WEB}/${f}`), SERVICE, PAGE, "scripts/test-client-clearance-pages.ts", "apps/web/src/modules/clearance-admin/messages.ts"];
    for (const f of files) {
      const src = read(f);
      assert.ok(!/[\u200B-\u200D\u2060\uFEFF\u00AD]/.test(src), `${f} 里有零宽字符`);
      assert.ok(![...src].some((ch) => { const c = ch.codePointAt(0)!; return [0x0E3B, 0x0E3C, 0x0E3D, 0x0E3E, 0x0E5C, 0x0E5D].includes(c); }), `${f} 里有没分配的泰文码位`);
    }
  });

  console.log(`\n${passed} 通过，${failed} 失败`);
  if (failed > 0) process.exit(1);
}

void main();
