/**
 * Double H App 手机推送：设备登记 + 通知开关（2026-12-12，手机推送第 51 轮）。
 *
 * 要解决的：要给客户的手机发推送，后台先得知道「这位客户用的是哪几台手机、每台的推送地址」和「他愿意收哪几类」。
 * 这里只管记和取；真的往外发在 send.ts（第 52 轮：谷歌 fcm.ts、苹果 apns.ts）。
 * 跟已有的「浏览器系统通知」（cs-chat/push.ts、表 cs_push_subscriptions）是两套，互不相干。
 *
 * 两张表（迁移 20261212_push_devices）：
 *   push_devices      一台手机一行，token 全库唯一；同一台手机换了一位客户登录，这一行改归新的客户。
 *                     unread_count = 还没看的推送条数（第 52 轮）：每成功发出一条加一，手机重新登记（App 打开）时清零。
 *   push_preferences  每位客户一行三个开关；没有行 = 默认（货物状态开、客服回复开、上新关）。
 *
 * ⚠️ 推送地址（token）等同于这台手机的收件地址：任何接口的返回里都不原样带出来，日志里也不打印。
 * ⚠️ 客户和公司只从登录信息里取（routes.ts），请求里塞的客户编号、公司编号一律不认。
 * ⚠️ 存下来以后反复用的凭证，用的时候按账号现在的样子再核一遍（CLAUDE.md 第 38 条）：
 *    listPushTargets 每次现查账号状态、密码指纹和开关，不合格的不给。
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../../db/prisma";
import { passwordFingerprint } from "../auth/token";
import { BusinessError } from "../core/business-error";
import { isBannedStatus } from "../core/client-ban";

/** 通知分三类；以后加类型在这里加一项、表里加一列 */
export const PUSH_CATEGORIES = ["shipmentStatus", "chatReply", "newArrivals"] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];
export type PushPreferences = Record<PushCategory, boolean>;

/** 没有记录时的默认值：货物状态开、客服回复开、上新关（上新是推广类，必须客户自己同意才开） */
export const DEFAULT_PUSH_PREFERENCES: Readonly<PushPreferences> = { shipmentStatus: true, chatReply: true, newArrivals: false };

export const PUSH_PLATFORMS = ["android", "ios"] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];
export const PUSH_LOCALES = ["th", "en"] as const;
export type PushLocale = (typeof PUSH_LOCALES)[number];

/** 同一位客户最多留几台手机；超过时删最久没用过的 */
export const PUSH_DEVICES_PER_CLIENT = 10;
/** 推送地址长度：苹果的是 64 位十六进制，谷歌的一般 140～250 个字。太短的不可能是真的，太长的不收 */
export const PUSH_TOKEN_MIN = 32;
export const PUSH_TOKEN_MAX = 2048;
/** App 版本只是记录用，太长截短 */
export const PUSH_APP_VERSION_MAX = 32;
/**
 * 只许看得见的英文字符（! 到 ~），不许空格、换行、制表符和任何别的文字。
 * 谷歌 / 苹果的地址都只有字母、数字和几个符号。顺带保证最长 2048 字节，唯一索引放得下（索引一行最多约 2700 字节）。
 */
const PUSH_TOKEN_RE = /^[!-~]+$/;

export type PushOwner = { companyId: string; clientId: string };
export type PushDeviceInput = { platform: PushPlatform; token: string; locale: PushLocale; appVersion: string | null };
/**
 * 发推送时要用的一台手机。token 只在后台内部用，不许原样放进任何接口的返回或日志。
 * unreadCount = 这台手机还没看的推送条数（苹果的角标用）；lastUsedAt = 最近一次登记的时间（判断「读出来以后有没有重新登记过」用）。
 */
export type PushTarget = { id: string; platform: PushPlatform; token: string; locale: PushLocale; unreadCount: number; lastUsedAt: Date };

function asRecord(body: unknown): Record<string, unknown> {
  return body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** 推送地址合不合格（登记和注销同一个标准）。不去头尾空白：带空白就是不合格 */
export function isValidPushToken(value: unknown): value is string {
  return typeof value === "string" && value.length >= PUSH_TOKEN_MIN && value.length <= PUSH_TOKEN_MAX && PUSH_TOKEN_RE.test(value);
}

/** 校验登记请求；通过返回整理好的，不通过返回给人看的原因（原因里不带地址本身） */
export function parsePushDeviceInput(body: unknown): PushDeviceInput | { error: string } {
  const b = asRecord(body);
  if (typeof b.platform !== "string" || !(PUSH_PLATFORMS as readonly string[]).includes(b.platform)) {
    return { error: "platform 只能是 android 或 ios" };
  }
  if (!isValidPushToken(b.token)) return { error: "推送地址格式不对" };
  // 语言没给或给错按泰语
  const locale: PushLocale = b.locale === "en" ? "en" : "th";
  // 版本只是记录用：只留看得见的英文字符，太长截短；不是文字或整理完是空的就不记
  const version = typeof b.appVersion === "string" ? b.appVersion.replace(/[^!-~]/g, "").slice(0, PUSH_APP_VERSION_MAX) : "";
  return { platform: b.platform as PushPlatform, token: b.token, locale, appVersion: version || null };
}

/** 校验注销请求：只要一个合格的推送地址 */
export function parsePushTokenOnly(body: unknown): { token: string } | { error: string } {
  const token = asRecord(body).token;
  return isValidPushToken(token) ? { token } : { error: "推送地址格式不对" };
}

/**
 * 校验改开关的请求：三项里提到哪项改哪项，没提到的不动。
 * 提到的必须是真假值（字符串、数字、空值都拒绝）；一项都没提到也拒绝。别的字段（客户编号、公司编号之类）一律不看。
 */
export function parsePushPreferencePatch(body: unknown): Partial<PushPreferences> | { error: string } {
  const b = asRecord(body);
  const patch: Partial<PushPreferences> = {};
  for (const key of PUSH_CATEGORIES) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || b[key] === undefined) continue;
    if (typeof b[key] !== "boolean") return { error: `${key} 只能是 true 或 false` };
    patch[key] = b[key] as boolean;
  }
  if (Object.keys(patch).length === 0) return { error: "没有要改的开关" };
  return patch;
}

/**
 * 登记这台手机。重复登记同一个地址不报错：只更新语言、版本、密码指纹和最近使用时间，并把「还没看的推送条数」清零
 * （App 每次打开都会重新登记一次 = 客户看过了，桌面图标上的数字从头数）；
 * 这个地址原来归别的客户（同一台手机换人登录）→ 改归现在这位，登记时间重记。
 * 同一位客户超过 10 台时删最久没用过的（刚登记的这台不会被删）。
 *
 * 并发：先锁住这位客户自己那一行账号（跟存收货地址同一个做法），同一位客户的登记就排队了 ——
 * 不然两台同时登记各删各的会留下 11 台；顺带在锁里读密码，记下的指纹一定是这一刻的。
 * 同一个地址被两位客户同时登记靠 token 唯一索引 + ON CONFLICT，只会有一行。
 * 锁序固定「自己的账号行 → 这个地址那一行」，这个事务里不再拿别的锁，也没有别的事务先拿 push_devices 再来等账号行。
 */
export async function registerPushDevice(owner: PushOwner, input: PushDeviceInput): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // 列名在库里核过（users.password_hash / company_id）
    const me = await tx.$queryRaw<Array<{ password_hash: string | null }>>`
      SELECT password_hash FROM users WHERE id = ${owner.clientId} AND company_id = ${owner.companyId} AND role = 'client' FOR UPDATE`;
    if (me.length === 0) throw new BusinessError("账号不存在", 404, "NOT_FOUND");
    // 记下这个账号现在的密码指纹：以后改了密码，这台手机就不再推（listPushTargets 里核）
    const fp = passwordFingerprint(me[0].password_hash);
    // 列名是本次迁移自己建的（20261212_push_devices），已在库里核过；时间按 UTC 写（跟 Prisma 写的一样）。
    // 用 clock_timestamp：now() 是事务开始那一刻，排队等锁以后就不准了
    await tx.$executeRaw`
      INSERT INTO push_devices (id, company_id, client_id, platform, token, locale, app_version, password_fp, created_at, last_used_at, unread_count)
      VALUES (${`pd_${randomUUID()}`}, ${owner.companyId}, ${owner.clientId}, ${input.platform}, ${input.token}, ${input.locale}, ${input.appVersion}, ${fp},
              (clock_timestamp() AT TIME ZONE 'UTC'), (clock_timestamp() AT TIME ZONE 'UTC'), 0)
      ON CONFLICT (token) DO UPDATE SET
        created_at = CASE WHEN push_devices.company_id = EXCLUDED.company_id AND push_devices.client_id = EXCLUDED.client_id
                          THEN push_devices.created_at ELSE EXCLUDED.created_at END,
        company_id = EXCLUDED.company_id, client_id = EXCLUDED.client_id, platform = EXCLUDED.platform, locale = EXCLUDED.locale,
        app_version = EXCLUDED.app_version, password_fp = EXCLUDED.password_fp, last_used_at = EXCLUDED.last_used_at,
        unread_count = 0`;
    // 除了刚登记的这台，只再留最近用过的 9 台
    const extra = await tx.pushDevice.findMany({
      where: { companyId: owner.companyId, clientId: owner.clientId, token: { not: input.token } },
      orderBy: [{ lastUsedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      skip: PUSH_DEVICES_PER_CLIENT - 1,
      select: { id: true },
    });
    if (extra.length > 0) await tx.pushDevice.deleteMany({ where: { id: { in: extra.map((x) => x.id) } } });
  });
}

/** 注销这台手机（退出登录时用）：只删自己名下的。地址不存在或不是自己的什么都不做，调用方一律回成功 */
export async function unregisterPushDevice(owner: PushOwner, token: string): Promise<void> {
  await prisma.pushDevice.deleteMany({ where: { token, companyId: owner.companyId, clientId: owner.clientId } });
}

function toPreferences(row: { shipmentStatus: boolean; chatReply: boolean; newArrivals: boolean } | null): PushPreferences {
  return row
    ? { shipmentStatus: row.shipmentStatus, chatReply: row.chatReply, newArrivals: row.newArrivals }
    : { ...DEFAULT_PUSH_PREFERENCES };
}

/** 读这位客户的通知开关；没有记录按默认值 */
export async function getPushPreferences(owner: PushOwner): Promise<PushPreferences> {
  const row = await prisma.pushPreference.findUnique({
    where: { companyId_clientId: { companyId: owner.companyId, clientId: owner.clientId } },
    select: { shipmentStatus: true, chatReply: true, newArrivals: true },
  });
  return toPreferences(row);
}

/**
 * 改这位客户的通知开关：只改提到的那几项，没提到的保持原样（还没有记录时，没提到的按默认值建）。
 * 一句话写完（ON CONFLICT），两个请求同时改不同的开关也不会互相盖掉。返回改完以后的三个开关。
 */
export async function updatePushPreferences(owner: PushOwner, patch: Partial<PushPreferences>): Promise<PushPreferences> {
  const s = patch.shipmentStatus ?? null;
  const c = patch.chatReply ?? null;
  const n = patch.newArrivals ?? null;
  // 列名是本次迁移自己建的（20261212_push_devices），已在库里核过
  const rows = await prisma.$queryRaw<Array<{ shipment_status: boolean; chat_reply: boolean; new_arrivals: boolean }>>`
    INSERT INTO push_preferences (id, company_id, client_id, shipment_status, chat_reply, new_arrivals, created_at, updated_at)
    VALUES (${`pp_${randomUUID()}`}, ${owner.companyId}, ${owner.clientId},
            COALESCE(${s}::boolean, ${DEFAULT_PUSH_PREFERENCES.shipmentStatus}), COALESCE(${c}::boolean, ${DEFAULT_PUSH_PREFERENCES.chatReply}),
            COALESCE(${n}::boolean, ${DEFAULT_PUSH_PREFERENCES.newArrivals}),
            (clock_timestamp() AT TIME ZONE 'UTC'), (clock_timestamp() AT TIME ZONE 'UTC'))
    ON CONFLICT (company_id, client_id) DO UPDATE SET
      shipment_status = COALESCE(${s}::boolean, push_preferences.shipment_status),
      chat_reply = COALESCE(${c}::boolean, push_preferences.chat_reply),
      new_arrivals = COALESCE(${n}::boolean, push_preferences.new_arrivals),
      updated_at = EXCLUDED.updated_at
    RETURNING shipment_status, chat_reply, new_arrivals`;
  const row = rows[0];
  if (!row) throw new Error("push_preferences 写入后没有返回行");
  return { shipmentStatus: row.shipment_status, chatReply: row.chat_reply, newArrivals: row.new_arrivals };
}

/**
 * 一条推送成功发出去以后：这台手机「还没看的推送条数」加一（send.ts 调）。
 * 按「读出来时的那一行」加：这期间手机被注销、或者换了一位客户登录（同一个地址改归别人），就不加。
 * 这期间本人重新登记过（清过零）照样加 —— 这一条确实是他打开 App 之后才到的。
 */
export async function countPushDelivered(owner: PushOwner, target: Pick<PushTarget, "id" | "token">): Promise<void> {
  await prisma.pushDevice.updateMany({
    where: { id: target.id, token: target.token, companyId: owner.companyId, clientId: owner.clientId },
    data: { unreadCount: { increment: 1 } },
  });
}

/**
 * 谷歌 / 苹果明确回话说这个地址作废了（App 卸载了之类）：删掉这台手机的登记（send.ts 调）。返回真的删了几行。
 * 按「读出来那一刻的样子」删（跟 cs-chat/push.ts 同一个教训）：这期间这台手机又重新登记过（最近使用时间变了），
 * 说明它刚刚还活着，不删；换了一位客户登录（改归别人）也不删。
 * staleSince = 苹果回话里带的「从哪一刻起确认作废」：我们这边的登记比它还晚的话，按苹果文档的说法地址可能又能用了，不删。
 */
export async function removeDeadPushDevice(owner: PushOwner, target: Pick<PushTarget, "id" | "token" | "lastUsedAt">, staleSince?: Date | null): Promise<number> {
  if (staleSince && target.lastUsedAt.getTime() > staleSince.getTime()) return 0;
  const r = await prisma.pushDevice.deleteMany({
    where: { id: target.id, token: target.token, companyId: owner.companyId, clientId: owner.clientId, lastUsedAt: target.lastUsedAt },
  });
  return r.count;
}

/**
 * 【内部功能，不对外开放】给定一位客户和一类通知，取出该发的手机清单。发推送时调（send.ts）。
 *
 * 一台都不给的情况：
 *   · 这个号在本公司不是客户，或者被封了（跟登录同一个口径：status 不是 active）；
 *   · 客户把这一类关了（没有记录按默认值：货物状态开、客服回复开、上新关）。
 * 单台不给的情况：
 *   · 登记之后改过密码（登记时的密码指纹跟现在对不上）—— 那台手机上的登录已经失效，重新登录会重新登记。
 * 只在本公司范围内找：账号、开关、手机三处都带公司过滤。
 * 只读，不删不改任何记录。返回里的 token 只许拿去发推送，不许放进接口返回或日志。
 */
export async function listPushTargets(companyId: string, clientId: string, category: PushCategory): Promise<PushTarget[]> {
  if (!(PUSH_CATEGORIES as readonly string[]).includes(category)) return [];
  const user = await prisma.user.findFirst({
    where: { id: clientId, companyId, role: "client" },
    select: { status: true, passwordHash: true },
  });
  if (!user || isBannedStatus(user.status)) return [];
  const prefs = await getPushPreferences({ companyId, clientId });
  if (!prefs[category]) return [];
  const fp = passwordFingerprint(user.passwordHash);
  const devices = await prisma.pushDevice.findMany({
    where: { companyId, clientId, passwordFp: fp },
    orderBy: [{ lastUsedAt: "desc" }, { id: "asc" }],
    select: { id: true, platform: true, token: true, locale: true, unreadCount: true, lastUsedAt: true },
  });
  return devices
    .filter((d) => (PUSH_PLATFORMS as readonly string[]).includes(d.platform))
    .map((d) => ({
      id: d.id, platform: d.platform as PushPlatform, token: d.token, locale: d.locale === "en" ? "en" : "th",
      unreadCount: d.unreadCount, lastUsedAt: d.lastUsedAt,
    }));
}
