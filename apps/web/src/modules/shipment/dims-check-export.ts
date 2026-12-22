/**
 * 「核对表」导出：发给客户核对长宽高、重量（2026-12-19 老板发来同事手做的表问「系统能不能导出」→ 选 A 加这个导出）。
 *
 * 样子照同事那张表（义乌仓 12-18 那批的手工表）：
 *   · 一种箱子尺寸（= 一条产品行）占一行：件数、长、宽、高（cm）、单项体积（单件的，公式 长×宽×高÷1000000）、单项重量（单件 kg，
 *     产品行上的 weightKg 就是「单箱重」）；
 *   · 同一张运单的 单号 / 唛头 / 运输方式 / 总件数 / 总体积 / 计费体积 合并成一格；
 *   · 渠道（= 系统里的货型）/ 品名 / 国内单号：这张单所有产品行都一样就合并成一格（同事那张就是这样），
 *     不一样（一票几款货）就一行写一行的 —— 不然看不出哪个尺寸是哪个货；
 *   · 宋体 11 号、全部居中、细边框、行高 30，表头浅粉底（同事那张的颜色）；按唛头、再按单号排，一个客户的单挨在一起。
 *
 * 三处口径（2026-12-19）：
 *   1. 不放「比重」那一列 —— 老板定的（「不要这一列」；同事填的「是 / 否」说不清按什么判断）；
 *   下面两条是我先定的、跟他说了，他要不一样再改：
 *   2. 计费体积 = 总体积，跟同事那张一样，**不**按最低起运方数往上补
 *      （运单管理「导出 Excel」那份的「计费体积」是补过的，两份口径不同，别照抄那边）；
 *   3. 唛头用系统里的账号（XHH-7796 这种），不是同事手写的小写不带横杠的写法。
 *
 * 数据全来自运单列表已经拿到的那一份：员工 /staff/shipments、超管 /admin/orders 每张单都带产品行
 * （件数 / 长宽高 / 单箱重 / 货型 / 国内单号），不另外查后台。
 * 整票件数、整票体积跟「导出 Excel」用同一套函数（totalPackageCountOf / totalVolumeOf：拆过柜的父单按整票算，不是剩余量）。
 */
import type { Alignment, Borders, Font, Row } from "exceljs";
import { cargoTypeLabel } from "../../../../../packages/shared-types/cargo-type";
import { isOriginTransferStatus } from "../../../../../packages/shared-types/shipment-status";
import type { OrderProductItem } from "../../services/business-api";
import { transportModeLabel } from "../staff/utils";
import { totalPackageCountOf, totalVolumeOf } from "./ShipmentTableGrid";

/** 一张运单：页面上的列表那一行（员工 / 超管两种都有这些字段）。产品行上的 weightKg 是单箱重（kg）。 */
export interface DimsCheckSourceItem {
  trackingNo?: string | null;
  /** 唛头 = 客户账号 */
  clientId?: string | null;
  transportMode?: string | null;
  itemName?: string | null;
  cargoType?: string | null;
  domesticTrackingNo?: string | null;
  packageCount?: number | null;
  totalPackageCount?: number | null;
  volumeM3?: number | null;
  totalVolumeM3?: number | null;
  products?: OrderProductItem[] | null;
  /** 运单状态：待转出 / 已转出的不进核对表（见 prepareDimsCheck）。 */
  currentStatus?: string | null;
}

export interface DimsCheckLine {
  pieces: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  /** 单件体积（m³）；长宽高缺一个就是 null，表里那格空着、不写公式 */
  unitVolumeM3: number | null;
  /** 单件重量（kg） */
  unitWeightKg: number | null;
  cargo: string;
  itemName: string;
  domesticNo: string;
}

export interface DimsCheckBlock {
  trackingNo: string;
  mark: string;
  transportMode: string;
  lines: DimsCheckLine[];
  /** 这几列整张单都一样 → 合并成一格；不一样就一行写一行的 */
  sameCargo: boolean;
  sameItemName: boolean;
  sameDomesticNo: boolean;
  totalPackageCount: number | null;
  totalVolumeM3: number | null;
  /** 计费体积：先等于总体积（见文件头第 2 条） */
  billedVolumeM3: number | null;
}

/** 表头：顺序同同事那张（去掉最后的「比重」）。改顺序要连下面 writeDimsCheckWorkbook 里的列号一起改。 */
export const DIMS_CHECK_COLUMNS: ReadonlyArray<{ header: string; width: number }> = [
  { header: "单号", width: 16 }, // A
  { header: "唛头", width: 14 }, // B
  { header: "运输方式", width: 10 }, // C
  { header: "件数", width: 8 }, // D
  { header: "长（cm）", width: 10 }, // E
  { header: "宽（cm）", width: 10 }, // F
  { header: "高（cm）", width: 10 }, // G
  { header: "单项体积", width: 12 }, // H
  { header: "单项重量", width: 10 }, // I
  { header: "渠道", width: 10 }, // J
  { header: "品名", width: 18 }, // K
  { header: "国内单号", width: 26 }, // L
  { header: "总件数", width: 9 }, // M
  { header: "总体积", width: 10 }, // N
  { header: "计费体积", width: 10 }, // O
];

/** 整张单只有一个值、跨行合并的列（单号、唛头、运输方式、总件数、总体积、计费体积） */
const ALWAYS_MERGED_COLUMNS = [1, 2, 3, 13, 14, 15] as const;
const CARGO_COLUMN = 10;
const ITEM_NAME_COLUMN = 11;
const DOMESTIC_NO_COLUMN = 12;

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 去掉浮点尾巴（0.06580699999999999 → 0.065807），表里的公式打开时会自己重算 */
function tidy(value: number): number {
  return Math.round(value * 1e10) / 1e10;
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, "zh-CN", { numeric: true });
}

/** 整票件数 / 体积：跟「导出 Excel」同一套函数（拆过柜的父单按整票算） */
function wholeShipmentTotals(item: DimsCheckSourceItem): { pieces: number | null; volumeM3: number | null } {
  return {
    pieces: totalPackageCountOf({ packageCount: item.packageCount, totalPackageCount: item.totalPackageCount, products: item.products ?? undefined }),
    volumeM3: totalVolumeOf({ volumeM3: item.volumeM3, totalVolumeM3: item.totalVolumeM3 }),
  };
}

/**
 * 运单 → 一块一块（一块 = 一张单，几种尺寸几行）。按唛头、再按单号排。
 * 没有产品行的老单只出一行：件数用整票的，长宽高、单件重量空着（只有整票总重，不拿它去除出一个「单件重」来冒充）。
 */
export function buildDimsCheckBlocks(items: ReadonlyArray<DimsCheckSourceItem>): DimsCheckBlock[] {
  const blocks = items.map((item): DimsCheckBlock => {
    const totals = wholeShipmentTotals(item);
    const products = item.products ?? [];
    const lines: DimsCheckLine[] = products.length > 0
      ? products.map((p, i) => {
        const lengthCm = positive(p.lengthCm);
        const widthCm = positive(p.widthCm);
        const heightCm = positive(p.heightCm);
        return {
          pieces: positive(p.packageCount),
          lengthCm,
          widthCm,
          heightCm,
          unitVolumeM3: lengthCm != null && widthCm != null && heightCm != null ? tidy(lengthCm * widthCm * heightCm / 1_000_000) : null,
          unitWeightKg: positive(p.weightKg),
          cargo: cargoTypeLabel([p.cargoType], item.cargoType),
          /* 产品行品名空着（异常老数据）：只有第一行退回整票的品名 —— 整票 itemName 一般存的是第一款的名字（建单 / 到货通知这么存；
             批量导入是几个品名拼起来的），第二行以后退回去会把第一款的名字安到别的款上；第二行以后写「-」，空格子会被看成「同上」
             （2026-12-22 老板「把核对表那个品名小毛病也改了吧」，同员工「导出 Excel」12-21 那次；dsh 建议写「-」）。 */
          itemName: text(p.itemName) || (i === 0 ? text(item.itemName) : "") || "-",
          domesticNo: text(p.domesticTrackingNo) || text(item.domesticTrackingNo),
        };
      })
      : [{
        pieces: totals.pieces,
        lengthCm: null,
        widthCm: null,
        heightCm: null,
        unitVolumeM3: null,
        unitWeightKg: null,
        cargo: cargoTypeLabel([], item.cargoType),
        itemName: text(item.itemName) || "-", // 没有产品行、整票也没品名：写「-」，跟上面产品行、员工导出 Excel 一样
        domesticNo: text(item.domesticTrackingNo),
      }];
    const same = (key: "cargo" | "itemName" | "domesticNo") => lines.every((line) => line[key] === lines[0][key]);
    return {
      trackingNo: text(item.trackingNo) || "-",
      mark: text(item.clientId),
      transportMode: transportModeLabel(item.transportMode),
      lines,
      sameCargo: same("cargo"),
      sameItemName: same("itemName"),
      sameDomesticNo: same("domesticNo"),
      totalPackageCount: totals.pieces,
      totalVolumeM3: totals.volumeM3,
      billedVolumeM3: totals.volumeM3,
    };
  });
  return blocks.sort((a, b) => compareText(a.mark, b.mark) || compareText(a.trackingNo, b.trackingNo));
}

function safeFilePart(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, "_").trim();
}

/** 文件名：只有一个唛头时带上它（拿去发给那个客户），几个客户混在一起就不带 */
export function dimsCheckFileName(blocks: ReadonlyArray<DimsCheckBlock>, today: string): string {
  const marks = [...new Set(blocks.map((b) => b.mark).filter(Boolean))];
  const who = marks.length === 1 ? safeFilePart(marks[0]) : "";
  return `核对表${who ? `_${who}` : ""}_${today}.xlsx`;
}

/** 生成 xlsx。exceljs 按需加载（同集货导出的写法），只有点了这个导出才下载那个包。 */
export async function writeDimsCheckWorkbook(blocks: ReadonlyArray<DimsCheckBlock>): Promise<Uint8Array> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  // 打开时把公式重算一遍（单项体积那列）：缓存值本来就对，这里只是保险
  wb.calcProperties = { ...wb.calcProperties, fullCalcOnLoad: true };
  const ws = wb.addWorksheet("核对表", { properties: { defaultRowHeight: 30 } });
  ws.columns = DIMS_CHECK_COLUMNS.map((c) => ({ width: c.width }));

  const font: Partial<Font> = { name: "宋体", size: 11 };
  const alignment: Partial<Alignment> = { horizontal: "center", vertical: "middle" };
  const thin = { style: "thin" } as const;
  const border: Partial<Borders> = { top: thin, left: thin, bottom: thin, right: thin };
  const styleRow = (row: Row) => {
    row.height = 30;
    for (let col = 1; col <= DIMS_CHECK_COLUMNS.length; col += 1) {
      const cell = row.getCell(col);
      cell.font = font;
      cell.alignment = alignment;
      cell.border = border;
    }
  };

  const header = ws.addRow(DIMS_CHECK_COLUMNS.map((c) => c.header));
  styleRow(header);
  header.eachCell((cell) => {
    // 同事那张表头的颜色：他文件自带配色里的「个性色 6，淡色 60%」= 浅粉 F5B7BF（WPS 默认配色的个性色 6 是 E54C5E）
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF5B7BF" } };
  });

  for (const block of blocks) {
    const first = ws.rowCount + 1;
    block.lines.forEach((line, index) => {
      const rowNo = first + index;
      const head = index === 0;
      const row = ws.addRow([
        head ? block.trackingNo : null,
        head ? block.mark : null,
        head ? block.transportMode : null,
        line.pieces,
        line.lengthCm,
        line.widthCm,
        line.heightCm,
        line.unitVolumeM3 == null ? null : { formula: `E${rowNo}*F${rowNo}*G${rowNo}/1000000`, result: line.unitVolumeM3 },
        line.unitWeightKg,
        block.sameCargo && !head ? null : line.cargo,
        block.sameItemName && !head ? null : line.itemName,
        block.sameDomesticNo && !head ? null : line.domesticNo,
        head ? block.totalPackageCount : null,
        head ? block.totalVolumeM3 : null,
        head ? block.billedVolumeM3 : null,
      ]);
      styleRow(row);
    });
    const last = first + block.lines.length - 1;
    if (last > first) {
      const merged: number[] = [...ALWAYS_MERGED_COLUMNS];
      if (block.sameCargo) merged.push(CARGO_COLUMN);
      if (block.sameItemName) merged.push(ITEM_NAME_COLUMN);
      if (block.sameDomesticNo) merged.push(DOMESTIC_NO_COLUMN);
      for (const col of merged) ws.mergeCells(first, col, last, col);
    }
  }

  const buffer = await wb.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

function saveBytes(bytes: Uint8Array, fileName: string): void {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const blob = new Blob([copy], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // 晚一点再收回：有的浏览器点完马上收回会把下载掐掉
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * 挑进核对表的运单：国内仓待转出 / 已转出的不放（2026-12-19 补审：核对表是发给客户核对尺寸的，表里没有状态列，
 * 这两种票不归我们运了，放进去客户会以为还照常运、照计费体积收）。一张都不剩就报错，不出空表。
 */
export function prepareDimsCheck(items: ReadonlyArray<DimsCheckSourceItem>): { blocks: DimsCheckBlock[]; skipped: number } {
  const kept = items.filter((item) => !isOriginTransferStatus(item.currentStatus ?? ""));
  if (kept.length === 0 && items.length > 0) throw new Error("挑出来的都是待转出 / 已转出的票，这两种不进核对表");
  return { blocks: buildDimsCheckBlocks(kept), skipped: items.length - kept.length };
}

/** 页面点「导出核对表」：生成并下载，回报导了几张单、几行、几张待转出 / 已转出的没放进去 */
export async function downloadDimsCheckWorkbook(
  items: ReadonlyArray<DimsCheckSourceItem>,
  today: string,
): Promise<{ shipments: number; lines: number; fileName: string; skipped: number }> {
  const { blocks, skipped } = prepareDimsCheck(items);
  const bytes = await writeDimsCheckWorkbook(blocks);
  const fileName = dimsCheckFileName(blocks, today);
  saveBytes(bytes, fileName);
  return { shipments: blocks.length, lines: blocks.reduce((n, b) => n + b.lines.length, 0), fileName, skipped };
}
