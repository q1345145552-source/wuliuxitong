/**
 * 网站客户后台首页横幅的数据（2026-12-22，第 104 轮）。只算不发的部分和取图请求分开，测试（scripts/test-web-banners.ts）直接调。
 *
 * 后端只存跳转键（packages/shared-types/web-banner-links.ts 的网站清单），键跳到哪一页只认 WEB_BANNER_LINK_HREFS；
 * 后端给了不认识的键、网址、App 清单的键，一律当「不跳转」。图片地址只认本系统落盘的 /images/<文件名>。
 */
import {
  WEB_BANNER_LINK_HREFS,
  isWebBannerLinkTarget,
} from "../../../../../packages/shared-types/web-banner-links";
import { apiBaseUrl, apiRequest } from "../../services/core-api";

export type WebBannerSlide = { imageUrl: string; href: string | null };

/** 跟后端 app-banners/service.ts 同一个口径 */
const IMAGE_URL_RE = /^\/images\/[A-Za-z0-9_.-]+$/;

export function webBannerImageUrl(value: unknown): string | null {
  return typeof value === "string" && IMAGE_URL_RE.test(value) && !value.includes("..") ? value : null;
}

/** 跳转键 → 客户后台站内地址；不跳转 / 不认识的 → null */
export function webBannerHref(target: unknown): string | null {
  if (!isWebBannerLinkTarget(target)) return null;
  return Object.prototype.hasOwnProperty.call(WEB_BANNER_LINK_HREFS, target) ? WEB_BANNER_LINK_HREFS[target] : null;
}

/** 接口回的不是预期的样子返回 null（当请求失败处理：整块不显示） */
export function parseWebBanners(data: unknown): WebBannerSlide[] | null {
  const items = (data as { items?: unknown } | null)?.items;
  if (!data || typeof data !== "object" || !Array.isArray(items)) return null;
  const slides: WebBannerSlide[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const imageUrl = webBannerImageUrl((item as { imageUrl?: unknown }).imageUrl);
    if (imageUrl) slides.push({ imageUrl, href: webBannerHref((item as { linkTarget?: unknown }).linkTarget) });
  }
  return slides;
}

/** 每次进首页取一次，不缓存；失败抛错（调用方安静隐藏） */
export async function fetchWebBanners(): Promise<WebBannerSlide[]> {
  const slides = parseWebBanners(await apiRequest<unknown>(`${apiBaseUrl()}/client/web-banners`));
  if (!slides) throw new Error("横幅返回的格式不对");
  return slides;
}

/** 自动轮播间隔 */
export const WEB_BANNER_INTERVAL_MS = 5000;

/** 第 index 张往前 / 往后一张（首尾相接） */
export function stepBannerIndex(index: number, count: number, delta: 1 | -1): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}
