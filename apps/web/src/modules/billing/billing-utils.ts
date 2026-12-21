/**
 * 金额显示。
 * 原来这里还有个 calcOrderAmountCny（物流系统自己按「客户价格管理」的单价算运费），2026-06-24 起没人调用；
 * 运费一直是财务系统算的，2026-12-21 老板「还是去掉吧，省得以后误导了」，跟「客户价格管理」一起删了。
 */
export function formatCny(amount: number | null | undefined): string {
  if (typeof amount !== "number" || Number.isNaN(amount)) return "-";
  return `¥${amount.toFixed(2)}`;
}

