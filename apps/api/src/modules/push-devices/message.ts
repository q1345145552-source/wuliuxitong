/**
 * Double H App 手机推送：一条推送长什么样（2026-12-12，手机推送第 52 轮）。只算不发，不碰库、不碰网络。
 *
 * 管四件事：
 *   1. 点开后去的页面地址只许是我们自己 /m 下面的路径（safePushPath），别的一律不带 —— 不能把外部网址发到客户手机上。
 *   2. 按手机登记的语言选文字（pickPushText）：en 用英文，其余用泰语；那种语言没给文字就用另一种。
 *   3. 标题、正文太长时截短（按「看得见的一个字」截，不劈表情、不把泰文的声调符号和它底下的字拆开）。
 *   4. 拼出发给两家的正文（buildFcmBody / buildApnsPayload），并保证不超过两家的大小上限。
 *
 * 依据的官方文档（2026-12-12 查）：
 *   谷歌 firebase.google.com/docs/reference/fcm/rest/v1/projects.messages —— message.token / notification.title、body /
 *        data（键和值都必须是字符串；from、message_type、google. 和 gcm. 开头的键不许用）/ android.priority（normal、high）、android.ttl（"86400s" 这种）。
 *        「Maximum payload for both message types is 4096 bytes」。
 *   苹果 developer.apple.com/documentation/usernotifications/generating-a-remote-notification —— aps.alert.title、body /
 *        aps.badge（数字，0 = 去掉角标）/ aps.sound；自己的键放在 aps 旁边，不许放进 aps 里；正文最大 4 KB（4096 字节）。
 *
 * 安卓不带未读数字：谷歌的 notification_count 不给时，桌面图标按「通知栏里还有几条」自己数（文档：「If zero or unspecified,
 * systems that support badging use the default, which is to increment a number … each time a new notification arrives」），
 * 这正是我们要的；硬塞一个累计数反而会被系统再加一遍。苹果没有这种自动数，必须每条带 aps.badge。
 */
import type { PushCategory, PushLocale } from "./service";

/** 一种语言的标题和正文 */
export type PushText = { title: string; body: string };
/** 一条推送的内容（已经选好语言、页面地址已经验过） */
export type PushContent = PushText & { category: PushCategory; path: string | null };

/** 两家的上限都是 4096 字节；留一点余量 */
export const PUSH_PAYLOAD_MAX_BYTES = 4096;
const PAYLOAD_TARGET_BYTES = 4000;
/** 标题、正文各自先截到这么长（UTF-8 字节；泰文一个字 3 字节）：通知栏本来也只显示前面几行 */
export const PUSH_TITLE_MAX_BYTES = 240;
export const PUSH_BODY_MAX_BYTES = 1500;
/** 推送在两家服务器上最多存多久（手机关机 / 没网时）：一天，跟浏览器系统通知一样 —— 隔了一天的提醒没意义了 */
export const PUSH_TTL_SECONDS = 24 * 60 * 60;
/** 苹果角标最大带到这个数 */
const BADGE_MAX = 9999;

const utf8Bytes = (s: string): number => Buffer.byteLength(s, "utf8");

/**
 * 点开后去的页面地址的合格规则（safePushPath、PUSH_PATH_MAX）挪到了 packages/shared-types/push-path.ts（第 56 轮）：
 * App 页面点开推送时用的是同一份，两边不会一个松一个紧。这里原样转出，后台的调用方和对外行为不变。
 */
export { PUSH_PATH_MAX, safePushPath } from "../../../../../packages/shared-types/push-path";

/** 整理文字：不是文字的当空；孤零零的半个表情（落单的代理项）、控制字符换成空格；头尾空白去掉 */
function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\uD800-\uDFFF]/gu, " ")
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, " ")
    .trim();
}

/**
 * 截到最多 maxBytes 个 UTF-8 字节，截过的末尾加「…」。按「看得见的一个字」截（Intl.Segmenter）：
 * 一个表情（哪怕是好几个码位拼的全家福）、泰文的一个字连同它上下的元音和声调，都不会被从中间劈开 —— 劈开了手机上显示的是乱码或者错字。
 */
export function clipPushText(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const room = maxBytes - utf8Bytes("…");
  if (room <= 0) return "";
  let out = "";
  let used = 0;
  for (const { segment } of new Intl.Segmenter("th", { granularity: "grapheme" }).segment(text)) {
    const size = utf8Bytes(segment);
    if (used + size > room) break;
    out += segment;
    used += size;
  }
  return `${out.trimEnd()}…`;
}

/**
 * 按手机登记的语言选文字：en 用英文，其余（th、没登记、认不出）用泰语。
 * 选中的那种语言标题和正文都是空的 → 用另一种语言；两种都空 → null（没东西可发）。标题、正文各自先截到上限。
 */
export function pickPushText(locale: PushLocale | string, th: unknown, en: unknown): PushText | null {
  const read = (t: unknown): PushText => {
    const o = t !== null && typeof t === "object" ? (t as Record<string, unknown>) : {};
    return { title: clipPushText(cleanText(o.title), PUSH_TITLE_MAX_BYTES), body: clipPushText(cleanText(o.body), PUSH_BODY_MAX_BYTES) };
  };
  const order = locale === "en" ? [read(en), read(th)] : [read(th), read(en)];
  return order.find((t) => t.title !== "" || t.body !== "") ?? null;
}

/**
 * 拼好以后量一遍字节数；超了就把正文再截短一点，直到放得下。
 * （标题、正文已经各自截过，正常到不了这里；推送地址特别长、或者正文里全是要转义的引号时才会。）
 */
function fit(content: PushContent, build: (c: PushContent) => string): string {
  let current = content;
  let json = build(current);
  for (let round = 0; round < 8 && utf8Bytes(json) > PAYLOAD_TARGET_BYTES; round++) {
    const over = utf8Bytes(json) - PAYLOAD_TARGET_BYTES;
    const bodyBytes = utf8Bytes(current.body);
    if (bodyBytes > 0) current = { ...current, body: clipPushText(current.body, Math.max(0, bodyBytes - over - 16)) };
    else if (current.path !== null) current = { ...current, path: null };
    else current = { ...current, title: clipPushText(current.title, Math.max(0, utf8Bytes(current.title) - over - 16)) };
    json = build(current);
  }
  return json;
}

/** 通知类别和页面地址：两家都用同样的两个键（category、path），App 点开通知时读它们。页面地址不合格就没有 path 这个键 */
function extras(content: PushContent): Record<string, string> {
  return content.path === null ? { category: content.category } : { category: content.category, path: content.path };
}

/**
 * 发给谷歌的请求正文（POST https://fcm.googleapis.com/v1/projects/<项目>/messages:send）。
 * notification 让系统自己在通知栏显示；data 是给 App 点开时用的，键和值都只能是字符串。
 * priority high：这是要马上给客户看的提醒；ttl：手机没网时谷歌替我们存一天。
 */
export function buildFcmBody(token: string, content: PushContent): string {
  return fit(content, (c) => JSON.stringify({
    message: {
      token,
      notification: { ...(c.title ? { title: c.title } : {}), ...(c.body ? { body: c.body } : {}) },
      data: extras(c),
      android: { priority: "high", ttl: `${PUSH_TTL_SECONDS}s` },
    },
  }));
}

/**
 * 发给苹果的正文（POST /3/device/<设备令牌>）。badge = 桌面图标上的未读数字（苹果要我们每条都告诉它）；
 * category、path 放在 aps 旁边（苹果规定自己的键不许放进 aps 里）。
 */
export function buildApnsPayload(content: PushContent, badge: number): string {
  const n = Number.isFinite(badge) ? Math.min(Math.max(Math.trunc(badge), 0), BADGE_MAX) : 0;
  return fit(content, (c) => JSON.stringify({
    aps: {
      alert: { ...(c.title ? { title: c.title } : {}), ...(c.body ? { body: c.body } : {}) },
      badge: n,
      sound: "default",
    },
    ...extras(c),
  }));
}

/* ---------- 两家通道共用的几样小东西 ---------- */

/**
 * 发一台手机的结果。
 *   ok      发出去了（对方回了成功）
 *   invalid 对方**明确**说这个地址作废了（谷歌 UNREGISTERED、苹果 410）→ 调用方删掉这台手机的登记
 *   reason  没发出去的原因，给日志看的短句。⚠️ 里面不许有推送地址、钥匙、令牌、正文
 *   staleSince 苹果 410 时带的「从哪一刻起确认作废」
 */
export type PushGatewayResult =
  | { ok: true }
  | { ok: false; invalid: boolean; reason: string; staleSince?: Date | null };

/** 对两家的每个请求最多等多久（毫秒）。测试里可以调短 */
export const pushTiming = { requestMs: 10_000 };

/** 只给测试用的开关都先过这一道：正式运行（NODE_ENV 不是 test）时调了直接报错，什么都换不掉 */
export function assertPushTestOnly(what: string): void {
  if (process.env.NODE_ENV !== "test") throw new Error(`${what} 只许在测试里用`);
}

/** 测试里把真实服务的地址换成本机的假服务：只许换成本机地址（127.0.0.1 / localhost） */
export function assertLoopbackUrl(raw: string): URL {
  const u = new URL(raw);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) throw new Error("测试用的地址只许是本机");
  return u;
}

/**
 * 对方回话里的原因代码进日志前先过一道：只认「纯字母和下划线、最多 40 个字」的（UNREGISTERED、BadDeviceToken、invalid_grant 都是这样），
 * 别的一律当没有 —— 防止对方回一段怪东西（甚至把推送地址原样回显）被我们写进日志。推送地址里几乎都有数字，过不了这一道。
 */
export function safeReasonCode(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z_]{1,40}$/.test(value) ? value : "";
}

/** 出错对象只取它的类别代码（ETIMEDOUT、ECONNREFUSED、ERR_HTTP2_STREAM_ERROR …），不取 message —— message 里可能带着地址；没有代码的一律记成 Error */
export function errorCode(e: unknown): string {
  const pick = (v: unknown): string => (typeof v === "string" && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(v) ? v : "");
  const o = e as { code?: unknown; cause?: { code?: unknown } } | null;
  return pick(o?.cause?.code) || pick(o?.code) || "Error";
}
