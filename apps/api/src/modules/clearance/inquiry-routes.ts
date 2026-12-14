/**
 * 尾货询单、冻结、询单对话的入口（2026-12-14，尾货清仓第 72 轮）。说明见 inquiries.ts。由 routes.ts 的 registerClearanceRoutes 一起登记。
 *
 * 客户（只给 client；公司、客户编号只从登录信息里取，请求里带的一概不认；被封号的在登录检查那一步就当没登录）：
 *   POST /client/clearance-inquiries/create    { productId, qty }                 提交询单（冻结 24 小时）→ { item }
 *   GET  /client/clearance-inquiries/list      ?page=&pageSize=                   自己的询单，进行中的在前 → { items, page, pageSize, total, serverTime }
 *   GET  /client/clearance-inquiries/messages  ?id=&before=&since=                一张询单的消息（最新的在后）→ { inquiry, messages, hasMore, serverTime, peerReadAt }
 *   POST /client/clearance-inquiries/send      { id, content?, image?: { mime, base64 } }   发文字或图片 → { message }
 *   POST /client/clearance-inquiries/read      { id, upTo? }                      标记已读
 * 客服（staff、admin 都能用，不需要尾货权限；公司只从登录信息里取，塞别家公司的询单编号一律「找不到」）：
 *   GET  /staff/clearance-inquiries/list       ?status=active|all|open|following|billed|done|cancelled|expired&page=&pageSize=
 *   GET  /staff/clearance-inquiries/badge      菜单上的数字 { count, pendingClaim, withUnread }
 *   GET  /staff/clearance-inquiries/messages   ?id=&before=&since=
 *   POST /staff/clearance-inquiries/send       { id, content?, image? }
 *   POST /staff/clearance-inquiries/read       { id, upTo? }
 *   POST /staff/clearance-inquiries/claim      { id }                             接单 / 接手 → { item }
 *   POST /staff/clearance-inquiries/extend     { id }                             延长 24 小时（只能一次）→ { item }
 *   POST /staff/clearance-inquiries/cancel     { id, reason }                     取消（必须写原因）→ { item }
 *   GET  /staff/clearance-inquiries/product    ?id=询单编号&productId=（可不带）   这张询单那件商品的后台详情（只读，第 74 轮）→ { item }
 *     跟 /staff/clearance-products/detail 一样的内容（全部图片、栏目、内部备注），但不需要尾货权限；发布人 / 审核人只给 admin。
 * 客服的询单（列表、消息里那张、接单 / 延长 / 取消返回的）第 74 轮起多带商品现在的标价、起批量、可选数量、状态；客户的一样不多。
 * 代理（role=agent）碰 /client、/staff 在 server.ts 那道统一闸就被挡，这里 requireRole 再挡一次。
 * 网址故意是 /xxx/clearance-inquiries/<动作>，不放进 /staff/clearance/（第 71、74 轮的页面在那下面，见 routes.ts 文件头）。
 * 改数据的入口在 realtime/topics.ts 里已经按 /clearance- 归到「clearance」（员工、客户都收）；每分钟的超时扫描自己推（inquiries.ts publishInquiryChange）。
 */
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import {
  CLIENT_INQUIRY_PAGE_DEFAULT, CLIENT_INQUIRY_PAGE_MAX, INQUIRY_MSG, type InquiryActor, cancelInquiry, claimInquiry, createInquiry, extendInquiry, inquiryCreateRateLimited, inquirySendRateLimited, listClientInquiries,
  listInquiryMessages, listStaffInquiries, markInquiryRead, parseInquiryCancel, parseInquiryCreate, parseInquiryIdOnly, parseInquirySend,
  parseStaffInquiryQuery, sendInquiryMessage, staffInquiryBadge,
} from "./inquiries";
import { MSG, parseId, parsePaging } from "./common";
import { getInquiryProductDetail } from "./products";

const bad = (res: HttpResponse, message: string) => fail(res, 400, "VALIDATION_ERROR", message);

function clientActor(req: HttpRequest, res: HttpResponse): InquiryActor | null {
  const auth = requireRole(req, res, ["client"]);
  return auth ? { companyId: auth.companyId, userId: auth.userId, role: auth.role, staffName: "" } : null;
}

function staffActor(req: HttpRequest, res: HttpResponse): InquiryActor | null {
  const auth = requireRole(req, res, ["admin", "staff"]);
  return auth ? { companyId: auth.companyId, userId: auth.userId, role: auth.role, staffName: auth.name } : null;
}

export function registerClearanceInquiryRoutes(app: MinimalHttpApp): void {
  /* ─────────── 客户 ─────────── */

  app.post("/client/clearance-inquiries/create", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseInquiryCreate(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    if (inquiryCreateRateLimited(actor.userId)) { fail(res, 429, "BAD_REQUEST", INQUIRY_MSG.tooFast); return; }
    ok(res, { item: await createInquiry(actor, p) });
  });

  app.get("/client/clearance-inquiries/list", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    ok(res, await listClientInquiries(actor, parsePaging(req.query, CLIENT_INQUIRY_PAGE_DEFAULT, CLIENT_INQUIRY_PAGE_MAX)));
  });

  app.get("/client/clearance-inquiries/messages", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const id = parseId(req.query.id);
    if (!id) { fail(res, 404, "NOT_FOUND", INQUIRY_MSG.notFound); return; }
    ok(res, await listInquiryMessages(actor, "client", id, req.query));
  });

  app.post("/client/clearance-inquiries/send", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseInquirySend(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    const limited = inquirySendRateLimited(actor.userId, p.image !== null);
    if (limited) { fail(res, 429, "BAD_REQUEST", limited); return; }
    ok(res, { message: await sendInquiryMessage(actor, "client", p) });
  });

  app.post("/client/clearance-inquiries/read", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseInquiryIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    await markInquiryRead(actor, "client", p.id, (req.body as { upTo?: unknown } | undefined)?.upTo);
    ok(res, { ok: true });
  });

  /* ─────────── 客服 ─────────── */

  app.get("/staff/clearance-inquiries/list", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const q = parseStaffInquiryQuery(req.query);
    if ("error" in q) { bad(res, q.error); return; }
    ok(res, await listStaffInquiries(actor, q));
  });

  app.get("/staff/clearance-inquiries/badge", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    ok(res, await staffInquiryBadge(actor));
  });

  app.get("/staff/clearance-inquiries/messages", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const id = parseId(req.query.id);
    if (!id) { fail(res, 404, "NOT_FOUND", INQUIRY_MSG.notFound); return; }
    ok(res, await listInquiryMessages(actor, "staff", id, req.query));
  });

  app.post("/staff/clearance-inquiries/send", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const p = parseInquirySend(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    const limited = inquirySendRateLimited(actor.userId, p.image !== null);
    if (limited) { fail(res, 429, "BAD_REQUEST", limited); return; }
    ok(res, { message: await sendInquiryMessage(actor, "staff", p) });
  });

  app.post("/staff/clearance-inquiries/read", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const p = parseInquiryIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    await markInquiryRead(actor, "staff", p.id, (req.body as { upTo?: unknown } | undefined)?.upTo);
    ok(res, { ok: true });
  });

  app.post("/staff/clearance-inquiries/claim", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const p = parseInquiryIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await claimInquiry(actor, p.id) });
  });

  app.post("/staff/clearance-inquiries/extend", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const p = parseInquiryIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await extendInquiry(actor, p.id) });
  });

  app.post("/staff/clearance-inquiries/cancel", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const p = parseInquiryCancel(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await cancelInquiry(actor, p.id, p.reason) });
  });

  app.get("/staff/clearance-inquiries/product", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const id = parseId(req.query.id);
    if (!id) { fail(res, 404, "NOT_FOUND", INQUIRY_MSG.notFound); return; }
    const rawProduct = req.query.productId;
    const productId = rawProduct === undefined || rawProduct === "" ? null : parseId(rawProduct);
    if (rawProduct !== undefined && rawProduct !== "" && !productId) { fail(res, 404, "NOT_FOUND", MSG.productNotFound); return; }
    ok(res, { item: await getInquiryProductDetail(actor, id, productId) });
  });
}
