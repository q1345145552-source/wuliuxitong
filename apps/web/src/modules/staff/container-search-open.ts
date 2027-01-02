/**
 * 装柜管理点「搜索」以后，右边该开哪个柜（2027-01-02 老板「改成搜完自动打开搜出来的柜子」）。
 *
 * 原来搜索只换左边的列表，右边还开着搜索前的那个柜：老板搜一个 31 票、12 个客户的海运柜，
 * 右边开的却是另一个只装了 1 票的柜，点「按客户导出派送单」只看到 1 个客户。
 *
 * - 开着的柜还在搜出来的结果里 → 不换（返回 null）
 * - 不在 → 换成结果里的第一个
 * - 一个都没搜到 → 收起来（返回 ""），免得右边还挂着一个跟这次搜索不相干的柜
 * - 本来就没开柜、也没搜到 → 不用动（null）
 *
 * 只管员工点「搜索」那一下；有变化时悄悄重拉、建柜 / 删柜后的刷新都不走这里（不替员工换柜）。
 */
export function pickContainerAfterSearch(openId: string, resultIds: readonly string[]): string | null {
  if (openId && resultIds.includes(openId)) return null;
  const next = resultIds[0] ?? "";
  return next === openId ? null : next;
}
