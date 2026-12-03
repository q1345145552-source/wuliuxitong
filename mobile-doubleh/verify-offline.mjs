import { readFileSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { parse } = createRequire(new URL("../apps/web/package.json", import.meta.url))("next/dist/compiled/acorn");
const html = readFileSync(new URL("./www/offline.html", import.meta.url), "utf8");
assert(!/[\u3400-\u9fff]/.test(html), "Offline page must not contain Chinese");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
for (const script of scripts) parse(script, {ecmaVersion:5});
for (const version of [66,110,111,131]) {
  const elements = { network:{style:{}}, outdated:{style:{}}, retry:{href:"http://10.0.2.2:3028/m"} };
  let target;
  const context = { navigator:{userAgent:`Mozilla/5.0 Chrome/${version}.0.0.0 DoubleHApp/1.0`}, document:{getElementById:id=>elements[id]}, window:{location:{replace:url=>{target=url;}}} };
  for (const script of scripts) vm.runInNewContext(script, context);
  assert.equal(elements.outdated.style.display,version<111?"block":"none");
  assert.equal(elements.network.style.display,version<111?"none":"block");
  elements.retry.onclick();
  assert.equal(target,elements.retry.href);
  console.log(`Chrome ${version}: ${version<111?"update":"network"}; retry OK`);
}
console.log("ES5 parse and no-Chinese checks passed");

for (const userAgent of [
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 DoubleHApp/1.0",
  "Mozilla/5.0 (iPhone) Chrome/66.0 DoubleHApp/1.0",
  "Mozilla/5.0 (iPad) CriOS/110.0 Mobile/15E148",
  "Mozilla/5.0 AppleWebKit/605.1.15 Version/16.4 Safari/605.1.15"
]) {
  const elements = { network:{style:{}}, outdated:{style:{}}, retry:{href:"http://127.0.0.1:3029/m"} };
  let target;
  for (const script of scripts) vm.runInNewContext(script, {
    navigator:{userAgent}, document:{getElementById:id=>elements[id]},
    window:{location:{replace:url=>{target=url;}}}
  });
  assert.equal(elements.network.style.display,"block");
  assert.equal(elements.outdated.style.display,"none");
  const network = html.match(/<div id="network">([\s\S]*?)<\/div>/)[1];
  assert(!/Android|Google Play|Chrome/.test(network));
  elements.retry.onclick();
  assert.equal(target,elements.retry.href);
}
console.log("Apple/Safari UAs: network only; retry OK");
