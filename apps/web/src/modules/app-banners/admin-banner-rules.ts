/**
 * 系统后台「App 首页轮播图」管理页的纯规则（2026-12-13，首页轮播图第 64 轮）。
 * 只算不发：不碰网络、不碰 React，页面和测试（scripts/test-admin-app-banners-page.ts）共用。
 *
 * 张数、大小、类型跟后端 apps/api/src/modules/app-banners/service.ts 同一个口径（APP_BANNER_MAX / APP_BANNER_MAX_BYTES /
 * APP_BANNER_MIMES）。网页不能引后端的文件，所以这里抄一份；后端改了这里跟着改。页面这边只是「先挡一道、少传一次」，
 * 说了算的还是后端（后端还按文件开头认类型）。
 */
import type { AppBannerLinkTarget } from "../../../../../packages/shared-types/app-banner-links";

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

/** 页面上方那句当前状态 */
export function bannerStatusSentence(items: readonly BannerLike[]): string {
  const n = liveBannerCount(items);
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
