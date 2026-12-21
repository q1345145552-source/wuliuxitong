/**
 * 员工「运单管理 → 导出 Excel」那张表（运单列表_日期.xlsx）：表里有哪几列、一票几行、哪些格子合并。
 *
 * 2026-12-21 老板看了 11 月义乌仓导出来的表：
 *   · 「不要这几列」：运单状态、收货地址、柜号、产品数量（他在表里框出来的 4 列，问了回「对」）；
 *   · 「一个运单不同的产品怎么分」→ 一种产品一行；「你把运单号那些合并成一格就好了，那些重复的信息」：
 *     整票的信息（运单号、唛头、运输方式、总件数、总重量、总体积、计费体积……）同一票几行合并成一格；
 *     产品自己的（品名、货型、件数、长宽高、单件重量、国内单号）一行写一行的；
 *   · 「然后，好像导出来的单子没唛头」→「不需要客户名字，只要唛头就可以了」：原来的「归属用户」（写客户名字，9-18 老板说保留名字）
 *     改成「唛头」、只写唛头（客户账号），同一个位置。
 * 只改员工这一份；超管「导出 Excel」没动（老板没说要改，按建议先不动）。
 *
 * 整票的数跟原来一样：件数 / 重量 / 体积用 totalPackageCountOf / totalWeightOf / totalVolumeOf（拆过柜的父单按整票，不是剩余量，
 * 2026-09-28 审查修复 #10）；计费体积 = 整票体积按「运费配置」里的低消往上补，读不到配置就不补、列名写「计费体积(未按低消调整)」
 * （2026-08-31 排查报告 24）。这几样一个数都没改，只是同一票几行时合并成一格。
 * 没有产品行的老单只出一行：品名、货型、件数用整票的，长宽高、单件重量空着（只有整票总重，不拿它去除出一个「单件重」来冒充）。
 * 产品行上的 weightKg 是单箱重（kg），所以那一列叫「单件重量」。
 */
import { cargoTypeLabel } from "../../../../../packages/shared-types/cargo-type";
import { domesticNosLabel, domesticNosPerProduct } from "../../../../../packages/shared-types/product-names";
import { isOriginTransferStatus } from "../../../../../packages/shared-types/shipment-status";
import type { ShipmentItem } from "../../services/business-api";
import { formatBeijingTimeShort, formatDateTime, transportModeLabel, warehouseLabelFromId } from "../staff/utils";
import { knownPackageCount, totalPackageCountOf, totalVolumeOf, totalWeightOf } from "./ShipmentTableGrid";

/** 导出要用到的运单字段（员工运单列表 /staff/shipments 的那一行）。 */
export type WaybillExcelItem = Pick<
  ShipmentItem,
  | "trackingNo" | "itemName" | "cargoType" | "clientId" | "receivableAmountCny" | "receivableCurrency"
  | "transportMode" | "shipDate" | "arrivedAt" | "packageCount" | "totalPackageCount" | "weightKg" | "totalWeightKg"
  | "volumeM3" | "totalVolumeM3" | "warehouseId" | "domesticTrackingNo" | "orderId" | "currentStatus" | "updatedAt" | "products"
>;

/** waybill = 整票的（同一票几行合并成一格）；product = 产品自己的（一行写一行的）。 */
type Level = "waybill" | "product";

/**
 * 列的顺序照原来那张表，去掉 4 列、产品那几格旁边加「件数」「单件重量」。width 是 Excel 列宽（字符数）。
 * 全部居中以后列宽不够会两头都被遮住（靠左时至少看得到开头），运单号、品名、国内单号放宽些（国内单号第一行可能带「（整票：…）」）。
 */
export const WAYBILL_EXCEL_COLUMNS = [
  { key: "trackingNo", header: "运单号", level: "waybill", width: 20 },
  { key: "itemName", header: "品名", level: "product", width: 28 },
  { key: "cargo", header: "货型", level: "product", width: 9 },
  { key: "mark", header: "唛头", level: "waybill", width: 14 },
  { key: "receivable", header: "加收金额", level: "waybill", width: 11 },
  { key: "transport", header: "运输方式", level: "waybill", width: 9 },
  { key: "shipDate", header: "发货时间", level: "waybill", width: 12 },
  { key: "totalPieces", header: "总件数", level: "waybill", width: 8 },
  { key: "totalWeight", header: "总重量", level: "waybill", width: 9 },
  { key: "totalVolume", header: "总体积", level: "waybill", width: 9 },
  { key: "pieces", header: "件数", level: "product", width: 7 },
  { key: "lengthCm", header: "长cm", level: "product", width: 7 },
  { key: "widthCm", header: "宽cm", level: "product", width: 7 },
  { key: "heightCm", header: "高cm", level: "product", width: 7 },
  { key: "unitWeight", header: "单件重量", level: "product", width: 9 },
  { key: "billedVolume", header: "计费体积", level: "waybill", width: 12 },
  { key: "warehouse", header: "所属仓库", level: "waybill", width: 9 },
  { key: "domesticNo", header: "国内单号", level: "product", width: 34 },
  { key: "arrivedAt", header: "到仓日期", level: "waybill", width: 12 },
  { key: "editable", header: "可编辑", level: "waybill", width: 7 },
  { key: "updatedAt", header: "更新时间", level: "waybill", width: 17 },
] as const satisfies ReadonlyArray<{ key: string; header: string; level: Level; width: number }>;

type ColumnKey = (typeof WAYBILL_EXCEL_COLUMNS)[number]["key"];
export type WaybillExcelCell = string | number;

export interface WaybillExcelSheet {
  headers: string[];
  widths: number[];
  /** 数据行（不含表头）。同一票合并的格子只在这票第一行有值，下面几行是空串。 */
  rows: WaybillExcelCell[][];
  /** 要合并的格子：数据行下标（从 0 数，不含表头）、列下标（从 0 数），同一列 fromRow 到 toRow。 */
  merges: Array<{ fromRow: number; toRow: number; col: number }>;
  /** 格子上的批注（同样的行列下标）：产品行件数合计跟实收总件数对不上时，在「总件数」那格说明一句。 */
  notes: Array<{ row: number; col: number; text: string }>;
  /** 导了几张运单（行数可能更多：一种产品一行）。 */
  waybills: number;
}

/** 大于 0 的数才写，0 / 空 / 不是数一律「-」（长宽高、单件重量没填时库里可能是 null 或 0）。 */
function positiveOrDash(value: unknown): number | "-" {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : "-";
}

function waybillCells(item: WaybillExcelItem, minVolumeMap: Readonly<Record<string, number>> | null): Record<string, WaybillExcelCell> {
  const volume = totalVolumeOf(item);
  return {
    trackingNo: item.trackingNo ?? "-",
    // 只写唛头（= 客户账号），不写客户名字（2026-12-21 老板「不需要客户名字，只要唛头就可以了」，改掉 9-18 那条「归属用户保留名字」）
    mark: item.clientId ?? "-",
    receivable: item.receivableAmountCny != null ? `${item.receivableCurrency === "THB" ? "THB" : "CNY"} ${item.receivableAmountCny}` : "0",
    transport: transportModeLabel(item.transportMode),
    shipDate: item.shipDate ?? formatDateTime(item.arrivedAt, "-"),
    totalPieces: totalPackageCountOf(item) ?? "-",
    totalWeight: totalWeightOf(item) ?? "-",
    totalVolume: volume ?? "-",
    billedVolume: (volume ?? 0) > 0 ? Math.max(volume!, minVolumeMap?.[item.transportMode ?? ""] ?? 0).toFixed(3) : "-",
    warehouse: warehouseLabelFromId(item.warehouseId),
    arrivedAt: formatDateTime(item.arrivedAt, "-"),
    // 「可编辑」= 能不能开「编辑运单」（2026-10-19 员工也能改；canEdit 管的是只给超管的旧「保存订单信息」，别拿它）
    editable: item.orderId && item.currentStatus !== "pendingInbound" && !isOriginTransferStatus(item.currentStatus) ? "是" : "否",
    // 北京时间「2026-12-02 12:10」（2026-12-02 老板「要」：原来原样写接口时间串，比北京时间慢 8 小时）
    updatedAt: formatBeijingTimeShort(item.updatedAt, "-"),
  };
}

function productRowsOf(item: WaybillExcelItem): Array<Record<string, WaybillExcelCell>> {
  const products = item.products ?? [];
  if (products.length === 0) {
    // 没有产品行的老单：一行，品名 / 货型 / 件数 / 国内单号用整票的
    return [{
      itemName: (item.itemName ?? "").trim() || "-",
      cargo: cargoTypeLabel([], item.cargoType),
      pieces: totalPackageCountOf(item) ?? "-",
      lengthCm: "-", widthCm: "-", heightCm: "-", unitWeight: "-",
      domesticNo: domesticNosLabel([], item.domesticTrackingNo) || "-",
    }];
  }
  // 产品行按接口给的顺序（后端按 sortOrder 排好了）；国内单号拆到每一行，整票另有的真单号写在第一行、标「整票」（去重后跟 domesticNosLabel 一个不少）
  const nos = domesticNosPerProduct(products, item.domesticTrackingNo);
  return products.map((p, i) => ({
    /* 产品行品名空着（异常老数据）：只有第一行退回整票的品名 —— 整票 itemName 存的就是第一款的名字（建单 / 到货通知都这么存），
       第二行以后退回去会把第一款的名字安到别的款上，宁可写「-」（2026-12-21 dsh 第 1 轮建议、第 2 轮必须改）。 */
    itemName: (p.itemName ?? "").trim() || (i === 0 ? (item.itemName ?? "").trim() : "") || "-",
    cargo: cargoTypeLabel([p.cargoType], item.cargoType),
    pieces: knownPackageCount(p.packageCount) ?? "-",
    lengthCm: positiveOrDash(p.lengthCm),
    widthCm: positiveOrDash(p.widthCm),
    heightCm: positiveOrDash(p.heightCm),
    unitWeight: positiveOrDash(p.weightKg),
    domesticNo: nos[i] || "-",
  }));
}

/**
 * 排表：一种产品一行，整票的那几列同一票几行合并成一格（值只写在第一行）。
 * minVolumeMap：「运费配置」里的低消（海运 / 陆运）；null = 没读到，计费体积不补、列名写「未按低消调整」。
 */
export function buildWaybillExcelSheet(
  items: ReadonlyArray<WaybillExcelItem>,
  minVolumeMap: Readonly<Record<string, number>> | null,
): WaybillExcelSheet {
  const headers = WAYBILL_EXCEL_COLUMNS.map((c) => (c.key === "billedVolume" && !minVolumeMap ? "计费体积(未按低消调整)" : c.header));
  const widths = WAYBILL_EXCEL_COLUMNS.map((c) => c.width);
  const rows: WaybillExcelCell[][] = [];
  const merges: WaybillExcelSheet["merges"] = [];
  const notes: WaybillExcelSheet["notes"] = [];
  const totalPiecesCol = WAYBILL_EXCEL_COLUMNS.findIndex((c) => c.key === "totalPieces");
  for (const item of items) {
    const whole = waybillCells(item, minVolumeMap);
    const lines = productRowsOf(item);
    const first = rows.length;
    lines.forEach((line, i) => {
      rows.push(WAYBILL_EXCEL_COLUMNS.map((c) => {
        if (c.level === "product") return line[c.key as ColumnKey] ?? "-";
        return i === 0 ? (whole[c.key as ColumnKey] ?? "-") : "";
      }));
    });
    /* 产品行件数是客户报的，总件数是仓库实收（totalPackageCountOf 先听后端的整票数）：多款货的预报单收货时改了件数（报 3 + 4、实收 9），
       产品行不会跟着改 —— 两个数并排放着会以为导错了，在「总件数」那格写清楚以哪个为准（2026-12-21 dsh 建议）。 */
    const counts = (item.products ?? []).map((p) => knownPackageCount(p.packageCount));
    const total = whole.totalPieces;
    if (counts.length > 0 && counts.every((n) => n != null) && typeof total === "number") {
      const sum = counts.reduce((a: number, n) => a + (n ?? 0), 0);
      if (sum !== total) notes.push({ row: first, col: totalPiecesCol, text: `产品行件数合计 ${sum}，实收 ${total}，以总件数为准` });
    }
    if (lines.length > 1) {
      WAYBILL_EXCEL_COLUMNS.forEach((c, col) => {
        if (c.level === "waybill") merges.push({ fromRow: first, toRow: first + lines.length - 1, col });
      });
    }
  }
  return { headers, widths, rows, merges, notes, waybills: items.length };
}

/**
 * 生成 xlsx。exceljs 按需加载（同「导出核对表」的写法）。
 * 所有格子（含表头）上下、左右都居中：合并的格子不居中 Excel 默认靠下、看着像是跟下一票的；
 * 左右原来是文字靠左、数字靠右，老板 12-21「里面的数据全部都居中放吧，不然有的在左边，有点在右边，看起来很乱」。
 */
export async function writeWaybillExcel(sheet: WaybillExcelSheet): Promise<Uint8Array> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("运单列表");
  ws.columns = sheet.headers.map((header, i) => ({ header, width: sheet.widths[i] }));
  for (const row of sheet.rows) ws.addRow(row);
  ws.eachRow((row) => {
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.alignment = { vertical: "middle", horizontal: "center" };
    });
  });
  // 表头占第 1 行，数据从第 2 行起；exceljs 的行列从 1 数
  for (const n of sheet.notes) ws.getCell(n.row + 2, n.col + 1).note = n.text;
  for (const m of sheet.merges) ws.mergeCells(m.fromRow + 2, m.col + 1, m.toRow + 2, m.col + 1);
  const buffer = await wb.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

/** 在浏览器里把生成好的 xlsx 存下来。 */
export function saveXlsxBytes(bytes: Uint8Array, fileName: string): void {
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
