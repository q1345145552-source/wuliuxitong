"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  billDiffers, missingFields, needsEvidence, parseForm, parseNote, summary,
  type BillForm, type CustomsForm, type SheetView,
} from "../../../../../packages/shared-types/customs-sheet";
import { getOptionalSession } from "../../auth/auth-session";
import { fetchPhoto, fetchSheet, saveSheet, type SheetScope } from "./api";
import BillRows from "./BillRows";
import s from "./sheet.module.css";
// 员工端「中文 / ไทย」（第 106 轮）：只翻界面；报关单内容、修改记录、导出的 Excel 照旧中文
import type { StaffMsgKey } from "../staff-i18n/messages";
import { staffErrorNow, staffTextNow, useStaffLang } from "../staff-i18n/useStaffLang";

/** 数字照旧按中文格式写（报关数据）；空的写「待补」（界面文字，跟着语言） */
function fmt(pending: string, n: number | null, digits = 0) {
  return n == null || !Number.isFinite(n) ? pending : n.toLocaleString("zh-CN", { maximumFractionDigits: digits });
}
const HEADERS: StaffMsgKey[] = ["csH_photo", "csH_name", "csH_boxes", "csH_pcs", "csH_units", "csH_kg", "csH_weight", "csH_length", "csH_width", "csH_height", "csH_volume", "csH_material", "csH_value", "csH_check"];
const when = (v: string) => new Date(v).toLocaleString("zh-CN", { hour12: false });
const empty: CustomsForm = { date: "", bills: [] };

/** kind：这份报关资料挂在柜子上，还是挂在预装柜清单上（2026-12-20 先做清单、再装柜） */
export default function Editor({ kind, id }: { kind: SheetScope["kind"]; id: string }) {
  // 同一个对象一直用下去：行组件和产品图按它判断要不要重新取（每次渲染换一个新对象就会一直重取）
  const scope = useMemo<SheetScope>(() => ({ kind, id }), [kind, id]);
  const { t } = useStaffLang();
  const [view, setView] = useState<SheetView>();
  const [form, setForm] = useState<CustomsForm>(empty);
  const [selected, setSelected] = useState(0);
  const [note, setNote] = useState("");
  const [reviewed, setReviewed] = useState(false);
  /** 正在做的事：存词条键，显示时按当前语言翻；空串 = 没在忙 */
  const [busy, setBusy] = useState<StaffMsgKey | "">("csBusyLoading");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [incomplete, setIncomplete] = useState(false);
  const active = useRef<AbortController | null>(null);
  const owner = useRef(getOptionalSession()?.token);
  const dirty = !!view && (view.form !== form || !!note);
  const totals = useMemo(() => summary(form), [form]);
  const updateBill = useCallback((index: number, bill: BillForm) => {
    setForm(old => {
      const bills = old.bills.slice();
      bills[index] = bill;
      return { ...old, bills };
    });
    setMessage("");
  }, []);

  const run = useCallback(async (label: StaffMsgKey, work: (signal: AbortSignal, guard: () => void) => Promise<void>) => {
    if (active.current) return;
    const ctl = new AbortController();
    active.current = ctl;
    const guard = () => {
      ctl.signal.throwIfAborted();
      if (!owner.current || getOptionalSession()?.token !== owner.current) throw Error(staffTextNow("csLoginChanged"));
    };
    setBusy(label); setError(""); setMessage("");
    try {
      guard();
      await work(ctl.signal, guard);
    } catch (e) {
      if (!ctl.signal.aborted) setError(staffErrorNow(e, "csOpFailed"));
    } finally {
      if (active.current === ctl) { active.current = null; setBusy(""); }
    }
  }, []);

  const show = useCallback((data: SheetView, version: number) => {
    setView(data); setSelected(version); setForm(data.form); setNote(""); setReviewed(false);
    setSearch(""); setIncomplete(false);
  }, []);
  const open = useCallback((version: number) => run("csBusyReading", async (signal, guard) => {
    if (!scope.id) throw Error(staffTextNow(scope.kind === "preload" ? "csPickPreload" : "csPickContainer"));
    let data = await fetchSheet(scope, version, signal);
    guard();
    // 预装清单确认装柜 / 取消以后只读：直接打开最后存的那一版（货已经装走了，再按清单现在的样子起一份没有意义）
    if (!version && !data.sheet.editable && data.latest) {
      version = data.latest;
      data = await fetchSheet(scope, version, signal);
      guard();
    }
    show(data, version);
  }), [scope, run, show]);
  useEffect(() => {
    void open(0);
    return () => { active.current?.abort(); active.current = null; };
  }, [open]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function navigate(version: number) {
    if (!dirty || window.confirm(t("csDiscardConfirm"))) void open(version);
  }
  if (!view) return <div className={s.page}>
    {busy ? t(busy) : <div role="alert">{error} <button onClick={() => navigate(0)}>{t("csReload")}</button></div>}
  </div>;

  const { source, history, version, stale, sheet } = view;
  const record = history.find(v => v.version === version);
  const preload = sheet.kind === "preload";
  const goods = t(preload ? "csGoodsPreload" : "csGoodsContainer");
  const pending = t("csPending");
  const readOnly = !!selected || !sheet.editable;
  const diffCount = source.bills.filter((b, i) => billDiffers(b, form.bills[i])).length;
  const evidence = stale || needsEvidence(source, form, diffCount > 0);
  const originalWeight = source.bills.some(b => b.kg == null) ? null : source.bills.reduce((n, b) => n + (b.kg ?? 0), 0);
  const originalVolume = source.bills.reduce((n, b) => n + b.volume, 0);
  /* 物流子单号 → 给人看的号（2026-12-30 没分柜不显示 -1 第二批，后台 shownNos 只列不一样的）：每票标题、校验报错、「货物已变化」名单、
     搜索都用它，跟装柜管理页面上一样。只给人看，存的、比的照旧是真号 */
  const shownOf = (no: string) => view.shownNos?.[no] ?? no;
  const save = () => run("csBusySaving", async (signal, guard) => {
    const body = {
      form: parseForm(source, form, (b) => shownOf(b.shipmentNo)), baseVersion: view.latest, sourceHash: view.sourceHash,
      note: parseNote(note, evidence), reviewed,
    };
    const result = await saveSheet(scope, body, signal);
    guard();
    show(result, 0);
    setMessage(staffTextNow("csSaved", { v: result.version }));
  });
  const download = () => run("csBusyPhotos", async (signal, guard) => {
    // 重新从服务器读留档版本。当前编辑页还要核对是否有同事已另存或柜货变化。
    const stored = await fetchSheet(scope, selected, signal);
    guard();
    if (stored.version !== version || !version || stored.stale) throw Error(staffTextNow("csGoodsUpdated", { goods: staffTextNow(preload ? "csGoodsPreload" : "csGoodsContainer") }));
    // 从预装清单带过来、只存了一部分票的那一版：导出会少几票，不许导（2026-12-20，dsh 第 2 轮）
    if (stored.omitted?.length) throw Error(staffTextNow("csOmittedExport", { n: stored.omitted.length, list: stored.omitted.join(staffTextNow("csListComma")) }));
    const { buildCustomsWorkbook, toSheetPhoto, templatePath } = await import("./workbook");
    const response = await fetch(templatePath, { signal, cache: "no-store" });
    if (!response.ok) throw Error(staffTextNow("csTemplateFailed"));
    const template = await response.arrayBuffer();
    guard();
    const file = await buildCustomsWorkbook(stored, version, async (imageId, frame) => {
      guard();
      return toSheetPhoto(await fetchPhoto(scope, imageId, version, signal), frame);
    }, template);
    guard();
    const url = URL.createObjectURL(new Blob([file.bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setMessage(staffTextNow("csGenerated", { name: file.name }));
  });
  const query = search.trim().toLowerCase();
  const bills = form.bills.map((bill, i) => ({ bill, i, base: source.bills[i] })).filter(({ bill, base }) =>
    (!incomplete || bill.lines.some(l => missingFields(l).length) || bill.lines.reduce((a, l) => a + Number(l.boxes), 0) !== base.loaded)
    && (!query || [bill.reference, base.mark, base.shipmentNo, shownOf(base.shipmentNo), ...bill.lines.map(l => l.name)].some(x => x.toLowerCase().includes(query))));
  return <section className={s.page} aria-busy={!!busy}>
    <div className={s.between}>
      <div>
        <h2>{preload ? t("csPreloadTitle", { no: sheet.no }) : source.containerNo} <span className={s.pill}>{!sheet.editable ? (version ? t("csVReadOnly", { v: version }) : t("csReadOnly")) : readOnly ? t("csHistoryReadOnly") : dirty ? t("csUnsaved") : version ? "V" + version : t("csNoVersion")}</span></h2>
        <p>{t("csIntro")}{preload && sheet.editable && t("csIntroPreload")}</p>
      </div>
      <div className={s.actions}>
        <button disabled={!!busy} onClick={() => navigate(0)}>{readOnly && sheet.editable ? t("csBackToCurrent") : t("csReload")}</button>
        {!readOnly && <button className={s.primary} disabled={!!busy || !form.bills.length || (!dirty && !!version) || (stale && !reviewed)}
          onClick={() => void save()}>{t("csSaveVersion")}</button>}
        <button className={s.download} disabled={!!busy || dirty || !version || !!view.omitted?.length} onClick={() => void download()}
          title={view.omitted?.length ? t("csOmittedTitle") : dirty || !version ? t("csSaveFirst") : t("csDownloadTitle")}>{totals.draft ? t("csExportDraft") : t("csExportExcel")}</button>
      </div>
    </div>
    <div className={s.metrics}>
      <div>{t("csMBills")}<strong>{t("csBillsRows", { bills: form.bills.length, rows: totals.rows })}</strong></div>
      <div>{t("csMCount")}<strong>{t("csPiecesUnit", { n: fmt(pending, totals.count) })}</strong></div>
      <div>{t("csMUnits")}<strong>{fmt(pending, totals.units)}</strong></div>
      <div>{t("csMWeight")}<strong>{fmt(pending, totals.weight, 4)}</strong>{t("csLogistics", { n: fmt(pending, originalWeight, 2) })}</div>
      <div>{t("csMVolume")}<strong>{fmt(pending, totals.volume, 3)}</strong>{t("csLogistics", { n: fmt(pending, originalVolume, 3) })}</div>
    </div>
    <div className={s.tools}>
      <label>{t("csLoadDate")} <input type="date" value={form.date} disabled={readOnly || !!busy}
        onChange={e => { setForm({ ...form, date: e.target.value }); setMessage(""); }} /></label>
      <label>{t("csHistory")} <select aria-label={t("csHistory")} disabled={!!busy} value={selected} onChange={e => navigate(Number(e.target.value))}>
        <option value={0}>{t("csCurrent")}{view.latest ? " · V" + view.latest : ""}</option>
        {history.map(h => <option key={h.version} value={h.version}>V{h.version} · {when(h.createdAt)}{h.authorName ? " · " + h.authorName : ""}</option>)}
      </select></label>
      {!readOnly && <label className={s.reason}>{evidence ? t("csEvidence") : t("csChangeNote")}
        <input type="text" maxLength={300} value={note} disabled={!!busy} placeholder={evidence ? t("csEvidencePh") : t("csNotePh")}
          onChange={e => { setNote(e.target.value); setMessage(""); }} /></label>}
    </div>
    {record && <details key={selected + ":" + version} className={s.log}>
      <summary>V{version}{record.authorName ? " · " + record.authorName : ""} · {when(record.createdAt)}　{record.note || t("csViewChanges")}{t("csCountParen", { n: view.changes.length })}</summary>
      <ul>{view.changes.map((text, i) => <li key={i}>{text}</li>)}</ul>
    </details>}
    {!sheet.editable && <div className={s.attention} role="status">
      {sheet.status === "loaded"
        ? <>{t("csLoadedNoticeA", { no: sheet.containerNo ? t("csLoadedNoticeNo", { no: sheet.containerNo }) : "" })}{sheet.containerId
          ? <a href={"/staff/container-loading/declaration?id=" + encodeURIComponent(sheet.containerId)}>{t("csContainerSheet")}</a> : t("csContainerSheet")}{t("csLoadedNoticeB")}</>
        : t("csCancelledNotice")}
    </div>}
    {!!view.omitted?.length && <div className={s.attention} role="status">
      {/* 缺的那几票存在快照里是真号，显示时换成给人看的号（2026-12-30 第二批） */}
      {/* 缺票名单照写当时的真号：只存了号、证明不了还是现在柜里同号那张货（2026-12-30 第二批 dsh 审查第 2 轮），后台也不换 */}
      {t("csOmittedNotice", { n: source.bills.length, list: view.omitted.join(t("csListComma")) })}
    </div>}
    {stale && <div className={s.attention} role="alert">
      {/* 名单里柜里还在的票换成给人看的号；「已移出 …」那几张子单已经卸掉了，照旧写当时的号（2026-12-30 第二批） */}
      {t("csStale", { goods, list: view.resetBills.map(shownOf).join(t("csListComma")) || t(preload ? "csStalePreload" : "csStaleContainer") })}
      <label><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} /> {t("csReviewed")}</label>
    </div>}
    <div className={s.between}>
      <div className={s.actions}>
        <input type="search" aria-label={t("csFindAria")} placeholder={t("csSearchPh")} value={search} onChange={e => setSearch(e.target.value)} />
        <label><input type="checkbox" checked={incomplete} onChange={e => setIncomplete(e.target.checked)} /> {t("csOnlyPending")}</label>
      </div>
      <span className={s.sub}>{diffCount > 0 && <b className={s.warn}>{t("csDiffBills", { n: diffCount })}</b>}{t("csShowing", { n: bills.length })}{totals.draft ? t("csDraftInfo", { n: totals.missing, date: form.date ? "" : t("csDraftDate") }) : t("csComplete")}</span>
    </div>
    {(error || message || busy) && <div role={error ? "alert" : "status"} className={error ? s.attention : s.notice}>{busy ? t(busy) : error || message}</div>}
    {!sheet.editable && !view.latest ? <p>{t("csNoSheet")}</p> : bills.length ? <div className={s.scroll}>
      <table aria-label={t("csTableAria")}>
        <thead><tr>{HEADERS.map(h => <th key={h}>{t(h)}</th>)}</tr></thead>
        {bills.map(({ bill, i, base }) => <BillRows key={base.id + ":" + selected} scope={scope} index={i} bill={bill} base={base}
          shownNo={shownOf(base.shipmentNo)} ownParent={view.parentNos?.includes(base.shipmentNo) === true} version={selected} busy={!!busy} onUpdate={updateBill} />)}
      </table>
    </div> : <p>{form.bills.length ? t("csNoMatchBills") : t(preload ? "csPreloadEmpty" : "csContainerEmpty") + t("csPickHistory")}</p>}
  </section>;
}
