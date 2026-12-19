/**
 * 尾货商品：客户这边读（2026-12-14，尾货清仓第 70 轮）。
 *
 * 三种读法，给出去的字段逐个列出（CLAUDE.md 第 31 条），内部备注、谁建的、谁审的、浏览次数、库存、冻结一律不给：
 *   · 不用登录的列表（/m 第一个不用登录的接口）：每件只有 id、mainImageUrl、name、unitPriceSatang、unit 五个字段。
 *     公司不看请求里带的任何东西（也不看登录信息），按 resolvePublicClearanceCompanyId 定。
 *   · 登录客户的列表：多 minOrderQty、availableQty（库存 − 冻结）、categoryId、categoryName。
 *   · 登录客户的详情：全部图片、品名、单价、单位、起批量、可选数量、规格说明、仓库键、分类。下架、删除、别家公司的一律「找不到」。
 *     打开一次浏览次数加 1，同一个客户 10 分钟内重复打开不重复加（记在进程内存里，重启清空 —— 最多多算一次，不影响别的）。
 * 只给本公司「上架中、没删」的；最新上架的在前；分页，每页最多 30 件。
 * 第 99 轮 客户上传：客户上传的商品对买家跟员工发的一模一样（价格就是对外价），详情多一个 locationProvince（货在泰国哪个府；员工发的是 null）；
 *   卖家是谁、卖家价、取货信息、待审改动一律不读不给。卖家账号停用的，他的商品在这里都当没有（visibility.ts）。
 */
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { MSG, parseId, parsePaging, safeImageUrl } from "./common";
import { getFrozenQuantities, getFrozenQuantity } from "./products";
import { sellerVisibilityWhere } from "./visibility";

export const CLIENT_PAGE_MAX = 30;
export const CLIENT_PAGE_DEFAULT = 20;
/** 同一个客户重复打开同一件商品，多久之内不重复加浏览次数 */
export const VIEW_DEDUPE_MS = 10 * 60_000;

const COMPANY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 不用登录的列表算哪家公司的。Double H App 没有「按域名 / 前缀认公司」的规矩（/m 只在登录后从登录信息里拿公司），所以：
 *   ① 配了 CLEARANCE_PUBLIC_COMPANY_ID 就用它（线上一定要配：库里还有测试用的假公司，见 env.example）；
 *   ② 没配：有正常（active）管理员账号的公司正好一家才用它（跟代理申请 resolveApplicationCompanyId 同一个认法）；
 *   ③ 都认不出：返回 null，接口回空列表（不猜）。
 * 每次现算（只查一个很小的结果），不缓存。请求里带的公司、编号、令牌一概不看。
 */
export async function resolvePublicClearanceCompanyId(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const configured = (env.CLEARANCE_PUBLIC_COMPANY_ID ?? "").trim();
  if (configured) return COMPANY_ID_RE.test(configured) ? configured : null;
  const admins = await prisma.user.findMany({
    where: { role: "admin", status: "active" }, select: { companyId: true }, distinct: ["companyId"], take: 2,
  });
  return admins.length === 1 ? admins[0].companyId : null;
}

export interface ClientListQuery { categoryId: string | null; page: number; pageSize: number }

/** ?categoryId=&page=&pageSize=（pageSize 超过 30 按 30） */
export function parseClientListQuery(query: Record<string, string | undefined>): ClientListQuery {
  const raw = query.categoryId;
  return {
    categoryId: raw === undefined || raw === "" ? null : parseId(raw) ?? "__invalid__",
    ...parsePaging(query, CLIENT_PAGE_DEFAULT, CLIENT_PAGE_MAX),
  };
}

export interface PublicClearanceItem { id: string; mainImageUrl: string | null; name: string; unitPriceSatang: number; unit: string }
export interface ClientClearanceItem extends PublicClearanceItem { minOrderQty: number; availableQty: number; categoryId: string; categoryName: string }

const listedWhere = (companyId: string, categoryId: string | null) => ({
  companyId, status: "listed", deletedAt: null, ...(categoryId ? { categoryId } : {}),
});

async function listListed(companyId: string, q: ClientListQuery) {
  const where = { ...listedWhere(companyId, q.categoryId), ...(await sellerVisibilityWhere(prisma, companyId)) };
  const [total, rows] = await Promise.all([
    prisma.clearanceProduct.count({ where }),
    prisma.clearanceProduct.findMany({
      where,
      select: {
        id: true, name: true, unitPriceSatang: true, unit: true, minOrderQty: true, stock: true, categoryId: true,
        category: { select: { name: true } },
        images: { select: { imagePath: true }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }], take: 1 },
      },
      orderBy: [{ listedAt: "desc" }, { id: "desc" }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  return { total, rows };
}

/** 不用登录的列表：每件只有五个字段 */
export async function listPublicClearance(companyId: string | null, q: ClientListQuery) {
  if (!companyId) return { items: [] as PublicClearanceItem[], page: q.page, pageSize: q.pageSize, total: 0 };
  const { total, rows } = await listListed(companyId, q);
  const items: PublicClearanceItem[] = rows.map((r) => ({
    id: r.id,
    mainImageUrl: safeImageUrl(r.images[0]?.imagePath),
    name: r.name,
    unitPriceSatang: r.unitPriceSatang,
    unit: r.unit,
  }));
  return { items, page: q.page, pageSize: q.pageSize, total };
}

/** 登录客户的列表：多起批量、可选数量、分类 */
export async function listClientClearance(companyId: string, q: ClientListQuery) {
  const { total, rows } = await listListed(companyId, q);
  const frozen = await getFrozenQuantities(prisma, companyId, rows.map((r) => r.id));
  const items: ClientClearanceItem[] = rows.map((r) => ({
    id: r.id,
    mainImageUrl: safeImageUrl(r.images[0]?.imagePath),
    name: r.name,
    unitPriceSatang: r.unitPriceSatang,
    unit: r.unit,
    minOrderQty: r.minOrderQty,
    availableQty: Math.max(0, r.stock - (frozen.get(r.id) ?? 0)),
    categoryId: r.categoryId,
    categoryName: r.category.name,
  }));
  return { items, page: q.page, pageSize: q.pageSize, total };
}

export interface ClientClearanceDetail {
  id: string;
  images: string[];
  name: string;
  unitPriceSatang: number;
  unit: string;
  minOrderQty: number;
  availableQty: number;
  specText: string | null;
  warehouse: string;
  categoryId: string;
  categoryName: string;
  /** 第 99 轮：货在泰国哪个府（packages/shared-types/thai-provinces.ts 的键）；员工发的是 null */
  locationProvince: string | null;
}

/* 浏览次数去重：公司 + 客户 + 商品 → 这一刻之前不再加。超过 5 万条先扔掉过期的，还多就整个清空（最多多算一次） */
const viewSeen = new Map<string, number>();
const VIEW_SEEN_MAX = 50_000;

function shouldCountView(key: string, now: number): boolean {
  const until = viewSeen.get(key);
  if (until !== undefined && until > now) return false;
  if (viewSeen.size >= VIEW_SEEN_MAX) {
    for (const [k, t] of viewSeen) if (t <= now) viewSeen.delete(k);
    if (viewSeen.size >= VIEW_SEEN_MAX) viewSeen.clear();
  }
  viewSeen.set(key, now + VIEW_DEDUPE_MS);
  return true;
}

/** 测试用：清空浏览去重记录 */
export function __resetClearanceViewDedupeForTest(): void {
  viewSeen.clear();
}

export async function getClientClearanceDetail(companyId: string, clientId: string, id: string, now: number = Date.now()): Promise<ClientClearanceDetail> {
  const row = await prisma.clearanceProduct.findFirst({
    where: { id, companyId, status: "listed", deletedAt: null, ...(await sellerVisibilityWhere(prisma, companyId)) },
    select: {
      id: true, name: true, unitPriceSatang: true, unit: true, minOrderQty: true, stock: true, specText: true, warehouse: true, categoryId: true,
      locationProvince: true,
      category: { select: { name: true } },
      images: { select: { imagePath: true }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }] },
    },
  });
  if (!row) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
  const frozen = await getFrozenQuantity(prisma, companyId, id);
  if (shouldCountView(`${companyId}\n${clientId}\n${id}`, now)) {
    // 用原生语句只加浏览次数，不碰 updated_at（Prisma 的 update 会顺手改 @updatedAt，后台列表按它排）
    await prisma.$executeRaw`UPDATE "clearance_products" SET "view_count" = "view_count" + 1 WHERE "id" = ${id} AND "company_id" = ${companyId}`;
  }
  return {
    id: row.id,
    images: row.images.map((i) => safeImageUrl(i.imagePath)).filter((u): u is string => u !== null),
    name: row.name,
    unitPriceSatang: row.unitPriceSatang,
    unit: row.unit,
    minOrderQty: row.minOrderQty,
    availableQty: Math.max(0, row.stock - frozen),
    specText: row.specText,
    warehouse: row.warehouse,
    categoryId: row.categoryId,
    categoryName: row.category.name,
    locationProvince: row.locationProvince,
  };
}
