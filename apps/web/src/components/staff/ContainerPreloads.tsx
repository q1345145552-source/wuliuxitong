"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Toast from "../../modules/layout/Toast";
import { useIsPhone } from "../../modules/layout/useIsPhone";
import { useLiveRefresh } from "../../modules/realtime/useRealtime";
import { createQueryGate, createRequestGate } from "../../modules/shared/request-gate";
import { beijingDate } from "../../modules/shared/beijing-date";
import { shipmentStatusZh } from "../../modules/shipment/shipment-status";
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
  const listGate = useRef(createQueryGate<Filter>()).current;
  const loadList = useCallback(async (silent = false) => {
    const cond = filterRef.current;
    const ticket = listGate.begin(cond);
    try {
      const data = await fetchPreloads(cond.status, cond.q);
      if (!listGate.accept(ticket, filterRef.current)) return;
      setList(data.items);
      setTotal(data.total);
      setListError("");
    } catch (e) {
      if (!silent && filterRef.current === cond) setListError(e instanceof Error ? e.message : "清单列表读取失败");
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
      setDetailError(e instanceof Error ? e.message : "清单详情读取失败");
    }
  }, [detailGate]);
  const refreshDetail = useCallback(() => {
    const { id, seq } = viewRef.current;
    if (id) void loadDetail(id, seq);
  }, [loadDetail]);

  // 放运单、候选、确认装柜的临时输入：换清单就清掉（不带到别的清单上）
  const [paste, setPaste] = useState("");
  const [results, setResults] = useState<{ label: string; rows: PreloadPutResult[]; bad: string[] } | null>(null);
  const [adding, setAdding] = useState(false);
  const [candQuery, setCandQuery] = useState("");
  const [cands, setCands] = useState<{ items: PreloadCandidate[]; truncated: boolean; limit: number } | null>(null);
  const [candError, setCandError] = useState("");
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
    setPaste(""); setResults(null); setCandQuery(""); setCands(null); setCandError(""); setPicked({});
    candShownRef.current = null;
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
      setToast(`预装清单 ${r.preload.preloadNo} 已建好，接着往里放运单`);
      setShowCreate(false);
      setCreateForm({ warehouseId: createForm.warehouseId, transportMode: createForm.transportMode, note: "" });
      if (filterRef.current.status !== "open" || filterRef.current.q) setFilter({ status: "open", q: "" });
      else await loadList();
      setSearch("");
      select(r.preload.id);
    } catch (e) {
      setListError(e instanceof Error ? e.message : "新建失败");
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
      if (viewRef.current.id === id && viewRef.current.seq === seq) setActionError(e instanceof Error ? e.message : `${label}失败`);
      else setToast(`${label}失败：${e instanceof Error ? e.message : "请稍后重试"}`);
    } finally {
      busyRef.current = false;
      setBusy("");
      void loadList(true);
      if (viewRef.current.id === id && viewRef.current.seq === seq) {
        void loadDetail(id, seq);
        if (candShownRef.current?.id === id) void loadCands(candShownRef.current.q);
      }
    }
  };

  /** 放运单：超过 200 票分几次发；每票的结果都列出来（成功几票、哪几票没放进去、为什么），一票不悄悄跳过 */
  const putAll = async (label: string, items: Array<{ trackingNo: string; pieces?: number }>, bad: string[] = []) => {
    if (!items.length && !bad.length) { setActionError("请先填运单号或勾选要放的运单"); return; }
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
          const why = e instanceof Error ? e.message : "没放进去";
          for (const it of items.slice(i)) rows.push({ trackingNo: it.trackingNo, ok: false, message: why });
          break;
        }
      }
      if (viewRef.current.id !== id || viewRef.current.seq !== seq) return;
      setResults({ label, rows, bad });
      if (rows.some((r) => r.ok)) { setPaste(""); setPicked({}); }
    });
    setAdding(false);
  };

  const loadCands = async (query = candQuery) => {
    const { id, seq } = viewRef.current;
    if (!id) return;
    const ticket = candGate.begin();
    setCandError("");
    const mine = () => candGate.isCurrent(ticket) && viewRef.current.id === id && viewRef.current.seq === seq;
    try {
      const data = await fetchPreloadCandidates(id, query);
      if (!mine()) return;
      setCands(data);
      candShownRef.current = { id, q: query };
    } catch (e) {
      if (!mine()) return;
      setCandError(e instanceof Error ? e.message : "可放的运单读取失败");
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
          <h1>预装柜清单</h1>
          <p className={s.lead}>
            还没柜号时先把要装的货排进清单（每票填几箱），排进去<strong>不改运单状态、客户看不到</strong>。有了柜号再「确认装柜」，系统建柜、按清单一票一票装。
            同一票货，几张预装中的清单加起来不能超过它还剩的箱数；在装柜管理里直接装柜不拦，只会提醒。
          </p>
        </div>
        <a className={s.back} href="/staff/container-loading">← 回装柜管理</a>
      </div>

      <div className={s.bar}>
        <div className={s.tabs} role="tablist" aria-label="按状态看">
          {STATUS_TABS.map(([value, label]) => (
            <button key={value} type="button" role="tab" aria-selected={filter.status === value} className={filter.status === value ? s.tabOn : s.tab} style={filter.status === value ? ON : WHITE}
              onClick={() => setFilter({ status: value, q: filter.q })}>{label}</button>
          ))}
        </div>
        <input className={s.input} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜清单号、备注、运单号"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) setFilter({ status: filter.status, q: search.trim() }); }} />
        <button type="button" className={s.btn} style={WHITE} onClick={() => setFilter({ status: filter.status, q: search.trim() })}>搜索</button>
        <button type="button" className={s.btn} style={WHITE} onClick={() => setShowCreate(!showCreate)}>{showCreate ? "收起" : "+ 新建预装清单"}</button>
      </div>

      {showCreate && (
        <div className={s.create}>
          <p>先选仓库和海运 / 陆运（确认装柜时按它建柜，跟装柜管理新建柜子一样）；柜号等确认装柜时再填。</p>
          <div className={s.bar}>
            <select className={s.input} value={createForm.warehouseId} onChange={(e) => setCreateForm({ ...createForm, warehouseId: e.target.value })} aria-label="仓库">
              {WAREHOUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select className={s.input} value={createForm.transportMode} onChange={(e) => setCreateForm({ ...createForm, transportMode: e.target.value })} aria-label="运输方式">
              <option value="sea">海运</option>
              <option value="land">陆运</option>
            </select>
            <input className={s.input} value={createForm.note} maxLength={300} onChange={(e) => setCreateForm({ ...createForm, note: e.target.value })} placeholder="备注（可不填）" />
            <button type="button" className={s.primary} disabled={creating} onClick={() => void handleCreate()}>{creating ? "新建中…" : "新建"}</button>
          </div>
        </div>
      )}

      {listError && <p className={s.error} role="alert">{listError}</p>}

      <div className={s.grid} data-phone-view={isPhone ? (phoneDetail ? "detail" : "list") : undefined}>
        <div className={s.list}>
          {list.length === 0 ? (
            <p className={s.empty}>{filter.q ? "没有符合条件的清单" : filter.status === "open" ? "还没有预装中的清单，点「+ 新建预装清单」开始" : "没有清单"}</p>
          ) : list.map((p) => (
            <button key={p.id} type="button" className={p.id === selectedId ? s.rowOn : s.row} style={p.id === selectedId ? PICKED : WHITE} onClick={() => select(p.id)}>
              <div className={s.rowTop}>
                <span className={s.rowNo}>{p.preloadNo}</span>
                <span className={s.pill} data-status={p.status}>{PRELOAD_STATUS_ZH[p.status] ?? p.status}</span>
              </div>
              <div className={s.rowSub}>
                {MODE_ZH[p.transportMode] ?? p.transportMode} · {WAREHOUSE_ZH[p.warehouseId] ?? p.warehouseId} · {p.bills} 票 {p.pieces} 箱 · {beijingDate(p.createdAt)}
                {p.containerNo ? ` · 柜号 ${p.containerNo}` : ""}
              </div>
              {p.note && <div className={s.rowSub}>{p.note}</div>}
            </button>
          ))}
          {total > list.length && <p className={s.empty}>共 {total} 张，只显示最新的 {list.length} 张，请用搜索找更早的</p>}
        </div>

        <div className={s.detailWrap}>
          {isPhone && <button type="button" className={`${s.btn} ${s.phoneBack}`} style={WHITE} onClick={() => setPhoneDetail(false)}>‹ 返回清单列表</button>}
          {!selectedId ? (
            <div className={s.detail}><p className={s.empty}>在左边选一张清单，或新建一张</p></div>
          ) : !detail || detail.id !== selectedId ? (
            <div className={s.detail}>{detailError ? <p className={s.error} role="alert">{detailError}</p> : <p className={s.empty}>读取中…</p>}</div>
          ) : (
            <div className={s.detail}>
              <div className={s.detailHead}>
                <div>
                  <h2>{detail.preloadNo} <span className={s.pill} data-status={detail.status}>{PRELOAD_STATUS_ZH[detail.status] ?? detail.status}</span></h2>
                  <div className={s.meta}>
                    {MODE_ZH[detail.transportMode] ?? detail.transportMode} · {WAREHOUSE_ZH[detail.warehouseId] ?? detail.warehouseId} · 建于 {beijingDate(detail.createdAt)}
                    {isAdmin && detail.createdByName ? ` · ${detail.createdByName} 建` : ""}
                    {detail.status !== "open" && detail.closedAt ? ` · ${detail.status === "loaded" ? "确认装柜" : "取消"}于 ${beijingDate(detail.closedAt)}${isAdmin && detail.closedByName ? `（${detail.closedByName}）` : ""}` : ""}
                  </div>
                </div>
                <div className={s.actions}>
                  <a className={s.link} href={`/staff/container-loading/declaration?preload=${encodeURIComponent(detail.id)}`} target="_blank" rel="noopener noreferrer"
                    title="还没柜号时先在清单上整理报关资料；确认装柜时会带到柜子里">
                    报关资料{detail.customsVersion ? ` V${detail.customsVersion}` : ""} ↗
                  </a>
                  {open && (
                    <button type="button" className={cancelArmed ? s.dangerArmed : s.danger} style={cancelArmed ? ARMED : WHITE} disabled={!!busy}
                      onClick={() => {
                        if (!cancelArmed) { setCancelArmed(true); return; }
                        setCancelArmed(false);
                        void act("取消清单", async (id) => { await cancelPreload(id); setToast("预装清单已取消，占着的箱数都放回去了"); });
                      }}
                      onBlur={() => setCancelArmed(false)}>
                      {cancelArmed ? "再点一次：确定取消这张清单" : "取消清单"}
                    </button>
                  )}
                </div>
              </div>

              {confirmed && (
                <div className={s.done} role="status">
                  已确认装柜：柜号 {confirmed.containerNo}，装了 {confirmed.bills} 票{confirmed.partial ? `（其中 ${confirmed.partial} 票只装了一部分，剩下的还在原运单上）` : ""}。
                  {confirmed.customs.carried
                    ? <> 报关资料已从清单第 {confirmed.customs.fromVersion} 版带到柜子{confirmed.customs.reset.length ? `，这几票跟清单上存的不一样、请到柜子的报关资料里核对：${confirmed.customs.reset.join("、")}` : ""}。</>
                    : confirmed.customs.reset.length
                      ? " 清单上的报关资料跟装进去的货都对不上，没带过来；请到柜子的报关资料里照柜里的货重新做。"
                      : " 清单上没做过报关资料，柜子那边照常新建。"}
                  {" "}<a href="/staff/container-loading">去装柜管理看这个柜</a>
                  {" · "}<a href={`/staff/container-loading/declaration?id=${encodeURIComponent(confirmed.containerId)}`} target="_blank" rel="noopener noreferrer">柜子的报关资料 ↗</a>
                </div>
              )}
              {detail.status === "loaded" && !confirmed && (
                <div className={s.done}>
                  已确认装柜{detail.containerNo ? `：柜号 ${detail.containerNo}` : "（柜子已被删除）"}。清单只能看，不能再改。
                  {detail.containerId && <> <a href="/staff/container-loading">去装柜管理看这个柜</a></>}
                </div>
              )}
              {detail.status === "cancelled" && <div className={s.notice}>这张清单已经取消，占着的箱数都放回去了，只能看、不能再改。</div>}

              {open && noteDraft === null ? (
                <div className={s.meta}>备注：{detail.note || "（没有）"} <button type="button" className={s.btn} style={WHITE} onClick={() => setNoteDraft(detail.note)}>改备注</button></div>
              ) : open && noteDraft !== null ? (
                <div className={s.bar}>
                  <input className={s.input} style={{ flex: "1 1 240px" }} value={noteDraft} maxLength={300} onChange={(e) => setNoteDraft(e.target.value)} aria-label="备注" />
                  <button type="button" className={s.primary} disabled={!!busy}
                    onClick={() => void act("保存备注", async (id) => { await savePreloadNote(id, noteDraft); setNoteDraft(null); setToast("备注已保存"); })}>保存</button>
                  <button type="button" className={s.btn} style={WHITE} onClick={() => setNoteDraft(null)}>不改了</button>
                </div>
              ) : detail.note ? <div className={s.meta}>备注：{detail.note}</div> : null}

              {/* 装柜 / 取消以后：运单剩的箱数、重量方数都跟这张清单没关系了（装了多少看柜子），只留票数、箱数 */}
              <div className={s.metrics}>
                <div>运单<strong>{detail.totals.bills} 票</strong></div>
                <div>{detail.status === "loaded" ? "装了" : detail.status === "cancelled" ? "排过" : "箱数"}<strong>{detail.totals.pieces} 箱</strong></div>
                {open ? <>
                  <div>重量<strong>{num(detail.totals.weightKg, 2)} kg</strong></div>
                  <div>方数<strong>{num(detail.totals.volumeM3, 3)} m³</strong></div>
                </> : detail.status === "loaded" && <div>柜号<strong>{detail.containerNo ?? "（柜子已删）"}</strong></div>}
              </div>

              {open && detail.problems.length > 0 && (
                <div className={s.alert} role="alert">
                  这 {detail.problems.length} 票现在装不上，确认装柜前请先改箱数或移出（不改的话确认装柜会被挡住，一票都不装）：
                  <ul>{detail.problems.map((p) => <li key={p}>{p}</li>)}</ul>
                </div>
              )}
              {actionError && <p className={s.error} role="alert">{actionError}</p>}
              {detailError && <p className={s.error} role="alert">清单刷新没成功：{detailError}（下面显示的可能是旧的，请刷新页面后再操作）</p>}

              <div className={s.section}>
                <h3>清单里的运单（{detail.items.length} 票）</h3>
                {detail.items.length === 0 ? <p className={s.hint}>还没有运单。在下面粘贴运单号，或者从「能放的运单」里勾选。</p> : (
                  <div className={s.scroll}>
                    <table className={s.table}>
                      <thead><tr>
                        <th>运单号</th><th>唛头</th><th>品名</th><th>{open ? "状态" : "现在状态"}</th>
                        <th className={s.num}>{open ? "放几箱" : detail.status === "loaded" ? "装了几箱" : "排过几箱"}</th>
                        {open && <><th className={s.num}>还剩</th><th className={s.num}>别的清单占</th><th className={s.num}>重量 kg</th><th className={s.num}>方数 m³</th><th>操作</th></>}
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
                              <td className={s.status}>{shipmentStatusZh(it.currentStatus)}</td>
                              <td className={s.num}>
                                {open ? (
                                  <input className={`${s.input} ${s.pieces}`} inputMode="numeric" aria-label={`${it.trackingNo} 放几箱`}
                                    value={draft ?? String(it.pieces)} onChange={(e) => setPieceDrafts({ ...pieceDrafts, [it.id]: e.target.value })} />
                                ) : it.pieces}
                                {open && <div className={s.hint}>最多 {it.maxPieces}</div>}
                              </td>
                              {open && <>
                              <td className={s.num}>{it.remaining}</td>
                              <td className={s.num} title={it.others.map((o) => `${o.preloadNo} ${o.pieces} 箱`).join("、")}>{it.reservedOther || "—"}</td>
                              <td className={s.num}>{num(it.weightKg, 2)}</td>
                              <td className={s.num}>{num(it.volumeM3, 3)}</td>
                                <td>
                                  <div className={s.actions} style={{ flexWrap: "nowrap" }}>
                                    {changed && (
                                      <button type="button" className={s.primary} disabled={!!busy}
                                        onClick={() => {
                                          const n = draft!.trim();
                                          if (!/^[1-9]\d{0,5}$/.test(n)) { setActionError(`${it.trackingNo}：箱数要填正整数`); return; }
                                          void putAll(`改 ${it.trackingNo} 的箱数`, [{ trackingNo: it.trackingNo, pieces: Number(n) }]).then(() => {
                                            setPieceDrafts((d) => { const next = { ...d }; delete next[it.id]; return next; });
                                          });
                                        }}>改箱数</button>
                                    )}
                                    <button type="button" className={s.btn} style={WHITE} disabled={!!busy}
                                      onClick={() => void act("移出", async (id) => { await removePreloadItem(id, it.id); setToast(`${it.trackingNo} 已移出，占着的箱数放回去了`); })}>移出</button>
                                  </div>
                                </td>
                              </>}
                            </tr>
                            {/* 装不上 / 跟别的清单加起来超了：说明单独占一整行，不把运单号那一列撑宽 */}
                            {note && (
                              <tr className={s.noteRow}>
                                <td colSpan={open ? 10 : 5}>
                                  {it.problem && <div className={s.bad}>{it.trackingNo}：{it.problem}</div>}
                                  {it.warning && <div className={s.warn}>{it.trackingNo}：{it.warning}</div>}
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
                  <h3>{results.label}{results.label.startsWith("改 ") ? "" : `：放进去 ${results.rows.filter((r) => r.ok).length} 票${results.rows.some((r) => !r.ok) || results.bad.length ? `，没放进去 ${results.rows.filter((r) => !r.ok).length + results.bad.length} 票` : ""}`}</h3>
                  <div className={s.results}>
                    {results.bad.map((line) => <div key={`bad-${line}`} className={s.bad}>{line}：看不懂这一行（一行一个运单号，后面可以跟箱数）</div>)}
                    {results.rows.map((r, i) => (
                      <div key={`${r.trackingNo}-${i}`} className={r.ok ? s.ok : s.bad}>
                        {r.trackingNo}：{r.ok ? `${r.updated ? "改成" : "放了"} ${r.pieces} 箱` : r.message}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {open && (
                <div className={s.section}>
                  <h3>放运单</h3>
                  <p className={s.hint}>一行一个运单号（父单号），后面可以跟箱数，比如「YW123 5」；不填箱数 = 这张清单最多能放的全部。已经在清单里的再放一次就是改箱数。</p>
                  <textarea className={`${s.input} ${s.paste}`} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"YW20261220001\nYW20261220002 5"} aria-label="粘贴运单号" />
                  <div className={s.actions}>
                    <button type="button" className={s.primary} disabled={!!busy || adding || !paste.trim()}
                      onClick={() => { const { items, bad } = parsePasted(paste); void putAll("粘贴放运单", items, bad); }}>
                      {adding ? "放进去中…" : "放进清单"}
                    </button>
                  </div>
                  <div className={s.bar}>
                    <input className={s.input} value={candQuery} onChange={(e) => setCandQuery(e.target.value)} placeholder="搜运单号、唛头、品名"
                      onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void loadCands(candQuery); }} />
                    <button type="button" className={s.btn} style={WHITE} onClick={() => void loadCands(candQuery)}>找能放的运单</button>
                    {Object.keys(picked).length > 0 && (
                      <button type="button" className={s.primary} disabled={!!busy || adding || pickedBad.length > 0}
                        onClick={() => void putAll("勾选放运单", pickedItems)}>
                        把勾的 {Object.keys(picked).length} 票放进清单
                      </button>
                    )}
                  </div>
                  {pickedBad.length > 0 && <p className={s.error}>这几票的箱数要填正整数（不填 = 能放的全部）：{pickedBad.join("、")}</p>}
                  {candError && <p className={s.error} role="alert">{candError}</p>}
                  {cands && (
                    cands.items.length === 0 ? <p className={s.hint}>没有能放的运单（只列父单、还有没装走的箱数、海陆运对得上、不是整柜 / 待入库 / 已完结的）。</p> : (
                      <>
                        <p className={s.hint}>
                          共 {cands.items.length}{cands.truncated ? "+" : ""} 票能放{cands.items.length > CAND_SHOW ? `，下面只列最新的 ${CAND_SHOW} 票` : ""}
                          {cands.truncated || cands.items.length > CAND_SHOW ? "；找不到的请输入单号或唛头再搜" : ""}。勾上就放；箱数不填 = 这张最多能放的全部。
                        </p>
                        <div className={s.scroll} style={{ maxHeight: 360, overflowY: "auto" }}>
                          <table className={s.table}>
                            <thead><tr><th>放</th><th>运单号</th><th>唛头</th><th>品名</th><th className={s.num}>还剩</th><th className={s.num}>别的清单占</th><th className={s.num}>这张已放</th><th className={s.num}>最多能放</th><th className={s.num}>放几箱</th></tr></thead>
                            <tbody>
                              {cands.items.slice(0, CAND_SHOW).map((c) => {
                                const on = c.trackingNo in picked;
                                return (
                                  <tr key={c.shipmentId}>
                                    <td><input type="checkbox" aria-label={`放 ${c.trackingNo}`} checked={on} disabled={c.maxPieces <= 0}
                                      onChange={(e) => setPicked((p) => { const next = { ...p }; if (e.target.checked) next[c.trackingNo] = ""; else delete next[c.trackingNo]; return next; })} /></td>
                                    <td className={s.trk}>{c.trackingNo}</td>
                                    <td className={s.mark}>{c.clientId}</td>
                                    <td className={s.names}>{c.itemNames || "—"}</td>
                                    <td className={s.num}>{c.remaining}</td>
                                    <td className={s.num} title={c.others.map((o) => `${o.preloadNo} ${o.pieces} 箱`).join("、")}>{c.reservedOther || "—"}</td>
                                    <td className={s.num}>{c.inThisPreload || "—"}</td>
                                    <td className={s.num}>{c.maxPieces}</td>
                                    <td className={s.num}>
                                      {on && <input className={`${s.input} ${s.pieces}`} inputMode="numeric" placeholder={String(c.maxPieces)} aria-label={`${c.trackingNo} 放几箱`}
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
                  <h3 style={{ margin: 0, fontSize: 14 }}>有柜号了：确认装柜</h3>
                  <p className={s.hint}>
                    按这张清单建柜（{MODE_ZH[detail.transportMode] ?? detail.transportMode}、{WAREHOUSE_ZH[detail.warehouseId] ?? detail.warehouseId}），一票一票装进去：装了的拆出子单、运单变「已装柜」、客户能看到轨迹。
                    任何一票装不上就<strong>一票都不装</strong>、柜子也不建。{detail.customsVersion ? `清单上的报关资料（V${detail.customsVersion}）会带到柜子里。` : ""}
                  </p>
                  <div className={s.bar}>
                    <input className={s.input} value={confirmForm.containerNo} maxLength={40} onChange={(e) => { setConfirmForm({ ...confirmForm, containerNo: e.target.value }); setConfirmArmed(false); }} placeholder="柜号（必填）" aria-label="柜号" />
                    <input className={s.input} value={confirmForm.voyage} onChange={(e) => setConfirmForm({ ...confirmForm, voyage: e.target.value })} placeholder="船次" aria-label="船次" />
                    <input className={s.input} value={confirmForm.vesselName} onChange={(e) => setConfirmForm({ ...confirmForm, vesselName: e.target.value })} placeholder="船名" aria-label="船名" />
                    <button type="button" className={confirmArmed ? s.dangerArmed : s.primary} style={confirmArmed ? ARMED : undefined}
                      disabled={!!busy || !confirmForm.containerNo.trim() || detail.items.length === 0 || detail.problems.length > 0}
                      title={detail.problems.length ? "先把装不上的几票改好" : detail.items.length ? "" : "清单里还没有运单"}
                      onClick={() => {
                        if (!confirmArmed) { setConfirmArmed(true); return; }
                        setConfirmArmed(false);
                        const containerNo = confirmForm.containerNo.trim();
                        const carrierInfo = [confirmForm.voyage.trim(), confirmForm.vesselName.trim()].filter(Boolean).join(" / ") || undefined;
                        void act("确认装柜", async (id) => {
                          const r = await confirmPreload(id, { containerNo, carrierInfo, expectedItems: detail.items.map((i) => ({ id: i.id, pieces: i.pieces })) });
                          if (viewRef.current.id === id) setConfirmed(r);
                          setToast(r.message);
                        });
                      }}>
                      {busy === "确认装柜" ? "装柜中…" : confirmArmed ? `再点一次：建柜 ${confirmForm.containerNo.trim()}、装 ${detail.totals.bills} 票 ${detail.totals.pieces} 箱` : "确认装柜"}
                    </button>
                    {confirmArmed && <button type="button" className={s.btn} style={WHITE} onClick={() => setConfirmArmed(false)}>先不装</button>}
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
