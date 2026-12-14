/**
 * 尾货采购账单、公司收款账户的入口（2026-12-14，尾货清仓第 73 轮）。说明见 bills.ts。由 routes.ts 的 registerClearanceRoutes 一起登记。
 *
 * 客户（只给 client；公司、客户编号只从登录信息里取，请求里带的一概不认；别人的账单一律「找不到」）：
 *   GET  /client/clearance-bills/list      ?status=all|pending|confirmed|closed&page=&pageSize=   自己的账单 → { items, page, pageSize, total, counts, serverTime }
 *   GET  /client/clearance-bills/detail    ?id=                     一张账单（明细、总价、收款账户、状态、确认截止时间）→ { item }
 *   POST /client/clearance-bills/confirm   { id }                   确认（扣库存、成交；重复确认不报错不重复扣）→ { item }
 * 客服（staff、admin 都能用，不需要尾货权限；公司只从登录信息里取，塞别家公司的编号一律「找不到」）：
 *   GET  /staff/clearance-bills/list       ?status=all|pending|confirmed|voided|expired&clientId=&inquiryId=&page=&pageSize=
 *   GET  /staff/clearance-bills/detail     ?id=
 *   POST /staff/clearance-bills/create     { clientId, items: [{ inquiryId, qty?, unitPriceSatang? }] }   出账单 → { item }
 *   POST /staff/clearance-bills/void       { id, reason }           作废（必须写原因）→ { item }
 *   POST /staff/clearance-bills/mark-paid  { id }                   记已收款（只是记录）→ { item }
 *   POST /staff/clearance-bills/unmark-paid { id }                  撤销收款记录 → { item }
 *   GET  /staff/clearance-payment-account/get                       公司收款账户 → { account }（没填是 null）
 * 管理员：
 *   POST /admin/clearance-payment-account/update { bankName, accountName, accountNo }   改公司收款账户（只有 admin）→ { account }
 * 代理（role=agent）碰 /client、/staff、/admin 在 server.ts 那道统一闸就被挡，这里 requireRole 再挡一次。
 * 网址故意是 /xxx/clearance-bills/<动作>，不放进 /staff/clearance/（第 74 轮的页面在那下面）。
 * 改数据的入口在 realtime/topics.ts 里已经按 /clearance- 归到「clearance」（员工、客户都收）；每分钟的失效扫描自己推。
 */
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import {
  BILL_MSG, confirmBill, createBill, getClientBill, getPaymentAccount, getStaffBill, listClientBills, listStaffBills, markBillPaid, parseBillCreate,
  parseBillIdOnly, parseBillVoid, parseClientBillQuery, parsePaymentAccount, parseStaffBillQuery, unmarkBillPaid, updatePaymentAccount, voidBill,
} from "./bills";
import { parseId } from "./common";
import type { InquiryActor } from "./inquiries";

const bad = (res: HttpResponse, message: string) => fail(res, 400, "VALIDATION_ERROR", message);

function clientActor(req: HttpRequest, res: HttpResponse): InquiryActor | null {
  const auth = requireRole(req, res, ["client"]);
  return auth ? { companyId: auth.companyId, userId: auth.userId, role: auth.role, staffName: "" } : null;
}

function staffActor(req: HttpRequest, res: HttpResponse): InquiryActor | null {
  const auth = requireRole(req, res, ["admin", "staff"]);
  return auth ? { companyId: auth.companyId, userId: auth.userId, role: auth.role, staffName: auth.name } : null;
}

function adminActor(req: HttpRequest, res: HttpResponse): InquiryActor | null {
  const auth = requireRole(req, res, ["admin"]);
  return auth ? { companyId: auth.companyId, userId: auth.userId, role: auth.role, staffName: auth.name } : null;
}

export function registerClearanceBillRoutes(app: MinimalHttpApp): void {
  /* ─────────── 客户 ─────────── */

  app.get("/client/clearance-bills/list", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const q = parseClientBillQuery(req.query);
    if ("error" in q) { bad(res, q.error); return; }
    ok(res, await listClientBills(actor, q));
  });

  app.get("/client/clearance-bills/detail", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const id = parseId(req.query.id);
    if (!id) { fail(res, 404, "NOT_FOUND", BILL_MSG.notFound); return; }
    ok(res, { item: await getClientBill(actor, id) });
  });

  app.post("/client/clearance-bills/confirm", async (req, res) => {
    const actor = clientActor(req, res);
    if (!actor) return;
    const p = parseBillIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await confirmBill(actor, p.id) });
  });

  /* ─────────── 客服 ─────────── */

  app.get("/staff/clearance-bills/list", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const q = parseStaffBillQuery(req.query);
    if ("error" in q) { bad(res, q.error); return; }
    ok(res, await listStaffBills(actor, q));
  });

  app.get("/staff/clearance-bills/detail", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const id = parseId(req.query.id);
    if (!id) { fail(res, 404, "NOT_FOUND", BILL_MSG.notFound); return; }
    ok(res, { item: await getStaffBill(actor, id) });
  });

  app.post("/staff/clearance-bills/create", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const p = parseBillCreate(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await createBill(actor, p) });
  });

  app.post("/staff/clearance-bills/void", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const p = parseBillVoid(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await voidBill(actor, p.id, p.reason) });
  });

  app.post("/staff/clearance-bills/mark-paid", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const p = parseBillIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await markBillPaid(actor, p.id) });
  });

  app.post("/staff/clearance-bills/unmark-paid", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    const p = parseBillIdOnly(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { item: await unmarkBillPaid(actor, p.id) });
  });

  app.get("/staff/clearance-payment-account/get", async (req, res) => {
    const actor = staffActor(req, res);
    if (!actor) return;
    ok(res, { account: await getPaymentAccount(actor) });
  });

  /* ─────────── 管理员 ─────────── */

  app.post("/admin/clearance-payment-account/update", async (req, res) => {
    const actor = adminActor(req, res);
    if (!actor) return;
    const p = parsePaymentAccount(req.body);
    if ("error" in p) { bad(res, p.error); return; }
    ok(res, { account: await updatePaymentAccount(actor, p) });
  });
}
