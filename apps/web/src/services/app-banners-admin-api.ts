/**
 * 系统后台「App 首页轮播图」管理页的接口（2026-12-13，首页轮播图第 64 轮）。
 * 后端：apps/api/src/modules/app-banners/routes.ts（只给 admin）。
 * ⚠️ 接口都带 /list、/upload 这样的后缀：/admin/app-banners 本身是页面网址，浏览器请求会被 Next 当成打开页面。
 * ⚠️ 这些类型是手写的，TypeScript 不会去核对后端（CLAUDE.md #22）：后端 service.ts 的 AdminAppBanner 改了，回来同步改这里。
 * 失败时后端给的 message 是中文原因（最多 5 张、类型不对、太大等），apiRequest 原样抛出来，页面直接显示。
 */
import type { AppBannerLinkTarget } from "../../../../packages/shared-types/app-banner-links";
import { apiBaseUrl, apiRequest } from "./core-api";

export interface AdminAppBannerItem {
  id: string;
  /** 只会是 /images/<文件名>；后端认不出的地址给 null */
  imageUrl: string | null;
  sortOrder: number;
  published: boolean;
  linkTarget: AppBannerLinkTarget;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

const jsonPost = { "Content-Type": "application/json" } as const;

export async function fetchAdminAppBanners(): Promise<AdminAppBannerItem[]> {
  const data = await apiRequest<{ items: AdminAppBannerItem[] }>(`${apiBaseUrl()}/admin/app-banners/list`);
  return data.items ?? [];
}

/** base64 不带 data: 前缀 */
export async function uploadAdminAppBanner(image: { mime: string; base64: string }): Promise<AdminAppBannerItem> {
  const data = await apiRequest<{ item: AdminAppBannerItem }>(`${apiBaseUrl()}/admin/app-banners/upload`, {
    method: "POST", headers: jsonPost, body: JSON.stringify({ image }),
  });
  return data.item;
}

/** 只改带上来的那一项 */
export async function updateAdminAppBanner(patch: { id: string; published?: boolean; linkTarget?: AppBannerLinkTarget }): Promise<AdminAppBannerItem> {
  const data = await apiRequest<{ item: AdminAppBannerItem }>(`${apiBaseUrl()}/admin/app-banners/update`, {
    method: "POST", headers: jsonPost, body: JSON.stringify(patch),
  });
  return data.item;
}

/** ids：本公司没删的全部图，按新顺序 */
export async function reorderAdminAppBanners(ids: string[]): Promise<AdminAppBannerItem[]> {
  const data = await apiRequest<{ items: AdminAppBannerItem[] }>(`${apiBaseUrl()}/admin/app-banners/reorder`, {
    method: "POST", headers: jsonPost, body: JSON.stringify({ ids }),
  });
  return data.items ?? [];
}

/** 标记删除，不删行、不删图片文件 */
export async function deleteAdminAppBanner(id: string): Promise<{ id: string; deleted: boolean }> {
  return apiRequest(`${apiBaseUrl()}/admin/app-banners/delete`, {
    method: "POST", headers: jsonPost, body: JSON.stringify({ id }),
  });
}
