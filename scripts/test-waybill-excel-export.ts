/**
 * 员工「运单管理 → 导出 Excel」（运单列表_日期.xlsx）的样子（2026-12-21 老板看了 11 月义乌仓导出来的表）：
 *   · 「不要这几列」：运单状态、收货地址、柜号、产品数量 —— 4 列都没了；
 *   · 「不需要客户名字，只要唛头就可以了」：原来的「归属用户」（客户名字）换成「唛头」，只写唛头，整张表不读客户名字；
 *   · 「一个运单不同的产品怎么分」→ 一种产品一行；「你把运单号那些合并成一格就好了，那些重复的信息」：
 *     整票的（运单号、唛头、加收金额、运输方式、总件数、总重量、总体积、计费体积、所属仓库、到仓日期、可编辑、更新时间）
 *   · 「发货时间」那列去掉（12-22：写的其实是到仓日期，跟「到仓日期」重复）；
 *     同一票几行合并成一格、值只写在第一行；产品自己的（品名、货型、件数、长宽高、单件重量、国内单号）一行写一行的；
 *   · 整票件数 / 重量 / 体积还是整票数（拆过柜的父单不是剩余量），计费体积照旧按低消补、读不到配置就不补；
 *   · 国内单号拆到每一行（两行号一样就各写各的），整票另有的真单号写在第一行、标「整票」（去重后跟原来那一格一个不少、一个不多）；
 *   · 产品行件数合计跟实收总件数对不上时，「总件数」那格有批注说以哪个为准；产品行品名空着只有第一行退回整票的品名，第二行以后写「-」；
 *   · 没有产品行的老单只出一行；
 *   · 真写一份 xlsx 读回来：合并的格子在、所有格子上下左右都居中（老板 12-21「全部都居中」）、国内单号是文字；
 *   · 员工页接上了、文件名照旧；超管那份没动。
 * 数据全是假的（唛头 ZZ- 开头）。不连库。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import ExcelJS from "../apps/web/node_modules/exceljs";
import { domesticNosLabel } from "../packages/shared-types/product-names";

/* 路径放变量里动态取：模块引了 .tsx（ShipmentTableGrid 的整票件数 / 重量 / 体积），测试脚本那份 tsconfig 没开 jsx（同 test-dims-check-export 的做法）。 */
const MODULE_PATH = "../apps/web/src/modules/shipment/waybill-excel-export";
type Cell = string | number;
type Sheet = { headers: string[]; widths: number[]; rows: Cell[][]; merges: Array<{ fromRow: number; toRow: number; col: number }>; notes: Array<{ row: number; col: number; text: string }>; waybills: number };
type ExportModule = {
  WAYBILL_EXCEL_COLUMNS: ReadonlyArray<{ key: string; header: string; level: "waybill" | "product"; width: number }>;
  buildWaybillExcelSheet: (items: ReadonlyArray<Record<string, unknown>>, minVolumeMap: Record<string, number> | null) => Sheet;
  writeWaybillExcel: (sheet: Sheet) => Promise<Uint8Array>;
};

const read = (rel: string) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const MIN = { sea: 0.5, land: 0.3 };
const HEADERS = [
  "运单号", "品名", "货型", "唛头", "加收金额", "运输方式", "总件数", "总重量", "总体积",
  "件数", "长cm", "宽cm", "高cm", "单件重量", "计费体积", "所属仓库", "国内单号", "到仓日期", "可编辑", "更新时间",
];
const WAYBILL_COLS = ["运单号", "唛头", "加收金额", "运输方式", "总件数", "总重量", "总体积", "计费体积", "所属仓库", "到仓日期", "可编辑", "更新时间"];
const col = (h: string) => HEADERS.indexOf(h);

function waybill(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    trackingNo: "ZZ-T001", itemName: "第一款", cargoType: "normal", clientName: "测试客户", clientId: "ZZ-0001",
    // shipDate 故意跟 arrivedAt 不一样：导出不该再读 shipDate（「发货时间」那列 12-22 去掉了），W2 里到仓日期要是 11-30
    receivableAmountCny: null, receivableCurrency: null, transportMode: "sea", shipDate: "2026-11-01", arrivedAt: "2026-11-30",
    packageCount: 10, totalPackageCount: 10, weightKg: 100, totalWeightKg: 100, volumeM3: 0.3, totalVolumeM3: 0.3,
    warehouseId: "wh_yiwu_01", domesticTrackingNo: "", orderId: "order-1", currentStatus: "inWarehouseCN",
    updatedAt: "2026-12-20T04:10:00.000Z", products: [],
    ...extra,
  };
}
const product = (extra: Record<string, unknown>) => ({
  id: String(Math.random()), itemName: "产品", packageCount: 1, lengthCm: 10, widthCm: 10, heightCm: 10, productQuantity: 1,
  cargoType: "normal", domesticTrackingNo: "货拉拉", weightKg: 1, ...extra,
});

async function main() {
  const mod = (await import(MODULE_PATH)) as ExportModule;
  const { buildWaybillExcelSheet, writeWaybillExcel } = mod;
  console.log("员工运单导出 Excel：一种产品一行、整票信息合并（2026-12-21）");

  await check("W1 列：去掉运单状态 / 收货地址 / 柜号 / 产品数量 / 发货时间，其余照原来的顺序，产品那几格旁边多「件数」「单件重量」", () => {
    const sheet = buildWaybillExcelSheet([waybill()], MIN);
    assert.deepEqual(sheet.headers, HEADERS);
    for (const gone of ["运单状态", "收货地址", "柜号", "产品数量", "归属用户", "发货时间"]) assert.ok(!sheet.headers.includes(gone), `还有「${gone}」`);
    // 只要唛头：客户有名字也只写唛头，整张表里找不到名字
    const named = buildWaybillExcelSheet([waybill({ clientName: "张三有名字", clientId: "ZZ-0009" })], MIN);
    assert.equal(named.rows[0][col("唛头")], "ZZ-0009");
    assert.ok(!named.rows.flat().some((v) => String(v).includes("张三有名字")), "表里不该出现客户名字");
    assert.deepEqual(mod.WAYBILL_EXCEL_COLUMNS.filter((c) => c.level === "waybill").map((c) => c.header), WAYBILL_COLS);
    assert.equal(sheet.widths.length, HEADERS.length);
    // 读不到低消配置：列名照旧写明没补
    assert.equal(buildWaybillExcelSheet([waybill()], null).headers[col("计费体积")], "计费体积(未按低消调整)");
  });

  await check("W2 一票一种产品：一行、不合并；每格的值", () => {
    const sheet = buildWaybillExcelSheet([waybill({
      receivableAmountCny: 35, receivableCurrency: "THB",
      products: [product({ itemName: "锂电清洁刷", packageCount: 10, lengthCm: 41, widthCm: 30, heightCm: 29, weightKg: 10, domesticTrackingNo: "SF123" })],
    })], MIN);
    assert.equal(sheet.rows.length, 1);
    assert.deepEqual(sheet.merges, []);
    assert.equal(sheet.waybills, 1);
    assert.deepEqual(sheet.rows[0], [
      "ZZ-T001", "锂电清洁刷", "普货", "ZZ-0001", "THB 35", "海运", 10, 100, 0.3,
      10, 41, 30, 29, 10, "0.500", "义乌仓", "SF123", "2026-11-30", "是", "2026-12-20 12:10",
    ]);
  });

  await check("W3 一票三种产品：三行；产品的一行写一行，整票的只写第一行、下面空着，整票那几列各合并成一格", () => {
    const sheet = buildWaybillExcelSheet([waybill({
      totalPackageCount: 30, totalWeightKg: 300, totalVolumeM3: 1.25, packageCount: 30, weightKg: 300, volumeM3: 1.25,
      products: [
        product({ itemName: "锂电清洁刷", cargoType: "normal", packageCount: 10, lengthCm: 41, widthCm: 30, heightCm: 29, weightKg: 8, domesticTrackingNo: "SF1" }),
        product({ itemName: "绿篱机", cargoType: "sensitive", packageCount: 15, lengthCm: 41.5, widthCm: 35, heightCm: 30, weightKg: 12, domesticTrackingNo: "SF2" }),
        product({ itemName: "过滤网架", cargoType: "inspection", packageCount: 5, lengthCm: 50, widthCm: 40, heightCm: 30, weightKg: 6, domesticTrackingNo: "" }),
      ],
    })], MIN);
    assert.equal(sheet.rows.length, 3);
    assert.equal(sheet.waybills, 1);
    const at = (r: number, h: string) => sheet.rows[r][col(h)];
    assert.deepEqual([0, 1, 2].map((r) => at(r, "品名")), ["锂电清洁刷", "绿篱机", "过滤网架"]);
    assert.deepEqual([0, 1, 2].map((r) => at(r, "货型")), ["普货", "敏感货", "商检货"]);
    assert.deepEqual([0, 1, 2].map((r) => at(r, "件数")), [10, 15, 5]);
    assert.deepEqual([0, 1, 2].map((r) => [at(r, "长cm"), at(r, "宽cm"), at(r, "高cm")]), [[41, 30, 29], [41.5, 35, 30], [50, 40, 30]]);
    assert.deepEqual([0, 1, 2].map((r) => at(r, "单件重量")), [8, 12, 6]);
    assert.deepEqual([0, 1, 2].map((r) => at(r, "国内单号")), ["SF1", "SF2", "货拉拉"], "没填号的产品行存的是「货拉拉」，照样写");
    assert.equal(at(0, "运单号"), "ZZ-T001");
    assert.equal(at(0, "总件数"), 30);
    assert.equal(at(0, "总重量"), 300);
    assert.equal(at(0, "总体积"), 1.25);
    assert.equal(at(0, "计费体积"), "1.250");
    for (const h of WAYBILL_COLS) {
      assert.notEqual(at(0, h), "", `第一行「${h}」要有值`);
      assert.equal(at(1, h), "", `第二行「${h}」要空着（合并进第一行）`);
      assert.equal(at(2, h), "", `第三行「${h}」要空着（合并进第一行）`);
    }
    assert.deepEqual(
      sheet.merges.map((m) => [HEADERS[m.col], m.fromRow, m.toRow]),
      WAYBILL_COLS.map((h) => [h, 0, 2]),
    );
  });

  await check("W4 几票挨着：第二票的合并从它自己那几行开始，不串到上一票", () => {
    const two = (no: string, n: number) => waybill({ trackingNo: no, products: Array.from({ length: n }, (_, i) => product({ itemName: `${no}-${i}` })) });
    const sheet = buildWaybillExcelSheet([two("ZZ-A", 2), two("ZZ-B", 1), two("ZZ-C", 3)], MIN);
    assert.equal(sheet.waybills, 3);
    assert.equal(sheet.rows.length, 6);
    assert.deepEqual(sheet.rows.map((r) => r[col("运单号")]), ["ZZ-A", "", "ZZ-B", "ZZ-C", "", ""]);
    assert.deepEqual(sheet.rows.map((r) => r[col("品名")]), ["ZZ-A-0", "ZZ-A-1", "ZZ-B-0", "ZZ-C-0", "ZZ-C-1", "ZZ-C-2"]);
    const ranges = [...new Set(sheet.merges.map((m) => `${m.fromRow}-${m.toRow}`))];
    assert.deepEqual(ranges, ["0-1", "3-5"], "只有一行的那票不合并");
  });

  await check("W5 没有产品行的老单：一行；品名 / 货型 / 件数 / 国内单号用整票的，长宽高、单件重量空着", () => {
    const sheet = buildWaybillExcelSheet([waybill({ itemName: " 老货 ", cargoType: "sensitive", totalPackageCount: 7, packageCount: 7, domesticTrackingNo: "YT999", products: undefined })], MIN);
    assert.equal(sheet.rows.length, 1);
    const r = sheet.rows[0];
    assert.deepEqual(
      ["品名", "货型", "件数", "长cm", "宽cm", "高cm", "单件重量", "国内单号"].map((h) => r[col(h)]),
      ["老货", "敏感货", 7, "-", "-", "-", "-", "YT999"],
    );
  });

  await check("W6 拆过柜的父单：总件数 / 总重量 / 总体积 / 计费体积都按整票，不是父单剩下的", () => {
    const sheet = buildWaybillExcelSheet([waybill({
      packageCount: 2, weightKg: 20, volumeM3: 0.1, totalPackageCount: 12, totalWeightKg: 120, totalVolumeM3: 0.8,
      products: [product({ packageCount: 12 })],
    })], MIN);
    const r = sheet.rows[0];
    assert.deepEqual([r[col("总件数")], r[col("总重量")], r[col("总体积")], r[col("计费体积")]], [12, 120, 0.8, "0.800"]);
  });

  await check("W7 计费体积：小于低消按低消（海运 0.5、陆运 0.3）；读不到配置不补；没体积写「-」", () => {
    const one = (extra: Record<string, unknown>, map: Record<string, number> | null) => buildWaybillExcelSheet([waybill(extra)], map).rows[0][col("计费体积")];
    assert.equal(one({ transportMode: "sea", totalVolumeM3: 0.3 }, MIN), "0.500");
    assert.equal(one({ transportMode: "land", totalVolumeM3: 0.2 }, MIN), "0.300");
    assert.equal(one({ transportMode: "land", totalVolumeM3: 0.45 }, MIN), "0.450");
    assert.equal(one({ transportMode: "sea", totalVolumeM3: 0.3 }, null), "0.300");
    assert.equal(one({ totalVolumeM3: 0, volumeM3: 0 }, MIN), "-");
  });

  await check("W8 国内单号拆到每一行：两行号一样各写各的；整票另有的真单号写在第一行、标「整票」；去重后跟原来那一格一个不少、一个不多", () => {
    const cases: Array<[Array<Record<string, unknown>>, string, string[]]> = [
      [[product({ domesticTrackingNo: "SF1" }), product({ domesticTrackingNo: "" })], "TOP9", ["SF1（整票：TOP9）", "货拉拉"]],
      [[product({ domesticTrackingNo: "" }), product({ domesticTrackingNo: "SF2" })], "TOP9", ["货拉拉（整票：TOP9）", "SF2"]],
      [[product({ domesticTrackingNo: "SF1" }), product({ domesticTrackingNo: "SF1" })], "", ["SF1", "SF1"]],
      [[product({ domesticTrackingNo: "SF1" }), product({ domesticTrackingNo: "SF2" })], "SF2", ["SF1", "SF2"]],
      [[product({ domesticTrackingNo: "" }), product({ domesticTrackingNo: " " })], "货拉拉", ["货拉拉", "货拉拉"]],
      [[product({ domesticTrackingNo: "SF1" })], "", ["SF1"]],
    ];
    for (const [products, top, want] of cases) {
      const sheet = buildWaybillExcelSheet([waybill({ products, domesticTrackingNo: top })], MIN);
      const got = sheet.rows.map((r) => String(r[col("国内单号")]));
      assert.deepEqual(got, want);
      // 「（整票：X）」里的 X 也是一个号；去重后跟原来那一格的号比（原来那一格本来就去重了）
      const split = (s: string) => new Set(s.replace(/（整票：([^）]+)）/g, "、$1").split("、").map((x) => x.trim()).filter(Boolean));
      assert.deepEqual(split(got.join("、")), split(domesticNosLabel(products as never, top)), "每行去重后要跟原来那一格的号一样");
    }
  });

  await check("W8b 产品行件数合计跟实收总件数对不上（多款货预报单收货时改了件数）：「总件数」那格有批注说以哪个为准；对得上、或有一行没填件数就不加", () => {
    const one = (counts: Array<number | null>, total: number) => buildWaybillExcelSheet([waybill({
      totalPackageCount: total, packageCount: total, products: counts.map((n, i) => product({ itemName: `款${i}`, packageCount: n })),
    })], MIN).notes;
    assert.deepEqual(one([3, 4], 9), [{ row: 0, col: col("总件数"), text: "产品行件数合计 7，实收 9，以总件数为准" }]);
    assert.deepEqual(one([3, 4], 7), []);
    assert.deepEqual(one([3, null], 9), [], "有一行没填件数就算不出合计，不乱写");
    const two = buildWaybillExcelSheet([waybill({ trackingNo: "ZZ-1" }), waybill({ trackingNo: "ZZ-2", totalPackageCount: 9, products: [product({ packageCount: 3 }), product({ packageCount: 4 })] })], MIN);
    assert.deepEqual(two.notes.map((n) => n.row), [1], "批注落在那一票自己的第一行");
  });

  await check("W8c 产品行品名空着（异常老数据）：只有第一行退回整票的品名（整票存的就是第一款的名字），第二行以后写「-」，不把第一款的名字安到别的款上", () => {
    const first = buildWaybillExcelSheet([waybill({ itemName: "整票品名", products: [product({ itemName: " " }), product({ itemName: "第二款" })] })], MIN);
    assert.deepEqual(first.rows.map((r) => r[col("品名")]), ["整票品名", "第二款"]);
    const second = buildWaybillExcelSheet([waybill({ itemName: "第一款", products: [product({ itemName: "第一款" }), product({ itemName: " " })] })], MIN);
    assert.deepEqual(second.rows.map((r) => r[col("品名")]), ["第一款", "-"]);
    const single = buildWaybillExcelSheet([waybill({ itemName: "单款", products: [product({ itemName: "" })] })], MIN);
    assert.deepEqual(single.rows.map((r) => r[col("品名")]), ["单款"]);
  });

  await check("W9 真写一份 xlsx 读回来：表头、合并的格子在、每一格都上下左右居中、国内单号是文字、长数字不变样、列宽", async () => {
    const sheet = buildWaybillExcelSheet([
      waybill({ trackingNo: "ZZ-M1", products: [
        product({ itemName: "甲", domesticTrackingNo: "773024576709512" }),
        product({ itemName: "乙", domesticTrackingNo: "货拉拉" }),
      ] }),
      waybill({ trackingNo: "ZZ-S1", products: [product({ itemName: "丙", domesticTrackingNo: "SF8" })] }),
    ], MIN);
    const bytes = await writeWaybillExcel(sheet);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as never);
    const ws = wb.getWorksheet("运单列表");
    assert.ok(ws, "工作表叫「运单列表」");
    assert.deepEqual((ws!.getRow(1).values as unknown[]).slice(1), HEADERS);
    const merges = new Set((ws!.model as { merges?: string[] }).merges ?? []);
    const letter = (h: string) => String.fromCharCode("A".charCodeAt(0) + col(h));
    for (const h of WAYBILL_COLS) assert.ok(merges.has(`${letter(h)}2:${letter(h)}3`), `「${h}」第 2～3 行要合并`);
    assert.equal(merges.size, WAYBILL_COLS.length, "只有两行的那票合并，一行的那票不合并");
    assert.equal(ws!.getCell("A2").value, "ZZ-M1");
    assert.equal(ws!.getCell("A4").value, "ZZ-S1");
    assert.equal(ws!.getCell(`${letter("品名")}3`).value, "乙");
    // 老板 12-21「里面的数据全部都居中放吧」：文字、数字、表头、合并格、产品那几格都左右居中
    const centered = (ref: string): boolean => {
      const al = ws!.getCell(ref).alignment as { horizontal?: string; vertical?: string } | undefined;
      return al?.horizontal === "center" && al?.vertical === "middle";
    };
    // 逐格核：表头、每一行、每一列（含合并区域下面那几格、最后一列）
    const refs: string[] = [];
    for (let r = 1; r <= ws!.rowCount; r++) for (let c = 0; c < HEADERS.length; c++) refs.push(`${String.fromCharCode(65 + c)}${r}`);
    assert.equal(refs.length, 4 * HEADERS.length, "表头 1 行 + 数据 3 行");
    const notCentered = refs.filter((ref) => !centered(ref));
    assert.deepEqual(notCentered, [], `这些格子没有上下左右都居中：${notCentered.join("、")}`);
    const no = ws!.getCell(`${letter("国内单号")}2`);
    assert.equal(no.value, "773024576709512");
    assert.equal(typeof no.value, "string", "长单号存成文字，不会变成科学计数");
    assert.deepEqual(["运单号", "品名", "国内单号"].map((h) => ws!.getColumn(col(h) + 1).width), [20, 28, 34], "居中以后长的几列要放宽，不然两头都被遮住");
    // 批注真写进文件、落在那一票自己的第一行（第二票才对不上：第 2 行没有批注，第 3 行有）
    const noted = buildWaybillExcelSheet([
      waybill({ trackingNo: "ZZ-OK", totalPackageCount: 1, products: [product({ packageCount: 1 })] }),
      waybill({ trackingNo: "ZZ-DIFF", totalPackageCount: 9, products: [product({ packageCount: 3 }), product({ packageCount: 4 })] }),
    ], MIN);
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(Buffer.from(await writeWaybillExcel(noted)) as never);
    const ws2 = wb2.getWorksheet("运单列表")!;
    const noteOf = (ref: string) => { const n = ws2.getCell(ref).note as unknown; return n == null ? "" : typeof n === "string" ? n : JSON.stringify(n); };
    assert.equal(ws2.getCell("A3").value, "ZZ-DIFF");
    assert.equal(noteOf(`${letter("总件数")}2`), "", "对得上的那票不该有批注");
    assert.ok(noteOf(`${letter("总件数")}3`).includes("产品行件数合计 7，实收 9，以总件数为准"), `「总件数」那格的批注没写进文件：${noteOf(`${letter("总件数")}3`)}`);
    assert.ok(new Set((ws2.model as { merges?: string[] }).merges ?? []).has(`${letter("总件数")}3:${letter("总件数")}4`), "批注那格就是合并区域的第一格");
  });

  await check("W10 员工页接上了：用这个模块、文件名照旧、条数按运单算；老写法的 4 列没了；超管那份没动", () => {
    const staff = read("apps/web/src/app/staff/page.tsx");
    const start = staff.indexOf("const exportShipmentsToExcel = async () => {");
    const end = staff.indexOf("const exportDateInvalid", start);
    assert.ok(start > 0 && end > start);
    const body = staff.slice(start, end);
    assert.match(body, /buildWaybillExcelSheet\(source, minVolumeMap\)/);
    assert.match(body, /writeWaybillExcel\(sheet\)/);
    assert.match(body, /saveXlsxBytes\(bytes, `运单列表_\$\{beijingToday\(\)\}\.xlsx`\)/);
    assert.match(body, /已导出 \$\{sheet\.waybills\} 条/);
    for (const old of ["收货地址: truncateText", "柜号: item.batchNo", "产品数量: item.productQuantity", "运单状态: shipmentStatusZh", "json_to_sheet(rows)"]) {
      assert.ok(!body.includes(old), `员工导出里还有老写法：${old}`);
    }
    assert.ok(!read("apps/web/src/modules/shipment/waybill-excel-export.ts").includes("clientName"), "员工导出不该再读客户名字（老板 12-21「只要唛头」）");
    const admin = read("apps/web/src/app/admin/page.tsx");
    assert.match(admin, /const exportOrdersToExcel = \(\) => \{/);
    for (const kept of ["审批状态:", "柜号:", "产品数量:"]) assert.ok(admin.includes(kept), `超管导出不该动（${kept}）`);
  });

  console.log(`员工运单导出 Excel：${passed} 项全过`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
