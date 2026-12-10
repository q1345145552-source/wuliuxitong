/** Real list handlers and mounted remark JSX, without database/network access. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { requireRole, ok, fail } from "../apps/api/src/modules/core/http-utils";
import { EXCLUDE_FCL_ORDER } from "../apps/api/src/modules/core/fcl-scope";
type Row = Record<string, any>;
const source = fs.readFileSync("apps/api/src/modules/orders/routes.ts", "utf8");
const saved = '客户备注：ระวังแตก 3 กล่อง <script>alert("x")</script> \' 😀';
const rows: Row[] = [
  { id: "noted", companyId: "co", clientId: "one", approvalStatus: "shipped", note: saved },
  { id: "blank", companyId: "co", clientId: "one", approvalStatus: "received", note: null },
  { id: "another-customer", companyId: "co", clientId: "two", approvalStatus: "shipped", note: "客户二备注" },
  { id: "another-company", companyId: "other", clientId: "one", approvalStatus: "shipped", note: "别公司备注" },
  { id: "pending", companyId: "co", clientId: "one", approvalStatus: "pending", note: "不在审核列表" },
].map(r => ({ ...r, createdAt: new Date(0), updatedAt: new Date(0) }));
function matches(row: Row, where: Row) {
  return row.companyId === where.companyId && (!where.clientId || row.clientId === where.clientId) &&
    (!where.approvalStatus || (typeof where.approvalStatus === "string" ? row.approvalStatus === where.approvalStatus : where.approvalStatus.in.includes(row.approvalStatus)));
}
let staff = false;
const prisma = { order: {
  async count({ where }: Row) { return rows.filter(r => matches(r, where)).length; },
  async findMany({ where, include, skip = 0, take }: Row) {
    if (staff) {
      assert.deepEqual(where.approvalStatus, { in: ["shipped", "received"] });
      assert.deepEqual(include.shipments, { where: { companyId: where.companyId, parentTrackingNo: null }, take: 1, select: { remark: true } });
    } else {
      // Customer query must keep its existing projection, with no remark.
      assert.deepEqual(include.shipments.select, { trackingNo: true, currentStatus: true });
    }
    return rows.filter(r => matches(r, where)).slice(skip, take ? skip + take : undefined).map(r => ({
      ...r, shipments: staff ? [{ remark: r.note }] : [{ trackingNo: `DEMO-${r.id}`, currentStatus: "pendingInbound" }],
    }));
  },
} };
const handlers: Row = {};
const deps: Row = { app: { get(p: string, fn: any) { handlers[p] = fn; } }, prisma, requireRole, ok, fail, EXCLUDE_FCL_ORDER,
  decToNumber: (v: any) => v, canSeeOperatorIdentity: () => false,
  loadProductImagesForOrders: async () => new Map(), loadOrderProducts: async () => new Map() };
const start = source.indexOf('  app.get("/client/prealerts",');
const end = source.indexOf('  app.post("/staff/orders/product-images",', start);
assert.ok(start > 0 && end > start);
new Function(...Object.keys(deps), ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(deps));
async function call(route: string, role: string, companyId = "co", userId = "one") {
  staff = route === "/staff/prealerts";
  let status = 0, body: any;
  await handlers[route]({ query: { status: "all" }, auth: { role, companyId, userId }, headers: {} }, {
    status(v: number) { status = v; return this; }, json(v: any) { body = v; },
  });
  return { status, ...body.data };
}
const requireWeb = createRequire(path.resolve("apps/web/package.json"));
const { renderToStaticMarkup } = requireWeb("react-dom/server");
const { createElement } = requireWeb("react");
// Render the actual conditional blocks mounted in the list and receipt modal, including their bindings.
function mountedRemark(filename: string, binding: string) {
  const source = fs.readFileSync(filename, "utf8");
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const blocks: ts.JsxExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isJsxExpression(node) && node.expression && ts.isBinaryExpression(node.expression) &&
      node.expression.left.getText(ast) === `${binding}.remark`) blocks.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.equal(blocks.length, 1, "remark must be mounted exactly once per context");
  const js = ts.transpileModule(`export default function Note({ ${binding} }: any) { return <>${blocks[0].getText(ast)}</>; }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const mod = { exports: {} as any };
  new Function("exports", "require", "module", js)(mod.exports, requireWeb, mod);
  return (remark: string | null | undefined) => renderToStaticMarkup(createElement(mod.exports.default, { [binding]: { remark } }));
}
async function main() {
  const snapshot = JSON.stringify(rows);
  const list = await call("/staff/prealerts", "staff");
  assert.equal(list.status, 200);
  assert.deepEqual(list.items.map((r: Row) => [r.id, r.remark]), [["noted", saved], ["blank", null], ["another-customer", "客户二备注"]]);
  assert.equal((await call("/staff/prealerts", "admin")).items[0].remark, saved);
  assert.deepEqual((await call("/staff/prealerts", "staff", "other")).items.map((r: Row) => r.id), ["another-company"]);
  assert.equal((await call("/staff/prealerts", "client")).status, 403);
  for (const user of ["one", "two"]) {
    const client = await call("/client/prealerts", "client", "co", user);
    assert.ok(client.items.length);
    for (const item of client.items) {
      assert.equal(item.clientId, user);
      assert.equal(Object.hasOwn(item, "remark"), false);
      assert.equal(Object.hasOwn(item, "shipments"), false);
    }
    assert.ok(!JSON.stringify(client).includes("客户备注"));
  }
  assert.equal(JSON.stringify(rows), snapshot, "list reads never modify data");
  for (const [filename, binding] of [
    ["apps/web/src/components/staff/StaffPrealertList.tsx", "item"],
    ["apps/web/src/app/staff/page.tsx", "approvingPrealert"],
  ]) {
    const render = mountedRemark(filename, binding);
    for (const empty of [undefined, null, ""]) assert.equal(render(empty), "");
    const html = render(saved);
    assert.ok(html.includes("客户备注：ระวังแตก 3 กล่อง"));
    assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
    assert.doesNotMatch(html, /<script|<input|<textarea|contenteditable/i);
    assert.match(html, /white-space:pre-wrap/); assert.match(html, /overflow-wrap:anywhere/);
    assert.match(html, /max-width:100%/); assert.match(html, /min-width:0/);
    const long = `客户备注：${"ท".repeat(200)}`;
    assert.ok(render(long).includes(`</strong>${long}</div>`), "full long note remains available, with wrapping");
  }
  console.log("PASS staff prealert remarks: real staff/client list handlers, parent-only scoped projection, unchanged customer projection, company/role isolation, empty hiding, full 200-char text, HTML escaping; actual list/modal JSX (no DB/browser)");
}
main().catch(e => { console.error(e); process.exitCode = 1; });
