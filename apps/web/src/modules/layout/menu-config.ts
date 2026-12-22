import type { AuthRole } from "../../auth/auth-session";
import { AGENT_WHR_FEATURES_ENABLED } from "../agent/agent-features";
import { billMenu } from "../customer-bills/navigation";

export interface MenuItem {
  id: string;
  label: string;
  href: string;
}

export interface RoleFunctionMenuItem {
  id: string;
  label: string;
  href: string;
}

/** 分组菜单 */
export interface MenuGroup {
  groupLabel: string;
  items: RoleFunctionMenuItem[];
}

export const roleMenus: Record<AuthRole, MenuItem[]> = {
  client: [
    { id: "client-home", label: "客户端工作台", href: "/client" },
  ],
  staff: [
    { id: "staff-home", label: "员工工作台", href: "/staff" },
  ],
  admin: [
    { id: "admin-home", label: "管理员工作台", href: "/admin" },
  ],
  agent: [
    { id: "agent-home", label: "代理工作台", href: "/agent" },
  ],
};

export const globalMenus: MenuItem[] = [];

/**
 * 分组菜单（2026-10-02 老板：「把左侧功能区的板块分类一下，现在的太乱了」→ 他选 A）：
 * 按业务线分 —— 散货运单 / 集货拼柜 / 整柜 / 尾端派送 / 客服 / 钱 / 账号 / 配置，每组 2 到 5 样。
 * 原来「运单管理」「我的运单」一组塞了八九样（散货、集货、整柜、客服混在一起）。
 * 只挪位置，每一项的 id、名字、网址都没改（红点、品牌隐藏、测试都按 id 认）。
 * ⚠️ 组名改了的话，sidebar-expanded-groups.ts 的默认展开名单要跟着改。
 */
export const roleFunctionGroups: Record<AuthRole, MenuGroup[]> = {
  admin: [
    {
      groupLabel: "运营看板",
      items: [
        { id: "admin-func-overview", label: "运营看板", href: "/admin#overview" },
      ],
    },
    {
      groupLabel: "运单",
      items: [
        // 到货通知（2026-10-06）：国内仓到货 → 通知客户 → 转运单，排在运单管理前面（先有它才有运单）；页面借员工端的
        { id: "admin-func-arrival", label: "到货通知", href: "/staff/arrival-notices" },
        { id: "admin-func-orders", label: "运单管理", href: "/admin#orders" },
        { id: "admin-func-prealerts", label: "预报单管理", href: "/admin/prealerts" },
        { id: "admin-func-container", label: "装柜管理", href: "/staff/container-loading" },
      ],
    },
    {
      groupLabel: "集货拼柜",
      items: [
        { id: "admin-func-consolidation", label: "集货拼柜", href: "/admin/consolidation" },
        { id: "admin-func-whr-consolidation", label: "集货拼柜(仓库版)", href: "/admin/whr-consolidation" },
      ],
    },
    {
      groupLabel: "整柜",
      items: [
        { id: "admin-func-fcl", label: "整柜询价", href: "/staff#staff-fcl" },
        { id: "admin-func-fcl-containers", label: "整柜管理", href: "/admin/fcl-containers" },
      ],
    },
    {
      groupLabel: "尾端派送",
      items: [
        { id: "admin-func-lastmile", label: "尾端派送", href: "/admin#lastmile" },
        { id: "admin-func-address", label: "尾端地址", href: "/admin#lastmile-address" },
      ],
    },
    {
      groupLabel: "客服与 AI",
      items: [
        // 客服对话（2026-09-28）：跟员工共用一个收件箱，页面借员工端的
        { id: "admin-func-chat", label: "客户消息", href: "/staff/chat" },
        { id: "admin-func-ai-feed", label: "AI知识投喂", href: "/admin#knowledge-feed" },
        { id: "admin-func-ai-list", label: "知识列表", href: "/admin#knowledge-list" },
        { id: "admin-func-ai-memory", label: "AI会话记忆", href: "/admin#ai-memory" },
        { id: "admin-func-ai-gap", label: "AI待补知识", href: "/admin#ai-knowledge-gaps" },
      ],
    },
    {
      // Double H App 尾货清仓（2026-12-14，第 71 轮）：页面借员工端的（/staff/clearance/…）。
      // 商品要「尾货发布」权限、审核要「尾货审核」权限（admin 两项都有）、分类只给 admin；按权限藏哪几项在 RoleShell（clearance-admin/rules.ts）
      // 第 74 轮加：询单工作台、账单（所有员工和管理员）、收款账户（只有 admin）
      // 第 100 轮：所有员工都有发布、审核权限；加卖家结算、举报（所有员工和管理员）
      groupLabel: "尾货清仓",
      items: [
        { id: "admin-func-clearance-products", label: "商品", href: "/staff/clearance/products" },
        { id: "admin-func-clearance-review", label: "审核", href: "/staff/clearance/review" },
        { id: "admin-func-clearance-categories", label: "分类", href: "/staff/clearance/categories" },
        { id: "admin-func-clearance-inquiries", label: "询单工作台", href: "/staff/clearance/inquiries" },
        { id: "admin-func-clearance-bills", label: "账单", href: "/staff/clearance/bills" },
        { id: "admin-func-clearance-payment-account", label: "收款账户", href: "/staff/clearance/payment-account" },
        { id: "admin-func-clearance-settlements", label: "卖家结算", href: "/staff/clearance/settlements" },
        { id: "admin-func-clearance-reports", label: "举报", href: "/staff/clearance/reports" },
      ],
    },
    {
      groupLabel: "工厂货源",
      items: [
        { id: "admin-func-sourcing-inquiries", label: "询价工作台", href: "/staff/sourcing/inquiries" },
        { id: "admin-func-sourcing-quotes", label: "报价单", href: "/staff/sourcing/quotes" },
        { id: "admin-func-sourcing-factories", label: "工厂", href: "/staff/sourcing/factories" },
        { id: "admin-func-sourcing-products", label: "产品", href: "/staff/sourcing/products" },
        { id: "admin-func-sourcing-review", label: "审核", href: "/staff/sourcing/review" },
        // 第 96 轮：估算运价表，员工只读、管理员能改
        { id: "admin-func-sourcing-freight", label: "估算运价表", href: "/staff/sourcing/freight" },
        { id: "admin-func-sourcing-categories", label: "分类", href: "/staff/sourcing/categories" },
      ],
    },
    {
      groupLabel: "财务",
      items: [
        { id: "admin-func-finance", label: "财务管理", href: "/admin/finance" },
        { id: "admin-func-settlement", label: "柜子收款", href: "/admin/settlement" },
        { id: "admin-func-wallet-recharges", label: "充值审核", href: "/admin#wallet-recharges" },
        // 客户余额（2026-11-27，财务系统2 ADR 0191 第 2 轮）：管理员给客户加 / 减 / 冲掉余额、按客户看流水
        { id: "admin-func-client-balance", label: "客户余额", href: "/admin/client-balance" },
      ],
    },
    {
      groupLabel: "账号管理",
      items: [
        { id: "admin-func-staff", label: "员工管理", href: "/admin#staff" },
        { id: "admin-func-clients", label: "客户管理", href: "/admin#clients" },
        { id: "admin-func-agents", label: "代理管理", href: "/admin/agents" },
      ],
    },
    {
      groupLabel: "系统配置",
      items: [
        { id: "admin-func-shipping", label: "运费配置", href: "/admin#shipping-config" },
        { id: "admin-func-lmp", label: "渠道与价格管理", href: "/admin/lmp" },
        { id: "admin-func-customs", label: "关务监控", href: "/admin/customs" },
        // App 首页轮播图（2026-12-13，首页轮播图第 64 轮）：只给管理员，员工菜单里没有（老板选 1B）
        // 第 104 轮：同一页加了「网站客户后台」横幅页签，菜单名改成「轮播图 / 横幅」（网址、编号不变）
        { id: "admin-func-app-banners", label: "轮播图 / 横幅", href: "/admin/app-banners" },
      ],
    },
  ],
  staff: [
    {
      groupLabel: "运单",
      items: [
        // 到货通知（2026-10-06）：国内仓到货 → 通知客户 → 转运单
        { id: "staff-func-arrival", label: "到货通知", href: "/staff/arrival-notices" },
        { id: "staff-func-order-shipment", label: "运单管理", href: "/staff#staff-order-shipment" },
        { id: "staff-func-prealert", label: "预报单审核", href: "/staff#staff-prealert-review" },
        { id: "staff-func-container-loading", label: "装柜管理", href: "/staff/container-loading" },
        { id: "staff-func-ops-tools", label: "入库与标签工具", href: "/staff#staff-ops-tools" },
      ],
    },
    {
      groupLabel: "集货拼柜",
      items: [
        { id: "staff-func-consolidation", label: "集货拼柜", href: "/staff/consolidation" },
        { id: "staff-func-whr-consolidation", label: "集货拼柜(仓库版)", href: "/staff/whr-consolidation" },
        { id: "staff-func-wallet", label: "客户余额", href: "/staff#staff-wallet" },
      ],
    },
    {
      groupLabel: "整柜",
      items: [
        { id: "staff-func-fcl", label: "整柜询价", href: "/staff#staff-fcl" },
        { id: "staff-func-fcl-containers", label: "整柜管理", href: "/staff/fcl-containers" },
      ],
    },
    {
      groupLabel: "尾端派送",
      items: [
        { id: "staff-func-lastmile", label: "尾端派送", href: "/staff#staff-lastmile" },
        { id: "staff-func-address", label: "尾端地址", href: "/staff#staff-address" },
      ],
    },
    {
      groupLabel: "客服",
      items: [
        // 客服对话（2026-09-28，老板：「全部客服都能回」）；这一组默认展开，一进来就看得到红点
        { id: "staff-func-chat", label: "客户消息", href: "/staff/chat" },
      ],
    },
    {
      // Double H App 尾货清仓（2026-12-14，第 71 轮）：商品、审核按两项尾货权限藏（RoleShell）；
      // 第 74 轮起询单工作台、账单所有员工都有，这一组对所有员工显示（没权限的只看到这两项）
      // 第 100 轮起所有员工都有发布、审核权限（不再看勾选）；加卖家结算、举报
      groupLabel: "尾货清仓",
      items: [
        { id: "staff-func-clearance-products", label: "商品", href: "/staff/clearance/products" },
        { id: "staff-func-clearance-review", label: "审核", href: "/staff/clearance/review" },
        { id: "staff-func-clearance-inquiries", label: "询单工作台", href: "/staff/clearance/inquiries" },
        { id: "staff-func-clearance-bills", label: "账单", href: "/staff/clearance/bills" },
        { id: "staff-func-clearance-settlements", label: "卖家结算", href: "/staff/clearance/settlements" },
        { id: "staff-func-clearance-reports", label: "举报", href: "/staff/clearance/reports" },
      ],
    },
    {
      groupLabel: "工厂货源",
      items: [
        { id: "staff-func-sourcing-inquiries", label: "询价工作台", href: "/staff/sourcing/inquiries" },
        { id: "staff-func-sourcing-quotes", label: "报价单", href: "/staff/sourcing/quotes" },
        { id: "staff-func-sourcing-factories", label: "工厂", href: "/staff/sourcing/factories" },
        { id: "staff-func-sourcing-products", label: "产品", href: "/staff/sourcing/products" },
        { id: "staff-func-sourcing-review", label: "审核", href: "/staff/sourcing/review" },
        // 第 96 轮：估算运价表，员工只读、管理员能改
        { id: "staff-func-sourcing-freight", label: "估算运价表", href: "/staff/sourcing/freight" },
      ],
    },
    {
      groupLabel: "账号",
      items: [
        // 员工给客户重置密码（2026-10-19 老板拍板「给员工加权限」）
        { id: "staff-func-client-accounts", label: "客户账号", href: "/staff/client-accounts" },
      ],
    },
  ],
  client: [
    {
      groupLabel: "运单",
      items: [
        { id: "client-func-query", label: "运单查询", href: "/client#client-query" },
        { id: "client-func-prealert", label: "预报单", href: "/client#client-prealert" },
        { id: "client-func-imports", label: "批量下单", href: "/client/imports" },
        // 这一页是跳快递100查国内快递，不是查湘泰运单 —— 按实际功能命名（2026-08-11）
        { id: "client-func-track", label: "查国内快递", href: "/client/track" },
      ],
    },
    {
      groupLabel: "集货拼柜",
      items: [
        { id: "client-func-consolidation", label: "集货拼柜", href: "/client/consolidation" },
        { id: "client-func-whr-consolidation", label: "集货拼柜(仓库版)", href: "/client/whr-consolidation" },
        { id: "client-func-wallet", label: "余额", href: "/client/wallet" },
      ],
    },
    {
      groupLabel: "整柜",
      items: [
        { id: "client-func-fcl", label: "整柜询价", href: "/client#client-fcl" },
        { id: "client-func-fcl-containers", label: "我的整柜", href: "/client/fcl-containers" },
      ],
    },
    {
      // 第 101 轮（老板 12-18 定）：所有客户都能在网站客户后台上传尾货（App 里不放上传入口）。
      // 网址 /client/my-clearance（接口在 /client/clearance-my-products/…，页面不能跟接口重名）
      groupLabel: "尾货",
      items: [
        { id: "client-func-my-clearance", label: "我的尾货", href: "/client/my-clearance" },
      ],
    },
    {
      groupLabel: "服务",
      items: [
        { id: "client-func-main", label: "主页与AI", href: "/client#client-main" },
        billMenu,
        // 客服对话（2026-09-28）。代理名下的客户按品牌藏掉（branding/brand-core.ts，老板：「代理的不开这个功能」）
        { id: "client-func-chat", label: "在线客服", href: "/client/chat" },
        { id: "client-func-address", label: "地址库", href: "/client/address-book" },
      ],
    },
  ],
  // 代理工作台只有 /agent 一页，分区用 #（/agent/xxx 全留给接口转发，见 next.config.ts）
  agent: [
    {
      groupLabel: "我的客户",
      items: [
        { id: "agent-func-home", label: "首页", href: "/agent#home" },
        { id: "agent-func-shipments", label: "运单", href: "/agent#shipments" },
        // 仓库版集货 / 客户和价格 / 集货余额 / 我的价格 —— 2026-09-18 老板拍板暂时不对代理开放，
        // 开关在 modules/agent/agent-features.ts（改成 true 就全回来，菜单和分区一起）
        ...(AGENT_WHR_FEATURES_ENABLED
          ? [
              { id: "agent-func-whr", label: "仓库版集货", href: "/agent#whr" },
              { id: "agent-func-clients", label: "客户和价格", href: "/agent#clients" },
              { id: "agent-func-wallet", label: "客户余额", href: "/agent#wallet" },
            ]
          : []),
        { id: "agent-func-rebates", label: "返现单", href: "/agent#rebates" },
        // 我的钱包（2026-11-19，财务系统2 第 13 期）：差价钱包，数据在财务系统2，只读。跟上面关着的「集货余额」不是一回事
        { id: "agent-func-my-wallet", label: "我的钱包", href: "/agent#my-wallet" },
        ...(AGENT_WHR_FEATURES_ENABLED ? [{ id: "agent-func-me", label: "我的价格", href: "/agent#me" }] : []),
      ],
    },
  ],
};

/**
 * 手机底部那排常用入口（2026-10-05 老板拍板「2a」：加；入口照我给的那几个）。
 * 只在手机宽度显示（电脑上照旧只有左边菜单）。
 * - menuIds：对应上面菜单里的哪几项（品牌藏掉的菜单这里也跟着藏，名字也跟着品牌改）；
 *   只剩一项就直接跳过去，有好几项（比如两个版本的集货）点了先弹出来让人选。
 * - more：点了打开左边那个完整菜单（里面还有修改密码、退出）。
 */
export interface PhoneTab {
  label: string;
  menuIds?: string[];
  more?: true;
}

export const phoneTabs: Record<AuthRole, PhoneTab[]> = {
  client: [
    { label: "运单", menuIds: ["client-func-query"] },
    { label: "集货", menuIds: ["client-func-consolidation", "client-func-whr-consolidation"] },
    { label: "客服", menuIds: ["client-func-chat"] },
    { label: "我的", more: true },
  ],
  staff: [
    { label: "运单", menuIds: ["staff-func-order-shipment"] },
    { label: "预报单", menuIds: ["staff-func-prealert"] },
    { label: "装柜", menuIds: ["staff-func-container-loading"] },
    { label: "派送", menuIds: ["staff-func-lastmile"] },
    { label: "消息", menuIds: ["staff-func-chat"] },
  ],
  admin: [
    { label: "首页", menuIds: ["admin-func-overview"] },
    { label: "运单", menuIds: ["admin-func-orders"] },
    { label: "集货", menuIds: ["admin-func-consolidation", "admin-func-whr-consolidation"] },
    { label: "账号", menuIds: ["admin-func-staff", "admin-func-clients", "admin-func-agents"] },
    { label: "更多", more: true },
  ],
  // 代理端（老板没单独点，照同一个规矩配上：首页 / 运单 / 返现单 + 更多）
  agent: [
    { label: "首页", menuIds: ["agent-func-home"] },
    { label: "运单", menuIds: ["agent-func-shipments"] },
    { label: "返现单", menuIds: ["agent-func-rebates"] },
    { label: "更多", more: true },
  ],
};

/** 地址里没写 # 时各工作台默认打开哪一栏（底部入口判断「当前在哪」用） */
export const DEFAULT_SECTION_HASH: Record<string, string> = {
  "/client": "#client-main",
  "/staff": "#staff-prealert-review",
  "/admin": "#overview",
  "/agent": "#home",
};
