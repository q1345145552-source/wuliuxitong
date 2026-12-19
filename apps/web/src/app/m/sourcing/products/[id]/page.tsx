"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { inquiryPath } from "../../../sourcing-orders-data";
import { useLanguage } from "../../../language-provider";
import { navigateWithTransition } from "../../../mobile-shell";
import { ServiceIcon } from "../../../home-art";
import { fill, formatQty } from "../../../clearance-data";
import { ClearanceDialog, showIfLoaded, showLoaded } from "../../../clearance/clearance-ui";
import { Gallery } from "../../../clearance/product-gallery";
import {
  factoryAge, failure, fetchProduct, formatCbm, freightQuote, inquire, limitText, MAX_QTY, priceDate, qtyProblem,
  unitKey, yuan, type Detail, type Freight, type Problem,
} from "../../../sourcing-data";
import { warehouseKeys } from "../../../prealert-data";
import { useSection } from "../../state";
import s from "../../../clearance/clearance.module.css";
import styles from "../../sourcing.module.css";

export default function ProductPage() {
  const { id } = useParams<{ id: string }>();
  return <Product key={id} id={id} />;
}

function Product({ id }: { id: string }) {
  const { t, language } = useLanguage();
  const { cache, fromList } = useSection();
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Detail | "offline" | "failed" | null>(null);
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState("");
  const sending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchProduct(id, controller.signal).then(item => {
      if (controller.signal.aborted) return;
      setQty(String(item.minOrderQty));
      setState(item);
    }).catch(error => {
      if (!controller.signal.aborted) setState(failure(error).key === "clearanceOffline" ? "offline" : "failed");
    });
    return () => controller.abort();
  }, [id, attempt]);

  function back() {
    navigateWithTransition("back", () => fromList ? router.back() : router.replace("/m/sourcing"));
  }
  if (state === "offline" || state === "failed") return <main className={s.content}>
    <section className={s.empty} role="alert">
      <h2>{t(state === "offline" ? "clearanceOffline" : "clearanceDetailFailed")}</h2>
      <button className={s.secondaryButton} onClick={state === "offline" ? back : () => {
        setState(null);
        setAttempt(n => n + 1);
      }}>{t(state === "offline" ? "clearanceBackToList" : "sessionRetry")}</button>
    </section>
  </main>;

  const card = state ?? cache.items.find(row => row.id === id);
  const name = <h2 className={s.detailName}>{card ? card.productName : <i className={s.bone} style={{ width: "70%" }} />}</h2>;
  const price = <p className={card ? `${s.detailPrice} ${s.priceLine}` : s.detailPrice}>{card
    ? <><span className={s.priceTag}>{t("sourceExFactory")}</span><span className={s.priceAmount}>{yuan(card.unitPriceFen)}</span><small>/ {t(unitKey(card.unit))}</small></>
    : <i className={s.bone} style={{ width: "70%" }} />}</p>;
  if (!state) return <main className={s.content}>
    <p className={s.visuallyHidden} role="status" aria-busy="true">{t("clearanceDetailLoading")}</p>
    <div className={`${s.skeleton} ${s.detailSkeleton}`} data-skeleton="" aria-hidden="true">
      <div className={s.galleryEmpty}>{card && "mainImageUrl" in card && card.mainImageUrl &&
        <img className={s.galleryCached} src={card.mainImageUrl} alt="" decoding="async" ref={showIfLoaded} onLoad={showLoaded} />}</div>
      {name}{price}
      <dl className={s.facts}>{[0, 1].map(n => <div key={n}><dt><i className={s.bone} style={{ width: "70%" }} /></dt><dd><i className={s.bone} style={{ width: "70%" }} /></dd></div>)}</dl>
      <div className={s.buyBar}><div className={s.buyRow}><button disabled className={s.submit}>{t("sourceAsk")}</button></div></div>
    </div>
  </main>;

  const { factory, minOrderQty: min, unit } = state;
  const years = factoryAge(factory.foundedYear);
  const issue = qtyProblem(qty, min);
  const amount = (n: number) => ({ qty: formatQty(n), unit: t(unitKey(unit, n)) });
  function change(value: string) {
    setProblem(null);
    setQty(value);
  }
  async function submit() {
    if (sending.current || issue || sent) return;
    sending.current = true;
    setBusy(true);
    setConfirming(false);
    setProblem(null);
    try {
      const { item } = await inquire(id, Number(qty), note);
      setSent(item.id);
    } catch (error) {
      const reason = failure(error);
      if (reason.key === "clearanceOffline") setState("offline");
      else setProblem(reason);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <main className={`${s.content} ${styles.detail}`}>
    <Gallery images={state.images} />
    {name}{price}
    <dl className={s.facts}>
      <div><dt>{t("clearanceMinOrderLabel")}</dt><dd>{formatQty(min)} {t(unitKey(unit, min))}</dd></div>
      <div><dt>{t("clearanceCategoryLabel")}</dt><dd>{state.categoryName}</dd></div>
    </dl>
    {state.specText && <section className={s.spec}><h3>{t("clearanceSpec")}</h3><p>{state.specText}</p></section>}
    <p className={s.meta}>{fill(t("sourceUpdated"), { date: priceDate(state.priceUpdatedAt, language) })}</p>
    <p className={styles.factory}><ServiceIcon name="factory" />
      {fill(t(years === 1 ? "sourceFactoryYear" : "sourceFactory"), { city: factory.city, years })}</p>
    {state.freight && <FreightCard freight={state.freight} qty={qty} unitPriceFen={state.unitPriceFen} unit={unit} />}
    <p className={s.notice}>{t("sourceNotice")}</p>
    <div className={s.buyBar}>
      {sent ? <div className={s.buyDone}>
        <p role="status">{t("sourceSent")}</p>
        <Link href={inquiryPath(sent)} className={`${s.primaryButton} ${styles.openChat}`}>{t("sourceOpenChat")}</Link>
      </div> : <>
        <details className={styles.note}>
          <summary>{t("sourceNote")}</summary>
          <textarea rows={2} disabled={busy} aria-label={t("sourceNote")} value={note} onChange={event => setNote(limitText(event.target.value))} />
        </details>
        {(problem || issue) && <p className={s.buyNote} id="qty-error" role="alert">
          {fill(t(problem?.key ?? issue!), amount(problem?.qty ?? min))}
        </p>}
        <div className={s.buyRow}>
          <div className={s.stepper} role="group" aria-label={t("clearanceQty")}>
            <button aria-label={t("clearanceQtyDecrease")} disabled={busy || Number(qty) <= 1}
              onClick={() => change(String(Math.min(MAX_QTY, Number(qty) - 1)))}>−</button>
            <input inputMode="numeric" aria-label={t("clearanceQty")} value={qty} disabled={busy}
              aria-invalid={!!issue} aria-describedby={issue ? "qty-error" : undefined}
              onChange={event => change(event.target.value.replace(/\D/g, ""))} />
            <button aria-label={t("clearanceQtyIncrease")} disabled={busy || Number(qty) >= MAX_QTY}
              onClick={() => change(String(Number(qty) + 1))}>+</button>
          </div>
          <button className={s.submit} disabled={busy || !!issue} aria-haspopup="dialog"
            onClick={() => setConfirming(true)}>{t(busy ? "clearanceSubmitting" : "sourceAsk")}</button>
        </div>
      </>}
    </div>
    {confirming && <ClearanceDialog labelId="confirm-title" describedBy="confirm-item" close={() => setConfirming(false)}>
      <h2 id="confirm-title">{t("sourceConfirm")}</h2>
      <p id="confirm-item">{state.productName} · {formatQty(Number(qty))} {t(unitKey(unit, Number(qty)))}</p>
      {note.trim() && <p>{note}</p>}
      <div className={s.dialogActions}>
        <button className={s.secondaryButton} autoFocus onClick={() => setConfirming(false)}>{t("cancel")}</button>
        <button className={s.primaryButton} disabled={busy} onClick={submit}>{t("clearanceConfirmSubmit")}</button>
      </div>
    </ClearanceDialog>}
  </main>;
}

/* Round 97: shipping estimate for the quantity in the bottom bar. Only shown once the detail has arrived and the
   product has a complete carton spec plus at least one priced mode (parseFreight returns null otherwise). */
function FreightCard({ freight, qty, unitPriceFen, unit }: { freight: Freight; qty: string; unitPriceFen: number; unit: string }) {
  const { t } = useLanguage();
  const quote = freightQuote(freight, qty, unitPriceFen);
  const per = t(unitKey(unit));
  return <section className={styles.freight} aria-labelledby="freight-title" aria-live="polite">
    <h3 id="freight-title">{t("sourceFreightTitle")}</h3>
    {typeof quote === "string" ? <p className={styles.freightHint}>{t(quote === "empty" ? "sourceFreightEnterQty" : "sourceFreightTooLarge")}</p> : <>
      <p className={styles.freightVolume}>{fill(t("sourceFreightVolume"), {
        qty: formatQty(Number(qty)), unit: t(unitKey(unit, Number(qty))), cartons: formatQty(quote.cartons),
        cbm: formatCbm(quote.cbm), warehouse: t(warehouseKeys[freight.warehouseId]),
      })}</p>
      <p className={styles.freightGoods}><span>{t("sourceFreightGoods")}</span><b>{yuan(quote.goodsFen)}</b></p>
      <ul className={styles.freightLines}>{quote.lines.map(line => <li key={line.mode} data-mode={line.mode}>
        <p className={styles.freightMode}><b>{t(line.mode === "sea" ? "sea" : "road")}</b>
          {line.days && <span>{fill(t("sourceFreightDays"), { days: line.days })}</span>}</p>
        <p>{fill(t("sourceFreightLine"), { freight: yuan(line.freightFen), total: yuan(line.totalFen), per: yuan(line.perUnitFen), unit: per })}</p>
        {line.minCbm !== null && <small>{fill(t("sourceFreightMin"), { cbm: formatCbm(line.minCbm) })}</small>}
      </li>)}</ul>
    </>}
    <p className={styles.freightNote}>{t("sourceFreightNote")}</p>
  </section>;
}
