"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { useLanguage } from "../../../language-provider";
import { MobileApiError } from "../../../mobile-api";
import {
  CLEARANCE_INQUIRIES_PATH, CLEARANCE_PATH, clearanceQtyIssue, clearanceQtyLocked, clearanceSubmitFailure, clearanceUnitKey, clearanceWarehouseKey, defaultClearanceQty,
  fetchClearanceDetail, fill, formatBaht, formatQty, stepClearanceQty, submitClearanceInquiry, type ClearanceDetail, type QtyIssue, type SubmitFailure,
} from "../../../clearance-data";
import { clearanceInquiryPath } from "../../../clearance-orders-data";
import { useClearanceState } from "../../clearance-state";
import { ClearanceDialog, showIfLoaded, showLoaded } from "../../clearance-ui";
import { navigateWithTransition } from "../../../mobile-shell";
import s from "../../clearance.module.css";

type Loaded = { id: string; data?: ClearanceDetail; error?: "offline" | "failed" };

/** Product detail and "Submit inquiry" (round 75). Sign-in is required (the shell sends signed-out visitors to the login page). */
export default function ClearanceProductPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useLanguage();
  const router = useRouter();
  const { openedFromList, cache, setCache } = useClearanceState();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Loaded | null>(null);
  const [qty, setQty] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [submitted, setSubmitted] = useState(false);
  const [inquiryId, setInquiryId] = useState<string | null>(null);
  const [failure, setFailure] = useState<SubmitFailure | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    fetchClearanceDetail(id, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setResult({ id, data });
      setQty(String(defaultClearanceQty(data.minOrderQty, data.availableQty)));
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setResult({ id, error: error instanceof MobileApiError && error.status === 404 ? "offline" : "failed" });
    });
    return () => controller.abort();
  }, [id, attempt]);

  // Back to the section's product list: the list is right underneath when the product was opened from it.
  function backToList() {
    if (openedFromList) navigateWithTransition("back", () => router.back());
    else navigateWithTransition("back", () => router.replace(CLEARANCE_PATH));
  }

  const current = result?.id === id ? result : null;
  // Round 82: the page's own blocks in grey (square picture, name, price, facts, the bottom bar) until the product arrives.
  // Round 82 follow-up: opened from the list, the list already has its main picture, name and price: show them at once
  // (a long name wraps to the same lines as on the real page, so the facts below do not move down when it arrives).
  const item = current ? undefined : cache.items.find(entry => entry.id === id);
  if (!current) return <main className={`${s.content} ${s.detail}`}>
    <p className={s.visuallyHidden} role="status" aria-busy="true">{t("clearanceDetailLoading")}</p>
    <div className={`${s.skeleton} ${s.detailSkeleton}`} data-skeleton="" aria-hidden="true">
      <div className={s.galleryEmpty}>{item?.mainImageUrl && <img className={s.galleryCached} src={item.mainImageUrl} alt="" decoding="async" ref={showIfLoaded} onLoad={showLoaded} />}</div>
      <h2 className={s.detailName}>{item ? item.name : <i className={s.bone} style={{ width: "75%" }} />}</h2>
      <p className={s.detailPrice}>{item ? <>{formatBaht(item.unitPriceSatang)} <small>/ {t(clearanceUnitKey(item.unit))}</small></> : <i className={s.bone} style={{ width: "6em" }} />}</p>
      <dl className={s.facts}>{[0, 1, 2, 3].map(n => <div key={n}><dt><i className={s.bone} style={{ width: "5em" }} /></dt><dd><i className={s.bone} style={{ width: "4em" }} /></dd></div>)}</dl>
      <div className={s.buyBar}><div className={s.buyRow}>
        <div className={s.stepper}><button type="button" disabled tabIndex={-1}>−</button><input disabled tabIndex={-1} value="" readOnly /><button type="button" disabled tabIndex={-1}>+</button></div>
        <button type="button" className={s.submit} disabled tabIndex={-1}>{t("clearanceSubmit")}</button>
      </div></div>
    </div>
  </main>;
  if (current.error === "offline") return <Offline back={backToList} />;
  if (!current.data) return <main className={s.content}><div className={s.empty} role="alert">
    <p>{t("clearanceDetailFailed")}</p>
    <button type="button" className={s.secondaryButton} onClick={() => setAttempt(value => value + 1)}>{t("sessionRetry")}</button>
  </div></main>;

  const product = current.data;
  const locked = clearanceQtyLocked(product.minOrderQty, product.availableQty);
  const issue: QtyIssue = clearanceQtyIssue(qty, product.minOrderQty, product.availableQty);
  const unitFor = (n: number) => t(clearanceUnitKey(product.unit, n));
  const issueText = (value: NonNullable<QtyIssue> | Extract<SubmitFailure, { kind: "reason" }>) =>
    value.qty === undefined ? t(value.key) : fill(t(value.key), { qty: formatQty(value.qty), unit: unitFor(value.qty) });
  const warehouseKey = clearanceWarehouseKey(product.warehouse);

  function changeQty(event: ChangeEvent<HTMLInputElement>) {
    setFailure(null);
    setQty(event.target.value.replace(/\D/g, "").slice(0, 9));
  }

  async function submit() {
    if (submitting.current || issue) return;
    submitting.current = true;
    setBusy(true);
    setFailure(null);
    try {
      setInquiryId(await submitClearanceInquiry(product.id, Number(qty)));
      setSubmitted(true);
      setConfirming(false);
      // Show the new available quantity here and on the list.
      try {
        const fresh = await fetchClearanceDetail(product.id);
        setResult(value => value?.id === product.id ? { id: product.id, data: fresh } : value);
        setCache(cache => ({ ...cache, items: cache.items.map(item => item.id === fresh.id && item.availableQty !== undefined ? { ...item, availableQty: fresh.availableQty } : item) }));
      } catch { /* The inquiry is in; the old number stays until the next visit. */ }
    } catch (error) {
      setConfirming(false);
      const reason = clearanceSubmitFailure(error);
      if (reason.kind === "offline") setResult({ id: product.id, error: "offline" });
      else setFailure(reason);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <main className={`${s.content} ${s.detail}`}>
    <Gallery images={product.images} />
    <h2 className={s.detailName}>{product.name}</h2>
    <p className={s.detailPrice}>{formatBaht(product.unitPriceSatang)} <small>/ {t(clearanceUnitKey(product.unit))}</small></p>
    <dl className={s.facts}>
      <div><dt>{t("clearanceMinOrderLabel")}</dt><dd>{formatQty(product.minOrderQty)} {unitFor(product.minOrderQty)}</dd></div>
      <div><dt>{t("clearanceAvailableLabel")}</dt><dd>{formatQty(product.availableQty)} {unitFor(product.availableQty)}</dd></div>
      {warehouseKey && <div><dt>{t("clearanceWarehouseLabel")}</dt><dd>{t(warehouseKey)}</dd></div>}
      {product.categoryName && <div><dt>{t("clearanceCategoryLabel")}</dt><dd>{product.categoryName}</dd></div>}
    </dl>
    {product.specText && <section className={s.spec}><h3>{t("clearanceSpec")}</h3><p>{product.specText}</p></section>}
    <p className={s.notice}>{t("clearanceNotice")}</p>

    <div className={s.buyBar}>
      {submitted ? <div className={s.buyDone}>
        <p role="status">{t("clearanceSubmitted")}</p>
        <button type="button" className={s.primaryButton} onClick={() => navigateWithTransition("forward", () => router.push(inquiryId ? clearanceInquiryPath(inquiryId) : CLEARANCE_INQUIRIES_PATH))}>{t("clearanceOpenInquiryChat")}</button>
      </div> : <>
        {(locked || issue || failure) && <p className={s.buyNote} id="clearance-qty-note" role={failure ? "alert" : undefined} aria-live="polite">
          {failure?.kind === "reason" ? issueText(failure) : issue ? issueText(issue) : t("clearanceQtyLockedNote")}
        </p>}
        <div className={s.buyRow}>
          <div className={s.stepper} role="group" aria-label={t("clearanceQty")}>
            <button type="button" aria-label={t("clearanceQtyDecrease")} disabled={locked || busy || product.availableQty <= 0} onClick={() => { setFailure(null); setQty(value => stepClearanceQty(value, -1, product.minOrderQty, product.availableQty)); }}>−</button>
            <input aria-label={`${t("clearanceQty")} (${unitFor(Number(qty) || 0)})`} inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={qty} readOnly={locked} disabled={busy || product.availableQty <= 0}
              aria-invalid={!!issue} aria-describedby={locked || issue || failure ? "clearance-qty-note" : undefined} onChange={changeQty} />
            <button type="button" aria-label={t("clearanceQtyIncrease")} disabled={locked || busy || product.availableQty <= 0} onClick={() => { setFailure(null); setQty(value => stepClearanceQty(value, 1, product.minOrderQty, product.availableQty)); }}>+</button>
          </div>
          <button type="button" className={s.submit} disabled={!!issue || busy} aria-describedby={issue ? "clearance-qty-note" : undefined} aria-haspopup="dialog" onClick={() => setConfirming(true)}>{t("clearanceSubmit")}</button>
        </div>
      </>}
    </div>

    {confirming && <ClearanceDialog labelId="clearance-confirm-title" describedBy="clearance-confirm-body" close={() => { if (!submitting.current) setConfirming(false); }}>
      <h2 id="clearance-confirm-title">{t("clearanceConfirmTitle")}</h2>
      <p id="clearance-confirm-body">{fill(t("clearanceConfirmBody"), { qty: formatQty(Number(qty)), unit: unitFor(Number(qty)) })}</p>
      <div className={s.dialogActions}>
        <button type="button" className={s.secondaryButton} disabled={busy} autoFocus onClick={() => setConfirming(false)}>{t("cancel")}</button>
        <button type="button" className={s.primaryButton} disabled={busy} onClick={() => void submit()}>{t(busy ? "clearanceSubmitting" : "clearanceConfirmSubmit")}</button>
      </div>
    </ClearanceDialog>}
  </main>;
}

function Offline({ back }: { back: () => void }) {
  const { t } = useLanguage();
  return <main className={s.content}><section className={s.empty} role="alert">
    <h2>{t("clearanceOffline")}</h2>
    <p>{t("clearanceOfflineHint")}</p>
    <button type="button" className={s.secondaryButton} onClick={back}>{t("clearanceBackToList")}</button>
  </section></main>;
}

/** Swipe left / right (scroll snapping), "2 / 5" underneath, tap for full screen. No library. */
function Gallery({ images }: { images: string[] }) {
  const { t } = useLanguage();
  const [index, setIndex] = useState(0);
  const [viewer, setViewer] = useState<number | null>(null);
  const total = images.length;
  if (!total) return <div className={s.galleryEmpty}>{t("clearanceNoImage")}</div>;
  return <section className={s.gallery} aria-label={t("clearanceImages")}>
    <Slides images={images} start={index} onIndex={setIndex} render={(src, n) => <button type="button" className={s.slideButton} aria-haspopup="dialog" aria-label={fill(t("clearanceOpenImage"), { n: n + 1, total })} onClick={() => setViewer(n)}>
      <img src={src} alt="" decoding="async" ref={showIfLoaded} onLoad={showLoaded} />
    </button>} />
    {viewer !== null && <ClearanceDialog labelId="clearance-viewer-title" className={s.viewer} close={() => setViewer(null)}>
      <h2 id="clearance-viewer-title" className={s.visuallyHidden}>{t("clearanceImages")}</h2>
      <button type="button" className={s.viewerClose} autoFocus onClick={() => setViewer(null)}>{t("close")}</button>
      <Slides images={images} start={viewer} onIndex={n => { setIndex(n); }} full render={src => <img src={src} alt="" decoding="async" />} />
    </ClearanceDialog>}
  </section>;
}

function Slides({ images, start, onIndex, render, full = false }: { images: string[]; start: number; onIndex: (n: number) => void; render: (src: string, n: number) => ReactNode; full?: boolean }) {
  const { t } = useLanguage();
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(start);
  const total = images.length;
  // Open at the requested picture without an animation.
  useEffect(() => {
    const node = track.current;
    if (node) node.scrollLeft = start * node.clientWidth;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function scrolled() {
    const node = track.current;
    if (!node || !node.clientWidth) return;
    const next = Math.min(total - 1, Math.max(0, Math.round(node.scrollLeft / node.clientWidth)));
    if (next !== index) { setIndex(next); onIndex(next); }
  }
  function go(n: number) {
    const node = track.current;
    if (node) node.scrollTo({ left: n * node.clientWidth, behavior: "smooth" });
  }
  return <div className={full ? s.slidesFull : s.slides}>
    <div ref={track} className={s.track} onScroll={scrolled}>
      {images.map((src, n) => <div key={`${n}-${src}`} className={s.slide} role="group" aria-roledescription="slide" aria-label={fill(t("clearanceImageOf"), { n: n + 1, total })}>{render(src, n)}</div>)}
    </div>
    {total > 1 && <div className={s.slideNav}>
      <button type="button" aria-label={t("clearancePrevImage")} disabled={index === 0} onClick={() => go(index - 1)}>‹</button>
      <span aria-live="polite" aria-atomic="true"><span className={s.visuallyHidden}>{fill(t("clearanceImageOf"), { n: index + 1, total })}</span><span aria-hidden="true">{index + 1} / {total}</span></span>
      <button type="button" aria-label={t("clearanceNextImage")} disabled={index === total - 1} onClick={() => go(index + 1)}>›</button>
    </div>}
  </div>;
}
