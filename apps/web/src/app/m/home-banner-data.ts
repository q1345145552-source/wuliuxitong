import { isAppBannerLinkTarget, type AppBannerLinkTarget } from "../../../../../packages/shared-types/app-banner-links";
import { requestMobileApi } from "./mobile-api";

/**
 * App home carousel (2026-12-13, round 65). The backend stores only a key from the fixed list
 * (packages/shared-types/app-banner-links.ts); which page a key opens is decided here and nowhere else.
 * Only these fixed /m pages can ever be opened: anything else the backend sends (unknown keys, web addresses) is not a link.
 */
export const BANNER_LINK_PATHS: Readonly<Record<Exclude<AppBannerLinkTarget, "none">, `/m/${string}`>> = {
  orders: "/m/orders",
  chinaWarehouse: "/m/china-warehouse",
  addresses: "/m/addresses",
  prealert: "/m/prealert",
  chat: "/m/messages",
  notifications: "/m/notifications",
  account: "/m/account",
  clearance: "/m/clearance",
  sourcing: "/m/sourcing",
};

export type HomeBannerSlide = { imageUrl: string; href: string | null };

/** Same rule as the backend (app-banners/service.ts): an image this system stored under /images, nothing else. */
const IMAGE_URL_RE = /^\/images\/[A-Za-z0-9_.-]+$/;

export function bannerImageUrl(value: unknown): string | null {
  return typeof value === "string" && IMAGE_URL_RE.test(value) && !value.includes("..") ? value : null;
}

/** Page for a link key; null for "none", unknown keys and anything that is not a key (including inherited object names). */
export function bannerHref(target: unknown): string | null {
  if (!isAppBannerLinkTarget(target) || target === "none") return null;
  return Object.prototype.hasOwnProperty.call(BANNER_LINK_PATHS, target) ? BANNER_LINK_PATHS[target] : null;
}

/** null when the answer is not the expected shape (treated like a failed request: the original banner stays). */
export function parseHomeBanners(data: unknown): HomeBannerSlide[] | null {
  const items = (data as { items?: unknown } | null)?.items;
  if (!data || typeof data !== "object" || !Array.isArray(items)) return null;
  const slides: HomeBannerSlide[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const imageUrl = bannerImageUrl((item as { imageUrl?: unknown }).imageUrl);
    if (imageUrl) slides.push({ imageUrl, href: bannerHref((item as { linkTarget?: unknown }).linkTarget) });
  }
  return slides;
}

/** One request each time the home page opens; no caching. Throws on any failure. */
export async function fetchHomeBanners(signal: AbortSignal): Promise<HomeBannerSlide[]> {
  const slides = parseHomeBanners(await requestMobileApi<unknown>("/client/app-banners", { signal }));
  if (!slides) throw new Error("Unexpected banner response");
  return slides;
}
