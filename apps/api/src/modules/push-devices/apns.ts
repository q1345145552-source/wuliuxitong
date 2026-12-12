/**
 * Double H App 手机推送：苹果通道，APNs 的 HTTP/2 接口（2026-12-12，手机推送第 52 轮）。
 * 不装第三方包：签名用 Node 自带的 crypto，连接用自带的 http2（苹果只收 HTTP/2 + TLS 1.2 以上）。
 *
 * 依据的官方文档（developer.apple.com/documentation/usernotifications，2026-12-12 查）：
 *   · sending-notification-requests-to-apns
 *       正式环境 https://api.push.apple.com:443，测试环境 https://api.sandbox.push.apple.com:443。
 *       :method = POST，:path = /3/device/<设备令牌，十六进制>。
 *       头：authorization = bearer <令牌>；apns-topic = 应用标识；apns-push-type = alert；apns-priority = 10（马上送）；
 *           apns-expiration = 存到哪一刻为止（UNIX 秒）。正文是 JSON，不许压缩，最大 4096 字节。
 *       连接要尽量复用，别每条开一个；「APNs allows only one stream until you post a request with a valid authentication token」；
 *       :path 和 authorization 不要进 HPACK 的索引表。
 *   · establishing-a-token-based-connection-to-apns
 *       令牌（JWT）：头 {"alg":"ES256","kid":钥匙编号}，内容 {"iss":团队编号,"iat":签发时刻（UNIX 秒）}，用 .p8 私钥签。
 *       「Refresh your token no more than once every 20 minutes and no less than once every 60 minutes」——
 *       所以一个令牌用 50 分钟再换；苹果说令牌过期了（ExpiredProviderToken）也要这个令牌已经用满 20 分钟才换。
 *   · handling-notification-responses-from-apns
 *       200 成功。失败回 {"reason":"…"}；410 时多一个 timestamp（毫秒，从哪一刻起确认这个地址作废）。
 *       410 = 「The device token is no longer active for the topic」（reason 是 Unregistered 或 ExpiredToken）。
 *
 * 「地址作废」只认 410。
 *   · 400 BadDeviceToken 不算：文档说它也可能是「令牌跟环境不匹配」—— 正式 / 测试环境配反了的时候所有手机都回这个，不能把登记全删光。
 *   · 400 DeviceTokenNotForTopic（应用标识配错）、403（钥匙 / 令牌有问题）同理，都是我们自己这边的毛病。
 *   其他一律「不删、不重发、只记原因」：429 TooManyRequests（限速）、500、503、超时、连不上。
 *
 * ⚠️ 日志和返回的原因里不许有：设备令牌、签出来的令牌、私钥、正文。原因只用状态码 + 苹果给的 reason（过滤成字母数字）。
 * ⚠️ 苹果的两个地址写死在这里，按配置里的环境二选一；只有测试能换成本机的假服务（setApnsOriginForTest，正式运行时调了直接报错）。
 */
import { sign } from "node:crypto";
import * as http2 from "node:http2";
import type { ApnsConfig, ApnsEnvironment } from "./config";
import { assertLoopbackUrl, assertPushTestOnly, errorCode, pushTiming, safeReasonCode, type PushGatewayResult } from "./message";

export const APNS_ORIGINS: Readonly<Record<ApnsEnvironment, string>> = {
  production: "https://api.push.apple.com",
  development: "https://api.sandbox.push.apple.com",
};
/** 一个令牌用多久再换（苹果：不能比 20 分钟更勤，不能超过 60 分钟） */
const TOKEN_REUSE_MS = 50 * 60_000;
const TOKEN_MIN_AGE_MS = 20 * 60_000;
/** 连接闲了这么久就关掉，下次要发再连（闲太久的连接可能已经被中间的网络设备悄悄掐断，拿它发会白等一次超时） */
const SESSION_IDLE_MS = 10 * 60_000;
/** 对方的回话最多读这么多字 */
const MAX_RESPONSE_CHARS = 16 * 1024;
/** 设备令牌要拼进请求路径：只认十六进制（苹果文档提醒别假定固定长度，所以只卡一个宽松的范围） */
const DEVICE_TOKEN_RE = /^[0-9a-fA-F]{32,512}$/;

let testOrigin: { origin: string; ca?: string | Buffer } | null = null;

type TokenState = { config: ApnsConfig; jwt: string; issuedAt: number };
let tokenState: TokenState | null = null;

type SessionState = { origin: string; session: http2.ClientHttp2Session; ready: Promise<void> };
let sessionState: SessionState | null = null;

const b64url = (input: string | Buffer): string => Buffer.from(input).toString("base64url");

/** 用 .p8 私钥签的令牌（ES256；签名是 JWT 要的 r‖s 64 字节，不是 DER） */
export function signApnsToken(config: ApnsConfig, nowSeconds: number = Math.floor(Date.now() / 1000)): string {
  const unsigned = `${b64url(JSON.stringify({ alg: "ES256", kid: config.keyId }))}.${b64url(JSON.stringify({ iss: config.teamId, iat: nowSeconds }))}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key: config.privateKey, dsaEncoding: "ieee-p1363" });
  return `${unsigned}.${signature.toString("base64url")}`;
}

/** 现在该用的令牌：50 分钟内复用同一个 */
function providerToken(config: ApnsConfig): string {
  const now = Date.now();
  if (!tokenState || tokenState.config !== config || now - tokenState.issuedAt >= TOKEN_REUSE_MS || now < tokenState.issuedAt) {
    tokenState = { config, jwt: signApnsToken(config, Math.floor(now / 1000)), issuedAt: now };
  }
  return tokenState.jwt;
}

function dropSession(state: SessionState): void {
  if (sessionState === state) sessionState = null;
}

/** 拿一条连着苹果的连接：有现成的就复用；没有、或者断了 / 对方说要关了，就新连一条 */
function sessionFor(origin: string): SessionState {
  const current = sessionState;
  if (current && current.origin === origin && !current.session.closed && !current.session.destroyed) return current;
  if (current) { dropSession(current); current.session.close(); }
  const session = http2.connect(origin, testOrigin?.ca ? { ca: testOrigin.ca } : {});
  // 连上以后等对方的第一份设置到了再发：刚连上时苹果只许一条流，抢在它告诉我们之前多发会被拒
  const ready = new Promise<void>((resolve, reject) => {
    session.once("remoteSettings", () => resolve());
    session.once("error", (e) => reject(e));
    session.once("close", () => reject(new Error("closed")));
  });
  ready.catch(() => undefined);
  const state: SessionState = { origin, session, ready };
  session.on("error", () => { dropSession(state); session.destroy(); });
  session.on("close", () => dropSession(state));
  // 对方说「这条连接我要关了」：已经在路上的让它走完，新的请求换一条连接
  session.on("goaway", () => { dropSession(state); session.close(); });
  session.setTimeout(SESSION_IDLE_MS, () => { dropSession(state); session.close(); });
  // 闲着的连接不拦着进程退出（跑脚本、跑测试时）
  session.unref();
  sessionState = state;
  return state;
}

/** 只给测试用：把苹果的地址换成本机的假服务（可以带自己签的证书）；给 null 换回真的。顺带断开现有连接、清掉缓存的令牌 */
export function setApnsOriginForTest(o: { origin: string; ca?: string | Buffer } | null): void {
  assertPushTestOnly("setApnsOriginForTest");
  testOrigin = o ? { origin: assertLoopbackUrl(o.origin).origin, ca: o.ca } : null;
  closeApnsSession();
  tokenState = null;
}

/** 只给测试用：把缓存的令牌改成「已经签发了 ageMs 毫秒」，用来验「50 分钟内复用、之后才换」 */
export function ageApnsTokenForTest(ageMs: number): void {
  assertPushTestOnly("ageApnsTokenForTest");
  if (tokenState) tokenState.issuedAt = Date.now() - ageMs;
}

/** 断开现在这条连接（后台停机、测试收尾时用）；之后要发会自己重连 */
export function closeApnsSession(): void {
  const current = sessionState;
  if (!current) return;
  dropSession(current);
  current.session.destroy();
}

class ApnsTimeout extends Error {}

type ApnsResponse = { status: number; text: string };

function requestOnce(state: SessionState, headers: http2.OutgoingHttpHeaders, payload: string): Promise<ApnsResponse> {
  return new Promise<ApnsResponse>((resolve, reject) => {
    let settled = false;
    let stream: http2.ClientHttp2Stream | null = null;
    const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); fn(); };
    const timer = setTimeout(() => finish(() => {
      // 到点就走：这条流取消掉；连接多半也有问题（半死不活），整条扔掉，下一条推送重新连
      stream?.close(http2.constants.NGHTTP2_CANCEL);
      dropSession(state);
      state.session.destroy();
      reject(new ApnsTimeout("timeout"));
    }), pushTiming.requestMs);
    state.ready.then(() => {
      if (settled) return;
      const req = state.session.request(headers);
      stream = req;
      let status = 0;
      let text = "";
      req.setEncoding("utf8");
      req.on("response", (h) => { status = Number(h[":status"]) || 0; });
      req.on("data", (chunk: string) => { if (text.length < MAX_RESPONSE_CHARS) text += chunk; });
      req.on("end", () => finish(() => resolve({ status, text })));
      req.on("error", (e) => finish(() => reject(e)));
      req.on("close", () => finish(() => (status ? resolve({ status, text }) : reject(new Error("closed")))));
      req.end(payload);
    }, (e) => finish(() => reject(e))).catch((e) => finish(() => reject(e)));
  });
}

/**
 * 给一台苹果手机发一条。payload = buildApnsPayload 拼好的正文；expiresAtSeconds = 苹果替我们存到哪一刻。
 * 从不抛错：发没发出去都在返回值里。不重发。
 */
export async function sendApns(config: ApnsConfig, deviceToken: string, payload: string, expiresAtSeconds: number): Promise<PushGatewayResult> {
  try {
    if (!DEVICE_TOKEN_RE.test(deviceToken)) return { ok: false, invalid: false, reason: "苹果的推送地址不是十六进制，没发" };
    const origin = testOrigin?.origin ?? APNS_ORIGINS[config.environment];
    const jwt = providerToken(config);
    const state = sessionFor(origin);
    const { status, text } = await requestOnce(state, {
      [http2.constants.HTTP2_HEADER_METHOD]: "POST",
      [http2.constants.HTTP2_HEADER_PATH]: `/3/device/${deviceToken}`,
      authorization: `bearer ${jwt}`,
      "apns-topic": config.bundleId,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": String(Math.max(0, Math.trunc(expiresAtSeconds))),
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(payload, "utf8")),
      // 苹果要求这两个头不进 HPACK 索引表（每条都不一样 / 是凭据）
      [http2.sensitiveHeaders]: [http2.constants.HTTP2_HEADER_PATH, "authorization"],
    }, payload);
    if (status === 200) return { ok: true };
    let json: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === "object") json = parsed as Record<string, unknown>;
    } catch { /* 回的不是 JSON：只记状态码 */ }
    const reason = safeReasonCode(json.reason);
    // 苹果说令牌过期了：这个令牌已经用满 20 分钟才扔（没满 20 分钟就换，苹果会回 TooManyProviderTokenUpdates）
    if (status === 403 && reason === "ExpiredProviderToken" && tokenState?.config === config && Date.now() - tokenState.issuedAt >= TOKEN_MIN_AGE_MS) {
      tokenState = null;
    }
    const stamp = typeof json.timestamp === "number" && Number.isFinite(json.timestamp) && json.timestamp > 0 ? new Date(json.timestamp) : null;
    return { ok: false, invalid: status === 410, reason: `苹果 HTTP ${status} ${reason}`.trim(), staleSince: status === 410 ? stamp : null };
  } catch (e) {
    return { ok: false, invalid: false, reason: e instanceof ApnsTimeout ? "苹果超时" : `苹果连不上 ${errorCode(e)}` };
  }
}
