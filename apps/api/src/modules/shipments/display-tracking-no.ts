import {
  displayTrackingNoOf,
  type DisplayNoFamily,
} from "../../../../../packages/shared-types/display-tracking-no";

/**
 * 后台给运单算「对外显示的号」（2026-12-26，规矩见 packages/shared-types/display-tracking-no.ts）。
 *
 * 各接口把这里算出来的号作为 `displayTrackingNo` 下发；推送这类后台自己拼的字也用它。
 * ⚠️ 只给人看：存库、比对、调接口、对接外部系统一律照旧用 trackingNo / id。
 * ⚠️ 一次查完这一批，不要在循环里查 —— 列表一页 500 行，N+1 会把库打爆。
 * `db` 传 prisma 或者事务里的 tx 都行；两句都是只读查询、不加锁。
 */

type ShipmentNoRow = { trackingNo: string; parentTrackingNo?: string | null };

/** 一次查完这批原单的家底：原单自己剩几件、原单自己在不在柜里、名下几张子单 */
export async function loadDisplayFamilies(
  db: any,
  companyId: string,
  parentTrackingNos: Iterable<string | null | undefined>,
): Promise<Map<string, DisplayNoFamily>> {
  const out = new Map<string, DisplayNoFamily>();
  const parents = [...new Set([...parentTrackingNos].filter((no): no is string => typeof no === "string" && no.length > 0))];
  if (parents.length === 0) return out;

  // 「原单」必须自己不是子单（parentTrackingNo 为空）、同一公司。线上没有多级子单；真有的话查不到家底，照旧显示自己的号
  const parentRows: Array<{ trackingNo: string; packageCount: number | null; _count: { containerItems: number } }> =
    await db.shipment.findMany({
      where: { companyId, parentTrackingNo: null, trackingNo: { in: parents } },
      select: { trackingNo: true, packageCount: true, _count: { select: { containerItems: true } } },
    });
  // 子单只取原单号、自己数（一页几百票，子单一般一票一张；不用分组计数，查询写法越简单越不容易出岔子）
  const childRows: Array<{ parentTrackingNo: string | null }> =
    await db.shipment.findMany({
      where: { companyId, parentTrackingNo: { in: parents } },
      select: { parentTrackingNo: true },
    });

  const countByParent = new Map<string, number>();
  for (const row of childRows) {
    if (row.parentTrackingNo) countByParent.set(row.parentTrackingNo, (countByParent.get(row.parentTrackingNo) ?? 0) + 1);
  }
  for (const p of parentRows) {
    out.set(p.trackingNo, {
      parentTrackingNo: p.trackingNo,
      parentPackageCount: p.packageCount ?? null,
      parentInContainer: (p._count?.containerItems ?? 0) > 0,
      childCount: countByParent.get(p.trackingNo) ?? 0,
    });
  }
  return out;
}

/** 给一批运单（原单、子单混着也行）算显示号。返回「运单号 → 显示号」；运单号全局唯一，拿它当钥匙 */
export async function loadDisplayTrackingNos(
  db: any,
  companyId: string,
  rows: Iterable<ShipmentNoRow>,
): Promise<Map<string, string>> {
  const list = [...rows];
  const families = await loadDisplayFamilies(db, companyId, list.map((r) => r.parentTrackingNo));
  const out = new Map<string, string>();
  for (const r of list) out.set(r.trackingNo, displayNoFrom(families, r));
  return out;
}

/** 已经查好家底时，按单号取显示号；查不到就照旧用自己的号 */
export function displayNoFrom(
  families: Map<string, DisplayNoFamily>,
  row: ShipmentNoRow,
): string {
  return displayTrackingNoOf(row, row.parentTrackingNo ? families.get(row.parentTrackingNo) : null);
}
