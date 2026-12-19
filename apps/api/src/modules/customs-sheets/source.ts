import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { CustomsBill, CustomsSource, SheetMeta } from "../../../../../packages/shared-types/customs-sheet";
import { BusinessError } from "../core/business-error";
import { holdsWholeOrder, loadedWeightKg, metricByPieceShare } from "../shipments/split-metrics";

/**
 * 报关资料挂在哪（2026-12-20）：container = 普通柜（sheetId 是柜 ID），preload = 预装柜清单（sheetId 是预装清单 ID）。
 * 两种用同一套版本、配图、导出；只有「从哪取货」「谁能改」不一样。
 */
export type SheetKind = "container" | "preload";
export type Scope = { companyId: string; sheetKind: SheetKind; sheetId: string };
export type Tx = Prisma.TransactionClient;

export function missing(): never {
  throw new BusinessError("柜子 / 预装清单或报关资料不存在", 404, "NOT_FOUND");
}

export function conflict(): never {
  throw new BusinessError("柜内货物或报关版本有变化，请保留手头修改，重新加载后核对", 409, "VALIDATION_ERROR");
}

export async function checkContainer(tx: Tx, scope: Scope) {
  if (scope.sheetKind !== "container") missing();
  const c = await tx.container.findFirst({
    where: { id: scope.sheetId, companyId: scope.companyId, isFcl: false },
    select: { id: true, containerNo: true, loadingDate: true },
  });
  return c ?? missing();
}

export async function checkPreload(tx: Tx, scope: Scope) {
  if (scope.sheetKind !== "preload") missing();
  const p = await tx.containerPreload.findFirst({
    where: { id: scope.sheetId, companyId: scope.companyId },
    select: { id: true, preloadNo: true, status: true, container: { select: { id: true, containerNo: true } } },
  });
  return p ?? missing();
}

/** 页面要的抬头：编号、能不能改（不进来源摘要，改了不算货变了） */
export async function sheetMeta(tx: Tx, scope: Scope): Promise<SheetMeta> {
  if (scope.sheetKind === "container") {
    const c = await checkContainer(tx, scope);
    return { kind: "container", no: c.containerNo, editable: true };
  }
  const p = await checkPreload(tx, scope);
  // 确认装柜 / 取消以后清单上的报关资料只读：装柜时已带到柜子里，之后在柜子那边改
  return {
    kind: "preload", no: p.preloadNo, editable: p.status === "open", status: p.status,
    ...(p.container ? { containerId: p.container.id, containerNo: p.container.containerNo } : {}),
  };
}

/** 存版本前锁住这一份（柜子 / 预装清单），锁后再判断能不能改 */
export async function lockSheet(tx: Tx, scope: Scope) {
  if (scope.sheetKind === "container") {
    await tx.$queryRaw`SELECT id FROM containers WHERE id = ${scope.sheetId} AND company_id = ${scope.companyId} FOR UPDATE`;
    await checkContainer(tx, scope);
    return;
  }
  await tx.$queryRaw`SELECT id FROM container_preloads WHERE id = ${scope.sheetId} AND company_id = ${scope.companyId} FOR UPDATE`;
  const p = await checkPreload(tx, scope);
  if (p.status !== "open") {
    throw new BusinessError(p.status === "loaded"
      ? "这张预装清单已经确认装柜，报关资料已带到柜子里，请到柜子的报关资料里改"
      : "这张预装清单已经取消，报关资料不能再改", 409, "VALIDATION_ERROR");
  }
}

// JSONB 读回的对象键序与 JS 不同。数组有业务顺序，不排序。
export function digest(value: unknown) {
  const stable = JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  return createHash("sha256").update(stable).digest("hex");
}

export async function readSource(tx: Tx, scope: Scope): Promise<CustomsSource> {
  return scope.sheetKind === "preload" ? readPreloadSource(tx, scope) : readContainerSource(tx, scope);
}

async function readContainerSource(tx: Tx, scope: Scope): Promise<CustomsSource> {
  const { companyId, sheetId: containerId } = scope;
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

/**
 * 预装清单的货（2026-12-20）：一行 = 清单里的一票父单，件数 = 这张清单打算装几箱。
 * 还没装柜、没有子单：单号就是父单号；重量、方数按「这次装几箱 / 父单还剩几箱」分父单剩下的那份 ——
 * 跟真正装柜时拆子单的算法同一个口径（loading-manifests 的 childWeight / childVolume），确认装柜后柜里的数对得上。
 * 没量过的不当 0：重量没填给 null；方数跟柜内记录一样没量过记 0。
 */
async function readPreloadSource(tx: Tx, scope: Scope): Promise<CustomsSource> {
  const { companyId, sheetId: preloadId } = scope;
  await checkPreload(tx, scope);
  const items = await tx.containerPreloadItem.findMany({
    where: { preloadId, companyId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true, pieces: true,
      shipment: { select: {
        trackingNo: true, packageCount: true, weightKg: true, volumeM3: true,
        companyId: true, itemName: true,
        order: { select: {
          id: true, companyId: true, clientId: true, client: { select: { companyId: true } }, itemName: true,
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
  const bills = items.map(({ id, pieces, shipment }): CustomsBill => {
    const order = shipment.order;
    if (shipment.companyId !== companyId || order.companyId !== companyId || order.client.companyId !== companyId) missing();
    const remaining = shipment.packageCount ?? 0;
    const products = order.products.map(p => ({
      id: p.id, name: p.itemName, boxes: p.packageCount, pcs: p.productQuantity,
      kg: p.weightKg, length: p.lengthCm, width: p.widthCm, height: p.heightCm,
    }));
    if (!products.length) products.push({
      id: "order:" + order.id, name: shipment.itemName || order.itemName, boxes: pieces,
      pcs: null, kg: null, length: null, width: null, height: null,
    });
    return {
      id, mark: order.clientId, shipmentNo: shipment.trackingNo, trackingNo: shipment.trackingNo,
      loaded: pieces,
      kg: metricByPieceShare(shipment.weightKg, pieces, remaining, 2),
      volume: metricByPieceShare(shipment.volumeM3, pieces, remaining, 3) ?? 0,
      products, photos: order.productImages.map(p => p.id),
    };
  });
  return { containerNo: "", date: "", bills };
}
