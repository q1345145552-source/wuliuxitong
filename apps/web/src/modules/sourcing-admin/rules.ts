import { isKnownServerError, translateServerError } from "../clearance-admin/server-errors";
import { TH, ZH, type ClearanceLang } from "../clearance-admin/messages";
import {
  CARGO_TYPES, CARGO_TYPE_ZH, CARTON_SPEC_KEYS, CARTON_SPEC_ZH, SOURCING_WAREHOUSES, SOURCING_WAREHOUSE_ZH, TRANSPORT_MODES, TRANSPORT_MODE_ZH,
  estimateFreight, isCartonCm, isUnitsPerCarton, type CartonSpecKey,
} from "../../../../../packages/shared-types/sourcing-freight";

export const pages = ["inquiries", "quotes", "factories", "products", "review", "freight", "categories"] as const;
export type Page = typeof pages[number];

export function canOpen(role: string, page: Page) {
  return role === "admin" || (role === "staff" && page !== "categories");
}

export const units = ["piece", "set", "box", "kg", "meter"] as const;
export function priceFen(value: string) {
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const n = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return n > 0 && n <= 100_000_000 ? n : null;
}

/* ── 装箱规格（第 96 轮）：页面输入框是文字，这里转成接口要的数，规则同 packages/shared-types/sourcing-freight.ts ── */

/** 外箱长宽高：最多 4 位整数 + 1 位小数，> 0、≤ 9999.9；空 → null；不合法 → undefined */
export function parseCartonCm(value: string): number | null | undefined {
  const text = value.trim();
  if (!text) return null;
  if (!/^\d{1,4}(?:\.\d)?$/.test(text)) return undefined;
  const n = Number(text);
  return isCartonCm(n) ? n : undefined;
}

/** 每箱个数：1 到 1000000 的整数；空 → null；不合法 → undefined */
export function parseUnitsPerCarton(value: string): number | null | undefined {
  const text = value.trim();
  if (!text) return null;
  if (!/^\d{1,7}$/.test(text)) return undefined;
  const n = Number(text);
  return isUnitsPerCarton(n) ? n : undefined;
}

/** 1 箱的方数（共用算法，保留 3 位小数）；长宽高有一项不合法就是 null */
export function cartonCbm(length: string, width: string, height: string): number | null {
  const [l, w, h] = [length, width, height].map(parseCartonCm);
  if (typeof l !== "number" || typeof w !== "number" || typeof h !== "number") return null;
  return estimateFreight({ qty: 1, unitsPerCarton: 1, lengthCm: l, widthCm: w, heightCm: h, pricePerCbmFen: 1, minCbm: 0 })?.cbm ?? null;
}

/** 缺哪几项（固定顺序，同后台 missingCartonSpec） */
export function missingCarton(spec: Partial<Record<CartonSpecKey, unknown>>): CartonSpecKey[] {
  return CARTON_SPEC_KEYS.filter(k => spec[k] === null || spec[k] === undefined || spec[k] === "");
}

/* ── 估算运价表 ── */
export const freightRoutes = SOURCING_WAREHOUSES.flatMap(warehouseId => TRANSPORT_MODES.map(transportMode => ({ warehouseId, transportMode })));

/** 元（最多 2 位小数）→ 分；空 → null；不合法 → undefined。范围同后台：0.01 元到 100 万元 / 方 */
export function freightPriceFen(value: string): number | null | undefined {
  if (!value.trim()) return null;
  return priceFen(value) ?? undefined;
}

/** 时效两格：都空 → null；1 ≤ 前 ≤ 后 ≤ 365 的整数 → [前, 后]；其他 → undefined */
export function transitDays(min: string, max: string): [number, number] | null | undefined {
  const a = min.trim(), b = max.trim();
  if (!a && !b) return null;
  if (!/^\d{1,3}$/.test(a) || !/^\d{1,3}$/.test(b)) return undefined;
  const lo = Number(a), hi = Number(b);
  return lo >= 1 && lo <= hi && hi <= 365 ? [lo, hi] : undefined;
}

/** 分 → 输入框里的元（580.5 → "580.50"，500 → "500"） */
export function fenToInput(fen: number | null) {
  return fen === null ? "" : fen % 100 ? (fen / 100).toFixed(2) : String(fen / 100);
}

/** 后台审计备注、报错里的中文 仓库·方式·货型 → 泰语（只换已知的词；换完还有中文就说明格式变了，调用方退回原文） */
const freightWordsTh: [string, string][] = [
  ...SOURCING_WAREHOUSES.map(w => [SOURCING_WAREHOUSE_ZH[w], TH[`frWh_${w}`]] as [string, string]),
  ...TRANSPORT_MODES.map(m => [TRANSPORT_MODE_ZH[m], TH[`frMode_${m}`]] as [string, string]),
  ...CARGO_TYPES.map(c => [CARGO_TYPE_ZH[c], TH[`cargo_${c}`]] as [string, string]),
];
function freightLabelTh(label: string) {
  return label.split("·").map(part => freightWordsTh.find(([zh]) => zh === part)?.[1] ?? part).join(" · ");
}
const FREIGHT_LABEL = "((?:义乌|广州)·(?:海运|陆运)(?:·(?:普货|商检货|敏感货|特货))?)";

/** 运价表修改记录的一句话（「义乌·海运·普货 ¥500/方 → ¥580.50/方」「广州·陆运 时效 未设 → 约 5–8 天」）按界面语言显示 */
export function freightRemark(remark: string | null, lang: ClearanceLang) {
  const text = remark ?? "";
  if (lang === "zh") return text;
  const value = (v: string) => v === "未设" ? TH.frUnset
    : v.replace(/^约 (\d+)–(\d+) 天$/, (_, a, b) => TH.frDaysText.replace("{min}", a).replace("{max}", b)).replace(/\/方$/, "/คิว");
  const m = text.match(new RegExp(`^${FREIGHT_LABEL}( 时效)? (.+?) → (.+)$`));
  if (!m) return text;
  const out = `${freightLabelTh(m[1])}${m[2] ? ` ${TH.frTransit}` : ""} ${value(m[3])} → ${value(m[4])}`;
  return /[\u4e00-\u9fff]/.test(out) ? text : out;
}

export function thaiYear() {
  return new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
}

export function factoryAge(year: string) {
  const now = thaiYear();
  return /^\d{4}$/.test(year) && +year >= 1900 && +year <= now ? now - Number(year) : null;
}

const thaiErrors: Record<string, string> = {
  "缺少询价编号": "ไม่มีเลขคำขอราคา",
  "询价编号有误": "เลขคำขอราคาไม่ถูกต้อง",
  "找不到这张询价": "ไม่พบคำขอราคานี้",
  "询价状态不对": "สถานะคำขอราคาไม่ถูกต้อง",
  "询价类型不对": "ประเภทคำขอราคาไม่ถูกต้อง",
  "时间格式不对": "รูปแบบเวลาไม่ถูกต้อง",
  "只能指定一个翻页方向": "เลือกทิศทางการโหลดได้เพียงทางเดียว",
  "发送太快了，请稍后再试": "ส่งข้อความถี่เกินไป กรุณาลองใหม่ภายหลัง",
  "一条最多 2000 个字": "ข้อความละไม่เกิน 2,000 ตัวอักษร",
  "请填写取消原因（1 到 500 字）": "กรุณากรอกเหตุผลที่ยกเลิก 1–500 ตัวอักษร",
  "产品不存在或已下架": "ไม่พบสินค้าหรือปิดการขายแล้ว",
  "缺少报价单编号": "ไม่มีเลขใบเสนอราคา",
  "找不到这张报价单": "ไม่พบใบเสนอราคานี้",
  "报价单操作不支持预演": "ไม่รองรับการจำลองรายการใบเสนอราคา",
  "报价单分组有误": "กลุ่มใบเสนอราคาไม่ถูกต้อง",
  "只能给待接手或跟进中的询价出单": "ออกใบเสนอราคาได้เฉพาะคำขอที่รอรับงานหรือกำลังติดตาม",
  "今天的报价单号已用完": "เลขใบเสนอราคาของวันนี้เต็มแล้ว",
  "找不到这个客户的这张运单": "ไม่พบเลขพัสดุนี้ของลูกค้ารายนี้",
  "报价单须有 1 到 20 行": "ใบเสนอราคาต้องมี 1–20 รายการ",
  "明细类型有误": "ประเภทรายการไม่ถูกต้อง",
  "数量须为正整数": TH.vQtyInvalid,
  "产品编号有误": "รหัสสินค้าไม่ถูกต้อง",
  "单价须为正整数分且不能超过 1000 万元": "ราคาต้องเป็นจำนวนเต็มเฟินและไม่เกิน 10 ล้านหยวน",
  "单位有误": "หน่วยไม่ถูกต้อง",
  "至少要有一行货品或样品": TH.sqNeed,
  "报价单已失效": "ใบเสนอราคาหมดอายุแล้ว",
  "只能确认待确认的报价单": "ยืนยันได้เฉพาะใบเสนอราคาที่รอยืนยัน",
  "只能操作已确认的报价单": "ดำเนินการได้เฉพาะใบเสนอราคาที่ยืนยันแล้ว",
  "当前进度不能记定金": "ขั้นตอนนี้บันทึกมัดจำไม่ได้",
  "当前状态不能修改尾款记录": "สถานะนี้แก้ไขการรับยอดคงเหลือไม่ได้",
  "当前进度不能退回": "ขั้นตอนนี้ย้อนกลับไม่ได้",
  "只能在入仓时关联运单": "เชื่อมโยงเลขพัสดุได้เมื่อสินค้าเข้าคลังเท่านั้น",
  "只能逐步推进，收定金请单独确认": "ต้องดำเนินการทีละขั้น และยืนยันการรับมัดจำแยกกัน",
  "询价已结束，只能查看": TH.sqClosed,
  [ZH.sqFirstDeposit]: TH.sqFirstDeposit,
  [ZH.sqFirstBalance]: TH.sqFirstBalance,
  [ZH.sqUndoFirst]: TH.sqUndoFirst,
  [ZH.srcReasonInvalid]: TH.srcReasonInvalid,
  [ZH.sqLocked]: TH.sqLocked,
  [ZH.sqAdmin]: TH.sqAdmin,
  [ZH.sqLimit]: TH.sqLimit,
  [ZH.sqPctError]: TH.sqPctError,
  "没有货源发布权限": "ไม่มีสิทธิ์ลงสินค้าจากโรงงาน",
  "没有货源审核权限": "ไม่มีสิทธิ์ตรวจสอบสินค้าจากโรงงาน",
  "没有货源权限": "ไม่มีสิทธิ์เข้าถึงสินค้าจากโรงงาน",
  "上架中的产品要先下架，才能改品名、分类、单位、起订量、工厂": "ต้องปิดการขายก่อนแก้ไขชื่อ หมวดหมู่ หน่วย จำนวนสั่งขั้นต่ำ หรือโรงงาน",
  "请选择工厂": "กรุณาเลือกโรงงาน",
  "找不到这个工厂": "ไม่พบโรงงานนี้",
  "工厂不存在或已删除，请重新选择": "ไม่พบโรงงานหรือโรงงานถูกลบแล้ว กรุณาเลือกใหม่",
  "工厂资料应为不超过 1000 字的文字": "ข้อมูลโรงงานแต่ละช่องต้องไม่เกิน 1,000 ตัวอักษร",
  "工厂名请填写 1 到 120 个字": "กรุณากรอกชื่อโรงงาน 1–120 ตัวอักษรในบรรทัดเดียว",
  "城市请填写 1 到 40 个字": "กรุณากรอกเมือง 1–40 ตัวอักษรในบรรทัดเดียว",
  "中文名格式不对或超过 120 字": "ชื่อภาษาจีนต้องอยู่ในบรรทัดเดียวและไม่เกิน 120 ตัวอักษร",
  // 第 95 轮 装箱规格、估算运价表
  "上架中的产品装箱规格只能改、不能清空": "สินค้าที่วางขายอยู่แก้ไขข้อมูลลังได้ แต่ลบทิ้งไม่ได้",
  "每箱个数要填 1 到 1000000 的整数": "จำนวนต่อลังต้องเป็นจำนวนเต็ม 1–1,000,000",
  "货型只能是普货、商检货、敏感货、特货": "ประเภทสินค้าต้องเป็น สินค้าทั่วไป ต้องตรวจสอบสินค้า สินค้าอ่อนไหว หรือสินค้าพิเศษ",
  "发货仓只能是义乌仓或广州仓": "โกดังส่งสินค้าต้องเป็นโกดังอี้อูหรือโกดังกว่างโจว",
  "仓库只能是义乌仓或广州仓": "โกดังต้องเป็นโกดังอี้อูหรือโกดังกว่างโจว",
  "运输方式只能是海运或陆运": "วิธีขนส่งต้องเป็นทางเรือหรือทางรถ",
  "运价表格式不对": "รูปแบบตารางค่าขนส่งไม่ถูกต้อง",
  "一次提交的格子太多": "ส่งข้อมูลมากเกินไปในครั้งเดียว",
  "单价必须大于 0（按分填整数）": "ราคาต้องมากกว่า 0 และมีทศนิยมไม่เกิน 2 ตำแหน่ง",
  "单价最多 100 万元": "ราคาต่อหน่วยสูงสุด 1,000,000 หยวน",
  "单位只能是个、件/套、箱、公斤、米": "เลือกหน่วย ชิ้น ชุด กล่อง กิโลกรัม หรือเมตรเท่านั้น",
  [ZH.srcCartonNoClear]: TH.srcCartonNoClear,
};

const cartonTh: Record<string, string> = Object.fromEntries(CARTON_SPEC_KEYS.map(k => [CARTON_SPEC_ZH[k], TH[`carton_${k}`]]));

export function sourcingError(error: unknown, lang: ClearanceLang) {
  const msg = (error instanceof Error ? error.message : String(error ?? "")).trim();
  if (lang === "zh") return translateServerError(msg, lang);
  if (Object.hasOwn(thaiErrors, msg)) return thaiErrors[msg];
  const fields: Record<string, string> = { 交期说明: TH.sqDelivery, 品名: TH.colName, 备注: TH.sqRemark,
    作废原因: TH.voidReason, 退回原因: TH.sqReason, 运单号: TH.sqTracking };
  const field = msg.match(/^(.+)填写有误，最多 (\d+) 字$/);
  if (field && Object.hasOwn(fields, field[1])) return `${fields[field[1]]}ไม่ถูกต้อง สูงสุด ${field[2]} ตัวอักษร`;
  const year = msg.match(/^成立年份必须是 1900 到 (\d+) 的整数$/);
  if (year) return `ปีที่ก่อตั้งต้องเป็นจำนวนเต็มระหว่าง ค.ศ. 1900 ถึง ${year[1]}`;
  const carton = msg.match(/^装箱规格没填齐：缺 (.+)$/);
  if (carton) return TH.srcCartonMissing.replace("{name}", carton[1].split("、").map((k) => cartonTh[k] ?? k).join(", "));
  const cm = msg.match(/^(外箱长|外箱宽|外箱高)要填大于 0、不超过 9999.9 的数（厘米，最多 1 位小数）$/);
  if (cm) return TH.srcCartonCmInvalid.replace("{name}", cartonTh[cm[1]]);
  // 第 95 轮运价表接口里带 仓库·方式（·货型）的报错
  const freight = msg.match(new RegExp(`^${FREIGHT_LABEL}(：单价要填 0\\.01 元到 100 万元 / 方（按分填整数），或者清空| 重复提交了| 时效：两个天数都要填 1 到 (\\d+) 的整数，前一个不能大于后一个；或者都清空| 时效重复提交了)$`));
  if (freight) {
    const label = freightLabelTh(freight[1]);
    if (freight[2].startsWith("：")) return TH.frPriceInvalid.replace("{name}", label);
    if (freight[2] === " 重复提交了") return `${label}: ส่งซ้ำกัน`;
    if (freight[2] === " 时效重复提交了") return `${label} ${TH.frTransit}: ส่งซ้ำกัน`;
    return TH.frDaysInvalid.replace("{name}", label).replace("365", freight[3]);
  }
  const count = msg.match(/^还有 (\d+) 件产品属于这个工厂$/);
  if (count) return `ยังมีสินค้า ${count[1]} รายการในโรงงานนี้ จึงลบไม่ได้`;
  const shared = msg.replaceAll("产品", "商品").replaceAll("起订量", "起批量").replaceAll("货源", "尾货");
  return translateServerError(isKnownServerError(shared) ? shared : msg, lang);
}
