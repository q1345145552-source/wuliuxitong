import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isGuestBrowsePath, safeMobileNext } from "../apps/web/src/app/m/customer-session";
import { setAuthSession } from "../apps/web/src/auth/auth-session";
import { MobileApiError } from "../apps/web/src/app/m/mobile-api";
import { mobileServices } from "../apps/web/src/app/m/services";
import { bannerHref } from "../apps/web/src/app/m/home-banner-data";
import { APP_BANNER_LINK_LABELS } from "../apps/web/src/modules/app-banners/admin-banner-rules";
import messages from "../apps/web/src/app/m/messages.json";
import * as source from "../apps/web/src/app/m/sourcing-data";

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
  console.log("Mobile sourcing routes, bilingual prices, dates, guest fields, inquiry and image requests passed");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
