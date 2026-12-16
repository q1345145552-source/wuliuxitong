/**
 * Double H App 首页轮播图「点了跳到哪」的固定清单（2026-12-13，首页轮播图第 63 轮）。
 *
 * 老板定（2A）：只能跳 App 里的页面，从固定清单里选，或选「不跳转」；不许跳外部网站。
 * 后台只存这里的键，不存网址；不在清单里的一律拒绝。键对应哪个页面由 App 那边（第 65 轮）自己配，
 * 后台管理页（第 64 轮）用同一份清单出下拉。只算不发，不碰库、不碰网络，浏览器和 Node 都能用。
 *
 * 只放已经开放的页面（需求定稿：只放已开放的页面）。以后加页面在末尾加键，已有的键不许改名（库里存着）。
 */
export const APP_BANNER_LINK_TARGETS = [
  "none", // 不跳转
  "orders", // 运单查询
  "chinaWarehouse", // 中国仓库地址
  "addresses", // 收件地址
  "prealert", // 预报
  "chat", // 客服消息
  "notifications", // 通知
  "account", // 账户
  "clearance", // 尾货清仓（2026-12-15 第 75 轮加）
  "sourcing", // 工厂货源
] as const;

export type AppBannerLinkTarget = (typeof APP_BANNER_LINK_TARGETS)[number];

/** 新图默认不跳转 */
export const APP_BANNER_DEFAULT_LINK: AppBannerLinkTarget = "none";

/** 是不是清单里的键（大小写、前后空格都不放过：原样比） */
export function isAppBannerLinkTarget(value: unknown): value is AppBannerLinkTarget {
  return typeof value === "string" && (APP_BANNER_LINK_TARGETS as readonly string[]).includes(value);
}
