/**
 * 尾货商品图上传前在浏览器里压（尾货清仓第 71 轮）：只用浏览器自带的画布，不装包。
 *   1. 选择框报的类型不是 JPG / PNG / WebP 的（GIF、PDF…）当场拦下，连读都不读；
 *   2. 再按文件开头认一遍（改了扩展名的也拦）；
 *   3. 长边超过 1600 像素的等比缩到 1600，一律转成 JPEG（透明的地方铺白底）；
 *   4. 压完还超过 2MB 的不上传，提示太大。
 * 跟 modules/shared/image-compress.ts 不一样：那个压不动就退回原图上传，这里规定必须缩到 1600 以内，所以压不了就拦。
 */
import { IMAGE_MAX_BYTES, isAcceptedImageType, scaledSize, sniffImageMime } from "./rules";

export type PreparedImage = { mime: "image/jpeg"; base64: string; bytes: number; previewUrl: string; width: number; height: number };
export class ClearanceImageError extends Error {
  constructor(public readonly key: "imgType" | "imgTooLarge" | "imgBroken") { super(key); }
}

const JPEG_QUALITY = 0.85;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => (typeof fr.result === "string" ? resolve(fr.result.split(",")[1] ?? "") : reject(new ClearanceImageError("imgBroken")));
    fr.onerror = () => reject(new ClearanceImageError("imgBroken"));
    fr.readAsDataURL(blob);
  });
}

async function decode(blob: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; release: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      // 按 EXIF 摆正：手机竖拍的照片不摆正会横过来
      const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
      return { source: bmp, width: bmp.width, height: bmp.height, release: () => bmp.close() };
    } catch { /* 老浏览器不认这个选项，走 <img> */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new ClearanceImageError("imgBroken"));
      el.src = url;
    });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

/** 页面里的第一道：只看选择框报的类型（GIF、PDF 这些直接拦，不读文件、不发请求） */
export function precheckClearanceImage(file: File): ClearanceImageError | null {
  return isAcceptedImageType(file.type) ? null : new ClearanceImageError("imgType");
}

export async function prepareClearanceImage(file: File): Promise<PreparedImage> {
  const pre = precheckClearanceImage(file);
  if (pre) throw pre;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (sniffImageMime(bytes.subarray(0, 16)) === "other") throw new ClearanceImageError("imgType");
  let decoded: Awaited<ReturnType<typeof decode>> | null = null;
  try {
    decoded = await decode(new Blob([bytes], { type: file.type }));
    if (!decoded.width || !decoded.height) throw new ClearanceImageError("imgBroken");
    const size = scaledSize(decoded.width, decoded.height);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ClearanceImageError("imgBroken");
    // ⚠️ 必须写死颜色：fillStyle 是画布的 JS 接口，写 var(--white) 认不出会变黑底（CLAUDE.md #23）
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(decoded.source, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    if (!blob) throw new ClearanceImageError("imgBroken");
    if (blob.size > IMAGE_MAX_BYTES) throw new ClearanceImageError("imgTooLarge");
    const base64 = await blobToBase64(blob);
    return { mime: "image/jpeg", base64, bytes: blob.size, previewUrl: URL.createObjectURL(blob), width: size.width, height: size.height };
  } catch (e) {
    if (e instanceof ClearanceImageError) throw e;
    throw new ClearanceImageError("imgBroken");
  } finally {
    decoded?.release();
  }
}
