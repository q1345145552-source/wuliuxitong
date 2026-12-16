import { prisma } from "../../db/prisma";
import { logger } from "../core/logger";
import { realtimeHub } from "../realtime/hub";
import { remindExpiringQuotes } from "./push";
import { changeQuote } from "./quotes";

// 扫描只挑候选，拿到询价锁后重新检查状态和有效期，提交成功才通知。
export async function runQuoteExpiryOnce(now = new Date(), limit = 200) {
  const rows = await prisma.sourcingQuote.findMany({
    where: { status: "pending", expiresAt: { lte: now } }, orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    select: { id: true, companyId: true, clientId: true }, take: limit,
  });
  let count = 0;
  for (const { id, companyId, clientId } of rows) {
    try {
      const changed = await changeQuote({ companyId, userId: clientId, role: "system" }, "expire", { id }, now);
      if (!changed) continue;
      count++;
      realtimeHub.publish({ companyId, topic: "sourcing", actor: { userId: "system", role: "admin", agentId: null }, clientIds: [clientId] });
    } catch (e) {
      logger.warn("货源报价单失效处理失败", { id, error: String(e) });
    }
  }
  try { await remindExpiringQuotes(now); }
  catch { logger.warn("货源报价单到期提醒扫描失败，下次重试", { module: "sourcing" }); }
  return count;
}

let timer: NodeJS.Timeout | undefined;
let running: Promise<void> | undefined;
export function startQuoteExpiryScheduler() {
  if (timer || process.env.SOURCING_QUOTE_EXPIRY === "off") return;
  const tick = () => {
    if (running) return;
    running = runQuoteExpiryOnce().then(() => undefined)
      .catch(e => { logger.warn("货源报价单失效扫描失败", { error: String(e) }); })
      .finally(() => { running = undefined; });
  };
  timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
}

export async function stopQuoteExpiryScheduler() {
  clearInterval(timer);
  timer = undefined;
  await running;
}
