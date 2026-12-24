/**
 * 签收图多张（2026-12-24）。
 * 老板贴员工看的物流轨迹截图：「签收图也可以多张」→ 问了 Codex 后：「为什么看一张？签收单本来就是给客户看的啊」→「改」。
 *
 * 一票货在一张派送单上（admin_lastmile_orders 一行）最多 MAX_SIGN_PHOTOS 张有效签收图：
 *  · 第一张 = 老那一列 sign_product_image_base64（签收时传的那张；员工重新签收、拆派仓自动签收也只换这一张，原来就这样）；
 *  · 补传的 = admin_lastmile_sign_photos（生图 bytea）。
 *  · 同一张图（字节一模一样）只存一份：补传一张已经有的 → 当成传过了（不报错、不多占名额，网断了重传也没事）；
 *    签收 / 重新签收换上来的第一张跟某张补传的一样 → 那张补传的删掉（图还在第一张里）。
 *  · 作废不真删，记下谁、什么时候；作废以后谁都看不到（只留底）。至少留一张有效的（签收凭证），要换就先补传对的、再作废错的。
 *    只作废已签收的行（撤销签收以后图要留着等重新签收）。
 *    作废第一张：最早那张补传的挪上去当第一张，原来那张原图挪进新表留底（was_main）。
 *  · 补传只给已签收的行；签收了却没有图的老行（线上有），补的第一张就放回老那一列当第一张。
 *  · 补传 / 作废都不改派送单那一行的更新时间：轨迹、代理页按更新时间挑「最新那张派送单」，
 *    给老一趟补图、作废不能让老一趟变成「最新」（Codex 审查第 1 轮）。
 *
 * 轨迹接口只给「图的编号」，图走单张取的接口（客户开着轨迹弹窗每 10 秒刷新一次，不能每次都把图带上）：
 *  · 第一张 "m.<派送单行 id>.<图内容的 md5 前 16 位>"：图换了编号就变（弹窗才知道要重取），派送单别的字段改了编号不变；
 *    取图、作废都核这个版本，对不上就是「这张已经被换掉了」；
 *  · 补传的 "p.<图 id>"：一张图一个号，不会变。
 *
 * 锁序：跟签收 / 撤销签收 / 删派送单一样先锁派送单那一行（FOR UPDATE），锁后重读再判断（CLAUDE.md 第 28 条）。
 */
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { sniffImageBase64, type SniffedImage } from "../core/image-sniff";
import { UPLOAD_IMAGE_MAX_BASE64, uploadTooLargeMessage } from "../core/upload-limit";
import { MAX_SIGN_PHOTOS } from "../../../../../packages/shared-types/sign-photos";

// 每票最多几张（Codex 建议先 5 张，老板「改」的方案里写的就是 5 张）：前后端共用一个数
export { MAX_SIGN_PHOTOS };

type Db = typeof prisma | Prisma.TransactionClient;

export type SignPhotoRef =
  | { kind: "main"; lastmileId: string; version: string }
  | { kind: "photo"; photoId: string };

/** 第一张的版本：图内容（老那一列存的 base64 文字）的 md5 前 16 位 —— 跟数据库 left(md5(列), 16) 算出来一样 */
export function mainVersionOf(base64: string): string {
  return createHash("md5").update(base64, "utf8").digest("hex").slice(0, 16);
}

export function mainRef(lastmileId: string, version: string): string {
  return `m.${lastmileId}.${version}`;
}

export function photoRef(photoId: string): string {
  return `p.${photoId}`;
}

/** 认不出就 null（接口回 400）。只认字母数字和 _ . : -，长度有限 */
export function parseSignPhotoRef(raw: unknown): SignPhotoRef | null {
  if (typeof raw !== "string" || raw.length > 200 || !/^[A-Za-z0-9_.:-]+$/.test(raw)) return null;
  const main = /^m\.(.+)\.([0-9a-f]{16})$/.exec(raw);
  if (main) return { kind: "main", lastmileId: main[1], version: main[2] };
  const photo = /^p\.(.+)$/.exec(raw);
  if (photo) return { kind: "photo", photoId: photo[1] };
  return null;
}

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
 * 一批派送单行现在有效的签收图编号（不把图读回来，第一张的版本在数据库里算）：第一张在前，补传的按上传先后。没有图的行给空数组。
 * 历史数据里第一张的空值有 null 和 "" 两种（跟派送单列表 hasSignImage 一样都算没有）。
 */
export async function signPhotoRefsFor(
  db: Db,
  companyId: string,
  rows: ReadonlyArray<{ id: string }>,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(rows.map((r) => [r.id, []]));
  if (rows.length === 0) return out;
  const ids = rows.map((r) => r.id);
  // 列名核过数据库（admin_lastmile_orders：id / company_id / sign_product_image_base64，CLAUDE.md 第 26 条）
  const mains = await db.$queryRaw<Array<{ id: string; v: string }>>`
    SELECT id, left(md5(sign_product_image_base64), 16) AS v
    FROM admin_lastmile_orders
    WHERE id IN (${Prisma.join(ids)}) AND company_id = ${companyId}
      AND sign_product_image_base64 IS NOT NULL AND sign_product_image_base64 <> ''`;
  const extras = await db.adminLastmileSignPhoto.findMany({
    where: { lastmileOrderId: { in: ids }, companyId, voidedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, lastmileOrderId: true },
  });
  const mainVersion = new Map(mains.map((m) => [m.id, m.v]));
  for (const r of rows) {
    const v = mainVersion.get(r.id);
    if (v) out.get(r.id)?.push(mainRef(r.id, v));
  }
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
 * 第一张要核编号里的版本：图已经换了（重新签收、拆派仓换图、作废挪位）就当不在，免得编号和图对不上。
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
    if (!base64 || mainVersionOf(base64) !== ref.version) return null;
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

/** 锁后重读：状态、更新时间、第一张、补传的（没作废的，按先后）。调用前事务里必须已经 FOR UPDATE 锁住派送单那一行 */
async function readAfterLock(tx: Prisma.TransactionClient, companyId: string, lastmileId: string) {
  const row = await tx.adminLastmileOrder.findFirst({
    where: { id: lastmileId, companyId },
    select: { id: true, status: true, updatedAt: true, signImageBase64: true },
  });
  if (!row) return null;
  const main = row.signImageBase64 || null;
  const extras = await tx.adminLastmileSignPhoto.findMany({
    where: { lastmileOrderId: lastmileId, voidedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  return { row, main, extras, count: (main ? 1 : 0) + extras.length };
}

/**
 * 签收 / 重新签收换上来的第一张跟哪张补传的一模一样，就把那张补传的删掉（图还在第一张里，不算丢）。
 * 给签收接口（admin-ops/routes.ts 的 /admin/lastmile/status）在同一个事务里、锁住派送单之后调。返回删了几张。
 */
export async function dropExtrasSameAsMain(tx: Prisma.TransactionClient, lastmileId: string, mainBase64: string): Promise<number> {
  const extras = await tx.adminLastmileSignPhoto.findMany({
    where: { lastmileOrderId: lastmileId, voidedAt: null },
    select: { id: true, content: true },
  });
  if (extras.length === 0) return 0;
  const bytes = Buffer.from(mainBase64, "base64");
  const same = extras.filter((e) => Buffer.from(e.content).equals(bytes)).map((e) => e.id);
  if (same.length > 0) await tx.adminLastmileSignPhoto.deleteMany({ where: { id: { in: same } } });
  return same.length;
}

/** 补传一张（员工 / 管理员）。派送单不存在回 null；跟已有的一模一样回 duplicate（不多存） */
export async function addSignPhoto(
  companyId: string,
  lastmileId: string,
  image: { base64: string; mime: SniffedImage },
  by: { userId: string; userName: string },
): Promise<{ count: number; duplicate: boolean } | null> {
  return prisma.$transaction(async (tx) => {
    // 先锁派送单那一行（锁序跟签收 / 撤销签收 / 删派送单一样），锁后重读再判断（CLAUDE.md 第 28 条）
    await tx.$queryRaw`SELECT id FROM admin_lastmile_orders WHERE id = ${lastmileId} AND company_id = ${companyId} FOR UPDATE`;
    const cur = await readAfterLock(tx, companyId, lastmileId);
    if (!cur) return null;
    if (cur.row.status !== "SIGNED") throw new SignPhotoRuleError("这票还没签收：请先点「上传签收」");
    // 同一张图已经有了（选重了、网断了重传）：当成传过了，先于「满 5 张」判断，满了以后重传也不报错
    const bytes = Buffer.from(image.base64, "base64");
    if (cur.main && Buffer.from(cur.main, "base64").equals(bytes)) return { count: cur.count, duplicate: true };
    if (cur.extras.length > 0) {
      const contents = await tx.adminLastmileSignPhoto.findMany({
        where: { id: { in: cur.extras.map((e) => e.id) } },
        select: { content: true },
      });
      if (contents.some((c) => Buffer.from(c.content).equals(bytes))) return { count: cur.count, duplicate: true };
    }
    if (cur.count >= MAX_SIGN_PHOTOS) {
      throw new SignPhotoRuleError(`每票最多 ${MAX_SIGN_PHOTOS} 张签收图，这票已经有 ${cur.count} 张了`);
    }
    if (!cur.main) {
      // 签收了却没有图的老行：补的第一张就是第一张，放回老那一列（老页面、拆派仓核对都认那一列）。更新时间照旧（见文件头）
      await tx.adminLastmileOrder.update({ where: { id: lastmileId }, data: { signImageBase64: image.base64, updatedAt: cur.row.updatedAt } });
    } else {
      await tx.adminLastmileSignPhoto.create({
        data: {
          id: newPhotoId(),
          companyId,
          lastmileOrderId: lastmileId,
          mime: image.mime,
          content: bytes,
          uploadedBy: by.userId,
          uploadedByName: by.userName,
          // 拿到锁以后才定先后（并发补传时谁先谁后跟拿锁的顺序一致，「最早补传的」挪位才确定）
          createdAt: new Date(),
        },
      });
    }
    return { count: cur.count + 1, duplicate: false };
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
    const cur = await readAfterLock(tx, companyId, lastmileId);
    if (!cur) return null;
    // 只作废已签收的（跟补传一样）：撤销签收以后图要留着等重新签收；开着的旧「看凭证」弹窗不能把它们作废掉（dsh 审查第 1 轮）
    if (cur.row.status !== "SIGNED") throw new SignPhotoRuleError("这票已经撤销签收了，图要留着等重新签收，现在不能作废");
    const now = new Date();
    if (ref.kind === "main") {
      if (ref.lastmileId !== lastmileId || !cur.main) throw new SignPhotoRuleError("这张签收图不在这票上，或已经作废了", 404);
      // 管理员看的那张已经被换掉了（有人重新签收 / 拆派仓换了图 / 别人刚作废挪了位）—— 不许作废一张他没看过的图
      if (mainVersionOf(cur.main) !== ref.version) {
        throw new SignPhotoRuleError("这张签收图刚被换过，请关掉「看凭证」重新打开再作废", 409);
      }
      if (cur.count <= 1) throw new SignPhotoRuleError("至少要留一张签收图：请先补传对的那张，再作废这张");
      const next = await tx.adminLastmileSignPhoto.findUniqueOrThrow({ where: { id: cur.extras[0].id }, select: { id: true, content: true } });
      // 原来那张挪进新表留底（作废），最早那张补传的挪上去当第一张，再删掉它在新表里那一行（同一张图只存一份）
      await tx.adminLastmileSignPhoto.create({
        data: {
          id: newPhotoId(),
          companyId,
          lastmileOrderId: lastmileId,
          mime: sniffImageBase64(cur.main) ?? "image/jpeg",
          content: Buffer.from(cur.main, "base64"),
          wasMain: true,
          uploadedBy: null,
          uploadedByName: "",
          createdAt: now,
          voidedAt: now,
          voidedBy: by.userId,
          voidedByName: by.userName,
        },
      });
      // 更新时间照旧：别让这一趟因为挪了张图就变成轨迹里的「最新派送」（见文件头）
      await tx.adminLastmileOrder.update({
        where: { id: lastmileId },
        data: { signImageBase64: Buffer.from(next.content).toString("base64"), updatedAt: cur.row.updatedAt },
      });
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
