/**
 * 运单管理「导出核对表」（2026-12-19 老板：同事手做的「给客户核对长宽高重量」那张表，系统能不能导 → 选 A 加这个导出）。
 *
 * 盯的：
 *   · 一种尺寸（一条产品行）一行；单号 / 唛头 / 运输方式 / 总件数 / 总体积 / 计费体积 整张单合并成一格；
 *     渠道 / 品名 / 国内单号 整张单一样才合并，一票几款货就一行写一行的；
 *   · 单项体积是公式 E×F×G÷1000000（带算好的值），长宽高缺一个就空着不写公式；单项重量 = 产品行的单箱重；
 *   · 整票件数 / 体积跟「导出 Excel」同一套（拆过柜的父单按整票）；计费体积先 = 总体积（不按低消补）；没有「比重」列；
 *   · 唛头、再单号排；国内单号一律存成文字（13 位数字不能变成科学计数）；宋体 11、居中、细边框、表头浅粉；
 *   · 真跑下载：只有一个唛头时文件名带唛头；
 *   · 员工端、超管端两个页面都接上了，挑单跟「导出 Excel」共用一个函数（不各写一份筛选）。
 * 数据全是假的（唛头 ZZ- 开头），尺寸照同事那张表的样子。不连库。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import ExcelJS from "../apps/web/node_modules/exceljs";
import JSZip from "../apps/web/node_modules/jszip";
import { beijingToday } from "../apps/web/src/modules/shared/beijing-date";

/* 路径放变量里动态取：dims-check-export 引了 .tsx（ShipmentTableGrid，整票件数 / 体积那两个函数），
   测试脚本那份 tsconfig 没开 jsx，写死字面量 tsc 会去解析它报错（同 test-waybill-sort-labels S7 的做法）。
   下面几个类型照着模块里的抄一份最小的，够测试用。 */
const MODULE_PATH = "../apps/web/src/modules/shipment/dims-check-export";
type DimsCheckSourceItem = Record<string, unknown>;
type DimsCheckLine = { pieces: number | null; lengthCm: number | null; widthCm: number | null; heightCm: number | null; unitVolumeM3: number | null; unitWeightKg: number | null; cargo: string; itemName: string; domesticNo: string };
type DimsCheckBlock = { trackingNo: string; mark: string; transportMode: string; lines: DimsCheckLine[]; sameCargo: boolean; sameItemName: boolean; sameDomesticNo: boolean; totalPackageCount: number | null; totalVolumeM3: number | null; billedVolumeM3: number | null };
type DimsCheckModule = {
  DIMS_CHECK_COLUMNS: ReadonlyArray<{ header: string; width: number }>;
  buildDimsCheckBlocks: (items: ReadonlyArray<DimsCheckSourceItem>) => DimsCheckBlock[];
  dimsCheckFileName: (blocks: ReadonlyArray<DimsCheckBlock>, today: string) => string;
  writeDimsCheckWorkbook: (blocks: ReadonlyArray<DimsCheckBlock>) => Promise<Uint8Array>;
  downloadDimsCheckWorkbook: (items: ReadonlyArray<DimsCheckSourceItem>, today: string) => Promise<{ shipments: number; lines: number; fileName: string; skipped: number }>;
  prepareDimsCheck: (items: ReadonlyArray<DimsCheckSourceItem>) => { blocks: DimsCheckBlock[]; skipped: number };
};
let mod: DimsCheckModule;
const buildDimsCheckBlocks = (items: ReadonlyArray<DimsCheckSourceItem>) => mod.buildDimsCheckBlocks(items);
const dimsCheckFileName = (blocks: ReadonlyArray<DimsCheckBlock>, today: string) => mod.dimsCheckFileName(blocks, today);
const writeDimsCheckWorkbook = (blocks: ReadonlyArray<DimsCheckBlock>) => mod.writeDimsCheckWorkbook(blocks);
const downloadDimsCheckWorkbook = (items: ReadonlyArray<DimsCheckSourceItem>, today: string) => mod.downloadDimsCheckWorkbook(items, today);
const prepareDimsCheck = (items: ReadonlyArray<DimsCheckSourceItem>) => mod.prepareDimsCheck(items);

let pass = 0;
let failCount = 0;
const cases: Array<[string, () => void | Promise<void>]> = [];
const check = (name: string, fn: () => void | Promise<void>) => cases.push([name, fn]);
const read = (p: string) => fs.readFileSync(p, "utf8");

let seq = 0;
const p = (packageCount: number, l: number | null, w: number | null, h: number | null, kg: number | null, itemName: string, cargoType: string, domesticTrackingNo: string) => ({
  id: `p${++seq}`, itemName, packageCount, lengthCm: l, widthCm: w, heightCm: h, weightKg: kg, cargoType, domesticTrackingNo,
});

/** 同事那张表的几种样子：单尺寸、多尺寸同一个货、一票多款货、没有产品行的老单、拆过柜的父单、长宽高没填全 */
function sample(): DimsCheckSourceItem[] {
  return [
    { trackingNo: "YW0002013", clientId: "ZZ-5588", transportMode: "sea", packageCount: 53, volumeM3: 3.422, products: [
      p(2, 56, 56, 29, 40, "水带", "normal", "货拉拉"), p(6, 53, 53, 26.5, 33, "水带", "normal", "货拉拉"), p(9, 45.5, 45, 34.5, 28, "水带", "normal", "货拉拉"),
      p(7, 45, 45, 39, 29, "水带", "normal", "货拉拉"), p(10, 38.5, 39, 35.5, 22, "水带", "normal", "货拉拉"), p(13, 38.5, 38.5, 39, 24, "水带", "normal", "货拉拉"),
      p(6, 37, 37, 39, 20, "水带", "normal", "货拉拉"),
    ] },
    { trackingNo: "YW0002008", clientId: "ZZ-7796", transportMode: "sea", packageCount: 28, volumeM3: 1.69, products: [
      p(5, 49, 34, 39.5, 9, "猫粮", "sensitive", "1381466251952"), p(23, 50.5, 35.5, 33, 9, "猫粮", "sensitive", "1381466251952"),
    ] },
    { trackingNo: "YW0002007", clientId: "ZZ-7796", transportMode: "sea", packageCount: 10, volumeM3: 0.828, products: [
      p(10, 50.5, 40.5, 40.5, 13, "小鱼干", "sensitive", "757643419"),
    ] },
    // 一票两款货：货型、品名、国内单号都不一样 → 这三列不合并
    { trackingNo: "YW0002099", clientId: "ZZ-7796", transportMode: "land", packageCount: 7, volumeM3: 0.084, products: [
      p(3, 40, 30, 20, 5, "玩具", "normal", "A111"), p(4, 50, 40, 30, 8, "文具", "inspection", ""),
    ], domesticTrackingNo: "ORDER-DOM" },
    // 没有产品行的老单：一行，件数用整票，长宽高 / 单件重量空着
    { trackingNo: "YW0001001", clientId: "ZZ-0001", transportMode: "sea", packageCount: 4, volumeM3: 0.5, itemName: "老单货", cargoType: "sensitive", domesticTrackingNo: "OLD-1", products: [] },
    // 拆过柜的父单：自己只剩 2 件 / 0.1 方，整票 12 件 / 0.6 方 —— 要按整票
    { trackingNo: "YW0001002", clientId: "ZZ-0001", transportMode: "sea", packageCount: 2, totalPackageCount: 12, volumeM3: 0.1, totalVolumeM3: 0.6, products: [
      p(12, 50, 40, 25, 10, "灯", "normal", "SF100"),
    ] },
    // 长宽高没填全、单箱重 0：不写公式、重量空
    { trackingNo: "YW0001003", clientId: "ZZ-0001", transportMode: "", packageCount: 3, volumeM3: null, products: [
      p(3, 30, null, 20, 0, "杯子", "normal", "货拉拉"),
    ] },
  ];
}

check("A1 排序：先唛头、再单号（数字按大小）；一张单一块，一条产品行一行；没有产品行的老单一行", () => {
  const blocks = buildDimsCheckBlocks(sample());
  assert.deepEqual(blocks.map((b) => `${b.mark} ${b.trackingNo} ${b.lines.length}`), [
    "ZZ-0001 YW0001001 1", "ZZ-0001 YW0001002 1", "ZZ-0001 YW0001003 1",
    "ZZ-5588 YW0002013 7",
    "ZZ-7796 YW0002007 1", "ZZ-7796 YW0002008 2", "ZZ-7796 YW0002099 2",
  ]);
});

check("A2 每行的值：件数、长宽高、单件体积（长×宽×高÷1000000，去浮点尾巴）、单件重量 = 产品行单箱重；渠道是中文货型", () => {
  const b = buildDimsCheckBlocks(sample()).find((x) => x.trackingNo === "YW0002008")!;
  assert.deepEqual(b.lines.map((l) => [l.pieces, l.lengthCm, l.widthCm, l.heightCm, l.unitVolumeM3, l.unitWeightKg, l.cargo, l.itemName, l.domesticNo]), [
    [5, 49, 34, 39.5, 0.065807, 9, "敏感货", "猫粮", "1381466251952"],
    [23, 50.5, 35.5, 33, 0.05916075, 9, "敏感货", "猫粮", "1381466251952"],
  ]);
  assert.equal(b.transportMode, "海运");
  assert.deepEqual([b.sameCargo, b.sameItemName, b.sameDomesticNo], [true, true, true]);
});

check("A3 一票几款货：货型 / 品名 / 国内单号不一样就不合并；产品行国内单号空着时用整票那个", () => {
  const b = buildDimsCheckBlocks(sample()).find((x) => x.trackingNo === "YW0002099")!;
  assert.deepEqual([b.sameCargo, b.sameItemName, b.sameDomesticNo], [false, false, false]);
  assert.deepEqual(b.lines.map((l) => [l.cargo, l.itemName, l.domesticNo]), [["普货", "玩具", "A111"], ["商检货", "文具", "ORDER-DOM"]]);
  assert.equal(b.transportMode, "陆运");
});

check("A4 整票件数 / 体积跟「导出 Excel」同一套：拆过柜的父单按整票（12 件 0.6 方），不是剩下的 2 件 0.1 方；计费体积先 = 总体积", () => {
  const blocks = buildDimsCheckBlocks(sample());
  const split = blocks.find((x) => x.trackingNo === "YW0001002")!;
  assert.deepEqual([split.totalPackageCount, split.totalVolumeM3, split.billedVolumeM3], [12, 0.6, 0.6]);
  // 计费体积不按最低起运方数往上补：0.084 方就写 0.084（运单管理导出那份会补到 0.3 / 0.5，这里不补）
  const small = blocks.find((x) => x.trackingNo === "YW0002099")!;
  assert.deepEqual([small.totalVolumeM3, small.billedVolumeM3], [0.084, 0.084]);
});

check("A5 没有产品行的老单：件数用整票，长宽高 / 单件体积 / 单件重量空着（不拿总重去除出一个单件重）；长宽高缺一个、单箱重 0 也空着", () => {
  const blocks = buildDimsCheckBlocks(sample());
  const old = blocks.find((x) => x.trackingNo === "YW0001001")!;
  assert.deepEqual(old.lines, [{ pieces: 4, lengthCm: null, widthCm: null, heightCm: null, unitVolumeM3: null, unitWeightKg: null, cargo: "敏感货", itemName: "老单货", domesticNo: "OLD-1" }]);
  const partial = blocks.find((x) => x.trackingNo === "YW0001003")!;
  assert.deepEqual([partial.lines[0].lengthCm, partial.lines[0].widthCm, partial.lines[0].unitVolumeM3, partial.lines[0].unitWeightKg], [30, null, null, null]);
  assert.equal(partial.transportMode, "—", "没定运输方式显示「—」，同系统别处");
  assert.equal(partial.totalVolumeM3, null);
});

check("A6 文件名：只有一个唛头就带上（拿去发给那个客户），几个客户就不带；文件名里不许有 / : 这类字符", () => {
  const blocks = buildDimsCheckBlocks(sample());
  assert.equal(dimsCheckFileName(blocks, "2026-12-19"), "核对表_2026-12-19.xlsx");
  assert.equal(dimsCheckFileName(blocks.filter((b) => b.mark === "ZZ-7796"), "2026-12-19"), "核对表_ZZ-7796_2026-12-19.xlsx");
  assert.equal(dimsCheckFileName(buildDimsCheckBlocks([{ trackingNo: "X1", clientId: "A/B:C", products: [] }]), "2026-12-19"), "核对表_A_B_C_2026-12-19.xlsx");
});

async function readBack(bytes: Uint8Array) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as never);
  const ws = wb.getWorksheet("核对表");
  assert.ok(ws, "要有一张叫「核对表」的表");
  return { wb, ws: ws! };
}

const mergedRanges = (ws: ExcelJS.Worksheet) => ((ws as unknown as { model: { merges: string[] } }).model.merges ?? []).slice().sort();

check("A7 国内仓待转出 / 已转出的票不进核对表（发给客户的表里没有状态列，这两种不归我们运了）；挑出来全是这两种就报错、不出空表", () => {
  const [first] = sample();
  const items = [
    { ...first, trackingNo: "OT-KEEP", currentStatus: "inWarehouseCN" },
    { ...first, trackingNo: "OT-PENDING", currentStatus: "originTransferPending" },
    { ...first, trackingNo: "OT-DONE", currentStatus: "originTransferred" },
    { ...first, trackingNo: "OT-OLD" }, // 没带状态的老写法照旧进
  ];
  const { blocks, skipped } = prepareDimsCheck(items);
  assert.deepEqual(blocks.map((b) => b.trackingNo).sort(), ["OT-KEEP", "OT-OLD"]);
  assert.equal(skipped, 2);
  assert.throws(() => prepareDimsCheck(items.slice(1, 3)), /待转出 \/ 已转出/);
  // 两个页面导出成功的提示里写清没放进去几张（不悄悄少）
  for (const file of ["apps/web/src/app/staff/page.tsx", "apps/web/src/app/admin/page.tsx"]) {
    assert.match(read(file), /done\.skipped \? `；待转出 \/ 已转出的 \$\{done\.skipped\} 张不进核对表，没放进去` : ""/, `${file} 成功提示没写没放进去几张`);
  }
});

check("A8 产品行品名空着（异常老数据）：只有第一行退回整票的品名（整票存的一般是第一款的名字），第二行以后写「-」，不把第一款的名字安到别的款上", () => {
  const one = (products: Array<Record<string, unknown>>, itemName: string) =>
    buildDimsCheckBlocks([{ trackingNo: "NM-1", clientId: "ZZ-0009", transportMode: "sea", packageCount: 2, volumeM3: 1, itemName, products }])[0];
  const second = one([{ itemName: "第一款", packageCount: 1 }, { itemName: " ", packageCount: 1 }], "第一款");
  assert.deepEqual(second.lines.map((l) => l.itemName), ["第一款", "-"]);
  assert.equal(second.sameItemName, false, "两行品名不一样（第二行没填），不能合并成「第一款」");
  const first = one([{ itemName: "", packageCount: 1 }, { itemName: "第二款", packageCount: 1 }], "整票品名");
  assert.deepEqual(first.lines.map((l) => l.itemName), ["整票品名", "第二款"]);
  assert.equal(first.sameItemName, false);
  const both = one([{ itemName: "", packageCount: 1 }, { itemName: "", packageCount: 1 }], "整票品名");
  assert.deepEqual(both.lines.map((l) => l.itemName), ["整票品名", "-"], "两行都空：第一行用整票的，第二行写「-」");
  const single = one([{ itemName: "", packageCount: 2 }], "单款");
  assert.deepEqual(single.lines.map((l) => l.itemName), ["单款"]);
  const none = one([{ itemName: "", packageCount: 2 }], "");
  assert.deepEqual(none.lines.map((l) => l.itemName), ["-"], "整票也没品名就写「-」");
});

check("A8b 读回文件：第二行品名没填的那张，品名那列不合并、第二行写「-」", async () => {
  const blocks = buildDimsCheckBlocks([{ trackingNo: "NM-2", clientId: "ZZ-0009", transportMode: "sea", packageCount: 2, volumeM3: 1, itemName: "第一款",
    products: [{ itemName: "第一款", packageCount: 1 }, { itemName: "", packageCount: 1 }] }]);
  const { ws } = await readBack(await writeDimsCheckWorkbook(blocks));
  assert.equal(ws.getCell("K2").value, "第一款");
  assert.equal(ws.getCell("K3").value, "-");
  assert.ok(!mergedRanges(ws).some((m) => m.startsWith("K2:")), `品名那列不能合并：${mergedRanges(ws).join(",")}`);
});

check("A8c 没有产品行、整票也没品名写「-」；几行品名全没填（整票也没有）时都写「-」、品名那列合并成一格「-」（合的是占位，不会把别的款的名字安上去）", async () => {
  const old = buildDimsCheckBlocks([{ trackingNo: "NM-3", clientId: "ZZ-0009", transportMode: "sea", packageCount: 2, volumeM3: 1, itemName: "", products: [] }])[0];
  assert.deepEqual(old.lines.map((l) => l.itemName), ["-"]);
  const blocks = buildDimsCheckBlocks([{ trackingNo: "NM-4", clientId: "ZZ-0009", transportMode: "sea", packageCount: 2, volumeM3: 1, itemName: "",
    products: [{ itemName: "", packageCount: 1 }, { itemName: " ", packageCount: 1 }] }]);
  assert.deepEqual(blocks[0].lines.map((l) => l.itemName), ["-", "-"]);
  assert.equal(blocks[0].sameItemName, true);
  const { ws } = await readBack(await writeDimsCheckWorkbook(blocks));
  assert.equal(ws.getCell("K2").value, "-");
  assert.ok(mergedRanges(ws).includes("K2:K3"), `品名那列应合并成一格「-」：${mergedRanges(ws).join(",")}`);
});

check("B1 表头：15 列、顺序照同事那张（去掉「比重」）；宋体 11、居中、细边框、浅粉底；列宽、行高 30", async () => {
  const { ws } = await readBack(await writeDimsCheckWorkbook(buildDimsCheckBlocks(sample())));
  const headers = (ws.getRow(1).values as unknown[]).slice(1);
  assert.deepEqual(headers, ["单号", "唛头", "运输方式", "件数", "长（cm）", "宽（cm）", "高（cm）", "单项体积", "单项重量", "渠道", "品名", "国内单号", "总件数", "总体积", "计费体积"]);
  assert.deepEqual(mod.DIMS_CHECK_COLUMNS.map((c) => c.header), headers);
  assert.ok(!headers.includes("比重"), "「比重」先不放（老板还没说怎么判断）");
  const h = ws.getCell("A1");
  assert.equal(h.font?.name, "宋体");
  assert.equal(h.font?.size, 11);
  assert.deepEqual([h.alignment?.horizontal, h.alignment?.vertical], ["center", "middle"]);
  assert.deepEqual([h.border?.top?.style, h.border?.left?.style, h.border?.bottom?.style, h.border?.right?.style], ["thin", "thin", "thin", "thin"]);
  assert.equal((h.fill as ExcelJS.FillPattern).fgColor?.argb, "FFF5B7BF");
  assert.equal(ws.getRow(1).height, 30);
  assert.equal(ws.getColumn(12).width, 26, "国内单号那列要宽，长单号不被截");
});

check("B2 合并格子：7 种尺寸那张，单号 / 唛头 / 运输方式 / 渠道 / 品名 / 国内单号 / 总件数 / 总体积 / 计费体积 跨 7 行；件数、长宽高、单项体积、单项重量不合并", async () => {
  const { ws } = await readBack(await writeDimsCheckWorkbook(buildDimsCheckBlocks(sample())));
  // 排序后第 5 行开始是 YW0002013（前面 1 行表头 + ZZ-0001 的 3 张单各 1 行）
  assert.equal(ws.getCell("A5").value, "YW0002013");
  const merges = mergedRanges(ws);
  for (const col of ["A", "B", "C", "J", "K", "L", "M", "N", "O"]) assert.ok(merges.includes(`${col}5:${col}11`), `${col} 列要合并 5～11 行，实际 ${merges.join(",")}`);
  for (const col of ["D", "E", "F", "G", "H", "I"]) assert.ok(!merges.some((m) => m.startsWith(`${col}5:`)), `${col} 列不能合并`);
  // 合并区里每一格都还是细边框、居中（合并后 Excel 画外框要用到边上那几格）
  for (const addr of ["D11", "I11", "A11", "O11"]) {
    const c = ws.getCell(addr);
    assert.equal(c.border?.bottom?.style, "thin", `${addr} 底边要有线`);
    assert.equal(c.alignment?.vertical, "middle", `${addr} 要居中`);
  }
});

check("B3 一票几款货：只合并单号 / 唛头 / 运输方式 / 总件数 / 总体积 / 计费体积，渠道 / 品名 / 国内单号一行一行写", async () => {
  const { ws } = await readBack(await writeDimsCheckWorkbook(buildDimsCheckBlocks(sample())));
  // ZZ-7796：YW0002007（第 12 行）、YW0002008（13～14）、YW0002099（15～16）
  assert.equal(ws.getCell("A15").value, "YW0002099");
  const merges = mergedRanges(ws);
  for (const col of ["A", "B", "C", "M", "N", "O"]) assert.ok(merges.includes(`${col}15:${col}16`), `${col} 列要合并`);
  for (const col of ["J", "K", "L"]) assert.ok(!merges.includes(`${col}15:${col}16`), `${col} 列不能合并`);
  assert.deepEqual([ws.getCell("J15").value, ws.getCell("K15").value, ws.getCell("L15").value], ["普货", "玩具", "A111"]);
  assert.deepEqual([ws.getCell("J16").value, ws.getCell("K16").value, ws.getCell("L16").value], ["商检货", "文具", "ORDER-DOM"]);
  // 单行的单（YW0002007）没有任何合并
  assert.ok(!merges.some((m) => /^[A-O]12:/.test(m)), "只有一行的单不合并");
});

check("B4 单项体积是公式（行号对得上）带算好的值；长宽高缺一个就空着；国内单号存成文字；计费体积 = 总体积", async () => {
  const { ws } = await readBack(await writeDimsCheckWorkbook(buildDimsCheckBlocks(sample())));
  const h13 = ws.getCell("H13").value as ExcelJS.CellFormulaValue;
  assert.equal(h13.formula, "E13*F13*G13/1000000");
  assert.equal(h13.result, 0.065807);
  assert.equal((ws.getCell("H5").value as ExcelJS.CellFormulaValue).formula, "E5*F5*G5/1000000");
  // ZZ-0001 那三张：老单（第 2 行）、拆过柜的父单（第 3 行）、长宽高没填全（第 4 行）
  assert.equal(ws.getCell("A4").value, "YW0001003");
  assert.equal(ws.getCell("H4").value, null, "长宽高没填全不写公式");
  assert.equal(ws.getCell("I4").value, null, "单箱重 0 当没填");
  assert.deepEqual([ws.getCell("D2").value, ws.getCell("E2").value, ws.getCell("I2").value, ws.getCell("M2").value], [4, null, null, 4]);
  assert.deepEqual([ws.getCell("M3").value, ws.getCell("N3").value, ws.getCell("O3").value], [12, 0.6, 0.6], "拆过柜的父单按整票");
  const dom = ws.getCell("L13");
  assert.equal(dom.value, "1381466251952");
  assert.equal(typeof dom.value, "string", "13 位国内单号要存成文字，不然 Excel 显示成 1.38E+12");
  assert.equal(ws.getCell("O5").value, 3.422);
});

check("B5 打开时重算公式（fullCalcOnLoad）；只有一张「核对表」", async () => {
  const bytes = await writeDimsCheckWorkbook(buildDimsCheckBlocks(sample()));
  const zip = await JSZip.loadAsync(bytes);
  const workbookXml = await zip.file("xl/workbook.xml")!.async("string");
  assert.match(workbookXml, /fullCalcOnLoad="1"/);
  const { wb } = await readBack(bytes);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["核对表"]);
});

check("C1 真跑下载：生成文件、按北京日期命名（一个唛头就带唛头），回报几张单几行", async () => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const files: string[] = [];
  const blobs: Blob[] = [];
  const revoked: string[] = [];
  const anchor = { href: "", download: "", click() { files.push(this.download); }, remove() {} };
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => anchor, body: { appendChild() {} } } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { setTimeout: (fn: () => void) => { fn(); return 0; } } });
  URL.createObjectURL = (blob: Blob) => { blobs.push(blob); return "blob:dims-check"; };
  URL.revokeObjectURL = (url: string) => { revoked.push(url); };
  try {
    const one = sample().filter((s) => s.clientId === "ZZ-7796");
    const done = await downloadDimsCheckWorkbook(one, beijingToday());
    assert.deepEqual(done, { shipments: 3, lines: 5, fileName: `核对表_ZZ-7796_${beijingToday()}.xlsx`, skipped: 0 });
    assert.deepEqual(files, [`核对表_ZZ-7796_${beijingToday()}.xlsx`]);
    assert.equal(blobs[0].type, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const { ws } = await readBack(new Uint8Array(await blobs[0].arrayBuffer()));
    assert.deepEqual([ws.getCell("A2").value, ws.getCell("A3").value, ws.getCell("A5").value], ["YW0002007", "YW0002008", "YW0002099"]);
    assert.deepEqual(revoked, ["blob:dims-check"], "下载链接用完要收回");
    // 真下载也挡转出的票：混进待转出 / 已转出的两张，回报 skipped 2、表里没有这两个单号；全是这两种就报错、不下载（2026-12-19 补审）
    const mixed = [...one, { ...one[0], trackingNo: "OT-TP", currentStatus: "originTransferPending" }, { ...one[0], trackingNo: "OT-TD", currentStatus: "originTransferred" }];
    const withSkipped = await downloadDimsCheckWorkbook(mixed, beijingToday());
    assert.deepEqual(withSkipped, { shipments: 3, lines: 5, fileName: `核对表_ZZ-7796_${beijingToday()}.xlsx`, skipped: 2 });
    const back = await readBack(new Uint8Array(await blobs[1].arrayBuffer()));
    const column = Array.from({ length: 30 }, (_, i) => String(back.ws.getCell(`A${i + 1}`).value ?? ""));
    assert.ok(!column.includes("OT-TP") && !column.includes("OT-TD"), "转出的票不能进表");
    await assert.rejects(downloadDimsCheckWorkbook(mixed.slice(-2), beijingToday()), /待转出 \/ 已转出/);
    assert.equal(files.length, 2, "全是转出的票就不下载");
  } finally {
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument); else Reflect.deleteProperty(globalThis, "document");
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window");
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

check("D1 员工端、超管端都接上了：运单管理有「导出核对表」按钮，挑单跟「导出 Excel」共用一个函数（筛选只写一份）", () => {
  const pages: Array<[string, string, string, string]> = [
    ["员工", "apps/web/src/app/staff/page.tsx", "pickShipmentsForExport", "matchesShipmentFilter(staffShipmentFilterRow(item), exportFilter)"],
    ["超管", "apps/web/src/app/admin/page.tsx", "pickOrdersForExport", "matchesShipmentFilter(adminOrderFilterRow(item), exportFilter)"],
  ];
  for (const [who, file, picker, filterCall] of pages) {
    const src = read(file);
    assert.match(src, /import \{ downloadDimsCheckWorkbook \} from "\.\.\/\.\.\/modules\/shipment\/dims-check-export";/, `${who}端没引核对表导出`);
    assert.match(src, /buttonLabel="导出核对表"/, `${who}端没有「导出核对表」按钮`);
    assert.match(src, /title="导出核对表"/, `${who}端弹窗标题不对`);
    assert.equal(src.split(filterCall).length - 1, 1, `${who}端导出的筛选判断只能写一份（在 ${picker} 里）`);
    const defAt = src.indexOf(`const ${picker} = (`);
    assert.ok(defAt > 0, `${who}端没有 ${picker}`);
    assert.ok(src.indexOf(filterCall) > defAt && src.indexOf(filterCall) - defAt < 600, `${who}端的筛选判断要在 ${picker} 里`);
    const handler = src.slice(src.indexOf("const handleDimsCheckExport = async () => {"), src.indexOf("const handleDimsCheckExport = async () => {") + 900);
    assert.match(handler, new RegExp(`const source = ${picker}\\(\\);\\s*if \\(!source\\) return;\\s*const done = await downloadDimsCheckWorkbook\\(source, beijingToday\\(\\)\\);`), `${who}端核对表没用共用的挑单函数，或者没按北京日期命名`);
    // 「导出 Excel」也改成走同一个挑单函数
    const excelFn = who === "员工" ? "const exportShipmentsToExcel = async () => {" : "const exportOrdersToExcel = () => {";
    assert.match(src.slice(src.indexOf(excelFn), src.indexOf(excelFn) + 200), new RegExp(`const source = ${picker}\\(\\);\\s*if \\(!source\\) return;`), `${who}端「导出 Excel」没走共用的挑单函数`);
    // 核对表按钮带上跟「导出 Excel」一样的条件组件和「打开时带入列表条件」
    const panelAt = src.indexOf('buttonLabel="导出核对表"');
    const panel = src.slice(panelAt - 200, src.indexOf("</ShipmentExportPanel>", panelAt));
    assert.match(panel, /onOpen=\{prefillExportFilter\}/, `${who}端核对表弹窗打开时没带入列表条件`);
    assert.match(panel, /<ExportConditionFields\s+value=\{exportFieldValues\}\s+onChange=\{onExportFieldChange\}\s+common=\{exportCommonFields\}\s+more=\{exportMoreFields\}/, `${who}端核对表弹窗的条件跟「导出 Excel」不是同一套`);
    assert.match(panel, /onClick=\{\(\) => void handleDimsCheckExport\(\)\}/, `${who}端按钮没接上`);
  }
  // 弹窗组件不传字就还是原来那个「导出 Excel」「导出运单」
  const panelSrc = read("apps/web/src/modules/shipment/ShipmentExportPanel.tsx");
  assert.match(panelSrc, /buttonLabel = "导出 Excel", title = "导出运单"/);
  assert.match(panelSrc, /className=\{buttonClassName \? `workbench-button \$\{buttonClassName\}` : "workbench-button"\}/, "外面那个按钮要能加 class（手机上藏「导出核对表」用）");
});

check("D2 手机上（≤640）外面那排不多放按钮（原来正好一行，多一个就挤成两行把单子往下推）：藏掉外面的「导出核对表」，改在「导出 Excel」弹窗里多一个；电脑上反过来", () => {
  for (const [who, file, exportDisabled] of [
    ["员工", "apps/web/src/app/staff/page.tsx", "exportDateInvalid"],
    ["超管", "apps/web/src/app/admin/page.tsx", "orderExportDateInvalid"],
  ] as const) {
    const src = read(file);
    const panelAt = src.indexOf('buttonLabel="导出核对表"');
    assert.match(src.slice(panelAt, panelAt + 120), /buttonClassName="shipment-export-dims-trigger"/, `${who}端外面那个「导出核对表」没挂手机上要藏的 class`);
    // 「导出 Excel」那个弹窗（第一个 ShipmentExportPanel）里多一个手机用的按钮，点的是同一个函数、同样的禁用条件
    const firstPanel = src.slice(src.indexOf("<ShipmentExportPanel onOpen={prefillExportFilter}>"), src.indexOf("</ShipmentExportPanel>"));
    assert.match(firstPanel, new RegExp(`className="(staff-)?workbench-button shipment-export-dims-phone" disabled=\\{dimsExporting \\|\\| ${exportDisabled}\\} onClick=\\{\\(\\) => void handleDimsCheckExport\\(\\)\\}>\\{dimsExporting \\? "导出中…" : "导出核对表"\\}</button>`), `${who}端「导出 Excel」弹窗里没有手机用的「导出核对表」`);
  }
  const css = read("apps/web/src/app/globals.css");
  assert.match(css, /@media \(min-width: 641px\) \{\s*\.shipment-export-dims-phone \{ display: none !important; \}\s*\}/, "电脑上要藏掉弹窗里那个手机用的按钮");
  // 手机那半写在「手机『运单管理』」那段里（在 640 以下那个大段里面，只碰超管 / 员工两页）；别在文件末尾另起 640 段（test-list-loading S4 要最后那段是 16 号字）
  const phoneAt = css.indexOf("手机「运单管理」第一屏多放几张单");
  const phoneEnd = css.indexOf("代理「运单」手机上", phoneAt);
  assert.ok(phoneAt > 0 && phoneEnd > phoneAt, "找不到「手机『运单管理』」那一段");
  assert.match(css.slice(phoneAt, phoneEnd), /:is\(\.staff-shipment-workbench, \.admin-shipment-workbench\) \.shipment-export-dims-trigger \{ display: none !important; \}/, "手机上要藏掉外面那个「导出核对表」");
  assert.equal(css.split(".shipment-export-dims-trigger {").length - 1, 1, "藏外面按钮的规则只能有一处");
  const lastPhoneBlock = css.lastIndexOf("@media (max-width: 640px) {");
  assert.ok(css.indexOf(".shipment-export-dims-trigger {") < lastPhoneBlock, "藏按钮的规则不能写在最后那个 640 段里");
});

async function main() {
  mod = (await import(MODULE_PATH)) as DimsCheckModule;
  for (const [name, fn] of cases) {
    try { await fn(); pass++; console.log(`✅ ${name}`); }
    catch (e) { failCount++; console.log(`❌ ${name}\n   ${e instanceof Error ? e.message.split("\n").slice(0, 6).join("\n   ") : String(e)}`); }
  }
  console.log(`\n共 ${pass + failCount} 项，通过 ${pass}，失败 ${failCount}`);
  if (failCount > 0) process.exit(1);
}
void main();
