/**
 * 装柜管理「按客户导出派送单」（2026-12-14 老板「要」「确认没问题就改」）—— 不连库的那半：页面接线、下载函数、真模板生成。
 *
 * 为什么有这个功能：每个客户一份的派送单原来只有尾端派送建了派送单才能导，尾端派送又只收已到泰国仓的货，
 * 客服想提前准备只能先把柜子推到「已到仓」。
 * 现在装柜管理里按客户导：什么状态都能导、只生成文件、不改状态不写轨迹；跟尾端派送「导出该客户派送单」同一个模板。
 * 后端那半（只给这个柜这个客户的货、抹柜号、收货人规矩、别家公司拿不到）在 test-container-customer-export-db.ts。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
// jszip 只装在 apps/web 下（前端依赖），根目录没有 —— 跟 test-lastmile-export.ts 一样走相对路径引
import JSZip from "../apps/web/node_modules/jszip";
import * as XLSX from "../apps/web/node_modules/xlsx";
import { sanitizeReceiptRemark } from "../apps/api/src/modules/core/client-privacy";
import { beijingToday } from "../apps/web/src/modules/shared/beijing-date";
import { buildLastmileTemplateWorkbook, downloadContainerCustomerWorkbook, type LastmileExportData } from "../apps/web/src/modules/lastmile/exportDispatchWorkbooks";
import { LOADING_ZH } from "../apps/web/src/modules/staff-i18n/messages/container-loading";

let pass = 0;
let failCount = 0;
const cases: Array<[string, () => void | Promise<void>]> = [];
const check = (name: string, fn: () => void | Promise<void>) => cases.push([name, fn]);
const read = (p: string) => fs.readFileSync(p, "utf8");

const page = read("apps/web/src/app/staff/container-loading/page.tsx");
const api = read("apps/api/src/modules/loading-manifests/routes.ts");

check("A1 装柜管理有「按客户导出派送单」按钮：在「导出整柜派送清单」旁边，空柜点不了，点了展开 / 收起客户列表", () => {
  // 第 106 轮起界面文字走员工端词条（中文那份照抄原话）：按词条键找，再核中文原话没变
  const at = page.indexOf('{exportingContainerId === detail.id ? t("clExporting") : t("clExportContainer")}');
  const btn = page.indexOf('{t("clCustomerExport")}\n', at);
  assert.equal(LOADING_ZH.clExporting, "导出中…");
  assert.equal(LOADING_ZH.clExportContainer, "导出整柜派送清单");
  assert.equal(LOADING_ZH.clCustomerExport, "按客户导出派送单");
  assert.ok(at > 0 && btn > at && btn - at < 1500, "按钮要紧挨着整柜清单那个");
  const block = page.slice(at, btn);
  assert.match(block, /disabled=\{detail\.bills\.length === 0\}/);
  assert.match(block, /aria-expanded=\{customerExportOpen\}/);
  assert.match(block, /onClick=\{\(\) => setCustomerExportOpen\(\(v\) => !v\)\}/);
});

check("A2 客户列表按「已装运单」算：每个唛头几票几件；没挂唛头的那几票不能导；换了柜子列表收起来", () => {
  assert.match(page, /for \(const b of detail\?\.bills \?\? \[\]\) \{\s*const clientId = b\.clientId\?\.trim\(\) \?\? "";/);
  assert.match(page, /row\.bills \+= 1;\s*row\.pieces \+= Number\(b\.loadedPieces\) \|\| 0;/);
  assert.match(page, /useEffect\(\(\) => \{ setCustomerExportOpen\(false\); \}, \[detail\?\.id\]\);/);
  assert.match(page, /disabled=\{noMark \|\| !!exportingCustomerKey\}/);
  assert.match(page, /\{customerExportOpen && detail\.bills\.length > 0 && \(/);
});

check("A3 点「导出派送单」调的是按客户导出那个下载函数（这个柜、这个唛头），失败报出来、按钮会恢复", () => {
  assert.match(page, /import \{ downloadContainerCustomerWorkbook, downloadContainerDispatchWorkbook \} from "\.\.\/\.\.\/\.\.\/modules\/lastmile\/exportDispatchWorkbooks";/);
  const fn = page.slice(page.indexOf("const handleExportCustomer = async (clientId: string) => {"));
  assert.match(fn, /await downloadContainerCustomerWorkbook\(containerId, clientId, task\.signal\);/);
  assert.match(fn, /if \(!task\.signal\.aborted\) setError\(/);
  assert.match(fn, /if \(customerExportRef\.current === task && !task\.signal\.aborted\) \{\s*customerExportRef\.current = null;\s*setExportingCustomerKey\(""\);/);
  assert.match(page, /onClick=\{\(\) => void handleExportCustomer\(c\.clientId\)\}/);
  const select = page.slice(page.indexOf("const selectManifest ="), page.indexOf("const detailGate ="));
  assert.match(select, /cancelCustomerExport\(\);/);
  assert.match(page, /cancelCustomerExport\(\); setPhoneShowDetail\(false\);/);
});

// 只替换网络和浏览器的下载动作，真跑解析、模板生成、文件命名和取消判断。
async function tryDownload(data: LastmileExportData, cancelAtTemplate = false) {
  const task = new AbortController();
  const originalFetch = globalThis.fetch;
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const files: string[] = [];
  const anchor = { href: "", download: "", click() { files.push(this.download); }, remove() {} };
  Object.defineProperty(globalThis, "document", {
    configurable: true, value: { createElement: () => anchor, body: { appendChild() {} } },
  });
  const seen: string[] = [];
  globalThis.fetch = async (input, init) => {
    assert.equal(init?.signal, task.signal);
    const url = new URL(String(input), "http://localhost");
    seen.push(url.pathname);
    if (url.pathname === "/templates/lastmile/customer-receipt-template.xlsx") {
      // 模拟切柜时网络恰好已返回，浏览器仍会继续处理拿到的字节。
      if (cancelAtTemplate) task.abort();
      return new Response(fs.readFileSync(CUSTOMER_TEMPLATE));
    }
    assert.equal(url.pathname, "/staff/loading-manifests/customer-export-data");
    assert.equal(url.searchParams.get("id"), "c+ce/1");
    assert.equal(url.searchParams.get("clientId"), "ZZT-0001");
    return Response.json({ code: "OK", data });
  };
  try {
    await downloadContainerCustomerWorkbook("c+ce/1", "ZZT-0001", task.signal);
    assert.equal(seen.length, 2);
    return files;
  } finally {
    globalThis.fetch = originalFetch;
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
}

check("B1 真跑下载：用客户签收单模板，文件名只带唛头和北京日期", async () => {
  assert.deepEqual(await tryDownload(customerData()), ["ZZT-0001_客户派送签收单_" + beijingToday() + ".xlsx"]);
});

check("B2 整柜、夹带柜号、别家、多家、空单都不能下发", async () => {
  const client = customerData().customers[0];
  const nested = customerData();
  nested.customers[0].shipments[0].containerNos = ["ZZCU0001111"];
  for (const data of [
    customerData({ scope: "container" }), customerData({ containerId: "id" }), customerData({ containerNo: "ZZCU0001111" }),
    customerData({ containerNos: ["ZZCU0001111"] }), nested, customerData({ customers: [client, client] }),
    customerData({ customers: [{ ...client, clientId: "OTHER" }] }), customerData({ customers: [{ ...client, shipments: [] }] }),
  ]) await assert.rejects(tryDownload(data), /不是这个客户/);
});

check("B3 下载前切柜，已返回的模板不能触发下载", async () => {
  assert.deepEqual(await tryDownload(customerData(), true), []);
});

check("C1 后台新接口：员工 / 管理员能用、只认本公司的柜、柜号全置空、备注抹柜号、派送信息留空、只读", () => {
  const at = api.indexOf('app.get("/staff/loading-manifests/customer-export-data"');
  assert.ok(at > 0, "没有新接口");
  const h = api.slice(at, api.indexOf("\n  });\n", at));
  assert.match(h, /requireRole\(req, res, \["staff", "admin"\]\)/);
  // 12-30 没分柜不显示 -1 第二批：柜里的货和家底放进只读快照里读（同一个时刻，Codex 审查第 3 轮），所以多传一个快照的 tx
  assert.match(h, /loadContainerForExport\(id, auth\.companyId, clientId, tx\)/);
  assert.match(h, /container\.items\.filter\(\(item\) => item\.shipment\.order\?\.clientId === clientId\)/);
  assert.match(h, /companyContainerNosForMasking\(auth\.companyId, \[clientId\], \[container\.containerNo\]\)/);
  assert.match(h, /remark: sanitizeReceiptRemark\(String\(shipment\.remark \?\? ""\), maskContainerNos\),\s*containerNos: \[\],/);
  for (const k of ["containerId", "containerNo", "containerType", "origin", "destination", "carrierInfo", "deliveryNo", "carrierName", "driverName", "licensePlate", "phoneNumber", "deliveryDate", "status"]) {
    assert.match(h, new RegExp(`\\n      ${k}: "",`), `${k} 要置空`);
  }
  assert.match(h, /scope: "customer",/);
  assert.match(h, /containerNos: \[\],\s*customers,/);
  assert.doesNotMatch(h, /\.(update|create|delete|upsert)\w*\(/, "这个接口只许读");
});

check("C2 整柜清单接口照旧：同一个查询、同一段算数，把柜里全部的货传进去（12-14 只是挪到共用函数，没改内容；12-30 每票多给显示号）", () => {
  const at = api.indexOf('app.get("/staff/loading-manifests/export-data"');
  const h = api.slice(at, api.indexOf("\n  });\n", at));
  assert.match(h, /const container = await loadContainerForExport\(id, auth\.companyId, undefined, tx\);/);
  // 12-30 没分柜不显示 -1 第二批：清单那一格印显示号，所以先算好再补一个字段，传进去的货、算数一样没变
  assert.match(h, /const base = buildContainerExportPayload\(container, container\.items\);/);
  assert.match(h, /displayTrackingNo: displayNos\.get\(String\(shipment\.trackingNo\)\) \?\? shipment\.trackingNo,/);
  assert.match(api, /function buildContainerExportPayload\(\s*container: ContainerForExport,\s*items: ContainerForExport\["items"\],\s*scope: "container" \| "customer" = "container"/);
  assert.match(api, /for \(const item of items\) \{/);
  assert.match(api, /scope: "container",\n    carrierName: "",/);
});

// ── 真模板生成：按客户导出的数据长什么样，就拿什么样的数据喂客户签收单模板 ──
const CUSTOMER_TEMPLATE = path.join(__dirname, "..", "apps", "web", "public", "templates", "lastmile", "customer-receipt-template.xlsx");
function customerData(extra: Partial<LastmileExportData> = {}): LastmileExportData {
  const ship = (no: string, pieces: number, remark: string) => ({
    lastmileOrderId: `item_${no}`, trackingNo: no, parentTrackingNo: no.replace(/-\d+$/, ""), itemName: "卡箍 / 水带", packageCount: pieces,
    packageUnit: "box", weightKg: 120.5, volumeM3: 1.234, lengthCm: 60, widthCm: 40, heightCm: 30, remark, status: "customsTH",
    containerNos: [] as string[], receiverName: "", receiverPhone: "0812345678", receiverAddress: "曼谷某路 9 号", products: [],
  });
  return {
    containerId: "", containerNo: "", containerType: "", origin: "", destination: "", carrierInfo: "", deliveryNo: "", scope: "customer",
    carrierName: "", driverName: "", licensePlate: "", phoneNumber: "", deliveryDate: "", status: "", customerCount: 1, shipmentCount: 2,
    signedCount: 0, totalPackageCount: 52, totalVolumeM3: 2.468, totalWeightKg: 241, containerNos: [],
    customers: [{ clientId: "ZZT-0001", contactName: "", contactPhone: "0812345678", address: "曼谷某路 9 号", addressLabel: "",
      shipments: [ship("ZT0000001-2", 30, "柜号已隐藏 已到港"), ship("ZT0000002-1", 22, "")] }],
    generatedAt: "2026-12-14T08:00:00.000Z",
    ...extra,
  } as LastmileExportData;
}
async function workbookText(data: LastmileExportData): Promise<string> {
  const bytes = await buildLastmileTemplateWorkbook(data, fs.readFileSync(CUSTOMER_TEMPLATE));
  const zip = await JSZip.loadAsync(bytes);
  const parts = await Promise.all(Object.values(zip.files).filter((f) => !f.dir && f.name.endsWith(".xml")).map((f) => f.async("string")));
  return parts.join("\n");
}

check("D1 按客户导出的数据喂客户签收单模板：生成得出来，唛头、两票运单号、备注都在", async () => {
  const text = await workbookText(customerData());
  for (const want of ["ZZT-0001", "ZT0000001-2", "ZT0000002-1", "柜号已隐藏 已到港"]) assert.ok(text.includes(want), `表里找不到 ${want}`);
});

check("D2 客户签收单模板本身就不印柜号：就算数据里带了柜号（万一后台漏置空），表里也找不到", async () => {
  const leaky = customerData({ containerNo: "ZZCU5557777", containerNos: ["ZZCU5557777"] });
  leaky.customers[0]!.shipments = leaky.customers[0]!.shipments.map((s) => ({ ...s, containerNos: ["ZZCU5557777"] }));
  const text = await workbookText(leaky);
  assert.ok(!text.includes("ZZCU5557777"), "客户签收单里印出了柜号");
});

check("D3 逐格读回：两地址各出中泰两页，收货信息和件数不串，未知方数明细和合计留空", async () => {
  const data = customerData();
  const [a, b] = data.customers[0].shipments;
  Object.assign(a, { receiverAddress: "清迈 1 号", receiverName: "清迈收件人", receiverPhone: "0811111111", volumeM3: null });
  Object.assign(b, { receiverName: "曼谷收件人", receiverPhone: "0822222222" });
  const nos = ["L2608210909", "CN-TH-123.456"];
  a.remark = sanitizeReceiptRemark("随柜 L26 0821\u30000909 先电话", nos);
  b.remark = sanitizeReceiptRemark("柜号：MSKU 123 456 7，CN-TH-12 3.456 次日送", nos);
  const bytes = await buildLastmileTemplateWorkbook(data, fs.readFileSync(CUSTOMER_TEMPLATE));
  const wb = XLSX.read(bytes, { type: "array" });
  assert.equal(wb.SheetNames.length, 4);
  const [cn1, cn2, th1, th2] = wb.SheetNames.map((name) => wb.Sheets[name]);
  for (const [cn, th, ship, note] of [[cn1, th1, a, "先电话"], [cn2, th2, b, "次日送"]] as const) {
    for (const sheet of [cn, th]) {
      assert.equal(sheet.C3.v, "ZZT-0001");
      assert.equal(sheet.C4.v, ship.receiverAddress);
    }
    assert.equal(cn.C6.v, ship.trackingNo);
    assert.equal(cn.H3.v, ship.receiverPhone);
    assert.equal(th.I3.v, ship.receiverPhone);
    assert.equal(th.E31.v, ship.receiverName);
    for (const cell of [cn.E6, cn.E16, th.E8, th.E28]) assert.equal(cell.v, ship.packageCount);
    for (const cell of [cn.F6, cn.F16, th.F8, th.F28]) {
      if (ship.volumeM3 === null) assert.ok(cell?.v == null || cell.v === "");
      else assert.equal(cell.v, ship.volumeM3);
    }
    for (const cell of [cn.H6, th.I8]) {
      assert.ok(cell.v.includes(note));
      assert.match(cell.v, /柜号已隐藏/);
    }
    for (const cell of [cn.G18, cn.G19, th.B31]) assert.ok(cell?.v == null || cell.v === "");
  }
  const zip = await JSZip.loadAsync(bytes);
  for (const file of Object.values(zip.files)) {
    if (file.name.endsWith(".xml")) assert.doesNotMatch((await file.async("string")).replace(/\s/g, ""), /L2608210909|MSKU1234567|CN-TH-123\.456/i);
  }
});

check("D4 同前缀长号优先、正则特殊字符、未知标注、普通运单号与电话", () => {
  const nos = ["L2608", "L2608210909", "CN.A+(B)"];
  assert.equal(sanitizeReceiptRemark("L26 0821 0909 或 CN.A+ (B) 先电话 08 123", nos), "柜号已隐藏 或 柜号已隐藏 先电话 08 123");
  assert.equal(sanitizeReceiptRemark("柜号: 未登记 123，送到 2 楼", nos), "柜号（不对外显示），送到 2 楼");
  assert.equal(sanitizeReceiptRemark("YW12345 货到联系 08 123、CNxA+(B)", nos), "YW12345 货到联系 08 123、CNxA+(B)");
  const short = ["A12", "123", "L26\u200E08210909"];
  assert.equal(sanitizeReceiptRemark("随柜 A 12，L2608210909", short), "随柜 柜号已隐藏，柜号已隐藏");
  assert.equal(sanitizeReceiptRemark("装入柜子 A 12（分装 3件）", short), "已装柜（分装 3件）");
  assert.equal(sanitizeReceiptRemark("柜号 123，CAB-A1234 电话 08 123", short), "柜号 柜号已隐藏，CAB-A1234 电话 08 123");
});

check("D5 短数字柜号识别前后语境，保留同号的件数、电话、运单号和柜台地址", () => {
  const nos = ["1", "12", "123"];
  const mask = (note: string) => sanitizeReceiptRemark(note, nos);
  assert.equal(mask("123号柜已到港，先电话"), "柜号已隐藏已到港，先电话");
  assert.equal(mask("请先卸123号柜，到港来电"), "请先卸柜号已隐藏，到港来电");
  assert.equal(mask("柜号是123，柜号 为 12，1 号柜"), "柜号已隐藏，柜号已隐藏，柜号已隐藏");
  assert.equal(mask("1\u200B2\u30003 号 柜，随123柜到港"), "柜号已隐藏，随柜号已隐藏到港");
  assert.equal(mask("123柜已到，柜号是 1 2 3"), "柜号已隐藏已到，柜号已隐藏");
  assert.equal(mask("电话 08 123 柜号是12"), "电话 08 123 柜号已隐藏");
  assert.equal(mask("柜号是123 柜里易碎，柜号 12 柜内有货"), "柜号已隐藏 柜里易碎，柜号 柜号已隐藏 柜内有货");
  assert.equal(sanitizeReceiptRemark("A12 柜里易碎，A12柜型待确认", ["A12"]), "柜号已隐藏 柜里易碎，柜号已隐藏柜型待确认");
  for (const text of [
    "共123件，电话 08 123，运单 YW123、YW-123、123A，123号柜台领取",
    "共123柜，送至123号，电话 08 123 柜号待定",
    "123柜型待核实，123号柜台，123 柜台取货",
    "柜号是1234，9123号柜，12345箱",
  ]) assert.equal(mask(text), text);
});

check("D6 已登记的数字短柜号不进中泰签收单，两页都保留派送说明和电话", async () => {
  const data = customerData();
  const [a, b] = data.customers[0].shipments;
  a.remark = sanitizeReceiptRemark("123号柜，明天送", ["123"]);
  b.remark = sanitizeReceiptRemark("柜号是123，先电话 08 123", ["123"]);
  const bytes = await buildLastmileTemplateWorkbook(data, fs.readFileSync(CUSTOMER_TEMPLATE));
  const wb = XLSX.read(bytes, { type: "array" });
  assert.equal(wb.SheetNames.length, 2);
  const [cn, th] = wb.SheetNames.map((name) => wb.Sheets[name]);
  for (const cell of [cn.H6, th.I8]) assert.equal(cell.v, "柜号已隐藏，明天送");
  for (const cell of [cn.H7, th.I9]) assert.equal(cell.v, "柜号已隐藏，先电话 08 123");
});

check("D7 无空格时先遮完整长号，中泰两页都不能留下长号的前缀或尾巴", async () => {
  const data = customerData();
  const [a, b] = data.customers[0].shipments;
  const nos = ["123", "123-456", "DEMO-123"];
  a.remark = sanitizeReceiptRemark("柜号是123-456，明天送", nos);
  b.remark = sanitizeReceiptRemark("随DEMO-123号柜到港", nos);
  const bytes = await buildLastmileTemplateWorkbook(data, fs.readFileSync(CUSTOMER_TEMPLATE));
  const wb = XLSX.read(bytes, { type: "array" });
  const [cn, th] = wb.SheetNames.map((name) => wb.Sheets[name]);
  for (const cell of [cn.H6, th.I8]) assert.equal(cell.v, "柜号是柜号已隐藏，明天送");
  for (const cell of [cn.H7, th.I9]) assert.equal(cell.v, "随柜号已隐藏号柜到港");
});

check("D8 柜号与地址、数量相邻：不把另一字段的字或数字拼进柜号", () => {
  const nos = ["1", "12", "123", "1234"];
  assert.equal(sanitizeReceiptRemark("地址123号 柜号是12", nos), "地址123号 柜号已隐藏");
  assert.equal(sanitizeReceiptRemark("柜号是12 3件，明天送", nos), "柜号已隐藏 3件，明天送");
  assert.equal(sanitizeReceiptRemark("柜号为1 23箱，电话 08 123", nos), "柜号已隐藏 23箱，电话 08 123");
  assert.equal(sanitizeReceiptRemark("柜号是123 4件", nos), "柜号已隐藏 4件");
  assert.equal(sanitizeReceiptRemark("柜号：12 3件，随柜 1 23箱", nos), "柜号已隐藏 3件，随柜 柜号已隐藏 23箱");
  assert.equal(sanitizeReceiptRemark("柜号是1 2 3，先电话", nos), "柜号已隐藏，先电话");
  assert.equal(sanitizeReceiptRemark("柜号是12 3件，明天送", ["123"]), "柜号是12 3件，明天送");
  assert.equal(sanitizeReceiptRemark("柜号为12 34箱", ["1234", "1"]), "柜号为12 34箱");
  for (const unit of ["箱", "袋", "件", "个", "包", "托", "台"]) {
    const raw = "柜号是12 3" + unit + "，明天送";
    assert.equal(sanitizeReceiptRemark(raw, ["12", "123"]), "柜号已隐藏 3" + unit + "，明天送");
    assert.equal(sanitizeReceiptRemark(raw, ["123"]), raw);
  }
});

check("D9 并列短号共用标注，遇到数量、电话或说明不能继续遮", () => {
  const mask = (note: string) => sanitizeReceiptRemark(note, ["1", "12", "123", "A12", "123-456"]);
  assert.equal(mask("柜号是123、12，明天送"), "柜号已隐藏、柜号已隐藏，明天送");
  assert.equal(mask("柜号为123、 1 2、1，明天送"), "柜号已隐藏、 柜号已隐藏、柜号已隐藏，明天送");
  assert.equal(mask("柜号是123-456、12，明天送"), "柜号是柜号已隐藏、柜号已隐藏，明天送");
  assert.equal(mask("柜号是123、12件，电话 08 123"), "柜号已隐藏、12件，电话 08 123");
  assert.equal(mask("柜号是123、12 3件，明天送"), "柜号已隐藏、柜号已隐藏 3件，明天送");
  assert.equal(mask("柜号是123、先电话、12，12箱"), "柜号已隐藏、先电话、12，12箱");
  assert.equal(mask("货号123、12，123件"), "货号123、12，123件");
  assert.equal(mask("柜号是99、12，先电话"), "柜号是99、柜号已隐藏，先电话");
  assert.equal(mask("柜号是123、99件、12，先电话"), "柜号已隐藏、99件、12，先电话");
  assert.equal(mask("柜号是123、TEL、12，先电话"), "柜号已隐藏、TEL、12，先电话");
  assert.equal(mask("柜号是123、12 明天送"), "柜号已隐藏、柜号已隐藏 明天送");
  assert.equal(mask("柜号是123、12 件，明天送"), "柜号已隐藏、12 件，明天送");
});

check("D10 并列项中夹着未登记的数字：只遮已登记号码，读回中泰两页", async () => {
  const data = customerData();
  const [a, b] = data.customers[0].shipments;
  const nos = ["123", "12"];
  a.remark = sanitizeReceiptRemark("柜号是123、99、12，明天送", nos);
  b.remark = sanitizeReceiptRemark("柜号为99、12、123件，电话 08 123", nos);
  const bytes = await buildLastmileTemplateWorkbook(data, fs.readFileSync(CUSTOMER_TEMPLATE));
  const wb = XLSX.read(bytes, { type: "array" });
  const [cn, th] = wb.SheetNames.map((name) => wb.Sheets[name]);
  for (const cell of [cn.H6, th.I8]) assert.equal(cell.v, "柜号已隐藏、99、柜号已隐藏，明天送");
  for (const cell of [cn.H7, th.I9]) assert.equal(cell.v, "柜号为99、柜号已隐藏、123件，电话 08 123");
});

check("D11 整个运单号不在遮盖名单里时，不截取其中的短数字；另一个真正的柜号仍遮", () => {
  for (const tracking of ["YW-123", "YW_123", "YW.123", "YW/123", "123-1"]) {
    const note = "随" + tracking + "号柜到港，柜号是123";
    assert.equal(sanitizeReceiptRemark(note, ["1", "123"]), "随" + tracking + "号柜到港，柜号已隐藏");
  }
  assert.equal(sanitizeReceiptRemark("随YW-123号柜到港", ["123", "YW-123"]), "随柜号已隐藏号柜到港");
  assert.equal(sanitizeReceiptRemark("柜号A12/B34", ["A12", "B34"]), "柜号柜号已隐藏/柜号已隐藏");
  assert.equal(sanitizeReceiptRemark("柜号是123-1，先电话", ["1", "123"]), "柜号是123-1，先电话");
  assert.equal(sanitizeReceiptRemark("柜号是123+456，明天送", ["123", "123+456"]), "柜号是柜号已隐藏，明天送");
  for (const tracking of ["YW- 123", "YW -123", "YW \u3000- 1 23", "YW\u200B-\t123"]) {
    const note = "随" + tracking + "号柜到港，柜号是123";
    assert.equal(sanitizeReceiptRemark(note, ["123"]), "随" + tracking.replace(/\u200B/g, "") + "号柜到港，柜号已隐藏");
  }
  assert.equal(sanitizeReceiptRemark("柜号是123 - 1，先电话", ["1", "123"]), "柜号是123 - 1，先电话");
  assert.equal(sanitizeReceiptRemark("柜号是123 - 3件，柜号为12. 4袋", ["123", "12"]), "柜号已隐藏 - 3件，柜号已隐藏. 4袋");
});

async function main() {
  for (const [name, fn] of cases) {
    try { await fn(); pass++; console.log(`✅ ${name}`); }
    catch (e) { failCount++; console.log(`❌ ${name}\n   ${e instanceof Error ? e.message.split("\n").slice(0, 6).join("\n   ") : String(e)}`); }
  }
  console.log(`\n共 ${pass + failCount} 项，通过 ${pass}，失败 ${failCount}`);
  if (failCount > 0) process.exit(1);
}
void main();
