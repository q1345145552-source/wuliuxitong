/**
 * Double H App 工厂货源的入口（2026-12-16，工厂货源第 84 轮）。说明见 common.ts / products.ts / permissions.ts / factories.ts / categories.ts / client.ts。
 *
 * 后台（只放 admin、staff；客户、代理一律 403，没登录 401；公司只从登录信息里取，请求里带的公司一概不认）：
 *   GET  /staff/sourcing-permissions/mine        自己有哪几项权限 { permissions: [...] }（admin 和 staff 两项全有）
 *   GET  /staff/sourcing-categories/list         分类列表（带在用的产品件数）           —— 发布或审核权限
 *   GET  /staff/sourcing-factories/list          ?q=&page=&pageSize=&deleted=1（仅已删除） 发布或审核权限
 *   GET  /staff/sourcing-factories/history       ?id= 工厂操作记录（含已删除工厂）
 *   GET  /staff/sourcing-products/history        ?id= 产品操作记录
 *   GET  /staff/sourcing-factories/detail        ?id= 同上
 *   POST /staff/sourcing-factories/create        { factoryName, city, foundedYear, contactName?, phone?, wechat?, address?, internalNote? } 发布权限
 *   POST /staff/sourcing-factories/update        { id, ...要改的栏目 } 发布权限
 *   POST /staff/sourcing-factories/delete        { id } 发布权限
 *   GET  /staff/sourcing-products/list           ?status=&q=&page=&pageSize=          —— 发布或审核权限；本公司全部
 *   GET  /staff/sourcing-products/detail         ?id=                                 —— 同上
 *   POST /staff/sourcing-products/create         { nameTh, nameZh?, factoryId, categoryId, unitPriceFen, unit, minOrderQty, specText?, internalNote?,
 *                                                  cartonLengthCm?, cartonWidthCm?, cartonHeightCm?, unitsPerCarton?, cargoType?, shipWarehouseId? } 发布权限
 *                                                （装箱规格 6 项第 95 轮加：草稿可不填，提交审核 / 审核通过时必须齐全；上架中也能改、不能清空）
 *   POST /staff/sourcing-products/update         { id, ...要改的栏目 }                 —— 发布权限，员工只能改自己的
 *   POST /staff/sourcing-products/images/upload  { productId, image: { mime, base64 } } —— 发布权限，员工只能改自己的
 *   POST /staff/sourcing-products/images/delete  { productId, imageId }               —— 同上
 *   POST /staff/sourcing-products/images/reorder { productId, ids }                   —— 同上
 *   POST /staff/sourcing-products/submit         { id } 提交审核                       —— 发布权限，员工只能交自己的
 *   POST /staff/sourcing-products/offline        { id, reason? } 下架                           —— 发布权限，员工只能下架自己的
 *   GET  /staff/sourcing-review/pending          ?page=&pageSize= 待审核列表           —— 审核权限
 *   POST /staff/sourcing-review/approve          { id }                               —— 审核权限，员工不能审自己发的
 *   POST /staff/sourcing-review/reject           { id, comment }                      —— 同上
 *   GET  /staff/sourcing-freight/rates           运费估算运价表（第 95 轮）：16 格单价（分/方，没设 null）+ 4 组时效 + 低消 + 最后修改时间；
 *                                                staff、admin 都能看，修改人名字只给 admin
 * 只给 admin：
 *   GET  /admin/sourcing-permissions/list        本公司全部员工的两项权限
 *   POST /admin/sourcing-permissions/set         { userId, permission, enabled }
 *   POST /admin/sourcing-categories/create       { categoryName }
 *   POST /admin/sourcing-categories/rename       { id, categoryName }
 *   POST /admin/sourcing-categories/reorder      { ids: [没删的全部分类，按新顺序] }
 *   POST /admin/sourcing-categories/delete       { id }
 *   POST /admin/sourcing-freight/rates/set       { rates?: [{ warehouseId, transportMode, cargoType, pricePerCbmFen|null }], transit?: [{ warehouseId, transportMode, daysMin|null, daysMax|null }] }
 *                                                整张或部分格子；只记真正改了的格子，每格一条审计（SourcingFreightRate）
 *   GET  /admin/sourcing-freight/history         ?page=&pageSize= 运价表改动记录，时间倒序
 * 客户：
 *   GET  /client/sourcing-products/public        不用登录：?categoryId=&page=&pageSize=，每件只有 id、mainImageUrl、name、unitPriceFen、unit、minOrderQty（按 IP 每分钟 120 次）
 *   GET  /client/sourcing-products/list          只给 client：同上，多 categoryId、categoryName
 *   GET  /client/sourcing-products/detail        只给 client：?id=，工厂只给 factory { city, foundedYear }；
 *                                                freight：装箱规格齐全时 { cartonLengthCm, cartonWidthCm, cartonHeightCm, unitsPerCarton, cargoType, warehouseId,
 *                                                sea|land: { pricePerCbmFen, minCbm, daysMin, daysMax } | null }（只给本仓 + 本货型的价），不齐为 null
 *   GET  /client/sourcing-categories/public      不用登录：分类 { id, categoryName }，公司认法同上（按 IP 每分钟 120 次）
 *   GET  /client/sourcing-categories/list        只给 client：分类 { id, categoryName }
 * 不用登录的两个（产品列表、分类列表）各按 IP 单独计数。
 * 被封号的客户、停用的员工在登录检查那一步就当没登录（session-guard），跟别的入口一样。
 *
 * ⚠️ 网址故意都是 /xxx/sourcing-<名词>/<动作>：第 85 轮的页面放在 /staff/sourcing/ 下面，同名网址的接口到不了后端
 *    （浏览器请求先到 Next，页面先匹配；见 agents/admin-routes.ts 文件头），接口一律不进 /staff/sourcing/。
 * 改数据的入口在 realtime/topics.ts 里归到「sourcing」（员工、客户都收这一类）。
 */
import { registerSourcingQuoteRoutes } from "./quote-routes";
import { registerSourcingInquiryRoutes } from "./inquiry-routes";
import { parseImageDelete, parseImageOrder, parseImageUpload } from "../clearance/products";
import { parseClientListQuery, resolvePublicClearanceCompanyId } from "../clearance/client";
import { sourcingHistory } from "./history";
import { freightHistory, getFreightTable, parseFreightChange, setFreightTable } from "./freight";
import { AUDIT_FACTORY, createFactory, updateFactory, deleteFactory, listFactories, getFactory } from "./factories";
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import { checkRateLimit, getClientIp, rateLimitKey } from "../core/rate-limit";
import {
  createCategory, deleteCategory, listClientCategories, listPublicCategories, listStaffCategories, parseCategoryCreate, parseCategoryIdOnly,
  parseCategoryOrder, parseCategoryRename, renameCategory, reorderCategories,
} from "./categories";
import {
  getClientSourcingDetail, listClientSourcing, listPublicSourcing,
} from "./client";
import { AUDIT_PRODUCT, charCount, REJECT_COMMENT_MAX, MSG, parseId, parsePaging, type SourcingActor, type SourcingPermission } from "./common";
import {
  listStaffSourcingPermissions, loadSourcingPermissions, mySourcingPermissions, parsePermissionChange, setStaffSourcingPermission,
} from "./permissions";
import {
  addProductImage, approveProduct, createProduct, deleteProductImage, getStaffProduct, listPendingProducts, listStaffProducts,
  offlineProduct, parseProductCreate, parseProductIdOnly, parseProductUpdate,
  parseReject, parseStaffListQuery, rejectProduct, reorderProductImages, submitProduct, updateProduct,
} from "./products";

/** 不用登录的列表每个 IP 每分钟最多几次（跟登录页取品牌那个公开接口一样） */
export const PUBLIC_SOURCING_RATE_LIMIT = 120;

type Gate = { actor: SourcingActor; perms: Set<SourcingPermission> };

/**
 * 后台入口的门：按 admin / staff 角色授权。
 * need = "publish" | "review" | "any"（两项有一项就行）。没有就 403。
 */
async function gate(req: HttpRequest, res: HttpResponse, need: "publish" | "review" | "any"): Promise<Gate | null> {
  const auth = requireRole(req, res, ["admin", "staff"]);
  if (!auth) return null;
  const perms = await loadSourcingPermissions(auth);
  const okay = need === "publish" ? perms.has("sourcing_publish")
    : need === "review" ? perms.has("sourcing_review")
      : perms.size > 0;
  if (!okay) {
    fail(res, 403, "FORBIDDEN", need === "publish" ? MSG.noPublish : need === "review" ? MSG.noReview : MSG.noAccess);
    return null;
  }
  return { actor: { companyId: auth.companyId, userId: auth.userId, role: auth.role }, perms };
}

function adminActor(req: HttpRequest, res: HttpResponse): SourcingActor | null {
  const auth = requireRole(req, res, ["admin"]);
  return auth ? { companyId: auth.companyId, userId: auth.userId, role: auth.role } : null;
}

const bad = (res: HttpResponse, message: string) => fail(res, 400, "VALIDATION_ERROR", message);

export function registerSourcingRoutes(app: MinimalHttpApp): void {
  registerSourcingInquiryRoutes(app);
  registerSourcingQuoteRoutes(app);
  /* ─────────── 权限 ─────────── */

  app.get("/staff/sourcing-permissions/mine", async (req, res) => {
    const auth = requireRole(req, res, ["admin", "staff"]);
    if (!auth) return;
    ok(res, { permissions: await mySourcingPermissions(auth) });
  });

  app.get("/admin/sourcing-permissions/list", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    ok(res, { items: await listStaffSourcingPermissions(actor.companyId) });
  });

  app.post("/admin/sourcing-permissions/set", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const change = parsePermissionChange(req.body);
    if ("error" in change) { bad(res, change.error); return; }
    ok(res, { item: await setStaffSourcingPermission(actor, change) });
  });

  /* ─────────── 分类 ─────────── */

  app.get("/staff/sourcing-categories/list", async (req, res) => {
    const g = await gate(req, res, "any");
    if (!g) return;
    ok(res, { items: await listStaffCategories(g.actor.companyId) });
  });

  app.post("/admin/sourcing-categories/create", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseCategoryCreate(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await createCategory(actor, p.categoryName) });
  });

  app.post("/admin/sourcing-categories/rename", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseCategoryRename(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await renameCategory(actor, p.id, p.categoryName) });
  });

  app.post("/admin/sourcing-categories/reorder", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseCategoryOrder(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    await reorderCategories(actor, p.ids);
    ok(res, { items: await listStaffCategories(actor.companyId) });
  });

  app.post("/admin/sourcing-categories/delete", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseCategoryIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    const r = await deleteCategory(actor, p.id);
    ok(res, { id: r.id, deleted: true });
  });

  app.get("/staff/sourcing-factories/list", async (req, res) => {
    const g = await gate(req, res, "any");
    if (g) ok(res, await listFactories(g.actor, req.query));
  });

  app.get("/staff/sourcing-factories/history", async (req, res) => {
    const g = await gate(req, res, "any");
    if (g) ok(res, { items: await sourcingHistory(g.actor, AUDIT_FACTORY, req.query.id) });
  });

  app.get("/staff/sourcing-products/history", async (req, res) => {
    const g = await gate(req, res, "any");
    if (g) ok(res, { items: await sourcingHistory(g.actor, AUDIT_PRODUCT, req.query.id) });
  });

  app.get("/staff/sourcing-factories/detail", async (req, res) => {
    const g = await gate(req, res, "any");
    if (g) ok(res, { item: await getFactory(g.actor, req.query.id) });
  });

  app.post("/staff/sourcing-factories/create", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (g) ok(res, { item: await createFactory(g.actor, req.body) });
  });

  app.post("/staff/sourcing-factories/update", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (g) ok(res, { item: await updateFactory(g.actor, req.body) });
  });

  app.post("/staff/sourcing-factories/delete", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (g) ok(res, await deleteFactory(g.actor, req.body));
  });

  /* ─────────── 产品（发布） ─────────── */

  app.get("/staff/sourcing-products/list", async (req, res) => {
    const g = await gate(req, res, "any");
    if (!g) return;
    const q = parseStaffListQuery(req.query);
    if ("error" in q) { bad(res, q.error); return; }
    ok(res, await listStaffProducts(g.actor, g.perms, q));
  });

  app.get("/staff/sourcing-products/detail", async (req, res) => {
    const g = await gate(req, res, "any");
    if (!g) return;
    const id = parseId(req.query.id);
    if (!id) { bad(res, "缺少产品编号"); return; }
    ok(res, { item: await getStaffProduct(g.actor, g.perms, id) });
  });

  app.post("/staff/sourcing-products/create", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const fields = parseProductCreate(req.body);
    if ("error" in fields) { bad(res, fields.error); return; }
    ok(res, { item: await createProduct(g.actor, fields) });
  });

  app.post("/staff/sourcing-products/update", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseProductUpdate(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await updateProduct(g.actor, g.perms, p.id, p.fields) });
  });

  app.post("/staff/sourcing-products/images/upload", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseImageUpload(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await addProductImage(g.actor, g.perms, p.productId, p.image) });
  });

  app.post("/staff/sourcing-products/images/delete", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseImageDelete(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await deleteProductImage(g.actor, g.perms, p.productId, p.imageId) });
  });

  app.post("/staff/sourcing-products/images/reorder", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseImageOrder(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await reorderProductImages(g.actor, g.perms, p.productId, p.ids) });
  });

  app.post("/staff/sourcing-products/submit", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseProductIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await submitProduct(g.actor, g.perms, p.id) });
  });

  app.post("/staff/sourcing-products/offline", async (req, res) => {
    const g = await gate(req, res, "publish");
    if (!g) return;
    const p = parseProductIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    const reason = (req.body as { reason?: unknown }).reason ?? "";
    if (typeof reason !== "string" || charCount(reason.trim()) > REJECT_COMMENT_MAX) {
      bad(res, "下架原因请填写不超过 500 字的文字");
      return;
    }
    ok(res, { item: await offlineProduct(g.actor, g.perms, p.id, reason.trim()) });
  });

  /* ─────────── 审核 ─────────── */

  app.get("/staff/sourcing-review/pending", async (req, res) => {
    const g = await gate(req, res, "review");
    if (!g) return;
    ok(res, await listPendingProducts(g.actor, parsePaging(req.query, 50, 100)));
  });

  app.post("/staff/sourcing-review/approve", async (req, res) => {
    const g = await gate(req, res, "review");
    if (!g) return;
    const p = parseProductIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await approveProduct(g.actor, p.id) });
  });

  app.post("/staff/sourcing-review/reject", async (req, res) => {
    const g = await gate(req, res, "review");
    if (!g) return;
    const p = parseReject(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await rejectProduct(g.actor, p.id, p.comment) });
  });

  /* ─────────── 运费估算运价表（第 95 轮） ─────────── */

  app.get("/staff/sourcing-freight/rates", async (req, res) => {
    const g = await gate(req, res, "any");
    if (g) ok(res, await getFreightTable(g.actor));
  });

  app.post("/admin/sourcing-freight/rates/set", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseFreightChange(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    const r = await setFreightTable(actor, p);
    ok(res, { changed: r.changed, ...(await getFreightTable(actor)) });
  });

  app.get("/admin/sourcing-freight/history", async (req, res) => {
    const actor = adminActor(req, res);
    if (actor) ok(res, await freightHistory(actor, req.query));
  });

  /* ─────────── 客户 ─────────── */

  // ⚠️ 不用登录。公司不看请求里的任何东西（resolvePublicClearanceCompanyId）；按 IP 限流；只回六个字段
  app.get("/client/sourcing-products/public", async (req, res) => {
    const ip = getClientIp(req.headers);
    if (checkRateLimit(rateLimitKey(ip, "/client/sourcing-products/public"), PUBLIC_SOURCING_RATE_LIMIT, 60_000)) {
      fail(res, 429, "BAD_REQUEST", "请求太频繁，请稍后再试");
      return;
    }
    const companyId = await resolvePublicClearanceCompanyId();
    ok(res, await listPublicSourcing(companyId, parseClientListQuery(req.query)));
  });

  // ⚠️ 不用登录（同上）：本公司没删的分类，只有 id、categoryName，按顺序；认不出公司回空列表
  app.get("/client/sourcing-categories/public", async (req, res) => {
    const ip = getClientIp(req.headers);
    if (checkRateLimit(rateLimitKey(ip, "/client/sourcing-categories/public"), PUBLIC_SOURCING_RATE_LIMIT, 60_000)) {
      fail(res, 429, "BAD_REQUEST", "请求太频繁，请稍后再试");
      return;
    }
    const companyId = await resolvePublicClearanceCompanyId();
    ok(res, { items: await listPublicCategories(companyId) });
  });

  app.get("/client/sourcing-products/list", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    ok(res, await listClientSourcing(auth.companyId, parseClientListQuery(req.query)));
  });

  app.get("/client/sourcing-products/detail", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    const id = parseId(req.query.id);
    if (!id) { fail(res, 404, "NOT_FOUND", MSG.productNotFound); return; }
    ok(res, { item: await getClientSourcingDetail(auth.companyId, auth.userId, id) });
  });

  app.get("/client/sourcing-categories/list", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    ok(res, { items: await listClientCategories(auth.companyId) });
  });

}
