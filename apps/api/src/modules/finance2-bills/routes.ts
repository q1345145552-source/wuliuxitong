import { prisma } from "../../db/prisma";
import { parseAuth, type HttpResponse, type MinimalHttpApp } from "../../server";
import { fail, ok, requireAuth, requireRole } from "../core/http-utils";
import { logger } from "../core/logger";
import { isMarkShaped } from "../finance2-balance/views";
import { getFinance2Json } from "../finance2-holds/client";
import { readFinance2Remote } from "../finance2-holds/config";
import { CLIENT_FINANCE2_BILLS_PATH } from "./paths";
import { canonicalMark, parseCustomerBills } from "./views";

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 4 * 1024 * 1024;

/**
 * 物流登录名区分大小写，财务 §13 不区分；连封禁旧户也不能重名。
 * 只取本公司客户 ID，用同一规则核对本地和上游，避免 PostgreSQL 的 lower 依赖库的 locale。
 */
async function uniqueOwner(companyId: string, mark: string): Promise<boolean> {
  const ids = await prisma.user.findMany({ where: { companyId, role: "client" }, select: { id: true } });
  const key = canonicalMark(mark);
  const matches = ids.filter(o => canonicalMark(o.id) === key);
  return matches.length === 1 && matches[0].id === mark;
}

function unavailable(res: HttpResponse, reason: string): void {
  // 只记固定原因和请求编号，不打请求地址、上游正文、原始异常或任何凭据。
  logger.warn("客户账单：暂时无法查询", { requestId: res.requestId, reason });
  ok(res, { state: "unavailable" });
}

/** 只读，实时取一次。物流登录失败仍返回 401/403；财务认证失败不影响物流登录。 */
export function registerFinance2BillsRoutes(app: MinimalHttpApp): void {
  app.get(CLIENT_FINANCE2_BILLS_PATH, async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    if (req.method !== "GET") return fail(res, 405, "BAD_REQUEST", "只支持 GET");

    const { remote, problem } = readFinance2Remote();
    if (!remote) return unavailable(res, problem ?? "财务配置不完整");
    const companyId = process.env.FINANCE2_COMPANY_ID;
    if (!companyId || companyId !== auth.companyId) return unavailable(res, "非财务对接公司或公司未配置");

    // 不从 query、body 或浏览器自报的头里取唛头、公司或代理。
    const mark = auth.userId;
    try {
      if (!isMarkShaped(mark) || !(await uniqueOwner(companyId, mark))) {
        return unavailable(res, "客户唛头无效或归属不唯一");
      }
      const url = `${remote.apiBase}/customer-bills?${new URLSearchParams({ mark })}`;
      const response = await getFinance2Json(remote, url, TIMEOUT_MS, MAX_BYTES, { verifyNotFound: true });
      if (response.kind === "error" && !response.confirmedNotFound) return unavailable(res, response.reason);

      // 不在等财务期间持有数据库事务。临发回前再核对同名户、令牌有效期、密码版本、封禁和退出。
      const unique = await uniqueOwner(companyId, mark);
      const live = await parseAuth(req.headers, req.path);
      if (!live || live.userId !== mark || live.companyId !== companyId || live.role !== "client") {
        return fail(res, 401, "UNAUTHORIZED", "登录已失效，请重新登录");
      }
      if (!requireAuth(req, res)) return;
      if (!unique) return unavailable(res, "客户唛头归属发生变化");
      if (response.kind === "error") return ok(res, { state: "empty" });
      const view = parseCustomerBills(response.value, mark);
      if (!view) return unavailable(res, "账单归属或数据格式不符");
      ok(res, { state: "ok", ...view });
    } catch {
      unavailable(res, "查询客户账单异常");
    }
  });
}
