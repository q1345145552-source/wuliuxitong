import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import messages from "../apps/web/src/app/m/messages.json";
import { legalInfo } from "../apps/web/src/app/m/legal-info";

const root = "apps/web/src/app/m/";
assert.ok(existsSync(root + "privacy/page.tsx"));
const keys = (entries: Record<string, string>) => Object.keys(entries).filter(key => key.startsWith("privacy")).sort();
assert.deepEqual(keys(messages.th), keys(messages.en), "Both languages must have every corresponding heading and paragraph");
for (const language of [messages.th, messages.en]) {
  const paragraphs = keys(language).filter(key => key !== "privacyTitle" && key !== "privacyEffective" && !key.endsWith("Title"));
  assert.equal(paragraphs.length, 14);
  assert.match((language as Record<string, string>).privacyPush, /Apple.*Google/s);
  for (const key of keys(language)) assert.ok((language as Record<string, string>)[key].trim(), key);
}
assert.equal(messages.en.privacySourcingTitle, "7. Factory Direct");
assert.equal(messages.th.privacySourcingTitle, "7. สินค้าตรงจากโรงงานจีน");
// Round 102: customer-uploaded clearance listings (uploaded on the website, reviewed by staff before listing, seller name / phone /
// pickup address only for Double H staff and never for buyers, other users can report, Double H reviews and may take it down,
// sellers can take their own listings offline at any time), and the push paragraph names the seller notifications.
assert.equal(messages.en.privacyListingsTitle, "6. Products you list for sale");
assert.equal(messages.th.privacyListingsTitle, "6. สินค้าที่ท่านลงขาย");
assert.match(messages.en.privacyListings, /upload clearance product information and photos on the Double H website.*reviewed by Double H staff before it appears.*name, phone number and pickup address are used only by Double H staff to arrange pickup and are never shown to buyers.*report inappropriate listings.*reviews each report and may take the listing down.*Sellers can take their own listings offline at any time/s);
assert.match(messages.th.privacyListings, /อัปโหลดข้อมูลและรูปภาพสินค้าโละสต็อกได้ที่เว็บไซต์.*ตรวจสอบโดยพนักงานของ Double H ก่อนแสดงในแอป.*ชื่อ หมายเลขโทรศัพท์ และที่อยู่รับสินค้าของผู้ขาย.*ติดต่อรับสินค้าเท่านั้น.*ไม่แสดงต่อผู้ซื้อ.*รายงานสินค้าที่ไม่เหมาะสม.*อาจนำสินค้าออกจากการขาย.*ปิดการขายสินค้าของตนเองได้ทุกเมื่อ/s);
assert.match(messages.en.privacyPush, /review results and orders for clearance items you list/);
assert.match(messages.th.privacyPush, /ผลการตรวจสอบและคำสั่งซื้อของสินค้าโละสต็อกที่ท่านลงขาย/);
assert.match(messages.en.privacySourcing, /inquiries you submit.*photos and descriptions.*Find it for me.*text and images.*quotes and order progress.*purchase goods on your behalf.*while your account is active.*required by law/);
assert.match(messages.th.privacySourcing, /คำขอราคา.*รูปภาพและคำอธิบาย.*ช่วยหาสินค้า.*ข้อความและรูปภาพ.*ใบเสนอราคา.*ความคืบหน้า.*จัดซื้อสินค้าแทนท่าน.*บัญชีของท่านยังใช้งานอยู่.*กฎหมายกำหนด/);
// Round 77: the clearance paragraph (inquiries, chat text and images, purchase bills, viewed products; purpose; retention)
// and the push paragraph's new sentence (new arrival notifications are off by default and can be turned on in Account).
assert.equal(messages.en.privacyClearanceTitle, "5. Clearance sales");
assert.equal(messages.th.privacyClearanceTitle, "5. สินค้าโละสต็อก");
assert.match(messages.en.privacyClearance, /inquiries you submit.*text and images in inquiry chats.*purchase bills.*only to handle your inquiries and bills.*while your account is active.*required by law/s);
assert.match(messages.th.privacyClearance, /คำขอซื้อ.*ข้อความและรูปภาพในแชทคำขอซื้อ.*บิล.*เพื่อดำเนินการตามคำขอซื้อและบิล.*ตลอดระยะเวลาที่บัญชีของท่านยังใช้งานอยู่.*กฎหมายกำหนด/s);
// 代码没有记录浏览了哪些商品，政策里不能写「浏览」这一项（总控第 77 轮决定）。
for (const language of [messages.en, messages.th]) {
  const all = Object.entries(language).filter(([k]) => k.startsWith("privacy")).map(([, v]) => v).join("\n");
  assert.doesNotMatch(all, /\bviewed\b|\bbrows(?:e|ed|ing)\b|เปิดดู|เรียกดู/i, "privacy policy must not claim we record viewed products");
}
assert.match(messages.en.privacyPush, /New arrival notifications are off by default; you can turn them on on the Account page of the App\./);
assert.match(messages.th.privacyPush, /การแจ้งเตือนสินค้าใหม่ปิดไว้เป็นค่าเริ่มต้น ท่านสามารถเปิดได้ในหน้าบัญชีของแอป/);
const titleOrder = (language: Record<string, string>) => ["Who", "Collect", "No", "Use", "Clearance", "Listings", "Sourcing", "Push", "Share", "Keep", "Rights", "Children", "Changes", "Contact"].map(s => language[`privacy${s}Title`].split(".")[0]);
for (const language of [messages.th, messages.en]) assert.deepEqual(titleOrder(language), ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14"]);
assert.deepEqual(legalInfo, {
  companyEn: "Double H Cargo (Thailand) Co., Ltd.",
  companyTh: "บริษัท ดับเบิ้ล เอช คาร์โก (ประเทศไทย) จำกัด",
  addressTh: "44/34 ม. 5 ต.หนองป่าครั่ง อ.เมืองเชียงใหม่ จ.เชียงใหม่",
  addressEn: "44/34 Moo 5, Nong Pa Khrang, Mueang Chiang Mai, Chiang Mai",
  email: "admin@doublehcargo.com",
  website: "https://doublehcargo.com",
  effectiveDate: "2026-12-18",
});
for (const [key, value] of Object.entries(legalInfo)) {
  assert.ok(value.trim(), key);
  assert.doesNotMatch(value, /待填|【/, key);
}

// Render the actual page with each language context, including its real JSX links.
const webRequire = createRequire(resolve("apps/web/package.json"));
const { renderToStaticMarkup } = webRequire("react-dom/server");
const pageCode = ts.transpileModule(readFileSync(root + "privacy/page.tsx", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
for (const language of ["th", "en"] as const) {
  const pageExports: Record<string, () => unknown> = {};
  runInNewContext(pageCode, {
    exports: pageExports,
    require: (name: string) => {
      if (name === "../language-provider") return { useLanguage: () => ({ language, t: (key: keyof typeof messages.th) => messages[language][key] }) };
      if (name === "../legal-info") return { legalInfo };
      if (name === "./page.module.css") return { default: { policy: "policy" } };
      return webRequire(name);
    },
  });
  const html: string = renderToStaticMarkup(pageExports.default());
  assert.ok(html.includes(messages[language].privacySourcingTitle) && html.includes(messages[language].privacySourcing));
  assert.ok(html.includes(messages[language].privacyListingsTitle) && html.includes(messages[language].privacyListings), "round 102 paragraph is rendered");
  assert.ok(html.includes(`dateTime="2026-12-18"`) || html.includes(`datetime="2026-12-18"`), "effective date updated");
  const who = html.match(/<section>(.*?)<\/section>/)?.[1] ?? assert.fail("Missing who section");
  assert.ok(who.includes(language === "th" ? legalInfo.companyTh : legalInfo.companyEn));
  assert.ok(who.includes(language === "th" ? legalInfo.addressTh : legalInfo.addressEn));
  assert.ok(!html.includes(language === "th" ? legalInfo.addressEn : legalInfo.addressTh));
  assert.doesNotMatch(html, /待填|【|\{(?:companyEn|companyTh|address|email|website)\}/);
  assert.ok(who.includes(`<a href="mailto:${legalInfo.email}">${legalInfo.email}</a>`));
  assert.ok(who.includes(`<a href="${legalInfo.website}" target="_blank" rel="noopener noreferrer">${legalInfo.website}</a>`));
  assert.equal((html.match(/href="mailto:admin@doublehcargo.com"/g) ?? []).length, 3, "Every email mention is linked");
}
for (const path of ["login/page.tsx", "account/page.tsx"]) assert.match(readFileSync(root + path, "utf8"), /href="\/m\/privacy"/);
const access = readFileSync(root + "use-customer-access.ts", "utf8");
assert.match(access, /if \(window.location.pathname === "\/m\/privacy"\) return;/);
assert.match(readFileSync(root + "mobile-shell.tsx", "utf8"), /useChatUnread\(pathname, access.state === "allowed" && !isPrivacy && !guest\)/);
console.log("✓ Public privacy page, fourteen bilingual paragraphs (round 102: products you list for sale) (including clearance sales and push notifications with new arrivals off by default), exact non-placeholder company details, rendered Thai/English addresses and names, website/mailto links and public request guards");
