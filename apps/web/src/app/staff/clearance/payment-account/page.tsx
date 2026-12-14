"use client";

/**
 * Double H App 尾货清仓 · 收款账户（只有 admin；员工直接打开网址只显示「没有权限」）（2026-12-14，尾货清仓第 74 轮）。
 * 页面内容在 modules/clearance-admin/PaymentAccountView.tsx。
 */
import ClearancePaymentAccountView from "../../../../modules/clearance-admin/PaymentAccountView";

export default function StaffClearancePaymentAccountPage() {
  return <ClearancePaymentAccountView />;
}
