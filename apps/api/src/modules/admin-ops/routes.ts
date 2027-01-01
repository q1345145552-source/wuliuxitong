// B-7: 已从 node:sqlite 迁移到 Prisma + PostgreSQL（2026-05-20）
import { HoldBlockedError, assertReleasable, toCandidate } from "../finance2-holds/gate";
import { finance2HoldsConfig } from "../finance2-holds/config";
import { ShipmentsNotFoundError, lockAndSyncParents, lockShipmentsChildrenFirst } from "../shipments/lock-shipments";
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { syncParentStatusFromChildren } from "../shipments/parent-status";
import { whrBucket, taskBucket, isDead } from "../finance/money-rules";
import { holdsWholeOrder, metricByPieceShare, reconcileFamilyMetric } from "../shipments/split-metrics";
import type { MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import { sanitizeRemarkForClient } from "../core/client-privacy";
import { companyContainerNosForMasking } from "../core/container-nos";
import { productNamesLabel } from "../../../../../packages/shared-types/product-names";
import { EXCLUDE_FCL_SHIPMENT, ONLY_FCL_SHIPMENT } from "../core/fcl-scope";
import { nextSequenceValue } from "../core/number-sequence";
import { PENDING_INBOUND } from "../arrival-notices/rules";
import { LASTMILE_DISPATCHABLE_STATUSES } from "../../../../../packages/shared-types/shipment-status";
import { BusinessError, isBusinessError } from "../core/business-error";
import { UPLOAD_IMAGE_MAX_BASE64, uploadTooLargeMessage } from "../core/upload-limit";
import { sniffImageBase64 } from "../core/image-sniff";
import {
  MAX_SIGN_PHOTOS, SignPhotoRuleError, addSignPhoto, checkSignImageBase64, dropExtrasSameAsMain, parseSignPhotoRef,
  readSignPhoto, signPhotoCountsFor, signPhotoRefsFor, voidSignPhoto,
} from "./sign-photos";
import { displayNoFrom, displayNoOr, displayNosForMessage, loadDisplayFamilies, loadDisplayTrackingNos } from "../shipments/display-tracking-no";
import { readSnapshot } from "../shipments/read-snapshot";

/**
 * 同一票货重复进派送单时抛这个，调用方转成 400 而不是 500。
 * reason：给前端认的原因（建派送单那条路放进回话 data.reason，2026-12-30 没分柜不显示 -1 第二批，Codex 审查第 3 轮）——
 * DELIVERING 还在别的派送单派送中（前端弹改派确认）；PASTE_PICK_CHANGED 粘贴勾上的那张变了（前端重拉列表、撤掉、请员工重新确认）；
 * 别的都是 CONFLICT。原来前端只看话里有没有「派送中」三个字，单号里正好带这三个字就会误弹改派
 * blockedShipmentIds：只有「原单上已经开过派送单」那道拦带（被挡的那几张子单的 id，回话 data.blockedShipmentIds）——
 * 新页面把那句话留在建单按钮下面，员工把这几张都去掉才收（2026-12-31 老板「改」：原来 2.2 秒的提示还没看完就收了）；
 * 原因码照旧 CONFLICT，老页面不认这个字段，照旧弹提示
 * delivering：DELIVERING 带（回话 data.delivering）—— 现在查到的全部在途派送单，一行一条「派送单行 id、哪票货、在哪张派送单上」；
 * 新页面确认改派以后原样交回来（confirmedMoves），后台只挪这几行（2026-12-31 两家审查第 15 轮 Codex 第 2 条、第 16 轮第 1、2 条）
 */
type ConflictReason = "DELIVERING" | "PASTE_PICK_CHANGED" | "HOLD" | "CONFLICT";
/** 一行在途派送单：派送单行 id、哪票货（运单 id）、在哪张派送单上 */
type DeliveringPair = { id: string; shipmentId: string; deliveryNo: string };
class LastmileConflictError extends Error {
  readonly reason: ConflictReason;
  readonly blockedShipmentIds?: string[];
  readonly delivering?: DeliveringPair[];
  constructor(message: string, reason: ConflictReason = "CONFLICT", extra: { blockedShipmentIds?: string[]; delivering?: DeliveringPair[] } = {}) {
    super(message);
    this.name = "LastmileConflictError";
    this.reason = reason;
    this.blockedShipmentIds = extra.blockedShipmentIds;
    this.delivering = extra.delivering;
  }
}

/** 选中的运单不存在或不属于当前公司；整车事务必须一起回滚 */
class LastmileShipmentNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LastmileShipmentNotFoundError";
  }
}

/** Decimal | null → number */
function decToNumber(value: Prisma.Decimal | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return Number(value.toString());
}

/**
 * 注册管理员运营侧（LMP/关务/末端/结算）接口。
 */
export function registerAdminOpsRoutes(app: MinimalHttpApp): void {
  app.get("/admin/lmp/rates", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const rows = await prisma.adminLmpRate.findMany({
      where: { companyId: auth.companyId },
      orderBy: { updatedAt: "desc" },
    });
    ok(res, {
      items: rows.map((item) => ({
        id: item.id,
        routeCode: item.routeCode,
        supplierName: item.supplierName,
        transportMode: item.transportMode,
        seasonTag: item.seasonTag,
        supplierCost: decToNumber(item.supplierCost),
        quotePrice: decToNumber(item.quotePrice),
        currency: item.currency,
        effectiveFrom: item.effectiveFrom,
        effectiveTo: item.effectiveTo ?? undefined,
        updatedAt: item.updatedAt.toISOString(),
      })),
    });
  });

  app.post("/admin/lmp/rates", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as {
      routeCode?: string;
      supplierName?: string;
      transportMode?: string;
      seasonTag?: string;
      supplierCost?: number;
      quotePrice?: number;
      currency?: string;
      effectiveFrom?: string;
      effectiveTo?: string;
    };
    const routeCode = body.routeCode?.trim();
    const supplierName = body.supplierName?.trim();
    const transportMode = body.transportMode?.trim();
    const seasonTag = body.seasonTag?.trim();
    const supplierCost = Number(body.supplierCost);
    const quotePrice = Number(body.quotePrice);
    if (!routeCode || !supplierName || !transportMode || !seasonTag || !Number.isFinite(supplierCost) || !Number.isFinite(quotePrice)) {
      fail(res, 400, "BAD_REQUEST", "invalid lmp rate payload");
      return;
    }
    const id = `lmp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await prisma.adminLmpRate.create({
      data: {
        id,
        companyId: auth.companyId,
        routeCode,
        supplierName,
        transportMode,
        seasonTag,
        supplierCost,
        quotePrice,
        currency: body.currency?.trim() || "CNY",
        // 没填生效日就是「北京时间的今天」（原来取 UTC 的今天，北京早上 8 点前填的记成昨天，2026-09-29）
        effectiveFrom: body.effectiveFrom?.trim() || new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10),
        effectiveTo: body.effectiveTo?.trim() || null,
      },
      select: { id: true, updatedAt: true },
    });
    ok(res, { id: created.id, updatedAt: created.updatedAt.toISOString() });
  });

  app.get("/admin/customs/cases", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const rows = await prisma.adminCustomsCase.findMany({
      where: { companyId: auth.companyId },
      orderBy: { updatedAt: "desc" },
    });
    const shipmentIds = [...new Set(rows.map((r) => r.shipmentId).filter((v): v is string => Boolean(v)))];
    const shipments = await prisma.shipment.findMany({
      // 顺带带上公司（2026-08-27）：这些 id 本来就是从本公司的案件里取的，
      // 现在是安全的，但明着写一道，免得以后谁改了上游就漏了
      where: { id: { in: shipmentIds }, companyId: auth.companyId },
      select: { id: true, trackingNo: true },
    });
    const tnMap = new Map(shipments.map((s) => [s.id, s.trackingNo]));
    ok(res, {
      items: rows.map((item) => ({
        id: item.id,
        shipmentId: item.shipmentId ?? undefined,
        shipmentTrackingNo: item.shipmentId ? (tnMap.get(item.shipmentId) ?? null) : null,
        orderId: item.orderId ?? undefined,
        status: item.status,
        remark: item.remark ?? undefined,
        updatedAt: item.updatedAt.toISOString(),
      })),
    });
  });

  app.post("/admin/customs/cases", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { shipmentId?: string; orderId?: string; status?: string; remark?: string };
    const status = body.status?.trim();
    if (!status) {
      fail(res, 400, "BAD_REQUEST", "status is required");
      return;
    }
    const VALID_CUSTOMS_STATUSES = ["pending", "inspection", "cleared", "rejected"];
    if (!VALID_CUSTOMS_STATUSES.includes(status)) {
      fail(res, 400, "BAD_REQUEST", `status must be one of: ${VALID_CUSTOMS_STATUSES.join(", ")}`);
      return;
    }
    const id = `cus_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await prisma.adminCustomsCase.create({
      data: {
        id,
        companyId: auth.companyId,
        shipmentId: body.shipmentId?.trim() || null,
        orderId: body.orderId?.trim() || null,
        status,
        remark: body.remark?.trim() || null,
      },
      select: { id: true, updatedAt: true },
    });
    ok(res, { id: created.id, updatedAt: created.updatedAt.toISOString() });
  });

  app.get("/admin/lastmile/orders", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    /**
     * ⚠️⚠️ 这里必须用 select 一个个点名要字段，**绝不能用 include 或不写 select**。
     *
     * 2026-08-22 实测：原来这里是 include（等于把所有标量字段都查出来），
     * 而这张表里 `signImageBase64`（数据库列 sign_product_image_base64）存的是签收凭证 base64 原图 ——
     * 570 条派送单里 553 条带图，**光图片就 181 MB，最大单张 4.9 MB**。
     * nginx 日志实测：这个接口**平均每次返回 113 MB**，118 次调用烧掉 13.4 GB 流量。
     *
     * 后果是三重的：
     *   ① 后端每被调一次就吞 100 多 MB 内存 —— 线上 API 因此**每 6 天被 V8 堆撑爆一次**
     *      （日志原话：FATAL ERROR: JavaScript heap out of memory，崩时已跑 144 小时）
     *   ② 员工每打开一次「尾端派送」就要下 113 MB，页面自然慢（用户原话：「每次都加载很慢」）
     *   ③ 白烧流量
     *
     * 而页面上那些图**只显示成 40×40 的缩略图** —— 为了一个指甲盖大的图下载 113 MB。
     *
     * 现在列表只回一个「有没有图」的布尔值；真要看图时走
     * `/admin/lastmile/sign-image?id=xxx` 单张取。
     * （CLAUDE.md 第 3 条早就写了「大数据量字段不要随列表返回」，这里是同一个错换了个地方。）
     */
    /* scope=fcl 只看整柜的派送单，默认只看普通运单的（老板 2026-09-23：
       「整柜的尾端单独在页面里弄」）。整柜那一页传 scope=fcl，
       普通尾端派送页不传 —— 两边各看各的，不混在一起。 */
    const scope = String((req.query as any)?.scope ?? "").trim();
    const fclFilter = scope === "fcl"
      ? { shipment: ONLY_FCL_SHIPMENT }
      : { shipment: EXCLUDE_FCL_SHIPMENT };
    /* 派送单和家底在同一个时刻读（只读快照，2026-12-30 第二批 Codex 审查第 3 轮）。
       每票对外显示的号（规矩见 packages/shared-types/display-tracking-no.ts）：没分柜的子单写原单号，跟箱子标签一样。
       只给人看 —— 签收、补传、撤销、删除、看凭证照旧认派送单 id，搜索两样号都认 */
    const { rows, displayNos } = await readSnapshot(async (tx) => {
      const rows = await tx.adminLastmileOrder.findMany({
        where: { companyId: auth.companyId, ...fclFilter },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          deliveryNo: true,
          shipmentId: true,
          deliveryDate: true,
          carrierName: true,
          externalTrackingNo: true,
          driverName: true,
          licensePlate: true,
          phoneNumber: true,
          status: true,
          updatedAt: true,
          // signImageBase64（数据库列 sign_product_image_base64）故意不查 —— 见上面那段
          shipment: {
            select: {
              trackingNo: true,
              // 算显示号要用（2026-12-30 没分柜不显示 -1 第二批）
              parentTrackingNo: true,
              itemName: true,
              packageCount: true,
              packageUnit: true,
              order: {
                select: {
                  clientId: true,
                  receiverNameTh: true,
                  receiverPhoneTh: true,
                  receiverAddressTh: true,
                  // 卡片上的品名要把全部产品名带出来（2026-09-10，老板反馈「品类不全」）；
                  // shipment.itemName 只存了第一个产品名，见 packages/shared-types/product-names.ts
                  products: { orderBy: { sortOrder: "asc" }, select: { itemName: true, sortOrder: true } },
                  client: {
                    select: {
                      name: true,
                      phone: true,
                      addresses: {
                        orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }],
                        take: 1,
                        select: {
                          contactName: true,
                          contactPhone: true,
                          addressDetail: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });
      const displayNos = await loadDisplayTrackingNos(
        tx,
        auth.companyId,
        rows.flatMap((r) => (r.shipment ? [{ trackingNo: r.shipment.trackingNo, parentTrackingNo: r.shipment.parentTrackingNo }] : [])),
      );
      return { rows, displayNos };
    });

    // 「这条有没有签收图」单独用一次轻量查询算出来：只取 id，不碰图片内容。
    // 用 `not: null` + `not: ""` 是因为历史数据里两种空值都有。
    const withImageIds = new Set(
      (await prisma.adminLastmileOrder.findMany({
        where: {
          companyId: auth.companyId,
          AND: [{ signImageBase64: { not: null } }, { signImageBase64: { not: "" } }],
        },
        select: { id: true },
      })).map((r) => r.id),
    );
    // 签收图多张（2026-12-24）：每行现在有效几张（第一张 + 补传没作废的），只数不读图
    const photoCounts = await signPhotoCountsFor(prisma, auth.companyId, rows.map((r) => r.id), withImageIds);
    ok(res, {
      items: rows.map((item) => {
        const order = item.shipment?.order;
        const defaultAddress = order?.client?.addresses[0];
        return {
          id: item.id,
          deliveryNo: item.deliveryNo,
          shipmentId: item.shipmentId,
          trackingNo: item.shipment?.trackingNo ?? item.shipmentId,
          displayTrackingNo: item.shipment ? displayNos.get(item.shipment.trackingNo) ?? item.shipment.trackingNo : item.shipmentId,
          clientId: order?.clientId ?? null,
          clientName: order?.client?.name ?? null,
          // 收货人没填就留空（页面显示「收货人未填写」），不拿客户名字顶上：名字只给内部看、不是收货人（2026-09-19）
          receiverName: order?.receiverNameTh || defaultAddress?.contactName || null,
          receiverPhone: order?.receiverPhoneTh || defaultAddress?.contactPhone || order?.client?.phone || null,
          receiverAddress: order?.receiverAddressTh || defaultAddress?.addressDetail || null,
          itemName: productNamesLabel(order?.products, item.shipment?.itemName) || null,
          packageCount: item.shipment?.packageCount ?? null,
          packageUnit: item.shipment?.packageUnit ?? null,
          deliveryDate: item.deliveryDate,
          carrierName: item.carrierName,
          externalTrackingNo: item.externalTrackingNo,
          driverName: item.driverName,
          licensePlate: item.licensePlate,
          phoneNumber: item.phoneNumber,
          // 只告诉前端「有没有图」，图本身走 /admin/lastmile/sign-image 单张取
          hasSignImage: withImageIds.has(item.id),
          signPhotoCount: photoCounts.get(item.id) ?? 0,
          status: item.status,
          updatedAt: item.updatedAt.toISOString(),
        };
      }),
    });
  });

  /**
   * WD 创建后，按客户导出客户签收单。
   *
   * 必须显式传 clientId；同一辆车可有多个客户和地址，服务端先收窄范围，
   * 返回结构也不查询柜号，防止客户模板误带其它客户或内部柜号。
   */
  app.get("/admin/lastmile/customer-export-data", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const deliveryNo = req.query.deliveryNo?.trim() ?? "";
    const clientId = req.query.clientId?.trim() ?? "";
    if (!deliveryNo || !clientId) {
      fail(res, 400, "BAD_REQUEST", "deliveryNo 和 clientId 为必填");
      return;
    }

    /* 派送单和家底在同一个时刻读（只读快照，2026-12-30 第二批 Codex 审查第 3 轮）：签收单要交到客户手上。
       签收单「单号」那一格写对外显示的号（2026-12-26）：没分柜的子单写原单号，跟箱子标签、客户手上的号一样 */
    const { rows, displayNos } = await readSnapshot(async (tx) => {
      const rows = await tx.adminLastmileOrder.findMany({
        where: { companyId: auth.companyId, deliveryNo },
        orderBy: { updatedAt: "asc" },
        select: {
          id: true,
          carrierName: true,
          driverName: true,
          licensePlate: true,
          phoneNumber: true,
          deliveryDate: true,
          status: true,
          shipment: {
            select: {
              trackingNo: true,
              parentTrackingNo: true,
              itemName: true,
              packageCount: true,
              packageUnit: true,
              weightKg: true,
              volumeM3: true,
              remark: true,
              // 只用来抹备注里的柜号（2026-09-28 审查修复 #2 同类）：签收单是给客户签字的，员工手写在备注里的柜号不能印上去
              containerItems: { select: { container: { select: { containerNo: true } } } },
              order: {
                select: {
                  clientId: true,
                  itemName: true,
                  packageCount: true,
                  packageUnit: true,
                  weightKg: true,
                  volumeM3: true,
                  receiverNameTh: true,
                  receiverPhoneTh: true,
                  receiverAddressTh: true,
                  client: {
                    select: {
                      phone: true,
                      addresses: {
                        orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }],
                        take: 1,
                        select: { contactName: true, contactPhone: true, addressDetail: true, label: true },
                      },
                    },
                  },
                  products: {
                    orderBy: { sortOrder: "asc" },
                    select: {
                      itemName: true,
                      packageCount: true,
                      lengthCm: true,
                      widthCm: true,
                      heightCm: true,
                      weightKg: true,
                    },
                  },
                  // 取订单完整父子家族；不能只看当前 WD，子单可能在其它 WD。
                  shipments: {
                    select: {
                      trackingNo: true,
                      parentTrackingNo: true,
                      packageCount: true,
                      weightKg: true,
                      volumeM3: true,
                    },
                  },
                },
              },
            },
          },
        },
      });
      const picked = rows.filter((row) => row.shipment.order?.clientId === clientId);
      const displayNos = picked.length > 0 ? await loadDisplayTrackingNos(tx, auth.companyId, picked.map((row) => row.shipment)) : new Map<string, string>();
      return { rows, displayNos };
    });
    if (rows.length === 0) {
      fail(res, 404, "NOT_FOUND", "派送单不存在");
      return;
    }
    const selectedRows = rows.filter((row) => row.shipment.order?.clientId === clientId);
    if (selectedRows.length === 0) {
      fail(res, 404, "NOT_FOUND", "这张派送单里没有该客户");
      return;
    }

    const firstOrder = selectedRows[0].shipment.order;
    const defaultAddress = firstOrder?.client?.addresses?.[0];
    // 收货人没填就留空，让收货人在签收单上现场写；不能退到客户名字——这张单要交给收货人签字，
    // 客户名字只给内部看（2026-09-19，线上订单全都没填泰国收货人，退到名字的有 265 张）
    const contactName = firstOrder?.receiverNameTh?.trim() || defaultAddress?.contactName || "";
    const contactPhone = firstOrder?.receiverPhoneTh?.trim() || defaultAddress?.contactPhone || firstOrder?.client?.phone || "";
    const address = firstOrder?.receiverAddressTh?.trim() || defaultAddress?.addressDetail || "";
    const splitParentTrackingNos = new Set<string>();
    const splitParentsWithMissingWeight = new Set<string>();
    const splitParentsWithMissingVolume = new Set<string>();
    for (const row of selectedRows) {
      if (row.shipment.parentTrackingNo) {
        splitParentTrackingNos.add(row.shipment.parentTrackingNo);
        if (row.shipment.weightKg == null) splitParentsWithMissingWeight.add(row.shipment.parentTrackingNo);
        if (row.shipment.volumeM3 == null) splitParentsWithMissingVolume.add(row.shipment.parentTrackingNo);
      }
      for (const child of row.shipment.order?.shipments ?? []) {
        if (!child.parentTrackingNo) continue;
        splitParentTrackingNos.add(child.parentTrackingNo);
        if (child.weightKg == null) splitParentsWithMissingWeight.add(child.parentTrackingNo);
        if (child.volumeM3 == null) splitParentsWithMissingVolume.add(child.parentTrackingNo);
      }
    }
    // 签收单给客户签字：备注里的柜号按「这票货的柜 + 本公司全部柜号」抹（2026-09-28）
    // 签收单是给这个客户签字的：他自己的运单号不抹
    const maskContainerNos = await companyContainerNosForMasking(
      auth.companyId,
      [clientId],
      selectedRows.flatMap((row) => row.shipment.containerItems.map((it) => it.container.containerNo)),
    );
    const shipments = selectedRows.map((row) => {
      const shipment = row.shipment;
      const order = shipment.order;
      // 子单缺件数时宁可输出 0，也不能再回退成订单整票件数。
      const packageCount = shipment.packageCount
        ?? (shipment.parentTrackingNo ? 0 : (order?.packageCount ?? 0));
      const isSplitParent = !shipment.parentTrackingNo && splitParentTrackingNos.has(shipment.trackingNo);
      const familyKey = shipment.parentTrackingNo ?? shipment.trackingNo;
      const familyRows = (order?.shipments ?? [])
        .filter((part) => (part.parentTrackingNo ?? part.trackingNo) === familyKey)
        .map((part) => ({ ...part, key: part.trackingNo, isParent: !part.parentTrackingNo }));
      if (!familyRows.some((part) => part.key === shipment.trackingNo)) {
        familyRows.push({
          trackingNo: shipment.trackingNo,
          parentTrackingNo: shipment.parentTrackingNo,
          packageCount,
          weightKg: shipment.weightKg,
          volumeM3: shipment.volumeM3,
          key: shipment.trackingNo,
          isParent: !shipment.parentTrackingNo,
        });
      }
      const familyHasChildren = familyRows.some((part) => !!part.parentTrackingNo);
      const weightFamily = reconcileFamilyMetric(
        order?.weightKg,
        order?.packageCount,
        familyRows.map((part) => ({ ...part, pieceCount: part.packageCount, value: part.weightKg })),
        2,
      );
      const volumeFamily = reconcileFamilyMetric(
        order?.volumeM3,
        order?.packageCount,
        familyRows.map((part) => ({ ...part, pieceCount: part.packageCount, value: part.volumeM3 })),
        3,
      );
      // 历史手工分柜只扣了父单件数，子单重量/体积为空、父单仍留着整票总量。
      // 空子单按件数补算，父单吸收舍入余数或不守恒差额。
      const weightKg = familyHasChildren && weightFamily[shipment.trackingNo] != null
        ? weightFamily[shipment.trackingNo]
        : (isSplitParent && splitParentsWithMissingWeight.has(shipment.trackingNo)
        ? metricByPieceShare(order?.weightKg, packageCount, order?.packageCount, 2)
        : (shipment.weightKg == null
          ? metricByPieceShare(order?.weightKg, packageCount, order?.packageCount, 2)
          : decToNumber(shipment.weightKg)));
      const volumeM3 = familyHasChildren && volumeFamily[shipment.trackingNo] != null
        ? volumeFamily[shipment.trackingNo]
        : (isSplitParent && splitParentsWithMissingVolume.has(shipment.trackingNo)
        ? metricByPieceShare(order?.volumeM3, packageCount, order?.packageCount, 3)
        : (shipment.volumeM3 == null
          ? metricByPieceShare(order?.volumeM3, packageCount, order?.packageCount, 3)
          : decToNumber(shipment.volumeM3)));
      /**
       * 产品行展不展开：
       *   · 没分过柜的整票 → 展开（一直如此）；
       *   · 分柜的子单 / 父单 → 原来一律不展开（货拆在几处时会把整张订单的件数重复印出来）。
       *     但现在装柜一律切子单，整票装柜的货也成了子单，于是全被压成一行（2026-10-07，老板：「导出没有分详细」）。
       *     整张订单的货全在这一票时照样展开（判断见 holdsWholeOrder），合计数用本票自己的，前端按产品分摊。
       */
      const unsplit = !shipment.parentTrackingNo && !isSplitParent;
      const splitButWhole = !unsplit
        && holdsWholeOrder(shipment.trackingNo, packageCount, order?.shipments ?? [], order?.products ?? []);
      return {
        lastmileOrderId: row.id,
        trackingNo: shipment.trackingNo,
        displayTrackingNo: displayNos.get(shipment.trackingNo) ?? shipment.trackingNo,
        parentTrackingNo: shipment.parentTrackingNo ?? "",
        // 不展开产品行时整票只有一行，品名必须把全部产品名带上，不能只印第一个（2026-09-10）
        itemName: productNamesLabel(order?.products, shipment.itemName || order?.itemName || ""),
        packageCount,
        packageUnit: shipment.packageUnit || order?.packageUnit || "",
        // ⚠️ 这里**必须原样下发 null**，不能 `?? 0`（2026-08-26 修）。
        // 上面那一大段已经会在「订单也没填」时正确返回 null，
        // 结果被这一句抹成 0，导出的客户签收单上就印成「0 m³ / 0 kg」——
        // 那是给客户签字的纸质单据，等于白纸黑字说这箱货没有重量。
        // 生成器早就会把 null 写成空格子了，问题一直卡在这一句。
        weightKg: weightKg ?? null,
        volumeM3: volumeM3 ?? null,
        // 这张单装过的柜号已经并进 maskContainerNos（上面按「这个客户自己的运单号不抹」统一过滤过）
        remark: sanitizeRemarkForClient(shipment.remark || "", true, maskContainerNos),
        status: row.status,
        containerNos: [],
        receiverName: order?.receiverNameTh?.trim() || contactName,
        receiverPhone: order?.receiverPhoneTh?.trim() || contactPhone,
        receiverAddress: order?.receiverAddressTh?.trim() || address,
        products: (unsplit || splitButWhole ? (order?.products ?? []) : []).map((product) => ({
          itemName: product.itemName,
          packageCount: product.packageCount,
          lengthCm: product.lengthCm,
          widthCm: product.widthCm,
          heightCm: product.heightCm,
          weightKg: product.weightKg,
        })),
        // 新展开的分柜单：方数/重量用本票合计按产品分摊，跟不展开时印的合计一模一样（没分过柜的照旧按产品行自己算）
        productLinesKeepTotals: splitButWhole,
      };
    });
    const first = selectedRows[0];
    ok(res, {
      containerId: "",
      containerNo: "",
      containerType: "",
      origin: "",
      destination: "",
      carrierInfo: "",
      deliveryNo,
      scope: "customer",
      carrierName: first.carrierName,
      driverName: first.driverName ?? "",
      licensePlate: first.licensePlate ?? "",
      phoneNumber: first.phoneNumber ?? "",
      deliveryDate: first.deliveryDate ?? "",
      status: selectedRows.every((row) => row.status === "SIGNED") ? "SIGNED" : "DELIVERING",
      customerCount: 1,
      shipmentCount: shipments.length,
      signedCount: shipments.filter((shipment) => shipment.status === "SIGNED").length,
      totalPackageCount: shipments.reduce((sum, shipment) => sum + Number(shipment.packageCount || 0), 0),
      totalVolumeM3: Number(shipments.reduce((sum, shipment) => sum + Number(shipment.volumeM3 || 0), 0).toFixed(3)),
      totalWeightKg: Number(shipments.reduce((sum, shipment) => sum + Number(shipment.weightKg || 0), 0).toFixed(2)),
      containerNos: [],
      customers: [{
        clientId,
        contactName,
        contactPhone,
        address,
        addressLabel: defaultAddress?.label || "",
        shipments,
      }],
      generatedAt: new Date().toISOString(),
    });
  });

  /**
   * 单独取一张签收凭证（2026-08-22 新增）。
   *
   * 配合上面列表接口的瘦身：列表只回 hasSignImage，用户点「看凭证」时才来这里取那一张。
   * 一次只查一条、只取图片一个字段，最大 4.9 MB —— 而原来是一次 113 MB。
   *
   * ⚠️ 必须带 companyId 查，别只按 id 查（同文件里创建派送单那处就是漏了公司条件的反面教材）。
   */
  app.get("/admin/lastmile/sign-image", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = typeof req.query?.id === "string" ? req.query.id.trim() : "";
    if (!id) {
      fail(res, 400, "BAD_REQUEST", "id 为必填");
      return;
    }
    const row = await prisma.adminLastmileOrder.findFirst({
      where: { id, companyId: auth.companyId },
      select: { signImageBase64: true },
    });
    if (!row) {
      fail(res, 404, "NOT_FOUND", "派送单不存在");
      return;
    }
    ok(res, { signImageBase64: row.signImageBase64 || null });
  });

  /* ===== 签收图多张（2026-12-24，规则见 ./sign-photos.ts）=====
     上面 /admin/lastmile/sign-image 只给第一张，留给上线那一刻还开着的老页面；新页面走下面这几个。 */

  // 这一行现在有效的签收图编号（第一张在前），图走 /admin/lastmile/sign-photo 单张取
  app.get("/admin/lastmile/sign-photos", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = typeof req.query?.id === "string" ? req.query.id.trim() : "";
    if (!id) { fail(res, 400, "BAD_REQUEST", "id 为必填"); return; }
    const row = await prisma.adminLastmileOrder.findFirst({
      where: { id, companyId: auth.companyId },
      select: { id: true, status: true },
    });
    if (!row) { fail(res, 404, "NOT_FOUND", "派送单不存在"); return; }
    const refs = (await signPhotoRefsFor(prisma, auth.companyId, [row])).get(row.id) ?? [];
    ok(res, { refs, max: MAX_SIGN_PHOTOS, status: row.status });
  });

  // 单张取（只认这一行的图；作废的不给）
  app.get("/admin/lastmile/sign-photo", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = typeof req.query?.id === "string" ? req.query.id.trim() : "";
    const ref = parseSignPhotoRef(req.query?.ref);
    if (!id || !ref) { fail(res, 400, "BAD_REQUEST", "id 和 ref 为必填"); return; }
    const row = await prisma.adminLastmileOrder.findFirst({
      where: { id, companyId: auth.companyId },
      select: { shipmentId: true },
    });
    const photo = row ? await readSignPhoto(prisma, auth.companyId, ref, [row.shipmentId], id) : null;
    if (!photo) { fail(res, 404, "NOT_FOUND", "这张签收图不在了（可能刚被作废），请关掉重新打开"); return; }
    ok(res, photo);
  });

  // 补传一张：只给已签收的行，每票最多 5 张（员工、管理员都能传）
  app.post("/admin/lastmile/sign-photos", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { id?: unknown; imageBase64?: unknown };
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) { fail(res, 400, "BAD_REQUEST", "id 为必填"); return; }
    const image = checkSignImageBase64(body.imageBase64);
    if (!image.ok) { fail(res, 400, "VALIDATION_ERROR", image.message); return; }
    try {
      const result = await addSignPhoto(auth.companyId, id, image, { userId: auth.userId, userName: auth.name ?? "" });
      if (!result) { fail(res, 404, "NOT_FOUND", "派送单不存在"); return; }
      // duplicate：这张跟已有的一模一样，当成传过了（没多存、不占名额）
      ok(res, { count: result.count, max: MAX_SIGN_PHOTOS, duplicate: result.duplicate });
    } catch (e) {
      if (e instanceof SignPhotoRuleError) { fail(res, e.status, e.status === 404 ? "NOT_FOUND" : "VALIDATION_ERROR", e.message); return; }
      throw e;
    }
  });

  // 作废一张：只给管理员；不真删、记下谁什么时候；至少留一张
  app.post("/admin/lastmile/sign-photos/void", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { id?: unknown; ref?: unknown };
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const ref = parseSignPhotoRef(body.ref);
    if (!id || !ref) { fail(res, 400, "BAD_REQUEST", "id 和 ref 为必填"); return; }
    try {
      const result = await voidSignPhoto(auth.companyId, id, ref, { userId: auth.userId, userName: auth.name ?? "" });
      if (!result) { fail(res, 404, "NOT_FOUND", "派送单不存在"); return; }
      ok(res, { count: result.count, max: MAX_SIGN_PHOTOS });
    } catch (e) {
      if (e instanceof SignPhotoRuleError) { fail(res, e.status, e.status === 404 ? "NOT_FOUND" : "VALIDATION_ERROR", e.message); return; }
      throw e;
    }
  });

  app.post("/admin/lastmile/orders", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { shipmentIds?: string[]; driverName?: string; licensePlate?: string; phoneNumber?: string; status?: string; deliveryNo?: string; deliveryDate?: string; moveFromDelivering?: boolean };
    // 运单列表不是「一串文字」的，当场 400（原来 .map / .trim 直接 500，2026-09-29 实跑发现）；不悄悄丢掉不认识的那几个
    if (body.shipmentIds !== undefined && (!Array.isArray(body.shipmentIds) || body.shipmentIds.some((s: unknown) => typeof s !== "string"))) {
      fail(res, 400, "VALIDATION_ERROR", "运单列表格式不对");
      return;
    }
    const shipmentIds = [...new Set((body.shipmentIds ?? []).map(s => s.trim()).filter(Boolean))];
    /* 被粘贴勾上的那几张（2026-12-30 没分柜不显示 -1 第二批，Codex 审查第 2、3 轮；见下面事务里那一段）：
       [{ shipmentId, trackingNo: 粘的号, how }]，how：shown 粘的原单号、没分柜那张（还得是整票）；own 粘的就是它自己的号（号没改、原单还没拆出子单）。
       只能是这一车里的票、一张一条（重复的 400）；单号去掉首尾空白不能是空的（中间的空格照留，线上有带空格的号）。
       新页面才带，老页面不带照旧；员工自己勾的页面不交 */
    type PastePickIn = { shipmentId: string; trackingNo: string; how: "own" | "shown" };
    const rawPicks = (req.body as { pastePicks?: unknown } | undefined)?.pastePicks;
    const pickOk = (p: unknown): p is PastePickIn => {
      if (!p || typeof p !== "object") return false;
      const { shipmentId, trackingNo, how } = p as Record<string, unknown>;
      return typeof shipmentId === "string" && shipmentIds.includes(shipmentId.trim())
        && typeof trackingNo === "string" && trackingNo.trim().length > 0 && trackingNo.length <= 128
        && (how === "own" || how === "shown");
    };
    if (rawPicks !== undefined && (!Array.isArray(rawPicks) || !rawPicks.every(pickOk)
      || new Set((rawPicks as PastePickIn[]).map((p) => p.shipmentId.trim())).size !== rawPicks.length)) {
      fail(res, 400, "VALIDATION_ERROR", "粘贴核对的格式不对");
      return;
    }
    const pastePicks = ((rawPicks ?? []) as PastePickIn[]).map((p) => ({ shipmentId: p.shipmentId.trim(), trackingNo: p.trackingNo, how: p.how }));
    const moveFromDelivering = body.moveFromDelivering === true;
    if (body.moveFromDelivering !== undefined && typeof body.moveFromDelivering !== "boolean") {
      fail(res, 400, "VALIDATION_ERROR", "改派标志必须是布尔值");
      return;
    }
    /* 确认改派的是哪几行（2026-12-31 两家审查第 15 轮 Codex 第 2 条）：[{ id, shipmentId, deliveryNo }] = 确认框里列的「派送单行 id、哪票货、在哪张派送单上」。
       原来确认改派只交一个 moveFromDelivering: true，后台再查一遍、查到的全当员工同意了 —— 确认框里只列了一张，
       员工点确定之前另一张被别人派上了别的车，也会一起挪过来（别人那张派送单里就没了它）。
       现在只挪确认过的：查到的在途派送单有一行对不上（换了一辆车、同一辆车里删了又新加的一行、同一行被原地改了车号都算），
       整车不建、回 409 DELIVERING 带上现在的全部，请员工重新确认（第 16 轮第 1、2 条：原来只认「票 + 车」，第一次确认的那行没了、
       同一票又被加回原来那辆车，旧确认照样算数；拆派仓回传把同一行原地并到别的车号上，等锁那一下就变了）。
       新页面才带；老页面只交 true —— 碰上要改派的整车不建、请员工刷新页面（不能再把 true 当成「查到多少挪多少」） */
    const rawConfirmed = (req.body as { confirmedMoves?: unknown } | undefined)?.confirmedMoves;
    const pairOk = (p: unknown): p is DeliveringPair => {
      if (!p || typeof p !== "object") return false;
      const { id, shipmentId, deliveryNo } = p as Record<string, unknown>;
      return typeof id === "string" && typeof shipmentId === "string" && typeof deliveryNo === "string";
    };
    if (rawConfirmed !== undefined && (!Array.isArray(rawConfirmed) || !rawConfirmed.every(pairOk))) {
      fail(res, 400, "VALIDATION_ERROR", "改派确认的格式不对");
      return;
    }
    const pairKey = (row: DeliveringPair) => JSON.stringify([row.id.trim(), row.shipmentId.trim(), row.deliveryNo.trim()]);
    const confirmedMoves = rawConfirmed === undefined ? null : new Set((rawConfirmed as DeliveringPair[]).map(pairKey));
    let driverName = body.driverName?.trim() || "";
    let licensePlate = body.licensePlate?.trim() || "";
    let phoneNumber = body.phoneNumber?.trim() || "";
    let deliveryDate = body.deliveryDate?.trim() || "";
    const status = body.status?.trim() || "DELIVERING";
    const existingDeliveryNo = body.deliveryNo?.trim();
    if (shipmentIds.length === 0) {
      fail(res, 400, "BAD_REQUEST", "at least one shipmentId is required");
      return;
    }
    // 2026-08-31（排查 #33）：状态只认 DELIVERING / SIGNED 两个值。
    // 原来传什么存什么，乱码状态会让签收单导出和「不能重复派送」的判断失灵。
    // 页面不传 status（默认 DELIVERING），这里只挡直接调接口的。
    // 2026-08-31（Codex 复核）：再收紧 —— 新建只许 DELIVERING。传 SIGNED 建单时，
    // 下面照样把运单写成 outForDelivery、轨迹写「正在派送」，还没有签收照片，
    // 单子说签收了、运单说在派送，两边对不上。签收只能走 /admin/lastmile/status。
    // 前端建单从不传 status（LastmileDispatchWorkspace 的 body 里没这个字段；
    // business-api 里带 status 的 createAdminLastmileOrder 无人调用），只挡直接调接口的。
    if (status === "SIGNED") {
      fail(res, 400, "VALIDATION_ERROR", "新建派送单不能直接是已签收，签收请走签收操作");
      return;
    }
    if (status !== "DELIVERING") {
      fail(res, 400, "VALIDATION_ERROR", `状态不合法：${status}。新建派送单只允许 DELIVERING（派送中）`);
      return;
    }
    // 2026-08-06：派送日期在库里是纯文本，原来填什么存什么 ——
    // 生产上真出现过 WD000199 的日期是「20206-08-06」（年份多打一个 0）。
    // 前端那个 <input type="date"> 拦不住五位数年份，只能在这里卡。
    if (deliveryDate) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(deliveryDate);
      const d = m ? new Date(`${deliveryDate}T00:00:00Z`) : null;
      const year = m ? Number(m[1]) : 0;
      const validCalendarDate = !!d && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === deliveryDate;
      // 上下界放宽到 2020～当年+2，够用又能挡住手滑（2 月 30 号这种也会被上面那句挡掉）
      const thisYear = new Date().getUTCFullYear();
      if (!validCalendarDate || year < 2020 || year > thisYear + 2) {
        fail(res, 400, "VALIDATION_ERROR", `派送日期不对：${deliveryDate}。正确格式是 2026-08-06 这样的年-月-日`);
        return;
      }
    }
    // 复用已有派送单号（追加模式）；新号在下面写单的事务里再算
    let deliveryNo = existingDeliveryNo ?? "";
    if (existingDeliveryNo) {
      /* 追加到已有派送单：这里只看这个号有没有过。司机、车牌、电话、派送日期到下面事务里锁住这车的行以后再抄
         （2027-01-01 两家审查第 21 轮 Codex 第 1 条：原来在这里就抄、轨迹也在事务外拼好 —— 等锁那一下拆派仓把这车的司机车牌换了 / 补齐了，
         新加的这一票还写旧司机、客户轨迹也写旧司机） */
      const exist = await prisma.adminLastmileOrder.findFirst({ where: { deliveryNo: existingDeliveryNo, companyId: auth.companyId }, select: { id: true } });
      if (!exist) { fail(res, 404, "NOT_FOUND", "deliveryNo not found"); return; }
    }

    // 2026-08-06：原来是「一个运单一个事务」，循环里第 N 个失败时，前 N-1 个已经提交了 ——
    // 运单状态被改成「派送中」、派送单却没建成，留下查不到派送单的孤儿运单（生产实测 3 张）。
    // 现在整车放进**同一个事务**：要么全部成功，要么一条都不写。

    const results: Array<{ id: string; shipmentId: string }> = [];
    let moved = 0;
    const skipped: string[] = [];
    /** 扣货名单的提示（没名单 / 名单太旧 / 配置有问题），放出去了也要告诉员工（Codex 审查第 7 条） */
    let holdNotice: string | null = null;
    try {
      await prisma.$transaction(async (tx) => {
        if (!existingDeliveryNo) {
          /**
           * ⚠️ 算号必须和写单在**同一个事务**里（2026-08-31 改，排查 #13）。
           *
           * 原来是先开一个小事务专门算号：advisory 锁跟着那个小事务一提交就放了，
           * 可这时记录还没写进库 —— 第二个员工紧跟着进来算号，看到的最大号
           * 和第一个人一样，两张派送单拿到同一个 WD 号，两车货混成一车。
           * 现在锁拿到手后算号、写单、一起提交，锁到提交才放，
           * 第二个人必须等第一张单真正落库之后才能算号。
           *
           * ⚠️ 锁序：advisory 锁 2901 放在锁运单之前拿，固定成「2901 → 旧派送单行锁 → 运单行锁」，
           * 全库只有这一处拿 2901，不会跟别的路径成环。
           */
          await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(2901)');
          const last = await tx.adminLastmileOrder.findFirst({
            where: { deliveryNo: { startsWith: "WD" } },
            orderBy: { deliveryNo: "desc" },
            select: { deliveryNo: true },
          });
          const num = last ? parseInt(last.deliveryNo.replace("WD", ""), 10) || 0 : 0;
          // 号只往上加、删了也不回收（2026-09-29 老板选 A）：最大号只是底，真正发号看 number_sequences（core/number-sequence.ts）
          deliveryNo = `WD${String(await nextSequenceValue(tx, "WD", num)).padStart(6, "0")}`;
        }
        /* 锁前一次读完（同一条查询、同一时刻；2026-12-31 两家审查第 19 轮 Codex 第 1 条：原来分两条查，中间有人把一票挪出目标车，
           「已经在目标车上的」还算它、它在别的车上那一行又查到了，就漏问它，员工确认完重发再 409，追加就失败了）：
           ① 追加时目标那车现在的派送单行（哪个状态都算）—— 下面跟要改派的旧行一起按 id 排序上锁（2026-10-18 全系统审查 B-P2-1）；
           ② 这几票在别的派送单里还在派送的那几行（按派送单号、运单排，话里每次一样）。锁完运单以后另外再读一遍（见下面「锁完以后再看一遍」） */
        const picked = new Set(shipmentIds);
        const beforeLock = await tx.adminLastmileOrder.findMany({
          where: {
            companyId: auth.companyId,
            OR: [
              ...(existingDeliveryNo ? [{ deliveryNo: existingDeliveryNo }] : []),
              { shipmentId: { in: shipmentIds }, status: "DELIVERING", deliveryNo: { not: deliveryNo } },
            ],
          },
          select: { id: true, shipmentId: true, deliveryNo: true, status: true },
          orderBy: [{ deliveryNo: "asc" }, { shipmentId: "asc" }],
        });
        const targetRows = existingDeliveryNo ? beforeLock.filter((row) => row.deliveryNo === existingDeliveryNo) : [];
        const targetRowIds = targetRows.map((row) => row.id);
        /** 锁前看到的「已经在这张派送单里的」（追加时）：锁前那一道也不管它们 —— 下面逐票时照旧跳过、不派不挪，问员工要不要改派没意义
            （第 18 轮 Codex 第 1 条 / dsh 建议 1：原来锁前算它、锁后不算，员工确认了锁后列的那几张重发，锁前那一道又把它算进来、再 409，追加就失败了）。
            只给锁前那一道用；锁后那一遍照旧重新读（等锁那一下它可能被挪走了，不能沿用这一份） */
        const hereBefore = new Set(targetRows.map((row) => row.shipmentId));
        /* 这几票在别的派送单里还在派送的那几行（按派送单号、运单排，话里每次一样）：锁完运单以后再读一遍用（锁前那一遍在上面那一条里） */
        const deliveringElsewhere = () => tx.adminLastmileOrder.findMany({
          where: { shipmentId: { in: shipmentIds }, companyId: auth.companyId, status: "DELIVERING", deliveryNo: { not: deliveryNo } },
          select: { id: true, shipmentId: true, deliveryNo: true },
          orderBy: [{ deliveryNo: "asc" }, { shipmentId: "asc" }],
        });
        /** 老页面确认了改派（只交 true、不带确认的是哪几行）：不知道员工看到的是哪几张，不挪，请他刷新（见上面 confirmedMoves）。
            ⚠️ 话里不能有「派送中」三个字：老页面见到 409 + 这三个字会当成改派、弹确认框重发 */
        const oldPageMoving = () => new LastmileConflictError("这个页面是旧版的，要改派得先刷新页面（按 F5），刷新后重新勾选再建。这一车都没有建。");
        /** 还在别的派送单里派送中 → 409 DELIVERING（页面弹改派确认）。话里、回话 data.delivering 里都是现在查到的全部（带派送单行 id）：
            员工重新确认的就是这一整份，新页面拿它整份换掉上一次确认的（第 16 轮 Codex 第 2 条）。
            话里写对外显示的号（2026-12-30 没分柜不显示 -1 第二批）：页面把这句原样放进改派确认框，跟列表上看到的号要一样。
            接下来就是报错回滚，在事务里多查一句没关系；⚠️「派送中」三个字不能动 */
        const deliveringConflict = async (rows: DeliveringPair[]) => {
          const shipments = await tx.shipment.findMany({
            where: { id: { in: shipmentIds }, companyId: auth.companyId },
            select: { id: true, trackingNo: true, parentTrackingNo: true },
          });
          const shown = await displayNosForMessage(tx, auth.companyId, shipments);
          const numbers = new Map(shipments.map((row) => [row.id, displayNoOr(shown, row.trackingNo)]));
          return new LastmileConflictError(
            (moveFromDelivering ? "确认改派以后，派送信息又变了（可能有人同时在派这几票），请重新确认。\n" : "") +
            "下面运单还在别的派送单里派送中：\n" +
            rows.map((row) => `${numbers.get(row.shipmentId) ?? row.shipmentId}（${row.deliveryNo}）`).join("\n") +
            "\n请确认改派后重试，未送达的货不要点签收。",
            "DELIVERING",
            { delivering: rows.map((row) => ({ id: row.id, shipmentId: row.shipmentId, deliveryNo: row.deliveryNo })) },
          );
        };
        const conflicts: DeliveringPair[] = beforeLock
          .filter((row) => row.status === "DELIVERING" && row.deliveryNo !== deliveryNo && picked.has(row.shipmentId) && !hereBefore.has(row.shipmentId))
          .map((row) => ({ id: row.id, shipmentId: row.shipmentId, deliveryNo: row.deliveryNo }));
        if (moveFromDelivering && conflicts.length > 0 && confirmedMoves === null) throw oldPageMoving();
        // 没确认的：没点确认改派的全算；点了的，只认确认框里列过的那几行（行 id、哪票货、哪张派送单都对得上）
        const unconfirmed = moveFromDelivering ? conflicts.filter((row) => !(confirmedMoves as Set<string>).has(pairKey(row))) : conflicts;
        if (unconfirmed.length > 0) throw await deliveringConflict(conflicts);
        // 与签收/删除一致：旧派送单（id 有序）先于运单；锁后重读，保留已签收历史。
        const oldIds = moveFromDelivering ? conflicts.map((row) => row.id) : [];
        // 目标车次的行和要改派的旧行放在一起按 id 排序锁（两个人互相往对方的车里改派也不会反向等）。
        // 记下真锁住了的（等锁那一下被删掉的拿不到；跟锁运单那边一样，每一把 FOR UPDATE 都看拿没拿到行）：下面「这车还在派送」只认这几行
        const lockedRowIds: string[] = [];
        for (const rowId of [...new Set([...targetRowIds, ...oldIds])].sort()) {
          const got = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM admin_lastmile_orders WHERE id = ${rowId} AND company_id = ${auth.companyId} FOR UPDATE`;
          lockedRowIds.push(...got.map((row) => row.id));
        }
        /* 追加只许加到还在派送的车上（2026-10-18 全系统审查 B-P2-1）：原来只在事务外查「这个号有没有过」，
           已经全部签收（页面显示「派送完成」）的车次、甚至刚被删空的车次照样能加进去 —— 旧车次又变回派送中、
           后出发的货记在早就结束的车上。锁住这车的行以后再数一遍「派送中」的（同时在签收 / 删除的会先排完） */
        /** 追加时这车现在还在派送的行（锁住的、没锁住的都在里头），锁住以后一次读完（2027-01-01 两家审查第 22 轮 Codex 第 1～3 条）：
            下面「还能不能往里加」、真要往里写新行之前「抄司机资料」都用这一份 */
        const truckRows = existingDeliveryNo ? await tx.adminLastmileOrder.findMany({
          where: { deliveryNo: existingDeliveryNo, companyId: auth.companyId, status: "DELIVERING" },
          select: { id: true, driverName: true, licensePlate: true, phoneNumber: true, deliveryDate: true },
          orderBy: { id: "asc" },
        }) : [];
        const lockedRowSet = new Set(lockedRowIds);
        const lockedTruckRows = truckRows.filter((row) => lockedRowSet.has(row.id));
        // ⚠️ 话里不能有「派送中」三个字（老页面会当成改派）
        const changedMsg = `派送单 ${existingDeliveryNo} 刚刚有变化（有人同时在往里加运单或签收），这一车都没有加。请刷新页面看一下再追加`;
        /* 还能不能往里加：只认上面锁住的那几行（2026-12-31 两家审查第 19 轮 Codex 第 3 条）—— 目标车次原来的行，加上确认要改派的旧行
           （第 20 轮 Codex 第 1 条：等锁那一下旧行可能被拆派仓原地并进了目标车，它也锁住了、也在派送，车次没结束），都还得是这个车号、还在派送。
           原来数整辆车，别人刚加进来、这里没锁住的一行也算 —— 那一行随后被删掉，车其实已经全部签收 / 删空了，这里照样往里加，旧车次又活过来。
           锁住的那几行没有一行还在派送就不加：车里只剩没锁住的行在派送，这里看不住它，说一声刚刚有变化、请员工刷新再追加；都没了说已经全部签收 */
        if (existingDeliveryNo && lockedTruckRows.length === 0) {
          throw new LastmileConflictError(truckRows.length > 0
            ? changedMsg
            : `派送单 ${existingDeliveryNo} 已经全部签收（或已经删空了），不能再往里加运单。请新建一个派送单`);
        }
        /**
         * ⚠️⚠️ **锁序：先把这批运单按 id 排序全部锁完，再逐个干活**（2026-08-29 改）。
         *
         * 原来是在循环里「锁子单 → 干活 → 锁父单 → 下一个子单」，两个毛病：
         *   ① shipmentIds 是前端传什么顺序就什么顺序，两个员工同时给
         *      同一批货建派送单、顺序相反，就是最经典的反向等待死锁；
         *   ② 父单锁夹在两个子单锁中间 —— 本事务拿着父单 P 去要子单 S2，
         *      「推进柜子状态」那条路（containers/routes.ts ~429）却是
         *      先锁完所有子单（有序）再锁父单，它拿着 S2 来要 P。**成环。**
         *
         * 现在统一成跟柜子那条路一样的【全部子单（有序）→ 全部父单（有序）】。
         */
        /**
         * ⚠️ 走共用函数（2026-08-29 第八轮改）。
         * 原来是 `[...shipmentIds].sort()` 一锅端 —— 而尾端页面取候选运单走的是
         * `/staff/shipments?all=1`，后端 `all=1` **明确不过滤父子**
         * （shipments/routes.ts:427-429），父单和子单都能被勾进同一张派送单。
         * 复核在测试库查到 5 组父子单同时可派送，双连接实测出真死锁。
         */
        // 混选留货父单与另一家子单时，把后者的祖先也放进同一父单排序层，避免 P→Q / Q→P。
        const selectedRows = await tx.shipment.findMany({
          where: { id: { in: shipmentIds }, companyId: auth.companyId },
          select: { parentTrackingNo: true },
        });
        const ancestorNos = [...new Set(selectedRows.flatMap((row) => row.parentTrackingNo ? [row.parentTrackingNo] : []))];
        const ancestors = ancestorNos.length > 0 ? await tx.shipment.findMany({
          where: { trackingNo: { in: ancestorNos }, companyId: auth.companyId },
          select: { id: true },
        }) : [];
        const lockedIds = await lockShipmentsChildrenFirst(tx, [...new Set([...shipmentIds, ...ancestors.map((row) => row.id)])], auth.companyId);
        const selectedIds = new Set(shipmentIds);
        const orderedIds = lockedIds.filter((id) => selectedIds.has(id)); // 祖先只锁不派。
        /* 被粘贴勾上的那几张（2026-12-30 没分柜不显示 -1 第二批，Codex 审查第 2、3 轮）：子单和原单都锁住了，这时再核一次 ——
           shown（粘的箱子上的原单号、要的是整票）：还是那票没分柜的子单、显示号还是那个原单号；
           own（粘的就是它自己的号）：号没改；是原单的，名下还没拆出子单（拆子单要改原单件数，得等这把原单的锁）。
           页面刷新和点创建之间别人卸了一部分、又拆出一张、卸了重装换成另一张、改了号、从原单拆走一部分货，就整车不建，
           请员工刷新后重新确认 —— 不悄悄只派其中一部分、也不悄悄换成另一张。回话带 reason（前端重拉列表）；话里没有「派送中」三个字 */
        if (pastePicks.length > 0) {
          const pickRows = await tx.shipment.findMany({
            where: { id: { in: pastePicks.map((p) => p.shipmentId) }, companyId: auth.companyId },
            select: { id: true, trackingNo: true, parentTrackingNo: true },
          });
          const families = await loadDisplayFamilies(tx, auth.companyId, pickRows.map((row) => row.parentTrackingNo));
          const rowOf = new Map(pickRows.map((row) => [row.id, row]));
          const ownParentNos = pastePicks.flatMap((p) => {
            const row = rowOf.get(p.shipmentId);
            return p.how === "own" && row && !row.parentTrackingNo ? [row.trackingNo] : [];
          });
          const withKids = new Set(ownParentNos.length === 0 ? [] : (await tx.shipment.findMany({
            where: { companyId: auth.companyId, parentTrackingNo: { in: ownParentNos } },
            select: { parentTrackingNo: true },
            distinct: ["parentTrackingNo"],
          })).map((row) => row.parentTrackingNo));
          const changed = pastePicks.filter((p) => {
            const row = rowOf.get(p.shipmentId);
            if (!row) return true;
            if (p.how === "shown") return row.parentTrackingNo !== p.trackingNo || displayNoFrom(families, row) !== p.trackingNo;
            return row.trackingNo !== p.trackingNo || (!row.parentTrackingNo && withKids.has(row.trackingNo));
          });
          if (changed.length > 0) {
            const whole = [...new Set(changed.filter((p) => p.how === "shown").map((p) => p.trackingNo))];
            const own = [...new Set(changed.filter((p) => p.how === "own").map((p) => p.trackingNo))];
            throw new LastmileConflictError(
              [
                whole.length > 0 ? `运单 ${whole.join("、")} 已经不是整票在泰国仓了（刚被卸了一部分、又拆出了一张，或者换了一张）` : "",
                own.length > 0 ? `运单 ${own.join("、")} 刚刚变了（拆出了一部分货、改了号，或者换了一张）` : "",
              ].filter(Boolean).join("；") + "，这一车都没有建。请刷新页面后重新确认要派哪几张。",
              "PASTE_PICK_CHANGED",
            );
          }
        }
        /* 原单是 0 件、原单上却开着派送单的子单不许再派（2026-12-31 老板「1，补一道拦」；上线前总检查 Codex 第 1 条）。
           线上 7-10～8-31 有一批派送单开在了 0 件的原单上（8d62e40 以后被下面「已分柜、货都在子单上」那道堵住了）：货是跟着原单那张派送单送出去的，
           子单却还停在泰国仓、照样在可派送列表里。第二批以后列表上它写原单号、粘原单号会自动勾上它，很容易再派一趟；
           新派的那张再一删，原单还会从「已签收」退回泰国仓。那几票的数据不动（9-17 定的「不改线上数据」），这里挡住：
           这一车里只要有一张这样的子单，整车不建，话里写清是哪张、原单在哪张派送单上，请员工先核对。
           只挡原单 0 件（件数为空也算 0，跟下面那道同一口径）的 —— 原单自己还有货（真分柜、原单剩货单独派）不挡；
           子单自己有派送单的不挡（2026-12-31 老板「改」）：不管签没签收、是不是就在这张派送单里 —— 它自己派过，
           签收完再派一趟是 08-14 定的正常业务（线上一票真分柜的两张子单就是这样，原来也被挡了）；还在别的车上派送的走改派那条路；
           已经在这张派送单里的下面照旧跳过。只挡子单自己一张派送单都没有的（那 10 票：货跟着原单那张走了，子单从没派过）。
           子单和原单上面都锁了，件数、派送单都是锁后读的。
           ⚠️ 话里不能有「派送中」三个字：老页面见到 409 + 这三个字会当成改派、弹确认框重发 */
        {
          const kids = await tx.shipment.findMany({
            where: { id: { in: orderedIds }, companyId: auth.companyId, parentTrackingNo: { not: null } },
            select: { id: true, trackingNo: true, parentTrackingNo: true },
            orderBy: { trackingNo: "asc" }, // 话里按单号排，每次一样
          });
          const emptyParents = kids.length === 0 ? [] : await tx.shipment.findMany({
            where: {
              companyId: auth.companyId,
              trackingNo: { in: [...new Set(kids.map((row) => row.parentTrackingNo as string))] },
              OR: [{ packageCount: 0 }, { packageCount: null }],
            },
            select: { id: true, trackingNo: true },
          });
          const parentRows = emptyParents.length === 0 ? [] : await tx.adminLastmileOrder.findMany({
            where: { shipmentId: { in: emptyParents.map((row) => row.id) }, companyId: auth.companyId },
            select: { shipmentId: true, deliveryNo: true, status: true },
            orderBy: { deliveryNo: "asc" },
          });
          if (parentRows.length > 0) {
            const parentNoOf = new Map(emptyParents.map((row) => [row.id, row.trackingNo]));
            const wdsOf = new Map<string, string[]>(); // 原单号 → 「WD000058 已签收」
            for (const row of parentRows) {
              const no = parentNoOf.get(row.shipmentId) as string;
              wdsOf.set(no, [...(wdsOf.get(no) ?? []), `${row.deliveryNo} ${row.status === "SIGNED" ? "已签收" : "还在派送"}`]);
            }
            // 子单自己的派送单（哪一张、什么状态都算；这张派送单里的也在内）：有的不挡
            const dispatchedSelf = new Set((await tx.adminLastmileOrder.findMany({
              where: { shipmentId: { in: kids.map((row) => row.id) }, companyId: auth.companyId },
              select: { shipmentId: true },
            })).map((row) => row.shipmentId));
            const blocked = kids.filter((row) => !dispatchedSelf.has(row.id) && wdsOf.has(row.parentTrackingNo as string));
            if (blocked.length > 0) {
              // 话里写对外显示的号（跟列表上一样）；没分柜的那张显示号就是原单号，不写成「运单 X 的原单 X」。接下来就是报错回滚
              const shown = await displayNosForMessage(tx, auth.companyId, blocked);
              throw new LastmileConflictError(
                `${blocked.length > 1 ? `这 ${blocked.length} 票` : "这票货"}的原单上已经开过派送单，货可能已经跟着那张派送单送出去了，这一车都没有建：` +
                blocked.map((row) => {
                  const no = displayNoOr(shown, row.trackingNo);
                  const parentNo = row.parentTrackingNo as string;
                  const wds = (wdsOf.get(parentNo) as string[]).join("、");
                  return no === parentNo ? `${no}（派送单 ${wds}，开在原单上）` : `${no}（原单 ${parentNo}：派送单 ${wds}）`;
                }).join("；") +
                "。请先核对货是不是已经送到了：送到了的别再派，从这一车里去掉后再建。",
                "CONFLICT",
                { blockedShipmentIds: blocked.map((row) => row.id) }, // 新页面认这几张：话留在建单按钮下面，都去掉了才收
              );
            }
          }
        }
        /** 父单留到最后统一同步，别夹在子单锁中间（见上面 ②） */
        const parentNosToSync = new Set<string>();
        /** 已经在这张派送单里的（哪个状态都算，签收过的也在内）：下面逐票时照旧跳过，不派、不挪。
            扣货名单、锁完以后再看一遍都不管它们（第 17 轮 Codex 建议 2：原来锁后那一遍把它在别的车上新冒出来的一行也算进去，
            叫员工确认一个根本不会做的改派）。派送单行、运单都锁住了，这时候读的就是要用的 */
        const alreadyHere = new Set((await tx.adminLastmileOrder.findMany({
          where: { shipmentId: { in: orderedIds }, companyId: auth.companyId, deliveryNo },
          select: { shipmentId: true },
        })).map((row) => row.shipmentId));
        /* 财务系统2 扣货名单（2026-11-19 第 9 期）：出车 = 往外放货。锁后按这一车要新放出去的票查名单，
           有被扣的整车不建（事务一起撤），报错里列出唛头和运单号、写明按几点的名单。
           不查的两种：已经在这张派送单里的（下面会跳过）、本来就在派送中只是改派换车的（货早就出去了，不是新放）。
           ⚠️ 报错的话里不能有「派送中」三个字：前端 LastmileDispatchWorkspace 见到 409 + 「派送中」会当成改派、弹确认框重发 */
        if (finance2HoldsConfig()) { // 开关 off 时一条都不多查（上面「已经在这张派送单里的」那句锁后那一遍也要用，不算这一段的）
          const preRows = await tx.shipment.findMany({
            where: { id: { in: orderedIds }, companyId: auth.companyId },
            select: { id: true, trackingNo: true, parentTrackingNo: true, currentStatus: true, order: { select: { clientId: true } } },
          });
          const releasing = preRows.filter((row) => row.currentStatus !== "outForDelivery" && !alreadyHere.has(row.id));
          holdNotice = (await assertReleasable(tx, releasing.map(toCandidate), { entry: "尾端派送出车", operatorId: auth.userId, companyId: auth.companyId })).notice;
        }
        /* 锁完以后再看一遍这几票现在的在途派送单（2026-12-31 两家审查第 16 轮 Codex 第 1 条、建议 6）。
           上面锁前那道只核过锁前的样子：等锁那一下，要挪的那一行可能被原地改了车号（拆派仓回传会把同一行并到同车的另一个 WD 号上，行 id 不变），
           也可能又冒出来一行（别人刚给它建的）。派送单行、运单现在都锁住了，别的路改不了这几票的派送单（拆派仓回传也是先锁运单再动派送单），
           所以这时候的就是要动的：每一行都得是员工确认过的（行 id、哪票货、哪张派送单都对得上）而且上面锁住了，原来的签收 / 删除会先排完；
           有一行不是，整车不建（不倒过来补拿派送单行锁：锁序是派送单行在运单前面）—— 老页面叫刷新，别的回 409 带现在的全部、请员工重新确认。
           原来是循环里逐票查「新冒出来的」那一道（话里只写那一票），挪的却是锁前读的那几行、没再核车号 */
        const deliveringNow = (await deliveringElsewhere()).filter((row) => !alreadyHere.has(row.shipmentId));
        const lockedOld = new Set(oldIds);
        if (deliveringNow.some((row) => !moveFromDelivering || confirmedMoves === null || !confirmedMoves.has(pairKey(row)) || !lockedOld.has(row.id))) {
          if (moveFromDelivering && confirmedMoves === null) throw oldPageMoving();
          throw await deliveringConflict(deliveringNow);
        }
        /* 逐票分两遍（2027-01-01 两家审查第 23 轮 Codex 建议 4）：第一遍只读，核每一票能不能派（运单在不在、待入库、已分柜、已经在这张单里的跳过、在不在泰国仓）；
           都核过了、下面司机资料也核过了，第二遍才写。原来核和写在一个循环里，司机资料对不上那句排在前面就盖住了运单自己的问题 ——
           员工照「新建一个派送单」去新建，待入库 / 不在泰国仓 / 已分柜的照样派不了。一车要么全写要么一行不写，跟原来一样（出错整个事务撤回） */
        const toDispatch: Array<{ id: string; trackingNo: string; currentStatus: string; parentTrackingNo: string | null }> = [];
        for (const sid of orderedIds) {
          /**
           * ⚠️ 一票货不能同时在两张「还没签收」的派送单里（2026-08-25 新增）。
           *
           * 数据库的唯一约束只管住了「同一张派送单里不能重复放同一票货」
           * （@@unique([deliveryNo, shipmentId])），**管不住跨派送单**。
           * 生产实测 4 票货进了两张单、5 行状态互相打架，比如：
           *   SZ260702524-1  WD000326 显示「派送中」，WD000379 显示「已签收」
           * 更麻烦的是删单：删掉其中一张会把运单退回「已到仓」，
           * 另一张明明还在派送中，货就从流程里消失了。
           *
           * ⚠️ 只挡「派送中」，**不挡已签收** —— 「删单重派 / 真的派两趟」是正常业务
           * （2026-08-14 用户拍板：数据忠实记录，不算毛病）。签收完再派一趟要放行。
           *
           * ⚠️ 先给运单行上锁再查：两个员工同时把同一票货加进各自的派送单时，
           * 不锁的话两边都查到「没有在途派送单」，双双放行。
           * ⚠️ 锁已经在上面按 id 排序一次性拿完了（2026-08-29 挪的），这里只管读。
           */
          const ownShipment = await tx.shipment.findFirst({
            where: { id: sid, companyId: auth.companyId },
            select: {
              id: true, trackingNo: true, currentStatus: true, parentTrackingNo: true, packageCount: true,
              containerItems: { select: { container: { select: { isFcl: true } } } },
            },
          });
          if (!ownShipment) {
            throw new LastmileShipmentNotFoundError(`运单 ${sid} 不存在或不属于当前公司`);
          }
          /* 2026-10-06「待入库」（到货通知转过来、资料没补全，货还在国内仓）不能派送。
             页面候选列表本来就选不到它，这里挡直接调接口的（审查抓到）；用锁后重读的状态判断。 */
          if (ownShipment.currentStatus === PENDING_INBOUND) {
            // 话里写对外显示的号（2026-12-30 第二批，dsh 审查第 1 轮建议）；接下来就是报错回滚
            const shown = await displayNosForMessage(tx, auth.companyId, [ownShipment]);
            throw new LastmileConflictError(`运单 ${displayNoOr(shown, ownShipment.trackingNo)} 还是「待入库」（货在国内仓、资料没补全），不能派送`);
          }
          /* 2026-09-24：整柜现在有自己的尾端入口了（「整柜管理 → 尾端派送」页签），
             所以这里**不再拦**整柜 —— 建单、签收、撤销、导客户签收单全走这一套。
             两边分开靠的是「各看各的列表」：
               · 普通尾端页的候选和派送单列表都排掉整柜（EXCLUDE_FCL_SHIPMENT）
               · 整柜那一页只看整柜的（scope=fcl / ONLY_FCL_SHIPMENT）
             员工在普通页面根本选不到整柜的单，不需要在写入口再堵一道。 */
          // 件数为空也按 0 算（跟前端候选过滤 `(packageCount ?? 0)` 同一口径）
          if (ownShipment.parentTrackingNo == null && (ownShipment.packageCount ?? 0) === 0) {
            const child = await tx.shipment.findFirst({
              where: { parentTrackingNo: ownShipment.trackingNo, companyId: auth.companyId },
              select: { id: true, trackingNo: true },
            });
            if (child) {
              /* 没分柜的（整票装进一个柜、只拆出一张子单）不能说「已分柜」（2026-12-30 没分柜不显示 -1 第二批）：
                 列表上那张子单现在就写原单号，叫员工刷新后重新勾列表里的那一行。接下来就是报错回滚，在事务里多查一句没关系 */
              const shown = await displayNosForMessage(tx, auth.companyId, [{ trackingNo: child.trackingNo, parentTrackingNo: ownShipment.trackingNo }]);
              throw new LastmileConflictError(displayNoOr(shown, child.trackingNo) === ownShipment.trackingNo
                ? `运单 ${ownShipment.trackingNo} 的货已经整票装柜，换到装柜时拆出的那一张上了，请刷新页面后重新勾选列表里的 ${ownShipment.trackingNo}`
                : `运单 ${ownShipment.trackingNo} 已分柜、货都在子单上，请勾选它的子单`);
            }
          }
          // 已经在这张派送单里的：跳过（用上面锁完以后读的那一份，第 18 轮 Codex 建议 3：原来每票再查一次，条件一模一样）
          if (alreadyHere.has(sid)) {
            skipped.push(ownShipment.trackingNo);
            continue;
          }
          /* 2026-10-14 全系统审查：能不能派送原来只在页面上判断（候选列表只放这几种状态）。页面开着期间别人撤了柜子状态 /
             卸了柜，残留的勾选照样提交，这里就把还在路上、甚至还在国内仓的货改成「派送中」，客户轨迹也写上。
             用锁后重读的状态判断；已经在这张派送单里的（上面 skipped）不管。 */
          if (!(LASTMILE_DISPATCHABLE_STATUSES as string[]).includes(ownShipment.currentStatus)) {
            // 话里写对外显示的号（2026-12-30 第二批），跟尾端派送列表上一样；接下来就是报错回滚
            const shown = await displayNosForMessage(tx, auth.companyId, [ownShipment]);
            throw new LastmileConflictError(`运单 ${displayNoOr(shown, ownShipment.trackingNo)} 现在不在泰国仓（可能柜子状态刚被撤回，或者刚卸柜），不能派送，这一车都没有建。请刷新页面重新勾选。`);
          }
          toDispatch.push(ownShipment);
        }
        /* 追加时的司机、车牌、电话、派送日期跟着这车抄（页面追加时不交这四样；直接调接口传了的照用传的、不拿来比）。
           真要往这车里写新行才看（上面核过、真要写的至少一票），放在补拦、扣货、改派复核、逐票核过以后（两家审查第 23 轮：要加的都已经在这车上、一行不写的用不着抄；
           被补拦挡下的先说补拦那句；运单自己派不了的先说运单那句）。
           要抄的那几样，这张派送单上的每一行都得是同一个值才抄 —— 签收了的也算（第 23 轮 Codex 第 1 条：只看还在派送的，资料对的那一行一签收，
           剩下几行的旧资料就「一致」了、照抄旧的）；这时候再读一遍（第 23 轮 Codex 第 2 条：锁运单那一下刚并进来的一行，上面「还能不能加」那一份里没有）。
           空也算一个值（拆派仓转交那一趟会把司机车牌清空），首尾空白不算。
           第 21 轮 Codex 第 1 条：原来锁前就从随便一行抄 —— 等锁那一下拆派仓换了 / 补齐了司机，新加的写旧司机；
           第 22 轮改成「锁住的在途行里最近改过的那一行」也不对（第 22 轮 Codex 第 1～3 条 / dsh 建议 1）：派送单行的更新时间不是司机资料的版本号 ——
           撤销误签收只改状态也会刷新更新时间、拆派仓并车只改司机车牌不改派送日期、没勾的票等锁时被并进目标车（没锁住）带着新司机。
           现在不猜：对不上是没锁住的行带来的（等锁那一下刚加进来 / 刚并进来）→ 刚刚有变化，请员工刷新再追加；
           锁住的那几行自己就对不上（这车几票的资料本来不一样）→ 说清是哪几样，一行不写，请员工新建一个派送单、把司机资料填上；
           勾的票里有已经在这张单上的，一并说出来、叫员工另建时别再勾上（第 23 轮 Codex 建议 3：签收过的再勾上新建，就是再派一趟），放在话的最前面（第 24 轮可不改 8）。
           线上 1-1 只读核过（签收了的也算）：一车里各行这四样对不上的，在途 33 张、历史 1738 张都是 0 张。⚠️ 话里不能有「派送中」三个字（老页面会当成改派） */
        if (existingDeliveryNo && toDispatch.length > 0) {
          const CREW = [["driverName", "司机"], ["licensePlate", "车牌"], ["phoneNumber", "电话"], ["deliveryDate", "派送日期"]] as const;
          type CrewKey = (typeof CREW)[number][0];
          const given: Record<CrewKey, string> = { driverName, licensePlate, phoneNumber, deliveryDate };
          const crewRows = await tx.adminLastmileOrder.findMany({
            where: { deliveryNo: existingDeliveryNo, companyId: auth.companyId },
            select: { id: true, driverName: true, licensePlate: true, phoneNumber: true, deliveryDate: true },
            orderBy: { id: "asc" },
          });
          const crewOf = (row: (typeof crewRows)[number], key: CrewKey) => (row[key] ?? "").trim();
          const toCopy = CREW.filter(([key]) => !given[key]);
          const mixed = (list: typeof crewRows) => toCopy.filter(([key]) => new Set(list.map((row) => crewOf(row, key))).size > 1);
          if (mixed(crewRows).length > 0) {
            const own = mixed(crewRows.filter((row) => lockedRowSet.has(row.id)));
            if (own.length === 0) throw new LastmileConflictError(changedMsg);
            const hereIds = orderedIds.filter((id) => alreadyHere.has(id));
            const hereRows = hereIds.length === 0 ? [] : await tx.shipment.findMany({
              where: { id: { in: hereIds }, companyId: auth.companyId },
              select: { id: true, trackingNo: true, parentTrackingNo: true },
              orderBy: { trackingNo: "asc" },
            });
            // 话里写对外显示的号（跟列表上一样）；接下来就是报错回滚，在事务里多查一句没关系
            const shown = await displayNosForMessage(tx, auth.companyId, hereRows);
            const labels = own.map(([, label]) => label).join("、");
            const hereNos = hereRows.map((row) => displayNoOr(shown, row.trackingNo)).join("、");
            /* 有已经在这张单上的：先说「没加」和「这几张别再勾上」，再说为什么（第 24 轮 Codex 可不改 8 / 老板 1-1「继续补」：
               这句走 2.2 秒的提示，原来「别再勾上」放在最后，员工多半只看到「请新建一个派送单」，照原样勾着去新建 —— 签收过的就再派一趟） */
            throw new LastmileConflictError(hereRows.length === 0
              ? `派送单 ${existingDeliveryNo} 里几票的${labels}不一样，不知道新加的这票该跟哪一个，这一车都没有加。请新建一个派送单，把司机资料填上`
              : `派送单 ${existingDeliveryNo} 这一车都没有加。勾的运单里 ${hereNos} 已经在这张派送单上了，另建派送单时别把它们再勾上。` +
                `这张派送单里几票的${labels}不一样，不知道新加的这票该跟哪一个，请新建一个派送单，把司机资料填上`);
          }
          // 都一样：照抄（锁住的那几行里取一行，跟哪一行抄都一样）
          if (!driverName) driverName = crewOf(lockedTruckRows[0], "driverName");
          if (!licensePlate) licensePlate = crewOf(lockedTruckRows[0], "licensePlate");
          if (!phoneNumber) phoneNumber = crewOf(lockedTruckRows[0], "phoneNumber");
          if (!deliveryDate) deliveryDate = crewOf(lockedTruckRows[0], "deliveryDate");
        }
        // 2026-08-06：出车这条轨迹带上司机姓名和电话，客户看到的是
        // 「司机【张三 - 0993176818】正在为您派送，请注意查收」。
        // ⚠️ 司机信息不是必填 —— 没填就退回原来的写法，别弄出「司机【】」这种东西。
        // ⚠️ 要在上面抄完这车现在的司机资料以后再拼（第 21 轮 Codex 第 1 条：原来在事务外拼，追加的写的是等锁以前的司机）
        const driverLabel = [driverName, phoneNumber].filter(Boolean).join(" - ");
        const departRemark = driverLabel
          ? `司机【${driverLabel}】正在为您派送，请注意查收`
          : `正在为您派送，请注意查收（${deliveryNo}）`;
        // 第二遍：上面核过的那几票真写
        for (const ownShipment of toDispatch) {
          const sid = ownShipment.id;
          // 要挪的就是上面锁完以后核过的那几行（员工确认过、锁住了、车号没变）；原来那几行签收了 / 删掉了的就不在里头，照常再派一趟
          const toMove = deliveringNow.filter((row) => row.shipmentId === sid);
          for (const old of toMove) {
            await tx.adminLastmileOrder.delete({ where: { id: old.id } });
          }
          if (toMove.length > 0) moved += 1;
          const shipmentRemark = toMove.length > 0
            ? `改派：从 ${[...new Set(toMove.map((row) => row.deliveryNo))].join("、")} 转到 ${deliveryNo}，${departRemark}`
            : departRemark;

          const id = `lm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const now = new Date();
          await tx.adminLastmileOrder.create({
            data: { id, companyId: auth.companyId, deliveryNo, shipmentId: sid, carrierName: "自营", driverName, licensePlate, phoneNumber, deliveryDate, externalTrackingNo: "", status },
          });
          // 同步运单状态 + 日志
          await tx.shipment.update({ where: { id: ownShipment.id }, data: { currentStatus: "outForDelivery", updatedAt: now } });
          await tx.statusLog.create({
            data: { id: `sl_lm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, companyId: auth.companyId, shipmentId: ownShipment.id, operatorId: auth.userId, operatorRole: auth.role, operatorName: auth.name ?? "", fromStatus: ownShipment.currentStatus, toStatus: "outForDelivery", remark: shipmentRemark, changedAt: now },
          });
          if (ownShipment.parentTrackingNo) {
            // ⚠️ 不能直接把父单写成 outForDelivery：分柜后可能只有一个子单出去派送，
            // 其余还在仓库。按全部子单重新推算（2026-08-22）。
            // ⚠️ 但**不在这里同步** —— 见上面锁序那段 ②，父单锁不能夹在子单锁中间。
            parentNosToSync.add(ownShipment.parentTrackingNo);
          }
          results.push({ id, shipmentId: sid });
        }
        // 子单全部处理完之后，父单按单号排序统一同步（跟柜子那条路同一个顺序）
        /**
         * ⚠️ 先按 **id** 把这批父单一次性锁完，再逐个同步（2026-08-29 补）。
         * 不能直接 `for (const no of [...nos].sort())` —— 那是按**运单号**排，
         * 而 lockShipmentsChildrenFirst 的父单层按 **id** 排，两把钥匙不一样，
         * 同一对父单从不同路径进来会锁反。测试库里 id 顺序和运单号顺序
         * 相反的父单对有 41 对。
         * 下面循环里 syncParentStatusFromChildren 内部还会再锁一次，
         * 同一事务重锁是免费的，不用去删。
         */
        await lockAndSyncParents(tx, [...parentNosToSync], auth.companyId, syncParentStatusFromChildren);
      },
      /**
       * ⚠️ 超时放宽到 30 秒（2026-08-31 复查 #17）。
       * 算号挪进这个事务后，2901 那把号码锁要握到整车运单全写完才放；
       * 第二个员工同时建单时，等锁的时间算在他自己事务的预算里 ——
       * Prisma 默认只给 5 秒，第一车票数多就会等超时报「服务器繁忙」。
       * 数值跟 containers/routes.ts 推进柜子状态那个事务保持一致。
       */
      { timeout: 30000, maxWait: 10000 });
    } catch (e: any) {
      /**
       * ⚠️ 共用的批量锁函数查不到运单时抛的是 ShipmentsNotFoundError，
       * 也要翻成 404（2026-08-29 补）—— 不翻的话会掉进下面的 500
       * 「服务器繁忙」，员工根本不知道是哪一票单号不对。
       */
      if (e instanceof ShipmentsNotFoundError) {
        fail(res, 404, "NOT_FOUND", e.message);
        return;
      }
      if (e instanceof LastmileShipmentNotFoundError) {
        fail(res, 404, "NOT_FOUND", e.message);
        return;
      }
      // 重复装同一票货（(delivery_no, shipment_id) 唯一）说人话，别把 Prisma 原文抛给员工
      // 注意：ApiCode 里没有 CONFLICT（只有 BAD_REQUEST/UNAUTHORIZED/FORBIDDEN/
      // NOT_FOUND/VALIDATION_ERROR/INTERNAL_ERROR），别顺手写 "CONFLICT" ——
      // 项目里已经有两处那么写、常年挂在 tsc 基线错误里了，不要再添一处
      if (e instanceof LastmileConflictError) {
        fail(res, 409, "VALIDATION_ERROR", e.message, {
          reason: e.reason,
          ...(e.blockedShipmentIds ? { blockedShipmentIds: e.blockedShipmentIds } : {}),
          ...(e.delivering ? { delivering: e.delivering } : {}),
        });
        return;
      }
      if (e?.code === "P2002") {
        fail(res, 409, "VALIDATION_ERROR", "选中的运单里有已经在这张派送单里的，请去掉后重试", { reason: "CONFLICT" });
        return;
      }
      /* 别的 409 也带原因码（两家审查第 4 轮）：扣货名单拦下的是 HOLD，别的（多级分柜…）是 CONFLICT —— 新页面只认 DELIVERING 才弹改派，
         不再看话里有没有「派送中」，唛头、单号里正好带这三个字也不会误弹。自己带 data 的照旧（走最外层） */
      if (isBusinessError(e) && e.httpStatus === 409 && e.data === undefined) {
        fail(res, 409, e.code, e.message, { reason: e instanceof HoldBlockedError ? "HOLD" : "CONFLICT" });
        return;
      }
      throw e;
    }
    ok(res, { deliveryNo, count: results.length, moved, skipped, holdNotice });
  });

  // 尾程派送状态更新
  app.post("/admin/lastmile/status", async (req, res) => {
    const auth = requireRole(req, res, ["admin", "staff"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { id?: string; status?: string; signImageBase64?: string };
    if (!body.id || !body.status) { fail(res, 400, "BAD_REQUEST", "id and status required"); return; }
    // 2026-08-31（排查 #33）：状态只认 DELIVERING / SIGNED 两个值。
    // 原来收到什么存什么，存进乱码状态会让签收单导出的状态判断失灵。
    // 页面只发 SIGNED，这里只挡直接调接口的。
    if (body.status !== "DELIVERING" && body.status !== "SIGNED") {
      fail(res, 400, "VALIDATION_ERROR", `状态不合法：${body.status}。只允许 DELIVERING（派送中）或 SIGNED（已签收）`);
      return;
    }
    /* 签收照片要真是一张图（2026-10-23 安全审查 S3）：原来收到什么存什么，直接调接口传个「A」也存进去，签收凭证打不开。
       页面是选图片文件、原样转成 base64 发的（LastmileDispatchWorkspace.tsx 的 handleSign）；线上 2087 张全是 jpg / png / webp */
    const rawSignImage = body.signImageBase64;
    const hasSignImage = rawSignImage !== undefined && rawSignImage !== null && rawSignImage !== "";
    if (hasSignImage) {
      if (typeof rawSignImage !== "string") { fail(res, 400, "VALIDATION_ERROR", "签收照片不对，请重新拍一张，或选一张 jpg / png / webp 图片"); return; }
      if (rawSignImage.length > UPLOAD_IMAGE_MAX_BASE64) { fail(res, 400, "VALIDATION_ERROR", uploadTooLargeMessage(rawSignImage.length)); return; }
      if (!sniffImageBase64(rawSignImage)) { fail(res, 400, "VALIDATION_ERROR", "签收照片不对，请重新拍一张，或选一张 jpg / png / webp 图片"); return; }
    }
    const updateData: any = { status: body.status };
    if (hasSignImage) updateData.signImageBase64 = rawSignImage;
    const now = new Date();

    /**
     * ⚠️ 整个签收动作必须在**同一个事务**里（2026-08-25 改）。
     *
     * 原来是两段：先单独 `update` 派送单（状态 + 签收图立刻提交），
     * 再另开一个事务改运单、写轨迹、算父单。第二段失败就留下
     * **「派送单显示已签收、还有签收凭证，但运单还停在派送中」** ——
     * 员工看到货签收了，客户看到货还在路上，两边对不上而且没人会发现。
     *
     * 合成一个事务之后：要么全部生效，要么一个字都不写，派送单也不会单独变成已签收。
     *
     * ⚠️ 顺带补上 companyId 过滤 —— 原来只按 id 查，等于别家公司的派送单也能改。
     * 目前生产只有一家公司，暂时没影响，但接第二家之前必须是现在这样。
     */
    let updated: { id: string; status: string } | null = null;
    try {
      updated = await prisma.$transaction(async (tx) => {
      const own = await tx.adminLastmileOrder.findFirst({
        where: { id: body.id, companyId: auth.companyId },
        select: { id: true },
      });
      if (!own) return null;

      /**
       * ⚠️⚠️ **锁住派送单这一行，再复查一遍它现在是什么状态**（2026-08-29 补）。
       *
       * 原来这条路一把锁都没有。两个人同时点「签收」同一票货：
       * 第二个人的 UPDATE 会等第一个人提交，等到之后**照样往下走** ——
       * 因为它拿的是事务外那份「还没签收」的判断，结果
       *   · 客户轨迹里多出**两条一模一样的「已签收」**；
       *   · 后一张签收图**盖掉**前一张（司机拍的凭证就这么没了）。
       * 「锁只保证不同时，不保证数据没变」—— 所以锁完必须重查（CLAUDE.md 第 28 条）。
       *
       * 锁序统一成【派送单 → 运单 → 父单】，删除派送单那条路（下面）也是这个顺序。
       */
      await tx.$queryRaw`SELECT id FROM admin_lastmile_orders WHERE id = ${own.id} FOR UPDATE`;
      const fresh = await tx.adminLastmileOrder.findUnique({
        where: { id: own.id },
        select: { status: true },
      });
      if (!fresh) return null;
      // 拿**锁后**的状态判断，不是事务外那份
      const alreadySigned = fresh.status === "SIGNED";

      /**
       * ⚠️ 已签收的单不许改回派送中（2026-08-31 补，排查 #33）。
       *
       * 改回去的话：运单还停在「已到手」，两边对不上；而且这票货会被
       * 「不能重复派送」的检查当成正在派送，想再派一趟反而派不了。
       * 真要再派一趟是正常业务 —— 走「重新建派送单」那条路，不走这里。
       * 判断用的是锁后重读的状态（CLAUDE.md 第 28 条）。
       */
      if (alreadySigned && body.status === "DELIVERING") {
        throw new LastmileConflictError("这张派送单已经签收，不能改回派送中。要再派一趟请重新建一张派送单。");
      }
      /* 别的状态也不许改成派送中（2026-12-31 两家审查第 17 轮 Codex 建议 5）：派送单行只有「派送中」「已签收」两种（线上 12-31 只读核过：派送中 74、已签收 3630，没有别的），
         这句只防历史上万一留下的怪状态 —— 改成派送中这条路不锁运单，建派送单锁完运单以后那一遍就挡不住它。撤销误签收走 /admin/lastmile/unsign */
      if (body.status === "DELIVERING" && fresh.status !== "DELIVERING") {
        throw new LastmileConflictError(`这张派送单现在的状态是「${fresh.status}」，不能直接改成派送中。要再派一趟请重新建一张派送单。`);
      }
      /* 签收必须带照片（2026-10-23 安全审查 S3）：页面上不选照片点不了签收，后端原来不查，直接调接口不传照片也能签成。
         按锁后的状态判断（CLAUDE.md 第 28 条）：从没签收 → 签收，这一次必须带；撤销误签收后再签也算这一种（照片保留，但要重拍覆盖）。
         已经签收过的再提交（换一张更清楚的照片）是原来就有的用法，照旧 —— 不带照片也照旧放过：状态还是已签收、照片不动，
         运单和轨迹不碰（下面 alreadySigned 那句），只是这一行的更新时间会变（也会触发一次页面实时刷新） */
      if (body.status === "SIGNED" && !alreadySigned && !hasSignImage) {
        throw new BusinessError("签收要上传签收照片", 400, "VALIDATION_ERROR");
      }

      const row = await tx.adminLastmileOrder.update({ where: { id: own.id }, data: updateData });
      // 签收图多张（2026-12-24）：换上来的第一张跟哪张补传的一模一样，那张补传的删掉（同一张图只存一份，见 ./sign-photos.ts）
      if (hasSignImage) await dropExtrasSameAsMain(tx, own.id, rawSignImage as string);
      if (body.status !== "SIGNED") return row;
      /**
       * 已经签收过了就到此为止：派送单本身该改的（比如重新上传一张更清楚的签收图）
       * 上面那句 update 已经改完，但**运单状态和轨迹一个字都不再动** ——
       * 再走一遍就是那条重复的「已签收」。
       */
      if (alreadySigned) return row;

      {
        const updated = row;
        // 锁住运单再读，不然读到的 currentStatus 可能是别人正在改的旧值，
        // 写进轨迹的 fromStatus 就是错的
        await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${updated.shipmentId} FOR UPDATE`;
        const shipment = await tx.shipment.findUnique({ where: { id: updated.shipmentId }, select: { id: true, currentStatus: true, parentTrackingNo: true } });
        if (shipment) {
          await tx.shipment.update({ where: { id: shipment.id }, data: { currentStatus: "delivered", updatedAt: now } });
          await tx.statusLog.create({
            data: {
              id: `sl_lm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              companyId: auth.companyId, shipmentId: shipment.id,
              operatorId: auth.userId, operatorRole: auth.role, operatorName: auth.name ?? "",
              fromStatus: shipment.currentStatus, toStatus: "delivered",
              remark: `尾程派送已签收（${updated.deliveryNo ?? updated.id}）`,
              changedAt: now,
            },
          });
          // 同步父运单
          if (shipment.parentTrackingNo) {
            // ⚠️⚠️ 这里原来是「任何一个子单签收 → 父单直接写成已签收」。
            // 生产实测造成 7 张父单显示「已签收」，子单却还在「已到仓」——
            // 客户订单列表看到已签收、点开轨迹却看到货在仓库。改成按全部子单推算：
            // **全部子单都签收了，父单才签收**（2026-08-22）。
            await syncParentStatusFromChildren(tx, shipment.parentTrackingNo, auth.companyId);
          }
        }
      }
      return row;
      });
    } catch (e) {
      // 事务里抛出来的「已签收不能改回」要说人话，别掉进 500「服务器繁忙」
      // （ApiCode 里没有 CONFLICT，同建单接口一样用 VALIDATION_ERROR，2026-08-31）
      if (e instanceof LastmileConflictError) {
        fail(res, 409, "VALIDATION_ERROR", e.message);
        return;
      }
      throw e;
    }

    if (!updated) { fail(res, 404, "NOT_FOUND", "派送单不存在"); return; }
    ok(res, { id: updated.id, status: updated.status });
  });

  /**
   * 撤销误签收（2026-09-11 老板拍板加的）。
   *
   * 背景：2026-08-31 定的规矩是「已签收的单不许改回派送中」—— 那条是为了挡
   * 「签收完想把状态掰回去再派一趟」，方向没错。但它顺带堵死了**手滑点错签收**
   * 这种情况：点错之后 `/admin/lastmile/status` 改不回来、删单也不会把已签收的货
   * 退回（删除那条路只在「还在派送中」时才退），员工唯一的出路是再建一张新派送单。
   * 生产实测 15 次「已签收 → 又出车」里有 11 次就是这么来的，其中 3 票最后卡成
   * 「运单在泰国仓、却挂着一张已签收的派送单」。
   *
   * 所以开一个**单独的**口子，而不是放开 SIGNED → DELIVERING：
   *   · 只有管理员能撤（员工手滑找管理员撤，别自己把签收记录来回掰）
   *   · 只撤「这票货确实还在这张单里派送」的情形：运单必须是 `delivered`，
   *     而且不许同时挂在别的「派送中」单里 —— 否则撤完会出现两张派送中
   *   · **不删签收图**：点错了不代表要销毁证据；真签收时那张图会被覆盖
   *   · 客户轨迹写明「撤销误签收」，不偷偷把那条已签收抹掉（数据忠实记录）
   *
   * ⚠️ 锁序跟签收/删除一致【派送单 → 运单 → 父单】，锁完重读再判断（CLAUDE.md 第 28 条）。
   *
   * 财务系统2 扣货名单：这里**不查名单、不拦**（老板 2026-11-19 答「放货拦截 3」定不拦）——货当时已经出车，只是纠正点错的签收。
   */
  app.post("/admin/lastmile/unsign", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { id?: string };
    const id = body.id?.trim();
    if (!id) { fail(res, 400, "BAD_REQUEST", "id required"); return; }

    const now = new Date();
    let result: { deliveryNo: string; trackingNo: string; parentTrackingNo: string | null } | null = null;
    try {
      result = await prisma.$transaction(async (tx) => {
        const own = await tx.adminLastmileOrder.findFirst({
          where: { id, companyId: auth.companyId },
          select: { id: true },
        });
        if (!own) return null;
        await tx.$queryRaw`SELECT id FROM admin_lastmile_orders WHERE id = ${own.id} AND company_id = ${auth.companyId} FOR UPDATE`;
        const fresh = await tx.adminLastmileOrder.findUnique({
          where: { id: own.id },
          select: { status: true, deliveryNo: true, shipmentId: true },
        });
        if (!fresh) return null;
        // 拿锁后的状态判断，不是事务外那份
        if (fresh.status !== "SIGNED") {
          throw new LastmileConflictError("这张派送单现在不是「已签收」，不用撤销。");
        }

        await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${fresh.shipmentId} FOR UPDATE`;
        const shipment = await tx.shipment.findFirst({
          where: { id: fresh.shipmentId, companyId: auth.companyId },
          select: { id: true, trackingNo: true, currentStatus: true, parentTrackingNo: true },
        });
        if (!shipment) throw new LastmileShipmentNotFoundError(`运单 ${fresh.shipmentId} 不存在或不属于当前公司`);

        /**
         * ⚠️ 只有「这票货现在确实停在已签收」才能撤。
         * 货要是已经被退回仓库、或者被别的单接走了，撤这张单只会再造一处矛盾 ——
         * 生产里那 3 票卡住的就是这种情形（运单在泰国仓、单子说已签收），
         * 那种得走数据清理，不能让人在这儿点一下就把货凭空改成「派送中」。
         */
        if (shipment.currentStatus !== "delivered") {
          // 话里写对外显示的号（2026-12-30 第二批）；接下来就是报错回滚
          const shown = await displayNosForMessage(tx, auth.companyId, [shipment]);
          throw new LastmileConflictError(
            `运单 ${displayNoOr(shown, shipment.trackingNo)} 现在的状态是「${shipment.currentStatus}」，不是已签收，` +
            "这张单的签收撤不了（这票货可能已经退回仓库或被别的派送单接走了）。",
          );
        }
        const otherDelivering = await tx.adminLastmileOrder.findFirst({
          where: { shipmentId: shipment.id, companyId: auth.companyId, status: "DELIVERING" },
          select: { deliveryNo: true },
        });
        if (otherDelivering) {
          throw new LastmileConflictError(
            `这票货还在派送单 ${otherDelivering.deliveryNo} 里派送中，撤销这张会出现两张派送中的单。` +
            "请先处理那一张。",
          );
        }
        /* 第四道闸（2026-09-29 Codex 全系统检查）：同一票货派了两趟、两张都签收了（线上真有「派送两趟」），
           撤其中一张会把运单改回「派送中」—— 可另一张还写着已签收，两边对不上。
           这种没法靠撤一张理顺（真签收的那趟货确实交出去了），挡住让人找技术处理。 */
        const otherSigned = await tx.adminLastmileOrder.findFirst({
          where: { shipmentId: shipment.id, companyId: auth.companyId, status: "SIGNED", id: { not: own.id } },
          select: { deliveryNo: true },
        });
        if (otherSigned) {
          throw new LastmileConflictError(
            `这票货在派送单 ${otherSigned.deliveryNo} 上也签收过（派了两趟），撤销这一张会把运单改回「派送中」，` +
            "跟那张已签收的对不上，所以撤不了。确实签错了请联系技术处理。",
          );
        }

        // 派送单退回派送中；签收图**保留**，真签收时会被覆盖
        await tx.adminLastmileOrder.update({ where: { id: own.id }, data: { status: "DELIVERING" } });
        await tx.shipment.update({ where: { id: shipment.id }, data: { currentStatus: "outForDelivery", updatedAt: now } });
        await tx.statusLog.create({
          data: {
            id: `sl_lmunsign_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            companyId: auth.companyId, shipmentId: shipment.id,
            operatorId: auth.userId, operatorRole: auth.role, operatorName: auth.name ?? "",
            fromStatus: "delivered", toStatus: "outForDelivery",
            remark: `撤销误签收（${fresh.deliveryNo}）：这票货还没送到，退回派送中`,
            changedAt: now,
          },
        });
        if (shipment.parentTrackingNo) {
          await syncParentStatusFromChildren(tx, shipment.parentTrackingNo, auth.companyId);
        }
        return { deliveryNo: fresh.deliveryNo, trackingNo: shipment.trackingNo, parentTrackingNo: shipment.parentTrackingNo };
      });
    } catch (e) {
      if (e instanceof LastmileConflictError) { fail(res, 409, "VALIDATION_ERROR", e.message); return; }
      if (e instanceof LastmileShipmentNotFoundError) { fail(res, 404, "NOT_FOUND", e.message); return; }
      throw e;
    }

    if (!result) { fail(res, 404, "NOT_FOUND", "派送单不存在"); return; }
    // 话里写对外显示的号（2026-12-30 第二批），跟尾端派送页面上一样；事务已经提交，查不出来照旧写子单号
    const shownUnsign = await displayNosForMessage(prisma, auth.companyId, [{ trackingNo: result.trackingNo, parentTrackingNo: result.parentTrackingNo }]);
    ok(res, {
      deliveryNo: result.deliveryNo,
      trackingNo: result.trackingNo,
      message: `已撤销 ${result.deliveryNo} 里 ${displayNoOr(shownUnsign, result.trackingNo)} 的签收，这票货回到「派送中」。客户轨迹里记了一条「撤销误签收」。`,
    });
  });

  // 删除派送单
  app.delete("/admin/lastmile/orders", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = req.query.id as string;
    if (!id) { fail(res, 400, "BAD_REQUEST", "id required"); return; }

    // 2026-08-06：原来只 deleteMany 一行就完事，**运单状态留在「派送中」没人管** ——
    // 派送单没了、运单却还显示派送中，尾端派送列表里也挑不到它（那个列表只看已到仓/派送中/已签收
    // 里能对上派送单的），等于这票货从流程里消失。生产实测 YW0001244 就是这么卡了将近一个月。
    // 现在：删记录的同时把运单退回「已到仓」，并写一条状态轨迹说明原因。
    const now = new Date();
    const result = await prisma.$transaction(async (tx) => {
      /**
       * ⚠️ 锁序【派送单 → 运单 → 父单】，跟上面「签收」那条路一致（2026-08-29 补）。
       * 原来这条路也是一把锁都没有：删单和签收同时点，
       * 删这边读到的运单状态可能是签收之前的旧值，于是把已经签收的货
       * 退回「已到仓」—— 那是把对的改错。
       */
      await tx.$queryRaw`SELECT id FROM admin_lastmile_orders WHERE id = ${id} AND company_id = ${auth.companyId} FOR UPDATE`;
      const row = await tx.adminLastmileOrder.findFirst({
        where: { id, companyId: auth.companyId },
        select: { id: true, shipmentId: true, deliveryNo: true },
      });
      if (!row) return { deleted: false, reverted: false };

      await tx.adminLastmileOrder.delete({ where: { id: row.id } });

      await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${row.shipmentId} FOR UPDATE`;
      const ship = await tx.shipment.findUnique({
        where: { id: row.shipmentId },
        select: { id: true, trackingNo: true, currentStatus: true, parentTrackingNo: true, packageCount: true },
      });
      // 只在「还在派送中」时退回。已经签收的不动 —— 货都签收了，不该因为删一张单就变回没送。
      if (!ship || ship.currentStatus !== "outForDelivery") return { deleted: true, reverted: false };

      /**
       * ⚠️ 这票货可能还在**别的**派送单里派着（2026-08-25 新增）。
       *
       * 历史数据里有 4 票货同时进了两张派送单。删掉其中一张就把运单退回「已到仓」，
       * 可另一张还在「派送中」—— 员工看着车已经出去了，系统却说货在仓库。
       * 上面新加的拦截能防止以后再出现，但**存量数据还在**，所以删除这边也得防一手。
       */
      const stillOut = await tx.adminLastmileOrder.findFirst({
        where: { shipmentId: ship.id, companyId: auth.companyId, status: "DELIVERING" },
        select: { deliveryNo: true },
      });
      if (stillOut) return { deleted: true, reverted: false, stillIn: stillOut.deliveryNo };

      /**
       * ⚠️ 原单自己 0 件、货都在子单上，子单都已经派出去了或签收了（2026-12-31 两家审查第 15 轮 Codex 第 1 条 / dsh 第 1 条）。
       *
       * 这种原单的状态是按子单算的（syncParentStatusFromChildren：跟着走得最慢的子单），不是按原单自己的派送单。
       * 下面那两条是给「货跟着这张派送单走」的运单写的：原单上没有别的派送单了，就退回「已到仓」、轨迹写「删除派送单，退回已到仓」。
       * 线上那票真分柜（原单 0 件、原单上多开过一张已签收的派送单，两张子单各自也派过）12-31 放行再派以后：
       * 子单再派一趟 → 原单跟着变「派送中」；这时删原单上那张旧的已签收派送单，原单会被写成「已到泰国仓」、客户轨迹多一条退仓，可子单还在路上。
       * 现在：子单（退回、取消的不算）都在派送中或已签收 → 原单照子单重新算一遍（跟子单一动、原单跟着变是同一个函数），不退仓、不写轨迹。
       * 子单还有在仓里的（那 10 票那种：货跟着原单那张走了、子单从没派过）照旧走下面，不拿子单的状态去改原单（9-17 定的不自动修原单状态）。
       * 锁：派送单行 → 这张原单（上面锁过）；子单只读不锁（子单状态一动，那条路要同步原单、得先等这把原单锁）。
       * syncParentStatusFromChildren 里再锁一次原单，同一事务重锁不要紧。
       */
      if (!ship.parentTrackingNo && (ship.packageCount ?? 0) === 0) {
        const kids = await tx.shipment.findMany({
          where: { parentTrackingNo: ship.trackingNo, companyId: auth.companyId },
          select: { currentStatus: true },
        });
        const live = kids.map((kid) => kid.currentStatus).filter((status) => status !== "returned" && status !== "cancelled");
        if (live.length > 0 && live.every((status) => status === "outForDelivery" || status === "delivered")) {
          const followed = await syncParentStatusFromChildren(tx, ship.trackingNo, auth.companyId);
          return { deleted: true, reverted: false, followsKids: followed ?? ship.currentStatus };
        }
      }

      /**
       * ⚠️ 这票货可能**已经在另一张派送单里签收过了**（2026-09-11 补）。
       *
       * 上面那段只查「还在派送中」的单，查不到就一律把运单退回「已到仓」。
       * 生产实测 3 票货因此停在自相矛盾的状态 —— 运单说货在泰国仓，却挂着一张「已签收」的派送单：
       *   GZ260702122-1（WD000363）、YW0001379-1（WD000359）、GZ260800490-1（WD000476）
       * 怎么来的：员工先点签收把货从旧单里放出来（2026-09-10 上线「改派」之前没有别的办法），
       * 再建一张新单，新单后来又被删掉 —— 删这一步把运单退回「已到仓」，
       * 那张「已签收」的单却还挂着。结果客户轨迹里已经有「已签收」，运单状态却是「已到仓」。
       *
       * 货既然有签收记录，删掉另一张单不该把它退回仓库：保持「已签收」才和那张签收单一致。
       * 真没送到的话，要改的是那张签收单本身，不在这里替员工猜。
       */
      const alreadySigned = await tx.adminLastmileOrder.findFirst({
        where: { shipmentId: ship.id, companyId: auth.companyId, status: "SIGNED" },
        select: { deliveryNo: true },
      });
      if (alreadySigned) {
        await tx.shipment.update({ where: { id: ship.id }, data: { currentStatus: "delivered", updatedAt: now } });
        await tx.statusLog.create({
          data: {
            id: `sl_lmdel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            companyId: auth.companyId, shipmentId: ship.id,
            operatorId: auth.userId, operatorRole: auth.role, operatorName: auth.name ?? "",
            fromStatus: "outForDelivery", toStatus: "delivered",
            remark: `删除派送单（${row.deliveryNo}），这票货在 ${alreadySigned.deliveryNo} 已经签收，运单保持已签收`,
            changedAt: now,
          },
        });
        // 父单照样按全部子单重新推算，跟下面退回「已到仓」那条路一致
        if (ship.parentTrackingNo) {
          await syncParentStatusFromChildren(tx, ship.parentTrackingNo, auth.companyId);
        }
        return { deleted: true, reverted: true, signedIn: alreadySigned.deliveryNo };
      }

      await tx.shipment.update({ where: { id: ship.id }, data: { currentStatus: "inWarehouseTH", updatedAt: now } });
      await tx.statusLog.create({
        data: {
          id: `sl_lmdel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          companyId: auth.companyId, shipmentId: ship.id,
          operatorId: auth.userId, operatorRole: auth.role, operatorName: auth.name ?? "",
          fromStatus: "outForDelivery", toStatus: "inWarehouseTH",
          remark: `删除派送单（${row.deliveryNo}），退回已到仓`, changedAt: now,
        },
      });

      // 父单按全部子单重新推算（2026-08-22 统一成 syncParentStatusFromChildren）。
      //
      // 这里原来自己写了一套「名下没有其他派送中/已签收的子单才退回」的判断 ——
      // 方向是对的（比另外两处强），但只处理 outForDelivery → inWarehouseTH 这一种情形，
      // 其余情形照样会把父单留在错误状态上。四个改父单状态的地方共用同一个函数，
      // 才不会下次又有人只改其中一处。
      if (ship.parentTrackingNo) {
        await syncParentStatusFromChildren(tx, ship.parentTrackingNo, auth.companyId);
      }
      return { deleted: true, reverted: true };
    });

    if (!result.deleted) { fail(res, 404, "NOT_FOUND", "派送单不存在"); return; }
    ok(res, {
      deleted: true,
      reverted: result.reverted,
      // 这票货还在别的派送单里，所以没退回「已到仓」—— 说清楚，别让员工以为没生效
      message: (result as any).stillIn
        ? `已删除。这票货还在派送单 ${(result as any).stillIn} 里派送中，所以运单状态保持「派送中」。`
        : (result as any).signedIn
          ? `已删除。这票货在派送单 ${(result as any).signedIn} 里已经签收，所以运单保持「已签收」，没有退回「已到仓」。`
          : (result as any).followsKids
            ? `已删除。这票货的货都在子单上，子单都已经派出去了或签收了，原单状态跟着子单（现在是「${(result as any).followsKids === "delivered" ? "已签收" : "派送中"}」），没有退回「已到仓」。`
            : undefined,
    });
  });

  /**
   * 「一个柜收了客户多少钱」（2026-08-27 重做）。
   *
   * 这个接口以前是「结算与利润」：管理员手工填客户应收 − 供应商应付 − 税费 = 利润。
   * 生产实测：1063 张订单里 0 张录过应收、结算表 0 行 —— 从上线到现在完全没人用，
   * 因为它是按「每张运单算钱」设计的，而老板的口径是**运单跟钱无关**。
   *
   * 老板 2026-08-27 定的新口径：**不用算利润，就是这条柜收客户多少钱。**
   *
   * 「一个柜」在两个集货版本里分别是：
   *   - 普通版：一个 ConsolidationTask（JH…），一个任务一个客户，默认 68 方
   *   - 仓库版：一个 WhrConsolidationPlan（WHR…），一个计划一个柜，底下挂多个客户，
   *             每个客户挂多张预报单，钱按 预报单 → 客户 → 柜 逐层汇总
   *
   * ⚠️ 已取消的单不计入任何金额（黑名单判断，见 CLAUDE.md 第 13 条）。
   */
  app.get("/admin/settlement/by-container", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;

    const num = (v: any) => (v == null ? 0 : Number(v.toString()));

    const [plans, tasks] = await Promise.all([
      prisma.whrConsolidationPlan.findMany({
        where: { companyId: auth.companyId },
        select: {
          planNo: true, containerType: true, status: true, createdAt: true,
          customers: {
            select: {
              clientId: true,
              prealerts: { select: { trackingNo: true, mark: true, status: true, totalFee: true } },
            },
          },
        },
      }),
      prisma.consolidationTask.findMany({
        where: { companyId: auth.companyId },
        select: {
          taskNo: true, status: true, paymentStatus: true, totalFee: true,
          containerNo: true, createdAt: true,
          // ⚠️ 单数不能写死 1：生产实测 JH0000001 底下有 2 张预报单
          _count: { select: { prealerts: true } },
          clientId: true,
        },
      }),
    ]);

    /**
     * ⚠️ `quotedCount` 和 `orderCount` 不是一回事（2026-08-27 修）：
     *   orderCount  = 名下有几张单
     *   quotedCount = 其中**真报过价**的有几张（totalFee 不为 null）
     * 只看 orderCount 会把「有单但一张都没报价」显示成 ¥0.00，
     * 跟「报价就是 0 元」混在一起 —— 那是两回事。
     */
    /** clientId = 唛头（账号）。客户明细显示唛头，不显示客户名字：名字只给内部看，也会重名（2026-09-19） */
    type Customer = { clientId: string; received: number; receivable: number; notYet: number; orderCount: number; quotedCount: number };
    type Row = {
      kind: "normal" | "warehouse";
      kindLabel: string;
      no: string;
      containerType: string;
      status: string;
      customerCount: number;
      orderCount: number;
      /** 名下真报过价的单数；0 = 一张都没报价，金额要显示「—」不是「¥0.00」 */
      quotedCount: number;
      received: number;
      receivable: number;
      notYet: number;
      total: number;
      createdAt: string;
      customers: Customer[];
    };

    const rows: Row[] = [];

    for (const pl of plans) {
      // ⚠️ 已取消的柜整个跳过：不进柜子数，也不进任何金额
      if (isDead(pl.status)) continue;
      const customers: Customer[] = [];
      let received = 0, receivable = 0, notYet = 0, orderCount = 0, quotedTotal = 0;
      for (const c of pl.customers) {
        let cr = 0, cv = 0, cn0 = 0, cn = 0, quoted = 0;
        for (const pa of c.prealerts) {
          const b = whrBucket(pa.status);
          if (b === "dead") continue;
          const amt = num(pa.totalFee);
          cn++;
          if (pa.totalFee != null) quoted++;
          // ⚠️「等收货」的钱不算待收 —— 货还没到仓，报的价只是预估，不该去催
          if (b === "received") cr += amt;
          else if (b === "receivable") cv += amt;
          else cn0 += amt;
        }
        received += cr; receivable += cv; notYet += cn0; orderCount += cn; quotedTotal += quoted;
        customers.push({
          clientId: c.clientId || "—",
          received: Math.round(cr * 100) / 100,
          receivable: Math.round(cv * 100) / 100,
          notYet: Math.round(cn0 * 100) / 100,
          orderCount: cn,
          quotedCount: quoted,
        });
      }
      rows.push({
        kind: "warehouse", kindLabel: "仓库版", no: pl.planNo,
        containerType: pl.containerType, status: pl.status,
        customerCount: pl.customers.length, orderCount, quotedCount: quotedTotal,
        received: Math.round(received * 100) / 100,
        receivable: Math.round(receivable * 100) / 100,
        notYet: Math.round(notYet * 100) / 100,
        total: Math.round((received + receivable + notYet) * 100) / 100,
        createdAt: pl.createdAt.toISOString(),
        customers,
      });
    }

    for (const t of tasks) {
      const b = taskBucket(t.status, t.paymentStatus, t.totalFee != null);
      if (b === "dead") continue;
      const amt = num(t.totalFee);
      const quoted = t.totalFee != null ? 1 : 0;
      const one = {
        clientId: t.clientId || "—",
        received: b === "received" ? amt : 0,
        receivable: b === "receivable" ? amt : 0,
        notYet: b === "notYet" ? amt : 0,
        orderCount: t._count.prealerts,
        quotedCount: quoted,
      };
      rows.push({
        kind: "normal", kindLabel: "普通版", no: t.taskNo,
        // 普通版没有柜型字段；柜号是员工可选手填的
        containerType: t.containerNo || "—",
        status: t.status,
        // 普通版一个任务就是一个客户；单数用真实的预报单条数，不能写死 1
        customerCount: 1, orderCount: t._count.prealerts, quotedCount: quoted,
        received: one.received, receivable: one.receivable, notYet: one.notYet,
        total: amt,
        createdAt: t.createdAt.toISOString(),
        customers: [one],
      });
    }

    rows.sort((a, b) => b.total - a.total || b.createdAt.localeCompare(a.createdAt));

    ok(res, {
      totalReceived: Math.round(rows.reduce((s, r) => s + r.received, 0) * 100) / 100,
      totalReceivable: Math.round(rows.reduce((s, r) => s + r.receivable, 0) * 100) / 100,
      totalNotYet: Math.round(rows.reduce((s, r) => s + r.notYet, 0) * 100) / 100,
      containerCount: rows.length,
      rows,
    });
  });

  /* 2026-08-31 Codex 二轮：这里原来还有三条「按运单结算」的遗留接口，整块删掉：
       GET  /admin/settlement/entries   查每张运单的应收/应付/税费
       POST /admin/settlement/entries   给任意 orderId 写应收/应付/税费
       GET  /admin/settlement/profit    按运单算利润
     删的原因三条：
       ① POST 不校验 orderId 属于本公司，还能给普通运单写钱 —— 直接违反
          「钱只在两个集货功能里」的口径（老板 2026-08-27 拍板，见上面 by-container 的注释）
       ② 前端三个包装函数（fetchAdminSettlementEntries / createAdminSettlementEntry /
          fetchAdminProfitAnalysis）已确认零调用，另一路一并删掉了
       ③ 结算表生产上 0 行，从上线到现在没人用过
     结算表本身（admin_settlement_entries）没动；要恢复走 git 历史。 */

  app.get("/admin/ops/overview", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;

    /* 2026-08-27：这里原来每次都查结算表算「总收入/总成本/总利润/毛利率」和最近 7 条利润趋势，
       整块删掉。原因三条：
         ① 管理员首页那块「毛利率趋势」UI 已经删了，**前端一个字段都不消费**
         ② 老板口径：运单跟钱无关，钱只在集货那两个功能里 —— 按运单算利润这套方向就不对
         ③ 首页每 10 秒轮询一次这个接口，等于每 10 秒白查一遍结算表
       结算表本身（admin_settlement_entries）没动，生产上也是 0 行。 */

    const customsRows = await prisma.adminCustomsCase.findMany({
      where: { companyId: auth.companyId, status: { in: ["inspection", "pending"] } },
      orderBy: { updatedAt: "desc" },
      take: 20,
    });

    const lmpRows = await prisma.adminLmpRate.findMany({
      where: { companyId: auth.companyId },
      orderBy: [{ routeCode: "asc" }, { supplierName: "asc" }, { updatedAt: "desc" }],
    });
    type RateSnapshot = {
      routeCode: string;
      supplierName: string;
      transportMode: string;
      seasonTag: string;
      currency: string;
      quotePrice: number;
      updatedAt: string;
    };
    const latestByKey = new Map<string, RateSnapshot>();
    const previousByKey = new Map<string, RateSnapshot>();
    lmpRows.forEach((item) => {
      // 同一路线和供应商也可能同时有海/陆运、不同季节和不同币种报价；
      // 这些维度不相同时不能互相比较，否则会制造假涨价/假降价提醒。
      const key = JSON.stringify([
        item.routeCode,
        item.supplierName,
        item.transportMode,
        item.seasonTag,
        item.currency,
      ]);
      const snapshot: RateSnapshot = {
        routeCode: item.routeCode,
        supplierName: item.supplierName,
        transportMode: item.transportMode,
        seasonTag: item.seasonTag,
        currency: item.currency,
        quotePrice: decToNumber(item.quotePrice),
        updatedAt: item.updatedAt.toISOString(),
      };
      if (!latestByKey.has(key)) {
        latestByKey.set(key, snapshot);
      } else if (!previousByKey.has(key)) {
        previousByKey.set(key, snapshot);
      }
    });
    const supplierPriceAlerts = Array.from(latestByKey.entries())
      .map(([key, latest]) => {
        const previous = previousByKey.get(key);
        if (!previous) return null;
        const delta = Number((latest.quotePrice - previous.quotePrice).toFixed(2));
        if (Math.abs(delta) < 0.01) return null;
        return {
          routeCode: latest.routeCode,
          supplierName: latest.supplierName,
          transportMode: latest.transportMode,
          seasonTag: latest.seasonTag,
          currency: latest.currency,
          previousQuotePrice: previous.quotePrice,
          latestQuotePrice: latest.quotePrice,
          delta,
          updatedAt: latest.updatedAt,
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .slice(0, 10);

    const customsShipmentIds = [...new Set(customsRows.map((r) => r.shipmentId).filter((v): v is string => Boolean(v)))];
    const customsOrders = await prisma.shipment.findMany({ where: { id: { in: customsShipmentIds }, companyId: auth.companyId }, select: { id: true, trackingNo: true, orderId: true } });
    const trackingNoByShipmentId = new Map(customsOrders.map((s) => [s.id, s.trackingNo]));

    ok(res, {
      customsAlerts: customsRows.map((item) => ({
        id: item.id,
        shipmentId: item.shipmentId ?? undefined,
        shipmentTrackingNo: item.shipmentId ? (trackingNoByShipmentId.get(item.shipmentId) ?? null) : null,
        orderId: item.orderId ?? undefined,
        status: item.status,
        remark: item.remark ?? undefined,
        updatedAt: item.updatedAt.toISOString(),
      })),
      supplierPriceAlerts,
    });
  });
}
