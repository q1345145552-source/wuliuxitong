/**
 * Double H App 首页轮播图（2026-12-13，首页轮播图第 63 轮）。需求见 开发队列/需求定稿_首页轮播图.md。
 *
 * 表 app_banners（schema.prisma 的 AppBanner）：一张图一行，按公司分开。
 *   · 只有管理员能传、改（上架下架 / 跳转）、排序、删；客户只读本公司「上架、没删」的，每张只给图片地址和跳转键。
 *   · 公司一律从登录信息里取（调用方传进来的 companyId 就是 auth.companyId），请求体里带的公司、编号一概不认。
 *   · 每家公司没删的最多 5 张；只收 JPG / PNG / WebP，按文件开头认类型、必须和声明的类型一致；每张不超过 2MB。
 *   · 删除只记 deleted_at，不删行、不删图片文件（/images 是公开长缓存，文件名每次新起，不覆盖写）。
 *   · 每个真的改了数据的操作在 audit_logs 写一条（resourceType = AppBanner）：谁、做了什么、哪张图、改之前 / 改之后。
 *
 * 并发：同一家公司的「传、改、排序、删」在事务第一句拿同一把排队锁（lockAppBanners，咨询锁 83100 + 公司），
 * 锁里重读再判（CLAUDE.md 第 28 条）—— 两个人同时传第 5、第 6 张，只有一张进得去；排序和删同时来不会排出缺号。
 * 这把锁只在这个模块里用，拿着它不再去拿别的锁，不会跟别的路绕成圈。scripts/test-lock-order.ts 登记了它。
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { sniffImageBase64 } from "../core/image-sniff";
import { deleteImageFile, saveImageToDisk } from "../orders/image-storage";
import {
  APP_BANNER_DEFAULT_LINK, isAppBannerLinkTarget, type AppBannerLinkTarget,
} from "../../../../../packages/shared-types/app-banner-links";

type Tx = Prisma.TransactionClient;

/** 每家公司没删的最多几张（需求定稿：最多 5 张，不算已删除的） */
export const APP_BANNER_MAX = 5;
/** 每张图最大字节数（解开以后的原图大小） */
export const APP_BANNER_MAX_BYTES = 2 * 1024 * 1024;
/** 只收这三种 */
export const APP_BANNER_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
/** 超过上限时回的那句（任务原文：回答「最多 5 张」） */
export const APP_BANNER_LIMIT_MESSAGE = `最多 ${APP_BANNER_MAX} 张`;
export const APP_BANNER_NOT_FOUND_MESSAGE = "找不到这张图";
/** 审计记录里的资源类型 */
export const APP_BANNER_AUDIT_RESOURCE = "AppBanner";
/** 图片地址只认本系统落盘的 /images/<文件名>（跟 branding/routes.ts 的 LOGO_RE 同一个口径），别的一律不给出去 */
const BANNER_IMAGE_RE = /^\/images\/[A-Za-z0-9_.-]+$/;
/** 标准 base64（跟 image-sniff.ts 同一个口径） */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
/** 排序一次最多带多少个编号（正常就 ≤ 5 个，挡住几万个的乱请求） */
const REORDER_MAX_IDS = 50;
/** 图片编号最长多少字（cuid 是 25 个） */
const ID_MAX = 64;

/**
 * 同一家公司的轮播图排队（咨询锁 83100 + 公司，到事务提交才放）。必须是事务第一句。
 * 用排队锁不用行锁：一张都没有的时候行锁锁不住任何东西，两个人同时传会一起进去。
 */
export async function lockAppBanners(tx: Pick<Tx, "$executeRaw">, companyId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83100, hashtext(${companyId}))`;
}

/* ────────────────────────── 输出的样子 ────────────────────────── */

/** 管理员列表的一行（给系统后台管理页用） */
export interface AdminAppBanner {
  id: string;
  imageUrl: string | null;
  sortOrder: number;
  published: boolean;
  linkTarget: AppBannerLinkTarget;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** 客户取图的一张：只有图片地址和跳转键，别的一律不给 */
export interface ClientAppBanner {
  imageUrl: string;
  linkTarget: AppBannerLinkTarget;
}

const ADMIN_SELECT = {
  id: true, imagePath: true, sortOrder: true, published: true, linkTarget: true, createdBy: true, createdAt: true, updatedAt: true,
} as const;

type AdminRow = {
  id: string; imagePath: string; sortOrder: number; published: boolean; linkTarget: string;
  createdBy: string; createdAt: Date; updatedAt: Date;
};

function safeImageUrl(p: string): string | null {
  return BANNER_IMAGE_RE.test(p) ? p : null;
}

function safeLink(v: string): AppBannerLinkTarget {
  return isAppBannerLinkTarget(v) ? v : APP_BANNER_DEFAULT_LINK;
}

function toAdmin(row: AdminRow): AdminAppBanner {
  return {
    id: row.id,
    imageUrl: safeImageUrl(row.imagePath),
    sortOrder: row.sortOrder,
    published: row.published,
    linkTarget: safeLink(row.linkTarget),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/* ────────────────────────── 读请求 ────────────────────────── */

export type Parsed<T> = T | { error: string };

export interface BannerImageInput { mime: (typeof APP_BANNER_MIMES)[number]; base64: string }

/**
 * 上传的图片：{ image: { mime, base64 } }（跟代理 logo、客服发图同一个写法，base64 不带 data: 前缀）。
 * 先看声明的类型，再看大小，最后看文件开头 —— 开头认出来的类型必须和声明的一样。
 */
export function parseBannerImage(body: unknown): Parsed<BannerImageInput> {
  const image = (body as { image?: { mime?: unknown; base64?: unknown } } | null)?.image;
  if (!image || typeof image !== "object") return { error: "请选择一张图片" };
  const { mime, base64 } = image;
  if (typeof base64 !== "string" || base64.length === 0) return { error: "请选择一张图片" };
  if (typeof mime !== "string" || !(APP_BANNER_MIMES as readonly string[]).includes(mime)) {
    return { error: "只收 JPG、PNG、WebP 图片" };
  }
  if (base64.length % 4 !== 0 || !BASE64_RE.test(base64)) return { error: "图片内容读不出来，请重新选择" };
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const bytes = (base64.length / 4) * 3 - padding;
  if (bytes > APP_BANNER_MAX_BYTES) return { error: "图片太大了（每张最大 2MB）" };
  const sniffed = sniffImageBase64(base64);
  if (sniffed !== mime) return { error: "图片内容和类型对不上，只收 JPG、PNG、WebP 图片" };
  return { mime: mime as BannerImageInput["mime"], base64 };
}

function parseId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return id && id.length <= ID_MAX ? id : null;
}

export interface BannerPatch { id: string; published?: boolean; linkTarget?: AppBannerLinkTarget }

/** 改一张：只认 published（真假值）和 linkTarget（清单里的键），只改带上来的那一项；别的字段（公司、图片地址、排序…）一概不看 */
export function parseBannerPatch(body: unknown): Parsed<BannerPatch> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少图片编号" };
  const patch: BannerPatch = { id };
  if (b.published !== undefined) {
    if (typeof b.published !== "boolean") return { error: "上架 / 下架的值不对" };
    patch.published = b.published;
  }
  if (b.linkTarget !== undefined) {
    if (!isAppBannerLinkTarget(b.linkTarget)) return { error: "跳转只能从清单里选（不能填网址）" };
    patch.linkTarget = b.linkTarget;
  }
  if (patch.published === undefined && patch.linkTarget === undefined) return { error: "没有要改的内容" };
  return patch;
}

/** 排序：{ ids: [本公司没删的全部图片编号，按新顺序] }；格式不对、有重复的在这里就挡 */
export function parseBannerOrder(body: unknown): Parsed<{ ids: string[] }> {
  const raw = (body as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > REORDER_MAX_IDS) return { error: "顺序不对，请刷新后重排" };
  const ids: string[] = [];
  for (const v of raw) {
    const id = parseId(v);
    if (!id) return { error: "顺序不对，请刷新后重排" };
    ids.push(id);
  }
  if (new Set(ids).size !== ids.length) return { error: "顺序里有重复的图，请刷新后重排" };
  return { ids };
}

export function parseBannerIdOnly(body: unknown): Parsed<{ id: string }> {
  const id = parseId((body as { id?: unknown } | null)?.id);
  return id ? { id } : { error: "缺少图片编号" };
}

/* ────────────────────────── 审计 ────────────────────────── */

type Actor = { companyId: string; userId: string; role: string };
type Snapshot = { imagePath: string; sortOrder: number; published: boolean; linkTarget: string; deletedAt: Date | null };

function snapshotJson(s: Snapshot): string {
  return JSON.stringify({
    imagePath: s.imagePath,
    sortOrder: s.sortOrder,
    published: s.published,
    linkTarget: s.linkTarget,
    deletedAt: s.deletedAt ? s.deletedAt.toISOString() : null,
  });
}

async function writeAudit(
  tx: Tx, actor: Actor,
  input: { action: string; resourceId: string; before: string | null; after: string | null; remark: string },
): Promise<void> {
  await tx.auditLog.create({
    data: {
      companyId: actor.companyId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: input.action,
      resourceType: APP_BANNER_AUDIT_RESOURCE,
      resourceId: input.resourceId,
      beforeJson: input.before,
      afterJson: input.after,
      remark: input.remark,
    },
  });
}

const SNAPSHOT_SELECT = { id: true, imagePath: true, sortOrder: true, published: true, linkTarget: true, deletedAt: true } as const;

/* ────────────────────────── 管理员 ────────────────────────── */

/** 本公司没删的全部图，按顺序（排序号一样的按建的先后） */
export async function listAdminBanners(companyId: string): Promise<AdminAppBanner[]> {
  const rows = await prisma.appBanner.findMany({
    where: { companyId, deletedAt: null },
    select: ADMIN_SELECT,
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(toAdmin);
}

/**
 * 传一张新图：排在最后、默认下架、不跳转。
 * 先在锁外数一次（满了就不落盘，磁盘上不多文件）；落盘后进事务、锁里再数一次才说了算。
 * 锁里发现满了、或者写库出错：刚落盘的文件删掉，原来的错照旧往外抛。
 */
export async function createBanner(actor: Actor, image: BannerImageInput): Promise<AdminAppBanner> {
  const existing = await prisma.appBanner.count({ where: { companyId: actor.companyId, deletedAt: null } });
  if (existing >= APP_BANNER_MAX) throw new BusinessError(APP_BANNER_LIMIT_MESSAGE);

  const imagePath = saveImageToDisk("app_banner", image.mime, image.base64);
  try {
    return await prisma.$transaction(async (tx: Tx) => {
      await lockAppBanners(tx, actor.companyId);
      const alive = await tx.appBanner.findMany({
        where: { companyId: actor.companyId, deletedAt: null },
        select: { sortOrder: true },
      });
      if (alive.length >= APP_BANNER_MAX) throw new BusinessError(APP_BANNER_LIMIT_MESSAGE);
      const sortOrder = alive.reduce((max, r) => Math.max(max, r.sortOrder), 0) + 1;
      const row = await tx.appBanner.create({
        data: {
          companyId: actor.companyId,
          imagePath,
          sortOrder,
          published: false,
          linkTarget: APP_BANNER_DEFAULT_LINK,
          createdBy: actor.userId,
        },
        select: { ...ADMIN_SELECT, deletedAt: true },
      });
      await writeAudit(tx, actor, { action: "CREATE", resourceId: row.id, before: null, after: snapshotJson(row), remark: "上传 App 首页轮播图" });
      return toAdmin(row);
    });
  } catch (error) {
    try { deleteImageFile(imagePath); } catch { /* 删不掉也只能留着，原来的错照旧往外抛 */ }
    throw error;
  }
}

/** 改一张（上架下架 / 跳转），只改带上来的那一项；值没变就什么都不写（不写审计） */
export async function updateBanner(actor: Actor, patch: BannerPatch): Promise<AdminAppBanner> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockAppBanners(tx, actor.companyId);
    const before = await tx.appBanner.findFirst({
      where: { id: patch.id, companyId: actor.companyId, deletedAt: null },
      select: { ...ADMIN_SELECT, deletedAt: true },
    });
    if (!before) throw new BusinessError(APP_BANNER_NOT_FOUND_MESSAGE, 404, "NOT_FOUND");
    const data: { published?: boolean; linkTarget?: string } = {};
    if (patch.published !== undefined && patch.published !== before.published) data.published = patch.published;
    if (patch.linkTarget !== undefined && patch.linkTarget !== before.linkTarget) data.linkTarget = patch.linkTarget;
    if (Object.keys(data).length === 0) return toAdmin(before);
    const after = await tx.appBanner.update({ where: { id: before.id }, data, select: { ...ADMIN_SELECT, deletedAt: true } });
    const what = [
      data.published !== undefined ? (data.published ? "上架" : "下架") : null,
      data.linkTarget !== undefined ? `跳转改成 ${data.linkTarget}` : null,
    ].filter(Boolean).join("，");
    await writeAudit(tx, actor, { action: "UPDATE", resourceId: before.id, before: snapshotJson(before), after: snapshotJson(after), remark: `改 App 首页轮播图：${what}` });
    return toAdmin(after);
  });
}

/**
 * 排序：带上来的必须正好是本公司没删的全部图（少一张、多一张、有别家公司的都拒绝，表不变），按带上来的先后从 1 排起。
 * 顺序没变就什么都不写（不写审计）。
 */
export async function reorderBanners(actor: Actor, ids: string[]): Promise<AdminAppBanner[]> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockAppBanners(tx, actor.companyId);
    const alive = await tx.appBanner.findMany({
      where: { companyId: actor.companyId, deletedAt: null },
      select: { id: true, sortOrder: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
    const aliveIds = new Set(alive.map((r) => r.id));
    if (ids.length !== alive.length || ids.some((id) => !aliveIds.has(id))) {
      throw new BusinessError("顺序要带上全部图片、每张一次（可能有人刚传了或删了图），请刷新后重排");
    }
    if (alive.every((r, i) => r.id === ids[i])) return true;
    const current = new Map(alive.map((r) => [r.id, r.sortOrder]));
    const changed = ids.filter((id, i) => current.get(id) !== i + 1);
    for (const id of changed) {
      await tx.appBanner.update({ where: { id }, data: { sortOrder: ids.indexOf(id) + 1 } });
    }
    await writeAudit(tx, actor, {
      action: "REORDER",
      resourceId: ids.join(","),
      before: JSON.stringify({ ids: alive.map((r) => r.id) }),
      after: JSON.stringify({ ids }),
      remark: "调整 App 首页轮播图顺序",
    });
    return true;
  });
  return listAdminBanners(actor.companyId);
}

/**
 * 删一张：只记删除时间，不删行、不删图片文件。别家公司的、不存在的回「找不到」；已经删过的再删照样回成功（不再写审计）。
 */
export async function deleteBanner(actor: Actor, id: string): Promise<{ id: string; alreadyDeleted: boolean }> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockAppBanners(tx, actor.companyId);
    const before = await tx.appBanner.findFirst({ where: { id, companyId: actor.companyId }, select: SNAPSHOT_SELECT });
    if (!before) throw new BusinessError(APP_BANNER_NOT_FOUND_MESSAGE, 404, "NOT_FOUND");
    if (before.deletedAt) return { id, alreadyDeleted: true };
    const after = await tx.appBanner.update({ where: { id }, data: { deletedAt: new Date() }, select: SNAPSHOT_SELECT });
    await writeAudit(tx, actor, { action: "DELETE", resourceId: id, before: snapshotJson(before), after: snapshotJson(after), remark: "删除 App 首页轮播图（标记删除，图片文件保留）" });
    return { id, alreadyDeleted: false };
  });
}

/* ────────────────────────── 客户 ────────────────────────── */

/** 本公司上架、没删的图，按顺序；每张只有图片地址和跳转键 */
export async function listClientBanners(companyId: string): Promise<ClientAppBanner[]> {
  const rows = await prisma.appBanner.findMany({
    where: { companyId, deletedAt: null, published: true },
    select: { imagePath: true, linkTarget: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const out: ClientAppBanner[] = [];
  for (const r of rows) {
    const imageUrl = safeImageUrl(r.imagePath);
    if (imageUrl) out.push({ imageUrl, linkTarget: safeLink(r.linkTarget) });
  }
  return out;
}
