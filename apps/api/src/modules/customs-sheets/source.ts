import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { CustomsBill, CustomsSource } from "../../../../../packages/shared-types/customs-sheet";
import { BusinessError } from "../core/business-error";
import { holdsWholeOrder, loadedWeightKg } from "../shipments/split-metrics";

export type Scope = { companyId: string; containerId: string };
export type Tx = Prisma.TransactionClient;

export function missing(): never {
  throw new BusinessError("柜子或报关资料不存在", 404, "NOT_FOUND");
}

export function conflict(): never {
  throw new BusinessError("柜内货物或报关版本有变化，请保留手头修改，重新加载后核对", 409, "VALIDATION_ERROR");
}

export async function checkContainer(tx: Tx, scope: Scope) {
  const c = await tx.container.findFirst({
    where: { id: scope.containerId, companyId: scope.companyId, isFcl: false },
    select: { id: true, containerNo: true, loadingDate: true },
  });
  return c ?? missing();
}

// JSONB 读回的对象键序与 JS 不同。数组有业务顺序，不排序。
export function digest(value: unknown) {
  const stable = JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  return createHash("sha256").update(stable).digest("hex");
}

export async function readSource(tx: Tx, scope: Scope): Promise<CustomsSource> {
  const { companyId, containerId } = scope;
  const c = await checkContainer(tx, scope);
  const familyFields = { trackingNo: true, parentTrackingNo: true, packageCount: true, weightKg: true } as const;
  const items = await tx.shipmentContainerItem.findMany({
    where: { containerId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true, loadedPieceCount: true, loadedVolumeM3: true,
      shipment: { select: {
        ...familyFields, companyId: true, itemName: true,
        order: { select: {
          id: true, companyId: true, clientId: true, client: { select: { companyId: true } },
          itemName: true, packageCount: true, weightKg: true,
          shipments: { where: { companyId }, select: familyFields },
          products: {
            where: { companyId }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
            select: { id: true, itemName: true, packageCount: true, productQuantity: true,
              weightKg: true, lengthCm: true, widthCm: true, heightCm: true },
          },
          productImages: {
            where: { companyId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true },
          },
        } },
      } },
    },
  });
  const bills = items.map(({ id, shipment, loadedPieceCount: loaded, loadedVolumeM3 }): CustomsBill => {
    const order = shipment.order;
    if (shipment.companyId !== companyId || order.companyId !== companyId || order.client.companyId !== companyId) missing();
    const whole = holdsWholeOrder(shipment.trackingNo, loaded, order.shipments, order.products);
    const products = order.products.map(p => ({
      id: p.id, name: p.itemName, boxes: p.packageCount, pcs: p.productQuantity,
      kg: p.weightKg, length: p.lengthCm, width: p.widthCm, height: p.heightCm,
    }));
    // 历史单没有产品行时，不从整票重量反推一个虚构的单箱重。
    if (!products.length) products.push({
      id: "order:" + order.id, name: shipment.itemName || order.itemName, boxes: loaded,
      pcs: null, kg: null, length: null, width: null, height: null,
    });
    return {
      id, mark: order.clientId, shipmentNo: shipment.trackingNo,
      trackingNo: whole ? shipment.parentTrackingNo || shipment.trackingNo : shipment.trackingNo,
      loaded, kg: loadedWeightKg({ shipment, order, loadedPieceCount: loaded }), volume: Number(loadedVolumeM3),
      products, photos: order.productImages.map(p => p.id),
    };
  });
  return { containerNo: c.containerNo, date: c.loadingDate?.toISOString().slice(0, 10) ?? "", bills };
}
