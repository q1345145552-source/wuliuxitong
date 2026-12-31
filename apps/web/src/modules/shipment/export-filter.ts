/**
 * 运单筛选条件的**唯一一份判断逻辑**（2026-09-23）。
 *
 * 老板 2026-09-23：导出不能只让选日期，「还要拥有那些搜索、筛选应该有的条件」。
 * 做法是给导出弹窗一套自己的条件（打开时把列表上已经筛好的带进去，可以改）。
 * 那样就有两个地方要按同一套条件筛数据：**列表**和**导出**。
 * 所以把判断抽到这里，两边都调它 —— 免得以后改了列表忘了改导出，两边口径悄悄跑偏（CLAUDE.md #20）。
 *
 * ⚠️ 管理员端和员工端的数据形状不一样（到仓日期、国内单号、加收金额三处口径不同），
 *    所以「怎么把一行数据摊成可比的字符串」放在各自的 `*FilterRow` 里，判断本身共用一份。
 *    抽这份时是照着两个页面原来的写法逐条搬的，没有改判断口径 —— 改这里等于同时改列表和导出。
 *    唯一统一掉的小差别：条件里前后的空格一律先去掉再比（员工端本来就去，管理员端原来不去）。
 */
import { productNamesLabel } from "../../../../../packages/shared-types/product-names";
import { shipmentStatusZh } from "./shipment-status";
import { totalPackageCountOf, totalVolumeOf, totalWeightOf } from "./ShipmentTableGrid";
import { beijingDate } from "../shared/beijing-date";

/**
 * 件数 / 重量 / 体积按列表和导出上**显示的整票数**比（2026-09-28 分支审查）。
 * 列表那几列和导出用的是 totalPackageCountOf / totalWeightOf / totalVolumeOf（整票），这里原来比的是父单剩余量 ——
 * 拆过柜的单，按表上看到的「100」去筛反而筛不到，要填「30」才出来。拿不到整票数的老数据照旧退回原字段。
 */
function totalText(total: number | null, fallback: number | string | null | undefined): string {
  if (total != null) return String(total);
  return fallback == null ? "" : String(fallback);
}
type TotalsCarrier = {
  products?: ProductLike[] | null; packageCount?: number | string | null; weightKg?: number | string | null; volumeM3?: number | string | null;
  totalPackageCount?: number | null; totalWeightKg?: number | null; totalVolumeM3?: number | null;
};
function displayTotals(item: TotalsCarrier): { packageCount: string; weightKg: string; volumeM3: string } {
  const it = item as any;
  return {
    packageCount: totalText(totalPackageCountOf(it), item.packageCount),
    weightKg: totalText(totalWeightOf(it), item.weightKg),
    volumeM3: totalText(totalVolumeOf(it), item.volumeM3),
  };
}

/** 筛选条件（跟 ShipmentSearch 那个表单一一对应，全是字符串，空串 = 不限制） */
export interface ShipmentFilterValue {
  trackingNo: string;
  domesticTrackingNo: string;
  /** 「唛头 / 客户名」那一格：唛头和名字都能搜 */
  clientName: string;
  warehouseId: string;
  batchNo: string;
  itemName: string;
  packageCount: string;
  productQuantity: string;
  weightKg: string;
  volumeM3: string;
  arrivedAtFrom: string;
  arrivedAtTo: string;
  logisticsStatus: string;
  containerNo: string;
  transportMode: string;
  receiverAddress: string;
  shipDateFrom: string;
  shipDateTo: string;
  receivableAmount: string;
  statusRaw: string;
}

/** 一行数据摊平成可比的字符串（大小写不敏感的几项这里已经转成小写） */
export interface ShipmentFilterRow {
  trackingNo: string;
  /**
   * 这票货的子单号，都已转小写（2026-12-26 客户那一行起；2026-12-30 员工、管理员那两行也给）：「运单号」输 -1 也要能找到原单那一行。
   * 不给就跟原来一样只比原单号
   */
  childTrackingNos?: string[];
  domesticTrackingNo: string;
  clientName: string;
  warehouseId: string;
  batchNo: string;
  itemName: string;
  packageCount: string;
  productQuantity: string;
  weightKg: string;
  volumeM3: string;
  /** 「到仓日期」那一格比的值（管理员端没有到仓日期时退到建单日期，跟原来一样） */
  arrivedAt: string;
  /** 中文状态名（下拉里选的就是中文） */
  logisticsStatus: string;
  containerNo: string;
  transportMode: string;
  receiverAddress: string;
  /** 「发货日期」那一格比的值：库里就是 ship_date，导出的「到仓日期」列用的也是它 */
  shipDate: string;
  receivableAmount: string;
  statusRaw: string;
}

export const EMPTY_SHIPMENT_FILTER: ShipmentFilterValue = {
  trackingNo: "", domesticTrackingNo: "", clientName: "", warehouseId: "", batchNo: "",
  itemName: "", packageCount: "", productQuantity: "", weightKg: "", volumeM3: "",
  arrivedAtFrom: "", arrivedAtTo: "", logisticsStatus: "", containerNo: "", transportMode: "",
  receiverAddress: "", shipDateFrom: "", shipDateTo: "", receivableAmount: "", statusRaw: "",
};

const lower = (value: unknown): string => String(value ?? "").trim().toLowerCase();
const text = (value: unknown): string => String(value ?? "").trim();

/* 「已设 N 个条件」由弹窗组件 ExportConditionFields 自己数（它知道哪些下拉的「全部」不算条件），
   这里不再另写一份计数函数，免得两边口径对不上。 */

/** 两组日期合成一组时用：起始取**晚**的那个（交集），空的那个忽略 */
export function mergeDateFrom(a: string | undefined, b: string | undefined): string {
  const x = text(a); const y = text(b);
  if (!x || !y) return x || y;
  return x > y ? x : y;
}

/** 两组日期合成一组时用：截止取**早**的那个（交集），空的那个忽略 */
export function mergeDateTo(a: string | undefined, b: string | undefined): string {
  const x = text(a); const y = text(b);
  if (!x || !y) return x || y;
  return x < y ? x : y;
}

/** 日期范围填反了（起始晚于截止）—— 两对日期任意一对反了都算 */
export function shipmentFilterDateInvalid(value: ShipmentFilterValue): boolean {
  const bad = (from: string, to: string) => Boolean(from && to && from > to);
  return bad(value.arrivedAtFrom, value.arrivedAtTo) || bad(value.shipDateFrom, value.shipDateTo);
}

/**
 * 一行数据符不符合筛选条件。**判断顺序和口径跟两个页面原来的写法一致**：
 * 文本类是「包含」（不分大小写）、仓库和状态和运输方式是「完全相等」、日期是字符串比大小。
 */
export function matchesShipmentFilter(row: ShipmentFilterRow, s: ShipmentFilterValue): boolean {
  const has = (v: string) => v.trim() !== "";
  if (has(s.trackingNo)) {
    const kw = lower(s.trackingNo);
    // 子单号也认（2026-12-26 客户那一行起；2026-12-30 第二批员工、管理员那两行也给）
    const childHit = (row.childTrackingNos ?? []).some((no) => no.includes(kw));
    if (!row.trackingNo.includes(kw) && !childHit) return false;
  }
  if (has(s.domesticTrackingNo) && !row.domesticTrackingNo.includes(lower(s.domesticTrackingNo))) return false;
  if (has(s.clientName) && !row.clientName.includes(lower(s.clientName))) return false;
  if (has(s.warehouseId) && row.warehouseId !== lower(s.warehouseId)) return false;
  if (has(s.batchNo) && !row.batchNo.includes(lower(s.batchNo))) return false;
  if (has(s.itemName) && !row.itemName.includes(lower(s.itemName))) return false;
  if (has(s.packageCount) && !row.packageCount.includes(text(s.packageCount))) return false;
  if (has(s.productQuantity) && !row.productQuantity.includes(text(s.productQuantity))) return false;
  if (has(s.weightKg) && !row.weightKg.includes(text(s.weightKg))) return false;
  if (has(s.volumeM3) && !row.volumeM3.includes(text(s.volumeM3))) return false;
  if (has(s.arrivedAtFrom) && row.arrivedAt < text(s.arrivedAtFrom)) return false;
  if (has(s.arrivedAtTo) && row.arrivedAt > text(s.arrivedAtTo)) return false;
  if (has(s.logisticsStatus) && row.logisticsStatus !== text(s.logisticsStatus)) return false;
  if (has(s.containerNo) && !row.containerNo.includes(lower(s.containerNo))) return false;
  if (has(s.transportMode) && row.transportMode !== text(s.transportMode)) return false;
  if (has(s.receiverAddress) && !row.receiverAddress.includes(lower(s.receiverAddress))) return false;
  if (has(s.shipDateFrom) && row.shipDate < text(s.shipDateFrom)) return false;
  if (has(s.shipDateTo) && row.shipDate > text(s.shipDateTo)) return false;
  if (has(s.receivableAmount) && !row.receivableAmount.includes(text(s.receivableAmount))) return false;
  if (has(s.statusRaw) && !row.statusRaw.includes(lower(s.statusRaw))) return false;
  return true;
}

type ProductLike = { itemName?: string | null; sortOrder?: number | null; domesticTrackingNo?: string | null };

/**
 * 管理员端「到仓日期」（列表、手机列表、详情、筛选共用这一份）：没填到仓日期就退到建单日期（管理员端原来的写法）。
 * ⚠️ 「待入库」的单例外，没填就是空（2026-10-08 模拟数据测试）：到货通知转待入库时可以不填到仓日期，
 *    建单日期是「转待入库那天」不是货到仓那天 —— 原来超管显示成转单那天，员工端 / 代理端 / 超管导出都是「—」，
 *    按到仓日期筛也筛错。返回空串，页面显示「—」。
 */
export function adminArrivedDate(item: { shipDate?: string | null; createdAt?: string | null; currentStatus?: string | null }): string {
  if (item.shipDate) return item.shipDate;
  if (item.currentStatus === "pendingInbound") return "";
  return beijingDate(item.createdAt);
}

/** 管理员端「运单管理」一行（/admin/orders 的形状） */
export function adminOrderFilterRow(item: {
  trackingNo?: string | null; domesticTrackingNo?: string | null; clientName?: string | null; clientId?: string | null;
  warehouseId?: string | null; batchNo?: string | null; itemName?: string | null; products?: ProductLike[] | null;
  packageCount?: number | string | null; productQuantity?: number | string | null;
  weightKg?: number | string | null; volumeM3?: number | string | null;
  totalPackageCount?: number | null; totalWeightKg?: number | null; totalVolumeM3?: number | null;
  shipDate?: string | null; createdAt?: string | null; currentStatus?: string | null;
  containerNo?: string | null; transportMode?: string | null; receiverAddressTh?: string | null;
  receivableAmountCny?: number | null;
  /** 名下子单号（2026-12-30 没分柜不显示 -1 第二批，后台下发，只用来搜） */
  childTrackingNos?: string[] | null;
}): ShipmentFilterRow {
  return {
    trackingNo: lower(item.trackingNo),
    // 名下子单号：输 -1 也能找到原单这一行（2026-12-30 第二批，同客户那一行；后台 /admin/orders 下发，只用来搜）
    childTrackingNos: (item.childTrackingNos ?? []).map((no) => lower(no)).filter((no) => no !== ""),
    /* 产品行上的国内单号也要能搜到（2026-10-18 Codex / dsh 第 1 轮）：导出现在带上了产品行的号，
       按这些号筛不出来的话，搜得到的员工 / 客户端和搜不到的超管端对不上。写法同员工 / 客户那两份 */
    domesticTrackingNo: (
      (item.domesticTrackingNo ?? "") + " " + (item.products?.map((p) => p.domesticTrackingNo ?? "").join(" ") ?? "")
    ).toLowerCase(),
    clientName: `${item.clientName ?? ""} ${item.clientId ?? ""}`.toLowerCase(),
    warehouseId: lower(item.warehouseId),
    batchNo: lower(item.batchNo),
    // 按品名搜要认**全部产品名**（2026-09-11）：itemName 只存了第一个产品名
    itemName: `${productNamesLabel(item.products ?? undefined, item.itemName ?? "")} ${item.itemName ?? ""}`.toLowerCase(),
    // 件数 / 重量 / 体积：按表上显示的整票数比（见上面 displayTotals）
    ...displayTotals(item),
    productQuantity: item.productQuantity == null ? "" : String(item.productQuantity),
    // 管理员端原来的写法：没有到仓日期就退到建单日期（待入库的除外，见 adminArrivedDate）
    arrivedAt: adminArrivedDate(item),
    logisticsStatus: shipmentStatusZh(item.currentStatus ?? undefined),
    // 「柜号」筛选主要比 batchNo：收货 / 建单填的柜号存这个字段；原来只比 shipments.containerNo（线上 0 条），
    // 员工按柜号搜永远搜不到（2026-09-28 审查修复 #9）。containerNo 也一起比：超管编辑里「装柜号」那一格写的是它，
    // 不带上的话那一格填的号就再也搜不到了
    containerNo: lower([item.batchNo, item.containerNo].filter(Boolean).join(" ")),
    transportMode: text(item.transportMode),
    receiverAddress: lower(item.receiverAddressTh),
    shipDate: (item.shipDate ?? "").slice(0, 10),
    receivableAmount: item.receivableAmountCny != null ? String(item.receivableAmountCny) : "",
    statusRaw: lower(item.currentStatus),
  };
}

/** 员工端「运单管理」一行（/staff/shipments 的形状） */
export function staffShipmentFilterRow(item: {
  trackingNo?: string | null; domesticTrackingNo?: string | null; clientName?: string | null; clientId?: string | null;
  warehouseId?: string | null; batchNo?: string | null; itemName?: string | null; products?: ProductLike[] | null;
  packageCount?: number | string | null; productQuantity?: number | string | null;
  weightKg?: number | string | null; volumeM3?: number | string | null;
  totalPackageCount?: number | null; totalWeightKg?: number | null; totalVolumeM3?: number | null;
  arrivedAt?: string | null; shipDate?: string | null; currentStatus?: string | null;
  containerNo?: string | null; transportMode?: string | null; receiverAddressTh?: string | null;
  receivableAmountCny?: number | null;
  /** 名下子单号（2026-12-30 没分柜不显示 -1 第二批，后台下发，只用来搜） */
  childTrackingNos?: string[] | null;
}): ShipmentFilterRow {
  return {
    trackingNo: lower(item.trackingNo),
    // 名下子单号：输 -1 也能找到原单这一行（2026-12-30 第二批，同客户那一行；后台 /staff/shipments 下发，只用来搜）
    childTrackingNos: (item.childTrackingNos ?? []).map((no) => lower(no)).filter((no) => no !== ""),
    // 员工端原来的写法：产品行上的国内单号也要能搜到
    domesticTrackingNo: (
      (item.domesticTrackingNo ?? "") + (item.products?.map((p) => p.domesticTrackingNo ?? "").join(" ") ?? "")
    ).toLowerCase(),
    clientName: `${item.clientName ?? ""} ${item.clientId ?? ""}`.toLowerCase(),
    warehouseId: lower(item.warehouseId),
    batchNo: lower(item.batchNo),
    itemName: `${productNamesLabel(item.products ?? undefined, item.itemName ?? "")} ${item.itemName ?? ""}`.toLowerCase(),
    // 件数 / 重量 / 体积：按表上显示的整票数比（见上面 displayTotals）
    ...displayTotals(item),
    productQuantity: item.productQuantity == null ? "" : String(item.productQuantity),
    arrivedAt: item.arrivedAt ? item.arrivedAt.slice(0, 10) : "",
    logisticsStatus: shipmentStatusZh(item.currentStatus ?? undefined),
    // 「柜号」筛选主要比 batchNo：收货 / 建单填的柜号存这个字段；原来只比 shipments.containerNo（线上 0 条），
    // 员工按柜号搜永远搜不到（2026-09-28 审查修复 #9）。containerNo 也一起比：超管编辑里「装柜号」那一格写的是它，
    // 不带上的话那一格填的号就再也搜不到了
    containerNo: lower([item.batchNo, item.containerNo].filter(Boolean).join(" ")),
    transportMode: text(item.transportMode),
    receiverAddress: lower(item.receiverAddressTh),
    shipDate: (item.shipDate ?? "").trim().slice(0, 10),
    // 员工端原来的写法：加收金额按两位小数比（列表里显示的就是两位）
    receivableAmount: item.receivableAmountCny == null ? "" : item.receivableAmountCny.toFixed(2),
    statusRaw: lower(item.currentStatus),
  };
}

/**
 * 客户端「我的运单查询」一行（/client/orders 的形状）。
 * 客户能看的字段少，另外两点不一样：
 *   · 状态名用客户那套说法（`CLIENT_STATUS_ZH_OVERRIDES`，比如「已签收」在客户端叫别的）；
 *   · 客户列表原来那组日期筛的是**建单日期**，所以这里 `arrivedAt` 放建单日期、`shipDate` 放到仓日期，
 *     弹窗里两组日期就各管各的（老板 2026-09-23 定：导出按到仓日期，建单日期放「更多条件」）。
 */
export function clientOrderFilterRow(
  item: {
    trackingNo?: string | null; childTrackingNos?: string[] | null; domesticTrackingNo?: string | null; itemName?: string | null; products?: ProductLike[] | null;
    warehouseId?: string | null; packageCount?: number | string | null; productQuantity?: number | string | null;
    weightKg?: number | string | null; volumeM3?: number | string | null;
    shipDate?: string | null; createdAt?: string | null; currentStatus?: string | null;
    transportMode?: string | null;
  },
  statusOverrides?: Record<string, string>,
): ShipmentFilterRow {
  return {
    trackingNo: lower(item.trackingNo),
    // 子单号只用来搜（2026-12-26）：客户手上有旧推送、旧签收单里的 -1
    childTrackingNos: (item.childTrackingNos ?? []).map((no) => lower(no)).filter((no) => no !== ""),
    // 客户列表原来就连产品行上的国内单号一起搜
    domesticTrackingNo: (
      (item.domesticTrackingNo ?? "") + (item.products?.map((p) => p.domesticTrackingNo ?? "").join(" ") ?? "")
    ).toLowerCase(),
    clientName: "",
    warehouseId: lower(item.warehouseId),
    batchNo: "",
    itemName: `${productNamesLabel(item.products ?? undefined, item.itemName ?? "")} ${item.itemName ?? ""}`.toLowerCase(),
    packageCount: item.packageCount == null ? "" : String(item.packageCount),
    productQuantity: item.productQuantity == null ? "" : String(item.productQuantity),
    weightKg: item.weightKg == null ? "" : String(item.weightKg),
    volumeM3: item.volumeM3 == null ? "" : String(item.volumeM3),
    // 建单日期按北京时间那一天（2026-12-11 老板「改吧」）：原来取 createdAt（接口给的是 toISOString() 带 Z 的 UTC 时刻）的前 10 位，北京时间 08:00 前建的单
    // 算成前一天，跟页面查询区（client/page.tsx 用 beijingDate）对不上 —— 先按建单日期查、再点导出，表里会多几张或少几张
    arrivedAt: beijingDate(item.createdAt),
    logisticsStatus: shipmentStatusZh(item.currentStatus ?? undefined, statusOverrides),
    containerNo: "",
    transportMode: text(item.transportMode),
    receiverAddress: "",
    shipDate: (item.shipDate ?? "").slice(0, 10),
    receivableAmount: "",
    statusRaw: lower(item.currentStatus),
  };
}
