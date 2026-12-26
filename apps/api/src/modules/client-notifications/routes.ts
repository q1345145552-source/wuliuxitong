import type { MinimalHttpApp } from "../../server";
import { prisma } from "../../db/prisma";
import { ok, requireRole } from "../core/http-utils";
import { productNamesLabel } from "../../../../../packages/shared-types/product-names";
// 七个步骤、订单范围、父单同一步去重：和货物状态推送（push-devices/shipment-status-push.ts）共用一份口径
import { NOTIFIABLE_ORDER, NOTIFICATION_STATUSES, stepsCoveredByChildren } from "./scope";
import { loadDisplayTrackingNos } from "../shipments/display-tracking-no";

export function registerClientNotificationRoutes(app: MinimalHttpApp): void {
  app.get("/client/notifications", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;

    const serverTime = new Date();
    // 与 /client/orders 一致；客户和公司只从已验证的会话读取。
    const orderScope = {
      companyId: auth.companyId,
      clientId: auth.userId,
      ...NOTIFIABLE_ORDER,
    };
    // 子单已有的步骤由子单各自通知，父单同一步不重复。历史子单步骤也算，
    // 避免父单后来补记该步骤又发一份；父单独有的早期步骤仍可显示。
    const children = await prisma.shipment.findMany({
      where: { companyId: auth.companyId, order: orderScope, parentTrackingNo: { not: null } },
      select: {
        parentTrackingNo: true,
        statusLogs: {
          where: { companyId: auth.companyId, internalCorrection: false, toStatus: { in: NOTIFICATION_STATUSES } },
          distinct: ["toStatus"],
          select: { toStatus: true },
        },
      },
    });
    const parentSteps = stepsCoveredByChildren(children).map((step) => ({
      toStatus: step.toStatus,
      shipment: { trackingNo: { in: step.parentTrackingNos } },
    }));

    const logs = await prisma.statusLog.findMany({
      where: {
        companyId: auth.companyId,
        internalCorrection: false,
        toStatus: { in: NOTIFICATION_STATUSES },
        changedAt: { gte: new Date(serverTime.getTime() - 30 * 24 * 60 * 60 * 1000), lte: serverTime },
        shipment: { companyId: auth.companyId, order: orderScope },
        ...(parentSteps.length ? { NOT: parentSteps } : {}),
      },
      orderBy: [{ changedAt: "desc" }, { id: "desc" }],
      take: 100,
      select: {
        id: true,
        toStatus: true,
        changedAt: true,
        // 品名（第39轮）跟着同一次查询带出来，不逐条再查；只取名字和排序，
        // 不取备注、柜号、收件人等任何内部字段。
        shipment: {
          select: {
            trackingNo: true,
            parentTrackingNo: true,
            itemName: true,
            order: {
              select: {
                itemName: true,
                products: { select: { itemName: true, sortOrder: true }, orderBy: { sortOrder: "asc" } },
              },
            },
          },
        },
      },
    });
    // 对外显示哪个号（2026-12-26）：没分柜的子单显示原单号。一次查完这一页，跳转照旧认 trackingNo / parentTrackingNo
    const displayNos = await loadDisplayTrackingNos(prisma, auth.companyId, logs.map((log) => log.shipment));
    ok(res, {
      items: logs.map((log) => ({
        id: log.id,
        trackingNo: log.shipment.trackingNo,
        displayTrackingNo: displayNos.get(log.shipment.trackingNo) ?? log.shipment.trackingNo,
        parentTrackingNo: log.shipment.parentTrackingNo,
        status: log.toStatus,
        changedAt: log.changedAt,
        // 与 /client/shipments/track 同口径：订单全部产品名（子单用所属订单的），
        // 没有产品行的老单退回订单 / 运单自己的品名；都没有就是 null。
        itemName: productNamesLabel(log.shipment.order?.products,
          log.shipment.order?.itemName || log.shipment.itemName) || null,
      })),
      serverTime: serverTime.toISOString(),
    });
  });
}
