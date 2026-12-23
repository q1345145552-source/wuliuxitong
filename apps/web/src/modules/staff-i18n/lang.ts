/**
 * 员工端 / 管理端「中文 / ไทย」切换（第 106 轮，2026-12-23 老板定：/staff、/admin 全部做成可切换，分批做）。
 *
 * - 默认中文；选过以后记在浏览器本地（STAFF_LANG_STORAGE_KEY），刷新、换页都保持。
 * - 跟尾货清仓 / 工厂货源那组页面自己的切换（clearance-admin，默认泰语，键 dh_clearance_admin_lang）分开记，这一轮不合并。
 * - 客户端（/client）、App（/m）不读这里。
 * - 这个文件不碰 React，测试脚本直接读；React 钩子在 useStaffLang.ts。
 * - 词条按模块分文件放在 messages/（用词对照表写在 messages/index.ts 顶上）。
 */

export type StaffLang = "zh" | "th";
export const STAFF_LANGS: readonly StaffLang[] = ["zh", "th"];
export const DEFAULT_STAFF_LANG: StaffLang = "zh";
export const STAFF_LANG_STORAGE_KEY = "dh_staff_lang";

export function isStaffLang(v: unknown): v is StaffLang {
  return v === "zh" || v === "th";
}

/** 把 {name} 这样的占位换掉（只换一遍：值里带 {xx} 也原样留着；没给的占位原样留着） */
export function fillTemplate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (all, name: string) => (name in vars ? String(vars[name]) : all));
}
