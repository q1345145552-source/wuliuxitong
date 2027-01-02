"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isOriginTransferStatus, TRANSFER_LOCKED_MESSAGE } from "../../../../../../packages/shared-types/shipment-status";
import { isLoadingMode, loadingModeName as MODE_ZH, loadingModeProblem, requiresLoadingCheck } from "../../../../../../packages/shared-types/loading-mode";
import Toast from "../../../modules/layout/Toast";
import SearchingState from "../../../modules/layout/SearchingState";
import { getOptionalSession } from "../../../auth/auth-session";
import { openShipmentTrack } from "../../../modules/shipment/ShipmentTrackModal";
import { createQueryGate, createRequestGate } from "../../../modules/shared/request-gate";
import { useLiveRefresh } from "../../../modules/realtime/useRealtime";
import { createYieldGuard } from "../../../modules/realtime/yield-guard";
import { useIsPhone } from "../../../modules/layout/useIsPhone";
import { blockingDialogOpen } from "../../../modules/layout/blocking-dialog";
import { downloadContainerCustomerWorkbook, downloadContainerDispatchWorkbook } from "../../../modules/lastmile/exportDispatchWorkbooks";
import {
  fetchLoadingManifests,
  createLoadingManifest,
  fetchLoadingManifestDetail,
  fetchLoadingShipmentMap,
  addShipmentToManifest,
  removeShipmentFromManifest,
  fetchStaffShipments,
  deleteContainer,
  updateContainerStatus,
  undoContainerStatus,
  fetchUndoPreview,
  setManifestTransportMode,
  type UnloadReason,
  type LoadingManifestItem,
  type LoadingManifestDetail,
  type ShipmentItem,
} from "../../../services/business-api";
import { beijingDate, beijingNowMinute } from "../../../modules/shared/beijing-date";
import { checkPushTime } from "../../../modules/staff/container-push-time";
import { pickContainerAfterSearch } from "../../../modules/staff/container-search-open";
import { formatTime } from "../../../modules/shipment/track-time";
import { Finance2HoldPanel } from "../../../components/finance2/Finance2HoldPanel";
import { FINANCE2_HOLD_EVENT } from "../../../services/finance2-holds-api";
// 员工端「中文 / ไทย」（第 106 轮）：界面文字走词条；中文那份就是原来写死的话。数据、导出的 Excel、扣货面板照旧中文
import { readStaffLang, staffErrorNow as errNow, staffNoticeNow as noticeNow, staffTextNow as tn, useStaffLang } from "../../../modules/staff-i18n/useStaffLang";
import { containerStatusIn, loadingModeNameTh, loadingModeProblemTh, shipmentStatusIn, WAREHOUSE_TH } from "../../../modules/staff-i18n/labels";
import type { StaffLang } from "../../../modules/staff-i18n/lang";

const STATUS_LABEL: Record<string, string> = {
  LOADING: "装柜中",
  SEALED: "已封柜",
  DELAY_DEPARTED: "延迟开船",
  // 2026-08-13 新增 8 个环节 + 出口已放行海运也走。跟后端 CONTAINER_STATUS_LABEL 一份口径。
  HOLD_LOADING: "暂缓柜",
  CUSTOMS_INSPECT_CN: "国内海关查验",
  INSPECT_CLEARED_CN: "国内查验放行",
  ETA_UPDATED: "到港时间更新",
  PORT_CLOSED: "港口封港暂停作业",
  BERTHED: "已靠泊",
  CUSTOMS_INSPECT_TH: "泰国海关查验",
  INSPECT_CLEARED_TH: "泰国查验放行",
  DELIVERY_BOOKED: "预约派送",
  IN_TRANSIT: "运输中",
  DELAY_IN_TRANSIT: "延迟运输",
  ARRIVED: "已到港",
  CUSTOMS: "清关中",
  CUSTOMS_CLEARED: "清关已放行",
  UNLOADING: "正在卸柜",
  IN_WAREHOUSE_TH: "已到仓",
  // 这两步由尾端派送推进，装柜页不能推，但筛选下拉里要能选，所以标签必须有
  // （2026-08-06 把筛选项改成从这张表生成后，漏了这两个会显示成英文代码）
  OUT_FOR_DELIVERY: "派送中",
  SIGNED: "已签收",
  // 陆运专属环节（2026-08-06）
  AT_PORT_CN: "到达凭祥口岸",
  EXPORT_CLEARED: "出口已放行",
  IN_VIETNAM: "过境越南",
  LAOS_CLEARED: "老挝边境已放行",
  BORDER_DELAY: "口岸滞留",
  CUSTOMS_INSPECT: "海关查验",
};

// 顺序必须与后端 containers/status-flow.ts 的 CONTAINER_STATUS_FLOW 一致
// （最后的 OUT_FOR_DELIVERY / SIGNED 不在这里 —— 那两步归尾端派送推，装柜页不能推）
const STATUS_FLOW = ["LOADING", "HOLD_LOADING", "SEALED", "CUSTOMS_INSPECT_CN", "INSPECT_CLEARED_CN", "EXPORT_CLEARED", "DELAY_DEPARTED", "ETA_UPDATED", "PORT_CLOSED", "BERTHED", "IN_TRANSIT", "DELAY_IN_TRANSIT", "ARRIVED", "CUSTOMS_INSPECT_TH", "INSPECT_CLEARED_TH", "CUSTOMS", "CUSTOMS_CLEARED", "UNLOADING", "IN_WAREHOUSE_TH", "DELIVERY_BOOKED"] as const;

/**
 * 陆运流程（2026-08-06）。陆运走陆路口岸，没有「开船」「到港」。
 * 顺序必须与后端 CONTAINER_STATUS_FLOW_LAND 一致，改一边必须改另一边。
 */
const STATUS_FLOW_LAND = ["LOADING", "SEALED", "CUSTOMS_INSPECT_CN", "INSPECT_CLEARED_CN", "AT_PORT_CN", "BORDER_DELAY", "EXPORT_CLEARED", "IN_VIETNAM", "CUSTOMS_INSPECT", "LAOS_CLEARED", "CUSTOMS", "CUSTOMS_CLEARED", "UNLOADING", "IN_WAREHOUSE_TH"] as const;

/**
 * 顶部「状态」筛选的可选项，**按运输方式分开**（2026-08-06 用户要求：
 * 「先选择是海运还是陆运，然后再去选择对应的状态，这柜是选的陆运，那么运输状态只会出现陆运的」）。
 * 比上面两条流程多了尾端的派送中/已签收 —— 那两个不是装柜页推进的，但可以拿来筛。
 */
const FILTER_STATUSES_SEA = ["LOADING", "HOLD_LOADING", "SEALED", "CUSTOMS_INSPECT_CN", "INSPECT_CLEARED_CN", "EXPORT_CLEARED", "DELAY_DEPARTED", "ETA_UPDATED", "PORT_CLOSED", "BERTHED", "IN_TRANSIT", "DELAY_IN_TRANSIT", "ARRIVED", "CUSTOMS_INSPECT_TH", "INSPECT_CLEARED_TH", "CUSTOMS", "CUSTOMS_CLEARED", "UNLOADING", "IN_WAREHOUSE_TH", "DELIVERY_BOOKED", "OUT_FOR_DELIVERY", "SIGNED"] as const;
const FILTER_STATUSES_LAND = ["LOADING", "SEALED", "CUSTOMS_INSPECT_CN", "INSPECT_CLEARED_CN", "AT_PORT_CN", "BORDER_DELAY", "EXPORT_CLEARED", "IN_VIETNAM", "CUSTOMS_INSPECT", "LAOS_CLEARED", "CUSTOMS", "CUSTOMS_CLEARED", "UNLOADING", "IN_WAREHOUSE_TH", "OUT_FOR_DELIVERY", "SIGNED"] as const;

/**
 * 每个状态默认的下一站，与后端 status-flow.ts 的两张表一致；员工可以改。
 *
 * ⚠️ 必须分海运陆运。「已封柜」两条流程都有，原来只有一张表、填的是陆运的走法，
 *    海运柜推到已封柜就被写成「广西凭祥出口」—— 海运不走凭祥口岸。
 */
const NEXT_STOP_DEFAULT_SEA: Record<string, string> = {
  SEALED: "装船开船",
  IN_TRANSIT: "泰国港口",
  ARRIVED: "泰国清关",
  CUSTOMS_CLEARED: "泰国仓库",
};

const NEXT_STOP_DEFAULT_LAND: Record<string, string> = {
  SEALED: "广西凭祥出口",
  AT_PORT_CN: "排队出关口",
  EXPORT_CLEARED: "过境越南",
  IN_VIETNAM: "老挝",
  LAOS_CLEARED: "泰国边境",
  BORDER_DELAY: "排队出关口",
  // 海关查验=越南口岸抽查，下一步是老挝；跟后端 status-flow.ts 同步改（2026-08-31）
  CUSTOMS_INSPECT: "老挝",
  CUSTOMS_CLEARED: "泰国仓库",
};

/** 和后端 nextStopOf 一个口径：陆运走陆运，其余（含没标运输方式的老柜子）走海运 */
const nextStopDefault = (status: string, transportMode: string | null | undefined): string =>
  (transportMode === "land" ? NEXT_STOP_DEFAULT_LAND : NEXT_STOP_DEFAULT_SEA)[status] ?? "";

const WAREHOUSE_ZH: Record<string, string> = {
  wh_yiwu_01: "义乌仓",
  wh_guangzhou_01: "广州仓",
  wh_dongguan_01: "东莞仓",
  wh_shenzhen_01: "深圳仓",
};

/* 运单状态的中文对照原来这个文件自己抄了一份，直接按原样查表、不转小写，
   后端发的是 outForDelivery（驼峰），表里只有 outfordelivery（全小写）→ 查不到，
   页面上就漏出了英文。2026-08-10 改用三端唯一那份 shipmentStatusZh()：
   它查表前统一转小写，查不到也返回「未知状态」并在控制台报一条，不会再漏英文。 */

/* 柜子状态一律黑字，不用颜色区分（2026-08-10 用户定的：「不要颜色，就是黑色就行了」）。
   原来只有 4 个状态有颜色、其余没有，本来就不整齐，索性全去掉。 */
const STATUS_COLOR: Record<string, string> = {};

const inputStyle = { border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 12px", fontSize: 13, background: "var(--white)" } as const;

/* 第 106 轮：几样名字按语言给（中文照旧查上面那几张表 / loadingModeName，一个字不变） */
const statusIn = (lang: StaffLang, status: string) => containerStatusIn(lang, status, STATUS_LABEL);
/** 回调里用：按现在的语言 */
const statusNow = (status: string) => statusIn(readStaffLang(), status);
const modeIn = (lang: StaffLang, mode: string | null | undefined) => (lang === "th" ? loadingModeNameTh(mode) : MODE_ZH(mode));
const warehouseIn = (lang: StaffLang, id: string) => (lang === "th" ? WAREHOUSE_TH[id] ?? WAREHOUSE_ZH[id] ?? id : WAREHOUSE_ZH[id] ?? id);

/** 刷新柜子列表：silent = 有变化时悄悄重拉；fromSearch = 员工点了「搜索」，搜完右边换成搜出来的柜（2027-01-02 老板） */
type LoadListOpts = { silent?: boolean; fromSearch?: boolean };

export default function StaffContainerLoadingPage() {
  const { lang, t } = useStaffLang();
  const statusName = (status: string) => statusIn(lang, status);
  const modeName = (mode: string | null | undefined) => modeIn(lang, mode);
  const [query, setQuery] = useState("");
  const [searchTrackingNo, setSearchTrackingNo] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [modeFilter, setModeFilter] = useState("");
  const [list, setList] = useState<LoadingManifestItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  /* 删柜子只有超管能做（接口 DELETE /admin/containers 只许 admin）。员工端原来也显示「删除柜子」，
     员工点了只会报没权限（2026-09-28 审查报告第 25 条）。挂载后再读登录信息，免得服务端首屏和浏览器对不上。 */
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => { setIsAdmin(getOptionalSession()?.role === "admin"); }, []);
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({ warehouse: "wh_yiwu_01", transportMode: "sea", voyage: "", vesselName: "", containerNo: "" });
  const [creating, setCreating] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [exportingContainerId, setExportingContainerId] = useState("");
  /* 按客户导出派送单（2026-12-14 老板「要」）：展开的客户列表、正在导的是哪个柜的哪个客户（`柜id:唛头`） */
  const [customerExportOpen, setCustomerExportOpen] = useState(false);
  const [exportingCustomerKey, setExportingCustomerKey] = useState("");
  const customerExportRef = useRef<AbortController | null>(null);
  useEffect(() => () => customerExportRef.current?.abort(), []);
  const cancelCustomerExport = () => {
    customerExportRef.current?.abort();
    customerExportRef.current = null;
    setExportingCustomerKey("");
  };
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<LoadingManifestDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  /** 2026-09-02 复核整改：详情加载失败的提示。失败时旧详情已被清空，详情区靠它显示「加载失败 + 点击重试」 */
  const [detailError, setDetailError] = useState("");
  const [adding, setAdding] = useState(false);
  const [statusRemark, setStatusRemark] = useState("");
  /** 这一步发生的时间（北京时间 2026-10-14T15:30）。空 = 没改过，按「现在」推（2026-10-14 老板：默认现在、可以改，常差一两天） */
  const [statusTime, setStatusTime] = useState("");
  /** 时间框没改过时显示的「现在」：换柜子、选状态、点进框里、推完一次都重新取（不每秒跳，免得员工正在选的时候框里的值变了） */
  const [nowShown, setNowShown] = useState(() => beijingNowMinute());
  /** 时间框能选的最晚时间（现在） */
  const [maxNow, setMaxNow] = useState(() => beijingNowMinute());
  const timeInputRef = useRef<HTMLInputElement>(null);
  /** 推进请求在路上的柜子：那个柜的按钮变灰显示「推进中…」，防连点推两次。按柜记 —— 柜 A 在推时切到柜 B 照样能推 B
      （ref 管同一拍里的连点，state 管按钮样子；Codex / dsh 10-14 第 4 轮：原来整页一个开关，A 卡住 B 也推不了） */
  const [pushingIds, setPushingIds] = useState<string[]>([]);
  const pushingRef = useRef(new Set<string>());
  /** 「现在」和最晚可选时间一起取最新的 —— 两个分开刷会短暂出现框里的值晚于最晚可选（Codex 10-14 第 2 轮） */
  const refreshNow = useCallback(() => {
    const now = beijingNowMinute();
    setNowShown(now);
    setMaxNow(now);
  }, []);
  /* 每 30 秒跟着走、标签页切回来也刷一次，页面开着放久了也不显示半小时前的时间（Codex / dsh 10-14 第 1、2 轮）；
     员工点进框里正在选的时候两个都不动，免得选到一半值变了 */
  useEffect(() => {
    // 框有焦点时只走最晚可选时间（员工开着选择器停一会儿也能选到真正的现在），框里的值不动（Codex / dsh 10-14 第 3 轮）
    const tick = () => { if (document.activeElement === timeInputRef.current) setMaxNow(beijingNowMinute()); else refreshNow(); };
    const timer = window.setInterval(tick, 30_000);
    const onVisible = () => { if (document.visibilityState === "visible") tick(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [refreshNow]);
  const [targetStatus, setTargetStatus] = useState("");
  /** 下一站（2026-08-06）：选目标状态时自动填默认值，员工可改 */
  const [nextStop, setNextStop] = useState("");
  /** 员工亲手改推进那一排（选状态、备注、下一站、时间、改回现在）的次数。程序自己清的（换柜、目标作废、实时刷新）不算 ——
      推成功回来时这个数没变才把四格全清；员工推进中动过手就一格都不清（Codex 10-14 第 7 轮：原来按值整份比，
      实时刷新先清掉目标状态就被当成「员工改过」，备注和改过的时间留在框里，下一步会接着用） */
  const draftEditsRef = useRef(0);
  const bumpDraft = () => { draftEditsRef.current += 1; };
  /** 详情被换过几次（每次加载落地 +1）：推成功先改页面状态时，只在这期间详情没被刷新过才改（防 A→B→A 那种状态绕回来，Codex 第 7 轮） */
  const detailRevRef = useRef(0);
  /** 推进自己写的那条报错（哪个柜、什么话）：推成功只清它，不误清这期间导出、卸柜等别的操作的报错（Codex 第 7 轮）。
      推之前当场拦下的「时间没填完整 / 不能晚于现在」也算，全走 pushError()（Codex / dsh 第 8 轮：原来只记了请求失败那条） */
  const pushErrorRef = useRef<{ containerId: string; message: string } | null>(null);
  const pushError = (containerId: string, message: string) => {
    pushErrorRef.current = { containerId, message };
    setError(message);
  };
  const wrongBills = useMemo(() => detail && !detail.isFcl && isLoadingMode(detail.transportMode)
    ? detail.bills.filter(b => loadingModeProblem(detail.transportMode, b.transportMode)) : [], [detail]);
  const canMarkSea = detail?.bills.every(b => b.transportMode === "sea");
  const canMarkLand = detail?.bills.every(b => b.transportMode === "land");
  const missingModeHint = canMarkSea || canMarkLand
    ? t("clMarkModeFirst")
    : t("clMixedModes");
  const blockPush = detail && !detail.isFcl && requiresLoadingCheck(detail.status)
    && (!isLoadingMode(detail.transportMode) || wrongBills.length > 0);

  /** 推进可选的目标状态：当前状态之后的那几步（按运输方式）；没标运输方式 / 状态不在流程里时为空 */
  const pushOptions = useMemo<readonly string[]>(() => {
    if (!detail?.transportMode || blockPush) return [];
    const flow: readonly string[] = detail.transportMode === "land" ? STATUS_FLOW_LAND : STATUS_FLOW;
    const i = flow.indexOf(detail.status);
    return i < 0 ? [] : flow.slice(i + 1);
  }, [detail?.transportMode, detail?.status, blockPush]);
  /* 柜子状态变了（别人推过、推失败后刷新）而选好的目标已经不在可选里：真的清掉，不只是藏起来 ——
     不然以后撤销回更早的状态，旧选择会自己冒出来（Codex 10-14 第 5 轮） */
  useEffect(() => {
    if (detail && targetStatus && !pushOptions.includes(targetStatus)) {
      setTargetStatus("");
      setNextStop("");
    }
  }, [detail, targetStatus, pushOptions]);

  /**
   * 换柜子时把这一排推进用的输入清空。
   *
   * ⚠️ 2026-08-10 实测出来的坑：原来不清空。在**陆运**柜上选了「已封柜」，
   * 下一站会自动填「广西凭祥出口」；这时点到另一个**海运**柜，状态和下一站
   * 原样留在框里，直接点「确认推进」就把陆运的地名写进海运柜的客户轨迹了。
   * 光把默认值按运输方式拆开挡不住这条路 —— 那次根本没重新选状态。
   */
  useEffect(() => {
    setTargetStatus("");
    setNextStop("");
    setStatusRemark("");
    setStatusTime("");
    refreshNow();
    setError(""); // 上一个柜的报错别挂到这个柜上（dsh 10-14 第 6 轮）
    pushErrorRef.current = null;
  }, [selectedId, refreshNow]);
    
  // 运单列表搜索
  const [allShipments, setAllShipments] = useState<ShipmentItem[]>([]);
  const [shipSearch, setShipSearch] = useState({ trackingNo: "", clientId: "", transportMode: "" });
  const [selectedShipments, setSelectedShipments] = useState<Record<string, number>>({});
  const [addFailure, setAddFailure] = useState("");
  /** 直接装柜装了被预装清单占着的货（2026-12-20 老板选 B：不拦，只提醒）：后端每票回一句，留在页面上，员工点了才关 */
  const [preloadNotice, setPreloadNotice] = useState("");
  const [bulkPieceDialog, setBulkPieceDialog] = useState<string | null>(null);
  const [bulkPieceCount, setBulkPieceCount] = useState("");
  const [unloadDialog, setUnloadDialog] = useState<
    | { kind: "item"; itemId: string; trackingNo: string | null; loadedPieces: number }
    | { kind: "delete"; cargoRevision?: string }
    | null
  >(null);
  const [unloadReason, setUnloadReason] = useState<UnloadReason | null>(null);
  const [unloadCount, setUnloadCount] = useState("");
  // 已装柜运单映射：shipmentId → container manifestNo
  const [loadedShipments, setLoadedShipments] = useState<Record<string, string>>({});
  /* 父单号 → 它装进柜子的子单（2026-10-14 全系统审查）：下面「可选运单」只有父单，子单不在 allShipments 里，
     原来按 allShipments 找子单永远找不到，父单下面那行「X-1: N件 → 柜号」从来不显示 */
  const [loadedChildrenByParent, setLoadedChildrenByParent] = useState<Record<string, Array<{ shipmentId: string; trackingNo: string; displayTrackingNo?: string; packageCount: number | null; manifestNo: string }>>>({});
  /* 手机排版（2026-10-05 老板拍板「1a」）：手机上左边柜子列表、右边柜子详情放不下两栏 ——
     先只显示柜子列表，员工点了哪个柜才整屏显示那个柜的详情，顶上「‹ 返回柜子列表」回去。
     不能拿 selectedId 判断：页面一打开会自动选中第一个柜（电脑上要），手机上不能因此直接跳进详情。 */
  const isPhone = useIsPhone();
  const [phoneShowDetail, setPhoneShowDetail] = useState(false);

  /* 「已装 → 柜号」原来是把每个柜的详情挨个拉一遍拼出来（线上 353 个柜 = 353 个请求），2026-10-05 改成后端一次查出来
     （/staff/loading-manifests/shipment-map，结果口径一样：同一票在几个柜里取最早建的那个柜）。
     加了门闩：操作完的刷新和有变化时的重拉同时在路上，晚到的旧结果不许盖新的（Codex 复查）。
     2026-12-25（Codex 审查第 1 轮）原来是「只认最新一次」的序号：页面刚打开那次还没回来、推送又重拉一次，后一次失败了被吞掉、
     前一次成功回来却因为不是最新被扔掉 —— 下面「选运单」那块就一直「查询中」。改成「成功才作废」（request-gate 用法三）：
     成功回来的只要不比已经显示的旧就用，失败的谁也不作废 */
  const shipmentListGate = useRef(createQueryGate<null>()).current;
  /** 拉「可选运单」的还有几个在路上（2026-12-25 Codex 审查第 2 轮）：一打开那次先失败、推送那次还在路上，原来立刻写「运单没加载出来」，
      后一次回来列表又突然冒出来。现在都回来了、一次也没成功，才写没加载出来 */
  const shipmentListInflight = useRef(0);
  /* 下面「选运单」那块拉到过没有（2026-12-25 老板：搜运单时先显示「查询中」，别先冒「没有」再突然查到）：
     运单要翻好几页才拉完，原来没拉完就写「暂无匹配运单」，员工这时候搜单号像是搜不到。第一次就没拉下来写清楚、给个重试 */
  const [shipmentsReady, setShipmentsReady] = useState(false);
  const [shipmentsLoadFailed, setShipmentsLoadFailed] = useState(false);
  const loadShipmentList = async () => {
    const ticket = shipmentListGate.begin(null);
    shipmentListInflight.current += 1;
    let shipments: Awaited<ReturnType<typeof fetchStaffShipments>>;
    let map: Awaited<ReturnType<typeof fetchLoadingShipmentMap>>;
    try {
      [shipments, map] = await Promise.all([fetchStaffShipments(), fetchLoadingShipmentMap()]);
    } catch (e) {
      // 没拉到过的时候才有用（拉到过就照旧显示手上的）；还有别的在路上就等它回来再定。调用方照旧拿到报错（操作后的刷新要说「刷新失败」）
      if (shipmentListInflight.current === 1) setShipmentsLoadFailed(true);
      throw e;
    } finally {
      shipmentListInflight.current -= 1;
    }
    if (!shipmentListGate.accept(ticket, null)) return;
    setAllShipments(shipments.map(s => s.loadingTransportMode == null ? s : { ...s, transportMode: s.loadingTransportMode }));
    setShipmentsReady(true);
    setShipmentsLoadFailed(false);
    const mapping: Record<string, string> = {};
    const byParent: Record<string, Array<{ shipmentId: string; trackingNo: string; displayTrackingNo?: string; packageCount: number | null; manifestNo: string }>> = {};
    for (const row of map) {
      mapping[row.shipmentId] = row.manifestNo;
      /* 归到哪张原单下面：后台核过的原单号（跟原单同一张订单才给，2026-12-30 第二批 Codex 审查第 1 轮）——
         挂错订单的脏子单不能归到别人的原单下面、也不能按它的号搜出别人的原单。老后端不下发就照旧按 parentTrackingNo */
      const parentNo = row.familyParentTrackingNo !== undefined ? row.familyParentTrackingNo : row.parentTrackingNo;
      if (parentNo && row.trackingNo) {
        (byParent[parentNo] ??= []).push({ shipmentId: row.shipmentId, trackingNo: row.trackingNo, displayTrackingNo: row.displayTrackingNo, packageCount: row.packageCount ?? null, manifestNo: row.manifestNo });
      }
    }
    for (const list of Object.values(byParent)) list.sort((a, b) => a.trackingNo.localeCompare(b.trackingNo, "zh-CN", { numeric: true }));
    setLoadedShipments(mapping);
    setLoadedChildrenByParent(byParent);
  };

  // 加载运单列表 + 已装柜信息
  useEffect(() => {
    loadShipmentList().catch(() => {}); // 没拉下来写不写「没加载出来」由 loadShipmentList 自己定（看还有没有别的在路上）
  }, []);
  const retryShipmentList = () => {
    setShipmentsLoadFailed(false);
    loadShipmentList().catch(() => {});
  };

  // 筛选运单
  const filteredShipments = useMemo(() => {
    return allShipments
      .filter((s) => {
        if (s.parentTrackingNo) return false;
        if (shipSearch.trackingNo) {
          /* 输 -1 也能找到原单这一行（2026-12-30 没分柜不显示 -1 第二批）：员工手上的柜子派送清单、老打印件印的是 -1。
             子单号来自 /staff/shipments 的 childTrackingNos 和本页的「已装子单」两份，哪份有都算 */
          const kw = shipSearch.trackingNo.toLowerCase();
          const childNos = [...(s.childTrackingNos ?? []), ...(loadedChildrenByParent[s.trackingNo] ?? []).map((c) => c.trackingNo)];
          if (!(s.trackingNo ?? "").toLowerCase().includes(kw) && !childNos.some((no) => no.toLowerCase().includes(kw))) return false;
        }
        if (shipSearch.clientId && !(s.clientId ?? "").toLowerCase().includes(shipSearch.clientId.toLowerCase())) return false;
        if (shipSearch.transportMode && s.transportMode !== shipSearch.transportMode) return false;
        return true;
      })
      .sort((a, b) => {
        const an = (a.trackingNo ?? "").replace(/\D/g, "");
        const bn = (b.trackingNo ?? "").replace(/\D/g, "");
        return (Number(bn) || 0) - (Number(an) || 0);
      });
  }, [allShipments, shipSearch, loadedChildrenByParent]);

  // 选择件数、筛选或实时刷新之后仍按全量候选复核，不能把已隐藏的错单一并提交。
  const candidates = useMemo(() => new Map(allShipments.map(s => [s.trackingNo, s])), [allShipments]);
  const selectionProblem = (no: string) => {
    const item = candidates.get(no);
    if (!item) return t("clListChanged");
    if (isOriginTransferStatus(item.currentStatus)) return lang === "th" ? t("clTransferLocked") : TRANSFER_LOCKED_MESSAGE;
    return lang === "th" ? loadingModeProblemTh(detail?.transportMode, item.transportMode) : loadingModeProblem(detail?.transportMode, item.transportMode);
  };
  const selectedNos = Object.keys(selectedShipments);
  const invalidNo = selectedNos.find(no => selectionProblem(no));
  const pieceProblem = bulkPieceDialog && selectionProblem(bulkPieceDialog);
  const canAdd = !adding && selectedNos.length > 0 && !invalidNo;
  // 已在本柜中的运单 ID 集合
  const existingShipmentIds = useMemo(() => {
    const set = new Set<string>();
    if (detail) detail.bills.forEach((b) => set.add(b.shipmentId));
    return set;
  }, [detail]);

  /** 2026-09-01 竞态全扫：柜子搜索连发两次（A 条件、B 条件），A 的响应后到会把
      B 条件的结果盖回 A 的——领号验号，数据、报错、loading 三个分支只认最新请求。 */
  const listGate = useRef(createRequestGate()).current;
  /** 上一次点「搜索」时用的条件。悄悄重拉照这份拉 —— 输入框里打了一半、还没点搜索的字不算数 */
  const appliedFilterRef = useRef<Parameters<typeof fetchLoadingManifests>[0] | null>(null);
  /** 员工点的「搜索」还在路上时，有变化的悄悄重拉先让路（modules/realtime/yield-guard.ts） */
  const listYield = useRef(createYieldGuard()).current;
  /** silent：有变化时悄悄重拉（2026-10-05 实时推送）——不开「加载中」、失败时列表照旧不清空、不报错 */
  const loadList = useCallback(async (opts?: LoadListOpts) => {
    const silent = opts?.silent === true;
    if (silent && !listYield.allowSilent(() => void loadList({ silent: true }))) return; // 用户点的请求在路上：先让路，它回来再补（Codex 复查 2026-10-05）
    const ticket = listGate.begin();
    const endUser = silent ? null : listYield.begin();
    if (!silent) {
      setLoading(true);
      setError("");
    }
    /* 员工点「搜索」（2027-01-02 老板「改成搜完自动打开搜出来的柜子」）：记下出发时是第几次换柜，
       结果回来时员工没自己换过柜才替他换；搜索路上他自己点了别的柜，就听他的 */
    const pickedAt = opts?.fromSearch === true && !silent ? selectSeqRef.current : -1;
    const filter = silent && appliedFilterRef.current
      ? appliedFilterRef.current
      : { query: query.trim(), trackingNo: searchTrackingNo.trim(), status: statusFilter, transportMode: modeFilter };
    if (!silent) appliedFilterRef.current = filter;
    try {
      const items = await fetchLoadingManifests(filter);
      if (!listGate.isCurrent(ticket)) return; // 旧条件的响应后到，丢弃
      setList(items);
      if (pickedAt >= 0) {
        // 右边开着的柜不在搜出来的结果里 → 换成结果第一个；一个都没搜到 → 收起来（modules/staff/container-search-open.ts）
        const next = pickContainerAfterSearch(selectedIdRef.current, items.map((item) => item.id));
        if (next !== null && selectSeqRef.current === pickedAt) selectManifest(next); // 没搜到收起来时手机也回列表（selectManifest 里）
      } else if (!selectedId && !selectedIdRef.current && items.length > 0) selectManifest(items[0].id); // 2026-09-02 终审整改：走统一入口，同步认主人
      // ↑ 再看 ref（2027-01-02 dsh 第 1 轮）：悄悄重拉让路后补发时用的是旧闭包，selectedId 可能还是空的，
      //   其实搜索刚开了柜 —— 不看 ref 会再调一次 selectManifest 把详情清掉、卡在「加载中…」。删柜后 selectedId 是旧柜，照旧不自动开
    } catch (e) {
      if (!listGate.isCurrent(ticket)) return; // 旧请求的报错不许安到新请求头上
      if (silent) return;
      setError(errNow(e, "clLoadFailed"));
      setList([]);
    } finally {
      if (listGate.isCurrent(ticket)) setLoading(false); // 旧请求不许掐掉新请求的加载态
      endUser?.();
    }
  }, [query, searchTrackingNo, statusFilter, modeFilter, selectedId, listGate]);

  useEffect(() => { void loadList(); }, []);

  /** 2026-09-01 竞态全扫：详情要「认主人」。连点柜 A、柜 B，A 的详情后到会顶掉 B 的。
      响应落地时核对「当前选中的柜子」还是不是出发时那个。每次渲染同步一次最新值。 */
  const selectedIdRef = useRef("");
  selectedIdRef.current = selectedId;
  /** 第几次换柜（2027-01-02）：点「搜索」时记下，结果回来时没变才替员工换成搜出来的柜 */
  const selectSeqRef = useRef(0);

  /** 2026-09-02 终审整改：换柜必须在用户点击处**同步**赋值 ref——上面那句渲染期赋值
      要等重渲染才跑，点击到重渲染之间的间隙里，旧柜的晚响应核对的还是旧值，会照样落地
      盖到错的柜子上。渲染处那句保留作兜底。所有改选中柜子的入口一律走这里。 */
  const selectManifest = (id: string) => {
    // 2026-09-02 复核整改：重复点当前柜子不清详情不挂加载态——selectedId 没变，
    // 下面的 useEffect 不会重发请求，挂了加载态就永远下不来；但上次加载失败时点它等于重试
    // 只认 ref（2027-01-02 dsh 第 1 轮）：ref 已经是这个柜 = 已经开着或马上开；旧闭包里的 selectedId 可能是空的，
    // 照它判断会再走一遍换柜，把刚拉到的详情清掉、挂上加载态，selectedId 没变又不会重拉 → 卡在「加载中…」
    if (id && id === selectedIdRef.current) {
      if (detailError) void loadDetail(id);
      return;
    }
    selectedIdRef.current = id; // 点击处同步认主人，晚到的旧响应立刻失效
    selectSeqRef.current += 1; // 搜索路上换过柜，搜完就不再替员工换（loadList 的 pickedAt）
    // 文件名不带柜号。切柜后立即取消旧请求，哪怕 A → B → A，第一次下载也不能再生效。
    cancelCustomerExport();
    setSelectedShipments({});
    setBulkPieceDialog(null);
    setUnloadDialog(null);
    setBulkPieceCount("");
    setAddFailure("");
    setPreloadNotice(""); // 上一个柜加货时的预装清单提醒，说的是那个柜的货（dsh 第 1 轮）
    // 2026-09-02 复核整改：切柜当场清空旧 detail——绝不让 A 的详情挂在屏幕上冒充 B。
    // 加载期间显示加载态，失败走「加载失败 + 点击重试」，两条路都不留旧详情。
    setDetail(null);
    setDetailError("");
    // 点击到 useEffect 发请求之间的间隙也显示加载态，不闪「请选择」；收起（id 空）时马上收掉加载态 ——
    // 不然上一个柜的详情还在路上时，右边会一直转「加载中」到它回来（2027-01-02 Codex 第 1 轮）
    setLoadingDetail(Boolean(id));
    // 收起右边（没搜到、删了这个柜）时手机回到列表：手机上没有「左侧」，停在详情里只看到「选择左侧…」（Codex 第 1 轮 / dsh 第 2 轮）
    if (!id) setPhoneShowDetail(false);
    setSelectedId(id);
  };

  /** 2026-09-02 三审整改：详情自己的门闩——同一柜子的新旧两次刷新只认最新一票，
      旧票不许提前掐掉新票的加载态（照 client/consolidation 的写法，一份口径）。 */
  const detailGate = useRef(createRequestGate()).current;
  /** 员工点开柜子 / 重试详情还在路上时，悄悄重拉先让路 */
  const detailYield = useRef(createYieldGuard()).current;

  /** silent：有变化时悄悄重拉（2026-10-05）——不清员工正在填的状态备注、不开「加载中」、失败时接着显示手上的详情 */
  const loadDetail = useCallback(async (id: string, opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    // 2026-09-02 三审整改（Codex 点名）：入口先认主人——柜 A 的操作回调 await 期间用户切到柜 B，
    // 回调醒来还会拿 A 的 id 来刷新。过期的刷新连号都不该领：不是当前选中柜就整个 return，
    // 不开 loading、不领号，旧上下文的刷新对新上下文零影响。
    // （修前的病：这条路照样开了 loading、领了号，响应在下面被认主人丢弃，
    //   finally 又因「主人不符」拒收 loading——柜 B 早已加载完、再没人来收，「加载中…」永远挂着。）
    if (!id || selectedIdRef.current !== id) return;
    if (silent && !detailYield.allowSilent(() => void loadDetail(id, { silent: true }))) return; // 用户点的请求在路上：先让路，它回来再补（Codex 复查 2026-10-05）
    const ticket = detailGate.begin(); // 认完主人才领号
    const endUser = silent ? null : detailYield.begin();
    if (!silent) {
      setStatusRemark("");
      setDetailError(""); // 2026-09-02 复核整改：新一轮加载出发，先清上一轮的失败提示
      setLoadingDetail(true);
    }
    try {
      const d = await fetchLoadingManifestDetail(id);
      if (!detailGate.isCurrent(ticket) || selectedIdRef.current !== id) return; // 号作废或用户已点到别的柜子，A 的详情不落地
      detailRevRef.current += 1;
      setDetail(d);
      // 上一次没拉下来留下的报错：这次拉到了就清掉（悄悄重拉拉到了也算）—— 不然详情回来了页面还一直显示「加载失败」（第 5 轮审查 Codex 1）
      setDetailError("");
    } catch (e) {
      if (!detailGate.isCurrent(ticket) || selectedIdRef.current !== id) return; // 旧柜子的报错也不弹
      if (silent && detailRef.current?.id === id) return; // 悄悄重拉失败、手上就是这个柜的详情：接着显示
      // 2026-09-02 复核整改：加载失败绝不留上一个柜的详情冒充当前柜——
      // 清空详情，详情区显示「加载失败 + 点击重试」
      setDetail(null);
      setDetailError(errNow(e, "clDetailLoadFailed"));
    } finally {
      // 2026-09-02 三审整改：finally 只按票号收 loading，不再核对主人——
      // 被作废的旧票在此不碰 loading（不许掐掉新请求的加载态）；最新一票收尾必须把 loading 收掉，
      // 哪怕主人刚换（比如删柜后清空选中、再没有新请求来收），新主人的请求自己会再置 true。
      if (detailGate.isCurrent(ticket)) setLoadingDetail(false);
      endUser?.();
    }
  }, [detailGate]);

  useEffect(() => { if (selectedId) void loadDetail(selectedId); }, [selectedId, loadDetail]);

  /* 实时更新（2026-10-05 老板：「不能有延迟」）：同事装柜 / 卸柜 / 封柜 / 推进状态、客户新报的单，服务器马上推过来，
     柜子列表（按上次点搜索的条件）、正开着的柜子、「可选运单 + 已装在哪个柜」一起悄悄重拉。
     三样放在同一次重拉里：useLiveRefresh 保证同一时间只拉一份、拉的时候又来变化就拉完再补一次，不会叠起来。 */
  const detailRef = useRef(detail);
  detailRef.current = detail;
  /** 页面上画出来的柜子状态换过几次（2027-01-02 Codex 第 3 轮）：按画出来的详情记，哪个柜、什么状态变了才 +1 —— A → B → A 也算变过；
      状态没变的正常刷新不加。撤销预览回来时拿它看「等预览这一下页面上的状态动过没有」（哪怕又变回来了） */
  const statusSeqRef = useRef({ key: "", seq: 0 });
  if (detail && statusSeqRef.current.key !== `${detail.id}\n${detail.status}`) {
    statusSeqRef.current = { key: `${detail.id}\n${detail.status}`, seq: statusSeqRef.current.seq + 1 };
  }
  useLiveRefresh({
    topics: ["shipping"],
    refresh: async () => {
      const openId = selectedIdRef.current;
      await Promise.allSettled([
        loadList({ silent: true }),
        openId ? loadDetail(openId, { silent: true }) : null,
        loadShipmentList(),
      ]);
    },
  });

  /** 2026-09-02 复核整改：所有会写库的操作（加运单/卸运单/封柜/推进状态/撤销/删柜/改运输方式）
      动手前核对「当前详情的柜 id」===「即将操作的柜 id」。对不上说明屏幕上的详情和选中柜
      不是同一个柜子（详情还没加载完、或加载失败被清空），拒绝操作并让员工重新打开，
      绝不「看着 A、操作 B」。照集货页 guardDetailOwner 一个口径。 */
  const guardDetailOwner = (id: string): boolean => {
    if (!detail || detail.id !== id) {
      setToast(tn("clOwnerMismatch"));
      return false;
    }
    return true;
  };

  const handleCreate = async () => {
    setCreating(true);
    try {
      const result = await createLoadingManifest({
        warehouse: createForm.warehouse,
        transportMode: createForm.transportMode,
        containerNo: createForm.containerNo,
        carrierInfo: [createForm.voyage, createForm.vesselName].filter(Boolean).join(" / ") || undefined,
      });
      setToast(tn("clCreated", { no: result.manifestNo }));
      setShowCreate(false);
      setCreateForm({ warehouse: "wh_yiwu_01", transportMode: "sea", voyage: "", vesselName: "", containerNo: "" });
      await loadList();
    } catch (e) {
      setError(errNow(e, "clCreateFailed"));
    } finally {
      setCreating(false);
    }
  };

  const handlePushStatus = async (toStatus: string) => {
    if (!selectedId || !detail) return;
    // 2026-09-01 竞态全扫：刚点了别的柜子、详情还没跟上时，别拿 B 的 id 配 A 的详情去推状态
    // （2026-09-02 复核整改：统一走 guardDetailOwner）
    if (!guardDetailOwner(selectedId)) return;
    if (blockPush) return;
    const pushId = selectedId;
    if (pushingRef.current.has(pushId)) return;
    // 改过时间才发（没改 = 现在，后端用服务器当前时间）。填成将来的先拦；比上一步还早的先问 ——
    // 客户轨迹按时间排，这一步会排到上一步前面（线上有过 12 次）。（2026-10-14）
    // 判断规矩在 modules/staff/container-push-time.ts（测试真跑它）：没改时间也要看上一步是不是记在将来
    const timeCheck = checkPushTime(statusTime, detail.statusChangedAt);
    if (timeCheck.kind === "incomplete") { pushError(pushId, tn("clTimeIncomplete")); return; }
    if (timeCheck.kind === "future") { pushError(pushId, tn("clTimeFuture")); return; }
    if (timeCheck.kind === "earlier") {
      const ok = window.confirm(tn("clEarlierConfirm", {
        which: statusTime ? tn("clYourTime") : tn("clNow"),
        at: formatTime(new Date(timeCheck.atMs).toISOString()),
        prev: statusNow(detail.status),
        prevAt: formatTime(new Date(timeCheck.prevMs).toISOString()),
      }));
      if (!ok) return;
    }
    /* 推成功才清目标状态；被拦下、点了取消、后端报错，选好的状态留着，改完直接再点（Codex / dsh 10-14 第 1、3 轮）。
       请求一落地（成功、失败、30 秒超时）就放开「推进中」；刷新列表 / 详情是静默的、不等它 —— 刷新卡住也不锁按钮、不压报错，
       也不会把员工填的备注清掉（非静默刷新会清，dsh 第 5 轮）。回来时员工已经换到别的柜：不动那个柜上填的东西（第 4 轮）。
       带上页面看到的状态：超时后其实已经推上去、员工又点一次，后端核对不上就不写（Codex 第 5 轮）。 */
    const pushNo = detail.manifestNo;
    const fromStatus = detail.status;
    const sent = { remark: statusRemark, time: statusTime, nextStop };
    const editsAtSend = draftEditsRef.current;
    const detailRevAtSend = detailRevRef.current;
    pushingRef.current.add(pushId);
    setPushingIds((ids) => [...ids, pushId]);
    let result: Awaited<ReturnType<typeof updateContainerStatus>> | null = null;
    let failure = "";
    try {
      result = await updateContainerStatus({
        id: pushId, toStatus, expectStatus: fromStatus,
        remark: sent.remark.trim() || undefined, date: sent.time || undefined, nextStop: sent.nextStop.trim() || undefined,
      });
    } catch (e) {
      failure = errNow(e, "clPushFailed");
    } finally {
      pushingRef.current.delete(pushId);
      setPushingIds((ids) => ids.filter((id) => id !== pushId));
    }
    const stillHere = selectedIdRef.current === pushId;
    if (result) {
      if (stillHere) {
        // 上一次推失败的红字别跟成功提示一起挂着；只清推进自己写的那条（Codex / dsh 第 6、7 轮）
        const own = pushErrorRef.current;
        if (own && own.containerId === pushId) {
          setError((cur) => (cur === own.message ? "" : cur));
          pushErrorRef.current = null; // 只清这个柜自己的记录（dsh 第 9 轮）
        }
        // 推进中员工没亲手动过这一排，四格全清；动过就一格都不清（Codex 第 5～7 轮）
        if (draftEditsRef.current === editsAtSend) {
          setTargetStatus("");
          setStatusRemark("");
          setNextStop("");
          setStatusTime("");
        }
        refreshNow();
        // 详情是静默刷新、不等，先把页面上的状态改成新的：马上推下一步时带的「页面看到的状态」才对，不会被误拦（Codex / dsh 第 6 轮）。
        // 只在这期间详情没被刷新过（实时推送已经带来更新的状态就用它的）、而且还停在推之前的状态时改（Codex 第 7 轮）
        const updatedAt = result.updatedAt;
        if (detailRevRef.current === detailRevAtSend) {
          setDetail((cur) => (cur && cur.id === pushId && cur.status === fromStatus ? { ...cur, status: toStatus, statusChangedAt: updatedAt } : cur));
        }
      }
      const skippedCount = result.skippedShipments?.length ?? 0;
      const heldCount = result.heldShipments?.length ?? 0;
      setToast(
        tn("clPushedToast", {
          no: result.containerNo, status: statusNow(toStatus), n: result.affectedShipmentCount,
          skipped: skippedCount > 0 ? tn("clPushedSkipped", { n: skippedCount }) : "",
        }) +
        // 财务系统2 扣货名单扣下的几票（2026-11-19 第 9 期）：话里带唛头和名单时间；页面上「扣货名单」那一块会列出来、能重新核对
        (heldCount > 0 && result.holdMessage ? tn("clSentenceSep") + noticeNow(result.holdMessage) : "") +
        // 没有扣货名单 / 名单太旧 / 配置有问题：放出去了也要说一声（页面开着时后台才打开开关，上面那一块可能还没出来）
        (result.holdNotice ? tn("clWarnSep") + noticeNow(result.holdNotice) : ""),
      );
      if (heldCount > 0) window.dispatchEvent(new Event(FINANCE2_HOLD_EVENT));
    } else if (stillHere) {
      pushError(pushId, failure); // 下面是静默刷新，不会把它清掉
    } else {
      setToast(tn("clPushFailedOther", { no: pushNo, reason: failure })); // 人已经在别的柜上了，不往那个柜的报错区写（dsh 第 5 轮：原来一点反馈都没有）
    }
    void loadList({ silent: true });
    if (selectedIdRef.current === pushId) void loadDetail(pushId, { silent: true });
  };

  /** 撤销预览的门闩（2027-01-02 Codex 第 2 轮）：点撤销时领号；连点两次只认最后一次；手机上回到柜子列表、离开这一页都作废 ——
      选中的柜没变、人却已经不在看它，预览回来再弹「撤销这个柜子的…」，员工看着列表 / 新页面里别的柜会以为问的是那个。
      手机回列表（点「返回柜子列表」、转成竖屏）由下面「详情看不见就作废」那句管（第 5 轮起，原来按钮里那句跟它重复，删了） */
  const undoGate = useRef(createRequestGate()).current;
  useEffect(() => () => undoGate.cancel(), [undoGate]);
  /* 右边详情看不见了也作废（2027-01-02 Codex 第 3 轮）：手机上停在柜子列表时详情是藏起来的 —— 横屏转竖屏（电脑宽度变成手机宽度）
     不经过「返回柜子列表」也会直接变成列表，预览回来再弹框，员工看着列表里别的柜会以为问的是那个。渲染时同步一份，弹框前再看一眼。
     详情区自己只剩「加载中… / 加载失败 / 请选择」也算看不见（第 5 轮审查 Codex 1 / dsh 2）：跟下面详情区的显示条件一个口径 ——
     改运输方式、装卸货以后重拉详情那一下，右边只有「加载中」，左边列表可能已经只剩别的柜 */
  const detailHidden = (isPhone && !phoneShowDetail) || loadingDetail || Boolean(detailError) || !detail || detail.id !== selectedId;
  const detailShownRef = useRef(true);
  detailShownRef.current = !detailHidden;
  useEffect(() => { if (detailHidden) undoGate.cancel(); }, [detailHidden, undoGate]);
  /** 页面自己的弹窗（卸柜 / 删柜、选件数）开着没有（渲染时同步）：撤销预览回来时看（全站挂在 body 上的弹窗见 blocking-dialog.ts） */
  const ownDialogOpenRef = useRef(false);
  ownDialogOpenRef.current = Boolean(unloadDialog || bulkPieceDialog);

  /** 推错了：整柜退回上一步（2026-09-17 起按推进账本撤最近一笔），柜里还停在这一步的运单跟着退、这一步的轨迹一起删掉 */
  const handleUndoStatus = async () => {
    if (!selectedId || !detail || undoing) return;
    // 2026-09-01 竞态全扫：确认弹窗里的状态名来自 detail，撤销动的却是 selectedId ——
    // 详情还没跟上选中柜时两者不是同一个柜子，先拦下（2026-09-02 复核整改：统一走 guardDetailOwner）
    if (!guardDetailOwner(selectedId)) return;
    const nowLabel = statusNow(detail.status);
    // 2026-09-17（推进账本）：先问后端这次撤销会怎样，写进确认框，员工点之前就知道退到哪、谁不动
    let preview: Awaited<ReturnType<typeof fetchUndoPreview>>;
    const undoSeq = selectSeqRef.current;
    const undoStatusSeq = statusSeqRef.current.seq;
    const undoTicket = undoGate.begin();
    /** 预览回来还能不能接着走：号没作废（没再点一次、没回手机列表、没离开这一页、手机上详情没被藏起来）、详情现在看得见、
        还是这个柜、这期间没换过柜 */
    const stillOnIt = () => undoGate.isCurrent(undoTicket) && detailShownRef.current && selectedIdRef.current === selectedId && selectSeqRef.current === undoSeq;
    try {
      preview = await fetchUndoPreview(selectedId);
    } catch (e) {
      if (stillOnIt()) setError(errNow(e, "clUndoFailed")); // 人已经不在这个柜上：别把它的报错挂到别的柜上（dsh / Codex 第 2 轮）
      return;
    }
    /* 等预览的这一下员工换了柜（手点别的柜、搜完自动打开，2027-01-02 Codex 第 1 轮）：确认框里写的是这个柜的状态，
       屏幕上却是别的柜，点了确定撤的是这个柜 —— 换过就不弹、不撤（A → B → A 也算换过，再点一次撤销就是） */
    if (!stillOnIt()) return;
    if (preview.currentStatus !== detail.status) {
      setError(tn("clUndoChanged"));
      await loadDetail(selectedId);
      return;
    }
    // 页面上画出来的状态等预览这一下动过（Codex 第 2 轮）：实时刷新可能已经把它改了，确认框别问旧状态；
    // 变了又变回来也算（状态记号，第 3 轮审查 Codex 3）：别人撤了这一步又推回同一个状态，预览说的「退到哪」已经不是现在这一笔了。
    // 页面自己已经是新的了：只提示、不再重拉 —— 非静默重拉会把员工刚给下一步推进填的备注清掉（第 3 轮审查 Codex 4）。
    // 原来还比了一句 detailRef 的状态：状态变了记号一定跟着变、详情没了上面「看不见」已经挡住，第 6 轮删了重复的那半句
    if (statusSeqRef.current.seq !== undoStatusSeq) {
      setError(tn("clUndoChanged"));
      return;
    }
    // 页面上盖着别的弹窗（另一个柜的超方提醒、物流轨迹、卸柜 / 选件数）：这时弹确认框，员工看着那个框里的柜号 / 运单号会以为问的是它。
    // 不弹、不撤，说一声，关了那个框再点撤销（2027-01-02 Codex 第 3 轮）
    if (ownDialogOpenRef.current || blockingDialogOpen()) {
      setError(tn("clUndoDialogOpen"));
      return;
    }
    const prevLabel = statusNow(preview.prevStatus);
    const keepLines = preview.keep.slice(0, 5).map((k) => `    ${k.displayTrackingNo || k.trackingNo}${tn("clColon")}${noticeNow(k.reason)}`).join("\n");
    const ok = window.confirm(
      tn("clUndoQ", { now: nowLabel }) +
      tn("clUndoBack", { prev: prevLabel }) +
      tn("clUndoRevert", { n: preview.revertCount }) +
      (preview.keep.length > 0
        ? tn("clUndoKeep", { n: preview.keep.length, lines: keepLines, more: preview.keep.length > 5 ? tn("clUndoKeepMore", { n: preview.keep.length - 5 }) : "" })
        : "") +
      tn("clUndoRedo"),
    );
    if (!ok) return;
    setUndoing(true);
    try {
      // 带上预览给的记号（2027-01-02）：员工确认框里看的是哪一笔，后台就只撤那一笔，中途被别人撤了又推回来就不撤
      const result = await undoContainerStatus(selectedId, detail.status, preview.undoToken);
      const skippedCount = result.skippedShipments?.length ?? 0;
      setToast(tn("clUndone", {
        undone: statusNow(result.undoneStatus), current: statusNow(result.currentStatus),
        n: result.affectedShipmentCount, logs: result.deletedLogs,
        skipped: skippedCount > 0 ? tn("clUndoneSkipped", { n: skippedCount }) : "",
      }));
      await loadList();
      await loadDetail(selectedId);
    } catch (e) {
      // 失败也要刷新（2026-08-27 补）：后端现在会说「刚刚被别人改过，请刷新后再看」，
      // 页面不刷新的话用户看到的还是旧数字，容易照着旧数字再操作一次。
      // ⚠️ 刷新完才 setError（2026-09-17 复核报的）：loadList 一进门就清报错，
      // 先写报错的话红字一闪就没了，员工只看到「没反应」，不知道为什么没撤成。
      const message = errNow(e, "clUndoFailed");
      // 刷新本身也可能失败（网断了），报错照样要显示出来 —— 所以刷新放 try、setError 放 finally（DeepSeek 复核 P3-1）
      try {
        await loadList();
        await loadDetail(selectedId);
      } finally {
        setError(message);
      }
    } finally {
      setUndoing(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedId || !detail) return;
    // 2026-09-01 竞态全扫：确认弹窗里的柜号来自 detail，删的却是 selectedId ——
    // 不核对的话可能「看着 A 的柜号，删了 B 的柜」（2026-09-02 复核整改：统一走 guardDetailOwner）
    if (!guardDetailOwner(selectedId)) return;
    const deletingCargo = unloadDialog?.kind === "delete";
    if (!deletingCargo && detail.bills.length) {
      setUnloadReason(null);
      setUnloadDialog({ kind: "delete", cargoRevision: detail.cargoRevision });
      return;
    }
    if (deletingCargo && !unloadReason) return;
    if (!deletingCargo && !confirm(tn("clDeleteEmptyConfirm", { no: detail.manifestNo }))) return;
    setUnloadDialog(null);
    try {
      await deleteContainer(selectedId, deletingCargo ? unloadReason ?? undefined : undefined,
        deletingCargo ? unloadDialog.cargoRevision : detail.cargoRevision);
      setToast(tn("clDeleted"));
      // 删柜请求在路上时员工换了柜（手点、搜完自动打开，2027-01-02 Codex 第 1 轮）：还开着被删的这个柜才收起右边，不然会把刚打开的柜关掉
      if (selectedIdRef.current === selectedId) {
        selectManifest(""); // 2026-09-02 终审整改：走统一入口，同步认主人
        setDetail(null);
      }
      await loadList();
      await loadShipmentList();
    } catch (e) {
      // 失败也要刷新（2026-08-27 补）：后端现在会说「刚刚被别人改过，请刷新后再看」，
      // 页面不刷新的话用户看到的还是旧数字，容易照着旧数字再操作一次。
      // ⚠️ 刷新完才 setError，理由同撤销那处（loadList 会清报错）
      const message = errNow(e, "clDeleteFailed");
      // 同上：loadShipmentList 里没有兜底，网断了会抛出来，报错不能跟着丢
      try {
        await loadList();
        await loadShipmentList();
      } finally {
        setError(message);
      }
    }
  };

  const handleExportContainer = async () => {
    if (!detail || exportingContainerId) return;
    setExportingContainerId(detail.id);
    try {
      await downloadContainerDispatchWorkbook(detail.id);
      setToast(tn("clExported", { no: detail.manifestNo }));
    } catch (e) {
      setError(errNow(e, "clExportFailed"));
    } finally {
      setExportingContainerId("");
    }
  };

  /* 按客户导出派送单（2026-12-14 老板「要」）：每个客户一份，跟尾端派送「导出该客户派送单」同一个模板，
     柜子什么状态都能导、不改货的状态 —— 客服不用再为了导单子先把柜子推到「已到仓」。
     这个柜里有哪些客户、每家几票几件，按「已装运单」那张表算；唛头空着的那几票不能按客户导（后端也拦）。 */
  const exportCustomers = useMemo(() => {
    const map = new Map<string, { clientId: string; bills: number; pieces: number }>();
    for (const b of detail?.bills ?? []) {
      const clientId = b.clientId?.trim() ?? "";
      const row = map.get(clientId) ?? { clientId, bills: 0, pieces: 0 };
      row.bills += 1;
      row.pieces += Number(b.loadedPieces) || 0;
      map.set(clientId, row);
    }
    return [...map.values()].sort((a, b) => (a.clientId ? (b.clientId ? a.clientId.localeCompare(b.clientId) : -1) : 1));
  }, [detail]);
  // 换了柜子就把客户列表收起来，免得看着上一个柜的客户点导出
  useEffect(() => { setCustomerExportOpen(false); }, [detail?.id]);

  const handleExportCustomer = async (clientId: string) => {
    if (!detail || detail.id !== selectedIdRef.current || !clientId || customerExportRef.current) return;
    const containerId = detail.id;
    const task = new AbortController();
    customerExportRef.current = task;
    setError("");
    setToast("");
    setExportingCustomerKey(`${containerId}:${clientId}`);
    try {
      await downloadContainerCustomerWorkbook(containerId, clientId, task.signal);
      if (!task.signal.aborted) setToast(tn("clCustomerExported", { client: clientId }));
    } catch (e) {
      if (!task.signal.aborted) setError(errNow(e, "clCustomerExportFailed"));
    } finally {
      if (customerExportRef.current === task && !task.signal.aborted) {
        customerExportRef.current = null;
        setExportingCustomerKey("");
      }
    }
  };

  const handleBulkAdd = async () => {
    const entries = Object.entries(selectedShipments);
    if (!selectedId || !canAdd) return;
    // 2026-09-02 复核整改：勾选是照着屏幕上的详情（「已在本柜」标记）勾的，装的却是 selectedId ——
    // 对不上就会把运单装进另一个柜
    if (!guardDetailOwner(selectedId)) return;
    setAddFailure("");
    setPreloadNotice("");
    setAdding(true);
    /* 整段包进 try / finally（2026-10-18 全系统审查 F-13）：原来 setAdding(false) 排在两次刷新后面，
       刷新一失败就跳过，按钮永远停在「添加中…」，只能重开页面 */
    try {
      let success = 0;
      const errors: string[] = [];
      /** 扣货名单的提示（没名单 / 名单太旧 / 配置有问题），装进预约派送的柜子时后端会带回来 */
      let holdNotice = "";
      /** 预装清单提醒：这票货也排在预装中的清单里（够 / 不够都说一声） */
      const preloadWarnings: string[] = [];
      for (const [trackingNo, pieceCount] of entries) {
        if (!trackingNo) { errors.push(tn("clEmptyTrackingNo")); continue; }
        try {
          const r = await addShipmentToManifest(selectedId, trackingNo, pieceCount > 0 ? pieceCount : undefined);
          if (r.holdNotice) holdNotice = noticeNow(r.holdNotice);
          if (r.warning) preloadWarnings.push(noticeNow(r.warning));
          success++;
        } catch (e) {
          // 后端那句自己带「单号：」开头的就不再加；泰语对过以后看原话判断（对完的泰语是「单号: …」）
          const raw = e instanceof Error ? e.message : "";
          const reason = errNow(e, "clFailedShort");
          errors.push(raw.startsWith(trackingNo + "：") || reason.startsWith(trackingNo + "：") ? reason : trackingNo + tn("clColon") + reason);
        }
      }
      const summary = tn("clAddedSummary", { n: success }) + (holdNotice ? tn("clWarnSep") + holdNotice : "");
      const reminder = preloadWarnings.length ? tn("clPreloadReminder", { list: preloadWarnings.join(tn("clListSep")) }) : "";
      if (selectedIdRef.current !== selectedId) {
        // 已切柜：不清空新柜选择、不覆盖新柜详情，结果标明原柜。
        const result = tn("clOtherCabinet", { no: String(detail?.manifestNo), summary });
        if (errors.length) setError(tn("clWithFailures", { result, list: errors.join(tn("clListSep")) }) + (reminder ? tn("clSentenceSep") + reminder : ""));
        else if (reminder) setError(result + tn("clSentenceSep") + reminder);
        else setToast(result);
        await loadShipmentList().catch(() => setError(cur => cur + tn("clRefreshAfterAddFailed")));
        return;
      }
      if (errors.length) setAddFailure(tn("clAddFailures", { summary, n: errors.length, list: errors.join(tn("clListSep")) }));
      else setToast(summary);
      setPreloadNotice(reminder);
      setSelectedShipments({});
      // 已经装进去了：接着刷新失败只另外说一句，不改上面那句结论（实时推送 / 下次操作会再刷）
      try {
        await loadDetail(selectedId);
        await loadShipmentList();
      } catch (e) {
        // 一个都没加上的不能说「已添加」（小修审查第 1 轮）：结论看上面那句，这里只补「列表没刷新上」
        const why = errNow(e, "clRefreshLater");
        setError(success > 0 ? tn("clAddedButRefresh", { n: success, why }) : tn("clRefreshFailed", { why }));
      }
    } finally {
      setAdding(false);
    }
  };

  const handleRemoveShipment = async (itemId: string, reason: UnloadReason, expectedPieces: number, pieceCount?: number) => {
    if (!selectedId) return;
    // 2026-09-02 复核整改：itemId 来自屏幕上的详情，卸柜请求发的柜 id 却是 selectedId ——
    // 两者不是同一个柜时会去错的柜里卸，先拦下
    if (!guardDetailOwner(selectedId)) return;
    try {
      await removeShipmentFromManifest(selectedId, itemId, reason, expectedPieces, pieceCount);
    } catch (e) {
      setError(errNow(e, "clUnloadFailed"));
      return;
    }
    setToast(tn("clUnloaded"));
    // 卸成功了：刷新失败不能说成「卸柜失败」（2026-10-18 全系统审查 F-14 同类）
    try {
      await loadDetail(selectedId);
      await loadShipmentList();
    } catch (e) {
      setError(tn("clUnloadedButRefresh", { why: errNow(e, "clRefreshLater") }));
    }
  };



  return (
    <>
      <h1 style={{ fontSize: 22, fontWeight: 700, color: "#14171D", margin: "0 0 16px" }}>{t("clTitle")}</h1>
      {/* 财务系统2 扣货名单（2026-11-19 第 9 期）：推到「预约派送」、往预约派送的柜子加货时查名单。开关关着时不显示 */}
      <Finance2HoldPanel />

      {/* 搜索 & 新建 */}
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("clSearchContainer")} style={{ ...inputStyle, minWidth: 150 }} />
        <input value={searchTrackingNo} onChange={(e) => setSearchTrackingNo(e.target.value)} placeholder={t("clSearchTracking")} style={{ ...inputStyle, minWidth: 150 }} />
        {/* 先选运输方式，状态下拉再跟着变 —— 海运陆运的状态不放在一起。
            「未标注」是给老柜子补运输方式用的：2026-08-05 加这个功能时，
            有 5 个海陆混装柜和 4 个空柜判不出来，留了空等员工自己点。 */}
        <select
          value={modeFilter}
          onChange={(e) => {
            setModeFilter(e.target.value);
            // 换了运输方式，原来选的状态可能压根不属于新流程，重置掉免得筛出空列表
            setStatusFilter("ALL");
          }}
          style={inputStyle}
        >
          <option value="">{t("clAllModes")}</option>
          <option value="sea">{modeName("sea")}</option>
          <option value="land">{modeName("land")}</option>
          <option value="none">{modeName(null)}</option>
        </select>
        {(() => {
          // 陆运只给陆运的状态；海运和「未标注」（老柜子实际走海运）给海运的；
          // 没选运输方式时不让选状态 —— 否则又变成海陆混在一张单子里
          const modePicked = modeFilter === "sea" || modeFilter === "land" || modeFilter === "none";
          const options = modeFilter === "land" ? FILTER_STATUSES_LAND : FILTER_STATUSES_SEA;
          return (
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              style={{ ...inputStyle, color: modePicked ? undefined : "var(--t-faint)" }}
              disabled={!modePicked}
              title={modePicked ? "" : t("clPickModeFirst")}
            >
              <option value="ALL">{modePicked ? t("clAllStatuses") : t("clAllStatusesPickMode")}</option>
              {modePicked && options.map((s) => (
                <option key={s} value={s}>{statusName(s)}</option>
              ))}
            </select>
          );
        })()}
        <button onClick={() => void loadList({ fromSearch: true })} style={{ border: "none", borderRadius: 6, padding: "8px 16px", background: "var(--c-blue)", color: "var(--white)", fontWeight: 500, fontSize: 13, cursor: "pointer" }}>{t("clSearch")}</button>
        <button onClick={() => setShowCreate(!showCreate)} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 16px", background: "var(--white)", fontSize: 13, cursor: "pointer", color: "var(--t-strong)" }}>
          {showCreate ? t("clCollapse") : t("clNewContainer")}
        </button>
        {/* 还没柜号时先排货（2026-12-20 老板：「但还没柜号，没发创建柜子啊」） */}
        <a href="/staff/container-loading/preloads" title={t("clPreloadsLinkTitle")}
          style={{ border: "1px solid var(--c-navy)", borderRadius: 6, padding: "8px 16px", background: "var(--white)", fontSize: 13, color: "var(--c-navy)", fontWeight: 600, textDecoration: "none", whiteSpace: "nowrap" }}>
          {t("clPreloadsLink")}
        </a>
      </div>

      {/* 新建表单 */}
      {showCreate && (
        <div style={{ border: "1px solid var(--l-soft)", borderRadius: 8, padding: 16, background: "var(--s-cool)", marginBottom: 12 }}>
          {/* 走错入口事后改不了（整柜和拼柜是两套，建完不能互转），所以在这儿先提一句（老板 2026-09-24 要的） */}
          <p style={{ margin: "0 0 10px", fontSize: 12, color: "var(--c-amber-deep)", background: "var(--c-amber-bg)", padding: "6px 10px", borderRadius: 6 }}>
            {t("clCreateNoticeA")}<strong>{t("clCreateNoticeLcl")}</strong>{t("clCreateNoticeB")}<strong>{t("clCreateNoticeFcl")}</strong>{t("clCreateNoticeC")}
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input value={createForm.containerNo} onChange={(e) => setCreateForm((v) => ({ ...v, containerNo: e.target.value }))} placeholder={t("clContainerNo")} style={{ ...inputStyle, minWidth: 150 }} />
          {/* 必选：后端只认 sea / land，不选会 400 */}
          <select value={createForm.transportMode} onChange={(e) => setCreateForm((v) => ({ ...v, transportMode: e.target.value }))} style={inputStyle} title={t("clModeTitle")}>
            <option value="sea">{modeName("sea")}</option>
            <option value="land">{modeName("land")}</option>
          </select>
          <input value={createForm.voyage} onChange={(e) => setCreateForm((v) => ({ ...v, voyage: e.target.value }))} placeholder={t("clVoyage")} style={{ ...inputStyle, minWidth: 130 }} />
          <input value={createForm.vesselName} onChange={(e) => setCreateForm((v) => ({ ...v, vesselName: e.target.value }))} placeholder={t("clVessel")} style={{ ...inputStyle, minWidth: 150 }} />
          <select value={createForm.warehouse} onChange={(e) => setCreateForm((v) => ({ ...v, warehouse: e.target.value }))} style={inputStyle}>
            <option value="wh_yiwu_01">{warehouseIn(lang, "wh_yiwu_01")}</option>
            <option value="wh_guangzhou_01">{warehouseIn(lang, "wh_guangzhou_01")}</option>
            <option value="wh_dongguan_01">{warehouseIn(lang, "wh_dongguan_01")}</option>
            <option value="wh_shenzhen_01">{warehouseIn(lang, "wh_shenzhen_01")}</option>
          </select>
          <button disabled={creating} onClick={handleCreate} style={{ border: "none", borderRadius: 6, padding: "8px 16px", background: "var(--c-blue)", color: "var(--white)", fontWeight: 500, fontSize: 13, cursor: creating ? "not-allowed" : "pointer" }}>
            {creating ? t("clCreating") : t("clCreate")}
          </button>
          </div>
        </div>
      )}

      {error && <p style={{ color: "var(--c-red-deep)", fontSize: 13, marginBottom: 8 }}>{error}</p>}

      <div className="cl-grid" data-phone-view={isPhone ? (phoneShowDetail ? "detail" : "list") : undefined} style={{ display: "grid", gridTemplateColumns: "320px 1fr", gap: 16, alignItems: "start" }}>
        {/* 左侧柜列表
            2026-08-05：柜里最多能装 25 张运单，右边一翻，左边这列柜号就跟着滚没了，
            员工得翻回顶部才能换柜。改成贴住不动（sticky），自己太长时内部滚动。

            ⚠️ 这两个数字是量出来的，别随手改：
            滚动的不是窗口，是 RoleShell 的 .dashboard-content（globals.css:342，
            height calc(100vh - 48px) + overflow-y auto），sticky 是相对它生效的。
            它里面第一个孩子是 .glass-topbar（sticky、z-index:20）。

            2026-08-07 顶栏从 top:12 改成 top:0（原来那 12px 缝会漏出表格内容），
            顶栏底边跟着从 y=54 上移到 y=42，实测顶栏高 42px。
            所以这里同步从 68 改成 56（42 + 14 间距），写小了第一个柜号会被顶栏盖住。
            maxHeight 保持 calc(100vh - 92px) 不动：顶栏上移后可用高度只多不少，这个值仍在安全范围内。 */}
        <div className="cl-list" style={{ border: "1px solid var(--l-soft)", borderRadius: 10, overflow: "hidden", background: "var(--white)", position: "sticky", top: 56, maxHeight: "calc(100vh - 92px)", overflowY: "auto" }}>
          {loading ? <p style={{ padding: 20, color: "var(--t-strong)", fontSize: 13 }}>{t("clLoading")}</p> : list.length === 0 ? (
            <p style={{ padding: 20, color: "var(--t-strong)", fontSize: 13, textAlign: "center" }}>{t("clNoManifests")}</p>
          ) : (
            list.map((item) => (
              <div key={item.id} onClick={() => { selectManifest(item.id); if (isPhone) setPhoneShowDetail(true); }} style={{ padding: "12px 16px", cursor: "pointer", borderBottom: "1px solid var(--s-cool-2)", background: selectedId === item.id ? "var(--c-blue-bg)" : "transparent" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontWeight: 600, fontSize: 14, color: "#14171D" }}>
                    {item.manifestNo}
                    {/* 整柜在这一页只能推状态，别的操作都不许 —— 先让员工一眼看出来（2026-09-24） */}
                    {item.isFcl && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 600, padding: "1px 6px", borderRadius: 999, background: "var(--c-amber-bg)", color: "var(--c-amber-deep)" }}>{t("clFclBadge")}</span>}
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 500, color: STATUS_COLOR[item.status] ?? "var(--t-strong)" }}>{statusName(item.status)}</span>
                </div>
                <div style={{ fontSize: 12, color: "var(--t-strong)", marginTop: 4 }}>
                  <span style={{ color: item.transportMode ? "var(--c-navy)" : "var(--c-red-deep)", fontWeight: 600 }}>{modeName(item.transportMode)}</span>
                  {" · "}{warehouseIn(lang, item.warehouse)} · {t("clBills", { n: item.totalBills })} · {beijingDate(item.createdAt)}
                </div>
              </div>
            ))
          )}
        </div>

        {/* 右侧详情 + 运单列表 */}
        <div className="cl-detail">
          {isPhone ? (
            <button type="button" className="phone-back" onClick={() => { cancelCustomerExport(); setPhoneShowDetail(false); }}>{t("clBackToList")}</button>
          ) : null}
          {/* 柜子详情 */}
          <div style={{ border: "1px solid var(--l-soft)", borderRadius: 10, padding: 16, background: "var(--white)", marginBottom: 12 }}>
            {loadingDetail ? <p style={{ color: "var(--t-strong)", fontSize: 13 }}>{t("clLoading")}</p> : detailError ? (
              /* 2026-09-02 复核整改：详情加载失败时旧详情已清空，这里显式给失败态 + 重试入口，
                 绝不让上一个柜的详情留在屏幕上冒充这个柜 */
              <p style={{ color: "var(--c-red-deep)", fontSize: 13 }}>
                {t("clDetailFailedPrefix")}{detailError}
                <button
                  onClick={() => { if (selectedId) void loadDetail(selectedId); }}
                  style={{ marginLeft: 8, border: "1px solid var(--l-strong)", borderRadius: 4, padding: "2px 10px", fontSize: 12, background: "var(--white)", color: "var(--c-blue)", cursor: "pointer" }}
                >
                  {t("clRetry")}
                </button>
              </p>
            ) : !detail ? (
              <p style={{ color: "var(--t-strong)", fontSize: 13 }}>{t("clPickManifest")}</p>
            ) : (
              <>
                <div className="cl-detail-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                  <div>
                    <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#14171D" }}>{detail.manifestNo}</h2>
                    <div style={{ fontSize: 13, color: "var(--t-strong)", marginTop: 4, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span>{t("clModeLabel")}</span>
                      {/* 未标注的老柜子在这里补；已经走到某一方专属环节时后端会拒绝，
                          界面把报错原样弹出来（2026-08-06） */}
                      <select
                        value={detail.transportMode ?? ""}
                        /* 整柜的运输方式不许在这儿改（后端也拦着）：这里只改柜子，
                           货还记着原来的方式，海运陆运就对不上了（2026-09-24） */
                        disabled={detail.isFcl}
                        title={detail.isFcl ? t("clFclModeTitle") : undefined}
                        onChange={async (e) => {
                          const mode = e.target.value;
                          if (!mode) return;
                          // 2026-09-02 复核整改：改运输方式也写库，先核对屏幕上的详情就是当前选中柜
                          if (!guardDetailOwner(selectedId)) return;
                          try {
                            await setManifestTransportMode(detail.id, mode);
                            setToast(tn("clMarkedMode", { no: detail.manifestNo, mode: modeIn(readStaffLang(), mode === "land" ? "land" : "sea") }));
                            // 请求在路上时员工换了柜（2027-01-02 Codex 第 1 轮）：只清这个柜的目标状态、下一站，别把新柜刚填的清掉
                            if (selectedIdRef.current === detail.id) {
                              setTargetStatus("");
                              setNextStop("");
                            }
                            await loadDetail(detail.id);
                            await loadList();
                          } catch (err) {
                            setError(errNow(err, "clModeFailed"));
                          }
                        }}
                        style={{ ...inputStyle, padding: "2px 6px", fontSize: 13, color: detail.transportMode ? "var(--c-navy)" : "var(--c-red-deep)", fontWeight: 600 }}
                      >
                        {!detail.transportMode && <option value="">{t("clUnmarkedPick")}</option>}
                        <option value="sea" disabled={adding || !canMarkSea}>{modeName("sea")}</option>
                        <option value="land" disabled={adding || !canMarkLand}>{modeName("land")}</option>
                      </select>
                      <span>
                        {t("clWarehouseStatus", { wh: warehouseIn(lang, detail.warehouse), status: statusName(detail.status) })}
                        {detail.carrierInfo ? t("clCarrier", { carrier: detail.carrierInfo }) : ""}
                      </span>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <button
                      disabled={detail.bills.length === 0 || exportingContainerId === detail.id}
                      onClick={() => void handleExportContainer()}
                      title={detail.bills.length === 0 ? t("clEmptyNoExport") : t("clExportTitle")}
                      style={{ border: "1px solid var(--c-blue)", borderRadius: 6, padding: "8px 16px", background: "var(--white)", color: detail.bills.length === 0 ? "var(--t-faint)" : "var(--c-blue)", fontWeight: 600, fontSize: 13, cursor: detail.bills.length === 0 ? "not-allowed" : "pointer", whiteSpace: "nowrap" }}
                    >
                      {exportingContainerId === detail.id ? t("clExporting") : t("clExportContainer")}
                    </button>
                    <button
                      type="button"
                      disabled={detail.bills.length === 0}
                      aria-expanded={customerExportOpen}
                      onClick={() => setCustomerExportOpen((v) => !v)}
                      title={detail.bills.length === 0 ? t("clEmptyNoExport") : t("clCustomerExportTitle")}
                      style={{ border: "1px solid var(--c-blue)", borderRadius: 6, padding: "8px 16px", background: customerExportOpen ? "var(--c-blue-bg, #eef4ff)" : "var(--white)", color: detail.bills.length === 0 ? "var(--t-faint)" : "var(--c-blue)", fontWeight: 600, fontSize: 13, cursor: detail.bills.length === 0 ? "not-allowed" : "pointer", whiteSpace: "nowrap" }}
                    >
                      {t("clCustomerExport")}
                    </button>
                    {!detail.isFcl && detail.id === selectedId && (
                      <a
                        href={`/staff/container-loading/declaration?id=${encodeURIComponent(detail.id)}`}
                        target="_blank" rel="noopener noreferrer"
                        title={t("clDeclTitle")}
                        style={{ border: "1px solid var(--c-navy)", borderRadius: 6, padding: "8px 16px", color: "var(--c-navy)", fontWeight: 600, fontSize: 13, textDecoration: "none", whiteSpace: "nowrap" }}
                      >{t("clDeclLink")}</a>
                    )}
                    {wrongBills.length > 0 && (
                      <div role="alert" style={{ width: "100%", color: "var(--c-red-deep)", fontSize: 13, overflowWrap: "anywhere" }}>
                        {t("clWrongModeHead", { mode: modeName(detail.transportMode), n: wrongBills.length })}
                        {wrongBills.slice(0, 3).map(b => t("clWrongModeItem", { no: b.displayTrackingNo || b.trackingNo || "—", mode: modeName(b.transportMode) })).join(t("clListComma"))}
                        {wrongBills.length > 3 ? t("clEtc") : ""}{t("clPeriod")}{blockPush ? t("clWrongModeBlock") : t("clWrongModeCheck")}
                      </div>
                    )}
                    <input value={statusRemark} onChange={(e) => { bumpDraft(); setStatusRemark(e.target.value); }} placeholder={t("clRemark")} style={{ ...inputStyle, minWidth: 200, flex: 1 }} />
                    {/* 下一站：选了目标状态就自动填上默认值，员工想改可以直接改（2026-08-06） */}
                    <input
                      value={nextStop}
                      onChange={(e) => { bumpDraft(); setNextStop(e.target.value); }}
                      placeholder={t("clNextStop")}
                      title={t("clNextStopTitle")}
                      style={{ ...inputStyle, maxWidth: 160 }}
                    />
                    {/* 这一步发生的时间（2026-10-14 老板要的）：默认现在，货实际哪天、几点到 / 走的可以改（常差一两天）。
                        按北京时间 —— 系统里、客户轨迹里显示的都是北京时间 */}
                    <label
                      title={t("clTimeTitle")}
                      style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 13, color: "var(--t-strong)", whiteSpace: "nowrap" }}
                    >
                      {t("clTimeLabel")}
                      <input
                        type="datetime-local"
                        value={statusTime || nowShown}
                        ref={timeInputRef}
                        max={maxNow}
                        onFocus={refreshNow}
                        onBlur={refreshNow}
                        // 没填完整（某一段被退格清掉）时浏览器给的是空串：不当回事，框里留着上一次完整的时间。
                        // 原来直接存空串，框会一下跳回「现在」—— 先改了日、再在月上按退格，日就被冲回今天，推上去是错的日子（10-14 实测）
                        onChange={(e) => { if (e.target.value) { bumpDraft(); setStatusTime(e.target.value); } }}
                        style={{ ...inputStyle, maxWidth: 200 }}
                      />
                    </label>
                    {statusTime && (
                      <button
                        type="button"
                        onClick={() => { bumpDraft(); setStatusTime(""); refreshNow(); }}
                        style={{ border: "none", background: "none", color: "var(--c-blue)", fontSize: 12, cursor: "pointer", padding: 0, whiteSpace: "nowrap" }}
                      >
                        {t("clResetNow")}
                      </button>
                    )}
                    {(() => {
                      // 没标运输方式的柜子先别给状态选项 —— 先选海运还是陆运，
                      // 再选对应的状态，两边的状态不放在一起（2026-08-06 用户要求）
                      if (!isLoadingMode(detail.transportMode)) {
                        return (
                          <span style={{ fontSize: 12, color: "var(--c-red-deep)" }}>
                            {missingModeHint}
                          </span>
                        );
                      }
                      const options = pushOptions;
                      if (options.length === 0) return null;
                      // 选好的目标状态还在可选里才算数（推失败后刷新发现柜子已经被推过了，旧的选择就作废）
                      const targetOk = options.includes(targetStatus);
                      const busy = pushingIds.includes(detail.id);
                      return (
                        <>
                          <select
                            value={targetOk ? targetStatus : ""}
                            onChange={(e) => {
                              bumpDraft();
                              setTargetStatus(e.target.value);
                              // 换目标状态时把下一站换成该状态的默认值，员工再决定要不要改
                              setNextStop(nextStopDefault(e.target.value, detail.transportMode));
                              refreshNow(); // 时间框没改过的话，显示的「现在」取最新的
                            }}
                            style={inputStyle}
                          >
                            <option value="">{t("clPickTarget")}</option>
                            {options.map((s) => (
                              <option key={s} value={s}>{statusName(s)}</option>
                            ))}
                          </select>
                          <button
                            disabled={!targetOk || busy}
                            onClick={() => { if (targetOk && !busy) void handlePushStatus(targetStatus); }}
                            style={{ border: "none", borderRadius: 6, padding: "8px 16px", background: targetOk && !busy ? "var(--c-blue)" : "#8B94A3", color: "var(--white)", fontWeight: 500, fontSize: 13, cursor: targetOk && !busy ? "pointer" : "not-allowed", whiteSpace: "nowrap" }}
                          >
                            {busy ? t("clPushing") : t("clPush")}
                          </button>
                        </>
                      );
                    })()}
                    {/* 推错了：整柜退回上一步，柜里每张运单那批轨迹一起删掉。
                        「装柜中」是第一步，没有上一步可退；
                        「派送中 / 已签收」是尾端派送那边推的，不归这里管（后端也会拒）——
                        所以这三种情况不显示按钮，别让人点了才看到报错。 */}
                    {!["LOADING", "OUT_FOR_DELIVERY", "SIGNED", "DELIVERING"].includes(detail.status) && (
                      <button
                        onClick={handleUndoStatus}
                        disabled={undoing}
                        style={{ border: "1px solid var(--l-soft)", borderRadius: 6, padding: "8px 16px", background: "var(--white)", color: undoing ? "var(--t-faint)" : "var(--c-red-deep)", fontWeight: 500, fontSize: 13, cursor: undoing ? "not-allowed" : "pointer", whiteSpace: "nowrap" }}
                      >
                        {undoing ? t("clUndoing") : t("clUndo", { status: statusName(detail.status) })}
                      </button>
                    )}
                    {/* 整柜不许在这一页删（后端也拦着）：删了会把货退回国内仓、柜子留成空壳，
                        而且客户那边整柜当场消失。整柜的事在「整柜管理」里做。（2026-09-24） */}
                    {isAdmin && detail.status === "LOADING" && !detail.isFcl && (
                      <button onClick={handleDelete} style={{ border: "1px solid #fecaca", borderRadius: 6, padding: "8px 16px", background: "#fef2f2", color: "var(--c-red-2)", fontWeight: 500, fontSize: 13, cursor: "pointer" }}>{t("clDeleteContainer")}</button>
                    )}
                    {detail.isFcl && (
                      <span style={{ fontSize: 12, color: "var(--t-muted)" }}>
                        {t("clFclNotice")}
                      </span>
                    )}
                  </div>
                </div>

                {customerExportOpen && detail.bills.length > 0 && (
                  <div role="region" aria-label={t("clCustomerExport")} style={{ border: "1px solid var(--l-soft)", borderRadius: 8, padding: "8px 12px", marginBottom: 12, background: "var(--white)" }}>
                    <div style={{ fontSize: 12, color: "var(--t-muted)", marginBottom: 4 }}>
                      {t("clCustomerExportHint")}
                    </div>
                    {exportCustomers.map((c) => {
                      const key = `${detail.id}:${c.clientId}`;
                      const noMark = !c.clientId || c.clientId === "未关联客户";
                      return (
                        <div key={key} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, padding: "5px 0", borderTop: "1px solid var(--l-soft)" }}>
                          <strong style={{ minWidth: 110, whiteSpace: "nowrap", fontFamily: "monospace", color: noMark ? "var(--t-faint)" : "var(--c-navy)" }}>{c.clientId || t("clNoClient")}</strong>
                          <span style={{ fontSize: 12, color: "var(--t-body)", whiteSpace: "nowrap" }}>{t("clBillsPieces", { bills: c.bills, pieces: c.pieces })}</span>
                          <button
                            type="button"
                            disabled={noMark || !!exportingCustomerKey}
                            onClick={() => void handleExportCustomer(c.clientId)}
                            title={noMark ? t("clNoMarkTitle") : t("clExportCustomerTitle", { client: c.clientId })}
                            style={{ border: "1px solid var(--c-blue)", borderRadius: 4, padding: "3px 10px", fontSize: 12, background: "var(--white)", color: noMark ? "var(--t-faint)" : "var(--c-blue)", cursor: noMark ? "not-allowed" : "pointer", whiteSpace: "nowrap" }}
                          >
                            {exportingCustomerKey === key ? t("clExporting") : t("clExportDispatch")}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* 已装运单列表 */}
                <div style={{ fontSize: 13, fontWeight: 500, color: "var(--t-strong)", marginBottom: 8 }}>{t("clLoadedBills", { n: detail.bills.length })}</div>
                {detail.bills.length === 0 ? (
                  <p style={{ color: "var(--t-strong)", fontSize: 13, marginBottom: 12 }}>{t("clNoBills")}</p>
                ) : (
                  <div style={{ marginBottom: 12 }}>
                    <div className="cl-bill-head" style={{ display: "grid", gridTemplateColumns: "1fr 0.6fr 0.7fr 0.5fr 0.4fr auto", gap: 4, padding: "4px 10px", fontSize: 11, color: "var(--t-muted)", fontWeight: 600, borderBottom: "1px solid var(--l-soft)" }}>
                      <span>{t("clColTracking")}</span>
                      <span>{t("clColMark")}</span>
                      <span>{t("clColPieces")}</span>
                      <span>{t("clColMode")}</span>
                      <span>{t("clColStatus")}</span>
                      <span>{t("clColAction")}</span>
                    </div>
                    {detail.bills.map((b) => (
                      <div key={b.id} className="cl-bill-row" style={{ display: "grid", gridTemplateColumns: "1fr 0.6fr 0.7fr 0.5fr 0.4fr auto", gap: 4, padding: "6px 10px", borderBottom: "1px solid var(--s-cool-2)", alignItems: "center", background: "var(--white)", fontSize: 12 }}>
                        <div>
                          {/* 给人看的号：没分柜的子单写原单号，跟箱子标签一样；下面「← 原单号」也就不用再写一遍（2026-12-30 第二批） */}
                          <span style={{ fontWeight: 600, fontFamily: "monospace", color: "var(--c-navy)" }}>{b.displayTrackingNo || b.trackingNo || "—"}</span>
                          {/* 「← 原单号」只写后台核过的（跟原单同一张订单，Codex 审查第 1 轮）；老后端照旧写 parentTrackingNo */}
                          {(() => {
                            const parentNo = b.familyParentTrackingNo !== undefined ? b.familyParentTrackingNo : b.parentTrackingNo;
                            return parentNo && (b.displayTrackingNo || b.trackingNo) !== parentNo ? <span style={{ display: "block", fontSize: 10, color: "#1e3a8a" }}>← {parentNo}</span> : null;
                          })()}
                          {b.itemName ? <span style={{ display: "block", color: "var(--t-body)", marginTop: 1 }}>{b.itemName}</span> : null}
                        </div>
                        <span style={{ color: "#14171D", fontWeight: 500 }}>{b.clientId ?? "—"}</span>
                        <span style={{ color: "var(--t-body)" }}>{t("clPiecesN", { n: b.loadedPieces })}{b.packageCount != null ? t("clOfTotal", { n: b.packageCount }) : ""}</span>
                        <span style={{ color: !detail.isFcl && isLoadingMode(detail.transportMode) && loadingModeProblem(detail.transportMode, b.transportMode) ? "var(--c-red-deep)" : "var(--t-body)" }}>{modeName(b.transportMode)}</span>
                        <span style={{ color: STATUS_COLOR[b.currentStatus ?? ""] ?? "var(--t-strong)", fontWeight: 500 }}>{b.currentStatus ? shipmentStatusIn(lang, b.currentStatus) : "—"}</span>
                        <div style={{ display: "flex", gap: 4 }}>
                          {/* 2026-08-06：这里原来只有状态文字，看不到轨迹，员工得跑回运单管理才能查 */}
                          <button
                            disabled={!b.trackingNo}
                            /* 没分柜的子单开原单那一页（合成一页、整段轨迹，2026-12-30 第二批）；真分柜的照旧开子单自己 */
                            onClick={() => b.trackingNo && openShipmentTrack({ trackingNo: b.displayTrackingNo || b.trackingNo })}
                            style={{ border: "1px solid var(--l-strong)", borderRadius: 4, padding: "2px 6px", fontSize: 11, background: "var(--white)", color: b.trackingNo ? "var(--c-navy)" : "var(--t-faint)", cursor: b.trackingNo ? "pointer" : "not-allowed", whiteSpace: "nowrap" }}
                          >
                            {t("clTrack")}
                          </button>
                          <button onClick={() => { setUnloadReason(null); setUnloadDialog({kind: "item", itemId: b.id, trackingNo: b.displayTrackingNo || b.trackingNo, loadedPieces: b.loadedPieces}); setUnloadCount(String(b.loadedPieces)); }} style={{ border: "1px solid #fca5a5", borderRadius: 4, padding: "2px 6px", fontSize: 11, background: "var(--white)", color: "var(--c-red-2)", cursor: "pointer" }}>{t("clUnload")}</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {/* 运单列表（可添加到装柜） */}
          {detail && !detail.isFcl && (
            <div style={{ border: "1px solid var(--l-soft)", borderRadius: 10, padding: 16, background: "var(--white)" }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: "#14171D", marginBottom: 8 }}>{t("clAddTitle")}</div>
              <p style={{ fontSize: 13, margin: "0 0 8px", color: isLoadingMode(detail.transportMode) ? "var(--t-body)" : "var(--c-red-deep)" }}>
                {isLoadingMode(detail.transportMode) ? t("clOnlyMode", { mode: modeName(detail.transportMode) }) : missingModeHint}
              </p>
              {invalidNo && (
                <div role="alert" style={{ color: "var(--c-red-deep)", fontSize: 13, marginBottom: 8 }}>
                  {t("clInvalidPick", { no: invalidNo, problem: selectionProblem(invalidNo) ?? "" })}
                  <button type="button" disabled={adding} onClick={() => setSelectedShipments({})}>{t("clClearPick")}</button>
                </div>
              )}
              {addFailure && (
                <div role="alert" style={{ color: "var(--c-red-deep)", fontSize: 13, marginBottom: 8, overflowWrap: "anywhere" }}>
                  {addFailure} <button type="button" onClick={() => setAddFailure("")}>{t("clClose")}</button>
                </div>
              )}
              {preloadNotice && (
                <div role="status" style={{ color: "var(--c-amber-deep)", background: "var(--c-amber-bg)", borderRadius: 6, padding: "6px 10px", fontSize: 13, marginBottom: 8, overflowWrap: "anywhere" }}>
                  {preloadNotice} <a href="/staff/container-loading/preloads" style={{ color: "inherit", fontWeight: 600, whiteSpace: "nowrap" }}>{t("clGoPreloads")}</a> <button type="button" onClick={() => setPreloadNotice("")}>{t("clClose")}</button>
                </div>
              )}
              <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                <input value={shipSearch.trackingNo} onChange={(e) => setShipSearch((v) => ({ ...v, trackingNo: e.target.value }))} placeholder={t("clTrackingNo")} style={{ ...inputStyle, flex: 1, minWidth: 120 }} />
                <input value={shipSearch.clientId} onChange={(e) => setShipSearch((v) => ({ ...v, clientId: e.target.value }))} placeholder={t("clColMark")} style={{ ...inputStyle, flex: 1, minWidth: 120 }} />
                <select value={shipSearch.transportMode} onChange={(e) => setShipSearch((v) => ({ ...v, transportMode: e.target.value }))} style={inputStyle}>
                  <option value="">{t("clAllModes")}</option>
                  <option value="sea">{modeName("sea")}</option>
                  <option value="land">{modeName("land")}</option>
                </select>
                <button disabled={!canAdd} onClick={handleBulkAdd} style={{ border: "none", borderRadius: 6, padding: "6px 14px", fontSize: 12, background: !canAdd ? "var(--t-strong)" : "var(--c-blue)", color: "var(--white)", cursor: !canAdd ? "not-allowed" : "pointer", fontWeight: 600 }}>
                  {adding ? t("clAdding") : t("clAddSelected", { n: selectedNos.length })}
                </button>
              </div>
              {/* 选择件数弹窗 */}
              {bulkPieceDialog && (
                <div style={{ position: "fixed", inset: 0, zIndex: 60, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.3)" }} onClick={() => { setBulkPieceDialog(null); setBulkPieceCount(""); }}>
                  <div style={{ background: "var(--white)", borderRadius: 10, padding: 20, boxShadow: "0 8px 40px rgba(0,0,0,0.2)", minWidth: 300 }} onClick={e => e.stopPropagation()}>
                    <h4 style={{ margin: "0 0 10px", fontSize: 15 }}>{t("clPieceDialog", { no: bulkPieceDialog })}</h4>
                    {pieceProblem && <p role="alert" style={{ color: "var(--c-red-deep)" }}>{pieceProblem}</p>}
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <input type="number" value={bulkPieceCount} onChange={e => setBulkPieceCount(e.target.value)} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 12px", fontSize: 14, width: "100%" }} min="1" autoFocus />
                    </div>
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
                      <button onClick={() => { setBulkPieceDialog(null); setBulkPieceCount(""); }} style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "6px 14px", background: "var(--white)", cursor: "pointer", fontSize: 13 }}>{t("clCancel")}</button>
                      <button disabled={!!pieceProblem} onClick={() => {
                        const n = parseInt(bulkPieceCount) || 0;
                        if (n > 0 && bulkPieceDialog) {
                          setSelectedShipments(p => ({ ...p, [bulkPieceDialog]: n }));
                        }
                        setBulkPieceDialog(null); setBulkPieceCount("");
                      }} style={{ border: "none", borderRadius: 6, padding: "6px 14px", background: "var(--c-blue)", color: "var(--white)", cursor: "pointer", fontSize: 13 }}>{t("clConfirm")}</button>
                    </div>
                  </div>
                </div>
              )}

              <div style={{ maxHeight: 300, overflow: "auto", border: "1px solid var(--s-cool-2)", borderRadius: 6 }}>
                {!shipmentsReady ? (
                  shipmentsLoadFailed ? (
                    <p role="alert" style={{ padding: 16, color: "var(--c-red-deep)", fontSize: 13, textAlign: "center" }}>
                      {t("clShipListFailed")}
                      <button type="button" onClick={retryShipmentList}
                        style={{ marginLeft: 8, border: "1px solid var(--l-strong)", borderRadius: 4, padding: "2px 10px", fontSize: 12, background: "var(--white)", color: "var(--c-blue)", cursor: "pointer" }}>
                        {t("clRetry")}
                      </button>
                    </p>
                  ) : <SearchingState variant="inline" center title={t("clSearching")} className="cl-ship-searching" />
                ) : filteredShipments.length === 0 ? (
                  <p style={{ padding: 16, color: "var(--t-strong)", fontSize: 13, textAlign: "center" }}>{t("clNoMatch")}</p>
                ) : filteredShipments.map((s) => {
                    const alreadyIn = existingShipmentIds.has(s.id);
                    const isSelected = s.trackingNo in selectedShipments;
                    const remaining = s.packageCount ?? 0;
                    const isParent = !s.parentTrackingNo;
                    const totalPkg = s.totalPackageCount ?? remaining;
                    const loadedChildren = isParent ? (loadedChildrenByParent[s.trackingNo] ?? []) : [];
                    /* 「已装柜(柜号)」：父单自己整票装过（老数据）按父单 id 找；现在装柜一律切子单，就按它的子单装进了哪几个柜写
                       （2026-10-14 dsh 复核第 2 轮：原来按父单 id 找子单 id，永远空）。只改这一格字，勾选照旧 —— 剩下的件数还能再装 */
                    const loadedContainer = loadedShipments[s.id]
                      ?? (loadedChildren.length > 0 ? [...new Set(loadedChildren.map((c) => c.manifestNo))].join("、") : undefined);
                    // 2026-10-06「待入库」（资料没补全）不许装柜，勾不上；后端装柜接口也挡着
                    const pendingInbound = s.currentStatus === "pendingInbound";
                    const problem = selectionProblem(s.trackingNo);
                    const disabled = adding || alreadyIn || pendingInbound || (isParent && remaining === 0) || (!!problem && !isSelected);
                    return (
                      <div key={s.id} style={{ padding: "8px 10px", borderBottom: "1px solid var(--s-cool-2)", opacity: alreadyIn ? 0.5 : 1, background: isSelected ? "var(--c-blue-bg)" : "transparent" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <input type="checkbox" checked={isSelected || alreadyIn} disabled={disabled} title={pendingInbound ? t("clPendingInboundTitle") : problem ?? undefined} onChange={() => {
                            if (disabled) return;
                            if (isSelected) { const n = { ...selectedShipments }; delete n[s.trackingNo]; setSelectedShipments(n); }
                            else { setBulkPieceDialog(s.trackingNo); setBulkPieceCount(String(remaining)); }
                          }} />
                          <span style={{ fontSize: 12, fontWeight: 600, fontFamily: "monospace", color: "var(--c-navy)", minWidth: 150 }}>{s.trackingNo}</span>
                          <span style={{ fontSize: 12, color: "#14171D", minWidth: 60 }}>{s.clientId ?? "—"}</span>
                          <span style={{ fontSize: 12, color: "var(--t-strong)", minWidth: 140 }}>
                            {isParent ? t("clTotalPieces", { n: totalPkg }) : t("clPiecesN", { n: totalPkg })}
                            {isParent && remaining < totalPkg ? <span style={{ color: "var(--c-green)", fontWeight: 600 }}>{t("clRemaining", { n: remaining })}</span> : null}
                          </span>
                          {isSelected && <span style={{ fontSize: 11, color: "var(--c-blue)", fontWeight: 600 }}>{t("clLoadN", { n: selectedShipments[s.trackingNo] })}</span>}
                          <span style={{ fontSize: 12, color: "var(--t-strong)", minWidth: 50 }}>{modeName(s.transportMode)}</span>
                          <span style={{ fontSize: 12, color: alreadyIn ? "var(--c-green-3)" : loadedContainer ? "#B45309" : "var(--t-strong)" }}>{alreadyIn ? t("clAlreadyIn") : loadedContainer ? t("clLoadedIn", { no: loadedContainer }) : s.currentStatus ? shipmentStatusIn(lang, s.currentStatus) : ""}</span>
                        </div>
                        {problem && !alreadyIn && remaining > 0 && isLoadingMode(detail.transportMode) && (
                          <div style={{ paddingLeft: 28, fontSize: 12, color: "var(--c-red-deep)", marginTop: 3 }}>{problem}</div>
                        )}
                        {loadedChildren.length > 0 && (
                          <div style={{ paddingLeft: 28, fontSize: 11, color: "var(--t-muted)", marginTop: 3 }}>
                            {loadedChildren.map(c => (
                              /* 没分柜的那张子单对外就写原单号 = 这一行的号，写「整票已装」不再重复写号（2026-12-30 第二批）；真分柜的照旧写子单号 */
                              <span key={c.shipmentId} style={{ marginRight: 14 }}>{c.displayTrackingNo && c.displayTrackingNo !== c.trackingNo
                                ? t("clWholeLoaded", { n: c.packageCount ?? "—", container: c.manifestNo })
                                : t("clChildLoaded", { no: c.trackingNo, n: c.packageCount ?? "—", container: c.manifestNo })}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}
        </div>
      </div>

      
      {unloadDialog && detail && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.3)" }} onClick={() => setUnloadDialog(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="unload-heading" style={{ background: "var(--white)", borderRadius: 10, padding: 20, boxShadow: "0 8px 40px rgba(0,0,0,0.2)", width: "min(400px, 92vw)", maxHeight: "90vh", overflow: "auto" }} onClick={e => e.stopPropagation()}>
            <h4 id="unload-heading" style={{ margin: "0 0 10px", fontSize: 16, overflowWrap: "anywhere" }}>
              {unloadDialog.kind === "delete" ? t("clDeleteHeading", { no: detail.manifestNo }) : t("clUnloadHeading", { no: unloadDialog.trackingNo ?? detail.manifestNo })}
            </h4>
            {unloadDialog.kind === "item" ? (
              <label style={{ fontSize: 13 }}>
                {t("clUnloadCount", { n: unloadDialog.loadedPieces })}
                <input type="number" value={unloadCount} onChange={e => setUnloadCount(e.target.value)} style={{ ...inputStyle, width: "100%", marginTop: 6 }} min="1" max={unloadDialog.loadedPieces} autoFocus />
              </label>
            ) : (
              <p style={{ color: "var(--c-red-deep)", fontSize: 13 }}>{t("clDeleteAll", { n: detail.bills.length })}</p>
            )}
            <fieldset style={{ padding: 0, margin: "16px 0", border: 0, fontSize: 14 }}>
              <legend style={{ fontWeight: 600 }}>{t("clUnloadReason")}</legend>
              {(["return", "correction"] as const).map(reason => (
                <label key={reason} style={{ display: "block", padding: 10, marginTop: 8, border: "1px solid var(--l-strong)", borderRadius: 6, cursor: "pointer" }}>
                  <input type="radio" name="unload-reason" checked={unloadReason === reason} onChange={() => setUnloadReason(reason)} />
                  {" " + (reason === "return" ? t("clReasonReturn") : t("clReasonFix"))}
                  <span style={{ display: "block", fontSize: 12, margin: "4px 0 0 24px", color: "var(--t-muted)" }}>
                    {reason === "return" ? t("clReasonReturnHint") : t("clReasonFixHint")}
                  </span>
                </label>
              ))}
            </fieldset>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button onClick={() => setUnloadDialog(null)} style={inputStyle}>{t("clCancel")}</button>
              <button disabled={!unloadReason || (unloadDialog.kind === "item" && (!Number.isInteger(Number(unloadCount)) || Number(unloadCount) <= 0 || Number(unloadCount) > unloadDialog.loadedPieces))}
                onClick={() => {
                  if (!unloadReason) return;
                  if (unloadDialog.kind === "delete") { void handleDelete(); return; }
                  const n = Number(unloadCount);
                  void handleRemoveShipment(unloadDialog.itemId, unloadReason, unloadDialog.loadedPieces, n === unloadDialog.loadedPieces ? undefined : n);
                  setUnloadDialog(null);
                }}
                style={{ ...inputStyle, border: 0, background: unloadReason ? "var(--c-red-2)" : "var(--t-faint)", color: "var(--white)" }}>
                {unloadDialog.kind === "delete" ? t("clConfirmDeleteAll") : t("clConfirmUnload")}
              </button>
            </div>
          </div>
        </div>
      )}
      <Toast open={toast.length > 0} message={toast} />
    </>
  );
}
