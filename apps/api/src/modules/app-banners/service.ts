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
 *
 * 投放位置（2026-12-22 第 104 轮，packages/shared-types/web-banner-links.ts）：每张图多一个 placement ——
 *   app = App 首页轮播图（原来的全部图），web_client = 网站客户后台首页横幅（只给湘泰直属客户看）。
 *   · 两处各管各的：张数上限（各 5 张）、顺序（排序只排同一处的图）互不影响。
 *   · 跳转键 App 图只认 App 清单、网站图只认网站清单；改投放位置时原来的跳转不属于新位置一律拒绝（要同时重选）。
 *   · /client/app-banners 只出 App 图（App 行为不变）；/client/web-banners 只出网站图，代理名下的客户一律空列表。
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { sniffImageBase64 } from "../core/image-sniff";
import { deleteImageFile, saveImageToDisk } from "../orders/image-storage";
import {
  APP_BANNER_DEFAULT_LINK, isAppBannerLinkTarget, type AppBannerLinkTarget,
} from "../../../../../packages/shared-types/app-banner-links";
import {
  BANNER_PLACEMENT_LABELS, DEFAULT_BANNER_PLACEMENT, WEB_BANNER_DEFAULT_LINK,
  defaultLinkForPlacement, isAnyBannerLinkTarget, isBannerPlacement, isLinkTargetForPlacement, isWebBannerLinkTarget,
  type BannerLinkTarget, type BannerPlacement, type WebBannerLinkTarget,
} from "../../../../../packages/shared-types/web-banner-links";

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
/** 跳转和投放位置对不上（第 104 轮） */
export const BANNER_LINK_PLACEMENT_MISMATCH_MESSAGE =
  "跳转和投放位置对不上：App 首页的图只能选 App 里的页面，网站客户后台的图只能选网站客户后台的页面。换投放位置时请同时重选跳转（选「不跳转」也行）";
export const BANNER_PLACEMENT_INVALID_MESSAGE = "投放位置只能是 App 首页或网站客户后台";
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
  linkTarget: BannerLinkTarget;
  /** 投放位置（第 104 轮） */
  placement: BannerPlacement;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** 客户取图的一张：只有图片地址和跳转键，别的一律不给 */
export interface ClientAppBanner {
  imageUrl: string;
  linkTarget: AppBannerLinkTarget;
}

/** 网站客户后台取横幅的一张（第 104 轮）：同样只有图片地址和跳转键 */
export interface WebClientBanner {
  imageUrl: string;
  linkTarget: WebBannerLinkTarget;
}

const ADMIN_SELECT = {
  id: true, imagePath: true, sortOrder: true, published: true, linkTarget: true, placement: true, createdBy: true, createdAt: true, updatedAt: true,
} as const;

type AdminRow = {
  id: string; imagePath: string; sortOrder: number; published: boolean; linkTarget: string; placement: string;
  createdBy: string; createdAt: Date; updatedAt: Date;
};

function safeImageUrl(p: string): string | null {
  return BANNER_IMAGE_RE.test(p) ? p : null;
}

function safeLink(v: string): AppBannerLinkTarget {
  return isAppBannerLinkTarget(v) ? v : APP_BANNER_DEFAULT_LINK;
}

function safeWebLink(v: string): WebBannerLinkTarget {
  return isWebBannerLinkTarget(v) ? v : WEB_BANNER_DEFAULT_LINK;
}

function safePlacement(v: string): BannerPlacement {
  return isBannerPlacement(v) ? v : DEFAULT_BANNER_PLACEMENT;
}

/** 这张图在审计备注里叫什么 */
function placementName(p: string): string {
  return p === "web_client" ? "网站客户后台横幅" : "App 首页轮播图";
}

function toAdmin(row: AdminRow): AdminAppBanner {
  return {
    id: row.id,
    imageUrl: safeImageUrl(row.imagePath),
    sortOrder: row.sortOrder,
    published: row.published,
    linkTarget: safePlacement(row.placement) === "web_client" ? safeWebLink(row.linkTarget) : safeLink(row.linkTarget),
    placement: safePlacement(row.placement),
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

/**
 * 投放位置（上传、排序用）：没带 = app（老的管理页、老的调用照旧是 App 图）；带了必须是 app / web_client（第 104 轮）
 */
export function parseBannerPlacement(body: unknown): Parsed<{ placement: BannerPlacement }> {
  const raw = (body as { placement?: unknown } | null)?.placement;
  if (raw === undefined) return { placement: DEFAULT_BANNER_PLACEMENT };
  return isBannerPlacement(raw) ? { placement: raw } : { error: BANNER_PLACEMENT_INVALID_MESSAGE };
}

function parseId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return id && id.length <= ID_MAX ? id : null;
}

export interface BannerPatch { id: string; published?: boolean; linkTarget?: BannerLinkTarget; placement?: BannerPlacement }

/**
 * 改一张：只认 published（真假值）、linkTarget（两份清单里的键）、placement（投放位置），只改带上来的那几项；
 * 别的字段（公司、图片地址、排序…）一概不看。键和投放位置对不对得上要看库里这张图现在在哪，在 updateBanner 锁里核。
 */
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
    if (!isAnyBannerLinkTarget(b.linkTarget)) return { error: "跳转只能从清单里选（不能填网址）" };
    patch.linkTarget = b.linkTarget;
  }
  if (b.placement !== undefined) {
    if (!isBannerPlacement(b.placement)) return { error: BANNER_PLACEMENT_INVALID_MESSAGE };
    patch.placement = b.placement;
  }
  if (patch.published === undefined && patch.linkTarget === undefined && patch.placement === undefined) return { error: "没有要改的内容" };
  return patch;
}

/**
 * 排序：{ ids: [本公司这个投放位置没删的全部图片编号，按新顺序], placement? }；格式不对、有重复的在这里就挡。
 * placement 没带 = app（老调用照旧）。
 */
export function parseBannerOrder(body: unknown): Parsed<{ ids: string[]; placement: BannerPlacement }> {
  const raw = (body as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > REORDER_MAX_IDS) return { error: "顺序不对，请刷新后重排" };
  const ids: string[] = [];
  for (const v of raw) {
    const id = parseId(v);
    if (!id) return { error: "顺序不对，请刷新后重排" };
    ids.push(id);
  }
  if (new Set(ids).size !== ids.length) return { error: "顺序里有重复的图，请刷新后重排" };
  const placement = parseBannerPlacement(body);
  if ("error" in placement) return placement;
  return { ids, placement: placement.placement };
}

export function parseBannerIdOnly(body: unknown): Parsed<{ id: string }> {
  const id = parseId((body as { id?: unknown } | null)?.id);
  return id ? { id } : { error: "缺少图片编号" };
}

/* ────────────────────────── 审计 ────────────────────────── */

type Actor = { companyId: string; userId: string; role: string };
type Snapshot = { imagePath: string; sortOrder: number; published: boolean; linkTarget: string; placement: string; deletedAt: Date | null };

function snapshotJson(s: Snapshot): string {
  return JSON.stringify({
    imagePath: s.imagePath,
    sortOrder: s.sortOrder,
    published: s.published,
    linkTarget: s.linkTarget,
    placement: s.placement,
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

const SNAPSHOT_SELECT = { id: true, imagePath: true, sortOrder: true, published: true, linkTarget: true, placement: true, deletedAt: true } as const;

/* ────────────────────────── 管理员 ────────────────────────── */

/** 本公司没删的全部图（两个投放位置都在里面，每张带 placement），按投放位置、再按顺序（排序号一样的按建的先后） */
export async function listAdminBanners(companyId: string): Promise<AdminAppBanner[]> {
  const rows = await prisma.appBanner.findMany({
    where: { companyId, deletedAt: null },
    select: ADMIN_SELECT,
    orderBy: [{ placement: "asc" }, { sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(toAdmin);
}

/**
 * 传一张新图：排在这个投放位置的最后、默认下架、不跳转（张数按投放位置各算各的）。
 * 先在锁外数一次（满了就不落盘，磁盘上不多文件）；落盘后进事务、锁里再数一次才说了算。
 * 锁里发现满了、或者写库出错：刚落盘的文件删掉，原来的错照旧往外抛。
 */
export async function createBanner(actor: Actor, image: BannerImageInput, placement: BannerPlacement = DEFAULT_BANNER_PLACEMENT): Promise<AdminAppBanner> {
  const existing = await prisma.appBanner.count({ where: { companyId: actor.companyId, deletedAt: null, placement } });
  if (existing >= APP_BANNER_MAX) throw new BusinessError(APP_BANNER_LIMIT_MESSAGE);

  const imagePath = saveImageToDisk("app_banner", image.mime, image.base64);
  try {
    return await prisma.$transaction(async (tx: Tx) => {
      await lockAppBanners(tx, actor.companyId);
      const alive = await tx.appBanner.findMany({
        where: { companyId: actor.companyId, deletedAt: null, placement },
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
          linkTarget: defaultLinkForPlacement(placement),
          placement,
          createdBy: actor.userId,
        },
        select: { ...ADMIN_SELECT, deletedAt: true },
      });
      await writeAudit(tx, actor, { action: "CREATE", resourceId: row.id, before: null, after: snapshotJson(row), remark: `上传${placementName(placement)}` });
      return toAdmin(row);
    });
  } catch (error) {
    try { deleteImageFile(imagePath); } catch { /* 删不掉也只能留着，原来的错照旧往外抛 */ }
    throw error;
  }
}

/**
 * 改一张（上架下架 / 跳转 / 投放位置），只改带上来的那几项；值没变就什么都不写（不写审计）。
 * 改完以后的跳转必须属于改完以后的投放位置（换位置时原来的跳转不属于新位置 → 拒绝，表不变）。
 * 换投放位置：新位置也要没满 5 张；排到新位置的最后。
 */
export async function updateBanner(actor: Actor, patch: BannerPatch): Promise<AdminAppBanner> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockAppBanners(tx, actor.companyId);
    const before = await tx.appBanner.findFirst({
      where: { id: patch.id, companyId: actor.companyId, deletedAt: null },
      select: { ...ADMIN_SELECT, deletedAt: true },
    });
    if (!before) throw new BusinessError(APP_BANNER_NOT_FOUND_MESSAGE, 404, "NOT_FOUND");
    const nextPlacement = patch.placement ?? safePlacement(before.placement);
    const nextLink = patch.linkTarget ?? before.linkTarget;
    if (!isLinkTargetForPlacement(nextPlacement, nextLink)) throw new BusinessError(BANNER_LINK_PLACEMENT_MISMATCH_MESSAGE);
    const data: { published?: boolean; linkTarget?: string; placement?: string; sortOrder?: number } = {};
    if (patch.published !== undefined && patch.published !== before.published) data.published = patch.published;
    if (patch.linkTarget !== undefined && patch.linkTarget !== before.linkTarget) data.linkTarget = patch.linkTarget;
    if (patch.placement !== undefined && patch.placement !== before.placement) {
      const target = await tx.appBanner.findMany({
        where: { companyId: actor.companyId, deletedAt: null, placement: patch.placement },
        select: { sortOrder: true },
      });
      if (target.length >= APP_BANNER_MAX) {
        throw new BusinessError(`「${BANNER_PLACEMENT_LABELS[patch.placement]}」已经有 ${APP_BANNER_MAX} 张了（${APP_BANNER_LIMIT_MESSAGE}）`);
      }
      data.placement = patch.placement;
      data.sortOrder = target.reduce((max, r) => Math.max(max, r.sortOrder), 0) + 1;
    }
    if (Object.keys(data).length === 0) return toAdmin(before);
    const after = await tx.appBanner.update({ where: { id: before.id }, data, select: { ...ADMIN_SELECT, deletedAt: true } });
    const what = [
      data.published !== undefined ? (data.published ? "上架" : "下架") : null,
      data.linkTarget !== undefined ? `跳转改成 ${data.linkTarget}` : null,
      data.placement !== undefined ? `投放位置从 ${before.placement} 改成 ${data.placement}` : null,
    ].filter(Boolean).join("，");
    await writeAudit(tx, actor, { action: "UPDATE", resourceId: before.id, before: snapshotJson(before), after: snapshotJson(after), remark: `改${placementName(before.placement)}：${what}` });
    return toAdmin(after);
  });
}

/**
 * 排序：带上来的必须正好是本公司这个投放位置没删的全部图（少一张、多一张、有别家公司的、有另一个投放位置的都拒绝，表不变），
 * 按带上来的先后从 1 排起。另一个投放位置的顺序不动。顺序没变就什么都不写（不写审计）。返回本公司全部图（两个位置都在）。
 */
export async function reorderBanners(actor: Actor, ids: string[], placement: BannerPlacement = DEFAULT_BANNER_PLACEMENT): Promise<AdminAppBanner[]> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockAppBanners(tx, actor.companyId);
    const alive = await tx.appBanner.findMany({
      where: { companyId: actor.companyId, deletedAt: null, placement },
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
      after: JSON.stringify({ ids, placement }),
      remark: `调整${placementName(placement)}顺序`,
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
    await writeAudit(tx, actor, { action: "DELETE", resourceId: id, before: snapshotJson(before), after: snapshotJson(after), remark: `删除${placementName(before.placement)}（标记删除，图片文件保留）` });
    return { id, alreadyDeleted: false };
  });
}

/* ────────────────────────── 客户 ────────────────────────── */

/** App 取图：本公司上架、没删、投放在 App 的图，按顺序；每张只有图片地址和跳转键（网站横幅不会出现在这里） */
export async function listClientBanners(companyId: string): Promise<ClientAppBanner[]> {
  const rows = await prisma.appBanner.findMany({
    where: { companyId, deletedAt: null, published: true, placement: "app" },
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

/**
 * 网站客户后台取横幅（第 104 轮）：本公司上架、没删、投放在网站客户后台的图，按顺序；每张只有图片地址和跳转键。
 * 代理名下的客户不调这里（入口直接回空列表，见 routes.ts）。
 */
export async function listWebClientBanners(companyId: string): Promise<WebClientBanner[]> {
  const rows = await prisma.appBanner.findMany({
    where: { companyId, deletedAt: null, published: true, placement: "web_client" },
    select: { imagePath: true, linkTarget: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const out: WebClientBanner[] = [];
  for (const r of rows) {
    const imageUrl = safeImageUrl(r.imagePath);
    if (imageUrl) out.push({ imageUrl, linkTarget: safeWebLink(r.linkTarget) });
  }
  return out;
}
