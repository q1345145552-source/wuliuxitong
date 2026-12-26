import { customerTimeline } from "../shipments/customer-timeline";
/* ==========================================================================
   代理工作台接口 /agent/*（2026-09-16，B3）
   --------------------------------------------------------------------------
   需求：docs/交接文档-附件-代理账号确认单/final.md 第 3 节（不进 git）；做法见同目录「做法-技术设计.md」第 6 节。

   铁规矩（改这个文件前逐条看）：
   1. 每个接口第一句 requireAgent；数据一律按「这个代理名下的客户」查（users.agent_id = 代理、role=client、同公司）。
      服务端统一闸（server.ts）已经保证 agent 令牌只能碰 /agent/* 和 /auth/*，这里是第二道。
   2. 查不到统一回 404「…不存在」—— 不许区分「没有这个东西」和「不是你名下的」。
   3. 给代理的每个字段**逐个列出来**，不许 `...row`（CLAUDE.md #31）。
   4. 一律不给：柜号（containerNo / batchNo，3.11 暂缓）、员工名 / 操作人（3.5）、
      内部备注（运单 remark、client_notes、整柜询价备注，3.9）、整柜已用方数、别的客户（3.3）、
      谁改的价（updatedBy / updatedByRole）、谁点的「已返」（paidBy）。
   5. 代理只读（3.1）。唯一的写：POST /agent/clients/price 给名下客户填长期价（4.3 / 4.7）。
   6. 名下客户列表为空时直接回空，**绝不**把空数组塞进 `in: []` 以外的写法（CLAUDE.md #27）。
   ========================================================================== */

import { customsClearedAtOf, familyContainers } from "../containers/track-containers";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { EXCLUDE_FCL_ORDER } from "../core/fcl-scope";
import type { HttpRequest, MinimalHttpApp } from "../../server";
import { fail, ok } from "../core/http-utils";
import { requireAgent, type AgentAuth } from "../core/agent-scope";
import { maskFreeTextForClient, maskLabeledContainerNo, sanitizeRemarkForClient } from "../core/client-privacy";
import { companyContainerNosForMasking } from "../core/container-nos";
import { BusinessError } from "../core/business-error";
import { CONSOLIDATION_CURRENCY } from "../wallet/consolidation-balance";
import { LONG_TERM_PRICE_OFF_MESSAGE, LONG_TERM_PRICE_WRITE_ENABLED, setAgentClientWhrPrice } from "../whr-consolidation/long-term-price";
import { buildFeeBreakdown, deriveLatestStatus } from "../whr-consolidation/utils";
import { loadOrderTotalMetrics } from "../shipments/total-metrics";
import { loadPartialAhead } from "../shipments/partial-status";
import { productNamesLabel } from "../../../../../packages/shared-types/product-names";
import { classifyStatusGroup, matchesShipmentListFilter, partialAheadStatus } from "../../../../../packages/shared-types/shipment-status";
import { parseSignPhotoRef, readSignPhoto, signPhotoRefsFor } from "../admin-ops/sign-photos";
import { displayNoFrom, loadDisplayFamilies } from "../shipments/display-tracking-no";
import {
  ADDRESS_NEEDED_PLAN_STATUSES,
  UNPAID_PREALERT_STATUSES,
  iso,
  isMissingSize,
  joinDims,
  mapProofs,
  mapRebateLine,
  mapRebateStatement,
  num,
  numOrNull,
  parseDateParam,
  parsePageParam,
  remarkForAgent,
} from "./views";

/** 运单列表口径跟 /client/orders 一致（CLAUDE.md #8b 三端对齐）：只列审过的单 */
// 2026-09-28 分支审查：跟 /client/orders 一起加上 received —— 客户那边 9-27 审查修复 #4 已经加了，
// 这里漏跟，代理名下客户走预报单进来的货一确认收货，代理的运单列表和导出里就整票消失
const VISIBLE_APPROVAL_STATUSES = ["approved", "shipped", "received"];
/** 导出一次最多多少条；超过让他缩小日期范围（前端提示），不静默截断（CLAUDE.md #21） */
const EXPORT_MAX_ROWS = 5000;
/** 查不到时统一的说法：不区分「不存在」和「不是你名下的」 */
const NOT_FOUND = "不存在或不在你名下";

/**
 * 各列表一次最多给多少条（CLAUDE.md #21：列表不许静默截断）。
 * 超过上限时接口一并回「真实总数 total / 上限 limit / truncated」，页面写清「共 N 条，只显示前 M 条」。
 * ⚠️ 故意做成可改的对象，**只给测试夹具临时调小**（造「超过上限」的场景不用真造几千行）；业务代码别改它。
 */
export const AGENT_PORTAL_LIST_LIMITS = {
  /** 首页「没填尺寸」 */
  dashboardMissingSize: 2000,
  /** 首页「没付款」 */
  dashboardUnpaid: 2000,
  /** 首页「没填泰国地址」 */
  dashboardMissingAddress: 500,
  /** 仓库版集货柜列表（按柜数算，不按客户行算：一个柜不会被截成半个） */
  whrPlans: 1000,
  /** 一个柜里一个客户的预报单 */
  planDetailPrealerts: 500,
  /** 一张预报单的状态记录（取最近的） */
  planDetailStatusLogs: 50,
  /** 返现单（一月一张） */
  rebateStatements: 240,
};

export interface ListCap {
  total: number;
  limit: number;
  truncated: boolean;
}
function listCap(total: number, limit: number): ListCap {
  return { total, limit, truncated: total > limit };
}

/** 首页卡住的单：给代理的字段（逐个列，CLAUDE.md #31） */
const STUCK_PREALERT_SELECT = {
  id: true,
  trackingNo: true,
  mark: true,
  status: true,
  totalFee: true,
  signedAt: true,
  createdAt: true,
  planCustomer: { select: { clientId: true, planId: true, plan: { select: { planNo: true } } } },
} satisfies Prisma.WhrConsolidationPrealertSelect;
type StuckPrealertRow = Prisma.WhrConsolidationPrealertGetPayload<{ select: typeof STUCK_PREALERT_SELECT }>;
const STUCK_PREALERT_ORDER: Prisma.WhrConsolidationPrealertOrderByWithRelationInput[] = [{ createdAt: "asc" }, { id: "asc" }];

interface AgentClientRow {
  id: string;
  name: string;
}

/** 这个代理名下的客户（id + 名字）。条件跟 core/agent-scope.ts 的 listAgentClientIds 完全一样 */
export async function loadAgentClients(auth: AgentAuth): Promise<AgentClientRow[]> {
  if (!auth.agentId || !auth.companyId) return [];
  return prisma.user.findMany({
    where: { agentId: auth.agentId, companyId: auth.companyId, role: "client" },
    select: { id: true, name: true },
    orderBy: { id: "asc" },
  });
}

function queryText(req: HttpRequest, key: string, maxLen = 100): string | undefined {
  const raw = req.query[key];
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (!text) return undefined;
  return text.slice(0, maxLen);
}

/* ─────────────── 运单 ─────────────── */

/** 'YYYY-MM-DD' 的第二天，同样格式（按日历算，不牵扯时区） */
function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

interface ShipmentFilters {
  trackingNo?: string;
  clientId?: string;
  statusGroup?: string;
  keyword?: string;
  dateFrom?: string;
  dateTo?: string;
  /**
   * 国内仓（wh_yiwu_01 …），完全相等（2026-12-01 老板：代理运单要跟员工 / 客户运单页一样能分仓库）。
   * 按订单上的仓筛，跟客户运单页同一个字段；员工 / 超管列表用的是父运单上的仓。页面上能走到的改仓库的路
   * （客户预报、员工建单 / 批量、确认收货、编辑运单框、到货通知）都是订单和父运单一起改（线上 12-01 查过 3525 张全一致）。
   * 例外：只给超管的旧接口 /staff/orders/patch-shipment-bundle 不拦子单 id，手工拿子单 id 改仓会只改订单 + 子单（页面只传父单）。
   */
  warehouseId?: string;
}

/**
 * 按名下客户 + 筛选条件，拿到**全部**命中订单的 id（按建单时间倒序）。
 * 分组（在途 / 已到仓 …）是按运单状态实时算的，没法下推到 where，
 * 所以先只取 id + 父单状态这两样把全集筛完、数出真实 total，再按页去拉明细 ——
 * 不能「拉一页回来在前端筛」（CLAUDE.md #19，尾端派送丢过 445 张单）。
 */
export async function listScopedOrderIds(
  auth: AgentAuth,
  clientIds: string[],
  filters: ShipmentFilters,
): Promise<string[]> {
  if (clientIds.length === 0) return [];
  if (filters.clientId && !clientIds.includes(filters.clientId)) return [];
  const where: Prisma.OrderWhereInput = {
    companyId: auth.companyId,
    clientId: filters.clientId ? filters.clientId : { in: clientIds },
    ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
    approvalStatus: { in: VISIBLE_APPROVAL_STATUSES },
    /* 整柜的单不进代理端运单列表（老板 2026-09-23：不想混在一起）。
       ⚠️ 写成 AND 一条：下面 trackingNo 那行用的也是 `shipments` 键，直接加会被盖掉。
       这个函数同时喂着代理列表和代理导出，两处一起排。 */
    AND: [EXCLUDE_FCL_ORDER],
    ...(filters.trackingNo ? { shipments: { some: { trackingNo: filters.trackingNo, companyId: auth.companyId } } } : {}),
    ...(filters.keyword
      ? {
          OR: [
            { itemName: { contains: filters.keyword } },
            { domesticTrackingNo: { contains: filters.keyword } },
            { products: { some: { OR: [{ itemName: { contains: filters.keyword } }, { domesticTrackingNo: { contains: filters.keyword } }] } } },
            { shipments: { some: { parentTrackingNo: null, currentStatus: "pendingInbound", domesticTrackingNo: { contains: filters.keyword } } } },
          ],
        }
      : {}),
    ...(filters.dateFrom || filters.dateTo
      ? {
          // 跟管理端「导出 Excel」同一个口径：按到仓日期 shipDate（'YYYY-MM-DD…' 字符串）比
          shipDate: {
            ...(filters.dateFrom ? { gte: filters.dateFrom } : {}),
            // shipDate 有的只存日期、有的带时间：用「小于第二天」而不是「小于等于当天」，当天带时间的也算进去
            ...(filters.dateTo ? { lt: nextDay(filters.dateTo) } : {}),
          },
        }
      : {}),
  };
  const rows = await prisma.order.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      shipments: {
        // 父单优先，跟 /client/orders 一样
        orderBy: [{ parentTrackingNo: { sort: "asc", nulls: "first" } }, { updatedAt: "desc" }],
        take: 1,
        select: { currentStatus: true },
      },
    },
  });
  const group = filters.statusGroup;
  return rows
    .filter((o) => {
      if (!group || group === "all") return true;
      const status = o.shipments[0]?.currentStatus;
      if (group === "attention") return matchesShipmentListFilter(status, "attention");
      return classifyStatusGroup(status) === group;
    })
    .map((o) => o.id);
}

/** 按 id 拉订单明细，逐字段给代理。顺序跟 orderIds 一致 */
export async function loadShipmentRows(auth: AgentAuth, orderIds: string[], clientNames: Map<string, string>) {
  if (orderIds.length === 0) return [];
  const orders = await prisma.order.findMany({
    where: { id: { in: orderIds }, companyId: auth.companyId, clientId: { in: [...clientNames.keys()] } },
    select: {
      id: true,
      clientId: true,
      orderNo: true,
      approvalStatus: true,
      itemName: true,
      productQuantity: true,
      packageCount: true,
      packageUnit: true,
      weightKg: true,
      volumeM3: true,
      transportMode: true,
      domesticTrackingNo: true,
      cargoType: true,
      shipDate: true,
      // 国内仓（2026-12-01 代理分仓库）：列表「仓库」一列、导出「所属仓库」
      warehouseId: true,
      receiverNameTh: true,
      receiverPhoneTh: true,
      receiverAddressTh: true,
      createdAt: true,
      updatedAt: true,
      // ⚠️ 不选 batchNo（柜号）、receivableAmountCny（湘泰给普通运单的加收，不在 3.2 能看的清单里）
      products: {
        orderBy: { sortOrder: "asc" },
        select: {
          itemName: true,
          packageCount: true,
          productQuantity: true,
          lengthCm: true,
          widthCm: true,
          heightCm: true,
          weightKg: true,
          cargoType: true,
          domesticTrackingNo: true,
          sortOrder: true,
        },
      },
      shipments: {
        orderBy: [{ parentTrackingNo: { sort: "asc", nulls: "first" } }, { updatedAt: "desc" }],
        take: 1,
        // ⚠️ 不选 remark（员工写的运单备注是内部的）、batchNo / containerNo（柜号）
        select: { id: true, trackingNo: true, currentStatus: true, updatedAt: true, transportMode: true, domesticTrackingNo: true },
      },
    },
  });
  /* 子单进度不一样时补一句「（部分已放行）」（2026-09-29 实跑发现代理列表漏了：客户 / 员工 / 超管列表和代理自己的
     轨迹弹窗都有，只有代理列表没有）。算法跟 /client/orders 同一个函数、同一个写法。 */
  const partialAhead = await loadPartialAhead(
    auth.companyId,
    orders
      .map((o) => ({ ship: o.shipments[0], transportMode: o.transportMode }))
      .filter((row): row is { ship: NonNullable<typeof row.ship>; transportMode: string } =>
        !!row.ship && !!row.ship.trackingNo && !!row.ship.currentStatus)
      .map((row) => ({
        trackingNo: row.ship.trackingNo,
        currentStatus: row.ship.currentStatus as string,
        packageCount: null,
        transportMode: row.ship.transportMode ?? row.transportMode,
      })),
  );
  const metrics = await loadOrderTotalMetrics(
    auth.companyId,
    orders.map((o) => ({ orderId: o.id, orderVolumeM3: o.volumeM3, orderWeightKg: o.weightKg })),
  );
  const byId = new Map(orders.map((o) => [o.id, o]));
  return orderIds
    .map((id) => byId.get(id))
    .filter((o): o is (typeof orders)[number] => Boolean(o))
    .map((o) => {
      const ship = o.shipments[0];
      const m = metrics.get(o.id);
      return {
        id: o.id,
        clientId: o.clientId,
        clientName: clientNames.get(o.clientId) ?? "",
        orderNo: o.orderNo,
        approvalStatus: o.approvalStatus,
        shipmentId: ship?.id ?? null,
        trackingNo: ship?.trackingNo ?? null,
        currentStatus: ship?.currentStatus ?? null,
        partialAhead: ship?.trackingNo ? partialAhead.get(ship.trackingNo) : undefined,
        statusGroup: classifyStatusGroup(ship?.currentStatus),
        itemName: o.itemName,
        productNames: productNamesLabel(o.products, o.itemName),
        productQuantity: o.productQuantity,
        packageCount: o.packageCount,
        packageUnit: o.packageUnit,
        weightKg: numOrNull(o.weightKg),
        volumeM3: numOrNull(o.volumeM3),
        totalWeightKg: numOrNull(m?.totalWeightKg),
        totalVolumeM3: numOrNull(m?.totalVolumeM3),
        lengthCm: joinDims(o.products.map((p) => p.lengthCm)),
        widthCm: joinDims(o.products.map((p) => p.widthCm)),
        heightCm: joinDims(o.products.map((p) => p.heightCm)),
        transportMode: o.transportMode,
        domesticTrackingNo: ship?.currentStatus === "pendingInbound" ? ship.domesticTrackingNo : o.domesticTrackingNo,
        cargoType: o.cargoType,
        shipDate: o.shipDate,
        warehouseId: o.warehouseId,
        receiverNameTh: o.receiverNameTh,
        receiverPhoneTh: o.receiverPhoneTh,
        receiverAddressTh: o.receiverAddressTh,
        products: o.products.map((p) => ({
          itemName: p.itemName,
          packageCount: p.packageCount,
          productQuantity: p.productQuantity,
          lengthCm: p.lengthCm,
          widthCm: p.widthCm,
          heightCm: p.heightCm,
          weightKg: p.weightKg,
          cargoType: p.cargoType,
          domesticTrackingNo: p.domesticTrackingNo,
        })),
        createdAt: o.createdAt.toISOString(),
        updatedAt: (ship && ship.updatedAt > o.updatedAt ? ship.updatedAt : o.updatedAt).toISOString(),
      };
    });
}

export function readShipmentFilters(req: HttpRequest): ShipmentFilters | string {
  const statusGroup = queryText(req, "statusGroup", 20);
  if (statusGroup && !["all", "pending", "transit", "arrived", "delivered", "closed", "attention"].includes(statusGroup)) {
    return "状态分组不对";
  }
  const dateFrom = parseDateParam(req.query.dateFrom);
  const dateTo = parseDateParam(req.query.dateTo);
  if (dateFrom === null || dateTo === null) return "日期格式应为 YYYY-MM-DD";
  if (dateFrom && dateTo && dateFrom > dateTo) return "起始日期晚于截止日期";
  return {
    trackingNo: queryText(req, "trackingNo", 60),
    clientId: queryText(req, "clientId", 100),
    statusGroup,
    keyword: queryText(req, "keyword", 60),
    dateFrom,
    dateTo,
    /* 仓库只做完全相等、不校验：认不出的值等于查不到（跟员工 / 客户运单页一样），不报错。
       ⚠️ 财务对接（finance-link/routes.ts 运单列表）也调这个函数，但它只挑四个筛选往下传，不会带上仓库 ——
       财务那边自己的「仓」是海外仓编号，跟这里的国内仓不是一回事，别让它传进来。 */
    warehouseId: queryText(req, "warehouseId", 40),
  };
}

/* ─────────────── 注册 ─────────────── */

export function registerAgentPortalRoutes(app: MinimalHttpApp): void {
  /* ===== 我的价格 / 品牌（3.4）。B4 的品牌钩子读这里的 name / logoUrl ===== */
  app.get("/agent/me", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const agent = await prisma.agent.findFirst({
      where: { id: auth.agentId, companyId: auth.companyId },
      select: {
        name: true,
        logoPath: true,
        slug: true,
        customDomain: true,
        priceNormal: true,
        priceInspection: true,
        priceSensitive: true,
        priceSpecial: true,
      },
    });
    if (!agent) {
      fail(res, 404, "NOT_FOUND", `代理${NOT_FOUND}`);
      return;
    }
    ok(res, {
      name: agent.name,
      logoUrl: agent.logoPath ?? null,
      slug: agent.slug ?? null,
      customDomain: agent.customDomain ?? null,
      prices: { normal: num(agent.priceNormal), inspection: num(agent.priceInspection), sensitive: num(agent.priceSensitive), special: num(agent.priceSpecial) },
    });
  });

  /* ===== 首页：卡住的单（3.10） ===== */
  app.get("/agent/dashboard", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const clients = await loadAgentClients(auth);
    const clientNames = new Map(clients.map((c) => [c.id, c.name]));
    const clientIds = clients.map((c) => c.id);
    const L = AGENT_PORTAL_LIST_LIMITS;
    if (clientIds.length === 0) {
      ok(res, {
        clientCount: 0,
        missingSize: [],
        missingAddress: [],
        unpaid: [],
        caps: {
          missingSize: listCap(0, L.dashboardMissingSize),
          missingAddress: listCap(0, L.dashboardMissingAddress),
          unpaid: listCap(0, L.dashboardUnpaid),
        },
      });
      return;
    }
    const scopedPlanCustomer = { companyId: auth.companyId, clientId: { in: clientIds } };

    /**
     * 没填尺寸：要看货品行（isMissingSize），没法整条下推到 where。
     * 先只拿 id + 长宽高把**全部**待签收单筛完、数出真实条数，再按上限拉明细 ——
     * 原来是「最早 2000 张待签收 + 待付款混在一起」再在内存里筛，超过就静默少了（CLAUDE.md #19 / #21）。
     */
    const pendingRows = await prisma.whrConsolidationPrealert.findMany({
      where: { companyId: auth.companyId, status: "pending", planCustomer: scopedPlanCustomer },
      orderBy: STUCK_PREALERT_ORDER,
      select: { id: true, status: true, items: { select: { lengthCm: true, widthCm: true, heightCm: true, volumeM3: true } } },
    });
    const missingSizeIds = pendingRows.filter((p) => isMissingSize(p.status, p.items)).map((p) => p.id);
    const shownMissingSizeIds = missingSizeIds.slice(0, L.dashboardMissingSize);
    const missingSizeRows = shownMissingSizeIds.length === 0
      ? []
      : await prisma.whrConsolidationPrealert.findMany({
          // 名下条件再带一遍（CLAUDE.md #27：每一次查询各自带过滤，不指望上一句查过）
          where: { id: { in: shownMissingSizeIds }, companyId: auth.companyId, status: "pending", planCustomer: scopedPlanCustomer },
          orderBy: STUCK_PREALERT_ORDER,
          select: STUCK_PREALERT_SELECT,
        });

    // 没付款：条件全在 where 里，直接数 + 按上限拉
    const unpaidWhere: Prisma.WhrConsolidationPrealertWhereInput = {
      companyId: auth.companyId,
      status: { in: [...UNPAID_PREALERT_STATUSES] },
      planCustomer: scopedPlanCustomer,
    };
    const unpaidTotal = await prisma.whrConsolidationPrealert.count({ where: unpaidWhere });
    const unpaidRows = await prisma.whrConsolidationPrealert.findMany({
      where: unpaidWhere,
      orderBy: STUCK_PREALERT_ORDER,
      take: L.dashboardUnpaid,
      select: STUCK_PREALERT_SELECT,
    });

    const mapPrealert = (p: StuckPrealertRow) => ({
      prealertId: p.id,
      trackingNo: p.trackingNo,
      mark: p.mark,
      status: p.status,
      clientId: p.planCustomer.clientId,
      clientName: clientNames.get(p.planCustomer.clientId) ?? "",
      planId: p.planCustomer.planId,
      planNo: p.planCustomer.plan.planNo,
      totalFee: numOrNull(p.totalFee),
      signedAt: iso(p.signedAt),
      createdAt: p.createdAt.toISOString(),
    });

    const noAddressWhere: Prisma.WhrConsolidationPlanCustomerWhereInput = {
      companyId: auth.companyId,
      clientId: { in: clientIds },
      OR: [{ deliveryAddress: null }, { deliveryAddress: "" }],
      plan: { status: { in: [...ADDRESS_NEEDED_PLAN_STATUSES] } },
      prealerts: { some: { status: { not: "cancelled" } } },
    };
    const noAddressTotal = await prisma.whrConsolidationPlanCustomer.count({ where: noAddressWhere });
    const noAddressRows = await prisma.whrConsolidationPlanCustomer.findMany({
      where: noAddressWhere,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: L.dashboardMissingAddress,
      select: {
        clientId: true,
        planId: true,
        plan: { select: { planNo: true, status: true } },
        prealerts: { where: { status: { not: "cancelled" } }, select: { id: true } },
      },
    });

    ok(res, {
      clientCount: clientIds.length,
      missingSize: missingSizeRows.map(mapPrealert),
      missingAddress: noAddressRows
        .map((r) => ({
          clientId: r.clientId,
          clientName: clientNames.get(r.clientId) ?? "",
          planId: r.planId,
          planNo: r.plan.planNo,
          planStatus: r.plan.status,
          prealertCount: r.prealerts.length,
        })),
      unpaid: unpaidRows.map(mapPrealert),
      // 每一类的真实条数和上限：超过上限页面写「共 N 条，只显示最早的 M 条」（CLAUDE.md #21）
      caps: {
        missingSize: listCap(missingSizeIds.length, L.dashboardMissingSize),
        missingAddress: listCap(noAddressTotal, L.dashboardMissingAddress),
        unpaid: listCap(unpaidTotal, L.dashboardUnpaid),
      },
    });
  });

  /* ===== 运单列表（3.2） ===== */
  app.get("/agent/shipments", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const page = parsePageParam(req.query.page, 1);
    if (page === null) { fail(res, 400, "BAD_REQUEST", "页码不合法"); return; }
    const pageSizeRaw = parsePageParam(req.query.pageSize, 50);
    if (pageSizeRaw === null) { fail(res, 400, "BAD_REQUEST", "每页条数不合法"); return; }
    const pageSize = Math.min(pageSizeRaw, 200);
    const filters = readShipmentFilters(req);
    if (typeof filters === "string") { fail(res, 400, "BAD_REQUEST", filters); return; }

    const clients = await loadAgentClients(auth);
    const clientNames = new Map(clients.map((c) => [c.id, c.name]));
    const allIds = await listScopedOrderIds(auth, clients.map((c) => c.id), filters);
    const pageIds = allIds.slice((page - 1) * pageSize, page * pageSize);
    const items = await loadShipmentRows(auth, pageIds, clientNames);
    ok(res, {
      items,
      page,
      pageSize,
      total: allIds.length,
      // 下拉筛选用：名下客户（唛头 + 名字）
      clients: clients.map((c) => ({ clientId: c.id, name: c.name })),
      /* 这次按哪个仓筛的（没筛 = null，2026-12-01 审查）：页面选了仓、回包却没有这个字段 = 后台还是老版本（上线出问题退回旧版时），
         老后台不认仓库、给的是全部仓的单 —— 页面据此不显示、叫刷新，不把全部仓的单当成那个仓的给人看 */
      appliedWarehouseId: filters.warehouseId ?? null,
    });
  });

  /* ===== 导出 Excel 的数据（3.8）：跟列表同一套名下范围 ===== */
  app.get("/agent/shipments/export-data", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const filters = readShipmentFilters(req);
    if (typeof filters === "string") { fail(res, 400, "BAD_REQUEST", filters); return; }
    // 勾选导出：前端传勾中的订单 id（逗号分隔）；不在名下的 id 直接丢掉（等同查不到）
    const idsRaw = typeof req.query.orderIds === "string" ? req.query.orderIds : "";
    const pickedIds = idsRaw ? [...new Set(idsRaw.split(",").map((s) => s.trim()).filter(Boolean))] : null;
    if (pickedIds && pickedIds.length > EXPORT_MAX_ROWS) {
      fail(res, 400, "BAD_REQUEST", `一次最多导出 ${EXPORT_MAX_ROWS} 条`);
      return;
    }

    const clients = await loadAgentClients(auth);
    const clientNames = new Map(clients.map((c) => [c.id, c.name]));
    let ids = await listScopedOrderIds(auth, clients.map((c) => c.id), filters);
    if (pickedIds) {
      const picked = new Set(pickedIds);
      ids = ids.filter((id) => picked.has(id));
    }
    if (ids.length > EXPORT_MAX_ROWS) {
      fail(res, 400, "BAD_REQUEST", `符合条件的运单有 ${ids.length} 条，一次最多导出 ${EXPORT_MAX_ROWS} 条，请缩小日期范围`);
      return;
    }
    const items: Awaited<ReturnType<typeof loadShipmentRows>> = [];
    // 分批拉，避免 in 列表太长
    for (let i = 0; i < ids.length; i += 500) {
      items.push(...(await loadShipmentRows(auth, ids.slice(i, i + 500), clientNames)));
    }
    // appliedWarehouseId 同列表：页面选了仓、回包没有它 = 老后台，不生成文件（不把全部仓的单导成「那个仓的」）
    ok(res, { items, total: items.length, appliedWarehouseId: filters.warehouseId ?? null });
  });

  /* ===== 物流轨迹（3.2 / 3.5 / 3.11）：先判归属，再给客户视角 ===== */
  app.get("/agent/shipments/track", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const shipmentId = queryText(req, "shipmentId", 100);
    const trackingNo = queryText(req, "trackingNo", 100);
    if (!shipmentId && !trackingNo) {
      fail(res, 400, "BAD_REQUEST", "shipmentId or trackingNo is required");
      return;
    }
    const clients = await loadAgentClients(auth);
    const clientIds = clients.map((c) => c.id);
    if (clientIds.length === 0) {
      fail(res, 404, "NOT_FOUND", `运单${NOT_FOUND}`);
      return;
    }

    // ⚠️ 归属条件直接写进 where：别家客户的单和不存在的单走同一条 404
    const shipment = await prisma.shipment.findFirst({
      where: {
        ...(shipmentId ? { id: shipmentId } : { trackingNo }),
        companyId: auth.companyId,
        order: { companyId: auth.companyId, clientId: { in: clientIds } },
      },
      select: {
        id: true,
        trackingNo: true,
        parentTrackingNo: true,
        currentStatus: true,
        // 「（部分已放行）」要按这票货自己的流程比快慢（海运 23 步 / 陆运 17 步）
        packageCount: true,
        transportMode: true,
        volumeM3: true,
        createdAt: true,
        updatedAt: true,
        order: {
          select: {
            orderNo: true,
            clientId: true,
            itemName: true,
            cargoType: true,
            transportMode: true,
            receiverNameTh: true,
            receiverAddressTh: true,
            packageUnit: true,
            products: { orderBy: { sortOrder: "asc" }, select: { itemName: true, packageCount: true, sortOrder: true } },
          },
        },
        // 混装柜：只取「这张运单自己」装进去的那几条，只要日期和状态，不要柜号、不要柜里别人的货
        containerItems: {
          orderBy: { createdAt: "asc" },
          select: {
            containerId: true,
            container: {
              select: {
                currentStatus: true,
                loadingDate: true,
                departureDate: true,
                ata: true,
                customsClearedAt: true,
                // 清关放行日期专门那一列没人写，读的时候从状态时间表里取（2026-10-18，track-containers.ts）；不下发
                statusDates: true,
                createdAt: true,
                // ⚠️ 只用来抹备注里的柜号（2026-09-28 审查修复 #2），绝不下发：下面 containers 逐字段映射，没有它
                containerNo: true,
              },
            },
          },
        },
        statusLogs: {
          orderBy: { changedAt: "asc" },
          // ⚠️ 不选 operatorId / operatorName / operatorRole（3.5）
          select: { fromStatus: true, toStatus: true, remark: true, nextStop: true, changedAt: true, internalCorrection: true },
        },
      },
    });
    if (!shipment || !shipment.order) {
      fail(res, 404, "NOT_FOUND", `运单${NOT_FOUND}`);
      return;
    }

    const childShipments = shipment.parentTrackingNo
      ? []
      : await prisma.shipment.findMany({
          // 子单也叠加名下客户条件（2026-09-16 第 1 轮审查后加固）：父单已经按名下查到，
          // 正常流程子单和父单同一个 orderId；万一历史脏数据里有子单挂在别家订单上，也不许带出来
          where: {
            parentTrackingNo: shipment.trackingNo,
            companyId: auth.companyId,
            order: { companyId: auth.companyId, clientId: { in: clientIds } },
          },
          orderBy: { trackingNo: "asc" },
          select: {
            // id 只用来查子单自己的派送单，不下发
            id: true,
            trackingNo: true,
            packageCount: true,
            itemName: true,
            currentStatus: true,
            statusLogs: {
              orderBy: { changedAt: "asc" },
              select: { fromStatus: true, toStatus: true, remark: true, nextStop: true, changedAt: true, internalCorrection: true },
            },
            // 同上：柜号只用来抹，不下发；日期给「装柜时间」那块（2026-10-18：现在装柜都挂在子单上，见 track-containers.ts）
            containerItems: {
              select: {
                containerId: true,
                container: {
                  select: { currentStatus: true, loadingDate: true, departureDate: true, ata: true, customsClearedAt: true, statusDates: true, createdAt: true, containerNo: true },
                },
              },
            },
          },
        });
    // 这票货（父单 + 子单）真实装过的柜号 + 本公司全部柜号，备注按号精确抹（2026-09-28 审查修复 #2；Codex 复核后扩到全公司）
    // 代理名下客户自己的运单号不抹（有 24 个柜号就是运单号），别家客户的照抹；这票货装过的柜号也走同一道过滤
    const familyContainerNos = await companyContainerNosForMasking(auth.companyId, clientIds, [
      ...shipment.containerItems.map((it) => it.container.containerNo),
      ...childShipments.flatMap((cs) => cs.containerItems.map((it) => it.container.containerNo)),
    ]);

    // 派送单一车拉多家的货：只取这张运单自己那一行，派送单号（能串到别人）不给
    // 签收图多张（2026-12-24）起图不塞进轨迹返回，只给编号 signPhotos，图走 /agent/shipments/sign-photo 单张取（跟客户那边一样）
    const LASTMILE_SELECT = { id: true, carrierName: true, driverName: true, licensePlate: true, phoneNumber: true, status: true } as const;
    const lastmile = await prisma.adminLastmileOrder.findFirst({
      where: { shipmentId: shipment.id, companyId: auth.companyId },
      orderBy: { updatedAt: "desc" },
      select: LASTMILE_SELECT,
    });
    /* 子单各自的派送单（2026-09-28 Codex 复核第 10 条）：派送是按子单开的，客户那边上午已经补上，
       代理这边漏了 —— 代理点父单轨迹、切到子单页签，司机车牌一直是空的。字段跟父单那份一样（不给派送单号）。 */
    const childLastmileRows = childShipments.length > 0
      ? await prisma.adminLastmileOrder.findMany({
          where: { shipmentId: { in: childShipments.map((cs) => cs.id) }, companyId: auth.companyId },
          orderBy: { updatedAt: "desc" },
          select: { shipmentId: true, ...LASTMILE_SELECT },
        })
      : [];
    const childLastmileByShipment = new Map<string, (typeof childLastmileRows)[number]>();
    for (const row of childLastmileRows) {
      if (!childLastmileByShipment.has(row.shipmentId)) childLastmileByShipment.set(row.shipmentId, row);
    }
    const signPhotoRefs = await signPhotoRefsFor(prisma, auth.companyId, [
      ...(lastmile ? [lastmile] : []),
      ...childLastmileByShipment.values(),
    ]);
    const formatLastmile = (lm: { id: string; carrierName: string; driverName: string | null; licensePlate: string | null; phoneNumber: string | null; status: string } | null | undefined) =>
      lm
        ? {
            carrierName: lm.carrierName,
            driverName: lm.driverName,
            licensePlate: lm.licensePlate,
            phoneNumber: lm.phoneNumber,
            signPhotos: signPhotoRefs.get(lm.id) ?? [],
            status: lm.status,
          }
        : null;

    const mapLog = (
      log: { fromStatus: string; toStatus: string; remark: string | null; nextStop: string | null; changedAt: Date },
      no: string,
    ) => ({
      trackingNo: no,
      fromStatus: log.fromStatus,
      toStatus: log.toStatus,
      remark: remarkForAgent(log.remark, familyContainerNos),
      // 「下一站」员工也是随手写的，柜号照样按号抹（2026-09-28，同 #2；口径同整柜那边）
      nextStop: sanitizeRemarkForClient(log.nextStop ?? "", true, familyContainerNos),
      changedAt: log.changedAt.toISOString(),
    });
    // 父单轨迹 = 自己 + 全部子单，按时间合并（口径同 /client/shipments/track）
    const timeline = [
      ...customerTimeline(shipment.statusLogs).map((l) => mapLog(l, shipment.trackingNo)),
      ...childShipments.flatMap((cs) => customerTimeline(cs.statusLogs).map((l) => mapLog(l, cs.trackingNo))),
    ].sort((a, b) => a.changedAt.localeCompare(b.changedAt));
    // 对外显示哪个号（2026-12-26，口径同 /client/shipments/track）：没分柜的子单显示原单号，弹窗据此合成一页
    const displayFamilies = await loadDisplayFamilies(prisma, auth.companyId, [shipment.parentTrackingNo ?? shipment.trackingNo]);

    ok(res, {
      viewerRole: "agent",
      trackingNo: shipment.trackingNo,
      displayTrackingNo: displayNoFrom(displayFamilies, shipment),
      orderNo: shipment.order.orderNo ?? null,
      clientId: shipment.order.clientId,
      itemName: shipment.order.itemName || null, // 空串当没有（F10，同 /client/shipments/track）
      products: shipment.order.products.map((p) => ({ itemName: p.itemName, packageCount: p.packageCount })),
      packageUnit: shipment.order.packageUnit ?? null, // 同 /client/shipments/track（2026-10-08）
      cargoType: shipment.order.cargoType ?? null,
      currentStatus: shipment.currentStatus,
      // 子单进度不一样时，弹窗头部也补一句「（部分已放行）」——跟三端列表同一份算法（2026-09-16）
      partialAhead: partialAheadStatus(
        shipment.currentStatus,
        childShipments.map((cs) => cs.currentStatus),
        shipment.packageCount,
        // 老数据运单自己没填运输方式时按订单的（跟列表同口径，Codex 第二批复核 P2-1）
        shipment.transportMode ?? shipment.order.transportMode,
      ) ?? undefined,
      receiverNameTh: shipment.order.receiverNameTh ?? null,
      receiverAddressTh: shipment.order.receiverAddressTh ?? null,
      totalVolumeM3: num(shipment.volumeM3),
      // 父单 + 子单装过的柜，同一个柜只算一次（2026-10-18 全系统审查 A-P2-3，跟 /client/shipments/track 同一份算法）
      containers: familyContainers(
        [...shipment.containerItems, ...childShipments.flatMap((cs) => cs.containerItems)].map((it) => ({ ...it, loadedVolumeM3: 0 })),
        (v: number) => v,
      ).map((it) => ({
        containerStatus: it.container.currentStatus,
        loadingDate: iso(it.container.loadingDate),
        departureDate: iso(it.container.departureDate),
        ata: iso(it.container.ata),
        customsClearedAt: customsClearedAtOf(it.container),
      })),
      timeline,
      children:
        childShipments.length > 0
          ? childShipments.map((cs) => ({
              trackingNo: cs.trackingNo,
              // 子单查询没带 parentTrackingNo（就是按它查出来的），这里补上
              displayTrackingNo: displayNoFrom(displayFamilies, { trackingNo: cs.trackingNo, parentTrackingNo: shipment.trackingNo }),
              batchNo: null,
              itemName: productNamesLabel(shipment.order!.products, cs.itemName) || null,
              packageCount: cs.packageCount,
              currentStatus: cs.currentStatus,
              timeline: customerTimeline(cs.statusLogs).map((l) => mapLog(l, cs.trackingNo)),
              lastmile: formatLastmile(childLastmileByShipment.get(cs.id)),
            }))
          : undefined,
      lastmile: formatLastmile(lastmile),
      createdAt: shipment.createdAt.toISOString(),
      updatedAt: shipment.updatedAt.toISOString(),
    });
  });

  /* ===== 轨迹弹窗里的签收图单张取（2026-12-24 签收图多张，规则见 admin-ops/sign-photos.ts）=====
     能看哪几票跟上面轨迹一样：名下客户的单（弹窗打开的那票 + 它的子单，子单也叠名下条件）。别家的、不存在的、作废的一律同一条 404 */
  app.get("/agent/shipments/sign-photo", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const trackingNo = queryText(req, "trackingNo", 100);
    const ref = parseSignPhotoRef(req.query.ref);
    if (!trackingNo || !ref) {
      fail(res, 400, "BAD_REQUEST", "trackingNo 和 ref 为必填");
      return;
    }
    const clientIds = (await loadAgentClients(auth)).map((c) => c.id);
    if (clientIds.length === 0) {
      fail(res, 404, "NOT_FOUND", `签收图${NOT_FOUND}`);
      return;
    }
    const own = { companyId: auth.companyId, order: { companyId: auth.companyId, clientId: { in: clientIds } } };
    const shipment = await prisma.shipment.findFirst({
      where: { trackingNo, ...own },
      select: { id: true, trackingNo: true, parentTrackingNo: true },
    });
    if (!shipment) {
      fail(res, 404, "NOT_FOUND", `签收图${NOT_FOUND}`);
      return;
    }
    const children = shipment.parentTrackingNo
      ? []
      : await prisma.shipment.findMany({ where: { parentTrackingNo: shipment.trackingNo, ...own }, select: { id: true } });
    const photo = await readSignPhoto(prisma, auth.companyId, ref, [shipment.id, ...children.map((c) => c.id)]);
    if (!photo) {
      fail(res, 404, "NOT_FOUND", `签收图${NOT_FOUND}`);
      return;
    }
    ok(res, photo);
  });

  /* ===== 仓库版集货：柜列表（3.2 / 3.3）。只列名下客户所在的柜，每个柜只带名下客户那几行 ===== */
  app.get("/agent/whr/plans", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const clients = await loadAgentClients(auth);
    const clientNames = new Map(clients.map((c) => [c.id, c.name]));
    const clientIds = clients.map((c) => c.id);
    const planLimit = AGENT_PORTAL_LIST_LIMITS.whrPlans;
    if (clientIds.length === 0) {
      ok(res, { items: [], ...listCap(0, planLimit) });
      return;
    }
    const scopeWhere: Prisma.WhrConsolidationPlanCustomerWhereInput = { companyId: auth.companyId, clientId: { in: clientIds } };
    const rowOrder: Prisma.WhrConsolidationPlanCustomerOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];
    /**
     * 先只拿 planId 数出一共几个柜、定好柜的顺序（原来按客户行 take 1000，超过就静默少柜，
     * 而且一个柜有名下好几个客户时会被截成半个）。再只拉排在前面的那些柜的明细。
     */
    const idRows = await prisma.whrConsolidationPlanCustomer.findMany({ where: scopeWhere, orderBy: rowOrder, select: { planId: true } });
    const orderedPlanIds = [...new Set(idRows.map((r) => r.planId))];
    const shownPlanIds = orderedPlanIds.slice(0, planLimit);
    const rows = shownPlanIds.length === 0 ? [] : await prisma.whrConsolidationPlanCustomer.findMany({
      where: { ...scopeWhere, planId: { in: shownPlanIds } },
      orderBy: rowOrder,
      select: {
        id: true,
        planId: true,
        clientId: true,
        unitPriceNormal: true,
        unitPriceInspection: true,
        unitPriceSensitive: true,
        unitPriceSpecial: true,
        totalVolumeM3: true,
        deliveryAddress: true,
        // ⚠️ 不选 plan.totalVolumeM3 / 已用方数（整柜用了多少会暴露别人的货量）、createdBy / creatorName（员工）
        plan: { select: { planNo: true, warehouse: true, containerType: true, destinationTh: true, status: true, createdAt: true } },
        prealerts: { select: { status: true, totalFee: true } },
      },
    });

    const plans = new Map<string, {
      planId: string;
      planNo: string;
      warehouse: string;
      containerType: string;
      destinationTh: string;
      planStatus: string;
      createdAt: string;
      customers: Array<Record<string, unknown>>;
    }>();
    for (const r of rows) {
      let plan = plans.get(r.planId);
      if (!plan) {
        plan = {
          planId: r.planId,
          planNo: r.plan.planNo,
          warehouse: r.plan.warehouse,
          containerType: r.plan.containerType,
          destinationTh: r.plan.destinationTh,
          planStatus: r.plan.status,
          createdAt: r.plan.createdAt.toISOString(),
          customers: [],
        };
        plans.set(r.planId, plan);
      }
      const active = r.prealerts.filter((p) => p.status !== "cancelled");
      plan.customers.push({
        customerId: r.id,
        clientId: r.clientId,
        clientName: clientNames.get(r.clientId) ?? "",
        unitPrices: { normal: num(r.unitPriceNormal), inspection: num(r.unitPriceInspection), sensitive: num(r.unitPriceSensitive), special: num(r.unitPriceSpecial) },
        totalVolumeM3: num(r.totalVolumeM3),
        totalFee: active.length > 0 ? Math.round(active.reduce((s, p) => s + num(p.totalFee), 0) * 100) / 100 : null,
        prealertCount: active.length,
        cancelledCount: r.prealerts.length - active.length,
        latestStatus: deriveLatestStatus(r.prealerts.map((p) => p.status)),
        deliveryAddress: r.deliveryAddress ?? null,
      });
    }
    // 顺序照第一步定好的柜顺序（两步之间柜被删了就跳过）
    const items = shownPlanIds.map((id) => plans.get(id)).filter((p): p is NonNullable<typeof p> => Boolean(p));
    ok(res, { items, ...listCap(orderedPlanIds.length, planLimit) });
  });

  /* ===== 仓库版集货：一个柜里名下客户的明细（单子、货品、状态、签收照片、地址） ===== */
  app.get("/agent/whr/plan-detail", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const planId = queryText(req, "planId", 100);
    if (!planId) {
      fail(res, 400, "BAD_REQUEST", "planId 为必填");
      return;
    }
    const clients = await loadAgentClients(auth);
    const clientNames = new Map(clients.map((c) => [c.id, c.name]));
    const clientIds = clients.map((c) => c.id);
    const L = AGENT_PORTAL_LIST_LIMITS;
    const customers = clientIds.length === 0
      ? []
      : await prisma.whrConsolidationPlanCustomer.findMany({
          // ⚠️ 名下范围写在 where 里：柜里别的客户整行根本不会被查出来（3.3）
          where: { planId, companyId: auth.companyId, clientId: { in: clientIds } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            clientId: true,
            unitPriceNormal: true,
            unitPriceInspection: true,
            unitPriceSensitive: true,
            unitPriceSpecial: true,
            totalVolumeM3: true,
            totalFee: true,
            totalPackages: true,
            deliveryAddress: true,
            plan: { select: { planNo: true, warehouse: true, containerType: true, destinationTh: true, status: true, createdAt: true } },
            // 真实单数（含已取消，跟下面列出来的口径一样），超过上限时页面写清楚
            _count: { select: { prealerts: true } },
            prealerts: {
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              take: L.planDetailPrealerts,
              select: {
                id: true,
                _count: { select: { statusLogs: true } },
                trackingNo: true,
                expressNo: true,
                mark: true,
                status: true,
                signedAt: true,
                warehouseReceiptProofs: true,
                totalFee: true,
                // 付款那一刻记下的客户价：已付款的单按它解释费用明细（Codex 审查 P2-2）。只拿客户价那几列（2026-10-11 起四列，多了特别货），代理价不在这里给
                paidPriceNormal: true,
                paidPriceInspection: true,
                paidPriceSensitive: true,
                paidPriceSpecial: true,
                paymentReviewedAt: true,
                paymentRejectReason: true,
                thailandReceiptProofs: true,
                thailandReceivedAt: true,
                cancelReason: true,
                cancelledAt: true,
                paidAgentId: true,
                rebateAmount: true,
                createdAt: true,
                // ⚠️ 不选 paymentReviewedBy（审核人）、paymentProofs（客户付款截图，里面有收款人，4.18 暂缓）
                items: {
                  orderBy: { sortOrder: "asc" },
                  select: {
                    id: true,
                    productName: true,
                    packageCount: true,
                    quantityPerBox: true,
                    totalQuantity: true,
                    lengthCm: true,
                    widthCm: true,
                    heightCm: true,
                    unitWeightKg: true,
                    totalWeightKg: true,
                    volumeM3: true,
                    material: true,
                    cargoValue: true,
                    cargoType: true,
                  },
                },
                statusLogs: {
                  orderBy: { createdAt: "desc" },
                  take: L.planDetailStatusLogs,
                  // ⚠️ 不选 operatorId / operatorName / operatorRole
                  select: { id: true, fromStatus: true, toStatus: true, remark: true, createdAt: true },
                },
              },
            },
          },
        });
    if (customers.length === 0) {
      fail(res, 404, "NOT_FOUND", `集货计划${NOT_FOUND}`);
      return;
    }
    const plan = customers[0].plan;
    /* 2026-10-14 全系统审查：取消原因 / 驳回原因是员工手写的，写了柜号原来原样给代理（客户那边 09-29 起就抹）。
       状态记录同理，原来只认固定写法和标准柜号样子，「柜号：L2608219129」这种照样露。跟客户那边同一套抹法。 */
    const maskNos = await companyContainerNosForMasking(auth.companyId, clientIds);
    const maskText = (text: string | null): string | null => (text == null || text === "" ? text : maskFreeTextForClient(text, maskNos));
    ok(res, {
      planId,
      planNo: plan.planNo,
      warehouse: plan.warehouse,
      containerType: plan.containerType,
      destinationTh: plan.destinationTh,
      planStatus: plan.status,
      createdAt: plan.createdAt.toISOString(),
      prealertLimit: L.planDetailPrealerts,
      statusLogLimit: L.planDetailStatusLogs,
      customers: customers.map((c) => {
        const prices = {
          unitPriceNormal: c.unitPriceNormal,
          unitPriceInspection: c.unitPriceInspection,
          unitPriceSensitive: c.unitPriceSensitive,
          unitPriceSpecial: c.unitPriceSpecial,
        };
        return {
          customerId: c.id,
          clientId: c.clientId,
          clientName: clientNames.get(c.clientId) ?? "",
          unitPrices: { normal: num(c.unitPriceNormal), inspection: num(c.unitPriceInspection), sensitive: num(c.unitPriceSensitive), special: num(c.unitPriceSpecial) },
          totalVolumeM3: num(c.totalVolumeM3),
          totalFee: numOrNull(c.totalFee),
          totalPackages: c.totalPackages,
          deliveryAddress: c.deliveryAddress ?? null,
          prealertTotal: c._count.prealerts,
          prealertsTruncated: c._count.prealerts > L.planDetailPrealerts,
          prealerts: c.prealerts.map((pa) => {
            /**
             * 已付款的单按付款那一刻记下的客户价解释（4.14，2026-09-15 Codex 审查 P2-2）：付款后长期价改过的话，
             * 柜里这一行的单价已经是新价，拿它解释旧金额就成了「1.5 方 × 800 = 1200」，加起来跟总额对不上。
             * 没有快照（没付款，或者上线前付的老单）才用柜里现在的单价；matchesStored 把对不上的标出来给页面提示。
             */
            /* 特别货那一列 2026-10-11 才有：之前付的单没有这格快照，但那时还没有特别货，这一格用不上 ——
               所以只看老三格判断有没有快照，特别货缺了就拿柜里现在的价顶上（明细只列有方数的货型）。 */
            const paidPrices =
              pa.paidPriceNormal != null && pa.paidPriceInspection != null && pa.paidPriceSensitive != null
                ? {
                    unitPriceNormal: pa.paidPriceNormal,
                    unitPriceInspection: pa.paidPriceInspection,
                    unitPriceSensitive: pa.paidPriceSensitive,
                    unitPriceSpecial: pa.paidPriceSpecial ?? c.unitPriceSpecial,
                  }
                : null;
            const bd = buildFeeBreakdown(pa.items, paidPrices ?? prices, pa.totalFee);
            return {
              id: pa.id,
              trackingNo: pa.trackingNo,
              expressNo: pa.expressNo,
              mark: pa.mark,
              status: pa.status,
              signedAt: iso(pa.signedAt),
              warehouseReceiptProofs: mapProofs(pa.warehouseReceiptProofs),
              totalFee: numOrNull(pa.totalFee),
              feeBreakdown: { rows: bd.rows, totalVolumeM3: bd.totalVolumeM3, matchesStored: bd.matchesStored },
              paidAt: iso(pa.paymentReviewedAt),
              paymentRejectReason: maskText(pa.paymentRejectReason),
              thailandReceiptProofs: mapProofs(pa.thailandReceiptProofs),
              thailandReceivedAt: iso(pa.thailandReceivedAt),
              cancelReason: maskText(pa.cancelReason),
              cancelledAt: iso(pa.cancelledAt),
              // 这一单他赚多少（3.4）：付款那一刻冻结的；没付款 / 不是记在他名下的给 null
              rebateAmount: pa.paidAgentId === auth.agentId ? numOrNull(pa.rebateAmount) : null,
              createdAt: pa.createdAt.toISOString(),
              items: pa.items.map((it) => ({
                id: it.id,
                productName: it.productName,
                packageCount: it.packageCount,
                quantityPerBox: it.quantityPerBox,
                totalQuantity: it.totalQuantity,
                lengthCm: numOrNull(it.lengthCm),
                widthCm: numOrNull(it.widthCm),
                heightCm: numOrNull(it.heightCm),
                unitWeightKg: numOrNull(it.unitWeightKg),
                totalWeightKg: numOrNull(it.totalWeightKg),
                volumeM3: numOrNull(it.volumeM3),
                material: it.material,
                cargoValue: it.cargoValue,
                cargoType: it.cargoType,
              })),
              statusLogTotal: pa._count.statusLogs,
              statusLogsTruncated: pa._count.statusLogs > L.planDetailStatusLogs,
              statusLogs: pa.statusLogs.map((sl) => ({
                id: sl.id,
                fromStatus: sl.fromStatus,
                toStatus: sl.toStatus,
                remark: remarkForAgent(maskLabeledContainerNo(sl.remark ?? ""), maskNos),
                createdAt: sl.createdAt.toISOString(),
              })),
            };
          }),
        };
      }),
    });
  });

  /* ===== 客户和价格（4.3 / 4.7） ===== */
  app.get("/agent/clients", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const agent = await prisma.agent.findFirst({
      where: { id: auth.agentId, companyId: auth.companyId },
      select: { priceNormal: true, priceInspection: true, priceSensitive: true, priceSpecial: true },
    });
    if (!agent) {
      fail(res, 404, "NOT_FOUND", `代理${NOT_FOUND}`);
      return;
    }
    const rows = await prisma.user.findMany({
      where: { agentId: auth.agentId, companyId: auth.companyId, role: "client" },
      orderBy: { id: "asc" },
      select: {
        id: true,
        name: true,
        phone: true,
        status: true,
        createdAt: true,
        // ⚠️ 不选 updatedBy / updatedByRole（谁改的价只给超管看）
        whrPrice: { select: { priceNormal: true, priceInspection: true, priceSensitive: true, priceSpecial: true, updatedAt: true } },
      },
    });
    ok(res, {
      agentPrices: { normal: num(agent.priceNormal), inspection: num(agent.priceInspection), sensitive: num(agent.priceSensitive), special: num(agent.priceSpecial) },
      items: rows.map((u) => ({
        clientId: u.id,
        name: u.name,
        phone: u.phone,
        status: u.status,
        createdAt: u.createdAt.toISOString(),
        price: u.whrPrice
          ? {
              normal: num(u.whrPrice.priceNormal),
              inspection: num(u.whrPrice.priceInspection),
              sensitive: num(u.whrPrice.priceSensitive),
              special: num(u.whrPrice.priceSpecial),
              updatedAt: u.whrPrice.updatedAt.toISOString(),
            }
          : null,
      })),
    });
  });

  app.post("/agent/clients/price", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    // 长期价功能暂时关闭（2026-09-18 老板拍板，代码保留）：不拦的话代理一打这个接口，
    // 他名下客户在跑的柜里当场填的价会被一次覆盖掉
    if (!LONG_TERM_PRICE_WRITE_ENABLED) return fail(res, 400, "BAD_REQUEST", LONG_TERM_PRICE_OFF_MESSAGE);
    const body = (req.body ?? {}) as { clientId?: unknown; prices?: Partial<Record<"normal" | "inspection" | "sensitive" | "special", unknown>> };
    const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
    if (!clientId || clientId.length > 100) {
      fail(res, 400, "BAD_REQUEST", "请选择客户");
      return;
    }
    /**
     * 剩下的（客户价锁 → 锁里判归属 → 改价重算）在 long-term-price.ts 的 setAgentClientWhrPrice 里，
     * 这样功能关着的时候测试还能绕开开关直接测那道归属闸（复核 2026-09-18 第 6 条）。
     */
    const result = await setAgentClientWhrPrice({
      companyId: auth.companyId,
      agentId: auth.agentId,
      clientId,
      prices: body.prices!,
      actor: { userId: auth.userId, role: auth.role },
      notFoundMessage: `客户${NOT_FOUND}`,
    });
    // 价格和时间都用锁里那一次写入的结果（result），不在事务外补读 —— 不然可能拼出「我的三档 + 别人刚改的特别货 / 别人的时间」
    //（2026-10-11 dsh 第 2 轮、Codex 第 3 轮）
    ok(res, {
      clientId,
      price: { ...result.prices, updatedAt: result.updatedAt ? result.updatedAt.toISOString() : null },
      updatedPlanRows: result.updatedPlanRows,
    });
  });

  /* ===== 集货余额和充值记录（3.7，只读，没有审核） ===== */
  app.get("/agent/wallet", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const page = parsePageParam(req.query.page, 1);
    if (page === null) { fail(res, 400, "BAD_REQUEST", "页码不合法"); return; }
    const pageSizeRaw = parsePageParam(req.query.pageSize, 50);
    if (pageSizeRaw === null) { fail(res, 400, "BAD_REQUEST", "每页条数不合法"); return; }
    const pageSize = Math.min(pageSizeRaw, 200);
    const filterClientId = queryText(req, "clientId", 100);

    const clients = await loadAgentClients(auth);
    const clientNames = new Map(clients.map((c) => [c.id, c.name]));
    const clientIds = clients.map((c) => c.id);
    if (clientIds.length === 0 || (filterClientId && !clientIds.includes(filterClientId))) {
      ok(res, { balances: clients.map((c) => ({ clientId: c.id, clientName: c.name, balance: 0, updatedAt: null })), recharges: { items: [], page, pageSize, total: 0 } });
      return;
    }

    const accounts = await prisma.clientWalletAccount.findMany({
      where: { companyId: auth.companyId, clientId: { in: clientIds }, currency: CONSOLIDATION_CURRENCY },
      select: { clientId: true, balance: true, updatedAt: true },
    });
    const accountByClient = new Map(accounts.map((a) => [a.clientId, a]));

    const rechargeWhere: Prisma.WalletRechargeWhereInput = {
      companyId: auth.companyId,
      clientId: filterClientId ? filterClientId : { in: clientIds },
    };
    const [total, recharges] = await Promise.all([
      prisma.walletRecharge.count({ where: rechargeWhere }),
      prisma.walletRecharge.findMany({
        where: rechargeWhere,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        // ⚠️ 不选 proofImage（付款截图里有收款账户，4.18 暂缓）、reviewedBy（审核人）、
        //    reviewRemark（管理员审核时写的，属于湘泰内部备注，3.9）
        select: { id: true, clientId: true, amount: true, currency: true, paymentMethod: true, status: true, createdAt: true, updatedAt: true },
      }),
    ]);

    ok(res, {
      balances: clients.map((c) => {
        const a = accountByClient.get(c.id);
        return { clientId: c.id, clientName: c.name, balance: a ? num(a.balance) : 0, updatedAt: iso(a?.updatedAt) };
      }),
      recharges: {
        items: recharges.map((r) => ({
          id: r.id,
          clientId: r.clientId,
          clientName: clientNames.get(r.clientId) ?? "",
          amount: num(r.amount),
          currency: r.currency,
          paymentMethod: r.paymentMethod,
          status: r.status,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        })),
        page,
        pageSize,
        total,
      },
    });
  });

  /* ===== 返现单（3.4 / 4.12 / 4.20）。表由 B2 的定时任务生成，这里只读 ===== */
  app.get("/agent/rebates", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const where = { agentId: auth.agentId, companyId: auth.companyId };
    const limit = AGENT_PORTAL_LIST_LIMITS.rebateStatements;
    const total = await prisma.agentRebateStatement.count({ where });
    const rows = await prisma.agentRebateStatement.findMany({
      where,
      orderBy: [{ month: "desc" }, { id: "desc" }],
      take: limit,
      select: { id: true, month: true, lineCount: true, totalVolumeM3: true, totalRebate: true, status: true, generatedAt: true, paidAt: true },
    });
    ok(res, { items: rows.map(mapRebateStatement), ...listCap(total, limit) });
  });

  app.get("/agent/rebates/detail", async (req, res) => {
    const auth = requireAgent(req, res);
    if (!auth) return;
    const statementId = queryText(req, "statementId", 100);
    if (!statementId) {
      fail(res, 400, "BAD_REQUEST", "statementId 为必填");
      return;
    }
    const statement = await prisma.agentRebateStatement.findFirst({
      where: { id: statementId, agentId: auth.agentId, companyId: auth.companyId },
      select: { id: true, month: true, lineCount: true, totalVolumeM3: true, totalRebate: true, status: true, generatedAt: true, paidAt: true },
    });
    if (!statement) {
      fail(res, 404, "NOT_FOUND", `返现单${NOT_FOUND}`);
      return;
    }
    const lines = await prisma.agentRebateLine.findMany({
      where: { statementId: statement.id, companyId: auth.companyId },
      orderBy: [{ thailandReceivedAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        trackingNo: true,
        planNo: true,
        clientId: true,
        mark: true,
        productNames: true,
        volumeNormalM3: true,
        volumeInspectionM3: true,
        volumeSensitiveM3: true,
        volumeSpecialM3: true,
        clientPriceNormal: true,
        clientPriceInspection: true,
        clientPriceSensitive: true,
        clientPriceSpecial: true,
        agentPriceNormal: true,
        agentPriceInspection: true,
        agentPriceSensitive: true,
        agentPriceSpecial: true,
        rebateAmount: true,
        prealertCreatedAt: true,
        signedAt: true,
        paidAt: true,
        loadedAt: true,
        shippedAt: true,
        thailandReceivedAt: true,
      },
    });
    ok(res, { statement: mapRebateStatement(statement), lines: lines.map(mapRebateLine) });
  });
}

