/**
 * Double H App 手机推送：客服给客户回了消息，给这位客户的手机发一条「客服回复」推送（2026-12-12，手机推送第 54 轮）。
 *
 * 谁调：只有 cs-chat/routes.ts 的 POST /staff/chat/send —— 消息**已经存下来**之后调一次 notifyChatReplyPush。
 *   客户自己发的、撤回、被拒绝的发送（内容不对、客户不存在、发太快、存库失败）都走不到那一行，所以都不推。
 * 和浏览器系统通知（cs-chat/push.ts 的 notifyChatMessage）是并排的两套，各发各的：
 *   那一套没配 VAPID 时一开头就返回，所以这里不能写进它里面；它有没有配置、发没发成，都不影响这一条。
 *
 * 文字固定，不带消息原文、不带客服和客户的名字（发图片、带运单卡片的消息也是同一句）；点开进消息页 /m/messages。
 *
 * 60 秒限一次（CHAT_REPLY_PUSH_WINDOW_MS）：客服连着发好几条时，同一位客户 60 秒内只推第一条，窗口里后面的不推也不补。
 *   · 只记在后台内存里（按「公司 + 客户」记上一次推的时刻），后台重启清零 —— 重启后多推一条可以接受。
 *   · 「看上一次的时刻」和「记下这一次」之间没有任何 await：Node 一次只跑一段同步代码，两位员工同时给同一位客户发，
 *     后进来的那次一定看得到先进来的那次记下的时刻，只会推一次。
 *   · 记的是「决定推」的那一刻，不管后面发没发成（客户没登记手机、关了这一类、通道出错都算用掉这一次）：
 *     要不然就得等发送结果，等于让发推送拖着这里。
 *
 * 不拖累客服发消息：这里不查库、不等任何东西、从不抛错；真正的发送交给 send.ts 的 sendPushToClient（它自己不等、不抛错）。
 * 这个文件不写日志：发送那边的日志只有客户编号、类别和条数。
 */
import { assertPushTestOnly } from "./message";
import { sendPushToClient } from "./send";

/** 同一位客户多久最多推一次（毫秒） */
export const CHAT_REPLY_PUSH_WINDOW_MS = 60_000;
/** 内存里最多记多少位客户；到了就先把过期的清掉 */
export const CHAT_REPLY_PUSH_MEMORY_MAX = 5000;

const PUSH_TITLE = "Double H";
const MESSAGES_PATH = "/m/messages";

/** 这条推送的文字和点开后去的页面（固定的，只算不发） */
export function buildChatReplyPush(): { th: { title: string; body: string }; en: { title: string; body: string }; path: string } {
  return {
    th: { title: PUSH_TITLE, body: "ฝ่ายบริการลูกค้าตอบกลับคุณแล้ว" },
    en: { title: PUSH_TITLE, body: "Customer service has replied to you" },
    path: MESSAGES_PATH,
  };
}

/** 「公司 + 客户」→ 上一次推的时刻 */
const lastPushedAt = new Map<string, number>();
let clock: () => number = Date.now;

function forgetExpired(now: number): void {
  for (const [key, at] of lastPushedAt) {
    if (now - at >= CHAT_REPLY_PUSH_WINDOW_MS || now < at) lastPushedAt.delete(key);
  }
  // 清完还是满的（一分钟里真有这么多位客户被回复）：从最早记的开始丢，宁可多推一条也不让内存一直涨
  for (const key of lastPushedAt.keys()) {
    if (lastPushedAt.size < CHAT_REPLY_PUSH_MEMORY_MAX) break;
    lastPushedAt.delete(key);
  }
}

/**
 * 客服（员工 / 管理员）给这位客户发的一条消息已经存下来了：60 秒内没推过就推一条。
 * **不等、不抛错**；返回这一次有没有交给发送（true = 交了；false = 窗口里已经推过 / 参数不对 / 出错），调用的地方不用管它。
 */
export function notifyChatReplyPush(opts: { companyId: string; clientId: string }): boolean {
  try {
    const companyId = opts?.companyId;
    const clientId = opts?.clientId;
    if (typeof companyId !== "string" || !companyId || typeof clientId !== "string" || !clientId) return false;
    const key = `${companyId}\u0000${clientId}`;
    const now = clock();
    const last = lastPushedAt.get(key);
    // 电脑的钟被往回拨过（now < last）就当没推过，不然会一直不推
    if (last !== undefined && now >= last && now - last < CHAT_REPLY_PUSH_WINDOW_MS) return false;
    // 先记下再发：中间没有 await，同时进来的另一次一定看得到
    if (last === undefined && lastPushedAt.size >= CHAT_REPLY_PUSH_MEMORY_MAX) forgetExpired(now);
    lastPushedAt.set(key, now);
    sendPushToClient({ companyId, clientId, category: "chatReply", ...buildChatReplyPush() });
    return true;
  } catch {
    return false;
  }
}

/** 只给测试用：把「60 秒内推过谁」清零（等于后台重启） */
export function resetChatReplyPushForTest(): void {
  assertPushTestOnly("resetChatReplyPushForTest");
  lastPushedAt.clear();
}

/** 只给测试用：换掉取时间的办法（给 null 换回真的），用来不等 60 秒就验证「过了 60 秒再发又推一次」 */
export function setChatReplyPushClockForTest(fn: (() => number) | null): void {
  assertPushTestOnly("setChatReplyPushClockForTest");
  clock = fn ?? Date.now;
}

/** 只给测试用：内存里现在记着几位客户 */
export function chatReplyPushMemorySizeForTest(): number {
  assertPushTestOnly("chatReplyPushMemorySizeForTest");
  return lastPushedAt.size;
}
