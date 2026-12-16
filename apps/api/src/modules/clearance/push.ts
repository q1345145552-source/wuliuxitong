/**
 * 尾货清仓的手机推送（2026-12-15，尾货清仓第 77 轮）。需求见 开发队列/需求定稿_尾货清仓.md、77_尾货推送和隐私政策.md。
 * 真正的发送一律交给 push-devices/send.ts 的 pushToClients（不等、不抛错；按手机登记的语言选泰语 / 英文；
 * 被封的、关了这一类的、登记后改过密码的手机都不给 —— 开关判断全在它那里，这里不另算）。
 *
 * 一、上新（分类 newArrivals，客户默认关）
 *   · 商品审核通过变成上架中时记一笔「待推送上新」（recordNewArrival，跟审核同一个事务）。卖完下架后因账单作废自动重新上架的不走审核，不记。
 *   · 每分钟的扫描（inquiry-expiry.ts）里：某家公司第一笔待推送出现满 1 小时、而且现在是泰国时间 9:00–20:00，
 *     就把这家公司到现在为止还没推的全部归进一批（一句 UPDATE … WHERE batch_id IS NULL RETURNING：先记再发，两个后台同时扫只有一个拿得到）。
 *     到点时在 9:00–20:00 之外的，留到下一个 9:00（那时一起合成一条）。
 *     这一批里还在上架中的：1 件写「上新：品名」点开进详情；多件纯尾货进尾货栏目，纯货源进货源栏目，混合进首页；0 件（都下架了）不推。
 *   · 收件人 = 本公司登记了手机、打开了上新开关的客户，按客户编号从小到大，每分钟最多 NEW_ARRIVAL_PER_SCAN 位、
 *     而且不超过发送排队的空位；发之前先把「发到哪一位了」记进这一批（带原值的条件更新，两个后台同时扫只有一个记得上），记上了才发。
 *     后台停在「记了还没发」之间的那几位不补（宁少不重）。一批 24 小时还没发完（一直在 9:00–20:00 之外不可能，留个保险）就算了。
 *
 * 二、询单和账单提醒（分类 chatReply，跟客服回复同一个开关，默认开）
 *   · 客服在询单对话里发了消息：同一位客户的同一张询单 60 秒内只推第一条（照 push-devices/chat-reply-push.ts 的做法，只记在内存里）；
 *   · 客服出了账单（请确认）；询单超时；询单被客服取消；账单被作废 —— 改动提交成功以后各推一条；
 *   · 冻结还剩 2 小时（每分钟扫描）：进行中（open / following）的询单每张只提醒一次；已出账单还没确认的写「账单还剩 2 小时就失效」，
 *     这张账单里的询单一并记成已提醒（每张询单只提醒一次）。记号存 clearance_push_marks（主键唯一，先占位、占到了才发）。
 *   · 点开进对应的询单对话 /m/clearance/inquiries/编号 或账单详情 /m/clearance/bills/编号。
 *
 * 推送里只有品名、账单号和固定的句子：不带消息原文、员工名字、作废 / 取消原因、价格。日志只记条数。
 * ⚠️ 这里出任何错都自己接住（记日志），不影响询单、账单本身的操作，也不影响同一次扫描里的别的事。
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { logger } from "../core/logger";
import { readPushChannels } from "../push-devices/config";
import { assertPushTestOnly, errorCode } from "../push-devices/message";
import { pushQueueRoom, pushToClients } from "../push-devices/send";
import type { Tx } from "./common";

/* ══════════════════════════ 常量 ══════════════════════════ */

/** 第一笔待推送的上新出现后等多久合成一条 */
export const NEW_ARRIVAL_MERGE_MS = 60 * 60_000;
/** 只在泰国时间这几个钟点之间发上新：[9:00, 20:00) */
export const NEW_ARRIVAL_HOURS = { from: 9, to: 20 } as const;
/** 泰国时间 = UTC + 7（泰国没有夏令时） */
const THAI_OFFSET_MS = 7 * 60 * 60_000;
/** 一次扫描最多给多少位客户发上新；多的下一分钟接着发 */
export const NEW_ARRIVAL_PER_SCAN = 150;
/** 发送排队至少留这么多空位给货物状态、客服回复这些别的推送 */
export const NEW_ARRIVAL_QUEUE_RESERVE = 100;
/** 一批多久还没发完就不发了 */
export const NEW_ARRIVAL_BATCH_GIVE_UP_MS = 24 * 60 * 60_000;
/** 冻结 / 确认期限还剩多久时提醒 */
export const FREEZE_REMIND_MS = 2 * 60 * 60_000;
/** 一次扫描最多提醒几张 */
export const REMIND_PER_SCAN = 200;
/** 询单对话里客服的消息：同一位客户的同一张询单多久最多推一次 */
export const INQUIRY_REPLY_PUSH_WINDOW_MS = 60_000;
const INQUIRY_REPLY_MEMORY_MAX = 5000;

const TITLE = { th: "Double H · สินค้าโละสต็อก", en: "Double H · Clearance" } as const;

export const CLEARANCE_PATH = "/m/clearance";
export const clearanceProductPushPath = (id: string) => `/m/clearance/products/${encodeURIComponent(id)}`;
export const clearanceInquiryPushPath = (id: string) => `/m/clearance/inquiries/${encodeURIComponent(id)}`;
export const clearanceBillPushPath = (id: string) => `/m/clearance/bills/${encodeURIComponent(id)}`;

/* ══════════════════════════ 文字（只算不发） ══════════════════════════ */

export type ClearancePushMessage = { th: { title: string; body: string }; en: { title: string; body: string }; path: string };
const msg = (th: string, en: string, path: string): ClearancePushMessage => ({ th: { title: TITLE.th, body: th }, en: { title: TITLE.en, body: en }, path });

/** 单件进详情，同类多件进栏目，混合批次进首页。 */
export function buildNewArrivalPush(count: number, p: { id: string; name: string } | null, sourcingCount = 0): ClearancePushMessage {
  if (sourcingCount > 0) {
    if (sourcingCount < count) return {
      th: { title: "Double H", body: `สินค้าใหม่ ${count} รายการ` },
      en: { title: "Double H", body: `${count} new items` }, path: "/m",
    };
    const single = count === 1 && p;
    // 品名由员工填写，意外夹带货币或汇率说明时只展示通用标题。
    const productName = p?.name;
    const showName = single && productName && !/฿|บาท|泰铢|泰銖|汇率|匯率|อัตราแลกเปลี่ยน|exchange\s*rate|baht|thb/i.test(productName);
    return {
      th: { title: "Double H · สินค้าตรงจากโรงงานจีน", body: showName ? `สินค้าใหม่: ${productName}` : `สินค้าตรงจากโรงงานจีนมาใหม่ ${count} รายการ` },
      en: { title: "Double H · Factory Direct", body: showName ? `New arrival: ${productName}` : single ? "New Factory Direct item" : `${count} new Factory Direct items` },
      path: single ? `/m/sourcing/products/${encodeURIComponent(single.id)}` : "/m/sourcing",
    };
  }
  if (count === 1 && p) return msg(`สินค้าใหม่: ${p.name}`, `New arrival: ${p.name}`, clearanceProductPushPath(p.id));
  return msg(`สินค้าโละสต็อกมาใหม่ ${count} รายการ`, `${count} new clearance items`, CLEARANCE_PATH);
}

export type InquiryPushKind = "reply" | "remind" | "expired" | "cancelled";
export type BillPushKind = "created" | "remind" | "voided";

/** 询单的提醒：点开进询单对话 */
export function buildInquiryPush(kind: InquiryPushKind, inquiryId: string, productName: string): ClearancePushMessage {
  const path = clearanceInquiryPushPath(inquiryId);
  switch (kind) {
    case "reply": return msg(`ฝ่ายบริการลูกค้าตอบกลับคำขอซื้อของคุณ: ${productName}`, `Customer service replied to your inquiry: ${productName}`, path);
    case "remind": return msg(`สินค้าที่กันไว้ให้จะหมดเวลาในอีก 2 ชั่วโมง: ${productName}`, `Your reserved goods will be released in 2 hours: ${productName}`, path);
    case "expired": return msg(`คำขอซื้อหมดเวลาแล้ว: ${productName}`, `Your inquiry has expired: ${productName}`, path);
    case "cancelled": return msg(`คำขอซื้อถูกยกเลิกแล้ว: ${productName}`, `Your inquiry was cancelled: ${productName}`, path);
  }
}

/** 账单的提醒：点开进账单详情 */
export function buildBillPush(kind: BillPushKind, billId: string, billNo: string): ClearancePushMessage {
  const path = clearanceBillPushPath(billId);
  switch (kind) {
    case "created": return msg(`ฝ่ายบริการลูกค้าออกบิล ${billNo} ให้แล้ว กรุณายืนยัน`, `Bill ${billNo} is ready. Please confirm it.`, path);
    case "remind": return msg(`บิล ${billNo} จะหมดอายุในอีก 2 ชั่วโมง กรุณายืนยัน`, `Bill ${billNo} expires in 2 hours. Please confirm it.`, path);
    case "voided": return msg(`บิล ${billNo} ถูกยกเลิกแล้ว`, `Bill ${billNo} has been voided.`, path);
  }
}

/** 泰国时间的钟点（0–23） */
export function thaiHour(now: Date): number {
  return new Date(now.getTime() + THAI_OFFSET_MS).getUTCHours();
}

/** 现在能不能发上新：泰国时间 9:00 到 20:00 之间（含 9:00，不含 20:00） */
export function inNewArrivalHours(now: Date): boolean {
  const h = thaiHour(now);
  return h >= NEW_ARRIVAL_HOURS.from && h < NEW_ARRIVAL_HOURS.to;
}

/* ══════════════════════════ 小工具 ══════════════════════════ */

/** 原生语句里跟 timestamp(3) 列比 / 写的时间：按 UTC 墙上时间传（跟 inquiries.ts 的 pgTs 一样），不受库的时区设置影响 */
export const pushTimestamp = (d: Date) => Prisma.sql`CAST(${d.toISOString().slice(0, 23)} AS timestamp(3))`;

/** 两家推送通道都没配置时什么都不查（发送那边本来也不发）；扫描里的「记成已处理」照常做，以后配置好了不补发旧的 */
function channelsOn(): boolean {
  try {
    const { fcm, apns } = readPushChannels();
    return !!(fcm.config || apns.config);
  } catch {
    return false;
  }
}

function warn(what: string, e: unknown): void {
  try { logger.warn(`尾货推送：${what}`, { module: "clearance", error: errorCode(e) }); } catch { /* 连日志都记不下也不能往外抛 */ }
}

function send(companyId: string, clientIds: string | readonly string[], category: "chatReply" | "newArrivals", m: ClearancePushMessage): void {
  pushToClients({ companyId, clientIds: typeof clientIds === "string" ? [clientIds] : clientIds, category, th: m.th, en: m.en, path: m.path });
}

/* ══════════════════════════ 询单、账单的即时提醒（改动提交以后调） ══════════════════════════ */

/** 查出询单的客户和品名再发。**不等、不抛错** */
function pushInquiry(kind: InquiryPushKind, inquiryId: string): void {
  if (!channelsOn()) return;
  void (async () => {
    const row = await prisma.clearanceInquiry.findUnique({
      where: { id: inquiryId }, select: { companyId: true, clientId: true, product: { select: { name: true } } },
    });
    if (!row) return;
    const p = row.product;
    send(row.companyId, row.clientId, "chatReply", buildInquiryPush(kind, inquiryId, p.name));
  })().catch((e) => warn("询单提醒没发出去", e));
}

/** 查出账单的客户和账单号再发。**不等、不抛错** */
function pushBill(kind: BillPushKind, billId: string): void {
  if (!channelsOn()) return;
  void (async () => {
    const row = await prisma.clearanceBill.findUnique({ where: { id: billId }, select: { companyId: true, clientId: true, billNo: true } });
    if (!row) return;
    send(row.companyId, row.clientId, "chatReply", buildBillPush(kind, billId, row.billNo));
  })().catch((e) => warn("账单提醒没发出去", e));
}

/** 两类对话各自保留窗口，互不挤占。 */
export function claimInquiryReply(history: Map<string, number>, opts: { companyId: string; clientId: string; inquiryId: string }, now: number): boolean {
  const { companyId, clientId, inquiryId } = opts;
  if (!companyId || !clientId || !inquiryId) return false;
  const key = `${companyId}\u0000${clientId}\u0000${inquiryId}`;
  const last = history.get(key);
  if (last !== undefined && now >= last && now - last < INQUIRY_REPLY_PUSH_WINDOW_MS) return false;
  if (last === undefined && history.size >= INQUIRY_REPLY_MEMORY_MAX) {
    for (const [k, at] of history) if (now - at >= INQUIRY_REPLY_PUSH_WINDOW_MS || now < at) history.delete(k);
    for (const k of history.keys()) { if (history.size < INQUIRY_REPLY_MEMORY_MAX) break; history.delete(k); }
  }
  history.set(key, now);
  return true;
}

/** 「公司 + 客户 + 询单」→ 上一次推的时刻 */
const lastReplyPushAt = new Map<string, number>();
let clock: () => number = Date.now;

/**
 * 客服（员工 / 管理员）在询单对话里发的一条消息已经存下来了：这张询单 60 秒内没推过就推一条。
 * 「看上一次」和「记下这一次」之间没有 await，两位客服同时发也只推一次（照 chat-reply-push.ts）。返回这一次有没有交给发送。
 */
export function notifyInquiryReply(opts: { companyId: string; clientId: string; inquiryId: string }): boolean {
  try {
    if (!claimInquiryReply(lastReplyPushAt, opts, clock())) return false;
    const { inquiryId } = opts;
    pushInquiry("reply", inquiryId);
    return true;
  } catch {
    return false;
  }
}

/** 询单被客服取消了（提交以后调） */
export function notifyInquiryCancelled(inquiryId: string): void {
  try { pushInquiry("cancelled", inquiryId); } catch { /* 不影响取消本身 */ }
}

/** 这几张询单超时了（每分钟扫描、提交询单顺手超时别人的、账单失效连带超时的，提交以后调） */
export function notifyInquiriesExpired(inquiryIds: readonly string[]): void {
  try { for (const id of inquiryIds) pushInquiry("expired", id); } catch { /* 不影响超时本身 */ }
}

/** 客服出了账单（提交以后调） */
export function notifyBillCreated(billId: string): void {
  try { pushBill("created", billId); } catch { /* 不影响出账单本身 */ }
}

/** 账单被作废了（真的改成作废、提交以后调） */
export function notifyBillVoided(billId: string): void {
  try { pushBill("voided", billId); } catch { /* 不影响作废本身 */ }
}

/* ══════════════════════════ 上新：记一笔 ══════════════════════════ */

/** 商品审核通过、变成上架中：记一笔待推送的上新（approveProduct 的事务里调，跟审核一起提交或一起回滚） */
export async function recordNewArrival(tx: Tx, companyId: string, productId: string, listedAt: Date, source: "clearance" | "sourcing" = "clearance"): Promise<void> {
  // 事件编号区分来源。保留旧 cna_ 编号和产品原始编号，两类产品即使同号也独立计数。
  const prefix = source === "sourcing" ? "sna_" : "cna_";
  await tx.clearanceNewArrival.create({ data: { id: `${prefix}${randomUUID()}`, companyId, productId, listedAt, createdAt: listedAt } });
}

/* ══════════════════════════ 每分钟扫描 ══════════════════════════ */

export type ClearancePushScanResult = {
  /** 这一次新归成的批数（含 0 件不推的） */
  batches: number;
  /** 这一次交给发送的上新推送条数（= 收件人数） */
  newArrivals: number;
  /** 这一次交给发送的「还剩 2 小时」提醒条数 */
  reminders: number;
};

/**
 * 把到点的待推送上新归成一批。返回新归成的批数。
 * 每家公司一句 SQL 做完「没推的归进这一批 + 数还在上架中的 + 建这一批」（一句就是一个整体，不会只做一半）：
 * 另一个后台同时在做的话，里面的 UPDATE 会等它提交，然后发现 batch_id 已经不是空的，一行都拿不到，也就不建批。
 */
async function claimNewArrivalBatches(now: Date): Promise<number> {
  if (!inNewArrivalHours(now)) return 0;
  const groups = await prisma.clearanceNewArrival.groupBy({ by: ["companyId"], where: { batchId: null }, _min: { listedAt: true } });
  let made = 0;
  for (const g of groups) {
    const first = g._min.listedAt;
    if (!first || first.getTime() + NEW_ARRIVAL_MERGE_MS > now.getTime()) continue;
    try {
      const batchId = `cnb_${randomUUID()}`;
      // 同一条语句认领两类事件并冻结件数。并发扫描若已失去到点的首笔，不能提前领走新来的下一批。
      const rows = await prisma.$queryRaw<Array<{ product_count: number }>>`
        WITH claimed AS (
          UPDATE clearance_new_arrivals SET batch_id = ${batchId}
          WHERE company_id = ${g.companyId} AND batch_id IS NULL AND listed_at <= ${pushTimestamp(now)}
            AND EXISTS (SELECT 1 FROM clearance_new_arrivals first_event
              WHERE first_event.company_id = ${g.companyId} AND first_event.batch_id IS NULL
                AND first_event.listed_at <= ${pushTimestamp(new Date(now.getTime() - NEW_ARRIVAL_MERGE_MS))})
          RETURNING product_id, left(id, 4) = 'sna_' AS sourcing
        ), live AS (
          SELECT p.id, p.name, false AS sourcing FROM clearance_products p
          WHERE p.id IN (SELECT product_id FROM claimed WHERE NOT sourcing)
            AND p.company_id = ${g.companyId} AND p.status = 'listed' AND p.deleted_at IS NULL
          UNION ALL
          SELECT p.id, p.name, true FROM sourcing_products p
          JOIN sourcing_factories f ON f.id = p.factory_id AND f.company_id = p.company_id AND f.deleted_at IS NULL
          JOIN sourcing_categories c ON c.id = p.category_id AND c.company_id = p.company_id AND c.deleted_at IS NULL
          WHERE p.id IN (SELECT product_id FROM claimed WHERE sourcing)
            AND p.company_id = ${g.companyId} AND p.status = 'listed' AND p.deleted_at IS NULL
        ), n AS (SELECT COUNT(*)::int AS c, (COUNT(*) FILTER (WHERE sourcing))::int AS sc FROM live),
        sourcing_batch AS (
          INSERT INTO sourcing_arrival_batches (batch_id, sourcing_count)
          SELECT ${batchId}, sc FROM n WHERE sc > 0
        )
        INSERT INTO clearance_new_arrival_batches (id, company_id, product_count, product_id, product_name, recipient_cursor, created_at, finished_at)
        SELECT ${batchId}, ${g.companyId}, n.c,
               CASE WHEN n.c = 1 THEN (SELECT id FROM live LIMIT 1) END,
               CASE WHEN n.c = 1 THEN (SELECT name FROM live LIMIT 1) END,
               NULL, ${pushTimestamp(now)}, CASE WHEN n.c = 0 THEN ${pushTimestamp(now)} END
        FROM n WHERE EXISTS (SELECT 1 FROM claimed)
        RETURNING product_count`;
      if (rows.length > 0) made++;
    } catch (e) {
      warn("上新归批出错，下一分钟再试", e);
    }
  }
  return made;
}

/** 给没发完的批次发一轮。返回这一次交给发送的条数 */
async function drainNewArrivalBatches(now: Date): Promise<number> {
  if (!inNewArrivalHours(now)) return 0;
  const batches = await prisma.clearanceNewArrivalBatch.findMany({
    where: { finishedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 20,
  });
  if (!batches.length) return 0;
  const counts = await prisma.sourcingArrivalBatch.findMany({
    where: { batchId: { in: batches.map(b => b.id) } }, select: { batchId: true, sourcingCount: true },
  });
  const sourcing = new Map(counts.map(row => [row.batchId, row.sourcingCount]));
  let sent = 0;
  for (const b of batches) {
    if (now.getTime() - b.createdAt.getTime() > NEW_ARRIVAL_BATCH_GIVE_UP_MS) {
      await prisma.clearanceNewArrivalBatch.updateMany({ where: { id: b.id, finishedAt: null }, data: { finishedAt: now } });
      continue;
    }
    const room = Math.min(NEW_ARRIVAL_PER_SCAN - sent, pushQueueRoom() - NEW_ARRIVAL_QUEUE_RESERVE);
    if (room <= 0) break;
    // 本公司登记了手机、打开了上新开关的客户（被封、改过密码这些由发送那边再核一遍）
    const recipients = await prisma.$queryRaw<Array<{ client_id: string }>>`
      SELECT DISTINCT d.client_id FROM push_devices d
      JOIN push_preferences p ON p.company_id = d.company_id AND p.client_id = d.client_id AND p.new_arrivals = true
      JOIN users u ON u.id = d.client_id AND u.company_id = d.company_id AND u.role = 'client'
      WHERE d.company_id = ${b.companyId} AND (${b.recipientCursor}::text IS NULL OR d.client_id > ${b.recipientCursor})
      ORDER BY d.client_id ASC
      LIMIT ${room}`;
    const done = recipients.length < room;
    const cursor = recipients.length > 0 ? recipients[recipients.length - 1].client_id : b.recipientCursor;
    // 先记「发到哪一位了」（带原值的条件更新：两个后台同时扫只有一个记得上），记上了才发
    const claimed = await prisma.clearanceNewArrivalBatch.updateMany({
      where: { id: b.id, finishedAt: null, recipientCursor: b.recipientCursor },
      data: { recipientCursor: cursor, ...(done ? { finishedAt: now } : {}) },
    });
    if (claimed.count !== 1 || recipients.length === 0) continue;
    const m = buildNewArrivalPush(b.productCount, b.productId && b.productName ? { id: b.productId, name: b.productName } : null, sourcing.get(b.id));
    send(b.companyId, recipients.map((r) => r.client_id), "newArrivals", m);
    sent += recipients.length;
  }
  return sent;
}

/** 占位：写得进去的才算占到。返回占到的记号 */
async function claimMarks(keys: string[], now: Date): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await prisma.$queryRaw<Array<{ mark_key: string }>>`
    INSERT INTO clearance_push_marks (mark_key, created_at)
    SELECT x, ${pushTimestamp(now)} FROM unnest(${keys}::text[]) AS t(x)
    ON CONFLICT (mark_key) DO NOTHING
    RETURNING mark_key`;
  return new Set(rows.map((r) => r.mark_key));
}

/** 冻结 / 确认期限还剩 2 小时的提醒。返回这一次交给发送的条数 */
async function remindExpiring(now: Date): Promise<number> {
  const until = new Date(now.getTime() + FREEZE_REMIND_MS);
  let sent = 0;

  // 已出账单、客户还没确认的：「账单还剩 2 小时就失效」，账单里的询单一并记成已提醒
  const bills = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT b.id FROM clearance_bills b
    WHERE b.status = 'pending' AND b.confirm_deadline > ${pushTimestamp(now)} AND b.confirm_deadline <= ${pushTimestamp(until)}
      AND NOT EXISTS (SELECT 1 FROM clearance_push_marks m WHERE m.mark_key = 'bill2h:' || b.id)
    ORDER BY b.confirm_deadline ASC, b.id ASC
    LIMIT ${REMIND_PER_SCAN}`;
  if (bills.length > 0) {
    const rows = await prisma.clearanceBill.findMany({
      where: { id: { in: bills.map((b) => b.id) } },
      select: { id: true, companyId: true, clientId: true, billNo: true, items: { select: { inquiryId: true } } },
    });
    for (const b of rows) {
      const inquiryKeys = b.items.map((i) => `inq2h:${i.inquiryId}`);
      const got = await claimMarks([`bill2h:${b.id}`, ...inquiryKeys], now);
      // 每张询单只提醒一次：账单里的询单都已经提醒过（跟进中时提醒过、出单时已经不到 2 小时）就不再提醒
      if (!got.has(`bill2h:${b.id}`) || !inquiryKeys.some((k) => got.has(k))) continue;
      send(b.companyId, b.clientId, "chatReply", buildBillPush("remind", b.id, b.billNo));
      sent++;
    }
  }

  // 进行中、还没出账单的询单：「冻结还剩 2 小时」
  const inquiries = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT i.id FROM clearance_inquiries i
    WHERE i.status IN ('open', 'following') AND i.frozen_until > ${pushTimestamp(now)} AND i.frozen_until <= ${pushTimestamp(until)}
      AND NOT EXISTS (SELECT 1 FROM clearance_push_marks m WHERE m.mark_key = 'inq2h:' || i.id)
    ORDER BY i.frozen_until ASC, i.id ASC
    LIMIT ${REMIND_PER_SCAN}`;
  if (inquiries.length > 0) {
    const got = await claimMarks(inquiries.map((i) => `inq2h:${i.id}`), now);
    const rows = await prisma.clearanceInquiry.findMany({
      where: { id: { in: inquiries.map((i) => i.id) } },
      select: { id: true, companyId: true, clientId: true, product: { select: { name: true } } },
      orderBy: [{ frozenUntil: "asc" }, { id: "asc" }],
    });
    for (const r of rows) {
      if (!got.has(`inq2h:${r.id}`)) continue;
      const p = r.product;
      send(r.companyId, r.clientId, "chatReply", buildInquiryPush("remind", r.id, p.name));
      sent++;
    }
  }
  return sent;
}

/**
 * 每分钟扫描的推送部分（inquiry-expiry.ts 在账单失效、询单超时之后调）。**从不抛错**：哪一步出错记一条日志，别的照做。
 * 测试里可以直接调它、给一个假的「现在」。
 */
export async function runClearancePushOnce(now: Date = new Date()): Promise<ClearancePushScanResult> {
  const out: ClearancePushScanResult = { batches: 0, newArrivals: 0, reminders: 0 };
  try { out.reminders = await remindExpiring(now); } catch (e) { warn("还剩 2 小时的提醒出错，下一分钟再来", e); }
  try { out.batches = await claimNewArrivalBatches(now); } catch (e) { warn("上新归批出错，下一分钟再来", e); }
  try { out.newArrivals = await drainNewArrivalBatches(now); } catch (e) { warn("上新发送出错，下一分钟再来", e); }
  if (out.batches > 0 || out.newArrivals > 0 || out.reminders > 0) {
    try { logger.info("尾货推送扫描", { module: "clearance", ...out }); } catch { /* 记不下不要紧 */ }
  }
  return out;
}

/* ══════════════════════════ 只给测试用 ══════════════════════════ */

/** 只给测试用：把「60 秒内推过哪张询单」清零（等于后台重启） */
export function resetInquiryReplyPushForTest(): void {
  assertPushTestOnly("resetInquiryReplyPushForTest");
  lastReplyPushAt.clear();
}

/** 只给测试用：换掉取时间的办法（给 null 换回真的） */
export function setInquiryReplyPushClockForTest(fn: (() => number) | null): void {
  assertPushTestOnly("setInquiryReplyPushClockForTest");
  clock = fn ?? Date.now;
}
