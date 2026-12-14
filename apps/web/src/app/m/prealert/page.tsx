"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { navigateWithTransition } from "../mobile-shell";
import { useDemoState } from "../demo-state";
import { createPrealertRequestId, limitPrealertRemark, prealertRemarkLimit, cargoTypes, prealertWarehouses, normalizePrealertWarehouse, warehouseKeys, prealertIssues, type DraftIssue, type ProductDraft } from "../prealert-data";
import { AddressPicker } from "./address-picker";
import { useLanguage } from "../language-provider";
import s from "../subpages.module.css";

export default function Page() {
  const { t } = useLanguage();
  const { draft, setDraft, setAttempt } = useDemoState();
  const [addressReady, setAddressReady] = useState(false);
  const [errors, setErrors] = useState<DraftIssue[]>([]);
  const router = useRouter();
  useEffect(() => { setDraft(normalizePrealertWarehouse); }, [draft.warehouse, setDraft]);
  function product(id: number, patch: Partial<ProductDraft>) { setDraft(v => ({ ...v, products: v.products.map(p => p.id === id ? { ...p, ...patch } : p) })); }
  return <main className={s.content}><h2 className={s.srOnly}>{t("newPrealertTitle")}</h2><form noValidate onSubmit={e => {
    e.preventDefault();
    const issues = prealertIssues(draft); setErrors(issues);
    if (issues.length || !addressReady) return;
    // Snapshot both data and ID: retries always submit the exact same request.
    setAttempt({ draft: structuredClone(draft), requestId: createPrealertRequestId() });
    navigateWithTransition("forward", () => router.push("/m/prealert/review"));
  }}>
    <fieldset className={s.card}><legend>{t("method")}</legend>
      <label className={s.field}>{t("warehouse")} *<select required value={normalizePrealertWarehouse(draft).warehouse} onChange={e => setDraft(v => ({ ...v, warehouse: e.target.value }))}><option value="">{t("prealertSelect")}</option>{prealertWarehouses.map(w => <option key={w} value={w}>{t(warehouseKeys[w])}</option>)}</select></label>
      <label className={s.field}>{t("method")} *<select required value={draft.method} onChange={e => setDraft(v => ({ ...v, method: e.target.value as "" | "sea" | "land" }))}><option value="">{t("prealertSelect")}</option><option value="sea">{t("sea")}</option><option value="land">{t("road")}</option></select></label>
      <label className={s.field}>{t("prealertPackageUnit")}<select value={draft.packageUnit} onChange={e => setDraft(v => ({ ...v, packageUnit: e.target.value as "box" | "bag" }))}><option value="box">{t("boxes")}</option><option value="bag">{t("orderBags")}</option></select></label>
    </fieldset>
    <fieldset className={s.card}><legend>{t("products")}</legend>{draft.products.map((p, index) => <div className={s.product} key={p.id}>
      <h3>{t("products")} {index + 1}</h3>
      <label className={s.field}>{t("itemName")} *<textarea required value={p.itemName} aria-invalid={errors.some(e => e.row === index + 1 && e.key === "prealertNameRequired")} onChange={e => product(p.id, { itemName: e.target.value })} /></label>
      <label className={s.field}>{t("prealertQuantity")} *<input type="text" inputMode="numeric" required value={p.quantity} aria-invalid={errors.some(e => e.row === index + 1 && e.key === "prealertQuantityInvalid")} onChange={e => product(p.id, { quantity: e.target.value })} /></label>
      <label className={s.field}>{t("cargoType")}<select value={p.cargo} onChange={e => product(p.id, { cargo: e.target.value as ProductDraft["cargo"] })}>{cargoTypes.map(k => <option key={k} value={k}>{t(k)}</option>)}</select></label>
      <label className={s.field}>{t("domestic")} · {t("optional")}<input value={p.domestic} onChange={e => product(p.id, { domestic: e.target.value })} /></label>
      <button type="button" disabled={draft.products.length === 1} onClick={() => setDraft(v => ({ ...v, products: v.products.length > 1 ? v.products.filter(row => row.id !== p.id) : v.products }))}>{t("remove")} {index + 1}</button>
    </div>)}<button className={s.secondary} type="button" onClick={() => setDraft(v => ({ ...v, products: [...v.products, { id: Math.max(...v.products.map(p => p.id), 0) + 1, itemName: "", quantity: "", cargo: "normal", domestic: "" }] }))}>{t("addProduct")}</button></fieldset>
    <fieldset className={s.card}><legend>{t("receiver")}</legend><AddressPicker selected={draft.receiver} onReady={setAddressReady} onSelect={receiver => setDraft(v => ({ ...v, receiver }))} /></fieldset>
    <label className={s.field}>{t("prealertRemarkLabel")}
      <textarea name="remark" rows={3} value={draft.remark} placeholder={t("prealertRemarkPlaceholder")} aria-describedby="prealert-remark-count" onChange={e => setDraft(v => ({ ...v, remark: limitPrealertRemark(e.target.value) }))} />
      <small id="prealert-remark-count">{Array.from(draft.remark).length}/{prealertRemarkLimit}</small>
    </label>
    {!!errors.length && <div className={s.error} role="alert">{errors.map((error, i) => <p key={i}>{error.row ? `${t("products")} ${error.row}: ` : ""}{t(error.key)}</p>)}</div>}
    <button className={s.primary} type="submit" disabled={!addressReady}>{t("review")}</button>
  </form></main>;
}
