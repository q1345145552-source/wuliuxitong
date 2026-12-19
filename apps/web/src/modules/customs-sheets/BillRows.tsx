"use client";

import { memo, useEffect, useRef, useState } from "react";
import {
  billDiffers, differs, labels, lineTotals, missingFields, needsAllocation,
  type BillForm, type CustomsBill, type CustomsLine, type Field,
} from "../../../../../packages/shared-types/customs-sheet";
import { fetchPhoto, type SheetScope } from "./api";
import s from "./sheet.module.css";

type PhotoProps = { scope: SheetScope; version: number; imageId: string };
function Picture({ scope, version, imageId }: PhotoProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const io = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      io.disconnect();
      fetchPhoto(scope, imageId, version, controller.signal).then(url => {
        if (!controller.signal.aborted) setSrc(url);
      }).catch(() => { if (!controller.signal.aborted) setSrc("failed"); });
    });
    io.observe(ref.current!);
    return () => { io.disconnect(); controller.abort(); };
  }, [scope, version, imageId]);
  return <span ref={ref} className={s.picture}>
    {!src ? "加载中" : src === "failed" ? "图不可用" : <img alt="产品图片" src={src} />}
  </span>;
}

function PhotoCell({ scope, version, imageId, choices, disabled, select }: PhotoProps & {
  choices: string[]; disabled: boolean; select: (value: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const choose = (photo: string) => { select(photo); dialog.current?.close(); };
  if (version && !imageId) return <>—</>;
  if (!choices.length) return <span className={s.sub} title="请在原运单补充产品图，再重新读取柜内资料">暂无图</span>;
  return <>
    <button type="button" className={s.thumb} disabled={disabled}
      onClick={() => { setOpen(true); dialog.current?.showModal(); }} aria-label={imageId ? "查看配图" : "选择产品图"}>
      {imageId ? <Picture key={imageId + ":" + version} {...{ scope, version, imageId }} /> : "选图 (" + choices.length + ")"}
    </button>
    <dialog className={s.dialog} ref={dialog} onClose={() => setOpen(false)} aria-label="本票产品图">
      <div className={s.between}>
        <strong>{version ? "版本配图" : "选择本票产品图"}</strong>
        <button type="button" onClick={() => dialog.current?.close()}>关闭</button>
      </div>
      <div className={s.photos}>
        {open && (version ? <Picture {...{ scope, version, imageId }} /> : choices.map((photo, i) =>
          <button type="button" key={photo} onClick={() => choose(photo)} aria-pressed={imageId === photo}>
            <Picture scope={scope} version={0} imageId={photo} />使用第 {i + 1} 张
          </button>))}
      </div>
      {!version && <button type="button" onClick={() => choose("")}>暂不配图</button>}
    </dialog>
  </>;
}

type Props = {
  scope: SheetScope; version: number; busy: boolean; index: number;
  base: CustomsBill; bill: BillForm; onUpdate: (i: number, bill: BillForm) => void;
};
function fmt(n: number | null, places: number) {
  return n == null || !Number.isFinite(n) ? "—" : Number(n.toFixed(places)).toLocaleString("zh-CN", { maximumFractionDigits: places });
}

export default memo(function BillRows({ scope, version, busy, index, base, bill, onUpdate }: Props) {
  const split = needsAllocation(base);
  const allocated = bill.lines.reduce((n, l) => n + Number(l.boxes), 0);
  const disabled = !!version || busy;
  return <tbody>
    <tr className={s.batch}><td colSpan={14}>
      <div className={s.group}>
        <strong>{base.mark}</strong>
        <label>运单号 <input aria-label={base.shipmentNo + " 申报运单号"} value={bill.reference}
          disabled={disabled} maxLength={100} onChange={e => onUpdate(index, { ...bill, reference: e.target.value })} /></label>
        {/* 预装清单上还没装柜、没有子单：写的是父单号和打算装的件数（2026-12-20） */}
        <span>{scope.kind === "preload" ? "物流单号" : "物流子单"} {base.shipmentNo}</span>
        <span>{scope.kind === "preload" ? "预装" : "实装"} {base.loaded} 件 · {fmt(base.kg, 2)} kg · {fmt(base.volume, 3)} m³</span>
        {billDiffers(base, bill) && <b className={s.warn}>与物流记录有差异</b>}
        {split && <b className={allocated === base.loaded ? s.ok : s.warn}>分柜 · 已分 {allocated} / {base.loaded} 件</b>}
      </div>
    </td></tr>
    {bill.lines.map((line, j) => {
      const p = base.products[j];
      const actual = lineTotals(line);
      const missing = missingFields(line);
      const update = (patch: Partial<CustomsLine>) => {
        const lines = bill.lines.slice();
        lines[j] = { ...line, ...patch };
        onUpdate(index, { ...bill, lines });
      };
      const cell = (field: Field, original?: number | string | null) => {
        const changed = original != null && (typeof original === "number" ? original !== Number(line[field]) : original !== line[field]);
        const text = field === "material" || field === "name" || field === "value";
        return <td className={changed ? s.changed : undefined}>
          <input aria-label={`${base.shipmentNo} 第${j + 1}行${labels[field]}`}
            disabled={disabled} maxLength={field === "name" ? 300 : 160}
            inputMode={text ? "text" : field === "pcs" || field === "boxes" ? "numeric" : "decimal"}
            value={line[field]} placeholder={missing.includes(field) ? "待补" : "—"}
            title={line[field] || labels[field]} onChange={e => update({ [field]: e.target.value })} />
          {changed && <small>原 {original}</small>}
        </td>;
      };
      return <tr key={line.id} className={Number(line.boxes) === 0 ? s.empty : ""}>
        <td><PhotoCell scope={scope} version={version} imageId={line.photo} disabled={busy}
          choices={base.photos} select={photo => update({ photo })} /></td>
        {cell("name", p.name)}
        {split ? <td><input aria-label={`${base.shipmentNo} 第${j + 1}行分柜件数`} disabled={disabled}
          inputMode="numeric" value={line.boxes} onChange={e => update({ boxes: e.target.value })} /><small>最多 {p.boxes}</small></td>
          : <td className={s.number}>{line.boxes}</td>}
        {cell("pcs", p.pcs)}
        <td className={s.number}>{fmt(actual.units, 0)}</td>
        {cell("kg", p.kg)}
        <td className={s.number}>{fmt(actual.weight, 4)}</td>
        {cell("length", p.length)}{cell("width", p.width)}{cell("height", p.height)}
        <td className={s.number}>{fmt(actual.volume, 6)}</td>
        {cell("material")}{cell("value")}
        <td>{actual.count === 0 ? "未装" : <>
          {differs(line, p) && <span className={s.warn}>有差异 </span>}
          {missing.length ? <span className={s.warn} title={missing.map(k => labels[k]).join("、")}>待补 {missing.length} 项</span>
            : <span className={s.ok}>齐全</span>}
        </>}</td>
      </tr>;
    })}
  </tbody>;
});
