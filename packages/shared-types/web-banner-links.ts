/**
 * 轮播图 / 横幅的「投放位置」和网站客户后台横幅的跳转清单（2026-12-22，第 104 轮）。
 *
 * 同一张表 app_banners 管两处的图：
 *   · app        Double H App 首页轮播图（第 63–65 轮），跳转清单在 app-banner-links.ts（那份不动）
 *   · web_client 网站客户后台（/client）首页顶部横幅，只给湘泰直属客户看，跳转清单在下面
 * 两份清单的键不重名（网站这边一律 web_ 开头），库里只存键，不存网址。
 * App 图只能选 App 清单、网站图只能选网站清单（isLinkTargetForPlacement）；后端改投放位置时按这个拒绝。
 *
 * 网站清单只放客户后台菜单（apps/web/src/modules/layout/menu-config.ts 的 client 部分）里真有的页面。
 * 以后加页面在末尾加键，已有的键不许改名（库里存着）。只算不发，浏览器和 Node 都能用。
 */
import { APP_BANNER_DEFAULT_LINK, isAppBannerLinkTarget, type AppBannerLinkTarget } from "./app-banner-links";

export const BANNER_PLACEMENTS = ["app", "web_client"] as const;
export type BannerPlacement = (typeof BANNER_PLACEMENTS)[number];
export const DEFAULT_BANNER_PLACEMENT: BannerPlacement = "app";

export const BANNER_PLACEMENT_LABELS: Record<BannerPlacement, string> = {
  app: "App 首页",
  web_client: "网站客户后台",
};

export function isBannerPlacement(value: unknown): value is BannerPlacement {
  return typeof value === "string" && (BANNER_PLACEMENTS as readonly string[]).includes(value);
}

export const WEB_BANNER_LINK_TARGETS = [
  "web_none", // 不跳转
  "web_my_clearance", // 我的尾货
  "web_bills", // 我的账单
  "web_orders", // 运单查询
  "web_address_book", // 地址库
  "web_wallet", // 余额
  "web_chat", // 在线客服
] as const;

export type WebBannerLinkTarget = (typeof WEB_BANNER_LINK_TARGETS)[number];

export const WEB_BANNER_DEFAULT_LINK: WebBannerLinkTarget = "web_none";

/** 每个键跳到客户后台哪一页（站内地址）；null = 不跳转 */
export const WEB_BANNER_LINK_HREFS: Record<WebBannerLinkTarget, string | null> = {
  web_none: null,
  web_my_clearance: "/client/my-clearance",
  web_bills: "/client/bills",
  web_orders: "/client#client-query",
  web_address_book: "/client/address-book",
  web_wallet: "/client/wallet",
  web_chat: "/client/chat",
};

/** 中文名（后台下拉用），名字跟客户后台菜单一致 */
export const WEB_BANNER_LINK_LABELS: Record<WebBannerLinkTarget, string> = {
  web_none: "不跳转",
  web_my_clearance: "我的尾货",
  web_bills: "我的账单",
  web_orders: "运单查询",
  web_address_book: "地址库",
  web_wallet: "余额",
  web_chat: "在线客服",
};

/** 是不是网站清单里的键（原样比，大小写、空格都不放过） */
export function isWebBannerLinkTarget(value: unknown): value is WebBannerLinkTarget {
  return typeof value === "string" && (WEB_BANNER_LINK_TARGETS as readonly string[]).includes(value);
}

export type BannerLinkTarget = AppBannerLinkTarget | WebBannerLinkTarget;

/** 两份清单里任意一份的键 */
export function isAnyBannerLinkTarget(value: unknown): value is BannerLinkTarget {
  return isAppBannerLinkTarget(value) || isWebBannerLinkTarget(value);
}

/** 这个键能不能用在这个投放位置上：App 图只认 App 清单，网站图只认网站清单 */
export function isLinkTargetForPlacement(placement: BannerPlacement, value: unknown): value is BannerLinkTarget {
  return placement === "web_client" ? isWebBannerLinkTarget(value) : isAppBannerLinkTarget(value);
}

/** 这个投放位置新图默认的跳转（不跳转） */
export function defaultLinkForPlacement(placement: BannerPlacement): BannerLinkTarget {
  return placement === "web_client" ? WEB_BANNER_DEFAULT_LINK : APP_BANNER_DEFAULT_LINK;
}

/** 键属于哪个投放位置（两份都不是返回 null） */
export function placementOfLinkTarget(value: unknown): BannerPlacement | null {
  if (isAppBannerLinkTarget(value)) return "app";
  if (isWebBannerLinkTarget(value)) return "web_client";
  return null;
}
