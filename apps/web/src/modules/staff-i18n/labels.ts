/**
 * 几个页面共用的名字的泰语版（第 106 轮）：柜子 / 运单状态名、海运陆运、仓库名、预装清单状态、报关资料栏目名。
 *
 * ⚠️ 原来的中文函数一个不改（shipmentStatusZh、loadingModeName、loadingModeProblem、PRELOAD_STATUS_ZH、customs-sheet 的 labels），
 *    别的页面照旧用中文；这里只是新加的泰语对照，切到泰语的页面才来读。
 * 不碰 React，测试脚本直接读。
 */
import { isLoadingMode } from "../../../../../packages/shared-types/loading-mode";
import { shipmentStatusZh } from "../shipment/shipment-status";
import type { StaffLang } from "./lang";

/**
 * 状态名：中文 → 泰语（柜子状态、运单状态共用这一张，按中文名对）。
 * 后端报错里夹着的状态名（例如「这个柜子已经「装柜中」…」）也照这张换。
 */
export const STATUS_NAME_TH: Readonly<Record<string, string>> = {
  "已创建": "สร้างแล้ว",
  "已揽收": "รับสินค้าแล้ว",
  "已入库": "รับเข้าโกดังแล้ว",
  "待入库": "รอรับเข้าโกดัง",
  "国内仓已收货": "โกดังจีนรับสินค้าแล้ว",
  "报关中": "กำลังทำใบขนสินค้า",
  "暂缓柜": "พักตู้ไว้ก่อน",
  "已装柜": "โหลดเข้าตู้แล้ว",
  "装柜中": "กำลังโหลดตู้",
  "已封柜": "ปิดตู้แล้ว",
  "国内海关查验": "ศุลกากรจีนตรวจสินค้า",
  "国内查验放行": "ศุลกากรจีนตรวจผ่านแล้ว",
  "延迟开船": "เรือออกล่าช้า",
  "到港时间更新": "อัปเดตเวลาถึงท่าเรือ",
  "港口封港暂停作业": "ท่าเรือปิด หยุดงานชั่วคราว",
  "已靠泊": "เรือเทียบท่าแล้ว",
  "已开船": "เรือออกแล้ว",
  "泰国海关查验": "ศุลกากรไทยตรวจสินค้า",
  "泰国查验放行": "ศุลกากรไทยตรวจผ่านแล้ว",
  "预约派送": "นัดจัดส่ง",
  "延迟运输": "ขนส่งล่าช้า",
  "已到港": "ถึงท่าเรือแล้ว",
  "运输中": "กำลังขนส่ง",
  "到达凭祥口岸": "ถึงด่านผิงเสียงแล้ว",
  "出口已放行": "ผ่านพิธีส่งออกแล้ว",
  "过境越南": "กำลังผ่านเวียดนาม",
  "老挝边境已放行": "ผ่านด่านลาวแล้ว",
  "口岸滞留": "ติดค้างที่ด่าน",
  "海关查验": "ศุลกากรตรวจสินค้า",
  "清关中": "กำลังเคลียร์ศุลกากร",
  "清关已放行": "เคลียร์ศุลกากรเสร็จแล้ว",
  "正在卸柜": "กำลังขนสินค้าออกจากตู้",
  "已到仓": "ถึงโกดังแล้ว",
  "派送中": "กำลังจัดส่ง",
  "派送完成": "จัดส่งสำเร็จ",
  "已签收": "เซ็นรับแล้ว",
  "异常": "ผิดปกติ",
  "已退回": "ตีกลับแล้ว",
  "国内仓待转出": "โกดังจีนรอโอนออก",
  "国内仓已转出": "โกดังจีนโอนออกแล้ว",
  "已取消": "ยกเลิกแล้ว",
  "未知状态": "สถานะไม่ทราบ",
};

/** 一个中文状态名 → 当前语言（对不上的照原样给，不吞掉） */
export function statusNameIn(lang: StaffLang, zhName: string): string {
  return lang === "th" ? STATUS_NAME_TH[zhName] ?? zhName : zhName;
}

/** 柜子状态（装柜页的 STATUS_LABEL 那张表）：中文照旧查原表；泰语按中文名换。DELIVERING 是派送中的老名字，原表没有 */
export function containerStatusIn(lang: StaffLang, status: string, zhTable: Readonly<Record<string, string>>): string {
  const zh = zhTable[status];
  if (lang !== "th") return zh ?? status;
  if (zh) return STATUS_NAME_TH[zh] ?? zh;
  return status === "DELIVERING" ? STATUS_NAME_TH["派送中"] : status;
}

/** 运单状态：中文就是 shipmentStatusZh 原样；泰语按它给的中文名换 */
export function shipmentStatusIn(lang: StaffLang, status: string | null | undefined): string {
  const zh = shipmentStatusZh(status);
  return lang === "th" ? STATUS_NAME_TH[zh] ?? zh : zh;
}

export const LOADING_MODE_TH = { sea: "ทางเรือ", land: "ทางรถ", none: "ยังไม่ระบุ" } as const;

/** 跟 loadingModeName 一个口径：sea / land，其余都是「未标注」 */
export function loadingModeNameTh(mode: string | null | undefined): string {
  return mode === "sea" ? LOADING_MODE_TH.sea : mode === "land" ? LOADING_MODE_TH.land : LOADING_MODE_TH.none;
}

/** 跟 packages/shared-types/loading-mode.ts 的 loadingModeProblem 同一套判断，说的是泰语（测试两边逐个情况对） */
export function loadingModeProblemTh(container: string | null | undefined, shipment: string | null | undefined): string | null {
  if (!isLoadingMode(container)) return "กรุณาเลือกทางเรือหรือทางรถให้ตู้นี้ก่อน";
  if (!isLoadingMode(shipment)) return "ใบขนส่งนี้ยังไม่ระบุวิธีขนส่ง กรุณาระบุให้ครบก่อน";
  if (container !== shipment) return `ใบขนส่ง${loadingModeNameTh(shipment)}ใส่ในตู้${loadingModeNameTh(container)}ไม่ได้`;
  return null;
}

/** 仓库：按 id 对；后端给的「未知」（老柜子没登记仓库）也换掉 */
export const WAREHOUSE_TH: Readonly<Record<string, string>> = {
  wh_yiwu_01: "โกดังอี้อู",
  wh_guangzhou_01: "โกดังกว่างโจว",
  wh_dongguan_01: "โกดังตงกวน",
  wh_shenzhen_01: "โกดังเซินเจิ้น",
  "未知": "ไม่ทราบ",
};

/** 预装清单状态（PRELOAD_STATUS_ZH 那张） + 页签「全部」 */
export const PRELOAD_STATUS_TH: Readonly<Record<string, string>> = {
  open: "กำลังเตรียม",
  loaded: "โหลดเข้าตู้แล้ว",
  cancelled: "ยกเลิกแล้ว",
  all: "ทั้งหมด",
};

/** 报关资料栏目名（packages/shared-types/customs-sheet.ts 的 labels 那张，键一样；测试核对） */
export const CUSTOMS_FIELD_TH = {
  name: "ชื่อสินค้า", boxes: "จำนวนชิ้น", pcs: "จำนวนต่อกล่อง", kg: "น้ำหนักต่อชิ้น", length: "ยาว", width: "กว้าง",
  height: "สูง", material: "วัสดุ", value: "มูลค่าสินค้า", photo: "รูปภาพ",
} as const;
