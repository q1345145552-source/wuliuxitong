import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CustomsForm } from "../../../../../packages/shared-types/customs-sheet";
import { BusinessError } from "../core/business-error";
import { sniffImageBase64 } from "../core/image-sniff";
import { missing, type Scope, type Tx } from "./source";

function unavailable(): never {
  throw new BusinessError("产品图片缺失或格式不支持，请重新选图，或取消配图后保存草稿", 422, "VALIDATION_ERROR");
}

function asPhoto(content: Buffer) {
  const base64 = content.toString("base64");
  const mime = sniffImageBase64(base64) || (content.toString("ascii", 0, 2) === "BM" && content.length > 54 ? "image/bmp" : null);
  if (!mime) unavailable();
  return { mime, base64 };
}

// 只接受图片 ID，原图必须属于本公司、本柜（或本预装清单）内关联的订单；不接受客户端指定文件名或 URL。
async function productPhoto(tx: Tx, { companyId, sheetKind, sheetId }: Scope, id: string) {
  const inSheet = sheetKind === "preload"
    ? { preloadItems: { some: { preloadId: sheetId, companyId } } }
    : { containerItems: { some: { containerId: sheetId } } };
  const photo = await tx.orderProductImage.findFirst({
    where: {
      id, companyId,
      order: { companyId, client: { companyId }, shipments: { some: { companyId, ...inSheet } } },
    },
    select: { filePath: true, contentBase64: true },
  });
  if (!photo) missing();
  if (!photo.filePath) return Buffer.from(photo.contentBase64.replace(/^data:image\/[^;,]+;base64,/, ""), "base64");
  if (!/^\/images\/[\w.-]+\.(?:jpg|jpeg|png|gif|webp|bmp)$/i.test(photo.filePath)) unavailable();
  return readFile(join(process.env.IMAGES_DIR || "./data/images", photo.filePath.slice(8))).catch(unavailable);
}

export async function loadPhoto(tx: Tx, scope: Scope, imageId: string, archived: boolean) {
  if (!archived) return asPhoto(await productPhoto(tx, scope, imageId));
  const result = await tx.customsSheetPhoto.findUnique({
    where: { companyId_sheetKind_sheetId_imageId: { ...scope, imageId } }, select: { content: true },
  });
  return result ? asPhoto(result.content) : unavailable();
}

/** 在版本事务内逐张归档，避免在同一进程堆里堆积整个柜的原图。 */
export async function archiveSelection(tx: Tx, scope: Scope, form: CustomsForm) {
  const ids = new Set(form.bills.flatMap(b => b.lines.map(l => l.photo)).filter(Boolean));
  if (!ids.size) return;
  const saved = await tx.customsSheetPhoto.findMany({
    where: { ...scope, imageId: { in: Array.from(ids) } }, select: { imageId: true },
  });
  for (const photo of saved) ids.delete(photo.imageId);
  for (const imageId of ids) {
    const content = await productPhoto(tx, scope, imageId);
    asPhoto(content);
    await tx.customsSheetPhoto.create({ data: { ...scope, imageId, content }, select: { imageId: true } });
  }
}

/**
 * 确认装柜时把预装清单上已经留档的配图原样抄给柜子（2026-12-20）：
 * 不再回去读原图 —— 留档的就是员工当时选、当时核过的那张，原图之后被删了也照样能重导。
 */
const COPY_BATCH = 5;
export async function copyArchivedPhotos(tx: Tx, from: Scope, to: Scope, imageIds: Iterable<string>) {
  const ids = Array.from(new Set(imageIds)).filter(Boolean);
  if (!ids.length) return;
  const have = await tx.customsSheetPhoto.findMany({ where: { ...to, imageId: { in: ids } }, select: { imageId: true } });
  const skip = new Set(have.map(h => h.imageId));
  const need = ids.filter(id => !skip.has(id));
  if (!need.length) return;
  // 每批 5 张：一批读出、一批写入。确认装柜的事务里跑，逐张查写会拖长事务；一次全拷又会让一句插几十张原图
  // （每张最多约 7MB）撞上确认装柜每一句 10 秒的上限，进程里也一下子堆满原图（dsh 第 2、3 轮）
  for (let i = 0; i < need.length; i += COPY_BATCH) {
    const rows = await tx.customsSheetPhoto.findMany({
      where: { ...from, imageId: { in: need.slice(i, i + COPY_BATCH) } }, select: { imageId: true, content: true },
    });
    if (rows.length) await tx.customsSheetPhoto.createMany({ data: rows.map(r => ({ ...to, imageId: r.imageId, content: r.content })) });
  }
}
