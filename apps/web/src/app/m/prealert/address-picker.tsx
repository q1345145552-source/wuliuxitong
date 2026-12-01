"use client";
import { useEffect, useRef, useState } from "react";
import { requestMobileApi } from "../mobile-api";
import { useLanguage } from "../language-provider";
import type { Address } from "../prealert-data";
import type { MessageKey } from "../i18n";
import s from "../subpages.module.css";
const empty = { contactName: "", contactPhone: "", addressDetail: "", label: "", isDefault: false };
export function AddressPicker({ selected, onSelect, onReady }: { selected: Address | null; onSelect: (address: Address | null) => void; onReady: (ready: boolean) => void }) {
  const { t } = useLanguage();
  const [rows, setRows] = useState<Address[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const locked = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const select = useRef(onSelect); select.current = onSelect;
  const current = useRef(selected); current.current = selected;
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    setLoading(true); setFailed(false); onReady(false);
    void requestMobileApi<{ items: Address[] }>("/client/addresses", { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setRows(data.items); onReady(true);
      select.current(data.items.find(a => a.id === current.current?.id) ?? data.items.find(a => a.isDefault) ?? null);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision, onReady]);
  async function add() {
    if (locked.current || !lifetime.current || lifetime.current.signal.aborted) return;
    if (!draft.contactName.trim() || !draft.contactPhone.trim() || !draft.addressDetail.trim()) { setError("addressRequired"); return; }
    if (!/^[0-9 +\-]+$/.test(draft.contactPhone) || !/^[0-9]{9,15}$/.test(draft.contactPhone.replace(/[ +\-]/g, ""))) { setError("addressPhoneInvalid"); return; }
    locked.current = true; setBusy(true); onReady(false); setError(null);
    const signal = lifetime.current.signal;
    try {
      const created = await requestMobileApi<Address>("/client/addresses", { method: "POST", body: JSON.stringify(draft), signal });
      if (signal.aborted) return;
      setRows(items => [...items.map(a => created.isDefault ? { ...a, isDefault: false } : a), created]);
      onSelect(created); setDraft(empty); setAdding(false);
    } catch { if (!signal.aborted) setError("addressSaveFailed"); }
    finally { if (!signal.aborted) { locked.current = false; setBusy(false); onReady(true); } }
  }
  return <>
    {loading ? <p role="status">{t("addressLoading")}</p> : failed ? <><p role="alert">{t("addressLoadFailed")}</p><button type="button" onClick={() => setRevision(v => v + 1)}>{t("sessionRetry")}</button></> : <>
      {!rows.length && <p>{t("addressEmpty")}</p>}
      <label className={s.field}>{t("receiver")} *<select required disabled={busy} value={selected?.id ?? ""} onChange={e => onSelect(rows.find(a => a.id === e.target.value) ?? null)}><option value="">{t("prealertSelect")}</option>{rows.map(a => <option key={a.id} value={a.id}>{a.contactName}{a.isDefault ? ` · ${t("addressDefault")}` : ""}</option>)}</select></label>
      {selected && <div><p>{selected.contactName}</p><p>{selected.contactPhone}</p><p>{selected.addressDetail}</p></div>}
      {!adding && <button type="button" className={s.secondary} onClick={() => setAdding(true)}>{t("newAddress")}</button>}
      {adding && <section aria-label={t("addressForm")}><h3>{t("addressForm")}</h3>
        <label className={s.field}>{t("contactName")} *<input autoComplete="name" disabled={busy} value={draft.contactName} onChange={e => setDraft(v => ({ ...v, contactName: e.target.value }))} /></label>
        <label className={s.field}>{t("phone")} *<input type="tel" autoComplete="tel" disabled={busy} value={draft.contactPhone} onChange={e => setDraft(v => ({ ...v, contactPhone: e.target.value }))} /></label>
        <label className={s.field}>{t("fullAddress")} *<textarea autoComplete="street-address" disabled={busy} value={draft.addressDetail} onChange={e => setDraft(v => ({ ...v, addressDetail: e.target.value }))} /></label>
        <label className={s.field}>{t("addressLabel")}<input disabled={busy} value={draft.label} onChange={e => setDraft(v => ({ ...v, label: e.target.value }))} /></label>
        <label><input type="checkbox" disabled={busy} checked={draft.isDefault} onChange={e => setDraft(v => ({ ...v, isDefault: e.target.checked }))} />{t("addressSetDefault")}</label>
        <button type="button" className={s.primary} disabled={busy} onClick={() => void add()}>{t(busy ? "addressSaving" : "addressSave")}</button><button type="button" disabled={busy} onClick={() => { setAdding(false); setError(null); }}>{t("cancel")}</button>
      </section>}
    </>}{error && <p className={s.error} role="alert">{t(error)}</p>}
  </>;
}
