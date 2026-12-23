/**
 * 员工端「中文 / ไทย」词条总表（第 106 轮起，按批往里加模块）。
 *
 * 每个模块一个文件，各出一份中文、一份泰语：泰语那份的类型写成 Record<中文那份的键, string>，少一个、多一个都编译不过；
 * 各模块的键带前缀（sh 外框、cl 装柜管理、pl 预装柜清单、cs 报关资料），合在一起不许重名（scripts/test-staff-i18n.ts 核对）。
 * 数据本身（客户名、品名、备注、地址）、导出的 Excel、报关单内容不翻。
 *
 * ── 用词对照表（中文 → 泰语；后面几批照用，跟尾货页 clearance-admin 已有的说法一致）──────────────
 *   柜子 / 柜 ............ ตู้（全称 ตู้คอนเทนเนอร์）        柜号 ............ เลขตู้
 *   装柜（动作）.......... โหลดตู้ / โหลดเข้าตู้               装柜管理 ........ จัดการโหลดตู้
 *   已装柜 ............... โหลดเข้าตู้แล้ว                      装柜中 .......... กำลังโหลดตู้
 *   卸柜（把货从柜里拿出）. นำออกจากตู้                        正在卸柜（到港卸货）.. กำลังขนสินค้าออกจากตู้
 *   封柜 / 已封柜 ......... ปิดตู้ / ปิดตู้แล้ว                  暂缓柜 .......... พักตู้ไว้ก่อน
 *   整柜 ................. ตู้เต็ม                              拼柜 ............ ตู้รวม
 *   预装柜清单 / 预装清单 .. รายการเตรียมโหลดตู้ / รายการเตรียมโหลด   预装中 .... กำลังเตรียม
 *   报关资料 / 报关单 ...... ใบขนสินค้า / เอกสารใบขนสินค้า       申报 ............ สำแดง
 *   清关 ................. เคลียร์ศุลกากร                      海关查验 ........ ศุลกากรตรวจสินค้า
 *   运单 ................. ใบขนส่ง                             运单号 .......... เลขใบขนส่ง
 *   父运单 / 子单 ......... ใบขนส่งหลัก（ใบหลัก）/ ใบขนส่งย่อย（ใบย่อย）
 *   票（几票货）........... รายการ                              唛头 ............ มาร์ค
 *   件 ................... ชิ้น                                箱 .............. กล่อง（尾货页 箱 = กล่อง）
 *   海运 / 陆运 ........... ทางเรือ / ทางรถ（跟尾货页一致）       运输方式 ........ วิธีขนส่ง
 *   仓库 ................. โกดัง（义乌仓 โกดังอี้อู、广州仓 โกดังกว่างโจว、东莞仓 โกดังตงกวน、深圳仓 โกดังเซินเจิ้น）
 *   状态 / 推进状态 ........ สถานะ / อัปเดตสถานะ                撤销（退回上一步）.. ย้อนสถานะ
 *   物流轨迹 .............. เส้นทางพัสดุ（按钮「物流轨迹」= ติดตามพัสดุ）  下一站 .... จุดถัดไป
 *   派送 / 派送单 ......... จัดส่ง / ใบจัดส่ง                    尾端派送 ........ จัดส่งปลายทาง
 *   导出（文件）............ ส่งออกไฟล์ / ส่งออก                 备注 ............ หมายเหตุ
 *   船次 / 船名 ........... เที่ยวเรือ / ชื่อเรือ                 到货通知 ........ แจ้งสินค้าถึงโกดัง
 *   待入库 ............... รอรับเข้าโกดัง                        客户 / 员工 / 管理员 .. ลูกค้า / พนักงาน / ผู้ดูแลระบบ
 *   尾货清仓 .............. สินค้าโละสต็อก（尾货页原话）          工厂货源 ........ สินค้าจากโรงงาน（货源页原话）
 *   中文书名号「」 ......... 泰语里用 “ ”
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 */
import { CUSTOMS_TH, CUSTOMS_ZH } from "./customs-sheet";
import { LOADING_TH, LOADING_ZH } from "./container-loading";
import { PRELOADS_TH, PRELOADS_ZH } from "./preloads";
import { SHELL_TH, SHELL_ZH } from "./shell";
import { fillTemplate, type StaffLang } from "../lang";

export { MENU_GROUP_TH, MENU_ITEM_TH, PAGE_TITLE_TH, PHONE_TAB_TH } from "./shell";

/** 按模块登记（测试逐个模块核两边键一样、没有重名） */
export const STAFF_MODULES = {
  shell: { zh: SHELL_ZH, th: SHELL_TH },
  containerLoading: { zh: LOADING_ZH, th: LOADING_TH },
  preloads: { zh: PRELOADS_ZH, th: PRELOADS_TH },
  customsSheet: { zh: CUSTOMS_ZH, th: CUSTOMS_TH },
} as const;

export const STAFF_ZH = { ...SHELL_ZH, ...LOADING_ZH, ...PRELOADS_ZH, ...CUSTOMS_ZH };
export type StaffMsgKey = keyof typeof STAFF_ZH;
export const STAFF_TH: Record<StaffMsgKey, string> = { ...SHELL_TH, ...LOADING_TH, ...PRELOADS_TH, ...CUSTOMS_TH };
export const STAFF_MESSAGES: Record<StaffLang, Record<StaffMsgKey, string>> = { zh: STAFF_ZH, th: STAFF_TH };

/** 取一句并把 {name} 这样的占位换掉 */
export function staffText(lang: StaffLang, key: StaffMsgKey, vars?: Record<string, string | number>): string {
  return fillTemplate(STAFF_MESSAGES[lang][key], vars);
}
