"use client";

import { useRef, useState } from "react";
import { useLanguage } from "../language-provider";
import type { MessageKey } from "../i18n";
import {
  CLEARANCE_REPORT_NOTE_MAX, CLEARANCE_REPORT_REASONS, clearanceReportFailure, clearanceReportIssue, clearanceReportNoteLength, clearanceReportReasonKey, fill,
  reportClearanceProduct, type ClearanceReportReason,
} from "../clearance-data";
import { ClearanceDialog } from "./clearance-ui";
import s from "./clearance.module.css";

/**
 * Round 102: "Report this item" on the product page (Apple's rule for user-uploaded content). A quiet text link under the
 * page; it opens a bottom sheet (a real <dialog>, the App's back key closes it): one reason, optional details (≤ 500
 * characters, same counting as the backend), Send. The backend refuses a second open report from the same customer:
 * that reason is shown in the customer's language. Only signed-in customers reach the product page (round 75 rule).
 */
export function ReportLink({ productId }: { productId: string }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  return <>
    <p className={s.reportLine}>
      <button type="button" className={s.reportLink} aria-haspopup="dialog" onClick={() => setOpen(true)}>{t("clearanceReportLink")}</button>
    </p>
    {open && <ReportSheet productId={productId} close={() => setOpen(false)} />}
  </>;
}

export function ReportSheet({ productId, close }: { productId: string; close: () => void }) {
  const { t } = useLanguage();
  const [reason, setReason] = useState<ClearanceReportReason | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [done, setDone] = useState(false);
  const [failure, setFailure] = useState<MessageKey | null>(null);
  const [tried, setTried] = useState(false);

  const length = clearanceReportNoteLength(note);
  const tooLong = length > CLEARANCE_REPORT_NOTE_MAX;
  const issue = clearanceReportIssue(reason, note);
  // "Choose a reason" only after a tap on Send; "too long" as soon as it is too long.
  const shownIssue = tooLong ? "clearanceReportNoteTooLong" : tried ? issue : null;

  async function send() {
    setTried(true);
    if (sending.current || issue || !reason) return;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await reportClearanceProduct(productId, reason, note);
      setDone(true);
    } catch (error) {
      setFailure(clearanceReportFailure(error));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <ClearanceDialog labelId="clearance-report-title" describedBy="clearance-report-intro" className={s.sheet} close={() => { if (!sending.current) close(); }}>
    <h2 id="clearance-report-title">{t("clearanceReportTitle")}</h2>
    {done ? <>
      <p id="clearance-report-intro" role="status" className={s.sheetDone}>{t("clearanceReportDone")}</p>
      <div className={s.dialogActions}><button type="button" className={s.primaryButton} autoFocus onClick={close}>{t("close")}</button></div>
    </> : <>
      <p id="clearance-report-intro">{t("clearanceReportIntro")}</p>
      <fieldset className={s.reportReasons} disabled={busy}>
        <legend>{t("clearanceReportReasonLabel")}</legend>
        {CLEARANCE_REPORT_REASONS.map(value => <label key={value} className={s.reportReason}>
          <input type="radio" name="clearance-report-reason" value={value} checked={reason === value} onChange={() => { setReason(value); setFailure(null); }} />
          <span>{t(clearanceReportReasonKey(value))}</span>
        </label>)}
      </fieldset>
      <label className={s.reportNote}>
        <span>{t("clearanceReportNoteLabel")}</span>
        <textarea rows={3} value={note} disabled={busy} aria-invalid={tooLong} aria-describedby="clearance-report-count"
          onChange={event => { setNote(event.target.value); setFailure(null); }} />
        <small id="clearance-report-count" data-over={tooLong}>{fill(t("clearanceReportNoteCount"), { n: length, max: CLEARANCE_REPORT_NOTE_MAX })}</small>
      </label>
      {(failure || shownIssue) && <p className={s.sheetError} role="alert">{t((failure ?? shownIssue)!)}</p>}
      <div className={s.dialogActions}>
        <button type="button" className={s.secondaryButton} disabled={busy} onClick={close}>{t("cancel")}</button>
        <button type="button" className={s.primaryButton} disabled={busy || tooLong} onClick={() => void send()}>{t(busy ? "clearanceReportSending" : "clearanceReportSubmit")}</button>
      </div>
    </>}
  </ClearanceDialog>;
}
