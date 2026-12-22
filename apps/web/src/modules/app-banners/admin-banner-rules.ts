/**
 * 系统后台「App 首页轮播图」管理页的纯规则（2026-12-13，首页轮播图第 64 轮）。
 * 只算不发：不碰网络、不碰 React，页面和测试（scripts/test-admin-app-banners-page.ts）共用。
 *
 * 张数、大小、类型跟后端 apps/api/src/modules/app-banners/service.ts 同一个口径（APP_BANNER_MAX / APP_BANNER_MAX_BYTES /
 * APP_BANNER_MIMES）。网页不能引后端的文件，所以这里抄一份；后端改了这里跟着改。页面这边只是「先挡一道、少传一次」，
 * 说了算的还是后端（后端还按文件开头认类型）。
 */
import { APP_BANNER_LINK_TARGETS, type AppBannerLinkTarget } from "../../../../../packages/shared-types/app-banner-links";
import {
  WEB_BANNER_LINK_LABELS,
  WEB_BANNER_LINK_TARGETS,
  type BannerLinkTarget,
  type BannerPlacement,
} from "../../../../../packages/shared-types/web-banner-links";

/** 每家公司没删的最多几张 */
export const ADMIN_BANNER_MAX = 5;
/** 每张图最大字节数 */
export const ADMIN_BANNER_MAX_BYTES = 2 * 1024 * 1024;
/** 只收这三种 */
export const ADMIN_BANNER_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
/** 文件选择框只列这三种（还是要再查 type，选择框可以切成「所有文件」） */
export const ADMIN_BANNER_ACCEPT = ADMIN_BANNER_MIMES.join(",");

/**
 * 跳转键的中文名字。键的清单只认 packages/shared-types/app-banner-links.ts（前后端共用那一份），
 * 这里用 Record 写全：清单加了键这里没加，类型检查就过不去。下拉的顺序照清单的顺序。
 */
export const APP_BANNER_LINK_LABELS: Record<AppBannerLinkTarget, string> = {
  none: "不跳转",
  orders: "运单查询",
  chinaWarehouse: "中国仓库地址",
  addresses: "收件地址",
  prealert: "预报",
  chat: "客服消息",
  notifications: "通知",
  account: "账户",
  clearance: "尾货清仓",
  sourcing: "工厂货源",
};

/**
 * 管理页按投放位置分的两个页签（第 104 轮）：页签名、说明、缩略图比例、跳转下拉（只出这个位置的清单）。
 */
export interface BannerTabConfig {
  placement: BannerPlacement;
  label: string;
  description: string;
  /** 缩略图比例（CSS aspect-ratio） */
  aspectRatio: string;
  /** 表头「图片」那一列的说明 */
  imageHeader: string;
  links: ReadonlyArray<{ key: BannerLinkTarget; label: string }>;
}

export const BANNER_TABS: readonly BannerTabConfig[] = [
  {
    placement: "app",
    label: "App 首页",
    description:
      "这里的图片会显示在 Double H App 首页中间，最多 5 张，按顺序轮播。建议尺寸 1200×600（宽是高的 2 倍），JPG、PNG 或 WebP，每张不超过 2MB。比例不对会居中裁剪。一张都没上架时，App 显示原来的默认横幅。",
    aspectRatio: "2 / 1",
    imageHeader: "图片（App 里按 2:1 显示）",
    links: APP_BANNER_LINK_TARGETS.map((key) => ({ key, label: APP_BANNER_LINK_LABELS[key] })),
  },
  {
    placement: "web_client",
    label: "网站客户后台",
    description:
      "这里的图片会显示在网站客户后台首页顶部，只有湘泰直属客户看得到（代理名下的客户、员工、代理都看不到），最多 5 张，按顺序轮播。建议尺寸 1200×240（宽是高的 5 倍），JPG 或 PNG（WebP 也收），每张不超过 2MB，文字直接画在图里。比例不对会居中裁剪。一张都没上架时，客户后台首页不显示横幅。",
    aspectRatio: "5 / 1",
    imageHeader: "图片（网站里按 5:1 显示）",
    links: WEB_BANNER_LINK_TARGETS.map((key) => ({ key, label: WEB_BANNER_LINK_LABELS[key] })),
  },
];

export function bannerTab(placement: BannerPlacement): BannerTabConfig {
  return BANNER_TABS.find((t) => t.placement === placement) ?? BANNER_TABS[0];
}

/** 任意一份清单里的键的中文名（提示语用） */
export function bannerLinkLabel(key: BannerLinkTarget): string {
  return (APP_BANNER_LINK_LABELS as Record<string, string>)[key] ?? (WEB_BANNER_LINK_LABELS as Record<string, string>)[key] ?? key;
}

/** 列表里的一张（只用到的几项） */
export interface BannerLike {
  id: string;
  imageUrl: string | null;
  published: boolean;
}

/** 选了文件以后页面先查一遍：不合格返回给人看的原因（不上传），合格返回 null */
export function checkBannerFile(file: { type: string; size: number }): string | null {
  if (!(ADMIN_BANNER_MIMES as readonly string[]).includes(file.type)) {
    return "只收 JPG、PNG、WebP 图片，这个文件的类型不对，没有上传";
  }
  if (file.size > ADMIN_BANNER_MAX_BYTES) {
    const mb = (file.size / 1024 / 1024).toFixed(1);
    return `图片太大了（约 ${mb}MB，每张最大 2MB），没有上传。请压缩后再传`;
  }
  if (file.size <= 0) return "这个文件是空的，没有上传";
  return null;
}

/** App 现在实际会显示几张：上架、图片地址正常的（跟后端给客户的口径一样） */
export function liveBannerCount(items: readonly BannerLike[]): number {
  return items.filter((b) => b.published && b.imageUrl).length;
}

/** 页面上方那句当前状态（items 只放这个投放位置的图） */
export function bannerStatusSentence(items: readonly BannerLike[], placement: BannerPlacement = "app"): string {
  const n = liveBannerCount(items);
  if (placement === "web_client") return n > 0 ? `网站客户后台现在显示 ${n} 张横幅` : "网站客户后台现在不显示横幅（没有上架的图）";
  return n > 0 ? `App 现在显示 ${n} 张轮播图` : "App 现在显示默认横幅（没有上架的图）";
}

/** 上传按钮为什么是灰的；能传返回 null */
export function uploadBlockedReason(count: number): string | null {
  return count >= ADMIN_BANNER_MAX ? `已经有 ${ADMIN_BANNER_MAX} 张了（最多 ${ADMIN_BANNER_MAX} 张），要传新的请先删掉一张` : null;
}

/**
 * 上移 / 下移以后的全部编号（按新顺序，后端排序接口要带全部没删的图）。
 * 第一张不能再上移、最后一张不能再下移、找不到这张：返回 null（不发请求）。
 */
export function movedBannerIds(items: readonly { id: string }[], id: string, direction: "up" | "down"): string[] | null {
  const from = items.findIndex((b) => b.id === id);
  if (from < 0) return null;
  const to = direction === "up" ? from - 1 : from + 1;
  if (to < 0 || to >= items.length) return null;
  const ids = items.map((b) => b.id);
  [ids[from], ids[to]] = [ids[to], ids[from]];
  return ids;
}

/** 按编号顺序把列表排回去（排序请求发出去前先在页面上换好位置用） */
export function orderByIds<T extends { id: string }>(items: readonly T[], ids: readonly string[]): T[] {
  const byId = new Map(items.map((b) => [b.id, b]));
  return ids.map((id) => byId.get(id)).filter((b): b is T => Boolean(b));
}
