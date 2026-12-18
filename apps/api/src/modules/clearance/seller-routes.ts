/**
 * 尾货客户上传的入口（2026-12-18，第 99 轮）。说明见 seller.ts / revisions.ts / settlements.ts / reports.ts。由 routes.ts 的 registerClearanceRoutes 一起登记。
 *
 * 卖家（只给 client；公司、卖家只从登录信息里取，只看得到、改得了自己上传的；代理在 server.ts 统一闸就被挡）：
 *   GET  /client/clearance-my-products/list          ?status=draft|pending|listed|rejected|offline|sold_out&page=&pageSize=
 *   GET  /client/clearance-my-products/detail        ?id=
 *   POST /client/clearance-my-products/create        { name, categoryId, unit, minOrderQty, stock, specText?, sellerPriceSatang?, locationProvince?, pickupAddress?, pickupContactName?, pickupContactPhone? } 新建草稿
 *   POST /client/clearance-my-products/update        { id, ...要改的栏目 }   上架中的写进待审改动
 *   POST /client/clearance-my-products/images/upload  { productId, image: { mime, base64 } }
 *   POST /client/clearance-my-products/images/delete  { productId, imageId }
 *   POST /client/clearance-my-products/images/reorder { productId, ids }
 *   POST /client/clearance-my-products/submit        { id } 提交审核
 *   POST /client/clearance-my-products/set-stock     { id, stock } 改库存（马上生效、不用审核）
 *   POST /client/clearance-my-products/offline       { id } 自己下架（有冻结时拒）
 *   GET  /client/clearance-my-products/settlements   ?status=all|pending|transferred|voided&page=&pageSize= 自己的结算记录
 * 客户举报（只给 client）：
 *   POST /client/clearance-reports/create            { productId, reason, note? }
 * 员工（只放 admin、staff，再现读尾货权限；没有就 403。第 100 轮起所有员工都有审核权限，客户、代理照旧 403）：
 *   GET  /staff/clearance-revisions/pending          ?page=&pageSize= 待审改动          —— 审核权限
 *   POST /staff/clearance-revisions/approve          { revisionId, listPriceSatang? }  —— 审核权限
 *   POST /staff/clearance-revisions/reject           { revisionId, comment }           —— 审核权限
 *   GET  /staff/clearance-settlements/list           ?sellerId=&status=&page=&pageSize= —— 审核权限（admin 默认有）
 *   POST /staff/clearance-settlements/mark-transferred   { ids }                     —— 只给 admin
 *   POST /staff/clearance-settlements/unmark-transferred { id }                      —— 只给 admin
 *   GET  /staff/clearance-reports/list               ?status=open|dismissed|actioned|all&page=&pageSize= —— 审核权限
 *   POST /staff/clearance-reports/resolve            { id, action: "dismiss" | "offline", note } —— 审核权限（第 100 轮起备注必填）
 * 网址故意是 /xxx/clearance-<名词>/<动作>，不放进 /staff/clearance/、/client/clearance/（页面在那下面）。
 * 改数据的入口在 realtime/topics.ts 里已经按 /clearance- 归到「clearance」。
 */
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import { MSG, parseId, parsePaging, type ClearanceActor } from "./common";
import { loadClearancePermissions } from "./permissions";
import { parseImageDelete, parseImageOrder, parseImageUpload, parseProductIdOnly } from "./products";
import { createReport, listReports, parseReportCreate, parseReportQuery, parseReportResolve, REPORT_MSG, reportRateLimited, resolveReport } from "./reports";
import { approveRevision, listPendingRevisions, parseRevisionApprove, parseRevisionReject, rejectRevision } from "./revisions";
import {
  createSellerProduct, getSellerProduct, listSellerProducts, offlineSellerProduct, parseSellerCreate, parseSellerListQuery, parseSellerUpdate, parseSetStock,
  sellerAddImage, sellerDeleteImage, sellerReorderImages, setSellerStock, submitSellerProduct, updateSellerProduct,
} from "./seller";
import {
  listSellerSettlements, listStaffSettlements, markSettlementsTransferred, parseSettlementIdOnly, parseSettlementIds, parseSettlementQuery,
  unmarkSettlementTransferred,
} from "./settlements";

const bad = (res: HttpResponse, message: string) => fail(res, 400, "VALIDATION_ERROR", message);

function clientActor(req: HttpRequest, res: HttpResponse): ClearanceActor | null {
  const auth = requireRole(req, res, ["client"]);
  return auth ? { companyId: auth.companyId, userId: auth.userId, role: auth.role } : null;
}

/** 员工入口：先要 admin / staff，再现读尾货审核权限（admin 默认有）。没有就 403 */
async function reviewerActor(req: HttpRequest, res: HttpResponse): Promise<ClearanceActor | null> {
  const auth = requireRole(req, res, ["admin", "staff"]);
  if (!auth) return null;
  const perms = await loadClearancePermissions(auth);
  if (!perms.has("clearance_review")) { fail(res, 403, "FORBIDDEN", MSG.noReview); return null; }
  return { companyId: auth.companyId, userId: auth.userId, role: auth.role };
}

function adminActor(req: HttpRequest, res: HttpResponse): ClearanceActor | null {
  const auth = requireRole(req, res, ["admin"]);
  return auth ? { companyId: auth.companyId, userId: auth.userId, role: auth.role } : null;
}

export function registerClearanceSellerRoutes(app: MinimalHttpApp): void {
  /* ─────────── 卖家：我的尾货 ─────────── */

  app.get("/client/clearance-my-products/list", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const q = parseSellerListQuery(req.query);
    if ("error" in q) { bad(res, q.error); return; }
    ok(res, await listSellerProducts(actor, q));
  });

  app.get("/client/clearance-my-products/detail", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const id = parseId(req.query.id);
    if (!id) { fail(res, 404, "NOT_FOUND", MSG.productNotFound); return; }
    ok(res, { item: await getSellerProduct(actor, id) });
  });

  app.post("/client/clearance-my-products/create", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseSellerCreate(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await createSellerProduct(actor, p) });
  });

  app.post("/client/clearance-my-products/update", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseSellerUpdate(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await updateSellerProduct(actor, p.id, p.fields) });
  });

  app.post("/client/clearance-my-products/images/upload", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseImageUpload(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await sellerAddImage(actor, p.productId, p.image) });
  });

  app.post("/client/clearance-my-products/images/delete", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseImageDelete(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await sellerDeleteImage(actor, p.productId, p.imageId) });
  });

  app.post("/client/clearance-my-products/images/reorder", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseImageOrder(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await sellerReorderImages(actor, p.productId, p.ids) });
  });

  app.post("/client/clearance-my-products/submit", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseProductIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await submitSellerProduct(actor, p.id) });
  });

  app.post("/client/clearance-my-products/set-stock", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseSetStock(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await setSellerStock(actor, p.id, p.stock) });
  });

  app.post("/client/clearance-my-products/offline", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseProductIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await offlineSellerProduct(actor, p.id) });
  });

  app.get("/client/clearance-my-products/settlements", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const q = parseSettlementQuery(req.query, false);
    if ("error" in q) { bad(res, q.error); return; }
    ok(res, await listSellerSettlements(actor, q));
  });

  /* ─────────── 客户举报 ─────────── */

  app.post("/client/clearance-reports/create", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseReportCreate(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    if (reportRateLimited(actor.userId)) { fail(res, 429, "BAD_REQUEST", REPORT_MSG.tooFast); return; }
    ok(res, { item: await createReport(actor, p) });
  });

  /* ─────────── 员工：待审改动 ─────────── */

  app.get("/staff/clearance-revisions/pending", async (req, res) => {
    const actor = await reviewerActor(req, res);
    if (!actor) return;
    ok(res, await listPendingRevisions(actor, parsePaging(req.query, 50, 100)));
  });

  app.post("/staff/clearance-revisions/approve", async (req, res) => {
    const actor = await reviewerActor(req, res);
    if (!actor) return;
    const p = parseRevisionApprove(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await approveRevision(actor, p.revisionId, p.listPriceSatang) });
  });

  app.post("/staff/clearance-revisions/reject", async (req, res) => {
    const actor = await reviewerActor(req, res);
    if (!actor) return;
    const p = parseRevisionReject(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await rejectRevision(actor, p.revisionId, p.comment) });
  });

  /* ─────────── 员工：卖家结算 ─────────── */

  app.get("/staff/clearance-settlements/list", async (req, res) => {
    const actor = await reviewerActor(req, res);
    if (!actor) return;
    const q = parseSettlementQuery(req.query, true);
    if ("error" in q) { bad(res, q.error); return; }
    ok(res, await listStaffSettlements(actor, q));
  });

  app.post("/staff/clearance-settlements/mark-transferred", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseSettlementIds(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { items: await markSettlementsTransferred(actor, p.ids) });
  });

  app.post("/staff/clearance-settlements/unmark-transferred", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parseSettlementIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await unmarkSettlementTransferred(actor, p.id) });
  });

  /* ─────────── 员工：举报 ─────────── */

  app.get("/staff/clearance-reports/list", async (req, res) => {
    const actor = await reviewerActor(req, res);
    if (!actor) return;
    const q = parseReportQuery(req.query);
    if ("error" in q) { bad(res, q.error); return; }
    ok(res, await listReports(actor, q));
  });

  app.post("/staff/clearance-reports/resolve", async (req, res) => {
    const actor = await reviewerActor(req, res);
    if (!actor) return;
    const p = parseReportResolve(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await resolveReport(actor, p) });
  });
}
