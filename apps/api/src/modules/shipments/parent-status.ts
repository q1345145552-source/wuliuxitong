import {
  ORIGIN_TRANSFER_STATUSES,
  PENDING_STATUSES,
  SHIPMENT_STATUS_FLOW,
  SHIPMENT_STATUS_FLOW_LAND,
} from "../../../../../packages/shared-types/shipment-status";

/**
 * 一组子单里，**走得最慢的那个状态**（2026-08-25 从 syncParentStatusFromChildren 抽出来）。
 *
 * 抽出来是因为现在有两个地方要用同一条规则：
 *   ① 父单状态推算（本文件的 syncParentStatusFromChildren）
 *   ② AI 汇总时把父子合并成「一票货」，要决定这票货算什么状态（ai-service.ts）
 * 两边各写一份，早晚会出现「运单列表说已到仓、AI 说已签收」这种自己打自己脸的事。
 *
 * ⚠️ 海运 23 步、陆运 17 步是两套流程，必须按 transportMode 取对应那条线来比快慢
 *（交接文档红线 2.12：海运是海运，陆运是陆运，不许串）。
 *
 * ⚠️ 「不参与比较」的只有**退回**和**取消** —— 这两种是货不会再往前走了，
 *    拿它们当「最慢」会把整票钉死。只有当全部子单都是这种状态时才用它。
 *
 * ⚠️ **`exception`（异常）要参与比较。** 早期版本把整个 SHIPMENT_EXCEPTION_STATUSES
 *    一起排除，连异常也排掉了 —— 一个子单出异常、其他子单已签收时，
 *    整票会显示「已签收」，等于把问题藏起来。异常不在流程表里，会落进下面的
 *    「未知状态」分支被当成最慢的，于是整票跟着显示异常，这正是想要的效果。
 *
 * @returns 最慢的那个状态；传进来是空数组时返回 null
 */
export function pickSlowestStatus(
  statuses: string[],
  transportMode: string | null | undefined,
): string | null {
  if (statuses.length === 0) return null;

  const flow: string[] = compareFlowOf(transportMode);

  const dead = new Set<string>(["returned", "cancelled"]);
  const alive = statuses.filter((s) => !dead.has(s));

  // 全部都已退回/取消：按固定优先级选，不能取第 0 个 ——
  // 传进来的顺序没有保证，同时存在退回和取消时结果会随数据库返回顺序变化。
  // 退回优先于取消：货真的退回来了，比「单子作废」更需要被看见。
  if (alive.length === 0) {
    return statuses.includes("returned") ? "returned" : "cancelled";
  }

  // 取流程上最靠前的那个 = 走得最慢的那个。
  // 流程表里查不到的状态（历史脏数据、异常）按「最慢」处理：
  // 宁可显示得保守，也不要谎报已送达。
  let slowest = alive[0];
  let slowestIdx = Number.MAX_SAFE_INTEGER;
  for (const s of alive) {
    const idx = flow.indexOf(s);
    const rank = idx === -1 ? -1 : idx;
    if (rank < slowestIdx) {
      slowestIdx = rank;
      slowest = s;
    }
  }
  return slowest;
}

/**
 * 比快慢用的流程（2026-12-27 Codex 审查第 3 轮）。海运照 SHIPMENT_STATUS_FLOW（里面有「预约派送」）。
 * 陆运的 SHIPMENT_STATUS_FLOW_LAND 里**没有「预约派送」**（陆运页面那条进度不画这一步），可尾端派送照样会把陆运货改成预约派送 ——
 * 按陆运表查不到，原来会被当成「最慢」（原单跟着显示预约派送，其实还有子单在泰国仓），改箱数时也会被当成「没往前走过」不退回。
 * 这里把它排在「已到泰国仓」和「派送中」之间（跟推柜子那边 LASTMILE_RANK 一个先后）。**只用来比快慢**，不改页面上画的流程。
 * 线上陆运货预约派送的 0 张（12-27 只读查过）。
 */
const LAND_COMPARE_FLOW: string[] = (() => {
  const flow = [...SHIPMENT_STATUS_FLOW_LAND] as string[];
  if (!flow.includes("deliveryBooked")) flow.splice(flow.indexOf("outForDelivery"), 0, "deliveryBooked");
  return flow;
})();
function compareFlowOf(transportMode: string | null | undefined): string[] {
  return transportMode === "land" ? LAND_COMPARE_FLOW : (SHIPMENT_STATUS_FLOW as string[]);
}

/**
 * 按**全部子单**重新推算父单状态并落库（2026-08-22 新增）。
 *
 * ## 为什么要有这个函数
 *
 * 分柜之后，父单状态原来是「哪个子单最后被操作，就用它的状态覆盖父单」——
 * 等于**任何一个子单签收，整张父单立刻变成「已签收」**。
 * 2026-08-22 生产实测：7 张父单显示「已签收」，但子单还在「已到仓」或「预约派送」。
 * 客户在订单列表看到「已签收」，点开轨迹却看到货还在仓库 —— **这是客户直接看得到的错误**。
 *
 * ## 规则：跟着走得最慢的那个子单
 *
 * 客户问的是「我的货到哪了」，只要还有一件没到，整票就不算到。所以取所有子单里
 * 在流程上**走得最靠前（最慢）**的那个状态。全部子单都签收了，父单才签收。
 *
 * ⚠️ 海运 23 步、陆运 17 步是两套流程，必须按父单的 transportMode 取对应那条线来比快慢
 *（交接文档红线 2.12：海运是海运，陆运是陆运，不许串）。
 *
 * ⚠️ 已取消 / 退回的子单**不参与**比较 —— 它们不会再往前走了，
 *    拿它们当「最慢」会把父单永远钉死。只有当全部子单都是这种状态时才用它。
 *
 * ⚠️ 必须在事务里调用，并且传 tx；父单和子单要在同一个事务里读写，
 *    否则并发装柜/签收会互相覆盖。
 *
 * @returns 父单最终的状态；没有子单或找不到父单时返回 null（调用方无需处理）
 */
export async function syncParentStatusFromChildren(
  tx: any,
  parentTrackingNo: string,
  companyId: string,
): Promise<string | null> {
  /**
   * ⚠️ 第一件事就是**锁住父单这一行**，锁到之后再读父单和子单。
   *
   * 不加锁会漏更新：同一票货的两个子单在不同柜子里，两个柜子同时推进时——
   *   事务A 改子单1=已签收，读到子单2 还是「已到仓」（B 尚未提交）→ 算出父单=已到仓
   *   事务B 改子单2=已签收，读到子单1 还是「已到仓」（A 尚未提交）→ 算出父单=已到仓
   *   两个都提交后，两个子单都已签收，**父单却停在「已到仓」**。
   * 生产实测：33 张父单有多个子单，且全部横跨至少两个柜子，触发条件真实存在。
   *
   * 锁放在函数内部而不是让调用方各自加 —— 六个调用点里原来只有分柜那一处加了锁，
   * 靠调用方自觉一定会漏。
   */
  await tx.$queryRaw`
    SELECT id FROM shipments
    WHERE tracking_no = ${parentTrackingNo} AND company_id = ${companyId}
    FOR UPDATE
  `;

  const parent = await tx.shipment.findFirst({
    where: { trackingNo: parentTrackingNo, companyId },
    select: { id: true, orderId: true, currentStatus: true, transportMode: true, packageCount: true },
  });
  if (!parent) return null;

  /**
   * ⚠️ 父单自己还留着货时，**不要动它的状态**。
   *
   * 分柜是「从父单拆一部分出去」，拆完父单件数会相应减少。
   * 生产实测（2026-08-22）：849 张分柜父单里 **846 张自己已经 0 件**，
   * 货全在子单上 —— 这时候父单状态只是个汇总，该跟着最慢的子单走。
   * 但还有 **3 张父单自己留着货**（如 YW0001342 父单 71 件 + 子单 30 件）。
   * 那种情况下父单的状态是**它自己那批货**的真实状态，
   * 拿子单去覆盖它，等于把已经送到客户手上的货改回「在仓库」—— 那是把对的改错。
   *
   * 所以只在「父单自己没货了」时才接管它的状态。
   * ⚠️ 代价：父单还有货、同时某个子单卡住时，父单不会自动反映子单的落后。
   *    这 3 张目前父子状态是一致的，暂时没有影响；真出现分歧要单独跟用户确认口径。
   */
  if ((parent.packageCount ?? 0) > 0) return parent.currentStatus;

  const children = await tx.shipment.findMany({
    where: { parentTrackingNo, companyId },
    select: { currentStatus: true },
  });
  if (children.length === 0) return null;

  /**
   * 「不参与比较」的只有**退回**和**取消** —— 这两种是货不会再往前走了。
   *
   * ⚠️ 这里原来是把整个 SHIPMENT_EXCEPTION_STATUSES 展开，连 `exception`（异常）
   * 也一起排除掉了。那是错的：一个子单出了异常、其他子单已签收时，
   * 父单会**无视异常的那一票**直接显示「已签收」，等于把问题藏起来。
   * exception 要参与比较，而且它不在流程表里，会走下面的「未知状态」分支
   * 被当成最慢的 —— 父单跟着显示异常，这正是想要的效果。
   */
  /* 原单没记海运陆运就看订单（2026-12-27 Codex / dsh 审查第 2 轮）：老陆运单原单这一格空着时，原来按海运流程比，
     陆运才有的「过境越南」之类在海运表里查不到、被当成最慢，原单会被写成比最慢子单还靠前的状态。列表、轨迹、装柜都是这么兜底的。线上原单这一格 0 张空着。
     订单只在原单没记时才去读（第 3 轮：推柜子一次几百张原单，别每张都多读一次） */
  const slowest = pickSlowestStatus(
    children.map((c: any) => c.currentStatus),
    parent.transportMode ?? (await orderTransportMode(tx, parent.orderId)),
  );
  if (slowest === null) return null;

  if (slowest !== parent.currentStatus) {
    await tx.shipment.update({
      where: { id: parent.id },
      data: { currentStatus: slowest, updatedAt: new Date() },
    });
  }
  return slowest;
}

/** resyncParentStatusAfterPieceEdit 的参数（单独写成类型：签名里别出现大括号 —— scripts/test-lock-order.ts 第 12 项按名字找函数体，参数里的大括号会被当成函数体） */
export type PieceEditArgs = {
  parentTrackingNo: string;
  companyId: string;
  /** 这次改之前原单剩几箱（锁里读的）；null 按 0 算，跟 syncParentStatusFromChildren 一样 */
  beforePackageCount: number | null | undefined;
  /** 这次写进去的原单剩几箱；没改箱数就是 undefined */
  afterPackageCount: number | null | undefined;
};

/**
 * 改了原单「还剩几箱」以后，原单状态跟着重算（2026-12-27，计划书 #1；老板「改吧，不推送」）。
 *
 * ## 来由
 * 员工 / 管理员改整票箱数（编辑运单、旧编辑框、预报单收货）只改了原单剩几箱，没像装柜、卸柜那样重算原单状态：
 *   - 4 箱整票装柜 → 卸下 1 箱（卸柜把原单退回「已入库」）→ 编辑把整票改成 3 箱：货全在柜里，原单却一直是「已入库」，
 *     客户看到「已入库（部分已装柜）」；没分柜合成一页以后，连 -1 那一页的「已装柜」都看不到了（12-27 本机演练撞见）。
 *   - 反过来 4 箱全装了、后来改成 5 箱：原单还有 1 箱在国内仓，状态却一直跟着子单是「已装柜」。
 *
 * ## 规矩（照装柜 / 卸柜现成的口径）
 *   ① 这次改完原单 0 箱（原来不是 0）、名下有子单 → 跟着走得最慢的子单（syncParentStatusFromChildren，装柜那条路同一个函数）。
 *   ② 这次原单从 0 箱变成有货、名下有子单 → 跟卸柜一样退回「已入库」：只退「货已经往前走过」的（流程上排在已入库后面的，
 *      装柜、发运、到泰国仓、派送、签收这些）；还在国内仓的（已创建 / 待入库 / 已入库 / 暂缓装柜，PENDING_STATUSES，
 *      跟全量卸柜「在仓不动」一个口径 —— dsh 审查第 1 轮）不用退。流程按原单的海运 / 陆运取，原单没记就看订单（dsh 审查第 1 轮）。
 *      **只改状态、不写轨迹、不推送**（老板 12-27「不推送」：这是员工改数字，货没真的动；推送、通知都是看轨迹记录发的，不写就不会发）。
 *   ③ 别的情况一律不动：箱数没变、没有子单、原单本来就有货（那时状态是它自己那批货的，见上面 syncParentStatusFromChildren 的说明）、
 *      **原单自己上过派送单**（跟卸柜一样碰到原单派送单就停手；9-17 老板说「不动」的那 10 票都是派送单开在原单上，也就碰不到）、
 *      **原单是异常 / 退回 / 取消 / 待入库 / 转出**（两个方向都不碰：不把问题藏起来、不把终止的单救活 —— dsh 审查第 1 轮）、
 *      **家里有挂错订单的子单**（历史脏数据，线上 0 张；不然原单会跟着不属于它的子单走 —— Codex 审查第 2 轮）。
 *   「改完剩几箱」以锁里读到的为准，「改之前」由调用方在锁里读好传进来（dsh 审查第 2 轮）。
 *
 * 锁：第一件事锁住这张原单、不管这次有没有变化（Codex 审查第 1、2 轮：函数自己锁，以后哪个调用方忘了先锁也不会读到旧状态；三处调用方都已经锁过，
 *    同一个事务里再锁一次不用等）。跟 syncParentStatusFromChildren 一样只读子单、不给子单加锁，锁的先后不变。
 *    登记在 scripts/test-lock-order.ts 的 LOCK_HELPERS 里。
 * 返回做了什么（给测试用）。
 */
export async function resyncParentStatusAfterPieceEdit(
  tx: any,
  args: PieceEditArgs,
): Promise<"synced" | "reverted" | "none"> {
  const { parentTrackingNo, companyId } = args;
  // 第一件事锁住这张原单，不管这次有没有变化（Codex 审查第 2 轮：登记成「调用它就锁了 shipments」，实现得跟登记一致）。三处调用方都已锁过，同一个事务里再锁一次不用等
  await tx.$queryRaw`
    SELECT id FROM shipments
    WHERE tracking_no = ${parentTrackingNo} AND company_id = ${companyId}
    FOR UPDATE
  `;
  // 没传「改完剩几箱」= 这次没改箱数；传了 null 也照样往下（箱数以锁里读到的为准，null 按 0 —— dsh 审查第 3 轮）
  if (args.afterPackageCount === undefined) return "none";
  const parent = await tx.shipment.findFirst({
    where: { trackingNo: parentTrackingNo, companyId, parentTrackingNo: null },
    select: { id: true, orderId: true, currentStatus: true, transportMode: true, packageCount: true },
  });
  if (!parent) return "none";
  const before = args.beforePackageCount ?? 0;
  // 改完剩几箱以锁里读到的为准（dsh 审查第 2 轮：调用方刚写进去的就是它；以后哪个调用方传了锁外的旧值也不会判反）
  const after = parent.packageCount ?? 0;
  if (before === after) return "none";
  if (RESYNC_UNTOUCHABLE.has(parent.currentStatus)) return "none";
  const children: Array<{ orderId: string }> = await tx.shipment.findMany({ where: { parentTrackingNo, companyId }, select: { orderId: true } });
  if (children.length === 0) return "none";
  // 家里有挂错订单的子单（历史脏数据，线上 0 张）：不动 —— 不然原单会跟着一张不属于它的子单走（Codex 审查第 2 轮；跟显示号规矩④一个意思）
  if (children.some((c) => c.orderId !== parent.orderId)) return "none";
  // 原单自己上过派送单（派送中、已签收都算）：不碰，跟卸柜碰到原单派送单就停手一个口径
  const onLastmile = await tx.adminLastmileOrder.count({ where: { shipmentId: parent.id, companyId } });
  if (onLastmile > 0) return "none";
  if (after === 0) {
    await syncParentStatusFromChildren(tx, parentTrackingNo, companyId);
    return "synced";
  }
  if (before === 0 && movedPastWarehouse(parent.currentStatus, parent.transportMode ?? (await orderTransportMode(tx, parent.orderId)))) {
    await tx.shipment.update({
      where: { id: parent.id },
      data: { currentStatus: "inWarehouseCN", updatedAt: new Date() },
    });
    return "reverted";
  }
  return "none";
}

/** 原单没记海运陆运时看订单的（列表、轨迹、装柜都是这么兜底的）；只在用得上时才读 */
async function orderTransportMode(tx: any, orderId: string): Promise<string | null> {
  const order = await tx.order.findFirst({ where: { id: orderId }, select: { transportMode: true } });
  return order?.transportMode ?? null;
}

/** 两个方向都不碰的原单状态：异常（不把问题藏起来）、退回 / 取消（不把终止的单救活）、待入库、转出（这些单不该在这里被改状态） */
const RESYNC_UNTOUCHABLE = new Set<string>(["exception", "returned", "cancelled", "pendingInbound", ...ORIGIN_TRANSFER_STATUSES]);

/**
 * 「货已经往前走过」：不在国内仓（PENDING_STATUSES：已创建 / 待入库 / 已入库 / 暂缓装柜 / 转出待定），
 * 并且在这票货自己那条流程（海运 / 陆运）上排在「已入库」后面。查不到的状态（异常、退回、取消、串了流程的）一律不算。
 */
function movedPastWarehouse(status: string, transportMode: string | null | undefined): boolean {
  if ((PENDING_STATUSES as string[]).includes(status)) return false;
  const flow = compareFlowOf(transportMode); // 陆运也认「预约派送」（Codex 第 3 轮）
  const idx = flow.indexOf(status);
  return idx > flow.indexOf("inWarehouseCN");
}
