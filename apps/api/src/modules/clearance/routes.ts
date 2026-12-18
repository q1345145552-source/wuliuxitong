/**
 * Double H App 尾货清仓的入口（2026-12-14，尾货清仓第 70 轮）。说明见 common.ts / products.ts / permissions.ts / categories.ts / client.ts。
 *
 * 后台（只放 admin、staff；客户、代理一律 403，没登录 401；公司只从登录信息里取，请求里带的公司一概不认）：
 * ⚠️ 第 100 轮（老板 12-18 定，照工厂货源第 93 轮）：所有员工（role=staff）都有发布和审核权限，不再读勾选（permissions.ts）。
 *    员工发的自己不能审（admin 可以审自己发的）；admin 能改、能下架任何员工发的，员工只能改自己发的；客户上传的谁都不能改内容。
 *   GET  /staff/clearance-permissions/mine        自己有哪几项权限 { permissions: [...] }（admin、staff 两项全有）
 *   GET  /staff/clearance-categories/list         分类列表（带在用的商品件数）           —— 发布或审核权限
 *   GET  /staff/clearance-products/list           ?status=&q=&source=&page=&pageSize=  —— 发布或审核权限；只有发布的只看自己的（第 99 轮 source=staff|seller）
 *   GET  /staff/clearance-products/detail         ?id=                                 —— 同上
 *   POST /staff/clearance-products/create         新建（草稿）                          —— 发布权限
 *   POST /staff/clearance-products/update         { id, ...要改的栏目 }                 —— 发布权限，员工只能改自己的（admin 能改任何员工发的）
 *   POST /staff/clearance-products/images/upload  { productId, image: { mime, base64 } } —— 发布权限，只能改自己的
 *   POST /staff/clearance-products/images/delete  { productId, imageId }               —— 同上
 *   POST /staff/clearance-products/images/reorder { productId, ids }                   —— 同上
 *   POST /staff/clearance-products/submit         { id } 提交审核                       —— 发布权限，只能交自己的
 *   POST /staff/clearance-products/offline        { id } 下架                           —— 自己发的（发布权限）或任何一件（审核权限）
 *   GET  /staff/clearance-review/pending          ?page=&pageSize= 待审核列表           —— 审核权限
 *   POST /staff/clearance-review/approve          { id, listPriceSatang? }             —— 审核权限，员工不能审自己发的（admin 可以）；客户上传的必须带对外价（≥ 卖家价）
 *   POST /staff/clearance-review/reject           { id, comment }                      —— 同上
 * 只给 admin：
 *   GET  /admin/clearance-permissions/list        本公司全部员工的两项勾选（第 100 轮起只是保留的旧数据，不再决定权限，页面也不显示）
 *   POST /admin/clearance-permissions/set         { userId, permission, enabled }（同上，保留不删）
 *   POST /admin/clearance-categories/create       { name }
 *   POST /admin/clearance-categories/rename       { id, name }
 *   POST /admin/clearance-categories/reorder      { ids: [没删的全部分类，按新顺序] }
 *   POST /admin/clearance-categories/delete       { id }
 * 客户：
 *   GET  /client/clearance-products/public        不用登录：?categoryId=&page=&pageSize=，每件只有五个字段（按 IP 每分钟 120 次）
 *   GET  /client/clearance-products/list          只给 client：同上，多起批量、可选数量、分类
 *   GET  /client/clearance-products/detail        只给 client：?id=
 *   GET  /client/clearance-categories/public      不用登录：分类 { id, name }，公司认法同上（按 IP 每分钟 120 次）
 *   GET  /client/clearance-categories/list        只给 client：分类 { id, name }
 * 第 72 轮的询单、冻结、询单对话入口在 inquiry-routes.ts（/client|staff/clearance-inquiries/…），registerClearanceRoutes 最后一起登记。
 * 第 73 轮的采购账单、公司收款账户入口在 bill-routes.ts（/client|staff/clearance-bills/…、/staff|admin/clearance-payment-account/…），同样最后一起登记。
 * 第 99 轮 尾货客户上传的入口在 seller-routes.ts，同样最后一起登记：
 *   卖家（只给 client）：/client/clearance-my-products/list|detail|create|update|images/upload|images/delete|images/reorder|submit|set-stock|offline|settlements
 *   客户举报（只给 client）：/client/clearance-reports/create
 *   员工：/staff/clearance-revisions/pending|approve|reject（审核权限）、/staff/clearance-settlements/list（审核权限）、
 *         /staff/clearance-settlements/mark-transferred|unmark-transferred（只给 admin）、/staff/clearance-reports/list|resolve（审核权限）
 *         —— 第 100 轮起所有员工都有审核权限，所以待审改动、结算列表、举报所有员工都能看能处理；「已转卖家 / 撤销」仍然只给 admin
 *   客户上传的商品在上面员工这些入口里：列表 / 详情 / 待审列表多了来源、卖家名字电话、卖家价、对外价、府、取货信息、待审改动；
 *   员工不能用 update / 图片入口改客户上传的商品内容（只能审核时填对外价、或者退回）；有审核权限的可以下架任何一件。
 * 不用登录的两个（商品列表、分类列表）各按 IP 单独计数。
 * 被封号的客户、停用的员工在登录检查那一步就当没登录（session-guard），跟别的入口一样。
 *
 * ⚠️ 网址故意都是 /xxx/clearance-<名词>/<动作>：第 71 轮的页面放在 /staff/clearance/ 下面，同名网址的接口到不了后端
 *    （浏览器请求先到 Next，页面先匹配；见 agents/admin-routes.ts 文件头），接口一律不进 /staff/clearance/。
 * 改数据的入口在 realtime/topics.ts 里归到「clearance」（员工、客户都收这一类）。
 */
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import { checkRateLimit, getClientIp, rateLimitKey } from "../core/rate-limit";
import {
  createCategory, deleteCategory, listClientCategories, listPublicCategories, listStaffCategories, parseCategoryCreate, parseCategoryIdOnly,
  parseCategoryOrder, parseCategoryRename, renameCategory, reorderCategories,
} from "./categories";
import {
  getClientClearanceDetail, listClientClearance, listPublicClearance, parseClientListQuery, resolvePublicClearanceCompanyId,
} from "./client";
import { MSG, parseId, parsePaging, type ClearanceActor, type ClearancePermission } from "./common";
import { registerClearanceBillRoutes } from "./bill-routes";
import { registerClearanceInquiryRoutes } from "./inquiry-routes";
import { registerClearanceSellerRoutes } from "./seller-routes";
import {
  listStaffClearancePermissions, loadClearancePermissions, myClearancePermissions, parsePermissionChange, setStaffClearancePermission,
} from "./permissions";
import {
  addProductImage, approveProduct, createProduct, deleteProductImage, getStaffProduct, listPendingProducts, listStaffProducts,
  offlineProduct, parseApprove, parseImageDelete, parseImageOrder, parseImageUpload, parseProductCreate, parseProductIdOnly, parseProductUpdate,
  parseReject, parseStaffListQuery, rejectProduct, reorderProductImages, submitProduct, updateProduct,
} from "./products";

/** 不用登录的列表每个 IP 每分钟最多几次（跟登录页取品牌那个公开接口一样） */
export const PUBLIC_CLEARANCE_RATE_LIMIT = 120;

type Gate = { actor: ClearanceActor; perms: Set<ClearancePermission> };

/**
 * 后台入口的门：先要 admin / staff，再现读权限（关掉以后下一次调用就被拒）。
 * need = "publish" | "review" | "any"（两项有一项就行）。没有就 403。
 */
async function gate(req: HttpRequest, res: HttpResponse, need: "publish" | "review" | "any"): Promise<Gate | null> {
  const auth = requireRole(req, res, ["admin", "staff"]);
  if (!auth) return null;
  const perms = await loadClearancePermissions(auth);
  const okay = need === "publish" ? perms.has("clearance_publish")
    : need === "review" ? perms.has("clearance_review")
      : perms.size > 0;
  if (!okay) {
    fail(res, 403, "FORBIDDEN", need === "publish" ? MSG.noPublish : need === "review" ? MSG.noReview : MSG.noAccess);
    return null;
  }
  return { actor: { companyId: auth.companyId, userId: auth.userId, role: auth.role }, perms };
}

function adminActor(req: HttpRequest, res: HttpResponse): ClearanceActor | null {
  const auth = requireRole(req, res, ["admin"]);
  return auth ? { companyId: auth.companyId, userId: auth.userId, role: auth.role } : null;
}

const bad = (res: HttpResponse, message: string) => fail(res, 400, "VALIDATION_ERROR", message);

export function registerClearanceRoutes(app: MinimalHttpApp): void {
  /* ─────────── 权限 ─────────── */

  app.get("/staff/clearance-permissions/mine", async (req, res) => {
    const auth = requireRole(req, res, ["admin", "staff"]);
    if (!auth) return;
    ok(res, { permissions: await myClearancePermissions(auth) });
  });

  app.get("/admin/clearance-permissions/list", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    ok(res, { items: await listStaffClearancePermissions(actor.companyId) });
  });

  app.post("/admin/clearance-permissions/set", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const change = parsePermissionChange(req.body);
    if ("error" in change) { bad(res, change.error); return; }
    ok(res, { item: await setStaffClearancePermission(actor, change) });
  });

  /* ─────────── 分类 ─────────── */

  app.get("/staff/clearance-categories/list", async (req, res) => {
    const g = await gate(req, res, "any");
    if (!g) return;
    ok(res, { items: await listStaffCategories(g.actor.companyId) });
  });

  app.post("/admin/clearance-categories/create", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseCategoryCreate(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await createCategory(actor, p.name) });
  });

  app.post("/admin/clearance-categories/rename", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseCategoryRename(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await renameCategory(actor, p.id, p.name) });
  });

  app.post("/admin/clearance-categories/reorder", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseCategoryOrder(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    await reorderCategories(actor, p.ids);
    ok(res, { items: await listStaffCategories(actor.companyId) });
  });

  app.post("/admin/clearance-categories/delete", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseCategoryIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    const r = await deleteCategory(actor, p.id);
    ok(res, { id: r.id, deleted: true });
  });

  /* ─────────── 商品（发布） ─────────── */

  app.get("/staff/clearance-products/list", async (req, res) => {
    const g = await gate(req, res, "any");
    if (!g) return;
    const q = parseStaffListQuery(req.query);
    if ("error" in q) { bad(res, q.error); return; }
    ok(res, await listStaffProducts(g.actor, g.perms, q));
  });

  app.get("/staff/clearance-products/detail", async (req, res) => {
    const g = await gate(req, res, "any");
    if (!g) return;
    const id = parseId(req.query.id);
    if (!id) { bad(res, "缺少商品编号"); return; }
    ok(res, { item: await getStaffProduct(g.actor, g.perms, id) });
  });

  app.post("/staff/clearance-products/create", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const fields = parseProductCreate(req.body);
    if ("error" in fields) { bad(res, fields.error); return; }
    ok(res, { item: await createProduct(g.actor, fields) });
  });

  app.post("/staff/clearance-products/update", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseProductUpdate(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await updateProduct(g.actor, g.perms, p.id, p.fields) });
  });

  app.post("/staff/clearance-products/images/upload", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseImageUpload(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await addProductImage(g.actor, g.perms, p.productId, p.image) });
  });

  app.post("/staff/clearance-products/images/delete", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseImageDelete(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await deleteProductImage(g.actor, g.perms, p.productId, p.imageId) });
  });

  app.post("/staff/clearance-products/images/reorder", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseImageOrder(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await reorderProductImages(g.actor, g.perms, p.productId, p.ids) });
  });

  app.post("/staff/clearance-products/submit", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseProductIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await submitProduct(g.actor, g.perms, p.id) });
  });

  app.post("/staff/clearance-products/offline", async (req, res) => {
    const g = await gate(req, res, "any");
    if (!g) return;
    const p = parseProductIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await offlineProduct(g.actor, g.perms, p.id) });
  });

  /* ─────────── 审核 ─────────── */

  app.get("/staff/clearance-review/pending", async (req, res) => {
    const g = await gate(req, res, "review");
    if (!g) return;
    ok(res, await listPendingProducts(g.actor, parsePaging(req.query, 50, 100)));
  });

  app.post("/staff/clearance-review/approve", async (req, res) => {
    const g = await gate(req, res, "review");
    if (!g) return;
    const p = parseApprove(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await approveProduct(g.actor, p.id, p.listPriceSatang) });
  });

  app.post("/staff/clearance-review/reject", async (req, res) => {
    const g = await gate(req, res, "review");
    if (!g) return;
    const p = parseReject(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await rejectProduct(g.actor, p.id, p.comment) });
  });

  /* ─────────── 客户 ─────────── */

  // ⚠️ 不用登录。公司不看请求里的任何东西（resolvePublicClearanceCompanyId）；按 IP 限流；只回五个字段
  app.get("/client/clearance-products/public", async (req, res) => {
    const ip = getClientIp(req.headers);
    if (checkRateLimit(rateLimitKey(ip, "/client/clearance-products/public"), PUBLIC_CLEARANCE_RATE_LIMIT, 60_000)) {
      fail(res, 429, "BAD_REQUEST", "请求太频繁，请稍后再试");
      return;
    }
    const companyId = await resolvePublicClearanceCompanyId();
    ok(res, await listPublicClearance(companyId, parseClientListQuery(req.query)));
  });

  // ⚠️ 不用登录（同上）：本公司没删的分类，只有 id、name，按顺序；认不出公司回空列表
  app.get("/client/clearance-categories/public", async (req, res) => {
    const ip = getClientIp(req.headers);
    if (checkRateLimit(rateLimitKey(ip, "/client/clearance-categories/public"), PUBLIC_CLEARANCE_RATE_LIMIT, 60_000)) {
      fail(res, 429, "BAD_REQUEST", "请求太频繁，请稍后再试");
      return;
    }
    const companyId = await resolvePublicClearanceCompanyId();
    ok(res, { items: await listPublicCategories(companyId) });
  });

  app.get("/client/clearance-products/list", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    ok(res, await listClientClearance(auth.companyId, parseClientListQuery(req.query)));
  });

  app.get("/client/clearance-products/detail", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    const id = parseId(req.query.id);
    if (!id) { fail(res, 404, "NOT_FOUND", MSG.productNotFound); return; }
    ok(res, { item: await getClientClearanceDetail(auth.companyId, auth.userId, id) });
  });

  app.get("/client/clearance-categories/list", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    ok(res, { items: await listClientCategories(auth.companyId) });
  });

  /* ─────────── 尾货客户上传：卖家、待审改动、卖家结算、举报（第 99 轮） ─────────── */
  registerClearanceSellerRoutes(app);

  /* ─────────── 询单、冻结、询单对话（第 72 轮） ─────────── */
  registerClearanceInquiryRoutes(app);

  /* ─────────── 采购账单、公司收款账户（第 73 轮） ─────────── */
  registerClearanceBillRoutes(app);
}
