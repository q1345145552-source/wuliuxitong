import { isOriginTransferStatus, TRANSFER_LOCKED_MESSAGE } from "../../../../../packages/shared-types/shipment-status";
import { customerTimeline } from "../shipments/customer-timeline";
import { guardLoadedModeEdit } from "../containers/loading-mode";
// B-3 ~ B-7: 已从 node:sqlite 迁移到 Prisma + PostgreSQL（2026-05-18）
import { DECIMAL_10_2, DECIMAL_10_3, DECIMAL_12_2, requireDecimal } from "../core/decimal-guard";
import { PG_INT_MAX, parseNumericStrict, requireNonNegativeInt, requirePositiveInt } from "../core/int-guard";
import { ShipmentsNotFoundError, lockShipmentsChildrenFirst } from "../shipments/lock-shipments";
import { resyncParentStatusAfterPieceEdit } from "../shipments/parent-status";
import { validateProductRows, validateOrderLevelQuantity } from "./product-row-guard";
import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { EXCLUDE_FCL_ORDER, FCL_EDIT_ELSEWHERE_MESSAGE } from "../core/fcl-scope";
import { PENDING_INBOUND, PENDING_INBOUND_EDIT_ELSEWHERE_MESSAGE } from "../arrival-notices/rules";
import { arrivalNoticeHoldingMessage, followShipmentTrackingNos, followStaleArrivalNoticeHolding, lockTrackingNoForArrivalNotice } from "../arrival-notices/follow-tracking-no";
import { assertStaffOrderPrealerts, StaffOrderPrealertConflict } from "./staff-order-prealerts";
import { PHOTO_MIME_ALLOWED, syncConvertedNoticesFromShipments } from "../arrival-notices/routes";

/** 是不是真实存在的「年-月-日」（2026-02-31 这种不算；不靠 new Date 顺延）。管理员改单（admin/routes.ts）也用它 */
export function isRealYmd(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const d = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() + 1 === Number(m[2]) && d.getUTCDate() === Number(m[3]);
}

/** 「确认收货」只认客户报的、还没收货的预报单（2026-10-16） */
const NOT_A_PENDING_PREALERT_MESSAGE = "这张单不是客户报的待收货预报单，不能「确认收货」（员工建的单、到货通知转出来的单都不走这一步；要改资料请到「运单管理」里改）";
import { logger } from "../core/logger";
import { buildNewOrderRows } from "./new-order-rows";
import { clearLoginFailures, getClientIp } from "../core/rate-limit";
import { hashPassword } from "../auth/crypto-utils";
import type { MinimalHttpApp } from "../../server";

/* 2026-08-07：运单不再涉及金额。
   原来这里有一套「按体积×单价自动算应收金额」的代码，两个 bug 叠在一起
   （只查通用价、但库里全是客户专属价；兜底价目表键名大小写对不上），
   从 2026-06 起就一直算不出来。用户决定：运单金额线下算，系统不再参与，
   钱只在两个集货拼柜板块里算。整段删除，不留半死不活的代码。 */

// parseJsonArray 不再用了：/staff/prealerts 的仓库过滤已删（2026-08-31，排查报告第 7 条）；
// 全仓库引用归零后，http-utils 里的函数本体也已删除（2026-08-31 复查第 16 条收尾）
import { fail, ok, requireRole } from "../core/http-utils";
import { CLIENT_PHOTO_LOCKED_MESSAGE, clientMayAddOrderPhoto, failedUploadAction, loadProductImagesForOrders, MAX_ORDER_PRODUCT_IMAGES, saveFailedMessage } from "./product-images";
import { saveImageToDisk, deleteImageFile } from "./image-storage";
import { sanitizeRemarkForClient } from "../core/client-privacy";
import { companyContainerNosForMasking } from "../core/container-nos";
import { canSeeOperatorIdentity } from "../core/operator-visibility";
import { loadOrderTotalMetrics } from "../shipments/total-metrics";

/** 批量加载订单的产品行 */
export async function loadOrderProducts(companyId: string, orderIds: string[]): Promise<Map<string, any[]>> {
  if (orderIds.length === 0) return new Map();
  const rows = await prisma.orderProduct.findMany({
    where: { companyId, orderId: { in: [...new Set(orderIds)] } },
    orderBy: { sortOrder: "asc" },
  });
  const map = new Map<string, any[]>();
  for (const r of rows) {
    const list = map.get(r.orderId) ?? [];
    list.push({
      id: r.id, itemName: r.itemName, packageCount: r.packageCount,
      lengthCm: r.lengthCm, widthCm: r.widthCm, heightCm: r.heightCm,
      productQuantity: r.productQuantity,
      cargoType: r.cargoType,
      domesticTrackingNo: r.domesticTrackingNo,
      weightKg: r.weightKg,
    });
    map.set(r.orderId, list);
  }
  return map;
}

import { EXCEPTION_STATUSES } from "../shipments/status-flow";
import { BusinessError } from "../core/business-error";
import { assertClientNotBanned } from "../core/client-ban";
import { checkSanityAck, orderSanityIssues, recordSanityConfirmation } from "../core/data-sanity";
import { UPLOAD_IMAGE_MAX_BASE64, uploadTooLargeMessage } from "../core/upload-limit";
import { classifyStatusGroup, matchesShipmentListFilter, type ClientStatusGroup } from "../../../../../packages/shared-types/shipment-status";
import { loadPartialAhead } from "../shipments/partial-status";
import { productNamesLabel } from "../../../../../packages/shared-types/product-names";
import { CARGO_TYPES, CARGO_TYPE_HINT, strictestCargoType, type CargoType } from "../../../../../packages/shared-types/cargo-type";

/**
 * 客户端订单五分类。判断逻辑在 packages/shared-types 的 classifyStatusGroup，
 * 这里只是个转发（保留这个名字是因为本文件里有多处调用，也方便 grep）。
 *
 * 分法（口径唯一权威在共享文件里，改要去那边改）：
 *   · 没运单，或还在国内仓（created / inWarehouseCN / holdLoading）→ pending 未发出
 *   · delivered → delivered 已签收
 *   · returned / cancelled / exception → closed 退回/取消/异常
 *   · 已到仓 / 预约派送 / 派送中 → arrived 已到仓（进泰国仓到签收之前，含尾端派送）
 *   · 其余一律 → transit 在途（从国内仓发出到进泰国仓之前，含「正在卸柜」）
 *
 * ⚠️ 2026-09-03 之前这份判断在本文件里自己写了一遍，另外三处（管理员看板 KPI、
 *    管理员状态分布图、AI 问答）各用各的，同一批货能算出三个数。现在统一到共享文件。
 * ⚠️ 客户首页状态分布图（client/page.tsx 的 clientStatusData）按这个字段画，
 *    管理员端导出 Excel 的「状态组」列也按它，改口径三处一起看。
 */
function classifyClientStatusGroup(
  currentStatus: string | null | undefined,
): ClientStatusGroup {
  return classifyStatusGroup(currentStatus);
}

/**
 * 这张订单的运单是不是「待入库」（2026-10-06 到货通知）。产品图上传 / 删除用：待入库的单底稿在到货通知。
 * 只会从「待入库」变走（到货通知转正式），不会有别的路把运单变成待入库，所以事务外查一次就够。
 */
async function isPendingInboundOrder(companyId: string, orderId: string): Promise<boolean> {
  const hit = await prisma.shipment.findFirst({
    where: { companyId, orderId, currentStatus: PENDING_INBOUND },
    select: { id: true },
  });
  return Boolean(hit);
}

/** Prisma 的 Decimal | null 转 number | null（用于返回前端）。 */
function decToNumber(value: Prisma.Decimal | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return Number(value.toString());
}

/** 四个仓库的 id，跟 fcl-containers/routes.ts 的 WAREHOUSE_IDS 一致（收货确认改仓库时按名单卡，2026-09-28） */
const RECEIVE_WAREHOUSE_IDS = ["wh_yiwu_01", "wh_guangzhou_01", "wh_dongguan_01", "wh_shenzhen_01"];

/**
 * 根据仓库ID返回湘泰运单号前缀。
 */
function warehousePrefix(warehouseId: string): string {
  if (warehouseId === "wh_guangzhou_01") return "GZXT";
  if (warehouseId === "wh_yiwu_01") return "YWXT";
  if (warehouseId === "wh_dongguan_01") return "DGXT";
  if (warehouseId === "wh_shenzhen_01") return "SZXT";
  return "XT";
}

/**
 * 将日期格式化为 YYYYMMDD。
 */
function toDatePart(dateText: string): string {
  return dateText.replace(/-/g, "").slice(0, 8);
}

/**
 * 判断员工/管理员是否可编辑该订单仓库维度下的数据。
 *
 * ⚠️⚠️ **永远返回 true 是有意为之，不是没写完的 TODO。别来「修」它。**
 *
 * 2026-08-22 用户明确拍板：**「不分仓库管」**。
 * 他们一共 3 个员工，其中 1 个（「可爱」）干了全部操作的 80%，
 * 另外两个账号的「授权仓库」填的是全部三个仓库 —— 实际业务从来没按仓库分过工。
 *
 * ⚠️ **如果把这里改成「按 users.warehouseIds 放行」，第二天就会出事**：
 * 「可爱」那个账号的 warehouseIds 是空数组 `[]`，一改就等于她一个仓库都没授权，
 * 系统里干活最多的人立刻什么都改不了。要真改，必须先给她配上仓库再上线。
 *
 * （有一份第三方审计报告把这条列为「P1-2 上线阻断问题」，
 *   那是按通用 RBAC 规范说的，不了解这家公司的实际分工。用户已看过并否掉。）
 */
async function staffCanEditOrderWarehouse(
  _auth: { userId: string; role: string; companyId: string },
  _warehouseId: string,
): Promise<boolean> {
  return true;
}

/**
 * ⚠️ DEPRECATED: 当前不再使用，运单号由 generatePrealertNo() 生成。
 * 按"仓库前缀+日期+3位流水"生成湘泰运单号。
 * 如重新启用，需添加 pg_advisory_xact_lock 或 unique constraint retry 防止并发冲突。
 */
async function generateTrackingNo(warehouseId: string, arrivedAt: string): Promise<string> {
  const prefix = warehousePrefix(warehouseId);
  const datePart = toDatePart(arrivedAt);
  const base = `${prefix}${datePart}`;
  const count = await prisma.shipment.count({
    where: { trackingNo: { startsWith: base } },
  });
  const seq = String(count + 1).padStart(3, "0");
  return `${base}${seq}`;
}

/**
 * 生成预报单号：仓库前缀 + YB + 7 位序号，使用 pg_advisory_xact_lock 保证并发安全。
 */
const PREALERT_LOCK_KEY = 0x5afd00b1;

function prealertPrefix(warehouseId: string): string {
  if (warehouseId === "wh_guangzhou_01") return "GZYB";
  if (warehouseId === "wh_yiwu_01") return "YWYB";
  if (warehouseId === "wh_dongguan_01") return "DGYB";
  if (warehouseId === "wh_shenzhen_01") return "SZYB";
  return "YWYB";
}

/**
 * 2026-08-31（排查报告第 5 条）改成「在调用方的事务里取号」：
 * 原来它自己开一个事务，advisory 锁在**取完号就放掉**了，订单行还没写进去——
 * 下一个请求这时进来读到同一个最大号，两张单就会拿到同一个 GZYB 号。
 * 现在锁跟着调用方的事务走（pg_advisory_xact_lock 到提交才释放），
 * 「取号 → 写订单」全程持锁，真正做到排队生成。
 */
async function generatePrealertNo(tx: Prisma.TransactionClient, warehouseId: string): Promise<string> {
  const prefix = prealertPrefix(warehouseId);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${PREALERT_LOCK_KEY})`;

  const last = await tx.order.findFirst({
    where: { orderNo: { startsWith: prefix } },
    orderBy: { orderNo: "desc" },
    select: { orderNo: true },
  });

  let nextSeq = 1;
  if (last?.orderNo) {
    const numPart = parseInt(last.orderNo.replace(prefix, ""), 10);
    if (!Number.isNaN(numPart)) {
      nextSeq = numPart + 1;
    }
  }

  return `${prefix}${String(nextSeq).padStart(7, "0")}`;
}

/**
 * patch-shipment-bundle 专用：「剩余 + 已装走」合计后的最后一道闸（2026-09-01 Codex 复核收尾）。
 *
 * 剩余数在 handler 入口卡过、子单是分柜时各自卡过 —— **每个数单独都合法，
 * 加起来照样能爆列上限**（跟 int-guard 里 requireSumWithinInt 记的是同一类教训）：
 *   · 件数是 Int：剩余 15 亿 + 已装走 15 亿 = 30 亿 > 2147483647
 *   · 重量 Decimal(10,2) 整数部分最多 8 位（< 1 亿）、体积 Decimal(10,3) 最多 7 位（< 1000 万）
 * 不在这里拦的话，一路穿到写 orders 那一刻才炸 500「服务器繁忙」，员工不知道错在哪。
 *
 * 纯函数、不碰库；在事务里算完合计、写库之前调。超限抛 BusinessError（最外层统一翻 400）。
 * ⚠️ 传进来的重量/体积必须是**已按列精度舍过**的落库值（调用处的 roundToScale），这里只查上限。
 */
export function guardCombinedTotals(totals: {
  /** 件数合计（剩余 + 已装走），写 orders.packageCount（Int） */
  packageCount: number;
  /** 重量合计，写 orders.weightKg（Decimal(10,2)）；null = 两边都没数 */
  weightKg: number | null;
  /** 体积合计，写 orders.volumeM3（Decimal(10,3)）；null = 两边都没数 */
  volumeM3: number | null;
}): void {
  const overCount = !Number.isFinite(totals.packageCount) || totals.packageCount > PG_INT_MAX;
  // Decimal(10,2)：整数部分最多 8 位；Decimal(10,3)：最多 7 位（口径同 decimal-guard 的 maxIntegerDigits）
  const overWeight =
    totals.weightKg !== null && (!Number.isFinite(totals.weightKg) || totals.weightKg >= 10 ** 8);
  const overVolume =
    totals.volumeM3 !== null && (!Number.isFinite(totals.volumeM3) || totals.volumeM3 >= 10 ** 7);
  if (overCount || overWeight || overVolume) {
    throw new BusinessError("整单件数/重量/体积（剩余+已装走）超出系统上限，请核对");
  }
}

/**
 * 建单时填的总重量 / 总体积（2026-09-29 Codex 全系统检查）：客户建预报单、员工建单两条路原来只做 Number()，
 * 填 -5 照样存进订单和运单，一路流进方数合计、导出、分柜分摊。超管改单那条路 8-31 已经这么挡了，这里照抄口径：
 * 不小于 0、是个数，再加上列能存的范围（Decimal(10,2) 重量 < 1 亿、Decimal(10,3) 体积 < 1000 万），不然写库那步炸 500。
 * ⚠️ 不卡小数位：页面按产品行自动算出来的体积带 6 位小数，库里按列精度四舍五入是一直以来的做法。
 */
export function orderTotalsIssue(weightKg: number | null, volumeM3: number | null): string | null {
  if (weightKg !== null && (!Number.isFinite(weightKg) || weightKg < 0)) return "重量必须是不小于 0 的数字";
  if (volumeM3 !== null && (!Number.isFinite(volumeM3) || volumeM3 < 0)) return "体积必须是不小于 0 的数字";
  // 按存库时的精度舍入后再比（Codex 复查 2026-09-29）：99,999,999.999 kg 舍到两位是 1 亿，照样溢出 500
  if (weightKg !== null && Math.round(weightKg * 100) / 100 >= 10 ** 8) return "重量太大了，请核对（系统最多存 8 位整数）";
  if (volumeM3 !== null && Math.round(volumeM3 * 1000) / 1000 >= 10 ** 7) return "体积太大了，请核对（系统最多存 7 位整数）";
  return null;
}

/**
 * 建单时先把几样常被写错类型的字段理顺（2026-09-29）：
 *   · 国内快递单号（整票的、每个产品行的）只认文字；数字（直接调接口常这么传）转成文字收下，别的类型给中文提示；
 *   · 产品行的长宽高、单箱重量写成数字字符串的转成数字（见下面循环里的说明）。
 * 会改 body 里的值 —— 后面都按理顺后的用。
 */
function normalizeDomesticTrackingNos(body: { domesticTrackingNo?: unknown; products?: Array<{ domesticTrackingNo?: unknown }> }): string | null {
  const fix = (v: unknown): { ok: boolean; value?: string; why?: string } => {
    if (v === undefined || v === null) return { ok: true };
    if (typeof v === "string") return { ok: true, value: v };
    /* 只收「安全整数」：18 位这种长单号当数字传，JSON 解析那一步末几位就已经变了（123456789012345678 → …680），
       再转文字存进去就是一个错单号、后面查件对不上（Codex 复查 2026-09-30）。长单号必须按文字传 */
    if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return { ok: true, value: String(v) };
    // 传的就是数字、只是太长 / 负数 / 小数：别再说「要填文字或数字」，直接说怎么改（dsh 第三轮）
    if (typeof v === "number") return { ok: false, why: "请按文字填写（当数字传，位数太长会被改掉；也不能是负数或小数）" };
    return { ok: false, why: "要填文字或数字" };
  };
  const top = fix(body.domesticTrackingNo);
  if (!top.ok) return `国内快递单号${top.why}`;
  if (top.value !== undefined) body.domesticTrackingNo = top.value;
  for (let i = 0; i < (body.products?.length ?? 0); i += 1) {
    const row = body.products![i] as Record<string, unknown>;
    if (!row || typeof row !== "object") continue;
    const r = fix(row.domesticTrackingNo);
    if (!r.ok) return `产品行${i + 1}的国内快递单号${r.why}`;
    if (r.value !== undefined) row.domesticTrackingNo = r.value;
    /* 长宽高、单箱重量写成「"12"」这种数字字符串（直接调接口 / 老客户端）：转成数字（Codex 复查 2026-09-29）。
       原来校验放行了字符串，写库那一步 Prisma 要的是数字 → 整单 500。空字符串当没填。
       转不成数字的原样留着，交给后面的校验给中文提示。 */
    for (const key of ["lengthCm", "widthCm", "heightCm", "weightKg"]) {
      const v = row[key];
      if (typeof v !== "string") continue;
      const trimmed = v.trim();
      if (trimmed === "") { delete row[key]; continue; }
      const n = Number(trimmed);
      if (Number.isFinite(n)) row[key] = n;
    }
  }
  return null;
}

export function registerOrderRoutes(app: MinimalHttpApp): void {
  app.post("/client/prealerts", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;

    const body = (req.body ?? {}) as {
      warehouseId?: string;
      itemName?: string;
      packageCount?: number;
      packageUnit?: "bag" | "box";
      weightKg?: number;
      volumeM3?: number;
      shipDate?: string;
      domesticTrackingNo?: string;
      transportMode?: "sea" | "land";
      receiverNameTh?: string;
      receiverPhoneTh?: string;
      receiverAddressTh?: string;
      trackingNo?: string;
      remark?: string;
      /** 整票货型（2026-09-11 老板拍板：客户自己报）。只有一种货、没分产品行时用它 */
      cargoType?: string;
      products?: Array<{
        itemName: string;
        packageCount: number;
        lengthCm?: number;
        widthCm?: number;
        heightCm?: number;
        productQuantity?: number;
        weightKg?: number;
        cargoType?: string;
        domesticTrackingNo?: string;
      }>;
      /** 客户批量下单每一行的「请求编号」（2026-10-18）：重试同一行时不变，见下面建单那段 */
      requestId?: string;
    };

    // 备注只在首次建单时写入运单，不放进轨迹；空白等同未填写。
    if (body.remark != null && typeof body.remark !== "string") {
      fail(res, 400, "VALIDATION_ERROR", "备注必须是文字");
      return;
    }
    const customerRemark = body.remark?.trim() || "";
    // 按 Unicode 码点计数，表情与页面保持同一口径。
    if (Array.from(customerRemark).length > 200) {
      fail(res, 400, "VALIDATION_ERROR", "备注最多200个字");
      return;
    }

    // 国内快递单号写成数字、或者不是文字（dsh 复核 2026-09-29）：原来 .trim() 当场抛错成 500。数字转成文字收下，别的给中文提示
    {
      const dnIssue = normalizeDomesticTrackingNos(body);
      if (dnIssue) { fail(res, 400, "VALIDATION_ERROR", dnIssue); return; }
    }

    /**
     * ⚠️⚠️ **客户建单这条路以前完全没有这道校验**（2026-08-29 补）。
     *
     * 第七轮复核真调这个路由传 `packageCount: 0`，返回 200，
     * 订单/产品行/运单三处**全部存成 1** —— 老板最早报的
     * 「系统自己把箱数猜成 1」在这条路上原样还在。
     * 上一轮我只把 `/staff/orders` 接上了校验，三个后端入口修了一个。
     *
     * 下面原来那句 `Math.max(1, p.packageCount || 1)` 就是病根，
     * 连它上面那行注释「PackageCount: 0 silently coerced to 1」都写着了 ——
     * 有人早看见过，没修。
     *
     * ⚠️ 位置必须在**碰数据库之前**，三个入口都是这个规矩。
     */
    if (body.products?.length) {
      const rowIssue = validateProductRows(body.products);
      if (rowIssue) {
        fail(res, 400, "VALIDATION_ERROR", rowIssue);
        return;
      }
    }

    // 仓库不是字符串（比如传了个对象）原来 .trim() 当场抛错成 500（2026-09-28 分支审查）
    if (typeof body.warehouseId !== "string" || !body.warehouseId.trim() || (!body.itemName && !body.products?.length) || !body.transportMode) {
      fail(res, 400, "BAD_REQUEST", "missing required prealert fields");
      return;
    }
    /* 仓库只认那四个（2026-09-28 审查报告）：原来填什么存什么，客户批量导入写成「义乌」（不带「仓」字）
       就原样存成仓库 id —— 员工按仓库筛运单时这张单哪个仓都筛不出来。跟确认收货那边同一份清单。 */
    if (!RECEIVE_WAREHOUSE_IDS.includes(body.warehouseId.trim())) {
      fail(res, 400, "VALIDATION_ERROR", "仓库只能选义乌仓 / 广州仓 / 东莞仓 / 深圳仓");
      return;
    }
    // 运输方式 / 包装单位同理只认内部值（2026-10-14 全系统审查，跟员工建单一起补）
    if (body.transportMode !== "sea" && body.transportMode !== "land") {
      fail(res, 400, "VALIDATION_ERROR", "运输方式只能选海运或陆运");
      return;
    }
    if (body.packageUnit !== undefined && body.packageUnit !== null && body.packageUnit !== "box" && body.packageUnit !== "bag") {
      fail(res, 400, "VALIDATION_ERROR", "包装单位只能选箱或袋");
      return;
    }

    // 没有产品行的单子，箱数全靠订单级这个字段：正整数 + 不超过 32 位上限
    // ⚠️ 上一版漏了上限，复核实测 2147483648 能过（2026-08-29 补）
    if (!body.products?.length) {
      const pkgIssue = requirePositiveInt(parseNumericStrict(body.packageCount), "箱数");
      if (pkgIssue) {
        fail(res, 400, "VALIDATION_ERROR", pkgIssue);
        return;
      }
    }

    /**
     * 货型校验（2026-09-11）：非法值当场 400，不许静默存成普货。
     * 客户端现在有货型下拉，只会发那三个值；这道闸挡的是直接调接口的。
     */
    const cargo = readCargoTypes(body.cargoType, body.products);
    if ("error" in cargo) { fail(res, 400, "VALIDATION_ERROR", cargo.error); return; }

    // Compute products totals
    const products = body.products?.length
      ? body.products.map((p, i) => ({
          itemName: p.itemName.trim(),
          packageCount: p.packageCount,
          lengthCm: p.lengthCm ?? null,
          widthCm: p.widthCm ?? null,
          heightCm: p.heightCm ?? null,
          productQuantity: p.productQuantity ?? null, cargoType: cargo.products[i], domesticTrackingNo: p.domesticTrackingNo?.trim() || "货拉拉", weightKg: p.weightKg ?? null, sortOrder: i }))
      // 兜底分支的字段要和上面那支**完全一致**，否则联合类型里少了几个字段，
      // 下面 reduce 读 weightKg / cargoType 时会报错（2026-08-27 补齐）
      : [{
          itemName: body.itemName!.trim(),
          packageCount: Number(body.packageCount ?? 0),
          /* ⚠️ 兜底行**不带**长宽高（2026-09-29 试过带上又撤回，Codex 复查指出）：派送单导出、方数展示那些地方
             只要产品行有长宽高就按尺寸重算方数 —— 带上以后客户手填的实际体积会被尺寸算出来的数盖掉，
             分柜后的子单还会按整票箱数算。跟 CLAUDE.md 第 33 条是同一个坑：补显示字段不许顺带改方数。 */
          lengthCm: null,
          widthCm: null,
          heightCm: null,
          productQuantity: null,
          // ⚠️ domesticTrackingNo 必须和**数据库默认值**一模一样（'货拉拉'）——
          // 原来这里根本没写，createMany 传 undefined 时数据库会填默认值；
          // 显式写出来是为了类型对齐，**不能顺手改成别的值**。
          // 货型 2026-09-11 起改成跟整票一致：客户端没分产品行时会发整票货型，
          // 原来写死 "normal" 会把客户选的「商检」丢掉（空着仍然是 normal）。
          cargoType: cargo.order,
          // 2026-09-29：客户填了国内快递单号就用他填的（跟员工建单那条路一样），没填才是默认的「货拉拉」。
          // 原来一律写「货拉拉」，客户页面优先显示产品行，看到的就是「货拉拉」而不是自己填的单号。
          domesticTrackingNo: body.domesticTrackingNo?.trim() || "货拉拉",
          weightKg: null,
          sortOrder: 0,
        }];

    // ⚠️ 不许 `Math.max(1, ...)`：上面已经卡死必须是正整数，这里再兜一次
    // 等于把校验的结果又抹掉一遍（2026-08-29 去掉）
    const totalPkg = products.reduce((s, p) => s + p.packageCount, 0);
    const totalWeight = products.reduce((s, p) => s + (p.weightKg ?? 0) * p.packageCount, 0);
    /* ⚠️ 只有客户**真的分了产品行**才按产品行的尺寸算整票体积（Codex 复查 2026-09-29，CLAUDE.md 第 33 条同一个坑）：
       不分产品行时，下面那条兜底行 2026-09-29 起带上了客户填的长宽高（只为了明细里有尺寸可看），
       要是也拿它重算，客户手填的实际体积（比如量出来 0.5 方）会被尺寸算出来的 0.072 方盖掉。 */
    const totalVol = body.products?.length ? products.reduce((s, p) => {
      if (p.lengthCm && p.widthCm && p.heightCm) return s + (p.lengthCm * p.widthCm * p.heightCm * p.packageCount) / 1_000_000;
      return s;
    }, 0) : 0;
    const primaryName = products[0].itemName;

    if (!body.warehouseId?.trim() || !primaryName || !body.transportMode) {
      fail(res, 400, "BAD_REQUEST", "missing required prealert fields");
      return;
    }

    const now = new Date().toISOString();
    // 没填发货 / 到仓日期就用「北京时间的今天」（2026-09-29 实跑发现）：后端跑在 UTC，原来取 UTC 的今天，北京早上 8 点前建的单记成昨天
    // 不是文字（数字、对象……）先 400（Codex 第 10 轮：原来直接 .trim() 抛错成 500）；没传 / 空着照旧当北京今天
    const rawShipDate: unknown = body.shipDate;
    if (rawShipDate !== undefined && rawShipDate !== null && typeof rawShipDate !== "string") {
      fail(res, 400, "BAD_REQUEST", "发货日期格式不对，请写成 2026-08-29 这种格式");
      return;
    }
    const shipDateText = (typeof rawShipDate === "string" ? rawShipDate.trim() : "") || new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    /* 只认 YYYY-MM-DD，而且回头核对年月日（2026-10-14 全系统审查）：原来只判 new Date 是不是 NaN，
       「2026-02-31」会被顺延成 3 月 3 日、不算错，库里就存着原文「2026-02-31」。员工建单那条路 08-29 起就这么核了 */
    const shipDateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(shipDateText);
    const shipDate = shipDateParts ? new Date(`${shipDateText}T00:00:00.000Z`) : new Date(NaN);
    if (
      !shipDateParts || Number.isNaN(shipDate.getTime()) ||
      shipDate.getUTCFullYear() !== Number(shipDateParts[1]) ||
      shipDate.getUTCMonth() + 1 !== Number(shipDateParts[2]) ||
      shipDate.getUTCDate() !== Number(shipDateParts[3])
    ) {
      fail(res, 400, "BAD_REQUEST", `发货日期「${shipDateText}」不是有效日期，请写成 2026-08-29 这种格式`);
      return;
    }
    const manualWeightKg = body.weightKg === undefined || body.weightKg === null ? null : Number(body.weightKg);
    const manualVolumeM3 = body.volumeM3 === undefined || body.volumeM3 === null ? null : Number(body.volumeM3);
    // 负数 / 不是数字 / 超出能存的范围：碰数据库之前挡（2026-09-29 Codex 全系统检查：原来 -12.34 kg、-0.5 方照样存进订单和运单）
    const totalsIssue = orderTotalsIssue(manualWeightKg, manualVolumeM3);
    if (totalsIssue) { fail(res, 400, "VALIDATION_ERROR", totalsIssue); return; }
    /* 2026-08-31（排查报告第 5 条）：内部编号加随机后缀。
       原来 orderId / shipmentId 只用当前毫秒数，两个客户（或一个客户双击提交）
       撞同一毫秒就撞主键报错；同文件写轨迹编号（sl_）和派送单号（admin-ops 的 lm_）
       早就是「时间戳 + 随机后缀」的写法，这里对齐。 */
    /* 客户批量下单的「请求编号」（2026-10-18 全系统审查第一档第 5 条；Codex 第 1、2 轮）：每一行在预览时给一个随机编号，重试同一行不变。
       服务器已经建好、回话却在路上丢了（断网 / 网关切换），页面当成没下成，客户点重试 —— 原来每次都新建一张，多出重复的预报单和运单。
       现在编号直接拿来当订单 id（订单 id 本来就是文字主键，不用加表加列）：这个 id 已经有了，就把第一次的结果原样回给页面、不再建；
       两个同编号的请求同时进来，后到的撞主键（P2002）也按「已经建好」回。不带编号（单张下单、上线那一刻开着的老页面）照旧每次新建 */
    const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
    if (body.requestId !== undefined && body.requestId !== null && !/^[A-Za-z0-9-]{16,64}$/.test(requestId)) {
      fail(res, 400, "VALIDATION_ERROR", "请求编号格式不对，请刷新页面后重新上传");
      return;
    }
    const orderId = requestId ? `o_req_${requestId}` : `o_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    /** 这个编号已经建过单：是自己的就回第一次的结果，不是自己的（别的客户 / 别的公司，正常碰不上）409 */
    const replyIfAlreadyCreated = async (): Promise<boolean> => {
      if (!requestId) return false;
      const existing = await prisma.order.findUnique({ where: { id: orderId }, select: { companyId: true, clientId: true, orderNo: true, createdAt: true } });
      if (!existing) return false;
      if (existing.companyId !== auth.companyId || existing.clientId !== auth.userId) {
        fail(res, 409, "VALIDATION_ERROR", "请求编号已经被用过了，请刷新页面后重新上传");
        return true;
      }
      ok(res, { prealertId: orderId, trackingNo: existing.orderNo, createdAt: existing.createdAt.toISOString(), alreadyCreated: true });
      return true;
    };
    if (await replyIfAlreadyCreated()) return;

    /* 数不太正常就先提醒（2026-12-22 老板，core/data-sanity.ts）：客户自己报的预报单也一样（电脑页面、手机 app 都走这里）。
       用要写进库的那份数算（下面建订单用的同一套：产品行合计 > 0 用合计，否则用手填的整票数）；没带对 sanityAck 就 409，一个字不写 */
    const sanity = checkSanityAck(
      orderSanityIssues(
        { packageCount: totalPkg, weightKg: totalWeight > 0 ? totalWeight : manualWeightKg, volumeM3: totalVol > 0 ? totalVol : manualVolumeM3 },
        products,
      ),
      null,
      (body as { sanityAck?: unknown }).sanityAck,
      primaryName || undefined,
    );

    /* 2026-08-31（排查报告第 5 条）：取号、订单、产品行、运单、首条轨迹
       全部包进同一个事务。原来是四次各写各的，中间任何一步失败前面的不回滚，
       会留下「有订单没运单、没轨迹」的半套数据——客户列表里看得到这张单，
       但没运单号、装不了柜，只能找技术手工补。写法照同文件「确认收货」那条路；
       这里全是新建行、没有并发改同一行的问题，所以不需要行锁和锁后重读
       （取号的排队靠 generatePrealertNo 里的 advisory 锁，锁到提交才放）。 */
    let orderNo: string;
    try {
    orderNo = await prisma.$transaction(async (tx) => {
      const newOrderNo = await generatePrealertNo(tx, body.warehouseId!.trim());
      /* 封禁的账号不许再报预报单（2026-10-17，core/client-ban.ts；dsh 第 2 轮）：登录检查在进门时读一次，
         读完到这里提交之间超管刚好封了，单子照样会落进来 —— 在取号锁之后、建单之前跟封禁排一次队、再读一次 */
      await assertClientNotBanned(tx, auth.companyId, auth.userId, "账号已被封禁");
      await tx.order.create({
        data: {
          id: orderId,
          companyId: auth.companyId,
          clientId: auth.userId,
          warehouseId: body.warehouseId!.trim(),
          batchNo: null,
          orderNo: newOrderNo,
          approvalStatus: "shipped",
          itemName: primaryName,
          productQuantity: 0,
          packageCount: totalPkg,
          packageUnit: body.packageUnit ?? "box",
          weightKg: totalWeight > 0 ? (totalWeight as unknown as Prisma.Decimal) : (manualWeightKg as unknown as Prisma.Decimal | null),
          volumeM3: totalVol > 0 ? totalVol : (manualVolumeM3 as unknown as Prisma.Decimal | null),
          receivableAmountCny: null,
          receivableCurrency: "CNY",
          shipDate: shipDateText,
          domesticTrackingNo: body.domesticTrackingNo ?? null,
          transportMode: body.transportMode!,
          // 订单这一层的货型（2026-09-11 补）：原来这条路**根本没写这个字段**，
          // 一律吃数据库默认的 normal，客户选了商检也看不出来。
          // 有产品行时取最严的那个（特别 > 敏感 > 商检 > 普货），跟批量导入同一个口径。
          cargoType: body.products?.length ? strictestCargoType(cargo.products) : cargo.order,
          receiverNameTh: body.receiverNameTh?.trim() || "",
          receiverPhoneTh: body.receiverPhoneTh?.trim() || "",
          receiverAddressTh: body.receiverAddressTh?.trim() || "",
          statusGroup: "unfinished",
        },
      });

      // Create product records (批量插入)
      if (products.length > 0) {
        await tx.orderProduct.createMany({
          data: products.map((p, i) => ({
            companyId: auth.companyId,
            orderId,
            itemName: p.itemName,
            packageCount: p.packageCount,
            lengthCm: p.lengthCm ?? null,
            widthCm: p.widthCm ?? null,
            heightCm: p.heightCm ?? null,
            productQuantity: p.productQuantity ?? null,
            cargoType: p.cargoType,
            domesticTrackingNo: p.domesticTrackingNo,
            // 2026-08-31（排查报告第 6 条）：客户逐行填的单箱重量原来漏写这一列，
            // 总重算对了、明细行全存成空，员工端打开看重量列全空。员工建单那条路
            // （下面 /staff/orders）一直是存的，这里补齐对齐。
            weightKg: p.weightKg,
            sortOrder: i,
          })),
        });
      }

      // 同步创建运单（预报单=运单号）
      const shipmentId = `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      await tx.shipment.create({
        data: {
          id: shipmentId,
          companyId: auth.companyId,
          orderId,
          trackingNo: newOrderNo,
          remark: customerRemark ? `客户备注：${customerRemark}` : null,
          batchNo: null,
          currentStatus: "created",
          weightKg: totalWeight > 0 ? (totalWeight as unknown as Prisma.Decimal) : (manualWeightKg as unknown as Prisma.Decimal | null),
          volumeM3: totalVol > 0 ? (totalVol as unknown as Prisma.Decimal) : (manualVolumeM3 as unknown as Prisma.Decimal | null),
          packageCount: totalPkg,
          packageUnit: body.packageUnit ?? "box",
          transportMode: body.transportMode!,
          domesticTrackingNo: body.domesticTrackingNo ?? null,
          warehouseId: body.warehouseId!.trim(),
        },
      });

      // 2026-08-06：轨迹的起点。原来建单不写任何轨迹，客户查件最早只能看到「已装柜」，
      // 前面从预报到装柜的十天半个月是空白（生产实测「已创建」轨迹条数为 0）。
      await tx.statusLog.create({
        data: {
          id: `sl_new_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          companyId: auth.companyId, shipmentId,
          // 客户自己下的预报：操作人记唛头，不记客户名字（2026-09-19，见 operatorNameForDisplay）
          operatorId: auth.userId, operatorRole: auth.role, operatorName: auth.userId,
          fromStatus: "created", toStatus: "created",
          remark: "客户已提交预报，等待国内仓收货",
          nextStop: "国内仓",
          changedAt: new Date(),
        },
      });

      if (sanity) {
        await recordSanityConfirmation(tx, { companyId: auth.companyId, auth, targetType: "order", targetId: orderId, label: newOrderNo, source: "client_prealerts", ack: sanity });
      }
      // ⚠️ 事务回调必须 return，外层才拿得到值（CLAUDE.md 强制检查第 7 条）
      return newOrderNo;
    });
    } catch (error) {
      // 同一个请求编号的两个请求同时进来：后到的建订单撞主键 —— 先到的那张已经建好了，按「已经建好」回（上面那段的注释）
      if ((error as { code?: string })?.code === "P2002" && (await replyIfAlreadyCreated())) return;
      throw error;
    }

    ok(res, { prealertId: orderId, trackingNo: orderNo, createdAt: now });
  });

  /**
   * 员工/管理员确认收货：核实数据并标记预报单为已收货。
   */
  app.post("/staff/prealerts/receive", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;

    const body = (req.body ?? {}) as {
      orderId?: string;
      itemName?: string;
      packageCount?: number;
      packageUnit?: "bag" | "box";
      weightKg?: number;
      volumeM3?: number;
      productQuantity?: number;
      domesticTrackingNo?: string;
      /** 员工真改过国内单号（2026-10-14）：带了才同步到运单 / 唯一那行产品；不带（老页面）照旧只改订单 */
      domesticTrackingNoEdited?: boolean;
      transportMode?: "sea" | "land";
      cargoType?: string;
      /* 2026-08-31（排查报告第 1 条 → 深夜老板重申「钱只在集货里」）：
         弹窗里的柜号随收货保存；「应收金额」一度接进来过，当晚按老板拍板拆除 ——
         普通运单不录钱，跟 2026-08-07「运单不再涉及金额」保持一致。 */
      batchNo?: string;
      /* 2026-09-28 审查修复 #12：收货弹窗一直能改「仓库」「发货日期」，点确认也提示成功，
         但接口根本不收这两个字段 —— 员工以为改好了，库里还是老的。现在收，且照建单那套校验。 */
      warehouseId?: string;
      shipDate?: string;
    };
    // 单号不是文字原来 .trim 直接 500（2026-09-29 实跑发现），按「没传」处理
    const orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
    if (!orderId) { fail(res, 400, "BAD_REQUEST", "orderId is required"); return; }
    // 运输方式 / 包装单位传了就只认内部值（2026-10-14 全系统审查，跟建单一起补）；没传照旧不动
    if (body.transportMode && body.transportMode !== "sea" && body.transportMode !== "land") {
      fail(res, 400, "VALIDATION_ERROR", "运输方式只能选海运或陆运");
      return;
    }
    if (body.packageUnit && body.packageUnit !== "box" && body.packageUnit !== "bag") {
      fail(res, 400, "VALIDATION_ERROR", "包装单位只能选箱或袋");
      return;
    }
    let receiveWarehouseId: string | undefined;
    if (body.warehouseId !== undefined && body.warehouseId !== null && String(body.warehouseId).trim() !== "") {
      const w = String(body.warehouseId).trim();
      if (!RECEIVE_WAREHOUSE_IDS.includes(w)) { fail(res, 400, "VALIDATION_ERROR", "请选择仓库（义乌 / 广州 / 东莞 / 深圳）"); return; }
      receiveWarehouseId = w;
    }
    let receiveShipDate: string | undefined;
    if (body.shipDate !== undefined && body.shipDate !== null && String(body.shipDate).trim() !== "") {
      const raw = String(body.shipDate).trim();
      // 只认 YYYY-MM-DD 且要回头核对年月日（new Date("2026-02-31") 不报错、会顺延成 3-03，整柜那边 9-24 踩过）
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
      const d = m ? new Date(`${raw}T00:00:00.000Z`) : null;
      if (!m || !d || Number.isNaN(d.getTime())
        || d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() + 1 !== Number(m[2]) || d.getUTCDate() !== Number(m[3])) {
        fail(res, 400, "VALIDATION_ERROR", `发货日期要写成 2026-09-01 这种格式，而且得是真实存在的日子（收到「${raw}」）`);
        return;
      }
      receiveShipDate = raw;
    }

    /**
     * ⚠️⚠️ **确认收货是「把仓库实收的数字定下来」，写错就一路错到底**（2026-08-29 第九轮收紧）。
     *
     * 原来这里只判 `Number.isFinite(n) && n >= 0`，复核用真实 handler 夹具
     * 传一整套 0 进来，**返回 200，件数/重量/方数全部准备写成 0**。
     * 三个毛病：
     *   · `0` 被放行 —— 仓库收到的货不可能是 0 件、0 公斤、0 方；
     *     写成 0 之后方数没了，而仓库版集货是「方数 × 单价」收费的
     *   · 小数和超 32 位上限被放行 —— packageCount / productQuantity 在库里是 `Int`
     *   · 先 `Number(...)` 再判 —— `Number(true)` 是 1，JSON 传布尔能当成 1 件
     *
     * ⚠️ 位置放在**碰数据库之前**（2026-08-29 挪的），跟别的入口一个规矩：
     *    参数本来就不合法的请求不该先查一轮库；而且自测想验它就得连库。
     * ⚠️ 只校验**传了的**字段：员工可以只改箱数、不动重量，没传的不该被逼着填。
     */
    let receivePackageCount: number | undefined;
    if (body.packageCount !== undefined) {
      const n = parseNumericStrict(body.packageCount);
      const issue = requirePositiveInt(n, "箱数");
      if (issue) { fail(res, 400, "VALIDATION_ERROR", issue); return; }
      receivePackageCount = n;
    }
    let receiveProductQuantity: number | undefined;
    if (body.productQuantity !== undefined) {
      const n = parseNumericStrict(body.productQuantity);
      const issue = requirePositiveInt(n, "产品数量");
      if (issue) { fail(res, 400, "VALIDATION_ERROR", issue); return; }
      receiveProductQuantity = n;
    }
    /**
     * 重量和方数在库里是 `Decimal`，不是 `Int`，所以不能用整数那套闸；
     * 但同样不许是 0、负数、非数字 —— 收到的货不可能没有重量、没有体积。
     */
    /**
     * ⚠️⚠️ 重量和方数要按**数据库精度**卡，光判「大于 0」不够（2026-08-29 第十轮改）。
     *
     * 上一版我只加了 `n > 0`，复核当场用真实夹具打穿：
     *   重量 0.001 kg → `Decimal(10,2)` **存成 0.00**
     *   方数 0.0001 m³ → `Decimal(10,3)` **存成 0.000**
     * 「不能写 0」只修了表面 —— 换成一个很小的正数，照样存进去是 0。
     * 而仓库版集货是「方数 × 单价」收费的，方数变 0 这一票就白送了。
     * 超大数则会写库 500。
     *
     * ⚠️ 两列精度**不一样**：Order/Shipment 的 weightKg 是 (10,2)、volumeM3 是 (10,3)。
     *    别拿同一套规格去卡，会误伤合法的三位小数方数。
     */
    let receiveWeightKg: number | undefined;
    if (body.weightKg !== undefined && body.weightKg !== null) {
      const issue = requireDecimal(body.weightKg, "重量(kg)", DECIMAL_10_2);
      if (issue) { fail(res, 400, "VALIDATION_ERROR", issue); return; }
      receiveWeightKg = parseNumericStrict(body.weightKg);
    }
    let receiveVolumeM3: number | undefined;
    if (body.volumeM3 !== undefined && body.volumeM3 !== null) {
      const issue = requireDecimal(body.volumeM3, "体积(m³)", DECIMAL_10_3);
      if (issue) { fail(res, 400, "VALIDATION_ERROR", issue); return; }
      receiveVolumeM3 = parseNumericStrict(body.volumeM3);
    }
    // 柜号：trim 后存；传空串当「没填」，不去清掉订单上已有的柜号
    const receiveBatchNo =
      typeof body.batchNo === "string" && body.batchNo.trim() ? body.batchNo.trim() : undefined;

    const order = await prisma.order.findFirst({
      where: { id: orderId, companyId: auth.companyId },
      // currentStatus 是写「已入库」轨迹时要用的 fromStatus（2026-08-06；2026-09-02 起还要拿它判断该不该推状态）
      /* 只拿**父单**（2026-09-28 审查报告）：原来 take: 1 不带条件也不排序，分过柜的单
         （装柜不看有没有确认收货，客户预报的单先装走再补确认收货是会有的）可能拿到某张子单，
         收货填的重量、方数、柜号和「已入库」那条轨迹就写到子单上去了，运单列表（只列父单）上看不到。 */
      include: { shipments: { where: { parentTrackingNo: null }, orderBy: { createdAt: "asc" }, take: 1, select: { id: true, currentStatus: true } } },
    });
    if (!order) { fail(res, 404, "NOT_FOUND", "order not found"); return; }
    if (order.approvalStatus === "received") {
      fail(res, 400, "VALIDATION_ERROR", "已确认收货");
      return;
    }
    // 2026-10-06：待入库的单先挡一道给个好看的提示，真正说了算的是事务里锁内重读那道
    if (order.shipments[0]?.currentStatus === PENDING_INBOUND) {
      fail(res, 400, "BAD_REQUEST", PENDING_INBOUND_EDIT_ELSEWHERE_MESSAGE);
      return;
    }
    /* 只有客户报的、还没收货的预报单（shipped）才能「确认收货」（2026-10-16 dsh 审查）：预报单页只列 shipped / received，
       员工建的单、到货通知转出来的单（approved）页面上从来没有这个按钮 —— 后端却放行，员工直接发请求就能改它们的资料
       （到货通知转出来的正式运单在「运单管理」的「编辑运单」里改，2026-10-19 起员工也能改）。锁里还会再核一遍 */
    if (order.approvalStatus !== "shipped") {
      fail(res, 400, "BAD_REQUEST", NOT_A_PENDING_PREALERT_MESSAGE);
      return;
    }

    const now = new Date();
    const updateData: any = {
      approvalStatus: "received",
      statusGroup: "unfinished",
      updatedAt: now,
    };
    if (body.itemName?.trim()) updateData.itemName = body.itemName.trim();
    if (receivePackageCount !== undefined) updateData.packageCount = receivePackageCount;
    if (body.packageUnit) updateData.packageUnit = body.packageUnit;
    if (receiveWeightKg !== undefined) updateData.weightKg = receiveWeightKg as any;
    if (receiveVolumeM3 !== undefined) updateData.volumeM3 = receiveVolumeM3 as any;
    if (receiveProductQuantity !== undefined) updateData.productQuantity = receiveProductQuantity;
    if (body.transportMode) updateData.transportMode = body.transportMode;
    // 改单时也校验货型（2026-09-11）：原来传什么写什么
    if (body.cargoType !== undefined && String(body.cargoType).trim() !== "") {
      const edited = readCargoTypes(body.cargoType, undefined);
      if ("error" in edited) { fail(res, 400, "VALIDATION_ERROR", edited.error); return; }
      updateData.cargoType = edited.order;
    }
    // 去首尾空格再存（2026-10-14：跟同步到运单 / 产品行的是同一个值）
    if (typeof body.domesticTrackingNo === "string" && body.domesticTrackingNo.trim()) updateData.domesticTrackingNo = body.domesticTrackingNo.trim();
    // 2026-08-31（排查报告第 1 条）：柜号传了才写，没传不动
    if (receiveBatchNo !== undefined) updateData.batchNo = receiveBatchNo;
    // 2026-09-28（#12）：仓库、发货日期同样「传了才写」
    if (receiveWarehouseId !== undefined) updateData.warehouseId = receiveWarehouseId;
    if (receiveShipDate !== undefined) updateData.shipDate = receiveShipDate;

    /**
     * ⚠️⚠️ **订单 + 运单 + 轨迹必须在同一个事务里**（2026-08-29 第九轮改）。
     *
     * 原来是三次独立的 `prisma.*` 写：
     *   ① order.update  ② shipment.update  ③ statusLog.create
     * 中间任何一步失败，就留下**半套数据** —— 比如订单已经是「已收货」、
     * 运单的件数重量还是旧的、客户轨迹里没有「国内仓已收货」那条。
     * 而且两个仓管同时点确认收货，会各写一条到仓轨迹（客户看到两条一样的）。
     *
     * ⚠️ 锁序【订单 → 运单】，跟删订单那两条路一致。
     * ⚠️ 「锁只保证不同时，不保证数据没变」：锁完必须**重查**审批状态，
     *    不能接着用事务外那份 order（CLAUDE.md 第 28 条）。
     */
    await prisma.$transaction(async (tx) => {
      /* FOR NO KEY UPDATE，不用 FOR UPDATE（2026-09-28 分支审查 Codex 复看第 4 条，一次性库真跑复现过）：
         装柜是「先锁父运单 → 再插子运单」，插子运单时外键要对这张订单取 KEY SHARE。这里要是 FOR UPDATE，
         跟装柜同时发生就互相等 —— PostgreSQL 判死锁、中止装柜那一边。这里只改订单的普通列、不改主键，
         NO KEY UPDATE 够用：两个编辑 / 收货之间照样排队，只是不再挡装柜插子单的外键检查。 */
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} AND company_id = ${auth.companyId} FOR NO KEY UPDATE`;
      const fresh = await tx.order.findFirst({
        where: { id: orderId, companyId: auth.companyId },
        select: { approvalStatus: true, itemName: true },
      });
      if (!fresh) throw new BusinessError("订单不存在", 404, "NOT_FOUND");
      if (fresh.approvalStatus === "received") {
        // 上面那道「已确认收货」的判断是在事务外做的，两个人同时点会双双通过
        throw new BusinessError("这张单刚刚已经被确认收货了，本次没有重复执行，请刷新后再看");
      }
      if (fresh.approvalStatus !== "shipped") throw new BusinessError(NOT_A_PENDING_PREALERT_MESSAGE);

      /**
       * ⚠️ 锁完运单要**重新读一遍它的状态**（2026-08-29 第十轮补）。
       * 上一版锁是加了，但下面写轨迹的 `fromStatus` 用的还是**事务外**
       * 那份 `order.shipments[0].currentStatus` ——
       * 等锁的这段时间里运单被别的流程推进了，轨迹上就会记一个旧状态。
       * 「锁只保证不同时，不保证数据没变」（CLAUDE.md 第 28 条）——
       * 这条我在别处修过好几次了，这里又忘了。
       */
      const shipment = order.shipments[0];
      let freshShipmentStatus: string | undefined;
      /* 这票货已经装走多少（2026-09-28 分支审查）：先装柜、后补确认收货的单，货已经在子单上了。
         全系统口径是「订单存整票、父单存还剩没装的」（admin/routes.ts 超管编辑那条路同一个算法）。
         原来这里把收货填的整票数原样写回父单 —— 整票装走（父单剩 0）的单一补确认收货，父单又变回整票，
         同一批货能再装一个柜，父单状态也从此不跟子单走（parent-status.ts 见父单还有件数就不同步）。 */
      let loadedPackageCount = 0;
      let loadedWeightKg = 0;
      let loadedVolumeM3 = 0;
      let loadedChildren = 0;
      /** 提醒框上写的是哪一票（锁内重读的运单号） */
      let receiveLabel: string | undefined;
      /** 锁内读的原单号、收货前原单剩几箱：收货写完以后重算原单状态用（2026-12-27，计划书 #1） */
      let lockedParentNo: string | undefined;
      let lockedParentPkg: number | null = null;
      if (shipment) {
        await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${shipment.id} FOR UPDATE`;
        const s2 = await tx.shipment.findUnique({
          where: { id: shipment.id },
          // packageCount：收货写完以后重算原单状态要用「改之前」的箱数（2026-12-27，计划书 #1）
          select: { currentStatus: true, trackingNo: true, transportMode: true, packageCount: true, order: { select: { transportMode: true } } },
        });
        freshShipmentStatus = s2?.currentStatus ?? shipment.currentStatus;
        receiveLabel = s2?.trackingNo ?? undefined;
        lockedParentNo = s2?.trackingNo ?? undefined;
        lockedParentPkg = s2?.packageCount ?? null;
        /* 2026-10-06「待入库」的单不从这里收货：它是到货通知转过来的、底稿在到货通知（审查抓到这是第四个能改它的口子）。
           用锁内重读的状态判断（CLAUDE.md 第 28 条）。 */
        if (isOriginTransferStatus(freshShipmentStatus)) throw new BusinessError(TRANSFER_LOCKED_MESSAGE);
        if (freshShipmentStatus === PENDING_INBOUND) throw new BusinessError(PENDING_INBOUND_EDIT_ELSEWHERE_MESSAGE);
        if (s2) await guardLoadedModeEdit(tx, auth.companyId, orderId, body.transportMode, [s2]);
        if (s2?.trackingNo) {
          // 父单已锁：装柜要改父单剩余量，拿不到这把锁就建不了新子单，这里读到的就是准数
          const loaded = await tx.shipment.aggregate({
            where: { companyId: auth.companyId, parentTrackingNo: s2.trackingNo },
            _sum: { packageCount: true, weightKg: true, volumeM3: true },
            _count: true,
          });
          loadedChildren = loaded._count;
          loadedPackageCount = loaded._sum.packageCount ?? 0;
          loadedWeightKg = loaded._sum.weightKg == null ? 0 : Number(loaded._sum.weightKg.toString());
          loadedVolumeM3 = loaded._sum.volumeM3 == null ? 0 : Number(loaded._sum.volumeM3.toString());
        }
      }
      // 舍入位数跟数据库列一致（重量 Decimal(10,2)、体积 Decimal(10,3)），同超管编辑
      const roundToScale = (n: number, scale: number): number => {
        const f = 10 ** scale;
        return Math.round((n + Number.EPSILON) * f) / f;
      };
      if (loadedChildren > 0) {
        if (receivePackageCount !== undefined && receivePackageCount < loadedPackageCount) {
          throw new BusinessError(`实收箱数（${receivePackageCount}）比已经装柜的 ${loadedPackageCount} 箱还少 —— 这票货先装了柜，这里要填整票实收的数，本次没有保存。`);
        }
        if (receiveWeightKg !== undefined && receiveWeightKg + 0.005 < loadedWeightKg) {
          throw new BusinessError(`实收重量（${receiveWeightKg} kg）比已经装柜的 ${roundToScale(loadedWeightKg, 2)} kg 还少 —— 这票货先装了柜，这里要填整票实收的数，本次没有保存。`);
        }
        if (receiveVolumeM3 !== undefined && receiveVolumeM3 + 0.0005 < loadedVolumeM3) {
          throw new BusinessError(`实收体积（${receiveVolumeM3} m³）比已经装柜的 ${roundToScale(loadedVolumeM3, 3)} m³ 还少 —— 这票货先装了柜，这里要填整票实收的数，本次没有保存。`);
        }
      }

      /* 数不太正常就先提醒（2026-12-22 老板，core/data-sanity.ts）：实收的数跟库里原来那份（客户报的）比，
         问题一模一样（数没动，或者客户报的时候已经是同一份）就不再提醒。订单行已锁，在锁内读。
         产品行：下面只有「一个产品行」时才跟着改箱数，这里算 next 用同一个规矩 */
      const cur = await tx.order.findFirst({
        where: { id: orderId, companyId: auth.companyId },
        select: {
          orderNo: true, packageCount: true, weightKg: true, volumeM3: true,
          products: { select: { itemName: true, packageCount: true, weightKg: true }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
        },
      });
      const curProducts = cur?.products ?? [];
      /* 只有一个产品行时，下面会跟着改箱数、改品名（跟订单锁内的原品名不一样才动）—— 这里照同一个规矩算 next，
         弹框和确认记录里写的才是存下的那份（dsh 第 1 轮）。品名那条规矩见下面「品名：只有一行产品时产品行跟着改」 */
      const renamedTo = (body.itemName?.trim() ?? "") && body.itemName!.trim() !== fresh.itemName ? body.itemName!.trim() : null;
      const nextProducts = curProducts.length === 1
        ? [{
            ...curProducts[0],
            ...(receivePackageCount !== undefined ? { packageCount: receivePackageCount } : {}),
            ...(renamedTo ? { itemName: renamedTo } : {}),
          }]
        : curProducts;
      const sanity = checkSanityAck(
        orderSanityIssues(
          { packageCount: receivePackageCount ?? cur?.packageCount, weightKg: receiveWeightKg ?? cur?.weightKg, volumeM3: receiveVolumeM3 ?? cur?.volumeM3 },
          nextProducts,
        ),
        cur ? orderSanityIssues(cur, curProducts) : null,
        (body as { sanityAck?: unknown }).sanityAck,
        receiveLabel ?? cur?.orderNo ?? undefined,
      );

      await tx.order.update({ where: { id: orderId }, data: updateData });
      if (sanity) {
        await recordSanityConfirmation(tx, { companyId: auth.companyId, auth, targetType: "order", targetId: orderId, label: receiveLabel ?? cur?.orderNo ?? orderId, source: "staff_prealerts_receive", ack: sanity });
      }

      /* 改了箱数、而这票只有一个产品行：那一行跟着改成实收数（2026-10-08 到货通知修复第 2 轮）。
         原来只改订单和运单，产品行还是客户报的数 —— 列表「总箱数」、详情、打印标签都按产品行算，
         客户报 7、实收 9 就打出「1/7…7/7」，少 2 张标签看着却像打全了。
         多个产品行时分不清是哪一行多了 / 少了，不替人猜：产品行不动，打印那边对不上会拦住，提示去运单管理按产品行改。
         订单行上面已锁（FOR NO KEY UPDATE），产品行在锁内读、锁内改。 */
      if (receivePackageCount !== undefined) {
        const productRows = await tx.orderProduct.findMany({
          where: { orderId, companyId: auth.companyId },
          select: { id: true, packageCount: true },
        });
        if (productRows.length === 1 && productRows[0].packageCount !== receivePackageCount) {
          await tx.orderProduct.update({ where: { id: productRows[0].id }, data: { packageCount: receivePackageCount } });
        }
      }
      /* 品名：只有一行产品时产品行跟着改（2026-10-18 全系统审查 A-P2-1）。原来只改订单和运单，产品行还是客户报的名字 ——
         客户列表、三端导出、员工卡片都按产品行显示，改了等于没改。多行产品分不清改的是哪一行，产品行不动。
         只认真改了的：跟订单锁内的原品名不一样才动（页面不管改没改都会把原品名带上来，原样带回来的不碰产品行） */
      const receiveItemName = body.itemName?.trim() ?? "";
      if (receiveItemName && receiveItemName !== fresh.itemName) {
        const productRows = await tx.orderProduct.findMany({
          where: { orderId, companyId: auth.companyId },
          select: { id: true },
        });
        if (productRows.length === 1) {
          await tx.orderProduct.update({ where: { id: productRows[0].id }, data: { itemName: receiveItemName } });
        }
      }
      /* 国内单号：只有一行产品时产品行跟着改（2026-10-14 全系统审查）。原来只写订单那一格，
         员工 / 超管运单列表、搜索、导出读的是运单和产品行上的号，改了等于没改。多行产品分不清改的是哪一行，产品行不动。
         ⚠️ 只认带了「员工真改过」标记的（Codex 第 4 轮）：上线那一刻还开着的老页面不管改没改都发号（默认是第一行产品的
         「货拉拉」），不认标记的话会拿它把运单上的真号盖掉；不带标记照旧只改订单那一格 */
      const receiveDomesticNo = body.domesticTrackingNoEdited === true && typeof body.domesticTrackingNo === "string" ? body.domesticTrackingNo.trim() : "";
      if (receiveDomesticNo) {
        const productRows = await tx.orderProduct.findMany({
          where: { orderId, companyId: auth.companyId },
          select: { id: true },
        });
        if (productRows.length === 1) {
          await tx.orderProduct.update({ where: { id: productRows[0].id }, data: { domesticTrackingNo: receiveDomesticNo } });
        }
      }

      // 同步更新运单
      if (shipment) {
        const sUpdate: any = { updatedAt: now };
        // 父单存「还剩没装的」：没拆过柜就是整票；拆过的减掉子单已装走的
        if (receiveWeightKg !== undefined) {
          sUpdate.weightKg = (loadedChildren > 0 ? Math.max(0, roundToScale(receiveWeightKg - loadedWeightKg, 2)) : receiveWeightKg) as any;
        }
        if (receiveVolumeM3 !== undefined) {
          sUpdate.volumeM3 = (loadedChildren > 0 ? Math.max(0, roundToScale(receiveVolumeM3 - loadedVolumeM3, 3)) : receiveVolumeM3) as any;
        }
        if (receivePackageCount !== undefined) {
          sUpdate.packageCount = loadedChildren > 0 ? receivePackageCount - loadedPackageCount : receivePackageCount;
        }
        if (body.packageUnit) sUpdate.packageUnit = body.packageUnit;
        if (body.transportMode) sUpdate.transportMode = body.transportMode;
        if (body.itemName?.trim()) sUpdate.itemName = body.itemName.trim();
        // 国内单号同步到运单（2026-10-14 全系统审查，见上面产品行那段）
        if (receiveDomesticNo) sUpdate.domesticTrackingNo = receiveDomesticNo;
        // 仓库也要同步到运单：运单列表按 shipment.warehouseId 筛（2026-09-28，#12）
        if (receiveWarehouseId !== undefined) sUpdate.warehouseId = receiveWarehouseId;
        // 柜号要同步写到运单上：运单列表显示的是 shipment.batchNo（shipments/routes.ts），
        // 只写订单的话，收货时填的柜号在运单列表里看不到——「订单详情」编辑那条路
        // （patch-shipment-bundle）也是两边一起写的，口径保持一致（2026-08-31）
        if (receiveBatchNo !== undefined) sUpdate.batchNo = receiveBatchNo;
        /**
         * 2026-09-02：inWarehouseCN（已入库）进了状态流程（STATUS_FLOW），
         * 确认收货不再是「只写轨迹不动状态」—— currentStatus 一并推到「已入库」。
         * ⚠️ 只在锁后重读的状态还是 created 时才推（只往前不往后）：
         *    货先被装柜/推进过的单（老数据补确认收货很常见），状态已经在
         *    inWarehouseCN 后面了，这里绝不能把它拽回来。
         *    轨迹照旧无条件写 —— 「仓库收到货」是发生过的事实，fromStatus 用锁后重读的值。
         */
        if ((freshShipmentStatus ?? shipment.currentStatus) === "created") {
          sUpdate.currentStatus = "inWarehouseCN";
        }
        await tx.shipment.update({ where: { id: shipment.id }, data: sUpdate });

        // 2026-08-06：国内仓收到货是客户最关心的一步，原来一条轨迹都不写。
        await tx.statusLog.create({
          data: {
            id: `sl_rcv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            companyId: auth.companyId, shipmentId: shipment.id,
            operatorId: auth.userId, operatorRole: auth.role, operatorName: auth.name ?? "",
            // ⚠️ 用锁后重读的状态，不是事务外那份
            fromStatus: freshShipmentStatus ?? shipment.currentStatus, toStatus: "inWarehouseCN",
            remark: "货已入库（国内仓已收货），等待装柜",
            nextStop: "装柜",
            changedAt: now,
          },
        });
        /* 收货改了原单剩几箱（拆过柜的：实收 − 已装走）：原单状态照装柜 / 卸柜的规矩重算（2026-12-27，计划书 #1；
           老板「改吧，不推送」—— 只改状态，不另写轨迹、不推送；上面那条「已入库」是收货本来就写的）。原单在上面已经锁住 */
        if (loadedChildren > 0 && lockedParentNo) {
          await resyncParentStatusAfterPieceEdit(tx, {
            parentTrackingNo: lockedParentNo,
            companyId: auth.companyId,
            beforePackageCount: lockedParentPkg,
            afterPackageCount: sUpdate.packageCount,
          });
        }
      }
    });

    ok(res, { orderId, status: "received", updatedAt: now.toISOString() });
  });

  /**
   * 客户端删除预报单（确认收货前可删）。
   */
  /* 2026-09-02 老板拍板：客户「自助改/删预报单」两个接口下线（原 /client/prealerts/delete）。
     它们自始至终没有页面入口（客户端那个编辑弹窗是死代码，2026-08-31 已删），
     留着就是一扇没人测的暗门。客户改单一律找员工（员工端预报单审核可改）。
     恢复走 git 历史。 */
  /* 2026-09-02 老板拍板：客户「自助改/删预报单」两个接口下线（原 /client/prealerts/update）。
     它们自始至终没有页面入口（客户端那个编辑弹窗是死代码，2026-08-31 已删），
     留着就是一扇没人测的暗门。客户改单一律找员工（员工端预报单审核可改）。
     恢复走 git 历史。 */
  app.post("/staff/orders", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;

    const body = (req.body ?? {}) as {
      acknowledgedPrealertIds?: string[];
      clientId?: string;
      batchNo?: string;
      trackingNo?: string;
      arrivedAt?: string;
      itemName?: string;
      productQuantity?: number;
      packageCount?: number;
      packageUnit?: "bag" | "box";
      weightKg?: number;
      volumeM3?: number;
      domesticTrackingNo?: string;
      cargoType?: string;
      transportMode?: "sea" | "land";
      receiverNameTh?: string;
      receiverPhoneTh?: string;
      receiverAddressTh?: string;
      warehouseId?: string;
      remark?: string;
      products?: Array<{
        itemName: string;
        packageCount: number;
        lengthCm?: number;
        widthCm?: number;
        heightCm?: number;
        productQuantity?: number;
        weightKg?: number;
        cargoType?: string;
        domesticTrackingNo?: string;
      }>;
    };

    // 国内快递单号写成数字、或者不是文字（dsh 复核 2026-09-29）：原来 .trim() 当场抛错成 500。数字转成文字收下，别的给中文提示
    {
      const dnIssue = normalizeDomesticTrackingNos(body);
      if (dnIssue) { fail(res, 400, "VALIDATION_ERROR", dnIssue); return; }
    }

    /**
     * 产品行的校验统一交给 product-row-guard（2026-08-29 抽出去了，方便单测）。
     * 规矩：箱数正整数、「每箱几个」全填或全空且填了就得是正整数 ——
     * 跟批量导入（batchOrderImport）和前端 productRowGuard 同一份口径。
     *
     * ⚠️ 前端三端原来都是 `Number(p.packageCount) || 1` 才发出来的，
     * 所以这道闸以前根本挡不到「员工把箱数清空」那种情况 —— 2026-08-29 已经
     * 把那三处的兜底一起去掉了，别再加回来。
     */
    if (body.products?.length) {
      const rowIssue = validateProductRows(body.products);
      if (rowIssue) {
        fail(res, 400, "VALIDATION_ERROR", rowIssue);
        return;
      }
    }
    const orderQtyIssue = validateOrderLevelQuantity(body.productQuantity);
    if (orderQtyIssue) {
      fail(res, 400, "VALIDATION_ERROR", orderQtyIssue);
      return;
    }
    /**
     * ⚠️ **没有产品行时，订单级的箱数也要卡**（2026-08-29 第八轮补）。
     * 上一轮我只卡了产品行，复核实测「员工建单不传 products、
     * packageCount 填 0 或 2.5」照样 200 —— 管理员那条旧批量导入走的正是这条路。
     */
    if (!body.products?.length) {
      const pkgIssue = requirePositiveInt(parseNumericStrict(body.packageCount), "箱数");
      if (pkgIssue) {
        fail(res, 400, "VALIDATION_ERROR", pkgIssue);
        return;
      }
    }

    // 货型校验（2026-09-11）：批量导入现在会真传货型上来，非法值必须 400，不能静默变普货
    const staffCargo = readCargoTypes(body.cargoType, body.products);
    if ("error" in staffCargo) { fail(res, 400, "VALIDATION_ERROR", staffCargo.error); return; }

    const staffProducts = body.products?.length
      ? body.products.map((p, i) => ({
          itemName: p.itemName.trim(),
          packageCount: p.packageCount,
          lengthCm: p.lengthCm ?? null,
          widthCm: p.widthCm ?? null,
          heightCm: p.heightCm ?? null,
          productQuantity: p.productQuantity ?? null, cargoType: staffCargo.products[i], domesticTrackingNo: p.domesticTrackingNo?.trim() || "货拉拉", weightKg: p.weightKg ?? null, sortOrder: i }))
      : body.itemName ? [{
          itemName: body.itemName.trim(),
          packageCount: Number(body.packageCount ?? 0),
          // 不带长宽高，原因同客户那条兜底行（会让下游按尺寸重算方数）
          lengthCm: null,
          widthCm: null,
          heightCm: null,
          productQuantity: null,
          cargoType: staffCargo.order,
          domesticTrackingNo: body.domesticTrackingNo?.trim() || "货拉拉",
          weightKg: null,
          sortOrder: 0,
        }] : [];

    const prName = staffProducts[0]?.itemName ?? body.itemName ?? "";
    const prPkg = staffProducts.reduce((s, p) => s + p.packageCount, 0) || Number(body.packageCount ?? 0);
    const prWeight = staffProducts.reduce((s, p) => s + (p.weightKg ?? 0) * p.packageCount, 0);
    // 同客户那条：只有真的分了产品行才按尺寸算体积；兜底行带的长宽高只给明细看，不许盖掉员工填的体积（Codex 复查 2026-09-29）
    const prVol = body.products?.length ? staffProducts.reduce((s, p) => {
      if (p.lengthCm && p.widthCm && p.heightCm) return s + (p.lengthCm * p.widthCm * p.heightCm * p.packageCount) / 1_000_000;
      return s;
    }, 0) : 0;

    /**
     * ⚠️ 2026-08-29：原来这里只回一句英文 "missing required fields"，
     * 批量建单时员工看到的就是这一句，既看不懂也不知道到底缺了什么。
     * 改成中文并且**点名缺的是哪几项**。
     */
    const arrivedAtText = body.arrivedAt?.trim() ?? "";
    const missingFields = [
      !body.clientId ? "唛头" : "",
      !prName && !body.itemName ? "品名" : "",
      !body.transportMode ? "运输方式" : "",
      !body.warehouseId ? "仓库" : "",
      !arrivedAtText ? "到仓日期" : "",
    ].filter(Boolean);
    if (missingFields.length > 0) {
      fail(res, 400, "BAD_REQUEST", `缺少必填项：${missingFields.join("、")}`);
      return;
    }
    /* 仓库 / 运输方式 / 包装单位只认内部值（2026-10-14 全系统审查）：原来只判非空，超管批量导入填「义乌仓」「陆运」「袋」
       原样存进库 —— 全系统按 === "land" 判断，填「陆运」的这票按海运流程走；按仓库筛选哪个仓都筛不出来。
       客户建预报单那条路 09-28 起就卡仓库名单了。线上只读核过（10-14）：三列现有的值全在名单里。 */
    if (!RECEIVE_WAREHOUSE_IDS.includes(String(body.warehouseId))) {
      fail(res, 400, "BAD_REQUEST", `仓库「${body.warehouseId}」不对，只能是义乌仓 / 广州仓 / 东莞仓 / 深圳仓（${RECEIVE_WAREHOUSE_IDS.join(" / ")}）`);
      return;
    }
    if (body.transportMode !== "sea" && body.transportMode !== "land") {
      fail(res, 400, "BAD_REQUEST", `运输方式「${body.transportMode}」不对，只能是海运（sea）或陆运（land）`);
      return;
    }
    if (body.packageUnit !== undefined && body.packageUnit !== null && body.packageUnit !== "box" && body.packageUnit !== "bag") {
      fail(res, 400, "BAD_REQUEST", `包装单位「${body.packageUnit}」不对，只能是箱（box）或袋（bag）`);
      return;
    }
    // 上面已经逐项挡过空值了，这里取出来让类型也确定下来（原来是靠一个大 if 收窄的）
    const clientId = body.clientId!;
    const warehouseId = body.warehouseId!;
    const transportMode = body.transportMode!;

    // Verify clientId belongs to the same company and is a client role
    const targetClient = await prisma.user.findUnique({
      where: { id: body.clientId },
      select: { id: true, companyId: true, role: true },
    });
    if (!targetClient || targetClient.companyId !== auth.companyId || targetClient.role !== "client") {
      fail(res, 400, "BAD_REQUEST", "唛头不存在或不属于当前公司，请核对客户唛头");
      return;
    }
    // 所有调用方（包括旧页面）都先比对；未确认时不进入任何写操作。
    const checkPrealerts = (db: Parameters<typeof assertStaffOrderPrealerts>[0]) =>
      assertStaffOrderPrealerts(db, auth.companyId, [body.domesticTrackingNo ?? null, ...staffProducts.map(p => p.domesticTrackingNo)], body.acknowledgedPrealertIds);
    try {
      await checkPrealerts(prisma);
    } catch (e) {
      if (!(e instanceof StaffOrderPrealertConflict)) throw e;
      fail(res, 409, "VALIDATION_ERROR", e.message, { prealertMatches: e.matches });
      return;
    }
    // 封禁的唛头不许再建单：在下面建单的事务里查（2026-10-17，core/client-ban.ts）

    /**
     * ⚠️ 必须先卡格式，再交给 new Date（2026-08-29 加）。
     * 只判 `Number.isNaN(new Date(x).getTime())` 挡不住半截日期 ——
     * 实测 "2026"、"2026-08"、"2026-02-31"、"2026-02-30" **全都被认为合法**
     * （2月31号会被滚成3月2号），而下面 shipDate 存的是 `body.arrivedAt` 原文，
     * 于是数据库里就真的躺着 shipDate="2026" 或 "2026-02-31" 这种东西。
     * 只有 "2026-13-01" 这种月份越界才会 Invalid Date。
     */
    const dateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(arrivedAtText);
    const arrivedAtDate = dateParts ? new Date(`${arrivedAtText}T00:00:00`) : new Date(NaN);
    const sameDay =
      dateParts !== null &&
      !Number.isNaN(arrivedAtDate.getTime()) &&
      arrivedAtDate.getFullYear() === Number(dateParts[1]) &&
      arrivedAtDate.getMonth() + 1 === Number(dateParts[2]) &&
      arrivedAtDate.getDate() === Number(dateParts[3]);
    if (!sameDay) {
      fail(res, 400, "BAD_REQUEST", `到仓日期「${arrivedAtText}」不是有效日期，请写成 2026-08-29 这种格式`);
      return;
    }

    const now = arrivedAtDate.toISOString();
    /* 2026-08-31（排查报告第 5 条同病根）：内部编号加随机后缀。
       原来只用当前毫秒数，两个员工（或一个员工双击提交）撞同一毫秒
       就撞主键报错；批量建单更是一毫秒里连发好几张。
       写法照上面客户预报那条路（o_/s_ + 4 位随机尾巴）。 */
    const orderId = `o_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const shipmentId = `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const manualTrackingNo = body.trackingNo?.trim();
    // 这里只是先给个提示；说了算的是下面写库事务里拿了号锁以后那次重查（2026-10-08 模拟数据测试）
    if (manualTrackingNo) {
      const clash = await prisma.shipment.findFirst({
        where: { trackingNo: manualTrackingNo, companyId: auth.companyId },
        select: { id: true },
      });
      if (clash) {
        fail(res, 409, "VALIDATION_ERROR", `运单号 ${manualTrackingNo} 已存在`);
        return;
      }
    }
    if (!manualTrackingNo) {
      fail(res, 400, "BAD_REQUEST", "运单号为必填");
      return;
    }
    const generatedTrackingNo = manualTrackingNo;
    const weightKg = body.weightKg === undefined || body.weightKg === null ? null : Number(body.weightKg);
    const volumeM3 = body.volumeM3 === undefined || body.volumeM3 === null ? null : Number(body.volumeM3);
    // 同客户建单那条：负数 / 不是数字 / 超范围当场挡（2026-09-29）
    {
      const totalsIssue = orderTotalsIssue(weightKg, volumeM3);
      if (totalsIssue) { fail(res, 400, "VALIDATION_ERROR", totalsIssue); return; }
    }
    const batchNo = body.batchNo?.trim() || null;
    // 件数：产品行是明细事实源，整票件数按明细汇总，避免调用方传的合计对不上。
    const packageCountNum = staffProducts.length > 0 ? prPkg : Number(body.packageCount ?? 0);

    /**
     * ⚠️ 产品数量**不能**照着件数那样按产品行求和（2026-08-28 修）。
     *
     * 同一个字段名 productQuantity 在两个层级上是两个意思：
     *   · 订单级（前端 staff/page.tsx:1413，提示语「产品数量 *」）= 员工填的**总数**
     *   · 产品行级（同文件 1375 / 2472 行，提示语「**单箱数量**」）= 每箱多少个
     * 之前改成 `sum(产品行.productQuantity)`，等于把「单箱数量」当成总数直接相加，
     * 少乘了箱数 —— 2 个产品各 3 箱、每箱 10 个，真实总数 60，会被写成 20；
     * 而且产品行这个字段允许留空，全空时直接写成 0，把员工填的总数覆盖掉。
     *
     * ⚠️ 2026-08-28 更正：原来这里写着「批量导入那条路不受影响，解析器本来就会把
     * 订单级的合计算好一起传上来」—— **那句话是错的**。
     * `batchOrderImport.ts` 的汇总当时也漏乘了箱数（老板实测：填 2/3/4 箱、每箱 2/3/4 个，
     * 正确 29，系统报 9）。那边已经补上 `× packageCount`。
     * 教训：修一处口径时，别只在注释里断言「别的路没事」，要真去看一眼那条路的代码。
     */
    /**
     * ⚠️ 2026-08-28 再补：**前端没传时不能存成 0**。
     * 复核实测这条路「信任前端合计，前端没传就写 0」——
     * 客户订单上的产品数量凭空变成 0，而产品行里明明填着数。
     * 前端传了就用它（那是员工在订单级填的总数，说了算）；
     * 没传、而产品行有数量时，按 Σ(箱数 × 单箱数量) 兜底，跟批量导入同一个算法。
     */
    const productQuantityFromRows = staffProducts.reduce(
      (s, p) => s + (p.productQuantity ?? 0) * p.packageCount,
      0,
    );
    /**
     * ⚠️ 有产品行时**以产品行为准**（2026-08-28 改），跟上面件数
     * `staffProducts.length > 0 ? prPkg : body.packageCount` 同一个规矩。
     * 原来是「前端传了就无条件用前端的」—— 前端算错、或者版本不一致时，
     * 订单上的总数会跟明细对不上，而明细才是事实源。
     * 没有产品行时才用前端传的那个订单级总数（那种单子本来就没有明细）。
     */
    const productQuantityNum =
      staffProducts.length > 0 && productQuantityFromRows > 0
        ? productQuantityFromRows
        : Number(body.productQuantity ?? 0);
    const packageUnit = body.packageUnit ?? "box";

    // 订单 / 运单 / 第一条轨迹 / 产品行：2026-10-06 抽到 new-order-rows.ts，到货通知「转运单」也走同一份
    const rows = buildNewOrderRows({
      companyId: auth.companyId,
      operator: { userId: auth.userId, role: auth.role, name: auth.name ?? "" },
      orderId,
      shipmentId,
      clientId,
      warehouseId,
      trackingNo: generatedTrackingNo,
      transportMode,
      itemName: body.itemName?.trim() || prName,
      productQuantity: productQuantityNum,
      packageCount: packageCountNum,
      packageUnit,
      weightKg: prWeight > 0 ? prWeight : weightKg,
      volumeM3: prVol > 0 ? prVol : volumeM3,
      shipDate: arrivedAtText,
      domesticTrackingNo: body.domesticTrackingNo ?? null,
      // 有产品行时取最严的那个（特别 > 敏感 > 商检 > 普货），跟批量导入和客户预报单同一个口径
      cargoType: body.products?.length ? strictestCargoType(staffCargo.products) : staffCargo.order,
      batchNo,
      remark: body.remark?.trim() || null,
      products: staffProducts,
      initialStatus: "inWarehouseCN",
      now: new Date(),
    });
    /* 2026-10-08 模拟数据测试：查重和写库放进同一个事务、先拿号锁（同两条改号路 / 到货通知登记，理由见 lockTrackingNoForArrivalNotice）。
       原来事务外只查本公司 shipments 有没有这个号就批量写：
       ① 不查到货通知 —— 员工 A 在「到货通知」登记了 X（还没转），员工 B 用 X 建单照样 200，A 那条从此转不了，一票货挂两个客户；
       ② 查完到写之间没排队 —— 双击 / 两人批量导入同一个号，后到的撞唯一约束 500。
       现在：号锁 → 锁里全库查运单（tracking_no 全库唯一，不只查本公司）→ 查到货通知占号 → 写；撞唯一约束兜成 409 */
    // 这个号被一条「早已转过、只是存的号没跟上」的到货通知占着（迁移老数据）：先让它跟上（模拟数据测试第 3 轮，理由见函数注释）。手里没锁时调
    await followStaleArrivalNoticeHolding(auth.companyId, generatedTrackingNo);
    try {
      await prisma.$transaction(async (tx) => {
        await checkPrealerts(tx);
        await lockTrackingNoForArrivalNotice(tx, generatedTrackingNo);
        const taken = await tx.shipment.findFirst({ where: { trackingNo: generatedTrackingNo }, select: { companyId: true } });
        if (taken) {
          throw new BusinessError(
            taken.companyId === auth.companyId ? `运单号 ${generatedTrackingNo} 已存在` : `运单号 ${generatedTrackingNo} 已经被用过了，换一个号`,
            409,
            "VALIDATION_ERROR",
          );
        }
        const held = await arrivalNoticeHoldingMessage(tx, auth.companyId, generatedTrackingNo, [], "create");
        if (held) throw new BusinessError(held);
        // 封禁的唛头不许再建单（2026-10-17，core/client-ban.ts；员工 / 超管建单、两边批量导入都走这里）
        await assertClientNotBanned(tx, auth.companyId, clientId);
        /* 数不太正常就先提醒（2026-12-22 老板，core/data-sanity.ts）：放在号、预报单、封禁这些检查后面 ——
           免得录入员刚确认完数，又被告知号已存在；也免得跟「预报单撞号」那个确认框前后打架（那个先弹、这个后弹，各一次）。
           用要写进库的那份数算；没带对 sanityAck 就抛 409，一个字不写 */
        const sanity = checkSanityAck(orderSanityIssues(rows.order, rows.products), null, (body as { sanityAck?: unknown }).sanityAck, generatedTrackingNo);
        await tx.order.create({ data: rows.order });
        await tx.shipment.create({ data: rows.shipment });
        await tx.statusLog.create({ data: rows.statusLog });
        // 保存产品行
        if (rows.products.length > 0) {
          await tx.orderProduct.createMany({ data: rows.products });
        }
        if (sanity) {
          await recordSanityConfirmation(tx, { companyId: auth.companyId, auth, targetType: "order", targetId: orderId, label: generatedTrackingNo, source: "staff_orders", ack: sanity });
        }
      });
    } catch (e) {
      if (e instanceof StaffOrderPrealertConflict) {
        fail(res, 409, "VALIDATION_ERROR", e.message, { prealertMatches: e.matches });
        return;
      }
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        fail(res, 409, "VALIDATION_ERROR", `运单号 ${generatedTrackingNo} 已存在（刚刚被别人用掉了，或者重复提交了）；本次没有建单`);
        return;
      }
      throw e;
    }

    ok(res, { orderId, createdAt: now });
  });



  app.get("/client/orders", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;

    // 页码 / 每页条数夹在合法范围里（2026-09-29 实跑发现：page=-1 时 skip 成负数，接口直接 500；写法同本仓 /staff/prealerts）
    const page = Math.max(parseInt(req.query.page as string) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt(req.query.pageSize as string) || 50, 1), 500);
    const statusGroup = req.query.statusGroup?.trim();
    /* 2026-08-31（排查报告第 23 条）：查询参数改收分组值；2026-09-03 多一个 arrived。
       老值兼容：老页面缓存还会发 unfinished / completed ——
       unfinished = pending + transit + arrived，completed = delivered + closed。
       不认识的值跟原来一样当「不过滤」（陌生状态绝不能整单消失）。
       口径断言见 scripts/test-client-status-group.ts。 */
    const GROUP_ALIAS: Record<string, Array<"pending" | "transit" | "arrived" | "delivered" | "closed">> = {
      pending: ["pending"],
      transit: ["transit"],
      // 2026-09-03：进泰国仓后整段（已到仓/预约派送/派送中）从在途拆出；
      // ⚠️「正在卸柜」不在里面，它按老板口径算在途（见 classifyClientStatusGroup）
      arrived: ["arrived"],
      delivered: ["delivered"],
      closed: ["closed"],
      unfinished: ["pending", "transit", "arrived"],
      completed: ["delivered", "closed"],
    };
    const wantedGroups = statusGroup ? GROUP_ALIAS[statusGroup] : undefined;
    /* 2026-09-05：「异常」是关注维度不是分组（和在途可重叠），单独认。
       原先客户端为了不依赖后端重启，整页拉全量再前端筛——每 10 秒轮询几 MB 白传。
       这里认了之后每页只回异常单；客户端仍保留一道前端筛，老后端不认这个参数时结果也对。 */
    const wantAttention = statusGroup === "attention";
    const itemName = req.query.itemName?.trim();
    const transportMode = req.query.transportMode?.trim();
    const trackingNo = req.query.trackingNo?.trim();
    const orderNo = req.query.orderNo?.trim();
    const domesticTrackingNo = req.query.domesticTrackingNo?.trim();
    /* 按运单 id 找这一票（2026-10-14 全系统审查）：客服对话里点运单卡片，卡片上的号可能是改号前的旧号，按号找会「没找到这票货」 */
    const shipmentIdQuery = req.query.shipmentId?.trim();
    /* 按国内仓筛（2026-12-01 老板「Double H 那个也加上仓库」）：订单上的仓、完全相等、在 where 里筛（count 跟着准）；
       认不出的值 = 查不到，不报错。跟上面状态 / 品名那几个「拉一页再筛」不一样，这个直接下推到数据库。
       湘泰客户端自己在页面上筛、不传这个参数，不受影响；Double H（/m）运单列表传它。 */
    const warehouseIdQuery = req.query.warehouseId?.trim().slice(0, 40);
    // Opt-in substring search for /m. Keep the two legacy exact filters unchanged.
    const search = req.query.search?.trim();
    if (search && search.length < 4) {
      fail(res, 400, "VALIDATION_ERROR", "Enter at least 4 characters");
      return;
    }
    // Prisma contains uses LIKE/ILIKE: escape its pattern characters for literal matching.
    const literalSearch = search?.replace(/[\\%_]/g, "\\$&");
    /* 按到仓日期排（2026-12-10，老板：「今天有客户反馈查询运单的时间很乱」「把管理员的改动逻辑同步到客户端」）：
       员工 / 管理员「运单管理」11-23 起按到仓日期排（apps/web/src/modules/shipment/waybill-sort.ts，在页面上排）。
       Double H（/m）运单列表一页一页往下加载，只能在这里排好再给，它传 sort=arrival 打开；
       不传照旧按录入先后 —— 湘泰客户网页拿全量后在页面上用同一份规则排，手机首页「最近运单」读录入顺序的最后几张，
       客服卡片 / 按单号查只认一张、不看先后。
       规则：到仓日期新的在上（库里是 YYYY-MM-DD 字符串，按字符串从大到小就是从新到旧）→ 同一天后录入的在上
       → 编号兜底（翻页不重不漏）；没填的排最后。 */
    const sortByArrival = req.query.sort?.trim() === "arrival";


    const where: Prisma.OrderWhereInput = {
      companyId: auth.companyId,
      /* 2026-08-31（排查报告第 23 条）：加上 received。
         员工点「确认收货」后订单变成 received，全系统没有任何代码再把它改回来——
         原来这里只认 approved/shipped，单子一被确认到仓就从客户的订单列表、
         三个分组按钮和首页统计里全部消失，客户会以为单丢了。
         ⚠️ 2026-09-03 那次收口径的提交（7a4a17b）把 received 又删掉了、注释却没动，
         2026-09-28 审查（#4）实跑复现后加回来；scripts/test-audit-0927-fixes-db.ts 钉住。 */
      approvalStatus: { in: ["approved", "shipped", "received"] },
      clientId: auth.userId,
      ...(warehouseIdQuery ? { warehouseId: warehouseIdQuery } : {}),
      // 运单号搜索下推到数据库：父单、子单任一命中都算，且 count 与列表口径一致
      ...(trackingNo ? { shipments: { some: { trackingNo } } } : {}),
      /* 整柜的单不进客户「我的运单」（老板 2026-09-23：不想混在一起），客户看「我的整柜」那一页。
         ⚠️ 必须写成 AND 一条，不能直接加 `shipments: { none: ... }` ——
         上面那行搜索条件用的也是 `shipments` 这个键，两个写一起后面的会把前面的整个盖掉。 */
      AND: [EXCLUDE_FCL_ORDER],
    };
    // 按运单 id 找（见上面 shipmentIdQuery）：跟上面那行运单号搜索同用 shipments 这个键，只能另放一条进 AND
    if (shipmentIdQuery) (where.AND as Prisma.OrderWhereInput[]).push({ shipments: { some: { id: shipmentIdQuery } } });
    if (literalSearch) (where.AND as Prisma.OrderWhereInput[]).push({
      OR: [
        { domesticTrackingNo: { contains: literalSearch, mode: "insensitive" } },
        { shipments: { some: { companyId: auth.companyId, OR: [
          { trackingNo: { contains: literalSearch, mode: "insensitive" } },
          { domesticTrackingNo: { contains: literalSearch, mode: "insensitive" } },
        ] } } },
        { products: { some: { companyId: auth.companyId, domesticTrackingNo: { contains: literalSearch, mode: "insensitive" } } } },
      ],
    });
    const [total, orders] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        // 加 id 兜底（2026-12-01 复查 dsh 第 1 轮，同 10-08 /staff/shipments 那条）：建单时间不唯一（同一毫秒 / 批量下单），
        // 并列的那几张跨 500 条一页的交界时，两页给的先后可能不一样 —— 一张拿两次、一张一次都没拿到；客户页会去重，漏的那张就看不到了
        orderBy: sortByArrival
          ? [{ shipDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }]
          : [{ createdAt: "asc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          shipments: {
            // 客户端只展示父运单：parentTrackingNo 为 null 的排在最前，
            // 万一某订单只剩子单（父单被删）才退回最近更新的那条，不至于整行没单号
            orderBy: [{ parentTrackingNo: { sort: "asc", nulls: "first" } }, { updatedAt: "desc" }],
            take: 1,
            select: {
              id: true,
              trackingNo: true,
              currentStatus: true,
              domesticTrackingNo: true,
              remark: true,
              // 「（部分已放行）」要按这票货自己的运输方式比快慢（2026-09-18 复核：这里原来只用订单的，
              // 跟员工端 / 管理员端 / 轨迹弹窗那三处的「运单的 ?? 订单的」口径不一样）
              transportMode: true,
              statusLogs: {
                orderBy: { changedAt: "asc" },
                select: {
                  internalCorrection: true, nextStop: true,
                  remark: true,
                  changedAt: true,
                  fromStatus: true,
                  toStatus: true,
                  // 2026-09-15：不再查 operatorRole / operatorName —— 这个接口只给客户，
                  // 操作人身份只有超级管理员能看（core/operator-visibility.ts）
                },
              },
            },
          },
        },
      }),
    ]);

    const totalMetricsByOrderId = await loadOrderTotalMetrics(
      auth.companyId,
      orders.map((order) => ({
        orderId: order.id,
        orderVolumeM3: order.volumeM3,
        orderWeightKg: order.weightKg,
      })),
    );

    const filtered = orders
      .filter((o) => !itemName || o.itemName.includes(itemName))
      .filter((o) => !transportMode || o.transportMode === transportMode)
      .filter((o) => !orderNo || o.orderNo === orderNo)
      .filter((o) => !domesticTrackingNo || o.domesticTrackingNo === domesticTrackingNo)
      .filter((o) => {
        // shipments 已用 take:1 限制为 1 条（父单优先），直接取其状态算四分类
        if (wantAttention) return matchesShipmentListFilter(o.shipments[0]?.currentStatus, "attention");
        if (!wantedGroups) return true;
        return wantedGroups.includes(classifyClientStatusGroup(o.shipments[0]?.currentStatus));
      });

    /**
     * 拆了子单、子单进度不一样时补一句「（部分已放行）」——主状态、分组、筛选一个字不动（2026-09-16 拍板）。
     * 运输方式按「运单自己的 ?? 订单的」（2026-09-18 复核统一口径）：运单自己填了陆运、订单还写着海运时，
     * 原来这里按海运的 23 步比、员工端按陆运的 17 步比，同一票货两个端结论会不一样。
     */
    const partialAheadClient = await loadPartialAhead(
      auth.companyId,
      filtered
        .map((o) => ({ ship: o.shipments[0], transportMode: o.transportMode }))
        .filter((row): row is { ship: NonNullable<typeof row.ship>; transportMode: string } =>
          !!row.ship && !!row.ship.trackingNo && !!row.ship.currentStatus)
        .map((row) => ({
          trackingNo: row.ship.trackingNo,
          currentStatus: row.ship.currentStatus,
          packageCount: null,
          transportMode: row.ship.transportMode ?? row.transportMode,
        })),
    );

    /**
     * 备注里的柜号按「本公司全部柜号」精确抹（2026-09-28 审查修复 #2；Codex 复核后从「这张单装过的柜」扩到全公司：
     * 卸过柜的货、员工写了别的柜号，原来都会漏）。再加 client-privacy 里按标准柜号样子认的那一道。
     */
    const maskContainerNos = await companyContainerNosForMasking(auth.companyId, [auth.userId]);

    /* 这一页每票货的子单号（2026-12-26）：只给网页「运单号」框搜 -1 用 —— 客户手上有旧推送、旧签收单里的 -1，
       输进来要能找到原单那一行。一次查完这一页；子单也叠「是自己的单」（同轨迹接口的客户口径），别家订单上的脏子单不带出来 */
    const pageParentNos = filtered.map((o) => o.shipments[0]?.trackingNo).filter((no): no is string => !!no);
    // 原单所在的订单：子单得跟原单同一张订单才算（跟显示号的规矩④一样，2026-12-26 Codex 审查第 2 轮）
    const parentOrderIdByNo = new Map(filtered.flatMap((o) => (o.shipments[0]?.trackingNo ? [[o.shipments[0].trackingNo, o.id] as const] : [])));
    const childNosByParent = new Map<string, string[]>();
    if (pageParentNos.length > 0) {
      const childRows = await prisma.shipment.findMany({
        where: { companyId: auth.companyId, parentTrackingNo: { in: pageParentNos }, order: { clientId: auth.userId } },
        select: { trackingNo: true, parentTrackingNo: true, orderId: true },
        orderBy: { trackingNo: "asc" },
      });
      for (const row of childRows) {
        if (!row.parentTrackingNo || row.orderId !== parentOrderIdByNo.get(row.parentTrackingNo)) continue;
        const list = childNosByParent.get(row.parentTrackingNo) ?? [];
        list.push(row.trackingNo);
        childNosByParent.set(row.parentTrackingNo, list);
      }
    }

    const items = filtered.map((o) => {
      // orderBy 已保证父单排在最前 + take:1，这里直接取即可
      const ship = o.shipments[0];
      const totalMetrics = totalMetricsByOrderId.get(o.id);
      const logisticsRecords = customerTimeline(ship?.statusLogs ?? []).filter(r => r.remark).map((r) => ({
        remark: sanitizeRemarkForClient(r.remark ?? "", true, maskContainerNos),
        changedAt: r.changedAt.toISOString(),
        fromStatus: r.fromStatus,
        toStatus: r.toStatus,
      }));
      const latestRemark = logisticsRecords.at(-1)?.remark ?? null;
      return {
        id: o.id,
        // 列表里显示的那张运单（父单）的 id：客服对话卡片按它找回这一票（2026-10-14）
        shipmentId: ship?.id ?? null,
        clientId: o.clientId,
        warehouseId: o.warehouseId,
        receiverAddressTh: o.receiverAddressTh,
        orderNo: o.orderNo,
        itemName: o.itemName,
        transportMode: o.transportMode,
        domesticTrackingNo: ship?.currentStatus === "pendingInbound" ? ship.domesticTrackingNo : o.domesticTrackingNo,
        // 2026-08-07 移除 batchNo：这个字段存的就是柜号（员工在「预报单审核」里填的
        // 那个「柜号（可选，装柜时填写）」输入框），用户明确要求客户不能看到柜号。
        // 原来这里照发，客户端运单详情直接显示成「批次号：CAB-2026-A01」—— 实测泄漏。
        // 物流轨迹那条路早就把柜号从日志正文里抹掉了（containers/routes.ts 的 sanitizeRemark），
        // 但这条一直没堵，等于前门锁了后门开着。
        // ⚠️ /staff/prealerts 那处的 batchNo 要保留 —— 员工本来就该看到柜号。
        approvalStatus: o.approvalStatus,
        trackingNo: ship?.trackingNo ?? null,
        // 子单号：只用来搜（2026-12-26），页面上不显示
        childTrackingNos: ship?.trackingNo ? childNosByParent.get(ship.trackingNo) ?? [] : [],
        currentStatus: ship?.currentStatus ?? null,
        partialAhead: ship?.trackingNo ? partialAheadClient.get(ship.trackingNo) : undefined,
        // 2026-08-31（排查报告第 23 条）：每张单都带算好的分组（2026-09-03 起五个值），
        // 分组按钮和首页状态分布图都按它来，别再各自发明算法。
        // ⚠️ 不是订单表里那个 statusGroup 列（那个只有 unfinished/completed 两种老值）。
        statusGroup: classifyClientStatusGroup(ship?.currentStatus),
        productQuantity: o.productQuantity,
        packageCount: o.packageCount,
        packageUnit: o.packageUnit,
        weightKg: decToNumber(o.weightKg),
        volumeM3: decToNumber(o.volumeM3),
        totalWeightKg: totalMetrics?.totalWeightKg,
        totalVolumeM3: totalMetrics?.totalVolumeM3,
        receivableAmountCny: decToNumber(o.receivableAmountCny),
        receivableCurrency: o.receivableCurrency ?? "CNY",
        paymentStatus: o.paymentStatus ?? "unpaid",
        paidAt: o.paidAt ? o.paidAt.toISOString() : undefined,
        // 2026-09-15 摘掉 paidBy：老付款功能（820af10）往里写过「管理员审核(名字)」，客户不能看
        shipDate: o.shipDate,
        cargoType: o.cargoType ?? "normal",
        latestRemark,
        remark: ship?.remark == null ? null : sanitizeRemarkForClient(ship.remark, true, maskContainerNos),
        logisticsRecords,
        createdAt: o.createdAt.toISOString(),
        updatedAt: o.updatedAt.toISOString(),
      };
    });

    const orderIds = items.map((item) => item.id);
    const imageMap = await loadProductImagesForOrders(auth.companyId, orderIds);
    const productsMap = await loadOrderProducts(auth.companyId, orderIds);
    const itemsWithImages = items.map((item) => ({
      ...item,
      productImages: imageMap.get(item.id) ?? [],
      products: productsMap.get(item.id) ?? [],
    }));

    // supportsShipmentIdQuery：告诉页面「我认按运单 id 找」（2026-10-14 dsh 第 10 轮）——客服卡片靠它分清老后端，比看条目里有没有某个字段稳
    // A new page talking to an old API must detect unsupported fuzzy search.
    /* appliedSort：这一页确实按到仓日期排了（只在传 sort=arrival 时回，不传的回包一个字节不变；Codex 12-10 第 1 轮）。
       Double H 靠它分清老后台：上线那几秒新页面要是碰上老后台，老后台不认 sort、给的是录入先后，
       跟后面新后台给的到仓日期先后拼进同一份列表会少单 —— 页面没见到它就报加载失败、让客户重试（m/orders-data.ts）。 */
    const sortFlag = sortByArrival ? { appliedSort: "arrival" as const } : {};
    if (search) {
      ok(res, { items: itemsWithImages, page, pageSize, total, supportsShipmentIdQuery: true, supportsFuzzySearch: true, ...sortFlag });
      return;
    }
    if (sortByArrival) {
      ok(res, { items: itemsWithImages, page, pageSize, total, supportsShipmentIdQuery: true, ...sortFlag });
      return;
    }
    ok(res, { items: itemsWithImages, page, pageSize, total, supportsShipmentIdQuery: true });
  });

  // ===== 客户端付款 =====

  app.get("/client/prealerts", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    const statusFilter = req.query.status?.trim();
    /* 2026-08-31（排查报告第 23 条）：加真分页。
       原来一次全量返回、total 写的是本次返回条数——前端把列表砍到前 50 条时
       连「后面还有」都看不出来（排查报告第 47 条）。默认 50、上限 500，
       total 是过滤后的真实总数，前端按它翻页。 */
    const page = Math.max(parseInt(req.query.page as string) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt(req.query.pageSize as string) || 50, 1), 500);
    const approvalFilter = statusFilter === "all"
      ? undefined
      : statusFilter === "approved" || statusFilter === "shipped"
        ? statusFilter
        : "pending";
    const prealertWhere: Prisma.OrderWhereInput = {
      companyId: auth.companyId,
      approvalStatus: approvalFilter,
      clientId: auth.userId,
      /* 整柜的单不进客户「预报单」（2026-09-23 第 2 轮复核抓到）：
         status=all 时 approvalFilter 是 undefined，整柜单（approved）会被列进来，
         而且状态那格会显示成「已发货」。老板 9-23 定的是整柜单独一个板块、不混在一起。 */
      AND: [EXCLUDE_FCL_ORDER],
    };
    const [prealertTotal, orders] = await Promise.all([
      prisma.order.count({ where: prealertWhere }),
      prisma.order.findMany({
        where: prealertWhere,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          /* 父运单优先（2026-09-29 Codex 全系统检查）：原来按创建时间取最新一条 —— 分过柜以后最新的是子单，
             客户在「预报单」看到的是拆出来那份的单号和状态，跟「我的订单」（父单优先）对不上。
             口径跟 /client/orders 同一个：parentTrackingNo 为空的排最前，只剩子单时才退回最近更新的那条。 */
          shipments: { orderBy: [{ parentTrackingNo: { sort: "asc", nulls: "first" } }, { updatedAt: "desc" }], take: 1, select: { trackingNo: true, currentStatus: true } },
        },
      }),
    ]);
    // 不发客户名字：名字是内部录的，只给内部看，客户页面也没用它（2026-09-19）
    const items = orders.map((o) => ({
      id: o.id,
      warehouseId: o.warehouseId,
      orderNo: o.orderNo,
      clientId: o.clientId,
      trackingNo: o.shipments[0]?.trackingNo ?? undefined,
      currentStatus: o.shipments[0]?.currentStatus ?? undefined,
      itemName: o.itemName,
      transportMode: o.transportMode,
      domesticTrackingNo: o.domesticTrackingNo,
      batchNo: undefined, // 客户端隐藏柜号
      approvalStatus: o.approvalStatus,
      productQuantity: o.productQuantity,
      packageCount: o.packageCount,
      packageUnit: o.packageUnit,
      weightKg: decToNumber(o.weightKg),
      volumeM3: decToNumber(o.volumeM3),
      receivableAmountCny: decToNumber(o.receivableAmountCny),
      receivableCurrency: o.receivableCurrency ?? "CNY",
      paymentStatus: o.paymentStatus ?? "unpaid",
      paidAt: o.paidAt ? o.paidAt.toISOString() : undefined,
      // 2026-09-15 摘掉 paidBy（同 /client/orders）：操作人身份只有超级管理员能看
      shipDate: o.shipDate,
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
    }));
    const prealertIds = items.map((item) => item.id);
    const prealertImageMap = await loadProductImagesForOrders(auth.companyId, prealertIds);
    const prealertProductsMap = await loadOrderProducts(auth.companyId, prealertIds);
    const prealertItemsWithImages = items.map((item) => ({
      ...item,
      productImages: prealertImageMap.get(item.id) ?? [],
        products: prealertProductsMap.get(item.id) ?? [],
    }));
    ok(res, {
      items: prealertItemsWithImages,
      page,
      pageSize,
      // 过滤后的真实总数，不再是「本次返回了几条」（2026-08-31，排查报告第 23 条）
      total: prealertTotal,
    });
  });

  app.get("/staff/prealerts", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;

    /* 2026-08-31（排查报告第 7 条）：删掉按「授权仓库」过滤的老代码。
       2026-08-22 已拍板「不分仓库管」（见本文件 staffCanEditOrderWarehouse 的注释），
       改单、传图、确认收货都照办放行了，唯独这个列表漏改——
       授权仓库为空的员工账号（干活最多的「可爱」正是空的）打开预报单审核页
       会一张单都看不到。现在跟其他入口一样：全体员工看全部预报单。 */
    const orders = await prisma.order.findMany({
      where: {
        companyId: auth.companyId,
        approvalStatus: { in: ["shipped", "received"] },
      },
      orderBy: { createdAt: "desc" },
      include: {
        client: { select: { name: true } },
        // 审核时展示对应父运单的备注；只取备注，不把子运单或其他运单字段混进来。
        shipments: { where: { companyId: auth.companyId, parentTrackingNo: null }, take: 1, select: { remark: true } },
      },
    });

    const items = orders
      .map((o) => ({
        id: o.id,
        clientId: o.clientId,
        clientName: o.client?.name ?? null,
        warehouseId: o.warehouseId,
        orderNo: o.orderNo,
        itemName: o.itemName,
        remark: o.shipments[0]?.remark ?? null,
        transportMode: o.transportMode,
        domesticTrackingNo: o.domesticTrackingNo,
        batchNo: o.batchNo,
        approvalStatus: o.approvalStatus,
        productQuantity: o.productQuantity,
        packageCount: o.packageCount,
        packageUnit: o.packageUnit,
        weightKg: decToNumber(o.weightKg),
        volumeM3: decToNumber(o.volumeM3),
        receivableAmountCny: decToNumber(o.receivableAmountCny),
        receivableCurrency: o.receivableCurrency ?? "CNY",
        paymentStatus: o.paymentStatus ?? "unpaid",
        paidAt: o.paidAt ? o.paidAt.toISOString() : undefined,
        // 2026-09-15：员工也不能看是谁确认的付款，只有超级管理员能看
        paidBy: canSeeOperatorIdentity(auth.role) ? (o.paidBy ?? undefined) : undefined,
        shipDate: o.shipDate,
        createdAt: o.createdAt.toISOString(),
        updatedAt: o.updatedAt.toISOString(),
      }));
    const staffPrealertIds = items.map((item) => item.id);
    const staffPrealertImageMap = await loadProductImagesForOrders(auth.companyId, staffPrealertIds);
    const staffPrealertProductsMap = await loadOrderProducts(auth.companyId, staffPrealertIds);
    const staffPrealertItemsWithImages = items.map((item) => ({
      ...item,
      productImages: staffPrealertImageMap.get(item.id) ?? [],
        products: staffPrealertProductsMap.get(item.id) ?? [],
    }));
    ok(res, {
      items: staffPrealertItemsWithImages,
      page: 1,
      pageSize: staffPrealertItemsWithImages.length,
      total: staffPrealertItemsWithImages.length,
    });
  });

  app.post("/staff/orders/product-images", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin", "client"]);
    if (!auth) return;
    // 客户「1 小时内」按请求进来的时间算：59:59 发来、在锁上等了几秒的，不算超时（dsh 第 3 轮）
    const requestedAtMs = Date.now();
    const body = (req.body ?? {}) as {
      orderId?: string;
      fileName?: string;
      mime?: string;
      contentBase64?: string;
    };
    // 单号不是文字原来 .trim 直接 500（2026-09-29 实跑发现），按「没传」处理
    const orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
    const fileName = body.fileName?.trim();
    // 类型统一小写（MIME 不分大小写），跟到货通知上传那条一样
    const mimeType = body.mime?.trim().toLowerCase();
    const contentBase64 = body.contentBase64?.trim();
    if (!orderId || !fileName || !mimeType || !contentBase64) {
      fail(res, 400, "BAD_REQUEST", "orderId, fileName, mime and contentBase64 are required");
      return;
    }
    if (!mimeType.startsWith("image/")) {
      fail(res, 400, "BAD_REQUEST", "only image uploads are allowed");
      return;
    }
    /* 电脑上显示不了的格式（HEIC 苹果手机原图、TIFF、SVG……）不收（2026-10-18 全系统审查 E-6）：原来只看是不是 image/ 开头，
       认不出的类型一律存成 .jpg、按 image/jpeg 发出去 —— 上传「成功」、刷新就是破图。跟到货通知照片同一份白名单 */
    if (/^image\/hei[cf]/.test(mimeType)) {
      fail(res, 400, "BAD_REQUEST", "这张是 HEIC 格式（苹果手机原图），电脑浏览器显示不了。请在手机上直接传，或先转成 JPG 再传");
      return;
    }
    if (!PHOTO_MIME_ALLOWED.includes(mimeType)) {
      fail(res, 400, "BAD_REQUEST", `这张图片的格式（${mimeType}）电脑上显示不了，只能传 JPG / PNG / GIF / WebP / BMP。请先转成 JPG 再传`);
      return;
    }
    /* 2026-09-29：提示改中文；上限从 2000 万字收到 950 万字 —— 线上请求要过 Next 转发（10MiB 天花板），
       超过 950 万字的根本到不了这里，原来那个 2000 万是写着好看的。 */
    if (contentBase64.length > UPLOAD_IMAGE_MAX_BASE64) {
      fail(res, 400, "BAD_REQUEST", uploadTooLargeMessage(contentBase64.length));
      return;
    }
    const order = await prisma.order.findFirst({
      where: { id: orderId, companyId: auth.companyId },
      select: { id: true, warehouseId: true, approvalStatus: true, clientId: true, createdAt: true },
    });
    if (!order) {
      fail(res, 404, "NOT_FOUND", "order not found");
      return;
    }
    if (auth.role === "client" && order.clientId !== auth.userId) {
      fail(res, 403, "FORBIDDEN", "client can only manage product images for their own orders");
      return;
    }
    if (!(await staffCanEditOrderWarehouse(auth, order.warehouseId))) {
      fail(res, 403, "FORBIDDEN", "cross warehouse update is not allowed");
      return;
    }
    // 2026-10-06「待入库」的单照片在到货通知里传（那边是底稿，传了会自动同步到这里）。这里再开一个口子，两边就对不上了
    if (await isPendingInboundOrder(auth.companyId, orderId)) {
      fail(res, 400, "BAD_REQUEST", PENDING_INBOUND_EDIT_ELSEWHERE_MESSAGE);
      return;
    }
    /* 客户不能改订单照片（2026-10-24 老板：「不要给客户任何编辑的权限」「订单照片的权限改了」；安全审查 NEW-04）。
       只留下预报单那一下附照片：客户页面是先建预报单、拿到单号马上一张张传（client/page.tsx 提交预报单那段）。
       所以客户只能往「自己刚报、仓库还没收货、建好不到 1 小时」的单上传 —— 规则见 clientMayAddOrderPhoto。
       这里只是先给个提示、省得写磁盘；说了算的是下面事务里锁住订单后重读的那一遍 */
    if (auth.role === "client" && !clientMayAddOrderPhoto(order, requestedAtMs)) {
      fail(res, 403, "FORBIDDEN", CLIENT_PHOTO_LOCKED_MESSAGE);
      return;
    }
    const count = await prisma.orderProductImage.count({
      where: { companyId: auth.companyId, orderId },
    });
    if (count >= MAX_ORDER_PRODUCT_IMAGES) {
      fail(res, 400, "BAD_REQUEST", `image limit reached (max ${MAX_ORDER_PRODUCT_IMAGES})`);
      return;
    }
    try {
      const buf = Buffer.from(contentBase64, "base64");
      if (buf.length === 0) {
        fail(res, 400, "BAD_REQUEST", "invalid image content");
        return;
      }
    } catch {
      fail(res, 400, "BAD_REQUEST", "invalid image content");
      return;
    }
    const now = new Date();
    const imageId = `opi_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    // 保存文件到磁盘（先写文件、再在事务里记库；肯定没存上才删文件，拿不准时宁可留着防裂图 —— 见 failedUploadAction）
    let filePath: string;
    try {
      filePath = saveImageToDisk(orderId, mimeType, contentBase64);
    } catch (err) {
      console.error("[product-image] save failed:", err);
      // 原因（磁盘路径、系统报错原文）只记日志，不给页面（2026-09-29 Codex 全系统检查）
      fail(res, 500, "INTERNAL_ERROR", saveFailedMessage(auth.role));
      return;
    }
    /* 出错时事务里那段是不是已经整个跑完、要去提交了（Codex / dsh 第 6 轮：比「插进去没有」准 —— Prisma 只有这段跑完才发提交）。
       没跑完就出错，提交根本不会发出去，肯定没存上；跑完以后再出错，就是卡在提交那一下，拿不准（见 failedUploadAction）。
       ⚠️ 这个标记必须是事务里最后一句（return 前），以后在中间加检查也不会把「已经存上」的文件当没存上删掉 */
    let reachedCommit = false;
    try {
      /* 锁住订单再重读、再判断、再记库（2026-10-24 Codex / dsh：原来「能不能传」「满没满」都在锁外判，
         客户上传那一刻仓库正好确认收货、或同一张单同时传好几张，都能穿过去 —— CLAUDE.md 第 28 条）。
         锁法跟「确认收货」「到货通知转单」一样用 FOR NO KEY UPDATE，不挡装柜那边的 FOR KEY SHARE */
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} AND company_id = ${auth.companyId} FOR NO KEY UPDATE`;
        const fresh = await tx.order.findFirst({
          where: { id: orderId, companyId: auth.companyId },
          select: { approvalStatus: true, createdAt: true, clientId: true },
        });
        if (!fresh) throw new BusinessError("order not found", 404, "NOT_FOUND");
        const pendingInbound = await tx.shipment.findFirst({
          where: { companyId: auth.companyId, orderId, currentStatus: PENDING_INBOUND },
          select: { id: true },
        });
        if (pendingInbound) throw new BusinessError(PENDING_INBOUND_EDIT_ELSEWHERE_MESSAGE, 400, "BAD_REQUEST");
        if (auth.role === "client" && (fresh.clientId !== auth.userId || !clientMayAddOrderPhoto(fresh, requestedAtMs))) {
          throw new BusinessError(CLIENT_PHOTO_LOCKED_MESSAGE, 403, "FORBIDDEN");
        }
        const lockedCount = await tx.orderProductImage.count({ where: { companyId: auth.companyId, orderId } });
        if (lockedCount >= MAX_ORDER_PRODUCT_IMAGES) {
          throw new BusinessError(`image limit reached (max ${MAX_ORDER_PRODUCT_IMAGES})`, 400, "BAD_REQUEST");
        }
        const created = await tx.orderProductImage.create({
          data: {
            id: imageId,
            companyId: auth.companyId,
            orderId,
            fileName,
            mime: mimeType,
            contentBase64,
            filePath,
            uploadedBy: auth.userId,
            createdAt: now,
          },
          select: { id: true },
        });
        reachedCommit = true;
        return created;
      }, { timeout: 35_000, maxWait: 10_000 }); // 到货通知转单那条事务会拿着订单锁最多 30 秒，等得过它；默认 5 秒等不到就白白报错
    } catch (err) {
      // 文件留不留、回什么话：规则见 failedUploadAction（回库里查时连公司、订单、文件路径一起核，Codex 第 4 轮）
      const action = await failedUploadAction(err, auth.role, reachedCommit, async () => Boolean(await prisma.orderProductImage.findFirst({
        where: { id: imageId, companyId: auth.companyId, orderId, filePath },
        select: { id: true },
      })));
      if (!action.keepFile) {
        // 删不掉只记日志，照旧回原来的原因（不然 403 / 400 会被盖成 500）
        try { deleteImageFile(filePath); } catch (e) { console.error("[product-image] cleanup failed:", e); }
      }
      if (action.respond.kind === "ok") {
        ok(res, { id: imageId, orderId, fileName, mime: mimeType, filePath, createdAt: now.toISOString() });
        return;
      }
      // 原因（磁盘路径、系统报错原文）只记日志，不给页面（2026-09-29 Codex 全系统检查）
      if (action.respond.status >= 500) console.error("[product-image] save failed:", err, action.keepFile ? "(file kept)" : "");
      fail(res, action.respond.status, action.respond.code, action.respond.message);
      return;
    }
    ok(res, { id: imageId, orderId, fileName, mime: mimeType, filePath, createdAt: now.toISOString() });
  });

  app.delete("/staff/orders/product-images", async (req, res) => {
    // 客户不能删订单照片（2026-10-24 老板拍板，见上面上传那条的说明；客户页面本来就没有删照片的按钮）
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = req.query.id?.trim();
    if (!id) {
      fail(res, 400, "BAD_REQUEST", "id is required");
      return;
    }
    const image = await prisma.orderProductImage.findFirst({
      where: { id, companyId: auth.companyId },
      include: {
        order: { select: { warehouseId: true } },
      },
    });
    if (!image || !image.order) {
      fail(res, 404, "NOT_FOUND", "image not found");
      return;
    }
    if (!(await staffCanEditOrderWarehouse(auth, image.order.warehouseId))) {
      fail(res, 403, "FORBIDDEN", "cross warehouse update is not allowed");
      return;
    }
    // 先删DB记录，再删磁盘文件（倒序避免悬空引用）
    // 2026-10-06 同上：待入库的单删照片也去到货通知删（删这里的副本，到货通知那张还在，转正式时就补不回来了）
    if (await isPendingInboundOrder(auth.companyId, image.orderId)) {
      fail(res, 400, "BAD_REQUEST", PENDING_INBOUND_EDIT_ELSEWHERE_MESSAGE);
      return;
    }
    const result = await prisma.orderProductImage.deleteMany({
      where: { id, companyId: auth.companyId },
    });
    if (result.count > 0 && image.filePath) {
      deleteImageFile(image.filePath);
    }
    ok(res, { deleted: result.count > 0, id });
  });

  /**
   * 员工按运单维度一次性更新关联订单与运单的基础信息（与列表「订单详情」编辑一致）。
   */
  app.post("/staff/orders/patch-shipment-bundle", async (req, res) => {
    /* 只给超管（2026-10-16，Codex / dsh 审查）：员工端「运单管理」4-01 起就只能看（b041371，/staff/shipments 的 canEdit 只给 admin），
       页面上员工没有编辑入口，这条接口却一直对员工开着 —— 员工直接发请求就能改正式运单。超管在员工页编辑照旧走这里。
       2026-10-19 员工能改运单了，但走的是跟超管同一个编辑框（WaybillEditDialog → /admin/orders/update），这条旧路照旧只给超管 */
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;

    const body = (req.body ?? {}) as {
      shipmentId?: string;
      trackingNo?: string;
      batchNo?: string | null;
      itemName?: string;
      productQuantity?: number;
      packageCount?: number;
      packageUnit?: "bag" | "box";
      weightKg?: number | null;
      volumeM3?: number | null;
      domesticTrackingNo?: string | null;
      orderCreatedDate?: string;
      transportMode?: "sea" | "land";
      shipDate?: string | null;
      receiverAddressTh?: string;
      containerNo?: string | null;
      /** 同步更新订单与运单的归属仓库（员工须对新仓库有编辑权限）。 */
      warehouseId?: string;
      remark?: string;
      /** 打开编辑框时看到的「还剩多少没装柜」（2026-10-08 模拟数据测试）；不传 = 老页面，不核对 */
      basePackageCount?: number | null;
      /** 打开编辑框时订单的 updatedAt（2026-10-18 全系统审查第一档第 6 条）；不传 = 老页面，不核对 */
      expectedOrderUpdatedAt?: string;
    };

    const shipmentId = body.shipmentId?.trim();
    if (!shipmentId) {
      fail(res, 400, "BAD_REQUEST", "shipmentId is required");
      return;
    }

    /* 2026-08-31（Codex 二轮）：数值校验收紧，并挪到碰库之前。
       原来件数/产品数量只判 `isFinite && >= 0`，填 2.5 会被写库那句 Math.floor
       **静默**抹成 2，员工毫无察觉；重量 -5、体积 -2 更是只判了 isFinite 就原样入库。
       跟确认收货（本文件 446 段）、管理员编辑（admin/routes.ts 606 段）不是一套闸。
       改成同一套规矩：
       · 件数/产品数量用 requireNonNegativeInt —— 允许 0，因为这里传的是
         「还剩多少没装柜」（见下面事务里的注释），拆完柜的单剩余就是 0，不能拦死；
         同理重量/体积的 min 也放到 0，requireDecimal 默认的「最小正数」会误伤。
       · 重量/体积按数据库列精度卡：weightKg Decimal(10,2)、volumeM3 Decimal(10,3)。
       · 先 parseNumericStrict 再校验（Number(true) 是 1，直接 Number() 挡不住）。 */
    const productQuantity = parseNumericStrict(body.productQuantity);
    {
      const issue = requireNonNegativeInt(productQuantity, "产品数量");
      if (issue) { fail(res, 400, "VALIDATION_ERROR", issue); return; }
    }
    const packageCount = parseNumericStrict(body.packageCount);
    {
      const issue = requireNonNegativeInt(packageCount, "箱数");
      if (issue) { fail(res, 400, "VALIDATION_ERROR", issue); return; }
    }
    const weightKg =
      body.weightKg === undefined || body.weightKg === null ? null : parseNumericStrict(body.weightKg);
    if (weightKg !== null) {
      const issue = requireDecimal(weightKg, "重量(kg)", { ...DECIMAL_10_2, min: 0 });
      if (issue) { fail(res, 400, "VALIDATION_ERROR", issue); return; }
    }
    const volumeM3 =
      body.volumeM3 === undefined || body.volumeM3 === null ? null : parseNumericStrict(body.volumeM3);
    if (volumeM3 !== null) {
      const issue = requireDecimal(volumeM3, "体积(m³)", { ...DECIMAL_10_3, min: 0 });
      if (issue) { fail(res, 400, "VALIDATION_ERROR", issue); return; }
    }

    // 【审查问题 7】原来在 include.order 里写了 where —— Prisma 不允许对
    // 一对一关联加 where（schema 里 order 是必填的一对一），一调就抛校验错误变 500。
    // 归属公司的限制改到外层 where 上，等价且合法。
    const shipment = await prisma.shipment.findFirst({
      where: {
        id: shipmentId,
        companyId: auth.companyId,
        order: { companyId: auth.companyId },
      },
      include: {
        order: {
          select: {
            id: true,
            warehouseId: true,
            receivableAmountCny: true,
            receivableCurrency: true,
          },
        },
      },
    });
    if (!shipment || !shipment.order) {
      fail(res, 404, "NOT_FOUND", "shipment or order not found");
      return;
    }
    const curOrder = shipment.order;

    if (!(await staffCanEditOrderWarehouse(auth, curOrder.warehouseId))) {
      fail(res, 403, "FORBIDDEN", "cross warehouse update is not allowed");
      return;
    }

    let nextWarehouseId = curOrder.warehouseId;
    if (body.warehouseId !== undefined && body.warehouseId !== null && String(body.warehouseId).trim() !== "") {
      const nw = String(body.warehouseId).trim();
      if (!(await staffCanEditOrderWarehouse(auth, nw))) {
        fail(res, 403, "FORBIDDEN", "cross warehouse update is not allowed");
        return;
      }
      nextWarehouseId = nw;
    }

    const trackingNo = typeof body.trackingNo === "string" ? body.trackingNo.trim() : "";
    if (!trackingNo) {
      fail(res, 400, "BAD_REQUEST", "trackingNo is required");
      return;
    }
    const clash = await prisma.shipment.findFirst({
      where: {
        companyId: auth.companyId,
        trackingNo,
        NOT: { id: shipmentId },
      },
      select: { id: true },
    });
    if (clash) {
      fail(res, 400, "BAD_REQUEST", "trackingNo already exists");
      return;
    }
    /* 新号被另一条到货通知登记着：也挡（2026-10-08 修复第 1 轮）。原来只查 shipments 表，改号放行后那条到货通知永远转不了。
       只在号真要变时查：号没变不因为别处的到货通知拦住改重量这类修改。
       ⚠️ 这里只是先给个提示；说了算的是下面事务里拿了号锁以后那次重查（修复第 3 轮：两人同一瞬间一个改号、一个登记，两边都放行过） */
    if (trackingNo !== shipment.trackingNo) {
      // 先让「早已转过、只是存的号没跟上」的老到货通知跟上它运单现在的号（模拟数据测试第 3 轮，理由见函数注释）；事务外、手里没锁
      await followStaleArrivalNoticeHolding(auth.companyId, trackingNo);
      const held = await arrivalNoticeHoldingMessage(prisma, auth.companyId, trackingNo, [shipmentId]);
      if (held) {
        fail(res, 400, "BAD_REQUEST", held);
        return;
      }
    }

    /* 整柜的单从这条路**整张拒绝**（2026-09-24 改，理由见 FCL_EDIT_ELSEWHERE_MESSAGE）。
       2026-09-23 那版只拦了「提单号=柜号」和「改运输方式」，其余字段（品名、重量、尺寸…）放行，
       当时的理由是「整柜还没有自己的编辑入口，全堵死建错就没法救」——
       编辑入口 2026-09-24 做好了，那个理由作废。再放行的话，
       「整柜管理」那三道闸（已签收只能改金额备注 / 排了派送单不许改清单 / 推过状态不许改海陆）
       就全能从这条路绕过去，而且只改订单和运单、柜内记录不跟着改，改完对不上。 */
    const fclBox = await prisma.shipmentContainerItem.findFirst({
      where: { shipmentId, container: { isFcl: true } },
      select: { id: true },
    });
    if (fclBox) {
      fail(res, 400, "BAD_REQUEST", FCL_EDIT_ELSEWHERE_MESSAGE);
      return;
    }
    // 2026-10-06「待入库」的单不从这里改：底稿在「到货通知」那一行，理由见 PENDING_INBOUND_EDIT_ELSEWHERE_MESSAGE
    if (shipment.currentStatus === PENDING_INBOUND) {
      fail(res, 400, "BAD_REQUEST", PENDING_INBOUND_EDIT_ELSEWHERE_MESSAGE);
      return;
    }

    const itemName = body.itemName?.trim();
    if (!itemName) {
      fail(res, 400, "BAD_REQUEST", "itemName is required");
      return;
    }

    // 数值字段的校验在 handler 入口（碰库之前）已经做完了（2026-08-31 Codex 二轮）
    const packageUnit = body.packageUnit === "bag" ? "bag" : "box";

    const orderCreatedDate = body.orderCreatedDate?.trim();
    if (!orderCreatedDate) {
      fail(res, 400, "BAD_REQUEST", "orderCreatedDate is required");
      return;
    }
    /** 页面「到仓日期」那一格（年-月-日），下面锁里跟发上来的 shipDate 一起定订单的 ship_date。
     *  现在真写进 ship_date 了，按建单那条路的规矩严格核（小修审查第 2 轮：原来 new Date 会把 2026-02-31 顺延放过去） */
    const arrivedDay = orderCreatedDate.slice(0, 10);
    if (!isRealYmd(arrivedDay)) {
      fail(res, 400, "BAD_REQUEST", "invalid orderCreatedDate");
      return;
    }

    const transportMode = body.transportMode === undefined ? undefined : body.transportMode === "land" ? "land" : "sea";

    let shipDate: string | null = null;
    if (body.shipDate !== undefined && body.shipDate !== null && String(body.shipDate).trim() !== "") {
      const raw = String(body.shipDate).trim().slice(0, 10);
      if (!isRealYmd(raw)) {
        fail(res, 400, "BAD_REQUEST", "invalid shipDate");
        return;
      }
      shipDate = raw;
    }

    /* 2026-08-07：运单不再涉及金额，这个接口也不再接受/写入应收金额和币种。 */

    const batchNo = body.batchNo?.trim() || null;
    const domesticTrackingNo = body.domesticTrackingNo?.trim() || null;
    const receiverAddressTh = body.receiverAddressTh?.trim() ?? "";
    const containerNo = body.containerNo?.trim() || null;

    const now = new Date();

    /* 员工在编辑框里改的是「还剩多少没装柜」（框里预填的就是这个数）。
       订单上那个「整单箱数」是另一回事 = 还剩没装 + 已经装走。
       不换算直接写的话，改一张拆过柜的单就会把整单箱数冲成剩余数
       （YW0001342 那种：整单 101 会被写成 71，真值就找不回来了）。
       没拆过柜的单已装走为 0，两个数相等，行为跟原来完全一样。 */
    /* 2026-08-31（排查报告第 52 条同款）：「已经装走多少」原来在事务**外面**
       算完才进事务 —— 查完到真正写库之间没有排队，装柜恰好插进来的话，
       这里用的还是装柜前的旧数，订单的整单箱数/总重/总体积就会加少
       （CLAUDE.md 第 28 条：锁只保证不同时，不保证数据没变；
       拿来做决定的数字必须锁后重读）。照管理员端编辑那条路的修法：
       先把本运单锁住（跟装柜/分柜排同一个队），锁到手再查子单合计、再算、再写。 */
    await prisma.$transaction(async (tx) => {
      /* 先跟「到货通知登记 / 改号」按这个号排队（修复第 3 轮，理由见 lockTrackingNoForArrivalNotice）：
         必须是事务第一句、在锁订单之前 —— 拿这把锁时手里不能有行锁。号变没变要锁里才知道，所以每次都拿（只是排个队） */
      await lockTrackingNoForArrivalNotice(tx, trackingNo);
      // 锁序【订单 → 运单】，跟本文件确认收货 / 客户改单那几条路一致（549→571 那段）。
      // 这个事务下面要 update orders，先把订单行锁住，两个编辑入口同时保存才会排队。
      /* FOR NO KEY UPDATE，不用 FOR UPDATE（2026-09-28 分支审查 Codex 复看第 4 条，一次性库真跑复现过）：
         装柜是「先锁父运单 → 再插子运单」，插子运单时外键要对这张订单取 KEY SHARE。这里要是 FOR UPDATE，
         跟装柜同时发生就互相等 —— PostgreSQL 判死锁、中止装柜那一边。这里只改订单的普通列、不改主键，
         NO KEY UPDATE 够用：两个编辑 / 收货之间照样排队，只是不再挡装柜插子单的外键检查。 */
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${curOrder.id} AND company_id = ${auth.companyId} FOR NO KEY UPDATE`;
      /* 打开以后订单被别人改过就不存（2026-10-18 全系统审查第一档第 6 条）：这个编辑框保存时把**整份**草稿发上来（打开时那一刻的仓库、品名、重量、
         国内单号……），超管 A 开着员工页的编辑框、B 在「运单管理」改了东西，A 只改个备注一保存，B 改的全被写回旧值。
         锁住订单以后按打开时的 updatedAt 核一遍（CLAUDE.md 第 28 条：锁完重读），对不上 409、什么都不写 */
      if (typeof body.expectedOrderUpdatedAt === "string" && body.expectedOrderUpdatedAt) {
        const cur = await tx.order.findFirst({ where: { id: curOrder.id, companyId: auth.companyId }, select: { updatedAt: true } });
        if (!cur || cur.updatedAt.toISOString() !== body.expectedOrderUpdatedAt) {
          throw new BusinessError("这票刚刚被别人改过（「运单管理」或别的页面），本次修改都没有保存。请关掉重新打开，看最新的再改", 409, "VALIDATION_ERROR");
        }
      }
      /* 订单的 ship_date 写哪个（2026-10-18 小修审查第 1 轮）：新页面「发货时间」「到仓日期」两格联动、两个字段发一样的；
         上线那一刻还开着的老页面两格各发各的 —— 只改了「到仓日期」的，shipDate 还是原来的值，只认 shipDate 就等于没改（静默不生效）。
         所以：shipDate 发了、而且跟锁内库里的不一样 = 改了「发货时间」，用它；否则用「到仓日期」（两种页面都必发）。
         老页面改哪一格都生效；老页面 shipDate 没带上（原来会把 ship_date 清空）也不会清空 */
      // 库里那个按年-月-日比（发上来的已经截成 10 位；万一库里存着带时间的老值，不截的话永远「不一样」，老页面改到仓日期又不生效 —— 第 2 轮）
      const lockedShipDate = String((await tx.order.findFirst({ where: { id: curOrder.id, companyId: auth.companyId }, select: { shipDate: true } }))?.shipDate ?? "").trim().slice(0, 10) || null;
      const nextShipDate = shipDate && shipDate !== lockedShipDate ? shipDate : arrivedDay;
      await lockShipmentsChildrenFirst(tx, [shipmentId], auth.companyId);
      // 锁后重读运单号（CLAUDE.md 第 28 条）：拿锁之前那份快照里的
      // trackingNo 可能已被并发编辑改掉，查子单合计要用锁内的值
      const lockedShipment = await tx.shipment.findFirst({
        where: { id: shipmentId, companyId: auth.companyId },
        // packageCount、parentTrackingNo：写完以后重算原单状态要用「改之前」的箱数、要知道它是不是原单（2026-12-27，计划书 #1）
        select: { currentStatus: true, trackingNo: true, transportMode: true, packageCount: true, parentTrackingNo: true, order: { select: { transportMode: true } } },
      });
      if (isOriginTransferStatus(lockedShipment?.currentStatus)) throw new BusinessError(TRANSFER_LOCKED_MESSAGE);
      if (!lockedShipment) {
        // 预读到拿锁之间被并发硬删了 —— 跟锁函数内部一个语义，按 404 报
        throw new ShipmentsNotFoundError([shipmentId]);
      }
      await guardLoadedModeEdit(tx, auth.companyId, curOrder.id, transportMode, [lockedShipment]);
      /* 锁里重查新号是不是被另一条到货通知登记着（修复第 3 轮）：事务外那次查完到这里，同事可能刚用这个号登记了一条。
         号锁在手，登记那边要么已经提交（这里查得到）、要么排在后面（它在锁里会查到这张运单的新号）。号没变照旧不查 */
      if (trackingNo !== lockedShipment.trackingNo) {
        /* 锁里重查运单表（2026-10-08 模拟数据测试）：两张运单同时改成同一个新号，号锁让两人排队，
           后到的醒来只重查了到货通知、没重查运单表，下面 update 必撞唯一约束 → 500。全库查（tracking_no 全库唯一） */
        const taken = await tx.shipment.findFirst({ where: { trackingNo, NOT: { id: shipmentId } }, select: { id: true } });
        if (taken) throw new BusinessError("trackingNo already exists");
        const held = await arrivalNoticeHoldingMessage(tx, auth.companyId, trackingNo, [shipmentId]);
        if (held) throw new BusinessError(held);
      }
      /* 编辑框是打开时那一刻的「剩余件数」（2026-10-08 模拟数据测试）：打开以后有人装柜 / 卸柜，
         框里还是旧的剩余数，下面「剩余 + 已装走」一加就凭空多出（或少掉）那几件 —— 实测打开时剩 19、别人装走 2，
         只改备注保存，订单从 21 变 23。页面把打开时看到的剩余数一起传上来，锁里跟父单现在的剩余数对不上就整单拦下 */
      if (body.basePackageCount !== undefined && body.basePackageCount !== null) {
        const fresh = await tx.shipment.findFirst({ where: { id: shipmentId, companyId: auth.companyId }, select: { packageCount: true } });
        if ((fresh?.packageCount ?? null) !== Number(body.basePackageCount)) {
          throw new BusinessError(
            `这张运单刚刚有人装柜或卸柜，还没装柜的件数已经从 ${body.basePackageCount} 变成 ${fresh?.packageCount ?? "—"} 了，请刷新后再改；本次修改都没有保存`,
            409,
            "VALIDATION_ERROR",
          );
        }
      }
      const loadedForOrder = await tx.shipment.aggregate({
        where: { parentTrackingNo: lockedShipment.trackingNo, companyId: auth.companyId },
        _sum: { packageCount: true, weightKg: true, volumeM3: true },
        _count: true,
      });
      const alreadyLoadedPkg = loadedForOrder._sum.packageCount ?? 0;

      /* 2026-08-31（复查第 5 条）：拆过柜的单不许改运单号。
         子单全靠 parentTrackingNo = 父单运单号这根线认亲 —— 父单一改号，
         子单当场失联：下次保存时上面这份子单合计查出来是 0，
         订单的箱数/重量/体积又会被冲成剩余数（正是第 4 条刚堵上的丢数），
         卸柜还货、父单状态同步这些按 parentTrackingNo 走的流程也全断。
         同步改子单动静太大（还要连带轨迹/装柜记录逐个核），先一律拦住。 */
      if (loadedForOrder._count > 0 && trackingNo !== lockedShipment.trackingNo) {
        throw new BusinessError(
          `这张运单已经拆过柜（有 ${loadedForOrder._count} 张子单挂在原单号下），不能修改运单号，本次修改都没有保存。请先把单号改回 ${lockedShipment.trackingNo} 再保存其他修改。`,
        );
      }

      /* 2026-08-31（排查报告第 4 条）：重量和体积也要做跟箱数一模一样的换算。
         原来只有箱数加回了「已装走的」，重量体积却把编辑框里的剩余数直接写进订单——
         拆过柜的单打开编辑框点一下保存（啥都不改），订单总重就从 100 冲成 30，
         跟当年 YW0001342 整单箱数被冲成 0 是同一类毛病，当时只修了箱数这一半。

         子单的重量/体积是分柜时按件数精确分摊过去的（split-metrics.ts 保证
         「子单合计 + 父单余量 = 拆分前总量」），所以「剩余 + 子单合计」就是原总量。
         历史手工分柜的子单可能没存这两列，_sum 会跳过 null——那种单加回来的会偏少，
         但也远好过原来把已装走部分整个抹掉。

         舍入位数跟数据库列一致（重量 Decimal(10,2)、体积 Decimal(10,3)），
         算法照抄 decimal-guard 的 roundToScale，免得浮点相加带出一串尾数。 */
      const roundToScale = (n: number, scale: number): number => {
        const f = 10 ** scale;
        return Math.round((n + Number.EPSILON) * f) / f;
      };
      const alreadyLoadedWeightKg =
        loadedForOrder._sum.weightKg == null ? null : Number(loadedForOrder._sum.weightKg.toString());
      const alreadyLoadedVolumeM3 =
        loadedForOrder._sum.volumeM3 == null ? null : Number(loadedForOrder._sum.volumeM3.toString());
      // 两边都没数（没拆过柜、编辑框也没填）时保持 null，别把「没填」写成 0
      const orderWeightKg =
        weightKg === null && alreadyLoadedWeightKg === null
          ? null
          : roundToScale((weightKg ?? 0) + (alreadyLoadedWeightKg ?? 0), 2);
      const orderVolumeM3 =
        volumeM3 === null && alreadyLoadedVolumeM3 === null
          ? null
          : roundToScale((volumeM3 ?? 0) + (alreadyLoadedVolumeM3 ?? 0), 3);

      /* 2026-09-01（Codex 复核收尾）：合计完还要再过一次上限。
         入口那几道闸卡的是**员工填的剩余数**，子单那份是分柜时各自卡的 ——
         两边单独都合法，加起来照样可能爆 Int / Decimal 列上限，
         写库那一刻才炸 500。写 orders 之前在锁内用合计值再拦一道。 */
      guardCombinedTotals({
        packageCount: packageCount + alreadyLoadedPkg,
        weightKg: orderWeightKg,
        volumeM3: orderVolumeM3,
      });

      /* 数不太正常就先提醒（2026-12-22 老板，core/data-sanity.ts）：整票的数跟锁内读的原来那份比，问题变了才提醒。
         这条路不改产品行，单件重量照产品行原样算 */
      const sanityCur = await tx.order.findFirst({
        where: { id: curOrder.id, companyId: auth.companyId },
        select: {
          packageCount: true, weightKg: true, volumeM3: true,
          products: { select: { itemName: true, packageCount: true, weightKg: true }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
        },
      });
      const sanity = checkSanityAck(
        orderSanityIssues({ packageCount: packageCount + alreadyLoadedPkg, weightKg: orderWeightKg, volumeM3: orderVolumeM3 }, sanityCur?.products ?? []),
        sanityCur ? orderSanityIssues(sanityCur, sanityCur.products) : null,
        (body as { sanityAck?: unknown }).sanityAck,
        trackingNo || undefined,
      );
      if (sanity) {
        await recordSanityConfirmation(tx, { companyId: auth.companyId, auth, targetType: "order", targetId: curOrder.id, label: trackingNo || curOrder.id, source: "staff_patch_shipment_bundle", ack: sanity });
      }

      await tx.order.update({
        where: { id: curOrder.id },
        data: {
          warehouseId: nextWarehouseId,
          batchNo,
          itemName,
          // 入口已保证是整数，原来的 Math.floor 正是把 2.5 静默抹成 2 的元凶，删掉（2026-08-31 Codex 二轮）
          productQuantity,
          packageCount: packageCount + alreadyLoadedPkg,
          packageUnit,
          // 订单上存「剩余 + 已装走」的合计，跟上面箱数同一个规矩（2026-08-31）
          weightKg: orderWeightKg as unknown as Prisma.Decimal | null,
          volumeM3: (orderVolumeM3 as unknown as Prisma.Decimal | null),
          domesticTrackingNo,
          transportMode,
          shipDate: nextShipDate,
          receiverAddressTh,
          /* 不再写 createdAt（2026-10-18 全系统审查 dsh 第 3 条）：原来把页面「到仓日期」写进了订单的创建时间 ——
             到仓日期存在 ship_date（建单那条路就是这么存的，列表 / 导出 / 筛选都读它），改了不生效，
             客户看到的「建单日期」反倒跟着变。现在到仓日期写 ship_date（怎么定见上面 nextShipDate） */
          /* 跟返回给页面的 updatedAt 同一个 now（2026-10-18）：页面存完拿返回值当新版本，不写的话库里自动记的「现在」晚几毫秒，
             再存一次就被当成「别人改过」 */
          updatedAt: now,
        },
      });
      await tx.shipment.update({
        where: { id: shipmentId },
        data: {
          warehouseId: nextWarehouseId,
          trackingNo,
          batchNo,
          domesticTrackingNo,
          /* 这里存的是「还剩多少没装柜」，员工在编辑框里看到、改的就是这个数
             （编辑框的初值来自 buildShipmentOrderEditDraft → item.packageCount，
             就是运单自己的件数，也就是剩余），所以**原样存，不要再算**。

             2026-08-10 修：原来写的是「有子运单就强制为 0，防止重复计算」——
             重复计算是挡住了，但把**还在仓库没装柜的那部分一起抹掉了**。
             生产实测 YW0001342：整单 101 箱、装走 30 箱，员工编辑保存过一次之后
             变成 0，装柜管理显示「共30件（剩0件）」，仓库剩的 71 箱勾都勾不上。

             ⚠️ 别学管理员端那条路去减「已装走的」——
             管理员端编辑框传上来的是**产品行合计（整单箱数）**，那边才需要减；
             这边传上来的已经是剩余了，再减一次会越保存越少（71 → 41 → 11）。
             两个端传的含义不一样，这是我第一版改错过的地方。 */
          packageCount,
          packageUnit,
          weightKg: weightKg as unknown as Prisma.Decimal | null,
          volumeM3: (volumeM3 as unknown as Prisma.Decimal | null),
          transportMode,
          containerNo,
          remark: body.remark !== undefined ? body.remark?.trim() || null : undefined,
        },
      });
      /* 改了原单剩几箱：原单状态照装柜 / 卸柜的规矩重算（2026-12-27，计划书 #1；老板「改吧，不推送」—— 只改状态，不写轨迹、不推送）。
         只管原单（这个框能打开子单，子单的箱数不影响原单状态）；拆过柜的原单上面已经拦了改号，号就是锁里那个。原单在上面已经锁住 */
      if (!lockedShipment.parentTrackingNo && loadedForOrder._count > 0) {
        await resyncParentStatusAfterPieceEdit(tx, {
          parentTrackingNo: lockedShipment.trackingNo,
          companyId: auth.companyId,
          beforePackageCount: lockedShipment.packageCount,
          afterPackageCount: packageCount,
        });
      }
    });
    /* 到货通知转出来的单改了号：那条到货通知跟着改（F06，2026-10-08）。
       事务提交后单独一句、出错只记日志（不放进上面的事务：锁序会反，理由见 follow-tracking-no.ts） */
    await followShipmentTrackingNos(auth.companyId, [shipmentId])
      .catch((e) => logger.warn("arrival notice follow trackingNo failed", { shipmentId, error: String(e) }));
    // 已转正式运单的到货通知：卡片对齐成运单改完的样子（2026-10-16，同 admin/orders/update）
    await syncConvertedNoticesFromShipments(auth.companyId, [shipmentId])
      .catch((e) => logger.warn("arrival notice sync converted failed", { shipmentId, error: String(e) }));

    ok(res, {
      shipmentId,
      orderId: curOrder.id,
      updatedAt: now.toISOString(),
    });
  });

  // approve endpoint removed — replaced by POST /staff/prealerts/receive

  // 尾端派送：获取所有客户及其地址
  app.get("/staff/lastmile/addresses", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;

    const keyword = req.query.keyword?.trim().toLowerCase() || "";

    const users = await prisma.user.findMany({
      where: {
        companyId: auth.companyId,
        role: "client",
        ...(keyword ? {
          OR: [
            { id: { contains: keyword, mode: "insensitive" } },
            { name: { contains: keyword, mode: "insensitive" } },
          ],
        } : {}),
      },
      // 页面上只显示唛头，按唛头排（按名字排看着像乱序，2026-09-19）
      orderBy: { id: "asc" },
      select: {
        id: true,
        name: true,
        phone: true,
        addresses: {
          select: {
            id: true,
            contactName: true,
            contactPhone: true,
            addressDetail: true,
            isDefault: true,
          },
          orderBy: { isDefault: "desc" },
        },
      },
    });

    ok(res, { items: users });
  });

  // 尾端派送：删除地址
  app.delete("/staff/lastmile/addresses", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = req.query.id?.trim();
    if (!id) { fail(res, 400, "BAD_REQUEST", "id is required"); return; }
    const addr = await prisma.clientAddress.findFirst({ where: { id, companyId: auth.companyId } });
    if (!addr) { fail(res, 404, "NOT_FOUND", "address not found"); return; }
    await prisma.clientAddress.delete({ where: { id } });
    ok(res, { deleted: true, id });
  });

  // 获取客户列表（供员工端创建订单时选择）
  app.get("/staff/clients", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;

    const users = await prisma.user.findMany({
      where: { companyId: auth.companyId, role: "client" },
      // 用到这份名单的下拉只显示唛头，按唛头排（2026-09-19）
      orderBy: { id: "asc" },
      /* status（2026-10-17）：建单 / 到货通知 / 超管改单这几个「挂单」的下拉不列封禁的唛头（core/client-ban.ts）。
         名单本身照旧全给 —— 整柜询价、仓库版集货那几处也用它，那边不在这次范围 */
      select: { id: true, name: true, status: true },
    });

    ok(res, { items: users });
  });

  /**
   * 员工重置客户密码（2026-10-19 老板拍板「给员工加权限」：客户忘了密码不用再找超管）。
   * ⚠️ 只认本公司的**客户号**（role = client，代理名下的客户也算）；员工 / 超管 / 代理的号一律 403 ——
   *    那几种照旧只有超管在「员工管理 / 代理管理」里重置（/admin/users/set-password、/admin/agents/reset-password）。
   * 客户密码的规矩跟客户自己改一样：不卡强度（2026-08-07 老板「客户端不动」，客户密码普遍就是唛头），只挡空的、太长的。
   * 重置完清登录失败计数（同超管那条，不然被锁的人拿新密码也进不去）；客户已经登录的设备靠密码指纹自动退出（auth/session-guard.ts）。
   */
  app.post("/staff/clients/set-password", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { id?: unknown; password?: unknown };
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) { fail(res, 400, "BAD_REQUEST", "请选一个客户"); return; }
    const password = typeof body.password === "string" ? body.password.trim() : "";
    if (!password) { fail(res, 400, "BAD_REQUEST", "请填新密码"); return; }
    if (password.length > 128) { fail(res, 400, "BAD_REQUEST", "密码太长了（最多 128 位）"); return; }
    const user = await prisma.user.findFirst({ where: { id, companyId: auth.companyId }, select: { id: true, role: true } });
    if (!user) { fail(res, 404, "NOT_FOUND", "没有这个客户（可能唛头写错了），请刷新再试"); return; }
    if (user.role !== "client") { fail(res, 403, "FORBIDDEN", "这里只能重置客户的密码；员工、超管、代理的密码请找超管"); return; }
    // 写的时候再核一次是客户号（查和写之间被改成别的角色就不写，CLAUDE.md 第 28 条）
    const written = await prisma.user.updateMany({ where: { id: user.id, companyId: auth.companyId, role: "client" }, data: { passwordHash: hashPassword(password) } });
    if (written.count === 0) { fail(res, 409, "VALIDATION_ERROR", "这个账号刚刚被改过，请刷新再试"); return; }
    clearLoginFailures(user.id);
    logger.info("staff reset client password", { companyId: auth.companyId, clientId: user.id, by: auth.userId });
    ok(res, { updated: true, id: user.id });
  });
}

/**
 * 批量取每张订单的长/宽/高，拼成能直接放进 Excel 一个格子的值（2026-08-27）。
 *
 * 为什么要拼：长宽高记在「产品行」上，一张订单可能有好几个产品、尺寸各不相同，
 * 而导出是一行一张运单。实测 97% 的订单只有一个产品，所以：
 *   · 只有一个尺寸   → 出数字，Excel 里能求和能排序
 *   · 好几个不一样的 → 用「/」并排，比如 60/50，一个都不丢
 *   · 一个都没填     → 这三个字段干脆不出现，前端按「没有」处理
 */
export type OrderProductDims = {
  lengthCm?: number | string;
  widthCm?: number | string;
  heightCm?: number | string;
  /** 全部产品名拼起来（鞋 / 包 / 帽），2026-09-10 加；没有产品行时不出现 */
  names?: string;
};

/**
 * 货型只认 `normal` / `inspection` / `sensitive`（2026-09-11 加）。
 *
 * 原来四个写入口全是 `body.cargoType?.trim() || "normal"` —— **传什么存什么**。
 * 传个「商检」进来会原样存进库，而三端显示用的 `cargoTypeLabelOf` 认不出来就
 * 一律显示「普货」：单子上白写了一个错货型，而且没人会发现。
 *
 * 空着按普货（跟数据库默认值一致）；填了认不出来的就 400，不静默兜底。
 */
class CargoTypeError extends Error {}
function readCargoType(raw: unknown, where: string): CargoType {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return "normal";
  const value = String(raw).trim().toLowerCase();
  if (typeof raw === "string" && (CARGO_TYPES as readonly string[]).includes(value)) return value as CargoType;
  throw new CargoTypeError(`${where}的货型「${String(raw).trim()}」不合法，只能是 ${CARGO_TYPES.join(" / ")}。${CARGO_TYPE_HINT}`);
}

/** 整票 + 每条产品行一起校验；有问题返回那句话，没问题返回校验过的值 */
export function readCargoTypes(
  orderRaw: unknown,
  products: ReadonlyArray<{ cargoType?: string }> | undefined,
): { order: CargoType; products: CargoType[] } | { error: string } {
  /* 产品行本身不是对象（null、字符串）：下面读 .cargoType 会当场抛错成 500。超管改单这条路先走这里、
     后走 validateProductRows，那道中文提示轮不到（dsh 第三轮 2026-09-30）—— 在这里就用同一句话挡住 */
  // products 整个不是数组（字符串 / 对象 / 数字）：下面 findIndex 就抛错成 500（dsh 第四轮，改前也是 500）
  if (products !== undefined && products !== null && !Array.isArray(products)) return { error: "产品行的数据格式不对" };
  const badRow = (products ?? []).findIndex((product) => !product || typeof product !== "object");
  if (badRow >= 0) return { error: `产品行${badRow + 1}的数据格式不对` };
  try {
    return {
      order: readCargoType(orderRaw, "整票"),
      products: (products ?? []).map((product, index) => readCargoType(product.cargoType, `第 ${index + 1} 条产品`)),
    };
  } catch (error) {
    if (error instanceof CargoTypeError) return { error: error.message };
    throw error;
  }
}

export async function loadOrderProductDims(
  companyId: string,
  orderIds: string[],
): Promise<Map<string, OrderProductDims>> {
  const out = new Map<string, OrderProductDims>();
  const ids = Array.from(new Set(orderIds.filter(Boolean)));
  if (ids.length === 0) return out;

  const rows = await prisma.orderProduct.findMany({
    where: { orderId: { in: ids }, companyId },
    // 品名也一起带出来（2026-09-10，老板反馈整柜清单「品类不全」）：
    // 运单上的 itemName 只存了第一个产品名，清单一行一票，得把全部产品名拼进那一格
    select: { orderId: true, lengthCm: true, widthCm: true, heightCm: true, itemName: true, sortOrder: true },
    orderBy: { sortOrder: "asc" },
  });

  const grouped = new Map<string, typeof rows>();
  for (const r of rows) {
    const arr = grouped.get(r.orderId) ?? [];
    arr.push(r);
    grouped.set(r.orderId, arr);
  }
  for (const [orderId, list] of grouped) {
    const entry = summarizeOrderProductDims(list);
    if (entry) out.set(orderId, entry);
  }
  return out;
}

/**
 * 一张订单的产品行 → 拼好的长/宽/高/品名（loadOrderProductDims 的计算部分，2026-10-07 拆出来）。
 * 整柜清单自己已经把产品行查回来了（要按产品展开），直接用这个算，不用再查一遍。
 * 全空返回 undefined。
 */
export function summarizeOrderProductDims(
  list: ReadonlyArray<{
    lengthCm: number | null;
    widthCm: number | null;
    heightCm: number | null;
    itemName: string;
    sortOrder: number;
  }>,
): OrderProductDims | undefined {
  const pick = (vals: Array<number | null>): number | string | undefined => {
    const nums = vals.filter((v): v is number => v != null);
    if (nums.length === 0) return undefined;
    const uniq = Array.from(new Set(nums));
    return uniq.length === 1 ? uniq[0] : uniq.join("/");
  };
  const entry: OrderProductDims = {};
  const l = pick(list.map((x) => (x.lengthCm == null ? null : Number(x.lengthCm))));
  const w = pick(list.map((x) => (x.widthCm == null ? null : Number(x.widthCm))));
  const h = pick(list.map((x) => (x.heightCm == null ? null : Number(x.heightCm))));
  if (l !== undefined) entry.lengthCm = l;
  if (w !== undefined) entry.widthCm = w;
  if (h !== undefined) entry.heightCm = h;
  const names = productNamesLabel(list);
  if (names) entry.names = names;
  return Object.keys(entry).length > 0 ? entry : undefined;
}
