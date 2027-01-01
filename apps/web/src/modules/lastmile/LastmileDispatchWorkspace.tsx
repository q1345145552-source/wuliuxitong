"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { apiBaseUrl, authHeaders, parseApiResponse, fetchWithSession as fetch } from "../../services/core-api";
import { openShipmentTrack } from "../shipment/ShipmentTrackModal";
import { Finance2HoldPanel } from "../../components/finance2/Finance2HoldPanel";
import { createRequestGate } from "../shared/request-gate";
import { compressImageForUpload } from "../shared/image-compress";
import SearchingState from "../layout/SearchingState";
import { MAX_SIGN_PHOTOS, signPhotoCountOf, signRoomOf } from "../../../../../packages/shared-types/sign-photos";
import { downloadLastmileCustomerWorkbook } from "./exportDispatchWorkbooks";
import type { LastmileOrderItem, LastmileShipmentOption, LastmileWdGroup } from "./types";
import { shownNo, trackNoOf } from "./display-no";
import {
  initialPaste, pasteChecks, pasteClear, pasteConfirm, pasteDropMany, pasteEdited, pasteListChanged, pasteNeedsFresh, pasteNotes, pasteSelectMany, pasteToggle,
  type ListStatus, type PasteNotes, type PasteSession,
} from "./paste-session";
import {
  buildLastmileWdGroups,
  filterLastmileWdGroups,
  lastmileSummaryOf,
  summarizeLastmileMeta,
  type LastmileStatusFilter,
} from "./viewModel";

const WD_PAGE_SIZE = 20;

export type LastmileDispatchWorkspaceProps = {
  id?: string;
  visible?: boolean;
  showHeading?: boolean;
  surface?: "page" | "embedded";
  lmShipments: LastmileShipmentOption[];
  lmOrderList: LastmileOrderItem[];
  ordersLoading?: boolean;
  ordersError?: string;
  shipmentsLoading?: boolean;
  shipmentsError?: string;
  /** 有变化时悄悄重拉没成功、手上的可能是旧的（不显示报错；搜不到 / 粘贴对不上时不说「没有」，2026-12-25 Codex 审查第 3 轮） */
  shipmentsStale?: boolean;
  onToast: (message: string) => void;
  onReloadOrders: () => void | Promise<void>;
  onLoadShipments: () => void | Promise<void>;
  /**
   * 能不能撤销误签收（2026-09-11）。只有管理端传 true ——
   * 员工手滑点错找管理员撤，别自己把签收记录来回掰。
   */
  canUnsign?: boolean;
};

const inputStyle = {
  border: "1px solid var(--line)",
  borderRadius: "var(--a3-radius)",
  background: "var(--white)",
} as const;

function addressLabel(order: LastmileOrderItem): string {
  return order.receiverAddress?.trim() || "收货地址未填写";
}

/** 老后台（不带原因码）回的「还在别的派送单派送中、要不要改派」就这两句（apps/api/src/modules/admin-ops/routes.ts）；
    别的话里正好有「派送中」三个字（唛头、单号里带着）也不算（Codex 第 5、6 轮建议） */
const isDeliveringConflictText = (message: string): boolean =>
  message.startsWith("下面运单还在别的派送单里派送中：") || /正在 \S+ 派送中，派送信息已变化，请重新确认改派。$/.test(message);

/** 确认改派的一行：派送单行 id、哪票货（运单 id）、在哪张派送单上（2026-12-31 两家审查第 15 轮 Codex 第 2 条；第 16 轮第 2 条加了行 id）。
    确认框里列的就是这几行，发的时候交给后台（confirmedMoves），后台只挪这几行 */
type MovePair = { id: string; shipmentId: string; deliveryNo: string };
const isMovePair = (value: unknown): value is MovePair => {
  if (!value || typeof value !== "object") return false;
  const { id, shipmentId, deliveryNo } = value as Record<string, unknown>;
  return typeof id === "string" && typeof shipmentId === "string" && typeof deliveryNo === "string";
};

/** 粘贴那几句里「还没办好」的：原来对上的那张变了、分成了几张（连同分成的是哪几张单：id + 写的号）、说不清、先没勾、已经取消勾选 ——
    点建时、改派重发前跟手上那份一比，变了就不建（勾的单一样、原单号却分成了两张这种，Codex 审查第 7 轮第 8、10 条；
    分成两张变成三张也算，第 8 轮第 7 条；同号换了一张（卸了重装）也算，第 9 轮第 5 条） */
const openIssues = (n: PasteNotes): string => JSON.stringify([n.changed, n.splitKeys, n.ambiguous, n.held, n.revoked]);

/** 两份粘贴勾选勾的是不是同几张 */
const sameSelected = (a: PasteSession, b: PasteSession): boolean => a.selected.size === b.selected.size && [...a.selected].every((id) => b.selected.has(id));

/** 带空格那几段还在等可派送运单拉全了再核：不建时说的话 */
const heldToSay = (segments: string[]): string =>
  `带空格的 ${segments.join("、")} 还没核（可派送运单这次可能不全或不是最新的），这次没建。请等列表拉全（或点「重新加载可派送运单」），或者用逗号、换行分开再匹配，再建`;

export default function LastmileDispatchWorkspace(props: LastmileDispatchWorkspaceProps) {
  const [activeView, setActiveView] = useState<"tasks" | "create">("tasks");
  /** 现在显示的是哪一块、整个尾端派送在不在屏上：建单回话回来时要知道员工还在不在建单那块（两家审查第 15 轮 Codex 第 3 条）。
      换块一律走 showView，当场写进 ref（别等重画）；visible 是外面传的，每次画都记；关掉了（整柜那一页切走会卸掉）记在 mountedRef */
  const activeViewRef = useRef(activeView);
  const showView = (view: "tasks" | "create") => {
    activeViewRef.current = view;
    setActiveView(view);
  };
  const visibleRef = useRef(props.visible !== false);
  visibleRef.current = props.visible !== false;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  /** 员工这会儿看得见建单那块：没关掉、尾端派送在屏上、页签是「创建 WD」 */
  const onCreateNow = () => mountedRef.current && visibleRef.current && activeViewRef.current === "create";
  /* 批量粘贴勾选的整套状态（勾着哪几张、每张是哪个号勾上的、员工自己勾的 / 取消过的、自动撤掉过的号、等列表拉完再比的那段字、几句提示），
     放在一个对象里，每个动作一个纯函数算下一份（paste-session.ts）—— 2026-12-30 没分柜不显示 -1 第二批，Codex 审查第 3 轮：
     原来十来个状态、三个 effect 互相抢着改，等加载 / 自动重比 / 员工取消 / 同号换单交叉起来就勾错、勾多、只派一部分。
     老规矩照旧在里面：粘贴的单号等可派送运单拉完再比（2026-12-25 老板：搜运单时先显示「查询中」，别先说没搜到）；
     列表根本没拉下来时不说「没找到」；手上那份不全时对不上的号只说「没能确认」（2026-12-25 Codex 审查第 1、3 轮） */
  const [paste, setPaste] = useState(initialPaste);
  const selected = paste.selected;
  /** 光标在不在粘贴框里：列表拉完那一刻员工还在框里打字，等着的那段先不比（不拿半截号去比），离开框再比（Codex 审查第 3 轮第 3 条） */
  const batchFocused = useRef(false);
  /** 建单请求在路上时读「现在」的勾选（回 409 要重发前核一下勾选变没变，Codex 审查第 4 轮第 6 条） */
  const pasteRef = useRef<PasteSession>(paste);
  pasteRef.current = paste;
  const [shipmentSearch, setShipmentSearch] = useState("");
  const [batchInput, setBatchInput] = useState("");
  const [driverName, setDriverName] = useState("");
  const [licensePlate, setLicensePlate] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [deliveryDate, setDeliveryDate] = useState("");
  const [appendTarget, setAppendTarget] = useState("");
  const [signTargetId, setSignTargetId] = useState("");
  /** 「看凭证」：哪一票（标题带单号，看图的人知道自己在看谁的凭证，2026-09-01）+ 图编号 + 现在看第几张 + 取到的图（2026-12-24 起可以多张） */
  const [viewer, setViewer] = useState<{ order: LastmileOrderItem; refs: string[]; index: number; srcs: Record<string, string> } | null>(null);
  /** 这次选照片是「上传签收」还是「补传签收图」、最多能选几张（2026-12-24） */
  const [signMode, setSignMode] = useState<"sign" | "add">("sign");
  const [signRoom, setSignRoom] = useState(MAX_SIGN_PHOTOS);
  /** 作废回来时要知道弹窗还开着哪一票（等作废那一会儿员工可能关了、或换去看别的票） */
  const viewerRef = useRef(viewer);
  viewerRef.current = viewer;
  const [signHave, setSignHave] = useState(0);
  const [orderSearch, setOrderSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<LastmileStatusFilter>("all");
  const [busy, setBusy] = useState(false);
  const [exportingKey, setExportingKey] = useState("");
  const [page, setPage] = useState(1);
  const signFileRef = useRef<HTMLInputElement>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const dispatchPending = useRef(false);
  /** 建单请求在路上（busy 签收、撤销签收那几个也用，这个只管建单）：勾选不动、列表变了记在影子里（Codex 审查第 5、6 轮第 6、9 条） */
  const [dispatching, setDispatching] = useState(false);
  /** 建单请求在路上时的影子：列表每变一次都在它上面核一遍（中间那份看到的「说不清」也记下），勾选不动；没建成 / 回 409 要重发时用它 */
  const shadowRef = useRef<PasteSession | null>(null);
  /** 点建那一刻的列表和样子：请求在路上时页面上那几句话按它算（不然列表一变就冒出「建单会失败」，可这次请求其实建成了，Codex 第 6 轮建议 14） */
  const submitListRef = useRef<{ list: typeof props.lmShipments; status: ListStatus } | null>(null);
  /** 被「原单上已经开过派送单」那道拦挡下（后台回话带 blockedShipmentIds）：那句话 + 被挡的那几张。
      话长，原来走 2.2 秒的提示，员工还没看清是哪一票就收了（2026-12-31 老板「改」）—— 留在建单按钮下面，
      员工把那几张都去掉、点「知道了」、再点建、建成了或清了草稿才收。别的提示照旧 */
  const [blockedNote, setBlockedNote] = useState<{ message: string; ids: string[] } | null>(null);

  const allGroups = useMemo(() => buildLastmileWdGroups(props.lmOrderList), [props.lmOrderList]);
  const summary = useMemo(() => lastmileSummaryOf(allGroups), [allGroups]);
  const filteredGroups = useMemo(
    () => filterLastmileWdGroups(allGroups, orderSearch, statusFilter),
    [allGroups, orderSearch, statusFilter],
  );
  const totalPages = Math.max(1, Math.ceil(filteredGroups.length / WD_PAGE_SIZE));
  const pagedGroups = useMemo(
    () => filteredGroups.slice((page - 1) * WD_PAGE_SIZE, page * WD_PAGE_SIZE),
    [filteredGroups, page],
  );

  const deliveringByShipment = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const order of props.lmOrderList) {
      if (order.status !== "DELIVERING") continue;
      const numbers = map.get(order.shipmentId) ?? new Set<string>();
      numbers.add(order.deliveryNo);
      map.set(order.shipmentId, numbers);
    }
    return map;
  }, [props.lmOrderList]);
  const otherDeliveries = (shipmentId: string) =>
    [...(deliveringByShipment.get(shipmentId) ?? [])].filter((number) => number !== appendTarget);

  const filteredShipments = useMemo(() => {
    const query = shipmentSearch.trim().toLocaleLowerCase();
    if (!query) return props.lmShipments;
    return props.lmShipments.filter((shipment) => [
      shipment.trackingNo,
      // 列表上写的显示号（没分柜的是原单号，2026-12-30 第二批）也要搜得到；真号照旧认（旧清单印的是 -1）
      shipment.displayTrackingNo,
      shipment.clientId,
      shipment.itemName,
      shipment.receiverName,
      shipment.receiverPhone,
      shipment.receiverAddress,
    ].some((value) => String(value ?? "").toLocaleLowerCase().includes(query)));
  }, [props.lmShipments, shipmentSearch]);

  const customerIds = useMemo(
    () => [...new Set(props.lmShipments.map((shipment) => shipment.clientId).filter(Boolean))],
    [props.lmShipments],
  );

  useEffect(() => setPage(1), [orderSearch, statusFilter]);
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const resetCreateDraft = () => {
    setPaste(initialPaste());
    setShipmentSearch("");
    setBatchInput("");
    setDriverName("");
    setLicensePlate("");
    setPhoneNumber("");
    setDeliveryDate("");
  };

  /* 被挡下的那几张员工都去掉了（自己取消勾、清空已选、粘贴核对撤掉、建成了或取消追加清了草稿）：那句话就收 */
  useEffect(() => {
    if (blockedNote && !blockedNote.ids.some((id) => selected.has(id))) setBlockedNote(null);
  }, [blockedNote, selected]);

  /** 手上那份不能当真：搜不到 / 对不上不能说「没有」（2026-12-25 Codex 审查第 1、3、4 轮）。
      "cut"：有一份、但报了错（超过上限没拿全，或者刷新没成功、手上是旧的 —— 原因写在列表下面）；
      "stale"：有变化时悄悄重拉没成功、可能不是最新的（不报错）—— 手上是空的也一样（原来空列表就当真了，说「没找到」）。
      一张都没拉到又报了错的，走「没加载出来」那条，不在这里 */
  const shipmentsIncomplete: false | "cut" | "stale" = props.shipmentsError ? (props.lmShipments.length > 0 ? "cut" : false) : props.shipmentsStale ? "stale" : false;

  /** 可派送运单现在的样子，交给粘贴那一套（paste-session.ts） */
  const listStatus = { loading: props.shipmentsLoading === true, error: props.shipmentsError ?? "", stale: props.shipmentsStale === true };
  /** 最新的列表和它的样子：建单请求在路上时勾选不动，回 409 要重发前拿它补核（Codex 审查第 5 轮第 6 条） */
  const listNowRef = useRef<{ list: typeof props.lmShipments; status: ListStatus }>({ list: props.lmShipments, status: listStatus });
  listNowRef.current = { list: props.lmShipments, status: listStatus };
  /** 粘贴那块要说的几句（按现在的勾选算：员工已经勾上的不再说「已经取消勾选」「没再勾上」） */
  const notes = useMemo(
    () => (dispatching && submitListRef.current
      ? pasteNotes(paste, submitListRef.current.list, submitListRef.current.status)
      : pasteNotes(paste, props.lmShipments, { loading: props.shipmentsLoading === true, error: props.shipmentsError ?? "", stale: props.shipmentsStale === true })),
    [paste, props.lmShipments, props.shipmentsLoading, props.shipmentsError, props.shipmentsStale, dispatching],
  );

  /** 重拉可派送运单的按钮（2026-12-25 dsh 审查第 1、2 轮）：列表报错 / 可能是旧的时一直在 —— 管理员端没有右上角「刷新数据」，
      原来点了「重新加载」又失败，状态从「可能是旧的」变成「报错」，按钮就没了、没地方再试。拉的时候灰着、写「加载中…」 */
  /** 粘贴那块已经带着一个重拉按钮（「没加载出来」/ 对不上的号说「没能确认」）：下面列表里那几句就不再各出一个（dsh 第 3 轮） */
  const batchShowsReload = notes.noList || (notes.missing.length > 0 && notes.unsure !== false) || notes.held.length > 0;
  const reloadShipmentsButton = (label: string) => (
    <button type="button" className="lastmile-button lastmile-button--secondary" style={{ background: "var(--white)", marginLeft: 8 }}
      disabled={props.shipmentsLoading} onClick={() => void props.onLoadShipments()}>
      {props.shipmentsLoading ? "加载中…" : label}
    </button>
  );

  /**
   * 员工确认框里的字：click 点「匹配并勾选」—— 他要的就是框里这几个号，先忘掉取消过的、撤掉过的；
   * blur 离开输入框 —— 字跟最近比过的一样就不比（「清空已选」以后点一下框再离开不会又全勾回，Codex 第 2 轮）。
   * 列表在拉就记下这段原文，拉完再比（员工又改了字，那次作废）。规则都在 paste-session.ts
   */
  const confirmBatchInput = (mode: "click" | "blur") => setPaste((s) => pasteConfirm(s, batchInput, mode, props.lmShipments, listStatus));

  /* 可派送运单变了（拉完、刷新、报错、变成可能是旧的）：先核已经被粘贴勾上的（不对了就撤、写明请重新确认），再比等着拉完的那段字，
     再补还没对上的号 —— 同一次算完（2026-12-30 第二批 Codex 审查第 3 轮：原来三个 effect 先后抢，拉完那一下先勾上新的一张、下一轮才撤旧的）。
     2026-12-25 起的老规矩照旧：对不上的号列表变了就再核；「没加载出来」又好了自动再比；等着的那次拉完自动比 */
  useEffect(() => {
    const status = { loading: props.shipmentsLoading === true, error: props.shipmentsError ?? "", stale: props.shipmentsStale === true };
    /* 建单请求在路上：屏上的勾选、提示都先不动（Codex 审查第 5 轮第 6 条：原来这期间列表拉回来会自动补勾，请求成功那一下又把补勾的一起清掉，
       员工不知道少建了）；列表每变一次都在影子上核一遍（Codex 第 6 轮第 9 条：只核最后一份，中间那份看到的「说不清」就丢了），
       没建成 / 回 409 要重发时用影子 */
    if (dispatching) {
      if (shadowRef.current) shadowRef.current = pasteListChanged(shadowRef.current, props.lmShipments, status, false);
      return;
    }
    setPaste((s) => pasteListChanged(s, props.lmShipments, status, batchFocused.current));
  }, [props.lmShipments, props.shipmentsLoading, props.shipmentsError, props.shipmentsStale, dispatching]);

  /** 列表这会儿不可信（在拉、没刷新成功、报错）时，按原单号整票勾的、只靠带空格那段勾上的没法确认：返回要说的话，没事返回 null（点建、改派重发前都用） */
  const unsureToSend = (s: PasteSession, status: ListStatus): string | null => {
    if (!status.loading && !status.error && !status.stale) return null;
    const { whole, spaced } = pasteNeedsFresh(s);
    const why = status.loading ? "还在加载" : "刚才没刷新成功";
    if (whole.length > 0) return `按原单号勾的 ${whole.join("、")}：可派送运单${why}，没法确认还是整票，请等列表加载好（或点「重新加载可派送运单」）再建`;
    if (spaced.length > 0) return `按带空格那段勾的 ${spaced.join("、")}：可派送运单${why}，没法确认那段是不是拆对了，请等列表加载好（或点「重新加载可派送运单」）再建`;
    return null;
  };

  const submitDispatch = async () => {
    if (dispatchPending.current) return;
    /* 再点建：上一次被挡的那句话先收掉（老板说的「再点建就收」）—— 这次在发请求之前就被拦下来也一样（两家审查第 15 轮 Codex 第 4 条 / dsh 第 4 条：
       原来要等请求真发出去才收，「可派送运单还在加载」那种提示出来了、旧的那句还挂着）。这次的结果再说这次的 */
    setBlockedNote(null);
    /* 列表刚变、还没来得及核（页面画了、effect 还没跑）就点了建：先拿最新画出来的那份列表核一遍 —— 勾的单、交后台核的、还没办好的那几句
       有变化就不建，屏上换成核过的那份，请员工看过再点（Codex 审查第 7 轮第 8 条：原来只有回 409 重发前才补核） */
    const latest = listNowRef.current;
    const fresh = pasteListChanged(pasteRef.current, latest.list, latest.status, false);
    const issuesAtSubmit = openIssues(pasteNotes(fresh, latest.list, latest.status));
    if (!sameSelected(pasteRef.current, fresh) || JSON.stringify(pasteChecks(pasteRef.current)) !== JSON.stringify(pasteChecks(fresh))
      || openIssues(pasteNotes(pasteRef.current, latest.list, latest.status)) !== issuesAtSubmit) {
      pasteRef.current = fresh;
      setPaste(fresh);
      props.onToast("可派送运单刚刚变了，勾选已经按最新的列表核过一遍，这次没建。请看一下下面勾的、写的，再点一次建");
      return;
    }
    /* 粘贴的号还在等列表拉完再匹配：这时候建，只会建手上已经勾的那几票，粘的那几个号悄悄落下（Codex 审查第 1 轮）。按钮也灰着 */
    if (notes.pending) {
      props.onToast("粘贴的运单号还在等可派送运单加载完再匹配，请稍等一下再建");
      return;
    }
    /* 带空格那几段还在等可派送运单拉全了再核（先没勾）：这时候建，那几个号悄悄落下、建完草稿一清就没了（Codex 审查第 6 轮第 8 条）。按钮也灰着 */
    if (notes.held.length > 0) {
      props.onToast(heldToSay(notes.held));
      return;
    }
    const shipmentIds = [...selected];
    /* 被粘贴勾上的那几张（员工自己勾的不算，2026-12-30 第二批 Codex 审查第 2、3 轮）：提交时交给后台，锁住运单以后再核一次 ——
       按原单号整票勾的还得是整票、按自己的号勾的号没改（原单还没拆出子单）；核不上整车不建。
       按原单号整票勾的、只靠带空格那段勾上的（Codex 第 5 轮），列表正在重拉、没刷新成功、可能是旧的时没法确认，先不建 */
    const pastePicks = pasteChecks(paste);
    const unsure = unsureToSend(paste, listStatus);
    if (unsure) {
      props.onToast(unsure);
      return;
    }
    if (shipmentIds.length === 0) {
      props.onToast("请先勾选运单");
      return;
    }
    /* 页面自己看出来要改派的那几行：勾着的这几票、还在派送、派送单号不是要追加的这一车（新建时就是空号的行），而且这一票不是已经在要追加的那一车里
       （后台照旧跳过它、不派不挪，2026-12-31 两家审查第 18 轮：跟后台锁前、锁后那两道一个口径）。确认框和确认清单都从这一份出（第 19 轮 Codex 第 2 条：
       原来分开算，新建时空派送单号的在途行确认框里没列、清单里却交了，后台就把它挪了） */
    const picked = new Set(shipmentIds);
    const inAppendTarget = new Set(appendTarget ? props.lmOrderList.filter((order) => order.deliveryNo === appendTarget).map((order) => order.shipmentId) : []);
    const localMoves = props.lmOrderList.filter((order) => order.status === "DELIVERING" && picked.has(order.shipmentId)
      && order.deliveryNo !== appendTarget && !inAppendTarget.has(order.shipmentId));
    const conflicts = shipmentIds.flatMap((id) => {
      const numbers = [...new Set(localMoves.filter((order) => order.shipmentId === id).map((order) => order.deliveryNo))];
      // 写给人看的号（没分柜的是原单号，2026-12-30 第二批）
      const shipment = props.lmShipments.find((one) => one.id === id);
      const label = shipment ? shownNo(shipment) : id;
      return numbers.length > 0 ? [`${label}（${numbers.join("、")}）`] : [];
    });
    const confirmMove = (details: string) => confirm(`${details}\n确定要挪到这张单吗？旧单里会去掉，客户轨迹记一条「改派」。`);
    /* 确认改派的是哪几行（2026-12-31 两家审查第 15 轮 Codex 第 2 条）：确认框里列的「派送单行 id、哪票货、在哪张派送单上」，发的时候一起交给后台 ——
       后台只挪这几行；查到别的（员工点确定之前别人刚派上车的、换了一辆车的、删了又新加的一行）整车不建，回 409 再确认一次。
       原来只交一个「挪」：确认框里只列了一张，后台查到两张就挪两张 */
    const confirmedMoves = new Map<string, MovePair>();
    const confirmPairs = (pairs: MovePair[]) => {
      for (const pair of pairs) confirmedMoves.set(JSON.stringify([pair.id, pair.shipmentId, pair.deliveryNo]), pair);
    };
    let moveFromDelivering = false;
    if (conflicts.length > 0) {
      if (!confirmMove(`下面 ${conflicts.length} 票还在别的派送单里派送中：\n${conflicts.join("\n")}`)) return;
      // 确认框里列的就是这几行
      confirmPairs(localMoves.map((order) => ({ id: order.id, shipmentId: order.shipmentId, deliveryNo: order.deliveryNo })));
      moveFromDelivering = true;
    }
    dispatchPending.current = true;
    shadowRef.current = paste;
    submitListRef.current = { list: props.lmShipments, status: listStatus };
    setDispatching(true);
    setBusy(true);
    let created = false;
    let reloadAfter = false;
    /** 这次被「原单上已经开过派送单」挡下了：那句话和被挡的那几张（最后看还勾没勾着，定留在按钮下面还是弹提示）。
        包一层对象：在循环里的 catch 里赋值，直接用 let 的话 TypeScript 在 finally 里推成「不可能有值」 */
    const blockedFail: { now: { message: string; ids: string[] } | null } = { now: null };
    try {
      let result: { deliveryNo?: string; count: number; moved: number; skipped: string[]; holdNotice?: string | null } | undefined;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await fetch(`${apiBaseUrl()}/admin/lastmile/orders`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify({
            shipmentIds,
            deliveryNo: appendTarget || undefined,
            driverName: appendTarget ? undefined : driverName.trim(),
            licensePlate: appendTarget ? undefined : licensePlate.trim(),
            phoneNumber: appendTarget ? undefined : phoneNumber.trim(),
            deliveryDate: appendTarget ? undefined : deliveryDate,
            moveFromDelivering,
            ...(moveFromDelivering ? { confirmedMoves: [...confirmedMoves.values()] } : {}),
            ...(pastePicks.length > 0 ? { pastePicks } : {}),
          }),
        });
        /* 409 是不是「还在别的派送单派送中、要不要改派」：新后台回话里带原因（data.reason，2026-12-30 第二批 Codex 审查第 3 轮 ——
           原来只看话里有没有「派送中」三个字，单号里正好带这三个字就会误弹改派）；老后台不带原因，照旧看话。
           被「原单上已经开过派送单」挡下的还带那几张的 id（data.blockedShipmentIds，2026-12-31）；老后台不带，照旧弹提示。
           要改派的还带现在查到的在途派送单（data.delivering，两家审查第 15 轮 Codex 第 2 条）：员工确认了就把这几张交回去；老后台不带，照旧只交「挪」（老后台本来就不认） */
        const conflictOf: Promise<{ reason: string | undefined; blockedIds: string[]; delivering: MovePair[] }> = response.status === 409 && typeof response.clone === "function"
          ? response.clone().json().then((body: { data?: { reason?: unknown; blockedShipmentIds?: unknown; delivering?: unknown } } | null) => ({
            reason: typeof body?.data?.reason === "string" ? body.data.reason : undefined,
            blockedIds: Array.isArray(body?.data?.blockedShipmentIds) ? body.data.blockedShipmentIds.filter((id): id is string => typeof id === "string") : [],
            delivering: Array.isArray(body?.data?.delivering) ? body.data.delivering.filter(isMovePair) : [],
          })).catch(() => ({ reason: undefined, blockedIds: [], delivering: [] }))
          : Promise.resolve({ reason: undefined, blockedIds: [], delivering: [] });
        try {
          result = await parseApiResponse<{ deliveryNo?: string; count: number; moved: number; skipped: string[]; holdNotice?: string | null }>(response);
          break;
        } catch (error) {
          const { reason, blockedIds, delivering: deliveringNow } = await conflictOf;
          // 老后台不带原因：只认后台真的那两句改派原话（isDeliveringConflictText；Codex 第 4 轮建议 10、第 5、6 轮建议：原来话里有「派送中」三个字就算）
          const delivering = reason !== undefined
            ? reason === "DELIVERING"
            : error instanceof Error && isDeliveringConflictText(error.message);
          /* 员工这会儿不在建单那块（切去看派送任务了、尾端派送不在屏上或者关掉了）：不弹改派确认、不重发 —— 他看不到要挪到哪一车
             （两家审查第 16 轮 Codex 建议 7）；改派重发回来又要改派也一样（第 17 轮 dsh 建议 2）。说一声没建（追加的写明是哪一车：
             再点回「创建 WD」追加的草稿会清掉，要从那一车重新点「追加运单」，第 17 轮 Codex 建议 3），可派送运单照样重拉 */
          if (response.status === 409 && error instanceof Error && delivering && !onCreateNow()) {
            reloadAfter = true;
            void props.onReloadOrders(); // 派送单列表也重拉：提示叫员工回「派送任务」看那一车，屏上要是最新的（第 18 轮 Codex 可不改 6 / dsh 建议 2）
            props.onToast(appendTarget
              ? `追加到 ${appendTarget} 的这几票没有加上：有运单还在别的派送单里派送中。要改派请回到「派送任务」，在 ${appendTarget} 点「追加运单」重新勾选，看清确认框再挪`
              : "这一车没有建：有运单还在别的派送单里派送中。要改派请回到「创建 WD」核对勾选、再点一次建，看清确认框再挪");
            return;
          }
          if (attempt === 0 && response.status === 409 && error instanceof Error && delivering) {
            /* 等回话这会儿列表变了（请求在路上时勾选不动）：先拿现在的列表把粘贴勾上的核一遍（不对的撤掉、写明），
               勾选或交后台核的跟发出去那份不一样了就不重发，请员工看过再建（Codex 审查第 4 轮第 6 条、第 5 轮第 6 条）。
               员工自己改不了 —— 请求在路上时勾选、粘贴、清空、按唛头全选、取消追加、车辆信息都灰着 */
            const latestList = listNowRef.current;
            const now = pasteListChanged(shadowRef.current ?? pasteRef.current, latestList.list, latestList.status, false);
            shadowRef.current = now;
            pasteRef.current = now;
            setPaste(now);
            const nowNotes = pasteNotes(now, latestList.list, latestList.status);
            // 带空格那几段还在等列表拉全（先没勾）：跟点建时一样拦，说清是哪几段（Codex 第 6 轮第 8 条：原来重发前不看）
            if (nowNotes.held.length > 0) {
              props.onToast(heldToSay(nowNotes.held));
              return;
            }
            const same = now.selected.size === shipmentIds.length && shipmentIds.every((id) => now.selected.has(id))
              && JSON.stringify(pasteChecks(now)) === JSON.stringify(pastePicks)
              // 还没办好的那几句也得跟点建时一样：勾的单没变、交后台核的也没变，可原单号这会儿分成了两张（另一张没勾）这种，也不重发（Codex 审查第 7 轮第 10 条）
              && openIssues(nowNotes) === issuesAtSubmit;
            if (!same) {
              props.onToast("等回话这会儿勾选变了，这次没建。请看一下下面勾的是不是对的，再点一次建");
              return;
            }
            // 列表这会儿不可信：跟点建时一样拦（Codex 第 5 轮建议 12：原来重发前不看）
            const unsureNow = unsureToSend(now, latestList.status);
            if (unsureNow) {
              props.onToast(unsureNow);
              return;
            }
            if (!confirmMove(error.message)) return;
            /* 后台这次列的是现在的全部（话里列的就是它们）：整份换掉上一次确认的（两家审查第 16 轮 Codex 第 2 条：原来两次合在一起交，
               第一次确认的那行早没了、同一票又被加回原来那辆车，旧确认照样算数）。老后台不带：留着（老后台本来就不认） */
            if (deliveringNow.length > 0) {
              confirmedMoves.clear();
              confirmPairs(deliveringNow);
            }
            moveFromDelivering = true;
            continue;
          }
          // 被「原单上已经开过派送单」挡下：那句话不走 2.2 秒的提示，下面 finally 里看那几张还勾没勾着
          if (blockedIds.length > 0 && error instanceof Error) blockedFail.now = { message: error.message, ids: blockedIds };
          throw error;
        }
      }
      if (!result) return;
      created = true;
      const deliveryNo = appendTarget || result.deliveryNo || "WD";
      // 只有真的挪了 / 跳过了才提，别每次都拖着「改派 0 票，跳过 0 票」
      const extras = [
        (result.moved ?? 0) > 0 ? `改派 ${result.moved} 票` : "",
        (result.skipped?.length ?? 0) > 0 ? `跳过 ${result.skipped.length} 票（已在这张单里）` : "",
      ].filter(Boolean);
      props.onToast((appendTarget
        ? `已追加 ${result.count} 票到 ${deliveryNo}`
        : `${deliveryNo} 已创建（${result.count}票运单）`) +
        (extras.length > 0 ? `；${extras.join("，")}` : "") +
        // 扣货名单的提示（没名单 / 名单太旧 / 配置有问题）：放出去了也要说一声（2026-11-19 Codex 审查第 7 条）
        (result.holdNotice ? `。⚠️ ${result.holdNotice}` : ""));
      resetCreateDraft();
      setAppendTarget("");
      showView("tasks");
      await props.onReloadOrders();
    } catch (error) {
      if (!blockedFail.now) props.onToast(error instanceof Error ? error.message : "创建失败");
      reloadAfter = true;
    } finally {
      // 没建成：屏上换成影子（请求在路上那会儿列表变了的都核过了），换之前再拿最新画出来的那份列表核一遍 —— 回话正好落在「画了、effect 还没跑」
      // 的空档里、接着又重拉了列表（在拉时那一轮只记看到的），那份列表看到的不能丢（Codex 审查第 7 轮第 9 条）；建成了草稿已经清掉
      const after = !created && shadowRef.current ? pasteListChanged(shadowRef.current, listNowRef.current.list, listNowRef.current.status, false) : null;
      if (after) setPaste(after);
      /* 被挡下的那几张还勾着：那句话留在建单按钮下面（员工都去掉了才收）；等回话这会儿那几张已经被核掉、不勾了：留着对不上，照旧弹提示。
         员工这会儿不在建单那块（切去看派送任务了、尾端派送不在屏上或者关掉了）也照旧弹提示（两家审查第 15 轮 Codex 第 3 条）：
         留在按钮下面他看不到；追加的再点回「创建 WD」草稿一清，那句话跟着没了，员工不知道为什么没加上 */
      const fail = blockedFail.now;
      if (fail) {
        const kept = after ?? pasteRef.current;
        if (onCreateNow() && fail.ids.some((id) => kept.selected.has(id))) setBlockedNote(fail);
        else props.onToast(fail.message);
      }
      shadowRef.current = null;
      submitListRef.current = null;
      dispatchPending.current = false;
      setDispatching(false);
      setBusy(false);
      /* 没建成：核完再重拉可派送运单（2026-12-30 第二批 Codex 审查第 3 轮）—— 被粘贴勾上的那张变了（不是整票、拆出了货、改了号、卸了重装被删掉），
         后台回 409 / 404 都一样，拉回来那个 effect 会核一遍、撤掉不对的、写明请重新确认 */
      if (reloadAfter) void props.onLoadShipments();
    }
  };

  const startAppend = (deliveryNo: string) => {
    // 建单请求在路上：不换车次、不清草稿（Codex 第 5 轮第 7 条：原来会把这次勾的全清掉，请求回来照样建）
    if (dispatchPending.current) {
      props.onToast("正在建派送单，等这一趟回来再追加");
      return;
    }
    resetCreateDraft();
    setAppendTarget(deliveryNo);
    showView("create");
    requestAnimationFrame(() => workspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  /** 「看凭证」（2026-12-24 起一票能有好几张签收图）：先要这一票的图编号，再一张张取、能左右翻。
      2026-09-01 竞态全扫：快速点两票「看凭证」，先点那票的图后到会盖掉后点那票的 ——
      领号验号，只让最后一次点击的凭证落地；报错也只认最后一次。 */
  const signImageGate = useRef(createRequestGate()).current;
  const openSignImage = async (order: LastmileOrderItem, startIndex = 0, keep: Record<string, string> = {}) => {
    const ticket = signImageGate.begin();
    const label = shownNo(order);
    let refs: string[] = [];
    try {
      const listResponse = await fetch(`${apiBaseUrl()}/admin/lastmile/sign-photos?id=${encodeURIComponent(order.id)}`, {
        headers: authHeaders(),
      });
      const list = await parseApiResponse<{ refs?: string[] }>(listResponse);
      if (!signImageGate.isCurrent(ticket)) return; // 用户已点了别票，旧图不许盖新图
      refs = list.refs ?? [];
      if (refs.length === 0) {
        setViewer(null);
        props.onToast(`运单 ${label} 没有签收凭证`);
        return;
      }
      // keep：作废后重开时已经取到的那几张（编号没变的）留着，不重下（dsh 审查第 1 轮）
      const kept = Object.fromEntries(Object.entries(keep).filter(([r, v]) => refs.includes(r) && !v.startsWith("error:")));
      setViewer({ order, refs, index: Math.min(Math.max(0, startIndex), refs.length - 1), srcs: kept });
      keep = kept;
    } catch (error) {
      if (!signImageGate.isCurrent(ticket)) return; // 旧请求的报错也不弹
      props.onToast(error instanceof Error ? error.message : `运单 ${label} 签收凭证加载失败`);
      return;
    }
    // 一张张取（最多 5 张），取到一张显示一张；某一张取不到就在那一张上写明，别的照常
    for (const ref of refs) {
      if (!signImageGate.isCurrent(ticket)) return;
      if (keep[ref]) continue;
      const src = await loadViewerPhoto(order.id, ref);
      if (!signImageGate.isCurrent(ticket)) return;
      setViewer((cur) => (cur && cur.order.id === order.id ? { ...cur, srcs: { ...cur.srcs, [ref]: src } } : cur));
    }
  };
  /** 取一张凭证：取到给 data: 地址，取不到给 "error:原因"（弹窗那一张上写出来） */
  const loadViewerPhoto = async (lastmileId: string, ref: string): Promise<string> => {
    try {
      const response = await fetch(
        `${apiBaseUrl()}/admin/lastmile/sign-photo?id=${encodeURIComponent(lastmileId)}&ref=${encodeURIComponent(ref)}`,
        { headers: authHeaders() },
      );
      const photo = await parseApiResponse<{ mime: string; base64: string }>(response);
      return `data:${photo.mime};base64,${photo.base64}`;
    } catch (error) {
      return `error:${error instanceof Error ? error.message : "这张签收图没加载出来"}`;
    }
  };
  const closeViewer = () => {
    signImageGate.begin(); // 还在取的图不再落地
    setViewer(null);
  };
  const viewerCount = viewer?.refs.length ?? 0;
  useEffect(() => {
    if (!viewerCount) return;
    const onKey = (e: KeyboardEvent) => {
      // 输入框里打字、输入法正在选字、别处已经处理过的按键都不管（dsh 审查第 1 轮）
      if (e.defaultPrevented || e.isComposing || isTypingTarget(e.target)) return;
      if (e.key === "Escape") { signImageGate.begin(); setViewer(null); }
      // 只有一张时左右键不拦（翻不了页，底下的页面照常能滚）
      else if (e.key === "ArrowLeft" && viewerCount > 1) { e.preventDefault(); setViewer((v) => (v && v.refs.length > 1 ? { ...v, index: (v.index - 1 + v.refs.length) % v.refs.length } : v)); }
      else if (e.key === "ArrowRight" && viewerCount > 1) { e.preventDefault(); setViewer((v) => (v && v.refs.length > 1 ? { ...v, index: (v.index + 1) % v.refs.length } : v)); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewerCount, signImageGate]);

  /** 作废一张签收图（2026-12-24）：只有管理端看得到这个按钮（后端也只认管理员）；不真删，记下谁、什么时候；至少留一张 */
  const voidSignPhoto = async () => {
    if (!viewer || busy) return;
    const { order, refs, index } = viewer;
    const ref = refs[index];
    const label = shownNo(order);
    const shown = viewer.srcs[ref];
    if (!shown || shown.startsWith("error:")) {
      props.onToast("这张还没显示出来，看清楚了再作废");
      return;
    }
    if (refs.length <= 1) {
      props.onToast("只剩这一张签收图，不能作废。要换的话先点「补传签收图」传对的，再来作废这张");
      return;
    }
    if (!confirm(
      `确定作废运单 ${label} 的第 ${index + 1} 张签收图吗？\n\n` +
      "作废以后客户、员工都看不到这张了，系统会记下是谁、什么时候作废的。",
    )) return;
    setBusy(true);
    let voided = false;
    try {
      await postLastmileJson("/admin/lastmile/sign-photos/void", { id: order.id, ref });
      voided = true;
    } catch (error) {
      props.onToast(error instanceof Error ? error.message : "作废失败，请重试");
    } finally {
      setBusy(false);
    }
    if (!voided) return;
    // 作废已经成了，下面是刷新：刷新出错不能再报成「作废失败」
    props.onToast(`已作废运单 ${label} 的第 ${index + 1} 张签收图`);
    const open = viewerRef.current;
    if (open && open.order.id === order.id) {
      // 弹窗还开着这一票：先把这一张拿掉（刷新没成也不会还显示作废的那张），再按新编号重开，已经取到的图留着不重下
      const left = open.refs.filter((r) => r !== ref);
      const keep = Object.fromEntries(Object.entries(open.srcs).filter(([r]) => r !== ref));
      // 按「现在正在看的那一张」重开：等作废那一会儿管理员可能用键盘翻到了别的张；前面的拿掉以后位置会往前挪，
      // 所以按编号找它的新位置，找不到（看的就是作废的那张）再按位置收拢（dsh 审查第 2、3 轮）
      const viewing = open.refs[open.index];
      const stillThere = left.indexOf(viewing);
      const nextIndex = stillThere >= 0 ? stillThere : Math.max(0, Math.min(open.index, left.length - 1));
      setViewer(left.length === 0 ? null : { ...open, refs: left, index: nextIndex });
      void openSignImage(order, nextIndex, keep);
    }
    // 弹窗已经关了、或者换去看别的票了：不把它拉回来（dsh 审查第 1 轮）
    await props.onReloadOrders();
  };

  /** 尾端派送这几个写接口（签收、补传、作废）：POST 一段 JSON，后端报错原样抛出来（中文提示） */
  const postLastmileJson = async (path: string, body: Record<string, unknown>): Promise<unknown> => {
    const response = await fetch(`${apiBaseUrl()}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify(body),
    });
    return parseApiResponse(response);
  };

  /** 点「上传签收」/「补传签收图」：记下是哪一票、这次最多能选几张，再弹出选照片 */
  const startSignPick = (order: LastmileOrderItem, mode: "sign" | "add") => {
    setSignTargetId(order.id);
    setSignMode(mode);
    setSignRoom(signRoomOf(order, mode));
    setSignHave(signPhotoCountOf(order));
    signFileRef.current?.click();
  };

  /**
   * 签收 / 补传签收图（2026-12-24 起一次能选好几张，每票最多 MAX_SIGN_PHOTOS 张）。
   * 先压小（跟别处上传照片一样，字照样看得清），再一张张传：签收那次第一张走原来的签收接口（选图 = 签收，跟原来一样），
   * 其余的和补传的走补传接口。选多了不偷偷丢掉多出来的，整批不传、说清楚还能传几张。
   */
  const handleSignFiles = async (files: File[]) => {
    if (!signTargetId) return;
    const targetId = signTargetId;
    const mode = signMode;
    const room = signRoom;
    const have = signHave;
    // 只清自己这一票：传完回来时员工可能已经点了别的票（dsh 第 3、4 轮）
    const clearTarget = () => setSignTargetId((cur) => (cur === targetId ? "" : cur));
    const unreadable = () => {
      props.onToast("照片读不出来（可能是空文件，或照片还没下载到手机上），请重新拍一张或换一张");
    };
    if (files.length === 0) { clearTarget(); return; }
    if (files.length > room) {
      props.onToast(mode === "add"
        ? room === 0
          ? `这票已经有 ${MAX_SIGN_PHOTOS} 张签收图了，不能再补传`
          : `这票还能补传 ${room} 张，这次选了 ${files.length} 张，请少选几张再传`
        : have > 0
          ? `这票撤销签收前的 ${have} 张签收图都还在，这次最多选 ${room} 张（第一张会换掉原来的第一张），这次选了 ${files.length} 张，请少选几张再传`
          : `每票最多 ${MAX_SIGN_PHOTOS} 张签收图，这次选了 ${files.length} 张，请少选几张再传`);
      clearTarget();
      return;
    }
    if (files.some((file) => file.size === 0)) { unreadable(); clearTarget(); return; }
    /* 从开始读图就算「处理中」，上传签收 / 撤销签收按钮跟着锁住（dsh 第 5 轮）：原来要等读完图才锁，
       读图那一会儿还能再点一次（同一票或别的票），两次互相清掉签收目标、第二次选的照片悄悄丢掉，或旧图后到盖掉新图 */
    setBusy(true);
    try {
      const images: string[] = [];
      for (const file of files) {
        let base64 = "";
        try {
          base64 = (await compressImageForUpload(file)).base64;
        } catch {
          base64 = "";
        }
        if (!base64) { unreadable(); return; }
        images.push(base64);
      }
      let done = 0;
      let same = 0; // 跟已经有的一模一样、后端没多存的（选重了、上次其实传上了）
      try {
        if (mode === "sign") {
          await postLastmileJson("/admin/lastmile/status", { id: targetId, status: "SIGNED", signImageBase64: images[0] });
          done = 1;
        }
        for (const imageBase64 of images.slice(done)) {
          const r = await postLastmileJson("/admin/lastmile/sign-photos", { id: targetId, imageBase64 }) as { duplicate?: boolean } | null;
          if (r?.duplicate) same += 1;
          done += 1;
        }
        const saved = images.length - same;
        const sameNote = same > 0 ? `（有 ${same} 张跟已经传的一模一样，没重复存）` : "";
        props.onToast(mode === "sign"
          ? (images.length > 1 ? `该票运单已签收，传了 ${saved} 张签收图${sameNote}` : "该票运单已签收")
          : saved > 0 ? `补传了 ${saved} 张签收图${sameNote}` : `这几张跟已经传的一模一样，没重复存`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "请重试";
        props.onToast(done === 0
          ? `${mode === "sign" ? "签收" : "补传"}失败：${reason}`
          : `${mode === "sign" ? "已签收，" : ""}传好了 ${done - same} 张${same > 0 ? `（另有 ${same} 张跟已经传的一模一样，没重复存）` : ""}，第 ${done + 1} 张没传上：${reason}`);
      }
      await props.onReloadOrders();
    } finally {
      setBusy(false);
      clearTarget();
    }
  };

  /** 撤销误签收（2026-09-11）：点错签收之后唯一正经的出路，只有管理端看得到这个按钮 */
  const unsignOrder = async (order: LastmileOrderItem) => {
    if (!confirm(
      `确定撤销 ${order.deliveryNo} 里 ${shownNo(order)} 的签收吗？\n` +
      "这票货会回到「派送中」，客户轨迹里会记一条「撤销误签收」。签收图都保留，重新签收时第一张会换成新拍的。",
    )) return;
    setBusy(true);
    try {
      const response = await fetch(`${apiBaseUrl()}/admin/lastmile/unsign`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ id: order.id }),
      });
      const result = await parseApiResponse<{ message?: string }>(response);
      props.onToast(result.message || "已撤销签收");
      await props.onReloadOrders();
    } catch (error) {
      props.onToast(error instanceof Error ? error.message : "撤销签收失败，请重试");
    } finally {
      setBusy(false);
    }
  };

  const deleteOrder = async (order: LastmileOrderItem) => {
    if (busy) return; // 签收图还在传 / 在作废：别把这一行删在半路上（Codex 审查第 1 轮）
    if (!confirm(`确定从 ${order.deliveryNo} 删除运单 ${shownNo(order)}？`)) return;
    try {
      const response = await fetch(`${apiBaseUrl()}/admin/lastmile/orders?id=${encodeURIComponent(order.id)}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      const result = await parseApiResponse<{ message?: string }>(response);
      props.onToast(result.message || "已从该 WD 删除这票运单");
      await props.onReloadOrders();
    } catch (error) {
      props.onToast(error instanceof Error ? error.message : "删除失败，请重试");
    }
  };

  const exportCustomer = async (deliveryNo: string, clientId: string) => {
    if (!clientId || clientId === "未标记客户") {
      props.onToast("这组运单没有可导出的客户");
      return;
    }
    const key = `${deliveryNo}:${clientId}`;
    setExportingKey(key);
    try {
      await downloadLastmileCustomerWorkbook(deliveryNo, clientId);
      props.onToast(`已导出 ${deliveryNo} · ${clientId} 客户派送签收单`);
    } catch (error) {
      props.onToast(error instanceof Error ? error.message : "客户派送单导出失败");
    } finally {
      setExportingKey("");
    }
  };

  if (props.visible === false) return null;

  return (
    <section
      ref={workspaceRef}
      id={props.id ?? "lastmile-dispatch-workspace"}
      className={`lastmile-workspace lastmile-workspace--${props.surface ?? "page"}`}
    >
      {props.showHeading !== false && (
        <header className="lastmile-page-heading">
          <div>
            <span className="lastmile-eyebrow">尾端运营</span>
            <h2>尾端派送</h2>
            <p>一张 WD 代表一辆车的一趟派送，可包含多个客户和多个收货地址。</p>
          </div>
          <button
            type="button"
            className="lastmile-button lastmile-button--secondary"
            style={{ background: "var(--white)" }}
            onClick={() => void Promise.all([props.onReloadOrders(), props.onLoadShipments()])}
          >
            刷新数据
          </button>
        </header>
      )}

      {/* 财务系统2 扣货名单（2026-11-19 第 9 期）：出车前查名单；被拦的在这里「重新核对」。开关关着时不显示 */}
      <Finance2HoldPanel />

      <div className="lastmile-summary" aria-label="派送任务统计">
        <div><strong>{summary.totalWd}</strong><span>WD 总数</span></div>
        <div><strong>{summary.activeWd}</strong><span>派送中</span></div>
        <div><strong>{summary.doneWd}</strong><span>已完成</span></div>
        <div><strong>{summary.pendingShipments}</strong><span>待签收运单</span></div>
      </div>

      <nav className="lastmile-tabs" aria-label="尾端派送功能">
        <button
          type="button"
          className={activeView === "tasks" ? "is-active" : ""}
          style={{ background: "var(--white)" }}
          onClick={() => showView("tasks")}
        >
          派送任务 <span>{allGroups.length}</span>
        </button>
        <button
          type="button"
          className={activeView === "create" ? "is-active" : ""}
          style={{ background: "var(--white)" }}
          onClick={() => {
            // 建单请求在路上：只切过去看，不清草稿、不改追加的车次（Codex 第 5 轮第 7 条）
            if (!dispatchPending.current) {
              if (appendTarget) resetCreateDraft();
              setAppendTarget("");
            }
            showView("create");
          }}
        >
          创建 WD {selected.size > 0 && <span>{selected.size}</span>}
        </button>
      </nav>

      {activeView === "create" ? (
        <div className="lastmile-create-panel">
          <div className="lastmile-panel-heading">
            <div>
              <span className="lastmile-step-index">1</span>
              <div>
                <h3>{appendTarget ? `追加到 ${appendTarget}` : "选择本趟要送的运单"}</h3>
                <p>{appendTarget ? "只影响这张 WD，司机和车辆信息自动沿用原派送单。" : "可按运单、唛头、品名或收货地址搜索，也可批量粘贴运单号。"}</p>
              </div>
            </div>
            {appendTarget && (
              <button
                type="button"
                className="lastmile-button lastmile-button--secondary"
                style={{ background: "var(--white)" }}
                disabled={busy /* 建单请求在路上：不清草稿（Codex 第 5 轮第 7 条） */}
                onClick={() => { if (dispatchPending.current) return; resetCreateDraft(); setAppendTarget(""); showView("tasks"); }}
              >
                取消追加
              </button>
            )}
          </div>

          <div className="lastmile-create-grid">
            <div className="lastmile-shipment-picker">
              <label className="lastmile-field lastmile-field--wide">
                <span>批量粘贴运单号</span>
                <div className="lastmile-inline-field">
                  <textarea
                    rows={2}
                    value={batchInput}
                    disabled={busy /* 建单请求在路上：锁住这次草稿（Codex 第 4 轮第 6 条） */}
                    onChange={(event) => { const value = event.target.value; setBatchInput(value); setPaste((s) => pasteEdited(s, value)); /* 字改了：上一轮的几句话作废；在等列表拉完的照样等、等最新的字（框清空了就不等）；离开输入框或点「匹配并勾选」再比 */ }}
                    onFocus={() => { batchFocused.current = true; }}
                    onBlur={() => { batchFocused.current = false; confirmBatchInput("blur"); /* 离开输入框也比（字没改就不比），员工自己取消勾的不勾回来；要重新全勾点「匹配并勾选」 */ }}
                    placeholder="用逗号、空格或换行分隔"
                    style={inputStyle}
                  />
                  <button type="button" className="lastmile-button lastmile-button--secondary" style={{ background: "var(--white)" }} disabled={busy} onClick={() => confirmBatchInput("click")}>
                    匹配并勾选
                  </button>
                </div>
              </label>
              {notes.pending && (
                <SearchingState variant="inline" description="可派送运单还在加载，加载完自动匹配并勾选" className="lastmile-batch-searching" />
              )}
              {notes.noList && (
                <div className="lastmile-alert lastmile-alert--error"><strong>可派送运单没加载出来，加载好了会自动再匹配。</strong>{reloadShipmentsButton("重新加载可派送运单")}</div>
              )}
              {notes.revoked.length > 0 && (
                <div className="lastmile-alert lastmile-alert--note" role="status">
                  <strong>刚才粘贴自动勾上的这几票后来变了（不再是整票、拆出了货、改了号或者换了一张），已经取消勾选，请看下面重新确认：</strong>
                  <span>{notes.revoked.join("、")}</span>
                </div>
              )}
              {notes.changed.length > 0 && (
                <div className="lastmile-alert lastmile-alert--note" role="status">
                  {/* 撤掉时那张还勾着（员工单独写过它的号、或者是员工自己勾的），没写「已经取消勾选」；框里又写到这个号，也没自动勾别的单 ——
                      不说一句员工就不知道这个号落下了（Codex 第 5 轮第 3 条） */}
                  <strong>这几个号原来对上的那张后来变了（改了号、换了一张或者不再是整票），没有自动勾，请在下面列表里确认：</strong>
                  <span>{notes.changed.join("、")}</span>
                </div>
              )}
              {notes.skipped.length > 0 && (
                <div className="lastmile-alert lastmile-alert--note" role="status">
                  <strong>这几个号你刚才自己取消过勾选，没有再自动勾上（要勾就点「匹配并勾选」，或在下面列表里勾）：</strong>
                  <span>{notes.skipped.join("、")}</span>
                </div>
              )}
              {notes.ambiguous.length > 0 && (
                <div className="lastmile-alert lastmile-alert--note" role="status">
                  {/* 不说「没有自动勾选」：先拉到半截时按空格拆开勾上过的，列表认得整段以后已经撤掉了（见上一句）（两家审查第 3 轮） */}
                  <strong>这几段带空格，说不清是一个号还是几个号，没按它们勾，请用逗号或换行分开再匹配，或在下面列表里自己勾：</strong>
                  <span>{notes.ambiguous.join("、")}</span>
                </div>
              )}
              {notes.held.length > 0 && (
                <div className="lastmile-alert lastmile-alert--note" role="status">
                  {/* 手上这份不全：带空格的段按空格拆开的一截都先不勾 —— 整段可能是一个号、只是没拉到（2026-12-30 第二批 Codex 第 4 轮第 5 条）；
                      逗号、换行隔开的照常勾。不混进「没能确认」：那几截可能就在下面列表上 */}
                  <strong>这几段带空格，可派送运单这次可能不全或不是最新的，说不清是一个号还是几个号，先没按它们勾（拉全了会自动再核；也可以用逗号或换行分开再匹配，或在下面列表里自己勾）：</strong>
                  <span>{notes.held.join("、")}</span>
                  {reloadShipmentsButton("重新加载可派送运单")}
                </div>
              )}
              {notes.split.length > 0 && (
                <div className="lastmile-alert lastmile-alert--note" role="status">
                  <strong>{notes.split.length} 个原单号分成了几张子单，没有自动勾选，请在下面列表里勾要派的那几张：</strong>
                  {notes.split.map((entry) => (
                    <span key={entry.no}>{entry.no}：可派送的有 {entry.children.join("、")}</span>
                  ))}
                </div>
              )}
              {notes.hidden.length > 0 && (
                <div className="lastmile-alert lastmile-alert--note" role="status">
                  {/* 拉全了的列表里没有、却还勾着（员工自己勾的，后来被派走、卸柜或改了状态）：写清是哪几张，免得底下「已选」比列表上勾着的多（Codex 第 4 轮第 2 条） */}
                  <strong>这几张勾着，但已经不在可派送运单里了（可能刚派走、卸柜或改了状态），建单会失败：</strong>
                  <span>{notes.hidden.map((h) => h.label).join("、")}</span>
                  <button type="button" className="lastmile-button lastmile-button--secondary" style={{ background: "var(--white)", marginLeft: 8 }} disabled={busy}
                    onClick={() => { const ids = notes.hidden.map((h) => h.id); setPaste((s) => pasteDropMany(s, ids, props.lmShipments)); }}>
                    取消这几张
                  </button>
                </div>
              )}
              {notes.missing.length > 0 && (
                <div className="lastmile-alert lastmile-alert--error">
                  <strong>{notes.missing.length} 个运单号{notes.unsure ? "没能确认" : "没找到"}，未加入：</strong>
                  <span>{notes.missing.join("、")}</span>
                  {notes.unsure === "cut" ? <span>可派送运单这次可能不全或不是最新的（原因写在列表下面），这几个号不一定不能派送；拉回来以后会自动再核。{notes.held.length > 0 ? null : reloadShipmentsButton("重新加载可派送运单") /* 上面「带空格先没勾」那句已经带了一个（两家第 5 轮） */}</span> : null}
                  {/* 「重新加载」就在这里（2026-12-25 dsh 审查第 1 轮）：原来叫人点右上角「刷新数据」，管理员端没有那个标题栏；拉回来以后上面会自动再核这几个号 */}
                  {notes.unsure === "stale" ? <span>可派送运单刚才没刷新成功，可能不是最新的，这几个号不一定不能派送；拉回来以后会自动再核。{notes.held.length > 0 ? null : reloadShipmentsButton("重新加载可派送运单")}</span> : null}
                </div>
              )}

              <label className="lastmile-field">
                <span>搜索可派送运单</span>
                <input
                  value={shipmentSearch}
                  onChange={(event) => setShipmentSearch(event.target.value)}
                  onFocus={() => { if (!props.shipmentsLoading) void props.onLoadShipments(); /* 已经在拉就不再多发一趟（几趟叠在一起说法会乱，dsh 第 4 轮建议） */ }}
                  placeholder="运单号 / 唛头 / 品名 / 地址"
                  style={inputStyle}
                />
              </label>

              {customerIds.length > 0 && (
                <div className="lastmile-quick-clients" aria-label="按唛头快速选择">
                  {customerIds.map((clientId) => (
                    <button
                      type="button"
                      key={clientId}
                      style={{ background: "var(--white)" }}
                      className={shipmentSearch === clientId ? "is-active" : ""}
                      disabled={busy}
                      onClick={() => {
                        setShipmentSearch(clientId);
                        const clientShipmentIds = props.lmShipments
                          .filter((shipment) => shipment.clientId === clientId)
                          .map((shipment) => shipment.id);
                        // 员工按唛头全选：算点名要的，不再自动核 / 撤，也不再算取消过、撤掉过的（dsh 第 2、3 轮）
                        setPaste((s) => pasteSelectMany(s, clientShipmentIds, props.lmShipments));
                      }}
                    >
                      {clientId}
                    </button>
                  ))}
                </div>
              )}

              <div className="lastmile-picker-list">
                {/* 还在拉（刚进来 / 点搜索框重拉）、这会儿又一张都对不上：查询中，不说「没有匹配」—— 拉完多半就有了（2026-12-25） */}
                {props.shipmentsLoading && filteredShipments.length === 0 ? (
                  <SearchingState variant="inline" center title={props.lmShipments.length === 0 ? "正在加载可派送运单" : "查询中"} className="lastmile-picker-state" />
                ) : props.shipmentsError && props.lmShipments.length === 0 ? (
                  <div className="lastmile-picker-state lastmile-picker-state--error">{props.shipmentsError}{batchShowsReload ? null : reloadShipmentsButton("重新加载")}</div>
                ) : filteredShipments.length === 0 ? (
                  // 手上这份不全：只能说「手上这份里没有」，不能说没有（原因写在列表下面）
                  <div className="lastmile-picker-state">{shipmentsIncomplete === "cut" ? <>已拿到的可派送运单里没有匹配的；这份可能不全或不是最新的（原因见下面），不一定是没有。{batchShowsReload ? null : reloadShipmentsButton("重新加载")}</> : shipmentsIncomplete === "stale" ? <>已拿到的可派送运单里没有匹配的；这份刚才没刷新成功，可能不是最新的，不一定是没有。{batchShowsReload ? null : reloadShipmentsButton("重新加载")}</> : "没有匹配的可派送运单"}</div>
                ) : filteredShipments.map((shipment) => (
                  <label key={shipment.id} className={`lastmile-shipment-option ${selected.has(shipment.id) ? "is-selected" : ""}`}>
                    <input
                      type="checkbox"
                      checked={selected.has(shipment.id)}
                      disabled={busy}
                      onChange={() => {
                        /* 员工自己取消勾的：那张单上粘贴绑过的号都记成取消过，自动重比不勾回（换一张同号的也不勾，Codex 第 3 轮）；
                           自己勾上的：算点名要的，不再自动核 / 撤（2026-12-30 第二批，Codex 审查第 1～3 轮） */
                        setPaste((s) => pasteToggle(s, shipment.id, props.lmShipments));
                      }}
                    />
                    <span className="lastmile-option-main">
                      {/* 给人看的号：没分柜的子单写原单号（2026-12-30 第二批）；勾选照旧认 id */}
                      <strong>{shownNo(shipment)}</strong>
                      {/* 多产品的品名拼起来可能很长，被省略号截掉时鼠标停上去能看全（2026-09-10） */}
                      <span title={`${shipment.clientId || "未标记客户"} · ${shipment.itemName || "未填品名"}`}>{shipment.clientId || "未标记客户"} · {shipment.itemName || "未填品名"}</span>
                      {otherDeliveries(shipment.id).length > 0 && <small>在 {otherDeliveries(shipment.id).join("、")} 派送中</small>}
                      {shipment.receiverAddress && <small>{shipment.receiverAddress}</small>}
                    </span>
                    <b>{shipment.packageCount}件</b>
                  </label>
                ))}
              </div>
              {/* 列表有东西、同时又有话要说（目前只有「超过上限没拿全」，2026-12-01 全系统审查 F2）：列表照样能选，话写在列表下面 —— 别静默截断（CLAUDE.md 第 21 条） */}
              {props.shipmentsError && props.lmShipments.length > 0 ? (
                <div className="lastmile-picker-state lastmile-picker-state--error">{props.shipmentsError}</div>
              ) : null}
              {/* 悄悄重拉没成功、手上可能是旧的、又搜得到（dsh 第 3 轮）：原来只在搜不到时说，搜得到时屏上看着完全正常，照着勾可能漏勾 */}
              {!props.shipmentsError && props.shipmentsStale && props.lmShipments.length > 0 && filteredShipments.length > 0 ? (
                // 紧凑的提示条、跟重拉按钮放一起（dsh 第 4 轮建议：原来用空列表那种上下 30px 的灰字，像空白占位，按钮又另起一行）
                <div className="lastmile-picker-stale" role="status">这份刚才没刷新成功，可能不是最新的。{batchShowsReload ? null : reloadShipmentsButton("重新加载可派送运单")}</div>
              ) : null}
              {/* 列表有东西、又报了错或可能是旧的：底下也给个重拉（dsh 第 2、3 轮：管理员端没有别的地方能重拉）。
                  搜不到时上面那句、粘贴那块已经带着一个了，不重复出；重拉期间灰着写「加载中…」（报错先不清，见拉取函数） */}
              {props.shipmentsError && props.lmShipments.length > 0 && filteredShipments.length > 0 && !batchShowsReload ? reloadShipmentsButton("重新加载可派送运单") : null}
              <div className="lastmile-picker-footer">
                {/* 一张都还没拉到：不写「0 / 0 票」（上面正写着正在加载，2026-12-25） */}
                <span>{props.shipmentsLoading && props.lmShipments.length === 0 ? "当前列出 — 票" : `当前列出 ${filteredShipments.length} / ${props.lmShipments.length} 票`}</span>
                <button type="button" style={{ background: "transparent" }} onClick={() => {
                  /* 等着拉完自动匹配的也取消：不然拉完又把刚清掉的勾回来（dsh 第 1 轮）；粘贴的来历、取消过的一起忘掉；
                     框里的字记成「已经比过」，点一下框再离开不会又全勾回来（Codex / dsh 2026-12-30 第 2 轮） */
                  setPaste(pasteClear(batchInput));
                }} disabled={busy || (selected.size === 0 && !notes.pending && !notes.noList && notes.missing.length === 0 && notes.held.length === 0 && notes.split.length === 0 && notes.ambiguous.length === 0 && notes.revoked.length === 0 && notes.changed.length === 0 && notes.skipped.length === 0) /* 一票没勾、只有几句提示时也能点，用来收掉（Codex 第 2、3 轮）；请求在路上灰着 */}>清空已选</button>
              </div>
            </div>

            <aside className="lastmile-trip-form">
              <div className="lastmile-panel-heading lastmile-panel-heading--compact">
                <span className="lastmile-step-index">2</span>
                <div>
                  <h3>{appendTarget ? "确认追加" : "填写车辆信息"}</h3>
                  <p>{appendTarget ? "选好运单后直接追加，不重新填司机资料。" : "以下资料均可后补，但填写后客户可在派送轨迹中看到司机联系信息。"}</p>
                </div>
              </div>
              {!appendTarget && (
                <div className="lastmile-form-grid">
                  <label className="lastmile-field"><span>司机姓名 <em>选填</em></span><input value={driverName} disabled={busy} onChange={(event) => setDriverName(event.target.value)} placeholder="例如：张三" style={inputStyle} /></label>
                  <label className="lastmile-field"><span>车牌号 <em>选填</em></span><input value={licensePlate} disabled={busy} onChange={(event) => setLicensePlate(event.target.value)} placeholder="例如：กท-1234" style={inputStyle} /></label>
                  <label className="lastmile-field"><span>联系电话 <em>选填</em></span><input value={phoneNumber} disabled={busy} onChange={(event) => setPhoneNumber(event.target.value)} placeholder="司机电话" style={inputStyle} /></label>
                  <label className="lastmile-field"><span>派送日期 <em>选填</em></span><input type="date" value={deliveryDate} disabled={busy} onChange={(event) => setDeliveryDate(event.target.value)} style={inputStyle} /></label>
                </div>
              )}
              <div className="lastmile-create-summary">
                <span>{appendTarget ? "将追加" : "本趟已选"}</span>
                <strong>{selected.size}</strong>
                <b>票运单</b>
              </div>
              <button
                type="button"
                className="lastmile-button lastmile-button--primary lastmile-submit"
                style={{ background: "var(--ink)" }}
                disabled={busy || selected.size === 0 || notes.pending || notes.held.length > 0 /* 粘的号还在等匹配、带空格那几段还在等列表拉全，建了会落下（Codex 审查第 1、6 轮） */}
                onClick={() => void submitDispatch()}
              >
                {busy ? "处理中…" : appendTarget ? `追加到 ${appendTarget}` : "创建 WD 派送任务"}
              </button>
              {blockedNote && (
                /* 被「原单上已经开过派送单」挡下的那句话（2026-12-31 老板「改」）：不自己收，员工把那几张都去掉、点「知道了」、再点建、建成了或清了草稿才收 */
                <div className="lastmile-alert lastmile-alert--error" role="alert" style={{ margin: "10px 0 0" }}>
                  <span>{blockedNote.message}</span>
                  <button type="button" className="lastmile-button lastmile-button--secondary" style={{ background: "var(--white)", justifySelf: "start" }}
                    onClick={() => setBlockedNote(null)}>
                    知道了
                  </button>
                </div>
              )}
              <p className="lastmile-submit-note">提交后这些运单会立即进入「派送中」，且写入客户物流轨迹。</p>
            </aside>
          </div>
        </div>
      ) : (
        <div className="lastmile-task-panel">
          <div className="lastmile-task-toolbar">
            <label className="lastmile-search-field">
              <span className="lastmile-search-icon" aria-hidden="true">⌕</span>
              <input
                value={orderSearch}
                onChange={(event) => setOrderSearch(event.target.value)}
                placeholder="搜索 WD / 运单 / 客户 / 地址 / 司机…"
                style={inputStyle}
              />
            </label>
            <div className="lastmile-filter-buttons" aria-label="派送状态筛选">
              {([
                ["all", "全部"],
                ["active", "派送中"],
                ["done", "已完成"],
              ] as const).map(([value, label]) => (
                <button
                  type="button"
                  key={value}
                  className={statusFilter === value ? "is-active" : ""}
                  style={{ background: "var(--white)" }}
                  onClick={() => setStatusFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="lastmile-button lastmile-button--secondary"
              style={{ background: "var(--white)" }}
              disabled={props.ordersLoading}
              onClick={() => void props.onReloadOrders()}
            >
              {props.ordersLoading ? "加载中…" : "刷新"}
            </button>
          </div>

          {props.ordersError && (
            <div className="lastmile-load-state lastmile-load-state--error">
              <div><strong>派送单加载失败</strong><span>{props.ordersError}</span></div>
              <button type="button" className="lastmile-button lastmile-button--secondary" style={{ background: "var(--white)" }} onClick={() => void props.onReloadOrders()}>重新加载</button>
            </div>
          )}

          {props.ordersError && allGroups.length === 0 ? null : props.ordersLoading && props.lmOrderList.length === 0 ? (
            <SearchingState variant="inline" title="正在加载派送任务" className="lastmile-load-state" />
          ) : allGroups.length === 0 ? (
            <div className="lastmile-empty-state">
              <strong>还没有 WD 派送任务</strong>
              <span>先选择已进入泰国尾端阶段的运单，再创建第一张 WD。</span>
              <button type="button" className="lastmile-button lastmile-button--primary" style={{ background: "var(--ink)" }} onClick={() => showView("create")}>创建 WD</button>
            </div>
          ) : filteredGroups.length === 0 && props.ordersLoading ? (
            // 正在刷新（点了「刷新」/ 刚切进来）、手上那份又搜不到：查询中，刷完再说有没有（2026-12-25）
            <SearchingState variant="inline" title="查询中" className="lastmile-load-state" />
          ) : filteredGroups.length === 0 ? (
            <div className="lastmile-empty-state">
              <strong>没有匹配的 WD</strong>
              <span>可清空搜索词或切换状态筛选。</span>
              <button type="button" className="lastmile-button lastmile-button--secondary" style={{ background: "var(--white)" }} onClick={() => { setOrderSearch(""); setStatusFilter("all"); }}>重置筛选</button>
            </div>
          ) : (
            <>
              <div className="lastmile-results-meta">共 {filteredGroups.length} 张 WD，当前显示第 {(page - 1) * WD_PAGE_SIZE + 1}–{Math.min(page * WD_PAGE_SIZE, filteredGroups.length)} 张</div>
              <div className="lastmile-wd-list">
                {pagedGroups.map((group) => (
                  <LastmileWdCard
                    key={group.deliveryNo}
                    group={group}
                    busy={busy}
                    exportingKey={exportingKey}
                    onAppend={startAppend}
                    onExport={exportCustomer}
                    onSign={(order) => startSignPick(order, "sign")}
                    onAddPhotos={(order) => startSignPick(order, "add")}
                    canUnsign={props.canUnsign === true}
                    onUnsign={unsignOrder}
                    onOpenSignImage={openSignImage}
                    onDelete={deleteOrder}
                  />
                ))}
              </div>
              {totalPages > 1 && (
                <div className="lastmile-pagination">
                  <button type="button" style={{ background: "var(--white)" }} disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>上一页</button>
                  <span>{page} / {totalPages}</span>
                  <button type="button" style={{ background: "var(--white)" }} disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)}>下一页</button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <input
        ref={signFileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void handleSignFiles(files);
        }}
      />

      {viewer && (() => {
        const label = shownNo(viewer.order);
        const ref = viewer.refs[viewer.index];
        const src = ref ? viewer.srcs[ref] : undefined;
        const many = viewer.refs.length > 1;
        const go = (step: number) => setViewer((v) => (v ? { ...v, index: (v.index + step + v.refs.length) % v.refs.length } : v));
        // 作废跟撤销签收一样只给管理端（后端 /admin/lastmile/sign-photos/void 只认管理员）
        const canVoid = props.canUnsign === true;
        // 现在这张能不能作废：不止一张、图已经显示出来、没在忙（按钮颜色、光标、提示都跟着它）
        const voidable = many && !busy && !!src && !src.startsWith("error:");
        const barButton = { padding: "6px 12px", border: 0, borderRadius: 8, background: "var(--white)", color: "var(--ink)", cursor: "pointer", fontSize: 13 } as const;
        return (
          <div className="lastmile-image-preview" role="dialog" aria-modal="true" aria-label={`签收凭证 ${label}`} onClick={closeViewer}>
            {/* 2026-09-01 竞态全扫：标题写明单号，防止「看错票」——图上没字时根本分不清是谁的凭证 */}
            <div
              onClick={(event) => event.stopPropagation()}
              style={{ position: "absolute", top: 18, left: 22, padding: "6px 12px", borderRadius: 8, background: "var(--white)", color: "var(--ink)", fontSize: 13, fontWeight: 600 }}
            >
              签收凭证 · {label}{many ? ` · 第 ${viewer.index + 1} / ${viewer.refs.length} 张` : ""}
            </div>
            <button type="button" style={{ background: "var(--white)" }} onClick={closeViewer}>关闭</button>
            {src && !src.startsWith("error:") ? (
              <img src={src} alt={`签收凭证 ${label}${many ? ` 第 ${viewer.index + 1} 张` : ""}`} onClick={(event) => event.stopPropagation()} />
            ) : (
              <div onClick={(event) => event.stopPropagation()} style={{ color: "var(--white)", fontSize: 14 }}>
                {src ? `这张没加载出来：${src.slice("error:".length)}` : "签收图加载中…"}
              </div>
            )}
            {(many || canVoid) && (
              <div
                onClick={(event) => event.stopPropagation()}
                style={{ position: "absolute", bottom: 18, left: "50%", transform: "translateX(-50%)", display: "flex", gap: 8, alignItems: "center" }}
              >
                {many && <button type="button" style={barButton} onClick={() => go(-1)}>‹ 上一张</button>}
                {many && <button type="button" style={barButton} onClick={() => go(1)}>下一张 ›</button>}
                {canVoid && (
                  <button
                    type="button"
                    disabled={busy || !many || !src || src.startsWith("error:")}
                    title={!many ? "只剩一张，不能作废；要换先补传对的再作废这张" : !src || src.startsWith("error:") ? "这张还没显示出来，看清楚了再作废" : "作废以后谁都看不到这张，系统记下是谁、什么时候作废的"}
                    style={{ ...barButton, color: voidable ? "var(--c-red, #c0392b)" : "var(--t-faint)", cursor: voidable ? "pointer" : "not-allowed" }}
                    onClick={() => void voidSignPhoto()}
                  >
                    作废这张
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })()}
    </section>
  );
}

/** 按键是不是打在输入框里（看凭证弹窗的左右键 / Esc 不抢输入框的键） */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable === true;
}

type WdCardProps = {
  group: LastmileWdGroup;
  busy: boolean;
  exportingKey: string;
  onAppend: (deliveryNo: string) => void;
  onExport: (deliveryNo: string, clientId: string) => void | Promise<void>;
  onSign: (order: LastmileOrderItem) => void;
  /** 补传签收图（2026-12-24，签收以后还能再传，每票最多 MAX_SIGN_PHOTOS 张） */
  onAddPhotos: (order: LastmileOrderItem) => void;
  /** 2026-09-01 竞态全扫：传整票订单不只传 id —— 弹窗标题要单号，响应落地要认主人 */
  onOpenSignImage: (order: LastmileOrderItem) => void | Promise<void>;
  onDelete: (order: LastmileOrderItem) => void | Promise<void>;
  /** 2026-09-11：撤销误签收，只有管理端为 true */
  canUnsign: boolean;
  onUnsign: (order: LastmileOrderItem) => void | Promise<void>;
};

function LastmileWdCard(props: WdCardProps) {
  const { group } = props;
  const driver = summarizeLastmileMeta(group.orders.map((order) => order.driverName));
  const plate = summarizeLastmileMeta(group.orders.map((order) => order.licensePlate));
  const phone = summarizeLastmileMeta(group.orders.map((order) => order.phoneNumber));
  const date = summarizeLastmileMeta(group.orders.map((order) => order.deliveryDate));

  return (
    <article className={`lastmile-wd-card ${group.done ? "is-done" : "is-active"}`}>
      <header className="lastmile-wd-header">
        <div className="lastmile-wd-identity">
          <div>
            <strong>{group.deliveryNo}</strong>
            <span className={`lastmile-status-badge ${group.done ? "is-done" : "is-active"}`}>{group.done ? "派送完成" : "派送中"}</span>
          </div>
          <p>{group.customers.length} 个客户 · {group.addressCount} 个收货地址 · {group.total} 票运单</p>
        </div>
        <div className="lastmile-wd-progress">
          {/* 2026-08-25：去掉了下面那条进度条。旁边已经写着「3/5」，
              条子不提供任何新信息，而且是全圆角胶囊 —— 用户明确说过界面不要这类装饰。 */}
          <div><span>签收进度</span><strong>{group.signed}/{group.total}</strong></div>
        </div>
        {!group.done && (
          <button type="button" className="lastmile-button lastmile-button--secondary" style={{ background: "var(--white)" }} onClick={() => props.onAppend(group.deliveryNo)}>
            追加运单
          </button>
        )}
      </header>

      {/* 四个全空就整行不渲染 —— 一整行的空格子只会占地方。
          只要有一个填了，四个格子照常并排显示，列的顺序和宽度都不变。 */}
      {(driver.display || plate.display || phone.display || date.display) ? (
      <div className="lastmile-trip-meta">
        <div title={driver.full}><span>司机</span><strong>{driver.display}</strong></div>
        <div title={plate.full}><span>车牌</span><strong>{plate.display}</strong></div>
        <div title={phone.full}><span>电话</span><strong>{phone.display}</strong></div>
        <div title={date.full}><span>派送日期</span><strong>{date.display}</strong></div>
      </div>
      ) : null}

      <div className="lastmile-customer-list">
        {group.customers.map((customer) => {
          const exportKey = `${group.deliveryNo}:${customer.clientId}`;
          return (
            <section key={customer.key} className="lastmile-customer-group">
              <header>
                <div>
                  <strong>{customer.clientId}</strong>
                  <span>{customer.orders.length} 票 · {customer.addressCount} 个地址</span>
                </div>
                <button
                  type="button"
                  className="lastmile-button lastmile-button--export"
                  style={{ background: "var(--white)" }}
                  disabled={customer.clientId === "未标记客户" || props.exportingKey === exportKey}
                  onClick={() => void props.onExport(group.deliveryNo, customer.clientId)}
                >
                  {props.exportingKey === exportKey ? "导出中…" : "导出该客户派送单"}
                </button>
              </header>
              <div className="lastmile-stop-list">
                {customer.orders.map((order) => (
                  <div key={order.id} className="lastmile-stop-row">
                    <div className="lastmile-address-cell">
                      <strong>{order.receiverName || "收货人未填写"}{order.receiverPhone ? ` · ${order.receiverPhone}` : ""}</strong>
                      <span>{addressLabel(order)}</span>
                    </div>
                    <div className="lastmile-shipment-cell">
                      <strong>{shownNo(order)}</strong>
                      <span title={`${order.itemName || "品名未填写"}${order.packageCount != null ? ` · ${order.packageCount}件` : ""}`}>{order.itemName || "品名未填写"}{order.packageCount != null ? ` · ${order.packageCount}件` : ""}</span>
                    </div>
                    <div className="lastmile-row-status">
                      <span className={`lastmile-status-badge ${order.status === "SIGNED" ? "is-done" : "is-active"}`}>{order.status === "SIGNED" ? "已签收" : "派送中"}</span>
                      {order.status === "SIGNED" && signPhotoCountOf(order) > 0 && (
                        <button type="button" style={{ background: "transparent" }} onClick={() => void props.onOpenSignImage(order)}>
                          看凭证{signPhotoCountOf(order) > 1 ? `（${signPhotoCountOf(order)} 张）` : ""}
                        </button>
                      )}
                    </div>
                    <div className="lastmile-row-actions">
                      {order.status !== "SIGNED" && (
                        <button type="button" disabled={props.busy} className="is-sign" style={{ background: "var(--white)" }} onClick={() => props.onSign(order)}>上传签收</button>
                      )}
                      {/* 签收以后还能补传（2026-12-24），每票最多 MAX_SIGN_PHOTOS 张；员工、管理员都能传 */}
                      {order.status === "SIGNED" && signPhotoCountOf(order) < MAX_SIGN_PHOTOS && (
                        <button type="button" disabled={props.busy} style={{ background: "var(--white)" }} onClick={() => props.onAddPhotos(order)}>补传签收图</button>
                      )}
                      {/* 点错签收的唯一出路（2026-09-11）。只有管理端看得到 */}
                      {order.status === "SIGNED" && props.canUnsign && (
                        <button type="button" disabled={props.busy} style={{ background: "var(--white)" }} onClick={() => void props.onUnsign(order)}>撤销签收</button>
                      )}
                      {/* 没分柜的子单开原单那一页（合成一页、整段轨迹，2026-12-30 第二批）；真分柜的照旧开子单自己 */}
                      <button type="button" disabled={!order.trackingNo} style={{ background: "var(--white)" }} onClick={() => order.trackingNo && openShipmentTrack({ trackingNo: trackNoOf(order) })}>物流轨迹</button>
                      <button type="button" disabled={props.busy} className="is-danger" style={{ background: "var(--white)" }} onClick={() => void props.onDelete(order)}>删除</button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </article>
  );
}
