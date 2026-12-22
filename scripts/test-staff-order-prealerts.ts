/** 真比对函数、真建单 handler、真提交函数和提醒按钮；内存替身，不连库。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { requireRole, ok, fail } from "../apps/api/src/modules/core/http-utils";
import { BusinessError } from "../apps/api/src/modules/core/business-error";
import { buildNewOrderRows } from "../apps/api/src/modules/orders/new-order-rows";
import { checkSanityAck, orderSanityIssues, recordSanityConfirmation } from "../apps/api/src/modules/core/data-sanity";
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never";
process.env.NODE_ENV = "test";
type Row = Record<string, any>;
const candidates: Row[] = [];
let writes = 0;
const db: Row = {
  user: { findUnique: async () => ({ id: "client1", companyId: "co", role: "client" }) },
  order: {
    async findMany({ where, select }: Row) {
      assert.equal(where.companyId, "co");
      const scoped = candidates.filter(o => o.companyId === where.companyId);
      if (select.itemName) return scoped.filter(o => where.id.in.includes(o.id));
      assert.deepEqual(where.approvalStatus.in, ["shipped", "received"]);
      assert.equal(where.clientId, undefined, "must also match other marks");
      assert.ok(where.OR.some((v: Row) => v.products?.some.companyId === "co"));
      return scoped.filter(o => where.approvalStatus.in.includes(o.approvalStatus));
    },
    async create() { writes++; },
  },
  shipment: { findFirst: async () => null, create: async () => {} },
  statusLog: { create: async () => {} },
  orderProduct: { createMany: async () => {} },
};
db.$transaction = async (fn: any) => fn(db);
(globalThis as any).__prisma = db;
function compile(source: string, deps: Row) {
  deps = { exports: {}, ...deps };
  return new Function(...Object.keys(deps), ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText)(...Object.values(deps));
}
async function main() {
  const { findPrealertMatches, domesticNoTokens } = await import("../apps/api/src/modules/arrival-notices/routes");
  const { assertStaffOrderPrealerts, StaffOrderPrealertConflict } = await import("../apps/api/src/modules/orders/staff-order-prealerts");
  const add = (id: string, approvalStatus = "shipped", clientId = "client1", companyId = "co") => candidates.push({ id, companyId, clientId, approvalStatus, orderNo: `order-${id}`, domesticTrackingNo: "sfTEST44001", itemName: "旧品名", products: [{ domesticTrackingNo: "SFTEST44002 / SFTEST44003", itemName: "鞋", sortOrder: 1 }, { domesticTrackingNo: "货拉拉", itemName: "包", sortOrder: 0 }], shipments: [{ trackingNo: `DEMO-${id}` }] });
  add("one"); add("two", "received", "client2"); add("staff", "approved"); add("foreign", "shipped", "client1", "other");
  assert.deepEqual(domesticNoTokens(" sfTEST44001，SFTEST44002 / 货拉拉 无 123 "), ["SFTEST44001", "SFTEST44002"]);
  const source = fs.readFileSync("apps/api/src/modules/orders/routes.ts", "utf8");
  const start = source.indexOf('  app.post("/staff/orders",');
  const end = source.indexOf('  app.get("/client/orders",', start);
  let handler: any;
  compile(source.slice(start, end), {
    app: { post: (_: string, h: any) => handler = h }, prisma: db, requireRole, ok, fail, BusinessError,
    assertStaffOrderPrealerts, StaffOrderPrealertConflict, buildNewOrderRows,
    normalizeDomesticTrackingNos: () => null, validateProductRows: () => null, validateOrderLevelQuantity: () => null,
    requirePositiveInt: () => null, parseNumericStrict: Number,
    readCargoTypes: (_: any, rows: Row[] = []) => ({ order: "normal", products: rows.map(() => "normal") }),
    RECEIVE_WAREHOUSE_IDS: ["wh_yiwu_01", "wh_shenzhen_01"], orderTotalsIssue: () => null,
    followStaleArrivalNoticeHolding: async () => {}, lockTrackingNoForArrivalNotice: async () => {},
    arrivalNoticeHoldingMessage: async () => null, assertClientNotBanned: async () => {},
    // 录入数不正常提醒（2026-12-22）：用真的；这里的单都没填尺寸 / 重量，不会碰到
    checkSanityAck, orderSanityIssues, recordSanityConfirmation,
    Prisma: { PrismaClientKnownRequestError: class extends Error {} },
  });
  const body: Row = { clientId: "client1", warehouseId: "wh_yiwu_01", trackingNo: "DEMO-new", arrivedAt: "2026-12-09", itemName: "鞋", packageCount: 2, packageUnit: "box", transportMode: "sea", domesticTrackingNo: " sfTEST44001 " };
  async function call(payload: Row) {
    let status = 0, result: any;
    await handler({ body: payload, auth: { companyId: "co", userId: "staff1", role: "staff" }, headers: {} }, { status(v: number) { status = v; return this; }, json(v: any) { result = v; } });
    return { status, ...result };
  }
  let r = await call(body);
  assert.equal(r.status, 409); assert.equal(writes, 0);
  assert.match(r.message, /刷新页面/);
  const hits = r.data.prealertMatches;
  assert.deepEqual(hits.map((h: Row) => h.orderId), ["one", "two"]);
  assert.equal(hits[0].trackingNo, "DEMO-one"); assert.equal(hits[0].clientId, "client1");
  assert.equal(hits[0].itemName, "包 / 鞋"); assert.equal(hits[0].received, false); assert.equal(hits[1].received, true);
  for (const no of [" SFTEST44001 ", "sftest44001", "OTHER123 / sfTEST44001", "SFTEST44003"]) {
    r = await call({ ...body, domesticTrackingNo: no });
    const arrival = (await findPrealertMatches(db as any, "co", [{ id: "a", domesticTrackingNos: [no] }])).get("a");
    assert.deepEqual(r.data.prealertMatches.map(({ itemName, ...hit }: Row) => hit), arrival);
    assert.equal(writes, 0);
  }
  r = await call({ ...body, domesticTrackingNo: "UNKNOWN123", products: [{ itemName: "帽", packageCount: 2, domesticTrackingNo: "SFTEST44003" }] });
  assert.equal(r.status, 409); assert.equal(r.data.prealertMatches[0].domesticTrackingNo, "SFTEST44003");
  r = await call({ ...body, clientId: "client2" }); assert.equal(r.status, 409); assert.equal(r.data.prealertMatches[0].clientId, "client1");
  candidates[0].approvalStatus = "received";
  r = await call(body); assert.equal(r.data.prealertMatches[0].received, true);
  for (const ack of [true, "one", ["one"], ["foreign", "staff"]]) {
    r = await call({ ...body, acknowledgedPrealertIds: ack }); assert.equal(r.status, 409); assert.equal(writes, 0);
  }
  // 初次比对后才出现的新预报单：事务里再次检查，不能沿用旧确认漏过。
  db.$transaction = async (fn: any) => { add("late"); return fn(db); };
  r = await call({ ...body, acknowledgedPrealertIds: ["one", "two"] });
  assert.equal(r.status, 409); assert.equal(writes, 0);
  assert.ok(r.data.prealertMatches.some((m: Row) => m.orderId === "late"));
  candidates.pop(); db.$transaction = async (fn: any) => fn(db);
  r = await call({ ...body, acknowledgedPrealertIds: ["one", "two"] }); assert.equal(r.status, 200); assert.equal(writes, 1);
  for (const no of ["UNKNOWN123", undefined, "", "货拉拉"]) {
    r = await call({ ...body, domesticTrackingNo: no }); assert.equal(r.status, 200);
  }
  candidates.splice(0, 2);
  r = await call(body); assert.equal(r.status, 200, "employee orders and other companies do not warn");

  // 真请求工具：409 的外层响应正确解包；旧后台/普通成功照旧处理。
  const api = fs.readFileSync("apps/web/src/services/business-api.ts", "utf8");
  const apiStart = api.indexOf("export async function createStaffOrder(");
  const apiEnd = api.indexOf("\n/**", apiStart);
  const declarations = api.slice(api.indexOf("export interface StaffOrderPrealertMatch"), api.indexOf("export interface ClientPrealertPayload"));
  let response = new Response(JSON.stringify({ code: "VALIDATION_ERROR", message: "请刷新页面", data: { prealertMatches: hits } }), { status: 409 });
  const service = compile(declarations.replace(/export /g, "") + api.slice(apiStart, apiEnd).replace("export ", "") + "\nreturn { createStaffOrder, StaffOrderPrealertConflict };", {
    STAFF_ORDER_TIMEOUT_MS: 30000, AbortController, setTimeout, clearTimeout, DOMException,
    fetch: async () => response, apiBaseUrl: () => "", authHeaders: () => ({}),
    parseApiResponse: async (r: Response) => { const v = await r.json(); if (!r.ok) throw new Error(v.message); return v.data; },
  });
  await assert.rejects(service.createStaffOrder(body), (e: any) => e instanceof service.StaffOrderPrealertConflict && e.matches.length === 2);
  response = new Response(JSON.stringify({ code: "OK", data: { orderId: "ok", createdAt: "today" } }));
  assert.equal((await service.createStaffOrder(body)).orderId, "ok");
  response = new Response(JSON.stringify({ message: "请刷新页面" }), { status: 409 });
  await assert.rejects(service.createStaffOrder(body), /请刷新页面/);

  // 真页面提交函数：撞单保留草稿/照片，确认连点五次只发一次请求，原产品/仓库/照片路径继续执行。
  const page = fs.readFileSync("apps/web/src/app/staff/page.tsx", "utf8");
  const submitStart = page.indexOf("  const submitOrder =");
  const submitEnd = page.indexOf("\n\n  function downloadStaffBatchTemplate", submitStart);
  let matches: Row[] = [], message = "", toast = "", reset = 0, uploads = 0, calls = 0;
  const form = { clientId: "client2", warehouseId: "wh_shenzhen_01", batchNo: "", trackingNo: "DEMO-ui", arrivedAt: "2026-12-09", itemName: "鞋", packageCount: "2", productQuantity: "4", volumeM3: "1", weightKg: "3", domesticOrderNo: "SFTEST44001", packageUnit: "box", cargoType: "normal", transportMode: "land", remark: "keep" };
  const products = [{ itemName: "鞋", packageCount: "2", domesticTrackingNo: "SFTEST44001" }, { itemName: "包", packageCount: "1", domesticTrackingNo: "OTHER123" }];
  const snapshots: Row[] = [];
  let resolveCreate: (v: any) => void = () => {};
  const deps: Row = {
    loading: false, createOrderSubmittingRef: { current: false }, form, staffFormProducts: products,
    unnamedFilledRowIssue: () => null, validateProductRows: () => null, packageCountForPayload: Number,
    setLoading: () => {}, setMessage: (v: string) => message = v, setToast: (v: string) => toast = v,
    setCreatePrealertMatches: (v: Row[]) => matches = v, StaffOrderPrealertConflict: service.StaffOrderPrealertConflict,
    createStaffOrder: async (payload: Row) => {
      calls++; snapshots.push(payload);
      if (!payload.acknowledgedPrealertIds) throw new service.StaffOrderPrealertConflict(hits);
      return new Promise(resolve => resolveCreate = resolve);
    },
    orderImageFiles: [{ name: "photo.jpg", type: "image/jpeg" }],
    FileReader: class { result = "data:image/jpeg;base64,YQ=="; onload: any; readAsDataURL() { this.onload(); } },
    uploadStaffOrderProductImage: async () => { uploads++; },
    setCreateStepDone: () => {}, fetchShipmentImages: async () => [], setShipmentImagesCache: () => {},
    setForm: () => { reset++; }, setStaffFormProducts: () => {}, autoTotalsRef: { current: {} },
    setShowCreateModal: () => {}, setClientSearchKeyword: () => {}, setOrderImageFiles: () => {}, setOrderImagePreviews: () => {}, loadPageData: async () => {},
  };
  const submit = compile(page.slice(submitStart, submitEnd) + "\nreturn submitOrder;", deps);
  await submit(); assert.equal(matches.length, 2); assert.equal(reset, 0); assert.equal(uploads, 0);
  // 真渲染提醒片段并调用两个按钮。
  const modalStart = page.indexOf("{createPrealertMatches.length > 0 && (");
  assert.ok(modalStart > page.indexOf("{showCreateModal ?"), "warning must stack after create dialog");
  const modalEnd = page.indexOf("\n      )}", modalStart) + "\n      )}".length;
  const jsx = page.slice(modalStart + 1, modalEnd - 1);
  const dialogSource = fs.readFileSync("apps/web/src/modules/orders/StaffOrderPrealertDialog.tsx", "utf8");
  const renderDialog = (props: Row): Row => compile(dialogSource.slice(dialogSource.indexOf("export default function")).replace("export default function StaffOrderPrealertDialog", "function StaffOrderPrealertDialog") + "\nreturn StaffOrderPrealertDialog(props);", { require: () => runtime, DetailModal: "dialog", props });
  const runtime = { jsx: (type: any, props: any) => (typeof type === "function" ? type(props) : { type, props }), jsxs: (type: any, props: any) => (typeof type === "function" ? type(props) : { type, props }) };
  const tree = compile("return (" + jsx + ");", { require: () => runtime, StaffOrderPrealertDialog: renderDialog, createPrealertMatches: hits, form, loading: false, submitOrder: submit, setCreatePrealertMatches: deps.setCreatePrealertMatches, setMessage: deps.setMessage, setToast: deps.setToast });
  const nodes: Row[] = [];
  function walk(n: any) { if (Array.isArray(n)) return n.forEach(walk); if (n && typeof n === "object") { nodes.push(n); walk(n.props?.children); } }
  walk(tree);
  const dialogText = JSON.stringify(tree);
  for (const text of ["DEMO-one", "DEMO-two", "client1", "client2", "包 / 鞋", "还没确认收货", "已经确认收货", "SFTEST44001"]) assert.ok(dialogText.includes(text));
  assert.ok(nodes.some(n => n.type === "strong" && n.props.children === "唛头不一致，请核对"));
  nodes.find(n => n.props?.children === "去确认收货")!.props.onClick();
  assert.equal(matches.length, 0); assert.equal(reset, 0); assert.match(message, /预报单审核.*DEMO-one/); assert.match(toast, /预报单审核/);
  await submit(); const before = calls;
  const confirm = nodes.find(n => n.props?.children === "仍然新建")!;
  for (let i = 0; i < 5; i++) confirm.props.onClick();
  assert.equal(calls, before + 1, "sync ref blocks five rapid clicks even before React rerenders");
  resolveCreate({ orderId: "created" }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(uploads, 1); assert.equal(reset, 1);
  const { acknowledgedPrealertIds, ...confirmed } = snapshots.at(-1)!;
  const { acknowledgedPrealertIds: ignored, ...initial } = snapshots[0];
  assert.deepEqual(confirmed, initial); assert.deepEqual(acknowledgedPrealertIds, ["one", "two"]);
  assert.equal(confirmed.warehouseId, "wh_shenzhen_01"); assert.equal(confirmed.products.length, 2);
  // 管理员单张的真实提交函数和共用提醒：保留草稿、两按钮、五连点及不撞单路径。
  const admin = fs.readFileSync("apps/web/src/app/admin/page.tsx", "utf8");
  const adminStart = admin.indexOf("  const submitCreateOrder =");
  const adminEnd = admin.indexOf("                return <>", adminStart);
  let adminMatches: Row[] = [], adminCalls = 0, adminResets = 0, adminMessage = "", adminWrites = 0;
  let finishAdmin: (v: any) => void = () => {};
  let conflict = true;
  const adminPayloads: Row[] = [];
  const adminDeps: Row = {
    creatingOrder: false, createOrderSubmittingRef: { current: false }, createForm: { ...form, domesticTrackingNo: form.domesticOrderNo }, createProducts: products,
    unnamedFilledRowIssue: () => null, validateProductRows: () => null, packageCountForPayload: Number,
    setCreateOrderMessage: (v: string) => adminMessage = v, setCreatingOrder: () => {},
    setCreatePrealertMatches: (v: Row[]) => adminMatches = v, StaffOrderPrealertConflict: service.StaffOrderPrealertConflict,
    createStaffOrder: async (payload: Row) => {
      adminCalls++; adminPayloads.push(payload);
      if (conflict && !payload.acknowledgedPrealertIds) throw new service.StaffOrderPrealertConflict(hits);
      adminWrites++;
      if (conflict) return new Promise(resolve => finishAdmin = resolve);
      return {};
    },
    setToast: () => {}, setShowCreateOrderModal: () => {}, setCreateForm: () => adminResets++, setCreateProducts: () => {},
    blankCreateOrderForm: () => ({}), blankCreateProduct: () => ({}), loadOrders: async () => "applied", clearStaleListError: () => {}, setMessage: () => {},
  };
  const adminSubmit = compile(admin.slice(adminStart, adminEnd) + "\nreturn submitCreateOrder;", adminDeps);
  await adminSubmit(); assert.equal(adminMatches.length, 2); assert.equal(adminWrites, 0); assert.equal(adminResets, 0);
  const adminModalStart = admin.indexOf("{createPrealertMatches.length > 0 && (");
  const adminModalClosing = admin.slice(adminModalStart).match(/\n\s+\)\}/)!;
  const adminModalEnd = adminModalStart + adminModalClosing.index! + adminModalClosing[0].length;
  const adminTree = compile("return (" + admin.slice(adminModalStart + 1, adminModalEnd - 1) + ");", {
    require: () => runtime, StaffOrderPrealertDialog: renderDialog, createPrealertMatches: hits,
    createForm: adminDeps.createForm, creatingOrder: false, submitCreateOrder: adminSubmit,
    setCreatePrealertMatches: adminDeps.setCreatePrealertMatches, setCreateOrderMessage: adminDeps.setCreateOrderMessage, setToast: () => {},
  });
  nodes.length = 0; walk(adminTree);
  assert.ok(nodes.some(n => n.props?.children === "唛头不一致，请核对"));
  nodes.find(n => n.props?.children === "去确认收货")!.props.onClick();
  assert.equal(adminMatches.length, 0); assert.equal(adminResets, 0); assert.match(adminMessage, /预报单审核.*DEMO-one/);
  await adminSubmit(); const adminBefore = adminCalls;
  for (let i = 0; i < 5; i++) nodes.find(n => n.props?.children === "仍然新建")!.props.onClick();
  assert.equal(adminCalls, adminBefore + 1); assert.equal(adminWrites, 1);
  finishAdmin({}); await new Promise(resolve => setImmediate(resolve));
  assert.equal(adminResets, 1);
  const { acknowledgedPrealertIds: adminAck, ...adminConfirmed } = adminPayloads.at(-1)!;
  const { acknowledgedPrealertIds: firstAck, ...adminInitial } = adminPayloads[0];
  assert.deepEqual(adminConfirmed, adminInitial); assert.deepEqual(adminAck, ["one", "two"]);
  conflict = false;
  for (const no of ["UNKNOWN123", ""]) {
    adminDeps.createForm.domesticTrackingNo = no;
    await adminSubmit();
  }
  assert.equal(adminWrites, 3); assert.equal(adminResets, 3);

  // 两个真实批量循环：中间撞单仍继续第三行，不传放行标记，沿用原汇总和失败位置。
  const formatterSource = fs.readFileSync("apps/web/src/modules/orders/staff-order-prealert-message.ts", "utf8");
  const formatter = compile(formatterSource.slice(formatterSource.indexOf("export function")).replace("export ", "") + "\nreturn staffOrderBatchFailureReason;", { StaffOrderPrealertConflict: service.StaffOrderPrealertConflict });
  assert.equal(formatter(new Error("原提示"), "备用"), "原提示"); assert.equal(formatter(null, "备用"), "备用");
  for (const who of ["staff", "admin"]) {
    for (const hitMiddle of [true, false]) {
      let batchErrors: any[] = [], progress: Row = {}, written: string[] = [];
      const rows = [1, 2, 3].map(i => ({ ...body, trackingNo: `DEMO-batch${i}`, sourceRows: [i + 1] }));
      const batchDeps: Row = {
        batchRows: rows, batchDoneNos: new Set(), setBatchLoading: () => {}, setBatchErrors: (v: any[]) => batchErrors = v,
        setBatchProgress: (v: Row) => progress = v, setBatchDoneNos: () => {}, loadPageData: async () => {},
        formatStaffBatchErrorLocation: (v: string) => v, staffOrderBatchFailureReason: formatter,
        createStaffOrder: async (payload: Row) => {
          assert.equal(payload.acknowledgedPrealertIds, undefined);
          if (hitMiddle && payload.trackingNo === "DEMO-batch2") throw new service.StaffOrderPrealertConflict(hits);
          written.push(payload.trackingNo);
        },
        batchStopRef: { current: false }, setBatchFailures: (v: any[]) => batchErrors = v,
        setBatchStopping: () => {}, setBatchStoppedAt: () => {}, setBatchDone: () => {}, setToast: () => {},
        setShowBatchImport: () => {}, setBatchRows: () => {}, setBatchConfirmed: () => {}, loadOrders: async () => {},
        normalizeWarehouseId: (v: string) => v, strictPackageUnit: (v: string) => v, strictTransport: (v: string) => v,
        beijingToday: () => "2026-12-09", parseCargoType: () => ({ value: "normal" }),
      };
      let batchSource: string;
      if (who === "staff") {
        batchSource = page.slice(page.indexOf("  async function submitStaffBatch()"), page.indexOf("\n\n\n  /**", page.indexOf("  async function submitStaffBatch()"))) + "\nreturn submitStaffBatch();";
      } else {
        const begin = admin.indexOf("                  setBatchLoading(true); let success");
        const end = admin.indexOf('\n                }} style=', begin);
        batchSource = "return (async () => {" + admin.slice(begin, end) + "})();";
      }
      await compile(batchSource, batchDeps);
      assert.equal(written.length, hitMiddle ? 2 : 3); assert.equal(progress.success, written.length); assert.equal(progress.fail, hitMiddle ? 1 : 0);
      assert.equal(batchErrors.length, hitMiddle ? 1 : 0);
      if (hitMiddle) {
        const reason = who === "staff" ? batchErrors[0] : batchErrors[0].reason;
        for (const text of ["DEMO-one", "DEMO-two", "client1", "client2", "请到预报单审核确认收货；如果确实不是同一批货，请用单张创建订单，在提醒里选仍然新建"]) assert.ok(reason.includes(text));
        assert.equal(written[1], "DEMO-batch3");
      }
    }
  }
  console.log("PASS prealert guard + real handler + staff/admin single submits and shared buttons + both batch loops (no DB)");
}
main().catch(e => { console.error(e); process.exitCode = 1; });
