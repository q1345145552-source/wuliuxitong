"use client";

/**
 * 「到货通知」页面（2026-10-06 老板：「国内仓库到货后，同事把货物记录在『到货通知』里面，由客服在系统直接复制文案，
 * 图片然后去告知客户。通知完成之后，可以修改状态为『已通知客户』，然后还可以转入到运单列表里面」）。
 *
 * 员工和超管共用这一页（超管菜单也指到 /staff/arrival-notices，跟「装柜管理」「客户消息」一样）。
 * 一票货一块：上面是给客户的文案（点「复制文案」），旁边是照片（「复制」「保存」），下面一排按钮：
 * 标已通知、修改、转正式运单、转待入库、删除。转运单由员工自己选，系统只查缺什么（规矩见后端 routes.ts 开头）。
 * 同事登记、转单，服务器马上推过来，这一页悄悄重拉（老板 10-05：「不能有延迟」）。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import DetailModal from "../layout/DetailModal";
import Toast from "../layout/Toast";
import SearchingState from "../layout/SearchingState";
import { useLiveRefresh } from "../realtime/useRealtime";
import { createQueryGate, createRequestGate } from "../shared/request-gate";
import { beijingToday } from "../shared/beijing-date";
import { compressImageForUpload } from "../shared/image-compress";
import { openShipmentTrack } from "../shipment/ShipmentTrackModal";
import { shipmentStatusZh } from "../shipment/shipment-status";
import { apiBaseUrl } from "../../services/core-api";
import { fetchStaffClients, updateAdminOrder } from "../../services/business-api";
import MarkPicker, { type MarkOption } from "../layout/MarkPicker";
import { BANNED_MARK_HINT, activeMarkOptions, bannedClientIds, withCurrentMark } from "../shared/client-ban";
import {
  convertArrivalNotice,
  deleteArrivalNotice,
  deleteArrivalNoticeImage,
  fetchArrivalNotices,
  fetchConvertedNoticeDetail,
  refreshConvertedNotice,
  saveArrivalNotice,
  noticeProductsOf,
  setArrivalNoticeNotified,
  uploadArrivalNoticeImage,
  type ArrivalNotice,
  type ArrivalNoticeDraft,
  type ArrivalNoticeImage,
  type ArrivalNoticeProduct,
  type DraftProduct,
  type ArrivalNoticePage,
  type ArrivalNoticeTab,
  type ArrivalWarehouseFilter,
  type ConvertedNoticeDetail,
  type PrealertMatch,
} from "../../services/arrival-notice-api";
import { BLANK_DOMESTIC_PLACEHOLDER, buildAdminOrderPatch, convertedDraftIssue, convertedTotals, remarkChanged, sameConvertedDraft } from "./converted-edit";
import { cargoTypeOf, convertedDraftOf, draftOf, emptyProduct } from "./draft";
import { buildArrivalNoticeText } from "./notice-text";
import { missingForFormal } from "./missing";
import { copyImage, copyText, saveImage } from "./copy-helpers";
import { CLIENT_CHANGED_NOTE, MAX_NOTICE_IMAGES, photoFailMessage, photoSlotsLeft, pickPhotos, uploadQueuedPhotos } from "./photo-upload";
import { makeThumb } from "./photo-thumb";
import { productLine } from "./snapshot-diff";
import SnapshotModal from "./SnapshotModal";
import { nextAutoTotals, type AutoTotalsMemory } from "../orders/auto-totals";
import { CARGO_TYPES, CARGO_TYPE_ZH } from "../../../../../packages/shared-types/cargo-type";
import { MAX_NOTICE_PRODUCTS, isBlankNoticeProduct, noticeProductTotals } from "../../../../../packages/shared-types/arrival-notice-products";

const PAGE_SIZE = 30;

const TAB_LABELS: Array<{ key: ArrivalNoticeTab; label: string }> = [
  { key: "todo", label: "待通知" },
  { key: "notified", label: "已通知" },
  { key: "inbound", label: "待入库" },
  { key: "formal", label: "已转运单" },
  { key: "all", label: "全部" },
];

const WAREHOUSES = [
  { id: "wh_yiwu_01", label: "义乌仓" },
  { id: "wh_guangzhou_01", label: "广州仓" },
  { id: "wh_dongguan_01", label: "东莞仓" },
  { id: "wh_shenzhen_01", label: "深圳仓" },
];
const WAREHOUSE_ZH: Record<string, string> = Object.fromEntries(WAREHOUSES.map((w) => [w.id, w.label]));

/** 上次登记选的仓库（每台电脑记自己的，只是省一下点选） */
const LAST_WAREHOUSE_KEY = "xt_arrival_last_warehouse";

/**
 * 按仓库看（2026-11-20 老板：「这个地方有点乱……我觉得应该分仓库」，选 A「上面加一排仓库按钮」）。
 * 每台电脑记住上次点的仓（义乌的人打开就是义乌的）；按钮上带数字，别的仓有货也看得见、不会漏。
 * 「其他」= 没选仓库的 + 老数据里仓库不在这四个的：平时没有就不显示这个按钮。
 */
type WarehouseView = "" | ArrivalWarehouseFilter;
const LIST_WAREHOUSE_KEY = "xt_arrival_list_warehouse";
const OTHER_WAREHOUSE_LABEL = "其他";
const WAREHOUSE_VIEW_IDS: readonly string[] = [...WAREHOUSES.map((w) => w.id), "other"];

function readListWarehouse(): WarehouseView {
  try {
    const v = window.localStorage.getItem(LIST_WAREHOUSE_KEY) ?? "";
    return WAREHOUSE_VIEW_IDS.includes(v) ? (v as ArrivalWarehouseFilter) : "";
  } catch { return ""; /* 隐私模式读不了就看全部 */ }
}

function warehouseViewLabel(w: WarehouseView): string {
  if (!w) return "全部仓库";
  return w === "other" ? OTHER_WAREHOUSE_LABEL : (WAREHOUSE_ZH[w] ?? w);
}

/** 一条到货通知算在哪个仓的按钮下面（跟后端 warehouseWhere 同一个分法） */
function warehouseViewOf(warehouseId: string | null | undefined): ArrivalWarehouseFilter {
  return warehouseId && WAREHOUSE_ZH[warehouseId] ? (warehouseId as ArrivalWarehouseFilter) : "other";
}

function shortTime(iso: string | null): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}

/** 原图：点开大图、复制、保存 */
function imgSrc(img: ArrivalNoticeImage): string {
  return apiBaseUrl() + img.imageUrl;
}

/** 小方块（卡片 / 修改弹窗）用小图（G03）；老照片、老后端没有小图就用原图 */
function thumbSrc(img: ArrivalNoticeImage): string {
  return apiBaseUrl() + (img.thumbUrl ?? img.imageUrl);
}


/** 一张撞上的预报单怎么说（F01）：「YWYB…（唛头 X，国内单号 Y，已确认收货）」 */
function prealertLabel(m: PrealertMatch): string {
  return `${m.trackingNo ?? "（没有单号）"}（唛头 ${m.clientId}，国内单号 ${m.domesticTrackingNo}${m.received ? "，已确认收货" : ""}）`;
}


/** viewing：正在看哪个仓。看着某一个仓时点「登记到货」，仓库先填那个仓；看全部 / 其他时照旧填上次登记选的 */
function emptyDraft(viewing: WarehouseView): ArrivalNoticeDraft {
  let warehouseId = viewing && viewing !== "other" ? viewing : "";
  if (!warehouseId) {
    try { warehouseId = window.localStorage.getItem(LAST_WAREHOUSE_KEY) ?? ""; } catch { /* 隐私模式读不了就算了 */ }
  }
  if (!WAREHOUSE_ZH[warehouseId]) warehouseId = "";
  return {
    clientId: "", trackingNo: "", weightKg: "", volumeM3: "",
    transportMode: "", warehouseId, arrivedAt: beijingToday(), remark: "",
    products: [emptyProduct()], // 默认一款空的
  };
}


/* 卡片上一款怎么写（productLine）挪到 snapshot-diff.ts 了：「看转运单时的原样」也按同一种写法比（2026-10-19） */

/** 给客户的文案：各款走 noticeProductsOf（老后端没回 products 也拼得出一款） */
function noticeText(n: ArrivalNotice): string {
  return buildArrivalNoticeText({ ...n, products: noticeProductsOf(n) });
}

/** 卡片标题上的件数：合计（每款都有件数才算）/「件数没填全」/「件数未填」 */
function packageCountLabel(products: ReadonlyArray<ArrivalNoticeProduct>): string {
  const total = noticeProductTotals(products).packageCount;
  if (total !== null) return `${total} 件`;
  return products.some((p) => p.packageCount !== null) ? "件数没填全" : "件数未填";
}

/** seq：每打开一次弹窗领一个号。关 / 存完只关「自己那一个」，晚到的回调关不掉后来打开的（F05） */

type Editor =
  | { mode: "new"; seq: number }
  | { mode: "edit"; item: ArrivalNotice; seq: number }
  /** 超管改已转正式运单的那条：改的是运单（2026-10-16 老板「让超管在到货通知里也能改」） */
  | { mode: "converted"; item: ArrivalNotice; detail: ConvertedNoticeDetail; seq: number };

export default function ArrivalNoticesView() {
  const [tab, setTab] = useState<ArrivalNoticeTab>("todo");
  const [warehouse, setWarehouse] = useState<WarehouseView>(() => (typeof window === "undefined" ? "" : readListWarehouse()));
  /** 存完弹窗时拿「现在」看的是哪个仓（点保存后又换了仓也按换完的说） */
  const warehouseRef = useRef(warehouse);
  warehouseRef.current = warehouse;
  const [keywordInput, setKeywordInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ArrivalNoticePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  /** 这句报错是哪一轮条件的（就是那一刻的 listKey 这个对象；换了条件再换回来是新的一轮，跟门闩认的一样）（2026-12-25 Codex 审查第 2、3 轮）：
      换了条件、打了新字、切走又切回来，都先不显示，别压住新一轮的「查询中」 */
  const [loadErrorKey, setLoadErrorKey] = useState<object | null>(null);
  /** 正在处理的卡片 / 照片 id。一个 id 一份（修复第 1 轮）：原来全页一个 busyId，A 还在转单时点 B 的「保存」，A 的按钮就提前亮了，
      B 一结束又清成 null —— A 的请求没回来就能再点一次「转正式运单」/「删除」 */
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [editor, setEditor] = useState<Editor | null>(null);
  const [preview, setPreview] = useState<{ src: string; alt: string } | null>(null);
  /** 「看转运单时的原样」弹窗（2026-10-19）：seq 每打开一次 +1，当弹窗的 key（关掉再开是新的一个，旧的晚回来的读取不管） */
  const [snapView, setSnapView] = useState<{ seq: number; notice: ArrivalNotice } | null>(null);
  const snapSeqRef = useRef(0);
  const [toast, setToast] = useState<{ seq: number; message: string; tone: "success" | "error" }>({ seq: 0, message: "", tone: "success" });
  const [clients, setClients] = useState<MarkOption[]>([]);
  /** 封禁的唛头（2026-10-17）：不进下拉；框里是它时提示一句（modules/shared/client-ban.ts） */
  const [bannedClients, setBannedClients] = useState<ReadonlySet<string>>(() => new Set());
  const [clientsFailed, setClientsFailed] = useState(false);
  /* 列表用「成功才作废」的门闩（2026-10-18 全系统审查 D-P2-4，request-gate 用法三）：原来「只认最新一次」，
     员工刚按新条件查（前台），实时推送又来一次悄悄重拉（后台）把前台那次作废；后台那次偏偏失败又不报错，列表就停在旧条件。
     现在成功回来的只要还是现在的页签 / 搜索词 / 页码、不比已经显示的旧，就用；失败的谁也不作废 */
  const gate = useRef(createQueryGate<{ tab: string; keyword: string; page: number; warehouse: string }>()).current;
  const listKey = useMemo(() => ({ tab, keyword, page, warehouse }), [tab, keyword, page, warehouse]);
  const listKeyRef = useRef(listKey);
  listKeyRef.current = listKey;
  /** 每次取数领一个号（2026-11-20 审查第 3 轮）：配合下面的 outdatedAfter，认「是不是标作废以后才发出去的那次」 */
  const loadSeqRef = useRef(0);
  /** 存完把一张卡挪到了别的仓（或说不准挪没挪）：屏上这份作废了 —— 那张卡可能还列着。记下当时的号，
      之后发出去的某一次取成功了才算刷新过；在那之前列表、数字、分页跟「换了条件、新的还没回来」一样变灰锁住 */
  const [outdatedAfter, setOutdatedAfter] = useState<number | null>(null);
  /** 同上，同步读（取数回来那一刻要判断，不能等重画） */
  const outdatedAfterRef = useRef<number | null>(null);
  const markOutdated = useCallback(() => { outdatedAfterRef.current = loadSeqRef.current; setOutdatedAfter(loadSeqRef.current); }, []);
  /** 屏幕上这份列表是哪个页签 / 搜索词 / 页码的（F12：悄悄重拉失败时判断要不要报错） */
  const shownKeyRef = useRef<string | null>(null);
  /* 每一轮条件还在路上的请求号，和等的时候先没说的报错（2026-12-25 Codex 审查第 2 轮）：员工点的那次和推送来的那次同一个条件同时在路上，
     先回来的失败了原来就报错、关「加载中」，后一次回来又成功了 —— 闪一下错。现在同一轮还有能算数的在路上（标作废以后才发的）就先不说，
     等最后一个回来：成功了就不提，也失败了再说（悄悄那次失败、本来不用说的，也把先前记下的那句说出来）。
     按 listKey 这个对象分（Codex 第 3 轮）：原来按条件的字，切走再切回来，上一轮那趟（回来门闩也不认）被当成「还能算数」，这一轮失败了不报、「加载中…」关不掉 */
  const flightRef = useRef(new Map<object, { seqs: Set<number>; failure: string | null }>());
  const editorSeq = useRef(0);

  const say = useCallback((message: string, tone: "success" | "error" = "success") => {
    setToast((t) => ({ seq: t.seq + 1, message, tone }));
  }, []);

  // 搜索框停手 300 毫秒再查，回到第 1 页
  useEffect(() => {
    const t = window.setTimeout(() => { setKeyword(keywordInput.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(t);
  }, [keywordInput]);

  const load = useCallback(async (silent: boolean) => {
    const key = JSON.stringify([tab, keyword, page, warehouse]);
    const seq = ++loadSeqRef.current;
    const ticket = gate.begin(listKey);
    const flights = flightRef.current;
    const flight = flights.get(listKey) ?? { seqs: new Set<number>(), failure: null };
    flight.seqs.add(seq);
    flights.set(listKey, flight);
    const sayError = (message: string) => { setLoadError(message); setLoadErrorKey(listKey); };
    if (!silent) setLoading(true);
    try {
      const res = await fetchArrivalNotices({ tab, keyword, page, pageSize: PAGE_SIZE, warehouse });
      if (!gate.accept(ticket, listKeyRef.current)) return;
      // 比它早发、还在路上的：回来门闩也不认了，不再撑着「加载中…」、也不算「还能算数」（Codex 第 3 轮）
      for (const x of [...flight.seqs]) if (x < seq) flight.seqs.delete(x);
      /* 标作废之前就发出去、晚回来的这次（审查第 4 轮 Codex）：它可能还带着挪走的那张卡，不算刷新过 —— 列表接着锁，
         也不许把作废之后那次的报错（带「重试」）清掉，不然锁着又没地方点重试 */
      const outdated = outdatedAfterRef.current !== null && seq <= outdatedAfterRef.current;
      // 删掉 / 转走了最后一页的最后一条：别停在空白页，退回上一页。
      // 不算数的那趟不许动页码；同一页两趟都回来空的只退一页（按「它是第几页查的」退，不按「现在第几页」再减，Codex 第 3 轮）
      if (res.items.length === 0 && page > 1 && !outdated) { setPage((p) => (p === page ? Math.max(1, page - 1) : p)); return; }
      setData(res);
      shownKeyRef.current = key;
      if (outdated) {
        // 等它的时候先没说的报错：它是最后一个、又不算数，现在说出来（不然锁着没报错、没地方点重试）
        if (flight.seqs.size === 1 && flight.failure) { sayError(flight.failure); flight.failure = null; }
        return;
      }
      outdatedAfterRef.current = null;
      setOutdatedAfter(null);
      flight.failure = null;
      setLoadError("");
    } catch (e) {
      // 条件已经换了，或者比它新的已经显示了：这次的报错不用说
      if (gate.superseded(ticket) || !Object.is(ticket.key, listKeyRef.current)) return;
      const message = e instanceof Error ? e.message : "加载失败";
      // 悄悄重拉失败：手上显示的就是这个页签的，接着显示、不弹错；
      // 手上的还是别的页签的（切页签那次请求被这次顶掉了），不说的话就是「亮着 A、列着 B」（F12）
      const mustSay = !silent || shownKeyRef.current !== key;
      // 同一个条件还有回来能算数的在路上：先不说，记下，等它回来定
      const after = outdatedAfterRef.current;
      if ([...flight.seqs].some((x) => x !== seq && (after === null || x > after))) {
        if (mustSay) flight.failure = message;
        return;
      }
      if (mustSay) sayError(message);
      else if (flight.failure) sayError(flight.failure);
      flight.failure = null;
    } finally {
      flight.seqs.delete(seq);
      if (flight.seqs.size === 0 && flights.get(listKey) === flight) flights.delete(listKey);
      // 这一轮的请求都回来了（不论成败、悄悄与否），加载才算结束；条件已经换了的不碰（新条件那次自己会关）。
      // 看表里现在那一份（被划掉的老请求晚回来时，这一轮可能已经换成新的一份、还有请求在路上）
      const current = flights.get(listKey);
      if (Object.is(ticket.key, listKeyRef.current) && (!current || current.seqs.size === 0)) setLoading(false);
    }
  }, [tab, keyword, page, warehouse, listKey, gate]);

  useEffect(() => { void load(false); }, [load]);

  /* F12：操作（标已通知 / 转运单 / 删除 / 弹窗存完）回来后的刷新，用**现在**的页签、搜索词、页码，
     不是点按钮那一刻的。原来 await 完调的是点按钮那次渲染的 load：期间切了页签，旧页签的数据会盖掉新页签，
     还把新页签那次请求作废（request-gate.ts 文件头「过期上下文的刷新不许领号」）。 */
  const loadRef = useRef(load);
  useLayoutEffect(() => { loadRef.current = load; }, [load]);
  const reloadLatest = useCallback(() => loadRef.current(true), []);
  /** 同上，但没刷成要说（存完挪到了别的仓：不刷掉的话那张卡还留在这里，跟「这里不显示」那句对不上） */
  const reloadLatestLoud = useCallback(() => loadRef.current(false), []);

  /* 打开弹窗只认最后一次（2026-10-16 Codex 审查）：已转正式运单要先读一次运单再开，连着点 A、B 两条的「修改」时，
     A 慢回来不能把 B 的弹窗换成 A（员工以为在改 B、其实存到 A）。任何一次打开 / 关闭都作废还在路上的那次 */
  const openGate = useRef(createRequestGate());
  const openEditor = (e: { mode: "new" } | { mode: "edit"; item: ArrivalNotice } | { mode: "converted"; item: ArrivalNotice; detail: ConvertedNoticeDetail }) => {
    openGate.current.cancel();
    editorSeq.current += 1;
    setEditor({ ...e, seq: editorSeq.current });
  };
  /** 只关 seq 这一个弹窗；已经换成别的弹窗了就不动（F05） */
  const closeEditor = (seq: number) => { openGate.current.cancel(); setEditor((cur) => (cur && cur.seq === seq ? null : cur)); };

  useLiveRefresh({
    topics: ["shipping"],
    refresh: async (isStillWanted) => { if (isStillWanted()) await load(true); },
  });

  /* 唛头下拉只要唛头（显示唛头不带客户名字，老板 09-19）；拿不到也能手输。封禁的不进下拉（2026-10-17，后端登记 / 换唛头 / 转运单也拦）。
     超管封禁 / 解封发的是「账号」推送：收到就悄悄重拉名单（Codex 审查），重拉失败不报、留着手上那份；晚回来的旧名单不盖新的 */
  const clientsGate = useRef(createQueryGate<null>()).current;
  const loadClients = async (silent: boolean) => {
    const t = clientsGate.begin(null);
    try {
      const items = await fetchStaffClients();
      if (!clientsGate.accept(t, null)) return;
      setClients(activeMarkOptions(items));
      setBannedClients(bannedClientIds(items));
      setClientsFailed(false);
    } catch {
      if (!silent && !clientsGate.superseded(t)) setClientsFailed(true);
    }
  };
  useEffect(() => { void loadClients(false); }, []);
  useLiveRefresh({ topics: ["accounts"], refresh: () => loadClients(true) });

  const run = async (id: string, work: () => Promise<void>) => {
    setBusyIds((cur) => new Set(cur).add(id));
    try { await work(); } catch (e) { say(e instanceof Error ? e.message : "操作失败", "error"); }
    finally {
      // 只放开自己这一个，别的卡片还在跑的不动
      setBusyIds((cur) => { const next = new Set(cur); next.delete(id); return next; });
    }
  };

  /* 已转正式运单（超管）：先读运单现在的样子再开弹窗 —— 卡片上的可能是老的（运单管理刚改过还没刷到），
     拿老的开弹窗再存，会把别人刚改的盖回去 */
  const onEditConverted = (n: ArrivalNotice) => {
    const ticket = openGate.current.begin();
    return run(n.id, async () => {
      let detail: ConvertedNoticeDetail;
      try {
        detail = await fetchConvertedNoticeDetail(n.id);
      } catch (e) {
        if (!openGate.current.isCurrent(ticket)) return; // 作废了的那次失败也不报（不把 A 的错报在 B 的弹窗上，Codex 第 2 轮）
        throw e;
      }
      if (!openGate.current.isCurrent(ticket)) return; // 这期间又点了别的 / 开了别的弹窗：这次作废
      openEditor({ mode: "converted", item: detail.item, detail });
    });
  };

  const onCopyText = async (n: ArrivalNotice) => {
    const okCopy = await copyText(noticeText(n));
    say(okCopy ? "文案已复制，去微信 / LINE 粘贴发给客户" : "没复制上，请手动选中上面的文字复制", okCopy ? "success" : "error");
  };
  const onCopyImage = async (img: ArrivalNoticeImage) => {
    const okCopy = await copyImage(imgSrc(img));
    say(okCopy ? "图片已复制，去微信 / LINE 粘贴" : "这台设备不能直接复制图片，请点「保存」再发", okCopy ? "success" : "error");
  };
  const onSaveImage = (img: ArrivalNoticeImage) => run(img.id, async () => { await saveImage(imgSrc(img), img.fileName); });

  const onToggleNotified = (n: ArrivalNotice) => run(n.id, async () => {
    try {
      // G01：标「已通知」时带上页面上看到的唛头 —— 同事刚改了唛头的话后端 409，不把「已通知」记到新客户头上
      await setArrivalNoticeNotified(n.id, !n.notifiedAt, n.clientId);
    } catch (e) {
      void reloadLatest(); // 被挡多半是同事刚改过：刷出最新的再让他看
      throw e;
    }
    say(n.notifiedAt ? "已改回「未通知」" : "已标为「已通知客户」");
    await reloadLatest();
  });

  const onConvert = (n: ArrivalNotice, to: "formal" | "inbound") => {
    const ask = to === "formal"
      ? `把 ${n.trackingNo ?? "这票货"} 转成正式运单（状态「已入库」）？\n转完这条到货通知就只能看、不能改了。`
      : `把 ${n.trackingNo ?? "这票货"} 转成「待入库」运单？\n客户在「运单查询」里会看到「待入库」；资料补全后回这里点「转正式运单」。`;
    // F01：同一个国内单号客户报过预报单 —— 有预报单的货该走「预报单审核」，这里再转就多一张运单。不藏按钮（单号可能被别的客户用过、预报单也可能是废的），列清楚让员工自己确认
    const matches = n.prealertMatches ?? [];
    const matchList = matches.map((m) => `· ${prealertLabel(m)}`).join("\n");
    /* 待入库 → 正式用的是转待入库时建的那张运单，不会再多一张（后端 convert 的 if (ship) 分支）；
       多的那张转待入库时就有了 —— 跟卡片上那句同一个说法，别叫员工点「取消」（取消了多的照样在，这票货还卡在待入库）。修复第 1 轮 */
    const prealertAsk = !matches.length
      ? ""
      : to === "formal" && n.convertedTo === "inbound"
        ? `\n\n⚠️ 同一个国内单号，客户另外报过预报单：\n${matchList}\n转待入库时已经建过运单，现在可能有两张运单。转正式用的是同一张、不会再多建；转完请到「运单管理」核对，删掉多的那张。`
        : `\n\n⚠️ 同一个国内单号，客户报过预报单：\n${matchList}\n有预报单的货应该到「预报单审核」点「确认收货」，在这里转会多出一张运单。确定是两票不同的货才点确定。`;
    // F02：没通知就转，提醒一句（登记的人和通知的客服可以不是同一个人）
    const unnotified = n.notifiedAt ? "" : "\n\n注意：这票货还没标「已通知客户」。通知完记得回来点「标为已通知客户」。";
    if (!window.confirm(ask + prealertAsk + unnotified)) return;
    void run(n.id, async () => {
      try {
        await convertArrivalNotice(n.id, to, matches.map((m) => m.orderId));
      } catch (e) {
        void reloadLatest(); // 409（刚冒出一张没确认过的预报单 / 被同事改过）：刷出最新的，卡片上的提醒跟着出来
        throw e;
      }
      say(to === "formal" ? "已转成正式运单，「运单管理」里能看到" : "已转成待入库，资料补全后点「转正式运单」");
      await reloadLatest();
    });
  };

  const onDelete = (n: ArrivalNotice) => {
    if (!window.confirm(`删除这条到货通知${n.trackingNo ? `（${n.trackingNo}）` : ""}？照片一起删，删了找不回来。`)) return;
    void run(n.id, async () => {
      await deleteArrivalNotice(n.id);
      say("已删除");
      await reloadLatest();
    });
  };

  const counts = data?.counts;
  /* 屏上这份是不是别的条件的（2026-11-20 审查：刚换了仓 / 页签 / 搜索词，新的还没回来，或者没取到）：
     先变灰、点不了，免得在「深圳仓」底下点到广州的卡；页签 / 仓库按钮上的数字、分页也是上一个条件的，一起变灰（审查第 2 轮），
     分页点不了。变灰晚 0.25 秒才显出来（globals.css），回得快的不闪 */
  /* 搜索框里打了新的字、还没停手 0.3 秒（2026-12-25 Codex 审查第 1 轮）：原来这一会儿 keyword 还是上一个词，正文照旧摆着上一个词的卡片
     （能点）或「没有搜到「上一个词」」，连着打字能挂好几秒。现在框里的字一变就算「新的还没回来」：旧卡片变灰锁住，空的说「查询中」 */
  const typingPending = keywordInput.trim() !== keyword;
  const currentListKey = JSON.stringify([tab, keyword, page, warehouse]);
  const showingOther = data !== null && (typingPending || shownKeyRef.current !== currentListKey);
  /** 报错只在它那个条件下、没在打字时显示（换了条件 / 打了新字：新的在查，显示「查询中」，不拿上一个条件的报错压着） */
  const shownLoadError = loadError && loadErrorKey === listKey && !typingPending ? loadError : "";
  /** 屏上这份不能当真：条件换了没取到，或者存完挪走了一张卡还没刷新成（审查第 3 轮） */
  const stale = showingOther || (data !== null && outdatedAfter !== null);
  const whCounts = data?.warehouseCounts;
  const whCountsRef = useRef(whCounts);
  whCountsRef.current = whCounts;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  const pickWarehouse = (w: WarehouseView) => {
    // 再点一下正在看的仓（已经在第 1 页）：React 看值没变不会重拉。没取到 / 列表灰着的时候员工多半就这么点，得真去重拉一次
    if (w === warehouse && page === 1) { if (loadError || stale) void load(false); return; }
    setWarehouse(w);
    setPage(1);
    try { window.localStorage.setItem(LIST_WAREHOUSE_KEY, w); } catch { /* 记不住就算了，这次照样能看 */ }
  };
  /* 上线那几分钟新页面碰上老后端：老后端不认仓库参数、回的是全部，回包里也没有仓库数字。
     这时整排藏起来（看着像没分仓库的老样子），不能亮着「广州仓」底下列的却是全部仓 */
  const warehouseSupported = !data || Boolean(whCounts);
  /** 「其他」平时没有就不显示；有了、或者正看着它（记住的是它）才显示 */
  const warehouseButtons: WarehouseView[] = ["", ...WAREHOUSES.map((w) => w.id as ArrivalWarehouseFilter), ...((whCounts?.other ?? 0) > 0 || warehouse === "other" ? ["other" as const] : [])];

  /** 存完了，可它不在正看着的这个仓下面：说一句在哪，不然员工以为没存上 */
  const savedElsewhereNote = (warehouseId: string | null): string => {
    const viewing = warehouseRef.current;
    // 老后端（没回仓库数字）不按仓库筛：哪条都在这页，不用说
    if (!viewing || !whCountsRef.current) return "";
    const lands = warehouseViewOf(warehouseId);
    if (lands === viewing) return "";
    return `。这条在「${warehouseViewLabel(lands)}」下面，现在看的是「${warehouseViewLabel(viewing)}」，所以这里不显示`;
  };

  return (
    <div className={`an-page${stale ? " is-stale" : ""}`}>
      {warehouseSupported ? <div className="an-warehouses" role="group" aria-label="按仓库看">
        {warehouseButtons.map((w) => (
          <button
            key={w || "all"}
            type="button"
            aria-pressed={warehouse === w}
            className={`an-wh${warehouse === w ? " is-active" : ""}`}
            title={w === "other" ? "没选仓库的，或者仓库不在这几个里的" : undefined}
            onClick={() => pickWarehouse(w)}
          >
            {warehouseViewLabel(w)}
            {whCounts ? <span className="an-wh-count">{whCounts[w || "all"]}</span> : null}
          </button>
        ))}
      </div> : null}
      <div className="an-toolbar">
        <div className="an-tabs" role="tablist" aria-label="到货通知分类">
          {TAB_LABELS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              className={`an-tab${tab === t.key ? " is-active" : ""}`}
              onClick={() => { setTab(t.key); setPage(1); }}
            >
              {t.label}
              {counts ? <span className="an-tab-count">{counts[t.key]}</span> : null}
            </button>
          ))}
        </div>
        <div className="an-toolbar-right">
          <input
            className="an-search"
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            placeholder="搜唛头 / 运单号 / 国内单号 / 品名"
            aria-label="搜索到货通知"
          />
          <button type="button" className="an-btn an-btn-primary" onClick={() => openEditor({ mode: "new" })}>＋ 登记到货</button>
        </div>
      </div>

      {shownLoadError ? (
        <p role="alert" className="an-error">
          列表没取到：{shownLoadError}{" "}
          <button type="button" className="an-link" onClick={() => void load(false)}>重试</button>
        </p>
      ) : null}

      {loading && !data ? <p className="an-muted an-pad">加载中…</p> : null}
      {/* 上一个条件本来就是空的：等新的那会儿正文什么都没有，说一句（晚 0.25 秒才出来，回得快就看不到）；没取到时上面有报错，不说 */}
      {data && data.items.length === 0 && stale && !shownLoadError ? (
        // 在搜（框里有字 / 刚打了字）：带动画的「查询中」（2026-12-25 老板）；换仓 / 换页签照旧「正在加载…」
        typingPending || keyword ? <SearchingState variant="inline" className="an-muted an-pad" /> : <p className="an-muted an-pad an-late">正在加载…</p>
      ) : null}
      {data && data.items.length === 0 && !stale ? (
        <div className="an-empty">
          {(warehouse && warehouseSupported ? `${warehouseViewLabel(warehouse)}：` : "") + (keyword ? `没有搜到「${keyword}」` : tab === "todo" ? "没有要通知的到货。新到的货点右上角「登记到货」。" : "这里还没有记录。")}
        </div>
      ) : null}

      <div className={`an-list${stale ? " is-stale" : ""}`} aria-busy={stale || undefined} inert={stale || undefined}>
        {data?.items.map((n) => (
          <NoticeCard
            key={n.id}
            n={n}
            busy={busyIds.has(n.id)}
            busyIds={busyIds}
            onCopyText={() => void onCopyText(n)}
            onCopyImage={(img) => void onCopyImage(img)}
            onSaveImage={(img) => void onSaveImage(img)}
            onPreview={(img) => setPreview({ src: imgSrc(img), alt: img.fileName })}
            onToggleNotified={() => void onToggleNotified(n)}
            onEdit={() => (n.convertedTo === "formal" ? void onEditConverted(n) : openEditor({ mode: "edit", item: n }))}
            onViewSnapshots={() => { snapSeqRef.current += 1; setSnapView({ seq: snapSeqRef.current, notice: n }); }}
            onConvert={(to) => onConvert(n, to)}
            onDelete={() => onDelete(n)}
          />
        ))}
      </div>

      {data && data.total > PAGE_SIZE ? (
        <div className={`an-pager${stale ? " is-stale" : ""}`} inert={stale || undefined}>
          <button type="button" className="an-btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>上一页</button>
          <span>第 {page} / {totalPages} 页，共 {data.total} 条</span>
          <button type="button" className="an-btn" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>下一页</button>
        </div>
      ) : null}

      {editor ? (
        <NoticeEditor
          // 加前缀：同一层还有 <Toast key={toast.seq}>，两个都是从 1 数起的数字，撞上同一个 key 时
          // React 会认错元素，存完 / 点 ✕ 弹窗关不掉、卡在「保存中…」（10-08 实点：两边都数到 7 时撞上）
          key={`editor-${editor.seq}`}
          editor={editor}
          // 未确认接口支持仓库筛选（例如滚动发布中），不要把隐藏的筛选偏好当作登记默认值。
          viewingWarehouse={whCounts ? warehouse : ""}
          clients={clients}
          bannedClients={bannedClients}
          clientsFailed={clientsFailed}
          onClose={() => closeEditor(editor.seq)}
          onSaved={(message, warehouseId) => {
            closeEditor(editor.seq);
            // undefined = 说不准现在在哪个仓（超管改已转运单、卡片没刷新成）：不说具体哪个仓，但当成可能挪走了
            const unsure = warehouseId === undefined;
            const note = unsure ? "" : savedElsewhereNote(warehouseId);
            say(message + note);
            if (note || unsure) {
              // 改的是列表里那张卡、挪走了（或说不准）：它还列着，先把屏上这份作废（变灰锁住），再大声刷新；刷成了恢复，刷不成报错 + 一直锁着。
              // 新登记的本来就不在屏上，屏上这份照样有效：只大声刷新、不锁（审查第 5 轮 dsh）
              if (editor.mode !== "new") markOutdated();
              void reloadLatestLoud();
            } else void reloadLatest();
          }}
          onChanged={reloadLatest}
        />
      ) : null}

      {snapView ? (
        <SnapshotModal
          // 加前缀，同上面 editor 那条：同一层还有别的按数字给 key 的元素
          key={`snap-${snapView.seq}`}
          // 比的「现在」由弹窗自己跟原样一起读（后端同一个请求现读），不拿列表里的卡片（审查第 1 轮 Codex）
          notice={snapView.notice}
          onClose={() => { const seq = snapView.seq; setSnapView((v) => (v && v.seq === seq ? null : v)); }}
        />
      ) : null}

      {preview ? (
        <div className="an-preview" role="dialog" aria-label="照片大图" onClick={() => setPreview(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={preview.src} alt={preview.alt} />
        </div>
      ) : null}

      <Toast key={toast.seq} open={toast.message.length > 0} message={toast.message} tone={toast.tone} />
    </div>
  );
}

function NoticeCard(props: {
  n: ArrivalNotice;
  busy: boolean;
  /** 照片「保存」按钮看自己那张在不在里面 */
  busyIds: ReadonlySet<string>;
  onCopyText: () => void;
  onCopyImage: (img: ArrivalNoticeImage) => void;
  onSaveImage: (img: ArrivalNoticeImage) => void;
  onPreview: (img: ArrivalNoticeImage) => void;
  onToggleNotified: () => void;
  onEdit: () => void;
  onConvert: (to: "formal" | "inbound") => void;
  onDelete: () => void;
  /** 「看转运单时的原样」（2026-10-19） */
  onViewSnapshots: () => void;
}) {
  const { n, busy } = props;
  const snapshotCount = n.snapshotCount ?? 0;
  const text = useMemo(() => noticeText(n), [n]);
  const products = useMemo(() => noticeProductsOf(n), [n]);
  const missing = missingForFormal(n);
  const formal = n.convertedTo === "formal";
  const inbound = n.convertedTo === "inbound";
  const mode = n.transportMode === "sea" ? "海运" : n.transportMode === "land" ? "陆运" : "";
  // F06：转出去的运单按 id 查轨迹（号在「运单管理」可能改过；卡片上的 trackingNo 后端已经给的是运单现在的号）
  const trackShipmentId = formal || inbound ? n.shipmentId : null;
  // F01：同一个国内单号客户报过预报单（老后端不回 = 没有）
  const prealerts = n.prealertMatches ?? [];
  // 品名 / 货型 / 国内单号按款写在下面的产品列表里（2026-10-09 多款），这里只放整票的
  const meta: Array<[string, string]> = [
    ["运单号", n.trackingNo ?? ""],
    ["总重量", n.weightKg !== null ? `${n.weightKg} kg` : ""],
    ["总体积", n.volumeM3 !== null ? `${n.volumeM3} m³` : ""],
    ["运输方式", mode],
    ["到仓日期", n.arrivedAt ?? ""],
  ];

  return (
    <article className={`an-card${formal ? " is-done" : ""}`} aria-busy={busy}>
      <header className="an-card-head">
        <div className="an-card-title">
          <strong>{n.clientId ?? "唛头未填"}</strong>
          <span>{n.warehouseId ? (WAREHOUSE_ZH[n.warehouseId] ?? n.warehouseId) : "仓库未选"}</span>
          <span>{packageCountLabel(products)}{products.length >= 2 ? ` · ${products.length} 款` : ""}</span>
        </div>
        <div className="an-chips">
          {n.notifiedAt
            // 谁通知的只有超管看得到（后端给员工不带名字，老板 2026-09-15 定的）
            ? <span className="an-chip an-chip-ok">已通知 · {[n.notifiedByName, shortTime(n.notifiedAt)].filter(Boolean).join(" ")}</span>
            : <span className="an-chip an-chip-warn">未通知</span>}
          {formal ? <span className="an-chip an-chip-ok">已转运单{n.shipmentStatus && n.shipmentStatus !== "inWarehouseCN" ? ` · ${shipmentStatusZh(n.shipmentStatus)}` : ""}</span> : null}
          {inbound ? <span className="an-chip an-chip-warn">待入库</span> : null}
          {n.shipmentGone ? <span className="an-chip an-chip-bad">原来转的运单已被删除，可以重新转</span> : null}
        </div>
      </header>

      <div className="an-card-body">
        <div className="an-text">
          <pre className="an-text-box">{text}</pre>
          <button type="button" className="an-btn an-btn-primary" onClick={props.onCopyText}>复制文案</button>
        </div>
        <div className="an-photos">
          {n.images.length === 0 ? <span className="an-muted">没有照片{formal ? "" : "（点「修改」可以加）"}</span> : null}
          {n.images.map((img) => (
            <figure key={img.id} className="an-photo">
              {/* G03：小方块用小图、滚到了再下（一页 30 条，每条最多 20 张）；点开大图用原图 */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={thumbSrc(img)} alt={img.fileName} loading="lazy" decoding="async" onClick={() => props.onPreview(img)} />
              <figcaption>
                <button type="button" className="an-link" onClick={() => props.onCopyImage(img)}>复制</button>
                <button type="button" className="an-link" disabled={props.busyIds.has(img.id)} onClick={() => props.onSaveImage(img)}>保存</button>
              </figcaption>
            </figure>
          ))}
        </div>
      </div>

      {products.length > 0 ? (
        <ol className="an-products" aria-label="产品明细">
          {products.map((p, i) => <li key={i}>{productLine(p)}</li>)}
        </ol>
      ) : <p className="an-products-empty">产品未登记（品名、件数都没填）</p>}
      <dl className="an-meta">
        {meta.map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd className={v ? "" : "is-empty"}>{v || "未填"}</dd></div>
        ))}
      </dl>
      {n.remark ? <p className="an-remark">备注（内部看，不进文案）：{n.remark}</p> : null}
      {prealerts.length > 0 ? (
        <p className="an-missing">
          {formal || inbound
            ? `客户另外报过预报单 ${prealerts.map(prealertLabel).join("；")}：现在可能有两张运单，核对后到「运单管理」删掉多的`
            : `客户报过预报单 ${prealerts.map(prealertLabel).join("；")}。有预报单的货请到「预报单审核」点「确认收货」，不要在这里转运单，不然会多一张运单`}
        </p>
      ) : null}
      {!formal && missing.length > 0 ? (
        <p className="an-missing">转正式运单还缺：{missing.join("、")}{inbound || missing.includes("运单号") || missing.includes("唛头") ? "" : "（可以先转待入库）"}</p>
      ) : null}

      <footer className="an-actions">
        <span className="an-who">{n.createdByName ? `${n.createdByName} ` : ""}登记于 {shortTime(n.createdAt)}</span>
        <button type="button" className="an-btn" disabled={busy} onClick={props.onToggleNotified}>{n.notifiedAt ? "改回未通知" : "标为已通知客户"}</button>
        {/* 已转正式运单：后端给 canEditConverted 才有「修改」，改的是那张运单（2026-10-16 只给超管；2026-10-19 员工也能改运单了，后端一起给） */}
        {!formal || n.canEditConverted ? <button type="button" className="an-btn" disabled={busy} onClick={props.onEdit}>修改</button> : null}
        {!formal ? <button type="button" className="an-btn an-btn-go" disabled={busy} onClick={() => props.onConvert("formal")}>转正式运单</button> : null}
        {!formal && !inbound ? <button type="button" className="an-btn" disabled={busy} onClick={() => props.onConvert("inbound")}>转待入库</button> : null}
        {trackShipmentId ? (
          <button type="button" className="an-btn" onClick={() => openShipmentTrack({ shipmentId: trackShipmentId })}>物流轨迹</button>
        ) : null}
        {/* 转正式运单那一刻存的原样（2026-10-19 老板选 B）：存过就给看（运单被删、回到「没转」的也给看以前那份）；
            已转正式、但没存过的是上线前转的，照实说 */}
        {snapshotCount > 0 ? (
          <button type="button" className="an-btn" onClick={props.onViewSnapshots}>看转运单时的原样{snapshotCount > 1 ? `（${snapshotCount} 份）` : ""}</button>
        ) : formal ? <span className="an-muted">上线前转的，没存原样</span> : null}
        {!formal && !inbound ? <button type="button" className="an-btn an-btn-danger" disabled={busy} onClick={props.onDelete}>删除</button> : null}
      </footer>
    </article>
  );
}

function NoticeEditor(props: {
  editor: Editor;
  /** 列表正看着哪个仓：新登记的仓库先填它（看全部 / 其他时填上次登记选的） */
  viewingWarehouse: WarehouseView;
  clients: MarkOption[];
  bannedClients: ReadonlySet<string>;
  clientsFailed: boolean;
  onClose: () => void;
  /** warehouseId：存完以后这条在哪个仓（列表正看着别的仓时，父页面要说一句「在 X 仓下面」）；undefined = 说不准（父页面不点名，但当成可能挪走了） */
  onSaved: (message: string, warehouseId: string | null | undefined) => void;
  /** 修改时当场删了照片：列表跟着刷新 */
  onChanged: () => void | Promise<unknown>;
}) {
  const editing = props.editor.mode === "edit" || props.editor.mode === "converted" ? props.editor.item : null;
  /** 超管改已转正式运单的那条（2026-10-16）：草稿是运单现在的样子，保存走超管「运单管理」改单那条路 */
  const converted = props.editor.mode === "converted" ? props.editor.detail : null;
  const initialDraft = (): ArrivalNoticeDraft => (converted ? convertedDraftOf(converted) : editing ? draftOf(editing) : emptyDraft(props.viewingWarehouse));
  const [draft, setDraft] = useState<ArrivalNoticeDraft>(initialDraft);
  /** 新登记存过一次之后就有 id 了：照片没传完再点「保存」是接着传，不能再登记出一条新的 */
  const [savedId, setSavedId] = useState<string | null>(editing?.id ?? null);
  /** 库里那份（打开时 / 每次存上以后）：保存时一起传，后端比一下有没有人在这期间改过 */
  const [base, setBase] = useState<ArrivalNoticeDraft | null>(() => (editing ? initialDraft() : null));
  const [images, setImages] = useState<ArrivalNoticeImage[]>(editing?.images ?? []);
  /** 库里这条现在算不算「已通知」（存上以后跟着接口回来的那份走）—— G01 换唛头提醒用 */
  const [notifiedAt, setNotifiedAt] = useState<string | null>(editing?.notifiedAt ?? null);
  /** 选照片超过上限时，哪几张没加进框（F14） */
  const [pickNote, setPickNote] = useState("");
  const [queued, setQueued] = useState<Array<{ file: File; url: string }>>([]);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const queuedRef = useRef(queued);
  queuedRef.current = queued;
  /** 弹窗关了 / 正在关：后面的照片不再传，也不再回调父页面的 onSaved（F05） */
  const cancelledRef = useRef(false);
  /** 资料存上那一刻要跟员工说、但照片没传完被截住的话（G01 那句）。弹窗每开一次换一个实例（key=editor-seq），不会带到下一次 */
  const savedNoteRef = useRef("");

  // 关掉弹窗时：叫停还在传的照片；把还没传的预览图放掉（移除 / 传完的那一张当场放）
  useEffect(() => {
    cancelledRef.current = false; // StrictMode 开发模式会先卸再装，装回来复位（否则 next dev 下照片永远不传、卡在保存中）
    return () => {
      cancelledRef.current = true;
      queuedRef.current.forEach((q) => URL.revokeObjectURL(q.url));
    };
  }, []);

  const set = <K extends keyof ArrivalNoticeDraft>(k: K, v: ArrivalNoticeDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  /* 产品行（2026-10-09 多款）：按 key 改那一款；加一款（最多 MAX_NOTICE_PRODUCTS 款）；删一款（至少留一款） */
  const setProduct = <K extends Exclude<keyof DraftProduct, "key">>(key: string, k: K, v: DraftProduct[K]) =>
    setDraft((d) => ({ ...d, products: d.products.map((p) => (p.key === key ? { ...p, [k]: v } : p)) }));
  const addProduct = () => setDraft((d) => (d.products.length >= MAX_NOTICE_PRODUCTS ? d : { ...d, products: [...d.products, emptyProduct()] }));
  const removeProduct = (p: DraftProduct, index: number) => {
    // 填过东西的那款删前问一句（手机上点错就没了）；空白的直接删
    if (!isBlankNoticeProduct(p) && !window.confirm(`删除第 ${index + 1} 款${p.itemName.trim() ? `（${p.itemName.trim()}）` : ""}？`)) return;
    setDraft((d) => (d.products.length <= 1 ? d : { ...d, products: d.products.filter((x) => x.key !== p.key) }));
  };

  /* 总重量 / 总体积跟「创建订单」一样（modules/orders/auto-totals.ts，同 staff/page.tsx 那段）：
     产品行算得出就用产品行的、框只读（后端保存时也按产品行重算，手改了也不认）；
     算不出就只清掉「上一次自动填的」，人手填的不动。 */
  const autoTotalsRef = useRef<AutoTotalsMemory>({ volumeM3: null, weightKg: null });
  const { volStr, wtStr } = useMemo(() => {
    const totals = noticeProductTotals(draft.products);
    return { volStr: totals.volumeM3 === null ? null : totals.volumeM3.toFixed(3), wtStr: totals.weightKg === null ? null : totals.weightKg.toFixed(2) };
  }, [draft.products]);
  useEffect(() => {
    // 已转正式运单：总数按「运单管理」那套裁决（converted-edit.ts 的 convertedTotals），这里不自动改框里的数
    if (converted) return;
    const auto = autoTotalsRef.current;
    setDraft((d) => {
      const next = nextAutoTotals({ volumeM3: d.volumeM3, weightKg: d.weightKg }, auto, volStr, wtStr);
      autoTotalsRef.current = next.memory;
      return next.volumeM3 === d.volumeM3 && next.weightKg === d.weightKg ? d : { ...d, volumeM3: next.volumeM3, weightKg: next.weightKg };
    });
  }, [volStr, wtStr, converted]);
  /* 只有几款填了单箱重 / 长宽高时，合计只算了填了的那几款（同「创建订单」）：点名没算进去的是第几款。
     只看有件数的款（没件数的款本来就算不进去，合计行会写「件数没填全」） */
  const productHints = useMemo(() => {
    const rows = draft.products
      .map((p, i) => ({ p, no: i + 1 }))
      .filter(({ p }) => !isBlankNoticeProduct(p) && Number(p.packageCount) > 0);
    const hasWt = ({ p }: { p: DraftProduct }) => Number(p.weightKg) > 0;
    const hasDims = ({ p }: { p: DraftProduct }) => Number(p.lengthCm) > 0 && Number(p.widthCm) > 0 && Number(p.heightCm) > 0;
    const out: string[] = [];
    const noWt = rows.filter((r) => !hasWt(r));
    if (wtStr !== null && noWt.length > 0) out.push(`第 ${noWt.map((r) => r.no).join("、")} 款没填单箱重，总重量只算了其余几款`);
    const noDims = rows.filter((r) => !hasDims(r));
    if (volStr !== null && noDims.length > 0) out.push(`第 ${noDims.map((r) => r.no).join("、")} 款没填齐长宽高，总体积只算了其余几款`);
    return out;
  }, [draft.products, wtStr, volStr]);
  /** 已转正式运单：总重量 / 总体积最后存多少、听谁的（同超管「运单管理」编辑弹窗的说明） */
  const convertedNotes = useMemo(() => (converted ? convertedTotals(draft).notes : []), [converted, draft]);
  /** 产品区下面那行合计：「合计：2 款，17 件」（空白的那款不算） */
  const productSummary = useMemo(() => {
    const filled = draft.products.filter((p) => !isBlankNoticeProduct(p));
    if (filled.length === 0) return "还没填产品";
    const total = noticeProductTotals(filled).packageCount;
    return `合计：${filled.length} 款，${total !== null ? `${total} 件` : "件数没填全"}`;
  }, [draft.products]);
  /* 封禁的唛头（2026-10-17）：系统里有，只是不进下拉，所以不算「没有这个唛头」，另外提示：
     换成它 → 存不上；原来就是它、这条还没转运单 → 存得上、转不了；原来就是它、已经转了（待入库 / 正式）→ 已有的单照常，不提示 */
  /* ⚠️ 一字不差才算（不去首尾空格）：到货通知保存时唛头原样发、后端原样查（arrival-notices/routes.ts readNoticeFields / assertClient），
     去了空格再认的话，打「 XHH6698 」页面说「账号已封禁」、后端却回「唛头不存在」，两边打架（Codex / dsh 第 7、8 轮）。
     带空格的就走下面「系统里没有这个唛头」，跟后端一致。
     ⚠️ 只有超管改已转正式那条（converted）例外：那条保存走超管改单（buildAdminOrderPatch 去首尾空格再比、再发，后端也去），
     页面也得去了再认，不然打「 B 」页面说「没有这个唛头」、存上去却是 B（dsh 第 9 轮）—— 怎么认跟着「保存时怎么发」走 */
  const markAsSaved = (v: string) => (converted ? v.trim() : v);
  const draftMark = markAsSaved(draft.clientId);
  const clientBanned = draftMark !== "" && props.bannedClients.has(draftMark);
  const bannedNote = !clientBanned ? null
    : draftMark !== markAsSaved(base?.clientId ?? "") ? BANNED_MARK_HINT
    : !editing?.convertedTo ? "账号已封禁，这条转不了运单" : null;
  /* 名单没拿到（接口失败 / 还没回来）时不说「没有这个唛头」。⚠️ 要连封禁的一起算：客户全被封了时下拉是空的，但名单是拿到了的（Codex 审查） */
  const clientListEmpty = props.clients.length === 0 && props.bannedClients.size === 0;
  const clientKnown = !draftMark || clientListEmpty || clientBanned || props.clients.some((c) => c.id === draftMark);
  /* F15：唛头下拉不截断（原来 .slice(0, 50)）—— MarkPicker 用 filterMarkOptions，空查询给全部 */
  /* G01：这条已标「已通知客户」、又把原来的唛头换成别的（或清空）—— 新唛头的客户其实没被通知过，保存时后端会改回「未通知」。
     原来没唛头、这次补上的后端不动，这里也不提醒（R8），不然页面说「会改回未通知」结果没改 */
  const savedClient = base ? (base.clientId.trim() === "" ? null : markAsSaved(base.clientId)) : null;
  const draftClient = draft.clientId.trim() === "" ? null : draftMark;
  const clientChangedAfterNotify = Boolean(editing && notifiedAt && savedClient !== null && draftClient !== savedClient);
  const slotsLeft = photoSlotsLeft(images.length, queued.length);

  const addFiles = (files: FileList | null) => {
    if (!files) return;
    // F14：一条最多 MAX_NOTICE_IMAGES 张；修复第 1 轮：HEIC（电脑浏览器显示不了）、认不出的文件也不加。
    // 没加的都写进提示、列出文件名（教训 19：不许静默丢），规则在 pickPhotos
    const { take, note } = pickPhotos(Array.from(files), photoSlotsLeft(images.length, queuedRef.current.length));
    setPickNote(note);
    setQueued((q) => [...q, ...take.map((file) => ({ file, url: URL.createObjectURL(file) }))]);
    if (fileRef.current) fileRef.current.value = "";
  };
  const unqueue = (url: string) => {
    URL.revokeObjectURL(url);
    setQueued((list) => list.filter((q) => q.url !== url));
  };

  const removeExisting = async (img: ArrivalNoticeImage) => {
    if (!window.confirm("删除这张照片？")) return;
    try {
      const r = await deleteArrivalNoticeImage(img.id);
      setImages(r.item.images);
      props.onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "照片没删掉");
    }
  };

  /**
   * 已转正式运单（超管，2026-10-16）：
   * 1. 先重读运单现在的样子，跟打开弹窗时的比 —— 这期间有人在「运单管理」或这里改过就不存（防把别人刚改的盖掉）；
   * 2. 走超管「运单管理」改单那条路（/admin/orders/update，同一套闸），只发改过的项；
   * 3. 这张卡片对齐成运单现在的样子、存备注（converted-refresh）。第 3 步失败时运单已经改好了，照实说。
   */
  const submitConverted = async (detail: ConvertedNoticeDetail) => {
    setError("");
    if (detail.blockedReason) { setError(detail.blockedReason); return; }
    const issue = convertedDraftIssue(draft);
    if (issue) { setError(issue); return; }
    if (!base) return;
    setSaving(true);
    try {
      const fresh = await fetchConvertedNoticeDetail(detail.item.id);
      if (fresh.blockedReason) throw new Error(fresh.blockedReason);
      if (!sameConvertedDraft(base, convertedDraftOf(fresh))) {
        throw new Error("这票刚刚被别人改过（「运单管理」里或别的同事），你这次没有保存。请点「取消」关掉，重新点「修改」看最新的再改");
      }
      // 自己改了备注、同事这期间也改了备注：不存（没改备注就不管别人改没改）
      if (remarkChanged(base, draft) && (fresh.item.remark ?? "").trim() !== base.remark.trim()) {
        throw new Error("这条的备注刚刚被别人改过，你这次没有保存。请点「取消」关掉，重新点「修改」看最新的再改");
      }
      // 带上刚重读到的订单版本：后端锁住订单后再核一遍（这里重读到发请求之间还有空档）
      const { patch, changed } = buildAdminOrderPatch(fresh.shipmentId, base, draft, fresh.orderUpdatedAt);
      // cargoPerRow: true —— 告诉后端「这个页面每款各选各的货型」（见 updateAdminOrder 的说明）。buildAdminOrderPatch 已经带了，这里再写一遍是让类型盯着（请求类型里它是必填）
      if (changed) await updateAdminOrder({ ...patch, cargoPerRow: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "没保存上");
      // 同 submit：被挡多半是别人刚改过，刷一下列表，关掉重开拿到的才是最新的（最多等 5 秒）
      try { await Promise.race([props.onChanged(), new Promise((r) => window.setTimeout(r, 5000))]); } catch { /* 刷新失败就算了 */ }
      setSaving(false);
      return;
    }
    let message = "已保存，那张运单也改好了";
    /** 卡片按到货通知自己存的仓库分：刷新成功就是新的。没刷新成也不能断定还在原来那个仓 —— 改单接口自己会把到货通知
        跟着运单对齐一遍（admin/routes.ts → syncConvertedNoticesFromShipments，仓库也跟着改，审查第 2 轮 Codex），
        可那一步失败只记日志、改单照样成功（审查第 3 轮 Codex），所以也不能断定在改成的仓：这次改了仓就说不准（undefined），
        父页面不点名、把列表作废再大声刷新；没改仓按原来的 */
    let landsIn: string | null | undefined = editing?.warehouseId ?? null;
    try {
      const { item } = await refreshConvertedNotice(detail.item.id, remarkChanged(base, draft) ? { value: draft.remark, expected: base.remark } : undefined);
      landsIn = item.warehouseId;
      // G01：换了唛头，原来那次「已通知」通知的是旧客户 —— 按接口真回来的说
      if (clientChangedAfterNotify && !item.notifiedAt) message += `。${CLIENT_CHANGED_NOTE}`;
    } catch (e) {
      message = `运单已经改好了，但到货通知这张卡片没刷新成新的（${e instanceof Error ? e.message : "刷新失败"}），点一下刷新再看`;
      if (draft.warehouseId !== base.warehouseId) landsIn = undefined;
    }
    if (cancelledRef.current) { void props.onChanged(); return; }
    props.onSaved(message, landsIn);
  };

  const submit = async () => {
    if (converted) { await submitConverted(converted); return; }
    setError("");
    setSaving(true);
    let id = savedId;
    let existingCount = images.length;
    let landsIn: string | null = draft.warehouseId || null;
    let doneMessage = editing ? "已保存" : "已登记，可以复制文案通知客户了";
    try {
      const { item } = await saveArrivalNotice(id, draft, base);
      id = item.id;
      landsIn = item.warehouseId;
      existingCount = item.images.length;
      // G01：换了唛头、后端把「已通知」改回去了 —— 按接口真回来的说，不按自己猜的
      // 记进 savedNoteRef：照片没传完、再点保存时 base 已是新唛头、notifiedAt 已是 null，第二次算不出来，不记就丢了（10-08 修复审查）
      if (clientChangedAfterNotify && !item.notifiedAt) savedNoteRef.current = CLIENT_CHANGED_NOTE;
      else if (item.notifiedAt) savedNoteRef.current = ""; // 中间又被标了「已通知」：那句不成立了
      if (savedNoteRef.current) doneMessage = `已保存。${savedNoteRef.current}`;
      setNotifiedAt(item.notifiedAt);
      // F01：同一个国内单号客户报过预报单，存完就提醒（卡片上也会一直挂着）
      const matches = item.prealertMatches ?? [];
      if (matches.length) {
        doneMessage += item.convertedTo
          ? `。注意：客户另外报过预报单 ${matches.map(prealertLabel).join("；")}，现在可能有两张运单，核对后到「运单管理」删掉多的`
          : `。注意：客户报过预报单 ${matches.map(prealertLabel).join("；")}，有预报单的货请到「预报单审核」点「确认收货」，不要在这里转运单`;
      }
      setSavedId(item.id);
      // 存上了：库里现在就是这份。照片没传完再点「保存」时拿它比，不会把自己刚存的当成别人改的
      setBase(draftOf(item));
      setImages(item.images);
      if (draft.warehouseId) {
        try { window.localStorage.setItem(LAST_WAREHOUSE_KEY, draft.warehouseId); } catch { /* 记不住就算了 */ }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "没保存上");
      /* 没存上（比如被同事抢先改了）：列表马上刷一次，关掉重开「修改」拿到的才是最新的。
         不刷的话，自动刷新没赶上（页面在后台时推送是断开的）列表还是旧的，重开还是旧的、再存又被挡，转圈出不去（10-06 实点发现）。
         **等刷完**再放开按钮（「取消」在保存中是灰的）：不等的话网慢时点「取消」马上重开，拿到的还是旧的（Codex 第二轮 S2） */
      // 最多等 5 秒：网慢 / 请求卡住时别让「取消」一直灰着（右上角 ✕ 本来就一直能点）—— dsh 第三轮 A
      try { await Promise.race([props.onChanged(), new Promise((r) => window.setTimeout(r, 5000))]); } catch { /* 刷新失败就算了，上面的提示照旧 */ }
      setSaving(false);
      return;
    }
    // 保存途中点了 ✕ 关掉：资料存上了，只刷新列表；不再传照片、不回调 onSaved（F05）
    if (cancelledRef.current) { void props.onChanged(); return; }
    const noticeId = id;
    const todo = [...queuedRef.current];
    const r = await uploadQueuedPhotos({
      items: todo,
      existingCount,
      isCancelled: () => cancelledRef.current,
      onProgress: (i, total) => setProgress(`正在传照片 ${i + 1} / ${total}…`),
      upload: async (q) => {
        const img = await compressImageForUpload(q.file);
        const thumb = await makeThumb(img); // G03：画不出来就是 null，照样传原图
        if (cancelledRef.current) return "cancelled"; // 压缩完发现弹窗关了：这张不发
        const res = await uploadArrivalNoticeImage(noticeId, img, thumb);
        setImages(res.item.images);
        unqueue(q.url);
        return { count: res.item.images.length };
      },
    });
    setProgress("");
    if (r.cancelled || cancelledRef.current) { void props.onChanged(); return; }
    if (r.limitReached) {
      setError(photoFailMessage(r, savedNoteRef.current));
      setSaving(false);
      void props.onChanged();
      return;
    }
    if (r.failed > 0) {
      // 资料已经存上了；没传上的照片还留在框里，再点「保存」接着传（不会多登记一条）
      setError(photoFailMessage(r, savedNoteRef.current));
      setSaving(false);
      void props.onChanged();
      return;
    }
    props.onSaved(doneMessage, landsIn);
  };

  /**
   * 关弹窗前问一句。返回 false = 不关。
   * - 没在保存、框里有待传照片：那几张只在这个弹窗里，关了就没了（dsh 审查 S2）。
   * - 正在保存 / 传照片：原来也说「关掉就没了」，其实照片在后台接着传完、传完还关掉下一个弹窗（F05）。
   *   现在确定关掉就叫停：已经存上的留着，正在传的那一张可能也会传上，其余的不再传。
   */
  const confirmClose = () => {
    const left = queuedRef.current.length;
    if (saving) {
      const ok = window.confirm(left > 0
        ? `正在保存 / 传照片，还有 ${left} 张没传完。\n现在关掉：已经存上的资料和照片会留着，正在传的这一张可能也会传上，其余的不再传。确定关掉吗？`
        : "正在保存。现在关掉的话，这次可能已经存上了（关掉后在列表里看一眼）。确定关掉吗？");
      if (ok) cancelledRef.current = true;
      return ok;
    }
    return left === 0 || window.confirm(`还有 ${left} 张照片没传上，关掉就没了。确定关掉吗？`);
  };
  const close = () => {
    if (savedId && !editing) props.onChanged();
    props.onClose();
  };

  return (
    <DetailModal title={editing ? "修改到货通知" : "登记到货"} subtitle={editing?.trackingNo ?? null} onClose={close} confirmClose={confirmClose} closeOnEsc={false}>
      {editing?.convertedTo === "inbound" ? (
        <p className="an-note">这票货已经转成「待入库」运单，这里保存会同步改那张运单；资料齐了回列表点「转正式运单」。</p>
      ) : null}
      {converted ? (
        <p className="an-note">这票已经转成正式运单。下面是那张运单现在的内容，保存就是改这张运单（跟「运单管理」点「编辑」同样的规矩），这张卡片也会跟着变成新的。照片请到「运单管理」那张运单里改。</p>
      ) : null}
      {converted?.blockedReason ? <p role="alert" className="an-error">{converted.blockedReason}</p> : null}
      {/* 保存 / 传照片期间整张表锁住（修复第 2 轮）：保存发出去的是点「保存」那一刻的资料，传照片那几十秒里再改的字
          不会存上，传完照样关窗说「已保存」—— 改了等于白改、还没人知道。跟「加照片」「移除」一样，保存中不让动 */}
      <div className="an-form">
        {/* 不用 <label> 包：label 里点下拉的某一行，浏览器会把点击转给输入框，刚选完下拉又弹开 */}
        <div className="an-field">
          <span>唛头</span>
          <MarkPicker disabled={saving} value={draft.clientId} onChange={(v) => set("clientId", v)} options={withCurrentMark(props.clients, base?.clientId)} loadFailed={props.clientsFailed} placeholder="输入唛头搜索" />
          {!clientKnown ? <small className="an-warn">系统里没有这个唛头，要选下拉里已有的</small> : null}
          {bannedNote ? <small className="an-warn">{bannedNote}</small> : null}
          {clientChangedAfterNotify ? <small className="an-warn">这条已标「已通知客户」（通知的是 {savedClient}）。换了唛头，保存后会改回「未通知」，记得通知新客户</small> : null}
        </div>
        <label>
          <span>运单号</span>
          <input disabled={saving} value={draft.trackingNo} onChange={(e) => set("trackingNo", e.target.value)} placeholder="转运单时必须有" />
        </label>
        <div className="an-form-wide an-prods">
          {draft.products.map((p, i) => (
            <div key={p.key} className="an-prod" role="group" aria-label={`第 ${i + 1} 款`}>
              <div className="an-prod-head">
                <strong>第 {i + 1} 款</strong>
                {/* 只剩一款时不给删（至少一款） */}
                {draft.products.length > 1 ? (
                  <button type="button" className="an-link an-link-danger" disabled={saving} onClick={() => removeProduct(p, i)}>删除这一款</button>
                ) : null}
              </div>
              <div className="an-prod-main">
                <label className="an-prod-wide">
                  <span>品名</span>
                  <input disabled={saving} value={p.itemName} onChange={(e) => setProduct(p.key, "itemName", e.target.value)} />
                </label>
                <label>
                  <span>件数</span>
                  <input disabled={saving} value={p.packageCount} onChange={(e) => setProduct(p.key, "packageCount", e.target.value)} inputMode="numeric" />
                </label>
                <label>
                  <span>货型</span>
                  <select disabled={saving} value={p.cargoType} onChange={(e) => setProduct(p.key, "cargoType", cargoTypeOf(e.target.value))}>
                    {CARGO_TYPES.map((c) => <option key={c} value={c}>{CARGO_TYPE_ZH[c]}</option>)}
                  </select>
                </label>
                <label className="an-prod-wide">
                  <span>国内快递单号</span>
                  {/* 已转正式运单（2026-12-28 老板发视频：填了「货拉拉」存完再点修改是空的，像没存上）：运单上没国内单号时存的就是「货拉拉」，
                      后端 converted-detail 回给页面时当没填（空），所以空着时灰字提示「货拉拉」，跟「运单管理」编辑框、创建订单一样。
                      只加提示、不往草稿里写值：写成真值的话，员工把一款的内容全清空想删掉它时，留下的「货拉拉」让这款不算空行，被拦「品名、件数不能空」（Codex 第 1 轮）。
                      没转的不提示：到货通知自己存的是填了什么就是什么，空着时卡片和给客户的文案里不写这一行，提示「货拉拉」会让人以为已经填了 */}
                  <input disabled={saving} value={p.domesticTrackingNo} onChange={(e) => setProduct(p.key, "domesticTrackingNo", e.target.value)} placeholder={converted ? BLANK_DOMESTIC_PLACEHOLDER : undefined} />
                </label>
              </div>
              <div className="an-prod-extra">
                <label>
                  <span>长（cm）</span>
                  <input disabled={saving} value={p.lengthCm} onChange={(e) => setProduct(p.key, "lengthCm", e.target.value)} inputMode="decimal" placeholder="选填" />
                </label>
                <label>
                  <span>宽（cm）</span>
                  <input disabled={saving} value={p.widthCm} onChange={(e) => setProduct(p.key, "widthCm", e.target.value)} inputMode="decimal" placeholder="选填" />
                </label>
                <label>
                  <span>高（cm）</span>
                  <input disabled={saving} value={p.heightCm} onChange={(e) => setProduct(p.key, "heightCm", e.target.value)} inputMode="decimal" placeholder="选填" />
                </label>
                <label className="an-prod-half">
                  <span>单箱数量</span>
                  <input disabled={saving} value={p.productQuantity} onChange={(e) => setProduct(p.key, "productQuantity", e.target.value)} inputMode="numeric" placeholder="选填" />
                </label>
                <label className="an-prod-half">
                  <span>单箱重（kg）</span>
                  <input disabled={saving} value={p.weightKg} onChange={(e) => setProduct(p.key, "weightKg", e.target.value)} inputMode="decimal" placeholder="选填" />
                </label>
              </div>
            </div>
          ))}
          <div className="an-prod-foot">
            {draft.products.length < MAX_NOTICE_PRODUCTS ? (
              <button type="button" className="an-btn an-prod-add" disabled={saving} onClick={addProduct}>＋ 加一款</button>
            ) : <span className="an-muted">最多 {MAX_NOTICE_PRODUCTS} 款</span>}
            <span className="an-prod-sum">{productSummary}</span>
          </div>
          {/* 已转正式运单：总数按「运单管理」那套裁决，说明在总数框下面 */}
          {converted ? null : productHints.map((h) => <small key={h} className="an-warn">{h}</small>)}
        </div>
        <label>
          <span>总重量（公斤）{!converted && wtStr !== null ? <small className="an-auto">按产品行算的</small> : null}</span>
          <input disabled={saving} readOnly={!converted && wtStr !== null} value={draft.weightKg} onChange={(e) => set("weightKg", e.target.value)} inputMode="decimal" />
        </label>
        <label>
          <span>总体积（立方）{!converted && volStr !== null ? <small className="an-auto">按产品行算的</small> : null}</span>
          <input disabled={saving} readOnly={!converted && volStr !== null} value={draft.volumeM3} onChange={(e) => set("volumeM3", e.target.value)} inputMode="decimal" />
        </label>
        {convertedNotes.length > 0 ? (
          // 一句一行（两句并排时挤成一长串看不清，10-16 浏览器实点发现）
          <div className="an-form-wide">{convertedNotes.map((h) => <div key={h}><small className="an-warn">{h}</small></div>)}</div>
        ) : null}
        <label>
          <span>运输方式</span>
          <select disabled={saving} value={draft.transportMode} onChange={(e) => set("transportMode", e.target.value as ArrivalNoticeDraft["transportMode"])}>
            <option value="">还没定</option>
            <option value="sea">海运</option>
            <option value="land">陆运</option>
          </select>
        </label>
        <label>
          <span>仓库</span>
          <select disabled={saving} value={draft.warehouseId} onChange={(e) => set("warehouseId", e.target.value)}>
            <option value="">没选</option>
            {WAREHOUSES.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
          </select>
        </label>
        <label>
          <span>到仓日期</span>
          <input disabled={saving} type="date" value={draft.arrivedAt} onChange={(e) => set("arrivedAt", e.target.value)} />
        </label>
        <label className="an-form-wide">
          <span>备注（内部看，不进给客户的文案）</span>
          <textarea disabled={saving} value={draft.remark} onChange={(e) => set("remark", e.target.value)} rows={2} />
        </label>
      </div>

      <div className="an-form-photos">
        <span className="an-form-label">{converted
          ? `照片（${images.length} 张，到货那天登记的；已转正式运单，照片请到「运单管理」那张运单里传 / 删）`
          : `照片（一条最多 ${MAX_NOTICE_IMAGES} 张，现在 ${images.length + queued.length} 张）`}</span>
        <div className="an-photos">
          {images.map((img) => (
            <figure key={img.id} className="an-photo">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={thumbSrc(img)} alt={img.fileName} loading="lazy" decoding="async" />
              {converted ? null : <figcaption><button type="button" className="an-link an-link-danger" onClick={() => void removeExisting(img)}>删除</button></figcaption>}
            </figure>
          ))}
          {queued.map((q) => (
            <figure key={q.url} className="an-photo is-queued">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={q.url} alt={q.file.name} />
              <figcaption>
                <span className="an-muted">待上传</span>
                <button type="button" className="an-link an-link-danger" disabled={saving} onClick={() => unqueue(q.url)}>移除</button>
              </figcaption>
            </figure>
          ))}
          {converted ? null : slotsLeft > 0
            // 保存 / 传照片途中不许再加：那批是开传时拍的快照，途中加的不会传，传完弹窗一关就丢了（F05）
            ? <button type="button" className="an-photo-add" disabled={saving} onClick={() => fileRef.current?.click()}>＋ 加照片</button>
            : <span className="an-muted">已满 {MAX_NOTICE_IMAGES} 张</span>}
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => addFiles(e.target.files)} />
        </div>
      </div>

      {pickNote ? <p className="an-warn">{pickNote}</p> : null}
      {error ? <p role="alert" className="an-error">{error}</p> : null}
      <div className="an-form-actions">
        {progress ? <span className="an-muted">{progress}</span> : null}
        <button type="button" className="an-btn" onClick={() => { if (confirmClose()) close(); }} disabled={saving}>{savedId && !editing ? "关闭" : "取消"}</button>
        <button type="button" className="an-btn an-btn-primary" onClick={() => void submit()} disabled={saving || Boolean(converted?.blockedReason)}>{saving ? "保存中…" : "保存"}</button>
      </div>
    </DetailModal>
  );
}
