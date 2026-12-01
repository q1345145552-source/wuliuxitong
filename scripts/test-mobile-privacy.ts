import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import messages from "../apps/web/src/app/m/messages.json";
import { legalInfo } from "../apps/web/src/app/m/legal-info";

const root = "apps/web/src/app/m/";
assert.ok(existsSync(root + "privacy/page.tsx"));
const keys = (entries: Record<string, string>) => Object.keys(entries).filter(key => key.startsWith("privacy")).sort();
assert.deepEqual(keys(messages.th), keys(messages.en), "Both languages must have every corresponding heading and paragraph");
for (const language of [messages.th, messages.en]) {
  const paragraphs = keys(language).filter(key => key !== "privacyTitle" && key !== "privacyEffective" && !key.endsWith("Title"));
  assert.equal(paragraphs.length, 10);
  for (const key of keys(language)) assert.ok((language as Record<string, string>)[key].trim(), key);
}
for (const key of ["companyEn", "companyTh", "address", "email", "effectiveDate"] as const) assert.ok(legalInfo[key].trim(), key);
for (const path of ["login/page.tsx", "account/page.tsx"]) assert.match(readFileSync(root + path, "utf8"), /href="\/m\/privacy"/);
const access = readFileSync(root + "use-customer-access.ts", "utf8");
assert.match(access, /if \(window.location.pathname === "\/m\/privacy"\) return;/);
assert.match(readFileSync(root + "mobile-shell.tsx", "utf8"), /useChatUnread\(pathname, access.state === "allowed" && !isPrivacy\)/);
console.log("✓ Public privacy page, ten matching bilingual paragraphs, operator details, both links and public request guards");
