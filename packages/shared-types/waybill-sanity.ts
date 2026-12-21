/**
 * 录入「数不太正常」提醒（2026-12-22 老板定；起因见 docs/sessions/2026-12-22-data-sanity.md）。
 *
 * YW0001826 把 5 托录成了 500 箱 → 整票 456.5 方、100 万公斤，财务照这个数算出运费 ¥365,200，
 * 它所在的柜子合计 532 方也没人发现。所以录入 / 修改件数、尺寸、重量、方数时，数超出下面这几条就提醒：
 * **不拦死**（真有大票）—— 弹提醒写清是哪一项、现在多少、正常多少，录入员点「我核对过，确实是这个数」才存，
 * 后端记下是谁、什么时候确认的。
 *
 * ⚠️ 这几个数跟财务系统2 那边的检查是同一套，以后要改两边一起改（老板 12-22）。
 * 前后端都用这一份：页面上算的 key 跟后端算的一模一样，确认过的 key 后端才认。
 */

export const WAYBILL_SANITY_LIMITS = {
  /** 一票整票方数超过这个就提醒（财务正式库 1,109 票散货：中位数 0.42 方，99% 在 11 方以内） */
  maxVolumeM3: 60,
  /** 每方比重（整票重量 ÷ 整票方数）超过这个就提醒；焊条托盘本来就 1,900～2,400，老板「不完全拦，提醒就行了」 */
  maxDensityKgPerM3: 1500,
  /** 每方比重低于这个就提醒（波纹管这类又轻又占地方的会碰到，提醒就行） */
  minDensityKgPerM3: 20,
  /** 单件（每箱 / 每托）重量超过这个就提醒；焊条一托 2000 公斤是真的，所以定 3000（老板选的） */
  maxPieceWeightKg: 3000,
  /** 一个柜装进去的方数合计超过这个就提醒；柜型那一栏不准（大半写 20 尺），先不分柜型 */
  maxContainerVolumeM3: 85,
} as const;

export type WaybillSanityCode = "VOLUME_HIGH" | "DENSITY_HIGH" | "DENSITY_LOW" | "PIECE_WEIGHT_HIGH" | "CONTAINER_VOLUME_HIGH";

export interface WaybillSanityIssue {
  code: WaybillSanityCode;
  /**
   * 现在的数。按数据库存的精度先取整（方数 3 位小数、重量 2 位），比重留 1 位（明显超出时取整到个位）——
   * **拿来判断的就是这个数**，所以弹框上写的「现在多少」一定在界限外面，不会出现「60 方，正常不超过 60 方」（dsh 第 1 轮）。
   */
  value: number;
  /** 正常的界限 */
  limit: number;
  /** 单件重量那条：是哪一款（产品行品名）；整票那几条不带 */
  itemName?: string;
}

export interface WaybillSanityInput {
  /** 整票方数（要写进库的那个） */
  volumeM3: number | null | undefined;
  /** 整票重量（公斤） */
  weightKg: number | null | undefined;
  /** 整票件数（没有产品行时用整票重量 ÷ 件数当单件重量） */
  packageCount?: number | null;
  /** 产品行：weightKg 是每件（每箱 / 每托）的，不是这一款的总重 */
  products?: ReadonlyArray<{ itemName?: string | null; packageCount?: number | null; weightKg?: number | null }> | null;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const round = (n: number, digits: number): number => {
  const f = 10 ** digits;
  return Math.round((n + Number.EPSILON) * f) / f;
};
/**
 * 按数据库精度取整（整票重量 Decimal(10,2)、整票方数 Decimal(10,3)）：存进库的就是这个数，判断也用它（dsh 第 1 轮：60.0004 方存进去是 60.000，不该问）。
 * 产品行单件重在库里是 Float，录入时卡成最多 2 位小数（requireDecimal DECIMAL_10_2），这里也按 2 位取整。
 */
const kg = (n: number): number => round(n, 2);
const m3 = (n: number): number => round(n, 3);

/** 一票货的整票数有没有不正常的地方（空数组 = 都正常） */
export function waybillSanityIssues(input: WaybillSanityInput): WaybillSanityIssue[] {
  const L = WAYBILL_SANITY_LIMITS;
  const issues: WaybillSanityIssue[] = [];
  const rawVolume = num(input.volumeM3);
  const rawWeight = num(input.weightKg);
  const volume = rawVolume === null ? null : m3(rawVolume);
  const weight = rawWeight === null ? null : kg(rawWeight);
  if (volume !== null && volume > L.maxVolumeM3) {
    issues.push({ code: "VOLUME_HIGH", value: volume, limit: L.maxVolumeM3 });
  }
  if (volume !== null && weight !== null && volume > 0 && weight > 0) {
    // 先抹掉除法的浮点尾巴（20100.67 ÷ 13.4 正好 1500.05，直接算是 1500.0499999…，会被舍成 1500.0；dsh 第 2 轮）
    const d = Number((weight / volume).toPrecision(12));
    const d1 = round(d, 1);
    if (d1 > L.maxDensityKgPerM3) {
      // 超出 1 公斤以上的取整到个位好看（1,991）；刚刚超出一点的留 1 位（1,500.5），显示的跟判断用的一样
      issues.push({ code: "DENSITY_HIGH", value: d1 >= L.maxDensityKgPerM3 + 1 ? Math.round(d) : d1, limit: L.maxDensityKgPerM3 });
    } else if (d1 < L.minDensityKgPerM3) {
      issues.push({ code: "DENSITY_LOW", value: d1, limit: L.minDensityKgPerM3 });
    }
  }
  // 单件重量：产品行填了单件重就看它 —— 不管件数填没填（到货通知允许件数先空着，单件重已经存进去了；dsh 第 1 轮）
  const withWeight = (input.products ?? []).filter((p) => p && num(p.weightKg) !== null);
  if (withWeight.length > 0) {
    for (const p of withWeight) {
      const w = kg(num(p.weightKg)!);
      if (w > L.maxPieceWeightKg) {
        issues.push({ code: "PIECE_WEIGHT_HIGH", value: w, limit: L.maxPieceWeightKg, itemName: (p.itemName ?? "").trim() || undefined });
      }
    }
  } else {
    // 没有产品行（或产品行都没填单件重量）：整票重量 ÷ 件数 当单件
    const pk = num(input.packageCount);
    if (pk !== null && pk > 0 && weight !== null && weight > 0 && kg(weight / pk) > L.maxPieceWeightKg) {
      issues.push({ code: "PIECE_WEIGHT_HIGH", value: kg(weight / pk), limit: L.maxPieceWeightKg });
    }
  }
  return issues;
}

/** 一个柜装进去的方数合计不正常就返回那一条，正常返回空数组 */
export function containerSanityIssues(totalVolumeM3: number | null | undefined): WaybillSanityIssue[] {
  const raw = num(totalVolumeM3);
  const v = raw === null ? null : m3(raw);
  if (v === null || v <= WAYBILL_SANITY_LIMITS.maxContainerVolumeM3) return [];
  return [{ code: "CONTAINER_VOLUME_HIGH", value: v, limit: WAYBILL_SANITY_LIMITS.maxContainerVolumeM3 }];
}

/**
 * 一组提醒的「指纹」：录入员确认的就是这一份。前后端同一个算法，后端只认跟自己算出来一样的。
 * 空数组返回空串。顺序无关。不带品名：只改品名、数没动不算「问题变了」，不再问一遍（dsh 第 1 轮）；品名照样记在确认记录里。
 */
export function sanityKey(issues: ReadonlyArray<WaybillSanityIssue>): string {
  return issues
    .map((i) => `${i.code}:${i.value}`)
    .sort()
    .join("|");
}

/**
 * 要不要提醒：现在的问题跟库里原来那份的问题一模一样（比如只改了备注、数没动）就不再提醒；
 * 新建（原来没有）或数变了、问题变了才提醒。
 */
export function sanityNeedsConfirm(next: ReadonlyArray<WaybillSanityIssue>, before: ReadonlyArray<WaybillSanityIssue> | null): boolean {
  if (next.length === 0) return false;
  return before === null || sanityKey(next) !== sanityKey(before);
}

/** 中文（网页）、泰文 / 英文（手机 app 有这两种界面；dsh 第 1 轮：英文界面别弹中文框） */
export type SanityLanguage = "zh" | "th" | "en";

const fmt = (n: number): string => n.toLocaleString("en-US", { maximumFractionDigits: 3 });

/** 一条提醒的说法（录入员看得懂的话） */
export function sanityIssueText(issue: WaybillSanityIssue, language: SanityLanguage = "zh"): string {
  const v = fmt(issue.value);
  const l = fmt(issue.limit);
  const name = issue.itemName ? (language === "en" ? `"${issue.itemName}": ` : `「${issue.itemName}」`) : "";
  if (language === "en") {
    switch (issue.code) {
      case "VOLUME_HIGH": return `Whole shipment ${v} CBM; normally no more than ${l} CBM`;
      case "DENSITY_HIGH": return `${v} kg per CBM (weight ÷ volume); normally no more than ${l} kg`;
      case "DENSITY_LOW": return `Only ${v} kg per CBM (weight ÷ volume); normally at least ${l} kg`;
      case "PIECE_WEIGHT_HIGH": return `${name}${v} kg per piece; normally no more than ${l} kg per piece`;
      case "CONTAINER_VOLUME_HIGH": return `This container now holds ${v} CBM in total; normally no more than ${l} CBM`;
    }
  }
  if (language === "th") {
    switch (issue.code) {
      case "VOLUME_HIGH": return `ทั้งรายการ ${v} คิว ปกติไม่เกิน ${l} คิว`;
      case "DENSITY_HIGH": return `น้ำหนักต่อคิว ${v} กก. (น้ำหนัก ÷ คิว) ปกติไม่เกิน ${l} กก.`;
      case "DENSITY_LOW": return `น้ำหนักต่อคิวเพียง ${v} กก. (น้ำหนัก ÷ คิว) ปกติไม่ต่ำกว่า ${l} กก.`;
      case "PIECE_WEIGHT_HIGH": return `${name}ชิ้นละ ${v} กก. ปกติไม่เกิน ${l} กก. ต่อชิ้น`;
      case "CONTAINER_VOLUME_HIGH": return `ตู้นี้รวม ${v} คิว ปกติไม่เกิน ${l} คิวต่อตู้`;
    }
  }
  switch (issue.code) {
    case "VOLUME_HIGH": return `整票 ${v} 方，正常一票不超过 ${l} 方`;
    case "DENSITY_HIGH": return `每方 ${v} 公斤（重量 ÷ 方数），正常不超过 ${l} 公斤`;
    case "DENSITY_LOW": return `每方只有 ${v} 公斤（重量 ÷ 方数），正常不低于 ${l} 公斤`;
    case "PIECE_WEIGHT_HIGH": return `${name}单件 ${v} 公斤，正常一件不超过 ${l} 公斤`;
    case "CONTAINER_VOLUME_HIGH": return `这个柜装进去合计 ${v} 方，一个柜正常不超过 ${l} 方`;
  }
}

export const SANITY_DIALOG_TEXT: Record<SanityLanguage, { title: string; intro: string; confirm: string; cancel: string; cancelled: string }> = {
  zh: {
    title: "这个数不太正常，请再核对",
    intro: "下面这几项超出了平常的范围，可能是手输错了（比如多打了一个 0）：",
    confirm: "我核对过，确实是这个数",
    cancel: "回去改",
    cancelled: "没有保存：数不太正常，请核对后再保存",
  },
  th: {
    title: "ตัวเลขนี้ดูผิดปกติ กรุณาตรวจสอบอีกครั้ง",
    intro: "รายการด้านล่างเกินช่วงปกติ อาจพิมพ์ผิด (เช่น พิมพ์ 0 เกินมาหนึ่งตัว):",
    confirm: "ตรวจสอบแล้ว ตัวเลขถูกต้อง",
    cancel: "กลับไปแก้ไข",
    cancelled: "ยังไม่ได้บันทึก: ตัวเลขดูผิดปกติ กรุณาตรวจสอบก่อนบันทึก",
  },
  en: {
    title: "These numbers look unusual — please double-check",
    intro: "The items below are outside the usual range and may be typos (for example an extra 0):",
    confirm: "I've checked — the numbers are right",
    cancel: "Go back and fix",
    cancelled: "Not saved: the numbers look unusual, please check them before saving",
  },
};

/** 后端 409 回包里 data 带的那一份（前台据此弹框、确认后把 sanityKey 放进请求体的 sanityAck 重发） */
export interface SanityConfirmPayload {
  sanityConfirm: true;
  /** 是哪一票 / 哪个柜（弹框标题下面写给录入员看） */
  sanityLabel?: string;
  sanityIssues: WaybillSanityIssue[];
  sanityKey: string;
}

export function isSanityConfirmPayload(v: unknown): v is SanityConfirmPayload {
  const o = v as SanityConfirmPayload | null;
  return !!o && typeof o === "object" && o.sanityConfirm === true && Array.isArray(o.sanityIssues) && typeof o.sanityKey === "string";
}
