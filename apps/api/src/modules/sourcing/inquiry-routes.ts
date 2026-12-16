/**
 * 第 86 轮。image = { mime, base64 }，找货图片依次写入，第一条带描述。
 * 系统 event 同尾货，submitted 提交，claimed 客服已接手，cancelled 已取消。
 * before / since 传消息 createdAt（不含该时刻），每页 50 条，最新在后。
 *
 * POST /client/sourcing-inquiries/create   { productId, qty, description? } → { item }
 * POST /client/sourcing-inquiries/find     { description, images, qty? } → { item }
 * GET  /client/sourcing-inquiries/list     ?page=&pageSize=
 * GET  /client/sourcing-inquiries/messages ?id=&before=&since=
 * POST /client/sourcing-inquiries/send     { id, content?, image? } → { message }
 * POST /client/sourcing-inquiries/read     { id, upTo? }
 *
 * GET  /staff/sourcing-inquiries/list      ?type=product|find|all&status=active|all|open|following|quoted|done|cancelled&page=&pageSize=
 * GET  /staff/sourcing-inquiries/badge     → { count, pendingClaim, withUnread }
 * GET  /staff/sourcing-inquiries/product   ?id=询价编号 → { item }（含 factory，找货 item 为 null）
 * GET  /staff/sourcing-inquiries/messages  ?id=&before=&since=
 * POST /staff/sourcing-inquiries/send      { id, content?, image? }
 * POST /staff/sourcing-inquiries/read      { id, upTo? }
 * POST /staff/sourcing-inquiries/claim     { id } → { item }
 * POST /staff/sourcing-inquiries/cancel    { id, reason } → { item }
 */
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../../server";
import { ok, requireRole } from "../core/http-utils";
import { changeInquiry, createInquiry, getInquiryProductDetail, inquiryId, listInquiries, listMessages, markRead, parseSubmission, sendMessage, staffBadge } from "./inquiries";
import type { SourcingActor } from "./common";

type Handler = (actor: SourcingActor & { staffName: string | null }, body: Record<string, unknown>, query: HttpRequest["query"]) => Promise<unknown>;

function endpoint(side: "client" | "staff", run: Handler) {
  return async (req: HttpRequest, res: HttpResponse) => {
    const auth = requireRole(req, res, side === "client" ? ["client"] : ["staff", "admin"]);
    if (!auth) return;
    const actor = { companyId: auth.companyId, userId: auth.userId, role: auth.role,
      staffName: side === "staff" ? auth.name : null };
    ok(res, await run(actor, (req.body ?? {}) as Record<string, unknown>, req.query));
  };
}

export function registerSourcingInquiryRoutes(app: MinimalHttpApp) {
  const client = (run: Handler) => endpoint("client", run);
  const staff = (run: Handler) => endpoint("staff", run);
  const list: Handler = (actor, _, query) => listInquiries(actor, query);
  const messages: Handler = (actor, _, query) => listMessages(actor, query);
  const send: Handler = async (actor, body) => ({ message: await sendMessage(actor, body) });
  const read: Handler = (actor, body) => markRead(actor, inquiryId(body.id), body.upTo);

  app.post("/client/sourcing-inquiries/create", client(async (actor, body) => ({
    item: await createInquiry(actor, parseSubmission("product", body)),
  })));
  app.post("/client/sourcing-inquiries/find", client(async (actor, body) => ({
    item: await createInquiry(actor, parseSubmission("find", body)),
  })));
  app.get("/client/sourcing-inquiries/list", client(list));
  app.get("/client/sourcing-inquiries/messages", client(messages));
  app.post("/client/sourcing-inquiries/send", client(send));
  app.post("/client/sourcing-inquiries/read", client(read));

  app.get("/staff/sourcing-inquiries/list", staff(list));
  app.get("/staff/sourcing-inquiries/badge", staff(staffBadge));
  app.get("/staff/sourcing-inquiries/messages", staff(messages));
  app.post("/staff/sourcing-inquiries/send", staff(send));
  app.post("/staff/sourcing-inquiries/read", staff(read));
  app.post("/staff/sourcing-inquiries/claim", staff(async (actor, body) => ({
    item: await changeInquiry(actor, inquiryId(body.id), "CLAIM"),
  })));
  app.post("/staff/sourcing-inquiries/cancel", staff(async (actor, body) => ({
    item: await changeInquiry(actor, inquiryId(body.id), "CANCEL", body.reason),
  })));
  app.get("/staff/sourcing-inquiries/product", staff(async (actor, _, query) => ({
    item: await getInquiryProductDetail(actor, inquiryId(query.id)),
  })));
}
