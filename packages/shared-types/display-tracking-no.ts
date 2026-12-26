/**
 * 子单对外显示哪个号（2026-12-26）。
 *
 * 来由：6-13 起装柜一律拆子单，整票装进一个柜也会拆出「原单号-1」。老板：「不应该只有分柜的才有-1这种吗？」
 * 定的做法（方案一）：系统里照旧记 -1，只改给人看的号。老数据一个字不改，显示时现算。
 *
 * 规矩全系统只写这一份：后台算好下发 `displayTrackingNo`，各端显示时只认这个字段，别在页面里自己再算一遍。
 *
 * 子单显示原单号，下面三条要同时成立：
 *   ① 原单名下只有这一张子单（退回 / 取消的子单也算一张）；
 *   ② 原单自己 0 件 —— 件数没记（null）不算 0，宁可照旧显示 -1；
 *   ③ 原单自己不在任何柜里（6 月以前有过「原单直接进柜」的老样子，那时柜里已经是原单号，子单再显示原单号就重了）。
 * 不满足就照旧显示子单自己的号（-1、-2）。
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
  /** 原单名下一共几张子单（不分状态） */
  childCount: number;
};

/** 这一家是不是「没分柜」：一张子单、整票都在里面。是的话这张子单对外就当原单看 */
export function isWholeSingleChildFamily(family: DisplayNoFamily | null | undefined): boolean {
  if (!family) return false;
  return family.childCount === 1 && family.parentPackageCount === 0 && !family.parentInContainer;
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
  return isWholeSingleChildFamily(family) ? parentNo : shipment.trackingNo;
}
