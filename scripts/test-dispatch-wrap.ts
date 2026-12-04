/** 真导出函数 + 原始 XLSX 模板 + SheetJS 回读；不连网、不连库。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import JSZip from "../apps/web/node_modules/jszip";
import * as XLSX from "../apps/web/node_modules/xlsx";
import { buildLastmileTemplateWorkbook, type LastmileExportData } from "../apps/web/src/modules/lastmile/exportDispatchWorkbooks";

const root = process.cwd();
const failures: string[] = [];
let checks = 0;
const longName = "服装配件家居用品厨房收纳儿童玩具电脑附件".repeat(6).slice(0, 112) + "品名终点";
const names = ["第一种", "第二种", "第三种", "第四种", "第五种", "第六种", "第七种", "第八种", "第九种", "末尾品"];
function data(scope: "container" | "customer", itemName: string, count = 1): LastmileExportData {
  return {
    containerId: "test-container", containerNo: "TEST", containerType: "40HQ", origin: "测试仓", destination: "测试目的仓", carrierInfo: "测试承运人", deliveryNo: "WDTEST", scope,
    carrierName: "测试承运人", driverName: "测试司机", licensePlate: "TEST", phoneNumber: "0800000000", deliveryDate: "2026-09-12", status: "DELIVERING", customerCount: 1,
    shipmentCount: count, signedCount: 0, totalPackageCount: count * 2, totalVolumeM3: count * 0.048, totalWeightKg: count * 19.76, containerNos: ["TEST"], generatedAt: "2026-09-12T00:00:00Z",
    customers: [{ clientId: "TESTCLIENT", contactName: "测试收件人", contactPhone: "0800000000", address: "测试地址", addressLabel: "测试地址",
      shipments: Array.from({ length: count }, (_, i) => ({ lastmileOrderId: `test-lm-${i}`, trackingNo: `TEST${i}`, parentTrackingNo: "", itemName,
        packageCount: 2, packageUnit: "箱", volumeM3: 0.048, weightKg: 19.76, lengthCm: "60/50", widthCm: 40, heightCm: 30, remark: "原样备注", status: "DELIVERING", containerNos: ["TEST"],
        receiverName: "测试收件人", receiverPhone: "0800000000", receiverAddress: "测试地址", products: [] })) }],
  };
}
async function template(scope: "container" | "customer") {
  return fs.readFileSync(path.join(root, "apps/web/public/templates/lastmile", scope === "container" ? "internal-dispatch-template.xlsx" : "customer-receipt-template.xlsx"));
}
async function build(scope: "container" | "customer", itemName: string, count = 1, bytes?: Uint8Array) {
  const input = data(scope, itemName, count);
  const snapshot = JSON.stringify(input);
  const output = await buildLastmileTemplateWorkbook(input, bytes ?? await template(scope));
  assert.equal(JSON.stringify(input), snapshot, "导出不得改写输入");
  const book = XLSX.read(output, { type: "array", cellStyles: true });
  return { output, book, zip: await JSZip.loadAsync(output) };
}
const rowHeight = (sheet: XLSX.WorkSheet, row: number) => Number(sheet["!rows"]?.[row - 1]?.hpt);
/**
 * 样式表只许在 fonts / borders / cellXfs 末尾追加条目，别的一个字不许动（2026-10-07 起：合并区域里面去边框、统一底色
 * 靠追加克隆样式，见 exportDispatchWorkbooks.ts 的 CellStyleEditor；2026-12-04 起有泰文的格子换 Tahoma，追加字体）。
 * 单元格是按「第几个样式」引用的，原有条目改一个字，模板里引用它的格子全跟着变。
 */
function assertStylesOnlyAppended(after: string, before: string, label: string): void {
  const blocks: Array<[string, string]> = [["fonts", "font"], ["borders", "border"], ["cellXfs", "xf"]];
  const strip = (xml: string) => blocks.reduce((x, [b]) => x.replace(new RegExp(`<(?:\\w+:)?${b}\\b[\\s\\S]*?<\\/(?:\\w+:)?${b}>`), `<${b}/>`), xml);
  assert.equal(strip(after), strip(before), `${label}：样式表 fonts / borders / cellXfs 以外的部分被动了`);
  for (const [b, item] of blocks) {
    const list = (xml: string) => [...(new RegExp(`<(?:\\w+:)?${b}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${b}>`).exec(xml)?.[1] ?? "")
      .matchAll(new RegExp(`<(?:\\w+:)?${item}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/(?:\\w+:)?${item}>)`, "g"))].map((m) => m[0]);
    const original = list(before);
    assert.deepEqual(list(after).slice(0, original.length), original, `${label}：样式表 ${b} 原有条目被改了`);
  }
}
async function check(name: string, run: () => Promise<void>) {
  checks += 1;
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`); }
}
async function main() {
  await check("1 actual 13pt container font: 116 CJK name has adequate height", async () => {
    const { book } = await build("container", longName); const s = book.Sheets[book.SheetNames[0]];
    assert.equal(s.C10.v, longName); assert.ok(rowHeight(s, 10) >= 160, `13pt 长品名行高 ${rowHeight(s, 10)}pt 仍不足`);
  });
  for (const [label, separator] of [["LF", "\n"], ["CRLF", "\r\n"], ["CR", "\r"]]) {
    await check(`2 ${label}: ten explicit lines preserved and fit in all three sheets`, async () => {
      for (const scope of ["customer", "container"] as const) {
        const input = names.join(separator); const { book } = await build(scope, input);
        const reference = await build(scope, names.join("\n"));
        for (let i = 0; i < book.SheetNames.length; i++) {
          const s = book.Sheets[book.SheetNames[i]], row = scope === "container" ? 10 : i === 0 ? 6 : 8, col = scope === "container" ? "C" : "D";
          assert.equal(s[`${col}${row}`].v, input, `${scope}/${i} 换行字面内容变了`);
          assert.ok(rowHeight(s, row) >= (scope === "container" ? 160 : 130), `${scope}/${i} 十行高度只有 ${rowHeight(s, row)}pt`);
          assert.equal(rowHeight(s, row), rowHeight(reference.book.Sheets[reference.book.SheetNames[i]], row), "CRLF 应只算一次换行");
        }
      }
    });
  }
  await check("3 explicit breaks plus wrapping accumulate; blank lines are kept", async () => {
    const input = `${"品".repeat(40)}\n\n${names.join("\n")}`;
    const { book } = await build("customer", input); const s = book.Sheets[book.SheetNames[0]];
    assert.equal(s.D6.v, input); assert.ok(rowHeight(s, 6) >= 210, `显式空行/自动折行漏计 ${rowHeight(s, 6)}`);
  });
  await check("4 short names preserve row heights and print geometry; styles only appended; receipt merges untouched, container adds only C3:C4/C5:C6", async () => {
    for (const scope of ["customer", "container"] as const) {
      const source = await template(scope), original = XLSX.read(source, { type: "buffer", cellStyles: true }), originalZip = await JSZip.loadAsync(source);
      const { book, zip } = await build(scope, "鞋 / 包 / 帽");
      const styles = await zip.file("xl/styles.xml")!.async("string"), originalStyles = await originalZip.file("xl/styles.xml")!.async("string");
      // 两种单子都要去掉合并区域里面的边框，样式表只许在末尾追加（2026-10-07）
      assertStylesOnlyAppended(styles, originalStyles, scope);
      for (let i = 0; i < book.SheetNames.length; i++) {
        assert.deepEqual(book.Sheets[book.SheetNames[i]]["!rows"], original.Sheets[original.SheetNames[i]]["!rows"]);
        const a = await zip.file(`xl/worksheets/sheet${i + 1}.xml`)!.async("string"), b = await originalZip.file(`xl/worksheets/sheet${i + 1}.xml`)!.async("string");
        for (const tag of ["cols", "mergeCells", "pageMargins", "pageSetup", "printOptions", "rowBreaks", "colBreaks"]) {
          const re = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*(?:\\/>|>[\\s\\S]*?<\\/(?:\\w+:)?${tag}>)`);
          let expected = re.exec(b)?.[0];
          // 整柜清单表头 C3:C4、C5:C6 模板里漏合并（第 3~6 行别的列都合并了），导出时补上 —— 只许多这两个（2026-10-07）
          if (scope === "container" && tag === "mergeCells" && expected) {
            const count = Number(/\bcount="(\d+)"/.exec(expected)?.[1]);
            expected = expected.replace(/\bcount="\d+"/, `count="${count + 2}"`).replace("</mergeCells>", '<mergeCell ref="C3:C4"/><mergeCell ref="C5:C6"/></mergeCells>');
          }
          assert.equal(re.exec(a)?.[0], expected, `${scope}/${tag} 发生额外改动`);
        }
      }
    }
  });
  await check("5 template font/column changes drive height, including added rows", async () => {
    const zipped = await JSZip.loadAsync(await template("container"));
    const styles = await zipped.file("xl/styles.xml")!.async("string");
    // 改成 15 磅（原来 18 磅）：2026-12-04 起行高封顶 409.5（Excel 上限），18 磅时两种都顶到上限，比不出列宽的作用
    zipped.file("xl/styles.xml", styles.replace(/<sz val="13"\s*\/>/g, '<sz val="15"/>'));
    const bytes = await zipped.generateAsync({ type: "uint8array" });
    const base = await build("container", longName), larger = await build("container", longName, 26, bytes);
    const baseHeight = rowHeight(base.book.Sheets[base.book.SheetNames[0]], 10);
    const largeHeight = rowHeight(larger.book.Sheets[larger.book.SheetNames[0]], 10);
    assert.ok(largeHeight > baseHeight, `模板改成15pt后行高没变 ${baseHeight}/${largeHeight}`);
    // 26 票时一张表放下（2026-12-04 起往下加行，不再复制续页）：加出来的第 35 行也要按实际字体估高
    assert.equal(larger.book.SheetNames.length, 1, "26 票的整柜清单应该只有一张表");
    assert.equal(rowHeight(larger.book.Sheets[larger.book.SheetNames[0]], 35), largeHeight, "加出来的行没按实际字体估高");
    const xml = await zipped.file("xl/worksheets/sheet1.xml")!.async("string");
    zipped.file("xl/worksheets/sheet1.xml", xml.replace(/(<col\b[^>]*min="3"[^>]*width=")[^"]+/, '$112'));
    const narrow = await build("container", longName, 1, await zipped.generateAsync({ type: "uint8array" }));
    assert.ok(rowHeight(narrow.book.Sheets[narrow.book.SheetNames[0]], 10) > largeHeight, "实际列宽没参与估高");
  });
  await check("6 26 shipments: one sheet per kind, every name/dimension/quantity kept, totals cover all rows", async () => {
    for (const scope of ["customer", "container"] as const) {
      const { book } = await build(scope, longName, 26);
      // 2026-12-04 起不再按行数复制续页：一个柜一张清单；一个收货地址中文、泰文各一张，装不下就往下加行
      assert.equal(book.SheetNames.length, scope === "container" ? 1 : 2);
      const qtyCol = scope === "container" ? "D" : "E", volumeCol = scope === "container" ? "E" : "F", weightCol = scope === "container" ? "F" : "G";
      for (let i = 0; i < book.SheetNames.length; i++) {
        const row = scope === "container" ? 10 : i === 0 ? 6 : 8, col = scope === "container" ? "C" : "D", total = row + 26;
        const s = book.Sheets[book.SheetNames[i]], count = 26;
        for (let j = 0; j < count; j++) {
          assert.equal(s[`${col}${row + j}`].v, longName); assert.equal(s[`${qtyCol}${row + j}`].v, 2);
          assert.equal(s[`${volumeCol}${row + j}`].v, 0.048); assert.equal(s[`${weightCol}${row + j}`].v, 19.76);
          // 多尺寸一种产品占一行（2026-12-04）
          if (scope === "container") assert.equal(s[`G${row + j}`].v, "60\n50");
        }
        assert.equal(s[`${volumeCol}${total}`].v, Math.round(count * 0.048 * 1e6) / 1e6);
        assert.equal(s[`${weightCol}${total}`].v, Math.round(count * 19.76 * 100) / 100);
      }
    }
  });
  await check("7 extreme names retain literal content and bounded height", async () => {
    for (const scope of ["customer", "container"] as const) {
      const input = "品".repeat(1000), { book } = await build(scope, input);
      const s = book.Sheets[book.SheetNames[0]], row = scope === "container" ? 10 : 6, col = scope === "container" ? "C" : "D";
      assert.equal(s[`${col}${row}`].v, input); assert.ok(rowHeight(s, row) <= 400, `20行保护失效 ${rowHeight(s, row)}`);
    }
  });
  await check("8 wide Latin letters fit; narrow letters and combining marks are not double width", async () => {
    for (const scope of ["customer", "container"] as const) {
      const text = "W".repeat(120) + "ENDW";
      const wide = await build(scope, text), narrow = await build(scope, "i".repeat(120));
      for (let i = 0; i < wide.book.SheetNames.length; i++) {
        const row = scope === "container" ? 10 : i === 0 ? 6 : 8, col = scope === "container" ? "C" : "D";
        const sheet = wide.book.Sheets[wide.book.SheetNames[i]];
        assert.equal(sheet[`${col}${row}`].v, text);
        assert.ok(rowHeight(sheet, row) >= 190, `${scope}/${i} 宽拉丁字母只有 ${rowHeight(sheet, row)}pt`);
        assert.ok(rowHeight(sheet, row) > rowHeight(narrow.book.Sheets[narrow.book.SheetNames[i]], row), "宽窄字形预算相同");
      }
      const consonants = await build(scope, "ก".repeat(40)), marked = await build(scope, "ก่".repeat(40));
      for (let i = 0; i < consonants.book.SheetNames.length; i++) {
        const row = scope === "container" ? 10 : i === 0 ? 6 : 8;
        assert.equal(rowHeight(consonants.book.Sheets[consonants.book.SheetNames[i]], row), rowHeight(marked.book.Sheets[marked.book.SheetNames[i]], row), "泰文声调组合符不另占一个字宽");
      }
    }
  });
  await check("11 大字号 + 很长的品名：行高封顶在 Excel 上限 409.5，不许写超（超了 Excel 打开报错）", async () => {
    // dsh 12-04 第 2 轮建议：13 磅时最多 20 行 = 355 磅，碰不到封顶，删掉封顶照样全绿。改成 18 磅：20 行要 490 磅
    for (const scope of ["customer", "container"] as const) {
      const zipped = await JSZip.loadAsync(await template(scope));
      const styles = await zipped.file("xl/styles.xml")!.async("string");
      const bigger = styles.replace(/<(x:)?sz val="(?:9|10|11|12|13)"\s*\/>/g, '<$1sz val="18"/>');
      assert.notEqual(bigger, styles, `${scope} 模板的字号写法变了，这项没造出大字号模板`);
      zipped.file("xl/styles.xml", bigger);
      const { book } = await build(scope, "品".repeat(1000), 1, await zipped.generateAsync({ type: "uint8array" }));
      const row = scope === "container" ? 10 : 6;
      assert.equal(rowHeight(book.Sheets[book.SheetNames[0]], row), 409.5, `${scope} 行高没封顶在 409.5：${rowHeight(book.Sheets[book.SheetNames[0]], row)}`);
    }
  });
  console.log(`dispatch-wrap: ${checks - failures.length}/${checks} passed; FAILURES ${failures.length}`);
  if (failures.length) process.exitCode = 1;

}
main().catch((error) => { console.error(error); process.exitCode = 1; });
