import { archivedCorrection, customerTimeline, type CustomerEvent } from "../shipments/customer-timeline";
import { assertCargoMode, loadCargoModes, recordContainerMode } from "./loading-mode";
import { requiresLoadingCheck } from "../../../../../packages/shared-types/loading-mode";
import { partialAheadStatus } from "../../../../../packages/shared-types/shipment-status";
import { customsClearedAtOf, familyContainers } from "./track-containers";
import { deleteBlockedReasonOf, isCurrentStatusLog, isManagedLastmileLog } from "../shipments/managed-lastmile-log";
import { findDeletedLogAudits } from "../shipments/deleted-log-audits";
import { STATUS_FLOW as SHIP_FLOW, STATUS_FLOW_LAND as SHIP_FLOW_LAND } from "../shipments/status-flow";
import { DEFAULT_STATUS_LABELS } from "../ai/ai-config-store";
// 任务 #10: Container & 拆柜 API（2026-05-20）
// 实现湘泰物流 P0 阶段最核心的"出柜追踪"业务能力
//
// 数据模型：
//   Container（柜子）─┬─< ShipmentContainerItem（拆柜关系）>─┬─ Shipment（运单）
//                    │   loadedVolumeM3 + loadedPieceCount  │
// 一票货可拆到多个柜子（N:N）；柜子的状态自成一套状态机
//
// 柜子状态：LOADING → SEALED → DELAY_DEPARTED → IN_TRANSIT → DELAY_IN_TRANSIT
//           → ARRIVED → CUSTOMS → DELIVERING → SIGNED
//   两个「延迟」是可跳过的中间态：正常走就是 SEALED → IN_TRANSIT → ARRIVED

import { isCorrection, unloadAllItemsOfContainer } from "../shipments/unload-item";
import { lockAndSyncParents, lockShipmentsChildrenFirst, ShipmentsNotFoundError } from "../shipments/lock-shipments";
import { Prisma, type StatusLog } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { FCL_BLOCKED_MESSAGE } from "../core/fcl-scope";
import { syncParentStatusFromChildren } from "../shipments/parent-status";
import type { MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import { sanitizeRemarkForClient } from "../core/client-privacy";
import { companyContainerNosForMasking } from "../core/container-nos";
import { hideOperatorIdentity, operatorNameForDisplay } from "../core/operator-visibility";
import { productNamesLabel } from "../../../../../packages/shared-types/product-names";
import { logger } from "../core/logger";
import { canTransitLoose } from "../shipments/routes";
import { RELEASE_STATUSES, heldDisplayNos, heldMessage, loadCandidates, logHeldAfterCommit, splitHeldForBatch, type GateResult } from "../finance2-holds/gate";
import { finance2HoldsConfig } from "../finance2-holds/config";
import { BusinessError } from "../core/business-error";
import { parseSignPhotoRef, readSignPhoto, signPhotoRefsFor } from "../admin-ops/sign-photos";
import { displayNoFrom, displayNoOr, displayNosForMessage, loadDisplayFamilies } from "../shipments/display-tracking-no";
// 柜子状态流程的唯一定义处，别在本文件里再抄一份
import {
  CONTAINER_STATUS_FLOW,
  CONTAINER_STATUS_FLOW_LAND,
  CONTAINER_STATUS_LABEL,
  nextStopOf,
  CONTAINER_TO_SHIPMENT_STATUS,
  flowOf,
  neverGuessOf,
  LASTMILE_ONLY_CONTAINER_STATUSES,
} from "./status-flow";
import { isFutureStatusTime, parseStatusTime } from "./status-time";
import { UNDO_STEP_CHANGED_MESSAGE, undoStepToken } from "./undo-step";

/**
 * 判断状态切换是否合法（只能往前推进，不能倒退；可同状态续写）。
 * 2026-08-06：加了 transportMode 参数 —— 陆运柜按陆运流程判断，
 * 不传（老调用方）时行为与以前完全一致，仍按海运流程。
 */
function canContainerTransit(from: string, to: string, transportMode?: string | null): boolean {
  if (from === to) return true;
  const flow = flowOf(transportMode);
  const fromIdx = flow.indexOf(from);
  const toIdx = flow.indexOf(to);
  if (fromIdx < 0 || toIdx < 0) return false;
  return toIdx > fromIdx;
}

/**
 * 整柜撤销后，货退回的那一步如果轨迹里一条记录都没有了（员工之前删过，比如 9-15 那种「装入柜子」），
 * 从删除存底（audit_logs）里把最近删掉的「装入柜子 <本柜号>」原样放回来，并记一条「撤销柜子时自动恢复」。
 * 这样员工可以放心删排在上面看着乱的「装入柜子」，撤销退回来以后客户顶上的状态照样有对应的一条。
 * 能被撤销退回、又能被删的记录实际上只有「已装柜」这一步（推进记录、改状态的补记不许删），所以只认装入柜子。
 * 2026-09-17 对抗测试：随便放回最近删的那条，会把员工故意删掉的写错记录、推进记录「已封柜」放回去（已修）。
 */
async function autoRestoreDeletedLogs(
  tx: any,
  companyId: string,
  actor: { userId: string; role: string },
  targets: Array<{ id: string; trackingNo: string; status: string }>,
  containerNo: string,
): Promise<number> {
  let restored = 0;
  for (const t of targets) {
    const has = await tx.statusLog.count({ where: { shipmentId: t.id, toStatus: t.status } });
    if (has > 0) continue;
    // 按运单 id 找存底（改过运单号也找得到，Codex 第三批 P2-1）
    const audits = await findDeletedLogAudits(tx, companyId, [t.id]);
    for (const a of audits) {
      let before: any;
      try { before = JSON.parse(a.beforeJson ?? "{}"); } catch { continue; }
      if (before.shipmentId !== t.id || before.toStatus !== t.status) continue;
      // 只放回「装入柜子 <这个柜号>」（柜号整号对上，后面只允许跟「（分装…）」）：
      // 员工删掉的写错的记录（柜号对不上）、推进记录（已封柜等）一律不放回。
      // 线上有一对柜号一个是另一个的开头（2026-09-17 只读查），所以不能只比开头。
      const rmk = String(before.remark ?? "");
      const loadRemark = `装入柜子 ${containerNo}`;
      if (!String(before.id ?? "").startsWith("sl_mnf_") || !(rmk === loadRemark || rmk.startsWith(`${loadRemark}（`))) continue;
      const exists = await tx.statusLog.findUnique({ where: { id: before.id }, select: { id: true } });
      if (exists) continue;
      await tx.statusLog.create({ data: {
        id: before.id, companyId: before.companyId, shipmentId: before.shipmentId,
        operatorId: before.operatorId, operatorRole: before.operatorRole, operatorName: before.operatorName ?? "",
        fromStatus: before.fromStatus, toStatus: before.toStatus, remark: before.remark ?? null, nextStop: before.nextStop ?? null,
        internalCorrection: before.internalCorrection === true,
        changedAt: new Date(before.changedAt),
      } });
      await tx.auditLog.create({ data: {
        companyId, actorId: actor.userId, actorRole: actor.role, action: "RESTORE", resourceType: "StatusLog",
        resourceId: before.id, afterJson: a.beforeJson, remark: `撤销柜子时自动恢复 ${t.trackingNo}`,
      } });
      restored++;
      break;
    }
  }
  return restored;
}

/** 只认「柜子推进状态」自己写的那批轨迹（说明见 legacyUndoPlan 里的注释） */
const PUSH_LOG_PREFIX = "sl_ctn_";

/**
 * 没有推进账本的老柜子（2026-09-17 上线前推的步骤）：这次推进发生在什么时候、上一步是什么。
 * 整柜撤销和撤销预览共用这一份，两边口径不会走散。
 * db：默认事务外；整柜撤销锁住柜子和柜里的运单以后传 tx 再算一遍（2027-01-02 Codex 第 5 轮，跟进门时算的比）。
 */
async function legacyUndoPlan(
  container: { currentStatus: string; transportMode: string | null; items: Array<{ shipmentId: string }> },
  dates: Record<string, string>,
  companyId: string,
  db: Pick<Prisma.TransactionClient, "statusLog"> = prisma,
): Promise<{ shipmentIds: string[]; shipmentStatusOfThisPush: string | null; prevStatus: string | null; changedAt: Date | null }> {
  const shipmentIds = container.items.map((it) => it.shipmentId);
  const shipmentStatusOfThisPush: string | null = CONTAINER_TO_SHIPMENT_STATUS[container.currentStatus] ?? null;

  /* ==================================================================
     2026-08-10 修：撤销在生产上基本全废了。
     106 个柜子里 102 个点「撤销」都报「这是第一个状态，没有上一步可以退」——
     而它们明明是「运输中」「已到仓」这种中间状态。

     原因：这里完全依赖柜子身上那张「状态时间表」(statusDates)。那张表是
     2026-08-06 才加的，**加之前推过的状态一条都没补记**，所以老柜子要么整张表
     是空的（68 个），要么只有当前这一条（34 个）→ 找不到上一步 → 报了那句错话。
     而且那句话本身是错的：不是「第一个状态」，是「前面的没记录」。

     现在两级兜底：
       ① 这次推进是什么时候发生的：先看时间表；没有就去柜内运单的轨迹里，
          找「最后一次推到这个状态」的那条 —— 那条就是这次推进留下的痕迹。
       ② 上一步是哪个状态：先看时间表；没有就按流程往回退一格，
          但**跳过没记录推过的「意外状态」**（滞留/查验/延迟），
          否则等于把柜子退回一个它从来没到过的状态。
     ================================================================== */

  /* ⚠️ 只认「柜子推进状态」自己写的那批轨迹。
     轨迹按来源分好几种，id 前缀不一样（生产实测 2311 条）：
       sl_ctn_  柜子推进状态   1516 条  ← 只有这种是本次撤销该动的
       sl_lm_   尾端派送        619 条
       sl_mnf_  装柜时随柜补记  113 条
       sl_new_ / sl_fix_ 等老数据
     不加这个限制的后果（我拿生产数据算过）：68 个「时间表整张空」的柜子里，
     有 6 个会去删**别人写的**轨迹 —— 1 个删到尾端派送的、3 个删到装柜补记的、
     2 个删到老数据。那不是撤销，那是破坏。
     加了之后这 6 个找不到自己的推进记录，就只退柜子状态、不动运单，宁可少做。 */

  // ① 这次推进发生的时间
  let currentTs: string | null = dates[container.currentStatus] ?? null;
  if (!currentTs && shipmentStatusOfThisPush && shipmentIds.length > 0) {
    const lastLog = await db.statusLog.findFirst({
      where: {
        companyId: companyId,
        shipmentId: { in: shipmentIds },
        toStatus: shipmentStatusOfThisPush,
        id: { startsWith: PUSH_LOG_PREFIX },
      },
      orderBy: { changedAt: "desc" },
      select: { changedAt: true },
    });
    if (lastLog) currentTs = lastLog.changedAt.toISOString();
  }
  /* 时间表里这一步的时间认不出来（2027-01-02 Codex 第 6 轮：原来带着无效日期一路往下算，算撤销记号时直接 500）：
     不猜一个时间、不删任何记录，说清楚让技术看（线上只读查过，时间表里认不出来的时间 0 个柜） */
  if (currentTs && Number.isNaN(new Date(currentTs).getTime())) {
    throw new BusinessError(
      `这个柜子「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」这一步的时间记录认不出来，没法撤销，请联系技术处理`,
      409, "VALIDATION_ERROR",
    );
  }

  // ② 上一步是哪个状态
  // 2026-09-17：上一步按流程顺序找（柜子只能往前推，流程顺序就是推的顺序），不再按日期猜；
  // 改过运输方式、时间表里混着两条流程状态的老柜子才退回按日期找
  let prevStatus: string | null = null;
  {
    const flowNow = flowOf(container.transportMode);
    const curIdx = flowNow.indexOf(container.currentStatus);
    const mixedModes = Object.keys(dates).some((st) => flowNow.indexOf(st) < 0);
    if (!mixedModes) {
      const recorded = Object.keys(dates)
        .filter((st) => st !== container.currentStatus && flowNow.indexOf(st) >= 0 && flowNow.indexOf(st) < curIdx)
        .sort((a, b) => flowNow.indexOf(b) - flowNow.indexOf(a));
      if (curIdx >= 0 && recorded.length > 0) prevStatus = recorded[0]!;
    } else if (currentTs) {
      // 改过运输方式的老柜子：两条流程的状态混在时间表里，只能按日期找（原来的做法）
      const prevEntry = Object.entries(dates)
        .filter(([status, ts]) => status !== container.currentStatus && new Date(ts).getTime() <= new Date(currentTs!).getTime())
        .sort((a, b) => new Date(b[1]).getTime() - new Date(a[1]).getTime())[0];
      if (prevEntry) prevStatus = prevEntry[0];
    }
  }
  if (!prevStatus) {
    // 先按柜子自己的运输方式找；找不到再按另一条流程找 ——
    // 有柜子中途改过运输方式，当前状态可能压根不在现在这条流程里
    // （实测：一个标着「陆运」的柜子停在「运输中」，那是海运才有的环节）。
    const flows = [flowOf(container.transportMode), flowOf(container.transportMode === "land" ? "sea" : "land")];
    for (const flow of flows) {
      const idx = flow.indexOf(container.currentStatus);
      if (idx < 0) continue;
      for (let i = idx - 1; i >= 0; i--) {
        const candidate = flow[i]!;
        // 没记录推过的意外状态，绝不能退到那里去
        // ⚠️ 名单按运输方式取 —— 海运柜不能退进「出口已放行」，
        //    陆运柜不能退进「清关中」，两边的「少数柜才走」不是同一批。
        if (neverGuessOf(container.transportMode).has(candidate) && !dates[candidate]) continue;
        prevStatus = candidate;
        break;
      }
      if (prevStatus) break;
    }
  }
  return { shipmentIds, shipmentStatusOfThisPush, prevStatus, changedAt: currentTs ? new Date(currentTs) : null };
}

/**
 * 老柜子这一步要撤的那批推进记录：柜里货、这次推进的时间、推到的货状态都对得上的 sl_ctn_ 记录，按 id 排好。
 * 撤销预览（数几票跟着退）、整柜撤销（锁里删哪几条）、撤销记号（dsh 第 6 轮：记号里要有这批记录本身）共用这一份（2027-01-02）。
 */
async function legacyPushLogs(
  db: Pick<Prisma.TransactionClient, "statusLog">,
  companyId: string,
  plan: { shipmentIds: string[]; shipmentStatusOfThisPush: string | null; changedAt: Date | null },
): Promise<StatusLog[]> {
  if (!plan.changedAt || !plan.shipmentStatusOfThisPush || plan.shipmentIds.length === 0) return [];
  return db.statusLog.findMany({
    where: {
      companyId,
      shipmentId: { in: plan.shipmentIds },
      changedAt: plan.changedAt,
      toStatus: plan.shipmentStatusOfThisPush,
      // 只认柜子推进自己写的那条，别人写的一条都不碰（见 legacyUndoPlan 里的注释）
      id: { startsWith: PUSH_LOG_PREFIX },
    },
    orderBy: { id: "asc" },
  });
}

/** 撤销预览、撤销结果、推柜子跳过提示里给员工看的货状态中文名（名单唯一来源在 ai-config-store） */
const SHIPMENT_STATUS_ZH: Record<string, string> = Object.fromEntries(DEFAULT_STATUS_LABELS.map((i) => [i.status, i.labelZh]));
const shipmentStatusZh = (status: string): string => SHIPMENT_STATUS_ZH[status] ?? status;

/**
 * 撤销会不会把柜子和柜里的货退进两条不同的运输流程（2026-09-17，Codex 第三批第 4 轮）。
 *
 * 改运输方式除了要核对柜内运单方式，判断柜子走过的步骤时只看柜子自己身上的证据（时间表、推进账本、开船/到港日期）。上线前推的老柜子只剩货的推进记录（sl_ctn_）时，
 * 那种记录上没记是哪个柜推的，改运输方式那边判不准，不用它判断；在撤销这一刻核对：柜子要退到的状态、柜里货要退回的状态，
 * 有一个是「另一种运输方式才有」的就不撤，提示先把运输方式改回去（整柜撤销、撤销预览都用这一份）。
 * 柜子现在的状态本身就不在自己运输方式的流程里（改运输方式功能出现之前留下的乱数据），照原来的做法不拦。
 */
function crossFlowUndoMessage(
  container: { transportMode: string | null; currentStatus: string },
  prevContainerStatus: string | null,
  shipmentBacks: Array<{ trackingNo: string; back: string }>,
): string | null {
  const ownFlow = flowOf(container.transportMode);
  if (!ownFlow.includes(container.currentStatus)) return null;
  const nowZh = container.transportMode === "land" ? "陆运" : container.transportMode === "sea" ? "海运" : "未标注运输方式（按海运走）";
  const otherZh = container.transportMode === "land" ? "海运" : "陆运";
  const tail = `这个柜子现在是${nowZh}，撤了柜子和货会对不上，没有撤销。要撤请先把运输方式改回${otherZh}。`;
  if (prevContainerStatus && !ownFlow.includes(prevContainerStatus)) {
    return `柜子要退回的「${CONTAINER_STATUS_LABEL[prevContainerStatus] ?? prevContainerStatus}」是${otherZh}才有的步骤，${tail}`;
  }
  const ownShip: readonly string[] = container.transportMode === "land" ? SHIP_FLOW_LAND : SHIP_FLOW;
  const otherShip: readonly string[] = container.transportMode === "land" ? SHIP_FLOW : SHIP_FLOW_LAND;
  const bad = shipmentBacks.filter((b) => otherShip.includes(b.back) && !ownShip.includes(b.back));
  if (bad.length === 0) return null;
  const sample = bad.slice(0, 3).map((b) => `${b.trackingNo}「${shipmentStatusZh(b.back)}」`).join("、");
  return `柜里 ${bad.length} 票货要退回的状态是${otherZh}才有的（${sample}${bad.length > 3 ? " 等" : ""}），${tail}`;
}

/**
 * 同 crossFlowUndoMessage，只是话里的单号写对外显示的号（2026-12-30 没分柜不显示 -1 第二批）：没分柜的子单写原单号，
 * 跟装柜管理页面上看到的一样。只在真要报错时多查一句家底；查不出来照旧写子单号。
 * `db` 可以是事务里的 tx —— 这条路接下来就是报错回滚（见 displayNosForMessage）。
 */
async function crossFlowUndoMessageShown(
  db: any,
  companyId: string,
  container: { transportMode: string | null; currentStatus: string },
  prevContainerStatus: string | null,
  shipmentBacks: Array<{ trackingNo: string; parentTrackingNo?: string | null; back: string }>,
): Promise<string | null> {
  const plain = crossFlowUndoMessage(container, prevContainerStatus, shipmentBacks);
  if (!plain) return null;
  const shown = await displayNosForMessage(db, companyId, shipmentBacks);
  return crossFlowUndoMessage(
    container,
    prevContainerStatus,
    shipmentBacks.map((b) => ({ trackingNo: displayNoOr(shown, b.trackingNo), back: b.back })),
  ) ?? plain;
}

type LedgerEntry = { id: string; shipmentId: string; fromStatus: string; toStatus: string; statusLogId: string | null };
type LedgerShip = { id: string; trackingNo: string; currentStatus: string; parentTrackingNo: string | null };

/** 柜级 UNDO 仍作撤销/恢复的依据。另存按票索引的历史明细，子单纠错删除或同号重建后，
 * 员工仍能在原父单查到作废的船期。不按柜号查整柜审计，避免串入其他票。 */
async function archiveUndoneTracking(
  tx: Prisma.TransactionClient,
  auth: { companyId: string; userId: string; role: string },
  ships: LedgerShip[],
  logs: StatusLog[],
) {
  if (!logs.length) return;
  const byShip = new Map<string, StatusLog[]>();
  for (const log of logs) {
    const rows = byShip.get(log.shipmentId) ?? [];
    rows.push(log);
    byShip.set(log.shipmentId, rows);
  }
  const affected = ships.filter(s => byShip.has(s.id));
  const parentNos = [...new Set(affected.flatMap(s => s.parentTrackingNo ? [s.parentTrackingNo] : []))];
  const parents = parentNos.length ? await tx.shipment.findMany({
    where: { companyId: auth.companyId, trackingNo: { in: parentNos } },
    select: { id: true, trackingNo: true },
  }) : [];
  const parentIds = new Map(parents.map(s => [s.trackingNo, s.id]));
  await tx.auditLog.createMany({ data: affected.map(s => ({
    companyId: auth.companyId, actorId: auth.userId, actorRole: auth.role,
    action: "CORRECTION", resourceType: "Shipment",
    resourceId: (s.parentTrackingNo && parentIds.get(s.parentTrackingNo)) || s.id,
    beforeJson: JSON.stringify({ kind: "undo", id: s.id, trackingNo: s.trackingNo, statusLogs: byShip.get(s.id) }),
    remark: "撤销柜子推进 " + s.trackingNo,
  })) });
}

/**
 * 按推进账本撤最近一笔时，哪些货跟着退、哪些不动（整柜撤销和撤销预览共用，口径不会走散）。
 *   · 同一票货在这一笔里有多条（卸下又装回），以最后写的那条为准；
 *   · 还在这个柜里、还停在这一步的跟着退，回到账本记的推之前的状态；
 *   · 已不在柜里、已经走到别的状态（比如尾端派送签收了）的不动，它们这一步的轨迹也不删。
 */
function classifyLedgerUndo(
  entries: LedgerEntry[],
  inBox: ReadonlySet<string>,
  ships: ReadonlyMap<string, LedgerShip>,
  trackingNoOf: ReadonlyMap<string, string>,
) {
  const byShipment = new Map<string, LedgerEntry>();
  for (const e of [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) byShipment.set(e.shipmentId, e);
  const reverted: Array<{ id: string; trackingNo: string; parentTrackingNo: string | null; from: string; current: string; logId: string | null }> = [];
  const skipped: Array<{ trackingNo: string; reason: string }> = [];
  for (const [sid, e] of byShipment) {
    const s = ships.get(sid);
    if (!inBox.has(sid) || !s) {
      // 已经卸下删掉的子单没有单号可给，不列
      if (trackingNoOf.has(sid)) skipped.push({ trackingNo: trackingNoOf.get(sid)!, reason: "已不在这个柜里" });
      continue;
    }
    if (s.currentStatus !== e.toStatus) {
      skipped.push({ trackingNo: s.trackingNo, reason: `已经是「${shipmentStatusZh(s.currentStatus)}」，不跟着退` });
      continue;
    }
    reverted.push({ id: s.id, trackingNo: s.trackingNo, parentTrackingNo: s.parentTrackingNo, from: e.fromStatus, current: s.currentStatus, logId: e.statusLogId });
  }
  return { reverted, skipped };
}

function decToNumber(value: Prisma.Decimal | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return Number(value.toString());
}

export function registerContainerRoutes(app: MinimalHttpApp): void {
  // ============ 柜子列表 ============
  app.get("/admin/containers", async (req, res) => {
    const auth = requireRole(req, res, ["admin", "staff"]);
    if (!auth) return;

    const statusFilter = req.query.status?.trim();
    const where: Prisma.ContainerWhereInput = { companyId: auth.companyId };
    if (statusFilter) where.currentStatus = statusFilter;

    const containers = await prisma.container.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        _count: { select: { items: true } },
        items: { select: { loadedVolumeM3: true, loadedPieceCount: true } },
      },
    });

    const items = containers.map((c) => {
      const totalVolume = c.items.reduce((sum, it) => sum + decToNumber(it.loadedVolumeM3), 0);
      const totalPieces = c.items.reduce((sum, it) => sum + it.loadedPieceCount, 0);
      return {
        id: c.id,
        containerNo: c.containerNo,
        containerType: c.containerType,
        carrierName: c.carrierName ?? null,
        loadingDate: c.loadingDate?.toISOString() ?? null,
        departureDate: c.departureDate?.toISOString() ?? null,
        eta: c.eta?.toISOString() ?? null,
        ata: c.ata?.toISOString() ?? null,
        customsClearedAt: c.customsClearedAt?.toISOString() ?? null,
        currentStatus: c.currentStatus,
        currentStatusLabel: CONTAINER_STATUS_LABEL[c.currentStatus] ?? c.currentStatus,
        shipmentCount: c._count.items,
        totalLoadedVolumeM3: Number(totalVolume.toFixed(3)),
        totalLoadedPieceCount: totalPieces,
        remark: c.remark ?? undefined,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
      };
    });

    ok(res, { items, total: items.length });
  });

  // ============ 柜子详情（含装载的所有运单）============
  app.get("/admin/containers/detail", async (req, res) => {
    /**
     * ⚠️ 客户角色不许进这个接口（2026-08-31 修）。
     * 前端从来没有任何页面让客户调它（grep 全仓库确认过），但接口原来对 client 开着：
     *   ① 内部备注 remark 会原文下发给客户 —— 别的敏感字段都屏蔽了，唯独它漏了；
     *   ② 「柜号真的回 403、假的回 404」能被拿来一个个试探柜号 ——
     *      正撞「客户不能看到柜号」这条红线（2026-08-07 定的）。
     * 干脆把 client 从名单里拿掉。下面的 isClient 分支保留当第二道保险：
     * 万一将来有人把 client 加回来，敏感字段照样不下发。
     */
    const auth = requireRole(req, res, ["admin", "staff"]);
    if (!auth) return;

    const id = req.query.id?.trim();
    const containerNo = req.query.containerNo?.trim();
    if (!id && !containerNo) {
      fail(res, 400, "BAD_REQUEST", "id or containerNo is required");
      return;
    }

    const container = await prisma.container.findFirst({
      where: id ? { id, companyId: auth.companyId } : { containerNo, companyId: auth.companyId },
      include: {
        items: {
          include: {
            shipment: {
              include: {
                order: {
                  select: {
                    id: true,
                    orderNo: true,
                    itemName: true,
                    clientId: true,
                    receiverNameTh: true,
                    receiverAddressTh: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!container) {
      fail(res, 404, "NOT_FOUND", "container not found");
      return;
    }

    // 客户角色：只能看到含自己货的柜子
    if (auth.role === "client") {
      const isOwn = container.items.some((it) => it.shipment.order?.clientId === auth.userId);
      if (!isOwn) {
        fail(res, 403, "FORBIDDEN", "you have no shipment in this container");
        return;
      }
    }

    const totalVolume = container.items.reduce((sum, it) => sum + decToNumber(it.loadedVolumeM3), 0);
    const totalPieces = container.items.reduce((sum, it) => sum + it.loadedPieceCount, 0);

    // 客户端不允许查看柜号、船期等装柜敏感信息
    const isClient = auth.role === "client";
    ok(res, {
      id: container.id,
      containerNo: isClient ? undefined : container.containerNo,
      containerType: isClient ? undefined : container.containerType,
      carrierName: isClient ? undefined : (container.carrierName ?? null),
      loadingDate: isClient ? undefined : (container.loadingDate?.toISOString() ?? null),
      departureDate: isClient ? undefined : (container.departureDate?.toISOString() ?? null),
      eta: isClient ? undefined : (container.eta?.toISOString() ?? null),
      ata: isClient ? undefined : (container.ata?.toISOString() ?? null),
      customsClearedAt: isClient ? undefined : (container.customsClearedAt?.toISOString() ?? null),
      currentStatus: container.currentStatus,
      currentStatusLabel: isClient ? undefined : (CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus),
      // 内部备注是员工写给自己人看的，客户不下发（2026-08-31 补；现在 client 已进不来，这是第二道保险）
      remark: isClient ? undefined : (container.remark ?? undefined),
      totalLoadedVolumeM3: isClient ? undefined : Number(totalVolume.toFixed(3)),
      totalLoadedPieceCount: isClient ? undefined : totalPieces,
      shipments: container.items
        .filter((it) => !isClient || it.shipment.order?.clientId === auth.userId)
        .map((it) => ({
          shipmentId: it.shipmentId,
          trackingNo: it.shipment.trackingNo,
          orderId: it.shipment.order?.id ?? null,
          orderNo: it.shipment.order?.orderNo ?? null,
          itemName: it.shipment.order?.itemName ?? null,
          receiverNameTh: it.shipment.order?.receiverNameTh ?? null,
          receiverAddressTh: it.shipment.order?.receiverAddressTh ?? null,
          loadedVolumeM3: isClient ? undefined : decToNumber(it.loadedVolumeM3),
          loadedPieceCount: isClient ? undefined : it.loadedPieceCount,
          shipmentTotalVolumeM3: isClient ? undefined : (it.shipment.volumeM3 ? decToNumber(it.shipment.volumeM3) : null),
          isSplit: isClient ? undefined : (
            it.shipment.volumeM3 !== null &&
            decToNumber(it.loadedVolumeM3) < decToNumber(it.shipment.volumeM3) - 0.001
          ),
          currentStatus: it.shipment.currentStatus,
        })),
      createdAt: container.createdAt.toISOString(),
      updatedAt: container.updatedAt.toISOString(),
    });
  });

  // ============ 新建柜子 ============
  app.post("/admin/containers", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;

    const body = (req.body ?? {}) as {
      containerNo?: string;
      containerType?: "20GP" | "40HQ" | string;
      carrierName?: string;
      loadingDate?: string;
      departureDate?: string;
      eta?: string;
      remark?: string;
      transportMode?: string;
    };
    const containerNo = body.containerNo?.trim();
    const containerType = body.containerType?.trim();
    if (!containerNo || !containerType) {
      fail(res, 400, "BAD_REQUEST", "containerNo and containerType are required");
      return;
    }

    const existed = await prisma.container.findUnique({
      where: { containerNo },
      select: { id: true },
    });
    if (existed) {
      fail(res, 409, "VALIDATION_ERROR", "柜号已存在，请换一个");
      return;
    }

    /**
     * ⚠️ 运输方式必填（2026-08-27 补）。
     * 这个字段可以为空，而 flowOf(null) 会**默认按海运**走 ——
     * 于是从这个接口建出来的陆运柜，推「过境越南」会被拒（说不属于海运流程），
     * 「下一站」也会被填成海运的默认值。装柜页那个正式入口一直是强制选的，
     * 只有这条老路漏了（前端目前没人调它，但接口开着就可能被用到）。
     */
    const transportMode = body.transportMode?.trim();
    if (transportMode !== "sea" && transportMode !== "land") {
      fail(res, 400, "BAD_REQUEST", "请选择运输方式：海运或陆运");
      return;
    }

    const created = await prisma.$transaction(async (tx) => {
      const box = await tx.container.create({
        data: {
          companyId: auth.companyId,
          containerNo,
          containerType,
          carrierName: body.carrierName?.trim() || null,
          loadingDate: body.loadingDate ? new Date(body.loadingDate) : null,
          departureDate: body.departureDate ? new Date(body.departureDate) : null,
          eta: body.eta ? new Date(body.eta) : null,
          currentStatus: "LOADING",
          transportMode,
          remark: body.remark?.trim() || null,
        },
      });
      await recordContainerMode(tx, auth, box);
      return box;
    });

    ok(res, {
      id: created.id,
      containerNo: created.containerNo,
      currentStatus: created.currentStatus,
      createdAt: created.createdAt.toISOString(),
    });
  });

  // ============ 变更柜子状态（含自动连带）============
  // - IN_TRANSIT 时记录 departureDate（若未填）
  // - ARRIVED 时记录 ata（实际到港）
  // - 清关已放行（CUSTOMS_CLEARED）：只记进状态时间表 statusDates，customsClearedAt 那一列不写；
  //   轨迹弹窗读的时候那一列空着就从状态时间表取（2026-10-18 全系统审查 B-P3-1，见 track-containers.ts）
  // - 「派送中 / 已签收」这里不许推（2026-10-23 安全审查 S3 复核），见下面 LASTMILE_ONLY_CONTAINER_STATUSES 那道拦
  app.post("/admin/containers/status", async (req, res) => {
    const auth = requireRole(req, res, ["admin", "staff"]);
    if (!auth) return;

    const body = (req.body ?? {}) as { id?: string; toStatus?: string; remark?: string; date?: string; nextStop?: string; expectStatus?: string };
    const id = body.id?.trim();
    const toStatus = body.toStatus?.trim();
    if (!id || !toStatus) {
      fail(res, 400, "BAD_REQUEST", "id and toStatus are required");
      return;
    }

    const container = await prisma.container.findFirst({
      where: { id, companyId: auth.companyId },
      include: { items: { select: { shipmentId: true } } },
    });
    if (!container) {
      fail(res, 404, "NOT_FOUND", "container not found");
      return;
    }

    /* 页面看到的柜子状态（2026-10-14，Codex 第 5 轮）：跟柜子现在的对不上就不推、什么都不写。
       页面等 30 秒超时后，后端那次其实可能已经推上去了；员工再点一次，「同状态续写」会让轨迹里多一条一样的。
       不传照旧（老页面、测试脚本）；锁里还有一道「刚刚被别人推到了」兜住两次请求挨着进来的情况。 */
    const expectStatus = typeof body.expectStatus === "string" && body.expectStatus.trim() ? body.expectStatus.trim() : null;
    if (expectStatus && container.currentStatus !== expectStatus) {
      fail(
        res,
        409,
        "VALIDATION_ERROR",
        `这个柜子现在是「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」，跟你页面上看到的「${CONTAINER_STATUS_LABEL[expectStatus] ?? expectStatus}」不一样（可能刚推过、或被别人改过），本次推进没有执行。请刷新后再看`,
      );
      return;
    }

    // 2026-08-06：合法状态与推进规则都改为按柜子的运输方式判断。
    // 陆运柜不能推到「已开船/已到港」，海运柜也不能推到「过境越南」这类陆运环节。
    const flow = flowOf(container.transportMode);
    if (!flow.includes(toStatus)) {
      const isLand = container.transportMode === "land";
      fail(
        res,
        400,
        "VALIDATION_ERROR",
        `「${CONTAINER_STATUS_LABEL[toStatus] ?? toStatus}」不属于${isLand ? "陆运" : "海运"}流程`,
      );
      return;
    }

    /* 「派送中 / 已签收」只归尾端派送按票推（2026-10-23 安全审查 S3 复核）：装柜页 8-14 起就不给这两步，后端原来没拦 ——
       员工直接调接口推到「已签收」，柜里每票货都变已送达、客户轨迹多一条已签收，既没有派送单也没有签收照片。
       线上停在这两步的柜子只有 6 月以前推的 3 个，它们本来就是最后一步，不受影响。 */
    if (LASTMILE_ONLY_CONTAINER_STATUSES.has(toStatus)) {
      fail(res, 400, "VALIDATION_ERROR", `「${CONTAINER_STATUS_LABEL[toStatus] ?? toStatus}」不在装柜管理里推，请到尾端派送按票操作（签收要上传签收照片）`);
      return;
    }

    if (!canContainerTransit(container.currentStatus, toStatus, container.transportMode)) {
      fail(
        res,
        400,
        "VALIDATION_ERROR",
        `不能从「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」退回或跳到「${CONTAINER_STATUS_LABEL[toStatus] ?? toStatus}」`,
      );
      return;
    }

    // 下一站：员工填了就用他填的，没填就用这个状态的默认值（可能没有，那就不写）
    // ⚠️ 默认值必须按柜子的运输方式取。原来这里不看运输方式，海运柜推到「已封柜」
    //    也会被填成陆运的「广西凭祥出口」，而且**前端把框清空也照样补上**。
    const nextStop = typeof body.nextStop === "string" && body.nextStop.trim()
      ? body.nextStop.trim().slice(0, 50)
      : nextStopOf(toStatus, container.transportMode);

    /* 员工手填的时间（2026-10-14 起页面发「北京时间 2026-10-12T14:30」，不填 = 现在；老的只给日期照旧认，见 status-time.ts）。
       要是真实存在的日子（2026-09-29 实跑发现：原来「2026-02-31」照收、顺延成 3 月 3 日写进柜子和轨迹，
       「abc」这种悄悄换成当前时间）；也不能填成将来。页面选不出这种值，只有直接调接口才会；当场 400。 */
    let customDate: Date | null = null;
    // 传了却不是字符串（123、数组、对象）：原来当成「没填」、悄悄按现在推（Codex 10-14 第 1 轮）。null 照 JSON 的习惯算「没填」
    const rawDate: unknown = (req.body as { date?: unknown } | null)?.date;
    if (rawDate !== undefined && rawDate !== null && typeof rawDate !== "string") {
      fail(res, 400, "VALIDATION_ERROR", "时间要写成 2026-09-01 14:30 这种格式");
      return;
    }
    if (typeof body.date === "string" && body.date.trim()) {
      const raw = body.date.trim();
      const parsed = parseStatusTime(raw);
      if (!parsed) {
        fail(res, 400, "VALIDATION_ERROR", `时间要写成 2026-09-01 14:30 这种格式，而且得是真实存在的日子（收到「${raw}」）`);
        return;
      }
      if (isFutureStatusTime(parsed)) {
        fail(res, 400, "VALIDATION_ERROR", `时间不能晚于现在（收到「${raw}」）—— 推状态记的是已经发生的事`);
        return;
      }
      customDate = parsed.at;
    }
    const now = customDate ?? new Date();
    const updateData: Prisma.ContainerUpdateInput = {
      currentStatus: toStatus,
      updatedAt: now,
    };
    if (toStatus === "IN_TRANSIT" && !container.departureDate) updateData.departureDate = now;
    if (toStatus === "ARRIVED" && !container.ata) updateData.ata = now;
    // 2026-08-06：把这一步实际发生的日期记进柜子（员工填了日期就用他填的）。
    // 后面「货到了才建柜、再把运单装进去」时，要靠这些真实日期给运单补记轨迹，
    // 没有它补出来的时间只能瞎摊 —— 实测会把 9 条轨迹全摊在同一分钟。
    {
      let dates: Record<string, string> = {};
      try { dates = container.statusDates ? JSON.parse(container.statusDates) : {}; } catch { dates = {}; }
      dates[toStatus] = now.toISOString();
      updateData.statusDates = JSON.stringify(dates);
    }
    const shipmentIds = container.items.map((it) => it.shipmentId);
    // 这批子单涉及的父单号，等主体事务提交后统一重算父单状态
    let parentNosToSync: string[] = [];

    /**
     * ⚠️ 事务外这一段**只做校验、不再组装写操作**（2026-08-28 改）。
     *
     * 历史：2026-08-25 曾把写操作攒成一个 `ops` 函数数组、拿到事务后再逐个执行，
     * 为的是把「柜子 + 子单 + 轨迹 + 父单」合进一个事务（分两个事务会留下
     * 「柜子和子单推进了、父单没推」的半截数据，重跑还会多写一批轨迹）。
     * 那个目的仍然成立，但攒 ops 的时机不对 —— 攒的时候还没拿到柜锁，
     * 用的是可能已经过时的装柜清单。现在直接在事务里写，不再攒。
     * 真正写什么、推哪几票货，全部在下面的事务里、拿到柜锁之后重新查过再决定 ——
     * 否则用的是事务外那份可能已经过时的装柜清单。
     */
    const shipmentNextStatus: string | null = CONTAINER_TO_SHIPMENT_STATUS[toStatus] ?? null;
    let affectedShipmentCount = 0;
    let skippedShipments: Array<{ trackingNo: string; status: string }> = [];
    /** 被扣货名单扣下、没跟着推的（只有推到「预约派送」时才会有） */
    let heldShipments: Array<{ trackingNo: string; customerMark: string }> = [];
    let holdMessage: string | null = null;
    let holdNotice: string | null = null;
    let holdLog: GateResult | null = null;

    /**
     * 2026-09-17（推进账本）：退回/取消的货、比这一步靠后的派送/签收货，推柜子时跳过，不再挡住整柜。
     * 原来整柜报「不允许流转」，撤销过的柜子（柜里有已签收的货）从此推不回去。
     */
    // 派送三步单独排先后，不按运输流程比：陆运流程里没有「预约派送」，按流程下标比会查不到、不跳过、整柜报错（Codex 第三批 P2-2）
    const LASTMILE_RANK: Record<string, number> = { deliveryBooked: 1, outForDelivery: 2, delivered: 3 };
    const skipOnPush = (status: string): boolean => {
      // 退回/取消一律跳过；预约派送/派送中/已签收只在比这一步靠后时跳过（推到派送中、已签收时照样跟着推）
      if (status === "returned" || status === "cancelled") return true;
      const rank = LASTMILE_RANK[status];
      if (!rank || !shipmentNextStatus) return false;
      const targetRank = LASTMILE_RANK[shipmentNextStatus];
      // 这一步不是派送三步（装柜、运输、清关、入仓…）：派送的货一定比它靠后
      return !targetRank || rank > targetRank;
    };

    if (shipmentNextStatus && shipmentIds.length > 0) {
      const shipments = await prisma.shipment.findMany({
        where: { id: { in: shipmentIds }, companyId: auth.companyId },
        select: { id: true, trackingNo: true, currentStatus: true, parentTrackingNo: true },
      });
      const invalidShipments = shipments.filter(
        (s) => !skipOnPush(s.currentStatus) && !canTransitLoose(s.currentStatus, shipmentNextStatus!),
      );
      if (invalidShipments.length > 0) {
        // 话里写对外显示的号（2026-12-30 没分柜不显示 -1 第二批），跟装柜管理页面上一样
        const shown = await displayNosForMessage(prisma, auth.companyId, invalidShipments);
        const ids = invalidShipments.map((s) => `${displayNoOr(shown, s.trackingNo)}(${s.currentStatus})`).join(", ");
        fail(res, 400, "VALIDATION_ERROR", `以下运单不允许从当前状态流转到 ${shipmentNextStatus}：${ids}`);
        return;
      }
    }

    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM containers WHERE id = ${container.id} FOR UPDATE`;
        const freshContainer = await tx.container.findUnique({
          where: { id: container.id },
          select: { currentStatus: true, transportMode: true, statusDates: true, departureDate: true, ata: true },
        });
        if (freshContainer == null) throw new BusinessError("柜子不存在", 404, "NOT_FOUND");
        const nowStatus = freshContainer.currentStatus;
        if (nowStatus !== container.currentStatus) {
          throw new BusinessError(
            `这个柜刚刚被别人推到了「${CONTAINER_STATUS_LABEL[nowStatus] ?? nowStatus}」，本次推进没有执行，请刷新后再看`,
          );
        }
        if (freshContainer.transportMode !== container.transportMode) {
          throw new BusinessError("这个柜刚刚被别人改了运输方式，本次推进没有执行，请刷新后再推");
        }

        const cargo = !container.isFcl && requiresLoadingCheck(nowStatus)
          ? await loadCargoModes(tx, auth.companyId, container.id)
          : null;
        if (cargo) await assertCargoMode(tx, auth.companyId, cargo, freshContainer.transportMode);
        const freshItems = cargo ?? await tx.shipmentContainerItem.findMany({
          where: { containerId: container.id },
          select: { shipmentId: true },
        });
        const freshShipmentIds = [...new Set(freshItems.map((it: { shipmentId: string }) => it.shipmentId))];

        /* ⚠️ 状态时间表要**在锁里按最新那份重拼**（2026-09-24 复核抓到，Codex 和 Opus 两家都报了）。
           上面那份 `updateData.statusDates` 是在**事务外**拿 `container.statusDates` 拼的。
           2026-09-24 「改整柜」上线之后，改装柜日期也会写这张表 ——
           于是「员工推一步状态」和「员工改装柜日期」同时发生时，
           推进这边会拿进门时那份旧 JSON 整张盖回去，把刚改好的「已封柜」那一格又写回旧日期
           （实测 4 次并发有 3 次中招）。锁后已经重读了 freshContainer，就按它重拼一遍。 */
        {
          let freshDates: Record<string, string> = {};
          try { freshDates = freshContainer.statusDates ? JSON.parse(freshContainer.statusDates) : {}; }
          catch { freshDates = {}; }
          freshDates[toStatus] = now.toISOString();
          updateData.statusDates = JSON.stringify(freshDates);
        }

        await tx.container.update({ where: { id: container.id }, data: updateData });

        // 推进账本：记下这一笔，撤销时原样倒回去
        const lastBatch = await tx.containerPushBatch.findFirst({
          where: { containerId: container.id, companyId: auth.companyId },
          orderBy: { seq: "desc" },
          select: { seq: true },
        });
        const rand = () => Math.random().toString(36).slice(2, 6);
        const batchId = `cpb_${Date.now()}_${rand()}`;
        await tx.containerPushBatch.create({
          data: {
            id: batchId,
            companyId: auth.companyId,
            containerId: container.id,
            seq: (lastBatch?.seq ?? 0) + 1,
            fromContainerStatus: freshContainer.currentStatus,
            toContainerStatus: toStatus,
            changedAt: now,
            prevStatusDates: freshContainer.statusDates,
            prevDepartureDate: freshContainer.departureDate,
            prevAta: freshContainer.ata,
            operatorId: auth.userId,
          },
        });

        if (shipmentNextStatus && freshShipmentIds.length > 0) {
          await lockShipmentsChildrenFirst(tx, freshShipmentIds, auth.companyId);
          const freshShipments = await tx.shipment.findMany({
            where: { id: { in: freshShipmentIds }, companyId: auth.companyId },
            select: { id: true, trackingNo: true, currentStatus: true, parentTrackingNo: true },
          });
          let moving = freshShipments.filter((sp: { currentStatus: string }) => !skipOnPush(sp.currentStatus));
          skippedShipments = freshShipments
            .filter((sp: { currentStatus: string }) => skipOnPush(sp.currentStatus))
            .map((sp: { trackingNo: string; currentStatus: string }) => ({ trackingNo: sp.trackingNo, status: sp.currentStatus }));
          const badNow = moving.filter(
            (sp: { currentStatus: string }) => !canTransitLoose(sp.currentStatus, shipmentNextStatus!),
          );
          if (badNow.length > 0) {
            // 话里写对外显示的号（2026-12-30 第二批）；这里接下来就是报错回滚，在事务里多查一句没关系
            const shown = await displayNosForMessage(tx, auth.companyId, badNow);
            const ids = badNow
              .map((sp: { trackingNo: string; currentStatus: string }) => `${displayNoOr(shown, sp.trackingNo)}(${sp.currentStatus})`)
              .join(", ");
            throw new BusinessError(`以下运单刚刚变了状态，本次推进没有执行，请刷新后再看：${ids}`, 400, "VALIDATION_ERROR");
          }
          /* 财务系统2 扣货名单（2026-11-19 第 9 期）：推到「预约派送」是往外放货，名单上的那几票不推、其余照推、单独列出来
             （接口⑦，老板 2026-11-19 定：只扣这几票、其余照推，不是整柜不让推）。没推的票不写轨迹、不进推进账本，
             还停在「已到仓」；钱付了以后直接在尾端派送出车（那边也查名单）。开关 off 时一条都不多查。
             日志等事务提交以后再记（下面 holdLog），没提交成就不记。 */
          if (RELEASE_STATUSES.has(shipmentNextStatus) && finance2HoldsConfig()) {
            // 已经在预约派送 / 派送中的（直接调接口同状态再推时）不是新放出去的，不查
            const releasingIds = moving.filter((sp: { currentStatus: string }) => !RELEASE_STATUSES.has(sp.currentStatus)).map((sp: { id: string }) => sp.id);
            const { heldIds, result } = await splitHeldForBatch(tx, await loadCandidates(tx, releasingIds));
            holdNotice = result.notice;
            holdLog = result;
            if (heldIds.size > 0) {
              heldShipments = result.held.map((h) => ({ trackingNo: h.trackingNo, customerMark: h.customerMark }));
              holdMessage = heldMessage(result.held, result.listGeneratedAt!, "这几票没跟着推，还在泰国仓");
              moving = moving.filter((sp: { id: string }) => !heldIds.has(sp.id));
            }
          }
          if (moving.length > 0) {
            const movingIds = moving.map((sp: { id: string }) => sp.id);
            await tx.shipment.updateMany({
              where: { id: { in: movingIds }, companyId: auth.companyId },
              data: { currentStatus: shipmentNextStatus, updatedAt: now },
            });
            const stamp = Date.now();
            const rows = moving.map((sp: { id: string; currentStatus: string }, i: number) => ({
              logId: `sl_ctn_${stamp}_${i}_${rand()}`,
              sp,
              i,
            }));
            await tx.statusLog.createMany({
              data: rows.map(({ logId, sp }: { logId: string; sp: { id: string; currentStatus: string } }) => ({
                id: logId,
                companyId: auth.companyId,
                shipmentId: sp.id,
                operatorId: auth.userId,
                operatorRole: auth.role,
                operatorName: auth.name,
                fromStatus: sp.currentStatus,
                toStatus: shipmentNextStatus,
                remark: body.remark?.trim() || `${CONTAINER_STATUS_LABEL[toStatus] ?? toStatus}`,
                nextStop,
                changedAt: now,
              })),
            });
            await tx.containerPushEntry.createMany({
              data: rows.map(({ logId, sp, i }: { logId: string; sp: { id: string; currentStatus: string }; i: number }) => ({
                id: `cpe_${stamp}_${String(i).padStart(5, "0")}_${rand()}`,
                companyId: auth.companyId,
                batchId,
                shipmentId: sp.id,
                fromStatus: sp.currentStatus,
                toStatus: shipmentNextStatus!,
                statusLogId: logId,
                kind: "push",
              })),
            });
            parentNosToSync = [
              ...new Set(
                moving
                  .filter((sp: { parentTrackingNo: string | null }) => sp.parentTrackingNo)
                  .map((sp: { parentTrackingNo: string | null }) => sp.parentTrackingNo!),
              ),
            ];
          }
          affectedShipmentCount = moving.length;
        }

        await lockAndSyncParents(tx, parentNosToSync, auth.companyId, syncParentStatusFromChildren);
      },
      { timeout: 30000, maxWait: 10000 },
    );
    if (holdLog) logHeldAfterCommit(holdLog, { entry: "柜子推进", operatorId: auth.userId }, "扣下没推，其余照推");
    /* 扣货那句话里写对外显示的号（2026-12-30 没分柜不显示 -1 第二批）：事务已经提交，在外面查家底重拼一遍；
       查不出来照旧是事务里拼的那句（子单号）。heldShipments 照旧给真号（页面只数条数） */
    // 这三个是在事务回调里赋的值，TypeScript 看不到，按声明的类型重新读一遍
    const committedLog = holdLog as GateResult | null;
    const committedHeld = heldShipments as Array<{ trackingNo: string; customerMark: string }>;
    if ((holdMessage as string | null) && committedLog && committedLog.listGeneratedAt && committedHeld.length > 0) {
      const keptIds = new Set(committedHeld.map((h) => h.trackingNo));
      const held = committedLog.held.filter((h) => keptIds.has(h.trackingNo));
      if (held.length > 0) {
        holdMessage = heldMessage(held, committedLog.listGeneratedAt, "这几票没跟着推，还在泰国仓", await heldDisplayNos(prisma, auth.companyId, held));
      }
    }

    ok(res, {
      id: container.id,
      containerNo: container.containerNo,
      fromStatus: container.currentStatus,
      toStatus,
      affectedShipmentCount,
      skippedShipments,
      heldShipments,
      holdMessage,
      holdNotice,
      updatedAt: now.toISOString(),
    });
  });

  /**
   * 撤销这个柜子「上一次状态推进」（员工和管理员都能用）。
   *
   * 2026-08-07 加的。柜子状态原来只能往前推，推错了回不去 ——
   * 真实案例：柜子已开船之后被误推成「延迟运输」，柜里每张运单都被写了一条
   * 「延迟运输」的轨迹，客户看到的就是「运输中」突然变「延迟运输」。
   * 一张张删要开几十次弹窗，所以在柜子这里一次撤掉整批。
   *
   * 怎么认出「上一次那批」：推进时整批日志用的是同一个时间戳（代码里的 now），
   * 并且柜子的 statusDates 里记着每个状态是什么时候推的。
   * 所以「柜里的运单 + changedAt 等于当前状态的时间戳 + toStatus 对得上」就是那一批。
   *
   * 撤完：
   * - 柜子退回上一个状态（按 statusDates 里时间仅次于当前的那个）
   * - 每张运单的当前状态按它自己剩下的最后一条轨迹重算；一条不剩就保持不动
   * - 这次推进顺手写进柜子的开船日期/到港日期，如果就是这次写的，也一并撤掉
   */
  /**
   * 撤销预览（2026-09-17）：点「撤销」之前告诉员工 —— 柜子会退到哪一步、多少票货跟着退、哪几票不动为什么。
   * 跟真撤销用同一份判断（classifyLedgerUndo / legacyUndoPlan），只读不写。
   */
  app.get("/admin/containers/status/undo-preview", async (req, res) => {
    const auth = requireRole(req, res, ["admin", "staff"]);
    if (!auth) return;
    const id = req.query.id?.trim();
    if (!id) {
      fail(res, 400, "BAD_REQUEST", "id is required");
      return;
    }
    const container = await prisma.container.findFirst({
      where: { id, companyId: auth.companyId },
      include: { items: { select: { shipmentId: true } } },
    });
    if (!container) {
      fail(res, 404, "NOT_FOUND", "找不到这个柜子");
      return;
    }
    /* 最近一笔账本只查这一次，整柜拦不拦、走账本还是老柜子都按这一次（2027-01-02 Codex 第 6 轮）：原来整柜先单查一次「有没有账本」、
       后面再查一次最近一笔，两次中间没锁 —— 整柜唯一那笔（同状态续写）正好在这中间被别人撤掉，第二次查到空，整柜就掉进老柜子那条路、
       被撤回「装柜中」（下面注释说的正是要挡的那种）。现在第一次看到有账本就走账本那条路，锁里最近一笔没了照样 409 */
    const latestBatch = await prisma.containerPushBatch.findFirst({
      where: { containerId: container.id, companyId: auth.companyId },
      orderBy: { seq: "desc" },
      include: { entries: true },
    });
    /* 整柜：**只拦没有推进账本的那一步**（2026-09-24 复核调整）。
       整柜的起点「已封柜」是建柜时直接写进去的、没有账本，撤销它会掉进 legacy 分支
       （那条路只删 sl_ctn_ 前缀的轨迹，而整柜起点那条是 sl_fcl_，一条都删不掉）
       → 柜子退回「装柜中」、货还停在「已装柜」，内部和客户看到的对不上。
       但后面那些状态是正常推出来的、**有账本**，撤销走账本路径是安全的 ——
       上一版一刀切全拦，员工推错「已到港」就再也纠正不了了，太狠。 */
    if (container.isFcl && !latestBatch) {
      fail(res, 400, "VALIDATION_ERROR",
        "整柜的「已封柜」是建柜时就定下的，不能在这里撤销；柜子建错了请在「整柜管理」里处理");
      return;
    }
    if (LASTMILE_ONLY_CONTAINER_STATUSES.has(container.currentStatus)) {
      fail(res, 400, "VALIDATION_ERROR", `「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」是尾端派送那边推的，不能在装柜页撤销。要退请到「尾端派送」里操作。`);
      return;
    }
    const inBox = new Set(container.items.map((it) => it.shipmentId));
    if (latestBatch) {
      if (latestBatch.toContainerStatus !== container.currentStatus) {
        fail(res, 409, "VALIDATION_ERROR", "柜子现在的状态跟推进账本对不上，没法撤销，请联系技术处理");
        return;
      }
      const entryShipmentIds = [...new Set(latestBatch.entries.map((e) => e.shipmentId))];
      const ships = await prisma.shipment.findMany({
        where: { id: { in: entryShipmentIds }, companyId: auth.companyId },
        select: { id: true, trackingNo: true, currentStatus: true, parentTrackingNo: true },
      });
      const { reverted, skipped } = classifyLedgerUndo(
        latestBatch.entries,
        inBox,
        new Map(ships.map((s) => [s.id, s])),
        new Map(ships.map((s) => [s.id, s.trackingNo])),
      );
      const crossLedgerPreview = await crossFlowUndoMessageShown(prisma, auth.companyId, container, latestBatch.fromContainerStatus,
        reverted.map((r) => ({ trackingNo: r.trackingNo, parentTrackingNo: r.parentTrackingNo, back: r.from })));
      if (crossLedgerPreview) {
        fail(res, 409, "VALIDATION_ERROR", crossLedgerPreview);
        return;
      }
      // 「不跟着退」那几票带上对外显示的号（2026-12-30 第二批）：确认框里写它，跟装柜管理页面上一样
      const shownKeep = await displayNosForMessage(prisma, auth.companyId, ships);
      ok(res, {
        mode: "ledger",
        currentStatus: container.currentStatus,
        prevStatus: latestBatch.fromContainerStatus,
        revertCount: reverted.filter((r) => r.from !== r.current).length,
        keep: skipped.map((k) => ({ ...k, displayTrackingNo: displayNoOr(shownKeep, k.trackingNo) })),
        // 这次预览认的是哪一笔（2027-01-02，undo-step.ts）：页面真撤时原样带回来，中途别人撤了又推回同一个状态就对不上、不撤
        undoToken: undoStepToken(container, latestBatch.id, null),
      });
      return;
    }
    // 没有账本的老柜子（上线前推的步骤）
    let dates: Record<string, string> = {};
    try { dates = container.statusDates ? JSON.parse(container.statusDates) : {}; } catch { dates = {}; }
    const plan = await legacyUndoPlan(container, dates, auth.companyId);
    if (!plan.prevStatus) {
      fail(res, 400, "VALIDATION_ERROR", `「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」已经是这个柜子流程里的第一步，没有上一步可以退。`);
      return;
    }
    let revertCount = 0;
    const keep: Array<{ trackingNo: string; reason: string }> = [];
    const legacyBacks: Array<{ trackingNo: string; parentTrackingNo: string | null; back: string }> = [];
    let legacyShips: Array<{ trackingNo: string; parentTrackingNo: string | null }> = [];
    // 这一步要撤的那批推进记录（跟整柜撤销锁里删的同一份，撤销记号也算它）
    const pushLogs = await legacyPushLogs(prisma, auth.companyId, plan);
    if (plan.changedAt && plan.shipmentStatusOfThisPush && plan.shipmentIds.length > 0) {
      const before = new Map<string, string>();
      for (const row of pushLogs) if (!before.has(row.shipmentId)) before.set(row.shipmentId, row.fromStatus);
      const ships = await prisma.shipment.findMany({
        where: { id: { in: plan.shipmentIds }, companyId: auth.companyId },
        select: { id: true, trackingNo: true, currentStatus: true, parentTrackingNo: true },
      });
      legacyShips = ships;
      for (const s of ships) {
        if (s.currentStatus !== plan.shipmentStatusOfThisPush) keep.push({ trackingNo: s.trackingNo, reason: `已经是「${shipmentStatusZh(s.currentStatus)}」，不跟着退` });
        else if (!before.has(s.id)) keep.push({ trackingNo: s.trackingNo, reason: "上线前后装进柜的货，没有这一步的推进记录，不跟着退" });
        else {
          legacyBacks.push({ trackingNo: s.trackingNo, parentTrackingNo: s.parentTrackingNo, back: before.get(s.id)! });
          if (before.get(s.id) !== s.currentStatus) revertCount++;
        }
      }
    }
    const crossLegacyPreview = await crossFlowUndoMessageShown(prisma, auth.companyId, container, plan.prevStatus, legacyBacks);
    if (crossLegacyPreview) {
      fail(res, 409, "VALIDATION_ERROR", crossLegacyPreview);
      return;
    }
    // 「不跟着退」那几票带上对外显示的号（2026-12-30 第二批），同上面账本那条
    const shownLegacyKeep = keep.length > 0 ? await displayNosForMessage(prisma, auth.companyId, legacyShips) : new Map<string, string>();
    ok(res, {
      mode: "legacy", currentStatus: container.currentStatus, prevStatus: plan.prevStatus, revertCount,
      keep: keep.map((k) => ({ ...k, displayTrackingNo: displayNoOr(shownLegacyKeep, k.trackingNo) })),
      // 同上面账本那条（2027-01-02）；老柜子连「这次推进是什么时候、退到哪」、这批推进记录、封柜时间一起算（Codex 第 5、6 轮 / dsh 第 6 轮）
      undoToken: undoStepToken(container, null, { ...plan, pushLogs }),
    });
  });

  app.post("/admin/containers/status/undo", async (req, res) => {
    const auth = requireRole(req, res, ["admin", "staff"]);
    if (!auth) return;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) {
      fail(res, 400, "BAD_REQUEST", "id is required");
      return;
    }

    const container = await prisma.container.findFirst({
      where: { id, companyId: auth.companyId },
      include: { items: { select: { shipmentId: true } } },
    });
    if (!container) {
      fail(res, 404, "NOT_FOUND", "找不到这个柜子");
      return;
    }
    /* 最近一笔账本只查这一次，整柜拦不拦、走账本还是老柜子都按这一次（2027-01-02 Codex 第 6 轮）：原来整柜先单查一次「有没有账本」、
       后面再查一次最近一笔，两次中间没锁 —— 整柜唯一那笔（同状态续写）正好在这中间被别人撤掉，第二次查到空，整柜就掉进老柜子那条路、
       被撤回「装柜中」（下面注释说的正是要挡的那种）。现在第一次看到有账本就走账本那条路，锁里最近一笔没了照样 409 */
    const latestBatch = await prisma.containerPushBatch.findFirst({
      where: { containerId: container.id, companyId: auth.companyId },
      orderBy: { seq: "desc" },
    });
    /* 整柜：**只拦没有推进账本的那一步**（2026-09-24 复核调整）。
       整柜的起点「已封柜」是建柜时直接写进去的、没有账本，撤销它会掉进 legacy 分支
       （那条路只删 sl_ctn_ 前缀的轨迹，而整柜起点那条是 sl_fcl_，一条都删不掉）
       → 柜子退回「装柜中」、货还停在「已装柜」，内部和客户看到的对不上。
       但后面那些状态是正常推出来的、**有账本**，撤销走账本路径是安全的 ——
       上一版一刀切全拦，员工推错「已到港」就再也纠正不了了，太狠。 */
    if (container.isFcl && !latestBatch) {
      fail(res, 400, "VALIDATION_ERROR",
        "整柜的「已封柜」是建柜时就定下的，不能在这里撤销；柜子建错了请在「整柜管理」里处理");
      return;
    }

    // 「派送中 / 已签收」归尾端派送推，装柜页不能撤（生产上有柜子停在「已签收」，见 LASTMILE_ONLY_CONTAINER_STATUSES）
    if (LASTMILE_ONLY_CONTAINER_STATUSES.has(container.currentStatus)) {
      fail(
        res,
        400,
        "VALIDATION_ERROR",
        `「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」是尾端派送那边推的，不能在装柜页撤销。要退请到「尾端派送」里操作。`,
      );
      return;
    }

    let dates: Record<string, string> = {};
    try { dates = container.statusDates ? JSON.parse(container.statusDates) : {}; } catch { dates = {}; }

    // 2026-09-17：页面带上它看到的柜子状态，对不上就不撤（页面没刷新连点两次不会多撤一步）
    const expectStatus = typeof body.expectStatus === "string" ? body.expectStatus.trim() : "";
    if (expectStatus && expectStatus !== container.currentStatus) {
      fail(res, 409, "VALIDATION_ERROR", `这个柜子现在是「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」，跟你页面上看到的不一样，可能刚被别人改过。请刷新后再撤销`);
      return;
    }
    /* 2027-01-02（装柜管理撤销 Codex 第 3 轮）：页面带回撤销预览时给的记号（undo-step.ts）。预览之后别人撤了这一步、又推回同一个状态，
       上面的状态核对照样过，撤掉的却是新推的那一笔、退到的也不是确认框里说的那一步 —— 记号对不上就不撤。老页面不带就照旧。
       带了却是空的 / 不是字符串：不当成老页面悄悄放过（Codex 第 5 轮），直接说不对 */
    if (body.undoToken !== undefined && (typeof body.undoToken !== "string" || !body.undoToken.trim())) {
      fail(res, 400, "BAD_REQUEST", "撤销记号不对：请刷新页面后重新点撤销");
      return;
    }
    const undoToken = typeof body.undoToken === "string" ? body.undoToken.trim() : "";

    /**
     * 2026-09-17（推进账本）：有账本就按账本撤 —— 撤掉最近一笔：
     *   · 柜子回到这一笔记下的「推之前的状态」，时间表、开船/到港日期恢复成推之前的样子；
     *   · 这一笔里的货，**还在这个柜里、还停在这一步**的，回到各自记下的状态，只删这些货这一步的轨迹；
     *   · 已经不在柜里、或已经走到别的状态的货不动，它们的轨迹也不删（那是真实发生过的事）。
     * 不再看日期、不再看轨迹记录，所以同一天推几步、日期填倒了、员工删过记录，都不会退错。
     * （最近一笔在上面整柜那句之前就查好了，只查一次）
     */
    if (latestBatch) {
      // 预览认的那一笔得还是最近一笔；锁里下面那句「最近一笔还是 latestBatch」接着核，等于锁里也核过记号
      if (undoToken && undoToken !== undoStepToken(container, latestBatch.id, null)) {
        fail(res, 409, "VALIDATION_ERROR", UNDO_STEP_CHANGED_MESSAGE);
        return;
      }
      const batchResult = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM containers WHERE id = ${container.id} FOR UPDATE`;
        const fresh = await tx.container.findUnique({ where: { id: container.id }, select: { currentStatus: true, transportMode: true } });
        const freshBatch = await tx.containerPushBatch.findFirst({
          where: { containerId: container.id, companyId: auth.companyId },
          orderBy: { seq: "desc" },
          include: { entries: true },
        });
        if (!fresh || !freshBatch || freshBatch.id !== latestBatch.id || fresh.currentStatus !== container.currentStatus) {
          // 409（2027-01-02 Codex 第 5 轮）：跟进门核记号对不上那句一样是「被别人抢先改了」，原来没写默认成了 400
          throw new BusinessError("这个柜刚刚被别人改过，撤销没有执行，请刷新后再看", 409, "VALIDATION_ERROR");
        }
        if (freshBatch.toContainerStatus !== fresh.currentStatus) {
          throw new BusinessError("柜子现在的状态跟推进账本对不上，没有撤销，请联系技术处理", 409, "VALIDATION_ERROR");
        }
        const items = await tx.shipmentContainerItem.findMany({ where: { containerId: container.id }, select: { shipmentId: true } });
        const inBox = new Set(items.map((it: { shipmentId: string }) => it.shipmentId));
        const entryShipmentIds = [...new Set(freshBatch.entries.map((e) => e.shipmentId))];
        const candidateIds = entryShipmentIds.filter((sid) => inBox.has(sid));
        // 空数组时函数内部直接返回；不写成「同一行 if + 锁」，那种写法 test-lock-order 第 7 项不认
        await lockShipmentsChildrenFirst(tx, candidateIds, auth.companyId);
        const ships = candidateIds.length > 0
          ? await tx.shipment.findMany({
              where: { id: { in: candidateIds }, companyId: auth.companyId },
              select: { id: true, trackingNo: true, currentStatus: true, parentTrackingNo: true },
            })
          : [];
        const trackingNoOf = new Map(
          (await tx.shipment.findMany({ where: { id: { in: entryShipmentIds }, companyId: auth.companyId }, select: { id: true, trackingNo: true } }))
            .map((s: { id: string; trackingNo: string }) => [s.id, s.trackingNo]),
        );
        const { reverted, skipped } = classifyLedgerUndo(
          freshBatch.entries,
          inBox,
          new Map(ships.map((s: LedgerShip) => [s.id, s])),
          trackingNoOf,
        );
        const crossLedger = await crossFlowUndoMessageShown(
          tx,
          auth.companyId,
          { transportMode: fresh.transportMode, currentStatus: fresh.currentStatus },
          freshBatch.fromContainerStatus,
          reverted.map((r) => ({ trackingNo: r.trackingNo, parentTrackingNo: r.parentTrackingNo, back: r.from })),
        );
        if (crossLedger) throw new BusinessError(crossLedger, 409, "VALIDATION_ERROR");
        const idsByStatus = new Map<string, string[]>();
        for (const r of reverted) {
          if (r.from === r.current) continue;
          const list = idsByStatus.get(r.from) ?? [];
          list.push(r.id);
          idsByStatus.set(r.from, list);
        }
        let changed = 0;
        for (const [status, ids] of idsByStatus) {
          await tx.shipment.updateMany({ where: { id: { in: ids }, companyId: auth.companyId }, data: { currentStatus: status, updatedAt: new Date() } });
          changed += ids.length;
        }
        const logIds = reverted.map((r) => r.logId).filter((v): v is string => !!v);
        const deletedSnap = logIds.length > 0 ? await tx.statusLog.findMany({ where: { id: { in: logIds }, companyId: auth.companyId } }) : [];
        await archiveUndoneTracking(tx, auth, ships, deletedSnap);
        const del = logIds.length > 0
          ? await tx.statusLog.deleteMany({ where: { id: { in: logIds }, companyId: auth.companyId } })
          : { count: 0 };
        const autoRestored = await autoRestoreDeletedLogs(tx, auth.companyId, { userId: auth.userId, role: auth.role },
          reverted.map((r) => ({ id: r.id, trackingNo: r.trackingNo, status: r.from })), container.containerNo);
        await tx.auditLog.create({
          data: {
            companyId: auth.companyId, actorId: auth.userId, actorRole: auth.role,
            action: "UNDO", resourceType: "Container", resourceId: container.id,
            // undoneLogIds：这一步撤掉的全部记录 id（含员工之前删掉、已经不在的），管理员恢复删过的记录时靠它挡住（restore-log）
            beforeJson: JSON.stringify({ batch: { ...freshBatch, entries: undefined }, entries: freshBatch.entries, deletedLogs: deletedSnap, undoneLogIds: logIds }),
            remark: `撤销柜子 ${container.containerNo} 的「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」`,
          },
        });
        await tx.container.update({
          where: { id: container.id },
          data: {
            currentStatus: freshBatch.fromContainerStatus,
            statusDates: freshBatch.prevStatusDates,
            departureDate: freshBatch.prevDepartureDate,
            ata: freshBatch.prevAta,
            updatedAt: new Date(),
          },
        });
        await tx.containerPushBatch.delete({ where: { id: freshBatch.id } });
        // 柜里这批货的父单都按子单重算一遍（跟老柜子那条路一样）：不只退回的，也包括单独往前走了的 ——
        // 父单是存库的，别处改子单漏了同步时，撤销顺手对齐，不会比原来差
        const parentNos = [...new Set(ships.map((s: LedgerShip) => s.parentTrackingNo).filter((v): v is string => !!v))];
        await lockAndSyncParents(tx, parentNos, auth.companyId, syncParentStatusFromChildren);
        return { prevStatus: freshBatch.fromContainerStatus, deletedLogs: del.count, changed, skipped, restoredLogs: autoRestored };
      });
      logger.warn("撤销柜子状态推进（账本）", {
        操作人: auth.userId, 角色: auth.role, 柜号: container.containerNo,
        撤掉的状态: container.currentStatus, 退回到: batchResult.prevStatus,
        删掉轨迹条数: batchResult.deletedLogs, 退回运单数: batchResult.changed, 没跟着退: batchResult.skipped.length,
      });
      ok(res, {
        id: container.id,
        containerNo: container.containerNo,
        undoneStatus: container.currentStatus,
        currentStatus: batchResult.prevStatus,
        deletedLogs: batchResult.deletedLogs,
        affectedShipmentCount: batchResult.changed,
        skippedShipments: batchResult.skipped,
        restoredLogs: batchResult.restoredLogs,
      });
      return;
    }

    const plan = await legacyUndoPlan(container, dates, auth.companyId);
    const { shipmentStatusOfThisPush, prevStatus } = plan;
    if (!prevStatus) {
      fail(
        res,
        400,
        "VALIDATION_ERROR",
        `「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」已经是这个柜子流程里的第一步，没有上一步可以退。`,
      );
      return;
    }

    /* 没账本的老柜子这一步是哪一步（2027-01-02 Codex 第 3、5 轮，undo-step.ts）：柜子的状态、运输方式、时间表，加上按它们和推进记录算出来的
       「这次推进是什么时候、退到哪」。预览时按同一个口径给了记号，对不上就不撤（老页面不带记号就不比这一句）；锁里下面还会按锁后读到的再算一遍 */
    const stepToken = undoStepToken(container, null, { ...plan, pushLogs: await legacyPushLogs(prisma, auth.companyId, plan) });
    if (undoToken && undoToken !== stepToken) {
      fail(res, 409, "VALIDATION_ERROR", UNDO_STEP_CHANGED_MESSAGE);
      return;
    }

    // 找不到推进时间时（老柜子、且运单那边也没留下轨迹）：这次推进没在运单上留下任何痕迹，
    // 所以只退柜子状态，不去删轨迹、不动运单 —— 见下面 changedAt 为 null 的分支。

    const result = await prisma.$transaction(async (tx) => {
      /**
       * ⚠️ 锁住再复查一遍状态（2026-08-27 补）。
       * 上面「上一步是哪个状态、要删哪批轨迹」全是按事务外面读到的那个 currentStatus 算的。
       * 两个人同时点「撤销」，两边都从同一个状态往回退，就会连退两格并删掉两批轨迹；
       * 一个人撤销、一个人推进撞上，删的还可能是别人刚写的那批。
       */
      await tx.$queryRaw`SELECT id FROM containers WHERE id = ${container.id} FOR UPDATE`;
      const freshContainer = await tx.container.findUnique({
        where: { id: container.id },
        select: { currentStatus: true, transportMode: true, statusDates: true, departureDate: true, ata: true, sealedAt: true },
      });
      if (freshContainer == null) throw new BusinessError("柜子不存在", 404, "NOT_FOUND");
      const nowStatus = freshContainer.currentStatus;
      if (nowStatus !== container.currentStatus) {
        throw new BusinessError(
          `这个柜刚刚被别人改成了「${CONTAINER_STATUS_LABEL[nowStatus] ?? nowStatus}」，撤销没有执行，请刷新后再看`,
          409, "VALIDATION_ERROR", // 被别人抢先改了，跟账本那条一样 409（2027-01-02 Codex 第 5 轮）
        );
      }
      /**
       * ⚠️ 运输方式也要锁后复查（2026-08-31 补，跟「推进」那条对称）。
       * 上面「退到哪一格」是按事务外读到的运输方式算的：flowOf 按它选流程、
       * neverGuessOf 按它取「不许猜」名单。撤销和改运输方式撞车时，
       * prevStatus 可能是按旧运输方式的名单算出来的。
       * 影响比推进那边小（撤销本来就会两条流程都找、statusDates 命中时不看运输方式），
       * 但同一类口子按 CLAUDE.md 第 29 条要一起堵上。
       */
      if (freshContainer.transportMode !== container.transportMode) {
        throw new BusinessError(
          "这个柜刚刚被别人改了运输方式，撤销没有执行，请刷新后再试",
          409, "VALIDATION_ERROR", // 同上（2027-01-02）
        );
      }
      /* 本次请求自己前后对得上（2027-01-02 Codex 第 5 轮，不管页面带没带记号）：上面在事务外算的「撤哪一批、退到哪」，
         到这里加上锁之间可能已经变了 ——
           · 别人推了一笔（哪怕是同状态续写、日期填得一模一样）：老柜子推一次就有账本了，再按老柜子的算法撤，柜子和账本会记成两个状态；
           · 别人删了一条重复的推进记录（删轨迹锁的是运单、不锁柜子）：「这次推进是什么时候」跟着变，撤的就成了另一批记录。
         所以：有账本了就不撤；再锁住柜里的运单（删轨迹那边锁的也是运单，锁住以后它插不进来），按锁后读到的柜里货、时间表、推进记录重算一遍，
         算出来的记号跟进门时算的（页面带了记号的话也就是预览时那个）不一样就不撤 */
      const batchNow = await tx.containerPushBatch.findFirst({
        where: { containerId: container.id, companyId: auth.companyId },
        select: { id: true },
      });
      if (batchNow) throw new BusinessError(UNDO_STEP_CHANGED_MESSAGE, 409, "VALIDATION_ERROR");
      const freshItems = await tx.shipmentContainerItem.findMany({ where: { containerId: container.id }, select: { shipmentId: true } });
      /**
       * ⚠️⚠️ **先按 id 排序把这批运单全锁住，再动它们**（2026-08-29 补）。
       *
       * 原来这里一把运单锁都没有，直接 deleteMany 轨迹 + updateMany 运单 ——
       * updateMany 的行锁是 Postgres **按扫描顺序**取的，方向不固定，
       * 而「推进柜子状态」那条路是 `[...ids].sort()` 逐个锁的（本文件 ~429 行）。
       * 一边有序、一边随机，两个柜共用同一批运单（分柜后很常见）时会反向等待。
       *
       * 排序之外还有一个理由：下面「读这次推进记录里的来路和运单现在的状态、再改状态」是**先读后写**，
       * 不锁的话，读完到写之间别人插一条轨迹，这里就会拿旧的算、把新的盖掉。
       * 2027-01-02：挪到重算计划之前（见上面），锁的是锁后读到的柜里货。
       */
      // 走共用函数，理由同上（推进那条）
      try {
        await lockShipmentsChildrenFirst(tx, freshItems.map((it: { shipmentId: string }) => it.shipmentId), auth.companyId);
      } catch (e) {
        // 读完柜里货、还没锁上那一下，某票货没了（刚被别人删单 / 卸柜）：柜子的记录变了，按那句说、不撤（Codex 第 6 轮：原来会报「运单不存在」404）
        if (e instanceof ShipmentsNotFoundError) throw new BusinessError(UNDO_STEP_CHANGED_MESSAGE, 409, "VALIDATION_ERROR");
        throw e;
      }
      let freshDates: Record<string, string> = {};
      try { freshDates = freshContainer.statusDates ? JSON.parse(freshContainer.statusDates) : {}; } catch { freshDates = {}; }
      const freshPlan = await legacyUndoPlan({ currentStatus: nowStatus, transportMode: freshContainer.transportMode, items: freshItems }, freshDates, auth.companyId, tx);
      // 这一步要撤的那批推进记录（运单已经锁住，删轨迹插不进来）：下面删的、退的就是这一批，记号也算它（dsh 第 6 轮）
      const freshPushLogs = await legacyPushLogs(tx, auth.companyId, freshPlan);
      const freshToken = undoStepToken(
        { id: container.id, currentStatus: nowStatus, transportMode: freshContainer.transportMode, statusDates: freshContainer.statusDates, sealedAt: freshContainer.sealedAt },
        null, { ...freshPlan, pushLogs: freshPushLogs });
      if (freshToken !== stepToken) throw new BusinessError(UNDO_STEP_CHANGED_MESSAGE, 409, "VALIDATION_ERROR");
      // 下面都按锁后读到的来（记号一样 = 状态、时间表、封柜时间、推进时间、退到哪、这批推进记录都跟进门时一样；柜里货按锁后读到的）
      const { shipmentIds, changedAt } = freshPlan;

      {
        const crossBox = crossFlowUndoMessage({ transportMode: freshContainer.transportMode, currentStatus: nowStatus }, prevStatus, []);
        if (crossBox) throw new BusinessError(crossBox, 409, "VALIDATION_ERROR");
      }
      let deletedLogs = 0;
      let affectedShipments = 0;
      const undoneLogIds: string[] = [];

      if (changedAt && shipmentStatusOfThisPush && shipmentIds.length > 0) {
        // 这批运单上面已经锁住了（2026-08-29 那条理由见上面；2027-01-02 挪上去的）
        /**
         * ⚠️⚠️ 每张运单退回「这次推进之前的状态」= 这次推进写的那条轨迹里的 fromStatus（2026-09-17 改）。
         *
         * 原来是删完轨迹后「按剩下的最后一条（按显示时间）重算」。但记录时间很多是补的：
         * 9-15 那种「卸柜后重新装柜、再按过去的日期补推状态」的柜子，「装入柜子」那条是真实时间，
         * 比补推的「已到港 9-13」「清关中 9-14」都晚 —— 撤一步「清关中」，柜子退到已到港，
         * 运单却被算成「已装柜」（测试库按 9-15 操作实测复现）。推进时写的那条轨迹本来就记着
         * 推进前的状态（fromStatus，锁后读的），直接用它，不用去猜哪条是「最后一条」。
         *
         * ⚠️ 只退**现在还停在这次推进状态**的运单（锁内重读，CLAUDE.md 第 28 条）：
         *   · 推进之后单独往前走了的（比如尾端派送、签收）不跟着退，原来按「最后一条」算也是不退；
         *   · 没有这次推进记录的（后来才装进柜的，状态是装柜时按柜子补的）不动，跟原来一样。
         * 同一票有多条匹配（同一天同一状态推过两次）取最早写的那条 —— 那才是第一次推进之前的状态。
         */
        // 删的就是上面算记号用的那一批（legacyPushLogs：柜里货 + 这次推进时间 + 推到的状态 + 只认柜子推进自己写的 sl_ctn_），按 id 删（2027-01-02）
        const pushLogs = freshPushLogs;
        const del = pushLogs.length > 0
          ? await tx.statusLog.deleteMany({ where: { id: { in: pushLogs.map((l) => l.id) }, companyId: auth.companyId } })
          : { count: 0 };
        deletedLogs = del.count;
        undoneLogIds.push(...pushLogs.map((l) => l.id));
        // 员工之前删掉的、本来也是这次推进写的记录（比如重复的「已封柜」）也算撤掉了，记进撤销日志（跟账本那条路一样）
        {
          const idSet = new Set(shipmentIds);
          const deletedAudits = (await findDeletedLogAudits(tx, auth.companyId, shipmentIds))
            .filter((a) => a.resourceId.startsWith(PUSH_LOG_PREFIX));
          for (const a of deletedAudits) {
            let b: any;
            try { b = JSON.parse(a.beforeJson ?? "{}"); } catch { continue; }
            if (idSet.has(b.shipmentId) && String(b.id ?? "").startsWith(PUSH_LOG_PREFIX) && b.toStatus === shipmentStatusOfThisPush && new Date(b.changedAt).getTime() === changedAt.getTime()) {
              undoneLogIds.push(String(b.id));
            }
          }
        }

        const beforeThisPush = new Map<string, string>();
        for (const row of pushLogs) {
          if (!beforeThisPush.has(row.shipmentId)) beforeThisPush.set(row.shipmentId, row.fromStatus);
        }
        const lockedShipments = await tx.shipment.findMany({
          where: { id: { in: [...beforeThisPush.keys()] }, companyId: auth.companyId },
          select: { id: true, trackingNo: true, currentStatus: true, parentTrackingNo: true },
        });
        await archiveUndoneTracking(tx, auth, lockedShipments, pushLogs);
        const legacyReverted: Array<{ id: string; trackingNo: string; status: string }> = [];

        // 按状态分组批量更新，避免几十张运单发几十条 update
        const idsByStatus = new Map<string, string[]>();
        for (const s of lockedShipments) {
          if (s.currentStatus !== shipmentStatusOfThisPush) continue;
          const back = beforeThisPush.get(s.id)!;
          legacyReverted.push({ id: s.id, trackingNo: s.trackingNo, status: back });
          if (back === s.currentStatus) continue; // 推之前就是这个状态（比如已装柜→已封柜），不算退回
          const list = idsByStatus.get(back) ?? [];
          list.push(s.id);
          idsByStatus.set(back, list);
        }
        // 还没改任何货：对不上就整个撤销回滚（上面删掉的推进记录也跟着回来）
        const parentNoOf = new Map(lockedShipments.map((s: { id: string; parentTrackingNo: string | null }) => [s.id, s.parentTrackingNo]));
        const crossShips = await crossFlowUndoMessageShown(
          tx,
          auth.companyId,
          { transportMode: freshContainer.transportMode, currentStatus: nowStatus },
          null,
          legacyReverted.map((r) => ({ trackingNo: r.trackingNo, parentTrackingNo: parentNoOf.get(r.id) ?? null, back: r.status })),
        );
        if (crossShips) throw new BusinessError(crossShips, 409, "VALIDATION_ERROR");
        for (const [status, ids] of idsByStatus) {
          await tx.shipment.updateMany({
            where: { id: { in: ids }, companyId: auth.companyId },
            data: { currentStatus: status, updatedAt: new Date() },
          });
          affectedShipments += ids.length;
        }
        await autoRestoreDeletedLogs(tx, auth.companyId, { userId: auth.userId, role: auth.role }, legacyReverted, container.containerNo);

        // 父运单当初是跟着一起改的，这里也要跟着退（2026-08-22 改成统一推算）
        //
        // ⚠️ 原来是拿一个 Map<父单号, 状态> 收集，同一个父单下有多个子单时，
        //    **循环里后一个子单会覆盖前一个**，最后把「最后那个子单的状态」写给父单 ——
        //    典型的「最后写入者赢」，父单可能被退到一个跟实际不符的状态。
        //    现在只收集父单号，逐个按**全部子单**重算。
        const kids = await tx.shipment.findMany({
          where: { id: { in: shipmentIds }, companyId: auth.companyId },
          select: { id: true, parentTrackingNo: true },
        });
        /**
         * ⚠️ **必须排序**（2026-08-29 补）—— 「推进柜子状态」那条路是
         * `[...parentNosToSync].sort()`（本文件 ~490 行），这里原来没排。
         * 两个柜子同时撤销、且涉及同一批父单时，一边 A→B、一边 B→A，
         * 反向等待就是死锁。同一个规矩两处写法必须一样。
         */
        const parentNos = [...new Set(kids.map((k) => k.parentTrackingNo).filter((v): v is string => !!v))];
        /**
         * ⚠️ 先按 **id** 把这批父单一次性锁完，再逐个同步（2026-08-29 补）。
         * 不能直接 `for (const no of [...nos].sort())` —— 那是按**运单号**排，
         * 而 lockShipmentsChildrenFirst 的父单层按 **id** 排，两把钥匙不一样，
         * 同一对父单从不同路径进来会锁反。测试库里 id 顺序和运单号顺序
         * 相反的父单对有 41 对。
         * 下面循环里 syncParentStatusFromChildren 内部还会再锁一次，
         * 同一事务重锁是免费的，不用去删。
         */
        await lockAndSyncParents(tx, parentNos, auth.companyId, syncParentStatusFromChildren);
      }

      // 时间表、开船 / 到港日期按锁后读到的改（2027-01-02：原来拿事务外那份，这期间别人改过就盖回去了）
      delete freshDates[container.currentStatus];
      const containerUpdate: Prisma.ContainerUpdateInput = {
        currentStatus: prevStatus!,
        statusDates: JSON.stringify(freshDates),
        updatedAt: new Date(),
      };
      // 开船/到港日期如果就是这次推进写进去的，一并撤掉
      // （changedAt 为 null 表示找不到这次推进的时间，那就不敢认这个日期是它写的，不动）
      if (changedAt && container.currentStatus === "IN_TRANSIT" && freshContainer.departureDate
          && freshContainer.departureDate.getTime() === changedAt.getTime()) {
        containerUpdate.departureDate = null;
      }
      if (changedAt && container.currentStatus === "ARRIVED" && freshContainer.ata
          && freshContainer.ata.getTime() === changedAt.getTime()) {
        containerUpdate.ata = null;
      }
      await tx.container.update({ where: { id: container.id }, data: containerUpdate });
      await tx.auditLog.create({
        data: {
          companyId: auth.companyId, actorId: auth.userId, actorRole: auth.role,
          action: "UNDO", resourceType: "Container", resourceId: container.id,
          beforeJson: JSON.stringify({ legacy: true, from: container.currentStatus, to: prevStatus, deletedLogs, undoneLogIds }),
          remark: `撤销柜子 ${container.containerNo} 的「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」（没有推进账本的老柜子）`,
        },
      });

      return { deletedLogs, affectedShipments };
    });

    logger.warn("撤销柜子状态推进", {
      操作人: auth.userId,
      角色: auth.role,
      柜号: container.containerNo,
      撤掉的状态: container.currentStatus,
      退回到: prevStatus,
      删掉轨迹条数: result.deletedLogs,
      涉及运单数: result.affectedShipments,
    });

    ok(res, {
      id: container.id,
      containerNo: container.containerNo,
      undoneStatus: container.currentStatus,
      currentStatus: prevStatus,
      deletedLogs: result.deletedLogs,
      affectedShipmentCount: result.affectedShipments,
    });
  });

  /**
   * ⚠️ 这里原来还有两条管理员装柜/卸柜接口（POST / DELETE /admin/containers/load），
   * 2026-08-31 删掉了。它们是装柜页改走 /staff/loading-manifests 之前留下的老路，
   * 前端早就没有任何地方调它们（grep 全仓库确认过）：
   *   · 装的那条不认父子单关系 —— 正规流程禁止把子单再装柜，它不管；
   *   · 卸的那条直接把装柜记录一删了事：不把件数/方数/重量还给父单、
   *     不把子单退回原状态 —— 正是「删除柜子」2026-08-29 刚修过的那个
   *     「子单变孤儿、父单数字永远回不来」的病，这里还留着一个没修的入口。
   * 按 CLAUDE.md 第 35 条「给旧代码打补丁前，先问它该不该活着」：该下线的直接下线。
   * 以后要卸柜，走 shipments/unload-item.ts 那份统一实现（unloadItemFully 一家）。
   */

  // ============ 管理员删除柜子 ============
  app.delete("/admin/containers", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;

    const id = req.query.id?.trim();
    const internalCorrection = isCorrection(req.query.reason);
    if (!id) {
      fail(res, 400, "BAD_REQUEST", "id is required");
      return;
    }

    const container = await prisma.container.findFirst({
      where: { id, companyId: auth.companyId },
      select: { id: true, currentStatus: true, isFcl: true },
    });
    if (!container) {
      fail(res, 404, "NOT_FOUND", "container not found");
      return;
    }
    /* 整柜不许从这里删（2026-09-23 第 2 轮复核抓到）：删柜会把柜内的货全卸下来，
       整柜那张单被写成「已入库」+ 一条「退回国内仓」的假轨迹；柜内记录一删，
       这张单就不再算整柜，转头冒进客户「我的运单」和预报单里，
       跟老板「整柜的货不走仓库收货流程」正面冲突。 */
    if (container.isFcl) {
      fail(res, 400, "VALIDATION_ERROR", FCL_BLOCKED_MESSAGE);
      return;
    }
    if (container.currentStatus !== "LOADING") {
      fail(res, 400, "VALIDATION_ERROR", "只能删除装柜中状态的柜子");
      return;
    }

    await prisma.$transaction(async (tx) => {
      /**
       * ⚠️ 锁住再复查一遍状态（2026-08-27 补）。上面那道「只能删装柜中的柜」在事务外面：
       * 另一个人正好在这一刻把柜封了/发运了，这边照样把整个柜连同装柜记录删掉 ——
       * 已经在路上的柜凭空消失，运单也从柜里掉出来了。
       */
      await tx.$queryRaw`SELECT id FROM containers WHERE id = ${id} FOR UPDATE`;
      const nowStatus = (
        await tx.container.findUnique({ where: { id }, select: { currentStatus: true } })
      )?.currentStatus;
      if (nowStatus == null) throw new BusinessError("柜子不存在", 404, "NOT_FOUND");
      if (nowStatus !== "LOADING") {
        throw new BusinessError(
          `这个柜刚刚被推到了「${CONTAINER_STATUS_LABEL[nowStatus] ?? nowStatus}」，已经不能删了，请刷新后再看`,
        );
      }

      /**
       * ⚠️⚠️ **删柜子之前必须把柜里的货一条条卸下来**（2026-08-29 补）。
       *
       * 原来这里只是 `deleteMany` 柜内记录 —— **子单原样留着**：
       *   · 子单变成孤儿：状态还写着「已装柜」，却不属于任何柜子
       *   · 父单被扣走的件数/方数/重量**永远回不来**（父单永远 0 件 0 方 0 公斤）
       * 而「建错柜子删掉重来」是员工很日常的动作，删除按钮就在卸柜按钮旁边，
       * 确认框还只说「此操作不可恢复」，根本没提会把货的数字弄没。
       *
       * 现在走跟「卸柜」同一份实现（shipments/unload-item.ts），
       * 一份代码两处调用 —— 这个项目里「N 个入口只修了 M 个」已经犯过五六次。
       */
      await unloadAllItemsOfContainer(tx, id, auth.companyId, { internalCorrection, userId: auth.userId, role: auth.role, name: auth.name }, req.query.cargoRevision);
      await tx.container.delete({ where: { id } });
    },
    /* 事务时长随柜里票数涨（每票十几条 SQL；9-29 起先把整柜运单锁齐、每票还要查父运单有没有排派送），
       Prisma 默认只给 5 秒，大柜子会超时变成「服务器繁忙」、删不掉（dsh 第三轮复核实测）。
       跟推进柜子状态、建派送单那两个事务一样给 30 秒。 */
    { timeout: 30000, maxWait: 10000 });

    ok(res, { deleted: true, id });
  });

  // ============ 客户追踪：根据运单 ID 查看完整的"出柜"信息 ============
  // 返回：运单基础信息 + 所属的所有柜子 + 状态时间线
  app.get("/client/shipments/track", async (req, res) => {
    const auth = requireRole(req, res, ["client", "staff", "admin"]);
    if (!auth) return;

    const shipmentId = req.query.shipmentId?.trim();
    const trackingNo = req.query.trackingNo?.trim();
    if (!shipmentId && !trackingNo) {
      fail(res, 400, "BAD_REQUEST", "shipmentId or trackingNo is required");
      return;
    }

    const shipment = await prisma.shipment.findFirst({
      where: shipmentId
        ? { id: shipmentId, companyId: auth.companyId }
        : { trackingNo, companyId: auth.companyId },
      include: {
        order: {
          select: {
            id: true,
            orderNo: true,
            itemName: true,
            clientId: true,
            receiverNameTh: true,
            receiverAddressTh: true,
            cargoType: true,
            transportMode: true,
            products: {
              select: { itemName: true, packageCount: true },
              orderBy: { sortOrder: "asc" },
            },
          },
        },
        containerItems: {
          include: {
            container: true,
          },
        },
        statusLogs: {
          orderBy: { changedAt: "asc" },
        },
      },
    });

    if (!shipment) {
      fail(res, 404, "NOT_FOUND", "shipment not found");
      return;
    }

    // 客户角色：只能看自己的货
    if (auth.role === "client" && shipment.order?.clientId !== auth.userId) {
      fail(res, 403, "FORBIDDEN", "this shipment does not belong to you");
      return;
    }

    const totalVolume = shipment.volumeM3 ? decToNumber(shipment.volumeM3) : 0;

    // 签收图多张（2026-12-24）起不再把图塞进轨迹返回（客户弹窗每 10 秒刷新一次），只给编号 signPhotos，
    // 图走下面 /client/shipments/sign-photo 单张取 —— 所以这里明着写 select，不读图片那一列
    const LASTMILE_TRACK_SELECT = {
      id: true, carrierName: true, driverName: true, licensePlate: true, phoneNumber: true, status: true,
    } as const;
    const lastmileOrder = await prisma.adminLastmileOrder.findFirst({
      where: { shipmentId: shipment.id },
      orderBy: { updatedAt: "desc" },
      select: LASTMILE_TRACK_SELECT,
    });

    const childShipments = shipment.parentTrackingNo
      ? []
      : await prisma.shipment.findMany({
          // 客户：子单也叠「是自己的单」（2026-12-24 签收图多张 Codex 审查第 1 轮：历史脏数据里挂在别家订单上的子单，
          // 原来会连轨迹带签收图编号一起给到父单的客户；代理那边 9-16 就这么加固了）。员工 / 管理员照旧看全部子单
          where: {
            parentTrackingNo: shipment.trackingNo,
            companyId: auth.companyId,
            ...(auth.role === "client" ? { order: { clientId: auth.userId } } : {}),
          },
          include: {
            statusLogs: { orderBy: { changedAt: "asc" } },
            // 子单装在哪个柜：抹备注里的柜号要用（2026-09-28）；「装柜时间」那块也从这里来（2026-10-18，见 track-containers.ts）
            containerItems: { include: { container: true } },
          },
          orderBy: { trackingNo: "asc" },
        });

    /* 这票货装过的柜 = 父单自己的 + 全部子单的，同一个柜只算一次（2026-10-18 全系统审查 A-P2-3 / B-P2-3）：
       现在装柜都先拆子单、柜里记的是子单，原来只看父单自己的柜 —— 点父单看轨迹，「装柜时间」那块永远是空的 */
    const familyItems = familyContainers(
      [...shipment.containerItems, ...childShipments.flatMap((cs) => cs.containerItems)],
      decToNumber,
    );
    const totalLoaded = familyItems.reduce((sum, it) => sum + it.loadedVolumeM3, 0);
    const isSplit = familyItems.length > 1;

    /**
     * 派送单挂在哪张单上就在哪张单上查（2026-09-28 审查修复 #3）：
     * 尾端派送是按**子单**开的（CLAUDE.md #14），原来这里只查父单自己的派送单，
     * 客户从「我的运单」点父单看轨迹，派送信息（司机 / 车牌 / 电话 / 签收照）永远是空的 ——
     * 线上 1477 张派送单里 1440 张挂在子单上。现在子单各自带自己的 lastmile，弹窗按页签显示。
     */
    const childLastmileRows = childShipments.length > 0
      ? await prisma.adminLastmileOrder.findMany({
          where: { shipmentId: { in: childShipments.map((cs) => cs.id) } },
          orderBy: { updatedAt: "desc" },
          // 只要下面 formatLastmile 用到的几列（上线自检也要求列表查询明着写 select，2026-09-28 分支审查）
          select: { shipmentId: true, ...LASTMILE_TRACK_SELECT },
        })
      : [];
    const childLastmileByShipment = new Map<string, (typeof childLastmileRows)[number]>();
    for (const row of childLastmileRows) {
      if (!childLastmileByShipment.has(row.shipmentId)) childLastmileByShipment.set(row.shipmentId, row);
    }
    // 弹窗上显示的那几张派送单（父单自己的 + 每张子单最新那张）的签收图编号：第一张在前，补传的按先后
    const signPhotoRefs = await signPhotoRefsFor(prisma, auth.companyId, [
      ...(lastmileOrder ? [lastmileOrder] : []),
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

    const isClient = auth.role === "client";
    /**
     * 这票货（父单 + 子单）真实装过的柜号，按号精确抹（2026-09-28 审查修复 #2）。
     * 整柜那边 9-24 已经这么做了；普通运单这条路一直只认「装入柜子 X」两种固定写法，
     * 员工推状态时手写「柜号 MEDU1234567 已开船」原样发给客户。
     */
    const familyContainerNos = [
      ...shipment.containerItems.map((it) => it.container.containerNo),
      ...childShipments.flatMap((cs) => cs.containerItems.map((it) => it.container.containerNo)),
    ];

    /**
     * 装柜时写的日志内容是「装入柜子 <柜号>（分装 N件）」，柜号就藏在正文里。
     * 客户端本来就不允许看柜号（containers、batchNo 都对客户屏蔽过），
     * 所以这里要把正文里的柜号一并抹掉，只保留「已装柜」和分装件数。
     *
     * 2026-08-11：抽到 core/client-privacy.ts，免登录查轨迹那边共用同一份，
     * 别再各写各的（CLAUDE.md 第 20 条）。
     */
    // 客户看的再加上本公司全部柜号（2026-09-28 Codex 复核：卸柜后原来那个柜号就不在这票货的名单里了）
    const maskContainerNos = isClient
      ? await companyContainerNosForMasking(auth.companyId, [auth.userId], familyContainerNos)
      : familyContainerNos;
    const sanitizeRemark = (remark: string): string =>
      sanitizeRemarkForClient(remark, isClient, maskContainerNos);

    type TrackLog = { internalCorrection: boolean; id: string; fromStatus: string; toStatus: string; remark: string | null; nextStop?: string | null; changedAt: Date; operatorId: string; operatorRole: string; operatorName: string | null };
    /**
     * 显示当前状态的最后一条不给删（2026-09-17 老板拍板，删除只删记录不改状态）。
     * 按每票货自己的当前状态、自己的记录算 —— 父单页签里混着子单的记录，子单那条看子单的状态。
     * 跟删除接口共用 deleteBlockedReasonOf（managed-lastmile-log.ts），两边口径必须一样。
     */
    const sameStatusCountOf = (logs: TrackLog[], currentStatus: string): number =>
      logs.filter((l) => l.toStatus === currentStatus).length;
    const mapLog = (
      log: TrackLog | CustomerEvent,
      trackingNo: string,
      owner: { currentStatus: string; sameStatusCount: number; hasTransferHistory: boolean },
    ) => {
      const fields = {
        trackingNo,
        fromStatus: log.fromStatus,
        toStatus: log.toStatus,
        remark: sanitizeRemark(log.remark ?? ""),
        // 「下一站【泰国边境】」，客户看得到货接下来去哪；老轨迹没有这个字段就不显示。
        // 这一格员工也是随手写的，柜号照样按号抹（2026-09-28，同 #2；整柜那边 9-24 起就抹了这一格）
        nextStop: sanitizeRemark(log.nextStop ?? ""),
        changedAt: log.changedAt.toISOString(),
      };
      // 客户只拿脱敏后的展示列，内部的删除资格和操作人处理只读原始日志。
      if (isClient || !("id" in log)) return { ...fields, id: "", canDelete: false };
      // 派送业务的记录本来就不给删，而且推错了要去尾端派送撤，不能提示去装柜管理 —— 不标
      const managed = isManagedLastmileLog(log);
      const isCurrentStatus = !managed && isCurrentStatusLog(log, owner.currentStatus, owner.sameStatusCount);
      // 为什么不能删（2026-09-17）：lastmile 派送记录 / containerPush 柜子推进改了状态的记录 / currentStatus 当前状态最后一条
      const deleteBlockedReason = deleteBlockedReasonOf(log, owner.currentStatus, owner.sameStatusCount, owner.hasTransferHistory);
      return hideOperatorIdentity({
        ...fields,
        id: log.id,
        canDelete: deleteBlockedReason === null,
        isCurrentStatus, deleteBlockedReason, internalCorrection: log.internalCorrection,
        /**
         * 操作人是内部信息：只有超级管理员拿得到（2026-09-15 老板拍板，员工也不行）。
         * 原来只对客户清空，员工照样拿到名字、轨迹弹窗也显示。
         * 现在非管理员连这两个字段都不下发（hideOperatorIdentity 整个删掉，不是清成空串）。
         * ⚠️ 上面的 id / canDelete / isCurrentStatus 不是操作人身份，员工删「写错的一条」要靠它，别一起摘。
         */
        operatorRole: log.operatorRole,
        // 客户自己操作的那步（下预报单）显示唛头，不显示客户名字（2026-09-19）
        operatorName: operatorNameForDisplay(log),
      }, auth.role);
    };
    const ownerOf = (s: { currentStatus: string; statusLogs: TrackLog[] }) => ({
      currentStatus: s.currentStatus,
      sameStatusCount: sameStatusCountOf(s.statusLogs, s.currentStatus),
      hasTransferHistory: s.statusLogs.some(l => l.toStatus === "originTransferPending"),
    });
    const parentOwner = ownerOf(shipment);

    // 父运单的轨迹 = 自己的记录 + 所有子运单的记录，按时间升序合并。
    // 拆柜后的操作只会记在子单上（同步父单状态时并不写日志），不合并的话
    // 父单标签会出现「当前状态：已签收 / 暂无物流轨迹」这种自相矛盾的显示。
    // 每条都带上来源单号，前端据此标注是哪一件货。
    // 客户端的合并/隐藏只影响本次响应。内部计数、删轨迹判断、撤销账本仍读原始记录。
    const displayLogs = (logs: typeof shipment.statusLogs) => isClient ? customerTimeline(logs) : logs;
    const mergedTimeline = [
      ...displayLogs(shipment.statusLogs).map((log) => mapLog(log, shipment.trackingNo, parentOwner)),
      ...childShipments.flatMap((cs) => {
        const owner = ownerOf(cs);
        return displayLogs(cs.statusLogs).map((log) => mapLog(log, cs.trackingNo, owner));
      }),
    ].sort((a, b) => a.changedAt.localeCompare(b.changedAt));

    // 删除子单前保留下来的明细单独显示；同一子单号可能被重用，不能把旧数据合回当前子单。
    const corrections = !isClient && !shipment.parentTrackingNo
      ? (await prisma.auditLog.findMany({
          where: { companyId: auth.companyId, resourceType: "Shipment", resourceId: shipment.id, action: "CORRECTION" },
          select: { beforeJson: true, createdAt: true }, orderBy: { createdAt: "desc" },
        })).flatMap(archivedCorrection)
      : [];
    // 对外显示哪个号（2026-12-26，规矩见 packages/shared-types/display-tracking-no.ts）：
    // 没分柜的子单显示原单号，弹窗据此把「原单」「-1」两个页签合成一页。只给人看，页签切换、取图照旧认 trackingNo
    const displayFamilies = await loadDisplayFamilies(prisma, auth.companyId, [shipment.parentTrackingNo ?? shipment.trackingNo]);
    ok(res, {
      ...(corrections.length ? { corrections } : {}),
      /** 前端据此决定要不要显示操作人等内部信息 */
      viewerRole: auth.role,
      trackingNo: shipment.trackingNo,
      displayTrackingNo: displayNoFrom(displayFamilies, shipment),
      /* 打开的这张是不是子单（2026-12-30 没分柜不显示 -1 第二批）：员工从装柜管理 / 尾端派送按子单号打开真分柜的子单时，
         弹窗别写「分装：0个子单」。只给个是不是，不给原单号（挂错订单的脏子单会把别的客户的原单号露出去，第一批规矩④） */
      isChild: !!shipment.parentTrackingNo,
      orderId: shipment.order?.id ?? null,
      orderNo: shipment.order?.orderNo ?? null,
      // 品名空串（待入库还没填，订单那一列不许空）当没有：弹窗显示「品名：—」不是空白（F10）
      itemName: shipment.order?.itemName || null,
      products: shipment.order?.products?.map(p => ({ itemName: p.itemName, packageCount: p.packageCount })) ?? [],
      // 产品行「×16袋 / ×16箱」的单位（2026-10-08：原来弹窗写死「箱」，袋装的单跟客户列表对不上）。
      // 取运单自己那一列（include 已经带着，建单 / 改单两边一起写），不往订单的 select 里加字段
      packageUnit: shipment.packageUnit ?? null,
      cargoType: shipment.order?.cargoType ?? null,
      currentStatus: shipment.currentStatus,
      // 子单进度不一样时，弹窗头部也补一句「（部分已放行）」——跟三端列表同一份算法（2026-09-16）
      partialAhead: partialAheadStatus(
        shipment.currentStatus,
        childShipments.map((cs) => cs.currentStatus),
        shipment.packageCount,
        // 老数据运单自己没填运输方式时按订单的（跟四个列表同口径，Codex 第二批复核 P2-1）
        shipment.transportMode ?? shipment.order?.transportMode,
      ) ?? undefined,
      currentLocation: shipment.currentLocation ?? undefined,
      receiverNameTh: shipment.order?.receiverNameTh ?? null,
      receiverAddressTh: shipment.order?.receiverAddressTh ?? null,
      totalVolumeM3: totalVolume,
      totalLoadedM3: Number(totalLoaded.toFixed(3)),
      isSplit,
      splitCount: familyItems.length,
      // 所属的所有柜子（父单 + 子单，拆柜情况下会有多个）— 客户端不给柜号
      containers: auth.role === "client"
        ? familyItems.map((it) => ({
            loadingDate: it.container.loadingDate?.toISOString() ?? null,
            departureDate: it.container.departureDate?.toISOString() ?? null,
            ata: it.container.ata?.toISOString() ?? null,
            customsClearedAt: customsClearedAtOf(it.container),
            containerStatus: it.container.currentStatus,
          }))
        : familyItems.map((it) => ({
          containerId: it.containerId,
          containerNo: it.container.containerNo,
          containerType: it.container.containerType,
          carrierName: it.container.carrierName ?? null,
          loadedVolumeM3: Number(it.loadedVolumeM3.toFixed(3)),
          loadedPieceCount: it.loadedPieceCount,
          containerStatus: it.container.currentStatus,
          containerStatusLabel:
            CONTAINER_STATUS_LABEL[it.container.currentStatus] ?? it.container.currentStatus,
          loadingDate: it.container.loadingDate?.toISOString() ?? null,
          departureDate: it.container.departureDate?.toISOString() ?? null,
          eta: it.container.eta?.toISOString() ?? null,
          ata: it.container.ata?.toISOString() ?? null,
          customsClearedAt: customsClearedAtOf(it.container),
        })),
      // 状态时间线（父单为合并后的完整链路，子单为自身记录）
      timeline: mergedTimeline,
      // 子单信息（分柜后运单才有）
      // 子单信息
      children: childShipments.length > 0
        ? childShipments.map((cs) => ({
            trackingNo: cs.trackingNo,
            displayTrackingNo: displayNoFrom(displayFamilies, cs),
            batchNo: auth.role === "client" ? null : cs.batchNo,
            // 子单和父单是同一张订单的货，品名把订单全部产品名带上（2026-09-10 Codex 复核 P1：
            // 子单自己的 itemName 要么只有第一个产品名、要么是空的，轨迹弹窗子单页签会显示「鞋」或「—」）
            itemName: productNamesLabel(shipment.order?.products, cs.itemName) || null,
            packageCount: cs.packageCount,
            currentStatus: cs.currentStatus,
            timeline: (() => {
              const owner = ownerOf(cs);
              return displayLogs(cs.statusLogs).map((log) => mapLog(log, cs.trackingNo, owner));
            })(),
            // 这张子单自己的派送单（2026-09-28）；没有就是 null
            lastmile: formatLastmile(childLastmileByShipment.get(cs.id)),
          }))
        : undefined,
      createdAt: shipment.createdAt.toISOString(),
      updatedAt: shipment.updatedAt.toISOString(),
      lastmile: formatLastmile(lastmileOrder),
    });
  });

  /**
   * 轨迹弹窗里的签收图单张取（2026-12-24 签收图多张，规则见 admin-ops/sign-photos.ts）。
   * 能看哪几票跟上面 /client/shipments/track 一样：同公司；客户只能看自己的单（弹窗打开的那票 + 它的子单）。
   * trackingNo 是弹窗打开的那票，ref 是轨迹接口给的编号。查不到、不是自己的、作废了，一律 404（不分是哪种，免得探出别人有没有这票）。
   */
  app.get("/client/shipments/sign-photo", async (req, res) => {
    const auth = requireRole(req, res, ["client", "staff", "admin"]);
    if (!auth) return;
    const trackingNo = typeof req.query?.trackingNo === "string" ? req.query.trackingNo.trim() : "";
    const ref = parseSignPhotoRef(req.query?.ref);
    if (!trackingNo || !ref) { fail(res, 400, "BAD_REQUEST", "trackingNo 和 ref 为必填"); return; }
    // 客户：父单、子单都要是自己的单（子单也叠这个条件，历史脏数据里挂在别家订单上的子单不给）
    const own = auth.role === "client" ? { order: { clientId: auth.userId } } : {};
    const shipment = await prisma.shipment.findFirst({
      where: { trackingNo, companyId: auth.companyId, ...own },
      select: { id: true, trackingNo: true, parentTrackingNo: true },
    });
    if (!shipment) { fail(res, 404, "NOT_FOUND", "签收图不存在"); return; }
    const children = shipment.parentTrackingNo
      ? []
      : await prisma.shipment.findMany({
          where: { parentTrackingNo: shipment.trackingNo, companyId: auth.companyId, ...own },
          select: { id: true },
        });
    const photo = await readSignPhoto(prisma, auth.companyId, ref, [shipment.id, ...children.map((c) => c.id)]);
    if (!photo) { fail(res, 404, "NOT_FOUND", "签收图不存在"); return; }
    ok(res, photo);
  });
}
