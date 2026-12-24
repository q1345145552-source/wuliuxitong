/**
 * 签收图多张（2026-12-24 老板「签收图也可以多张」→「改」）：前后端共用的数。
 * 后端规则见 apps/api/src/modules/admin-ops/sign-photos.ts。
 */

/** 每票（每张派送单行）最多几张有效签收图（第一张 + 补传的，作废的不算） */
export const MAX_SIGN_PHOTOS = 5;

/** 派送单列表里一行现在有几张：新后端给 signPhotoCount；老后端只给「有没有图」，有就算一张 */
export function signPhotoCountOf(row: { signPhotoCount?: number | null; hasSignImage?: boolean | null }): number {
  return typeof row.signPhotoCount === "number" ? row.signPhotoCount : row.hasSignImage ? 1 : 0;
}
