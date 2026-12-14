"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { navigateWithTransition } from "../../mobile-shell";
import { useDemoState } from "../../demo-state";
import { emptyPrealert, normalizePrealertWarehouse, prealertIssues, prealertError, submitPrealert, warehouseKeys } from "../../prealert-data";
import { emptyOrdersCache, useOrdersState } from "../../orders-state";
import { useLanguage } from "../../language-provider";
import { mobileUnitKey } from "../../orders-data";
import type { MessageKey } from "../../i18n";
import s from "../../subpages.module.css";
export default function Page() {
  const { t } = useLanguage();
  const { attempt, setAttempt, setDraft, setList } = useDemoState();
  const { setCache } = useOrdersState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const locked = useRef(false);
  const router = useRouter();
  const draft = attempt?.draft;
  useEffect(() => {
    if (attempt?.result || (draft && !prealertIssues(draft).length)) return;
    if (draft) { setDraft(normalizePrealertWarehouse(draft)); setAttempt(null); }
    router.replace("/m/prealert");
  }, [attempt, draft, setDraft, setAttempt, router]);
  async function submit() {
    if (locked.current || !attempt || attempt.result || prealertIssues(attempt.draft).length) return;
    locked.current = true; setBusy(true); setError(null);
    try {
      const result = await submitPrealert(attempt);
      setAttempt({ ...attempt, draft: emptyPrealert(), result }); setDraft(emptyPrealert());
      setCache(emptyOrdersCache("")); setList({ query: "", source: "", filter: "all", warehouse: "", scroll: 0 });
    } catch (e) { setError(prealertError(e)); }
    finally { locked.current = false; setBusy(false); }
  }
  if (attempt?.result) return <main className={s.content}><h2>{t("prealertSuccess")}</h2><div className={s.card} role="status"><p>{t("tracking")}</p><h3>{attempt.result.trackingNo}</h3></div>
    <Link className={s.order} href={`/m/orders/${encodeURIComponent(attempt.result.trackingNo)}`}>{t("viewTrack")}</Link>
    <button className={s.primary} onClick={() => { navigateWithTransition("forward", () => { setAttempt(null); router.replace("/m/prealert"); }); }}>{t("prealertAnother")}</button>
  </main>;
  return <main className={s.content}><h2 className={s.srOnly}>{t("reviewTitle")}</h2>{!draft || prealertIssues(draft).length ? <><p>{t("noDraft")}</p><Link href="/m/prealert">{t("newPrealert")}</Link></> : <>
    <p className={s.hint}>{t("prealertReviewNotice")}</p>
    <div className={s.card}><h3>{t("method")}</h3><dl><dt>{t("warehouse")}</dt><dd>{t(warehouseKeys[draft.warehouse])}</dd><dt>{t("method")}</dt><dd>{t(draft.method === "land" ? "road" : "sea")}</dd><dt>{t("prealertPackageUnit")}</dt><dd>{t(draft.packageUnit === "bag" ? "orderBags" : "boxes")}</dd></dl></div>
    {draft.products.map((p, i) => <div className={s.card} key={p.id}><h3>{t("products")} {i + 1}</h3><dl><dt>{t("itemName")}</dt><dd>{p.itemName}</dd><dt>{t("prealertQuantity")}</dt><dd>{p.quantity} {t(mobileUnitKey(draft.packageUnit, Number(p.quantity)))}</dd><dt>{t("cargoType")}</dt><dd>{t(p.cargo)}</dd><dt>{t("domestic")}</dt><dd>{p.domestic || "—"}</dd></dl></div>)}
    <div className={s.card}><h3>{t("receiver")}</h3><p>{draft.receiver?.contactName}</p><p>{draft.receiver?.contactPhone}</p><p>{draft.receiver?.addressDetail}</p></div>
    {draft.remark.trim() && <div className={s.card}><h3>{t("prealertRemarkLabel")}</h3><p>{draft.remark.trim()}</p></div>}
    {error && <p className={s.error} role="alert">{t(error)}</p>}
    <button className={s.primary} type="button" disabled={busy} aria-busy={busy} onClick={() => void submit()}>{t(busy ? "prealertSubmitting" : error ? "prealertRetry" : "prealertConfirm")}</button>
    <button className={s.secondary} disabled={busy} onClick={() => navigateWithTransition("back", () => router.back())}>{t("edit")}</button>
  </>}</main>;
}
