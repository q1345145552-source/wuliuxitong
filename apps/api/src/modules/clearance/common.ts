/**
 * Double H App 尾货清仓（2026-12-14，尾货清仓第 70 轮）共用的键、上限、提示、排队锁、审计。需求见 开发队列/需求定稿_尾货清仓.md。
 *
 * 排队锁（都是 pg_advisory_xact_lock，事务第一句拿，到事务提交才放；scripts/test-lock-order.ts 登记了这三个）：
 *   lockClearanceCategories  83110 + 公司   分类的增改删排序；新建商品、改商品（会核分类在不在）也先拿它 —— 删分类和往这个分类里放商品排队
 *   lockClearanceProduct     83111 + 商品   一件商品的改、传图删图排序、提交审核、审核、下架；第 72 轮询单冻结、第 73 轮账单扣库存也用它
 *   lockStaffPermission      83112 + 公司:员工   开关一个员工的权限
 *   lockClearanceInquiry     83113 + 询单   一张询单的对话排队（发消息）；改询单状态 / 冻结（提交、接单、延长、取消、超时）先拿商品锁再拿它
 *   lockClearanceBill        83114 + 账单   一张采购账单排队（第 73 轮）：确认、作废、失效先拿这张账单全部商品锁、全部询单锁，最后拿它；记收款 / 撤销只拿它
 *   lockClearanceBillNo      83115 + 公司   发账单号排队（第 73 轮）：出账单在商品锁、询单锁之后拿，拿到再数当天的流水
 *   lockClearancePaymentAccount 83116 + 公司 改公司收款账户排队（第 73 轮，只有管理员改；事务第一句）
 * 锁的先后只有一种：分类 → 商品 → 询单 → 账单 → 账单号（第 72、73 轮只拿商品锁以后的，不会反过来再去拿分类锁；拿着询单锁不再去拿商品锁；
 * 拿着账单锁不再去拿商品锁、询单锁）。收款账户锁自己一个事务，不跟别的混。
 * 多件商品 / 多张询单一起锁时按编号排序后逐个拿。
 */
import type { Prisma } from "@prisma/client";

export type Tx = Prisma.TransactionClient;

/** 调用方：公司、账号、角色一律从登录信息里来 */
export type ClearanceActor = { companyId: string; userId: string; role: string };

/* ────────────────────────── 只认的键 ────────────────────────── */

export const CLEARANCE_PERMISSIONS = ["clearance_publish", "clearance_review"] as const;
export type ClearancePermission = (typeof CLEARANCE_PERMISSIONS)[number];
export const CLEARANCE_UNITS = ["piece", "box", "kg"] as const;
export type ClearanceUnit = (typeof CLEARANCE_UNITS)[number];
/** 跟 /m 中国仓库地址（apps/web/src/app/m/china-warehouses.ts 的 id）同样的键 */
export const CLEARANCE_WAREHOUSES = ["yiwu", "guangzhou"] as const;
export type ClearanceWarehouse = (typeof CLEARANCE_WAREHOUSES)[number];
/** 客户上传的商品（第 99 轮）warehouse 固定这个键：货在泰国，具体哪个府看 location_province（packages/shared-types/thai-provinces.ts） */
export const SELLER_WAREHOUSE = "th";
export const CLEARANCE_STATUSES = ["draft", "pending", "listed", "offline"] as const;
export type ClearanceStatus = (typeof CLEARANCE_STATUSES)[number];
export const CLEARANCE_OFFLINE_REASONS = ["manual", "sold_out", "review_rejected"] as const;
export type ClearanceOfflineReason = (typeof CLEARANCE_OFFLINE_REASONS)[number];

/** 采购账单状态（第 73 轮）：pending 待确认、confirmed 已确认、voided 已作废、expired 已失效 */
export const BILL_STATUSES = ["pending", "confirmed", "voided", "expired"] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

/** 询单状态（第 72 轮）：open 待接单、following 跟进中、billed 待客户确认、done 已成交、cancelled 已取消、expired 已超时 */
export const INQUIRY_STATUSES = ["open", "following", "billed", "done", "cancelled", "expired"] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];
/** 进行中（冻结没到期时算冻结）的三种 */
export const INQUIRY_ACTIVE_STATUSES = ["open", "following", "billed"] as const satisfies readonly InquiryStatus[];

/** 第 99 轮：待审改动状态、卖家结算状态、举报原因和状态 */
export const REVISION_STATUSES = ["pending", "approved", "rejected"] as const;
export const SETTLEMENT_STATUSES = ["pending", "transferred", "voided"] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];
export const REPORT_REASONS = ["prohibited", "counterfeit", "misleading", "offensive", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_STATUSES = ["open", "dismissed", "actioned"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export function isOneOf<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === "string" && (list as readonly string[]).includes(v);
}

/* ────────────────────────── 上限 ────────────────────────── */

export const PRODUCT_NAME_MAX = 120;
export const PRODUCT_SPEC_MAX = 1000;
export const PRODUCT_NOTE_MAX = 1000;
/** 单价上限：1000 万泰铢 = 10 亿萨当（PostgreSQL integer 装得下） */
export const PRICE_MAX_SATANG = 1_000_000_000;
/** 起批量、库存的上限（一亿，远够用，挡住乱填和溢出） */
export const QTY_MAX = 100_000_000;
export const IMAGES_MAX = 9;
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
export const CATEGORY_NAME_MAX = 60;
export const REJECT_COMMENT_MAX = 500;
/** 第 99 轮：取货地址、联系人、电话、举报说明、处理备注的上限 */
export const PICKUP_ADDRESS_MAX = 300;
export const PICKUP_NAME_MAX = 60;
export const PICKUP_PHONE_MAX = 30;
export const REPORT_NOTE_MAX = 500;
/** 编号最长多少字（cuid 是 25 个，迁移放的默认分类是 28 个） */
export const ID_MAX = 64;
/** 图片地址只认本系统落盘的 /images/<文件名>，别的一律不给出去 */
export const IMAGE_URL_RE = /^\/images\/[A-Za-z0-9_.-]+$/;

/* ────────────────────────── 提示（中文；第 71 轮页面按这几句对泰语） ────────────────────────── */

export const MSG = {
  noPublish: "没有尾货发布权限",
  noReview: "没有尾货审核权限",
  noAccess: "没有尾货权限",
  productNotFound: "找不到这件商品",
  categoryNotFound: "找不到这个分类",
  staffNotFound: "找不到这个员工",
  imageNotFound: "找不到这张图",
  notOwner: "只能改自己发布的商品",
  pendingLocked: "待审核的商品不能修改，可以先下架再改",
  listedLocked: "上架中的商品要先下架，才能改品名、分类、单位、起批量、仓库",
  selfReview: "不能审核自己发布的商品",
  notPending: "只有待审核的商品能审核",
  submitState: "只有草稿或已下架的商品能提交审核",
  submitNoImage: "至少要有 1 张图片才能提交审核",
  submitNoStock: "库存要大于 0 才能提交审核",
  offlineState: "只有上架中或待审核的商品能下架",
  imagesFull: `每件商品最多 ${IMAGES_MAX} 张图片`,
  lastImage: "上架中的商品至少要留 1 张图片",
  categoryDuplicate: "已经有同名的分类",
  // ↓ 第 99 轮 尾货客户上传
  sellerProductLocked: "客户上传的商品不能在后台改内容，可以退回让卖家改",
  listPriceRequired: "客户上传的商品审核通过时要填对外价",
  listPriceBelowSeller: "对外价不能低于卖家价",
  submitSellerInfo: "请填好卖家价、所在府、取货地址、联系人和电话再提交审核",
  offlineFrozen: "有客户正在询价，暂时不能下架",
  selfInquiry: "不能给自己上传的商品提交询单",
} as const;

export const frozenMessage = (frozen: number) => `已有 ${frozen} 件被冻结`;
export const categoryInUseMessage = (n: number) => `还有 ${n} 件商品在这个分类`;

/* ────────────────────────── 读请求的小工具 ────────────────────────── */

export type Parsed<T> = T | { error: string };

/** 按「字」数（码位），泰语一个字母一个码位 */
export const charCount = (s: string) => [...s].length;

/** 不许带换行、制表这类控制字符（品名、分类名这种一行的字） */
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
export const hasControlChar = (s: string) => CONTROL_RE.test(s);

export function parseId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return id && id.length <= ID_MAX ? id : null;
}

export function safeImageUrl(p: string | null | undefined): string | null {
  return typeof p === "string" && IMAGE_URL_RE.test(p) ? p : null;
}

/** 列表的页码 / 每页几条：不是正整数就用默认，每页超过上限按上限 */
export function parsePaging(query: Record<string, string | undefined>, defaultSize: number, maxSize: number): { page: number; pageSize: number } {
  const int = (v: string | undefined) => (v !== undefined && /^\d{1,6}$/.test(v) ? Number(v) : NaN);
  const page = int(query.page);
  const size = int(query.pageSize);
  return {
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    pageSize: Number.isInteger(size) && size >= 1 ? Math.min(size, maxSize) : defaultSize,
  };
}

/* ────────────────────────── 排队锁 ────────────────────────── */

/** 一家公司的分类排队（83110 + 公司）。必须是事务第一句 */
export async function lockClearanceCategories(tx: Pick<Tx, "$executeRaw">, companyId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83110, hashtext(${companyId}))`;
}

/**
 * 一件商品排队（83111 + 商品编号）。改库存、冻结、扣库存都要先拿它、拿到以后重读再判（CLAUDE.md 第 28 条）。
 * 用排队锁不用行锁：第 72 轮提交询单要在「读商品 + 数冻结」之前就排上队。多件一起锁时先按编号排序。
 */
export async function lockClearanceProduct(tx: Pick<Tx, "$executeRaw">, productId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83111, hashtext(${productId}))`;
}

/** 一个员工的权限排队（83112 + 公司:员工）。必须是事务第一句 */
export async function lockStaffPermission(tx: Pick<Tx, "$executeRaw">, companyId: string, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83112, hashtext(${`${companyId}:${userId}`}))`;
}

/** 一张询单排队（83113 + 询单编号）。发消息只拿它；改状态 / 冻结的先拿 lockClearanceProduct 再拿它（第 72 轮） */
export async function lockClearanceInquiry(tx: Pick<Tx, "$executeRaw">, inquiryId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83113, hashtext(${inquiryId}))`;
}

/** 一张采购账单排队（83114 + 账单编号，第 73 轮）。确认 / 作废 / 失效：先按编号排序拿完商品锁、询单锁，最后拿它；记收款只拿它 */
export async function lockClearanceBill(tx: Pick<Tx, "$executeRaw">, billId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83114, hashtext(${billId}))`;
}

/** 发账单号排队（83115 + 公司，第 73 轮）：同一家公司同时出两张账单，拿到号的先后在这里排 */
export async function lockClearanceBillNo(tx: Pick<Tx, "$executeRaw">, companyId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83115, hashtext(${companyId}))`;
}

/** 改公司收款账户排队（83116 + 公司，第 73 轮）。必须是事务第一句 */
export async function lockClearancePaymentAccount(tx: Pick<Tx, "$executeRaw">, companyId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83116, hashtext(${companyId}))`;
}

/* ────────────────────────── 审计 ────────────────────────── */

export const AUDIT_PRODUCT = "ClearanceProduct";
export const AUDIT_CATEGORY = "ClearanceCategory";
export const AUDIT_PERMISSION = "StaffPermission";
export const AUDIT_INQUIRY = "ClearanceInquiry";
export const AUDIT_BILL = "ClearanceBill";
export const AUDIT_PAYMENT_ACCOUNT = "ClearancePaymentAccount";
export const AUDIT_REVISION = "ClearanceProductRevision";
export const AUDIT_SETTLEMENT = "ClearanceSellerSettlement";
export const AUDIT_REPORT = "ClearanceReport";

export async function writeClearanceAudit(
  tx: Tx, actor: ClearanceActor,
  input: { action: string; resourceType: string; resourceId: string; before: unknown; after: unknown; remark: string },
): Promise<void> {
  await tx.auditLog.create({
    data: {
      companyId: actor.companyId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      beforeJson: input.before === null || input.before === undefined ? null : JSON.stringify(input.before),
      afterJson: input.after === null || input.after === undefined ? null : JSON.stringify(input.after),
      remark: input.remark,
    },
  });
}
