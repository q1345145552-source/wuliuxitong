import assert from "node:assert/strict";
import { checkGuestCatalog } from "./mobile-guest-catalog-check";
import { readFileSync } from "node:fs";
import { isGuestBrowsePath, safeMobileNext } from "../apps/web/src/app/m/customer-session";
import { setAuthSession } from "../apps/web/src/auth/auth-session";
import { MobileApiError } from "../apps/web/src/app/m/mobile-api";
import { mobileServices } from "../apps/web/src/app/m/services";
import { bannerHref } from "../apps/web/src/app/m/home-banner-data";
import { APP_BANNER_LINK_LABELS } from "../apps/web/src/modules/app-banners/admin-banner-rules";
import messages from "../apps/web/src/app/m/messages.json";
import * as source from "../apps/web/src/app/m/sourcing-data";
import { estimateFreight } from "../packages/shared-types/sourcing-freight";

async function main() {
  const home = "/m/sourcing";
  assert.deepEqual(mobileServices[3], { path: "sourcing", key: "sourcing", icon: "factory", tone: "gold", open: true });
  assert.equal(bannerHref("sourcing"), home);
  assert.equal(APP_BANNER_LINK_LABELS.sourcing, "工厂货源");
  assert.ok(isGuestBrowsePath(home));
  for (const suffix of ["/", "/find", "/inquiries", "/quotes", "/products/p1"]) {
    assert.ok(!isGuestBrowsePath(home + suffix));
    assert.equal(safeMobileNext(home + suffix), home + suffix);
  }
  assert.equal(source.productPath("a/b"), home + "/products/a%2Fb");
  assert.deepEqual([1, 850, 900].map(source.yuan), ["¥0.01", "¥8.50", "¥9.00"]);
  const units = ["piece", "set", "box", "kg", "meter"];
  assert.deepEqual(units.map(u => messages.en[source.unitKey(u)]), ["piece", "set", "box", "kg", "m"]);
  assert.deepEqual(units.map(u => messages.th[source.unitKey(u)]), ["ชิ้น", "ชุด", "กล่อง", "กิโลกรัม", "เมตร"]);
  const newYear = "2025-12-31T17:00:00Z";
  assert.equal(source.factoryAge(2015, new Date(newYear)), 11);
  assert.equal(source.priceDate(newYear, "th"), "1 ม.ค. 2026");
  assert.equal(source.priceDate(newYear, "en"), "1 Jan 2026");
  assert.equal(source.qtyProblem("499", 500), "clearanceQtyBelowMin");
  assert.equal(source.qtyProblem("500", 500), null);
  assert.equal(source.qtyProblem("2147483648", 1), "sourceMax");
  assert.equal(source.limitText("😀".repeat(1001)), "😀".repeat(1000));
  const problem = (message: string, status = 400) => source.failure(new MobileApiError("response", status, message));
  assert.deepEqual(problem("起订量是 550"), { key: "clearanceQtyBelowMin", qty: 550 });
  assert.equal(problem("这个产品你已有进行中的询价").key, "sourceDuplicate");
  assert.equal(problem("", 404).key, "clearanceOffline");
  assert.equal(problem("", 429).key, "sourceTooFast");
  for (const lang of [messages.th, messages.en]) {
    for (const [key, value] of Object.entries(lang)) if (key.startsWith("sourc")) {
      assert.ok(value);
      assert.doesNotMatch(value, /฿|บาท|อัตราแลกเปลี่ยน|exchange rate|[一-鿿]/i);
    }
  }
  const store = new Map<string, string>();
  Object.assign(globalThis, { window: {
    location: new URL("http://localhost/m/sourcing"),
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
  } });
  const card = { id: "p1", name: "กระเป๋า", mainImageUrl: "/images/a.png", unit: "piece", unitPriceFen: 850, minOrderQty: 500 };
  const factory = { city: "อี้อู", foundedYear: 2015 };
  const requests: { path: string; body: unknown }[] = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url).replace("http://localhost", "");
    const token = new Headers(init?.headers).get("authorization");
    assert.equal(token, path.includes("/public") ? null : "Bearer test");
    requests.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
    const data = path.includes("categories") ? { items: [{ id: "c", categoryName: "ของเล่น" }] }
      : path.includes("detail") ? { item: { ...card, priceUpdatedAt: newYear, images: [card.mainImageUrl, "https://invalid.test/"],
        factory: { ...factory, phone: "private" } } }
      : { total: 1, items: [{ ...card, internal: "private" }] };
    return Response.json({ code: "OK", message: "success", data });
  };
  const signal = new AbortController().signal;
  const { name: productName, ...fields } = card;
  assert.deepEqual((await source.fetchPage(false, "c", 2, signal)).items, [{ ...fields, productName }]);
  assert.equal((await source.fetchCategories(false, signal))[0].categoryName, "ของเล่น");
  await checkGuestCatalog("sourcing", signal => source.fetchPage(false, "c", 1, signal),
    signal => source.fetchCategories(false, signal));
  setAuthSession({ userId: "customer", companyId: "company", role: "client", token: "test" });
  await source.fetchPage(true, "", 1, signal);
  const detail = await source.fetchProduct("p1", signal);
  assert.deepEqual(detail.factory, factory);
  assert.deepEqual(detail.images, [card.mainImageUrl]);
  await source.inquire("p1", 500, " note ");
  const image = { mime: "image/jpeg", base64: "abcd" };
  await source.findProducts(Array(3).fill({ ...image, fileName: "local.jpg" }), " test ", "");
  assert.deepEqual(requests.map(r => r.path), [
    "/client/sourcing-products/public?page=2&pageSize=20&categoryId=c", "/client/sourcing-categories/public",
    "/client/sourcing-products/list?page=1&pageSize=20", "/client/sourcing-products/detail?id=p1",
    "/client/sourcing-inquiries/create", "/client/sourcing-inquiries/find",
  ]);
  assert.deepEqual(requests[4].body, { productId: "p1", qty: 500, description: "note" });
  assert.deepEqual(requests[5].body, { description: "test", images: [image, image, image] });
  for (const file of ["page", "products/[id]/page", "find/page", "section"]) {
    const text = readFileSync(`apps/web/src/app/m/sourcing/${file}.tsx`, "utf8");
    assert.doesNotMatch(text, /\b(?:alert|prompt|confirm)\(|฿|บาท|exchange rate|formatBaht/i);
  }
  // Round 94: list cards and the product page both say the price is ex-factory, right before the amount.
  assert.equal(messages.th.sourceExFactory, "ราคาโรงงาน");
  assert.equal(messages.en.sourceExFactory, "Ex-factory");
  for (const file of ["page", "products/[id]/page"]) {
    const text = readFileSync(`apps/web/src/app/m/sourcing/${file}.tsx`, "utf8");
    assert.match(text, /<span className=\{s\.priceTag\}>\{t\("sourceExFactory"\)\}<\/span><span className=\{s\.priceAmount\}>\{yuan\(/);
  }
  assert.doesNotMatch(readFileSync("apps/web/src/app/m/clearance/page.tsx", "utf8"), /sourceExFactory|priceTag/);
  // Round 97: shipping estimate on the product page.
  const rate = (pricePerCbmFen: number, days: [number, number] | null = null) =>
    ({ pricePerCbmFen, minCbm: pricePerCbmFen > 60000 ? 0.3 : 0.5, daysMin: days?.[0] ?? null, daysMax: days?.[1] ?? null });
  const spec = { cartonLengthCm: 50, cartonWidthCm: 40, cartonHeightCm: 30, unitsPerCarton: 48, cargoType: "normal", warehouseId: "wh_yiwu_01" };
  const both = source.parseFreight({ ...spec, sea: rate(50000, [15, 20]), land: rate(80000) })!;
  assert.ok(both);
  // freight null (spec incomplete), older backend without the field, both modes unpriced, broken spec → no card
  for (const raw of [null, undefined, { ...spec, sea: null, land: null }, { ...spec, cartonWidthCm: 0, sea: rate(50000) },
    { ...spec, warehouseId: "wh_shenzhen_01", sea: rate(50000) }, { ...spec, unitsPerCarton: 1.5, sea: rate(50000) }]) {
    assert.equal(source.parseFreight(raw), null);
  }
  const seaOnly = source.parseFreight({ ...spec, sea: rate(50000), land: null })!;
  assert.equal(seaOnly.land, null);
  assert.equal(source.parseFreight({ ...spec, sea: rate(50000), land: { pricePerCbmFen: 0, minCbm: 0.3 } })!.land, null);
  // Hand check: 500 pcs / 48 per carton → 11 ctn × 0.06 m³ = 0.66 m³; sea ¥500/m³ → ¥330, land ¥800/m³ → ¥528;
  // goods 500 × ¥8.50 = ¥4,250; totals ¥4,580 (¥9.16 each) and ¥4,778 (¥9.556 → ¥9.56 each).
  const quote = source.freightQuote(both, "500", 850);
  assert.deepEqual(quote, { cartons: 11, cbm: 0.66, goodsFen: 425000, lines: [
    { mode: "sea", freightFen: 33000, totalFen: 458000, perUnitFen: 916, minCbm: null, days: "15–20" },
    { mode: "land", freightFen: 52800, totalFen: 477800, perUnitFen: 956, minCbm: null, days: null },
  ] });
  // Same numbers as the shared function (the page has no formula of its own).
  assert.equal(estimateFreight({ qty: 500, unitsPerCarton: 48, lengthCm: 50, widthCm: 40, heightCm: 30, pricePerCbmFen: 50000, minCbm: 0.5 })!.freightFen, 33000);
  const small = source.freightQuote(both, "10", 850);
  assert.ok(typeof small === "object");
  assert.deepEqual(small.lines.map(l => [l.mode, l.freightFen, l.minCbm]), [["sea", 25000, 0.5], ["land", 24000, 0.3]]);
  assert.deepEqual((source.freightQuote(seaOnly, "500", 850) as { lines: { mode: string }[] }).lines.map(l => l.mode), ["sea"]);
  const sameDay = source.freightQuote(source.parseFreight({ ...spec, sea: rate(50000, [7, 7]) })!, "1", 850);
  assert.ok(typeof sameDay === "object" && sameDay.lines[0].days === "7");
  for (const blank of ["", "0", "00"]) assert.equal(source.freightQuote(both, blank, 850), "empty");
  assert.equal(source.freightQuote(both, "9".repeat(20), 850), "tooLarge");
  assert.equal(source.freightQuote(both, String(source.MAX_QTY + 1), 850), "tooLarge");
  assert.ok(typeof source.freightQuote(both, String(source.MAX_QTY), 850) === "object");
  assert.equal(source.freightQuote(both, "2147483647", 100_000_000), "tooLarge");
  const big = source.freightQuote(both, "100000", 850);
  assert.ok(typeof big === "object" && big.cartons === 2084 && big.cbm === 125.04);
  assert.deepEqual([0.66, 0.085, 1, 1172.262, 125.04].map(source.formatCbm), ["0.66", "0.085", "1", "1,172.262", "125.04"]);
  const dataText = readFileSync("apps/web/src/app/m/sourcing-data.ts", "utf8");
  assert.match(dataText, /from "\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/packages\/shared-types\/sourcing-freight"/);
  assert.match(dataText, /estimateFreight\(/);
  assert.match(dataText, /landedTotal\(/);
  assert.match(dataText, /goodsAmountFen\(/);
  const pageText = readFileSync("apps/web/src/app/m/sourcing/products/[id]/page.tsx", "utf8");
  assert.match(pageText, /\{state\.freight && <FreightCard freight=\{state\.freight\} qty=\{qty\}/);
  assert.match(pageText, /freightQuote\(freight, qty, unitPriceFen\)/);
  assert.doesNotMatch(pageText, /1_?000_?000|Math\.ceil|\bunitsPerCarton\s*\*/);
  assert.ok(pageText.indexOf("<FreightCard") < pageText.indexOf('t("sourceNotice")'));
  assert.equal(messages.en.sourceNotice, "Ex-factory price in Chinese yuan (CNY), excluding shipping. The final price is shown on your quote.");
  for (const key of ["sourceFreightTitle", "sourceFreightEnterQty", "sourceFreightTooLarge", "sourceFreightVolume", "sourceFreightGoods",
    "sourceFreightLine", "sourceFreightDays", "sourceFreightMin", "sourceFreightNote"] as const) {
    assert.ok(messages.th[key] && messages.en[key], key);
  }
  assert.match(messages.th.sourceFreightNote, /รวมค่าเคลียร์ศุลกากรและภาษีนำเข้าแล้ว/);
  assert.match(messages.en.sourceFreightNote, /customs clearance and import tax/);
  console.log("Mobile sourcing routes, bilingual prices, dates, guest fields, inquiry and image requests, shipping estimate passed");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
