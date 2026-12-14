"use client";

import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { MessageKey } from "../../../i18n";
import { useLanguage } from "../../../language-provider";
import { MobileApiError } from "../../../mobile-api";
import { readCustomerSession } from "../../../customer-session";
import { copyWarehouseText } from "../../../warehouse-clipboard";
import { watchChatForeground } from "../../../chat";
import { clearanceUnitKey, formatBaht, formatQty } from "../../../clearance-data";
import {
  CLEARANCE_BADGES_CHANGED, bangkokDateTime, billConfirmFailure, billStatusKey, canConfirmBill, confirmBill, fetchBill, type BillDetail,
} from "../../../clearance-orders-data";
import { saveBillImage } from "../../bill-image";
import { ClearanceDialog, ClearanceThumb } from "../../clearance-ui";
import { BillStatusChip, Countdown } from "../../clearance-parts";
import s from "../../clearance.module.css";

type Loaded = { id: string; bill?: BillDetail; error?: "missing" | "failed" };

/**
 * One purchase bill (round 76): number, date, customer code, items, total, "shipping not included", the company's
 * payment account (account number with a copy button, like the China warehouse page), status and the confirmation deadline.
 * "Confirm bill" only while it is waiting and before the deadline, after an in-page confirmation; double taps confirm once.
 * "Save image" draws the bill as a picture (bill-image.ts).
 */
export default function ClearanceBillPage() {
  const { id } = useParams<{ id: string }>();
  const { t, language } = useLanguage();
  const [result, setResult] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirming = useRef(false);
  const [failure, setFailure] = useState<MessageKey | null>(null);
  const [done, setDone] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    let controller: AbortController | undefined;
    const load = () => {
      controller?.abort();
      const current = controller = new AbortController();
      fetchBill(id, current.signal).then(bill => { if (!current.signal.aborted) { setResult({ id, bill }); setNow(Date.now()); } })
        .catch((error: unknown) => {
          if (current.signal.aborted) return;
          const missing = error instanceof MobileApiError && error.status === 404;
          // A failed refresh keeps the bill already on screen.
          setResult(value => value?.id === id && value.bill && !missing ? value : { id, error: missing ? "missing" : "failed" });
        });
    };
    // Coming back to the App reads the bill again (support may have voided it meanwhile).
    const stop = watchChatForeground(foreground => { if (foreground) load(); });
    return () => { controller?.abort(); stop(); };
  }, [id, attempt]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(timer); clearTimeout(copyTimer.current); };
  }, []);

  const current = result?.id === id ? result : null;
  if (!current) return <main className={s.content}><p className={s.status} role="status" aria-busy="true">{t("clearanceBillDetailLoading")}</p></main>;
  if (!current.bill) return <main className={s.content}><div className={s.empty} role="alert">
    <p>{t(current.error === "missing" ? "clearanceBillNotFound" : "clearanceBillDetailFailed")}</p>
    {current.error !== "missing" && <button type="button" className={s.secondaryButton} onClick={() => setAttempt(value => value + 1)}>{t("sessionRetry")}</button>}
  </div></main>;

  const bill = current.bill;
  const customerCode = readCustomerSession()?.userId ?? "";
  const confirmable = canConfirmBill(bill, now);
  // The deadline passing on screen: show it as expired at once (the server says the same on the next read).
  const status = bill.status === "pending" && !confirmable ? "expired" : bill.status;

  async function confirmNow() {
    if (confirming.current) return;
    confirming.current = true;
    setBusy(true); setFailure(null);
    try {
      const fresh = await confirmBill(bill.id);
      setResult({ id: bill.id, bill: fresh });
      setDone(true); setAsking(false);
      window.dispatchEvent(new Event(CLEARANCE_BADGES_CHANGED));
    } catch (error) {
      setAsking(false);
      setFailure(billConfirmFailure(error));
      // Show the bill as the server now sees it (voided, expired …); keep what is on screen if that fails too.
      fetchBill(bill.id).then(fresh => setResult({ id: bill.id, bill: fresh })).catch(() => undefined);
    } finally {
      confirming.current = false;
      setBusy(false);
    }
  }

  async function save() {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true); setSaveFailed(false);
    try { await saveBillImage({ ...bill, status }, customerCode); }
    catch { setSaveFailed(true); }
    finally { savingRef.current = false; setSaving(false); }
  }

  async function copyAccount() {
    const ok = await copyWarehouseText(bill.paymentAccount.accountNo);
    clearTimeout(copyTimer.current);
    setCopied(ok);
    copyTimer.current = setTimeout(() => setCopied(null), 2000);
  }

  const unitFor = (unit: string, qty: number) => t(clearanceUnitKey(unit, qty));
  return <main className={`${s.content} ${s.billPage}`}>
    <section className={s.panel} aria-labelledby="bill-no">
      <div className={s.billHead}><strong id="bill-no">{bill.billNo}</strong><BillStatusChip status={status} /></div>
      <dl className={s.pairs}>
        <dt>{t("clearanceBillDate")}</dt><dd>{bangkokDateTime(bill.createdAt, language)}</dd>
        <dt>{t("customerCode")}</dt><dd>{customerCode}</dd>
        <dt>{t("clearanceBillStatus")}</dt><dd>{t(billStatusKey(status))}</dd>
        {status === "pending" && <><dt>{t("clearanceBillDeadline")}</dt><dd>{bangkokDateTime(bill.confirmDeadline, language)} <Countdown until={bill.confirmUntil} now={now} /></dd></>}
        {bill.status === "confirmed" && bill.confirmedAt && <><dt>{t("clearanceBillConfirmedAt")}</dt><dd>{bangkokDateTime(bill.confirmedAt, language)}</dd></>}
      </dl>
    </section>

    {status === "voided" && <p className={s.stateNote} data-tone="red">{t("clearanceBillVoidedNote")}</p>}
    {status === "expired" && <p className={s.stateNote}>{t("clearanceBillExpiredNote")}</p>}
    {done && bill.status === "confirmed" && <p className={s.stateNote} data-tone="green" role="status">{t("clearanceBillConfirmDone")}</p>}

    <section className={s.panel} aria-labelledby="bill-items">
      <h2 id="bill-items">{t("clearanceBillItemsTitle")}</h2>
      {bill.items.map((line, n) => <div key={`${line.inquiryId}-${n}`} className={s.line}>
        <ClearanceThumb src={line.mainImageUrl} />
        <div className={s.lineText}>
          <strong>{line.productName}</strong>
          <span>{t("clearanceBillQty")}: {formatQty(line.qty)} {unitFor(line.unit, line.qty)}</span>
          <span>{t("clearanceBillUnitPrice")}: {formatBaht(line.unitPriceSatang)} / {t(clearanceUnitKey(line.unit))}</span>
        </div>
        <span className={s.lineSubtotal}><span className={s.visuallyHidden}>{t("clearanceBillSubtotal")}: </span>{formatBaht(line.subtotalSatang)}</span>
      </div>)}
      <div className={s.total}><span>{t("clearanceBillTotal")}</span><span>{formatBaht(bill.totalSatang)}</span></div>
      <p className={s.shippingNote}>{t("clearanceBillShipping")}</p>
    </section>

    <section className={s.panel} aria-labelledby="bill-account">
      <h2 id="bill-account">{t("clearanceBillAccount")}</h2>
      <dl className={s.pairs}>
        <dt>{t("clearanceBillBank")}</dt><dd>{bill.paymentAccount.bankName}</dd>
        <dt>{t("clearanceBillAccountName")}</dt><dd>{bill.paymentAccount.accountName}</dd>
        <dt>{t("clearanceBillAccountNo")}</dt><dd><span className={s.accountNo}><span>{bill.paymentAccount.accountNo}</span>
          <button type="button" className={s.copy} aria-label={`${t("clearanceCopyAccountNo")}: ${t(copied ? "chinaCopied" : "chinaCopy")}`} onClick={() => void copyAccount()}>{t(copied ? "chinaCopied" : "chinaCopy")}</button>
        </span></dd>
      </dl>
      {copied === false && <p className={s.actionError} role="alert">{t("chinaCopyFailed")}</p>}
      <p className={s.meta}>{t("clearanceBillPayNote")}</p>
    </section>

    <div className={s.actionBar}>
      <div>
        {failure && <p className={s.actionError} role="alert">{t(failure)}</p>}
        {saveFailed && <p className={s.actionError} role="alert">{t("clearanceSaveImageFailed")}</p>}
        <div className={s.actionRow}>
          <button type="button" className={s.secondaryButton} disabled={saving} onClick={() => void save()}>{t(saving ? "clearanceSavingImage" : "clearanceSaveImage")}</button>
          {confirmable && <button type="button" className={s.primaryButton} disabled={busy} aria-haspopup="dialog" onClick={() => { setFailure(null); setAsking(true); }}>{t("clearanceBillConfirm")}</button>}
        </div>
      </div>
    </div>

    {asking && <ClearanceDialog labelId="bill-confirm-title" describedBy="bill-confirm-body" close={() => { if (!confirming.current) setAsking(false); }}>
      <h2 id="bill-confirm-title">{t("clearanceBillConfirmTitle")}</h2>
      <p><strong>{bill.billNo}</strong> · {formatBaht(bill.totalSatang)}</p>
      <p id="bill-confirm-body">{t("clearanceBillConfirmBody")}</p>
      <div className={s.dialogActions}>
        <button type="button" className={s.secondaryButton} disabled={busy} autoFocus onClick={() => setAsking(false)}>{t("cancel")}</button>
        <button type="button" className={s.primaryButton} disabled={busy || !confirmable} onClick={() => void confirmNow()}>{t(busy ? "clearanceBillConfirming" : "clearanceBillConfirm")}</button>
      </div>
    </ClearanceDialog>}
  </main>;
}

