"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  billDiffers, missingFields, needsEvidence, parseForm, parseNote, summary,
  type BillForm, type CustomsForm, type SheetView,
} from "../../../../../packages/shared-types/customs-sheet";
import { getOptionalSession } from "../../auth/auth-session";
import { fetchPhoto, fetchSheet, saveSheet } from "./api";
import BillRows from "./BillRows";
import s from "./sheet.module.css";

function fmt(n: number | null, digits = 0) {
  return n == null || !Number.isFinite(n) ? "待补" : n.toLocaleString("zh-CN", { maximumFractionDigits: digits });
}
const when = (v: string) => new Date(v).toLocaleString("zh-CN", { hour12: false });
const empty: CustomsForm = { date: "", bills: [] };

export default function Editor({ id }: { id: string }) {
  const [view, setView] = useState<SheetView>();
  const [form, setForm] = useState<CustomsForm>(empty);
  const [selected, setSelected] = useState(0);
  const [note, setNote] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState("加载中");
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

  const run = useCallback(async (label: string, work: (signal: AbortSignal, guard: () => void) => Promise<void>) => {
    if (active.current) return;
    const ctl = new AbortController();
    active.current = ctl;
    const guard = () => {
      ctl.signal.throwIfAborted();
      if (!owner.current || getOptionalSession()?.token !== owner.current) throw Error("登录信息已变化，请刷新页面");
    };
    setBusy(label); setError(""); setMessage("");
    try {
      guard();
      await work(ctl.signal, guard);
    } catch (e) {
      if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : "操作失败，请稍后重试");
    } finally {
      if (active.current === ctl) { active.current = null; setBusy(""); }
    }
  }, []);

  const show = useCallback((data: SheetView, version: number) => {
    setView(data); setSelected(version); setForm(data.form); setNote(""); setReviewed(false);
    setSearch(""); setIncomplete(false);
  }, []);
  const open = useCallback((version: number) => run("读取中", async (signal, guard) => {
    if (!id) throw Error("请先从装柜管理选择柜子");
    const data = await fetchSheet(id, version, signal);
    guard();
    show(data, version);
  }), [id, run, show]);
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
    if (!dirty || window.confirm("还有修改未保存。确定放弃修改并重新读取？")) void open(version);
  }
  if (!view) return <div className={s.page}>
    {busy || <div role="alert">{error} <button onClick={() => navigate(0)}>重新读取</button></div>}
  </div>;

  const { source, history, version, stale } = view;
  const record = history.find(v => v.version === version);
  const readOnly = !!selected;
  const diffCount = source.bills.filter((b, i) => billDiffers(b, form.bills[i])).length;
  const evidence = stale || needsEvidence(source, form, diffCount > 0);
  const originalWeight = source.bills.some(b => b.kg == null) ? null : source.bills.reduce((n, b) => n + (b.kg ?? 0), 0);
  const originalVolume = source.bills.reduce((n, b) => n + b.volume, 0);
  const save = () => run("正在保存", async (signal, guard) => {
    const body = {
      form: parseForm(source, form), baseVersion: view.latest, sourceHash: view.sourceHash,
      note: parseNote(note, evidence), reviewed,
    };
    const result = await saveSheet(id, body, signal);
    guard();
    show(result, 0);
    setMessage("已保存版本 V" + result.version + "，可随时查看或重新导出");
  });
  const download = () => run("正在整理图片", async (signal, guard) => {
    // 重新从服务器读留档版本。当前编辑页还要核对是否有同事已另存或柜货变化。
    const stored = await fetchSheet(id, selected, signal);
    guard();
    if (stored.version !== version || !version || stored.stale) throw Error("柜内资料已更新，请重新读取或从历史版本导出");
    const { buildCustomsWorkbook, toSheetPhoto, templatePath } = await import("./workbook");
    const response = await fetch(templatePath, { signal, cache: "no-store" });
    if (!response.ok) throw Error("报关模板加载失败，请稍后重试");
    const template = await response.arrayBuffer();
    guard();
    const file = await buildCustomsWorkbook(stored, version, async (imageId, frame) => {
      guard();
      return toSheetPhoto(await fetchPhoto(id, imageId, version, signal), frame);
    }, template);
    guard();
    const url = URL.createObjectURL(new Blob([file.bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setMessage("已生成 " + file.name);
  });
  const query = search.trim().toLowerCase();
  const bills = form.bills.map((bill, i) => ({ bill, i, base: source.bills[i] })).filter(({ bill, base }) =>
    (!incomplete || bill.lines.some(l => missingFields(l).length) || bill.lines.reduce((a, l) => a + Number(l.boxes), 0) !== base.loaded)
    && (!query || [bill.reference, base.mark, base.shipmentNo, ...bill.lines.map(l => l.name)].some(x => x.toLowerCase().includes(query))));
  return <section className={s.page} aria-busy={!!busy}>
    <div className={s.between}>
      <div>
        <h2>{source.containerNo} <span className={s.pill}>{readOnly ? "历史版本 · 只读" : dirty ? "未保存" : version ? "V" + version : "待建档"}</span></h2>
        <p>仅用于整理报关资料，不回写物流、运费和客户轨迹。请按原始凭证核对。</p>
      </div>
      <div className={s.actions}>
        <button disabled={!!busy} onClick={() => navigate(0)}>{readOnly ? "返回当前版本" : "重新读取"}</button>
        {!readOnly && <button className={s.primary} disabled={!!busy || !form.bills.length || (!dirty && !!version) || (stale && !reviewed)}
          onClick={() => void save()}>保存版本</button>}
        <button className={s.download} disabled={!!busy || dirty || !version} onClick={() => void download()}
          title={dirty || !version ? "请先保存版本" : "下载所选版本的整柜清单"}>{totals.draft ? "导出草稿" : "导出 Excel"}</button>
      </div>
    </div>
    <div className={s.metrics}>
      <div>运单 / 明细<strong>{form.bills.length} 票 · {totals.rows} 行</strong></div>
      <div>件数<strong>{fmt(totals.count)} 件</strong></div>
      <div>总数量 · PCS<strong>{fmt(totals.units)}</strong></div>
      <div>申报重量 · kg<strong>{fmt(totals.weight, 4)}</strong>物流 {fmt(originalWeight, 2)}</div>
      <div>申报体积 · m³<strong>{fmt(totals.volume, 3)}</strong>物流 {fmt(originalVolume, 3)}</div>
    </div>
    <div className={s.tools}>
      <label>装柜日期 <input type="date" value={form.date} disabled={readOnly || !!busy}
        onChange={e => { setForm({ ...form, date: e.target.value }); setMessage(""); }} /></label>
      <label>修改历史 <select aria-label="修改历史" disabled={!!busy} value={selected} onChange={e => navigate(Number(e.target.value))}>
        <option value={0}>当前资料{view.latest ? " · V" + view.latest : ""}</option>
        {history.map(h => <option key={h.version} value={h.version}>V{h.version} · {when(h.createdAt)}{h.authorName ? " · " + h.authorName : ""}</option>)}
      </select></label>
      {!readOnly && <label className={s.reason}>{evidence ? "差异依据 *" : "修改说明"}
        <input type="text" maxLength={300} value={note} disabled={!!busy} placeholder={evidence ? "请写明复核依据，如装箱单编号" : "随版本留档，不写入清单"}
          onChange={e => { setNote(e.target.value); setMessage(""); }} /></label>}
    </div>
    {record && <details key={selected + ":" + version} className={s.log}>
      <summary>V{version}{record.authorName ? " · " + record.authorName : ""} · {when(record.createdAt)}　{record.note || "查看本次修改"}（{view.changes.length}）</summary>
      <ul>{view.changes.map((text, i) => <li key={i}>{text}</li>)}</ul>
    </details>}
    {stale && <div className={s.attention} role="alert">
      柜内资料已变化。原版本仍在历史中，变动票已按当前货物重新带入，请重新核对：{view.resetBills.join("、") || "柜号或装柜日期"}。
      <label><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} /> 已核对最新柜货</label>
    </div>}
    <div className={s.between}>
      <div className={s.actions}>
        <input type="search" aria-label="查找运单" placeholder="搜唛头、运单号或品名" value={search} onChange={e => setSearch(e.target.value)} />
        <label><input type="checkbox" checked={incomplete} onChange={e => setIncomplete(e.target.checked)} /> 只看待补</label>
      </div>
      <span className={s.sub}>{diffCount > 0 && <b className={s.warn}>{diffCount} 票有差异　</b>}显示 {bills.length} 票 · 导出和合计始终按整柜　{totals.draft ? `待补 ${totals.missing} 行${form.date ? "" : " / 装柜日期"}，仅导出草稿` : "资料齐全"}</span>
    </div>
    {(error || message || busy) && <div role={error ? "alert" : "status"} className={error ? s.attention : s.notice}>{busy || error || message}</div>}
    {bills.length ? <div className={s.scroll}>
      <table aria-label="报关清单">
        <thead><tr>{["图片", "名称", "件数", "单箱 PCS", "总数量", "单件 kg", "总重 kg", "长 cm", "宽 cm", "高 cm", "体积 m³", "材质", "货值", "核对"].map(h => <th key={h}>{h}</th>)}</tr></thead>
        {bills.map(({ bill, i, base }) => <BillRows key={base.id + ":" + selected} id={id} index={i} bill={bill} base={base}
          version={selected} busy={!!busy} onUpdate={updateBill} />)}
      </table>
    </div> : <p>{form.bills.length ? "当前条件下没有符合的票。" : "这个柜还没有货物。如需旧清单，请在修改历史中选择版本。"}</p>}
  </section>;
}
