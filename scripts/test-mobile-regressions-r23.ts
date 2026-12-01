import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { EARLY_WEBVIEW_GUARD } from "../apps/web/src/app/m/early-webview-guard";
import { dictionary } from "../apps/web/src/app/m/i18n";
import { mobileUnitKey } from "../apps/web/src/app/m/orders-data";

// Parse the executable guard as ES5, including the error path. Modern syntax may
// occur only as a string passed to Function and caught on unsupported engines.
const { parse } = require("../apps/web/node_modules/next/dist/compiled/acorn/acorn");
parse(EARLY_WEBVIEW_GUARD, { ecmaVersion: 5 });
// Assert both probes are inside Function strings, never parsed by an old engine.
for (const probe of ["static {", "#value in value", "Object.hasOwn", "window.structuredClone",
  "Array.prototype.at", "Array.prototype.findLast", "Array.prototype.findLastIndex"])
  assert.ok(EARLY_WEBVIEW_GUARD.includes(probe), `Missing baseline probe: ${probe}`);
type MissingFeature = "syntax" | "staticBlock" | "privateIn" | "globalThis" | "replaceAll" |
  "at" | "hasOwn" | "findLast" | "findLastIndex" | "structuredClone";
function checkGuard(unsupported: MissingFeature | null) {
  const panels: any[] = [];
  const document = {
    body: { appendChild: (node: unknown) => panels.push(node) },
    createElement: (tag: string) => ({ tag, style: {}, children: [] as unknown[],
      setAttribute() {}, appendChild(node: unknown) { this.children.push(node); } }),
  };
  const window = { globalThis: unsupported === "globalThis" ? undefined : {}, Promise, Map, Set,
    fetch, AbortController, URLSearchParams,
    structuredClone: unsupported === "structuredClone" ? undefined : structuredClone };
  const context: Record<string, unknown> = { document, window };
  if (unsupported === "syntax") context.Function = function () { throw new SyntaxError(); };
  if (unsupported === "staticBlock" || unsupported === "privateIn") {
    context.Function = function (body: string) {
      if (body.includes(unsupported === "staticBlock" ? "static {" : "#value in value"))
        throw new SyntaxError();
      return new Function(body);
    };
  }
  if (unsupported === "replaceAll") context.String = { prototype: {} };
  if (["at", "findLast", "findLastIndex"].includes(unsupported || "")) {
    context.Array = { prototype: { flatMap: Array.prototype.flatMap, at: Array.prototype.at,
      findLast: (Array.prototype as any).findLast, findLastIndex: (Array.prototype as any).findLastIndex,
      [unsupported!]: undefined } };
  }
  if (unsupported === "hasOwn") context.Object = { fromEntries: Object.fromEntries };
  runInNewContext(EARLY_WEBVIEW_GUARD, context);
  assert.equal(panels.length, unsupported ? 1 : 0);
  if (unsupported) {
    assert.equal(panels[0].id, "mobile-webview-update");
    assert.deepEqual(panels[0].children.slice(0, 2).map((n: any) => n.textContent),
      [dictionary.th.webviewUpdate, dictionary.en.webviewUpdate]);
    assert.equal(panels[0].children[2].href,
      "https://play.google.com/store/apps/details?id=com.google.android.webview");
  }
}
for (const mode of [null, "syntax", "staticBlock", "privateIn", "globalThis", "replaceAll",
  "at", "hasOwn", "findLast", "findLastIndex", "structuredClone"] as const) checkGuard(mode);
for (const [aliases, singular, plural] of [
  [["箱", "box", "boxes"], "box", "boxes"],
  [["袋", "bag", "bags"], "bag", "bags"],
  [["件", "个", "piece", "pieces", "pcs"], "piece", "pieces"],
  [["包", "package", "packages", null], "package", "packages"],
  [["托", "托盘", "pallet", "pallets"], "pallet", "pallets"],
] as const) for (const unit of aliases) {
  assert.equal(dictionary.en[mobileUnitKey(unit, 1)], singular);
  for (const count of [0, 2, 10, null, undefined])
    assert.equal(dictionary.en[mobileUnitKey(unit, count)], plural);
  assert.equal(dictionary.th[mobileUnitKey(unit, 1)], dictionary.th[mobileUnitKey(unit, 2)]);
}
console.log("PASS: ES5 guard parsing; baseline syntax and every new API failure show bilingual fallback; supported runtime untouched; all quantity aliases singular/plural and unchanged Thai");
