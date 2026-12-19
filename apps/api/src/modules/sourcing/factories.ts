import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { charCount, hasControlChar, lockSourcingCatalog, parseId, parsePaging, writeSourcingAudit, type SourcingActor, type Tx } from "./common";

const SELECT = {
  id: true, factoryName: true, city: true, foundedYear: true, contactName: true, phone: true, wechat: true,
  address: true, internalNote: true, createdAt: true, updatedAt: true,
} as const;
export const AUDIT_FACTORY = "SourcingFactory";

function requiredText(value: unknown, label: string, max: number) {
  if (typeof value !== "string" || !value.trim() || hasControlChar(value) || charCount(value.trim()) > max) {
    throw new BusinessError(`${label}请填写 1 到 ${max} 个字`);
  }
  return value.trim();
}

export function factoryFields(body: unknown, current?: { factoryName: string; city: string; foundedYear: number }) {
  const b = (body ?? {}) as Record<string, unknown>;
  const factoryName = requiredText(b.factoryName === undefined ? current?.factoryName : b.factoryName, "工厂名", 120);
  const city = requiredText(b.city === undefined ? current?.city : b.city, "城市", 40);
  const foundedYear = b.foundedYear === undefined ? current?.foundedYear : b.foundedYear;
  const year = new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
  if (typeof foundedYear !== "number" || !Number.isInteger(foundedYear) || foundedYear < 1900 || foundedYear > year) {
    throw new BusinessError(`成立年份必须是 1900 到 ${year} 的整数`);
  }
  const optional: Partial<Record<"contactName" | "phone" | "wechat" | "address" | "internalNote", string | null>> = {};
  for (const key of ["contactName", "phone", "wechat", "address", "internalNote"] as const) {
    if (b[key] === undefined) continue;
    const v = b[key] ?? "";
    if (typeof v !== "string" || charCount(v.trim()) > 1000) throw new BusinessError("工厂资料应为不超过 1000 字的文字");
    optional[key] = v.trim() || null;
  }
  return { factoryName, city, foundedYear, ...optional };
}

export async function listFactories(actor: SourcingActor, query: Record<string, string | undefined>) {
  const { page, pageSize } = parsePaging(query, 50, 100);
  const contains = query.q?.trim();
  const search = { contains, mode: "insensitive" as const };
  const deleted = query.deleted === "1";
  const where = {
    companyId: actor.companyId, deletedAt: deleted ? { not: null } : null,
    ...(contains ? { OR: [{ factoryName: search }, { city: search }] } : {}),
  };
  const [items, total] = await Promise.all([
    prisma.sourcingFactory.findMany({ where, select: {
      // 已删除列表只用于定位操作记录，不再读取联系方式和内部备注。
      ...SELECT, contactName: !deleted, phone: !deleted, wechat: !deleted, address: !deleted, internalNote: !deleted,
      _count: { select: { products: { where: { companyId: actor.companyId, deletedAt: null } } } },
    }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.sourcingFactory.count({ where }),
  ]);
  return {
    items: items.map(row => ({
      id: row.id, factoryName: row.factoryName, city: row.city, foundedYear: row.foundedYear,
      contactName: row.contactName ?? null, phone: row.phone ?? null, wechat: row.wechat ?? null, address: row.address ?? null,
      internalNote: row.internalNote ?? null, createdAt: row.createdAt, updatedAt: row.updatedAt,
      productCount: row._count.products,
    })),
    total, page, pageSize,
  };
}

export async function getFactory(actor: SourcingActor, raw: unknown, db: Tx = prisma) {
  const id = parseId(raw);
  const row = id && await db.sourcingFactory.findFirst({ where: { id, companyId: actor.companyId, deletedAt: null }, select: SELECT });
  if (!row) throw new BusinessError("找不到这个工厂", 404, "NOT_FOUND");
  return row;
}

export async function assertFactoryUsable(tx: Tx, companyId: string, id: string) {
  const row = await tx.sourcingFactory.findFirst({ where: { id, companyId, deletedAt: null }, select: { id: true } });
  if (!row) throw new BusinessError("工厂不存在或已删除，请重新选择");
}

export async function createFactory(actor: SourcingActor, body: unknown) {
  const data = { ...factoryFields(body), createdBy: actor.userId, companyId: actor.companyId };
  return prisma.$transaction(async (tx) => {
    await lockSourcingCatalog(tx, actor.companyId);
    const after = await tx.sourcingFactory.create({ data, select: SELECT });
    await writeSourcingAudit(tx, actor, { resourceType: AUDIT_FACTORY, resourceId: after.id, action: "CREATE", before: null, after, remark: "新建工厂" });
    return after;
  });
}

export async function updateFactory(actor: SourcingActor, body: unknown) {
  return prisma.$transaction(async (tx) => {
    await lockSourcingCatalog(tx, actor.companyId);
    const before = await getFactory(actor, (body as { id?: unknown })?.id, tx);
    const data = factoryFields(body, before);
    if (Object.entries(data).every(([k, v]) => before[k as keyof typeof before] === v)) return before;
    const after = await tx.sourcingFactory.update({ where: { id: before.id }, data, select: SELECT });
    await writeSourcingAudit(tx, actor, { resourceType: AUDIT_FACTORY, resourceId: before.id, action: "UPDATE", before, after, remark: "修改工厂" });
    return after;
  });
}

export async function deleteFactory(actor: SourcingActor, body: unknown) {
  return prisma.$transaction(async (tx) => {
    await lockSourcingCatalog(tx, actor.companyId);
    const before = await getFactory(actor, (body as { id?: unknown })?.id, tx);
    const count = await tx.sourcingProduct.count({ where: { companyId: actor.companyId, manufacturerId: before.id, deletedAt: null } });
    if (count) throw new BusinessError(`还有 ${count} 件产品属于这个工厂`);
    const after = await tx.sourcingFactory.update({ where: { id: before.id }, data: { deletedAt: new Date() }, select: { deletedAt: true } });
    await writeSourcingAudit(tx, actor, { resourceType: AUDIT_FACTORY, resourceId: before.id, action: "DELETE", before, after, remark: "删除工厂" });
    return { id: before.id, deleted: true };
  });
}
