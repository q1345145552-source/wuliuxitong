"use client";

import type { ReactNode } from "react";
import { useStaffLang } from "./useStaffLang";
import type { StaffLang } from "./lang";

/**
 * 顶栏右上角的「中文 / ไทย」切换（第 106 轮）。只在员工端、管理端顶栏出（尾货清仓、工厂货源那两组页面不出，见 WorkbenchFrame）。
 * 做得很矮（18px），顶栏高度不变 —— 装柜页左边柜子列表的 sticky 位置是照顶栏高度量出来的。
 * 两个按钮的字本身不翻：「中文」「ไทย」各写各的，谁都认得。
 */
export default function StaffLangSwitch() {
  const { lang, setLang, t } = useStaffLang();
  const btn = (value: StaffLang, label: string): ReactNode => (
    <button
      type="button"
      data-staff-lang={value}
      aria-pressed={lang === value}
      onClick={() => setLang(value)}
      style={{
        // 手机上全站按钮有 min-height: 36px（globals.css 手机段），这里压回去，不然选中那颗会撑出框外
        height: 16, minHeight: 16, lineHeight: "16px", padding: "0 8px", fontSize: 12, border: "none", borderRadius: 4, cursor: "pointer",
        background: lang === value ? "var(--c-blue)" : "transparent",
        color: lang === value ? "var(--white)" : "var(--t-strong)",
        fontWeight: lang === value ? 600 : 400,
      }}
    >
      {label}
    </button>
  );
  return (
    <span
      role="group"
      aria-label={t("shLangSwitch")}
      style={{ display: "inline-flex", alignItems: "center", gap: 1, height: 18, boxSizing: "border-box", border: "1px solid var(--l-strong)", borderRadius: 5, background: "var(--white)", flexShrink: 0 }}
    >
      {btn("zh", "中文")}
      {btn("th", "ไทย")}
    </span>
  );
}
