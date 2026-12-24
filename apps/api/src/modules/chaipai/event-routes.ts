import { isOriginTransferStatus } from "../../../../../packages/shared-types/shipment-status";
import type { Prisma } from "@prisma/client";
import { noteChaipaiRelease } from "../finance2-holds/gate";
import { prisma } from "../../db/prisma";
import type { MinimalHttpApp } from "../../server";
import { fail } from "../core/http-utils";
import { logger } from "../core/logger";
import { nextSequenceValue } from "../core/number-sequence";
import { realtimeHub } from "../realtime/hub";
import { syncParentStatusFromChildren } from "../shipments/parent-status";
import { bearerMatches, chaipaiConfig, type ChaipaiConfig } from "./config";
import {
  LOADED_REMARK,
  RETURN_REMARK,
  arrivedRemark,
  bangkokDate,
  departRemark,
  eventHashOf,
  followUpOf,
  followUpRemark,
  parseChaipaiEvent,
  pickSignPhoto,
  planForEvent,
  signedRemark,
  unsignRemark,
  type ChaipaiEvent,
} from "./events";
import { fetchChaipaiDetail, fetchChaipaiPhoto, type ChaipaiDetail } from "./read-client";

import { EVENTS_PATH } from "./paths";
import { dropExtrasSameAsMain } from "../admin-ops/sign-photos";

/** 轨迹上的操作人：只有超级管理员看得到（hideOperatorIdentity），备注里不出现「拆派仓」（第 255 条） */
const OPERATOR = { operatorId: "chaipai", operatorRole: "system", operatorName: "拆派仓" } as const;

/** 只读接口暂时取不到 / 派送单刚被别人动过：回 503，拆派仓过一会儿重发（同一 eventId 没写过任何东西） */
class RetryLaterError extends Error {}
/**
 * 系统分不清该动哪张派送单（这票签收过不止一张）：不自动处理，回 503 并记错误日志，等人工理顺后在拆派仓「补发」。
 * 同员工那边「撤销误签收」的第四道闸（admin-ops/routes.ts：派了两趟都签收的撤不了，找技术处理）。
 */
class NeedsManualError extends Error {}

type EventResult = "APPLIED" | "DUPLICATE" | "IGNORED_OLDER";

/** 派送中 / 已签收要用的拆派仓资料（事务外先取好，事务里不发网络请求） */
interface LastmileInfo {
  /** 只读接口查到了这票（404 = 没查到，司机车牌转交都不知道，不拿来判断换没换车） */
  found: boolean;
  route: ChaipaiDetail["route"];
  handover: ChaipaiDetail["handover"];
  /** 签收图（base64，不带 data: 前缀，跟员工手工签收存的一样） */
  signImageBase64: string | null;
}

const rand4 = (): string => Math.random().toString(36).slice(2, 6);

/**
 * 派送中 / 已签收：先去拆派仓只读接口取司机、车牌、转交、签收照片。
 * 取不到（网络、5xx、超时）抛 RetryLaterError；拆派仓说没这票（404）就照常办、司机车牌留空。
 */
/** 去拆派仓取资料的总时间（详情 + 照片一起算）：拆派仓等回复 10 秒，留点余量给写库 */
const READ_BUDGET_MS = 8500;

async function prepareLastmileInfo(cfg: ChaipaiConfig, ev: ChaipaiEvent): Promise<LastmileInfo> {
  const deadline = Date.now() + READ_BUDGET_MS;
  // 派送中只要司机车牌（第一页就有）；签收要挑最新的照片，得翻完全部（每页 20 张，最多 50 页）
  const detail = await fetchChaipaiDetail(cfg, ev.sourceShipmentId, { maxPages: ev.status === "DELIVERED" ? 50 : 1, timeoutMs: READ_BUDGET_MS });
  if (detail.kind === "notFound") {
    logger.warn("拆派仓回传：只读接口查不到这票，派送单不填司机车牌", { eventId: ev.eventId, sourceShipmentId: ev.sourceShipmentId });
    return { found: false, route: null, handover: null, signImageBase64: null };
  }
  if (detail.kind !== "ok") throw new RetryLaterError(`取司机车牌失败：${detail.kind === "error" ? detail.reason : detail.kind}`);
  /* 派送中在拆派仓一定挂着一趟车或一个转交；查到这票却两样都没有 = 这条「派送中」已经过时（货已经回仓了，
     后面那条消息还没到）。不拿它登记一张认不出是哪一趟的单，等后面的消息先到（10-12 Codex 第 3 轮） */
  if (ev.status === "OUT_FOR_DELIVERY" && !detail.value.route && !detail.value.handover) {
    throw new RetryLaterError("拆派仓这票现在不在车上也没转交，这条派送中已经过时");
  }
  let signImageBase64: string | null = null;
  if (ev.status === "DELIVERED") {
    // 照片列表没翻完就挑不准「最新一张」，宁可等会儿重发也不拿旧图当签收单
    if (detail.value.truncated) throw new RetryLaterError("照片超过 1000 张没翻完");
    const photoId = pickSignPhoto(detail.value.photos, ev.occurredAt);
    if (photoId) {
      // 照片用剩下的时间（10-12 两家审查：原来详情 6 秒 + 照片 8 秒，最坏 14 秒，超过拆派仓的 10 秒）
      const left = deadline - Date.now();
      if (left < 500) throw new RetryLaterError("取签收照片没时间了");
      const photo = await fetchChaipaiPhoto(cfg, ev.sourceShipmentId, photoId, { timeoutMs: left });
      if (photo.kind === "ok") signImageBase64 = photo.value.bytes.toString("base64");
      else if (photo.kind === "error") throw new RetryLaterError(`取签收照片失败：${photo.reason}`);
      else logger.warn("拆派仓回传：签收照片已不在（404/410），签收不放图", { eventId: ev.eventId, photoId });
    }
  }
  return { found: true, route: detail.value.route, handover: detail.value.handover, signImageBase64 };
}

/**
 * 收一条回传、改湘泰（一个事务）。
 *
 * ⚠️ 锁序跟员工手工那几条路一样（admin-ops/routes.ts：建派送单「2901 → 派送单行 → 运单 → 父单」、
 * 签收 / 撤销签收 / 删单「派送单行 → 运单 → 父单」）：
 *   ① 派送中 / 已签收先拿派送单号的排队锁 2901（可能要发新 WD 号；全库只有发 WD 号的路拿它）
 *   ② 这票的全部派送单行（按 id 排序）
 *   ③ 运单（之后由 syncParentStatusFromChildren 锁父单）
 * 锁完重读再判断（CLAUDE.md 第 28 条）；锁运单之前有人给这票新加了派送单 → 不倒过来拿锁，回 503 让拆派仓重发。
 */
async function applyEvent(
  ev: ChaipaiEvent,
  hash: string,
  payload: unknown,
  companyId: string,
  info: LastmileInfo | null,
): Promise<{ result: EventResult; changed: boolean; clientId: string | null }> {
  const occurredAt = new Date(ev.occurredAt);
  const now = new Date();
  const sid = ev.sourceShipmentId;
  /** 补送签收 / 确认丢失：派送单一张都不碰，所以号锁、派送单行锁都不拿，只锁运单 */
  const followUp = followUpOf(ev);
  const needsNumberLock = !followUp && (ev.status === "OUT_FOR_DELIVERY" || ev.status === "DELIVERED");
  return prisma.$transaction(async (tx) => {
    if (needsNumberLock) {
      await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(2901)");
    }
    const rowIdsBefore = followUp ? [] : (await tx.adminLastmileOrder.findMany({
      where: { shipmentId: sid, companyId },
      select: { id: true },
    })).map((r) => r.id);
    for (const rowId of [...rowIdsBefore].sort()) {
      await tx.$queryRaw`SELECT id FROM admin_lastmile_orders WHERE id = ${rowId} FOR UPDATE`;
    }
    const lockedShipment = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM shipments WHERE id = ${sid} AND company_id = ${companyId} FOR UPDATE`;

    // 去重：同一编号再来回 DUPLICATE；编号一样内容不一样是对方出错，回 409
    const seen = await tx.chaipaiCallbackEvent.findUnique({ where: { eventId: ev.eventId }, select: { payloadHash: true } });
    if (seen) {
      if (seen.payloadHash !== hash) throw new EventIdReusedError();
      return { result: "DUPLICATE" as const, changed: false, clientId: null };
    }
    const ledger = (result: "APPLIED" | "IGNORED_OLDER") => tx.chaipaiCallbackEvent.create({
      data: {
        eventId: ev.eventId, companyId, sourceCompanyId: ev.companyId, shipmentId: sid, sequence: ev.sequence,
        status: ev.status, occurredAt, payloadHash: hash, payload: payload as Prisma.InputJsonValue, result,
      },
    });
    // 等锁的工夫这票被删了：照样记下再回 IGNORED_OLDER（回了「收到」就得留底，10-12 Codex 审查）
    if (lockedShipment.length === 0) {
      await ledger("IGNORED_OLDER");
      return { result: "IGNORED_OLDER" as const, changed: false, clientId: null };
    }
    const state = await tx.chaipaiShipmentState.findUnique({ where: { shipmentId: sid } });
    // 判新旧：序号只认比存过的大（会跳号，不要求连号）
    if (state && ev.sequence <= state.lastSequence) {
      await ledger("IGNORED_OLDER");
      return { result: "IGNORED_OLDER" as const, changed: false, clientId: null };
    }

    const shipment = await tx.shipment.findUnique({
      where: { id: sid },
      select: { id: true, trackingNo: true, currentStatus: true, parentTrackingNo: true, order: { select: { clientId: true } } },
    });
    if (!shipment) return { result: "IGNORED_OLDER" as const, changed: false, clientId: null };

    if (isOriginTransferStatus(shipment.currentStatus)) {
      // 国内仓转出不再进入泰国派送，晚到的回传只入事件账，不覆盖该票或追加签收。
      await ledger("IGNORED_OLDER");
      return { result: "IGNORED_OLDER" as const, changed: false, clientId: null };
    }
    if (followUp) {
      /* 补送签收 / 确认丢失（2026-11-09 老板第 54、56 条）：只记一条轨迹（客户看得到），运单状态不改、
         派送单不建也不动、签收图不换 —— 这票当时就算不是「已签收」（员工手工改过）也一样。
         这条是签收以后的补充、不是状态变化：前后状态一律写「已签收」（轨迹那行的标签跟这句话对得上）。
         不照收到那一刻湘泰的状态写：签收那条还在重试、补送先到时湘泰还是派送中，签收到了以后这两行会显示成
         「派送中」排在「已签收」后面（11-09 Codex / dsh 第 1 轮）。前后都是已签收，「本月已签收」也不会数它（overview-counts.ts）。
         前缀 sl_cp_：拆派仓写的，员工不能单删（第 254 条）。比存过的序号旧照样 IGNORED_OLDER（上面已判），重发靠编号认 DUPLICATE。
         ⚠️ 不推进这票的回传进度（序号 / 粗状态 / 趟次都不动）。拆派仓发件箱每条消息各自重试、不排队
         （outbox.sender.ts：失败的退后重试，后面的照发），所以补送可能赶在还在重试的「第一次签收」前头到：
         要是补送把序号推上去，那条签收再来就成了旧消息，湘泰永远停在派送中；两条补送 / 丢失前一条晚到也会被扔掉。
         补送只是一句轨迹、不改状态，不参与状态先后；任务书原写「照常更新回传进度」，这里有意不跟（技术细节，见 journal）。 */
      await tx.statusLog.create({
        data: {
          id: `sl_cp_${Date.now()}_${rand4()}`, companyId, shipmentId: sid, ...OPERATOR,
          fromStatus: "delivered", toStatus: "delivered", remark: followUpRemark(followUp), changedAt: occurredAt,
        },
      });
      await ledger("APPLIED");
      return { result: "APPLIED" as const, changed: true, clientId: shipment.order?.clientId ?? null };
    }

    const rows = await tx.adminLastmileOrder.findMany({
      where: { shipmentId: sid, companyId },
      orderBy: { updatedAt: "desc" },
      select: { id: true, deliveryNo: true, status: true },
    });
    const locked = new Set(rowIdsBefore);
    if (rows.some((r) => !locked.has(r.id))) {
      throw new RetryLaterError("这票的派送单刚被员工改过");
    }

    const fromStatus = shipment.currentStatus;
    const plan = planForEvent(ev.status, fromStatus);
    const coarseChanged = !state || state.thaiStatus !== ev.status;
    let status = fromStatus;
    let logSeq = 0;
    // 同一条回传可能写两条轨迹（撤销签收 + 回仓），时间往后错 1 毫秒保证先后
    const writeLog = async (prefix: string, toStatus: string, remark: string) => {
      await tx.statusLog.create({
        data: {
          id: `${prefix}${Date.now()}_${rand4()}`, companyId, shipmentId: sid, ...OPERATOR,
          fromStatus: status, toStatus, remark, changedAt: new Date(occurredAt.getTime() + logSeq++),
        },
      });
      status = toStatus;
    };
    let routeId = state?.routeId ?? null;
    let deliveryNo = state?.deliveryNo ?? null;
    let lastmileOrderId = state?.lastmileOrderId ?? null;
    let handoverCarrier = state?.handoverCarrier ?? null;
    let handoverTrackingNo = state?.handoverTrackingNo ?? null;
    const prevReleased = state?.releasedRoutes;
    const releasedRoutes: Record<string, string> = prevReleased && typeof prevReleased === "object" && !Array.isArray(prevReleased)
      ? Object.fromEntries(Object.entries(prevReleased as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"))
      : {};
    let releasedChanged = false;
    /** 系统自己撤掉一张自动单时，按车记下「这趟车 → 号」（见 sameRouteNo）；一票被拉回好几趟也各记各的（10-12 第 9 轮） */
    const rememberRelease = (row: { id: string; deliveryNo: string }) => {
      if (isAuto(row.id) && routeId) {
        releasedRoutes[routeId] = row.deliveryNo;
        releasedChanged = true;
      }
    };
    /** 自动登记的派送单 id 带 lm_cp_ 前缀：只有这种才由回传更新司机车牌、换车时撤掉；员工手工登记的只接手状态，资料不动 */
    const isAuto = (id: string) => id.startsWith("lm_cp_");
    /**
     * 这是哪一趟：拆派仓自己的车按 route.id 认，转交给别的物流算「转交」那一趟。
     * 自动登记的单碰上趟次变了（中间那条「回仓」没收到：换车、自营↔转交、派送中那条丢了直接签收），
     * 旧单照「改派」撤掉、按新的一趟登记，别让两趟共用一个 WD（10-12 两家审查）。只读接口没查到这票时不判断。
     */
    const tripOf = (route: string | null | undefined, carrier: string | null | undefined) =>
      route ? `route:${route}` : carrier ? `handover:${carrier}` : null;
    const prevTrip = tripOf(state?.routeId, state?.handoverCarrier);
    const newTrip = info?.found ? tripOf(info.route?.id, info.handover?.carrierName) : null;
    /* 转交这一趟里拆派仓不会再发别的消息（转交 → 签收，或撤回 → 回仓），所以两次都是转交、中间又跳了号 = 漏了一次撤回，
       就算是同一家物流也是新的一趟（10-12 第 4 轮两家审查：原来所有转交都当同一趟）。同一趟里只改单号（序号连着）照旧算同一趟。 */
    // 同理：上一条已经不是「派送中」了（中间收到过已装车之类）又来转交，也是新的一趟（10-12 dsh 第 5 轮）
    const seqGap = !!state && (ev.sequence > state.lastSequence + 1 || state.thaiStatus !== "OUT_FOR_DELIVERY");
    const tripChanged = (row: { id: string }) => isAuto(row.id) && !!prevTrip && !!newTrip
      && (prevTrip !== newTrip || (prevTrip.startsWith("handover:") && seqGap));
    /** 一票同时挂着两张以上派送中的单（老数据）：分不清是哪一趟，交人工 */
    const assertSingleDelivering = () => {
      const delivering = live.filter((r) => r.status === "DELIVERING");
      if (delivering.length > 1) {
        throw new NeedsManualError(`这票同时有 ${delivering.length} 张派送中的派送单（${delivering.map((r) => r.deliveryNo).join("、")}），分不清是哪一趟`);
      }
    };
    let live = rows;
    const removeRow = async (id: string) => {
      await tx.adminLastmileOrder.delete({ where: { id } });
      live = live.filter((r) => r.id !== id);
    };

    /**
     * 已签收的那张退回派送中（照「撤销误签收」：签收图不删）。
     * 签收过不止一张（派了两趟都签收）分不清撤哪张 —— 不猜，交人工（同手工撤销签收第四道闸）。
     */
    const unsignSigned = async () => {
      const signed = live.filter((r) => r.status === "SIGNED");
      if (signed.length === 0) return;
      if (signed.length > 1) throw new NeedsManualError(`这票有 ${signed.length} 张已签收的派送单（${signed.map((r) => r.deliveryNo).join("、")}），分不清撤哪张`);
      await tx.adminLastmileOrder.update({ where: { id: signed[0].id }, data: { status: "DELIVERING" } });
      signed[0].status = "DELIVERING";
      await writeLog("sl_lmunsign_cp_", "outForDelivery", unsignRemark(signed[0].deliveryNo));
    };

    /**
     * 这趟车（别的票）现在用着的 WD 号：只认自动登记的单（lm_cp_；接手的员工手工单是员工自己的号），不算本票，
     * 而且那张自动单得还在、还是这个号（员工删单 / 改派以后状态表不会跟着改，别把废掉的号捡回来；10-12 第 6 轮）。
     * 有好几个号时取最早登记的那票的号，两边先后恢复都收到同一个号上。
     */
    const sameRouteNo = async (routeIdToFind: string): Promise<string | null> => {
      // 一句 SQL 里连带核对「那张自动单还在、还是这个号」，不先截前几条再筛（10-12 第 7 轮：一趟车可能远超 50 票）
      // 先认还在用的；没有再认系统撤单时留下的「这趟车 → 号」（同车的票被拉回仓了、别的票晚到也并回来；10-12 Codex 第 8 轮）
      const rows = await tx.$queryRaw<Array<{ delivery_no: string }>>`
        SELECT t.delivery_no FROM (
          SELECT s.delivery_no, 0 AS rank, s.created_at, s.shipment_id FROM chaipai_shipment_states s
          WHERE s.company_id = ${companyId} AND s.route_id = ${routeIdToFind} AND s.delivery_no IS NOT NULL
            AND s.lastmile_order_id LIKE 'lm_cp_%' AND s.shipment_id <> ${sid}
            AND EXISTS (SELECT 1 FROM admin_lastmile_orders o
                        WHERE o.id = s.lastmile_order_id AND o.delivery_no = s.delivery_no AND o.company_id = s.company_id)
          UNION ALL
          SELECT s.released_routes ->> ${routeIdToFind}, 1 AS rank, s.created_at, s.shipment_id FROM chaipai_shipment_states s
          WHERE s.company_id = ${companyId} AND (s.released_routes ->> ${routeIdToFind}) IS NOT NULL
            AND s.shipment_id <> ${sid}
        ) t
        ORDER BY t.rank ASC, t.created_at ASC, t.shipment_id ASC
        LIMIT 1
      `;
      return rows[0]?.delivery_no ?? null;
    };
    /**
     * 自动单原来不知道是哪趟车（派送中那次只读接口 404，单号是单独发的），这次知道了：
     * 同车别的票已经有号就并过去（照「改派」写一条轨迹），别让一趟车拆成两张派送单（10-12 Codex 第 5 轮）。
     * 本票在那张单里已经有一行（@@unique 会撞，多半是以前那趟的已签收记录）就分不清了，交人工（第 6 轮）。返回这行最后的单号。
     */
    const alignToRouteNo = async (row: { id: string; deliveryNo: string }): Promise<string> => {
      if (!isAuto(row.id) || !info?.found || !info.route || state?.routeId === info.route.id) return row.deliveryNo;
      const same = await sameRouteNo(info.route.id);
      if (!same || same === row.deliveryNo) return row.deliveryNo;
      if (live.some((r) => r.id !== row.id && r.deliveryNo === same)) {
        throw new NeedsManualError(`要把 ${row.deliveryNo} 并到同车的 ${same}，可这票在 ${same} 里已经有一行了`);
      }
      const oldNo = row.deliveryNo;
      await tx.adminLastmileOrder.update({ where: { id: row.id }, data: { deliveryNo: same } });
      row.deliveryNo = same;
      await writeLog("sl_lm_cp_", status, `改派：从 ${oldNo} 转到 ${same}`);
      return same;
    };

    /** 同一趟车用同一个 WD 号：先找这趟车登记过的号，没有就照手工建单那条发新号（号只往上加） */
    const ownAutoNo = state?.deliveryNo && state.lastmileOrderId && isAuto(state.lastmileOrderId) ? state.deliveryNo : null;
    const deliveryNoForRoute = async (): Promise<string> => {
      if (info?.route) {
        // 先用同车别的票现在用着的号（只认还在的自动单，见 sameRouteNo）；同车没有活号，
        // 本票自己在这趟车上登记过（员工把那张自动单删了又来消息）就用回自己的（10-12 第 6、7 轮：顺序不能反，反了一趟车又拆两个号）
        const sameRoute = await sameRouteNo(info.route.id);
        if (sameRoute) return sameRoute;
        if (state?.routeId === info.route.id && ownAutoNo) return ownAutoNo;
      } else if (!info?.found && ownAutoNo && state?.thaiStatus === "OUT_FOR_DELIVERY" && ev.sequence === state.lastSequence + 1) {
        // 只读接口这回查不到、上一条正是这票的派送中且序号连着：就是同一趟，用回原来的号（10-12 Codex 第 7 轮）
        return ownAutoNo;
      }
      const last = await tx.adminLastmileOrder.findFirst({
        where: { deliveryNo: { startsWith: "WD" } },
        orderBy: { deliveryNo: "desc" },
        select: { deliveryNo: true },
      });
      const num = last ? parseInt(last.deliveryNo.replace("WD", ""), 10) || 0 : 0;
      return `WD${String(await nextSequenceValue(tx, "WD", num)).padStart(6, "0")}`;
    };

    /** 拆派仓给的资料（自动登记 / 更新自动单时写） */
    const infoFields = () => ({
      carrierName: info?.handover?.carrierName ?? "自营",
      externalTrackingNo: info?.handover?.trackingNo ?? "",
      driverName: info?.route?.driverName ?? "",
      licensePlate: info?.route?.plateNo ?? "",
    });

    /** 新登记一张自动派送单（派送中，或签收时还没有派送单就直接已签收） */
    const createRow = async (rowStatus: "DELIVERING" | "SIGNED"): Promise<{ id: string; deliveryNo: string }> => {
      const no = await deliveryNoForRoute();
      // 这趟车本票原来登记的是另一个号（那张单被员工删了），现在并到同车的号：照「改派」交代一句
      if (info?.route && state?.routeId === info.route.id && ownAutoNo && ownAutoNo !== no) {
        await writeLog("sl_lm_cp_", status, `改派：从 ${ownAutoNo} 转到 ${no}`);
      }
      const fields = {
        ...infoFields(),
        phoneNumber: "",
        deliveryDate: bangkokDate(info?.route?.departedAt, ev.occurredAt),
        status: rowStatus,
        ...(rowStatus === "SIGNED" && info?.signImageBase64 ? { signImageBase64: info.signImageBase64 } : {}),
      };
      // 同一张单里同一票只能一行（@@unique）：这趟车以前登记过这票就改那一行
      const existing = live.find((r) => r.deliveryNo === no);
      if (existing) {
        await tx.adminLastmileOrder.update({ where: { id: existing.id }, data: fields });
        // 签收图多张（2026-12-24，dsh 审查第 1 轮）：换上来的签收照跟这一行哪张补传的一模一样，那张补传的删掉（同一张图只存一份）
        if (rowStatus === "SIGNED" && info?.signImageBase64) await dropExtrasSameAsMain(tx, existing.id, info.signImageBase64);
        return { id: existing.id, deliveryNo: no };
      }
      const id = `lm_cp_${Date.now()}_${rand4()}`;
      await tx.adminLastmileOrder.create({ data: { id, companyId, deliveryNo: no, shipmentId: sid, ...fields } });
      return { id, deliveryNo: no };
    };

    if (plan.isReturn) {
      // 送不成拉回仓：还挂着已签收的单就先照「撤销误签收」退回派送中（货回了仓，那张签收不成立），
      // 再把派送中的单全撤掉（照「改派」删旧行）。不看运单现在是派送中还是已签收 —— 员工签过一趟又派一趟也是这样（10-12 dsh 审查）
      await unsignSigned();
      const delivering = live.filter((r) => r.status === "DELIVERING");
      for (const r of delivering) {
        if (r.id === lastmileOrderId) rememberRelease(r);
        await removeRow(r.id);
      }
      await writeLog(delivering.length > 0 ? "sl_lmdel_cp_" : "sl_cp_", "inWarehouseTH", RETURN_REMARK);
      routeId = null;
      deliveryNo = null;
      lastmileOrderId = null;
      handoverCarrier = null;
      handoverTrackingNo = null;
    } else if (ev.status === "ARRIVED") {
      if (coarseChanged || plan.targetStatus !== fromStatus) {
        await writeLog("sl_cp_", plan.targetStatus, arrivedRemark(ev.actualBoxCount, ev.shortage));
      }
      // 货在仓里就不在哪趟车上了：记着的趟次和派送单一律清掉（员工先把单删了、运单已经退回仓的情况也是；10-12 Codex 第 7 轮）
      routeId = null;
      deliveryNo = null;
      lastmileOrderId = null;
      handoverCarrier = null;
      handoverTrackingNo = null;
    } else if (ev.status === "LOADED") {
      if (coarseChanged || plan.targetStatus !== fromStatus) {
        await writeLog("sl_cp_", plan.targetStatus, LOADED_REMARK);
      }
    } else if (ev.status === "OUT_FOR_DELIVERY") {
      if (fromStatus === "delivered") await unsignSigned();
      assertSingleDelivering();
      const newCarrier = info?.handover?.carrierName ?? null;
      const newHandoverNo = newCarrier ? (info?.handover?.trackingNo ?? null) : null;
      const handoverChanged = !!info?.found && (newCarrier !== handoverCarrier || newHandoverNo !== handoverTrackingNo);
      const remarkFor = (no: string) => departRemark({
        driverName: info?.route?.driverName ?? "", deliveryNo: no, handoverCarrier: newCarrier, handoverTrackingNo: newHandoverNo,
      });
      const current = live.find((r) => r.status === "DELIVERING" && r.id === lastmileOrderId)
        ?? live.find((r) => r.status === "DELIVERING");
      if (current && tripChanged(current)) {
        const oldNo = current.deliveryNo;
        rememberRelease(current);
        await removeRow(current.id);
        const created = await createRow("DELIVERING");
        lastmileOrderId = created.id;
        deliveryNo = created.deliveryNo;
        await writeLog("sl_lm_cp_", "outForDelivery", `改派：从 ${oldNo} 转到 ${created.deliveryNo}，${remarkFor(created.deliveryNo)}`);
      } else if (current) {
        // 已经有派送中的单：不新建。自动登记的那张跟着拆派仓更新司机车牌 / 转交（真查到了才算数，404 时原样不动）；
        // 员工手工登记的资料不动
        if (isAuto(current.id) && info?.found) {
          // 这一趟是什么就写什么：转交那一趟没有司机车牌，也要清掉（10-12 dsh 第 3 轮）
          await tx.adminLastmileOrder.update({ where: { id: current.id }, data: infoFields() });
          await alignToRouteNo(current);
        }
        lastmileOrderId = current.id;
        deliveryNo = current.deliveryNo;
        // 员工手工登记时已经写过「正在派送」，接手时不再重复写；自动单转交信息变了补一条
        if (status !== "outForDelivery" || (isAuto(current.id) && (coarseChanged || handoverChanged))) {
          await writeLog("sl_lm_cp_", "outForDelivery", remarkFor(current.deliveryNo));
        }
      } else {
        const created = await createRow("DELIVERING");
        lastmileOrderId = created.id;
        deliveryNo = created.deliveryNo;
        await writeLog("sl_lm_cp_", "outForDelivery", remarkFor(created.deliveryNo));
      }
      // 记着这趟车只为「同车同号」和「换车」用，所以只有自动登记的单才记；接手员工手工单时不记。
      // 只读接口没查到这票（404）就不知道这趟是什么，照旧
      if (!(lastmileOrderId && isAuto(lastmileOrderId))) routeId = null;
      else if (info?.found) routeId = info.route?.id ?? null;
      if (info?.found) {
        handoverCarrier = newCarrier;
        handoverTrackingNo = newHandoverNo;
      }
    } else {
      // DELIVERED：签当前这趟 —— 先找派送中的（跟踪的那张优先），没有才找跟踪的 / 最近一张已签收的（员工先手工签了），
      // 都没有就直接建一张已签收的。签收图换成拆派仓这票的签收照（老板：签收单放拆派仓的照片；11-12 起只挑签收照，
      // 见 pickSignPhoto）；挑不到（只有拆派仓员工照、没照片、照片已不在）就不换，原来有的图留着
      assertSingleDelivering();
      let target = live.find((r) => r.status === "DELIVERING" && r.id === lastmileOrderId)
        ?? live.find((r) => r.status === "DELIVERING")
        ?? live.find((r) => r.id === lastmileOrderId)
        ?? live.find((r) => r.status === "SIGNED");
      // 派送中那条没收到、签收时已经是另一趟了：自动登记的旧单（不管员工有没有先手工签过）撤掉，按这一趟直接登记已签收
      if (target && tripChanged(target)) {
        rememberRelease(target);
        await removeRow(target.id);
        target = undefined;
      }
      let signedNo: string;
      /* 员工已经在湘泰把这同一张派送单点了签收（手工签收那条路已写过「尾程派送已签收（WD…）」）：
         拆派仓的签收后到，派送单照样换图 / 补司机，但轨迹别再写一条一模一样的（2026-10-14 全系统审查；
         派送中那一支对员工手工单早就不重复写，见上面 current 那段）。号变了（并到同车的号）照写，那是新信息。 */
      const signedBefore = target?.status === "SIGNED" ? target.deliveryNo : null;
      if (target) {
        await tx.adminLastmileOrder.update({
          where: { id: target.id },
          data: {
            status: "SIGNED",
            ...(info?.signImageBase64 ? { signImageBase64: info.signImageBase64 } : {}),
            // 自动登记的单、这次真查到了：司机车牌 / 转交按拆派仓现在的补齐（派送中那次可能没查到；10-12 第 4 轮）
            ...(isAuto(target.id) && info?.found ? infoFields() : {}),
          },
        });
        // 签收图多张（2026-12-24，dsh 审查第 1 轮）：换上来的签收照跟员工补传的哪张一模一样，那张补传的删掉（同一张图只存一份；
        // 不然作废第一张时那张一样的补传图会挪上来顶替，看起来作废了图还在）。拆派仓照旧只换第一张，补传的别的图不碰
        if (info?.signImageBase64) await dropExtrasSameAsMain(tx, target.id, info.signImageBase64);
        lastmileOrderId = target.id;
        signedNo = await alignToRouteNo(target);
        if (!isAuto(target.id)) routeId = null;
        else if (info?.found) {
          routeId = info.route?.id ?? null;
          handoverCarrier = info.handover?.carrierName ?? null;
          handoverTrackingNo = handoverCarrier ? (info.handover?.trackingNo ?? null) : null;
        }
      } else {
        const created = await createRow("SIGNED");
        lastmileOrderId = created.id;
        signedNo = created.deliveryNo;
        // 只读接口这回查不到就不知道是哪一趟，原来记着的趟次留着（别清空，10-12 Codex 第 7 轮）
        if (info?.found) {
          routeId = info.route?.id ?? null;
          handoverCarrier = info.handover?.carrierName ?? null;
          handoverTrackingNo = handoverCarrier ? (info.handover?.trackingNo ?? null) : null;
        }
      }
      deliveryNo = signedNo;
      const alreadyLogged = status === "delivered" && signedBefore !== null && signedBefore === signedNo;
      // 少送了（2026-11-09 第 54 条）：员工先手工签过也照写一条 —— 「实送几件、少几件」是新信息
      const shortDelivered = ev.delivery?.kind === "SIGNED" && ev.delivery.missingBoxCount > 0;
      if (status !== "delivered" || (coarseChanged && (!alreadyLogged || shortDelivered))) {
        await writeLog("sl_lm_cp_", "delivered", signedRemark(signedNo, ev.delivery));
      }
    }

    const changed = status !== fromStatus;
    if (changed) {
      await tx.shipment.update({ where: { id: sid }, data: { currentStatus: status, updatedAt: now } });
    }
    const stateData = {
      companyId, lastSequence: ev.sequence, lastEventId: ev.eventId, thaiStatus: ev.status, occurredAt,
      ...(ev.status === "ARRIVED" && ev.actualBoxCount != null ? { actualBoxCount: ev.actualBoxCount, shortage: ev.shortage } : {}),
      routeId, deliveryNo, lastmileOrderId, handoverCarrier, handoverTrackingNo,
      ...(releasedChanged ? { releasedRoutes } : {}),
    };
    await tx.chaipaiShipmentState.upsert({
      where: { shipmentId: sid },
      create: { shipmentId: sid, ...stateData },
      update: stateData,
    });
    await ledger("APPLIED");
    // 父单按全部子单重新推算（全部子单签了父单才签；父单自己还有货就不动）
    if (changed && shipment.parentTrackingNo) {
      await syncParentStatusFromChildren(tx, shipment.parentTrackingNo, companyId);
    }
    return {
      result: "APPLIED" as const, changed: changed || logSeq > 0, clientId: shipment.order?.clientId ?? null,
      // 这一条把货放出去了（扣货名单要记一笔，见路由里 noteChaipaiRelease）：变成「派送中」，
      // 或者没经过派送中直接从仓里变成「已签收」（没派送单时拆派仓直接回签收）
      wentOut: changed && (status === "outForDelivery" || (status === "delivered" && fromStatus !== "outForDelivery")) ? sid : null,
    };
  /* 跟员工手工建派送单那个事务一样放宽（10-12 dsh 审查）：两边抢同一把 2901 号锁，手工建一大车时可能握好几秒；
     超过拆派仓 10 秒等不到回复也没关系 —— 它重发时这边已经记下了，回 DUPLICATE */
  }, { timeout: 30000, maxWait: 10000 });
}

class EventIdReusedError extends Error {}

/**
 * POST /integrations/chaipai/v2/events（2026-10-12）
 *
 * 拆派仓回传状态。不是用户登录，用 CHAIPAI_CALLBACK_SECRET 核对。
 * 回 200 + 裸 JSON {eventId, result}（APPLIED / DUPLICATE / IGNORED_OLDER）；只有这样拆派仓才当收到，
 * 别的（401 / 409 / 503 / 500）它都会过一会儿重发，第 10 次失败标 FAILED（大约 4 小时）。
 * 找不到这票：记日志回 IGNORED_OLDER（修改清单定的；拆派仓就不再重发了）。
 */
export function registerChaipaiEventRoutes(app: MinimalHttpApp): void {
  app.post(EVENTS_PATH, async (req, res) => {
    const started = Date.now();
    const cfg = chaipaiConfig();
    if (!cfg) { fail(res, 503, "INTERNAL_ERROR", "拆派仓对接没有开"); return; }
    if (!bearerMatches(req.headers.authorization, cfg.callbackSecret)) {
      logger.warn("拆派仓回传：密钥不对");
      fail(res, 401, "UNAUTHORIZED", "密钥不对");
      return;
    }
    const parsed = parseChaipaiEvent(req.body, cfg.companyId);
    if (!parsed.ok) {
      logger.warn("拆派仓回传：格式不对", { 原因: parsed.message });
      fail(res, parsed.status, "VALIDATION_ERROR", parsed.message);
      return;
    }
    const ev = parsed.event;
    const hash = eventHashOf(ev);
    const reply = (result: EventResult) => {
      logger.info("拆派仓回传", {
        eventId: ev.eventId, sourceShipmentId: ev.sourceShipmentId, status: ev.status,
        ...(ev.delivery ? { 签收件数: ev.delivery.kind } : {}), result, 耗时ms: Date.now() - started,
      });
      res.status(200).json({ eventId: ev.eventId, result });
    };

    // 事务外先挡掉重发的和旧的，省得为它们去拆派仓取资料（事务里锁住以后还会再查一遍，那一遍说了算）
    const seen = await prisma.chaipaiCallbackEvent.findUnique({ where: { eventId: ev.eventId }, select: { payloadHash: true } });
    if (seen) {
      if (seen.payloadHash !== hash) { fail(res, 409, "VALIDATION_ERROR", "这个 eventId 已经用来发过别的内容"); return; }
      reply("DUPLICATE");
      return;
    }
    const shipment = await prisma.shipment.findUnique({
      where: { id: ev.sourceShipmentId },
      select: { companyId: true, chaipaiState: { select: { lastSequence: true } } },
    });
    if (!shipment) {
      logger.warn("拆派仓回传：湘泰没有这票，当旧消息收下", { eventId: ev.eventId, sourceShipmentId: ev.sourceShipmentId, waybillNo: ev.waybillNo });
      // 回了「收到」就得留底（同一编号再来能认出来；10-12 Codex 审查）；湘泰没这票，公司编号空着
      try {
        await prisma.chaipaiCallbackEvent.create({
          data: {
            eventId: ev.eventId, companyId: null, sourceCompanyId: ev.companyId, shipmentId: ev.sourceShipmentId, sequence: ev.sequence,
            status: ev.status, occurredAt: new Date(ev.occurredAt), payloadHash: hash, payload: req.body as Prisma.InputJsonValue, result: "IGNORED_OLDER",
          },
        });
      } catch (error) {
        if ((error as { code?: string })?.code !== "P2002") throw error;
        const again = await prisma.chaipaiCallbackEvent.findUnique({ where: { eventId: ev.eventId }, select: { payloadHash: true } });
        if (again?.payloadHash !== hash) { fail(res, 409, "VALIDATION_ERROR", "这个 eventId 已经用来发过别的内容"); return; }
        reply("DUPLICATE");
        return;
      }
      reply("IGNORED_OLDER");
      return;
    }
    const isOlder = !!shipment.chaipaiState && ev.sequence <= shipment.chaipaiState.lastSequence;

    try {
      // 补送签收 / 确认丢失不碰派送单，不用去拆派仓取司机车牌和照片（取不到也就不会 503）
      const info = !isOlder && !followUpOf(ev) && (ev.status === "OUT_FOR_DELIVERY" || ev.status === "DELIVERED")
        ? await prepareLastmileInfo(cfg, ev)
        : null;
      const out = await applyEvent(ev, hash, req.body, shipment.companyId, info);
      /* 财务系统2 扣货名单（2026-11-19 第 9 期，接口⑧ 老板 2026-11-19 定）：拆派仓说「派送中」时货已经出去了，拦不住 ——
         照收（不拒收，拒收只会让两边对不上），名单上的记一条日志、打一行警告。老板首页的警报由财务拉运单时自己报
         （财务系统2 ADR 0142），物流不另报。事务已经提交、不等它：记失败不影响回传 */
      const wentOut = (out as { wentOut?: string | null }).wentOut;
      if (wentOut) void noteChaipaiRelease(wentOut);
      if (out.changed) {
        // 回传不是登录用户，publishAfterWrite 不推；这里自己告诉在线页面「运单变了」
        realtimeHub.publish({
          companyId: shipment.companyId,
          topic: "shipping",
          actor: { userId: OPERATOR.operatorId, role: "staff", agentId: null },
          ...(out.clientId ? { clientIds: [out.clientId] } : {}),
        });
      }
      reply(out.result);
    } catch (error) {
      if (error instanceof NeedsManualError) {
        logger.error("拆派仓回传：要人工处理，先不办（理顺后请拆派仓补发这条）", { eventId: ev.eventId, sourceShipmentId: ev.sourceShipmentId, 原因: error.message });
        fail(res, 503, "INTERNAL_ERROR", "这票要人工处理，请稍后重发");
        return;
      }
      if (error instanceof RetryLaterError) {
        logger.warn("拆派仓回传：暂时办不了，让拆派仓过一会儿重发", { eventId: ev.eventId, 原因: error.message });
        fail(res, 503, "INTERNAL_ERROR", "暂时办不了，请稍后重发");
        return;
      }
      // 两条不同内容的回传同时用了同一个 eventId（消息记录主键撞了）；别的唯一约束冲突照常当 500，让拆派仓重发
      const p2002OnEvent = (error as { code?: string; meta?: { target?: unknown } })?.code === "P2002"
        && JSON.stringify((error as { meta?: { target?: unknown } }).meta?.target ?? "").match(/event_id|eventId|chaipai_callback_events/) !== null;
      if (error instanceof EventIdReusedError || p2002OnEvent) {
        fail(res, 409, "VALIDATION_ERROR", "这个 eventId 已经用来发过别的内容");
        return;
      }
      throw error;
    }
  });
}
