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

/**
 * 这次选照片最多能选几张（尾端派送「上传签收」/「补传签收图」）：
 *  · 补传：5 张减去现在有效的张数；
 *  · 签收：一般是 5 张；撤销签收后再签收，原来留着的图都还在 —— 第一张会换掉原来的第一张（不多占），
 *    所以是 5 − 现有 +（有第一张就 +1）（Codex 审查第 1 轮：原来签收一律给 5 张，选多了第二张起必定补传失败）。
 */
export function signRoomOf(row: { signPhotoCount?: number | null; hasSignImage?: boolean | null }, mode: "sign" | "add"): number {
  const have = signPhotoCountOf(row);
  const replaced = mode === "sign" && row.hasSignImage ? 1 : 0;
  // 封顶 5：「有第一张却数成 0 张」这种不该有的数也不会放出 6 张（dsh 审查第 1 轮）
  return Math.min(MAX_SIGN_PHOTOS, Math.max(0, MAX_SIGN_PHOTOS - have + replaced));
}
