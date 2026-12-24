/** 签收图单张取的几个接口（2026-12-24 签收图多张）：服务器统一给它们加「不许缓存」（server.ts）。改路径两边一起改 */
export const SIGN_PHOTO_PATHS: ReadonlySet<string> = new Set([
  "/client/shipments/sign-photo",
  "/agent/shipments/sign-photo",
  "/admin/lastmile/sign-photo",
]);
