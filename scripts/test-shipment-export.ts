/**
 * 运单导出：条件、口径、客户端那份的列（2026-09-23）。
 *
 * 老板 2026-09-23 原话：「客户端没有运单导出的功能，管理员端的导出也不能光选择日期，还要拥有那些搜索、筛选应该有的条件」。
 * 逐轮确认的结果：
 *   · 导出弹窗有自己的一套条件，打开时把列表上已经筛好的带进来，可以改、可以清空（老板回「行」）；
 *   · 日期按**到仓日期**（老板选 A）；
 *   · 客户端那份的列 = 管理员那套**去掉柜号**（老板：「1:去掉柜号」「3:对，除了柜号，其他一样」）；
 *   · 超管 / 员工 / 代理 / 客户四个端一起改（老板：「4:一起」）。
 *
 * 这份测试盯三件事（读源码 + 直接调真函数，不连库、不起服务）：
 *   ① 列表和导出用的是**同一份**判断（modules/shipment/export-filter.ts），别哪天改一边忘一边；
 *   ② 判断本身的口径（包含 / 相等 / 日期范围、三端各自的到仓日期和国内单号口径）；
 *   ③ 客户端导出的列跟管理员一致、**没有柜号**，四个端的弹窗都真的挂了条件组件。
 * 用法：npm run test:shipment-export
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatBeijingTimeShort } from "../apps/web/src/modules/staff/utils";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const root = process.cwd();
const read = (p: string): string => readFileSync(path.join(root, p), "utf-8");

/** 把一个 .ts 模块编译出来直接调（跟 test-shipment-list-display 同一套办法） */
function loadModule(rel: string): Record<string, any> {
  const filename = path.resolve(root, rel);
  const output = ts.transpileModule(readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const moduleObject = { exports: {} as Record<string, any> };
  vm.runInNewContext("(function(exports,require,module){" + output + "\n})", { console }, { filename })(
    moduleObject.exports,
    createRequire(filename),
    moduleObject,
  );
  return moduleObject.exports;
}

/** 从一个文件里只抽出一个顶层函数编译来调（那个文件的 import 在测试里加载不了时用，比如 services/agent-api.ts 引了 core-api） */
function loadFunction(rel: string, name: string): (...args: any[]) => any {
  const sf = ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let text = "";
  sf.forEachChild((node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) text = node.getText(sf).replace(/^export\s+/, "");
  });
  assert.ok(text, `${rel} 里找不到函数 ${name}`);
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return vm.runInNewContext(`${js}\n${name}`, {});
}

const filter = loadModule("apps/web/src/modules/shipment/export-filter.ts");
const {
  EMPTY_SHIPMENT_FILTER, matchesShipmentFilter, mergeDateFrom, mergeDateTo, shipmentFilterDateInvalid,
  adminOrderFilterRow, staffShipmentFilterRow, clientOrderFilterRow,
} = filter;

let failures = 0;
let total = 0; // 共几项现数（原来写死「12 项」，加一项就对不上 —— 2026-12-11）
function check(name: string, run: () => void): void {
  total++;
  try {
    run();
    console.log(`  ✅ ${name}`);
  } catch (e) {
    failures++;
    console.log(`  ❌ ${name}\n     ${(e instanceof Error ? e.message : String(e)).split("\n").join("\n     ")}`);
  }
}
const cond = (patch: Record<string, string>) => ({ ...EMPTY_SHIPMENT_FILTER, ...patch });

const adminOrder = {
  id: "o1", trackingNo: "SZ260900123", domesticTrackingNo: "SF0001", clientName: "杨先", clientId: "XHH6700",
  warehouseId: "wh_yiwu_01", batchNo: "L2609", itemName: "鞋",
  products: [{ itemName: "鞋", sortOrder: 0, domesticTrackingNo: "SF0002" }, { itemName: "帽", sortOrder: 1 }],
  packageCount: 12, productQuantity: 120, weightKg: 88, volumeM3: 1.5,
  shipDate: "2026-09-10", createdAt: "2026-09-12T03:00:00.000Z", currentStatus: "inWarehouseCN",
  containerNo: "SEKU1234567", transportMode: "sea", receiverAddressTh: "曼谷某路 9 号", receivableAmountCny: 120.5,
};

console.log("运单导出（条件 + 客户端那份）");

check("1) 空条件放行所有单；日期反了的判断；两组日期合成一组取交集", () => {
  assert.equal(matchesShipmentFilter(adminOrderFilterRow(adminOrder), EMPTY_SHIPMENT_FILTER), true);
  // 列表上「到仓日期」和「发货日期」两组筛的是同一个字段，带进弹窗时取交集：起始取晚的、截止取早的
  assert.equal(mergeDateFrom("2026-09-10", "2026-09-01"), "2026-09-10");
  assert.equal(mergeDateFrom("", "2026-09-01"), "2026-09-01");
  assert.equal(mergeDateFrom("2026-09-10", ""), "2026-09-10");
  assert.equal(mergeDateFrom("", ""), "");
  assert.equal(mergeDateTo("2026-09-30", "2026-09-20"), "2026-09-20");
  assert.equal(mergeDateTo("", "2026-09-20"), "2026-09-20");
  assert.equal(mergeDateTo("2026-09-30", ""), "2026-09-30");
  assert.equal(shipmentFilterDateInvalid(cond({ shipDateFrom: "2026-09-10", shipDateTo: "2026-09-01" })), true);
  assert.equal(shipmentFilterDateInvalid(cond({ arrivedAtFrom: "2026-09-10", arrivedAtTo: "2026-09-01" })), true);
  assert.equal(shipmentFilterDateInvalid(cond({ shipDateFrom: "2026-09-01", shipDateTo: "2026-09-10" })), false);
});

check("2) 文本条件是「包含」且不分大小写；仓库 / 状态 / 运输方式是「完全相等」", () => {
  const row = adminOrderFilterRow(adminOrder);
  assert.equal(matchesShipmentFilter(row, cond({ trackingNo: "sz2609" })), true, "运单号要能按一段搜、不分大小写");
  assert.equal(matchesShipmentFilter(row, cond({ trackingNo: " SZ260900123 " })), true, "前后空格要先去掉");
  assert.equal(matchesShipmentFilter(row, cond({ trackingNo: "SZ999" })), false);
  assert.equal(matchesShipmentFilter(row, cond({ clientName: "XHH6700" })), true, "唛头能搜");
  assert.equal(matchesShipmentFilter(row, cond({ clientName: "杨先" })), true, "客户名也能搜");
  assert.equal(matchesShipmentFilter(row, cond({ itemName: "帽" })), true, "品名要认全部产品名（2026-09-11 那条）");
  assert.equal(matchesShipmentFilter(row, cond({ warehouseId: "wh_yiwu_01" })), true);
  assert.equal(matchesShipmentFilter(row, cond({ warehouseId: "wh_guangzhou_01" })), false);
  assert.equal(matchesShipmentFilter(row, cond({ transportMode: "sea" })), true);
  assert.equal(matchesShipmentFilter(row, cond({ transportMode: "land" })), false);
  assert.equal(matchesShipmentFilter(row, cond({ logisticsStatus: "已入库" })), true, "状态下拉里选的是中文");
  assert.equal(matchesShipmentFilter(row, cond({ logisticsStatus: "派送完成" })), false);
});

check("3) 日期按到仓日期（老板 2026-09-23 选 A）：范围两头都算进去", () => {
  const row = adminOrderFilterRow(adminOrder); // 到仓 2026-09-10
  assert.equal(matchesShipmentFilter(row, cond({ shipDateFrom: "2026-09-10" })), true, "起始日当天要算进去");
  assert.equal(matchesShipmentFilter(row, cond({ shipDateTo: "2026-09-10" })), true, "截止日当天要算进去");
  assert.equal(matchesShipmentFilter(row, cond({ shipDateFrom: "2026-09-11" })), false);
  assert.equal(matchesShipmentFilter(row, cond({ shipDateTo: "2026-09-09" })), false);
  assert.equal(matchesShipmentFilter(row, cond({ shipDateFrom: "2026-09-01", shipDateTo: "2026-09-30" })), true);
});

check("4) 三个端各自的口径：到仓日期、国内单号、加收金额", () => {
  // 管理员端：没有到仓日期时退到建单日期（原来的写法）
  const noShipDate = adminOrderFilterRow({ ...adminOrder, shipDate: null });
  assert.equal(noShipDate.arrivedAt, "2026-09-12", "管理员端没到仓日期就用建单日期");
  assert.equal(noShipDate.shipDate, "", "但「到仓日期」那一格是空的，不拿建单日期冒充");
  // 2026-10-08 模拟数据测试：「待入库」的单没填到仓日期就是空 —— 建单日期是转待入库那天，不是货到仓那天（员工 / 代理端、超管导出都是「—」）
  const pending = adminOrderFilterRow({ ...adminOrder, shipDate: null, currentStatus: "pendingInbound" });
  assert.equal(pending.arrivedAt, "", "待入库没填到仓日期：筛选不能拿转单那天当到仓日期");
  assert.equal(matchesShipmentFilter(pending, cond({ arrivedAtFrom: "2026-09-12", arrivedAtTo: "2026-09-12" })), false);
  assert.equal(filter.adminArrivedDate({ shipDate: null, createdAt: "2026-09-12T03:00:00.000Z", currentStatus: "pendingInbound" }), "");
  assert.equal(filter.adminArrivedDate({ shipDate: null, createdAt: "2026-09-12T03:00:00.000Z", currentStatus: "inWarehouseCN" }), "2026-09-12");
  assert.equal(filter.adminArrivedDate({ shipDate: "2026-09-10", createdAt: "2026-09-12T03:00:00.000Z", currentStatus: "pendingInbound" }), "2026-09-10");
  // 员工端：产品行上的国内单号也要能搜到；加收金额按两位小数比
  const staffRow = staffShipmentFilterRow({ ...adminOrder, arrivedAt: "2026-09-08T00:00:00.000Z" });
  assert.equal(matchesShipmentFilter(staffRow, cond({ domesticTrackingNo: "SF0002" })), true, "员工端要能搜产品行的国内单号");
  assert.equal(staffRow.arrivedAt, "2026-09-08", "员工端到仓日期用 arrivedAt");
  assert.equal(matchesShipmentFilter(staffRow, cond({ receivableAmount: "120.50" })), true, "员工端加收金额是两位小数");
  // 管理员端原来不带产品行的国内单号（9-23 改导出时保持原样）；2026-10-18 全系统审查后超管导出带上了产品行的号，
  // 筛选也跟着认（Codex / dsh 第 1 轮：不然按导出里看得到的号筛不出来），跟员工端一样
  assert.equal(matchesShipmentFilter(adminOrderFilterRow(adminOrder), cond({ domesticTrackingNo: "SF0002" })), true, "超管端也要能搜产品行的国内单号");
});

check("5) 客户端：状态用客户那套说法；建单日期和到仓日期各管各的", () => {
  const row = clientOrderFilterRow(
    { ...adminOrder, createdAt: "2026-09-12T03:00:00.000Z", shipDate: "2026-09-10", currentStatus: "delivered" },
    { delivered: "已送达" },
  );
  assert.equal(row.logisticsStatus, "已送达", "客户端状态名要用传进来的那套");
  assert.equal(row.arrivedAt, "2026-09-12", "客户端那组日期筛的是建单日期");
  assert.equal(row.shipDate, "2026-09-10", "到仓日期另算");
  assert.equal(matchesShipmentFilter(row, cond({ arrivedAtFrom: "2026-09-12", shipDateTo: "2026-09-10" })), true);
  assert.equal(matchesShipmentFilter(row, cond({ arrivedAtFrom: "2026-09-13" })), false);
  assert.equal(row.containerNo, "", "客户看不到柜号，这一项恒为空");
  assert.equal(row.batchNo, "", "批次号同上");
});

check("5b) 客户端建单日期按北京时间那一天算，跟页面查询区一样（2026-12-11：原来取 UTC 前 10 位，北京时间 08:00 前建的单算成前一天）", () => {
  const rowAt = (createdAt: string | null) => clientOrderFilterRow({ ...adminOrder, createdAt, shipDate: "2026-12-05" }, {});
  // 北京 12-11 的 0 点整、6 点半（UTC 还是 12-10）、23:59 → 都算 11 号；北京 12-12 0 点 → 12 号
  assert.equal(rowAt("2026-12-10T22:30:00.000Z").arrivedAt, "2026-12-11", "北京早上 6 点半建的单算 11 号");
  assert.equal(rowAt("2026-12-10T16:00:00.000Z").arrivedAt, "2026-12-11", "北京 0 点整算当天");
  assert.equal(rowAt("2026-12-11T15:59:59.999Z").arrivedAt, "2026-12-11", "北京 23:59 还是当天");
  assert.equal(rowAt("2026-12-11T16:00:00.000Z").arrivedAt, "2026-12-12", "北京第二天 0 点算第二天");
  assert.equal(rowAt("2026-12-10T23:59:59.000Z").arrivedAt, "2026-12-11", "北京 07:59:59 还算当天（UTC 是前一天）");
  assert.equal(rowAt("2026-12-11T00:00:00.000Z").arrivedAt, "2026-12-11", "北京 08:00 整（UTC 当天 0 点）");
  assert.equal(rowAt("2026-12-11").arrivedAt, "2026-12-11", "本来就是纯日期的原样");
  assert.equal(rowAt(null).arrivedAt, "", "没有建单时间就是空");
  assert.equal(rowAt("").arrivedAt, "", "空串也是空");
  assert.equal(clientOrderFilterRow({ ...adminOrder, createdAt: undefined, shipDate: "2026-12-05" }, {}).arrivedAt, "", "没带这个字段也是空");
  assert.equal(rowAt("not-a-date-at-all").arrivedAt, "not-a-date", "认不出的跟原来一样取前 10 位（接口给的都是 toISOString() 带 Z 的，碰不到；dsh 12-11：用长于 10 位的串才钉得住）");
  // 导出弹窗按建单日期筛：选 11 号要导得出北京 11 号早上建的单，选 10 号导不出
  const night = rowAt("2026-12-10T22:30:00.000Z");
  assert.equal(matchesShipmentFilter(night, cond({ arrivedAtFrom: "2026-12-11", arrivedAtTo: "2026-12-11" })), true);
  assert.equal(matchesShipmentFilter(night, cond({ arrivedAtFrom: "2026-12-10", arrivedAtTo: "2026-12-10" })), false);
  // 没有建单时间的单：只填起始日期 → 排除；只填截止日期 → 放行（页面查询区那两句 "" < from / "" > to 也是这样）
  const noTime = clientOrderFilterRow({ ...adminOrder, createdAt: null, shipDate: "2026-12-05" }, {});
  assert.equal(matchesShipmentFilter(noTime, cond({ arrivedAtFrom: "2026-12-11" })), false);
  assert.equal(matchesShipmentFilter(noTime, cond({ arrivedAtTo: "2026-12-11" })), true);
  // 跟页面查询区同一个口径（dsh 12-11：连比较那两句、弹窗带日期那两句一起钉住，不只看有没有 beijingDate 那一行）
  const page = read("apps/web/src/app/client/page.tsx");
  assert.match(page, /const d = beijingDate\(item\.createdAt\);[^\n]*\n\s*if \(search\.arrivedDateFrom && d < search\.arrivedDateFrom\) return false;\n\s*if \(search\.arrivedDateTo && d > search\.arrivedDateTo\) return false;/, "页面查询区按北京日期、两头都算进去");
  assert.match(page, /arrivedAtFrom: search\.arrivedDateFrom,\s*arrivedAtTo: search\.arrivedDateTo,/, "打开导出弹窗时把查询区的建单日期带到弹窗的建单日期");
  assert.match(read("apps/web/src/modules/shipment/export-filter.ts"), /arrivedAt: beijingDate\(item\.createdAt\),/, "导出那份也按北京日期");
});

check("6) 列表和导出用同一份判断（四个端的页面都真的在调它）", () => {
  const adminPage = read("apps/web/src/app/admin/page.tsx");
  const staffPage = read("apps/web/src/app/staff/page.tsx");
  assert.match(adminPage, /filteredOrderList = useMemo\([\s\S]{0,400}matchesShipmentFilter\(adminOrderFilterRow\(item\), orderSearch\)/, "超管列表没走共用判断");
  assert.match(adminPage, /matchesShipmentFilter\(adminOrderFilterRow\(item\), exportFilter\)/, "超管导出没走共用判断");
  assert.match(staffPage, /filteredShipmentList = useMemo\([\s\S]{0,400}matchesShipmentFilter\(staffShipmentFilterRow\(item\), shipmentSearch\)/, "员工列表没走共用判断");
  assert.match(staffPage, /matchesShipmentFilter\(staffShipmentFilterRow\(item\), exportFilter\)/, "员工导出没走共用判断");
  assert.match(read("apps/web/src/app/client/page.tsx"), /matchesShipmentFilter\(clientOrderFilterRow\(item as any, CLIENT_STATUS_ZH_OVERRIDES\), exportFilter\)/, "客户导出没走共用判断");
  // 页面里不许再各写一套：老的那串逐字段比对不能回来
  for (const [who, src] of [["超管", adminPage], ["员工", staffPage]] as Array<[string, string]>) {
    assert.ok(!/if \(s\.trackingNo && !trackingNo\.includes/.test(src) && !/if \(trackingNoKeyword && !trackingNo\.includes/.test(src), `${who}页面里又出现了自己那份筛选判断`);
  }
});

check("7) 四个端的导出弹窗都挂了条件组件，而且不是只剩日期", () => {
  const pages: Array<[string, string]> = [
    ["超管", "apps/web/src/app/admin/page.tsx"],
    ["员工", "apps/web/src/app/staff/page.tsx"],
    ["客户", "apps/web/src/app/client/page.tsx"],
    ["代理", "apps/web/src/components/agent/AgentShipments.tsx"],
  ];
  for (const [who, file] of pages) {
    const src = read(file);
    assert.match(src, /<ExportConditionFields/, `${who}端导出弹窗没挂条件组件`);
    assert.match(src, /onOpen=\{prefillExport/, `${who}端打开弹窗时没把列表条件带进来`);
    assert.match(src, /onClear=\{/, `${who}端弹窗没有「清空条件」`);
    // 老的「只有两个日期框」的写法不许回来
    assert.ok(!/导出起始日期/.test(src), `${who}端还留着只有日期的老写法`);
  }
  // 常用条件里要有日期、状态、仓库、运输方式、客户、运单号这几样（超管 / 员工）
  for (const [who, file] of pages.slice(0, 2)) {
    const src = read(file);
    // 日期这一格必须绑 arrivedAt*：跟列表「到仓日期」同一个口径（没填到仓日期就退到建单日期），
    // 绑成 shipDate* 会把「列表查得到、导出却漏掉」那种坑带回来（2026-09-23 复核）
    for (const key of ["arrivedAtFrom", "arrivedAtTo", "logisticsStatus", "warehouseId", "transportMode", "clientName", "trackingNo"]) {
      assert.ok(new RegExp(`key: "${key}"`).test(src), `${who}端导出条件里少了 ${key}`);
    }
    for (const key of ["domesticTrackingNo", "itemName", "containerNo", "receivableAmount"]) {
      assert.ok(new RegExp(`key: "${key}"`).test(src), `${who}端「更多条件」里少了 ${key}`);
    }
    assert.match(src, /arrivedAtFrom: mergeDateFrom\(/, `${who}端带入列表日期时没取交集`);
    assert.match(src, /arrivedAtTo: mergeDateTo\(/, `${who}端带入列表日期时没取交集`);
  }
  // 四个端都要有「运单分组」，客户端也不例外（少了它客户切了页签导出还是全部，2026-09-23 复核）
  for (const [who, file] of pages) {
    const src = read(file);
    assert.ok(/key: "(group|statusGroup)"/.test(src), `${who}端导出条件里少了「运单分组」`);
  }
  assert.match(read("apps/web/src/app/client/page.tsx"),
    /fetchClientOrders\(exportGroup === "all" \? undefined : \{ statusGroup: exportGroup \}\)/,
    "客户端导出没按弹窗里的分组去拉数据");
});

check("8) 客户端导出的列 = 管理员那套去掉柜号（老板 2026-09-23：「除了柜号，其他一样」）", () => {
  const adminPage = read("apps/web/src/app/admin/page.tsx");
  const clientPage = read("apps/web/src/app/client/page.tsx");
  const columnsOf = (src: string, from: string) => {
    const start = src.indexOf(from);
    assert.ok(start > 0, `找不到导出那段：${from}`);
    const block = src.slice(start, src.indexOf("json_to_sheet", start));
    /* 一行里可能写了好几列（`运输方式: x, 国内单号: y, 柜号: z`），所以整段找「列名:」。
       冒号后**不许要求有空格**：写成 `柜号:o.batchNo` 一样是一列，以前的正则会漏掉它（2026-09-23 复核）。
       注释行先去掉，免得把注释里的「口径:」之类当成列名。 */
    const code = block.split("\n").filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join("\n");
    return [...code.matchAll(/(?:^|[\s,{])([\u4e00-\u9fa5A-Za-z0-9]+)\s*:/gm)].map((m) => m[1]);
  };
  const adminCols = columnsOf(adminPage, "const rows = source.map((o) => ({");
  const clientCols = columnsOf(clientPage, "const rows = matched.map((o: any) => ({");
  assert.ok(adminCols.includes("柜号"), "管理员那套本来就有柜号（口径变了这条测试要跟着改）");
  assert.ok(!clientCols.includes("柜号"), "客户导出里出现了柜号 —— 客户不能看柜号");
  assert.ok(!clientCols.includes("客户"), "客户那份把「客户」列改成了「唛头」，这里不该再有「客户」");
  /* 老板原话「除了柜号，其他一样」：两边**双向**比。
     只比「客户那份少没少」是不够的 —— 多出来的列同样是不一样（2026-09-23 复核）。 */
  const missing = adminCols.filter((c) => !["柜号", "客户"].includes(c) && !clientCols.includes(c));
  assert.deepEqual(missing, [], `客户导出少了这些列：${missing.join("、")}`);
  const extra = clientCols.filter((c) => c !== "唛头" && !adminCols.includes(c));
  assert.deepEqual(extra, [], `客户导出比管理员那套多了这些列：${extra.join("、")}`);
  assert.ok(clientCols.includes("唛头"), "客户导出要有唛头那一列");
  assert.ok(clientCols.includes("物流状态") && adminCols.includes("物流状态"), "两边都要有物流状态这一列");
  // 客户那份不许把内部字段带出去
  for (const bad of ["加收金额", "备注", "批次号", "操作人", "客户名"]) {
    assert.ok(!clientCols.includes(bad), `客户导出里出现了不该给的列：${bad}`);
  }
});

check("9) 代理端导出：条件走弹窗，照旧没有柜号那一列；能按仓库导、多一列「所属仓库」（2026-12-01）", () => {
  const src = read("apps/web/src/components/agent/AgentShipments.tsx");
  assert.match(src, /statusGroup: \(exportCond\.statusGroup/, "代理导出没用弹窗里的分组");
  assert.match(src, /dateFrom: exportCond\.dateFrom \|\| undefined/, "代理导出没用弹窗里的日期");
  assert.match(src, /trackingNo: exportCond\.trackingNo\.trim\(\) \|\| undefined/, "代理导出没用弹窗里的运单号");
  assert.ok(!/filtersForExport/.test(src), "代理导出还在用列表上的条件");
  assert.ok(!/柜号:/.test(src), "代理导出里出现了柜号");
  // 仓库：弹窗里能选、打开时带上列表选的仓、「清空条件」会清、真传给后端
  assert.match(src, /\{ key: "warehouseId", label: "仓库", type: "select", options: \[\{ value: "", label: "全部" \}, \.\.\.WAREHOUSE_OPTIONS\] \}/, "代理导出条件里少了仓库，或者「全部」那项跟正式那几端写得不一样");
  // 「跟正式的一样」：员工 / 管理员 / 客户导出弹窗的仓库那格都写「全部」（2026-12-01 dsh 审查）
  for (const file of ["apps/web/src/app/staff/page.tsx", "apps/web/src/app/admin/page.tsx", "apps/web/src/app/client/page.tsx"]) {
    assert.match(read(file), /key: "warehouseId", label: "仓库", type: "select", options: \[\{ value: "", label: "全部" \}/, `${file} 导出弹窗的仓库那格不是「全部」了，代理这边要跟着改`);
  }
  assert.match(src, /warehouseId: query\.warehouseId \?\? "",/, "打开导出弹窗时没把列表上选的仓库带进来");
  assert.match(src, /warehouseId: exportCond\.warehouseId \|\| undefined,/, "代理导出没用弹窗里的仓库");
  assert.match(src, /onClear=\{\(\) => \{[^}]*setExportCond\(\{[^}]*warehouseId: ""/, "导出弹窗「清空条件」没清仓库");
  const excel = src.slice(src.indexOf("function toExcelRow"), src.indexOf("export default function"));
  assert.match(excel, /所属仓库: o\.warehouseId \? warehouseLabelFromId\(o\.warehouseId\) : "-",\s*到仓日期:/, "导出要有「所属仓库」，放在到仓日期前面");
});

check("10) 代理运单列表能按仓库分（2026-12-01 老板：代理功能要跟正式的一样分仓库）：查询那排有仓库、清空条件清它、列表有一列仓库", () => {
  const src = read("apps/web/src/components/agent/AgentShipments.tsx");
  // 查询那排的仓库下拉：绑列表的查询条件，选了就查（跟「客户」下拉一个用法）
  assert.match(src, /<select style=\{input\} value=\{query\.warehouseId \?\? ""\} onChange=\{\(e\) => updateQuery\(\{ warehouseId: e\.target\.value \|\| undefined \}\)\}>\s*<option value="">全部仓库<\/option>/, "查询那排没有仓库下拉，或者没绑上查询条件");
  assert.match(src, /updateQuery\(\{ trackingNo: undefined, keyword: undefined, clientId: undefined, warehouseId: undefined, statusGroup: "all" \}\)/, "「清空条件」没把仓库清掉");
  assert.match(src, /query\.clientId \|\| query\.warehouseId \|\|/, "只按仓库筛出空列表时，提示应该是「请调整查询条件」");
  // 四个仓跟员工运单页那份一样（员工页以后加了仓，这里要跟着加）
  const idsOf = (text: string) => [...text.matchAll(/"(wh_[a-z0-9_]+)"/g)].map((m) => m[1]);
  const staff = read("apps/web/src/app/staff/page.tsx");
  const staffAt = staff.indexOf("const warehouseOptions = [");
  const agentAt = src.indexOf("const WAREHOUSE_OPTIONS");
  assert.ok(staffAt > 0 && agentAt > 0, "找不到两边的仓库选项");
  const staffBlock = staff.slice(staffAt, staff.indexOf("];", staffAt));
  const staffIds = idsOf(staffBlock);
  assert.equal(staffIds.length, 4, "员工页的仓库选项读错了");
  const agentIds = idsOf(src.slice(agentAt, src.indexOf(".map(", agentAt)));
  assert.deepEqual(agentIds, staffIds, "代理页的仓库选项跟员工运单页不一样");
  // 名字也要一样（dsh 审查第 2 轮：只比 id 时，员工页改了名或者新仓写了中文名，代理这边还是旧名 / 原样的 id）
  const staffPairs = [...staffBlock.matchAll(/\{ id: "(wh_[a-z0-9_]+)", label: "([^"]+)" \}/g)].map((m) => [m[1], m[2]]);
  assert.equal(staffPairs.length, 4, "员工页的仓库名字读错了");
  const labelOf = loadFunction("apps/web/src/modules/staff/utils.ts", "warehouseLabelFromId");
  assert.deepEqual(agentIds.map((id) => [id, labelOf(id)]), staffPairs, "代理页显示的仓库名字跟员工运单页不一样");
  // 列表：表头和数据行同一个位置（CLAUDE.md #10），仓库挨着到仓日期
  const thead = src.slice(src.indexOf("<thead>"), src.indexOf("</thead>"));
  const heads = [...thead.matchAll(/<th scope="col"[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
  const tbody = src.slice(src.indexOf("<tbody>"), src.indexOf("</tbody>"));
  const cells = tbody.slice(tbody.indexOf("<tr key"), tbody.indexOf("</tr>")).split("<td ").slice(1);
  assert.equal(cells.length, heads.length, `表头 ${heads.length} 列、数据行 ${cells.length} 格，对不上`);
  const at = heads.indexOf("仓库");
  assert.ok(at > 0, "列表没有「仓库」这一列");
  assert.equal(heads[at + 1], "到仓日期", "「仓库」要挨着放在「到仓日期」前面");
  assert.match(cells[at], /warehouseLabelFromId\(o\.warehouseId\)/, "「仓库」那一格显示的不是仓库");
  assert.match(cells[at + 1], /o\.shipDate/, "「到仓日期」那一格错位了");
});

check("11) 代理按订单上的仓筛、回包说明按哪个仓筛的；页面选了仓、后台没说（老版本）就不显示、不导出（2026-12-01 审查）", () => {
  const api = read("apps/api/src/modules/agent-portal/routes.ts");
  // 后端这几句不连库也钉住（连库那项 CI 只在 test-db 组跑，dsh 审查）
  assert.match(api, /\.\.\.\(filters\.warehouseId \? \{ warehouseId: filters\.warehouseId \} : \{\}\),/, "后端没按仓库筛");
  assert.match(api, /warehouseId: queryText\(req, "warehouseId", 40\),/, "后端没读仓库参数");
  const rows = api.slice(api.indexOf("export async function loadShipmentRows("), api.indexOf("export function readShipmentFilters"));
  assert.match(rows, /\n\s+warehouseId: true,/, "行里没选订单的仓");
  assert.match(rows, /warehouseId: o\.warehouseId,/, "行里的仓要取订单上的（跟客户运单页同一个字段），别换成运单的");
  // 列表、导出各钉一次（dsh 审查第 2 轮：只数总数，删了导出那句、列表里多抄一句照样是 2）
  const routeBlock = (start: string) => {
    const at = api.indexOf(start);
    assert.ok(at > 0, `找不到 ${start}`);
    const next = api.indexOf("\n  app.", at + start.length);
    return api.slice(at, next > at ? next : undefined);
  };
  assert.match(routeBlock('app.get("/agent/shipments", '), /appliedWarehouseId: filters\.warehouseId \?\? null/, "列表回包要说按哪个仓筛的");
  assert.match(routeBlock('app.get("/agent/shipments/export-data", '), /appliedWarehouseId: filters\.warehouseId \?\? null/, "导出回包要说按哪个仓筛的");
  // 判断「后台没按选的仓筛」的函数真跑一遍：字段不在（老后台）或者值对不上都算（审查第 3 轮加固：页面先按条件对过回包，比值不会误报）
  const stale = loadFunction("apps/web/src/services/agent-api.ts", "isStaleWarehouseBackend");
  assert.equal(stale(undefined, {}), false, "没选仓：老后台也照常显示");
  assert.equal(stale("", {}), false);
  assert.equal(stale(undefined, { appliedWarehouseId: null }), false);
  assert.equal(stale("wh_yiwu_01", null), false, "还没数据时不算");
  assert.equal(stale("wh_yiwu_01", undefined), false);
  assert.equal(stale("wh_yiwu_01", {}), true, "选了仓、回包没这个字段 = 老后台");
  assert.equal(stale("wh_yiwu_01", { items: [], total: 3 }), true);
  assert.equal(stale("wh_yiwu_01", { appliedWarehouseId: "wh_yiwu_01" }), false, "后台说按的就是这个仓：正常");
  assert.equal(stale("wh_yiwu_01", { appliedWarehouseId: null }), true, "选了仓、后台却说没筛：回来的是全部仓的");
  assert.equal(stale("wh_yiwu_01", { appliedWarehouseId: "wh_guangzhou_01" }), true, "选了义乌、后台说按的广州：不是这个仓的单");
  // 页面：列表和导出都用上了
  const page = read("apps/web/src/components/agent/AgentShipments.tsx");
  assert.match(page, /const staleBackend = isStaleWarehouseBackend\(query\.warehouseId, data\);/);
  assert.match(page, /const items = staleBackend \? \[\] : data\?\.items \?\? \[\];/, "老后台给的全部仓的单不许显示");
  assert.match(page, /\{staleBackend && !loading \? \(\s*<EmptyStateCard title="请刷新页面"/, "老后台时要叫刷新");
  assert.match(page, /\{data && !loading && !staleBackend && items\.length === 0 \?/, "老后台时别显示「没有运单」");
  const exp = page.slice(page.indexOf("const handleExport"), page.indexOf('const XLSX = await import("xlsx");'));
  assert.ok(exp.length > 0, "找不到导出那段");
  // 中间可以夹注释行
  assert.match(exp, /if \(isStaleWarehouseBackend\(exportCond\.warehouseId \|\| undefined, result\)\) \{\s*(?:\/\/[^\n]*\n\s*)*setExportFeedback\([^)]*刷新[^)]*\);\s*return;\s*\}/, "导出要先判老后台、不生成文件");
});

// 四个端运单导出的「创建时间 / 更新时间」写北京时间（2026-12-02 老板「要」：原来原样写接口时间串，比北京时间慢 8 小时）。
// 代理端在 test-agent-shipments-page-behavior.ts A7 真跑导出核值
check("四个端运单导出的创建 / 更新时间写北京时间", () => {
  assert.equal(formatBeijingTimeShort("2026-12-02T04:10:00.000Z", "-"), "2026-12-02 12:10", "没换成北京时间");
  assert.equal(formatBeijingTimeShort("2026-12-01T16:05:00.000Z", "-"), "2026-12-02 00:05", "过了北京半夜没算到第二天");
  assert.equal(formatBeijingTimeShort(undefined, "-"), "-", "空的要写「-」");
  const sites: Array<[string, string, string[]]> = [
    ["超管", "apps/web/src/app/admin/page.tsx", ['创建时间: formatBeijingTimeShort(o.createdAt, "-")', '更新时间: formatBeijingTimeShort(o.updatedAt, "-")']],
    // 员工那张表 2026-12-21 搬进 waybill-excel-export.ts（一种产品一行，「更新时间」是整票的、合并成一格）
    ["员工", "apps/web/src/modules/shipment/waybill-excel-export.ts", ['updatedAt: formatBeijingTimeShort(item.updatedAt, "-")', '{ key: "updatedAt", header: "更新时间"']],
    ["客户", "apps/web/src/app/client/page.tsx", ['创建时间: formatBeijingTimeShort(o.createdAt, "-")', '更新时间: formatBeijingTimeShort(o.updatedAt, "-")']],
    ["代理", "apps/web/src/components/agent/AgentShipments.tsx", ['创建时间: formatBeijingTimeShort(o.createdAt, "-")', '更新时间: formatBeijingTimeShort(o.updatedAt, "-")']],
  ];
  for (const [who, file, wants] of sites) {
    const src = read(file);
    for (const want of wants) assert.ok(src.includes(want), `${who}端导出的时间不是北京时间：少了 ${want}`);
    // 原样写时间串的写法一处都不许留（「创建时间 / 更新时间」后面直接跟 xx.createdAt / xx.updatedAt）
    assert.doesNotMatch(src, /(?:创建时间|更新时间): *[A-Za-z_]+\.(?:createdAt|updatedAt)\b/, `${who}端导出还有原样写接口时间串的列`);
    assert.doesNotMatch(src, /(?:createdAt|updatedAt): *[A-Za-z_]+\.(?:createdAt|updatedAt)\b/, `${who}端导出还有原样写接口时间串的列`);
  }
});

if (failures > 0) {
  console.log(`❌ 失败 ${failures} 项`);
  process.exit(1);
}
console.log(`✅ 运单导出：${total} 项全部通过`);
