/**
 * 尾货客户上传：卖家账号停用以后，他的商品对买家自动不出现（2026-12-18，第 99 轮）。
 *
 * 买家的商品列表（含不用登录的）、详情、提交询单、举报都在「上架中、没删」之外再加这一条：
 *   客户上传的商品，卖家账号现在不是 active（停用 / 封号 / 删了）的一律当没有。不改商品状态（卖家恢复以后自动回来）。
 * 先找本公司上架中的客户上传商品有哪几位卖家（很少），再看其中谁不是 active。
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import type { Tx } from "./common";

type Db = Tx | typeof prisma;

export async function sellerVisibilityWhere(db: Db, companyId: string): Promise<Prisma.ClearanceProductWhereInput> {
  const sellers = await db.clearanceProduct.findMany({
    where: { companyId, status: "listed", deletedAt: null, sellerId: { not: null } },
    select: { sellerId: true }, distinct: ["sellerId"],
  });
  const ids = sellers.map((s) => s.sellerId).filter((x): x is string => !!x);
  if (ids.length === 0) return {};
  const active = await db.user.findMany({ where: { companyId, id: { in: ids }, status: "active" }, select: { id: true } });
  const activeSet = new Set(active.map((u) => u.id));
  const hidden = ids.filter((id) => !activeSet.has(id));
  if (hidden.length === 0) return {};
  // seller_id 为空（员工发的）的照常出现；NOT IN 碰到空值不成立，所以单独列出来
  return { OR: [{ sellerId: null }, { sellerId: { notIn: hidden } }] };
}
