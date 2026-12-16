import { isKnownServerError, translateServerError } from "../clearance-admin/server-errors";
import { TH, ZH, type ClearanceLang } from "../clearance-admin/messages";

export type Permission = "sourcing_publish" | "sourcing_review";
export const pages = ["inquiries", "quotes", "factories", "products", "review", "categories"] as const;
export type Page = typeof pages[number];

export function canOpen(role: string, permissions: readonly Permission[], page: Page) {
  if (role === "admin") return true;
  if (role !== "staff" || page === "categories") return false;
  if (page === "inquiries" || page === "quotes") return true;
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
  "单价必须大于 0（按分填整数）": "ราคาต้องมากกว่า 0 และมีทศนิยมไม่เกิน 2 ตำแหน่ง",
  "单价最多 100 万元": "ราคาต่อหน่วยสูงสุด 1,000,000 หยวน",
  "单位只能是个、件/套、箱、公斤、米": "เลือกหน่วย ชิ้น ชุด กล่อง กิโลกรัม หรือเมตรเท่านั้น",
};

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
  const count = msg.match(/^还有 (\d+) 件产品属于这个工厂$/);
  if (count) return `ยังมีสินค้า ${count[1]} รายการในโรงงานนี้ จึงลบไม่ได้`;
  const shared = msg.replaceAll("产品", "商品").replaceAll("起订量", "起批量").replaceAll("货源", "尾货");
  return translateServerError(isKnownServerError(shared) ? shared : msg, lang);
}
