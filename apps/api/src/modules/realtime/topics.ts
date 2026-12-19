/**
 * 实时推送：每个「改数据」的接口算哪一类变化（2026-10-05 老板要做 app：「数据都能连接上，不能有延迟」）。
 *
 * ⚠️ 只推「哪一类变了」，**不推内容**。页面收到后照旧调自己原来的接口重新拉 ——
 * 权限、公司隔离、柜号脱敏全都还是原来那一套，推送这条路不多漏任何数据，
 * 也不用 120 多个改数据的接口一个个去改。
 *
 * 分类故意分得粗：页面订自己关心的几类，宁可多拉一次，不能漏拉。
 * 新加改数据的接口不用改这里 —— 落到最后的「shipping」也会推（宁多勿漏）；
 * 只有确定「改了别人也看不见」的才进 SKIP。测试 test:realtime-source 会把全部接口过一遍。
 */
export const REALTIME_TOPICS = [
  "shipping", // 运单 / 预报单 / 装柜 / 柜子 / 尾端派送 / 地址
  "consolidation", // 普通版集货
  "whr", // 仓库版集货
  "fcl", // 整柜管理 + 整柜询价
  "chat", // 客服对话
  "wallet", // 集货余额 / 充值
  "accounts", // 账号、代理、代理返佣
  "config", // 运费 / 状态名 / 清关等配置
  "ai", // AI 知识库、知识缺口、会话记忆（只给员工 / 管理员；客户问 AI 也会写知识缺口和会话记忆）
  "sourcing", // Double H 工厂货源
  "clearance", // Double H App 尾货清仓：商品、分类、员工尾货权限（2026-12-14 第 70 轮；第 72、73 轮的询单、账单也归这一类）
] as const;

export type RealtimeTopic = (typeof REALTIME_TOPICS)[number];

/** 客户能收到的分类（账号类、AI 后台是员工管的，客户收了也没页面用） */
export const CLIENT_TOPICS: ReadonlySet<RealtimeTopic> = new Set<RealtimeTopic>([
  "shipping", "consolidation", "whr", "fcl", "chat", "wallet", "config", "clearance", "sourcing",
]);

/** 代理能收到的分类（代理端只有客户、价格、返佣、查运单） */
export const AGENT_TOPICS: ReadonlySet<RealtimeTopic> = new Set<RealtimeTopic>(["shipping", "accounts", "config"]);

/**
 * 改了也不用通知任何页面的接口：登录 / 退出 / 改自己密码、通知订阅开关、客户问 AI、手机推送的设备登记和开关。
 * ⚠️ 只放「确定别的页面看不到变化」的。拿不准就别放，多推一次只是多拉一次。
 */
const SKIP_EXACT: ReadonlySet<string> = new Set([
  // 内部报关底稿独立留版，不是货物状态更新。
  "/staff/customs-sheets/save",
  // 员工给客户重置密码（2026-10-19）：名单、运单都没变，不用叫全公司的页面重拉（原来落到「运单」那一类，审查第 1 轮替补）
  "/staff/clients/set-password",
  // 扣货名单「重新核对」「立即更新名单」（2026-11-19）：运单没变，只是本地名单 / 核对记录变了，各人自己的「扣货名单」那一块会自己刷新
  "/admin/finance2-holds/recheck",
  "/admin/finance2-holds/refresh",
  "/auth/login",
  "/auth/logout",
  "/auth/change-password",
  "/client/chat/push/subscribe",
  "/client/chat/push/unsubscribe",
  "/staff/chat/push/subscribe",
  "/staff/chat/push/unsubscribe",
  // Double H App 手机推送（2026-12-12）：登记 / 注销这台手机、改自己的通知开关 —— 别的页面都看不到变化
  "/client/push/devices/register",
  "/client/push/devices/unregister",
  "/client/push/preferences/update",
]);

/** 改数据接口 → 分类；返回 null 表示不推 */
export function topicForWrite(path: string): RealtimeTopic | null {
  if (SKIP_EXACT.has(path)) return null;
  if (/^\/(admin|staff|client)\/sourcing-/.test(path)) return "sourcing";
  // Double H App 尾货清仓（2026-12-14 第 70 轮）：/admin|staff|client/clearance-xxx/…。上架、下架、改价改库存客户的 App 列表看得到，员工的商品 / 审核页也要跟着变
  if (/^\/(admin|staff|client)\/clearance-/.test(path)) return "clearance";
  if (/^\/(client|staff)\/chat\//.test(path)) return "chat";
  // 客户问 AI：可能新增知识缺口、更新会话记忆，管理员那几栏要跟着变（Codex 复查 2026-10-05）
  if (path === "/client/ai/chat" || /^\/admin\/ai(\/|$)/.test(path)) return "ai";
  if (path.includes("/whr-consolidation/") || path === "/admin/clients/whr-price") return "whr";
  if (path.includes("/consolidation/")) return "consolidation";
  if (/\/fcl-(containers|inquiries)(\/|$)/.test(path)) return "fcl";
  if (path.includes("/wallet/")) return "wallet";
  if (/^\/admin\/(users|clients|agents)(\/|$)/.test(path) || path.startsWith("/agent/") || path === "/auth/register") {
    return "accounts";
  }
  // Double H App 首页轮播图（2026-12-13）：别的管理员的管理页、客户 App 首页都看得到变化，跟运费 / 状态名一样算配置（客户也收这一类）
  if (/^\/admin\/(shipping|system|customs|lmp|app-banners)(\/|$)/.test(path)) return "config";
  if (/^\/(admin|staff|client)\//.test(path)) return "shipping";
  return null;
}
