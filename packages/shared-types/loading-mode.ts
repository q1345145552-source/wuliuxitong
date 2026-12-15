import type { TransportMode } from "./entities";

type Mode = string | null | undefined;

export function isLoadingMode(mode: Mode): mode is TransportMode {
  return mode === "sea" || mode === "land";
}

export function loadingModeName(mode: Mode): string {
  return mode === "sea" ? "海运" : mode === "land" ? "陆运" : "未标注";
}

/** 只比较明确登记的方式。旧柜的流程默认值不能当成装柜许可。 */
export function loadingModeProblem(container: Mode, shipment: Mode): string | null {
  if (!isLoadingMode(container)) return "请先为本柜选择海运或陆运";
  if (!isLoadingMode(shipment)) return "运单未标注运输方式，请先补齐";
  if (container !== shipment) return loadingModeName(shipment) + "运单不能装入" + loadingModeName(container) + "柜";
  return null;
}

/** 从装柜、暂缓或已封柜直接跳步，也要检查；不冻结已在途的历史柜。 */
export function requiresLoadingCheck(status: string): boolean {
  return status === "LOADING" || status === "HOLD_LOADING" || status === "SEALED";
}
