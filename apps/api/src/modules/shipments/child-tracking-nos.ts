/**
 * 运单管理（员工 / 管理员）搜 -1 用的子单号（2026-12-30 没分柜不显示 -1 第二批）。
 *
 * 单独一个文件：display-tracking-no.ts 只放「显示哪个号」那一句家底查询（测试钉住了那个文件里只有一句，见 test-child-no-display B2），
 * 这里是另一件事 —— 只用来搜，不决定显示。
 */

/**
 * 运单管理（员工 / 管理员）每票带上它名下的子单号：只用来搜（2026-12-30 第二批），页面上不显示。
 * 员工照柜子派送清单、轨迹里看到的 -1 号来搜，要能找到原单那一行。
 * 跟客户端 /client/orders 同一个口径：同一公司、跟原单同一张订单的子单才算（挂错订单的脏子单不带）；按单号排。
 * 只认 parentTrackingNo 字段，不按「-数字」猜。一页一句查完。
 */
export async function loadChildTrackingNosByParent(
  db: any,
  companyId: string,
  parents: Iterable<{ trackingNo: string; orderId?: string | null }>,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const orderOf = new Map<string, string | null>();
  for (const p of parents) {
    if (typeof p.trackingNo === "string" && p.trackingNo.length > 0) orderOf.set(p.trackingNo, p.orderId ?? null);
  }
  if (orderOf.size === 0) return out;
  const rows: Array<{ trackingNo: string; parentTrackingNo: string | null; orderId: string | null }> = await db.shipment.findMany({
    where: { companyId, parentTrackingNo: { in: [...orderOf.keys()] } },
    select: { trackingNo: true, parentTrackingNo: true, orderId: true },
    orderBy: { trackingNo: "asc" },
  });
  for (const row of rows) {
    const parentNo = row.parentTrackingNo;
    if (!parentNo) continue;
    const parentOrderId = orderOf.get(parentNo);
    if (!parentOrderId || row.orderId !== parentOrderId) continue;
    const list = out.get(parentNo) ?? [];
    list.push(row.trackingNo);
    out.set(parentNo, list);
  }
  return out;
}
