/**
 * Double H App 手机推送：谷歌通道（安卓），Firebase Cloud Messaging 的 HTTP v1 接口（2026-12-12，手机推送第 52 轮）。
 * 不装第三方包：签名用 Node 自带的 crypto，请求用自带的 fetch。
 *
 * 两步（依据的官方文档，2026-12-12 查）：
 *   ① 换访问令牌 developers.google.com/identity/protocols/oauth2/service-account（HTTP/REST 那一节）
 *      用服务账号的私钥签一个短期令牌（JWT）：头 {"alg":"RS256","typ":"JWT","kid":钥匙编号}，
 *      内容 {"iss":服务账号邮箱,"scope":"https://www.googleapis.com/auth/firebase.messaging","aud":"https://oauth2.googleapis.com/token","iat":现在,"exp":现在+1小时（最多一小时）}，
 *      POST https://oauth2.googleapis.com/token，表单 grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=<JWT>，
 *      回 {"access_token":…,"expires_in":3600,"token_type":"Bearer"}。访问令牌在过期前一直复用，快过期（剩不到 5 分钟）才再换。
 *   ② 发一条 firebase.google.com/docs/reference/fcm/rest/v1/projects.messages/send
 *      POST https://fcm.googleapis.com/v1/projects/<项目编号>/messages:send，头 Authorization: Bearer <访问令牌>，正文见 message.ts 的 buildFcmBody。
 *      成功回 200；失败回 {"error":{"code":404,"status":"NOT_FOUND","details":[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"UNREGISTERED"}]}}。
 *
 * 「地址作废」只认一种回话：details 里 FcmError 的 errorCode 是 UNREGISTERED（文档 ErrorCode：「App instance was unregistered from FCM …
 * remove this registration token from the app server」）。
 *   · 光是 404 不算：项目编号填错也是 404，那是我们自己配置错了，不能把客户的手机全删光。
 *   · INVALID_ARGUMENT（400）不算：文档说它也可能是正文有问题（「can also be returned in cases of issues in the message payload」）。
 *   · SENDER_ID_MISMATCH（403）不算：多半是服务账号配成了别的项目。
 *   其他一律「不删、不重发、只记原因」：QUOTA_EXCEEDED 429（限速）、UNAVAILABLE 503、INTERNAL 500、超时、连不上。
 *
 * ⚠️ 日志和返回的原因里不许有：推送地址、访问令牌、私钥、正文。原因只用状态码 + 对方给的错误代码（过滤成字母数字下划线）。
 * ⚠️ 谷歌的两个地址写死在这里；只有测试能换成本机的假服务（setFcmEndpointsForTest，正式运行时调了直接报错）。
 */
import { sign } from "node:crypto";
import { fetchWithDeadline, readBodyWithDeadline } from "../core/fetch-deadline";
import type { FcmConfig } from "./config";
import { assertLoopbackUrl, assertPushTestOnly, errorCode, pushTiming, safeReasonCode, type PushGatewayResult } from "./message";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
export const FCM_ORIGIN = "https://fcm.googleapis.com";
/** 短期令牌的有效期：谷歌最多给一小时 */
const ASSERTION_TTL_SECONDS = 3600;
/** 访问令牌剩不到这么久就换新的 */
const REFRESH_AHEAD_MS = 5 * 60_000;
/** 换令牌失败以后这么久之内不再去换（谷歌那边出问题时别一条推送打一次） */
const TOKEN_RETRY_AFTER_MS = 30_000;
/** 对方的回话最多读这么多字节 */
const MAX_RESPONSE_BYTES = 64 * 1024;

let endpoints = { tokenUrl: GOOGLE_TOKEN_URL, fcmOrigin: FCM_ORIGIN };

type TokenState = {
  config: FcmConfig;
  accessToken: string | null;
  expiresAt: number;
  inflight: Promise<string> | null;
  failedUntil: number;
  failedReason: string;
};
let tokenState: TokenState | null = null;

/** 只给测试用：把谷歌的两个地址换成本机的假服务；给 null 换回真的。顺带清掉缓存的访问令牌 */
export function setFcmEndpointsForTest(e: { tokenUrl: string; fcmOrigin: string } | null): void {
  assertPushTestOnly("setFcmEndpointsForTest");
  if (e) {
    assertLoopbackUrl(e.tokenUrl);
    endpoints = { tokenUrl: e.tokenUrl, fcmOrigin: assertLoopbackUrl(e.fcmOrigin).origin };
  } else endpoints = { tokenUrl: GOOGLE_TOKEN_URL, fcmOrigin: FCM_ORIGIN };
  tokenState = null;
}

/** 只给测试用：把缓存的访问令牌改成「还有 msLeft 毫秒过期」，用来验「快过期才再换」 */
export function ageFcmAccessTokenForTest(msLeft: number): void {
  assertPushTestOnly("ageFcmAccessTokenForTest");
  if (tokenState) tokenState.expiresAt = Date.now() + msLeft;
}

const b64url = (input: string | Buffer): string => Buffer.from(input).toString("base64url");

/** 用服务账号私钥签的短期令牌（RS256）。aud 永远是谷歌真实的令牌地址，测试换了请求地址它也不变 */
export function signGoogleAssertion(config: FcmConfig, nowSeconds: number = Math.floor(Date.now() / 1000)): string {
  const header = { alg: "RS256", typ: "JWT", ...(config.privateKeyId ? { kid: config.privateKeyId } : {}) };
  const claims = { iss: config.clientEmail, scope: FCM_SCOPE, aud: GOOGLE_TOKEN_URL, iat: nowSeconds, exp: nowSeconds + ASSERTION_TTL_SECONDS };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), config.privateKey).toString("base64url")}`;
}

/** 给日志看的失败（message 是我们自己拼的短句，不带任何对方的原文） */
class FcmFailure extends Error {}

async function postWithDeadline(url: string, init: { headers: Record<string, string>; body: string }): Promise<{ status: number; json: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new FcmFailure("超时")), pushTiming.requestMs);
  try {
    // 不跟着跳转：这两个地址都不该跳，跳了就是有人在中间动手脚（访问令牌不能被带到别处去）
    const response = await fetchWithDeadline(url, { method: "POST", headers: init.headers, body: init.body, redirect: "error", signal: controller.signal });
    const raw = await readBodyWithDeadline(response, controller.signal, MAX_RESPONSE_BYTES);
    let json: unknown = null;
    if (raw && raw.length > 0) { try { json = JSON.parse(raw.toString("utf8")); } catch { json = null; } }
    return { status: response.status, json };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAccessToken(config: FcmConfig): Promise<{ accessToken: string; expiresAt: number }> {
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signGoogleAssertion(config) }).toString();
  let result: { status: number; json: unknown };
  try {
    result = await postWithDeadline(endpoints.tokenUrl, { headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  } catch (e) {
    throw new FcmFailure(e instanceof FcmFailure ? `换谷歌访问令牌${e.message}` : `换谷歌访问令牌连不上 ${errorCode(e)}`);
  }
  const json = (result.json !== null && typeof result.json === "object" ? result.json : {}) as Record<string, unknown>;
  if (result.status !== 200) throw new FcmFailure(`换谷歌访问令牌被拒 HTTP ${result.status} ${safeReasonCode(json.error)}`.trim());
  const accessToken = typeof json.access_token === "string" ? json.access_token : "";
  const expiresIn = typeof json.expires_in === "number" && json.expires_in > 0 ? json.expires_in : 0;
  // 令牌要放进请求头：只许看得见的英文字符（防止对方回一个带换行的东西）
  if (!/^[!-~]{8,4096}$/.test(accessToken) || expiresIn === 0) throw new FcmFailure("换谷歌访问令牌的回话不对");
  return { accessToken, expiresAt: Date.now() + expiresIn * 1000 };
}

/** 拿访问令牌：没过期就用缓存的；同时好几台手机要发也只换一次；刚失败过就先不换 */
async function accessTokenFor(config: FcmConfig): Promise<string> {
  if (!tokenState || tokenState.config !== config) {
    tokenState = { config, accessToken: null, expiresAt: 0, inflight: null, failedUntil: 0, failedReason: "" };
  }
  const state = tokenState;
  const now = Date.now();
  if (state.accessToken && state.expiresAt - now > REFRESH_AHEAD_MS) return state.accessToken;
  if (state.inflight) return state.inflight;
  if (state.failedUntil > now) throw new FcmFailure(state.failedReason);
  const job = fetchAccessToken(config).then(
    (t) => { state.accessToken = t.accessToken; state.expiresAt = t.expiresAt; state.failedUntil = 0; return t.accessToken; },
    (e) => {
      state.accessToken = null;
      state.failedUntil = Date.now() + TOKEN_RETRY_AFTER_MS;
      state.failedReason = e instanceof FcmFailure ? e.message : `换谷歌访问令牌出错 ${errorCode(e)}`;
      throw new FcmFailure(state.failedReason);
    },
  ).finally(() => { if (state.inflight === job) state.inflight = null; });
  state.inflight = job;
  return job;
}

/** 从谷歌的失败回话里找 FcmError 的错误代码（UNREGISTERED、QUOTA_EXCEEDED …） */
function fcmErrorCode(error: Record<string, unknown>): string {
  const details = Array.isArray(error.details) ? error.details : [];
  for (const d of details) {
    if (d !== null && typeof d === "object" && String((d as Record<string, unknown>)["@type"] ?? "").endsWith("google.firebase.fcm.v1.FcmError")) {
      return safeReasonCode((d as Record<string, unknown>).errorCode);
    }
  }
  return "";
}

/**
 * 给一台安卓手机发一条。body = buildFcmBody 拼好的正文。从不抛错：发没发出去都在返回值里。
 * 不重发：失败一次就是失败（包括访问令牌被拒 —— 只是把缓存的令牌扔掉，下一条推送再换新的）。
 */
export async function sendFcm(config: FcmConfig, body: string): Promise<PushGatewayResult> {
  try {
    const accessToken = await accessTokenFor(config);
    const url = `${endpoints.fcmOrigin}/v1/projects/${config.projectId}/messages:send`;
    const { status, json } = await postWithDeadline(url, {
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=utf-8" },
      body,
    });
    if (status === 200) return { ok: true };
    const root = (json !== null && typeof json === "object" ? json : {}) as Record<string, unknown>;
    const error = (root.error !== null && typeof root.error === "object" ? root.error : {}) as Record<string, unknown>;
    const code = fcmErrorCode(error);
    // 访问令牌被拒：扔掉缓存，下一条推送重新换（这一条不重发）
    if (status === 401 && tokenState?.config === config) { tokenState.accessToken = null; tokenState.expiresAt = 0; }
    return { ok: false, invalid: code === "UNREGISTERED", reason: `谷歌 HTTP ${status} ${code || safeReasonCode(error.status)}`.trim() };
  } catch (e) {
    return { ok: false, invalid: false, reason: e instanceof FcmFailure ? (e.message === "超时" ? "谷歌超时" : e.message) : `谷歌连不上 ${errorCode(e)}` };
  }
}
