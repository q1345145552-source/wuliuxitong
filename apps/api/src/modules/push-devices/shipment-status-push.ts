/**
 * Double H App 手机推送：货到了关键步骤，给货主的手机发一条「货物状态」推送（2026-12-12，手机推送第 53 轮）。
 *
 * 员工推进货物状态的地方有二十多处（单票、整柜、装柜、卸柜、尾端派送 …），一处处去加发推送容易漏、也容易把员工的操作弄坏。
 * 所以这里**不碰任何推进状态的地方**：后台自己每分钟检查一次「新出现的状态记录」（status_logs），该推的推出去。
 *
 * 一次检查（runShipmentStatusPushOnce）做的事：
 *   1. 找出「发生时间在最近 24 小时之内、不在未来、是那七个步骤、还没处理过」的状态记录（一次最多 SHIPMENT_PUSH_BATCH 条，多的下一分钟接着来）；
 *   2. 按通知页同一份口径（client-notifications/scope.ts）判断哪些该推：整柜的、没审核通过的不推；
 *      拆了子单的货子单各推各的，父单在同一步不推；
 *   3. **先占位、占到了才发**：把这批记录写进 push_status_log_marks（主键 = 状态记录的编号，写不进去 = 别人已经处理了）。
 *      后台重启、上一次没跑完、部署切换时新旧两个后台同时在跑，都靠这个主键保证每条只发一次。
 *      不该推的记录也照样占位（每条只处理一次；以后客户登记了手机、单子审核通过了，也不会突然补发旧的）；
 *   4. 同一位客户这一次有 3 条以内逐条发，超过 3 条合成一条汇总；发送交给 send.ts 的 sendPushToClient（不等、不抛错）。
 *
 * 不补发旧的：
 *   · 第一次上线（表里还没有「已经开始接管」那一行）时，库里已有的记录一律只记不推；
 *   · 用配置关掉时会把「已经开始接管」那一行删掉，重新打开后的第一次检查同样只记不推 —— 关掉期间的不补发；
 *   · 发生时间在 24 小时以前的（员工补记的旧状态）不推也不记；
 *   · 发生时间在未来的：到点之前不推也不记，到点以后（还在 24 小时之内）当成新的推一次 —— 通知页也是到点才显示。
 *     但第一次上线 / 重新打开那一刻库里已有的未来记录一并记成已处理，到点也不推。
 *
 * 占了位、还没来得及发后台就停了：那几条不会再发（宁可少一条，不重复发）。
 *
 * 配置：APP_PUSH_SHIPMENT_STATUS=off 整个关掉；不填就是开（docker-compose.yml 的 api 那段已透传，见 env.example）。
 * 两家推送通道都没配置时照常检查、照常记成已处理（sendPushToClient 自己不发），以后配置好了不会补发一堆旧的。
 *
 * 推送里只有运单号和状态名。⚠️ 不许带员工备注、下一站、柜号、操作人、客户名字、品名 —— 查询里就没取这些列。
 * 日志只记条数，不记运单号、标题和正文。
 *
 * ⚠️ 这里出任何错都自己接住记日志，下一分钟再来；不影响后台其他功能。
 * ⚠️ 手写 SQL 里的表名列名都在库里核过：status_logs（id / to_status / changed_at，schema 里都有 @map）、
 *    push_status_log_marks（本次迁移自己建的）。时间一律按 UTC 写、按 UTC 比（跟 Prisma 写的一样）。
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { notificationStepName } from "../../../../../packages/shared-types/notification-steps";
import { NOTIFIABLE_ORDER, NOTIFICATION_STATUSES, stepsCoveredByChildren } from "../client-notifications/scope";
import { logger } from "../core/logger";
import { assertPushTestOnly, errorCode } from "./message";
import { sendPushToClient } from "./send";
import { loadDisplayTrackingNos } from "../shipments/display-tracking-no";

/** 多久检查一次 */
export const SHIPMENT_PUSH_INTERVAL_MS = 60_000;
/** 后台启动后多久做第一次检查 */
export const SHIPMENT_PUSH_FIRST_DELAY_MS = 15_000;
/** 只推发生时间在这么久之内的 */
export const SHIPMENT_PUSH_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 处理过的记录留多久 */
export const SHIPMENT_PUSH_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** 多久清一次过期的「处理过的记录」 */
export const SHIPMENT_PUSH_CLEAN_EVERY_MS = 60 * 60 * 1000;
/** 一次检查最多处理几条状态记录；多的留给下一次 */
export const SHIPMENT_PUSH_BATCH = 2000;
/** 一次检查最多发几条推送（send.ts 排队上限是 500 条）；轮不到的客户整位留给下一次，不拆开 */
export const SHIPMENT_PUSH_MAX_MESSAGES = 300;
/** 同一位客户一次检查里超过这么多条就合成一条 */
export const SHIPMENT_PUSH_MERGE_OVER = 3;
/** 开关的配置项名字 */
export const SHIPMENT_PUSH_ENV = "APP_PUSH_SHIPMENT_STATUS";
/** 「这个检查已经开始接管」那一行的编号（状态记录的编号不会长这样） */
export const SHIPMENT_PUSH_STARTED_ROW = "__shipment_push_started__";

const PUSH_TITLE = "Double H";
const NOTIFICATIONS_PATH = "/m/notifications";

/** 开关：只有明着写 off / false / 0 / no 才是关，别的（包括没填）都是开 */
export function shipmentStatusPushEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !["off", "false", "0", "no"].includes((env[SHIPMENT_PUSH_ENV] ?? "").trim().toLowerCase());
}

/** 一条推送的文字和点开后去的页面（只算不发） */
export type ShipmentPushMessage = { th: { title: string; body: string }; en: { title: string; body: string }; path: string };

/**
 * 逐条推：正文「运单号 : 状态名」，点开进这票货的轨迹页（子单进父单的，和通知页点进去的地址一致）。状态不在七步里返回 null。
 * 正文里的号用对外显示的号（2026-12-26）：没分柜的子单写原单号；没给就照旧写 trackingNo。点开的地址照旧按 trackingNo / parentTrackingNo
 */
export function buildShipmentStepPush(trackingNo: string, parentTrackingNo: string | null, status: string, displayTrackingNo?: string | null): ShipmentPushMessage | null {
  const name = notificationStepName(status);
  if (!name) return null;
  const shown = displayTrackingNo || trackingNo;
  return {
    th: { title: PUSH_TITLE, body: `พัสดุ ${shown} : ${name.th}` },
    en: { title: PUSH_TITLE, body: `Shipment ${shown}: ${name.en}` },
    path: `/m/orders/${encodeURIComponent(parentTrackingNo || trackingNo)}`,
  };
}

/**
 * 这一批要推的子单，对外显示哪个号（2026-12-26）。按公司分开查（家底按公司认）；原单不用查，显示的就是自己的号。
 * ⚠️ 查不出来（库忙、断线）就返回空表 —— 正文照旧写 trackingNo，**推送照样发**：这一步只管写哪个号，不能因为它丢推送。
 */
async function displayNosForPush(list: Candidate[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const byCompany = new Map<string, Candidate[]>();
  for (const c of list) {
    if (!c.parentTrackingNo) continue;
    const rows = byCompany.get(c.companyId) ?? [];
    rows.push(c);
    byCompany.set(c.companyId, rows);
  }
  try {
    for (const [companyId, rows] of byCompany) {
      for (const [no, shown] of await loadDisplayTrackingNos(prisma, companyId, rows)) out.set(no, shown);
    }
  } catch (e) {
    logger.warn("货物状态推送：查对外显示的单号失败，这一批照旧写原来的单号", { module: "push", error: errorCode(e) });
    return new Map();
  }
  return out;
}

/** 汇总：「你有几票货有进展」，点开进通知页 */
export function buildShipmentSummaryPush(count: number): ShipmentPushMessage {
  return {
    th: { title: PUSH_TITLE, body: `พัสดุของคุณ ${count} รายการมีความคืบหน้า` },
    en: { title: PUSH_TITLE, body: `${count} of your shipments have updates` },
    path: NOTIFICATIONS_PATH,
  };
}

export type ShipmentPushCheckResult = {
  /**
   * off 配置关着 / busy 上一次还没跑完 / stopped 后台正在关 / error 出错了（已记日志）/
   * baseline 第一次上线或重新打开：只记不推 / normal 正常检查
   */
  mode: "off" | "busy" | "stopped" | "error" | "baseline" | "normal";
  /** 这一次记成已处理的状态记录条数 */
  handled: number;
  /** 这一次交给发送的推送条数（逐条的 + 汇总的） */
  messages: number;
  /** 其中汇总的条数 */
  merged: number;
  /** 涉及几位客户 */
  clients: number;
  /** 这一次没轮到、留给下一次的状态记录条数 */
  deferred: number;
};
const result = (mode: ShipmentPushCheckResult["mode"], more: Partial<ShipmentPushCheckResult> = {}): ShipmentPushCheckResult =>
  ({ mode, handled: 0, messages: 0, merged: 0, clients: 0, deferred: 0, ...more });

type Candidate = { id: string; companyId: string; clientId: string; trackingNo: string; parentTrackingNo: string | null; toStatus: string; changedAt: Date };

let active = 0;
let stopping = false;
let lastCleanAt = 0;

/** 把一个时刻写成库里那种不带时区的 UTC 时间（不管这条连接的时区设成什么） */
const utc = (date: Date) => Prisma.sql`(${date}::timestamptz AT TIME ZONE 'UTC')`;
const statusList = () => Prisma.join(NOTIFICATION_STATUSES);

/**
 * 用配置关掉时调：把「已经开始接管」那一行删掉。以后重新打开，第一次检查只记不推（关掉期间的不补发）。
 * 只删这一行，别的什么都不查不动。
 */
export async function pauseShipmentStatusPush(): Promise<boolean> {
  try {
    await prisma.pushStatusLogMark.deleteMany({ where: { statusLogId: SHIPMENT_PUSH_STARTED_ROW } });
    return true;
  } catch (e) {
    logger.warn("货物状态推送：关掉时没能记下「已关」，重新打开后可能补发关掉期间的", { module: "push", error: errorCode(e) });
    return false;
  }
}

/** 只记不推：窗口里（含未来）的七步记录全部记成已处理，然后记下「已经开始接管」 */
async function baseline(now: Date): Promise<number> {
  const since = new Date(now.getTime() - SHIPMENT_PUSH_WINDOW_MS);
  const marked = await prisma.$executeRaw`
    INSERT INTO push_status_log_marks (status_log_id, handled_at)
    SELECT l.id, ${utc(now)} FROM status_logs l
    WHERE l.changed_at > ${utc(since)} AND l.to_status IN (${statusList()})
    ON CONFLICT (status_log_id) DO NOTHING`;
  await prisma.$executeRaw`
    INSERT INTO push_status_log_marks (status_log_id, handled_at) VALUES (${SHIPMENT_PUSH_STARTED_ROW}, ${utc(now)})
    ON CONFLICT (status_log_id) DO NOTHING`;
  return marked;
}

/** 占位：写得进去的才算占到。返回占到的编号 */
async function claim(ids: string[], now: Date): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.$queryRaw<Array<{ status_log_id: string }>>`
    INSERT INTO push_status_log_marks (status_log_id, handled_at)
    SELECT x, ${utc(now)} FROM unnest(${ids}::text[]) AS t(x)
    ON CONFLICT (status_log_id) DO NOTHING
    RETURNING status_log_id`;
  return new Set(rows.map((row) => row.status_log_id));
}

/** 清掉处理了 7 天以上的；对应的状态记录还在 24 小时窗口里（或者发生时间在未来）的不清，去重不受影响 */
async function cleanOldMarks(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - SHIPMENT_PUSH_KEEP_MS);
  const since = new Date(now.getTime() - SHIPMENT_PUSH_WINDOW_MS);
  return prisma.$executeRaw`
    DELETE FROM push_status_log_marks m
    WHERE m.handled_at < ${utc(cutoff)} AND m.status_log_id <> ${SHIPMENT_PUSH_STARTED_ROW}
      AND NOT EXISTS (SELECT 1 FROM status_logs l WHERE l.id = m.status_log_id AND l.changed_at > ${utc(since)})`;
}

/** 这批还没处理过的状态记录里，哪些该推（通知页同一份口径）；不在返回里的就是不该推的 */
async function pickNotifiable(ids: string[], now: Date): Promise<Candidate[]> {
  const since = now.getTime() - SHIPMENT_PUSH_WINDOW_MS;
  const logs = await prisma.statusLog.findMany({
    where: { id: { in: ids }, internalCorrection: false, toStatus: { in: NOTIFICATION_STATUSES }, shipment: { order: NOTIFIABLE_ORDER } },
    // 只取要用的：运单号、父单号、货主。不取备注、下一站、操作人、柜号、品名、客户名字
    select: {
      id: true, companyId: true, toStatus: true, changedAt: true,
      shipment: { select: { companyId: true, trackingNo: true, parentTrackingNo: true, order: { select: { companyId: true, clientId: true } } } },
    },
  });
  const picked: Candidate[] = logs
    // 记录、运单、订单必须是同一家公司的；时间再核一遍
    .filter((log) => log.shipment.companyId === log.companyId && log.shipment.order.companyId === log.companyId && !!log.shipment.order.clientId
      && log.changedAt.getTime() > since && log.changedAt.getTime() <= now.getTime())
    .map((log) => ({
      id: log.id, companyId: log.companyId, clientId: log.shipment.order.clientId, trackingNo: log.shipment.trackingNo,
      parentTrackingNo: log.shipment.parentTrackingNo, toStatus: log.toStatus, changedAt: log.changedAt,
    }));

  // 父单同一步去重：子单（同一家公司、同一位客户、订单同样算数）有过这一步的，父单这一步不推
  const parents = picked.filter((c) => c.parentTrackingNo === null);
  if (parents.length === 0) return picked;
  const children = await prisma.shipment.findMany({
    where: { parentTrackingNo: { in: [...new Set(parents.map((c) => c.trackingNo))] }, order: NOTIFIABLE_ORDER },
    select: {
      companyId: true, parentTrackingNo: true,
      order: { select: { companyId: true, clientId: true } },
      statusLogs: { where: { internalCorrection: false, toStatus: { in: NOTIFICATION_STATUSES } }, distinct: ["toStatus", "companyId"], select: { toStatus: true, companyId: true } },
    },
  });
  const owner = (companyId: string, clientId: string) => `${companyId}\u0000${clientId}`;
  const byOwner = new Map<string, Array<{ parentTrackingNo: string | null; statusLogs: Array<{ toStatus: string }> }>>();
  for (const child of children) {
    if (child.order.companyId !== child.companyId) continue;
    const key = owner(child.companyId, child.order.clientId);
    const list = byOwner.get(key) ?? [];
    list.push({ parentTrackingNo: child.parentTrackingNo, statusLogs: child.statusLogs.filter((log) => log.companyId === child.companyId) });
    byOwner.set(key, list);
  }
  const covered = new Set<string>();
  for (const [key, list] of byOwner) {
    for (const step of stepsCoveredByChildren(list)) {
      for (const parentNo of step.parentTrackingNos) covered.add(`${key}\u0000${parentNo}\u0000${step.toStatus}`);
    }
  }
  return picked.filter((c) => c.parentTrackingNo !== null || !covered.has(`${owner(c.companyId, c.clientId)}\u0000${c.trackingNo}\u0000${c.toStatus}`));
}

async function check(now: Date, forceClean: boolean): Promise<ShipmentPushCheckResult> {
  const started = await prisma.pushStatusLogMark.findUnique({ where: { statusLogId: SHIPMENT_PUSH_STARTED_ROW }, select: { statusLogId: true } });
  if (!started) {
    const handled = await baseline(now);
    logger.info("货物状态推送：开始接管，库里已有的记录只记不推", { module: "push", handled });
    return result("baseline", { handled });
  }

  const since = new Date(now.getTime() - SHIPMENT_PUSH_WINDOW_MS);
  const fresh = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT l.id FROM status_logs l
    WHERE l.changed_at > ${utc(since)} AND l.changed_at <= ${utc(now)} AND l.to_status IN (${statusList()})
      AND NOT EXISTS (SELECT 1 FROM push_status_log_marks m WHERE m.status_log_id = l.id)
    ORDER BY l.changed_at ASC, l.id ASC
    LIMIT ${SHIPMENT_PUSH_BATCH}`;
  let out = result("normal");
  if (fresh.length > 0) {
    const ids = fresh.map((row) => row.id);
    const order = new Map(ids.map((id, index) => [id, index]));
    const notifiable = (await pickNotifiable(ids, now)).sort((a, b) => order.get(a.id)! - order.get(b.id)!);

    // 按客户分组；这一次发不完的客户整位留给下一次（不占位，下一分钟还会被找出来）
    const groups = new Map<string, Candidate[]>();
    for (const c of notifiable) {
      const key = `${c.companyId}\u0000${c.clientId}`;
      const list = groups.get(key) ?? [];
      list.push(c);
      groups.set(key, list);
    }
    const deferredIds = new Set<string>();
    let planned = 0;
    for (const list of groups.values()) {
      const cost = list.length > SHIPMENT_PUSH_MERGE_OVER ? 1 : list.length;
      if (planned > 0 && planned + cost > SHIPMENT_PUSH_MAX_MESSAGES) for (const c of list) deferredIds.add(c.id);
      else planned += cost;
    }

    // 正文写哪个号，占位之前先查好（查不出来就照旧写 trackingNo，不影响占位和发送）
    const displayNos = await displayNosForPush(notifiable.filter((c) => !deferredIds.has(c.id)));
    if (stopping) return result("stopped");
    // 先占位（不该推的也占），占到了才发
    const claimed = await claim(ids.filter((id) => !deferredIds.has(id)), now);
    let messages = 0;
    let merged = 0;
    let clients = 0;
    for (const list of groups.values()) {
      const mine = list.filter((c) => claimed.has(c.id));
      if (mine.length === 0) continue;
      clients++;
      const { companyId, clientId } = mine[0];
      if (mine.length > SHIPMENT_PUSH_MERGE_OVER) {
        sendPushToClient({ companyId, clientId, category: "shipmentStatus", ...buildShipmentSummaryPush(mine.length) });
        messages++;
        merged++;
        continue;
      }
      for (const c of mine) {
        const message = buildShipmentStepPush(c.trackingNo, c.parentTrackingNo, c.toStatus, displayNos.get(c.trackingNo));
        if (!message) continue;
        sendPushToClient({ companyId, clientId, category: "shipmentStatus", ...message });
        messages++;
      }
    }
    out = result("normal", { handled: claimed.size, messages, merged, clients, deferred: deferredIds.size });
    // 只记条数：不记运单号、标题、正文
    if (claimed.size > 0 || deferredIds.size > 0) logger.info("货物状态推送检查", { module: "push", handled: out.handled, messages, merged, clients, deferred: out.deferred });
  }

  if (forceClean || now.getTime() - lastCleanAt >= SHIPMENT_PUSH_CLEAN_EVERY_MS) {
    try {
      const removed = await cleanOldMarks(now);
      lastCleanAt = now.getTime();
      if (removed > 0) logger.info("货物状态推送：清掉过期的处理记录", { module: "push", removed });
    } catch (e) {
      logger.warn("货物状态推送：清过期的处理记录时出错，下次再清", { module: "push", error: errorCode(e) });
    }
  }
  return out;
}

/**
 * 检查一次。**从不抛错**：出错记一条日志，返回 mode = "error"，下一次照常。上一次还没跑完时直接返回 busy，不重叠。
 * 定时器每分钟调一次；测试和验收里可以直接调它手动触发一次。
 * testOptions 只许测试用（NODE_ENV=test）：now 假装现在是某个时刻；allowOverlap 模拟两个后台同时在跑；forceClean 这一次一定清过期的。
 */
export async function runShipmentStatusPushOnce(testOptions?: { now?: Date; allowOverlap?: boolean; forceClean?: boolean }): Promise<ShipmentPushCheckResult> {
  try {
    if (testOptions) assertPushTestOnly("runShipmentStatusPushOnce 的测试参数");
    if (!shipmentStatusPushEnabled()) {
      await pauseShipmentStatusPush();
      return result("off");
    }
    if (stopping) return result("stopped");
    if (active > 0 && !testOptions?.allowOverlap) return result("busy");
    active++;
    try {
      return await check(testOptions?.now ?? new Date(), testOptions?.forceClean === true);
    } finally {
      active--;
    }
  } catch (e) {
    try { logger.warn("货物状态推送检查出错，下一次再来", { module: "push", error: errorCode(e) }); } catch { /* 连日志都记不下也不能往外抛 */ }
    return result("error");
  }
}

let firstTimer: NodeJS.Timeout | null = null;
let timer: NodeJS.Timeout | null = null;
let inFlight: Promise<unknown> | null = null;

/** 后台启动时调一次（main.ts）：15 秒后第一次检查，之后每分钟一次。配置关着就不启动，并记下「已关」 */
export function startShipmentStatusPushScheduler(): void {
  if (timer || firstTimer) return;
  stopping = false;
  if (!shipmentStatusPushEnabled()) {
    logger.info(`货物状态推送的定时检查已关闭（${SHIPMENT_PUSH_ENV}=off），不检查也不发`, { module: "push" });
    void pauseShipmentStatusPush();
    return;
  }
  const run = () => {
    if (stopping || inFlight) return;
    const job: Promise<unknown> = runShipmentStatusPushOnce().finally(() => { if (inFlight === job) inFlight = null; });
    inFlight = job;
  };
  firstTimer = setTimeout(() => { firstTimer = null; run(); }, SHIPMENT_PUSH_FIRST_DELAY_MS);
  firstTimer.unref();
  timer = setInterval(run, SHIPMENT_PUSH_INTERVAL_MS);
  timer.unref();
  logger.info("货物状态推送的定时检查已启动（每分钟一次）", { module: "push" });
}

/**
 * 后台正常关闭时调（main.ts 的 SIGINT / SIGTERM）：不再开新的检查；正在跑的那一次最多等 waitMs 毫秒让它收尾
 * （它在占位之前会看一眼「正在关」，看到就不占位、不发）。
 */
export async function stopShipmentStatusPushScheduler(waitMs = 3000): Promise<void> {
  stopping = true;
  if (firstTimer) { clearTimeout(firstTimer); firstTimer = null; }
  if (timer) { clearInterval(timer); timer = null; }
  const job = inFlight;
  if (!job) return;
  let waitTimer: NodeJS.Timeout | undefined;
  await Promise.race([
    job.catch(() => undefined),
    new Promise<void>((resolve) => { waitTimer = setTimeout(resolve, waitMs); }),
  ]);
  if (waitTimer) clearTimeout(waitTimer);
}

/** 只给测试用：回到刚加载时的样子（没在关、下一次检查会清过期的） */
export function resetShipmentStatusPushForTest(): void {
  assertPushTestOnly("resetShipmentStatusPushForTest");
  stopping = false;
  lastCleanAt = 0;
}
