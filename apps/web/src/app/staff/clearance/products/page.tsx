"use client";

/**
 * Double H App 尾货清仓 · 商品（要「尾货发布」权限）（2026-12-14，尾货清仓第 71 轮）。
 * 员工和管理员共用这一页（管理员菜单也指到这里，跟「到货通知」「客户消息」一样借员工端的页面）。
 * 页面内容在 modules/clearance-admin/ProductsView.tsx；没权限直接打开网址只显示「没有权限」（ClearanceFrame）。
 */
import ClearanceProductsView from "../../../../modules/clearance-admin/ProductsView";

export default function StaffClearanceProductsPage() {
  return <ClearanceProductsView />;
}
