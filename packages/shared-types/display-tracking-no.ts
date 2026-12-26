/**
 * 子单对外显示哪个号（2026-12-26）。
 *
 * 来由：6-13 起装柜一律拆子单，整票装进一个柜也会拆出「原单号-1」。老板：「不应该只有分柜的才有-1这种吗？」
 * 定的做法（方案一）：系统里照旧记 -1，只改给人看的号。老数据一个字不改，显示时现算。
 *
 * 规矩全系统只写这一份：后台算好下发 `displayTrackingNo`，各端显示时只认这个字段，别在页面里自己再算一遍。
 *
 * 子单显示原单号，下面五条要同时成立：
 *   ① 原单名下只有这一张子单（退回 / 取消的子单也算一张）；
 *   ② 原单自己 0 件 —— 件数没记（null）不算 0，宁可照旧显示 -1；
 *   ③ 原单自己不在任何柜里（6 月以前有过「原单直接进柜」的老样子，那时柜里已经是原单号，子单再显示原单号就重了）——
 *      有装柜记录、或者旧的「柜号」那一格填了，都算在柜里；
 *   ④ 这张子单跟原单是同一张订单（2026-12-26 Codex / dsh 审查第 1 轮）：历史脏数据里有子单记着别的客户的原单号、
 *      却挂在自己订单上 —— 不加这条，就会把别的客户的原单号显示给他；
 *   ⑤ 这张子单下面没有再拆子单（多级，线上没有；审查第 1 轮）：不然中间那层会被显示成最上面的原单号。
 * 不满足就照旧显示子单自己的号（-1、-2）：宁可多显示一个 -1，也不显示错。
 *
 * ⚠️ 认父子只看 `parentTrackingNo` 字段，**绝不按「-数字」后缀去猜**：线上有不少原单号本身就以「-数字」结尾
 *    （JL20260701-3053 这种），按后缀猜会把原单当子单、把子单截错。
 * ⚠️ 只给人看。装柜、卸柜、派送、推状态、对接拆派仓 / 财务系统2 / 海外仓财务，照旧认子单自己的 id / trackingNo。
 */

/** 一张原单的「家底」：判断它的子单显示哪个号要用到的全部信息 */
export type DisplayNoFamily = {
  /** 原单的单号 */
  parentTrackingNo: string;
  /** 原单自己还剩几件；null = 没记 */
  parentPackageCount: number | null;
  /** 原单自己有没有装柜记录 */
  parentInContainer: boolean;
  /** 原单所在的订单；子单得跟它同一张订单才算这一家 */
  parentOrderId: string | null;
  /** 原单名下一共几张子单（不分状态、不分订单） */
  childCount: number;
  /** 原单名下正好一张子单时，那张子单的样子；没有、或者不止一张，就是 null */
  onlyChild: { trackingNo: string; orderId: string | null; hasChildren: boolean } | null;
};

/** 这一家是不是「没分柜」：一张合格的子单、整票都在里面（上面五条）。是的话那张子单对外就当原单看 */
export function isWholeSingleChildFamily(family: DisplayNoFamily | null | undefined): boolean {
  if (!family) return false;
  const only = family.onlyChild;
  return family.childCount === 1 && only !== null
    && family.parentPackageCount === 0 && !family.parentInContainer
    && !!family.parentOrderId && only.orderId === family.parentOrderId
    && !only.hasChildren;
}

/**
 * 一张运单对外显示的号。
 * - 原单（没有 parentTrackingNo）：就是它自己的号。
 * - 子单：这一家「没分柜」就显示原单号，否则显示自己的号。
 * - 家底查不到、或者家底不是它这一家的：照旧显示自己的号（宁可多显示一个 -1，也不显示错）。
 */
export function displayTrackingNoOf(
  shipment: { trackingNo: string; parentTrackingNo?: string | null },
  family: DisplayNoFamily | null | undefined,
): string {
  const parentNo = shipment.parentTrackingNo;
  if (!parentNo) return shipment.trackingNo;
  if (!family || family.parentTrackingNo !== parentNo) return shipment.trackingNo;
  // 只有原单名下唯一那张、而且合格的子单，才显示原单号
  return isWholeSingleChildFamily(family) && family.onlyChild?.trackingNo === shipment.trackingNo ? parentNo : shipment.trackingNo;
}
