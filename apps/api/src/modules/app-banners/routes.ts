/**
 * Double H App 首页轮播图的入口（2026-12-13，首页轮播图第 63 轮）。说明见 service.ts。
 *
 * 管理员（只给 admin；员工、客户、代理一律 403，没登录 401）：
 *   GET  /admin/app-banners/list      本公司没删的全部图，按顺序，带上下架和跳转键
 *   POST /admin/app-banners/upload    传一张新图 { image: { mime, base64 } }：排最后、默认下架、不跳转
 *   POST /admin/app-banners/update    改一张 { id, published?, linkTarget? }：只改带上来的那一项
 *   POST /admin/app-banners/reorder   排序 { ids: [本公司没删的全部图，按新顺序] }
 *   POST /admin/app-banners/delete    删一张 { id }：标记删除，不删行、不删文件；再删一次照样成功
 * 客户（只给 client，被封号的在登录检查那一步就当没登录，跟别的客户入口一样）：
 *   GET  /client/app-banners          本公司上架、没删的图，按顺序；每张只有 imageUrl、linkTarget；没有就是空列表
 *
 * 公司只从登录信息里取，请求里带的公司、编号一概不认。
 * ⚠️ 接口不用 /admin/app-banners 本身（第 64 轮管理页可能就叫这个网址，同名网址的接口到不了后端，见 agents/admin-routes.ts 文件头）。
 * 四个改数据的入口：别的管理员的管理页、客户 App 首页都看得到变化，在 realtime/topics.ts 里归到「config」（客户也收这一类）。
 */
import type { MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import {
  createBanner, deleteBanner, listAdminBanners, listClientBanners, parseBannerIdOnly, parseBannerImage,
  parseBannerOrder, parseBannerPatch, reorderBanners, updateBanner,
} from "./service";

export function registerAppBannerRoutes(app: MinimalHttpApp): void {
  app.get("/admin/app-banners/list", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    ok(res, { items: await listAdminBanners(auth.companyId) });
  });

  app.post("/admin/app-banners/upload", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const image = parseBannerImage(req.body);
    if ("error" in image) { fail(res, 400, "VALIDATION_ERROR", image.error); return; }
    const item = await createBanner({ companyId: auth.companyId, userId: auth.userId, role: auth.role }, image);
    ok(res, { item });
  });

  app.post("/admin/app-banners/update", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const patch = parseBannerPatch(req.body);
    if ("error" in patch) { fail(res, 400, "VALIDATION_ERROR", patch.error); return; }
    const item = await updateBanner({ companyId: auth.companyId, userId: auth.userId, role: auth.role }, patch);
    ok(res, { item });
  });

  app.post("/admin/app-banners/reorder", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const order = parseBannerOrder(req.body);
    if ("error" in order) { fail(res, 400, "VALIDATION_ERROR", order.error); return; }
    const items = await reorderBanners({ companyId: auth.companyId, userId: auth.userId, role: auth.role }, order.ids);
    ok(res, { items });
  });

  app.post("/admin/app-banners/delete", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const parsed = parseBannerIdOnly(req.body);
    if ("error" in parsed) { fail(res, 400, "VALIDATION_ERROR", parsed.error); return; }
    const result = await deleteBanner({ companyId: auth.companyId, userId: auth.userId, role: auth.role }, parsed.id);
    ok(res, { id: result.id, deleted: true });
  });

  app.get("/client/app-banners", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    ok(res, { items: await listClientBanners(auth.companyId) });
  });
}
