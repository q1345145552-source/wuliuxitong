/**
 * 签收图多张（2026-12-24）。
 * 老板贴员工看的物流轨迹截图：「签收图也可以多张」→ 问了 Codex 后：「为什么看一张？签收单本来就是给客户看的啊」→「改」。
 *
 * 一票货在一张派送单上（admin_lastmile_orders 一行）最多 MAX_SIGN_PHOTOS 张有效签收图：
 *  · 第一张 = 老那一列 sign_product_image_base64（签收时传的那张；员工重新签收、拆派仓自动签收也只换这一张，原来就这样）；
 *  · 补传的 = admin_lastmile_sign_photos（生图 bytea）。两边不存同一张。
 *  · 作废不真删，记下谁、什么时候；作废以后谁都看不到（只留底）。至少留一张有效的（签收凭证），要换就先补传对的、再作废错的。
 *    作废第一张：最早那张补传的挪上去当第一张，原来那张原图挪进新表留底（was_main）。
 *  · 补传只给已签收的行；签收了却没有图的老行（线上有），补的第一张就放回老那一列当第一张。
 *
 * 轨迹接口只给「图的编号」，图走单张取的接口（客户开着轨迹弹窗每 10 秒刷新一次，不能每次都把图带上）：
 *  · 第一张 "m.<派送单行 id>.<行更新时间毫秒>"：重新签收、拆派仓换图、作废挪位都会改这一行，编号跟着变，弹窗才知道要重取；
 *  · 补传的 "p.<图 id>"：一张图一个号，不会变。
 *
 * 锁序：跟签收 / 撤销签收 / 删派送单一样先锁派送单那一行（FOR UPDATE），锁后重读再判断（CLAUDE.md 第 28 条）。
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { sniffImageBase64, type SniffedImage } from "../core/image-sniff";
import { UPLOAD_IMAGE_MAX_BASE64, uploadTooLargeMessage } from "../core/upload-limit";
import { MAX_SIGN_PHOTOS } from "../../../../../packages/shared-types/sign-photos";

// 每票最多几张（Codex 建议先 5 张，老板「改」的方案里写的就是 5 张）：前后端共用一个数
export { MAX_SIGN_PHOTOS };

type Db = typeof prisma | Prisma.TransactionClient;

export type SignPhotoRef =
  | { kind: "main"; lastmileId: string; version: number }
  | { kind: "photo"; photoId: string };

export function mainRef(lastmileId: string, updatedAt: Date): string {
  return `m.${lastmileId}.${updatedAt.getTime()}`;
}

export function photoRef(photoId: string): string {
  return `p.${photoId}`;
}

/** 认不出就 null（接口回 400）。只认字母数字和 _ . : -，长度有限 */
export function parseSignPhotoRef(raw: unknown): SignPhotoRef | null {
  if (typeof raw !== "string" || raw.length > 200 || !/^[A-Za-z0-9_.:-]+$/.test(raw)) return null;
  const main = /^m\.(.+)\.(\d{1,15})$/.exec(raw);
  if (main) return { kind: "main", lastmileId: main[1], version: Number(main[2]) };
  const photo = /^p\.(.+)$/.exec(raw);
  if (photo) return { kind: "photo", photoId: photo[1] };
  return null;
}

/** 「这一行有第一张」的条件：历史数据里 null 和 "" 两种空值都有（跟派送单列表 hasSignImage 一样） */
export const HAS_MAIN_PHOTO = {
  AND: [{ signImageBase64: { not: null } }, { signImageBase64: { not: "" } }],
} satisfies Prisma.AdminLastmileOrderWhereInput;

/** 补传的图跟签收时那张一样查：要真是一张图、不超过上传上限（2026-10-23 安全审查 S3 那套） */
export function checkSignImageBase64(raw: unknown): { ok: true; base64: string; mime: SniffedImage } | { ok: false; message: string } {
  const bad = "签收照片不对，请重新拍一张，或选一张 jpg / png / webp 图片";
  if (typeof raw !== "string" || raw === "") return { ok: false, message: bad };
  if (raw.length > UPLOAD_IMAGE_MAX_BASE64) return { ok: false, message: uploadTooLargeMessage(raw.length) };
  const mime = sniffImageBase64(raw);
  if (!mime) return { ok: false, message: bad };
  return { ok: true, base64: raw, mime };
}

/**
 * 一批派送单行现在有效的签收图编号（只取 id，不碰图片内容）：第一张在前，补传的按上传先后。没有图的行给空数组。
 */
export async function signPhotoRefsFor(
  db: Db,
  companyId: string,
  rows: ReadonlyArray<{ id: string; updatedAt: Date }>,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(rows.map((r) => [r.id, []]));
  if (rows.length === 0) return out;
  const ids = rows.map((r) => r.id);
  const withMain = await db.adminLastmileOrder.findMany({
    where: { id: { in: ids }, companyId, ...HAS_MAIN_PHOTO },
    select: { id: true },
  });
  const extras = await db.adminLastmileSignPhoto.findMany({
    where: { lastmileOrderId: { in: ids }, companyId, voidedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, lastmileOrderId: true },
  });
  const mainIds = new Set(withMain.map((r) => r.id));
  for (const r of rows) if (mainIds.has(r.id)) out.get(r.id)?.push(mainRef(r.id, r.updatedAt));
  for (const e of extras) out.get(e.lastmileOrderId)?.push(photoRef(e.id));
  return out;
}

/** 一批派送单行现在有效的张数（派送单列表用；第一张算一张） */
export async function signPhotoCountsFor(db: Db, companyId: string, ids: readonly string[], withMainIds: ReadonlySet<string>): Promise<Map<string, number>> {
  const out = new Map<string, number>(ids.map((id) => [id, withMainIds.has(id) ? 1 : 0]));
  if (ids.length === 0) return out;
  const groups = await db.adminLastmileSignPhoto.groupBy({
    by: ["lastmileOrderId"],
    where: { lastmileOrderId: { in: [...ids] }, companyId, voidedAt: null },
    _count: { _all: true },
  });
  for (const g of groups) out.set(g.lastmileOrderId, (out.get(g.lastmileOrderId) ?? 0) + g._count._all);
  return out;
}

/**
 * 读一张签收图（单张取的接口用）。只认 shipmentIds 这几票货的派送单行（调用方按角色先算好能看哪几票），作废的不给。
 * lastmileId 给了就只认这一行的图（尾端派送「看凭证」按行取）。
 * 第一张不核编号里的版本：给的就是现在那张（版本只是弹窗缓存用的键）。
 */
export async function readSignPhoto(
  db: Db,
  companyId: string,
  ref: SignPhotoRef,
  shipmentIds: readonly string[],
  lastmileId?: string,
): Promise<{ mime: string; base64: string } | null> {
  if (shipmentIds.length === 0) return null;
  if (ref.kind === "main") {
    if (lastmileId !== undefined && ref.lastmileId !== lastmileId) return null;
    const row = await db.adminLastmileOrder.findFirst({
      where: { id: ref.lastmileId, companyId, shipmentId: { in: [...shipmentIds] } },
      select: { signImageBase64: true },
    });
    const base64 = row?.signImageBase64 || "";
    if (!base64) return null;
    return { mime: sniffImageBase64(base64) ?? "image/jpeg", base64 };
  }
  const photo = await db.adminLastmileSignPhoto.findFirst({
    where: {
      id: ref.photoId,
      companyId,
      voidedAt: null,
      ...(lastmileId !== undefined ? { lastmileOrderId: lastmileId } : {}),
      lastmileOrder: { companyId, shipmentId: { in: [...shipmentIds] } },
    },
    select: { mime: true, content: true },
  });
  if (!photo) return null;
  return { mime: photo.mime, base64: Buffer.from(photo.content).toString("base64") };
}

/** 补传 / 作废时不合规矩（接口按 status 回，文字直接给页面看） */
export class SignPhotoRuleError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message);
    this.name = "SignPhotoRuleError";
  }
}

const newPhotoId = (): string => `lsp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

/** 锁后重读状态、数现在有效的张数（第一张算一张）。调用前事务里必须已经 FOR UPDATE 锁住派送单那一行 */
async function countAfterLock(tx: Prisma.TransactionClient, companyId: string, lastmileId: string) {
  const row = await tx.adminLastmileOrder.findFirst({
    where: { id: lastmileId, companyId },
    select: { id: true, status: true, updatedAt: true },
  });
  if (!row) return null;
  const hasMain = (await tx.adminLastmileOrder.count({ where: { id: lastmileId, ...HAS_MAIN_PHOTO } })) > 0;
  const extras = await tx.adminLastmileSignPhoto.findMany({
    where: { lastmileOrderId: lastmileId, voidedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  return { row, hasMain, extras, count: (hasMain ? 1 : 0) + extras.length };
}

/** 补传一张（员工 / 管理员）。派送单不存在回 null */
export async function addSignPhoto(
  companyId: string,
  lastmileId: string,
  image: { base64: string; mime: SniffedImage },
  by: { userId: string; userName: string },
): Promise<{ count: number } | null> {
  return prisma.$transaction(async (tx) => {
    // 先锁派送单那一行（锁序跟签收 / 撤销签收 / 删派送单一样），锁后重读再判断（CLAUDE.md 第 28 条）
    await tx.$queryRaw`SELECT id FROM admin_lastmile_orders WHERE id = ${lastmileId} AND company_id = ${companyId} FOR UPDATE`;
    const cur = await countAfterLock(tx, companyId, lastmileId);
    if (!cur) return null;
    if (cur.row.status !== "SIGNED") throw new SignPhotoRuleError("这票还没签收：请先点「上传签收」");
    if (cur.count >= MAX_SIGN_PHOTOS) {
      throw new SignPhotoRuleError(`每票最多 ${MAX_SIGN_PHOTOS} 张签收图，这票已经有 ${cur.count} 张了`);
    }
    if (!cur.hasMain) {
      // 签收了却没有图的老行：补的第一张就是第一张，放回老那一列（老页面、拆派仓核对都认那一列）
      await tx.adminLastmileOrder.update({ where: { id: lastmileId }, data: { signImageBase64: image.base64 } });
    } else {
      await tx.adminLastmileSignPhoto.create({
        data: {
          id: newPhotoId(),
          companyId,
          lastmileOrderId: lastmileId,
          mime: image.mime,
          content: Buffer.from(image.base64, "base64"),
          uploadedBy: by.userId,
          uploadedByName: by.userName,
        },
      });
    }
    return { count: cur.count + 1 };
  });
}

/** 作废一张（只给管理员，接口那边挡角色）。派送单不存在回 null */
export async function voidSignPhoto(
  companyId: string,
  lastmileId: string,
  ref: SignPhotoRef,
  by: { userId: string; userName: string },
): Promise<{ count: number } | null> {
  return prisma.$transaction(async (tx) => {
    // 先锁派送单那一行（锁序跟签收 / 撤销签收 / 删派送单一样），锁后重读再判断（CLAUDE.md 第 28 条）
    await tx.$queryRaw`SELECT id FROM admin_lastmile_orders WHERE id = ${lastmileId} AND company_id = ${companyId} FOR UPDATE`;
    const cur = await countAfterLock(tx, companyId, lastmileId);
    if (!cur) return null;
    const now = new Date();
    if (ref.kind === "main") {
      if (ref.lastmileId !== lastmileId || !cur.hasMain) throw new SignPhotoRuleError("这张签收图不在这票上，或已经作废了", 404);
      // 管理员看的那张已经被换掉了（有人重新签收 / 拆派仓换了图 / 别人刚作废挪了位）—— 不许作废一张他没看过的图
      if (ref.version !== cur.row.updatedAt.getTime()) {
        throw new SignPhotoRuleError("这张签收图刚被换过，请关掉「看凭证」重新打开再作废", 409);
      }
      if (cur.count <= 1) throw new SignPhotoRuleError("至少要留一张签收图：请先补传对的那张，再作废这张");
      const main = await tx.adminLastmileOrder.findUniqueOrThrow({ where: { id: lastmileId }, select: { signImageBase64: true } });
      const oldMain = main.signImageBase64 ?? "";
      const next = await tx.adminLastmileSignPhoto.findUniqueOrThrow({ where: { id: cur.extras[0].id }, select: { id: true, content: true } });
      // 原来那张挪进新表留底（作废），最早那张补传的挪上去当第一张，再删掉它在新表里那一行（两边不存同一张）
      await tx.adminLastmileSignPhoto.create({
        data: {
          id: newPhotoId(),
          companyId,
          lastmileOrderId: lastmileId,
          mime: sniffImageBase64(oldMain) ?? "image/jpeg",
          content: Buffer.from(oldMain, "base64"),
          wasMain: true,
          uploadedBy: null,
          uploadedByName: "",
          voidedAt: now,
          voidedBy: by.userId,
          voidedByName: by.userName,
        },
      });
      await tx.adminLastmileOrder.update({ where: { id: lastmileId }, data: { signImageBase64: Buffer.from(next.content).toString("base64") } });
      await tx.adminLastmileSignPhoto.delete({ where: { id: next.id } });
    } else {
      if (!cur.extras.some((e) => e.id === ref.photoId)) throw new SignPhotoRuleError("这张签收图不在这票上，或已经作废了", 404);
      if (cur.count <= 1) throw new SignPhotoRuleError("至少要留一张签收图：请先补传对的那张，再作废这张");
      await tx.adminLastmileSignPhoto.update({
        where: { id: ref.photoId },
        data: { voidedAt: now, voidedBy: by.userId, voidedByName: by.userName },
      });
    }
    return { count: cur.count - 1 };
  });
}
