import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import JSZip from "../apps/web/node_modules/jszip";
import ExcelJS from "../apps/web/node_modules/exceljs";
import {
  describeChanges, initialForm, needsEvidence, parseForm, parseNote, summary, type CustomsSource,
} from "../packages/shared-types/customs-sheet";
import { buildCustomsWorkbook, templatePath } from "../apps/web/src/modules/customs-sheets/workbook";
import { topicForWrite } from "../apps/api/src/modules/realtime/topics";

const p = { id: "p", name: "收纳盒", boxes: 3, pcs: 8, kg: 12.5, length: 50, width: 40, height: 20 };
const b = { id: "a", mark: "TEST-A", trackingNo: "T01", shipmentNo: "T01-1", loaded: 6,
  kg: 75, volume: .24, products: [p, { ...p, id: "p2" }], photos: ["photo"] };
const source: CustomsSource = { containerNo: "TEST/BOX", date: "2026-12-05", bills: [
  b, { ...b, id: "b", mark: "TEST-B", trackingNo: "T02-2", shipmentNo: "T02-2", loaded: 1, kg: 12.5, volume: .04, products: [p] },
] };
async function run() {
  const form = initialForm(source);
  assert.equal(form.bills[0].lines[0].photo, ""); // 多产品不猜图
  assert.equal(form.bills[1].lines[0].boxes, "1");
  assert.equal(form.bills[1].lines[0].photo, "photo");
  assert.equal(summary(form).draft, true);
  for (const bill of form.bills) for (const l of bill.lines) { l.material = "塑料"; l.photo = "photo"; }
  const edited = structuredClone(form);
  edited.bills[1].lines[0].kg = "9.5";
  edited.bills[1].lines[0].name = "=1+2";
  assert.equal(needsEvidence(source, form), false);
  assert.equal(needsEvidence({ ...source, bills: [{ ...b, kg: 50 }] }, form), true);
  assert.equal(needsEvidence(source, edited), true);
  assert.throws(() => parseNote(" \u200b", true));
  assert.equal(summary(edited).weight, 84.5);
  assert.equal(summary(edited).units, 56);
  assert.equal(summary(edited).count, 7);
  assert.equal(summary(edited).draft, false);
  assert.equal(topicForWrite("/staff/customs-sheets/save"), null);
  assert.equal(describeChanges({ source, form }, { source, form: edited }).length, 2);
  assert.throws(() => parseForm(source, { ...form, date: "2026-02-29" }));
  assert.throws(() => parseForm(source, { ...form, bills: [...form.bills].reverse() }));
  for (const patch of [{ id: "no" }, { boxes: "2" }, { photo: "other" }, { name: "" }, { pcs: "0.5" },
    { kg: "-3" }, { width: "1e2" }, { value: "a\u0000" }, { length: Infinity }, { pcs: "+3" }]) {
    const bad = structuredClone(form);
    Object.assign(bad.bills[0].lines[0], patch);
    assert.throws(() => parseForm(source, bad));
  }
  const split = { ...source, bills: [{ ...b, loaded: 2 }] };
  const parts = initialForm(split);
  assert.throws(() => parseForm(split, parts), /分配/);
  parts.bills[0].lines[1].boxes = "2";
  assert.equal(summary(parseForm(split, parts)).rows, 1);
  console.log("PASS 分柜、原值与依据、字段校验、整柜合计，不发送运单更新");
  const sample = { source, form: parseForm(source, edited) };
  const template = new Uint8Array(await readFile("apps/web/public" + templatePath)).buffer;
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const result = await buildCustomsWorkbook(sample, 2, async () => png, template);
  await assert.rejects(buildCustomsWorkbook(sample, 2, async () => png, new ArrayBuffer(0)), /模板与指定原表不符/);
  assert.equal(result.name, "清单柜号：TEST_BOX_V2.xlsx");
  // 2026-12-20 挂在预装清单上的还没柜号：文件名用清单号；有柜号的（柜子那份）照旧用柜号
  const onPreload = { source: { ...source, containerNo: "" }, form: sample.form, sheet: { kind: "preload" as const, no: "YZ-20261220-001", editable: true } };
  assert.equal((await buildCustomsWorkbook(onPreload, 1, async () => png, template)).name, "预装清单：YZ-20261220-001_V1.xlsx");
  assert.equal((await buildCustomsWorkbook({ ...sample, sheet: { kind: "container", no: "TEST_BOX", editable: true } }, 2, async () => png, template)).name, "清单柜号：TEST_BOX_V2.xlsx");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(result.bytes.buffer);
  const ws = wb.worksheets[0];
  assert.equal(ws.columnCount, 30); // Q:AD 保留原表的空白格式
  assert.equal(ws.getCell("P1").value, "货值");
  assert.equal(ws.getCell("A1").value, "产品唛头");
  assert.equal(ws.getCell("O1").value, "装柜日期\n");
  assert.equal(ws.getCell("A3").master.address, "A2");
  assert.equal(ws.getCell("D3").master.address, "D2");
  assert.equal(ws.getCell("D4").type, ExcelJS.ValueType.String);
  assert.equal(ws.getCell("D4").value, "=1+2");
  assert.equal(ws.getCell("G2").result, 24);
  assert.equal(ws.getCell("I2").result, 37.5);
  assert.equal(ws.getCell("M2").result, .12);
  assert.match(ws.getCell("M4").formula, /J4\*K4\*L4\*E4/);
  assert.equal(ws.getCell("O2").result, "总方数;0.280");
  assert.equal(ws.getCell("O3").result, "总件数;7");
  assert.equal(ws.getCell("O4").result, "总重量;84.5kg");
  assert.equal(ws.getImages().length, 2);
  assert.deepEqual(ws.getImages().map(({ range: { tl, br } }) =>
    [tl.nativeCol, tl.nativeRow, br.nativeCol, br.nativeRow]), [[2, 1, 2, 2], [2, 3, 2, 3]]);
  assert.equal(ws.getCell("O5").value, "日期;12.5");
  assert.equal(ws.getCell("O6").value, "柜号;TEST/BOX");
  assert.equal(ws.getCell("O7").value, null);
  await assert.rejects(buildCustomsWorkbook(sample, 2, async () => { throw Error("图片失败"); }, template), /图片失败/);
  const incomplete = structuredClone(sample);
  incomplete.form.bills[0].lines[0].length = "";
  assert.equal(summary(incomplete.form).volume, null);
  const draft = await buildCustomsWorkbook(incomplete, 3, async () => png, template);
  const draftBook = new ExcelJS.Workbook();
  await draftBook.xlsx.load(draft.bytes.buffer);
  assert.match(draft.name, /草稿/);
  assert.equal(draftBook.worksheets[0].getCell("O2").result, "总方数;待补");
  assert.match(draftBook.worksheets[0].getCell("M2").formula, /^IF\(COUNT/);
  console.log("PASS 工作簿回读：16 列、合并、图片、公式、草稿、文本与缺值");
  await verifyTemplate(template, png);
}

async function verifyTemplate(template: ArrayBuffer, png: string) {
  const blank = await JSZip.loadAsync(template);
  const xml = (zip: JSZip, name = "xl/worksheets/sheet1.xml") => zip.file(name)!.async("string");
  const original = await xml(blank);
  const drawing = "xl/drawings/drawing1.xml";
  assert.deepEqual(Object.keys(blank.files).filter(p => p.startsWith("xl/media/")), ["xl/media/empty.png"]);
  assert.equal((original.match(/<v>/g) ?? []).length, 16); // 只有表头，不能留下原柜数据或公式缓存
  assert.equal(((await xml(blank, "xl/sharedStrings.xml")).match(/<si>/g) ?? []).length, 16);
  assert.doesNotMatch(await xml(blank, drawing), /descr=/);
  assert.doesNotMatch(await xml(blank, "xl/workbook.xml"), /absPath/);
  assert.ok(!Object.keys(blank.files).some(k => k.startsWith("docProps/")));
  // 从空模板推导原分组，装入全合成测试资料，不把原订单、柜号、图片放进测试。
  const last = (col: string, row: number) => Number(original.match(new RegExp('<mergeCell ref="' + col + row + ':' + col + '(\\d+)"'))?.[1] ?? row);
  const bills: CustomsSource["bills"] = [];
  for (let i = 2; i <= 45;) {
    const first = i, end = last("B", first);
    const products = [];
    while (i <= end) {
      const name = "商品 " + i, until = last("C", i);
      while (i <= until) products.push({ ...p, name, boxes: 1, id: String(i++) });
    }
    bills.push({ ...b, id: String(first), loaded: products.length, products });
  }
  const exact = { ...source, bills };
  const form = initialForm(exact);
  for (const bill of form.bills) for (const l of bill.lines) { l.photo = "photo"; l.material = "玻璃"; }
  const file = await buildCustomsWorkbook({ source: exact, form }, 1, async () => png, template);
  const output = await JSZip.loadAsync(file.bytes);
  const result = await xml(output);
  for (const part of ["xl/styles.xml", "xl/theme/theme1.xml", "xl/workbook.xml", "xl/sharedStrings.xml"]) {
    assert.equal(await xml(output, part), await xml(blank, part));
  }
  const fixed = (s: string) => s.replace(/<sheetData>.*?<\/sheetData>/s, "");
  assert.equal(fixed(result), fixed(original)); // 列宽、首行冻结、筛选、合并、打印等
  const styles = (s: string) => s.match(/<row [^>]+>|<c r="[^"]+" s="\d+"/g);
  assert.deepEqual(styles(result), styles(original)); // 行属性、每格原样式
  const bodyFormulas = (s: string) => s.match(/<c r="[GIM]\d+" s="\d+"><f\b[^>]*?(?:\/>|>[^<]*<\/f>)/g);
  assert.equal(bodyFormulas(original)?.length, 132);
  assert.deepEqual(bodyFormulas(result), bodyFormulas(original)); // 明细共享公式。O2:O4 由手填文字改为实时合计。
  const frames = (s: string) => s.replace(/r:embed="rId\d+"/g, "");
  assert.equal(frames(await xml(output, drawing)), frames(await xml(blank, drawing)));
  assert.ok(!output.file("xl/media/empty.png"));
  assert.equal(bills.length, 32);
  console.log("PASS 指定原表脱敏、原表 44 行样式/公式/合并、打印区域、34 个原始图框");

  // 超出原模板长度、不配图、特殊文本。不能截行、残留合并、把备注当公式或带出模板图片。
  const single = { ...b, loaded: 1, photos: [], products: [p] };
  const large = { ...source, bills: Array.from({ length: 51 }, (_, i) => ({ ...single, id: String(i) })) };
  const extra = initialForm(large);
  const value = '=1+2 & <"Q"> $&';
  extra.bills[50].lines[0].value = value;
  const more = await buildCustomsWorkbook({ source: large, form: extra }, 4, async () => assert.fail(), template);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(more.bytes.buffer);
  const ws = book.worksheets[0];
  assert.equal(ws.getImages().length, 0);
  assert.equal(ws.getCell("P52").value, value);
  assert.equal(ws.getCell("P52").type, ExcelJS.ValueType.String);
  assert.equal(ws.getCell("G52").formula, "F52*E52");
  assert.equal(ws.getCell("O3").result, "总件数;51");
  assert.equal(ws.getCell("B45").isMerged, false);
  console.log("PASS 超模版行数、无图、无旧合并和特殊文本");
}
run().catch(e => { console.error(e); process.exitCode = 1; });
