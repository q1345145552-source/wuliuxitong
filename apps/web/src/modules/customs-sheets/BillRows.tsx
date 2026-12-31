"use client";

import { memo, useEffect, useRef, useState } from "react";
import {
  billDiffers, differs, labels, lineTotals, missingFields, needsAllocation,
  type BillForm, type CustomsBill, type CustomsLine, type Field,
} from "../../../../../packages/shared-types/customs-sheet";
import { fetchPhoto, type SheetScope } from "./api";
import s from "./sheet.module.css";
// 员工端「中文 / ไทย」（第 106 轮）：只翻界面；栏目名在泰语时用对照表，中文照旧用共享的 labels
import { CUSTOMS_FIELD_TH } from "../staff-i18n/labels";
import { useStaffLang } from "../staff-i18n/useStaffLang";

type PhotoProps = { scope: SheetScope; version: number; imageId: string };
function Picture({ scope, version, imageId }: PhotoProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState("");
  const { t } = useStaffLang();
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
    {!src ? t("csImgLoading") : src === "failed" ? t("csImgFailed") : <img alt={t("csImgAlt")} src={src} />}
  </span>;
}

function PhotoCell({ scope, version, imageId, choices, disabled, select }: PhotoProps & {
  choices: string[]; disabled: boolean; select: (value: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const { t } = useStaffLang();
  const choose = (photo: string) => { select(photo); dialog.current?.close(); };
  if (version && !imageId) return <>—</>;
  if (!choices.length) return <span className={s.sub} title={t("csNoPhotoTitle")}>{t("csNoPhoto")}</span>;
  return <>
    <button type="button" className={s.thumb} disabled={disabled}
      onClick={() => { setOpen(true); dialog.current?.showModal(); }} aria-label={imageId ? t("csViewPhoto") : t("csPickPhoto")}>
      {imageId ? <Picture key={imageId + ":" + version} {...{ scope, version, imageId }} /> : t("csPickN", { n: choices.length })}
    </button>
    <dialog className={s.dialog} ref={dialog} onClose={() => setOpen(false)} aria-label={t("csBillPhotos")}>
      <div className={s.between}>
        <strong>{version ? t("csVersionPhoto") : t("csPickBillPhoto")}</strong>
        <button type="button" onClick={() => dialog.current?.close()}>{t("csClose")}</button>
      </div>
      <div className={s.photos}>
        {open && (version ? <Picture {...{ scope, version, imageId }} /> : choices.map((photo, i) =>
          <button type="button" key={photo} onClick={() => choose(photo)} aria-pressed={imageId === photo}>
            <Picture scope={scope} version={0} imageId={photo} />{t("csUseNth", { n: i + 1 })}
          </button>))}
      </div>
      {!version && <button type="button" onClick={() => choose("")}>{t("csNoPhotoChoice")}</button>}
    </dialog>
  </>;
}

type Props = {
  scope: SheetScope; version: number; busy: boolean; index: number;
  base: CustomsBill; bill: BillForm; onUpdate: (i: number, bill: BillForm) => void;
  /** 给人看的号（2026-12-30 没分柜不显示 -1 第二批）：没分柜的子单是原单号，不传就是物流子单号 */
  shownNo?: string;
  /** 这一票本身就是原单（6 月以前原单直接进柜的老样子，同上第二批 Codex 第 1 轮）：标题写「物流单号」 */
  ownParent?: boolean;
};
function fmt(n: number | null, places: number) {
  return n == null || !Number.isFinite(n) ? "—" : Number(n.toFixed(places)).toLocaleString("zh-CN", { maximumFractionDigits: places });
}

export default memo(function BillRows({ scope, version, busy, index, base, bill, onUpdate, shownNo, ownParent }: Props) {
  // 没分柜的子单对外就是原单号、老样子原单直接进柜的本来就是原单：标题写「物流单号」，不写「物流子单」（2026-12-30 第二批）；读屏文字跟着写同一个号
  const no = shownNo || base.shipmentNo;
  const notChild = scope.kind !== "preload" && (no !== base.shipmentNo || ownParent === true);
  const split = needsAllocation(base);
  const allocated = bill.lines.reduce((n, l) => n + Number(l.boxes), 0);
  const disabled = !!version || busy;
  const { lang, t } = useStaffLang();
  const fieldName = (field: Field) => (lang === "th" ? CUSTOMS_FIELD_TH[field] : labels[field]);
  return <tbody>
    <tr className={s.batch}><td colSpan={14}>
      <div className={s.group}>
        <strong>{base.mark}</strong>
        <label>{t("csRef")} <input aria-label={t("csRefAria", { no })} value={bill.reference}
          disabled={disabled} maxLength={100} onChange={e => onUpdate(index, { ...bill, reference: e.target.value })} /></label>
        {/* 预装清单上还没装柜、没有子单：写的是父单号和打算装的件数（2026-12-20） */}
        <span>{t(scope.kind === "preload" || notChild ? "csLogNo" : "csLogChild")} {no}</span>
        <span>{t("csLoadedLine", { kind: t(scope.kind === "preload" ? "csPreloaded" : "csLoadedActual"), n: base.loaded, kg: fmt(base.kg, 2), m3: fmt(base.volume, 3) })}</span>
        {billDiffers(base, bill) && <b className={s.warn}>{t("csDiffers")}</b>}
        {split && <b className={allocated === base.loaded ? s.ok : s.warn}>{t("csSplit", { a: allocated, b: base.loaded })}</b>}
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
          <input aria-label={t("csCellAria", { no, row: j + 1, field: fieldName(field) })}
            disabled={disabled} maxLength={field === "name" ? 300 : 160}
            inputMode={text ? "text" : field === "pcs" || field === "boxes" ? "numeric" : "decimal"}
            value={line[field]} placeholder={missing.includes(field) ? t("csPending") : "—"}
            title={line[field] || fieldName(field)} onChange={e => update({ [field]: e.target.value })} />
          {changed && <small>{t("csOriginal", { v: original })}</small>}
        </td>;
      };
      return <tr key={line.id} className={Number(line.boxes) === 0 ? s.empty : ""}>
        <td><PhotoCell scope={scope} version={version} imageId={line.photo} disabled={busy}
          choices={base.photos} select={photo => update({ photo })} /></td>
        {cell("name", p.name)}
        {split ? <td><input aria-label={t("csSplitAria", { no, row: j + 1 })} disabled={disabled}
          inputMode="numeric" value={line.boxes} onChange={e => update({ boxes: e.target.value })} /><small>{t("csMax", { n: p.boxes })}</small></td>
          : <td className={s.number}>{line.boxes}</td>}
        {cell("pcs", p.pcs)}
        <td className={s.number}>{fmt(actual.units, 0)}</td>
        {cell("kg", p.kg)}
        <td className={s.number}>{fmt(actual.weight, 4)}</td>
        {cell("length", p.length)}{cell("width", p.width)}{cell("height", p.height)}
        <td className={s.number}>{fmt(actual.volume, 6)}</td>
        {cell("material")}{cell("value")}
        <td>{actual.count === 0 ? t("csNotLoaded") : <>
          {differs(line, p) && <span className={s.warn}>{t("csHasDiff")} </span>}
          {missing.length ? <span className={s.warn} title={missing.map(k => fieldName(k)).join(t("csListComma"))}>{t("csMissingN", { n: missing.length })}</span>
            : <span className={s.ok}>{t("csAllFilled")}</span>}
        </>}</td>
      </tr>;
    })}
  </tbody>;
});
