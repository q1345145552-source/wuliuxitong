/**
 * 尾货客户上传：给卖家的提醒（2026-12-18，第 99 轮留挂钩，第 102 轮接上手机推送）。
 *
 * 会触发的事件（都在数据库事务提交成功以后才调）：商品审核通过、商品被退回、改动通过、改动被退回、确认账单时生成了这位卖家的结算记录。
 *   · 先记一行日志（只记事件、条数和编号，不记品名、价格、买家）—— 第 99 轮原样保留；
 *   · 再推给卖家本人（pushToClients，收件人只有 event.sellerId 一位）。分类用「客服回复」chatReply（默认开），跟尾货询单 / 账单提醒同一个开关；
 *     卖家关了这个开关、没登记手机、两家推送通道都没配置的，pushToClients 自己就不发，这里不另算。
 *   · 文字只有固定句子 + 品名（卖家自己写的）或条数：不带退回原因、价格（卖家价 / 对外价）、买家、员工名字（照第 77 轮规矩）。
 *     品名在推的那一刻按商品编号现查（改动通过时查到的就是改动后的新品名）；查不到、或者商品已经不是这位卖家的，就不推。
 *   · 点开去哪：App 里没有卖家页面（上传和管理只在网站「我的尾货」），点开进 App 首页 /m；文字里提示去网站「我的尾货」看。
 *
 * ⚠️ 这里出任何错（查品名失败、发送函数抛错）都自己接住记日志，不影响审核、确认账单这些操作本身；调用方不用等、不用接。
 */
import { prisma } from "../../db/prisma";
import { logger } from "../core/logger";
import { assertPushTestOnly, errorCode } from "../push-devices/message";
import { pushToClients } from "../push-devices/send";

export type SellerEvent =
  | { kind: "product_approved" | "product_rejected"; companyId: string; sellerId: string; productId: string }
  | { kind: "revision_approved" | "revision_rejected"; companyId: string; sellerId: string; productId: string; revisionId: string }
  | { kind: "settlements_created"; companyId: string; sellerId: string; settlementIds: string[] };

/* ══════════════════════════ 文字（只算不发） ══════════════════════════ */

const TITLE = { th: "Double H · สินค้าโละสต็อก", en: "Double H · Clearance" } as const;
/** 点开进 App 首页：App 里没有卖家页面 */
export const SELLER_PUSH_PATH = "/m";
/** 网站「我的尾货」（第 101 轮网站上的泰文名） */
const SITE = { th: "เว็บไซต์ › สินค้าโละสต็อกของฉัน", en: "My clearance on the website" } as const;

export type SellerPushMessage = { th: { title: string; body: string }; en: { title: string; body: string }; path: string };
const msg = (th: string, en: string): SellerPushMessage => ({ th: { title: TITLE.th, body: th }, en: { title: TITLE.en, body: en }, path: SELLER_PUSH_PATH });

/** 商品 / 改动的四种：带品名；成交：只带条数（一条结算记录 = 账单里的一行） */
export function buildSellerPush(kind: SellerEvent["kind"], info: { productName?: string; count?: number }): SellerPushMessage {
  const name = info.productName ?? "";
  const n = info.count ?? 0;
  switch (kind) {
    case "product_approved": return msg(`สินค้าของคุณผ่านการตรวจสอบแล้ว: ${name} (ดูได้ที่${SITE.th})`, `Your item has been approved: ${name} (see ${SITE.en})`);
    case "product_rejected": return msg(`สินค้าของคุณถูกส่งกลับ กรุณาแก้ไขที่${SITE.th}: ${name}`, `Your item was returned. Please edit it in ${SITE.en}: ${name}`);
    case "revision_approved": return msg(`การแก้ไขสินค้าของคุณผ่านการตรวจสอบแล้ว: ${name} (ดูได้ที่${SITE.th})`, `Your changes have been approved: ${name} (see ${SITE.en})`);
    case "revision_rejected": return msg(`การแก้ไขสินค้าของคุณถูกส่งกลับ กรุณาแก้ไขที่${SITE.th}: ${name}`, `Your changes were returned. Please edit them in ${SITE.en}: ${name}`);
    case "settlements_created": return msg(
      `มีคำสั่งซื้อสินค้าโละสต็อกของคุณ ${n} รายการ (ดูได้ที่${SITE.th})`,
      `You have ${n} new clearance ${n === 1 ? "order" : "orders"} (see ${SITE.en})`,
    );
  }
}

/* ══════════════════════════ 发送 ══════════════════════════ */

type Sender = typeof pushToClients;
let sender: Sender = pushToClients;
const inFlight = new Set<Promise<void>>();

/** 测试用：拿到最近的几条（只在内存里，最多 50 条） */
const recent: SellerEvent[] = [];

function warn(what: string, e: unknown): void {
  try { logger.warn(`尾货卖家提醒：${what}`, { module: "clearance", error: errorCode(e) }); } catch { /* 连日志都记不下也不能往外抛 */ }
}

async function deliver(event: SellerEvent): Promise<void> {
  let m: SellerPushMessage;
  if (event.kind === "settlements_created") {
    if (event.settlementIds.length === 0) return;
    m = buildSellerPush(event.kind, { count: event.settlementIds.length });
  } else {
    const p = await prisma.clearanceProduct.findUnique({ where: { id: event.productId }, select: { name: true, companyId: true, sellerId: true } });
    // 商品已经没了、不是这家公司的、不是这位卖家的：不推
    if (!p || p.companyId !== event.companyId || p.sellerId !== event.sellerId) return;
    m = buildSellerPush(event.kind, { productName: p.name });
  }
  sender({ companyId: event.companyId, clientIds: [event.sellerId], category: "chatReply", th: m.th, en: m.en, path: m.path });
}

/** **不等、不抛错**：记日志 → 在后面查品名并推给卖家本人 */
export function notifySeller(event: SellerEvent): void {
  try {
    recent.push(event);
    if (recent.length > 50) recent.shift();
    logger.info("尾货卖家提醒", {
      module: "clearance",
      kind: event.kind,
      sellerId: event.sellerId,
      ...("settlementIds" in event ? { count: event.settlementIds.length } : { productId: event.productId }),
    });
  } catch {
    /* 日志出错不影响主流程 */
  }
  try {
    const job = Promise.resolve().then(() => deliver(event)).catch((e) => warn("推送没发出去", e));
    inFlight.add(job);
    void job.finally(() => inFlight.delete(job));
  } catch (e) {
    warn("推送没发出去", e);
  }
}

export function __recentSellerEventsForTest(): SellerEvent[] {
  return [...recent];
}

/** 只给测试用：把发送函数换成替身（给 null 换回真的 pushToClients） */
export function setSellerPushSenderForTest(fn: Sender | null): void {
  assertPushTestOnly("setSellerPushSenderForTest");
  sender = fn ?? pushToClients;
}

/** 只给测试用：等手头在查品名 / 交给发送的都做完 */
export async function waitForSellerPushForTest(): Promise<void> {
  assertPushTestOnly("waitForSellerPushForTest");
  while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
}
