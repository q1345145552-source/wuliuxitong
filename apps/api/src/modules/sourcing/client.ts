import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { VIEW_DEDUPE_MS, type ClientListQuery } from "../clearance/client";
import { AUDIT_PRODUCT, MSG, safeImageUrl, writeSourcingAudit } from "./common";
import { getProductFreight } from "./freight";

const imageOrder = [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }];
const publicFields = { id: true, nameTh: true, unitPriceFen: true, unit: true, minOrderQty: true } as const;
export const listed = (companyId: string) => ({
  companyId, status: "listed", deletedAt: null,
  factory: { companyId, deletedAt: null }, category: { companyId, deletedAt: null },
});

async function listProducts(companyId: string | null, q: ClientListQuery, authenticated: boolean) {
  const { page, pageSize, categoryId } = q;
  if (!companyId) return { items: [], page, pageSize, total: 0 };
  const where = { ...listed(companyId), ...(categoryId ? { categoryId } : {}) };
  const [total, rows] = await Promise.all([
    prisma.sourcingProduct.count({ where }),
    prisma.sourcingProduct.findMany({
      where, orderBy: [{ listedAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize,
      select: {
        ...publicFields, categoryId: true, category: { select: { categoryName: true } },
        images: { select: { imagePath: true }, orderBy: imageOrder, take: 1 },
      },
    }),
  ]);
  const items = rows.map((r) => ({
    id: r.id, mainImageUrl: safeImageUrl(r.images[0]?.imagePath), name: r.nameTh,
    unitPriceFen: r.unitPriceFen, unit: r.unit, minOrderQty: r.minOrderQty,
    ...(authenticated ? { categoryId: r.categoryId, categoryName: r.category.categoryName } : {}),
  }));
  return { items, page, pageSize, total };
}

export const listPublicSourcing = (companyId: string | null, q: ClientListQuery) => listProducts(companyId, q, false);
export const listClientSourcing = (companyId: string, q: ClientListQuery) => listProducts(companyId, q, true);

// 与尾货一样，单进程内按公司、客户、产品去重。失败时释放占位，下一次可重试。
const seen = new Map<string, number>();
export async function getClientSourcingDetail(companyId: string, clientId: string, id: string, now = Date.now()) {
  const row = await prisma.sourcingProduct.findFirst({
    where: { id, ...listed(companyId) },
    select: {
      ...publicFields, specText: true, priceUpdatedAt: true,
      cartonLengthCm: true, cartonWidthCm: true, cartonHeightCm: true, unitsPerCarton: true, cargoType: true, shipWarehouseId: true,
      category: { select: { categoryName: true } },
      factory: { select: { city: true, foundedYear: true } },
      images: { select: { imagePath: true }, orderBy: imageOrder },
    },
  });
  if (!row) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  const key = JSON.stringify([companyId, clientId, id]);
  if ((seen.get(key) ?? 0) <= now) {
    if (seen.size >= 50_000) {
      for (const [k, expires] of seen) if (expires <= now) seen.delete(k);
      if (seen.size >= 50_000) seen.clear();
    }
    seen.set(key, now + VIEW_DEDUPE_MS);
    try {
      await prisma.$transaction(async (tx) => {
        // 只增浏览次数，避免 @updatedAt 改动后台排序。
        const [view] = await tx.$queryRaw<{ view_count: number }[]>`
          UPDATE "sourcing_products" SET "view_count" = "view_count" + 1
          WHERE id = ${id} AND company_id = ${companyId} AND status = 'listed' AND deleted_at IS NULL
          RETURNING "view_count"`;
        if (!view) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
        return writeSourcingAudit(tx, { companyId, userId: clientId, role: "client" }, {
          action: "VIEW", resourceType: AUDIT_PRODUCT, resourceId: id, remark: "浏览货源产品",
          before: { viewCount: view.view_count - 1 }, after: { viewCount: view.view_count },
        });
      });
    } catch (error) {
      seen.delete(key);
      throw error;
    }
  }
  const cm = (v: { toString(): string } | number | null | undefined) => (v === null || v === undefined ? null : Number(v.toString()));
  // 运费估算（第 95 轮）：只给本产品所在仓 + 货型的两格价，规格不齐为 null
  const freight = await getProductFreight(companyId, {
    cartonLengthCm: cm(row.cartonLengthCm), cartonWidthCm: cm(row.cartonWidthCm), cartonHeightCm: cm(row.cartonHeightCm),
    unitsPerCarton: row.unitsPerCarton ?? null, cargoType: row.cargoType ?? null, shipWarehouseId: row.shipWarehouseId ?? null,
  });
  return {
    id: row.id, images: row.images.map((i) => safeImageUrl(i.imagePath)).filter((u): u is string => !!u),
    name: row.nameTh, unitPriceFen: row.unitPriceFen, unit: row.unit, minOrderQty: row.minOrderQty,
    specText: row.specText, categoryName: row.category.categoryName, priceUpdatedAt: row.priceUpdatedAt.toISOString(),
    factory: { city: row.factory.city, foundedYear: row.factory.foundedYear },
    freight,
  };
}
