import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { listed } from "./client";
import { parsePaging, PRODUCT_NAME_MAX, safeImageUrl } from "./common";

export function quoteProductFilter(companyId: string, search = ""): Prisma.SourcingProductWhereInput {
  const q = search.trim().slice(0, PRODUCT_NAME_MAX);
  const match = { contains: q, mode: "insensitive" as const };
  return { ...listed(companyId), ...(q ? { OR: [{ nameTh: match }, { nameZh: match }] } : {}) };
}

// 两段有序结果共用一个分页窗口，跨过同厂最后一项时从其他工厂的第一项接着取。
export function productWindow(skip: number, take: number, preferred: number) {
  const first = Math.min(take, Math.max(0, preferred - skip));
  return { first, rest: take - first, offset: Math.max(0, skip - preferred) };
}

export async function quoteProducts(companyId: string, query: Record<string, string | undefined>) {
  const { page, pageSize } = parsePaging(query, 20, 100);
  const where = quoteProductFilter(companyId, query.q);
  const factoryId = query.factoryId?.trim();
  const skip = (page - 1) * pageSize;
  return prisma.$transaction(async tx => {
    const total = await tx.sourcingProduct.count({ where });
    const preferred = factoryId ? await tx.sourcingProduct.count({ where: { ...where, manufacturerId: factoryId } }) : 0;
    const { first, rest, offset } = productWindow(skip, pageSize, preferred);
    const read = (filter: Prisma.SourcingProductWhereInput, start: number, take: number) =>
      tx.sourcingProduct.findMany({ where: { ...where, ...filter }, skip: start, take,
        orderBy: [{ listedAt: "desc" }, { id: "desc" }],
        select: { id: true, manufacturerId: true, nameTh: true, nameZh: true, unitPriceFen: true, unit: true, minOrderQty: true,
          images: { select: { imagePath: true }, take: 1, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }] } },
      });
    const rows = first ? await read({ manufacturerId: factoryId }, skip, first) : [];
    if (rest && skip + first < total) rows.push(...await read(factoryId ? { manufacturerId: { not: factoryId } } : {}, offset, rest));
    const items = rows.map(({ manufacturerId, images, ...product }) => ({
      ...product, factoryId: manufacturerId, mainImageUrl: safeImageUrl(images[0]?.imagePath),
    }));
    return { items, page, pageSize, total };
  }, { isolationLevel: "RepeatableRead" });
}
