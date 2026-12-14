/**
 * Double H App 手机推送：【内部功能，不对外开放】给一位客户发一条推送（2026-12-12，手机推送第 52 轮）。
 *
 * 用法（后面几轮在推进运单状态、客服回消息的地方调；这一轮没有任何业务动作调它）：
 *
 *   sendPushToClient({
 *     companyId, clientId,                       // 发给哪家公司的哪位客户
 *     category: "shipmentStatus",                // 哪一类：shipmentStatus 货物状态 / chatReply 客服回复 / newArrivals 上新
 *     th: { title: "…", body: "…" },             // 泰语的标题和正文
 *     en: { title: "…", body: "…" },             // 英文的标题和正文
 *     path: "/m/orders/DH123",                   // 点开后去的页面：只许 /m 下面的站内路径，不合格就不带
 *   });
 *
 * 它自己做完剩下的事：
 *   · 取这位客户该收的手机（service.ts 的 listPushTargets：被封的、关了这一类的、登记后改过密码的都不给）；
 *   · 按每台手机登记的语言选文字；安卓的走谷歌（fcm.ts），苹果的走苹果（apns.ts）；哪一家没配置，那一家的手机就不发；
 *   · 苹果的每条带上桌面未读数字（这台手机还没看的条数 + 1）；成功发出一条，这台手机的条数加一（手机重新登记时清零）；
 *   · 对方明确说地址作废 → 删掉这台手机的登记；其他失败不删、不重发，只记日志。
 *
 * 不拖累调用方的三条保证：
 *   ① sendPushToClient 不返回 Promise、从不抛错：调用的地方不用等、不用接；里面出任何错都自己接住记日志。
 *   ② 对两家的每个请求都有超时（message.ts 的 pushTiming.requestMs，10 秒）；外面再包一层总时限（PUSH_GUARD_MS），
 *      哪怕里面有东西永远不回来，也不会一直占着名额。
 *   ③ 整个后台同时在路上的推送请求最多 PUSH_SEND_CONCURRENCY 个（一位客户十台手机也是排着队 4 个 4 个发）；
 *      排队等着发的条数超过 PUSH_QUEUE_MAX 时，新来的直接不发（记一条日志），内存不会越攒越多。
 * 同一位客户的几条推送按调用顺序一条发完再发下一条：不然两条同时发，手机上的先后和未读数字会乱。
 *
 * 日志只记：哪位客户、哪一类、每个平台成功 / 失败 / 删掉 / 没发几台、失败原因（状态码 + 对方的错误代码）。
 * ⚠️ 不记完整的推送地址、不记钥匙和令牌、不记标题和正文。
 */
import { logger } from "../core/logger";
import { sendApns } from "./apns";
import { readPushChannels, type ApnsConfig, type FcmConfig } from "./config";
import { sendFcm } from "./fcm";
import {
  assertPushTestOnly, buildApnsPayload, buildFcmBody, errorCode, pickPushText, PUSH_TTL_SECONDS, safePushPath,
  type PushContent, type PushGatewayResult, type PushText,
} from "./message";
import { countPushDelivered, listPushTargets, PUSH_CATEGORIES, removeDeadPushDevice, type PushCategory, type PushPlatform, type PushTarget } from "./service";

export type PushSendRequest = {
  companyId: string;
  clientId: string;
  category: PushCategory;
  /** 泰语的标题和正文 */
  th: PushText;
  /** 英文的标题和正文 */
  en: PushText;
  /** 点开后去的页面：只许 /m 下面的站内路径；不给、或者不合格，推送里就不带页面地址 */
  path?: string | null;
};

/** 整个后台同时在路上的推送请求最多几个 */
export const PUSH_SEND_CONCURRENCY = 4;
/** 排队等着发的推送最多攒几条，超过的不发 */
export const PUSH_QUEUE_MAX = 500;
/** 发一台手机的总时限（毫秒）：比「换谷歌令牌 10 秒 + 发 10 秒」再宽一点 */
export const PUSH_GUARD_MS = 25_000;

/** 两家的发送函数；测试里可以换成替身 */
export type PushGateways = {
  android: (config: FcmConfig, body: string) => Promise<PushGatewayResult>;
  ios: (config: ApnsConfig, deviceToken: string, payload: string, expiresAtSeconds: number) => Promise<PushGatewayResult>;
};
const realGateways: PushGateways = { android: sendFcm, ios: sendApns };
let gateways: PushGateways = realGateways;
let guardMs = PUSH_GUARD_MS;

/** 只给测试用：把两家的发送换成替身（给 null 换回真的）；guardMs 可以把总时限调短 */
export function setPushGatewaysForTest(g: Partial<PushGateways> | null, options?: { guardMs?: number }): void {
  assertPushTestOnly("setPushGatewaysForTest");
  gateways = g ? { ...realGateways, ...g } : realGateways;
  guardMs = options?.guardMs ?? PUSH_GUARD_MS;
}

/* ---------- 同时发的数量上限（整个后台共用一个） ---------- */

let running = 0;
let peakRunning = 0;
const waiting: Array<() => void> = [];

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= PUSH_SEND_CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  // 排队的人被叫醒时名额是直接让给他的（running 不减再加），不会被后来的人插队抢走
  peakRunning = Math.max(peakRunning, running);
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next(); else running--;
  }
}

/** 只给测试用：到现在为止同时在路上的请求最多到过几个；读完清零 */
export function takePushPeakForTest(): number {
  assertPushTestOnly("takePushPeakForTest");
  const peak = peakRunning;
  peakRunning = 0;
  return peak;
}

/** 总时限：里面的东西到点还没回来就按超时算（它晚回来的结果不要了） */
function guarded(work: Promise<PushGatewayResult>): Promise<PushGatewayResult> {
  return new Promise<PushGatewayResult>((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, invalid: false, reason: "超过总时限没回来" }), guardMs);
    work.then(
      (r) => { clearTimeout(timer); resolve(r); },
      (e) => { clearTimeout(timer); resolve({ ok: false, invalid: false, reason: `发送出错 ${errorCode(e)}` }); },
    );
  });
}

/* ---------- 发一条 ---------- */

type Tally = { sent: number; failed: number; removed: number; skipped: number };
const newTally = (): Tally => ({ sent: 0, failed: 0, removed: 0, skipped: 0 });

/**
 * 原因进日志前的最后一道（真的发送代码给的原因本来就不带这些，这里防的是万一）：
 * 这一批手机的推送地址一个个抹掉；再把任何「连着 32 个以上字母数字符号」的一长串也抹掉（推送地址最短 32 个字，
 * 令牌、钥匙也都是这种长串；正常的原因代码最长不到 30 个字）；只留前 80 个字。
 */
function scrub(reason: unknown, targets: readonly PushTarget[]): string {
  let text = typeof reason === "string" && reason ? reason : "没说原因";
  for (const t of targets) text = text.split(t.token).join("***");
  return text.replace(/[A-Za-z0-9_:.=+/-]{32,}/g, "***").replace(/\s+/g, " ").slice(0, 80);
}

async function sendOne(target: PushTarget, content: PushContent, fcm: FcmConfig | null, apns: ApnsConfig | null): Promise<PushGatewayResult | "skipped"> {
  if (target.platform === "android") {
    if (!fcm) return "skipped";
    const body = buildFcmBody(target.token, content);
    return guarded(Promise.resolve().then(() => gateways.android(fcm, body)));
  }
  if (!apns) return "skipped";
  // 苹果的角标 = 这台手机还没看的条数 + 这一条
  const payload = buildApnsPayload(content, target.unreadCount + 1);
  const expiresAt = Math.floor(Date.now() / 1000) + PUSH_TTL_SECONDS;
  return guarded(Promise.resolve().then(() => gateways.ios(apns, target.token, payload, expiresAt)));
}

async function deliver(req: PushSendRequest): Promise<void> {
  const { fcm, apns } = readPushChannels();
  // 两家都没配置：什么都不发，库也不用查（后台启动时已经记过「没开」）
  if (!fcm.config && !apns.config) return;
  const owner = { companyId: req.companyId, clientId: req.clientId };
  const path = safePushPath(req.path);
  const pathDropped = req.path !== undefined && req.path !== null && req.path !== "" && path === null;
  const targets = await listPushTargets(req.companyId, req.clientId, req.category);
  if (targets.length === 0) return;

  const tallies: Record<PushPlatform, Tally> = { android: newTally(), ios: newTally() };
  const reasons: Record<string, number> = {};
  const note = (reason: string) => { reasons[reason] = (reasons[reason] ?? 0) + 1; };

  await Promise.all(targets.map((target) => withSlot(async () => {
    const tally = tallies[target.platform];
    try {
      const text = pickPushText(target.locale, req.th, req.en);
      if (!text) { tally.skipped++; note("没有标题和正文"); return; }
      const result = await sendOne(target, { ...text, category: req.category, path }, fcm.config, apns.config);
      if (result === "skipped") { tally.skipped++; return; }
      // 替身 / 对方回了个不认识的东西：按失败算
      if (result === null || typeof result !== "object" || typeof (result as { ok?: unknown }).ok !== "boolean") {
        tally.failed++; note("发送函数的回话不认识"); return;
      }
      if (result.ok) {
        tally.sent++;
        try { await countPushDelivered(owner, target); } catch (e) { note(`未读条数没记上 ${errorCode(e)}`); }
        return;
      }
      if (result.invalid === true) {
        // 对方明确说这个地址作废了：删掉这台手机的登记（这期间它又重新登记过就不删，见 removeDeadPushDevice）
        try {
          const removed = await removeDeadPushDevice(owner, target, result.staleSince ?? null);
          if (removed > 0) tally.removed++; else { tally.failed++; note("地址作废但刚重新登记过，没删"); }
        } catch (e) { tally.failed++; note(`地址作废但没删掉 ${errorCode(e)}`); }
        return;
      }
      tally.failed++;
      note(scrub(result.reason, targets));
    } catch (e) {
      tally.failed++;
      note(`发送出错 ${errorCode(e)}`);
    }
  })));

  const failed = tallies.android.failed + tallies.ios.failed;
  const data = {
    module: "push", clientId: req.clientId, category: req.category,
    android: tallies.android, ios: tallies.ios,
    ...(Object.keys(reasons).length > 0 ? { reasons } : {}),
    ...(pathDropped ? { pathDropped: true } : {}),
  };
  if (failed > 0) logger.warn("手机推送有没发出去的", data);
  else logger.info("手机推送", data);
}

/* ---------- 对外的入口 ---------- */

/** 同一位客户的推送排成一队，一条发完再发下一条 */
const chains = new Map<string, Promise<void>>();
const pending = new Set<Promise<void>>();

/**
 * 给一位客户发一条推送。**不等、不抛错**：马上返回，真正的发送在后面自己跑；发不出去只记日志，不影响调用它的业务。
 * 参数不对（类别不认识、没有客户编号）也只是记一条日志、不发。
 */
export function sendPushToClient(input: PushSendRequest): void {
  try {
    // 马上抄一份：调用方之后改了自己那个对象也不影响这一条
    const req: PushSendRequest = {
      companyId: input?.companyId, clientId: input?.clientId, category: input?.category,
      th: { title: input?.th?.title, body: input?.th?.body }, en: { title: input?.en?.title, body: input?.en?.body },
      path: input?.path ?? null,
    };
    if (typeof req.companyId !== "string" || !req.companyId || typeof req.clientId !== "string" || !req.clientId
      || !(PUSH_CATEGORIES as readonly string[]).includes(req.category)) {
      logger.warn("手机推送没发：参数不对（要公司、客户、通知类别）", { module: "push" });
      return;
    }
    if (pending.size >= PUSH_QUEUE_MAX) {
      logger.warn("手机推送没发：排队的太多了", { module: "push", clientId: req.clientId, category: req.category, queued: pending.size });
      return;
    }
    const key = `${req.companyId}\u0000${req.clientId}`;
    const job = (chains.get(key) ?? Promise.resolve()).then(() => deliver(req)).catch((e) => {
      logger.warn("手机推送出错", { module: "push", clientId: req.clientId, category: req.category, error: errorCode(e) });
    });
    chains.set(key, job);
    pending.add(job);
    void job.finally(() => {
      pending.delete(job);
      if (chains.get(key) === job) chains.delete(key);
    });
  } catch (e) {
    try { logger.warn("手机推送出错", { module: "push", error: errorCode(e) }); } catch { /* 连日志都记不下也不能往外抛 */ }
  }
}

/** 只给测试用：等手头排着的推送都发完 */
export async function waitForPushSendsForTest(): Promise<void> {
  assertPushTestOnly("waitForPushSendsForTest");
  while (pending.size > 0) await Promise.allSettled([...pending]);
}

/**
 * 【内部功能，不对外开放】同一条推送发给一家公司的几位客户（第 77 轮尾货推送用：上新一次发给好几位，询单 / 账单提醒发给一位）。
 * 就是对每位客户各调一次上面那个发送入口：每位客户自己排队、开关和手机清单各自现查，同样**不等、不抛错**。
 */
export function pushToClients(input: Omit<PushSendRequest, "clientId"> & { clientIds: readonly string[] }): void {
  try {
    for (const clientId of input.clientIds) {
      sendPushToClient({ companyId: input.companyId, clientId, category: input.category, th: input.th, en: input.en, path: input.path });
    }
  } catch (e) {
    try { logger.warn("手机推送出错", { module: "push", error: errorCode(e) }); } catch { /* 连日志都记不下也不能往外抛 */ }
  }
}

/**
 * 排队里还能再放几条（第 77 轮尾货上新推送用）：一次要发给很多位客户时，先看一眼还有多少空位，只发放得下的那么多，剩下的下一分钟接着发 ——
 * 不然超过 PUSH_QUEUE_MAX 的会被直接丢掉。只读，不改任何东西。
 */
export function pushQueueRoom(): number {
  return Math.max(0, PUSH_QUEUE_MAX - pending.size);
}
