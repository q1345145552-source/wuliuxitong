"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ClearanceDialog, ClearanceThumb, ListSkeleton } from "../../../clearance/clearance-ui";
import { formatQty } from "../../../clearance-data";
import { bangkokDateTime } from "../../../clearance-orders-data";
import { useLanguage } from "../../../language-provider";
import { MobileApiError } from "../../../mobile-api";
import { unitKey, yuan } from "../../../sourcing-data";
import { confirmQuote, fetchQuote, quoteStatus, statusLabel, steps } from "../../../sourcing-orders-data";
import { saveQuoteImage } from "../../quote-image";
import { Retry, useLive } from "../../section";
import s from "../../../clearance/clearance.module.css";
import styles from "../../sourcing.module.css";

export default function QuotePage() {
  const { id } = useParams<{ id: string }>();
  return <Detail key={id} id={id} />;
}

function Detail({ id }: { id: string }) {
  const { t, language } = useLanguage();
  const [asking, ask] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const lock = useRef(false);
  const saveLock = useRef(false);
  const load = useCallback((signal: AbortSignal) => fetchQuote(id, signal), [id]);
  const { data: q, setData, failed, retry } = useLive(load, !busy, 5000);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (q?.status !== "pending") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [q?.status]);
  if (!q) return <main className={s.content}>{failed ? <Retry retry={retry} /> :
    <ListSkeleton label={t("sourceLoading")} amount />}</main>;
  const status = quoteStatus(q, now);

  async function accept() {
    if (lock.current || !q || quoteStatus(q) !== "pending") return;
    lock.current = true;
    setBusy(true);
    try {
      const confirmed = await confirmQuote(id);
      setData(confirmed);
    } catch (cause) {
      setFailure(cause instanceof MobileApiError && cause.serverMessage ? cause.serverMessage : t("sourceRejected"));
    } finally {
      ask(false);
      lock.current = false;
      setBusy(false);
    }
  }

  async function save() {
    if (!q || saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    setSaveFailed(false);
    try { await saveQuoteImage(q); }
    catch { setSaveFailed(true); }
    finally { saveLock.current = false; setSaving(false); }
  }

  const current = steps.findIndex(([value]) => value === q.progress);
  return <main className={`${s.content} ${s.billPage} ${styles.quote}`}>
    {failed && <Retry retry={retry} />}
    <section className={s.panel}>
      <div className={s.billHead}><strong>{q.quoteNo}</strong>
        <span className={s.chip} data-tone={status === "confirmed" ? "green" : status === "pending" ? "gold" : "grey"}>{t(statusLabel(status))}</span>
      </div>
      <dl className={s.pairs}>
        <dt>{t("clearanceBillDate")}</dt><dd>{bangkokDateTime(q.createdAt, language)}</dd>
        <dt>{t("customerCode")}</dt><dd>{q.clientId}</dd>
        <dt>{t("sourceValid")}</dt><dd>{bangkokDateTime(q.expiresAt, language)}</dd>
      </dl>
    </section>
    {status === "voided" && <p className={s.stateNote} data-tone="red">{t("sourceVoid")}</p>}
    {status === "expired" && <p className={s.stateNote}>{t("sourceExpired")}</p>}
    {status === "confirmed" && <section className={s.panel}>
      <h2>{t("sourceProgress")}</h2>
      <ol className={styles.steps}>{steps.map(([key, field, label], index) => {
        const reached = index <= current;
        const at = q[field];
        return <li key={key} data-reached={reached} aria-current={key === q.progress ? "step" : undefined}>
          <span>{t(label)}</span>{reached && at && <time dateTime={at}>{bangkokDateTime(at, language, false)}</time>}
        </li>;
      })}</ol>
      {q.trackingNo && <Link className={styles.track} href={`/m/orders/${encodeURIComponent(q.trackingNo)}`} prefetch={false}>
        {t("tracking")} · {q.trackingNo} ›</Link>}
    </section>}
    <section className={s.panel}>
      <h2>{t("clearanceBillItemsTitle")}</h2>
      {q.lines.map(line => <div key={line.id} className={s.line}>
        <ClearanceThumb src={line.mainImageUrl} />
        <div className={s.lineText}>
          <strong>{line.productName}</strong>
          {line.type !== "product" && <span><span className={s.chip}>{t(line.type === "sample" ? "sourceSample" : "sourceOther")}</span></span>}
          <span>{t("clearanceBillQty")}: {formatQty(line.qty)} {t(unitKey(line.unit, line.qty))}</span>
          <span>{t("clearanceBillUnitPrice")}: {yuan(line.unitPriceFen)}</span>
          <strong>{t("clearanceBillSubtotal")}: {yuan(line.subtotalFen)}</strong>
        </div>
      </div>)}
      <div className={s.total}><span>{t("clearanceBillTotal")}</span><span>{yuan(q.totalFen)}</span></div>
      <p className={s.shippingNote}>{t("clearanceImgNoShipping")}</p>
    </section>
    <section className={s.panel}>
      <dl className={s.pairs}>
        <dt>{t("sourceDeposit")} ({q.depositPercent}%)</dt><dd>{yuan(q.depositFen)}</dd>
        <dt>{t("sourceBalance")}</dt><dd>{yuan(q.balanceFen)}</dd>
        <dt>{t("sourceDelivery")}</dt><dd>{q.deliveryNote || "—"}</dd>
        <dt>{t("sourceRemark")}</dt><dd>{q.remark || "—"}</dd>
      </dl>
      <p className={s.meta}>{t("sourcePayment")}</p>
    </section>
    <div className={s.actionBar}><div>
      {failure && <p role="alert" className={s.actionError}>{failure}</p>}
      {saveFailed && <p role="alert" className={s.actionError}>{t("clearanceSaveImageFailed")}</p>}
      <div className={s.actionRow}>
        <button className={s.secondaryButton} disabled={saving} onClick={save}>{t(saving ? "clearanceSavingImage" : "clearanceSaveImage")}</button>
        {status === "pending" && <button className={s.primaryButton} disabled={busy} aria-haspopup="dialog"
          onClick={() => { setFailure(null); ask(true); }}>{t("sourceConfirmQuote")}</button>}
      </div>
    </div></div>
    {asking && status === "pending" && <ClearanceDialog labelId="quote-title" describedBy="quote-body" close={() => ask(false)}>
      <h2 id="quote-title">{t("sourceConfirmQuote")}</h2>
      <p><strong>{q.quoteNo}</strong> · {yuan(q.totalFen)}</p>
      <p id="quote-body">{t("sourceAgree")}</p>
      <div className={s.dialogActions}>
        <button className={s.secondaryButton} disabled={busy} autoFocus onClick={() => ask(false)}>{t("cancel")}</button>
        <button className={s.primaryButton} disabled={busy} onClick={accept}>{t(busy ? "clearanceBillConfirming" : "sourceConfirmQuote")}</button>
      </div>
    </ClearanceDialog>}
  </main>;
}
