"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Toast from "../../modules/layout/Toast";
import SearchingState from "../../modules/layout/SearchingState";
import { useIsPhone } from "../../modules/layout/useIsPhone";
import { useLiveRefresh } from "../../modules/realtime/useRealtime";
import { createQueryGate, createRequestGate } from "../../modules/shared/request-gate";
import { beijingDate } from "../../modules/shared/beijing-date";
// 员工端「中文 / ไทย」（第 106 轮）：界面文字走词条；中文那份就是原来写死的话。单号、唛头、品名、备注这些数据不翻
import { shipmentStatusIn, PRELOAD_STATUS_TH, WAREHOUSE_TH, LOADING_MODE_TH } from "../../modules/staff-i18n/labels";
import { staffErrorNow as errNow, staffNoticeNow as noticeNow, staffTextNow as tn, useStaffLang } from "../../modules/staff-i18n/useStaffLang";
import { parsePasted } from "../../modules/staff/preload-paste";
import {
  cancelPreload, confirmPreload, createPreload, fetchPreloadCandidates, fetchPreloadDetail, fetchPreloads,
  putPreloadItems, removePreloadItem, savePreloadNote, PRELOAD_STATUS_ZH,
  type PreloadCandidate, type PreloadConfirmResult, type PreloadDetail, type PreloadListItem, type PreloadPutResult,
} from "../../services/container-preloads-api";
import s from "./ContainerPreloads.module.css";

/**
 * 预装柜清单（2026-12-20 老板：「但还没柜号，没发创建柜子啊」→ 先做清单、再装柜）。
 *
 * - 排进清单不改运单状态、不写轨迹，客户那边看不到任何变化；有了柜号再「确认装柜」，系统建柜、按清单一票一票装。
 * - A：同一票货，预装中的清单加起来不超过还剩的箱数（放的时候后台在锁里核）；取消清单、移出就放回去。
 * - B：装柜管理里直接装柜不拦，只提醒 —— 所以清单里的箱数可能变得不够：详情里标红，确认装柜时一次列全、一票都不装。
 * - 报关资料可以先挂在清单上做（报关资料 ↗），确认装柜时带到柜子里。
 */

const WAREHOUSES: Array<[string, string]> = [
  ["wh_yiwu_01", "义乌仓"], ["wh_guangzhou_01", "广州仓"], ["wh_dongguan_01", "东莞仓"], ["wh_shenzhen_01", "深圳仓"],
];
const WAREHOUSE_ZH: Record<string, string> = Object.fromEntries(WAREHOUSES);
const MODE_ZH: Record<string, string> = { sea: "海运", land: "陆运" };
const STATUS_TABS: Array<[string, string]> = [["open", "预装中"], ["loaded", "已装柜"], ["cancelled", "已取消"], ["all", "全部"]];
const BATCH = 200;
/** 「能放的运单」一次最多画 200 行（几千行的表在手机上会卡），画不下的写明共几票、请搜单号 / 唛头缩小（教训 21：不悄悄截断） */
const CAND_SHOW = 200;
/**
 * 全站样式（globals.css）把 style 里没写「background: var(--white)」的按钮一律涂成主色 —— 白底按钮要照这个规矩在 style 里写明
 * （装柜管理那些白底按钮也是这么写的）。选中、危险这几种自己带底色的，底色和字色都写在 style 里（style 比样式表优先）。
 */
const WHITE = { background: "var(--white)" } as const;
const ON = { background: "var(--c-blue-bg)", color: "var(--c-blue-deep)" } as const;
const PICKED = { background: "var(--c-blue-bg)", color: "var(--t-body)" } as const;
const ARMED = { background: "var(--c-red)", color: "var(--white)" } as const;

type Filter = { status: string; q: string };

function num(n: number | null | undefined, digits: number): string {
  return n == null || !Number.isFinite(n) ? "—" : Number(n.toFixed(digits)).toLocaleString("zh-CN", { maximumFractionDigits: digits });
}

export default function ContainerPreloads({ isAdmin }: { isAdmin: boolean }) {
  const isPhone = useIsPhone();
  const { lang, t } = useStaffLang();
  const th = lang === "th";
  const whName = (id: string) => (th ? WAREHOUSE_TH[id] ?? WAREHOUSE_ZH[id] ?? id : WAREHOUSE_ZH[id] ?? id);
  const modeName = (mode: string) => (th ? (mode === "sea" ? LOADING_MODE_TH.sea : mode === "land" ? LOADING_MODE_TH.land : mode) : MODE_ZH[mode] ?? mode);
  const preloadStatus = (status: string) => (th ? PRELOAD_STATUS_TH[status] ?? status : PRELOAD_STATUS_ZH[status] ?? status);
  // 同一句话连着出两次也要再弹一次：每次换一个号，提示条按号重新挂（号带前缀，不跟别的兄弟元素的 key 撞，教训 39）
  const [toastState, setToastState] = useState({ text: "", seq: 0 });
  const setToast = useCallback((text: string) => setToastState((t) => ({ text, seq: t.seq + 1 })), []);

  // ---------- 列表 ----------
  const [filter, setFilter] = useState<Filter>({ status: "open", q: "" });
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const [search, setSearch] = useState("");
  const [list, setList] = useState<PreloadListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [listError, setListError] = useState("");
  /* 屏上这份清单是按哪组条件查的（2026-12-25 老板：搜运单时先显示「查询中」，别先冒「没有」再突然查到）：
     刚打开、点了状态按钮或搜索，新条件的还没回来时，原来照旧摆着上一组的（一开始是空的，就写「还没有预装中的清单」「没有符合条件的清单」）。
     现在跟现在的条件对不上就只显示「查询中」；没取到时上面有报错，不再一直写查询中 */
  const [shownFilter, setShownFilter] = useState<Filter | null>(null);
  const listGate = useRef(createQueryGate<Filter>()).current;
  const loadList = useCallback(async (silent = false) => {
    const cond = filterRef.current;
    const ticket = listGate.begin(cond);
    if (!silent) setListError(""); // 换了条件重查：上一组条件的报错收起来，免得挡住「查询中」
    try {
      const data = await fetchPreloads(cond.status, cond.q);
      if (!listGate.accept(ticket, filterRef.current)) return;
      setList(data.items);
      setTotal(data.total);
      setShownFilter(cond);
      setListError("");
    } catch (e) {
      if (!silent && filterRef.current === cond) setListError(errNow(e, "plListFailed"));
    }
  }, [listGate]);
  useEffect(() => { void loadList(); }, [filter, loadList]);

  // ---------- 新建 ----------
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({ warehouseId: "wh_yiwu_01", transportMode: "sea", note: "" });
  const [creating, setCreating] = useState(false);
  /** 连点两下时第二下在按钮变灰之前就到了：用 ref 当场挡（state 要等下一次渲染才变） */
  const creatingRef = useRef(false);

  // ---------- 详情（认主人：清单 id + 第几次点开，教训 45） ----------
  const [selectedId, setSelectedId] = useState("");
  const viewRef = useRef({ id: "", seq: 0 });
  const [detail, setDetail] = useState<PreloadDetail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [phoneDetail, setPhoneDetail] = useState(false);
  const detailGate = useRef(createRequestGate()).current;
  const loadDetail = useCallback(async (id: string, seq: number) => {
    if (viewRef.current.id !== id || viewRef.current.seq !== seq) return;
    const ticket = detailGate.begin();
    try {
      const data = await fetchPreloadDetail(id);
      if (!detailGate.isCurrent(ticket) || viewRef.current.id !== id || viewRef.current.seq !== seq) return;
      setDetail(data);
      setDetailError("");
    } catch (e) {
      if (!detailGate.isCurrent(ticket) || viewRef.current.id !== id || viewRef.current.seq !== seq) return;
      setDetailError(errNow(e, "plDetailFailed"));
    }
  }, [detailGate]);
  const refreshDetail = useCallback(() => {
    const { id, seq } = viewRef.current;
    if (id) void loadDetail(id, seq);
  }, [loadDetail]);

  // 放运单、候选、确认装柜的临时输入：换清单就清掉（不带到别的清单上）
  const [paste, setPaste] = useState("");
  /** edit：是不是「改某一票的箱数」（标题不再写放进去几票） */
  const [results, setResults] = useState<{ label: string; rows: PreloadPutResult[]; bad: string[]; edit: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [candQuery, setCandQuery] = useState("");
  const [cands, setCands] = useState<{ items: PreloadCandidate[]; truncated: boolean; limit: number } | null>(null);
  const [candError, setCandError] = useState("");
  /** 员工点了「找能放的运单」/ 回车、结果还没回来：只显示「查询中」（2026-12-25）。放完 / 移出后照同样条件悄悄重查不算，不闪 */
  const [candSearching, setCandSearching] = useState(false);
  /* 员工自己点的那次还在路上（它的号）；那会儿放完 / 移出要悄悄重查，先记下、不抢（2026-12-25 Codex 审查第 1 轮）：
     原来悄悄重查一领号就把员工刚点的查询作废，最后输入框里是新词、下面却是上一个词的结果。等员工那次回来，再照它的条件悄悄重查一次（箱数跟着变） */
  const userCandTicketRef = useRef<number | null>(null);
  const candRequeryAfterRef = useRef(false);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const candGate = useRef(createRequestGate()).current;
  /** 「能放的运单」现在有没有展开、按什么搜的：放完 / 移出 / 改箱数后照同样的条件重查一次，「这张已放」「最多能放」跟着变 */
  const candShownRef = useRef<{ id: string; q: string } | null>(null);
  const [pieceDrafts, setPieceDrafts] = useState<Record<string, string>>({});
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const busyRef = useRef(false);
  const [actionError, setActionError] = useState("");
  const [confirmForm, setConfirmForm] = useState({ containerNo: "", voyage: "", vesselName: "" });
  const [confirmArmed, setConfirmArmed] = useState(false);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [confirmed, setConfirmed] = useState<PreloadConfirmResult | null>(null);

  const select = useCallback((id: string) => {
    const seq = viewRef.current.seq + 1;
    viewRef.current = { id, seq };
    setSelectedId(id);
    setDetail(null);
    setDetailError("");
    setPaste(""); setResults(null); setCandQuery(""); setCands(null); setCandError(""); setCandSearching(false); setPicked({});
    candShownRef.current = null;
    userCandTicketRef.current = null; candRequeryAfterRef.current = false;
    candGate.begin(); // 领一个新号：之前发出去的候选请求晚到也用不上了
    setPieceDrafts({}); setNoteDraft(null); setActionError(""); setConfirmArmed(false); setCancelArmed(false); setConfirmed(null);
    setConfirmForm({ containerNo: "", voyage: "", vesselName: "" });
    setPhoneDetail(!!id);
    if (id) void loadDetail(id, seq);
  }, [loadDetail, candGate]);

  // 实时更新：同事改了清单、直接装柜装走了箱数，悄悄重拉列表和当前详情（不动正在填的输入框）
  useLiveRefresh({ topics: ["shipping"], refresh: async () => { await loadList(true); refreshDetail(); } });

  const handleCreate = async () => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setListError("");
    try {
      const r = await createPreload(createForm);
      setToast(tn("plCreated", { no: r.preload.preloadNo }));
      setShowCreate(false);
      setCreateForm({ warehouseId: createForm.warehouseId, transportMode: createForm.transportMode, note: "" });
      if (filterRef.current.status !== "open" || filterRef.current.q) setFilter({ status: "open", q: "" });
      else await loadList();
      setSearch("");
      select(r.preload.id);
    } catch (e) {
      setListError(errNow(e, "plCreateFailed"));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  /** 一个会改清单的操作：同一时间只做一件；做完刷新列表和详情。操作的清单不是屏幕上这张了（刚切走）就不碰界面 */
  const act = async (label: string, work: (id: string) => Promise<void>) => {
    const id = viewRef.current.id;
    const seq = viewRef.current.seq;
    if (!id || busyRef.current) return;
    busyRef.current = true;
    setBusy(label);
    setActionError("");
    try {
      await work(id);
    } catch (e) {
      if (viewRef.current.id === id && viewRef.current.seq === seq) setActionError(e instanceof Error ? errNow(e, "plRetryLater") : tn("plActFailed", { label }));
      else setToast(tn("plActFailedToast", { label, reason: errNow(e, "plRetryLater") }));
    } finally {
      busyRef.current = false;
      setBusy("");
      void loadList(true);
      if (viewRef.current.id === id && viewRef.current.seq === seq) {
        void loadDetail(id, seq);
        if (candShownRef.current?.id === id) void loadCands(candShownRef.current.q, true);
      }
    }
  };

  /** 放运单：超过 200 票分几次发；每票的结果都列出来（成功几票、哪几票没放进去、为什么），一票不悄悄跳过 */
  const putAll = async (label: string, items: Array<{ trackingNo: string; pieces?: number }>, bad: string[] = [], edit = false) => {
    if (!items.length && !bad.length) { setActionError(tn("plNeedInput")); return; }
    const seq = viewRef.current.seq;
    setAdding(true);
    await act(label, async (id) => {
      const rows: PreloadPutResult[] = [];
      for (let i = 0; i < items.length; i += BATCH) {
        try {
          const r = await putPreloadItems(id, items.slice(i, i + BATCH));
          rows.push(...r.results);
        } catch (e) {
          // 这一批整个没发成（比如清单刚被别人确认 / 取消）：这一批每一票都写上原因，后面的不再发
          const why = errNow(e, "plNotPut");
          for (const it of items.slice(i)) rows.push({ trackingNo: it.trackingNo, ok: false, message: why });
          break;
        }
      }
      if (viewRef.current.id !== id || viewRef.current.seq !== seq) return;
      setResults({ label, rows, bad, edit });
      if (rows.some((r) => r.ok)) { setPaste(""); setPicked({}); }
    });
    setAdding(false);
  };

  /** quiet：放完 / 移出 / 改箱数后照同样条件重查，不显示「查询中」（表格原地刷新）；员工自己点的还在路上就不抢，等它回来再查 */
  const loadCands = async (query = candQuery, quiet = false) => {
    const { id, seq } = viewRef.current;
    if (!id) return;
    if (quiet && userCandTicketRef.current !== null) { candRequeryAfterRef.current = true; return; }
    const ticket = candGate.begin();
    setCandError("");
    if (!quiet) { userCandTicketRef.current = ticket; candRequeryAfterRef.current = false; setCandSearching(true); }
    const mine = () => candGate.isCurrent(ticket) && viewRef.current.id === id && viewRef.current.seq === seq;
    let fresh = false;
    try {
      const data = await fetchPreloadCandidates(id, query);
      if (!mine()) return;
      setCands(data);
      candShownRef.current = { id, q: query };
      fresh = true;
    } catch (e) {
      if (!mine()) return;
      // 员工点的这次没查到：只说没查到，不把上一次（别的词）的结果摆回来冒充这次的
      if (!quiet) { setCands(null); candShownRef.current = null; }
      setCandError(errNow(e, "plCandFailed"));
    } finally {
      if (!quiet && userCandTicketRef.current === ticket) {
        userCandTicketRef.current = null;
        if (mine()) setCandSearching(false);
        // 等的时候有过放完 / 移出：照这次的条件悄悄再查一次（这次查的时候可能还没算上那一下）
        if (fresh && candRequeryAfterRef.current) { candRequeryAfterRef.current = false; void loadCands(query, true); }
      }
    }
  };

  const open = detail?.status === "open" && detail.id === selectedId;
  const pickedItems = useMemo(() => Object.entries(picked).map(([trackingNo, v]) => {
    const n = Number(v);
    return v.trim() && Number.isInteger(n) && n > 0 ? { trackingNo, pieces: n } : { trackingNo };
  }), [picked]);
  const pickedBad = Object.entries(picked).filter(([, v]) => v.trim() && !/^[1-9]\d{0,5}$/.test(v.trim())).map(([no]) => no);

  return (
    <div className={s.page}>
      <div className={s.head}>
        <div>
          <h1>{t("plTitle")}</h1>
          <p className={s.lead}>
            {t("plLeadA")}<strong>{t("plLeadStrong")}</strong>{t("plLeadB")}
          </p>
        </div>
        <a className={s.back} href="/staff/container-loading">{t("plBack")}</a>
      </div>

      <div className={s.bar}>
        <div className={s.tabs} role="tablist" aria-label={t("plByStatus")}>
          {STATUS_TABS.map(([value, label]) => (
            <button key={value} type="button" role="tab" aria-selected={filter.status === value} className={filter.status === value ? s.tabOn : s.tab} style={filter.status === value ? ON : WHITE}
              onClick={() => setFilter({ status: value, q: filter.q })}>{th ? PRELOAD_STATUS_TH[value] ?? label : label}</button>
          ))}
        </div>
        <input className={s.input} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("plSearchPh")}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) setFilter({ status: filter.status, q: search.trim() }); }} />
        <button type="button" className={s.btn} style={WHITE} onClick={() => setFilter({ status: filter.status, q: search.trim() })}>{t("plSearch")}</button>
        <button type="button" className={s.btn} style={WHITE} onClick={() => setShowCreate(!showCreate)}>{showCreate ? t("plCollapse") : t("plNew")}</button>
      </div>

      {showCreate && (
        <div className={s.create}>
          <p>{t("plCreateHint")}</p>
          <div className={s.bar}>
            <select className={s.input} value={createForm.warehouseId} onChange={(e) => setCreateForm({ ...createForm, warehouseId: e.target.value })} aria-label={t("plWarehouse")}>
              {WAREHOUSES.map(([v, l]) => <option key={v} value={v}>{th ? WAREHOUSE_TH[v] ?? l : l}</option>)}
            </select>
            <select className={s.input} value={createForm.transportMode} onChange={(e) => setCreateForm({ ...createForm, transportMode: e.target.value })} aria-label={t("plMode")}>
              <option value="sea">{modeName("sea")}</option>
              <option value="land">{modeName("land")}</option>
            </select>
            <input className={s.input} value={createForm.note} maxLength={300} onChange={(e) => setCreateForm({ ...createForm, note: e.target.value })} placeholder={t("plNotePh")} />
            <button type="button" className={s.primary} disabled={creating} onClick={() => void handleCreate()}>{creating ? t("plCreating") : t("plCreateBtn")}</button>
          </div>
        </div>
      )}

      {listError && <p className={s.error} role="alert">{listError}</p>}

      <div className={s.grid} data-phone-view={isPhone ? (phoneDetail ? "detail" : "list") : undefined}>
        <div className={s.list}>
          {/* 屏上这份不是现在这组条件的：还在查就「查询中」；没取到（上面有报错）就先空着，不拿上一组的冒充、也不说「没有」 */}
          {shownFilter !== filter ? (
            listError ? null : <SearchingState variant="inline" center title={t("plSearching")} className={s.empty} />
          ) : list.length === 0 ? (
            <p className={s.empty}>{filter.q ? t("plNoMatch") : filter.status === "open" ? t("plNoOpen") : t("plNone")}</p>
          ) : list.map((p) => (
            <button key={p.id} type="button" className={p.id === selectedId ? s.rowOn : s.row} style={p.id === selectedId ? PICKED : WHITE} onClick={() => select(p.id)}>
              <div className={s.rowTop}>
                <span className={s.rowNo}>{p.preloadNo}</span>
                <span className={s.pill} data-status={p.status}>{preloadStatus(p.status)}</span>
              </div>
              <div className={s.rowSub}>
                {modeName(p.transportMode)} · {whName(p.warehouseId)} · {t("plRowCounts", { bills: p.bills, pieces: p.pieces })} · {beijingDate(p.createdAt)}
                {p.containerNo ? t("plRowContainer", { no: p.containerNo }) : ""}
              </div>
              {p.note && <div className={s.rowSub}>{p.note}</div>}
            </button>
          ))}
          {total > list.length && <p className={s.empty}>{t("plTruncated", { total, n: list.length })}</p>}
        </div>

        <div className={s.detailWrap}>
          {isPhone && <button type="button" className={`${s.btn} ${s.phoneBack}`} style={WHITE} onClick={() => setPhoneDetail(false)}>{t("plBackToList")}</button>}
          {!selectedId ? (
            <div className={s.detail}><p className={s.empty}>{t("plPickOne")}</p></div>
          ) : !detail || detail.id !== selectedId ? (
            <div className={s.detail}>{detailError ? <p className={s.error} role="alert">{detailError}</p> : <p className={s.empty}>{t("plReading")}</p>}</div>
          ) : (
            <div className={s.detail}>
              <div className={s.detailHead}>
                <div>
                  <h2>{detail.preloadNo} <span className={s.pill} data-status={detail.status}>{preloadStatus(detail.status)}</span></h2>
                  <div className={s.meta}>
                    {modeName(detail.transportMode)} · {whName(detail.warehouseId)} · {t("plCreatedOn", { date: beijingDate(detail.createdAt) })}
                    {isAdmin && detail.createdByName ? t("plCreatedBy", { name: detail.createdByName }) : ""}
                    {detail.status !== "open" && detail.closedAt
                      ? t(detail.status === "loaded" ? "plClosedLoaded" : "plClosedCancelled", { date: beijingDate(detail.closedAt) }) + (isAdmin && detail.closedByName ? t("plClosedBy", { name: detail.closedByName }) : "")
                      : ""}
                  </div>
                </div>
                <div className={s.actions}>
                  <a className={s.link} href={`/staff/container-loading/declaration?preload=${encodeURIComponent(detail.id)}`} target="_blank" rel="noopener noreferrer"
                    title={t("plDeclTitle")}>
                    {t("plDeclLink", { ver: detail.customsVersion ? ` V${detail.customsVersion}` : "" })}
                  </a>
                  {open && (
                    <button type="button" className={cancelArmed ? s.dangerArmed : s.danger} style={cancelArmed ? ARMED : WHITE} disabled={!!busy}
                      onClick={() => {
                        if (!cancelArmed) { setCancelArmed(true); return; }
                        setCancelArmed(false);
                        void act(t("plCancelList"), async (id) => { await cancelPreload(id); setToast(tn("plCancelled")); });
                      }}
                      onBlur={() => setCancelArmed(false)}>
                      {cancelArmed ? t("plCancelArmed") : t("plCancelList")}
                    </button>
                  )}
                </div>
              </div>

              {confirmed && (
                <div className={s.done} role="status">
                  {t("plConfirmedA", { no: confirmed.containerNo, bills: confirmed.bills, partial: confirmed.partial ? t("plConfirmedPartial", { n: confirmed.partial }) : "" })}
                  {confirmed.customs.carried
                    ? t("plCustomsCarried", { v: confirmed.customs.fromVersion ?? "", reset: confirmed.customs.reset.length ? t("plCustomsCarriedReset", { list: confirmed.customs.reset.join(t("plListComma")) }) : "" })
                    : confirmed.customs.reset.length
                      ? t("plCustomsResetAll")
                      : t("plCustomsNone")}
                  {" "}<a href="/staff/container-loading">{t("plGoContainer")}</a>
                  {" · "}<a href={`/staff/container-loading/declaration?id=${encodeURIComponent(confirmed.containerId)}`} target="_blank" rel="noopener noreferrer">{t("plContainerDecl")}</a>
                </div>
              )}
              {detail.status === "loaded" && !confirmed && (
                <div className={s.done}>
                  {t("plLoadedA", { tail: detail.containerNo ? t("plLoadedNo", { no: detail.containerNo }) : t("plLoadedDeleted") })}
                  {detail.containerId && <> <a href="/staff/container-loading">{t("plGoContainer")}</a></>}
                </div>
              )}
              {detail.status === "cancelled" && <div className={s.notice}>{t("plCancelledNotice")}</div>}

              {open && noteDraft === null ? (
                <div className={s.meta}>{t("plNoteLabel")}{detail.note || t("plNoteNone")} <button type="button" className={s.btn} style={WHITE} onClick={() => setNoteDraft(detail.note)}>{t("plEditNote")}</button></div>
              ) : open && noteDraft !== null ? (
                <div className={s.bar}>
                  <input className={s.input} style={{ flex: "1 1 240px" }} value={noteDraft} maxLength={300} onChange={(e) => setNoteDraft(e.target.value)} aria-label={t("plNoteAria")} />
                  <button type="button" className={s.primary} disabled={!!busy}
                    onClick={() => void act(t("plSaveNoteLabel"), async (id) => { await savePreloadNote(id, noteDraft); setNoteDraft(null); setToast(tn("plNoteSaved")); })}>{t("plSave")}</button>
                  <button type="button" className={s.btn} style={WHITE} onClick={() => setNoteDraft(null)}>{t("plNoChange")}</button>
                </div>
              ) : detail.note ? <div className={s.meta}>{t("plNoteLabel")}{detail.note}</div> : null}

              {/* 装柜 / 取消以后：运单剩的箱数、重量方数都跟这张清单没关系了（装了多少看柜子），只留票数、箱数 */}
              <div className={s.metrics}>
                <div>{t("plMetricBills")}<strong>{t("plBillsN", { n: detail.totals.bills })}</strong></div>
                <div>{detail.status === "loaded" ? t("plMetricLoaded") : detail.status === "cancelled" ? t("plMetricQueued") : t("plMetricBoxes")}<strong>{t("plBoxesN", { n: detail.totals.pieces })}</strong></div>
                {open ? <>
                  <div>{t("plWeight")}<strong>{num(detail.totals.weightKg, 2)} kg</strong></div>
                  <div>{t("plVolume")}<strong>{num(detail.totals.volumeM3, 3)} m³</strong></div>
                </> : detail.status === "loaded" && <div>{t("plContainerNo")}<strong>{detail.containerNo ?? t("plContainerGone")}</strong></div>}
              </div>

              {open && detail.problems.length > 0 && (
                <div className={s.alert} role="alert">
                  {t("plProblemsHead", { n: detail.problems.length })}
                  <ul>{detail.problems.map((p) => <li key={p}>{th ? noticeNow(p) : p}</li>)}</ul>
                </div>
              )}
              {actionError && <p className={s.error} role="alert">{actionError}</p>}
              {detailError && <p className={s.error} role="alert">{t("plRefreshFailed", { why: detailError })}</p>}

              <div className={s.section}>
                <h3>{t("plItemsTitle", { n: detail.items.length })}</h3>
                {detail.items.length === 0 ? <p className={s.hint}>{t("plNoItems")}</p> : (
                  <div className={s.scroll}>
                    <table className={s.table}>
                      <thead><tr>
                        <th>{t("plColTracking")}</th><th>{t("plColMark")}</th><th>{t("plColName")}</th><th>{open ? t("plColStatus") : t("plColStatusNow")}</th>
                        <th className={s.num}>{open ? t("plColPut") : detail.status === "loaded" ? t("plColLoaded") : t("plColQueued")}</th>
                        {open && <><th className={s.num}>{t("plColLeft")}</th><th className={s.num}>{t("plColOthers")}</th><th className={s.num}>{t("plColKg")}</th><th className={s.num}>{t("plColM3")}</th><th>{t("plColAction")}</th></>}
                      </tr></thead>
                      <tbody>
                        {detail.items.map((it) => {
                          const draft = pieceDrafts[it.id];
                          const changed = draft !== undefined && draft.trim() !== String(it.pieces);
                          const note = it.problem || it.warning;
                          return (
                            <Fragment key={it.id}>
                            <tr className={note ? s.hasNote : undefined}>
                              <td className={s.trk}>{it.trackingNo}</td>
                              <td className={s.mark}>{it.clientId}</td>
                              <td className={s.names}>{it.itemNames || "—"}</td>
                              <td className={s.status}>{shipmentStatusIn(lang, it.currentStatus)}</td>
                              <td className={s.num}>
                                {open ? (
                                  <input className={`${s.input} ${s.pieces}`} inputMode="numeric" aria-label={t("plPutAria", { no: it.trackingNo })}
                                    value={draft ?? String(it.pieces)} onChange={(e) => setPieceDrafts({ ...pieceDrafts, [it.id]: e.target.value })} />
                                ) : it.pieces}
                                {open && <div className={s.hint}>{t("plMaxN", { n: it.maxPieces })}</div>}
                              </td>
                              {open && <>
                              <td className={s.num}>{it.remaining}</td>
                              <td className={s.num} title={it.others.map((o) => t("plOtherItem", { no: o.preloadNo, n: o.pieces })).join(t("plListComma"))}>{it.reservedOther || "—"}</td>
                              <td className={s.num}>{num(it.weightKg, 2)}</td>
                              <td className={s.num}>{num(it.volumeM3, 3)}</td>
                                <td>
                                  <div className={s.actions} style={{ flexWrap: "nowrap" }}>
                                    {changed && (
                                      <button type="button" className={s.primary} disabled={!!busy}
                                        onClick={() => {
                                          const n = draft!.trim();
                                          if (!/^[1-9]\d{0,5}$/.test(n)) { setActionError(t("plPiecesInvalid", { no: it.trackingNo })); return; }
                                          void putAll(t("plEditPiecesLabel", { no: it.trackingNo }), [{ trackingNo: it.trackingNo, pieces: Number(n) }], [], true).then(() => {
                                            setPieceDrafts((d) => { const next = { ...d }; delete next[it.id]; return next; });
                                          });
                                        }}>{t("plEditPieces")}</button>
                                    )}
                                    <button type="button" className={s.btn} style={WHITE} disabled={!!busy}
                                      onClick={() => void act(t("plRemove"), async (id) => { await removePreloadItem(id, it.id); setToast(tn("plRemoved", { no: it.trackingNo })); })}>{t("plRemove")}</button>
                                  </div>
                                </td>
                              </>}
                            </tr>
                            {/* 装不上 / 跟别的清单加起来超了：说明单独占一整行，不把运单号那一列撑宽 */}
                            {note && (
                              <tr className={s.noteRow}>
                                <td colSpan={open ? 10 : 5}>
                                  {it.problem && <div className={s.bad}>{it.trackingNo}{t("plColon")}{th ? noticeNow(it.problem) : it.problem}</div>}
                                  {it.warning && <div className={s.warn}>{it.trackingNo}{t("plColon")}{th ? noticeNow(it.warning) : it.warning}</div>}
                                </td>
                              </tr>
                            )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {results && (
                <div className={s.section}>
                  <h3>{results.label}{results.edit ? "" : t("plResultSummary", {
                    n: results.rows.filter((r) => r.ok).length,
                    fail: results.rows.some((r) => !r.ok) || results.bad.length ? t("plResultFail", { n: results.rows.filter((r) => !r.ok).length + results.bad.length }) : "",
                  })}</h3>
                  <div className={s.results}>
                    {results.bad.map((line) => <div key={`bad-${line}`} className={s.bad}>{t("plBadLine", { line })}</div>)}
                    {results.rows.map((r, i) => (
                      <div key={`${r.trackingNo}-${i}`} className={r.ok ? s.ok : s.bad}>
                        {r.trackingNo}{t("plColon")}{r.ok ? t(r.updated ? "plRowUpdated" : "plRowPut", { n: r.pieces ?? "" }) : th ? noticeNow(r.message ?? "") : r.message}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {open && (
                <div className={s.section}>
                  <h3>{t("plPutTitle")}</h3>
                  <p className={s.hint}>{t("plPutHint")}</p>
                  <textarea className={`${s.input} ${s.paste}`} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"YW20261220001\nYW20261220002 5"} aria-label={t("plPasteAria")} />
                  <div className={s.actions}>
                    <button type="button" className={s.primary} disabled={!!busy || adding || !paste.trim()}
                      onClick={() => { const { items, bad } = parsePasted(paste); void putAll(t("plPasteLabel"), items, bad); }}>
                      {adding ? t("plPutting") : t("plPutIn")}
                    </button>
                  </div>
                  <div className={s.bar}>
                    <input className={s.input} value={candQuery} onChange={(e) => setCandQuery(e.target.value)} placeholder={t("plCandSearchPh")}
                      onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void loadCands(candQuery); }} />
                    <button type="button" className={s.btn} style={WHITE} onClick={() => void loadCands(candQuery)}>{t("plFindCands")}</button>
                    {Object.keys(picked).length > 0 && (
                      <button type="button" className={s.primary} disabled={!!busy || adding || pickedBad.length > 0}
                        onClick={() => void putAll(t("plPickedLabel"), pickedItems)}>
                        {t("plPutPicked", { n: Object.keys(picked).length })}
                      </button>
                    )}
                  </div>
                  {pickedBad.length > 0 && <p className={s.error}>{t("plPickedBad", { list: pickedBad.join(t("plListComma")) })}</p>}
                  {candError && <p className={s.error} role="alert">{candError}</p>}
                  {candSearching ? <SearchingState variant="inline" title={t("plSearching")} className={s.hint} /> : cands && (
                    cands.items.length === 0 ? <p className={s.hint}>{t("plNoCands")}</p> : (
                      <>
                        <p className={s.hint}>
                          {t("plCandHint", {
                            n: cands.items.length, plus: cands.truncated ? "+" : "",
                            limited: cands.items.length > CAND_SHOW ? t("plCandLimited", { n: CAND_SHOW }) : "",
                            more: cands.truncated || cands.items.length > CAND_SHOW ? t("plCandMore") : "",
                          })}
                        </p>
                        <div className={s.scroll} style={{ maxHeight: 360, overflowY: "auto" }}>
                          <table className={s.table}>
                            <thead><tr><th>{t("plColPick")}</th><th>{t("plColTracking")}</th><th>{t("plColMark")}</th><th>{t("plColName")}</th><th className={s.num}>{t("plColLeft")}</th><th className={s.num}>{t("plColOthers")}</th><th className={s.num}>{t("plColInThis")}</th><th className={s.num}>{t("plColMax")}</th><th className={s.num}>{t("plColPut")}</th></tr></thead>
                            <tbody>
                              {cands.items.slice(0, CAND_SHOW).map((c) => {
                                const on = c.trackingNo in picked;
                                return (
                                  <tr key={c.shipmentId}>
                                    <td><input type="checkbox" aria-label={t("plPickAria", { no: c.trackingNo })} checked={on} disabled={c.maxPieces <= 0}
                                      onChange={(e) => setPicked((p) => { const next = { ...p }; if (e.target.checked) next[c.trackingNo] = ""; else delete next[c.trackingNo]; return next; })} /></td>
                                    <td className={s.trk}>{c.trackingNo}</td>
                                    <td className={s.mark}>{c.clientId}</td>
                                    <td className={s.names}>{c.itemNames || "—"}</td>
                                    <td className={s.num}>{c.remaining}</td>
                                    <td className={s.num} title={c.others.map((o) => t("plOtherItem", { no: o.preloadNo, n: o.pieces })).join(t("plListComma"))}>{c.reservedOther || "—"}</td>
                                    <td className={s.num}>{c.inThisPreload || "—"}</td>
                                    <td className={s.num}>{c.maxPieces}</td>
                                    <td className={s.num}>
                                      {on && <input className={`${s.input} ${s.pieces}`} inputMode="numeric" placeholder={String(c.maxPieces)} aria-label={t("plPutAria", { no: c.trackingNo })}
                                        value={picked[c.trackingNo]} onChange={(e) => setPicked({ ...picked, [c.trackingNo]: e.target.value })} />}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )
                  )}
                </div>
              )}

              {open && (
                <div className={s.confirmBox}>
                  <h3 style={{ margin: 0, fontSize: 14 }}>{t("plConfirmTitle")}</h3>
                  <p className={s.hint}>
                    {t("plConfirmHintA", { mode: modeName(detail.transportMode), wh: whName(detail.warehouseId) })}<strong>{t("plConfirmHintStrong")}</strong>{t("plConfirmHintB")}{detail.customsVersion ? t("plConfirmHintCustoms", { v: detail.customsVersion }) : ""}
                  </p>
                  <div className={s.bar}>
                    <input className={s.input} value={confirmForm.containerNo} maxLength={40} onChange={(e) => { setConfirmForm({ ...confirmForm, containerNo: e.target.value }); setConfirmArmed(false); }} placeholder={t("plContainerNoReq")} aria-label={t("plContainerNo")} />
                    <input className={s.input} value={confirmForm.voyage} onChange={(e) => setConfirmForm({ ...confirmForm, voyage: e.target.value })} placeholder={t("plVoyage")} aria-label={t("plVoyage")} />
                    <input className={s.input} value={confirmForm.vesselName} onChange={(e) => setConfirmForm({ ...confirmForm, vesselName: e.target.value })} placeholder={t("plVessel")} aria-label={t("plVessel")} />
                    <button type="button" className={confirmArmed ? s.dangerArmed : s.primary} style={confirmArmed ? ARMED : undefined}
                      disabled={!!busy || !confirmForm.containerNo.trim() || detail.items.length === 0 || detail.problems.length > 0}
                      title={detail.problems.length ? t("plFixFirst") : detail.items.length ? "" : t("plNoItemsTitle")}
                      onClick={() => {
                        if (!confirmArmed) { setConfirmArmed(true); return; }
                        setConfirmArmed(false);
                        const containerNo = confirmForm.containerNo.trim();
                        const carrierInfo = [confirmForm.voyage.trim(), confirmForm.vesselName.trim()].filter(Boolean).join(" / ") || undefined;
                        void act(t("plConfirmLabel"), async (id) => {
                          const r = await confirmPreload(id, { containerNo, carrierInfo, expectedItems: detail.items.map((i) => ({ id: i.id, pieces: i.pieces })) });
                          if (viewRef.current.id === id) setConfirmed(r);
                          setToast(noticeNow(r.message));
                        });
                      }}>
                      {busy === t("plConfirmLabel") ? t("plConfirming") : confirmArmed ? t("plConfirmArmed", { no: confirmForm.containerNo.trim(), bills: detail.totals.bills, pieces: detail.totals.pieces }) : t("plConfirmLabel")}
                    </button>
                    {confirmArmed && <button type="button" className={s.btn} style={WHITE} onClick={() => setConfirmArmed(false)}>{t("plNotNow")}</button>}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <Toast key={`preload-toast-${toastState.seq}`} open={toastState.text.length > 0} message={toastState.text} />
    </div>
  );
}
