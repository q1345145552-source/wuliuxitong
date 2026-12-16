import { isKnownServerError, translateServerError } from "../clearance-admin/server-errors";
import type { ClearanceLang } from "../clearance-admin/messages";

export type Permission = "sourcing_publish" | "sourcing_review";
export const pages = ["factories", "products", "review", "categories"] as const;
export type Page = typeof pages[number];

export function canOpen(role: string, permissions: readonly Permission[], page: Page) {
  if (role === "admin") return true;
  if (role !== "staff" || page === "categories") return false;
  const publish = permissions.includes("sourcing_publish");
  const review = permissions.includes("sourcing_review");
  return page === "factories" ? publish || review : page === "products" ? publish : review;
}

export const units = ["piece", "set", "box", "kg", "meter"] as const;
export function priceFen(value: string) {
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const n = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return n > 0 && n <= 100_000_000 ? n : null;
}

export function thaiYear() {
  return new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
}

export function factoryAge(year: string) {
  const now = thaiYear();
  return /^\d{4}$/.test(year) && +year >= 1900 && +year <= now ? now - Number(year) : null;
}

const thaiErrors: Record<string, string> = {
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
  "单价必须大于 0（按分填整数）": "ราคาต้องมากกว่า 0 และมีทศนิยมไม่เกิน 2 ตำแหน่ง",
  "单价最多 100 万元": "ราคาต่อหน่วยสูงสุด 1,000,000 หยวน",
  "单位只能是个、件/套、箱、公斤、米": "เลือกหน่วย ชิ้น ชุด กล่อง กิโลกรัม หรือเมตรเท่านั้น",
};

export function sourcingError(error: unknown, lang: ClearanceLang) {
  const msg = (error instanceof Error ? error.message : String(error ?? "")).trim();
  if (lang === "zh") return translateServerError(msg, lang);
  if (thaiErrors[msg]) return thaiErrors[msg];
  const year = msg.match(/^成立年份必须是 1900 到 (\d+) 的整数$/);
  if (year) return `ปีที่ก่อตั้งต้องเป็นจำนวนเต็มระหว่าง ค.ศ. 1900 ถึง ${year[1]}`;
  const count = msg.match(/^还有 (\d+) 件产品属于这个工厂$/);
  if (count) return `ยังมีสินค้า ${count[1]} รายการในโรงงานนี้ จึงลบไม่ได้`;
  const shared = msg.replaceAll("产品", "商品").replaceAll("起订量", "起批量").replaceAll("货源", "尾货");
  return translateServerError(isKnownServerError(shared) ? shared : msg, lang);
}
