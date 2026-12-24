/** 签收图的几个读接口（2026-12-24 签收图多张）：服务器统一给它们加「不许缓存」（server.ts）。改路径两边一起改 */
export const SIGN_PHOTO_PATHS: ReadonlySet<string> = new Set([
  "/client/shipments/sign-photo",
  "/agent/shipments/sign-photo",
  "/admin/lastmile/sign-photo",
  "/admin/lastmile/sign-photos", // 只回编号，顺手一起（dsh 审查第 1 轮）
  "/admin/lastmile/sign-image", // 老接口（给上线那一刻还开着的老页面）：一样是签收单原图，原来漏了（dsh 审查第 1 轮）
]);
