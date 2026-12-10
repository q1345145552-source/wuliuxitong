import { findPrealertMatches, type PrealertMatch } from "../arrival-notices/routes";
import { productNamesLabel } from "../../../../../packages/shared-types/product-names";

export class StaffOrderPrealertConflict extends Error {
  constructor(public readonly matches: Array<PrealertMatch & { itemName: string }>) {
    super("国内快递单号已有客户预报单，本次没有建单。请刷新页面后核对提醒，或到「预报单审核」确认收货。");
  }
}

/** 与到货通知共用比对规则；确认只针对员工已经看到的预报单，新撞上的仍需提醒。 */
export async function assertStaffOrderPrealerts(
  db: Parameters<typeof findPrealertMatches>[0],
  companyId: string,
  domesticTrackingNos: ReadonlyArray<string | null>,
  acknowledgedPrealertIds: unknown,
): Promise<void> {
  const matches = (await findPrealertMatches(db, companyId, [{ id: "create", domesticTrackingNos }])).get("create") ?? [];
  const acknowledged = new Set(Array.isArray(acknowledgedPrealertIds)
    ? acknowledgedPrealertIds.filter((v): v is string => typeof v === "string") : []);
  if (!matches.some(m => !acknowledged.has(m.orderId))) return;
  const orders = await db.order.findMany({
    where: { companyId, id: { in: matches.map(m => m.orderId) } },
    select: { id: true, itemName: true, products: { where: { companyId }, select: { itemName: true, sortOrder: true } } },
  });
  const names = new Map(orders.map(o => [o.id, productNamesLabel(o.products, o.itemName)]));
  throw new StaffOrderPrealertConflict(matches.map(m => ({ ...m, itemName: names.get(m.orderId) ?? "" })));
}
