/**
 * 第 87 轮。列表 ?group=all|pending|ongoing|completed|voided|expired&inquiryId=&page=&pageSize=
 * 详情 ?id=报价单编号。写操作返回 { item }。金额均为人民币分。
 * GET  /client/sourcing-quotes/list
 * GET  /client/sourcing-quotes/detail
 * POST /client/sourcing-quotes/confirm { id }
 * GET  /staff/sourcing-quotes/products ?q=&factoryId=&page=&pageSize=
 * GET  /staff/sourcing-quotes/list
 * GET  /staff/sourcing-quotes/detail
 * POST /staff/sourcing-quotes/create { inquiryId, depositPercent=30, deliveryNote?, remark?, lines }
 *   lines: [{ type: product|sample|other, productId?, itemName?, unit?, qty, unitPriceFen? }]
 *   关联产品抄品名、图和单位，单价可改。手填行要给品名、单价。
 * POST /staff/sourcing-quotes/void { id, reason }
 * POST /staff/sourcing-quotes/mark-deposit { id }
 * POST /staff/sourcing-quotes/unmark-deposit { id }
 * POST /staff/sourcing-quotes/mark-balance { id }
 * POST /staff/sourcing-quotes/unmark-balance { id }
 * POST /staff/sourcing-quotes/advance { id, progress: ordered|producing|left_factory|in_warehouse|shipped, trackingNo? }
 * POST /staff/sourcing-quotes/link-shipment { id, trackingNo } 入仓后补填
 * POST /staff/sourcing-quotes/rollback { id, reason }
 */
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../../server";
import { BusinessError } from "../core/business-error";
import { ok, requireRole } from "../core/http-utils";
import { changeQuote, createQuote, getQuote, listQuotes } from "./quotes";
import { quoteProducts } from "./quote-products";
import type { Action, Body } from "./quote-rules";

function endpoint(action: Exclude<Action, "expire"> | "create" | "list" | "detail", client = false) {
  return async (req: HttpRequest, res: HttpResponse) => {
    const auth = requireRole(req, res, client ? ["client"] : ["staff", "admin"]);
    if (!auth) return;
    const actor = { companyId: auth.companyId, role: auth.role, userId: auth.userId, staffName: client ? null : auth.name };
    const body = (req.body ?? {}) as Body;
    if (req.method === "POST" && body.dryRun) throw new BusinessError("报价单操作不支持预演");
    if (action === "list") return ok(res, await listQuotes(actor, req.query));
    const item = action === "detail" ? await getQuote(actor, req.query.id) :
      action === "create" ? await createQuote(actor, body) : await changeQuote(actor, action, body);
    ok(res, { item });
  };
}

export function registerSourcingQuoteRoutes(app: MinimalHttpApp) {
  app.get("/client/sourcing-quotes/list", endpoint("list", true));
  app.get("/client/sourcing-quotes/detail", endpoint("detail", true));
  app.post("/client/sourcing-quotes/confirm", endpoint("confirm", true));
  app.get("/staff/sourcing-quotes/products", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (auth) ok(res, await quoteProducts(auth.companyId, req.query));
  });
  app.get("/staff/sourcing-quotes/list", endpoint("list"));
  app.get("/staff/sourcing-quotes/detail", endpoint("detail"));
  app.post("/staff/sourcing-quotes/create", endpoint("create"));
  app.post("/staff/sourcing-quotes/void", endpoint("void"));
  app.post("/staff/sourcing-quotes/mark-deposit", endpoint("mark-deposit"));
  app.post("/staff/sourcing-quotes/unmark-deposit", endpoint("unmark-deposit"));
  app.post("/staff/sourcing-quotes/mark-balance", endpoint("mark-balance"));
  app.post("/staff/sourcing-quotes/unmark-balance", endpoint("unmark-balance"));
  app.post("/staff/sourcing-quotes/advance", endpoint("advance"));
  app.post("/staff/sourcing-quotes/link-shipment", endpoint("link-shipment"));
  app.post("/staff/sourcing-quotes/rollback", endpoint("rollback"));
}
