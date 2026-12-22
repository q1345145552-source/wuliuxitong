/**
 * 「发货时间 / 发货日期」那两格（2026-12-22 老板）：
 *   员工导出 Excel 去掉「发货时间」那列上线后，告诉他还有两处同样的 →「那两处也改了吧」。
 *   系统里没有单独的发货日期：订单的 ship_date（列表、导出里的「到仓日期」）一直存的是到仓日期，那两格显示的就是它。
 *
 * 盯的：
 *   L1 客户「运单查询」点开的运单详情（客服对话里点运单卡片弹的也是这一份 ShipmentDetailBody）：那格叫「到仓日期」，值照旧是 shipDate；
 *   L2 员工「运单管理」点开的「运单详情」：「发货时间」那格去掉了（跟下面「到仓日期」重复，时分没存过、「12:00」是凑的），
 *      「到仓日期」那格还在、值不变；
 *   L3 员工 / 超管共用的「编辑运单」框本来就只有「到仓日期」，不许冒出「发货时间 / 发货日期」。
 * 不连库、不起页面；详情正文真渲染一遍，页面里的写法读源码核（去掉注释，写明「原来叫什么」的说明不算）。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const read = (p: string) => readFileSync(p, "utf8");
/** 去掉注释只看代码 */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
let passed = 0; let failed = 0;
function check(name: string, run: () => void) {
  try { run(); passed++; console.log("✅", name); } catch (e) { failed++; console.log("❌", name, "\n  ", e instanceof Error ? e.message : e); }
}
function loadTsx(file: string) {
  const filename = path.resolve(file);
  const requireWeb = createRequire(filename);
  const out = ts.transpileModule(read(filename), { fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  const mod = { exports: {} as Record<string, any> };
  vm.runInNewContext("(function(exports,require,module){" + out + "\n})", {}, { filename })(mod.exports, requireWeb, mod);
  return { mod: mod.exports, requireWeb };
}

const DETAIL = "apps/web/src/modules/shipment/ShipmentDetailBody.tsx";
const STAFF = "apps/web/src/app/staff/page.tsx";
const EDIT = "apps/web/src/modules/orders/WaybillEditDialog.tsx";

check("L1 客户运单详情（客服对话里点运单卡片也是它）：那格叫「到仓日期」、值是 shipDate；没填显示「—」；不再有「发货日期」", () => {
  const { mod, requireWeb } = loadTsx(DETAIL);
  const { createElement } = requireWeb("react");
  const { renderToStaticMarkup } = requireWeb("react-dom/server");
  const text = (item: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(mod.default, { item, images: [], onPreview() {} })).replace(/<[^>]+>/g, "");
  const filled = text({ trackingNo: "XT1", shipDate: "2026-11-28", transportMode: "sea" });
  assert.ok(filled.includes("到仓日期：2026-11-28"), `没显示成「到仓日期：2026-11-28」：${filled.slice(0, 200)}`);
  assert.ok(!filled.includes("发货日期") && !filled.includes("发货时间"), `还有「发货日期 / 发货时间」：${filled.slice(0, 200)}`);
  assert.ok(text({ trackingNo: "XT2", shipDate: null }).includes("到仓日期：—"), "没填到仓日期时不是「—」");
  // 两个入口都用这一份正文，改这一处两边都变
  assert.match(read("apps/web/src/app/client/page.tsx"), /<ShipmentDetailBody item=\{item\}/);
  assert.match(read("apps/web/src/modules/cs-chat/ChatRefDetail.tsx"), /<ShipmentDetailBody/);
});

check("L2 员工「运单详情」：没有「发货时间」那格了；「到仓日期」还在、读的还是订单那个日期", () => {
  const src = code(STAFF);
  assert.ok(!/label="发货时间"/.test(src), "员工页还有「发货时间」那格");
  const start = src.indexOf('title="运单详情"');
  assert.ok(start > 0, "没找到员工「运单详情」弹窗");
  const end = src.indexOf("</DetailModal>", start);
  assert.ok(end > start, "「运单详情」弹窗没找到结尾");
  const modal = src.slice(start, end);
  assert.ok(!/发货时间|发货日期/.test(modal), `「运单详情」弹窗里还有：${modal.match(/[^\n]*(发货时间|发货日期)[^\n]*/)?.[0]}`);
  assert.match(modal, /<ShipmentEditFormField label="到仓日期">\s*<input\s*type="date"\s*value=\{draft\.orderCreatedDate\}/, "「到仓日期」那格没了或者不再读 orderCreatedDate");
  // 那格的值：草稿按运单行建，到仓日期取 arrivedAt（员工列表接口给的是订单的 ship_date），真跑一遍
  const { mod } = loadTsx("apps/web/src/modules/staff/utils.ts");
  // 两个故意写成不一样（接口里它俩同源，这里只为钉住「那格读 arrivedAt」）
  const draft = mod.buildShipmentOrderEditDraft({ id: "s1", arrivedAt: "2026-11-28", shipDate: "2026-11-01" });
  assert.equal(draft.orderCreatedDate, "2026-11-28");
});

check("L3 「编辑运单」框（员工、超管共用）：只有「到仓日期」，没有「发货时间 / 发货日期」", () => {
  const src = code(EDIT);
  assert.match(src, /caption="到仓日期"/);
  assert.ok(!/发货时间|发货日期/.test(src), "「编辑运单」框里冒出了「发货时间 / 发货日期」");
});

console.log(`\n${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
