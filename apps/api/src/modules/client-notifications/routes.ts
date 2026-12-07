import type { MinimalHttpApp } from "../../server";
import { prisma } from "../../db/prisma";
import { ok, requireRole } from "../core/http-utils";
import { EXCLUDE_FCL_ORDER } from "../core/fcl-scope";

const NOTIFICATION_STATUSES = [
  "inWarehouseCN", "departed", "inVietnam", "customsCleared", "inWarehouseTH", "outForDelivery", "delivered",
];

export function registerClientNotificationRoutes(app: MinimalHttpApp): void {
  app.get("/client/notifications", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;

    const serverTime = new Date();
    // 与 /client/orders 一致；客户和公司只从已验证的会话读取。
    const orderScope = {
      companyId: auth.companyId,
      clientId: auth.userId,
      approvalStatus: { in: ["approved", "shipped", "received"] },
      AND: [EXCLUDE_FCL_ORDER],
    };
    // 子单已有的步骤由子单各自通知，父单同一步不重复。历史子单步骤也算，
    // 避免父单后来补记该步骤又发一份；父单独有的早期步骤仍可显示。
    const children = await prisma.shipment.findMany({
      where: { companyId: auth.companyId, order: orderScope, parentTrackingNo: { not: null } },
      select: {
        parentTrackingNo: true,
        statusLogs: {
          where: { companyId: auth.companyId, toStatus: { in: NOTIFICATION_STATUSES } },
          distinct: ["toStatus"],
          select: { toStatus: true },
        },
      },
    });
    const parentSteps = NOTIFICATION_STATUSES.map((status) => ({
      toStatus: status,
      shipment: { trackingNo: { in: [...new Set(children
        .filter((child) => child.statusLogs.some((log) => log.toStatus === status))
        .map((child) => child.parentTrackingNo!))] } },
    })).filter((step) => step.shipment.trackingNo.in.length > 0);

    const logs = await prisma.statusLog.findMany({
      where: {
        companyId: auth.companyId,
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
        shipment: { select: { trackingNo: true, parentTrackingNo: true } },
      },
    });
    ok(res, {
      items: logs.map((log) => ({
        id: log.id,
        trackingNo: log.shipment.trackingNo,
        parentTrackingNo: log.shipment.parentTrackingNo,
        status: log.toStatus,
        changedAt: log.changedAt,
      })),
      serverTime: serverTime.toISOString(),
    });
  });
}
