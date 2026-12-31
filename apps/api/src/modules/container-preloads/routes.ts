/**
 * 预装柜清单接口（2026-12-20 老板：「但还没柜号，没发创建柜子啊」→ 先做清单、再装柜；规则选 A + B）。
 *
 * - 还没柜号时先建清单（选仓库、海运 / 陆运，跟建柜一样），把要装的父单排进来，每票填几箱；
 *   这期间**不改运单状态、不写物流轨迹**，客户那边看不到任何变化。报关资料挂在清单上先做（customs-sheets ?preload=）。
 * - A：同一票货，所有「预装中」的清单加起来不超过父单还剩的箱数；放箱数时在锁里核。取消清单就放回去。
 * - B：直接在装柜管理里装柜不拦（被清单占着的箱数照样能装），装柜接口回一句提醒（loading-manifests 的 preloadReminder）。
 *   所以确认装柜时，清单里的箱数可能已经不够 —— 先把装不上的全部列出来，一票都不装。
 * - 确认装柜：填柜号 → 一个事务里建柜（createLoadingContainer）、按清单一票一票走装柜那一段（loadShipmentIntoContainer，
 *   锁序、拆子单、扣父单、补轨迹全是原来那套）、把报关资料带到柜子（carryCustomsToContainer）、清单标「已装柜」。
 *   任何一票装不上整个事务撤掉：不会出现装了一半的柜子。
 *
 * 锁序：清单 → 订单（KEY SHARE）→ 运单（FOR UPDATE），跟装柜的「柜 → 订单 → 运单」同一个方向；
 * 确认装柜是「清单 → 建柜（新行，别人看不到）→ 这一批的订单（按号排好）→ 这一批的运单（lockShipmentsChildrenFirst）→ 一票一票装」，
 * 事务最多 35 秒、每次等锁最多 5 秒、每一句最多 10 秒（线上 nginx 默认 60 秒断开，要在断开之前回话；见 CONFIRM_TX）。
 * 只给员工、管理员；一律按公司隔离，别家的清单当不存在（404）。
 */
import { Prisma } from "@prisma/client";
import { productNamesLabel } from "../../../../../packages/shared-types/product-names";
import { ORIGIN_TRANSFER_STATUSES } from "../../../../../packages/shared-types/shipment-status";
import { prisma } from "../../db/prisma";
import type { HttpRequest, MinimalHttpApp } from "../../server";
import { BusinessError } from "../core/business-error";
import { checkContainerSanity } from "../core/data-sanity";
import { FCL_BLOCKED_MESSAGE } from "../core/fcl-scope";
import { ok, requireRole } from "../core/http-utils";
import { requirePositiveInt } from "../core/int-guard";
import { hideOperatorIdentity } from "../core/operator-visibility";
import { carryCustomsToContainer } from "../customs-sheets/carry-over";
import { displayNoOr, displayNosForMessage } from "../shipments/display-tracking-no";
import { LOADING_TERMINAL_ZH } from "../loading-manifests/loading-rules";
import {
  createLoadingContainer, isDbConflict, isPrismaError, isUniqueClash, loadShipmentIntoContainer, manifestDateKey,
} from "../loading-manifests/routes";
import { lockShipmentsChildrenFirst, ShipmentsNotFoundError } from "../shipments/lock-shipments";
import { metricByPieceShare } from "../shipments/split-metrics";
import {
  availablePieces, itemProblem, nextPreloadNo, piecesProblem, reservedTotal, shipmentProblem,
  PRELOAD_STATUSES, type OtherReservation, type PreloadStatus, type ShipmentFacts,
} from "./rules";

type Auth = NonNullable<HttpRequest["auth"]>;
type Tx = Prisma.TransactionClient;

const NOT_FOUND = () => new BusinessError("预装清单不存在", 404, "NOT_FOUND");
const MAX_BATCH = 200;

function text(value: unknown, max: number, label: string): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw new BusinessError(`${label}无效或过长（限 ${max} 字）`);
  return value.trim();
}

function preloadIdOf(req: HttpRequest): string {
  const id = req.query.id?.trim();
  if (!id || id.length > 150) throw new BusinessError("请选择预装清单");
  return id;
}

/** 锁住这张清单再读（锁后判断状态，教训 28）；不是预装中就不许改 */
async function lockOpenPreload(tx: Tx, companyId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM container_preloads WHERE id = ${id} AND company_id = ${companyId} FOR UPDATE`;
  const p = await tx.containerPreload.findFirst({ where: { id, companyId } });
  if (!p) throw NOT_FOUND();
  if (p.status !== "open") {
    throw new BusinessError(p.status === "loaded" ? "这张预装清单已经确认装柜了，不能再改" : "这张预装清单已经取消了，不能再改", 409, "VALIDATION_ERROR");
  }
  return p;
}

/** 一批运单在别的「预装中」清单里各占了几箱（不算 exceptId 这张）：一次查完（详情页原来每票查一次，票多时慢，dsh 第 2 轮） */
async function othersForMany(db: Tx | typeof prisma, companyId: string, shipmentIds: string[], exceptId: string): Promise<Map<string, OtherReservation[]>> {
  const out = new Map<string, OtherReservation[]>();
  if (!shipmentIds.length) return out;
  const rows = await db.containerPreloadItem.findMany({
    where: { companyId, shipmentId: { in: shipmentIds }, preload: { companyId, status: "open", id: { not: exceptId } } },
    select: { shipmentId: true, pieces: true, preload: { select: { preloadNo: true } } },
    orderBy: { createdAt: "asc" },
  });
  for (const r of rows) out.set(r.shipmentId, [...(out.get(r.shipmentId) ?? []), { preloadNo: r.preload.preloadNo, pieces: r.pieces }]);
  return out;
}

/** 别的「预装中」清单在这票货上各占了几箱（不算 exceptId 这张） */
async function othersFor(db: Tx | typeof prisma, companyId: string, shipmentId: string, exceptId?: string): Promise<OtherReservation[]> {
  const rows = await db.containerPreloadItem.findMany({
    where: { companyId, shipmentId, preload: { companyId, status: "open", ...(exceptId ? { id: { not: exceptId } } : {}) } },
    select: { pieces: true, preload: { select: { preloadNo: true } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({ preloadNo: r.preload.preloadNo, pieces: r.pieces }));
}

const shipmentFactsSelect = {
  id: true, trackingNo: true, parentTrackingNo: true, currentStatus: true, packageCount: true, transportMode: true,
  orderId: true, weightKg: true, volumeM3: true, itemName: true,
  order: { select: { transportMode: true, clientId: true, itemName: true, products: { orderBy: [{ sortOrder: "asc" as const }, { id: "asc" as const }], select: { itemName: true } } } },
  containerItems: { where: { container: { isFcl: true } }, select: { id: true }, take: 1 },
} satisfies Prisma.ShipmentSelect;
type ShipmentRow = Prisma.ShipmentGetPayload<{ select: typeof shipmentFactsSelect }>;

function factsOf(s: ShipmentRow): ShipmentFacts {
  return {
    trackingNo: s.trackingNo, parentTrackingNo: s.parentTrackingNo, currentStatus: s.currentStatus,
    packageCount: s.packageCount, transportMode: s.transportMode ?? s.order.transportMode, inFcl: s.containerItems.length > 0,
  };
}

function itemNamesOf(s: ShipmentRow): string {
  return productNamesLabel(s.order.products, s.itemName || s.order.itemName) || s.itemName || s.order.itemName || "";
}

/** 列表 / 详情里一张清单的抬头。谁建的、谁确认 / 取消的只给超管：返回前一律过 hideOperatorIdentity（老板 2026-09-15） */
function headOf(p: { id: string; preloadNo: string; warehouseId: string; transportMode: string; status: string; note: string;
  createdByName: string; createdAt: Date; updatedAt: Date; closedAt: Date | null; closedByName: string | null;
  containerId: string | null; container?: { containerNo: string } | null }) {
  return {
    id: p.id, preloadNo: p.preloadNo, warehouseId: p.warehouseId, transportMode: p.transportMode, status: p.status, note: p.note,
    createdByName: p.createdByName, createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString(),
    closedAt: p.closedAt?.toISOString() ?? null, closedByName: p.closedByName ?? null,
    containerId: p.containerId ?? null, containerNo: p.container?.containerNo ?? null,
  };
}

/** 清单详情：每一票现在的状态、还剩几箱、别的清单占了几箱、这张最多能放几箱、装不装得上 */
async function detailOf(db: Tx | typeof prisma, companyId: string, id: string) {
  const p = await db.containerPreload.findFirst({
    where: { id, companyId },
    include: { container: { select: { containerNo: true } } },
  });
  if (!p) throw NOT_FOUND();
  const rows = await db.containerPreloadItem.findMany({
    where: { preloadId: id, companyId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, pieces: true, createdAt: true, shipment: { select: shipmentFactsSelect } },
  });
  const othersBy = await othersForMany(db, companyId, rows.map((r) => r.shipment.id), id);
  const items = rows.map((r) => {
    const s = r.shipment;
    const facts = factsOf(s);
    const others = othersBy.get(s.id) ?? [];
    const open = p.status === "open";
    const problem = open ? itemProblem(facts, p.transportMode, r.pieces) : null;
    // 跟别的清单加起来超了（只可能是直接装柜装走了一部分，B）：先确认装柜的先装，后确认的会装不上
    const overlap = open && !problem && r.pieces + reservedTotal(others) > (s.packageCount ?? 0)
      ? `跟别的预装清单加起来超了：这票货还剩 ${s.packageCount ?? 0} 箱，别的清单占了 ${reservedTotal(others)} 箱（${others.map((o) => `${o.preloadNo} ${o.pieces} 箱`).join("、")}）；先确认装柜的先装`
      : null;
    return {
      id: r.id, shipmentId: s.id, trackingNo: s.trackingNo, clientId: s.order.clientId, itemNames: itemNamesOf(s),
      currentStatus: s.currentStatus, transportMode: facts.transportMode, pieces: r.pieces,
      remaining: s.packageCount ?? 0, reservedOther: reservedTotal(others), others,
      maxPieces: availablePieces(s.packageCount, others),
      // 装柜 / 取消以后运单剩的已经不是当初排的那份了，再按它折算重量方数没意义（装了多少看柜子），给空
      weightKg: open ? metricByPieceShare(s.weightKg, r.pieces, s.packageCount, 2) : null,
      volumeM3: open ? metricByPieceShare(s.volumeM3, r.pieces, s.packageCount, 3) : null,
      problem, warning: overlap,
    };
  });
  const customs = await db.customsSheetRevision.findFirst({
    where: { companyId, sheetKind: "preload", sheetId: id }, orderBy: { version: "desc" }, select: { version: true },
  });
  const sum = (key: "weightKg" | "volumeM3", digits: number) => items.some((i) => i[key] == null)
    ? null : Number(items.reduce((n, i) => n + (i[key] ?? 0), 0).toFixed(digits));
  return {
    ...headOf(p),
    items,
    totals: { bills: items.length, pieces: items.reduce((n, i) => n + i.pieces, 0), weightKg: sum("weightKg", 2), volumeM3: sum("volumeM3", 3) },
    customsVersion: customs?.version ?? 0,
    problems: items.filter((i) => i.problem).map((i) => `${i.trackingNo}：${i.problem}`),
  };
}

/**
 * 确认装柜的时限（dsh 第 1、2 轮）：线上 nginx 没设超时、默认 60 秒断开，接口要在那之前回话。
 * Prisma 的事务时限到点打断不了正在等锁的那一句（钱包调整、财务系统2 都实测过），所以等锁 / 单句用数据库自己的上限；
 * 最坏 = 等连接 3 秒 + 事务 35 秒 + 正在跑的那一句 10 秒 + 超时后等半秒回查（回查最多 2 秒）≈ 50.5 秒，给事务外的预检留出将近 10 秒。
 */
const CONFIRM_TX = { maxWait: 3_000, timeout: 35_000 } as const;
async function limitWaits(tx: Tx): Promise<void> {
  await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
  await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '10s'");
}
const errorText = (e: unknown) => {
  const x = e as { code?: string; message?: string; meta?: { code?: unknown } } | null;
  return `${x?.code ?? ""} ${JSON.stringify(x?.meta ?? {})} ${x?.message ?? ""}`;
};
/** 等别人的锁超时（55P03）：那一句被数据库撤掉，整个事务回滚 */
function isLockWaitLimit(e: unknown): boolean {
  return /55P03|lock timeout/i.test(errorText(e));
}
/** 某一句跑超了单句上限（57014）：同上 */
function isStatementLimit(e: unknown): boolean {
  return /57014|statement timeout/i.test(errorText(e));
}

/** 往清单里放一票（或改箱数）：一票一个事务，锁序 清单 → 订单 → 运单，锁后重读、按 A 规则核箱数 */
async function putItem(auth: Auth, preloadId: string, trackingNo: string, pieces: number | undefined) {
  return prisma.$transaction(async (tx) => {
    const p = await lockOpenPreload(tx, auth.companyId, preloadId);
    const found = await tx.shipment.findFirst({ where: { trackingNo, companyId: auth.companyId }, select: { id: true, orderId: true } });
    if (!found) throw new BusinessError("未找到该运单号");
    // 整柜的单在拿订单锁之前先挡掉（同装柜：整柜那边的锁序是「柜 → 运单 → 订单」）
    const fclEarly = await tx.shipmentContainerItem.findFirst({ where: { shipmentId: found.id, container: { isFcl: true } }, select: { id: true } });
    if (fclEarly) throw new BusinessError(FCL_BLOCKED_MESSAGE);
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${found.orderId} FOR KEY SHARE`;
    await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${found.id} FOR UPDATE`;
    const s = await tx.shipment.findUnique({ where: { id: found.id }, select: shipmentFactsSelect });
    if (!s) throw new BusinessError("未找到该运单号");
    if (s.trackingNo !== trackingNo) throw new BusinessError(`这张运单刚刚被改了单号（现在是 ${s.trackingNo}），请刷新后按新单号再放`);
    const problem = shipmentProblem(factsOf(s), p.transportMode);
    if (problem) throw new BusinessError(problem);
    const others = await othersFor(tx, auth.companyId, s.id, p.id);
    const want = pieces ?? availablePieces(s.packageCount, others);
    const short = piecesProblem(want, s.packageCount, others);
    if (short) throw new BusinessError(short);
    const existing = await tx.containerPreloadItem.findUnique({ where: { preloadId_shipmentId: { preloadId: p.id, shipmentId: s.id } }, select: { id: true } });
    if (existing) {
      await tx.containerPreloadItem.update({ where: { id: existing.id }, data: { pieces: want } });
    } else {
      await tx.containerPreloadItem.create({
        data: { id: `cpi_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, companyId: auth.companyId, preloadId: p.id, shipmentId: s.id, pieces: want },
      });
    }
    await tx.containerPreload.update({ where: { id: p.id }, data: { updatedAt: new Date() } });
    return { trackingNo: s.trackingNo, pieces: want, updated: !!existing };
  });
}

export function registerContainerPreloadRoutes(app: MinimalHttpApp): void {
  /** 清单列表：按状态、清单号 / 备注 / 里面的运单号筛；最新建的在前 */
  app.get("/staff/container-preloads", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const status = req.query.status?.trim() || "open";
    if (status !== "all" && !PRELOAD_STATUSES.includes(status as PreloadStatus)) throw new BusinessError("状态参数无效");
    const q = text(req.query.q, 60, "搜索词");
    const where: Prisma.ContainerPreloadWhereInput = {
      companyId: auth.companyId,
      ...(status === "all" ? {} : { status }),
      ...(q ? { OR: [
        { preloadNo: { contains: q, mode: "insensitive" } },
        { note: { contains: q, mode: "insensitive" } },
        { items: { some: { companyId: auth.companyId, shipment: { trackingNo: { contains: q, mode: "insensitive" } } } } },
      ] } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.containerPreload.count({ where }),
      prisma.containerPreload.findMany({
        where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 500,
        include: { container: { select: { containerNo: true } }, items: { select: { pieces: true } } },
      }),
    ]);
    ok(res, {
      total,
      items: rows.map((p) => hideOperatorIdentity({ ...headOf(p), bills: p.items.length, pieces: p.items.reduce((n, i) => n + i.pieces, 0) }, auth.role)),
    });
  });

  /** 新建清单：选仓库、海运 / 陆运（必须），备注可选；清单号当天最大号 + 1，撞号重取（最多 5 次） */
  app.post("/staff/container-preloads", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { warehouseId?: unknown; transportMode?: unknown; note?: unknown };
    const warehouseId = text(body.warehouseId, 40, "仓库");
    if (!warehouseId) throw new BusinessError("请选择仓库");
    const transportMode = typeof body.transportMode === "string" ? body.transportMode.trim() : "";
    if (transportMode !== "sea" && transportMode !== "land") throw new BusinessError("请选择运输方式：海运或陆运");
    const note = text(body.note, 300, "备注");
    for (let attempt = 0; ; attempt++) {
      const dateKey = manifestDateKey(new Date());
      const sameDay = await prisma.containerPreload.findMany({ where: { preloadNo: { startsWith: `YZ-${dateKey}-` } }, select: { preloadNo: true } });
      const preloadNo = nextPreloadNo(dateKey, sameDay.map((r) => r.preloadNo));
      try {
        const created = await prisma.containerPreload.create({
          data: {
            id: `cpl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, companyId: auth.companyId, preloadNo,
            warehouseId, transportMode, note, createdById: auth.userId, createdByName: auth.name || auth.userId,
          },
          select: { id: true, preloadNo: true },
        });
        ok(res, { message: "预装清单已建好", preload: created });
        return;
      } catch (e) {
        if (!isUniqueClash(e) || attempt >= 5) throw e;
      }
    }
  });

  app.get("/staff/container-preloads/detail", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    ok(res, hideOperatorIdentity(await detailOf(prisma, auth.companyId, preloadIdOf(req)), auth.role));
  });

  /**
   * 能放进这张清单的运单（后台筛好，教训 19：不拉一页回来在网页上筛）：父单、还有没装走的箱数、状态能装、海陆运对得上、不是整柜；
   * 每票带上：还剩几箱、别的清单占了几箱、这张清单已经放了几箱、这张最多还能放几箱。q 按运单号 / 唛头 / 品名筛。
   */
  app.get("/staff/container-preloads/candidates", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = preloadIdOf(req);
    const p = await prisma.containerPreload.findFirst({ where: { id, companyId: auth.companyId }, select: { id: true, transportMode: true, status: true } });
    if (!p) throw NOT_FOUND();
    const q = text(req.query.q, 60, "搜索词");
    // 能放进清单的条件尽量都放在查询里（dsh 第 1 轮：海陆运、转出中原来是取完 3000 条才筛，陆运清单在海运单多的时候几乎找不到货）；
    // 跟 shipmentProblem 同一个口径：运单自己的运输方式，没写就看订单的，必须跟清单一样；转出中 / 已转出（isOriginTransferStatus）不收
    const blocked = [...Object.keys(LOADING_TERMINAL_ZH), "pendingInbound", ...ORIGIN_TRANSFER_STATUSES];
    const where: Prisma.ShipmentWhereInput = {
      companyId: auth.companyId, parentTrackingNo: null, packageCount: { gt: 0 },
      currentStatus: { notIn: blocked },
      containerItems: { none: { container: { isFcl: true } } },
      order: { companyId: auth.companyId },
      AND: [
        { OR: [{ transportMode: p.transportMode }, { transportMode: null, order: { transportMode: p.transportMode } }] },
        ...(q ? [{ OR: [
          { trackingNo: { contains: q, mode: "insensitive" as const } },
          { order: { clientId: { contains: q, mode: "insensitive" as const } } },
          { itemName: { contains: q, mode: "insensitive" as const } },
          { order: { itemName: { contains: q, mode: "insensitive" as const } } },
        ] }] : []),
      ],
    };
    const LIMIT = 3000;
    const rows = await prisma.shipment.findMany({
      where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: LIMIT + 1, select: shipmentFactsSelect,
    });
    const truncated = rows.length > LIMIT;
    // 状态、整柜、海陆运、剩余箱数用同一个判断（shipmentProblem）再过一遍，口径跟放进清单时一样
    const kept = rows.slice(0, LIMIT).filter((s) => !shipmentProblem(factsOf(s), p.transportMode));
    const reservations = kept.length ? await prisma.containerPreloadItem.findMany({
      where: { companyId: auth.companyId, shipmentId: { in: kept.map((s) => s.id) }, preload: { companyId: auth.companyId, status: "open" } },
      select: { shipmentId: true, pieces: true, preloadId: true, preload: { select: { preloadNo: true } } },
      orderBy: { createdAt: "asc" },
    }) : [];
    const byShipment = new Map<string, typeof reservations>();
    for (const r of reservations) byShipment.set(r.shipmentId, [...(byShipment.get(r.shipmentId) ?? []), r]);
    ok(res, {
      truncated, limit: LIMIT,
      items: kept.map((s) => {
        const all = byShipment.get(s.id) ?? [];
        const here = all.find((r) => r.preloadId === id)?.pieces ?? 0;
        const others = all.filter((r) => r.preloadId !== id).map((r) => ({ preloadNo: r.preload.preloadNo, pieces: r.pieces }));
        return {
          shipmentId: s.id, trackingNo: s.trackingNo, clientId: s.order.clientId, itemNames: itemNamesOf(s),
          currentStatus: s.currentStatus, transportMode: s.transportMode ?? s.order.transportMode,
          remaining: s.packageCount ?? 0, reservedOther: reservedTotal(others), others, inThisPreload: here,
          maxPieces: availablePieces(s.packageCount, others),
        };
      }),
    });
  });

  /**
   * 放运单（可以一次多票）：items = [{ trackingNo, pieces? }]，pieces 不填 = 这张最多能放的全部。
   * 已经在清单里的再放一次就是改箱数。每票单独一个事务、单独判断；失败的逐票写明原因，绝不悄悄跳过（教训 19）。
   */
  app.post("/staff/container-preloads/items", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = preloadIdOf(req);
    const body = (req.body ?? {}) as { items?: unknown };
    if (!Array.isArray(body.items) || body.items.length === 0) throw new BusinessError("请填写要放进清单的运单号");
    if (body.items.length > MAX_BATCH) throw new BusinessError(`一次最多放 ${MAX_BATCH} 票，请分几次`);
    const head = await prisma.containerPreload.findFirst({ where: { id, companyId: auth.companyId }, select: { status: true } });
    if (!head) throw NOT_FOUND();
    if (head.status !== "open") throw new BusinessError(head.status === "loaded" ? "这张预装清单已经确认装柜了，不能再改" : "这张预装清单已经取消了，不能再改", 409, "VALIDATION_ERROR");
    const results: Array<{ trackingNo: string; ok: boolean; pieces?: number; updated?: boolean; message?: string }> = [];
    for (const raw of body.items as Array<{ trackingNo?: unknown; pieces?: unknown }>) {
      const trackingNo = typeof raw?.trackingNo === "string" ? raw.trackingNo.trim() : "";
      if (!trackingNo || trackingNo.length > 80) { results.push({ trackingNo: trackingNo || "（空）", ok: false, message: "运单号不能为空" }); continue; }
      if (raw.pieces !== undefined && raw.pieces !== null && raw.pieces !== "") {
        const bad = requirePositiveInt(raw.pieces, "箱数");
        if (bad) { results.push({ trackingNo, ok: false, message: bad }); continue; }
      }
      const pieces = raw.pieces === undefined || raw.pieces === null || raw.pieces === "" ? undefined : Number(raw.pieces);
      try {
        const r = await putItem(auth, id, trackingNo, pieces);
        results.push({ trackingNo: r.trackingNo, ok: true, pieces: r.pieces, updated: r.updated });
      } catch (e) {
        if (isDbConflict(e)) { results.push({ trackingNo, ok: false, message: "刚好有人在改这张运单，请稍后再放" }); continue; }
        if (isPrismaError(e)) throw e;
        results.push({ trackingNo, ok: false, message: e instanceof Error ? e.message : "放不进去" });
      }
    }
    const done = results.filter((r) => r.ok);
    ok(res, { results, added: done.filter((r) => !r.updated).length, updated: done.filter((r) => r.updated).length, failed: results.length - done.length });
  });

  /** 从清单里移出一票（放回去，别的清单就能用了） */
  app.post("/staff/container-preloads/items/remove", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = preloadIdOf(req);
    const itemId = text((req.body as { itemId?: unknown } | undefined)?.itemId, 150, "清单行");
    if (!itemId) throw new BusinessError("请选择要移出的运单");
    await prisma.$transaction(async (tx) => {
      await lockOpenPreload(tx, auth.companyId, id);
      const gone = await tx.containerPreloadItem.deleteMany({ where: { id: itemId, preloadId: id, companyId: auth.companyId } });
      if (gone.count === 0) throw new BusinessError("这一票已经不在清单里了，请刷新", 404, "NOT_FOUND");
      await tx.containerPreload.update({ where: { id }, data: { updatedAt: new Date() } });
    });
    ok(res, { message: "已移出" });
  });

  app.post("/staff/container-preloads/note", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = preloadIdOf(req);
    const note = text((req.body as { note?: unknown } | undefined)?.note, 300, "备注");
    await prisma.$transaction(async (tx) => {
      await lockOpenPreload(tx, auth.companyId, id);
      await tx.containerPreload.update({ where: { id }, data: { note } });
    });
    ok(res, { message: "备注已保存" });
  });

  /** 取消清单：占着的箱数全部放回去；清单和里面的记录留着（看历史），不能再改、不能再装 */
  app.post("/staff/container-preloads/cancel", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = preloadIdOf(req);
    await prisma.$transaction(async (tx) => {
      await lockOpenPreload(tx, auth.companyId, id);
      await tx.containerPreload.update({
        where: { id }, data: { status: "cancelled", closedAt: new Date(), closedById: auth.userId, closedByName: auth.name || auth.userId },
      });
    });
    ok(res, { message: "预装清单已取消，占着的箱数都放回去了" });
  });

  /**
   * 确认装柜：填柜号 → 建柜、按清单一票一票装、带报关资料、清单标「已装柜」，全在一个事务里，任何一票装不上整个撤掉。
   * 先在事务外把装不上的票全部核一遍、一次列出来（员工好一次改完）；事务里装柜那一段会在锁里再判一遍。
   */
  app.post("/staff/container-preloads/confirm", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = preloadIdOf(req);
    const body = (req.body ?? {}) as { containerNo?: unknown; carrierInfo?: unknown; expectedItems?: unknown; sanityAck?: unknown };
    const containerNo = text(body.containerNo, 40, "柜号");
    if (!containerNo) throw new BusinessError("请填写柜号");
    const carrierInfo = text(body.carrierInfo, 100, "承运信息");
    /* 员工点确认时屏幕上的清单（每行 id + 箱数）：锁住清单后跟现在的比，对不上就不装 ——
       点之前同事刚放进 / 移出 / 改了箱数（或者删单把这一行带走了），按「看到什么就确认什么」让他刷新看一眼（dsh 第 1 轮）。
       不带就不核（接口兼容），页面一律带 */
    let expected: Map<string, number> | null = null;
    if (body.expectedItems !== undefined) {
      if (!Array.isArray(body.expectedItems)
        || !body.expectedItems.every((x) => x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string"
          && Number.isSafeInteger((x as { pieces?: unknown }).pieces))) {
        throw new BusinessError("清单内容格式不对，请刷新页面后再确认");
      }
      expected = new Map((body.expectedItems as Array<{ id: string; pieces: number }>).map((x) => [x.id, x.pieces]));
    }

    /** 事务开始了没有：没开始就出的错（预检、等不到连接）一定什么都没装，不用回查 */
    let started = false;
    try {
      const before = await detailOf(prisma, auth.companyId, id);
      if (before.status !== "open") throw new BusinessError(before.status === "loaded" ? "这张预装清单已经确认装柜了" : "这张预装清单已经取消了", 409, "VALIDATION_ERROR");
      if (before.items.length === 0) throw new BusinessError("清单里还没有运单，不能确认装柜");
      if (before.problems.length) {
        throw new BusinessError(`这几票现在装不上，请先调整（本次没有装柜）：${before.problems.join("；")}`, 409, "VALIDATION_ERROR");
      }
      if (await prisma.container.findUnique({ where: { containerNo }, select: { id: true } })) {
        throw new BusinessError(`柜号 ${containerNo} 已存在`, 409, "VALIDATION_ERROR");
      }

      const result = await prisma.$transaction(async (tx) => {
        started = true;
        await limitWaits(tx);
        const p = await lockOpenPreload(tx, auth.companyId, id);
        const items = await tx.containerPreloadItem.findMany({
          where: { preloadId: id, companyId: auth.companyId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, pieces: true, shipmentId: true },
        });
        if (items.length === 0) throw new BusinessError("清单里还没有运单，不能确认装柜", 409, "VALIDATION_ERROR");
        if (expected && (expected.size !== items.length || items.some((i) => expected!.get(i.id) !== i.pieces))) {
          throw new BusinessError("这张清单刚刚被改过（有人放进、移出或改了箱数），请刷新看一眼再确认；本次没有装柜", 409, "VALIDATION_ERROR");
        }
        const box = await createLoadingContainer(tx, auth, {
          warehouse: p.warehouseId, transportMode: p.transportMode as "sea" | "land", containerNo, carrierInfo,
        });
        /* 装之前把这一批先全部锁上：订单按号排好拿 KEY SHARE，运单走 lockShipmentsChildrenFirst（排好序）。
           不先锁的话，一票一票装时是按清单里的先后拿锁 —— 两张清单里有同几票货、排的先后反着，两人同时确认就互相等死
           （数据库会撤掉一个，那人看到「请稍后重试」）。锁序仍是「订单 → 运单」，跟装柜、删单同向；下面装柜那一段再拿同一把锁不用等。
           整柜的单要在拿订单锁之前挡掉（同装柜：整柜那边是「柜 → 运单 → 订单」），确认前核过一遍，这里不靠它也再挡一次 */
        const shipmentIds = items.map((i) => i.shipmentId);
        const fcl = await tx.shipmentContainerItem.findFirst({ where: { shipmentId: { in: shipmentIds }, container: { isFcl: true } }, select: { id: true } });
        if (fcl) throw new BusinessError(`${FCL_BLOCKED_MESSAGE}（本次没有装柜）`, 409, "VALIDATION_ERROR");
        const owners = await tx.shipment.findMany({ where: { id: { in: shipmentIds }, companyId: auth.companyId }, select: { orderId: true } });
        for (const orderId of [...new Set(owners.map((o) => o.orderId))].sort()) {
          await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR KEY SHARE`;
        }
        try {
          await lockShipmentsChildrenFirst(tx, shipmentIds, auth.companyId);
        } catch (e) {
          if (e instanceof ShipmentsNotFoundError) throw new BusinessError("清单里有运单刚刚被删除了，请刷新后再确认；本次没有装柜", 409, "VALIDATION_ERROR");
          throw e;
        }
        const itemMap = new Map<string, string>();
        let partial = 0;
        for (const item of items) {
          const s = await tx.shipment.findFirst({ where: { id: item.shipmentId, companyId: auth.companyId }, select: { trackingNo: true } });
          if (!s) throw new BusinessError("清单里有一票运单已经被删除了，请刷新后再确认", 409, "VALIDATION_ERROR");
          let loaded: Awaited<ReturnType<typeof loadShipmentIntoContainer>>;
          try {
            loaded = await loadShipmentIntoContainer(tx, auth, box.id, s.trackingNo, item.pieces);
          } catch (e) {
            if (isPrismaError(e) || e instanceof BusinessError) throw e;
            throw new BusinessError(`${s.trackingNo}：${e instanceof Error ? e.message : "装不进去"}（本次没有装柜）`, 409, "VALIDATION_ERROR");
          }
          if (loaded.isPartial) partial += 1;
          const ci = await tx.shipmentContainerItem.findFirst({ where: { containerId: box.id, shipmentId: loaded.loadShipmentId }, select: { id: true } });
          if (ci) itemMap.set(item.id, ci.id);
        }
        /* 这个新柜装进去合计超 85 方就提醒（2026-12-22 老板，core/data-sanity.ts）：新柜子装之前是 0。
           要确认没带对 sanityAck 就抛 409（外层 catch 见是业务错误原样往外扔），整个回滚、一票没装 */
        await checkContainerSanity(tx, { companyId: auth.companyId, auth, containerId: box.id, newContainer: true, ack: body.sanityAck, source: "container_preloads_confirm" });
        const customs = await carryCustomsToContainer(tx, {
          companyId: auth.companyId, preloadId: id, preloadNo: p.preloadNo, containerId: box.id,
          author: { userId: auth.userId, name: auth.name || auth.userId }, itemMap,
        });
        await tx.containerPreload.update({
          where: { id },
          data: { status: "loaded", containerId: box.id, closedAt: new Date(), closedById: auth.userId, closedByName: auth.name || auth.userId },
        });
        return { containerId: box.id, containerNo: box.containerNo, bills: items.length, partial, customs };
      }, CONFIRM_TX);
      /* 「这几票请到柜子的报关资料里核对」写对外显示的号（2026-12-30 没分柜不显示 -1 第二批）：整票装进来的子单写原单号，
         跟柜子报关资料页面上每票的标题一样。事务已经提交，在外面查；查不出来照旧写子单号。存进库的修改记录照旧是真号 */
      const resetRows = result.customs.reset.length > 0
        ? await prisma.shipment.findMany({
          where: { companyId: auth.companyId, trackingNo: { in: result.customs.reset } },
          select: { trackingNo: true, parentTrackingNo: true },
        }).catch(() => [])
        : [];
      const resetShown = await displayNosForMessage(prisma, auth.companyId, resetRows);
      const customs = { ...result.customs, reset: result.customs.reset.map((no) => displayNoOr(resetShown, no)) };
      ok(res, { message: `已确认装柜：柜号 ${result.containerNo}，装了 ${result.bills} 票`, ...result, customs });
    } catch (e) {
      if (e instanceof BusinessError) throw e;
      if (isUniqueClash(e)) {
        // 撞的是柜号才说柜号；别的唯一约束（同一毫秒撞了编号这类）说一句能照做的，不说成柜号的事
        const target = String((e as Prisma.PrismaClientKnownRequestError).meta?.target ?? "");
        throw new BusinessError(/container_no|containerNo/.test(target)
          ? `柜号 ${containerNo} 已存在（刚刚被别人建了），本次没有装柜`
          : "刚好撞上别人同时在操作，请稍后重试；本次没有装柜", 409, "VALIDATION_ERROR");
      }
      if (isDbConflict(e)) throw new BusinessError("刚好有人在改这几票货，请稍后重试；本次没有装柜", 409, "VALIDATION_ERROR");
      // 等别人的锁超时（55P03）/ 某一句 10 秒没跑完（57014）：那一句被数据库撤掉、整个事务回滚，一票没装。两种分开说（dsh 第 3 轮）
      if (isLockWaitLimit(e)) throw new BusinessError("刚好有人在改这几票货，等了太久，本次没有装柜；请过一会儿再点一次", 409, "VALIDATION_ERROR");
      if (isStatementLimit(e)) throw new BusinessError("这次有一步 10 秒内没跑完，已经全部撤回、一票没装；请稍后再试，还不行就把清单拆小一点", 409, "VALIDATION_ERROR");
      if (e instanceof Prisma.PrismaClientKnownRequestError && (e.code === "P2028" || e.code === "P2024")) {
        // 等不到连接（P2024）/ 事务开不起来（maxWait 到了）/ 预检时出的：事务根本没开始，一定什么都没装，不用回查
        if (!started || e.code === "P2024" || /Unable to start a transaction/i.test(e.message)) {
          throw new BusinessError("系统正忙，没开始装；请过一会儿再点一次确认装柜", 409, "VALIDATION_ERROR");
        }
        /* 事务时限到了（P2028）。Prisma 5.22 把提交也算在时限里：提交那一下赶上时限也报 P2028，库里可能已经装好了
           （同 orders/product-images.ts 的结论）。等半秒（提交可能还在路上）再回查，回查本身最多等 2 秒，按真实结果说话；
           还看到「预装中」也不下死结论（提交可能还没落盘，dsh 第 4 轮），请员工刷新看状态 */
        await new Promise((r) => setTimeout(r, 500));
        const now = await Promise.race([
          prisma.containerPreload.findFirst({
            where: { id, companyId: auth.companyId }, select: { status: true, containerId: true, container: { select: { containerNo: true } } },
          }),
          new Promise<null>((r) => setTimeout(() => r(null), 2_000)),
        ]).catch(() => null);
        if (!now) throw new BusinessError("回话超时，不确定装没装：请刷新页面看这张清单的状态再决定", 409, "VALIDATION_ERROR");
        if (now.status === "loaded") {
          throw new BusinessError(`其实已经装好了（柜号 ${now.container?.containerNo ?? "（柜子已删）"}），只是回话慢了；请刷新页面看结果，别再点`, 409, "VALIDATION_ERROR");
        }
        if (now.status === "cancelled") throw new BusinessError("这张清单已经被取消了，没有装柜；请刷新页面", 409, "VALIDATION_ERROR");
        throw new BusinessError("这张清单票太多，35 秒内没装完，按说已经全部撤回、一票没装；请先刷新页面看清单状态：还是「预装中」就是没装，可以移出一部分放到另一张清单、分两次确认；变成「已装柜」就是装好了", 409, "VALIDATION_ERROR");
      }
      throw e;
    }
  });
}
