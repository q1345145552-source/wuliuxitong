"use client";

/**
 * Double H App 尾货清仓 · 分类（只给管理员）（2026-12-14，尾货清仓第 71 轮）。
 * 员工和管理员共用这一页（管理员菜单也指到这里，跟「到货通知」「客户消息」一样借员工端的页面）。
 * 页面内容在 modules/clearance-admin/CategoriesView.tsx；没权限直接打开网址只显示「没有权限」（ClearanceFrame）。
 */
import ClearanceCategoriesView from "../../../../modules/clearance-admin/CategoriesView";

export default function StaffClearanceCategoriesPage() {
  return <ClearanceCategoriesView />;
}
