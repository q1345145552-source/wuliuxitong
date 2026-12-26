"use client";


import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { validateProductRows, packageCountForPayload, unnamedFilledRowIssue } from "../../modules/orders/productRowGuard";
import EmptyStateCard from "../../modules/layout/EmptyStateCard";
import SearchingState from "../../modules/layout/SearchingState";
import Toast from "../../modules/layout/Toast";
// 2026-08-31 收尾清理：formatCny 引入了但全文件没用过（历史遗留死 import），删掉
import { sendAiMessage } from "../../services/ai-client";
import { useCurrentSessionBrand } from "../../modules/branding/useWorkbenchBrand";
import ClientWebBanner from "../../modules/client-banner/ClientWebBanner";
import { productDim, volumeM3FromDimensionsCm, formatVolumeM3String, formatBeijingTimeShort, transportModeLabel, warehouseLabelFromId } from "../../modules/staff/utils";
import ShipmentDetailBody from "../../modules/shipment/ShipmentDetailBody";
import { domesticNosLabel, productNamesLabel } from "../../../../../packages/shared-types/product-names";
import { prealertApprovalZh, prealertStatusTag } from "../../modules/orders/prealert-status";
import { CARGO_TYPES, CARGO_TYPE_ZH, cargoTypeLabel as cargoTypeLabelOf, strictestCargoType } from "../../../../../packages/shared-types/cargo-type";
import {
  fetchClientAddresses,
  createClientPrealert,
  fetchClientPrealerts,
  // 预报单创建即已发货，不再需要确认发货
  // 2026-08-31（条目48）：deleteClientPrealert / updateClientPrealert 不再引入 ——
  // 它们只被那个没有任何入口的「编辑预报单」死弹窗用到，弹窗已删。
  fetchClientOrders,
  fetchClientWalletOverview,
  fetchClientShipmentOverview,
  uploadStaffOrderProductImage,
  fetchShipmentImages,
  type ClientAddressItem,
  type OrderItem,
  type OrderProductImageItem,
  type StaffShipmentOverview,
} from "../../services/business-api";
import { createQueryGate, createRequestGate } from "../../modules/shared/request-gate";
import { openShipmentTrack } from "../../modules/shipment/ShipmentTrackModal";
import ShipmentStatusGroups, { SHIPMENT_GROUP_OPTIONS, type ShipmentGroupFilter } from "../../modules/shipment/ShipmentStatusGroups";
import ShipmentExportPanel from "../../modules/shipment/ShipmentExportPanel";
import ExportConditionFields, { type ExportFieldDef } from "../../modules/shipment/ExportConditionFields";
import { EMPTY_SHIPMENT_FILTER, clientOrderFilterRow, matchesShipmentFilter, shipmentFilterDateInvalid, type ShipmentFilterValue } from "../../modules/shipment/export-filter";
import { ShipmentOverviewStrip } from "../../modules/shipment/ShipmentOverviewStrip";
import DetailModal from "../../modules/layout/DetailModal";
import { shipmentStatusWithPartialZh, shipmentStatusZh, CLIENT_STATUS_ZH_OVERRIDES, SHIPMENT_STATUS_FILTER_OPTIONS } from "../../modules/shipment/shipment-status";
import { CLIENT_STATUS_GROUP_ZH } from "../../../../../packages/shared-types/shipment-status";
import {
  GridColgroup,
  ProductDetailCell,
  gridThStyle,
  gridTdStyle,
  knownPackageCount,
  packageCountText,
  totalVolumeOf,
  totalWeightOf,
} from "../../modules/shipment/ShipmentTableGrid";
import FclInquiryPanel from "../../components/client/FclInquiryPanel";
import { beijingDate, beijingToday } from "../../modules/shared/beijing-date";
import { nextAutoTotals, orderDimsVolume, productRowTotals } from "../../modules/orders/auto-totals";
import { useLiveRefresh } from "../../modules/realtime/useRealtime";
import { useIsPhone } from "../../modules/layout/useIsPhone";
import ShipmentPhoneList from "../../modules/shipment/ShipmentPhoneList";
import { compareWaybillsByArrival } from "../../modules/shipment/waybill-sort";
import { photoTypeIssue } from "../../modules/arrival-notice/photo-upload";
import { createYieldGuard } from "../../modules/realtime/yield-guard";

/** 运输方式标签：只有 sea / land 才画彩色标签；到货通知转「待入库」时还没定（库里是空串）显示「—」（2026-10-08 审查 F04） */
function transportTag(mode: string | null | undefined) {
  if (mode !== "sea" && mode !== "land") return "—";
  return <span className={mode === "sea" ? "tag tag-sea" : "tag tag-land"}>{transportModeLabel(mode)}</span>;
}

const initialSearch = {
  batchNo: "",
  arrivedDateFrom: "",
  arrivedDateTo: "",
  domesticTrackingNo: "",
  status: "",
  transportMode: "",
  warehouseId: "",
};

// 「运单号」框：原单号或它的子单号包含输入的就算（2026-12-26：客户手上有旧推送、旧签收单里的 -1，输进来要能找到原单那一行）
function orderTrackingNoMatches(item: OrderItem, keyword: string) {
  const kw = keyword.toLowerCase();
  return [item.trackingNo, ...(item.childTrackingNos ?? [])].some((no) => (no ?? "").toLowerCase().includes(kw));
}

// 手动查询与实时更新使用同一份筛选，不能拿没提交的输入或整组结果覆盖当前查询。
function filterQueryOrders(baseOrders: OrderItem[], search: typeof initialSearch) {
  return baseOrders
    .filter((item) => !search.batchNo || orderTrackingNoMatches(item, search.batchNo))
    .filter((item) => {
      const d = beijingDate(item.createdAt); // 按北京时间的日子比（2026-09-29）
      if (search.arrivedDateFrom && d < search.arrivedDateFrom) return false;
      if (search.arrivedDateTo && d > search.arrivedDateTo) return false;
      return true;
    })
    .filter((item) => {
      if (!search.domesticTrackingNo) return true;
      const kw = search.domesticTrackingNo.toLowerCase();
      if ((item.domesticTrackingNo ?? "").toLowerCase().includes(kw)) return true;
      // 同时搜索产品行的国内单号
      return (item.products ?? []).some((p: any) => (p.domesticTrackingNo ?? "").toLowerCase().includes(kw));
    })
    // 2026-08-31（条目18）：先把英文状态码翻成客户看到的中文再比对。
    // 原来拿下拉值和英文码硬比，客户照着列表抄「已开船」永远查出 0 条。
    .filter((item) => !search.status || shipmentStatusZh(item.currentStatus, CLIENT_STATUS_ZH_OVERRIDES) === search.status)
    .filter((item) => !search.transportMode || item.transportMode === search.transportMode)
    .filter((item) => !search.warehouseId || item.warehouseId === search.warehouseId);
}

const warehouseOptions = [
  { id: "wh_yiwu_01", label: "义乌仓" },
  { id: "wh_guangzhou_01", label: "广州仓" },
  { id: "wh_dongguan_01", label: "东莞仓" },
  { id: "wh_shenzhen_01", label: "深圳仓" },
];

const warehouseAddressMap: Record<string, string> = {
  wh_yiwu_01: "浙江省金华市义乌市北苑街道 xx 路 88 号（义乌仓）",
  wh_guangzhou_01: "广东省广州市白云区石井街道 xx 物流园 16 栋（广州仓）",
  wh_dongguan_01: "广东省东莞市虎门镇 xx 工业区 9 号（东莞仓）",
  wh_shenzhen_01: "（深圳仓地址待补充）",
};


const CLIENT_SECTION_IDS = ["client-main", "client-query", "client-prealert", "client-fcl"] as const;
/* ORDER_TIMELINE（装柜→开船→到港→清关→放行→到仓→派送→签收 八格进度条）
   2026-08-13 删除。它和 buildOrderTimeline / normalizeTimelineStatus 一起，
   **从来没有被渲染到页面上过** —— 三者互相调用，但没有任何 JSX 用到它们。
   已在浏览器里确认：客户端页面上找不到这条进度条。
   客户真正看到的是运单列表那一列状态，和「物流轨迹」弹窗，两处都走
   shipmentStatusZh，新加的环节都有中文。 */

/* 2026-08-31（条目18）：客户端「状态」筛选下拉的选项。
   复用员工端/管理员端那份从流程表自动生成的清单（加状态自动跟上），
   只有一处口径差异：客户端把 delivered 叫「已签收」，员工端叫「派送完成」，
   所以这里把那一个标签换掉，其余原样。比对逻辑见 runOrderQuery。 */
const clientStatusFilterOptions: string[] = SHIPMENT_STATUS_FILTER_OPTIONS.map((label) =>
  label === shipmentStatusZh("delivered") ? shipmentStatusZh("delivered", CLIENT_STATUS_ZH_OVERRIDES) : label,
);

/* 2026-08-31（条目48）删掉 PrealertPrintButton（连同它专用的
   VALID_PACKAGE_UNITS / VALID_TRANSPORT_MODES 两个常量和 openPrintLabel /
   openPrintPrealert 两个 import）：2026-06-28 预报单列表改成表格样式时，
   「编辑」「删除」「打印预报单」三个按钮一起被删了，这个组件从那天起
   没有任何地方渲染过。全文件 grep 过只剩定义没有使用。 */


// ── localStorage 运单缓存 ──
const ORDERS_CACHE_PREFIX = "xt_orders_";
function getOrdersCacheKey(): string {
  try {
    const raw = localStorage.getItem("auth_session_v1");
    if (raw) { const session = JSON.parse(raw); if (session.userId) return ORDERS_CACHE_PREFIX + session.userId; }
  } catch { /* ignore */ }
  return ORDERS_CACHE_PREFIX + "unknown";
}
function loadOrdersFromCache(): OrderItem[] | null {
  try { const raw = localStorage.getItem(getOrdersCacheKey()); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function saveOrdersToCache(orders: OrderItem[]) {
  try { localStorage.setItem(getOrdersCacheKey(), JSON.stringify(orders)); } catch { /* quota */ }
}

/* 客户端运单列表的列宽。排版规则见 modules/shipment/ShipmentTableGrid.tsx。
   ⚠️ 第 5~6 个必须和 CLIENT_DETAIL_COL_WIDTHS 完全一致（2026-12-10 物流状态后面加了「到仓日期」100，原来是第 4~5 个）。 */
const CLIENT_DETAIL_COL_WIDTHS = [200, 160] as const;
const CLIENT_COL_WIDTHS = [110, 140, 120, 100, ...CLIENT_DETAIL_COL_WIDTHS, 100, 100, 80, 80, 150, 160] as const;
const CLIENT_TABLE_MIN_WIDTH = CLIENT_COL_WIDTHS.reduce((a, b) => a + b, 0);
/** 弹性列＝「备注」（表头第 11 个） */
const CLIENT_FLEX_COL_INDEX = 10;

/** 运单查询没成功的原因：断网 / 连不上时浏览器给的是英文「Failed to fetch」（运单列表走 fetchAllPages，不走 apiRequest 的中文兜底），换成中文（2026-12-25） */
function orderQueryFailReason(error: unknown): string {
  // 报错原因是空的也得有一句（不然 orderQueryError 是空串，列表那块一直「查询中」，dsh 第 2 轮）
  return error instanceof TypeError ? "网络连接异常，请检查网络后重试" : (error instanceof Error && error.message.trim()) || "查询失败";
}

export default function ClientHomePage() {
  const [loading, setLoading] = useState(false);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [toast, setToast] = useState("");
  const [copyNotice, setCopyNotice] = useState("");
  const [prealertSubmitting, setPrealertSubmitting] = useState(false);
  const prealertSubmitInFlight = useRef(false);
  // 异常筛选由共享服务按当前状态计算，不改变物流阶段或请求竞态门闩。
  const [queryMode, setQueryMode] = useState<ShipmentGroupFilter | null>("all");
  const [queriedOrders, setQueriedOrders] = useState<OrderItem[]>([]);
  /* 列表显示的先后（2026-12-10，老板：「今天有客户反馈查询运单的时间很乱」「把管理员的改动逻辑同步到客户端」）：
     后台按录入先后给（最老的在第 1 页），这里用员工 / 管理员「运单管理」11-23 起同一份排法重排 ——
     到仓日期新的在上 → 同一天后录入的在上 → 运单号兜底（modules/shipment/waybill-sort.ts）。
     排的是表格「到仓日期」那一列显示的 shipDate；没填的排最后。在显示这一步排，写 queriedOrders 的几个入口（挂载兜底、
     切分组、查询、10 秒轮询、缓存）都不用各改一遍。 */
  const sortedOrders = useMemo(() => [...queriedOrders].sort(compareWaybillsByArrival), [queriedOrders]);
  const [hasQueried, setHasQueried] = useState(false);
  /* 最近一次运单查询没成功（2026-12-25 Codex 审查第 1 轮）：原来失败了只在顶上提示一句，列表那块一直写「查询中」（一次都没查到过）、
     或者摆着上一次的「无匹配订单」/ 上一次的结果，跟这次的条件对不上。客户点查询 / 切分组时清掉；任何一次查回来用上了也清掉 */
  const [orderQueryError, setOrderQueryError] = useState("");
  /* 2026-09-01 竞态全扫（Codex 复核缺口②）：「运单列表」唯一的门闩（见 modules/shared/request-gate.ts）。
     所有会写 queriedOrders 的入口 —— 挂载兜底、changeQueryMode、runOrderQuery、10 秒轮询 ——
     共用这一个：任何入口出发都领新号，晚到的旧响应（连同它的报错、它的 loading 收尾）一律作废。
     光比分组不够：同分组下「带条件查询」和「清空条件」两份请求分组一样，只有号能分出先后；
     queryModeRef 的分组比对保留当第二道防线。 */
  const orderListGate = useRef(createRequestGate()).current;
  /* 主页那份运单（订单状态分布、在途那几样数）两处拉：下单后的整页刷新、实时推送的悄悄重拉。晚回来的旧快照不许盖新的
     （2026-10-18 小修审查第 1 轮：刚建的单又消失）。成功回来的只要不比已显示的旧就用（request-gate 用法三） */
  const dashboardOrdersGate = useRef(createQueryGate<null>()).current;
  /* 后台刷新给客户自己点的查询让路（2026-10-18 全系统审查 D-P2-7，yield-guard.ts）：「执行查询」「切分组」还在路上时，
     10 秒轮询 / 实时推送那次先不发 —— 原来它一发就领新号把客户那次作废，自己再悄悄失败，客户点的那一下就白点了。
     客户那次回来以后再补发一次 */
  const orderListYield = useRef(createYieldGuard()).current;
  const [prealerts, setPrealerts] = useState<OrderItem[]>([]);
  const [dashboardOrders, setDashboardOrders] = useState<OrderItem[]>([]);
  const [prealertSearch, setPrealertSearch] = useState("");
  const [showCreateModal, setShowCreateModal] = useState(false);
  /* 2026-08-31（条目48）：删掉 editingPrealert 状态和文件末尾那个「编辑预报单」弹窗。
     2026-06-28 起页面上就没有任何按钮能打开它（「编辑」按钮当时随列表改版一起删了），
     留着这段死代码会误导后来人以为客户能自己改预报单。
     客户要不要恢复自助编辑，等老板拍板后再把按钮和弹窗一起加回来。 */
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string }  |  null>(null);

  const [pageSize, setPageSize] = useState(50);
  const [currentPage, setCurrentPage] = useState(1);
  /* 2026-08-31（条目47）：预报单改成后端翻页。原来前端悄悄 .slice(0, pageSize)
     砍到前 50 条、不给翻页按钮，预报单多的老客户会以为旧单被删了。
     两处预报单列表（首页一份、侧边栏「预报单」页一份）共用这套页码和总数。 */
  const [prealertPage, setPrealertPage] = useState(1);
  const [prealertTotal, setPrealertTotal] = useState(0);
  /* 2026-08-31（条目47收尾）：预报单搜索池。改成后端翻页后，搜索框一度只能筛当前页——
     比改造前「一次拿全再筛」还退步。搜索词非空时一次拉前 500 条（后端上限就是 500）放这里本地筛；
     null = 没在搜索或还没拉到，列表走正常翻页。 */
  const [prealertSearchPool, setPrealertSearchPool] = useState<OrderItem[] | null>(null);
  /* 2026-09-01 竞态全扫：预报单区两道门闩（见 modules/shared/request-gate.ts）。
     翻页列表一道、搜索池一道 —— 两份独立的数据上下文，各自领号，互不作废。 */
  const prealertListGate = useRef(createRequestGate()).current;
  const prealertPoolGate = useRef(createRequestGate()).current;

  /* 「我的运单查询」顶部那排数字。拉不到就整排不显示 ——
     宁可不显示，也不能显示一个假的 0 让客户以为「没有在途的」。 */
  const [shipmentOverview, setShipmentOverview] = useState<StaffShipmentOverview | null>(null);
  /* 2026-09-29（老板选 A）：原来只在打开页面时拉一次 —— 下面的运单列表 10 秒自己刷新，这排数字却一直不动，两边对不上。
     现在跟列表一起拉：切到「运单查询」、10 秒轮询、执行查询、切分组都顺带拉它。
     拉不到就保留上一次的数（第一次都没拉到就整排不显示，理由同上）；领号验号，慢的旧请求不许盖新的。 */
  const shipmentOverviewGate = useRef(createRequestGate()).current;
  /** 最新那一份还没回来。10 秒轮询看到它就跳过这一轮：不然接口一直慢时，每一份都会被下一轮作废，数字永远出不来 */
  const shipmentOverviewPending = useRef(false);
  const loadShipmentOverview = async () => {
    const ticket = shipmentOverviewGate.begin();
    shipmentOverviewPending.current = true;
    try {
      const data = await fetchClientShipmentOverview();
      if (shipmentOverviewGate.isCurrent(ticket)) setShipmentOverview(data);
    } catch {
      /* 保留上一次的数 */
    } finally {
      if (shipmentOverviewGate.isCurrent(ticket)) shipmentOverviewPending.current = false;
    }
  };
  const [openLogisticsByOrder, setOpenLogisticsByOrder] = useState<Record<string, boolean>>({});
  const [openDetailsByOrder, setOpenDetailsByOrder] = useState<Record<string, boolean>>({});
  /* 手机排版（2026-10-05 老板拍板「1a」）：运单列表一单一块；查询区运单号那一格常驻（8-11 定的「查询框不藏」），
     其余条件收进「更多条件」 */
  const isPhone = useIsPhone();
  const [phoneMoreFilters, setPhoneMoreFilters] = useState(false);
  const [detailImagesCache, setDetailImagesCache] = useState<Record<string, OrderProductImageItem[]>>({});
  const [search, setSearch] = useState(initialSearch);
  const [appliedSearch, setAppliedSearch] = useState(initialSearch);
  /* 「导出 Excel」（2026-09-23 老板：客户端也要能导，模版跟管理员那套一样、去掉柜号）。
     弹窗有自己的一套条件，打开时把上面查询区已经填的带进来，可以改、可以清空。 */
  const [exportFilter, setExportFilter] = useState<ShipmentFilterValue>(EMPTY_SHIPMENT_FILTER);
  const [exportGroup, setExportGroup] = useState<ShipmentGroupFilter>("all");
  const [exporting, setExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState("");
  const exportInFlight = useRef(false);
  const prefillExportFilter = () => {
    setExportFeedback("");
    setExportGroup(queryMode ?? "all");
    setExportFilter({
      ...EMPTY_SHIPMENT_FILTER,
      trackingNo: search.batchNo,
      domesticTrackingNo: search.domesticTrackingNo,
      logisticsStatus: search.status,
      transportMode: search.transportMode,
      warehouseId: search.warehouseId,
      // 查询区那组日期筛的是**建单日期**，对应弹窗「更多条件」里的建单日期；导出主用的是到仓日期
      arrivedAtFrom: search.arrivedDateFrom,
      arrivedAtTo: search.arrivedDateTo,
    });
  };
  const exportFieldValues: Record<string, string> = { ...exportFilter, group: exportGroup };
  const onExportFieldChange = (key: string, next: string) => {
    setExportFeedback("");
    if (key === "group") { setExportGroup(next as ShipmentGroupFilter); return; }
    setExportFilter((prev) => ({ ...prev, [key]: next }));
  };
  const exportDateInvalid = shipmentFilterDateInvalid(exportFilter);
  const exportCommonFields: ExportFieldDef[] = [
    { key: "group", label: "运单分组", type: "select", options: SHIPMENT_GROUP_OPTIONS },
    { key: "shipDateFrom", label: "到仓开始日期", type: "date" },
    { key: "shipDateTo", label: "到仓截止日期", type: "date" },
    { key: "logisticsStatus", label: "物流状态", type: "select", options: [{ value: "", label: "全部" }, ...clientStatusFilterOptions.map((v) => ({ value: v, label: v }))] },
    { key: "transportMode", label: "运输方式", type: "select", options: [{ value: "", label: "全部" }, { value: "sea", label: "海运" }, { value: "land", label: "陆运" }] },
    { key: "warehouseId", label: "仓库", type: "select", options: [{ value: "", label: "全部" }, ...warehouseOptions.map((w) => ({ value: w.id, label: w.label }))] },
    { key: "trackingNo", label: "运单号", type: "text", placeholder: "支持部分匹配" },
  ];
  const exportMoreFields: ExportFieldDef[] = [
    { key: "domesticTrackingNo", label: "国内快递单号", type: "text" },
    { key: "itemName", label: "品名", type: "text" },
    { key: "arrivedAtFrom", label: "建单开始日期", type: "date" },
    { key: "arrivedAtTo", label: "建单截止日期", type: "date" },
  ];
  /** 导出：重新拉一次自己的全部运单，按弹窗条件筛完写成 Excel（列跟管理员那套一样，去掉柜号） */
  const exportMyOrders = async () => {
    // 分组跟上面那排页签是同一套：选了哪个分组就按哪个分组拉（跟列表一个口径，2026-09-23 复核补）
    const all = await fetchClientOrders(exportGroup === "all" ? undefined : { statusGroup: exportGroup });
    // 跟页面上的运单列表同一个先后（2026-12-11 老板「改到仓日期」）：到仓日期新的在上 → 同一天后录入的在上 → 运单号兜底，没填的在最后。
    // 接口给的是录入先后（最早的在前）；员工 / 管理员的导出本来就跟着各自排好的列表走
    const matched = all
      .filter((item) => matchesShipmentFilter(clientOrderFilterRow(item as any, CLIENT_STATUS_ZH_OVERRIDES), exportFilter))
      .sort(compareWaybillsByArrival);
    if (matched.length === 0) { setExportFeedback("没有符合这些条件的运单。"); return; }
    const XLSX = await import("xlsx");
    const rows = matched.map((o: any) => ({
      运单号: o.trackingNo ?? "-",
      唛头: o.clientId ?? "-",
      品名: productNamesLabel(o.products, o.itemName) || "-",
      货型: cargoTypeLabelOf((o.products ?? []).map((p: any) => p.cargoType), o.cargoType),
      运输方式: transportModeLabel(o.transportMode),
      // 多款产品的号在产品行上，只拿整票那个会漏（2026-10-18 全系统审查第一档第 1 条）
      国内单号: domesticNosLabel(o.products, o.domesticTrackingNo) || "-",
      // ⚠️ 没有「柜号」这一列：客户不能看到柜号（老板 2026-08-07 定，代理端导出也是这么做的）
      // received 也要翻（2026-09-28 分支审查）：已收货的单 9-27 修复后进了这个列表，原来导出这一列写英文 received
      审批状态: prealertApprovalZh(o.approvalStatus, "-"),
      产品数量: o.productQuantity ?? "-", 包裹数量: knownPackageCount(o.packageCount) ?? "-",
      // 导出跟列表那两列用同一对函数（2026-09-28 审查修复 #10，四个导出一起对齐）。
      // 客户端接口的 weightKg/volumeM3 本来就是订单整票；差别只在订单上没填总重/总方的老单 ——
      // 列表显示父子单合计，导出原来是「-」
      重量: totalWeightOf(o) ?? "-", 体积: totalVolumeOf(o) ?? "-",
      长cm: productDim(o.products, "lengthCm"), 宽cm: productDim(o.products, "widthCm"), 高cm: productDim(o.products, "heightCm"),
      到仓日期: o.shipDate ?? "-",
      物流状态: shipmentStatusZh(o.currentStatus, CLIENT_STATUS_ZH_OVERRIDES),
      状态组: o.statusGroup ? (CLIENT_STATUS_GROUP_ZH[o.statusGroup as keyof typeof CLIENT_STATUS_GROUP_ZH] ?? o.statusGroup) : "-",
      // 北京时间「2026-12-02 12:10」（2026-12-02 老板「要」：原来原样写接口时间串，比北京时间慢 8 小时；四个端一起改）
      创建时间: formatBeijingTimeShort(o.createdAt, "-"), 更新时间: formatBeijingTimeShort(o.updatedAt, "-"),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "我的运单");
    XLSX.writeFile(wb, `我的运单_${beijingToday()}.xlsx`);
    setExportFeedback(`已导出 ${rows.length} 条`);
  };
  const handleExport = async () => {
    if (exportInFlight.current || exportDateInvalid) return;
    exportInFlight.current = true;
    setExporting(true);
    setExportFeedback("");
    try {
      await exportMyOrders();
    } catch (error) {
      setExportFeedback(`导出失败：${error instanceof Error ? error.message : "请稍后重试"}`);
    } finally {
      exportInFlight.current = false;
      setExporting(false);
    }
  };
  /* 导出面板在两个地方用：有结果时在结果区工具条里，查询结果为 0 时在「无匹配订单」下面。
     写成一份变量，免得以后改一边忘一边（2026-09-23 复核补）。 */
  const exportPanel = (
    <ShipmentExportPanel onOpen={prefillExportFilter}>
      <div className="shipment-export" role="group" aria-label="导出 Excel">
        <ExportConditionFields
          value={exportFieldValues}
          onChange={onExportFieldChange}
          common={exportCommonFields}
          more={exportMoreFields}
          onClear={() => { setExportFeedback(""); setExportGroup("all"); setExportFilter(EMPTY_SHIPMENT_FILTER); }}
          hint="按上面的条件导出（打开弹窗时从查询条件带过来的，可以改）。导的是你全部运单里符合条件的那些，不受翻页影响。"
        />
        <button type="button" className="workbench-button" disabled={exporting || exportDateInvalid} aria-describedby="client-export-note" onClick={() => void handleExport()}>{exporting ? "导出中…" : "导出 Excel"}</button>
        <span className="shipment-export-note" id="client-export-note">导出的表跟运单列表同一套内容</span>
      </div>
      {exportDateInvalid && <p className="shipment-export-error" role="alert">起始日期晚于截止日期，请调整日期范围。</p>}
      <p role="status" aria-live="polite" aria-atomic="true" style={{ margin: exportFeedback ? "12px 0 0" : 0, fontSize: 13 }}>{exportFeedback}</p>
    </ShipmentExportPanel>
  );
  // 代理的客户不给 AI（3.6 / 5.7，后端统一闸也挡着 /client/ai）。还没查到品牌时照旧显示，接口会 403
  const sessionBrand = useCurrentSessionBrand();
  const hideAi = Boolean(sessionBrand);
  const [aiQuestion, setAiQuestion] = useState("");
  const [aiAnswer, setAiAnswer] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [form, setForm] = useState({
    warehouseId: "",
    itemName: "",
    packageCount: "",
    packageUnit: "box" as "bag"  |  "box",
    lengthCm: "",
    widthCm: "",
    heightCm: "",
    trackingNo: "",
    weightKg: "",
    volumeM3: "",
    domesticTrackingNo: "",
    transportMode: "" as ""  |  "sea"  |  "land",
    // 货型（2026-09-11 老板拍板：客户自己报）。以前客户端整条线没有这一项、
    // 代码写死 normal，客户报的商检货进系统一律是普货。
    cargoType: "normal",
    receiverNameTh: "",
    receiverPhoneTh: "",
    receiverAddressTh: "",
  });
  const [formProducts, setFormProducts] = useState<Array<{
    itemName: string; packageCount: string; lengthCm: string; widthCm: string; heightCm: string; productQuantity: string; weightKg: string; domesticTrackingNo: string; cargoType: string;
  }>>([]);
  const [prealertImageFiles, setPrealertImageFiles] = useState<File[]>([]);
  const [prealertImagePreviews, setPrealertImagePreviews] = useState<string[]>([]);
  const [addressBook, setAddressBook] = useState<ClientAddressItem[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState("");
  // 2026-09-16 导航根治：从别的页面点菜单跳进来带着 #（例如仓库版 → /admin#orders）时，首帧就选对分区，
  // 不先闪一下默认分区。本页只在外壳核验完登录之后才挂载（那时一定在浏览器里），可以直接读地址。
  const [activeSection, setActiveSection] = useState<(typeof CLIENT_SECTION_IDS)[number]>(() => {
    const hashId = typeof window === "undefined" ? "" : window.location.hash.replace(/^#/, "");
    return (CLIENT_SECTION_IDS as readonly string[]).includes(hashId) ? (hashId as (typeof CLIENT_SECTION_IDS)[number]) : "client-main";
  });

  // 判断 hash 是否属于客户端可展示的功能分区。
  const isClientSectionId = (value: string): value is (typeof CLIENT_SECTION_IDS)[number] =>
    CLIENT_SECTION_IDS.includes(value as (typeof CLIENT_SECTION_IDS)[number]);

  const refreshMainData = async () => {
    /* 2026-09-01 竞态全扫：预报单列表的写入从统一门闩领号 —— 挂载这份要是比用户的翻页请求
       先出发、后到达，不许把人家刚翻到的那页盖回去。
       同时作废在途的建池请求并清池：马上要拿新数据（多半是刚新建了预报单），
       建池前发出的那份 500 条旧快照晚到时不许写回搜索池（Codex 复核缺口④）。 */
    const prealertTicket = prealertListGate.begin();
    const dashboardTicket = dashboardOrdersGate.begin(null);
    prealertPoolGate.begin();
    // 2026-08-31（条目47收尾）：新建预报单后搜索池已过期，清掉让下面的搜索 effect 按需重拉
    setPrealertSearchPool(null);
    const results = await Promise.allSettled([
      // 2026-08-31（条目47）：fetchClientPrealerts 改为返回 { items, total } 并按页取
      fetchClientPrealerts("all", { page: prealertPage, pageSize }),
      fetchClientOrders(),
      fetchClientWalletOverview(),
      fetchClientAddresses(),
    ]);
    if (results[0].status === "fulfilled" && prealertListGate.isCurrent(prealertTicket)) {
      setPrealerts(results[0].value.items);
      setPrealertTotal(results[0].value.total);
    }
    if (results[1].status === "fulfilled" && dashboardOrdersGate.accept(dashboardTicket, null)) setDashboardOrders(results[1].value);
    // 2026-08-07 删除：这里原来读 results[2].value.exchangeRate.rate。
    // 后端 /client/wallet/overview 在集货余额改造后已不再返回 exchangeRate
    // （余额收窄成集货专用、只有人民币，用不着汇率），显示汇率的界面当时也一并删了，
    // 只剩这行还在读，于是客户一打开首页就报
    // 「Cannot read properties of undefined (reading 'rate')」。
    // 算出来的值本来就没往页面上放，直接删掉，不要用 ?. 糊过去。
    if (results[3].status === "fulfilled") setAddressBook(results[3].value);
  };

  /**
   * 更新长宽高并同步计算体积。
   */
  const updateOrderDimensions = (patch: Partial<Pick<typeof form, "lengthCm"  |  "widthCm"  |  "heightCm"  |  "packageCount">>) => {
    /* 产品行算得出总体积时，总体积以产品行为准（后台也按产品行存）：改整票长宽高 / 箱数只改那一格，
       不许把总体积改成整票算的数、更不许清空 —— 原来页面显示一个数、系统存另一个数（2026-09-30 自查） */
    const rowsVolume = productRowTotals(formProducts).volStr;
    setForm((prev) => {
      const next = { ...prev, ...patch };
      if (rowsVolume !== null) return next;
      const l = Number(String(next.lengthCm).trim());
      const w = Number(String(next.widthCm).trim());
      const h = Number(String(next.heightCm).trim());
      const pkg = Number(String(next.packageCount).trim());
      if (Number.isFinite(l) && Number.isFinite(w) && Number.isFinite(h) && l > 0 && w > 0 && h > 0) {
        const single = volumeM3FromDimensionsCm(l, w, h);
        next.volumeM3 = formatVolumeM3String(Number.isFinite(pkg) && pkg > 0 ? single * pkg : single);
      } else {
        next.volumeM3 = "";
      }
      return next;
    });
  };

  /**
   * 从地址簿快速填充收件信息。
   */
  const applyAddressBook = (addressId: string) => {
    const selected = addressBook.find((item) => item.id === addressId);
    if (!selected) return;
    setForm((prev) => ({
      ...prev,
      receiverNameTh: selected.contactName,
      receiverPhoneTh: selected.contactPhone,
      receiverAddressTh: selected.addressDetail,
    }));
  };

  useEffect(() => {
    setDashboardLoading(true);
    refreshMainData()
      .catch((error) => {
        const text = error instanceof Error ? error.message : "加载失败";
        setMessage(`加载失败：${text}`);
      })
      .finally(() => setDashboardLoading(false));

  }, []);

  /* 2026-08-31（条目47）预报单翻页 → 2026-09-01 竞态全扫改造（Codex 复核缺口④）：
     原来是「先改页码、useEffect 再拉数据」，有两个病：
     ① 快速连点下一页，慢的旧响应后到 → 标题写第 2 页、表里是第 1 页的数据；
     ② 翻页失败静默保留旧页数据，页码却已经跳了 → 客户看着「第 2 页」实际还是第 1 页。
     照钱包页 loadLedgerPage 的写法改：目标页只存临时变量，请求成功后页码和数据同一拍落地；
     失败页码不动、给提示；旧响应验号作废。 */
  /* 客户自己点的翻页还在路上：有变化时的悄悄重拉不去作废它（不然那一下点击像没反应，dsh 复查 2026-10-05），
     翻页回来以后再补拉一次 */
  const prealertUserLoadsRef = useRef(0);
  const prealertRefreshAfterRef = useRef(false);
  const loadPrealertPage = async (targetPage: number, targetPageSize?: number) => {
    const ticket = prealertListGate.begin();
    prealertUserLoadsRef.current += 1;
    try {
      const result = await fetchClientPrealerts("all", { page: targetPage, pageSize: targetPageSize ?? pageSize });
      if (!prealertListGate.isCurrent(ticket)) return; // 旧响应后到，数据、页码都不许碰
      setPrealerts(result.items);
      setPrealertTotal(result.total);
      setPrealertPage(targetPage);
    } catch {
      if (!prealertListGate.isCurrent(ticket)) return; // 过期请求的失败也不提示，别盖住新请求
      setToast("预报单翻页失败，页码和数据保持原样"); // 失败时再点一次按钮即可重试
    } finally {
      prealertUserLoadsRef.current -= 1;
      if (prealertUserLoadsRef.current === 0 && prealertRefreshAfterRef.current) {
        prealertRefreshAfterRef.current = false;
        prealertLiveRefreshRef.current();
      }
    }
  };

  // 2026-08-31（条目47收尾）：搜索词非空时拉一次前 500 条进搜索池，清空搜索就退回正常翻页。
  // 用 ref 挡住重复请求 —— 池子只拉一次，别每敲一个字都重拉。
  const prealertPoolLoadingRef = useRef(false);
  // 2026-09-01 竞态全扫：用 ref 跟最新搜索词，给下面「被作废后的补拉」判断用（闭包里的会是旧值）
  const prealertSearchRef = useRef(prealertSearch);
  prealertSearchRef.current = prealertSearch;
  /* 2026-09-01 竞态全扫（Codex 复核缺口④）：建池请求全程验号 ——
     池子在路上时用户新建了预报单（refreshMainData 清池领新号），
     晚到的旧快照（建池前的那 500 条）不许写回，否则搜索结果里永远少刚建的那单。 */
  const loadPrealertPool = () => {
    if (prealertPoolLoadingRef.current) return;
    prealertPoolLoadingRef.current = true;
    const ticket = prealertPoolGate.begin();
    fetchClientPrealerts("all", { page: 1, pageSize: 500 })
      .then((result) => {
        if (!prealertPoolGate.isCurrent(ticket)) return; // 池子已被作废（清空搜索/新建预报单），旧快照不写回
        setPrealertSearchPool(result.items);
      })
      .catch(() => {
        if (!prealertPoolGate.isCurrent(ticket)) return; // 过期请求的失败不提示
        setToast("加载全部预报单失败，暂时只在当前页里搜");
      })
      .finally(() => {
        prealertPoolLoadingRef.current = false;
        /* 这份请求被作废、而用户此刻还在搜索（池子被清空等重建）——
           effect 的依赖不会再变、不会自己重跑，这里补拉一次新池子，
           否则搜索会一直停在「只搜当前页」。 */
        if (!prealertPoolGate.isCurrent(ticket) && prealertSearchRef.current.trim()) loadPrealertPool();
      });
  };
  useEffect(() => {
    if (!prealertSearch.trim()) {
      // 2026-09-01 竞态全扫：清空搜索时也作废在途的建池请求，晚到的快照不许把池子填回来
      prealertPoolGate.begin();
      setPrealertSearchPool(null);
      return;
    }
    if (prealertSearchPool !== null) return;
    loadPrealertPool();
  }, [prealertSearch, prealertSearchPool]);

  // 搜索中筛池子（池子没到之前先筛当前页顶着），没搜索就原样显示当前页。两处预报单列表共用这一份。
  const prealertSearchActive = prealertSearch.trim().length > 0;
  const visiblePrealerts = (prealertSearchActive && prealertSearchPool ? prealertSearchPool : prealerts).filter((item) => {
    const q = prealertSearch.trim().toLowerCase();
    if (!q) return true;
    // 搜品名要认全部产品名（2026-09-11），跟上面列表显示的口径一致
    const names = `${productNamesLabel(item.products, item.itemName)} ${item.itemName ?? ""}`.toLowerCase();
    return item.id.toLowerCase().includes(q) || names.includes(q);
  });

  /* 提示停留时间跟着字数走（2026-09-29）：原来一律 2.2 秒，「预报单已创建，但有 N 张图片没传上：……」这种长提示
     还没看完就没了。短提示照旧 2.2 秒，长的每个字多给 0.12 秒，最长 12 秒。 */
  const toastDuration = Math.min(12_000, Math.max(2200, toast.length * 120));
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), toastDuration);
    return () => window.clearTimeout(timer);
  }, [toast, toastDuration]);
  // 上一次由产品行自动填进总体积 / 总重量的值（用来分辨「自动填的」和「人手填的」）
  const autoTotalsRef = useRef<{ volumeM3: string | null; weightKg: string | null }>({ volumeM3: null, weightKg: null });
  // Auto-fill volume and weight from multi-product form
  useEffect(() => {
    /* 产品行一变就重填总体积 / 总重量。怎么填、为什么这样填，见 modules/orders/auto-totals.ts（员工页和客户页共用）：
       产品行算得出就用产品行的（框只读）；算不出就只清「上一次自动填的」；产品行删光、整票长宽高还在就按整票算体积。 */
    const auto = autoTotalsRef.current;
    const { volStr, wtStr } = productRowTotals(formProducts);
    const noRows = formProducts.length === 0;
    setForm((v) => {
      const volToFill = volStr ?? (noRows ? orderDimsVolume(v) : null);
      const next = nextAutoTotals({ volumeM3: v.volumeM3, weightKg: v.weightKg ?? "" }, auto, volToFill, wtStr);
      autoTotalsRef.current = next.memory;
      return { ...v, volumeM3: next.volumeM3, weightKg: next.weightKg };
    });
  }, [formProducts]);
  // 产品行算得出总重量时，总重量框只读（后台按产品行存，手改了也不认 —— 页面和系统两个数，dsh 复查 2026-09-29）
  const productWeightLocked = useMemo(() => productRowTotals(formProducts).wtStr !== null, [formProducts]);
  // 总体积同理：产品行算得出才锁；产品行在、但没填尺寸时能手填（后台算不出就用表单上填的；dsh 第三轮：原来有产品行就锁死、填不进去）
  const productVolumeLocked = useMemo(() => productRowTotals(formProducts).volStr !== null, [formProducts]);

  useEffect(() => {
    const syncSectionByHash = () => {
      const hashId = window.location.hash.replace(/^#/, "");
      if (isClientSectionId(hashId)) {
        setActiveSection(hashId);
      } else if (!hashId) {
        // 地址里没有 #（例如后退回最初打开的 /client）就回默认分区，否则地址和显示的分区对不上
        setActiveSection("client-main");
      }
    };
    syncSectionByHash();
    window.addEventListener("hashchange", syncSectionByHash);
    return () => window.removeEventListener("hashchange", syncSectionByHash);
  }, []);


  const runOrderQuery = async () => {
    void loadShipmentOverview(); // 顶上那排数字跟列表一起刷新（2026-09-29）
    if (!queryMode) {
      setMessage("请先选择“全部订单”“未发出”“在途”“已到仓”“已签收”或“异常”。");
      return;
    }

    setLoading(true);
    setMessage("");
    setOrderQueryError("");
    /* 2026-09-01（老板实测抓到的竞态）：出发时记住当时的分组。
       原来这里没有「过期作废」防线——在「全部订单」下点「执行查询」、
       紧接着切到「在途」，慢的那个「全部」响应晚到会把在途列表整个盖掉：
       按钮亮着在途、列表却是 84 条全量（含已签收），要挂到下一轮 10 秒轮询才自愈。
       其余四个数据入口早都有这道防线，唯独这条路漏了。 */
    const modeAtStart = queryMode;
    /* 2026-09-01 竞态全扫（Codex 复核缺口①②）：光比分组挡不住「同分组不同条件」互盖 ——
       带条件执行查询后点「清空条件」，两份请求分组一样，慢的旧请求照样盖新结果。
       从运单列表统一门闩领号，成功/失败/finally 三个分支都验号。 */
    const ticket = orderListGate.begin();
    const endUser = orderListYield.begin();
    try {
      const baseOrders =
        modeAtStart === "all"
          ? await fetchClientOrders()
          : await fetchClientOrders({ statusGroup: modeAtStart });
      if (!orderListGate.isCurrent(ticket)) return; // 已有更新的请求出发（清空条件/切分组/轮询），这份作废
      if (queryModeRef.current !== modeAtStart) return; // 第二道防线：用户已切分组，这份结果作废
      const result = filterQueryOrders(baseOrders, search);
      setAppliedSearch(search);
      setQueriedOrders(result);
      // 2026-08-31（条目19）：换条件重查后页码必须回第 1 页，
      // 否则翻到第 3 页再查、新结果只有 1 页时，表格一片空白像丢了数据。
      setCurrentPage(1);
      setHasQueried(true);
      hasQueriedRef.current = true;
      if (modeAtStart === "all" && !search.batchNo && !search.arrivedDateFrom && !search.arrivedDateTo && !search.domesticTrackingNo && !search.status && !search.transportMode && !search.warehouseId) {
        saveOrdersToCache(result);
      }
    } catch (error) {
      // 2026-09-01 竞态全扫（缺口①）：旧请求的失败不许把「查询失败」红字安到新请求头上
      if (!orderListGate.isCurrent(ticket)) return;
      /* 只写列表那块自己的「查询没成功」（2026-12-25 Codex 审查第 2 轮）：原来还往页面底下共用的提示里写「查询失败」，
         10 秒轮询后来查到了、列表恢复了，那句红字没人清，还在分区外面跟着别的栏一起显示 */
      setOrderQueryError(orderQueryFailReason(error));
    } finally {
      // 2026-09-01 竞态全扫（缺口①）：旧请求不许提前掐掉新请求的 loading
      if (orderListGate.isCurrent(ticket)) setLoading(false);
      endUser();
    }
  };

  const handleOrderSearchKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (loading || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || (event.target as HTMLElement).tagName !== "INPUT") return;
    event.preventDefault();
    void runOrderQuery();
  };

  const copyOrderNumber = async (number: string) => {
    try {
      await navigator.clipboard.writeText(number);
      setCopyNotice(`已复制运单号 ${number}`);
    } catch {
      setCopyNotice(`复制未完成，请手动选择并复制运单号 ${number}`);
    }
  };

  /**
   * 查询区默认加载：进入“我的运单查询”后自动展示全部订单。
   */


  /**
   * 切换运单查询分组（全部/未发出/在途/已到仓/已签收/退回取消异常）。
   *
   * 2026-08-31（条目20）：切分组后立刻查一次，别把客户晾着等 10 秒轮询 ——
   * 原来这里只清状态不查数，列表要空白到下一轮自动刷新才出来。
   * 响应回来时先核对 queryModeRef：客户连点两个分组时，慢的那个请求作废，
   * 不许拿旧分组的数据盖住新分组。
   */
  const changeQueryMode = (mode: ShipmentGroupFilter) => {
    void loadShipmentOverview(); // 顶上那排数字跟列表一起刷新（2026-09-29）
    setQueryMode(mode);
    setSearch(initialSearch);
    setAppliedSearch(initialSearch);
    setHasQueried(false);
    hasQueriedRef.current = false;
    setQueriedOrders([]);
    setCurrentPage(1); // 2026-08-31（条目19）：切分组页码回第 1 页
    setMessage("");
    setOrderQueryError("");
    setLoading(true);
    // 2026-09-01 竞态全扫（缺口②）：从运单列表统一门闩领号，作废所有在途的旧请求（含带条件的手动查询）
    const ticket = orderListGate.begin();
    const endUser = orderListYield.begin();
    fetchClientOrders(mode === "all" ? undefined : { statusGroup: mode })
      .then((orders) => {
        if (!orderListGate.isCurrent(ticket)) return; // 已有更新的请求出发，这份作废
        if (queryModeRef.current !== mode) return; // 第二道防线：已经切到别的分组了，这份结果作废
        setQueriedOrders(orders);
        setHasQueried(true);
        hasQueriedRef.current = true;
        if (mode === "all") saveOrdersToCache(orders);
      })
      .catch((error) => {
        if (!orderListGate.isCurrent(ticket)) return; // 旧请求的失败不许安到新请求头上
        if (queryModeRef.current !== mode) return;
        setOrderQueryError(orderQueryFailReason(error)); // 同上：不再往共用提示里写
      })
      // 2026-09-01 竞态全扫：旧请求不许提前掐掉新请求的 loading
      .finally(() => { if (orderListGate.isCurrent(ticket)) setLoading(false); endUser(); });
  };

  const runAiSearch = async () => {
    const question = aiQuestion.trim();
    if (!question || aiLoading) return;
    setAiLoading(true);
    setAiAnswer("");
    try {
      const result = await sendAiMessage({ message: question });
      setAiAnswer(result.answer);
    } catch (error) {
      const text = error instanceof Error ? error.message : "AI 查询失败";
      setAiAnswer(`AI 查询失败：${text}`);
    } finally {
      setAiLoading(false);
    }
  };

  // 页面加载：缓存优先 → 瞬时显示 → 后台静默更新
  // 页面初始加载：缓存优先，后台静默刷新
  // 如果初始请求返回时用户已手动搜索，不覆盖结果
  useEffect(() => {
    const cached = loadOrdersFromCache();
    if (cached && cached.length > 0) {
      setQueriedOrders(cached);
      setQueryMode("all");
      // 2026-08-31（条目20）：读到缓存就把「已查询」开关打开，列表立刻显示。
      // 原来忘了开这个开关，客户进页面头 10 秒同时看到「正在加载」和「无匹配订单」，
      // 注释吹的「缓存秒开」实际完全没生效。
      // ⚠️ 只开 hasQueried，不动 hasQueriedRef —— ref 是「用户手动查过、别覆盖」的标记，
      // 缓存这份旧数据恰恰需要下面的后台请求来刷新，把 ref 设了后台刷新就被自己拦掉了。
      setHasQueried(true);
    }
    /* 2026-09-01 竞态全扫（Codex 复核缺口③）：挂载兜底的后台全量请求也从统一门闩领号 ——
       原来只靠 hasQueriedRef/分组挡，但 changeQueryMode 会把 hasQueriedRef 清回 false，
       同分组（全部订单）下刚点的立即查询可能被这份更早出发、更晚到达的全量数据盖掉。
       有了号：任何后发的入口一领号，这份兜底就自动作废。 */
    const ticket = orderListGate.begin();
    setDashboardLoading(true);
    fetchClientOrders()
      .then((orders) => {
        if (!orderListGate.isCurrent(ticket)) return; // 已有更新的运单请求出发，这份兜底作废
        if (hasQueriedRef.current) return;
        if (queryModeRef.current !== "all") return; // 客户已切到别的分组，这份「全部」数据作废
        setQueriedOrders(orders);
        setQueryMode("all");
        // 2026-08-31（条目20）：自动加载成功也要开「已查询」开关，别等 10 秒轮询
        setHasQueried(true);
        setOrderQueryError("");
        saveOrdersToCache(orders);
      })
      .catch((error) => {
        /* 一打开就没查到、手上也没有缓存（2026-12-25 Codex 审查第 1 轮）：原来吞掉，列表那块一直写「查询中」。
           现在写清楚没查到；10 秒轮询照旧在后台再试，查到了自己换上。有缓存摆着就不说（轮询会刷新） */
        if (!orderListGate.isCurrent(ticket) || hasQueriedRef.current || queryModeRef.current !== "all") return;
        if (cached && cached.length > 0) return;
        setOrderQueryError(orderQueryFailReason(error));
      })
      .finally(() => setDashboardLoading(false));
  }, []);

  // 运单查询区 10 秒自动刷新（递归setTimeout，防请求堆积）
  // 用 ref 跟踪最新的 queryMode，避免轮询闭包拿到旧值
  const queryModeRef = useRef(queryMode);
  queryModeRef.current = queryMode;
  const hasQueriedRef = useRef(false);

  /* 2026-09-29：切到「运单查询」（含一打开就在这一栏）就拉一次顶上那排数字；数字只在这一栏显示，别的栏不拉 */
  useEffect(() => {
    if (activeSection === "client-query") void loadShipmentOverview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection]);

  /* 2026-10-05（老板要做 app：「不能有延迟」）：运单有变化服务器马上推过来，这里立刻拉，不等 10 秒；
     10 秒一次的轮询照旧留着兜底（推送断了也照样更新）。「同一时间只拉一份、拉的过程中又来了就拉完再拉」由 useLiveRefresh 管，
     原来那条 setTimeout 链换成它，里面每一步照旧（领号验号、核分组、替手动查询收 loading）。 */
  // 已提交的条件跟随撤销实时刷新；正在编辑条件时暂停，避免自动替客户发起新查询。
  const editingQuery = search !== appliedSearch;
  const editingQueryRef = useRef(editingQuery);
  editingQueryRef.current = editingQuery;
  const silentOrderRefreshRef = useRef<(isStillWanted: () => boolean) => Promise<void>>(async () => {});
  useLiveRefresh({
    topics: ["shipping"],
    enabled: activeSection === "client-query" && !editingQuery && !dashboardLoading,
    pollMs: 10000,
    livePollMs: 10000,
    refresh: (isStillWanted) => silentOrderRefreshRef.current(isStillWanted),
  });
  silentOrderRefreshRef.current = async (isStillWanted) => {
      if (editingQueryRef.current) return;
      if (!shipmentOverviewPending.current) void loadShipmentOverview(); // 顶上那排数字跟列表一起刷新（2026-09-29）
      const mode = queryModeRef.current;
      // 2026-08-31（条目23）：分组值改成 statusGroup 四分类，类型对上后不再需要 as 强转
      if (!mode) return;
      // 客户点的查询还在路上：这次先不发、不领号，等它回来补一次（2026-10-18 全系统审查 D-P2-7）
      if (!orderListYield.allowSilent(() => void silentOrderRefreshRef.current(() => true))) return;
      /* 2026-09-01 竞态全扫（缺口②）：轮询每一次开火都要重新领号 ——
         领一次囤着复用的话，第二轮起号就旧了，会把自己的响应永远作废。 */
      const ticket = orderListGate.begin();
      try {
        const orders = mode === "all"
          ? await fetchClientOrders()
          : await fetchClientOrders({ statusGroup: mode });
        // 2026-09-01：除「已经切走」外先验号再核分组——极端时序下 cleanup 还没跑、响应先到
        if (isStillWanted() && !editingQueryRef.current && orderListGate.isCurrent(ticket) && queryModeRef.current === mode) {
          const visible = filterQueryOrders(orders, appliedSearch);
          setQueriedOrders(visible);
          setCurrentPage(p => Math.max(1, Math.min(p, Math.ceil(visible.length / pageSize))));
          setHasQueried(true);
          setOrderQueryError(""); // 按现在的条件查到了（轮询只在没改条件时跑）：之前那次没查到的话收起来
          // 只缓存未筛选的全量结果。
          if (mode === "all") saveOrdersToCache(orders);
        }
      } catch { /* silent */ }
      finally {
        /* 2026-09-01 竞态全扫：轮询领号可能作废了一份在途的手动查询（那份的 finally
           验号失败后不再清 loading）；只要轮询自己仍是最新一号，就替它把 loading 收掉，
           别让「执行查询」按钮一直转圈。 */
        if (isStillWanted() && orderListGate.isCurrent(ticket)) setLoading(false);
      }
  };

  /* 主页、预报单这两栏：原来不自动刷新，员工收了货 / 改了状态要客户自己刷新页面。
     现在有变化就悄悄重拉这两栏用到的两样：预报单当前页 + 运单（不开「加载中」）。
     不直接调 refreshMainData：那个还拉余额（结果没用上）和地址簿，员工每改一次全公司客户都多打两个接口（dsh 复查 2026-10-05）。
     预报单照 refreshMainData 的规矩领号；正在搜索的，搜索池清掉让它按新数据重建。 */
  const refreshMainSections = async () => {
    const userPaging = prealertUserLoadsRef.current > 0;
    if (userPaging) prealertRefreshAfterRef.current = true; // 预报单这次先不拉，等翻页回来补
    const prealertTicket = userPaging ? null : prealertListGate.begin();
    const dashboardTicket = dashboardOrdersGate.begin(null);
    const [pre, orders] = await Promise.allSettled([
      prealertTicket === null ? Promise.reject(new Error("翻页中，稍后补拉")) : fetchClientPrealerts("all", { page: prealertPage, pageSize }),
      fetchClientOrders(),
    ]);
    if (pre.status === "fulfilled" && prealertTicket !== null && prealertListGate.isCurrent(prealertTicket)) {
      setPrealerts(pre.value.items);
      setPrealertTotal(pre.value.total);
      if (prealertSearchRef.current.trim()) {
        prealertPoolGate.begin();
        setPrealertSearchPool(null);
      }
    }
    if (orders.status === "fulfilled" && dashboardOrdersGate.accept(dashboardTicket, null)) setDashboardOrders(orders.value);
  };
  /** 给 loadPrealertPage 的 finally 用：翻页回来后补拉一次（它定义在前面，拿不到这里的函数，用 ref 递过去） */
  const prealertLiveRefreshRef = useRef<() => void>(() => {});
  prealertLiveRefreshRef.current = () => { void refreshMainSections(); };
  useLiveRefresh({
    topics: ["shipping"],
    enabled: (activeSection === "client-main" || activeSection === "client-prealert") && !dashboardLoading,
    refresh: () => refreshMainSections(),
  });

  const statusToneClass = (status?: string): string => {
    const value = (status ?? "").toLowerCase();
    if (value === "delivered" || value === "returned" || value === "cancelled" || value === "origintransferred") return "order-badge order-badge-land";
    if (value === "loaded" || value === "delaydeparted" || value === "departed" || value === "delayintransit" || value === "arrivedport" || value === "customsth" || value === "customscleared" || value === "inwarehouseth" || value === "outfordelivery") {
      return "order-badge order-badge-sea";
    }
    return "order-badge";
  };

  const warehouseLabel = warehouseLabelFromId;

  /* 2026-08-13 删掉三个死函数：logisticsStatusText / orderStatusText / statusLabel。
     它们各自抄了一份运单状态中文对照表，都停留在加新环节之前的老版本
     （查不到就返回「处理中」「未更新」）。全库 grep 过，三个都没有任何调用方 ——
     页面上真正在用的是共用那份 shipmentStatusZh（见第 1046 行那一列），
     所以删掉它们对界面没有任何影响，留着反而会被下一个人照着抄。
     ⚠️ 下面的 formatDateTime 原来夹在这三个函数中间，它是**在用**的，别一起删。 */

  /**
   * 将时间字符串格式化为“yyyy/MM/dd HH:mm:ss”。
   */
  const formatDateTime = (value?: string): string => {
    if (!value) return "-";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleString("zh-CN", { hour12: false });
  };

  /**
   * 构建物流状态变更记录（按时间升序，并补充时间段信息）。
   */
  const buildLogisticsTransitions = (
    records: OrderItem["logisticsRecords"]  |  undefined,
  ): Array<{
    fromStatus?: string;
    toStatus?: string;
    remark: string;
    changedAt: string;
    periodText: string;
  }> => {
    const normalized = [...(records ?? [])].sort(
      (a, b) => new Date(a.changedAt).getTime() - new Date(b.changedAt).getTime(),
    );
    return normalized.map((record, index) => {
      const next = normalized[index + 1];
      const start = formatDateTime(record.changedAt);
      const end = next ? formatDateTime(next.changedAt) : "至今";
      return {
        ...record,
        periodText: `${start} ~ ${end}`,
      };
    });
  };

  // 2026-08-07 移除：客户端「运费计算器」整块已下线（用户要求价格不对客户展示）。
  // 价格配置只保留管理员端；后端 /client/shipping/prices 也已收回客户权限（2026-12-21 管理员端那块「客户价格管理」连这个接口一起删了）。

  /**
   * 客户看板状态统计：用于状态卡片与图表展示。
   *
   * 2026-08-31 重写（条目16）。原来这张图全是错的：
   *   ① 「已完成」靠 group === "completed" 判断，但接口那时根本不返回 statusGroup，
   *      永远是 0（旁边「在途运单数」2026-08-07 就为同一个坑修过，这张图漏了）；
   *   ② 还用审批状态分流，已发货、已签收的单全被画成「处理中」。
   * 现在后端 /client/orders 已在每张单上带算好的 statusGroup 分类
   * （待转出仍算未发出，已转出归 closed，不算签收），
   * 直接按它画，口径和「我的运单查询」的分组按钮一致，别再自己发明算法。
   */
  const clientStatusData = useMemo(() => {
    const bucket = { pending: 0, transit: 0, arrived: 0, delivered: 0, closed: 0 };
    dashboardOrders.forEach((item) => {
      const group = (item.statusGroup ?? "").toLowerCase();
      if (group === "delivered") bucket.delivered += 1;
      else if (group === "closed") bucket.closed += 1;
      // 2026-09-03 老板拍板：进泰国仓后整段（已到仓/预约派送/派送中）从在途拆出；正在卸柜仍算在途
      else if (group === "arrived") bucket.arrived += 1;
      else if (group === "transit") bucket.transit += 1;
      else bucket.pending += 1; // pending 或字段缺失的老数据，都归「未发出」
    });
    return [
      { name: CLIENT_STATUS_GROUP_ZH.pending, value: bucket.pending, color: "#B45309" },
      { name: CLIENT_STATUS_GROUP_ZH.transit, value: bucket.transit, color: "#1e3a8a" },
      { name: CLIENT_STATUS_GROUP_ZH.arrived, value: bucket.arrived, color: "#0F6E6B" },
      { name: CLIENT_STATUS_GROUP_ZH.delivered, value: bucket.delivered, color: "#15803D" },
      { name: CLIENT_STATUS_GROUP_ZH.closed, value: bucket.closed, color: "#B91C1C" },
    ];
  }, [dashboardOrders]);

  /* 2026-08-31 删除「中泰线路时效分析图」（clientEtaTrend + 那块 LineChart）：
     它的天数是公式编的（第几个订单 × 0.5 再加固定数），跟货实际走了几天无关，
     曲线永远单调上升。管理员端同款假公式 2026-08-21 已删掉换成后端真算的数据，
     客户端这份漏改了。拍板结果：直接撤掉，不接真接口。给客户看假数比不给还糟。 */

  /**
   * 客户可见「当前在途运单」：真正在路上（statusGroup=transit）的运单有几张。
   *
   * 2026-08-07 改。原来是「在途柜量」，写法是
   *   filter(statusGroup === "unfinished").map(batchNo) 去重取个数
   * 两处都是坏的：
   *   ① **接口根本不返回 statusGroup** —— 它只是个查询参数（?statusGroup=unfinished），
   *      不在响应字段里。所以这个筛选恒为假，「在途柜量」一直显示 0，不是今天改坏的。
   *   ② 柜号已对客户屏蔽（用户要求），而且生产库里只有 3% 的运单填了柜号，按它算本来就不准。
   *
   * 现在改成按运单自己的状态判断，口径和后端一致：
   * 后端 statusGroup 用的是 COMPLETED_STATUSES = delivered / returned / cancelled
   *（apps/api/src/modules/shipments/status-flow.ts:52），其余都算在途。
   * ⚠️ 后端那份清单改了，这里要跟着改。
   *
   * 2026-08-31 补注：上面「接口不返回 statusGroup」说的是当年的旧接口，
   * 现在 /client/orders 已经在每张单上带 statusGroup 五分类了（见 clientStatusData）。
   *
   * 2026-08-31 Codex 复核改：上一段补注原本说「这个数字保留按状态清单算、别改成数 transit」，
   * 结果同一页两个「在途」打架 —— 状态分布图按四分类只把 transit 算在途，
   * 这个数字却把未发出、异常的单也算进去，客户看着对不上号。
   * 拍板按四分类统一：这里也只数 statusGroup === "transit" 的单（后端算好的字段，直接用），
   * 前面那份手抄状态清单作废，别再照着它改回来。
   */
  const clientInTransitOrderCount = useMemo(
    () =>
      dashboardOrders.filter((item) => (item.statusGroup ?? "").toLowerCase() === "transit")
        .length,
    [dashboardOrders],
  );

  return (
    <>

      <section
        id="client-main"
        className="client-main-section"
        style={{ display: activeSection === "client-main" ? "block" : "none" }}
      >
        <h2 style={{ marginTop: 0, fontSize: 20 }}>主页</h2>
        {/* 第 104 轮：首页顶部横幅，只给湘泰直属客户（品牌 === null；还不知道品牌 / 代理名下的客户整块没有，接口那边也兜底回空） */}
        <ClientWebBanner enabled={sessionBrand === null} />
        {/* 2026-08-31：原来这里还有一块「中泰线路时效分析图」，数据是公式编的假曲线，已整块删掉（见上面 clientEtaTrend 的删除说明） */}
        <div className="dashboard-grid-2" style={{ marginBottom: 12 }}>
          <div className="dashboard-panel">
            <div className="dashboard-panel-title">订单状态分布</div>
            <div style={{ width: "100%", height: 220 }}>
              <ResponsiveContainer>
                {/* 手机竖排五个分类名；横排时长标签会挤掉中间几项。 */}
                <BarChart data={clientStatusData} layout={isPhone ? "vertical" : "horizontal"}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E4E6EC" />
                  <XAxis type={isPhone ? "number" : "category"} dataKey={isPhone ? undefined : "name"} allowDecimals={false} stroke="#8B94A3" />
                  <YAxis type={isPhone ? "category" : "number"} dataKey={isPhone ? "name" : undefined} width={isPhone ? 138 : 60}
                    tick={isPhone ? { fontSize: 13 } : undefined} allowDecimals={false} stroke="#8B94A3" />
                  <Tooltip />
                  {/* ⚠️ isAnimationActive={false} 不是可有可无的样式选项 —— recharts 3.8.1 的进场动画
                  在这里跑不起来，柱子会永远停在动画起始状态（height=0），整张图看着是空的。
                  2026-09-03 实测：数据完全正确（fiber 里读到 未发出=11/在途=10/…），
                  但 recharts-inactive-bar 那层里一个图形都没有；关掉动画柱子立刻全出来。
                  开发模式和生产构建都复现，等于线上一直是张空图。别删这个属性。 */}
                  <Bar dataKey="value" name="单数" radius={isPhone ? [0, 6, 6, 0] : [6, 6, 0, 0]} isAnimationActive={false}>
                    {clientStatusData.map((item) => (
                      <Cell key={item.name} fill={item.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
        <div className="dashboard-panel" style={{ marginBottom: 12 }}>
          <div className="dashboard-panel-title">中泰海陆运路线概览（简化）</div>
          <div className="route-map-wrap">
            <div className="route-point route-point-cn">中国仓</div>
            <div className="route-line route-line-sea" />
            <div className="route-line route-line-land" />
            <div className="route-point route-point-th">泰国仓</div>
            <div className="route-counter">当前在途运单：{clientInTransitOrderCount} 张</div>
          </div>
        </div>

        {/* 预报单管理 */}
        <div style={{ marginBottom: 14, border: "1px solid var(--l-soft)", borderRadius: 10, padding: 12, background: "var(--white)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{ fontWeight: 700, color: "var(--ink-legacy)", fontSize: 16 }}>预报单</div>
            <button type="button" onClick={() => setShowCreateModal(true)}
              style={{ border: "none", borderRadius: 6, padding: "8px 16px", background: "var(--c-blue)", color: "var(--white)", fontWeight: 500, fontSize: 13, cursor: "pointer" }}>创建预报单</button>
          </div>
          {/* 2026-08-31（条目47）：共 N 条改用后端 total（原来只数拿到的这一页），并补上翻页按钮 */}
          {/* 2026-08-31（条目47收尾）：搜索时换成搜索结果口径、藏起翻页按钮（搜的是一次拉回的 500 条池子，
              页码不起作用）；超过 500 条按条目21 明说只搜了前 500，别让客户以为搜遍了 */}
          <div className="client-prealert-pager" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            {prealertSearchActive ? (
              <div style={{ fontSize: 12, color: "var(--t-strong)" }}>搜到 {visiblePrealerts.length} 条{prealertSearchPool === null ? "（正在加载全部预报单…先只搜当前页）" : prealertTotal > 500 ? `（共 ${prealertTotal} 条，仅搜索前 500 条）` : ""}</div>
            ) : (
            <div style={{ fontSize: 12, color: "var(--t-strong)" }}>共 {prealertTotal} 条 · 第 {prealertPage}/{Math.max(1, Math.ceil(prealertTotal / pageSize))} 页</div>
            )}
            {prealertSearchActive ? null : (
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {/* 2026-09-01 竞态全扫（缺口④）：翻页不再直接改页码，改成发请求、成功后页码和数据一起落地（见 loadPrealertPage） */}
              <button type="button" onClick={() => void loadPrealertPage(Math.max(1, prealertPage - 1))} disabled={prealertPage <= 1} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "4px 12px", background: prealertPage <= 1 ? "var(--s-sunken)" : "var(--white)", color: prealertPage <= 1 ? "var(--t-faint)" : "var(--t-heading)", cursor: prealertPage <= 1 ? "default" : "pointer", fontSize: 12 }}>上一页</button>
              <button type="button" onClick={() => void loadPrealertPage(Math.min(Math.max(1, Math.ceil(prealertTotal / pageSize)), prealertPage + 1))} disabled={prealertPage >= Math.max(1, Math.ceil(prealertTotal / pageSize))} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "4px 12px", background: prealertPage >= Math.max(1, Math.ceil(prealertTotal / pageSize)) ? "var(--s-sunken)" : "var(--white)", color: prealertPage >= Math.max(1, Math.ceil(prealertTotal / pageSize)) ? "var(--t-faint)" : "var(--t-heading)", cursor: prealertPage >= Math.max(1, Math.ceil(prealertTotal / pageSize)) ? "default" : "pointer", fontSize: 12 }}>下一页</button>
              <select value={pageSize} onChange={(e) => {
                /* 2026-08-31（条目19/47）：改每页条数，两张表页码都回第 1 页。
                   2026-09-01 竞态全扫（缺口④）：预报单那张表改成请求成功后页码随数据一起回第 1 页
                   （走 loadPrealertPage，新条数用临时变量传，别等 setState）；
                   运单表是纯前端切片没有请求，页码照旧当场归 1。 */
                const nextSize = Number(e.target.value);
                setPageSize(nextSize);
                setCurrentPage(1);
                void loadPrealertPage(1, nextSize);
              }} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "4px 8px", fontSize: 12 }}>
                {/* 2026-08-31（复查条目3）：去掉 1000 这一档 —— 后端 /client/prealerts 每页最多回 500 条，
                    选 1000 时页数按 1000 算、实际只回 500，后一半既看不到也翻不到，又是静默截断（教训21）。
                    这个下拉同时管运单查询表的每页条数（那张表是纯前端切片，1000 本身没事），
                    但为了不做成两个下拉，一起压到 500 一页，够用。 */}
                {[20, 50, 100, 200, 500].map((n) => <option key={n} value={n}>{n}条/页</option>)}
              </select>
            </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            <input value={prealertSearch} onChange={(e) => setPrealertSearch(e.target.value)}
              placeholder="搜索单号、品名…"
              style={{ flex: 1, border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 12px", fontSize: 13 }} />
          </div>
          {prealerts.length === 0 ? (
            <div style={{ color: "var(--t-strong)", fontSize: 13, padding: "20px 0", textAlign: "center" }}>暂无预报单</div>
          ) : (
                        <div style={{ overflowX: "auto" }}>
              <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr style={{ borderBottom: "2px solid var(--l-soft)", textAlign: "left", background: "var(--s-cool)" }}>
                  <th style={{ padding: "6px 8px", fontWeight: 600 }}>唛头</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>预报单号</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>品名</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>尺寸(cm)</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>体积(m³)</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>重量(kg)</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>件</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>运输</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>状态</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>备注</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>操作</th>
                </tr></thead>
                <tbody>
                  {/* 2026-08-31（条目47）：删掉这里原来的 .slice(0, pageSize) —— 现在后端按页返回，
                      再切一刀会把整页数据砍半。搜索改在 visiblePrealerts 里统一做：
                      搜索词非空时筛的是一次拉回的前 500 条池子，不再只筛当前页。 */}
                  {visiblePrealerts.map((item) => {
                    const isShipped = item.approvalStatus === "shipped";
                    // 状态格按审批状态四种分开说（修复第 1 轮）：员工建的 / 到货通知转出来的是「已审核」，不是「已发货」
                    const { label: sLabel, color: sColor, bg: sBg } = prealertStatusTag(item.approvalStatus);
                    return (
                      <tr key={item.id} style={{ borderBottom: "1px solid var(--l-soft)" }}>
                        <td style={{ padding: "6px 8px", fontFamily: "monospace", color: "#14171D", fontSize: 12 }}>{item.clientId || "—"}</td>
                        <td style={{ padding: "6px 8px", fontFamily: "monospace", fontSize: 11 }}>{item.orderNo || "—"}<br /><span style={{ fontSize: 10, color: "var(--t-muted)" }}>{item.trackingNo || ""}</span></td>
                        {/* 品名带全部产品名（2026-09-11）：itemName 只存了第一个产品名，
                            一票「鞋 / 包 / 帽」的预报单原来只显示「鞋」。右边尺寸那列本来就是按产品行拼的。 */}
                        <td style={{ padding: "6px 8px" }}>{productNamesLabel(item.products, item.itemName) || "—"}</td>
                        <td style={{ padding: "6px 8px", fontSize: 11, whiteSpace: "nowrap" }}>{(() => { const dims = (item.products ?? []).map((p: any) => (p.lengthCm && p.widthCm && p.heightCm ? p.lengthCm + "×" + p.widthCm + "×" + p.heightCm : null)).filter(Boolean).join(", "); return dims || "—"; })()}</td>
                        <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }} className="col-num">{item.volumeM3 != null ? Number(item.volumeM3).toFixed(3) : "—"}</td>
                        <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }} className="col-num">{item.weightKg != null ? Number(item.weightKg).toFixed(2) : "—"}</td>
                        <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }} className="col-num">{packageCountText(item.packageCount, item.packageUnit === "box" ? "箱" : "袋")}</td>
                        <td style={{ padding: "6px 8px" }}>{transportTag(item.transportMode)}</td>
                        <td style={{ padding: "6px 8px" }}><span style={{ fontSize: 11, fontWeight: 500, color: sColor, background: sBg, padding: "2px 6px", borderRadius: 4 }}>{sLabel}</span></td>
                        <td style={{ padding: "6px 8px", fontSize: 12, maxWidth: 80, overflow: "hidden", textOverflow: "ellipsis" }} title={item.remark || ""}>{item.remark || ""}</td>
                        <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>
                          {item.trackingNo ? <button type="button" onClick={() => openShipmentTrack({ trackingNo: item.trackingNo! })} style={{ border: "1px solid var(--c-blue)", borderRadius: 4, padding: "2px 8px", fontSize: 11, background: "var(--c-blue-bg)", color: "var(--c-blue)", cursor: "pointer" }}>物流轨迹</button> : <span style={{ fontSize: 11, color: "var(--t-faint)" }}>暂无物流轨迹</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

          )}

        </div>

        {hideAi ? null : (
        <div style={{ border: "1px solid var(--l-soft)", borderRadius: 8, padding: 10, marginBottom: 12, background: "var(--s-cool)" }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>AI问答</div>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              value={aiQuestion}
              onChange={(e) => setAiQuestion(e.target.value)}
              placeholder="例如：我的运单现在到哪了？"
              style={{ flex: 1, border: "1px solid var(--l-strong)", borderRadius: 8, padding: "8px 10px" }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  void runAiSearch();
                }
              }}
            />
            <button
              type="button"
              onClick={() => void runAiSearch()}
              disabled={aiLoading}
              style={{ border: "none", borderRadius: 8, padding: "8px 14px", color: "var(--white)", background: "#1e3a8a" }}
            >
              {aiLoading ? "查询中..." : "AI 搜索"}
            </button>
          </div>
          {aiAnswer ? (
            <div style={{ marginTop: 8, whiteSpace: "pre-wrap", color: "var(--t-strong)", fontSize: 13 }}>{aiAnswer}</div>
          ) : null}
        </div>
        )}
      </section>


      <section
        id="client-query"
        className="client-query-section shipment-workbench"
        aria-labelledby="client-query-heading"
        style={{ display: activeSection === "client-query" ? "block" : "none" }}
      >
        {/* 2026-08-11：这里原来有个「折叠」按钮，点一下把整个查询区（筛选框 + 三个分组按钮）
            全收起来。用户判断没用 —— 客户来这一页就是为了查单，把查询框藏起来不是常做的事，
            不小心点到还会以为「搜索不见了」。整块删掉，查询区常驻。 */}
        <div className="shipment-heading">
          <div><h2 id="client-query-heading">我的运单查询</h2></div>
          <div className="shipment-primary-actions"><button type="button" className="workbench-button workbench-button--primary" onClick={() => setShowCreateModal(true)}>创建预报单</button></div>
        </div>

        {/* 顶部一排数字（2026-08-10 用户要三端都有，且「跟员工端一模一样」）。
            客户端走 /client/shipments/overview，只数自己名下的运单。 */}
        <ShipmentOverviewStrip data={shipmentOverview} />

        {/* 折叠按钮删掉后，这块（分组按钮 + 查询框 + 列表）常驻显示，不再用条件包着 */}
        <>
            <ShipmentStatusGroups value={queryMode} onChange={changeQueryMode} />

        {/* 折叠按钮已删（2026-08-11），这里不能再说「已折叠」「展开搜索框」——
            现在只是还没选分组，照实说就行 */}
        {!queryMode ? (
          <EmptyStateCard title="请先选择要看哪些订单" description="点上面的「全部订单」「未发出」「在途」「已到仓」「已签收」或「异常」，下面就会列出来。" />
        ) : (
          <>
            {/* batchNo 仅保留旧字段名，实际匹配 trackingNo；日期继续按 createdAt，不改查询语义。 */}
            <div className={isPhone && !phoneMoreFilters ? "client-order-search phone-collapsed" : "client-order-search"} role="search" aria-label="我的运单筛选" onKeyDown={handleOrderSearchKeyDown}>
              <label className="client-search-field"><span>运单号</span>
                <input value={search.batchNo} onChange={(e) => setSearch((v) => ({ ...v, batchNo: e.target.value }))} placeholder="输入运单号" />
              </label>
              <label className="client-search-field"><span>建单起始日期</span>
                <input type="date" value={search.arrivedDateFrom} onChange={(e) => setSearch((v) => ({ ...v, arrivedDateFrom: e.target.value }))} aria-describedby="client-order-date-hint" />
              </label>
              <label className="client-search-field"><span>建单截止日期</span>
                <input type="date" value={search.arrivedDateTo} onChange={(e) => setSearch((v) => ({ ...v, arrivedDateTo: e.target.value }))} aria-describedby="client-order-date-hint" />
              </label>
              <label className="client-search-field"><span>国内快递单号</span>
                <input value={search.domesticTrackingNo} onChange={(e) => setSearch((v) => ({ ...v, domesticTrackingNo: e.target.value }))} placeholder="输入国内快递单号" />
              </label>
              <label className="client-search-field"><span>物流状态</span>
                <select value={search.status} onChange={(e) => setSearch((v) => ({ ...v, status: e.target.value }))}>
                  <option value="">状态（全部）</option>
                  {clientStatusFilterOptions.map((label) => <option key={label} value={label}>{label}</option>)}
                </select>
              </label>
              <label className="client-search-field"><span>运输方式</span>
                <select value={search.transportMode} onChange={(e) => setSearch((v) => ({ ...v, transportMode: e.target.value }))}>
                  <option value="">运输方式（全部）</option><option value="sea">海运</option><option value="land">陆运</option>
                </select>
              </label>
              <label className="client-search-field"><span>仓库</span>
                <select value={search.warehouseId} onChange={(e) => setSearch((v) => ({ ...v, warehouseId: e.target.value }))}>
                  <option value="">仓库（全部）</option>
                  {warehouseOptions.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </label>
              <div className="client-order-search-actions">
                <button type="button" onClick={() => void runOrderQuery()} disabled={loading} className="workbench-button workbench-button--primary">{loading ? "查询中…" : "执行查询"}</button>
                <button type="button" onClick={() => changeQueryMode(queryMode ?? "all")} className="workbench-button">清空条件</button>
                {isPhone ? (() => {
                  const more = [search.arrivedDateFrom, search.arrivedDateTo, search.domesticTrackingNo, search.status, search.transportMode, search.warehouseId].filter((v) => String(v ?? "").trim() !== "").length;
                  return (
                    <button type="button" className="workbench-button" aria-expanded={phoneMoreFilters} onClick={() => setPhoneMoreFilters((v) => !v)}>
                      {phoneMoreFilters ? "收起条件" : more > 0 ? `更多条件（${more}）` : "更多条件"}
                    </button>
                  );
                })() : null}
              </div>
            </div>
            <p className="client-order-search-hint" id="client-order-date-hint">日期按建单日期筛选，并非泰国到仓日期。修改条件后，点击“执行查询”或按回车更新结果。</p>
            {/* 手机上这句是底部一闪而过的小条（globals.css 手机那段），换一句就重新挂一次、重新闪；电脑上照旧 */}
            <div key={isPhone ? copyNotice : "notice"} className="shipment-copy-notice" role="status" aria-live="polite" aria-atomic="true">{copyNotice}</div>

            {/* 2026-12-25 老板：搜运单时先显示「查询中」，别先冒「没搜到」再突然查到。
                还没查到过：查询中（带动画）。点了「执行查询」/ 切了分组、结果还没回来（loading）、手上又是空的：
                也是查询中 —— 原来这时候上一次的「无匹配订单」一直挂着，等新结果回来才突然变成有。 */}
            {/* 这次没查成、手上又没有能摆的（一次都没查到过 / 上一次就是空的）：写清楚没查成，不写「查询中」也不写「无匹配订单」 */}
            {orderQueryError && !loading && (!hasQueried || queriedOrders.length === 0) ? (
              <EmptyStateCard title="查询没成功" description={`${orderQueryError.replace(/[。.]\s*$/, "")}。可以再点“执行查询”试一次。`} />
            ) : !hasQueried ? (
              <SearchingState description={queryMode === "all" ? "正在为你加载“全部订单”，你也可调整条件后点击“执行查询”。" : "正在加载这一组运单，马上就好。"} />
            ) : queriedOrders.length === 0 && loading ? (
              <SearchingState description="正在按你的条件查，马上就好。" />
            ) : queriedOrders.length === 0 ? (
              <>
                <EmptyStateCard title="无匹配订单" description="可调整查询条件后重新查询。" />
                <div className="shipment-results">{exportPanel}</div>
              </>
            ) : null}
          </>
        )}

            {hasQueried && queriedOrders.length > 0 ? (
            <>
            {(() => {
              const totalPages = Math.max(1, Math.ceil(queriedOrders.length / pageSize));
              return (
                <div className="shipment-results">
                  {/* 手上有上一次的结果、新的还在查：照旧列着，后面跟一个「查询中」，别让人以为表里这些就是新结果（2026-12-25） */}
                  <span className="shipment-results-meta" role="status" aria-live="polite">共 {queriedOrders.length} 条 · 第 {currentPage}/{totalPages} 页{loading ? <SearchingState variant="inline" as="span" live={false} /> : null}</span>
                  {/* 这次没查成、表里还是上一次的结果：说清楚，别当成这次条件查出来的（2026-12-25 Codex 审查第 1 轮） */}
                  {orderQueryError && !loading ? <span className="shipment-query-stale" role="alert">这次查询没成功（{orderQueryError}），下面还是上一次的结果</span> : null}
                  {exportPanel}
                  <nav className="shipment-pagination" aria-label="我的运单分页">
                    <button type="button" className="workbench-button" onClick={() => setCurrentPage((p) => Math.max(1, p - 1))} disabled={currentPage <= 1}>上一页</button>
                    <button type="button" className="workbench-button" onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))} disabled={currentPage >= totalPages}>下一页</button>
                  </nav>
                </div>
              );
            })()}
            <p className="shipment-scroll-hint" id="client-order-scroll-hint">宽表可左右滚动查看完整列；产品超过 3 项时可在产品明细区域上下滚动。</p>
            {isPhone ? (() => {
              const pageItems = sortedOrders.slice((currentPage - 1) * pageSize, currentPage * pageSize) as any[];
              return (
                <ShipmentPhoneList
                  rows={pageItems.map((item) => ({
                    id: item.id,
                    number: item.trackingNo || item.orderNo || "—",
                    products: item.products,
                    itemName: item.itemName,
                    status: item.currentStatus,
                    statusText: shipmentStatusWithPartialZh(item.currentStatus || "", item.partialAhead, CLIENT_STATUS_ZH_OVERRIDES),
                    packageCount: item.packageCount ?? null,
                    packageUnit: item.packageUnit === "bag" ? "袋" : "箱",
                    volume: totalVolumeOf(item),
                    weight: totalWeightOf(item),
                    transport: transportModeLabel(item.transportMode),
                    // 同一个日期员工 / 管理员那边叫「到仓」（2026-12-10 统一，原来客户这边写「发货」）
                    meta: item.shipDate ? `${warehouseLabel(item.warehouseId)} · 到仓 ${item.shipDate}` : warehouseLabel(item.warehouseId),
                  }))}
                  onOpen={(id) => {
                    setOpenDetailsByOrder((prev) => ({ ...prev, [id]: true }));
                    if (!detailImagesCache[id]) {
                      fetchShipmentImages(id).then((imgs) => setDetailImagesCache((prev) => ({ ...prev, [id]: imgs }))).catch((e) => console.error("加载产品图失败:", id, e));
                    }
                  }}
                  actions={[
                    { label: "物流轨迹", onClick: (id) => {
                      const item = pageItems.find((o) => o.id === id);
                      if (item?.trackingNo) openShipmentTrack({ trackingNo: item.trackingNo });
                    } },
                    // 跟电脑宽表一样能点单号复制（详情 = 点整块）
                    { label: "复制单号", onClick: (id) => {
                      const item = pageItems.find((o) => o.id === id);
                      if (item?.trackingNo) void copyOrderNumber(item.trackingNo);
                    } },
                  ]}
                />
              );
            })() : null}
            <div className={isPhone ? "shipment-table-scroll is-phone-hidden" : "shipment-table-scroll"} tabIndex={isPhone ? -1 : 0} role="region" aria-label="我的运单列表，可横向与纵向滚动" aria-describedby="client-order-scroll-hint">
              <table className="a3-table shipment-ledger-table shipment-ledger-table--client" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, tableLayout: "fixed", minWidth: CLIENT_TABLE_MIN_WIDTH }}>
                <GridColgroup widths={CLIENT_COL_WIDTHS} flexIndex={CLIENT_FLEX_COL_INDEX} />
                <thead><tr style={{ borderBottom: "2px solid var(--l-soft)", textAlign: "left", background: "var(--s-cool-2)" }}>
                  <th className="shipment-pin shipment-pin--mark" scope="col" style={gridThStyle}>唛头</th><th className="shipment-pin shipment-pin--number" scope="col" style={gridThStyle}>运单号</th><th scope="col" className="shipment-current-status" style={gridThStyle}>物流状态</th><th scope="col" style={gridThStyle}>到仓日期</th><th scope="col" style={gridThStyle}>品名</th><th scope="col" style={gridThStyle}>尺寸(cm)</th><th scope="col" className="shipment-metric" style={gridThStyle}>体积 (m³)</th><th scope="col" className="shipment-metric" style={gridThStyle}>重量 (kg)</th><th scope="col" className="shipment-metric" style={gridThStyle}>总箱数</th><th scope="col" style={gridThStyle}>运输</th><th scope="col" style={gridThStyle}>备注</th><th scope="col" style={gridThStyle}>操作</th>
                </tr></thead>
                <tbody>
                  {sortedOrders.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((item: any) => {
                    const st = item.currentStatus || "";
                    /* 状态中文对照挪到 modules/shipment/shipment-status.ts，三端共用一份。
                       原来这里少了 pickedUp、inWarehouseCN，客户会看到英文单词。 */
                    /* 品名和尺寸是「一个产品一行」，合成一块一起滚，行高才统一 */
                    const detailRows: string[][] = (item.products?.length ?? 0) > 0
                      ? (item.products ?? []).map((p: any) => [
                          p.itemName ?? "—",
                          p.lengthCm && p.widthCm && p.heightCm ? `${p.lengthCm}×${p.widthCm}×${p.heightCm}` : "—",
                        ])
                      : [[item.itemName || "未填品名", "—"]];
                    const isExpanded = !!openDetailsByOrder[item.id];
                    const images = detailImagesCache[item.id] ?? [];
                    const totalVolumeM3 = totalVolumeOf(item);
                    const totalWeightKg = totalWeightOf(item);
                    return (
                      <Fragment key={item.id}>
                        <tr style={{ borderBottom: isExpanded ? "none" : "1px solid var(--l-soft)", background: isExpanded ? "var(--s-cool)" : "var(--white)" }}>
                          <td className="shipment-pin shipment-pin--mark" style={{ ...gridTdStyle, fontFamily: "monospace", color: "#14171D", fontSize: 12 }}>{item.clientId || "—"}</td>
                          <td className="shipment-pin shipment-pin--number" style={{ ...gridTdStyle, fontFamily: "monospace", fontSize: 11 }}>
                            {item.trackingNo ? <button type="button" className="shipment-copy" title={`点击复制：${item.trackingNo}`} aria-label={`复制运单号 ${item.trackingNo}`} onClick={() => void copyOrderNumber(item.trackingNo)}>{item.trackingNo}</button> : <span>—</span>}
                            <div style={{ fontSize: 10, color: "var(--t-muted)" }}>{item.orderNo || ""}</div>
                            {/* 明细块只露 3 行，这里写清楚一共几项 */}
                            <div className="shipment-product-count">共 {detailRows.length} 项</div>
                          </td>
                          <td className="shipment-current-status" style={gridTdStyle}>{shipmentStatusWithPartialZh(st, item.partialAhead, CLIENT_STATUS_ZH_OVERRIDES)}</td>
                          {/* 到仓日期（2026-12-10 加）：列表就按它排，跟员工 / 管理员「运单管理」那一列同一个字段 */}
                          <td style={gridTdStyle}>{item.shipDate || "—"}</td>
                          {/* 品名 / 尺寸：合并成一块，固定高度一起滚 */}
                          <ProductDetailCell widths={CLIENT_DETAIL_COL_WIDTHS} rows={detailRows} />
                          <td style={gridTdStyle} className="col-num shipment-metric">{totalVolumeM3 != null ? totalVolumeM3.toFixed(3) : "—"}</td>
                          <td style={gridTdStyle} className="col-num shipment-metric">{totalWeightKg != null ? totalWeightKg.toFixed(2) : "—"}</td>
                          <td style={gridTdStyle} className="col-num shipment-metric">{packageCountText(item.packageCount, item.packageUnit === "box" ? "箱" : "袋")}</td>
                          {/* 待入库的票可能还没定运输方式（库里是空串）—— 原来「不是海运就是陆运」，客户会看到假的「陆运」 */}
                          <td style={gridTdStyle}>{transportTag(item.transportMode)}</td>
                          <td style={{ ...gridTdStyle, fontSize: 12 }} title={item.remark || ""}>{item.remark || ""}</td>
                          {/* 详情挪到最右边，和物流轨迹并排横着放；原来它在最左边只有 30px 宽，
                              「详情」两个字被挤成上下两行 */}
                          <td style={gridTdStyle}>
                            <button type="button" onClick={async () => {
                              const next = { ...openDetailsByOrder };
                              if (next[item.id]) { delete next[item.id]; } else {
                                next[item.id] = true;
                                if (!detailImagesCache[item.id]) {
                                  try { const imgs = await fetchShipmentImages(item.id); setDetailImagesCache((prev) => ({ ...prev, [item.id]: imgs })); } catch (e) { console.error("加载产品图失败:", item.id, item.trackingNo, e); }
                                }
                              }
                              setOpenDetailsByOrder(next);
                            }} className="row-act">
                              详情
                            </button>
                            {item.trackingNo ? <button onClick={() => openShipmentTrack({ trackingNo: item.trackingNo! })} className="row-act">物流轨迹</button> : <span style={{ fontSize: 11, color: "var(--t-faint)" }}>暂无轨迹</span>}
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="shipment-detail-row">
                            {/* 详情改成全屏弹窗：格子只作挂载点，内容用 position:fixed 铺满屏幕，
                                所以这一行不占高度，表格不会被撑开 */}
                            <td colSpan={CLIENT_COL_WIDTHS.length} style={{ padding: 0, border: "none" }}>
                              <DetailModal
                                title="运单详情"
                                subtitle={item.trackingNo ?? item.orderNo ?? "—"}
                                onClose={() => setOpenDetailsByOrder((prev) => ({ ...prev, [item.id]: false }))}
                              >
                                {/* 正文抽到 ShipmentDetailBody 共用（客服对话里点运单卡片弹的也是这一份，2026-10-06） */}
                                <ShipmentDetailBody item={item} images={images} onPreview={(src, alt) => setPreviewImage({ src, alt })} />
                              </DetailModal>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          ) : null /* 没查到过 / 查出来是空的 / 还没选分组：上面那块已经说了（查询中 / 无匹配订单 / 请先选择）。
                      原来这里再放一张「无匹配订单」，跟上面叠着：刚打开页面「正在加载订单」底下就写着「无匹配订单」（2026-12-25） */}
        </>

      </section>

      <section
        id="client-prealert"
        style={{ display: activeSection === "client-prealert" ? "block" : "none" }}
      >
        {/* 预报单管理 */}
        <div style={{ marginBottom: 14, border: "1px solid var(--l-soft)", borderRadius: 10, padding: 12, background: "var(--white)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{ fontWeight: 700, color: "var(--ink-legacy)", fontSize: 16 }}>预报单</div>
            <button type="button" onClick={() => setShowCreateModal(true)}
              style={{ border: "none", borderRadius: 6, padding: "8px 16px", background: "var(--c-blue)", color: "var(--white)", fontWeight: 500, fontSize: 13, cursor: "pointer" }}>创建预报单</button>
          </div>
          {/* 2026-08-31（条目47）：这个专页原来连「共多少条」都不显示，超过一页的老单翻不到
              也没人知道还有更多。补上总数和翻页，和首页那份共用同一套页码。 */}
          {/* 2026-08-31（条目47收尾）：搜索时换成搜索结果口径、藏起翻页按钮，口径和首页那份一致 */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            {prealertSearchActive ? (
              <div style={{ fontSize: 12, color: "var(--t-strong)" }}>搜到 {visiblePrealerts.length} 条{prealertSearchPool === null ? "（正在加载全部预报单…先只搜当前页）" : prealertTotal > 500 ? `（共 ${prealertTotal} 条，仅搜索前 500 条）` : ""}</div>
            ) : (
            <div style={{ fontSize: 12, color: "var(--t-strong)" }}>共 {prealertTotal} 条 · 第 {prealertPage}/{Math.max(1, Math.ceil(prealertTotal / pageSize))} 页</div>
            )}
            {prealertSearchActive ? null : (
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {/* 2026-09-01 竞态全扫（缺口④）：翻页不再直接改页码，改成发请求、成功后页码和数据一起落地（见 loadPrealertPage） */}
              <button type="button" onClick={() => void loadPrealertPage(Math.max(1, prealertPage - 1))} disabled={prealertPage <= 1} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "4px 12px", background: prealertPage <= 1 ? "var(--s-sunken)" : "var(--white)", color: prealertPage <= 1 ? "var(--t-faint)" : "var(--t-heading)", cursor: prealertPage <= 1 ? "default" : "pointer", fontSize: 12 }}>上一页</button>
              <button type="button" onClick={() => void loadPrealertPage(Math.min(Math.max(1, Math.ceil(prealertTotal / pageSize)), prealertPage + 1))} disabled={prealertPage >= Math.max(1, Math.ceil(prealertTotal / pageSize))} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "4px 12px", background: prealertPage >= Math.max(1, Math.ceil(prealertTotal / pageSize)) ? "var(--s-sunken)" : "var(--white)", color: prealertPage >= Math.max(1, Math.ceil(prealertTotal / pageSize)) ? "var(--t-faint)" : "var(--t-heading)", cursor: prealertPage >= Math.max(1, Math.ceil(prealertTotal / pageSize)) ? "default" : "pointer", fontSize: 12 }}>下一页</button>
            </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            <input value={prealertSearch} onChange={(e) => setPrealertSearch(e.target.value)}
              placeholder="搜索单号、品名…"
              style={{ flex: 1, border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 12px", fontSize: 13 }} />
          </div>
          {prealerts.length === 0 ? (
            <div style={{ color: "var(--t-strong)", fontSize: 13, padding: "20px 0", textAlign: "center" }}>暂无预报单</div>
          ) : (
                        <div style={{ overflowX: "auto" }}>
              <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr style={{ borderBottom: "2px solid var(--l-soft)", textAlign: "left", background: "var(--s-cool)" }}>
                  <th style={{ padding: "6px 8px", fontWeight: 600 }}>唛头</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>预报单号</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>品名</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>尺寸(cm)</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>体积(m³)</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>重量(kg)</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>件</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>运输</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>状态</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>备注</th><th style={{ padding: "6px 8px", fontWeight: 600 }}>操作</th>
                </tr></thead>
                <tbody>
                  {/* 2026-08-31（条目47）：删掉这里原来的 .slice(0, pageSize) —— 现在后端按页返回，
                      再切一刀会把整页数据砍半。搜索改在 visiblePrealerts 里统一做：
                      搜索词非空时筛的是一次拉回的前 500 条池子，不再只筛当前页。 */}
                  {visiblePrealerts.map((item) => {
                    const isShipped = item.approvalStatus === "shipped";
                    // 状态格按审批状态四种分开说（修复第 1 轮）：员工建的 / 到货通知转出来的是「已审核」，不是「已发货」
                    const { label: sLabel, color: sColor, bg: sBg } = prealertStatusTag(item.approvalStatus);
                    return (
                      <tr key={item.id} style={{ borderBottom: "1px solid var(--l-soft)" }}>
                        <td style={{ padding: "6px 8px", fontFamily: "monospace", color: "#14171D", fontSize: 12 }}>{item.clientId || "—"}</td>
                        <td style={{ padding: "6px 8px", fontFamily: "monospace", fontSize: 11 }}>{item.orderNo || "—"}<br /><span style={{ fontSize: 10, color: "var(--t-muted)" }}>{item.trackingNo || ""}</span></td>
                        {/* 品名带全部产品名（2026-09-11）：itemName 只存了第一个产品名，
                            一票「鞋 / 包 / 帽」的预报单原来只显示「鞋」。右边尺寸那列本来就是按产品行拼的。 */}
                        <td style={{ padding: "6px 8px" }}>{productNamesLabel(item.products, item.itemName) || "—"}</td>
                        <td style={{ padding: "6px 8px", fontSize: 11, whiteSpace: "nowrap" }}>{(() => { const dims = (item.products ?? []).map((p: any) => (p.lengthCm && p.widthCm && p.heightCm ? p.lengthCm + "×" + p.widthCm + "×" + p.heightCm : null)).filter(Boolean).join(", "); return dims || "—"; })()}</td>
                        <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }} className="col-num">{item.volumeM3 != null ? Number(item.volumeM3).toFixed(3) : "—"}</td>
                        <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }} className="col-num">{item.weightKg != null ? Number(item.weightKg).toFixed(2) : "—"}</td>
                        <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }} className="col-num">{packageCountText(item.packageCount, item.packageUnit === "box" ? "箱" : "袋")}</td>
                        <td style={{ padding: "6px 8px" }}>{transportTag(item.transportMode)}</td>
                        <td style={{ padding: "6px 8px" }}><span style={{ fontSize: 11, fontWeight: 500, color: sColor, background: sBg, padding: "2px 6px", borderRadius: 4 }}>{sLabel}</span></td>
                        <td style={{ padding: "6px 8px", fontSize: 12, maxWidth: 80, overflow: "hidden", textOverflow: "ellipsis" }} title={item.remark || ""}>{item.remark || ""}</td>
                        <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>
                          {item.trackingNo ? <button type="button" onClick={() => openShipmentTrack({ trackingNo: item.trackingNo! })} style={{ border: "1px solid var(--c-blue)", borderRadius: 4, padding: "2px 8px", fontSize: 11, background: "var(--c-blue-bg)", color: "var(--c-blue)", cursor: "pointer" }}>物流轨迹</button> : <span style={{ fontSize: 11, color: "var(--t-faint)" }}>暂无物流轨迹</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

          )}

        </div>

      </section>

      {message ? <p style={{ marginTop: 12, color: message.includes("失败") ? "var(--c-red-deep)" : "var(--c-green-deep)" }}>{message}</p> : null}

      {/* 创建预报单弹窗 */}
      {showCreateModal && (
        <div style={{ position: "fixed", inset: 0, zIndex: 50, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.4)", padding: 16 }}>
          <div className="client-prealert-dialog shipment-workbench" role="dialog" aria-labelledby="client-prealert-create-heading" aria-busy={prealertSubmitting} style={{ width: "100%", maxWidth: 1200, maxHeight: "90vh", overflow: "auto", background: "var(--white)", borderRadius: 12, padding: 24, boxShadow: "0 20px 60px rgba(0,0,0,0.3)" }}>
            <h3 id="client-prealert-create-heading" style={{ margin: "0 0 16px", fontSize: 18, fontWeight: 600 }}>创建预报单</h3>
            <fieldset disabled={prealertSubmitting} style={{ display: "grid", gap: 10, minWidth: 0, border: 0, padding: 0, margin: 0 }}>
              <label className="client-prealert-field"><span>仓库（必填）</span><select value={form.warehouseId} onChange={(e) => setForm((v) => ({ ...v, warehouseId: e.target.value }))} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13 }}>
                <option value="">选择仓库</option>
                {warehouseOptions.map((w) => (<option key={w.id} value={w.id}>{w.label}</option>))}
              </select></label>
              {/* Multi-product section */}
              <div className="client-prealert-products">
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8, color: "var(--t-strong)" }}>产品列表</div>
                {formProducts.length === 0 ? (
                  <>
                    <label className="client-prealert-field"><span>品名（必填）</span><input value={form.itemName} onChange={(e) => setForm((v) => ({ ...v, itemName: e.target.value }))} placeholder="品名 *" style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13, width: "100%" }} /></label>
                    {/* 没有分产品行时，整票一个货型（2026-09-11） */}
                    <label className="client-prealert-field"><span>货型</span><select value={form.cargoType} onChange={(e) => setForm((v) => ({ ...v, cargoType: e.target.value }))} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13, width: "100%" }}>{CARGO_TYPES.map((value) => (<option key={value} value={value}>{CARGO_TYPE_ZH[value]}</option>))}</select></label>
                  </>
                ) : null}
                {formProducts.map((p, i) => {
                  const pPkg = Number(p.packageCount) || 0;
                  const pL = Number(p.lengthCm) || 0;
                  const pW = Number(p.widthCm) || 0;
                  const pH = Number(p.heightCm) || 0;
                  const pWt = Number(p.weightKg) || 0;
                  const prodVol = (pL > 0 && pW > 0 && pH > 0) ? (pL * pW * pH * pPkg) / 1_000_000 : 0;
                  const prodWt = pWt * pPkg;
                  return (
                  <div key={i} className="client-prealert-product">
                    <div className="client-prealert-product-heading">产品 {i + 1}</div>
                    <div className="client-prealert-product-fields">
                    <label className="client-prealert-field client-prealert-field--wide"><span>品名</span><input value={p.itemName} onChange={(e) => setFormProducts((v) => { const n = [...v]; n[i] = { ...n[i], itemName: e.target.value }; return n; })} placeholder="品名" style={{ border: "1px solid var(--l-strong)", borderRadius: 4, padding: "4px 6px", fontSize: 12 }} /></label>
                    <label className="client-prealert-field"><span>箱数</span><input type="number" value={p.packageCount} onChange={(e) => setFormProducts((v) => { const n = [...v]; n[i] = { ...n[i], packageCount: e.target.value }; return n; })} placeholder="箱数" style={{ border: "1px solid var(--l-strong)", borderRadius: 4, padding: "4px 6px", fontSize: 12 }} /></label>
                    <label className="client-prealert-field"><span>长（cm）</span><input type="number" step="0.01" value={p.lengthCm} onChange={(e) => setFormProducts((v) => { const n = [...v]; n[i] = { ...n[i], lengthCm: e.target.value }; return n; })} placeholder="长cm" style={{ border: "1px solid var(--l-strong)", borderRadius: 4, padding: "4px 6px", fontSize: 12 }} /></label>
                    <label className="client-prealert-field"><span>宽（cm）</span><input type="number" step="0.01" value={p.widthCm} onChange={(e) => setFormProducts((v) => { const n = [...v]; n[i] = { ...n[i], widthCm: e.target.value }; return n; })} placeholder="宽cm" style={{ border: "1px solid var(--l-strong)", borderRadius: 4, padding: "4px 6px", fontSize: 12 }} /></label>
                    <label className="client-prealert-field"><span>高（cm）</span><input type="number" step="0.01" value={p.heightCm} onChange={(e) => setFormProducts((v) => { const n = [...v]; n[i] = { ...n[i], heightCm: e.target.value }; return n; })} placeholder="高cm" style={{ border: "1px solid var(--l-strong)", borderRadius: 4, padding: "4px 6px", fontSize: 12 }} /></label>
                    <label className="client-prealert-field"><span>单箱数量</span><input type="number" value={p.productQuantity} onChange={(e) => setFormProducts((v) => { const n = [...v]; n[i] = { ...n[i], productQuantity: e.target.value }; return n; })} placeholder="单箱数量" style={{ border: "1px solid var(--l-strong)", borderRadius: 4, padding: "4px 6px", fontSize: 12 }} /></label>
                    <label className="client-prealert-field"><span>单箱重量（kg）</span><input type="number" step="0.01" value={p.weightKg} onChange={(e) => setFormProducts((v) => { const n = [...v]; n[i] = { ...n[i], weightKg: e.target.value }; return n; })} placeholder="单箱重量kg" style={{ border: "1px solid var(--l-strong)", borderRadius: 4, padding: "4px 6px", fontSize: 12 }} /></label>
                    <label className="client-prealert-field client-prealert-field--wide"><span>国内快递单号</span><input value={p.domesticTrackingNo || ""} onChange={(e) => setFormProducts((v) => { const n = [...v]; n[i] = { ...n[i], domesticTrackingNo: e.target.value }; return n; })} placeholder="货拉拉" style={{ border: "1px solid var(--l-strong)", borderRadius: 4, padding: "4px 6px", fontSize: 12 }} /></label>
                    {/* 货型（2026-09-11）：下拉只给三个值，客户填不出第四种写法 */}
                    <label className="client-prealert-field"><span>货型</span><select value={p.cargoType || "normal"} onChange={(e) => setFormProducts((v) => { const n = [...v]; n[i] = { ...n[i], cargoType: e.target.value }; return n; })} style={{ border: "1px solid var(--l-strong)", borderRadius: 4, padding: "4px 6px", fontSize: 12 }}>{CARGO_TYPES.map((value) => (<option key={value} value={value}>{CARGO_TYPE_ZH[value]}</option>))}</select></label>
                    <div className="client-prealert-field"><span>本项体积（m³）</span><output>{prodVol > 0 ? prodVol.toFixed(3) : "---"}</output></div>
                    <div className="client-prealert-field"><span>本项重量（kg）</span><output>{prodWt > 0 ? prodWt.toFixed(2) : "---"}</output></div>
                    </div>
                    <button type="button" aria-label={`删除产品 ${i + 1}`} onClick={() => setFormProducts((v) => v.filter((_, j) => j !== i))} style={{ border: "1px solid #fca5a5", borderRadius: 4, padding: "4px 6px", fontSize: 11, background: "var(--white)", color: "var(--c-red-2)", cursor: "pointer" }}>×</button>
                  </div>
                );})}
                {(() => {
                  const totalVol = formProducts.reduce((s, p) => {
                    const pkg = Number(p.packageCount) || 0;
                    const l = Number(p.lengthCm) || 0;
                    const w = Number(p.widthCm) || 0;
                    const h = Number(p.heightCm) || 0;
                    return s + ((l > 0 && w > 0 && h > 0) ? (l * w * h * pkg) / 1_000_000 : 0);
                  }, 0);
                  const totalWt = formProducts.reduce((s, p) => {
                    const pkg = Number(p.packageCount) || 0;
                    const wt = Number(p.weightKg) || 0;
                    return s + wt * pkg;
                  }, 0);
                  return (
                    <div style={{ fontSize: 12, fontWeight: 600, padding: "4px 0", color: "var(--c-blue)", textAlign: "right" }}>
                      合计：总体积 {totalVol.toFixed(3)}m³  |  总重量 {totalWt.toFixed(2)}kg
                    </div>
                  );
                })()}
                <button type="button" onClick={() => setFormProducts((v) => [...v, { itemName: "", packageCount: "", lengthCm: "", widthCm: "", heightCm: "", productQuantity: "", weightKg: "", domesticTrackingNo: "", cargoType: "normal" }])} style={{ border: "1px dashed var(--c-blue)", borderRadius: 4, padding: "4px 10px", fontSize: 12, background: "var(--white)", color: "var(--c-blue)", cursor: "pointer", marginTop: 4 }}>+ 添加产品</button>
              </div>
              <div style={{ fontSize: 12, color: "var(--t-strong)", marginTop: 4 }}>
                输入长宽高和箱/袋数后，体积自动计算（长×宽×高÷1,000,000×箱数）
              </div>
              <div className="client-prealert-dimensions">
                <label className="client-prealert-field"><span>长（cm）</span><input type="number" min={0} step="0.01" value={form.lengthCm} onChange={(e) => updateOrderDimensions({ lengthCm: e.target.value })} placeholder="长（cm）" style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13 }} /></label>
                <label className="client-prealert-field"><span>宽（cm）</span><input type="number" min={0} step="0.01" value={form.widthCm} onChange={(e) => updateOrderDimensions({ widthCm: e.target.value })} placeholder="宽（cm）" style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13 }} /></label>
                <label className="client-prealert-field"><span>高（cm）</span><input type="number" min={0} step="0.01" value={form.heightCm} onChange={(e) => updateOrderDimensions({ heightCm: e.target.value })} placeholder="高（cm）" style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13 }} /></label>
              </div>
              <div className="client-prealert-totals">
                <label className="client-prealert-field"><span>包装单位</span><select value={form.packageUnit} onChange={(e) => setForm((v) => ({ ...v, packageUnit: e.target.value as "bag"  |  "box" }))} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13 }}>
                  <option value="box">箱</option>
                  <option value="bag">袋</option>
                </select></label>
                <label className="client-prealert-field"><span>箱/袋数</span><input type="number" value={form.packageCount} onChange={(e) => updateOrderDimensions({ packageCount: e.target.value })} placeholder="箱/袋数" style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13 }} /></label>
                <label className="client-prealert-field"><span>总体积（m³）{productVolumeLocked ? "（按产品行自动算）" : ""}</span><input type="number" step="0.001" value={form.volumeM3} readOnly={productVolumeLocked} onChange={(e) => setForm((v) => ({ ...v, volumeM3: e.target.value }))} placeholder="总体积（m³）" style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13 }} /></label>
                <label className="client-prealert-field"><span>总重量（kg）{productWeightLocked ? "（按产品行自动算）" : ""}</span><input type="number" step="0.01" value={form.weightKg ?? ""} readOnly={productWeightLocked} onChange={(e) => setForm((v) => ({ ...v, weightKg: e.target.value }))} placeholder="总重量(kg)" style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13 }} /></label>
              </div>
              {/* 「预报单号（留空自动生成）」那一格拿掉了（2026-09-28 审查报告）：后端从来不用客户填的号、一律自动生成，
                  客户填了个号，建完单一看号码不是自己填的那个 */}
              <label className="client-prealert-field"><span>国内快递单号</span><input value={form.domesticTrackingNo} onChange={(e) => setForm((v) => ({ ...v, domesticTrackingNo: e.target.value }))} placeholder="国内快递单号" style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13 }} /></label>
              <label className="client-prealert-field"><span>运输方式（必填）</span><select value={form.transportMode} onChange={(e) => setForm((v) => ({ ...v, transportMode: e.target.value as "sea"  |  "land" }))} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13 }}>
                <option value="">运输方式 *</option>
                <option value="sea">海运</option>
                <option value="land">陆运</option>
              </select></label>
              


            </fieldset>
            {/* 产品图片上传 */}
            <div style={{ marginTop: 10, border: "1px dashed var(--l-strong)", borderRadius: 8, padding: 10 }}>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6, color: "var(--t-strong)" }}>产品图片（可选，可多选）</div>
              <input type="file" multiple accept="image/*" aria-label="上传产品图片" disabled={prealertSubmitting} onChange={(e) => {
                const picked = Array.from(e.target.files || []);
                /* 电脑上显示不了的格式（HEIC、TIFF、SVG……）不加进来、说清哪几张（2026-10-18 全系统审查 E-6）：
                   原来照样传，后端存成 .jpg，单子建好了图却是破的 */
                const issues = picked.map((f) => photoTypeIssue(f)).filter(Boolean);
                const files = picked.filter((f) => !photoTypeIssue(f));
                if (issues.length) setToast(`这次选了 ${picked.length} 张，加了 ${files.length} 张。${issues.join("；")}`);
                setPrealertImageFiles(files);
                setPrealertImagePreviews(files.map(f => URL.createObjectURL(f)));
              }} style={{ fontSize: 12 }} />
              {prealertImagePreviews.length > 0 && (
                <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                  {prealertImagePreviews.map((url, i) => (
                    <div key={i} style={{ position: "relative" }}>
                      <img src={url} alt={`待上传产品图片 ${i + 1}`} style={{ width: 60, height: 60, objectFit: "cover", borderRadius: 4, border: "1px solid var(--l-soft)" }} />
                      <button type="button" aria-label={`删除产品图片 ${i + 1}`} disabled={prealertSubmitting} onClick={() => {
                        setPrealertImageFiles(f => f.filter((_, j) => j !== i));
                        setPrealertImagePreviews(p => p.filter((_, j) => j !== i));
                      }} style={{ position: "absolute", top: -6, right: -6, border: "1px solid #fca5a5", borderRadius: 10, width: 18, height: 18, fontSize: 10, background: "var(--white)", color: "var(--c-red-2)", cursor: "pointer", padding: 0, lineHeight: 1 }}>×</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
              <button type="button" disabled={prealertSubmitting} onClick={() => { setShowCreateModal(false); setPrealertImageFiles([]); setPrealertImagePreviews([]); }} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 16px", fontSize: 13, background: "var(--white)", cursor: "pointer", color: "var(--t-strong)" }}>取消</button>
              <button type="button" disabled={prealertSubmitting} onClick={async () => {
                if (prealertSubmitInFlight.current) return;
                { const unnamed = unnamedFilledRowIssue(formProducts); if (unnamed) { setToast(unnamed); return; } }
                const hasProducts = formProducts.length > 0 && formProducts.some((p) => p.itemName.trim());
                if (!hasProducts && !form.itemName) { setToast("请填写品名"); return; }
                if (!form.transportMode || !form.warehouseId) { setToast("请填写必填项"); return; }
                // ⚠️ 箱数没填就得让客户补，不能悄悄当成 1 箱（2026-08-29 补）
                if (hasProducts) {
                  const rowIssue = validateProductRows(formProducts.filter((p) => p.itemName.trim()));
                  if (rowIssue) { setToast(rowIssue); return; }
                }
                prealertSubmitInFlight.current = true;
                setPrealertSubmitting(true);
                try {
                  const payload: any = { ...form, packageCount: +form.packageCount || 0, weightKg: form.weightKg ? +form.weightKg : undefined, volumeM3: form.volumeM3 ? +form.volumeM3 : undefined, transportMode: form.transportMode as "sea"  |  "land", trackingNo: form.trackingNo?.trim() || undefined };
                  if (hasProducts) {
                    payload.products = formProducts.filter((p) => p.itemName.trim()).map((p) => ({ itemName: p.itemName.trim(), packageCount: packageCountForPayload(p.packageCount), lengthCm: p.lengthCm ? Number(p.lengthCm) : undefined, widthCm: p.widthCm ? Number(p.widthCm) : undefined, heightCm: p.heightCm ? Number(p.heightCm) : undefined, productQuantity: p.productQuantity ? Number(p.productQuantity) : undefined, weightKg: p.weightKg ? Number(p.weightKg) : undefined, domesticTrackingNo: p.domesticTrackingNo?.trim() || "货拉拉", cargoType: p.cargoType || "normal" }));
                    payload.itemName = payload.products[0].itemName;
                    // 整票记最严的那个（特别 > 敏感 > 商检 > 普货），跟批量导入同一个口径
                    payload.cargoType = strictestCargoType(payload.products.map((x: any) => x.cargoType));
                  }
                  const result = await createClientPrealert(payload);
                  /* 2026-09-29（老板选 A）：图片没传上的要告诉客户是哪张、为什么。
                     原来 catch 里什么都不做，照样提示「预报单创建成功」—— 客户以为图传好了，员工那边却看不到图。 */
                  const failedImages: string[] = [];
                  if (prealertImageFiles.length > 0) {
                    for (const file of prealertImageFiles) {
                      try {
                        const base64 = await new Promise<string>((resolve, reject) => {
                          const reader = new FileReader();
                          reader.onload = () => resolve((reader.result as string).split(",")[1]);
                          reader.onerror = () => reject(new Error("读取图片失败"));
                          reader.onabort = () => reject(new Error("图片读取已取消"));
                          reader.readAsDataURL(file);
                        });
                        await uploadStaffOrderProductImage({ orderId: result.prealertId, fileName: file.name, mime: file.type || "image/jpeg", contentBase64: base64 });
                      } catch (e) {
                        // 原因末尾自带的句号去掉，下面拼成一整句时才不会出现「。。」（2026-09-29 页面实测看到）
                        failedImages.push(`「${file.name}」${(e instanceof Error ? e.message : "上传失败").replace(/[。.\s]+$/, "")}`);
                      }
                    }
                  }
                  setToast(failedImages.length === 0
                    ? "预报单创建成功"
                    : `预报单已创建，但有 ${failedImages.length} 张图片没传上：${failedImages.join("；")}。请把这几张压缩后联系客服补上。`);
                  setShowCreateModal(false);
                  setForm({ warehouseId: "", itemName: "", packageCount: "", packageUnit: "box" as "bag"  |  "box", lengthCm: "", widthCm: "", heightCm: "", weightKg: "", volumeM3: "", trackingNo: "", domesticTrackingNo: "", transportMode: "" as ""  |  "sea"  |  "land", cargoType: "normal", receiverNameTh: "", receiverPhoneTh: "", receiverAddressTh: "" });
                  setFormProducts([]);
                  autoTotalsRef.current = { volumeM3: null, weightKg: null }; // 建完单清空「上次自动填的」记录
                  setPrealertImageFiles([]);
                  setPrealertImagePreviews([]);
                  await refreshMainData();
                } catch (error) {
                  // 把后端的中文原因说出来（dsh 复核 2026-09-29：比如「重量必须是不小于 0 的数字」，原来只弹「创建失败」，客户不知道改哪）
                  // 断网 / 连不上时浏览器给的是英文「Failed to fetch」（这条请求不走 apiRequest 的中文兜底），换成中文（dsh 复查）
                  const why = error instanceof TypeError ? "网络连接异常，请检查网络后重试" : error instanceof Error ? error.message : "";
                  setToast(why ? `创建失败：${why}` : "创建失败");
                }
                finally { prealertSubmitInFlight.current = false; setPrealertSubmitting(false); }
              }} style={{ border: "none", borderRadius: 6, padding: "8px 16px", fontSize: 13, background: "var(--c-blue)", color: "var(--white)", fontWeight: 500, cursor: "pointer" }}>
                {prealertSubmitting ? "提交中…" : "提交"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2026-08-31（条目48）：原来这里有个完整的「编辑预报单」弹窗，
          但 2026-06-28 列表改版后页面上就没有任何按钮能打开它，纯死代码，已删。 */}
      <Toast open={toast.length > 0} message={toast} duration={toastDuration} />
      <section id="client-fcl" style={{ display: activeSection === "client-fcl" ? "block" : "none" }}>
        <FclInquiryPanel visible={activeSection === "client-fcl"} onToast={setToast} />
      </section>
      {previewImage && (
        <div
          onClick={() => setPreviewImage(null)}
          style={{
            position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", zIndex: 9999,
            display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer",
          }}
        >
          <img
            src={previewImage.src}
            alt={previewImage.alt}
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "90vw", maxHeight: "90vh", objectFit: "contain", borderRadius: 8, boxShadow: "0 8px 32px rgba(0,0,0,0.4)" }}
          />
        </div>
      )}
    </>
  );
}
