/**
 * 尾货询单、冻结、询单对话（2026-12-14，尾货清仓第 72 轮）。需求见 开发队列/需求定稿_尾货清仓.md、72_后台尾货询单和冻结接口.md。
 *
 * 规矩：
 *   · 客户选数量提交询单 → 这部分数量马上冻结 24 小时（frozen_until = 现在 + 24h），别人选不了。可选数量 = 库存 − 冻结（products.ts 的 getFrozenQuantities）。
 *   · 数量：正整数、不小于起批量、不大于可选数量；可选数量小于起批量时只能等于可选数量（一次买走剩下的全部）。
 *   · 同一件商品、同一个客户同时只能有一张进行中（open / following / billed，冻结没到期）的询单。
 *   · 每张询单自带一个对话（clearance_inquiry_messages），尾货的聊天不进原来的客服消息（cs_conversations / cs_messages 一行都不碰）。
 *   · 所有客服（staff、admin，不需要尾货权限）都能接单；别人接了的也能再接，接单人换成最后接的那个。
 *     员工名字只给后台看：客户那边的消息一律没有名字，系统提示「某某接手了」在客户那边只有事件键 claimed（App 显示「客服已接手」）。
 *   · 客服可以延长一次 24 小时（已到期的不能延长）、随时取消（必须写原因，冻结马上解除）。
 *   · 超时：冻结到期时间已过、状态还是 open / following / billed 的，读的时候就当已超时（不算冻结、列表显示 expired、不能再发消息）；
 *     后台每分钟扫一次（inquiry-expiry.ts）真的改成 expired、记超时时间、写一条系统提示。重复扫、重启都不重复写（改状态带条件、在锁里判）。
 *
 * 排队（common.ts）：改询单状态 / 冻结的（提交、接单、延长、取消、超时）先拿商品锁 lockClearanceProduct 再拿询单锁 lockClearanceInquiry；
 *   发消息只拿询单锁。两个客户同时抢最后一批货：都在同一把商品锁上排队，拿到锁以后才数冻结、算可选数量，只有一个能成功。
 * 每个真的改了数据的操作在 audit_logs 写一条（resourceType = ClearanceInquiry，resourceId = 询单编号）：
 *   CREATE 提交、CLAIM 接单、EXTEND 延长、CANCEL 取消、EXPIRE 超时（actorId 记这张询单的客户、actorRole = system）、MESSAGE 发消息。
 *   标记已读只是挪「读到哪」的时间点，不写审计（页面每收到新消息就会标一次）。被拒的、没改动的不写。
 * 手机推送（第 77 轮，push.ts）：客服发消息、取消、超时，改动提交以后各推一条给客户（分类 chatReply）。
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { logger } from "../core/logger";
import { checkRateLimit, rateLimitKey } from "../core/rate-limit";
import { CS_IMAGE_PER_DAY, CS_IMAGE_PER_MINUTE, CS_SEND_PER_MINUTE, parseSendBody } from "../cs-chat/routes";
import { deleteImageFile, saveImageToDisk } from "../orders/image-storage";
import { realtimeHub } from "../realtime/hub";
import {
  AUDIT_INQUIRY, INQUIRY_ACTIVE_STATUSES, INQUIRY_STATUSES, MSG, QTY_MAX, isOneOf, lockClearanceInquiry, lockClearanceProduct, parseId,
  parsePaging, safeImageUrl, writeClearanceAudit, type ClearanceActor, type InquiryStatus, type Parsed, type Tx,
} from "./common";
import { getFrozenQuantities, getFrozenQuantity } from "./products";
import { sellerVisibilityWhere } from "./visibility";
import { notifyInquiriesExpired, notifyInquiryCancelled, notifyInquiryReply } from "./push";

/* ══════════════════════════ 常量和提示 ══════════════════════════ */

/** 冻结多久（提交时起算）；延长一次再加这么久 */
export const INQUIRY_FREEZE_MS = 24 * 60 * 60_000;
export const INQUIRY_EXTEND_MS = 24 * 60 * 60_000;
/** 客服列表：冻结剩不到这么久、还没出账单的排最前面 */
export const INQUIRY_URGENT_MS = 2 * 60 * 60_000;
export const CANCEL_REASON_MAX = 500;
/** 一个客户每分钟最多提交几张询单（防手拼请求刷单把货全冻住；正常用碰不到） */
export const INQUIRY_CREATE_PER_MINUTE = 20;
/** 对话一次取多少条；轮询往前多取的时间（照客服对话） */
export const INQUIRY_MESSAGES_PAGE = 50;
const POLL_OVERLAP_MS = 5000;
export const CLIENT_INQUIRY_PAGE_DEFAULT = 20;
export const CLIENT_INQUIRY_PAGE_MAX = 50;
export const STAFF_INQUIRY_PAGE_DEFAULT = 30;
export const STAFF_INQUIRY_PAGE_MAX = 100;
/** 超时扫描写进 close_reason 的字 */
export const EXPIRE_REASON = "冻结到期";

/** 系统提示的事件键（存在 system 消息的 content 里；页面按键翻成泰语 / 中文） */
export const INQUIRY_EVENTS = ["submitted", "claimed", "extended", "cancelled", "expired"] as const;
export type InquiryEvent = (typeof INQUIRY_EVENTS)[number];

export const INQUIRY_MSG = {
  notFound: "找不到这张询单",
  duplicate: "这件商品你已有进行中的询单",
  qtyInvalid: "数量必须是正整数",
  noneAvailable: "这件商品已经没有可选数量了",
  closed: "这张询单已结束",
  chatClosed: "这张询单已结束，只能查看消息，不能再发",
  extendOnce: "只能延长一次",
  extendExpired: "已到期的询单不能延长",
  cancelReason: "请填写取消原因",
  cancelReasonLong: `取消原因最多 ${CANCEL_REASON_MAX} 个字`,
  cancelBilled: "已出账单的询单要先作废账单，才能取消",
  refNotAllowed: "询单对话不能关联运单",
  tooFast: `提交得太快了，请稍等一会儿再提交（每分钟最多 ${INQUIRY_CREATE_PER_MINUTE} 张）`,
  badTime: "时间参数不对",
  badStatus: "状态筛选不对",
} as const;
export const belowMinMessage = (min: number) => `数量不能少于起批量 ${min}`;
export const overAvailableMessage = (available: number) => `数量不能超过可选数量 ${available}`;
export const mustTakeAllMessage = (available: number) => `剩下的不够起批量，只能一次买走剩下的全部 ${available}`;

/** 调用方 + 员工名字（员工发消息、接单时记下的名字，只给后台看；客户这一项是空的、也不会记） */
export type InquiryActor = ClearanceActor & { staffName: string };
type Side = "client" | "staff";

/* ══════════════════════════ 小工具 ══════════════════════════ */

const ACTIVE: readonly string[] = INQUIRY_ACTIVE_STATUSES;

/** 读的时候的状态：冻结到期时间已过、还是进行中的 = 已超时 */
export function effectiveInquiryStatus(row: { status: string; frozenUntil: Date }, now: Date): InquiryStatus {
  if (ACTIVE.includes(row.status) && row.frozenUntil.getTime() <= now.getTime()) return "expired";
  return isOneOf(INQUIRY_STATUSES, row.status) ? row.status : "expired";
}

/** 冻结还剩几秒（进行中的才有；已结束 / 已超时的是 null） */
export function frozenRemainingSec(row: { status: string; frozenUntil: Date }, now: Date): number | null {
  if (!ACTIVE.includes(effectiveInquiryStatus(row, now))) return null;
  return Math.max(0, Math.floor((row.frozenUntil.getTime() - now.getTime()) / 1000));
}

/**
 * 数量规矩（提交询单用；第 73 轮出账单改数量也照这个）：返回 null = 可以，否则是给人看的话。
 * 可选数量小于起批量时只能等于可选数量（一次买走剩下的全部）。
 */
export function checkInquiryQty(qty: number, minOrderQty: number, available: number): string | null {
  if (!Number.isInteger(qty) || qty <= 0) return INQUIRY_MSG.qtyInvalid;
  if (available <= 0) return INQUIRY_MSG.noneAvailable;
  if (available < minOrderQty) return qty === available ? null : mustTakeAllMessage(available);
  if (qty < minOrderQty) return belowMinMessage(minOrderQty);
  if (qty > available) return overAvailableMessage(available);
  return null;
}

/** 原生语句里跟 timestamp(3) 列比的时间：按 UTC 墙上时间传（Prisma 自己写 DateTime 也是 UTC），不受库的时区设置影响 */
function pgTs(d: Date): Prisma.Sql {
  return Prisma.sql`CAST(${d.toISOString().slice(0, 23)} AS timestamp(3))`;
}

const ACTIVE_SQL = Prisma.sql`('open', 'following', 'billed')`;

/** 解析 ISO 时间参数；空 = undefined，乱写 = null */
function parseTimeParam(raw: unknown): Date | undefined | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") return undefined;
  const d = new Date(String(raw).trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 通知在线页面「尾货变了」（每分钟扫描、提交询单顺手超时别人的询单时用；接口自己的改动由 server.ts 统一推） */
export function publishInquiryChange(companyId: string, clientIds: string[]): void {
  try {
    realtimeHub.publish({ companyId, topic: "clearance", actor: { userId: "system", role: "admin", agentId: null }, clientIds });
  } catch (e) {
    logger.warn("尾货询单：通知在线页面失败（不影响数据）", { module: "clearance", error: e instanceof Error ? e.message : String(e) });
  }
}

/* ══════════════════════════ 快照（审计用） ══════════════════════════ */

const SNAP_SELECT = {
  id: true, companyId: true, clientId: true, productId: true, qty: true, status: true, frozenUntil: true, extended: true,
  claimedBy: true, claimedAt: true, closedAt: true, closeReason: true, cancelledBy: true,
} as const;
type SnapRow = Prisma.ClearanceInquiryGetPayload<{ select: typeof SNAP_SELECT }>;

function snapshot(r: SnapRow): Record<string, unknown> {
  return {
    clientId: r.clientId, productId: r.productId, qty: r.qty, status: r.status, frozenUntil: r.frozenUntil.toISOString(), extended: r.extended,
    claimedBy: r.claimedBy, claimedAt: r.claimedAt ? r.claimedAt.toISOString() : null,
    closedAt: r.closedAt ? r.closedAt.toISOString() : null, closeReason: r.closeReason, cancelledBy: r.cancelledBy,
  };
}

/** 写一条系统提示。by = 谁做的（员工 / 管理员的名字只记给后台看）；null = 超时扫描 */
async function writeSystemMessage(tx: Tx, row: { id: string; companyId: string }, event: InquiryEvent, by: InquiryActor | null, at: Date): Promise<void> {
  await tx.clearanceInquiryMessage.create({
    data: {
      companyId: row.companyId,
      inquiryId: row.id,
      senderId: by ? by.userId : "system",
      senderRole: by ? by.role : "system",
      senderName: by && by.role !== "client" ? by.staffName || null : null,
      kind: "system",
      content: event,
      createdAt: at,
    },
  });
}

/* ══════════════════════════ 读请求 ══════════════════════════ */

/** 提交询单 { productId, qty }：数量必须是正整数（字符串、小数、0、负数都挡） */
export function parseInquiryCreate(body: unknown): Parsed<{ productId: string; qty: number }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const productId = parseId(b.productId);
  if (!productId) return { error: "缺少商品编号" };
  const qty = b.qty;
  if (typeof qty !== "number" || !Number.isInteger(qty) || qty <= 0) return { error: INQUIRY_MSG.qtyInvalid };
  if (qty > QTY_MAX) return { error: `数量最多 ${QTY_MAX}` };
  return { productId, qty };
}

export function parseInquiryIdOnly(body: unknown): Parsed<{ id: string }> {
  const id = parseId(((body ?? {}) as Record<string, unknown>).id);
  return id ? { id } : { error: "缺少询单编号" };
}

/** 取消 { id, reason }：原因必填（去掉首尾空格后不能空），最多 500 字 */
export function parseInquiryCancel(body: unknown): Parsed<{ id: string; reason: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少询单编号" };
  const reason = typeof b.reason === "string" ? b.reason.replace(/\r\n/g, "\n").trim() : "";
  if (!reason) return { error: INQUIRY_MSG.cancelReason };
  if ([...reason].length > CANCEL_REASON_MAX) return { error: INQUIRY_MSG.cancelReasonLong };
  return { id, reason };
}

/** 发消息 { id, content?, image? }：文字、图片的规矩和限制照客服对话（parseSendBody）；不能关联运单 */
export function parseInquirySend(body: unknown): Parsed<{ id: string; content: string | null; image: { mime: string; base64: string } | null }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少询单编号" };
  if (b.ref !== undefined && b.ref !== null) return { error: INQUIRY_MSG.refNotAllowed };
  const parsed = parseSendBody({ content: b.content, image: b.image as never });
  if ("error" in parsed) return parsed;
  return { id, content: parsed.content, image: parsed.image };
}

export type StaffStatusFilter = "active" | "all" | InquiryStatus;
const STAFF_FILTERS: readonly string[] = ["active", "all", ...INQUIRY_STATUSES];

export function parseStaffInquiryQuery(query: Record<string, string | undefined>): Parsed<{ status: StaffStatusFilter; page: number; pageSize: number }> {
  const raw = query.status === undefined || query.status === "" ? "active" : query.status;
  if (!STAFF_FILTERS.includes(raw)) return { error: INQUIRY_MSG.badStatus };
  return { status: raw as StaffStatusFilter, ...parsePaging(query, STAFF_INQUIRY_PAGE_DEFAULT, STAFF_INQUIRY_PAGE_MAX) };
}

/* ══════════════════════════ 给出去的样子（逐个字段列出，CLAUDE.md 第 31 条） ══════════════════════════ */

export interface ClientInquiryItem {
  id: string;
  productId: string;
  productName: string;
  mainImageUrl: string | null;
  qty: number;
  unit: string;
  status: InquiryStatus;
  frozenRemainingSec: number | null;
  unreadCount: number;
  createdAt: string;
  lastMessageAt: string | null;
}

export interface StaffInquiryItem extends ClientInquiryItem {
  /** 客户唛头（= 账号；客户名字不给） */
  clientMark: string;
  frozenUntil: string;
  extended: boolean;
  /** 谁在跟进（只给后台：员工 / 管理员都看得到是哪个同事，同客服对话） */
  handler: { id: string; name: string; isMe: boolean } | null;
  claimedAt: string | null;
  closedAt: string | null;
  closeReason: string | null;
  /**
   * 这件商品「现在」的标价、起批量、可选数量、状态（第 74 轮总控批准补上：询单工作台、出账单面板给所有客服看，不需要尾货权限）。
   * 可选数量 = 库存 − 全部冻结（含这张自己的），跟商品后台详情的 availableQty 一样；商品已删的 productStatus = "deleted"。
   * 只在客服这边，客户的询单一样都不多给（ClientInquiryItem 不变）。
   */
  unitPriceSatang: number;
  minOrderQty: number;
  availableQty: number;
  productStatus: string;
}

const ITEM_SELECT = {
  ...SNAP_SELECT, createdAt: true, lastMessageAt: true,
  product: {
    select: {
      name: true, unit: true,
      images: { select: { imagePath: true }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }], take: 1 },
    },
  },
} satisfies Prisma.ClearanceInquirySelect;

/** 客服那份多读商品的标价、起批量、库存、状态（客户那份还是 ITEM_SELECT，一个字段都不多读） */
const STAFF_ITEM_SELECT = {
  ...ITEM_SELECT,
  product: { select: { ...ITEM_SELECT.product.select, unitPriceSatang: true, minOrderQty: true, stock: true, status: true, deletedAt: true } },
} satisfies Prisma.ClearanceInquirySelect;

/** 每张询单的未读条数。客户：客服发的消息、账单卡片、员工操作和超时扫描写的系统提示；客服：客户发的普通消息 */
async function unreadCounts(ids: string[], side: Side): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = side === "client"
    ? await prisma.$queryRaw<Array<{ id: string; n: number }>>`
        SELECT m.inquiry_id AS id, COUNT(*)::int AS n
        FROM clearance_inquiry_messages m JOIN clearance_inquiries i ON i.id = m.inquiry_id
        WHERE m.inquiry_id = ANY(${ids}) AND m.sender_role <> 'client'
          AND (i.client_read_at IS NULL OR m.created_at > i.client_read_at)
        GROUP BY m.inquiry_id`
    : await prisma.$queryRaw<Array<{ id: string; n: number }>>`
        SELECT m.inquiry_id AS id, COUNT(*)::int AS n
        FROM clearance_inquiry_messages m JOIN clearance_inquiries i ON i.id = m.inquiry_id
        WHERE m.inquiry_id = ANY(${ids}) AND m.sender_role = 'client' AND m.kind = 'text'
          AND (i.staff_read_at IS NULL OR m.created_at > i.staff_read_at)
        GROUP BY m.inquiry_id`;
  return new Map(rows.map((r) => [r.id, Number(r.n)]));
}

/** 员工名字表（接单的人）。只给后台用 */
async function staffNames(companyId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { companyId, id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

/** 品名、主图、单位（p = 商品那一行；品名不是客户名字） */
function productPart(p: { name: string; unit: string; images: Array<{ imagePath: string }> }) {
  return { productName: p.name, mainImageUrl: safeImageUrl(p.images[0]?.imagePath), unit: p.unit };
}

async function loadClientItems(ids: string[], now: Date): Promise<ClientInquiryItem[]> {
  if (ids.length === 0) return [];
  const [rows, unread] = await Promise.all([
    prisma.clearanceInquiry.findMany({ where: { id: { in: ids } }, select: ITEM_SELECT }),
    unreadCounts(ids, "client"),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r).map((r) => ({
    id: r.id,
    productId: r.productId,
    ...productPart(r.product),
    qty: r.qty,
    status: effectiveInquiryStatus(r, now),
    frozenRemainingSec: frozenRemainingSec(r, now),
    unreadCount: unread.get(r.id) ?? 0,
    createdAt: r.createdAt.toISOString(),
    lastMessageAt: r.lastMessageAt ? r.lastMessageAt.toISOString() : null,
  }));
}

async function loadStaffItems(viewer: ClearanceActor, ids: string[], now: Date): Promise<StaffInquiryItem[]> {
  if (ids.length === 0) return [];
  const [rows, unread] = await Promise.all([
    prisma.clearanceInquiry.findMany({ where: { id: { in: ids }, companyId: viewer.companyId }, select: STAFF_ITEM_SELECT }),
    unreadCounts(ids, "staff"),
  ]);
  const [names, frozen] = await Promise.all([
    staffNames(viewer.companyId, rows.map((r) => r.claimedBy).filter((x): x is string => !!x)),
    getFrozenQuantities(prisma, viewer.companyId, rows.map((r) => r.productId), now),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r).map((r) => ({
    id: r.id,
    productId: r.productId,
    ...productPart(r.product),
    qty: r.qty,
    status: effectiveInquiryStatus(r, now),
    frozenRemainingSec: frozenRemainingSec(r, now),
    unreadCount: unread.get(r.id) ?? 0,
    createdAt: r.createdAt.toISOString(),
    lastMessageAt: r.lastMessageAt ? r.lastMessageAt.toISOString() : null,
    clientMark: r.clientId,
    frozenUntil: r.frozenUntil.toISOString(),
    extended: r.extended,
    handler: r.claimedBy ? { id: r.claimedBy, name: names.get(r.claimedBy) ?? "", isMe: r.claimedBy === viewer.userId } : null,
    claimedAt: r.claimedAt ? r.claimedAt.toISOString() : null,
    closedAt: r.closedAt ? r.closedAt.toISOString() : null,
    closeReason: r.closeReason,
    unitPriceSatang: r.product.unitPriceSatang,
    minOrderQty: r.product.minOrderQty,
    availableQty: Math.max(0, r.product.stock - (frozen.get(r.productId) ?? 0)),
    productStatus: r.product.deletedAt ? "deleted" : r.product.status,
  }));
}

/* ══════════════════════════ 客户：提交、列表 ══════════════════════════ */

export function inquiryCreateRateLimited(userId: string): boolean {
  return checkRateLimit(rateLimitKey(userId, "clearance-inquiry-create"), INQUIRY_CREATE_PER_MINUTE, 60_000);
}

/**
 * 提交询单。先拿商品锁（两个客户同时抢最后一批货在这里排队），拿到以后：
 *   ① 把这件商品上冻结已到期、还没被扫描改掉的询单真的改成 expired（不然它们会挡住「同一个客户只能一张」，也跟每分钟扫描写的一样）；
 *   ② 重读商品（上架中、没删、本公司），③ 查这个客户这件商品有没有进行中的，④ 数冻结、算可选数量、按规矩核数量；
 *   ⑤ 建询单（冻结到期 = 现在 + 24 小时）、写一条系统提示、写审计。
 */
export async function createInquiry(actor: InquiryActor, input: { productId: string; qty: number }): Promise<ClientInquiryItem> {
  const { id, expired } = await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, input.productId);
    const now = new Date();
    const expired = await expireDueForProduct(tx, actor.companyId, input.productId, now);
    const p = await tx.clearanceProduct.findFirst({
      // 第 99 轮：卖家账号停用的商品当没有
      where: { id: input.productId, companyId: actor.companyId, status: "listed", deletedAt: null, ...(await sellerVisibilityWhere(tx, actor.companyId)) },
      select: { id: true, name: true, stock: true, minOrderQty: true, sellerId: true },
    });
    if (!p) throw new BusinessError(MSG.productNotFound, 404, "NOT_FOUND");
    // 第 99 轮：卖家不能给自己上传的商品提交询单
    if (p.sellerId === actor.userId) throw new BusinessError(MSG.selfInquiry);
    const dup = await tx.clearanceInquiry.findFirst({
      where: { companyId: actor.companyId, clientId: actor.userId, productId: p.id, status: { in: [...INQUIRY_ACTIVE_STATUSES] }, frozenUntil: { gt: now } },
      select: { id: true },
    });
    if (dup) throw new BusinessError(INQUIRY_MSG.duplicate);
    const frozen = await getFrozenQuantity(tx, actor.companyId, p.id, now);
    const available = Math.max(0, p.stock - frozen);
    const issue = checkInquiryQty(input.qty, p.minOrderQty, available);
    if (issue) throw new BusinessError(issue);
    const row = await tx.clearanceInquiry.create({
      data: {
        companyId: actor.companyId, clientId: actor.userId, productId: p.id, qty: input.qty, status: "open",
        frozenUntil: new Date(now.getTime() + INQUIRY_FREEZE_MS), lastMessageAt: now, createdAt: now,
      },
      select: SNAP_SELECT,
    });
    await writeSystemMessage(tx, row, "submitted", actor, now);
    await writeClearanceAudit(tx, actor, {
      action: "CREATE", resourceType: AUDIT_INQUIRY, resourceId: row.id, before: null,
      after: { ...snapshot(row), availableBefore: available, minOrderQty: p.minOrderQty },
      remark: `提交询单「${p.name}」× ${input.qty}，冻结 24 小时`,
    });
    return { id: row.id, expired };
  }, { timeout: 30000, maxWait: 10000 });
  for (const e of expired) publishInquiryChange(e.companyId, [e.clientId]);
  // 第 77 轮：顺手超时的别人的询单，给那位客户推「询单已超时」（提交以后才推）
  notifyInquiriesExpired(expired.map((e) => e.inquiryId));
  return (await loadClientItems([id], new Date()))[0];
}

/** 客户自己的询单：进行中的在前，然后按提交时间从新到旧 */
export async function listClientInquiries(actor: ClearanceActor, paging: { page: number; pageSize: number }) {
  const now = new Date();
  const [total, idRows] = await Promise.all([
    prisma.clearanceInquiry.count({ where: { companyId: actor.companyId, clientId: actor.userId } }),
    prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM clearance_inquiries
      WHERE company_id = ${actor.companyId} AND client_id = ${actor.userId}
      ORDER BY CASE WHEN status IN ${ACTIVE_SQL} AND frozen_until > ${pgTs(now)} THEN 0 ELSE 1 END, created_at DESC, id DESC
      LIMIT ${paging.pageSize} OFFSET ${(paging.page - 1) * paging.pageSize}`,
  ]);
  const items = await loadClientItems(idRows.map((r) => r.id), now);
  return { items, page: paging.page, pageSize: paging.pageSize, total, serverTime: now.toISOString() };
}

/* ══════════════════════════ 客服：列表、数字 ══════════════════════════ */

function staffStatusWhere(status: StaffStatusFilter, now: Date): Prisma.Sql {
  const t = pgTs(now);
  switch (status) {
    case "all": return Prisma.sql`TRUE`;
    case "active": return Prisma.sql`status IN ${ACTIVE_SQL} AND frozen_until > ${t}`;
    case "open": case "following": case "billed": return Prisma.sql`status = ${status} AND frozen_until > ${t}`;
    case "expired": return Prisma.sql`(status = 'expired' OR (status IN ${ACTIVE_SQL} AND frozen_until <= ${t}))`;
    default: return Prisma.sql`status = ${status}`;
  }
}

/**
 * 客服的询单列表（本公司全部，按状态筛；默认进行中的）。排序：
 *   ① 冻结剩不到 2 小时、还没出账单（open / following）的最前面，快到期的在前；② 其他进行中的；③ 已结束的；
 *   ②③ 里按最近有动静（最新一条消息，没有就按提交时间）从新到旧。
 */
export async function listStaffInquiries(actor: ClearanceActor, q: { status: StaffStatusFilter; page: number; pageSize: number }) {
  const now = new Date();
  const t = pgTs(now);
  const urgentBefore = pgTs(new Date(now.getTime() + INQUIRY_URGENT_MS));
  const where = Prisma.sql`company_id = ${actor.companyId} AND ${staffStatusWhere(q.status, now)}`;
  const [countRows, idRows] = await Promise.all([
    prisma.$queryRaw<Array<{ n: number }>>`SELECT COUNT(*)::int AS n FROM clearance_inquiries WHERE ${where}`,
    prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM clearance_inquiries
      WHERE ${where}
      ORDER BY
        CASE
          WHEN status IN ('open', 'following') AND frozen_until > ${t} AND frozen_until <= ${urgentBefore} THEN 0
          WHEN status IN ${ACTIVE_SQL} AND frozen_until > ${t} THEN 1
          ELSE 2
        END,
        CASE WHEN status IN ('open', 'following') AND frozen_until > ${t} AND frozen_until <= ${urgentBefore} THEN frozen_until END ASC,
        COALESCE(last_message_at, created_at) DESC, id DESC
      LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
  ]);
  const items = await loadStaffItems(actor, idRows.map((r) => r.id), now);
  return { items, page: q.page, pageSize: q.pageSize, total: Number(countRows[0]?.n ?? 0), serverTime: now.toISOString() };
}

/**
 * 菜单上的数字（第 74 轮用）：待接单的询单 + 有客户未读消息的进行中询单（同一张两样都占只算一次）。
 * 另外分开给两样各自的数。都只算进行中（冻结没到期）的。
 */
export async function staffInquiryBadge(actor: ClearanceActor) {
  const now = new Date();
  const rows = await prisma.$queryRaw<Array<{ total: number; pending: number; unread: number }>>`
    SELECT COUNT(*) FILTER (WHERE x.status = 'open' OR x.has_unread)::int AS total,
           COUNT(*) FILTER (WHERE x.status = 'open')::int AS pending,
           COUNT(*) FILTER (WHERE x.has_unread)::int AS unread
    FROM (
      SELECT i.status, EXISTS (
        SELECT 1 FROM clearance_inquiry_messages m
        WHERE m.inquiry_id = i.id AND m.sender_role = 'client' AND m.kind = 'text'
          AND (i.staff_read_at IS NULL OR m.created_at > i.staff_read_at)
      ) AS has_unread
      FROM clearance_inquiries i
      WHERE i.company_id = ${actor.companyId} AND i.status IN ${ACTIVE_SQL} AND i.frozen_until > ${pgTs(now)}
    ) x`;
  const r = rows[0] ?? { total: 0, pending: 0, unread: 0 };
  return { count: Number(r.total), pendingClaim: Number(r.pending), withUnread: Number(r.unread), serverTime: now.toISOString() };
}

/* ══════════════════════════ 客服：接单、延长、取消 ══════════════════════════ */

/**
 * 改询单的共用骨架：先读出商品编号（不会变）→ 事务里先拿商品锁、再拿询单锁 → 重读这一行（本公司）→ 交给 fn 判和改。
 */
async function mutateInquiry(actor: InquiryActor, id: string, fn: (tx: Tx, row: SnapRow, now: Date) => Promise<void>): Promise<StaffInquiryItem> {
  const head = await prisma.clearanceInquiry.findFirst({ where: { id, companyId: actor.companyId }, select: { productId: true } });
  if (!head) throw new BusinessError(INQUIRY_MSG.notFound, 404, "NOT_FOUND");
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceProduct(tx, head.productId);
    await lockClearanceInquiry(tx, id);
    const now = new Date();
    const row = await tx.clearanceInquiry.findFirst({ where: { id, companyId: actor.companyId }, select: SNAP_SELECT });
    if (!row) throw new BusinessError(INQUIRY_MSG.notFound, 404, "NOT_FOUND");
    await fn(tx, row, now);
  }, { timeout: 30000, maxWait: 10000 });
  return (await loadStaffItems(actor, [id], new Date()))[0];
}

/** 接单：open → following，记谁接的；别人接了的也能再接（接单人换成最后接的这个）；自己已经在跟的再点一次什么都不改 */
export async function claimInquiry(actor: InquiryActor, id: string): Promise<StaffInquiryItem> {
  return mutateInquiry(actor, id, async (tx, row, now) => {
    if (!ACTIVE.includes(effectiveInquiryStatus(row, now))) throw new BusinessError(INQUIRY_MSG.closed);
    if (row.claimedBy === actor.userId && row.status !== "open") return;
    const after = await tx.clearanceInquiry.update({
      where: { id: row.id },
      data: { status: row.status === "open" ? "following" : row.status, claimedBy: actor.userId, claimedAt: now, lastMessageAt: now },
      select: SNAP_SELECT,
    });
    await writeSystemMessage(tx, row, "claimed", actor, now);
    await writeClearanceAudit(tx, actor, {
      action: "CLAIM", resourceType: AUDIT_INQUIRY, resourceId: row.id, before: snapshot(row), after: snapshot(after),
      remark: row.claimedBy ? "接手询单（换人跟进）" : "接单",
    });
  });
}

/** 延长：冻结到期时间加 24 小时，每张只能一次；已到期的不能延长 */
export async function extendInquiry(actor: InquiryActor, id: string): Promise<StaffInquiryItem> {
  return mutateInquiry(actor, id, async (tx, row, now) => {
    const eff = effectiveInquiryStatus(row, now);
    if (!ACTIVE.includes(eff)) throw new BusinessError(ACTIVE.includes(row.status) ? INQUIRY_MSG.extendExpired : INQUIRY_MSG.closed);
    if (row.extended) throw new BusinessError(INQUIRY_MSG.extendOnce);
    const after = await tx.clearanceInquiry.update({
      where: { id: row.id },
      data: { frozenUntil: new Date(row.frozenUntil.getTime() + INQUIRY_EXTEND_MS), extended: true, lastMessageAt: now },
      select: SNAP_SELECT,
    });
    await writeSystemMessage(tx, row, "extended", actor, now);
    await writeClearanceAudit(tx, actor, {
      action: "EXTEND", resourceType: AUDIT_INQUIRY, resourceId: row.id, before: snapshot(row), after: snapshot(after),
      remark: "冻结延长 24 小时",
    });
  });
}

/**
 * 取消：必须写原因；状态变成 cancelled，冻结马上解除（不再算冻结）。
 * 已出账单（billed）的先不让直接取消：账单还挂着这张询单，要先作废账单（第 73 轮的作废会把它退回跟进中）。
 */
export async function cancelInquiry(actor: InquiryActor, id: string, reason: string): Promise<StaffInquiryItem> {
  return mutateInquiry(actor, id, async (tx, row, now) => {
    if (!ACTIVE.includes(effectiveInquiryStatus(row, now))) throw new BusinessError(INQUIRY_MSG.closed);
    if (row.status === "billed") throw new BusinessError(INQUIRY_MSG.cancelBilled);
    const after = await tx.clearanceInquiry.update({
      where: { id: row.id },
      data: { status: "cancelled", closedAt: now, closeReason: reason, cancelledBy: actor.userId, lastMessageAt: now },
      select: SNAP_SELECT,
    });
    await writeSystemMessage(tx, row, "cancelled", actor, now);
    await writeClearanceAudit(tx, actor, {
      action: "CANCEL", resourceType: AUDIT_INQUIRY, resourceId: row.id, before: snapshot(row), after: snapshot(after),
      remark: `取消询单：${reason}`,
    });
  }).then((item) => {
    // 第 77 轮：取消提交成功（没成功的上面已经抛错，走不到这里）→ 给客户推「询单被取消」（不带取消原因）
    notifyInquiryCancelled(id);
    return item;
  });
}

/* ══════════════════════════ 超时 ══════════════════════════ */

/**
 * 把一张冻结已到期、还在进行中的询单改成 expired（记超时时间、写一条系统提示、写审计）。
 * 调用方必须已经在同一个事务里拿着这件商品的商品锁和这张询单的询单锁。没有变化（已经改过 / 还没到期 / 已结束）返回 null ——
 * 所以重复扫、两个地方同时扫都只写一次。审计的 actorId 记这张询单的客户（审计表的操作人连着账号表），actorRole = system。
 */
export async function expireInquiryLocked(tx: Tx, id: string, now: Date): Promise<{ companyId: string; clientId: string; inquiryId: string } | null> {
  const row = await tx.clearanceInquiry.findUnique({ where: { id }, select: SNAP_SELECT });
  if (!row || !ACTIVE.includes(row.status) || row.frozenUntil.getTime() > now.getTime()) return null;
  const after = await tx.clearanceInquiry.update({
    where: { id },
    data: { status: "expired", closedAt: now, closeReason: EXPIRE_REASON, lastMessageAt: now },
    select: SNAP_SELECT,
  });
  await writeSystemMessage(tx, row, "expired", null, now);
  await writeClearanceAudit(tx, { companyId: row.companyId, userId: row.clientId, role: "system" }, {
    action: "EXPIRE", resourceType: AUDIT_INQUIRY, resourceId: id, before: snapshot(row), after: snapshot(after),
    remark: "冻结到期，系统自动超时",
  });
  return { companyId: row.companyId, clientId: row.clientId, inquiryId: id };
}

/** 一件商品上冻结已到期、还没改状态的询单逐张改掉。调用方已经拿着这件商品的商品锁 */
async function expireDueForProduct(tx: Tx, companyId: string, productId: string, now: Date): Promise<Array<{ companyId: string; clientId: string; inquiryId: string }>> {
  const due = await tx.clearanceInquiry.findMany({
    where: { companyId, productId, status: { in: [...INQUIRY_ACTIVE_STATUSES] }, frozenUntil: { lte: now } },
    select: { id: true },
  });
  const out: Array<{ companyId: string; clientId: string; inquiryId: string }> = [];
  // 一个事务里锁好几张询单：按编号排好序再逐张拿（test-lock-order 第 6 项）
  for (const inquiryId of due.map((d) => d.id).sort()) {
    await lockClearanceInquiry(tx, inquiryId);
    const hit = await expireInquiryLocked(tx, inquiryId, now);
    if (hit) out.push(hit);
  }
  return out;
}

const byInquiryId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** 每分钟扫描一次（inquiry-expiry.ts 调）：全部公司里冻结已到期、还在进行中的，一张一个事务改掉。返回改了几张 */
export async function runInquiryExpiryOnce(now: Date = new Date(), limit = 200): Promise<number> {
  const due = await prisma.clearanceInquiry.findMany({
    where: { status: { in: [...INQUIRY_ACTIVE_STATUSES] }, frozenUntil: { lte: now } },
    select: { id: true, productId: true }, orderBy: [{ frozenUntil: "asc" }, { id: "asc" }], take: limit,
  });
  let n = 0;
  // 每张一个事务（不会同时拿两张），排序只是照 test-lock-order 第 6 项的规矩写在眼前
  for (const d of [...due].sort(byInquiryId)) {
    try {
      const hit = await prisma.$transaction(async (tx: Tx) => {
        await lockClearanceProduct(tx, d.productId);
        await lockClearanceInquiry(tx, d.id);
        return expireInquiryLocked(tx, d.id, now);
      }, { timeout: 30000, maxWait: 10000 });
      if (hit) { n++; publishInquiryChange(hit.companyId, [hit.clientId]); }
      // 第 77 轮：真的改成超时了 → 给这位客户推「询单已超时」
      if (hit) notifyInquiriesExpired([hit.inquiryId]);
    } catch (e) {
      logger.warn("尾货询单超时扫描：这一张没改成，下一分钟再试", { module: "clearance", inquiryId: d.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return n;
}

/* ══════════════════════════ 对话 ══════════════════════════ */

const MESSAGE_SELECT = {
  id: true, senderId: true, senderRole: true, senderName: true, kind: true, content: true, imagePath: true, billId: true, createdAt: true,
} as const;
type MessageRow = Prisma.ClearanceInquiryMessageGetPayload<{ select: typeof MESSAGE_SELECT }>;

/** 客户看到的一条：没有任何员工名字；系统提示只有事件键 */
export interface ClientInquiryMessage {
  id: string;
  kind: "text" | "bill" | "system";
  /** client = 客户自己发的；cs = 客服发的；system = 系统提示 */
  side: "client" | "cs" | "system";
  mine: boolean;
  content: string | null;
  imageUrl: string | null;
  billId: string | null;
  event: string | null;
  createdAt: string;
}

/** 后台看到的一条：多一个名字（客户发的是唛头，客服发的是那个同事的名字，系统提示是谁做的） */
export interface StaffInquiryMessage extends ClientInquiryMessage {
  senderLabel: string | null;
}

const kindOf = (k: string): ClientInquiryMessage["kind"] => (k === "bill" || k === "system" ? k : "text");

export function toClientInquiryMessage(m: MessageRow, viewerId: string): ClientInquiryMessage {
  const kind = kindOf(m.kind);
  const side = kind === "system" ? "system" : m.senderRole === "client" ? "client" : "cs";
  return {
    id: m.id,
    kind,
    side,
    mine: side === "client" && m.senderId === viewerId,
    content: kind === "system" ? null : m.content,
    imageUrl: kind === "text" ? safeImageUrl(m.imagePath) : null,
    billId: kind === "bill" ? m.billId : null,
    event: kind === "system" ? m.content : null,
    createdAt: m.createdAt.toISOString(),
  };
}

export function toStaffInquiryMessage(m: MessageRow, viewerId: string): StaffInquiryMessage {
  const base = toClientInquiryMessage(m, viewerId);
  const mine = m.senderId === viewerId && m.senderRole !== "client" && m.senderRole !== "system";
  let senderLabel: string | null;
  if (base.side === "client") senderLabel = m.senderId; // 唛头
  else if (base.side === "cs") senderLabel = m.senderName || null;
  else if (m.senderRole === "client") senderLabel = m.senderId; // 客户自己提交那条：唛头
  else senderLabel = m.senderRole === "staff" || m.senderRole === "admin" ? m.senderName || null : null;
  return { ...base, mine: base.side === "cs" ? mine : false, senderLabel };
}

async function findForViewer(actor: ClearanceActor, side: Side, id: string) {
  const row = await prisma.clearanceInquiry.findFirst({
    where: { id, companyId: actor.companyId, ...(side === "client" ? { clientId: actor.userId } : {}) },
    select: { id: true, clientReadAt: true, staffReadAt: true },
  });
  if (!row) throw new BusinessError(INQUIRY_MSG.notFound, 404, "NOT_FOUND");
  return row;
}

/**
 * 一张询单的消息：不带时间 = 最新 50 条；before = 更早的 50 条；since = 比它新的（往前多取 5 秒，页面按编号去重）。最新的在后。
 * 已结束的询单照样能看。另外带上这张询单（跟列表里一样的样子）和对方读到哪一刻（peerReadAt）。
 */
export async function listInquiryMessages(actor: ClearanceActor, side: Side, id: string, query: Record<string, string | undefined>) {
  const since = parseTimeParam(query.since);
  const before = parseTimeParam(query.before);
  if (since === null || before === null) throw new BusinessError(INQUIRY_MSG.badTime, 400, "VALIDATION_ERROR");
  const row = await findForViewer(actor, side, id);
  let rows: MessageRow[];
  let hasMore = false;
  if (since) {
    rows = await prisma.clearanceInquiryMessage.findMany({
      where: { inquiryId: id, createdAt: { gte: new Date(since.getTime() - POLL_OVERLAP_MS) } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 500, select: MESSAGE_SELECT,
    });
  } else {
    const desc = await prisma.clearanceInquiryMessage.findMany({
      where: { inquiryId: id, ...(before ? { createdAt: { lt: before } } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: INQUIRY_MESSAGES_PAGE + 1, select: MESSAGE_SELECT,
    });
    hasMore = desc.length > INQUIRY_MESSAGES_PAGE;
    rows = desc.slice(0, INQUIRY_MESSAGES_PAGE).reverse();
  }
  const now = new Date();
  if (side === "client") {
    return {
      inquiry: (await loadClientItems([id], now))[0],
      messages: rows.map((m) => toClientInquiryMessage(m, actor.userId)),
      hasMore,
      serverTime: now.toISOString(),
      peerReadAt: row.staffReadAt?.toISOString() ?? null,
    };
  }
  return {
    inquiry: (await loadStaffItems(actor, [id], now))[0],
    messages: rows.map((m) => toStaffInquiryMessage(m, actor.userId)),
    hasMore,
    serverTime: now.toISOString(),
    peerReadAt: row.clientReadAt?.toISOString() ?? null,
  };
}

/** 发消息限频（照客服对话的数，单独计数）：超了返回给人看的话 */
export function inquirySendRateLimited(userId: string, hasImage: boolean): string | null {
  if (checkRateLimit(rateLimitKey(userId, "clearance-chat-send"), CS_SEND_PER_MINUTE, 60_000)) {
    return `发得太快了，请稍等一会儿再发（每分钟最多 ${CS_SEND_PER_MINUTE} 条）`;
  }
  if (hasImage) {
    if (checkRateLimit(rateLimitKey(userId, "clearance-chat-image"), CS_IMAGE_PER_MINUTE, 60_000)) {
      return `图片发得太快了，请稍等一会儿再发（每分钟最多 ${CS_IMAGE_PER_MINUTE} 张）`;
    }
    if (checkRateLimit(rateLimitKey(userId, "clearance-chat-image-day"), CS_IMAGE_PER_DAY, 24 * 60 * 60_000)) {
      return `今天发的图片太多了（24 小时内最多 ${CS_IMAGE_PER_DAY} 张），请改用文字说明，或者明天再发`;
    }
  }
  return null;
}

/**
 * 发一条（客户、客服共用）。图片先落盘再开事务，事务失败把图删掉（照客服对话）。
 * 在询单锁里重读：客户只能发自己的询单；已成交、已取消、已超时（含冻结到期还没扫到的）的不能再发。
 */
export async function sendInquiryMessage(
  actor: InquiryActor, side: Side, input: { id: string; content: string | null; image: { mime: string; base64: string } | null },
): Promise<ClientInquiryMessage | StaffInquiryMessage> {
  await findForViewer(actor, side, input.id);
  const imagePath = input.image ? saveImageToDisk(`clr_${input.id}`, input.image.mime, input.image.base64) : null;
  try {
    const { m: msg, clientId } = await prisma.$transaction(async (tx: Tx) => {
      await lockClearanceInquiry(tx, input.id);
      const row = await tx.clearanceInquiry.findFirst({
        where: { id: input.id, companyId: actor.companyId, ...(side === "client" ? { clientId: actor.userId } : {}) },
        select: { id: true, clientId: true, status: true, frozenUntil: true },
      });
      if (!row) throw new BusinessError(INQUIRY_MSG.notFound, 404, "NOT_FOUND");
      const now = new Date();
      if (!ACTIVE.includes(effectiveInquiryStatus(row, now))) throw new BusinessError(INQUIRY_MSG.chatClosed);
      const m = await tx.clearanceInquiryMessage.create({
        data: {
          companyId: actor.companyId, inquiryId: row.id, senderId: actor.userId, senderRole: actor.role,
          senderName: side === "staff" ? actor.staffName || null : null,
          kind: "text", content: input.content, imagePath, createdAt: now,
        },
        select: MESSAGE_SELECT,
      });
      await tx.clearanceInquiry.update({ where: { id: row.id }, data: { lastMessageAt: now } });
      await writeClearanceAudit(tx, actor, {
        action: "MESSAGE", resourceType: AUDIT_INQUIRY, resourceId: row.id, before: null,
        after: { messageId: m.id, kind: "text", textLength: input.content ? [...input.content].length : 0, imageUrl: imagePath },
        remark: side === "client" ? "客户在询单对话里发消息" : "客服在询单对话里发消息",
      });
      return { m, clientId: row.clientId };
    }, { timeout: 30000, maxWait: 10000 });
    // 第 77 轮：客服发的消息存下来以后给客户推一条（同一张询单 60 秒内只推第一条）；客户自己发的不推
    if (side === "staff") notifyInquiryReply({ companyId: actor.companyId, clientId, inquiryId: input.id });
    return side === "client" ? toClientInquiryMessage(msg, actor.userId) : toStaffInquiryMessage(msg, actor.userId);
  } catch (e) {
    if (imagePath) {
      try { deleteImageFile(imagePath); } catch { /* 删不掉就算了，不影响报错 */ }
    }
    throw e;
  }
}

/** 标记已读：只往前推（upTo 不传 = 读到现在；传了取 min(upTo, 现在)）。已结束的询单也能标 */
export async function markInquiryRead(actor: ClearanceActor, side: Side, id: string, upToRaw: unknown): Promise<void> {
  const upTo = parseTimeParam(upToRaw);
  if (upTo === null) throw new BusinessError(INQUIRY_MSG.badTime, 400, "VALIDATION_ERROR");
  await findForViewer(actor, side, id);
  const now = new Date();
  const at = upTo && upTo.getTime() < now.getTime() ? upTo : now;
  if (side === "client") {
    await prisma.clearanceInquiry.updateMany({
      where: { id, companyId: actor.companyId, clientId: actor.userId, OR: [{ clientReadAt: null }, { clientReadAt: { lt: at } }] },
      data: { clientReadAt: at },
    });
  } else {
    await prisma.clearanceInquiry.updateMany({
      where: { id, companyId: actor.companyId, OR: [{ staffReadAt: null }, { staffReadAt: { lt: at } }] },
      data: { staffReadAt: at },
    });
  }
}
