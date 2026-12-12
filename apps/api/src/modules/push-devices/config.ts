/**
 * Double H App 手机推送：两家推送通道的配置（2026-12-12，手机推送第 52 轮）。
 *
 * 安卓走谷歌（Firebase Cloud Messaging，fcm.ts），苹果走苹果（APNs，apns.ts）。两家的钥匙都只从服务器的环境变量里读，
 * 代码里一个字都不写。哪一家没填全、或者填的东西读不出来，那一家就整个不发（另一家照发，互不拖累），
 * 后台启动时各记一句日志说明开没开、缺什么（logPushChannelStatus，main.ts 调）。
 *
 * 配置项（怎么拿、怎么填见根目录 env.example「Double H App 手机推送」那一段；docker-compose.yml 的 api 那段要透传）：
 *   谷歌  APP_PUSH_FCM_SERVICE_ACCOUNT_B64   Firebase 服务账号钥匙文件（.json）整份转成 base64 的一行
 *   苹果  APP_PUSH_APNS_TEAM_ID              开发者团队编号（10 位）
 *         APP_PUSH_APNS_KEY_ID               推送钥匙的编号（10 位）
 *         APP_PUSH_APNS_PRIVATE_KEY_B64      推送钥匙文件（.p8）整份转成 base64 的一行
 *         APP_PUSH_APNS_BUNDLE_ID            应用标识（正式包 com.doubleh.logistics，测试包 com.doubleh.logistics.dev）
 *         APP_PUSH_APNS_ENVIRONMENT          production（正式环境）或 development（测试环境）；必须明着写，不猜
 *
 * ⚠️ 钥匙内容不许进日志、报错和任何接口的返回：这里的「缺什么」只说配置项的名字，从不带内容。
 * ⚠️ 两家真实服务的地址写死在 fcm.ts / apns.ts 里，不从配置读 —— 服务账号文件里自带的 token_uri 也不认。
 */
import { createPrivateKey, type KeyObject } from "node:crypto";
import { logger } from "../core/logger";

export type FcmConfig = {
  /** Firebase 项目编号（请求地址里用） */
  projectId: string;
  /** 服务账号的邮箱（签令牌时的 iss） */
  clientEmail: string;
  privateKey: KeyObject;
  /** 钥匙编号（签令牌时放进 kid；文件里没有就不带） */
  privateKeyId: string | null;
};

export type ApnsEnvironment = "production" | "development";
export type ApnsConfig = {
  teamId: string;
  keyId: string;
  privateKey: KeyObject;
  /** 应用标识，发的时候放进 apns-topic */
  bundleId: string;
  environment: ApnsEnvironment;
};

/** 一家通道：配好了给 config；没配好给 problem（给人看的原因，只有配置项的名字，没有内容） */
export type PushChannel<T> = { config: T; problem: null } | { config: null; problem: string };
export type PushChannels = { fcm: PushChannel<FcmConfig>; apns: PushChannel<ApnsConfig> };

export const FCM_ENV_NAMES = ["APP_PUSH_FCM_SERVICE_ACCOUNT_B64"] as const;
export const APNS_ENV_NAMES = [
  "APP_PUSH_APNS_TEAM_ID", "APP_PUSH_APNS_KEY_ID", "APP_PUSH_APNS_PRIVATE_KEY_B64", "APP_PUSH_APNS_BUNDLE_ID", "APP_PUSH_APNS_ENVIRONMENT",
] as const;
export const PUSH_ENV_NAMES: readonly string[] = [...FCM_ENV_NAMES, ...APNS_ENV_NAMES];

const off = (problem: string): { config: null; problem: string } => ({ config: null, problem });
const value = (env: NodeJS.ProcessEnv, name: string): string => (env[name] ?? "").trim();

/**
 * 把「一行 base64」还原成文件内容。为了少踩坑，直接贴原文也认：
 * 以 { 开头的当成 json 原文；带 -----BEGIN 的当成钥匙原文（.env 里换行写成 \n 的也还原）。
 */
function decodeFileText(raw: string): string {
  if (raw.startsWith("{")) return raw;
  if (raw.includes("-----BEGIN")) return raw.replace(/\\n/g, "\n");
  if (!/^[A-Za-z0-9+/_=\s-]+$/.test(raw)) return "";
  return Buffer.from(raw.replace(/\s+/g, ""), "base64").toString("utf8");
}

/** 读私钥；读不出来、或者不是要的那种钥匙返回 null（错误内容不往外带，里面可能有钥匙片段） */
function readPrivateKey(pem: string, want: "rsa" | "ec"): KeyObject | null {
  try {
    const key = createPrivateKey({ key: pem, format: "pem" });
    if (key.asymmetricKeyType !== want) return null;
    // 谷歌要求 RSA 2048 位以上；苹果的 ES256 只认 P-256 这一条曲线
    if (want === "rsa" && (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) return null;
    if (want === "ec" && key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    return key;
  } catch {
    return null;
  }
}

export function readFcmChannel(env: NodeJS.ProcessEnv = process.env): PushChannel<FcmConfig> {
  const name = FCM_ENV_NAMES[0];
  const raw = value(env, name);
  if (!raw) return off(`缺 ${name}`);
  let json: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(decodeFileText(raw));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    json = parsed as Record<string, unknown>;
  } catch {
    return off(`${name} 读不出来（要的是服务账号 .json 文件整份转成 base64 的一行）`);
  }
  const projectId = typeof json.project_id === "string" ? json.project_id.trim() : "";
  const clientEmail = typeof json.client_email === "string" ? json.client_email.trim() : "";
  const pem = typeof json.private_key === "string" ? json.private_key : "";
  const keyId = typeof json.private_key_id === "string" ? json.private_key_id.trim() : "";
  // 项目编号要拼进请求地址：只认谷歌项目编号的正规写法（小写字母开头，小写字母 / 数字 / 横线，6 到 30 位）
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) return off(`${name} 里的 project_id 没有或不对`);
  if (clientEmail.length > 200 || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(clientEmail)) return off(`${name} 里的 client_email 没有或不对`);
  const privateKey = readPrivateKey(pem, "rsa");
  if (!privateKey) return off(`${name} 里的 private_key 没有或读不出来`);
  return { config: { projectId, clientEmail, privateKey, privateKeyId: /^[A-Za-z0-9_-]{1,100}$/.test(keyId) ? keyId : null }, problem: null };
}

export function readApnsChannel(env: NodeJS.ProcessEnv = process.env): PushChannel<ApnsConfig> {
  const missing = APNS_ENV_NAMES.filter((n) => !value(env, n));
  if (missing.length > 0) return off(`缺 ${missing.join("、")}`);
  const teamId = value(env, "APP_PUSH_APNS_TEAM_ID");
  const keyId = value(env, "APP_PUSH_APNS_KEY_ID");
  const bundleId = value(env, "APP_PUSH_APNS_BUNDLE_ID");
  const environment = value(env, "APP_PUSH_APNS_ENVIRONMENT").toLowerCase();
  if (!/^[A-Z0-9]{10}$/.test(teamId)) return off("APP_PUSH_APNS_TEAM_ID 不对（要 10 位大写字母和数字）");
  if (!/^[A-Z0-9]{10}$/.test(keyId)) return off("APP_PUSH_APNS_KEY_ID 不对（要 10 位大写字母和数字）");
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/.test(bundleId)) return off("APP_PUSH_APNS_BUNDLE_ID 不对（应用标识只有字母、数字、点和横线）");
  if (environment !== "production" && environment !== "development") return off("APP_PUSH_APNS_ENVIRONMENT 只能是 production 或 development");
  const privateKey = readPrivateKey(decodeFileText(value(env, "APP_PUSH_APNS_PRIVATE_KEY_B64")), "ec");
  if (!privateKey) return off("APP_PUSH_APNS_PRIVATE_KEY_B64 读不出来（要的是 .p8 钥匙文件整份转成 base64 的一行）");
  return { config: { teamId, keyId, privateKey, bundleId, environment }, problem: null };
}

/** 上一次读出来的结果：配置没变就不重新解析钥匙（每发一条都会问一次） */
let cached: { stamp: string; channels: PushChannels } | null = null;

/** 现在两家通道各自开没开。配置原文没变时返回同一份（fcm.ts / apns.ts 拿它当缓存令牌的凭据） */
export function readPushChannels(env: NodeJS.ProcessEnv = process.env): PushChannels {
  const stamp = PUSH_ENV_NAMES.map((n) => env[n] ?? "").join("\u0000");
  if (cached && cached.stamp === stamp) return cached.channels;
  const channels: PushChannels = { fcm: readFcmChannel(env), apns: readApnsChannel(env) };
  cached = { stamp, channels };
  return channels;
}

/** 后台启动时调一次：两家各记一句，开了就说发到哪，没开就说缺什么。只记名字和编号，不记钥匙 */
export function logPushChannelStatus(env: NodeJS.ProcessEnv = process.env): void {
  try {
    const { fcm, apns } = readPushChannels(env);
    if (fcm.config) logger.info("手机推送：谷歌通道（安卓）已开", { module: "push", projectId: fcm.config.projectId });
    else logger.warn(`手机推送：谷歌通道（安卓）没开，安卓手机不发推送 —— ${fcm.problem}`, { module: "push" });
    if (apns.config) {
      logger.info("手机推送：苹果通道已开", {
        module: "push", environment: apns.config.environment === "production" ? "正式环境" : "测试环境", bundleId: apns.config.bundleId,
      });
    } else logger.warn(`手机推送：苹果通道没开，苹果手机不发推送 —— ${apns.problem}`, { module: "push" });
  } catch {
    // 记不下这两句不能耽误后台启动
    logger.warn("手机推送：读通道配置时出错，两家都按没开处理", { module: "push" });
  }
}
