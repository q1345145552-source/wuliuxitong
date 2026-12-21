/**
 * 录入「数不太正常」：后端 409（data.sanityConfirm）→ 弹提醒框 → 点「我核对过」就带上 sanityAck 原样重发（2026-12-22 老板）。
 *
 * 接在全站的请求口子上（services/core-api.ts 的 fetchWithSession、手机 app 的 requestMobileApi），
 * 所以建单 / 改单 / 收货 / 到货通知 / 客户预报 / 装柜这些保存，页面一行不用改就都会弹框。
 *
 * 重发用新的计时（60 秒），不沿用调用方那个 —— 调用方的 30 / 75 秒计时从第一次请求就开始走了，
 * 录入员在框里多看一会儿，旧计时一到就会把重发掐断，页面还会说成「服务器没回应，可能已经建好了」。
 * 点「回去改」：不重发，回一个 409「没有保存：数不太正常，请核对后再保存」给调用方（页面照它平时的样子显示报错）。
 */
import { isSanityConfirmPayload, SANITY_DIALOG_TEXT } from "../../../../../packages/shared-types/waybill-sanity";
import { askSanityConfirm, pageSanityLanguage } from "./confirm-dialog";

const RESEND_TIMEOUT_MS = 60_000;

/** 是不是「数不太正常、要确认」的那种 409；是就把 data 拿出来 */
async function sanityPayloadOf(response: Response) {
  if (response.status !== 409) return null;
  const type = response.headers.get("Content-Type") ?? "";
  if (!/json/i.test(type)) return null;
  const envelope = await response.clone().json().catch(() => null);
  const data = envelope?.data;
  return isSanityConfirmPayload(data) ? data : null;
}

/** 请求体（JSON 文字）里加上 sanityAck；不是 JSON 对象的（比如表单上传）返回 null，不处理 */
export function bodyWithSanityAck(body: unknown, ack: string): string | null {
  if (typeof body !== "string") return null;
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return JSON.stringify({ ...parsed, sanityAck: ack });
  } catch {
    return null;
  }
}

/**
 * 第一次请求回来了：是「要确认」的 409 就弹框，确认了用 resend 带着新请求体重发，返回重发的结果；
 * 不是就原样返回。resend 拿到的 signal 是新的（60 秒）。
 */
export async function handleSanityConfirm(
  response: Response,
  init: RequestInit | undefined,
  resend: (init: RequestInit) => Promise<Response>,
): Promise<Response> {
  if (typeof window === "undefined") return response;
  const payload = await sanityPayloadOf(response);
  if (!payload) return response;
  const body = bodyWithSanityAck(init?.body, payload.sanityKey);
  if (body === null) return response;
  const language = pageSanityLanguage();
  const ok = await askSanityConfirm(payload, language);
  if (!ok) {
    const message = SANITY_DIALOG_TEXT[language].cancelled;
    return new Response(JSON.stringify({ code: "VALIDATION_ERROR", message, errors: [{ reason: message }] }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RESEND_TIMEOUT_MS);
  try {
    return await resend({ ...init, body, signal: controller.signal });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new Error(language === "th"
        ? "ยืนยันแล้วแต่ระบบไม่ตอบกลับ อาจบันทึกแล้ว กรุณารีเฟรชหน้าเพื่อตรวจสอบก่อน อย่ากดซ้ำ"
        : language === "en"
          ? "Confirmed, but the save got no reply — it may already be saved. Refresh the page to check before trying again."
          : "确认后保存没有回音：可能已经存好了，请先刷新页面看一下，别直接再点一次");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
