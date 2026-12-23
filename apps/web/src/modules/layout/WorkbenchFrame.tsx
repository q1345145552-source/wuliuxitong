"use client";

import { useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import type { AuthRole } from "../../auth/auth-session";
import RoleShell from "./RoleShell";
import { useClearanceLang, type ClearanceMsgKey } from "../clearance-admin/i18n";
import { useMyClearanceLang } from "../client-clearance/i18n";
import { billMenu, billTitles, type BillLanguage } from "../customer-bills/navigation";
import { WebBillLanguage } from "../customer-bills/web-language";
import StaffLangSwitch from "../staff-i18n/StaffLangSwitch";
import { useStaffLang } from "../staff-i18n/useStaffLang";
import { PAGE_TITLE_TH } from "../staff-i18n/messages";

/**
 * 工作台外壳挂在根布局上（2026-09-16 导航根治）。
 *
 * 老板反映「切换导航栏白屏闪一下」：原来每个页面自己包 <RoleShell>，侧边栏是普通 <a>，
 * 跨页面整页重开，新页面先画一屏没有侧边栏的骨架。现在外壳只在这里套一次，
 * 左边菜单换页不卸载，只换右边的 children。
 *
 * 路径第一段精确是 admin / staff / client / agent 才套外壳；登录、注册、403 等原样渲染。
 * ⚠️ 新增工作台页面：页面里别再自己包 RoleShell，在下面 PAGE_TITLES 补一行标题即可。
 */

// 放模块级常量：每次渲染拿到的是同一个数组，RoleShell 里的 effect 不会因为引用变化白跑
const SHELL_ROLES: Record<string, AuthRole[]> = {
  admin: ["admin"],
  staff: ["staff", "admin"],
  client: ["client"],
  agent: ["agent"],
};

/** 顶栏标题，照抄各页面原来传给 RoleShell 的 title */
const PAGE_TITLES: Record<string, string> = {
  "/admin": "管理员工作台",
  "/admin/prealerts": "预报单收货确认",
  "/admin/consolidation": "集货拼柜管理",
  "/admin/whr-consolidation": "集货拼柜（仓库版）",
  "/admin/finance": "财务报表",
  "/admin/settlement": "柜子收款",
  "/admin/client-balance": "客户余额",
  "/admin/lmp": "渠道与价格管理（LMP）",
  "/admin/customs": "关务监控",
  "/admin/agents": "代理管理",
  "/admin/app-banners": "轮播图 / 横幅",
  // 整柜三页原来没登记，顶上显示成英文「fcl-containers」（2026-09-28 审查报告第 28 条）
  "/admin/fcl-containers": "整柜管理",
  "/staff/fcl-containers": "整柜管理",
  "/client/fcl-containers": "我的整柜",
  "/staff": "员工工作台",
  "/staff/consolidation": "集货拼柜管理",
  "/staff/whr-consolidation": "集货拼柜（仓库版）",
  "/staff/container-loading": "装柜管理",
  "/staff/container-loading/declaration": "报关资料",
  "/staff/container-loading/preloads": "预装柜清单",
  "/staff/chat": "客户消息",
  "/staff/arrival-notices": "到货通知",
  "/staff/client-accounts": "客户账号",
  // Double H App 尾货清仓（第 71 轮）：页面里另有泰语 / 中文切换，顶栏标题两种都写
  // 尾货清仓三页：这里是兜底（中文，和左侧菜单一致）；实际显示跟着页面右上角的「ไทย / 中文」切换，见下面 CLEARANCE_TITLE_KEYS
  "/staff/sourcing/quotes": "报价单",
  "/staff/sourcing/inquiries": "询价工作台",
  "/staff/sourcing/factories": "货源工厂",
  "/staff/sourcing/products": "货源产品",
  "/staff/sourcing/review": "货源审核",
  "/staff/sourcing/freight": "估算运价表",
  "/staff/sourcing/categories": "货源分类",
  "/staff/clearance/products": "尾货商品",
  "/staff/clearance/review": "尾货审核",
  "/staff/clearance/categories": "尾货分类",
  "/staff/clearance/inquiries": "尾货询单工作台",
  "/staff/clearance/bills": "尾货账单",
  "/staff/clearance/payment-account": "尾货收款账户",
  "/staff/clearance/settlements": "尾货卖家结算",
  "/staff/clearance/reports": "尾货举报",
  "/client": "客户端工作台",
  "/client/imports": "客户端批量下单",
  "/client/consolidation": "集货拼柜",
  "/client/whr-consolidation": "集货拼柜（仓库版）",
  "/client/track": "查国内快递",
  "/client/chat": "在线客服",
  "/client/wallet": "余额",
  "/client/address-book": "常用地址库",
  // 第 101 轮：兜底（中文）；实际显示跟着页面右上角的「ไทย / 中文」切换（这一页自己的语言，默认中文），见 CLIENT_CLEARANCE_TITLE_KEYS
  "/client/my-clearance": "我的尾货",
  "/agent": "代理工作台",
};

/** 尾货清仓三页的顶栏标题跟着这一组页面自己的语言切换走（泰语时全泰语、中文时全中文，第 71 轮） */
const CLEARANCE_TITLE_KEYS: Record<string, ClearanceMsgKey> = {
  "/staff/sourcing/quotes": "src_quotes",
  "/staff/sourcing/inquiries": "src_inquiries",
  "/staff/sourcing/factories": "src_factories",
  "/staff/sourcing/products": "src_products",
  "/staff/sourcing/review": "src_review",
  "/staff/sourcing/freight": "src_freight",
  "/staff/sourcing/categories": "src_categories",
  "/staff/clearance/products": "productsTitle",
  "/staff/clearance/review": "reviewTitle",
  "/staff/clearance/categories": "categoriesTitle",
  "/staff/clearance/inquiries": "inquiriesTitle",
  "/staff/clearance/bills": "billsTitle",
  "/staff/clearance/payment-account": "accountTitle",
  "/staff/clearance/settlements": "settlementsTitle",
  "/staff/clearance/reports": "reportsTitle",
};

/** 网站客户后台「我的尾货」（第 101 轮）：顶栏标题跟着这一页自己的语言（默认中文，跟后台那组分开记） */
const CLIENT_CLEARANCE_TITLE_KEYS: Record<string, ClearanceMsgKey> = {
  "/client/my-clearance": "myTitle",
};

/**
 * 员工端「中文 / ไทย」切换（第 106 轮）管哪些页面：网址第一段是 staff / admin。
 * 尾货清仓、工厂货源两组页面有自己的切换（clearance-admin/i18n，默认泰语），这一轮不合并：那两组页面顶栏不出新开关。
 */
export function staffLangScope(pathname: string): { staffArea: boolean; showSwitch: boolean } {
  const segments = pathname.split("/").filter(Boolean);
  const staffArea = segments[0] === "staff" || segments[0] === "admin";
  const ownSwitch = segments[0] === "staff" && (segments[1] === "clearance" || segments[1] === "sourcing");
  return { staffArea, showSwitch: staffArea && !ownSwitch };
}

export function resolveWorkbench(pathname: string, billLanguage: BillLanguage = "zh"): { allowedRole: AuthRole[]; title: string } | null {
  const segments = pathname.split("/").filter(Boolean);
  const allowedRole = segments[0] ? SHELL_ROLES[segments[0]] : undefined;
  if (!allowedRole) return null;
  const normalized = `/${segments.join("/")}`;
  // 查不到（例如打错地址落到 404）就拿最后一段兜底，外壳照样在
  const title = normalized === billMenu.href ? billTitles[billLanguage] : PAGE_TITLES[normalized] ?? segments[segments.length - 1];
  return { allowedRole, title };
}

export default function WorkbenchFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "";
  const [language, setLanguage] = useState<BillLanguage>("zh");
  const { t: clearanceT } = useClearanceLang();
  const { t: myClearanceT } = useMyClearanceLang();
  const { lang: staffLangNow } = useStaffLang();
  const resolved = resolveWorkbench(pathname, language);
  const myClearanceKey = CLIENT_CLEARANCE_TITLE_KEYS[`/${pathname.split("/").filter(Boolean).join("/")}`];
  const baseWorkbench = resolved && myClearanceKey ? { ...resolved, title: myClearanceT(myClearanceKey) } : resolved;
  if (!baseWorkbench) return <>{children}</>;
  const clearanceKey = CLEARANCE_TITLE_KEYS[`/${pathname.split("/").filter(Boolean).join("/")}`];
  const { staffArea, showSwitch } = staffLangScope(pathname);
  // 员工端、管理端才跟着新开关走；客户端、代理端照旧（传 undefined = 中文，外壳一个字不变）
  const staffLang = staffArea ? staffLangNow : undefined;
  // 泰语时顶栏标题换成 PAGE_TITLE_TH（尾货、货源没登记，照旧）；中文时就是原来那个标题
  const thTitle = staffLang === "th" ? PAGE_TITLE_TH[`/${pathname.split("/").filter(Boolean).join("/")}`] : undefined;
  const workbench = thTitle ? { ...baseWorkbench, title: thTitle } : baseWorkbench;
  const title = clearanceKey ? clearanceT(clearanceKey) : workbench.title;
  return (
    <RoleShell allowedRole={workbench.allowedRole} title={title} variant="a3"
      menuLabels={{ [billMenu.id]: billTitles[language] }}
      staffLang={staffLang} topbarExtra={showSwitch ? <StaffLangSwitch /> : undefined}>
      <WebBillLanguage.Provider value={{ language, setLanguage }}>{children}</WebBillLanguage.Provider>
    </RoleShell>
  );
}
