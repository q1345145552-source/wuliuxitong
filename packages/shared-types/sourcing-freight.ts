/**
 * 工厂货源运费估算（第 95 轮，老板 2026-12-16 定）。后台接口、后台页面、App 页面、测试共用这一份，别各写一份。
 *
 * - 估算用货源后台自己的「估算运价表」，不接财务系统2。
 * - 运价按 仓库 × 运输方式 × 货型 分别设，单位：人民币分 / 立方米。Double H 只用义乌、广州两个仓 → 16 个价。
 * - 时效按 仓库 × 运输方式 填「约 X–Y 天」→ 4 组。
 * - 低消照财务系统2：海运 0.5 方、陆运 0.3 方。
 * - 运费包清关和进口税（App 文案的事）。报价单不加运费。
 *
 * ⚠️ 算钱一律走整数（方数按「千分之一方」、尺寸按「0.1 厘米」、金额按「分」），中间用 BigInt，
 *    不让 0.1 + 0.2 这种浮点误差影响结果。
 */
import { CARGO_TYPES, CARGO_TYPE_ZH, type CargoType } from "./cargo-type";

export { CARGO_TYPES, CARGO_TYPE_ZH, type CargoType };

/** ⚠️ 顺序就是各处显示的顺序 */
export const SOURCING_WAREHOUSES = ["wh_yiwu_01", "wh_guangzhou_01"] as const;
export type SourcingWarehouseId = (typeof SOURCING_WAREHOUSES)[number];
export const SOURCING_WAREHOUSE_ZH: Record<SourcingWarehouseId, string> = {
  wh_yiwu_01: "义乌",
  wh_guangzhou_01: "广州",
};

export const TRANSPORT_MODES = ["sea", "land"] as const;
export type TransportMode = (typeof TRANSPORT_MODES)[number];
export const TRANSPORT_MODE_ZH: Record<TransportMode, string> = { sea: "海运", land: "陆运" };

/** 低消（立方米），照财务系统2 */
export const FREIGHT_MIN_CBM: Record<TransportMode, number> = { sea: 0.5, land: 0.3 };

/** 装箱规格的范围（接口校验、数据库 CHECK、页面输入框共用） */
export const CARTON_CM_MAX = 9999.9;
export const UNITS_PER_CARTON_MAX = 1_000_000;
/** 估算单价范围：1 分 到 100 万元 / 方 */
export const FREIGHT_PRICE_MAX_FEN = 100_000_000;
/** 时效（天）范围 */
export const TRANSIT_DAYS_MAX = 365;

export const isSourcingWarehouse = (v: unknown): v is SourcingWarehouseId =>
  typeof v === "string" && (SOURCING_WAREHOUSES as readonly string[]).includes(v);
export const isTransportMode = (v: unknown): v is TransportMode =>
  typeof v === "string" && (TRANSPORT_MODES as readonly string[]).includes(v);
export const isCargoType = (v: unknown): v is CargoType =>
  typeof v === "string" && (CARGO_TYPES as readonly string[]).includes(v);

/** 合法的外箱尺寸：有限数、> 0、≤ 9999.9、最多 1 位小数（0.1+0.2 这种算出来的也认） */
export function isCartonCm(v: unknown): v is number {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > CARTON_CM_MAX) return false;
  return Math.abs(v * 10 - Math.round(v * 10)) < 1e-6;
}

export function isUnitsPerCarton(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= UNITS_PER_CARTON_MAX;
}

/** 产品上 6 项装箱规格（键名同接口） */
export const CARTON_SPEC_KEYS = ["cartonLengthCm", "cartonWidthCm", "cartonHeightCm", "unitsPerCarton", "cargoType", "shipWarehouseId"] as const;
export type CartonSpecKey = (typeof CARTON_SPEC_KEYS)[number];
export const CARTON_SPEC_ZH: Record<CartonSpecKey, string> = {
  cartonLengthCm: "外箱长",
  cartonWidthCm: "外箱宽",
  cartonHeightCm: "外箱高",
  unitsPerCarton: "每箱个数",
  cargoType: "货型",
  shipWarehouseId: "发货仓",
};

/* ══════════════════════════ 估算算法（纯函数） ══════════════════════════ */

/** 厘米 → 整数的 0.1 厘米（0.1 + 0.2 → 3） */
const tenths = (cm: number): bigint => BigInt(Math.round(cm * 10));
/** 立方米 → 整数的千分之一方（0.5 → 500） */
const milli = (cbm: number): bigint => BigInt(Math.round(cbm * 1000));

/** 非负整数除法，四舍五入（.5 进位） */
function divRound(n: bigint, d: bigint): bigint {
  return (n * 2n + d) / (d * 2n);
}

function toSafeNumber(n: bigint): number {
  const v = Number(n);
  if (!Number.isSafeInteger(v)) throw new RangeError("估算结果超出范围");
  return v;
}

export interface FreightEstimateInput {
  /** 数量（个），正整数 */
  qty: number;
  /** 每箱个数 */
  unitsPerCarton: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  /** 这种运输方式的单价，人民币分 / 立方米 */
  pricePerCbmFen: number;
  /** 低消，立方米（FREIGHT_MIN_CBM[mode]） */
  minCbm: number;
}

export interface FreightEstimate {
  /** 箱数 = ceil(数量 / 每箱个数) */
  cartons: number;
  /** 方数 = 箱数 × 长 × 宽 × 高 / 1,000,000，四舍五入到 3 位小数 */
  cbm: number;
  /** 计费方数 = max(方数, 低消) */
  billableCbm: number;
  /** 运费（分）= round(计费方数 × 单价) */
  freightFen: number;
}

/**
 * 估一次运费。输入不合法（数量不是正整数、尺寸不对、单价不是正整数、低消为负）返回 null，
 * 调用方显示「暂时估不了」即可，不要自己补默认值。
 */
export function estimateFreight(input: FreightEstimateInput): FreightEstimate | null {
  const { qty, unitsPerCarton, lengthCm, widthCm, heightCm, pricePerCbmFen, minCbm } = input;
  if (!Number.isSafeInteger(qty) || qty <= 0) return null;
  if (!isUnitsPerCarton(unitsPerCarton)) return null;
  if (!isCartonCm(lengthCm) || !isCartonCm(widthCm) || !isCartonCm(heightCm)) return null;
  if (!Number.isSafeInteger(pricePerCbmFen) || pricePerCbmFen <= 0) return null;
  if (typeof minCbm !== "number" || !Number.isFinite(minCbm) || minCbm < 0) return null;

  const cartons = BigInt(Math.ceil(qty / unitsPerCarton));
  // 单箱体积（0.1 cm）³；1 立方米 = 10^9 个（0.1 cm）³，千分之一方 = 10^6 个
  const volume = cartons * tenths(lengthCm) * tenths(widthCm) * tenths(heightCm);
  const cbmMilli = divRound(volume, 1_000_000n);
  const minMilli = milli(minCbm);
  const billableMilli = cbmMilli > minMilli ? cbmMilli : minMilli;
  const freightFen = divRound(billableMilli * BigInt(pricePerCbmFen), 1000n);
  return {
    cartons: toSafeNumber(cartons),
    cbm: toSafeNumber(cbmMilli) / 1000,
    billableCbm: toSafeNumber(billableMilli) / 1000,
    freightFen: toSafeNumber(freightFen),
  };
}

/** 货款（分）= 数量 × 单价（分） */
export function goodsAmountFen(qty: number, unitPriceFen: number): number {
  if (!Number.isSafeInteger(qty) || qty < 0 || !Number.isSafeInteger(unitPriceFen) || unitPriceFen < 0) {
    throw new RangeError("数量和单价必须是非负整数");
  }
  return toSafeNumber(BigInt(qty) * BigInt(unitPriceFen));
}

/** 合计（货款 + 运费）和每个均摊（分，四舍五入） */
export function landedTotal(qty: number, goodsFen: number, freightFen: number): { totalFen: number; perUnitFen: number } {
  if (!Number.isSafeInteger(qty) || qty <= 0) throw new RangeError("数量必须是正整数");
  if (!Number.isSafeInteger(goodsFen) || goodsFen < 0 || !Number.isSafeInteger(freightFen) || freightFen < 0) {
    throw new RangeError("金额必须是非负整数（分）");
  }
  const total = BigInt(goodsFen) + BigInt(freightFen);
  return { totalFen: toSafeNumber(total), perUnitFen: toSafeNumber(divRound(total, BigInt(qty))) };
}

/** 分 → 「¥550」「¥550.50」（审计备注、后台显示用） */
export function formatYuan(fen: number): string {
  const sign = fen < 0 ? "-" : "";
  const abs = Math.abs(fen);
  const yuan = Math.floor(abs / 100);
  const rest = abs % 100;
  return `${sign}¥${yuan}${rest ? `.${String(rest).padStart(2, "0")}` : ""}`;
}
