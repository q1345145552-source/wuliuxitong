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
  assert.equal(paragraphs.length, 11);
  assert.match((language as Record<string, string>).privacyPush, /Apple.*Google/s);
  for (const key of keys(language)) assert.ok((language as Record<string, string>)[key].trim(), key);
}
assert.deepEqual(legalInfo, {
  companyEn: "Double H Cargo (Thailand) Co., Ltd.",
  companyTh: "บริษัท ดับเบิ้ล เอช คาร์โก (ประเทศไทย) จำกัด",
  addressTh: "44/34 ม. 5 ต.หนองป่าครั่ง อ.เมืองเชียงใหม่ จ.เชียงใหม่",
  addressEn: "44/34 Moo 5, Nong Pa Khrang, Mueang Chiang Mai, Chiang Mai",
  email: "admin@doublehcargo.com",
  website: "https://doublehcargo.com",
  effectiveDate: "2026-12-01",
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
assert.match(readFileSync(root + "mobile-shell.tsx", "utf8"), /useChatUnread\(pathname, access.state === "allowed" && !isPrivacy\)/);
console.log("✓ Public privacy page, eleven bilingual paragraphs (including push notifications), exact non-placeholder company details, rendered Thai/English addresses and names, website/mailto links and public request guards");
