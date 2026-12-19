import JSZip from "jszip";
import { lineTotals, summary, type CustomsLine, type SheetMeta, type Snapshot } from "../../../../../packages/shared-types/customs-sheet";
import { fillPictures, type PhotoLoader, type Placement } from "./pictures";
export { toSheetPhoto } from "./pictures";

// 指定员工原件的脱敏副本。校验的是脱敏后的文件，模板缺失或被替换时禁止降级重画。
export const templatePath = "/templates/customs/declaration-v1.xlsx";
const templateHash = "8319cd5556ce882a1735e04ffea4121640defad3c43daba872b78b4a12a73cb6";
const sheetPath = "xl/worksheets/sheet1.xml";
type Detail = { mark: string; reference: string; line: CustomsLine };
type Range = { first: number; last: number };

async function openTemplate(template: ArrayBuffer) {
  if (!globalThis.crypto?.subtle) throw Error("当前浏览器不能校验报关模板，请使用安全连接");
  const digest = await crypto.subtle.digest("SHA-256", template);
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  if (hash !== templateHash) throw Error("报关模板与指定原表不符，请核对模板文件");
  return JSZip.loadAsync(template);
}

function layout({ source, form }: Snapshot) {
  const details: Detail[] = [];
  const groups: Range[] = [];
  const pictures: Placement[] = [];
  for (const [i, bill] of form.bills.entries()) {
    const lines = bill.lines.filter(l => Number(l.boxes) > 0);
    const start = details.length + 2;
    for (const line of lines) details.push({ mark: source.bills[i].mark, reference: bill.reference, line });
    groups.push({ first: start, last: details.length + 1 });
    // 同一票的同款多规格行共用图、名称和材质，不能跨品种、跨票合并。
    for (let j = 0; j < lines.length;) {
      const first = j;
      const product = lines[j++];
      while (j < lines.length && product.name === lines[j].name && product.photo === lines[j].photo
        && product.material === lines[j].material) j++;
      pictures.push({ first: start + first, last: start + j - 1, photo: product.photo });
    }
  }
  const merges: string[] = [];
  for (const col of "ABCDN") {
    for (const { first, last } of "AB".includes(col) ? groups : pictures) {
      if (last > first) merges.push(`${col}${first}:${col}${last}`);
    }
  }
  return { details, merges, pictures, stats: summary(form) };
}

// 分组不变时原样保留每个单元格的样式；分组改变时只在受影响的列借用原表的对应边框。
const examples = { single: 2, first: 4, middle: 36, last: 13 } as const;
function borderRoles(merges: string[]) {
  const roles = new Map<string, keyof typeof examples>();
  for (const ref of merges) {
    const [, col, from, to] = ref.match(/^([ABCDN])(\d+):[ABCDN](\d+)$/)!;
    for (let row = +from; row <= +to; row++) {
      roles.set(col + row, row === +from ? "first" : row === +to ? "last" : "middle");
    }
  }
  return roles;
}

function escapeXml(value: string) {
  return value.replace(/_x([0-9a-f]{4})_/gi, "_x005F_x$1_")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

type Formula = { formula: string; result: number | string };
type Value = string | number | Formula | null | undefined;
function cell(ref: string, style: string, value: Value) {
  const start = `<c r="${ref}"${style ? ` s="${style}"` : ""}`;
  if (value == null || value === "") return start + "/>";
  if (typeof value === "number") return start + `><v>${value}</v></c>`;
  if (typeof value === "string") {
    // 输入一律写文字，含 =、+、@ 等前缀的外部内容不作为公式执行。
    return start + ` t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
  }
  const text = typeof value.result === "string";
  return start + (text ? ' t="str"' : "") + `>${value.formula}<v>${value.result}</v></c>`;
}

function totals(snapshot: Snapshot, { count, volume, weight, rows }: ReturnType<typeof summary>) {
  const end = rows + 1;
  function total(col: string, prefix: string, v: number | null, places: number, suffix = ""): Formula {
    const range = `${col}2:${col}${end}`;
    const format = suffix === "kg" ? "0.0#" : places ? "0." + "0".repeat(places) : "0";
    const display = v == null ? "" : v.toFixed(places);
    return {
      formula: `<f>"${prefix};"&amp;IF(COUNT(${range})=ROWS(${range}),TEXT(SUM(${range}),"${format}")&amp;"${suffix}","待补")</f>`,
      result: prefix + ";" + (v == null ? "待补" : (suffix === "kg" ? display.replace(/0$/, "") : display) + suffix),
    };
  }
  const day = snapshot.form.date;
  return new Map<number, Value>([
    [2, total("M", "总方数", volume, 3)], [3, total("E", "总件数", count, 0)],
    [4, total("I", "总重量", weight, 2, "kg")],
    [5, "日期;" + (day ? day.split("-").slice(1).map(Number).join(".") : "待补")],
    [6, "柜号;" + snapshot.source.containerNo],
  ]);
}

function fillSheet(xml: string, snapshot: Snapshot, { details, merges, stats }: ReturnType<typeof layout>) {
  const rows = xml.match(/<row\b.*?<\/row>/gs)!;
  const header = rows[0];
  const oldRoles = borderRoles(Array.from(xml.matchAll(/<mergeCell ref="([^"]+)"/g), m => m[1]));
  const newRoles = borderRoles(merges);
  const end = details.length + 1;
  const bottom = Math.max(end, 6); // O2:O6 是原表的整柜汇总。
  const info = totals(snapshot, stats);
  const output = [header];
  const unchangedRange = end === rows.length && details.every(({ line: l }) => l.pcs && l.kg && l.length && l.width && l.height);
  // 原表 G/I/M 为共享公式。明细长度变化时，从原表第 2 行取同一计算式并展开，避免悬挂的共享引用。
  const formulas = new Map(Array.from(rows[1].matchAll(/<c r="([GIM])2"[^>]*><f>([^<]+)<\/f>/g), m => [m[1], m[2]]));
  for (let n = 2; n <= bottom; n++) {
    const detail = details[n - 2];
    // 超出原表容量时复制第 40 行（普通完整明细），不复制最后一组的合并边框。
    const original = n <= rows.length ? n : 40;
    const values: Record<string, Value> = { O: info.get(n) };
    if (detail) {
      const { line: l } = detail;
      const t = lineTotals(l);
      const num = (s: string) => s ? Number(s) : undefined;
      Object.assign(values, { A: detail.mark, B: detail.reference, D: l.name, E: t.count, F: num(l.pcs),
        G: t.units, H: num(l.kg), I: t.weight, J: num(l.length), K: num(l.width), L: num(l.height),
        M: t.volume, N: l.material, P: l.value });
    }
    let row = rows[original - 1].replace(/^<row r="\d+"/, `<row r="${n}"`)
      .replace(/<c r="([A-O])\d+" s="(\d+)"(?:\/>|>(.*?)<\/c>)/g, (_, col: string, style: string, formula: string) => {
        if (!detail && col !== "O") return "";
        const ref = col + n;
        const role = newRoles.get(ref);
        if (role !== oldRoles.get(col + original)) {
          style = rows[examples[role ?? "single"] - 1].match(new RegExp(`<c r="${col}[0-9]+" s="([0-9]+)"`))![1];
        }
        let value = values[col];
        if (role === "last" || role === "middle") value = undefined; // 合并区只在左上格写值。
        if (formulas.has(col)) {
          if (!unchangedRange) {
            const expr = formulas.get(col)!.replace(/([A-Z])2/g, (_, letter) => letter + n);
            const required = col === "M" ? `E${n},J${n}:L${n}` : `E${n},${col === "G" ? "F" : "H"}${n}`;
            formula = value == null ? `<f>IF(COUNT(${required})=${col === "M" ? 4 : 2},${expr},"")</f>` : `<f>${expr}</f>`;
          }
          value = { formula, result: typeof value === "number" ? value : "" };
        }
        return cell(ref, style, value);
      });
    // 原 P 列只有表头和列样式。没填货值时不新增任何单元格。
    if (values.P) row = row.replace('spans="1:14"', 'spans="1:16"').replace("</row>", () => cell("P" + n, "", values.P) + "</row>");
    output.push(row);
  }
  const areas = merges.map(ref => `<mergeCell ref="${ref}"/>`).join("");
  return xml.replace(/<dimension ref="A1:AD45"/, `<dimension ref="A1:AD${bottom}"`)
    .replace(/<sheetData>.*?<\/sheetData>/s, () => "<sheetData>" + output.join("") + "</sheetData>")
    .replace(/<mergeCells\b.*?<\/mergeCells>/s, () => areas ? `<mergeCells count="${merges.length}">${areas}</mergeCells>` : "");
}

/** 仅填充已保存版本，原表主题、样式、行列尺寸、冻结、筛选与打印设置均不重写。 */
/** sheet：挂在预装清单上的（还没柜号）文件名用清单号（2026-12-20） */
export async function buildCustomsWorkbook(snapshot: Snapshot & { sheet?: SheetMeta }, version: number, load: PhotoLoader, template: ArrayBuffer) {
  const data = layout(snapshot);
  if (!version || !data.details.length) throw Error("请先保存非空的报关资料");
  const zip = await openTemplate(template);
  const xml = await zip.file(sheetPath)!.async("string");
  zip.file(sheetPath, fillSheet(xml, snapshot, data));
  await fillPictures(zip, data.pictures, load, Number(xml.match(/defaultRowHeight="([\d.]+)"/)![1]));
  const preload = !snapshot.source.containerNo && snapshot.sheet?.kind === "preload";
  const safe = (preload ? snapshot.sheet!.no : snapshot.source.containerNo).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_");
  const { draft } = data.stats;
  return {
    name: `${preload ? "预装清单" : "清单柜号"}：${safe}_V${version}${draft ? "_草稿" : ""}.xlsx`,
    bytes: new Uint8Array(await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })),
  };
}
