/**
 * 尾货询单超时扫描（2026-12-14，尾货清仓第 72 轮）：后台进程里每分钟扫一次（照货物状态推送那一轮 shipment-status-push.ts 的定时写法），
 * 把冻结到期时间已过、状态还是 open / following / billed 的询单真的改成 expired、记超时时间、写一条系统提示（inquiries.ts 的 runInquiryExpiryOnce）。
 *
 * 不靠它也对：读的时候就按到期时间算（不算冻结、显示已超时、不能再发），它只是把状态落到库里、写系统提示、通知在线页面。
 * 重复扫、重启、两个进程同时扫都不会重复写：每张在商品锁 + 询单锁里重读，状态已经不是进行中就什么都不做。
 * 开关 CLEARANCE_INQUIRY_EXPIRY=off 整个关掉（默认开）；它出任何错都自己接住，不影响别的功能。
 * 第 73 轮起同一次扫描先扫采购账单（bills.ts 的 runBillExpiryOnce：确认截止时间已过、还是待确认的改成已失效），再扫询单。
 * 第 77 轮起最后再做尾货推送（push.ts 的 runClearancePushOnce：冻结还剩 2 小时的提醒、上新合并推送）；关掉这个扫描，这两样推送也不发。
 */
import { logger } from "../core/logger";
import { runBillExpiryOnce } from "./bills";
import { runInquiryExpiryOnce } from "./inquiries";
import { runClearancePushOnce } from "./push";

export const INQUIRY_EXPIRY_ENV = "CLEARANCE_INQUIRY_EXPIRY";
export const INQUIRY_EXPIRY_INTERVAL_MS = 60_000;
export const INQUIRY_EXPIRY_FIRST_DELAY_MS = 20_000;

let firstTimer: NodeJS.Timeout | null = null;
let timer: NodeJS.Timeout | null = null;
let inFlight: Promise<unknown> | null = null;
let stopping = false;

export function inquiryExpiryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[INQUIRY_EXPIRY_ENV] ?? "").trim().toLowerCase() !== "off";
}

/** 扫一次。**从不抛错**：出错记一条日志，返回 -1，下一分钟照常 */
export async function runInquiryExpiryTick(now: Date = new Date()): Promise<number> {
  try {
    const bills = await runBillExpiryOnce(now);
    if (bills > 0) logger.info("尾货采购账单失效扫描", { module: "clearance", expired: bills });
    const n = await runInquiryExpiryOnce(now);
    if (n > 0) logger.info("尾货询单超时扫描", { module: "clearance", expired: n });
    // 第 77 轮：同一次扫描里再做尾货推送（冻结还剩 2 小时的提醒、上新合并推送）。它自己接住所有错，不影响上面两步
    await runClearancePushOnce(now);
    return n + bills;
  } catch (e) {
    try { logger.warn("尾货询单超时扫描出错，下一分钟再来", { module: "clearance", error: e instanceof Error ? e.message : String(e) }); } catch { /* 连日志都记不下也不能往外抛 */ }
    return -1;
  }
}

/** 后台启动时调一次（main.ts）：20 秒后第一次，之后每分钟一次。上一次还没跑完就跳过这一次，不重叠 */
export function startInquiryExpiryScheduler(): void {
  if (timer || firstTimer) return;
  stopping = false;
  if (!inquiryExpiryEnabled()) {
    logger.info(`尾货询单超时扫描已关闭（${INQUIRY_EXPIRY_ENV}=off）；读的时候照样按到期时间算`, { module: "clearance" });
    return;
  }
  const run = () => {
    if (stopping || inFlight) return;
    const job: Promise<unknown> = runInquiryExpiryTick().finally(() => { if (inFlight === job) inFlight = null; });
    inFlight = job;
  };
  firstTimer = setTimeout(() => { firstTimer = null; run(); }, INQUIRY_EXPIRY_FIRST_DELAY_MS);
  firstTimer.unref();
  timer = setInterval(run, INQUIRY_EXPIRY_INTERVAL_MS);
  timer.unref();
  logger.info("尾货询单超时扫描已启动（每分钟一次）", { module: "clearance" });
}

/** 后台正常关闭时调（main.ts 的 SIGINT / SIGTERM）：不再开新的；正在跑的那一次最多等 waitMs 毫秒 */
export async function stopInquiryExpiryScheduler(waitMs = 3000): Promise<void> {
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
