import { Prisma, type SourcingInquiryMessage } from "@prisma/client";
import { notifyInquiry } from "./push";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { listed } from "./client";
import { detailOf } from "./products";
import { getFactory } from "./factories";
import { checkRateLimit } from "../core/rate-limit";
import { CS_IMAGE_PER_DAY, CS_IMAGE_PER_MINUTE, CS_MAX_TEXT, CS_SEND_PER_MINUTE } from "../cs-chat/routes";
import { parseImageUpload, type ProductImageInput } from "../clearance/products";
import { deleteImageFile, saveImageToDisk } from "../orders/image-storage";
import {
  charCount, isOneOf, lockSourcingProduct, parseId, parsePaging, QTY_MAX, safeImageUrl,
  writeSourcingAudit, type SourcingActor, type Tx,
} from "./common";

type Actor = SourcingActor & { staffName: string | null };
type Query = Record<string, string | undefined>;
type Body = Record<string, unknown>;
const ACTIVE = ["open", "following", "quoted"];
const TYPES = ["product", "find"] as const;
const resourceType = "SourcingInquiry";
const missing = () => new BusinessError("找不到这张询价", 404, "NOT_FOUND");
const tooFast = () => new BusinessError("提交太快了，每分钟最多提交 20 张询价", 429);

export function inquiryId(raw: unknown) {
  const id = parseId(raw);
  if (!id) throw new BusinessError("缺少询价编号");
  return id;
}

function imageInput(image: unknown) {
  // 复用货源产品上传的文件头、格式和解码大小检查。不接受外部地址。
  const parsed = parseImageUpload({ productId: "sourcing-inquiry", image });
  if ("error" in parsed) throw new BusinessError(parsed.error);
  return parsed.image;
}

export function parseSubmission(type: "product" | "find", body: Body) {
  if (body.type !== undefined && body.type !== type) throw new BusinessError("询价类型不对");
  const qty = body.qty ?? null;
  if (type === "product" || qty !== null) {
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > QTY_MAX) {
      throw new BusinessError("数量必须是正整数");
    }
  }
  const raw = body.description ?? "";
  if (typeof raw !== "string" || raw.includes("\0") || charCount(raw.trim()) > 1000) {
    throw new BusinessError("描述或留言最多 1000 字");
  }
  const description = raw.trim() || null;
  if (type === "product") {
    const productId = parseId(body.productId);
    if (!productId) throw new BusinessError("缺少产品编号");
    return { type, productId, description, qty: qty as number, images: [] };
  }
  if (body.productId != null) throw new BusinessError("找货不能指定产品");
  if (!description) throw new BusinessError("请填写找货描述");
  if (!Array.isArray(body.images) || body.images.length < 1 || body.images.length > 9) {
    throw new BusinessError("请上传 1 到 9 张图片");
  }
  return { type, productId: null, description, qty: qty as number | null, images: body.images.map(imageInput) };
}

// 图片全部通过校验再落盘。只清理本次未提交的文件，包括写到一半失败的批次。
async function withImages<T>(images: ProductImageInput[], run: (paths: string[]) => Promise<T>) {
  const paths: string[] = [];
  try {
    for (const image of images) paths.push(saveImageToDisk("srcinq", image.mime, image.base64));
    return await run(paths);
  } catch (error) {
    for (const path of paths) {
      try { deleteImageFile(path); } catch { /* 保留原始错误 */ }
    }
    throw error;
  }
}

async function lockSourcingSubmissions(tx: Tx, clientId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83122, hashtext(${clientId}))`;
}

export async function lockSourcingInquiry(tx: Tx, id: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83123, hashtext(${id}))`;
}

function sender(actor: Actor, inquiryId: string) {
  return {
    companyId: actor.companyId, inquiryId, senderId: actor.userId, senderRole: actor.role,
    senderName: actor.staffName,
  };
}

export async function createInquiry(actor: Actor, input: ReturnType<typeof parseSubmission>) {
  const { companyId, userId: clientId } = actor;
  const { images, ...fields } = input;
  return withImages(images, paths => prisma.$transaction(async tx => {
    if (fields.productId) await lockSourcingProduct(tx, fields.productId);
    await lockSourcingSubmissions(tx, clientId);
    const now = new Date();
    const recent = await tx.sourcingInquiry.count({
      where: { companyId, clientId, createdAt: { gt: new Date(now.getTime() - 60_000) } },
    });
    if (recent >= 20) throw tooFast();
    if (fields.type === "product") {
      const product = await tx.sourcingProduct.findFirst({
        where: { ...listed(companyId), id: fields.productId }, select: { minOrderQty: true },
      });
      if (!product) throw new BusinessError("产品不存在或已下架", 404, "NOT_FOUND");
      if (fields.qty < product.minOrderQty) throw new BusinessError(`起订量是 ${product.minOrderQty}`);
      const existing = await tx.sourcingInquiry.findFirst({
        where: { companyId, clientId, productId: fields.productId, status: { in: ACTIVE } }, select: { id: true },
      });
      if (existing) throw new BusinessError("这个产品你已有进行中的询价");
    }
    // 同一批图片按客户选择顺序逐毫秒排开，before / since 翻页不会漏同一批的图。
    const lastMessageAt = new Date(now.getTime() + Math.max(0, paths.length - 1));
    const row = await tx.sourcingInquiry.create({
      data: { ...fields, companyId, clientId, createdAt: now, lastMessageAt }, select: itemSelect,
    });
    const base = sender(actor, row.id);
    if (fields.type === "product") {
      await tx.sourcingInquiryMessage.create({ data: { ...base, kind: "system", content: "submitted", createdAt: now } });
    } else {
      await tx.sourcingInquiryMessage.createMany({ data: paths.map((imagePath, i) => ({
        ...base, imagePath, content: i === 0 ? fields.description : null, createdAt: new Date(now.getTime() + i),
      })) });
    }
    await writeSourcingAudit(tx, actor, {
      resourceType, resourceId: row.id, action: "CREATE", before: null,
      after: { type: fields.type, productId: fields.productId, qty: fields.qty, imageCount: paths.length },
      remark: fields.type === "product" ? "提交产品询价" : "帮我找货",
    });
    return itemView(actor, row, 0, paths[0]);
  }, { timeout: 30000, maxWait: 10000 }));
}

const itemSelect = {
  id: true, type: true, productId: true, clientId: true, qty: true, description: true, status: true,
  claimedBy: true, claimedAt: true, cancelledAt: true, cancelReason: true, createdAt: true,
  lastMessageAt: true, clientReadAt: true, staffReadAt: true,
  product: { select: {
    nameTh: true, unit: true, images: { select: { imagePath: true }, take: 1,
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }] },
  } },
} satisfies Prisma.SourcingInquirySelect;
type Row = Prisma.SourcingInquiryGetPayload<{ select: typeof itemSelect }>;

function itemView(actor: Actor, row: Row, unreadCount: number, firstImage?: string, handler?: { id: string; name: string }, preview = false) {
  const { id, type, productId, qty, description, status, createdAt, lastMessageAt } = row;
  const base = {
    id, type, productId, qty, status, createdAt, lastMessageAt, unreadCount,
    description: preview && type === "find" ? [...(description ?? "")].slice(0, 40).join("") : description,
    productName: row.product?.nameTh ?? null, unit: row.product?.unit ?? null,
    mainImageUrl: safeImageUrl(row.product?.images[0]?.imagePath ?? firstImage),
  };
  if (actor.role === "client") return base;
  return {
    ...base, clientMark: row.clientId, claimedAt: row.claimedAt, cancelledAt: row.cancelledAt, cancelReason: row.cancelReason,
    handler: handler ? { ...handler, isMe: actor.userId === handler.id } : null,
  };
}

function scope(actor: Actor) {
  return { companyId: actor.companyId, ...(actor.role === "client" ? { clientId: actor.userId } : {}) };
}

// 先按全量未读和状态排序，再取当前页。系统提示按操作者区分，客服只数客户的普通消息。
const staffUnread = Prisma.sql`m.sender_role = 'client' AND m.kind = 'text'
  AND (i.staff_read_at IS NULL OR m.created_at > i.staff_read_at)`;
const clientUnread = Prisma.sql`m.sender_role <> 'client' AND (i.client_read_at IS NULL OR m.created_at > i.client_read_at)`;
const activeSql = Prisma.sql`i.status IN (${Prisma.join(ACTIVE)})`;

export async function staffBadge(actor: Actor) {
  const [counts] = await prisma.$queryRaw<{ pending: number; unread: number }[]>`
    SELECT count(*) FILTER (WHERE i.status = 'open')::int AS pending,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM sourcing_inquiry_messages m
        WHERE m.company_id = i.company_id AND m.inquiry_id = i.id AND ${staffUnread}))::int AS unread
    FROM sourcing_inquiries i WHERE i.company_id = ${actor.companyId} AND ${activeSql}`;
  return { pendingClaim: counts.pending, withUnread: counts.unread, count: counts.pending + counts.unread };
}

async function loadItems(db: Tx, actor: Actor, options: { id?: string; status?: string; type?: string; page: number; pageSize: number }) {
  const client = actor.role === "client";
  const { id, status, type, page, pageSize } = options;
  const filters = [Prisma.sql`i.company_id = ${actor.companyId}`];
  if (client) filters.push(Prisma.sql`i.client_id = ${actor.userId}`);
  if (id) filters.push(Prisma.sql`i.id = ${id}`);
  if (type) filters.push(Prisma.sql`i.type = ${type}`);
  if (status && status !== "all") filters.push(status === "active" ? activeSql : Prisma.sql`i.status = ${status}`);
  const order = client ? Prisma.sql`(${activeSql}) DESC` : Prisma.sql`(i.status = 'open') DESC, (u.n > 0) DESC`;
  const ranked = await db.$queryRaw<{ id: string; n: number }[]>`
    SELECT i.id, u.n FROM sourcing_inquiries i
    CROSS JOIN LATERAL (SELECT count(*)::int AS n FROM sourcing_inquiry_messages m
      WHERE m.inquiry_id = i.id AND m.company_id = i.company_id AND ${client ? clientUnread : staffUnread}) u
    WHERE ${Prisma.join(filters, " AND ")}
    ORDER BY ${order}, i.last_message_at DESC, i.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  if (!ranked.length) return [];
  const rows = await db.sourcingInquiry.findMany({
    where: { ...scope(actor), id: { in: ranked.map(r => r.id) } },
    select: { ...itemSelect, messages: {
      where: { companyId: actor.companyId, imagePath: { not: null }, senderRole: "client" },
      orderBy: { createdAt: "asc" }, take: 1, select: { imagePath: true },
    } },
  });
  const handlers = client ? [] : rows.flatMap(row => row.claimedBy ? [row.claimedBy] : []);
  const users = handlers.length ? await db.user.findMany({
    where: { companyId: actor.companyId, role: { in: ["admin", "staff"] }, id: { in: handlers } }, select: { id: true, name: true },
  }) : [];
  const staffById = new Map(users.map(user => [user.id, user]));
  const byId = new Map(rows.map(row => [row.id, row]));
  return ranked.map(({ id, n }) => {
    const row = byId.get(id);
    if (!row) throw missing();
    const image = row.type === "find" ? row.messages[0]?.imagePath ?? undefined : undefined;
    return {
      item: itemView(actor, row, n, image, staffById.get(row.claimedBy ?? ""), client && !options.id),
      peerReadAt: client ? row.staffReadAt : row.clientReadAt,
    };
  });
}

export async function listInquiries(actor: Actor, query: Query) {
  const client = actor.role === "client";
  const status = client ? "all" : query.status || "all";
  const type = client || query.type === "all" ? undefined : query.type || undefined;
  if (!["all", "active", ...ACTIVE, "done", "cancelled"].includes(status)) throw new BusinessError("询价状态不对");
  if (type && !isOneOf(TYPES, type)) throw new BusinessError("询价类型不对");
  const paging = parsePaging(query, client ? 20 : 30, client ? 50 : 100);
  const [items, total] = await Promise.all([
    loadItems(prisma, actor, { ...paging, status, type }),
    prisma.sourcingInquiry.count({ where: {
      ...scope(actor), type, status: status === "all" ? undefined : status === "active" ? { in: ACTIVE } : status,
    } }),
  ]);
  return { items: items.map(entry => entry.item), ...paging, total, serverTime: new Date() };
}

function time(raw: unknown) {
  if (raw == null || raw === "") return undefined;
  if (typeof raw !== "string" || !Number.isFinite(Date.parse(raw))) throw new BusinessError("时间格式不对");
  return new Date(raw);
}

function messageView(actor: Actor, msg: SourcingInquiryMessage) {
  const system = msg.kind === "system";
  const fromClient = msg.senderRole === "client";
  const base = {
    id: msg.id, kind: msg.kind, createdAt: msg.createdAt, quoteId: msg.quoteId,
    side: system ? "system" : fromClient ? "client" : "cs", mine: !system && actor.userId === msg.senderId,
    event: system ? msg.content : null, content: system ? null : msg.content, imageUrl: safeImageUrl(msg.imagePath),
  };
  return actor.role === "client" ? base : { ...base, senderLabel: fromClient ? msg.senderId : msg.senderName };
}

const single = (id: string) => ({ id, page: 1, pageSize: 1 });

export async function listMessages(actor: Actor, query: Query) {
  const id = inquiryId(query.id);
  const since = time(query.since);
  const before = time(query.before);
  if (since && before) throw new BusinessError("只能指定一个翻页方向");
  return prisma.$transaction(async tx => {
    const [entry] = await loadItems(tx, actor, single(id));
    if (!entry) throw missing();
    const { item: inquiry, peerReadAt } = entry;
    const direction = since ? "asc" : "desc";
    const rows = await tx.sourcingInquiryMessage.findMany({
      where: { companyId: actor.companyId, inquiryId: id, createdAt: { gt: since, lt: before } },
      orderBy: [{ createdAt: direction }, { id: direction }], take: 51,
      select: {
        id: true, inquiryId: true, companyId: true, kind: true, senderRole: true, senderId: true,
        senderName: true, content: true, imagePath: true, quoteId: true, createdAt: true,
      },
    });
    const messages = rows.slice(0, 50).map(row => messageView(actor, row));
    if (!since) messages.reverse();
    return { inquiry, messages, hasMore: rows.length > 50, serverTime: new Date(), peerReadAt };
  }, { isolationLevel: "RepeatableRead" });
}

const stateSelect = { clientId: true, status: true, claimedBy: true, lastMessageAt: true, staffReadAt: true, clientReadAt: true } as const;
type State = Prisma.SourcingInquiryGetPayload<{ select: typeof stateSelect }>;

async function locked<T>(actor: Actor, id: string, run: (tx: Tx, row: State, at: Date) => Promise<T>) {
  return prisma.$transaction(async tx => {
    await lockSourcingInquiry(tx, id);
    const row = await tx.sourcingInquiry.findFirst({ where: { ...scope(actor), id }, select: stateSelect });
    if (!row) throw missing();
    // 读到的位置不超过最后一条消息，同毫秒内连续写也必须严格递增。
    return run(tx, row, new Date(Math.max(Date.now(), row.lastMessageAt.getTime() + 1)));
  });
}

function assertActive(status: string) {
  if (!ACTIVE.includes(status)) throw new BusinessError("询价已结束，只能查看");
}

export async function markRead(actor: Actor, id: string, raw: unknown) {
  const upTo = time(raw);
  const key = actor.role === "client" ? "clientReadAt" : "staffReadAt";
  return locked(actor, id, async (tx, row) => {
    const at = upTo && upTo < row.lastMessageAt ? upTo : row.lastMessageAt;
    if (!row[key] || row[key] < at) {
      await tx.sourcingInquiry.update({ where: { id, ...scope(actor) }, data: { [key]: at } });
      await writeSourcingAudit(tx, actor, {
        resourceType, resourceId: id, action: "READ", before: { [key]: row[key] }, after: { [key]: at }, remark: "询价已读",
      });
    }
    return { ok: true };
  });
}

export async function sendMessage(actor: Actor, body: Body) {
  const id = inquiryId(body.id);
  const raw = body.content ?? "";
  if (typeof raw !== "string" || raw.includes("\0") || body.ref != null) throw new BusinessError("消息内容不对");
  const content = raw.replace(/\r\n/g, "\n").trim() || null;
  if (content && content.length > CS_MAX_TEXT) throw new BusinessError(`一条最多 ${CS_MAX_TEXT} 个字`);
  const image = body.image == null ? null : imageInput(body.image);
  if (!content && !image) throw new BusinessError("不能发空消息");
  const key = `sourcing-chat:${actor.companyId}:${actor.userId}`;
  if (checkRateLimit(key, CS_SEND_PER_MINUTE, 60_000) ||
      (image && (checkRateLimit(key + ":image", CS_IMAGE_PER_MINUTE, 60_000) ||
                 checkRateLimit(key + ":day", CS_IMAGE_PER_DAY, 86_400_000)))) {
    throw new BusinessError("发送太快了，请稍后再试", 429);
  }
  const result = await withImages(image ? [image] : [], ([imagePath]) => locked(actor, id, async (tx, row, at) => {
    assertActive(row.status);
    const msg = await tx.sourcingInquiryMessage.create({
      data: { ...sender(actor, id), content, imagePath, createdAt: at },
    });
    await tx.sourcingInquiry.update({ where: { id, ...scope(actor) }, data: { lastMessageAt: at } });
    await writeSourcingAudit(tx, actor, {
      resourceType, resourceId: id, action: "MESSAGE", before: null,
      after: { messageId: msg.id, hasImage: !!image, textLength: charCount(content ?? "") }, remark: "发送询价消息",
    });
    return { message: messageView(actor, msg), clientId: row.clientId };
  }));
  if (actor.role === "staff" || actor.role === "admin") {
    notifyInquiry({ companyId: actor.companyId, clientId: result.clientId, inquiryId: id }, "reply");
  }
  return result.message;
}

export async function changeInquiry(actor: Actor, id: string, action: "CLAIM" | "CANCEL", raw?: unknown) {
  const reason = typeof raw === "string" ? raw.trim() : "";
  const cancel = action === "CANCEL";
  if (cancel && (!reason || reason.includes("\0") || charCount(reason) > 500)) throw new BusinessError("请填写取消原因（1 到 500 字）");
  const result = await locked(actor, id, async (tx, row, at) => {
    assertActive(row.status);
    if (cancel && row.status === "quoted") throw new BusinessError("请先作废报价单");
    if (cancel || row.claimedBy !== actor.userId) {
      const data = cancel
        ? { status: "cancelled", cancelledBy: actor.userId, cancelledAt: at, cancelReason: reason }
        : { status: row.status === "open" ? "following" : row.status, claimedBy: actor.userId, claimedAt: at };
      await tx.sourcingInquiry.update({ where: { id, companyId: actor.companyId }, data: { ...data, lastMessageAt: at } });
      await tx.sourcingInquiryMessage.create({
        data: { ...sender(actor, id), kind: "system", content: cancel ? "cancelled" : "claimed", createdAt: at },
      });
      await writeSourcingAudit(tx, actor, {
        resourceType, resourceId: id, action, before: { status: row.status, claimedBy: row.claimedBy },
        after: data, remark: cancel ? "取消询价" : "接手询价",
      });
    }
    const [entry] = await loadItems(tx, actor, single(id));
    return { item: entry.item, clientId: row.clientId };
  });
  if (cancel) notifyInquiry({ companyId: actor.companyId, clientId: result.clientId, inquiryId: id }, "cancelled");
  return result.item;
}

// 客服从本公司询价进入，无需录入/审核权限。只认询价绑定的产品。
export async function getInquiryProductDetail(actor: SourcingActor, id: string) {
  const inquiry = await prisma.sourcingInquiry.findFirst({
    where: { id, companyId: actor.companyId }, select: { productId: true },
  });
  if (!inquiry) throw missing();
  if (!inquiry.productId) return null;
  const item = await detailOf(actor, inquiry.productId);
  return { ...item, factory: await getFactory(actor, item.factoryId) };
}
