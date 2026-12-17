/**
 * 工厂货源运费估算：估算运价表、时效（第 95 轮，老板 2026-12-16 定）。
 * 取值清单、低消、算法都在 packages/shared-types/sourcing-freight.ts，这里只管存取、校验、审计。
 *
 * - 单价按 仓库 × 运输方式 × 货型，人民币分 / 立方米，16 格；null = 没设。
 * - 时效按 仓库 × 运输方式，「约 X–Y 天」，4 组；两个都 null = 没设。
 * - staff、admin 都能看（发布产品时参考）；只有 admin 能改；修改人名字只给 admin（core/operator-visibility.ts）。
 * - 每个真正改了的格子写一条审计（resourceType = SourcingFreightRate），remark 是人能看懂的一句话。
 * - 客户只拿到自己那件产品「所在仓 + 货型」的两格价（getProductFreight），不给整张表、不给修改人和时间。
 */
import { prisma } from "../../db/prisma";
import { namesOf } from "../clearance/products";
import { canSeeOperatorIdentity } from "../core/operator-visibility";
import {
  CARGO_TYPES, CARGO_TYPE_ZH, FREIGHT_MIN_CBM, FREIGHT_PRICE_MAX_FEN, SOURCING_WAREHOUSES, SOURCING_WAREHOUSE_ZH, TRANSIT_DAYS_MAX,
  TRANSPORT_MODES, TRANSPORT_MODE_ZH, formatYuan, isCargoType, isSourcingWarehouse, isTransportMode,
  type CargoType, type SourcingWarehouseId, type TransportMode,
} from "../../../../../packages/shared-types/sourcing-freight";
import { parsePaging, writeSourcingAudit, type Parsed, type SourcingActor, type Tx } from "./common";

export const AUDIT_FREIGHT = "SourcingFreightRate";

/** 运价表整张改动用一把公司锁（货源锁号 83120 起，这把是 83124） */
async function lockSourcingFreight(tx: Tx, companyId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(83124, hashtext(${companyId}))`;
}

/* ══════════════════════════ 校验 ══════════════════════════ */

export interface RateCell { warehouseId: SourcingWarehouseId; transportMode: TransportMode; cargoType: CargoType; pricePerCbmFen: number | null }
export interface TransitCell { warehouseId: SourcingWarehouseId; transportMode: TransportMode; daysMin: number | null; daysMax: number | null }
export interface FreightChange { rates: RateCell[]; transit: TransitCell[] }

const CELLS_MAX = 64;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const rateLabel = (c: { warehouseId: SourcingWarehouseId; transportMode: TransportMode; cargoType?: CargoType }) =>
  [SOURCING_WAREHOUSE_ZH[c.warehouseId], TRANSPORT_MODE_ZH[c.transportMode], ...(c.cargoType ? [CARGO_TYPE_ZH[c.cargoType]] : [])].join("·");

/** { rates?: [{ warehouseId, transportMode, cargoType, pricePerCbmFen }], transit?: [{ warehouseId, transportMode, daysMin, daysMax }] } */
export function parseFreightChange(body: unknown): Parsed<FreightChange> {
  const b = (body ?? {}) as Record<string, unknown>;
  const rawRates = b.rates ?? [];
  const rawTransit = b.transit ?? [];
  if (!Array.isArray(rawRates) || !Array.isArray(rawTransit)) return { error: "运价表格式不对" };
  if (rawRates.length + rawTransit.length === 0) return { error: "没有要改的内容" };
  if (rawRates.length > CELLS_MAX || rawTransit.length > CELLS_MAX) return { error: "一次提交的格子太多" };

  const rates: RateCell[] = [];
  const seen = new Set<string>();
  for (const raw of rawRates) {
    const r = (raw ?? {}) as Record<string, unknown>;
    if (!isSourcingWarehouse(r.warehouseId)) return { error: "仓库只能是义乌仓或广州仓" };
    if (!isTransportMode(r.transportMode)) return { error: "运输方式只能是海运或陆运" };
    if (!isCargoType(r.cargoType)) return { error: "货型只能是普货、商检货、敏感货、特货" };
    const cell = { warehouseId: r.warehouseId, transportMode: r.transportMode, cargoType: r.cargoType };
    const p = r.pricePerCbmFen;
    if (p !== null && (!isInt(p) || p < 1 || p > FREIGHT_PRICE_MAX_FEN)) {
      return { error: `${rateLabel(cell)}：单价要填 0.01 元到 100 万元 / 方（按分填整数），或者清空` };
    }
    const key = `${cell.warehouseId}:${cell.transportMode}:${cell.cargoType}`;
    if (seen.has(key)) return { error: `${rateLabel(cell)} 重复提交了` };
    seen.add(key);
    rates.push({ ...cell, pricePerCbmFen: p as number | null });
  }

  const transit: TransitCell[] = [];
  for (const raw of rawTransit) {
    const r = (raw ?? {}) as Record<string, unknown>;
    if (!isSourcingWarehouse(r.warehouseId)) return { error: "仓库只能是义乌仓或广州仓" };
    if (!isTransportMode(r.transportMode)) return { error: "运输方式只能是海运或陆运" };
    const cell = { warehouseId: r.warehouseId, transportMode: r.transportMode };
    const { daysMin, daysMax } = r;
    if (daysMin === null && daysMax === null) {
      // 清空
    } else if (!isInt(daysMin) || !isInt(daysMax) || daysMin < 1 || daysMax > TRANSIT_DAYS_MAX || daysMin > daysMax) {
      return { error: `${rateLabel(cell)} 时效：两个天数都要填 1 到 ${TRANSIT_DAYS_MAX} 的整数，前一个不能大于后一个；或者都清空` };
    }
    const key = `${cell.warehouseId}:${cell.transportMode}`;
    if (seen.has(key)) return { error: `${rateLabel(cell)} 时效重复提交了` };
    seen.add(key);
    transit.push({ ...cell, daysMin: daysMin as number | null, daysMax: daysMax as number | null });
  }
  return { rates, transit };
}

/* ══════════════════════════ 读 ══════════════════════════ */

const priceText = (fen: number | null) => (fen === null ? "未设" : `${formatYuan(fen)}/方`);
const daysText = (min: number | null, max: number | null) => (min === null || max === null ? "未设" : `约 ${min}–${max} 天`);

/** 整张表（固定 16 + 4 格，没设的给 null）+ 低消 + 最后修改时间；修改人名字只给 admin */
export async function getFreightTable(viewer: SourcingActor) {
  const { companyId } = viewer;
  const [rateRows, transitRows] = await Promise.all([
    prisma.sourcingFreightRate.findMany({ where: { companyId } }),
    prisma.sourcingFreightTransit.findMany({ where: { companyId } }),
  ]);
  const admin = canSeeOperatorIdentity(viewer.role);
  const names = admin ? await namesOf(companyId, [...rateRows, ...transitRows].map((r) => r.updatedBy)) : null;
  const who = (id: string | undefined) => (names && id ? { updatedByName: names.get(id) ?? null } : {});
  const rateMap = new Map(rateRows.map((r) => [`${r.warehouseId}:${r.transportMode}:${r.cargoType}`, r]));
  const transitMap = new Map(transitRows.map((r) => [`${r.warehouseId}:${r.transportMode}`, r]));

  const rates = SOURCING_WAREHOUSES.flatMap((warehouseId) => TRANSPORT_MODES.flatMap((transportMode) => CARGO_TYPES.map((cargoType) => {
    const r = rateMap.get(`${warehouseId}:${transportMode}:${cargoType}`);
    return { warehouseId, transportMode, cargoType, pricePerCbmFen: r?.pricePerCbmFen ?? null, updatedAt: r ? r.updatedAt.toISOString() : null, ...who(r?.updatedBy) };
  })));
  const transit = SOURCING_WAREHOUSES.flatMap((warehouseId) => TRANSPORT_MODES.map((transportMode) => {
    const r = transitMap.get(`${warehouseId}:${transportMode}`);
    return { warehouseId, transportMode, daysMin: r?.daysMin ?? null, daysMax: r?.daysMax ?? null, updatedAt: r ? r.updatedAt.toISOString() : null, ...who(r?.updatedBy) };
  }));
  const latest = [...rateRows, ...transitRows].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  return {
    rates, transit, minCbm: { ...FREIGHT_MIN_CBM },
    updatedAt: latest ? latest.updatedAt.toISOString() : null,
    ...(admin ? { updatedByName: latest ? names!.get(latest.updatedBy) ?? null : null } : {}),
  };
}

/* ══════════════════════════ 改（只给 admin） ══════════════════════════ */

/** 只写真正变了的格子；每格一条审计。返回改了几格 */
export async function setFreightTable(actor: SourcingActor, change: FreightChange): Promise<{ changed: number }> {
  const { companyId } = actor;
  return prisma.$transaction(async (tx: Tx) => {
    await lockSourcingFreight(tx, companyId);
    const [rateRows, transitRows] = await Promise.all([
      tx.sourcingFreightRate.findMany({ where: { companyId } }),
      tx.sourcingFreightTransit.findMany({ where: { companyId } }),
    ]);
    const rateMap = new Map(rateRows.map((r) => [`${r.warehouseId}:${r.transportMode}:${r.cargoType}`, r]));
    const transitMap = new Map(transitRows.map((r) => [`${r.warehouseId}:${r.transportMode}`, r]));
    const now = new Date();
    let changed = 0;

    for (const c of change.rates) {
      const key = `${c.warehouseId}:${c.transportMode}:${c.cargoType}`;
      const before = rateMap.get(key)?.pricePerCbmFen ?? null;
      if (before === c.pricePerCbmFen) continue;
      const id = { companyId, warehouseId: c.warehouseId, transportMode: c.transportMode, cargoType: c.cargoType };
      await tx.sourcingFreightRate.upsert({
        where: { companyId_warehouseId_transportMode_cargoType: id },
        create: { ...id, pricePerCbmFen: c.pricePerCbmFen, updatedAt: now, updatedBy: actor.userId },
        update: { pricePerCbmFen: c.pricePerCbmFen, updatedAt: now, updatedBy: actor.userId },
      });
      await writeSourcingAudit(tx, actor, {
        action: "UPDATE", resourceType: AUDIT_FREIGHT, resourceId: key,
        before: { pricePerCbmFen: before }, after: { pricePerCbmFen: c.pricePerCbmFen },
        remark: `${rateLabel(c)} ${priceText(before)} → ${priceText(c.pricePerCbmFen)}`,
      });
      changed++;
    }

    for (const c of change.transit) {
      const key = `${c.warehouseId}:${c.transportMode}`;
      const row = transitMap.get(key);
      const beforeMin = row?.daysMin ?? null, beforeMax = row?.daysMax ?? null;
      if (beforeMin === c.daysMin && beforeMax === c.daysMax) continue;
      const id = { companyId, warehouseId: c.warehouseId, transportMode: c.transportMode };
      await tx.sourcingFreightTransit.upsert({
        where: { companyId_warehouseId_transportMode: id },
        create: { ...id, daysMin: c.daysMin, daysMax: c.daysMax, updatedAt: now, updatedBy: actor.userId },
        update: { daysMin: c.daysMin, daysMax: c.daysMax, updatedAt: now, updatedBy: actor.userId },
      });
      await writeSourcingAudit(tx, actor, {
        action: "UPDATE", resourceType: AUDIT_FREIGHT, resourceId: `${key}:transit`,
        before: { daysMin: beforeMin, daysMax: beforeMax }, after: { daysMin: c.daysMin, daysMax: c.daysMax },
        remark: `${rateLabel(c)} 时效 ${daysText(beforeMin, beforeMax)} → ${daysText(c.daysMin, c.daysMax)}`,
      });
      changed++;
    }
    return { changed };
  });
}

/** 运价表改动记录（只给 admin）：时间倒序、分页 */
export async function freightHistory(viewer: SourcingActor, query: Record<string, string | undefined>) {
  const { page, pageSize } = parsePaging(query, 50, 100);
  const where = { companyId: viewer.companyId, resourceType: AUDIT_FREIGHT };
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where, select: { id: true, createdAt: true, remark: true, actorId: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize,
    }),
  ]);
  const admin = canSeeOperatorIdentity(viewer.role);
  const names = admin ? await namesOf(viewer.companyId, rows.map((r) => r.actorId)) : null;
  const items = rows.map((r) => ({
    id: r.id, createdAt: r.createdAt.toISOString(), remark: r.remark,
    ...(names ? { actorName: names.get(r.actorId) ?? null } : {}),
  }));
  return { items, page, pageSize, total };
}

/* ══════════════════════════ 给客户详情 ══════════════════════════ */

export interface ProductCartonSpec {
  cartonLengthCm: number | null; cartonWidthCm: number | null; cartonHeightCm: number | null;
  unitsPerCarton: number | null; cargoType: string | null; shipWarehouseId: string | null;
}

/**
 * 客户详情的 freight：6 项齐全才给，只给这个产品「所在仓 + 货型」的海运、陆运两格；某方式没设价 → null。
 * 6 项不齐 → null（不查运价表）。
 */
export async function getProductFreight(companyId: string, spec: ProductCartonSpec) {
  const { cartonLengthCm, cartonWidthCm, cartonHeightCm, unitsPerCarton, cargoType, shipWarehouseId } = spec;
  if (cartonLengthCm === null || cartonWidthCm === null || cartonHeightCm === null || unitsPerCarton === null
    || !isCargoType(cargoType) || !isSourcingWarehouse(shipWarehouseId)) return null;
  const [rateRows, transitRows] = await Promise.all([
    prisma.sourcingFreightRate.findMany({
      where: { companyId, warehouseId: shipWarehouseId, cargoType },
      select: { transportMode: true, pricePerCbmFen: true },
    }),
    prisma.sourcingFreightTransit.findMany({
      where: { companyId, warehouseId: shipWarehouseId },
      select: { transportMode: true, daysMin: true, daysMax: true },
    }),
  ]);
  const mode = (m: TransportMode) => {
    const price = rateRows.find((r) => r.transportMode === m)?.pricePerCbmFen ?? null;
    if (price === null) return null;
    const t = transitRows.find((r) => r.transportMode === m);
    return { pricePerCbmFen: price, minCbm: FREIGHT_MIN_CBM[m], daysMin: t?.daysMin ?? null, daysMax: t?.daysMax ?? null };
  };
  return {
    cartonLengthCm, cartonWidthCm, cartonHeightCm, unitsPerCarton, cargoType, warehouseId: shipWarehouseId,
    sea: mode("sea"), land: mode("land"),
  };
}
