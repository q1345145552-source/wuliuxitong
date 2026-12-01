/** Browser-only preparation: never trust extensions or the picker MIME declaration. */
export type ChatImage = { fileName: string; mime: string; base64: string };
export class ChatImageError extends Error {
  constructor(public readonly key: "chatImageInvalid" | "chatImageLarge") { super(key); }
}
export const CHAT_IMAGE_TARGET = 600 * 1024;
const MAX_BASE64 = 8 * 1024 * 1024; // Existing chat API limit, measured in base64 characters.

export function imageMime(bytes: Uint8Array): string | null {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return "image/png";
  if (["GIF87a", "GIF89a"].includes(ascii(0, 6))) return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}
function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new ChatImageError("chatImageInvalid"));
    reader.readAsDataURL(blob);
  });
}
/** A picker return can race WebView resume. Retry with a fresh, independent source. */
async function decodeChatImage(blob: Blob): Promise<HTMLImageElement> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) {
      // Do not turn a transient resume/decode failure into a bad-file verdict.
      await new Promise<void>(resolve => {
        const finish = () => {
          clearTimeout(timeout);
          document.removeEventListener("visibilitychange", visible);
          resolve();
        };
        const visible = () => { if (document.visibilityState === "visible") finish(); };
        const timeout = setTimeout(finish, 5000);
        document.addEventListener("visibilitychange", visible);
        visible();
      });
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const image = new Image();
    const url = attempt ? await dataUrl(blob) : URL.createObjectURL(blob);
    try {
      if (attempt) {
        // onload also works when WebView's decode() promise was interrupted.
        await new Promise<void>((resolve, reject) => {
          image.onload = () => resolve();
          image.onerror = () => reject(new Error("Image load failed"));
          image.src = url;
        });
      } else {
        image.src = url;
        await image.decode();
      }
      if (!image.naturalWidth || !image.naturalHeight) throw new Error("Empty image");
      return image;
    } catch {
      image.src = "";
      if (attempt) throw new ChatImageError("chatImageInvalid");
    } finally {
      image.onload = image.onerror = null;
      if (!attempt) URL.revokeObjectURL(url);
    }
  }
  throw new ChatImageError("chatImageInvalid");
}
export async function prepareChatImage(file: File, camera = false): Promise<ChatImage> {
  // Snapshot the provider-backed File once; fallback decoding must not reopen its URI.
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = imageMime(bytes.subarray(0, 16));
  if (!mime || (camera && mime === "image/gif")) throw new ChatImageError("chatImageInvalid");
  const image = await decodeChatImage(new Blob([bytes], { type: mime }));
  try {
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error();
    context.fillStyle = "#ffffff"; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    let blob: Blob | null = null;
    for (const quality of [.86, .75, .62, .48, .34, .2]) {
      blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= CHAT_IMAGE_TARGET) break;
    }
    if (!blob || blob.size > CHAT_IMAGE_TARGET) throw new ChatImageError("chatImageLarge");
    const base64 = (await dataUrl(blob)).split(",")[1];
    if (base64.length > MAX_BASE64) throw new ChatImageError("chatImageLarge");
    // GIFs are accepted from the gallery and sent as a compressed still frame.
    return { fileName: "cargo.jpg", mime: "image/jpeg", base64 };
  } catch (error) {
    if (error instanceof ChatImageError) throw error;
    throw new ChatImageError("chatImageInvalid");
  } finally { image.src = ""; }
}
