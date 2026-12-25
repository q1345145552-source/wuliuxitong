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

export default function LastmileDispatchWorkspace(props: LastmileDispatchWorkspaceProps) {
  const [activeView, setActiveView] = useState<"tasks" | "create">("tasks");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shipmentSearch, setShipmentSearch] = useState("");
  const [batchInput, setBatchInput] = useState("");
  const [batchMissing, setBatchMissing] = useState<string[]>([]);
  /* 粘贴的单号等可派送运单拉完再比（2026-12-25 老板：搜运单时先显示「查询中」，别先说没搜到）：
     刚进这一栏、点了搜索框（会重拉）时列表还在路上，拿手上这份（空的 / 旧的）比，会把还没拉到的号说成「没找到，未加入」 */
  const [batchPending, setBatchPending] = useState(false);
  /** 列表根本没拉下来时不说「没找到」，说这一句 */
  const [batchNote, setBatchNote] = useState("");
  /** 比的时候手上那份可派送运单不全（"cut"：超过上限没拿全 / 刷新没成功；"stale"：悄悄重拉没成功、可能是旧的）：
      对不上的号只说「没能确认」，不说「没找到」（2026-12-25 Codex 审查第 1、3 轮） */
  const [batchUnsure, setBatchUnsure] = useState<false | "cut" | "stale">(false);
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
    setSelected(new Set());
    setShipmentSearch("");
    setBatchInput("");
    setBatchMissing([]);
    setBatchPending(false);
    setBatchNote("");
    setBatchUnsure(false);
    setDriverName("");
    setLicensePlate("");
    setPhoneNumber("");
    setDeliveryDate("");
  };

  /** 手上那份不能当真：搜不到 / 对不上不能说「没有」（2026-12-25 Codex 审查第 1、3、4 轮）。
      "cut"：有一份、但报了错（超过上限没拿全，或者刷新没成功、手上是旧的 —— 原因写在列表下面）；
      "stale"：有变化时悄悄重拉没成功、可能不是最新的（不报错）—— 手上是空的也一样（原来空列表就当真了，说「没找到」）。
      一张都没拉到又报了错的，走「没加载出来」那条，不在这里 */
  const shipmentsIncomplete: false | "cut" | "stale" = props.shipmentsError ? (props.lmShipments.length > 0 ? "cut" : false) : props.shipmentsStale ? "stale" : false;

  /** 上一轮粘贴比出来的结果作废（2026-12-25 Codex 审查第 5 轮）：员工改了框里的号、或者点了「清空已选」，
      原来还按上一轮「没找到」的号等着列表一变就自动勾上 —— 员工删掉的号会被后台刷新勾回来、带进 WD。在等着的（batchPending）照旧，按框里最新的比 */
  const dropBatchResult = () => {
    setBatchMissing([]);
    setBatchUnsure(false);
    setBatchNote("");
  };

  /** 重拉可派送运单的按钮（2026-12-25 dsh 审查第 1、2 轮）：列表报错 / 可能是旧的时一直在 —— 管理员端没有右上角「刷新数据」，
      原来点了「重新加载」又失败，状态从「可能是旧的」变成「报错」，按钮就没了、没地方再试。拉的时候灰着、写「加载中…」 */
  /** 粘贴那块已经带着一个重拉按钮（「没加载出来」/ 对不上的号说「没能确认」）：下面列表里那几句就不再各出一个（dsh 第 3 轮） */
  const batchShowsReload = !!batchNote || (batchMissing.length > 0 && batchUnsure !== false);
  const reloadShipmentsButton = (label: string) => (
    <button type="button" className="lastmile-button lastmile-button--secondary" style={{ background: "var(--white)", marginLeft: 8 }}
      disabled={props.shipmentsLoading} onClick={() => void props.onLoadShipments()}>
      {props.shipmentsLoading ? "加载中…" : label}
    </button>
  );

  const matchBatchInput = () => {
    const numbers = batchInput.split(/[,\s\n]+/).map((value) => value.trim()).filter(Boolean);
    if (numbers.length === 0) {
      setBatchMissing([]);
      setBatchPending(false);
      setBatchNote("");
      setBatchUnsure(false);
      return;
    }
    if (props.shipmentsLoading) {
      // 还在拉：先记下，拉完下面那个 useEffect 自动再比一次（用那时候框里的号）
      setBatchPending(true);
      setBatchMissing([]);
      setBatchNote("");
      setBatchInput(numbers.join(", "));
      return;
    }
    setBatchPending(false);
    if (props.lmShipments.length === 0 && props.shipmentsError) {
      setBatchMissing([]);
      setBatchNote("可派送运单没加载出来，加载好了会自动再匹配。");
      return;
    }
    setBatchNote("");
    const wanted = new Set(numbers);
    const matchedNumbers = new Set<string>();
    const matchedIds = new Set<string>();
    for (const shipment of props.lmShipments) {
      if (wanted.has(shipment.trackingNo)) {
        matchedNumbers.add(shipment.trackingNo);
        matchedIds.add(shipment.id);
      }
    }
    setSelected((current) => new Set([...current, ...matchedIds]));
    setBatchMissing(numbers.filter((number) => !matchedNumbers.has(number)));
    setBatchUnsure(shipmentsIncomplete);
    setBatchInput(numbers.join(", "));
  };

  /* 粘贴对不上的号，列表变了就再核一次（2026-12-25 Codex 审查第 4 轮）：新拉回来一份、变成「可能是旧的」、报错变了 ——
     原来那句是比的那一刻定死的：后来列表变旧了还写「没找到」，后来刷新成了还写「刚才没刷新成功」。
     只核先前没找到的那几个号：新冒出来的照样勾上（员工自己取消勾的不会被勾回去）；说法跟着现在这份列表走；
     列表变成一张都没拉到、又报错了，改说「没加载出来」 */
  useEffect(() => {
    if (batchMissing.length === 0 || batchPending || props.shipmentsLoading) return;
    if (props.lmShipments.length === 0 && props.shipmentsError) {
      setBatchMissing([]);
      setBatchUnsure(false);
      setBatchNote("可派送运单没加载出来，加载好了会自动再匹配。");
      return;
    }
    const idByNo = new Map(props.lmShipments.map((shipment) => [shipment.trackingNo, shipment.id]));
    const found = batchMissing.filter((no) => idByNo.has(no));
    if (found.length > 0) {
      setSelected((current) => new Set([...current, ...found.map((no) => idByNo.get(no)!)]));
      setBatchMissing(batchMissing.filter((no) => !idByNo.has(no)));
    }
    setBatchUnsure(shipmentsIncomplete);
    // 只看列表那几样变了没有；batchMissing 变了（上面刚改的）再进来一次，找不到新的就停
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.lmShipments, props.shipmentsStale, props.shipmentsError, props.shipmentsLoading, batchMissing, batchPending]);

  /* 说了「没加载出来」以后列表好了（拉回来了、报错清了）：按框里现在的号再比一次（Codex 第 5 轮）——
     原来那句红字一直挂着，跟正常的列表一起显示 */
  useEffect(() => {
    if (!batchNote || batchPending || props.shipmentsLoading) return;
    if (props.lmShipments.length === 0 && props.shipmentsError) return;
    matchBatchInput();
    // 只看列表好没好；matchBatchInput 每次渲染都是新的
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchNote, batchPending, props.lmShipments, props.shipmentsError, props.shipmentsLoading]);

  useEffect(() => {
    if (batchPending && !props.shipmentsLoading) matchBatchInput();
    // 只看「拉完了」这一下；matchBatchInput 每次渲染都是新的，放进依赖会每次渲染都比
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchPending, props.shipmentsLoading]);

  const submitDispatch = async () => {
    if (dispatchPending.current) return;
    const shipmentIds = [...selected];
    if (shipmentIds.length === 0) {
      props.onToast("请先勾选运单");
      return;
    }
    const conflicts = shipmentIds.flatMap((id) => {
      const numbers = otherDeliveries(id);
      const trackingNo = props.lmShipments.find((shipment) => shipment.id === id)?.trackingNo || id;
      return numbers.length > 0 ? [`${trackingNo}（${numbers.join("、")}）`] : [];
    });
    const confirmMove = (details: string) => confirm(`${details}\n确定要挪到这张单吗？旧单里会去掉，客户轨迹记一条「改派」。`);
    let moveFromDelivering = false;
    if (conflicts.length > 0) {
      if (!confirmMove(`下面 ${conflicts.length} 票还在别的派送单里派送中：\n${conflicts.join("\n")}`)) return;
      moveFromDelivering = true;
    }
    dispatchPending.current = true;
    setBusy(true);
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
          }),
        });
        try {
          result = await parseApiResponse<{ deliveryNo?: string; count: number; moved: number; skipped: string[]; holdNotice?: string | null }>(response);
          break;
        } catch (error) {
          if (attempt === 0 && response.status === 409 && error instanceof Error && error.message.includes("派送中")) {
            if (!confirmMove(error.message)) return;
            moveFromDelivering = true;
            continue;
          }
          throw error;
        }
      }
      if (!result) return;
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
      setActiveView("tasks");
      await props.onReloadOrders();
    } catch (error) {
      props.onToast(error instanceof Error ? error.message : "创建失败");
    } finally {
      dispatchPending.current = false;
      setBusy(false);
    }
  };

  const startAppend = (deliveryNo: string) => {
    resetCreateDraft();
    setAppendTarget(deliveryNo);
    setActiveView("create");
    requestAnimationFrame(() => workspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  /** 「看凭证」（2026-12-24 起一票能有好几张签收图）：先要这一票的图编号，再一张张取、能左右翻。
      2026-09-01 竞态全扫：快速点两票「看凭证」，先点那票的图后到会盖掉后点那票的 ——
      领号验号，只让最后一次点击的凭证落地；报错也只认最后一次。 */
  const signImageGate = useRef(createRequestGate()).current;
  const openSignImage = async (order: LastmileOrderItem, startIndex = 0, keep: Record<string, string> = {}) => {
    const ticket = signImageGate.begin();
    const label = order.trackingNo || order.shipmentId;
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
    const label = order.trackingNo || order.shipmentId;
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
      `确定撤销 ${order.deliveryNo} 里 ${order.trackingNo || order.shipmentId} 的签收吗？\n` +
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
    if (!confirm(`确定从 ${order.deliveryNo} 删除运单 ${order.trackingNo || order.shipmentId}？`)) return;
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
          onClick={() => setActiveView("tasks")}
        >
          派送任务 <span>{allGroups.length}</span>
        </button>
        <button
          type="button"
          className={activeView === "create" ? "is-active" : ""}
          style={{ background: "var(--white)" }}
          onClick={() => {
            if (appendTarget) resetCreateDraft();
            setAppendTarget("");
            setActiveView("create");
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
                onClick={() => { resetCreateDraft(); setAppendTarget(""); setActiveView("tasks"); }}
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
                    onChange={(event) => { setBatchInput(event.target.value); dropBatchResult(); if (!event.target.value.trim()) setBatchPending(false); /* 框清空了：不用再等着自动匹配（dsh 第 2 轮） */ }}
                    onBlur={matchBatchInput}
                    placeholder="用逗号、空格或换行分隔"
                    style={inputStyle}
                  />
                  <button type="button" className="lastmile-button lastmile-button--secondary" style={{ background: "var(--white)" }} onClick={matchBatchInput}>
                    匹配并勾选
                  </button>
                </div>
              </label>
              {batchPending && (
                <SearchingState variant="inline" description="可派送运单还在加载，加载完自动匹配并勾选" className="lastmile-batch-searching" />
              )}
              {batchNote && (
                <div className="lastmile-alert lastmile-alert--error"><strong>{batchNote}</strong>{reloadShipmentsButton("重新加载可派送运单")}</div>
              )}
              {batchMissing.length > 0 && (
                <div className="lastmile-alert lastmile-alert--error">
                  <strong>{batchMissing.length} 个运单号{batchUnsure ? "没能确认" : "没找到"}，未加入：</strong>
                  <span>{batchMissing.join("、")}</span>
                  {batchUnsure === "cut" ? <span>可派送运单这次可能不全或不是最新的（原因写在列表下面），这几个号不一定不能派送；拉回来以后会自动再核。{reloadShipmentsButton("重新加载可派送运单")}</span> : null}
                  {/* 「重新加载」就在这里（2026-12-25 dsh 审查第 1 轮）：原来叫人点右上角「刷新数据」，管理员端没有那个标题栏；拉回来以后上面会自动再核这几个号 */}
                  {batchUnsure === "stale" ? <span>可派送运单刚才没刷新成功，可能不是最新的，这几个号不一定不能派送；拉回来以后会自动再核。{reloadShipmentsButton("重新加载可派送运单")}</span> : null}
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
                      onClick={() => {
                        setShipmentSearch(clientId);
                        const clientShipmentIds = props.lmShipments
                          .filter((shipment) => shipment.clientId === clientId)
                          .map((shipment) => shipment.id);
                        setSelected((current) => new Set([...current, ...clientShipmentIds]));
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
                      onChange={() => setSelected((current) => {
                        const next = new Set(current);
                        if (next.has(shipment.id)) next.delete(shipment.id);
                        else next.add(shipment.id);
                        return next;
                      })}
                    />
                    <span className="lastmile-option-main">
                      <strong>{shipment.trackingNo}</strong>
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
                <button type="button" style={{ background: "transparent" }} onClick={() => { setSelected(new Set()); setBatchPending(false); dropBatchResult(); /* 等着拉完自动匹配的也取消：不然拉完又把刚清掉的勾回来（dsh 第 1 轮） */ }} disabled={selected.size === 0 && !batchPending /* 一票没勾、在等着自动匹配时也能点，用来取消（dsh 第 2 轮） */}>清空已选</button>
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
                  <label className="lastmile-field"><span>司机姓名 <em>选填</em></span><input value={driverName} onChange={(event) => setDriverName(event.target.value)} placeholder="例如：张三" style={inputStyle} /></label>
                  <label className="lastmile-field"><span>车牌号 <em>选填</em></span><input value={licensePlate} onChange={(event) => setLicensePlate(event.target.value)} placeholder="例如：กท-1234" style={inputStyle} /></label>
                  <label className="lastmile-field"><span>联系电话 <em>选填</em></span><input value={phoneNumber} onChange={(event) => setPhoneNumber(event.target.value)} placeholder="司机电话" style={inputStyle} /></label>
                  <label className="lastmile-field"><span>派送日期 <em>选填</em></span><input type="date" value={deliveryDate} onChange={(event) => setDeliveryDate(event.target.value)} style={inputStyle} /></label>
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
                disabled={busy || selected.size === 0}
                onClick={() => void submitDispatch()}
              >
                {busy ? "处理中…" : appendTarget ? `追加到 ${appendTarget}` : "创建 WD 派送任务"}
              </button>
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
              <button type="button" className="lastmile-button lastmile-button--primary" style={{ background: "var(--ink)" }} onClick={() => setActiveView("create")}>创建 WD</button>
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
        const label = viewer.order.trackingNo || viewer.order.shipmentId;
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
                      <strong>{order.trackingNo || order.shipmentId}</strong>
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
                      <button type="button" disabled={!order.trackingNo} style={{ background: "var(--white)" }} onClick={() => order.trackingNo && openShipmentTrack({ trackingNo: order.trackingNo })}>物流轨迹</button>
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
