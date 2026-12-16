import { prisma } from "../../db/prisma";
import { namesOf } from "../clearance/products";
import { BusinessError } from "../core/business-error";
import { canSeeOperatorIdentity } from "../core/operator-visibility";
import { AUDIT_PRODUCT, MSG, parseId, type SourcingActor } from "./common";
import { AUDIT_FACTORY } from "./factories";

export async function sourcingHistory(viewer: SourcingActor, resourceType: typeof AUDIT_PRODUCT | typeof AUDIT_FACTORY, raw: unknown) {
  const id = parseId(raw);
  const { companyId } = viewer;
  const product = resourceType === AUDIT_PRODUCT;
  // 工厂软删除后仍能从已删除列表查看记录。产品沿用审核人员的可见范围。
  const target = id && (product
    ? await prisma.sourcingProduct.findFirst({ where: { companyId, id, deletedAt: null }, select: { id: true } })
    : await prisma.sourcingFactory.findFirst({ where: { companyId, id }, select: { id: true } }));
  if (!target) throw new BusinessError(product ? MSG.productNotFound : "找不到这个工厂", 404, "NOT_FOUND");

  const admin = canSeeOperatorIdentity(viewer.role);
  const rows = await prisma.auditLog.findMany({
    where: {
      companyId, resourceType, resourceId: target.id, action: { not: "VIEW" },
      actorRole: { in: ["staff", "admin"] },
      actor: { companyId, role: { in: ["staff", "admin"] } },
    },
    select: { createdAt: true, action: true, remark: true, actorId: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const names = admin ? await namesOf(companyId, rows.map(row => row.actorId)) : null;
  // 首次通过为上架，后续通过为重新上架。只提取明确由操作人填写的原因，不透传备注或快照。
  let approvals = rows.filter(row => row.action === "APPROVE").length;
  return rows.map(row => {
    const prefix = row.action === "REJECT" ? "货源产品审核退回：" : row.action === "OFFLINE" ? "货源产品下架：" : null;
    return {
      createdAt: row.createdAt, action: row.action,
      relisted: row.action === "APPROVE" && approvals-- > 1,
      reason: prefix && row.remark?.startsWith(prefix) ? row.remark.slice(prefix.length) : null,
      isMine: row.actorId === viewer.userId,
      ...(names ? { actorName: names.get(row.actorId) } : {}),
    };
  });
}
