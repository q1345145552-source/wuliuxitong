"use client";
import { useEffect, useRef, useState } from "react";
import { MOBILE_CUSTOMER_CHANGED } from "../customer-session";
import { requestMobileApi } from "../mobile-api";
import { useLanguage } from "../language-provider";
import type { MessageKey } from "../i18n";
import s from "../subpages.module.css";
import a from "./page.module.css";

type Address = { id: string; contactName: string; contactPhone: string; addressDetail: string; label?: string | null; isDefault: boolean };
const emptyDraft = { contactName: "", contactPhone: "", addressDetail: "", label: "", isDefault: false };
const sorted = (rows: Address[]) => [...rows].sort((x, y) => Number(y.isDefault) - Number(x.isDefault));

export default function Page() {
  const { t } = useLanguage();
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [addDraft, setAddDraft] = useState(emptyDraft);
  const [editDraft, setEditDraft] = useState(emptyDraft);
  const draft = editing !== null ? editDraft : addDraft;
  const setDraft = editing !== null ? setEditDraft : setAddDraft;
  const [error, setError] = useState<MessageKey | null>(null);
  const [notice, setNotice] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const [deleting, setDeleting] = useState<Address | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const changed = () => {
      lifetime.current?.abort();
      setAddresses([]); setAddDraft(emptyDraft); setEditDraft(emptyDraft); setAdding(false); setEditing(null); setDeleting(null); setError(null); setNotice(false);
      setRevision(v => v + 1);
    };
    window.addEventListener(MOBILE_CUSTOMER_CHANGED, changed);
    return () => window.removeEventListener(MOBILE_CUSTOMER_CHANGED, changed);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    locked.current = false; setBusy(false); setLoading(true); setLoadFailed(false);
    void requestMobileApi<{ items: Address[] }>("/client/addresses", { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setAddresses(sorted(data.items));
    }).catch(() => {
      if (!controller.signal.aborted) setLoadFailed(true);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);

  useEffect(() => { if (deleting) dialog.current?.showModal(); }, [deleting]);

  async function mutate(action: "add" | "edit" | "default" | "delete", row?: Address) {
    const controller = lifetime.current;
    if (locked.current || loading || !controller || controller.signal.aborted) return;
    if (action === "edit") {
      if (!draft.contactName.trim()) { setError("addressNameRequired"); return; }
      if (!draft.contactPhone.trim()) { setError("addressPhoneRequired"); return; }
      if (!draft.addressDetail.trim()) { setError("addressDetailRequired"); return; }
    }
    if (action === "add" || action === "edit") {
      if (!draft.contactName.trim() || !draft.contactPhone.trim() || !draft.addressDetail.trim()) { setError("addressRequired"); return; }
      if (!/^[0-9 +\-]+$/.test(draft.contactPhone) || !/^[0-9]{9,15}$/.test(draft.contactPhone.replace(/[ +\-]/g, ""))) { setError("addressPhoneInvalid"); return; }
    }
    locked.current = true; setBusy(true); setError(null);
    try {
      const signal = controller.signal;
      if (action === "add") {
        const created = await requestMobileApi<Address>("/client/addresses", { method: "POST", body: JSON.stringify(draft), signal });
        if (signal.aborted) return;
        setAddresses(rows => sorted([...rows.map(item => created.isDefault ? { ...item, isDefault: false } : item), created]));
        if (created.isDefault) setNotice(false);
        setDraft(emptyDraft); setAdding(false);
      } else if (action === "edit" && editing) {
        const updated = await requestMobileApi<Pick<Address, "id" | "contactName" | "contactPhone" | "addressDetail" | "label">>("/client/addresses/update", {
          method: "POST", body: JSON.stringify({ id: editing, contactName: draft.contactName, contactPhone: draft.contactPhone, addressDetail: draft.addressDetail, label: draft.label }), signal,
        });
        if (signal.aborted) return;
        setAddresses(rows => rows.map(item => item.id === updated.id ? { ...item, contactName: updated.contactName, contactPhone: updated.contactPhone, addressDetail: updated.addressDetail, label: updated.label } : item));
        setDraft(emptyDraft); setEditing(null);
      } else if (action === "default" && row) {
        await requestMobileApi("/client/addresses/set-default", { method: "POST", body: JSON.stringify({ id: row.id }), signal });
        if (signal.aborted) return;
        setAddresses(rows => sorted(rows.map(item => ({ ...item, isDefault: item.id === row.id })))); setNotice(false);
      } else if (action === "delete" && row) {
        await requestMobileApi(`/client/addresses?id=${encodeURIComponent(row.id)}`, { method: "DELETE", signal });
        if (signal.aborted) return;
        setAddresses(rows => rows.filter(item => item.id !== row.id));
        if (row.isDefault) setNotice(true);
        dialog.current?.close();
      }
    } catch {
      if (!controller.signal.aborted) { setError((action === "add" || action === "edit") ? "addressSaveFailed" : "addressActionFailed"); dialog.current?.close(); }
    } finally {
      if (!controller.signal.aborted) { locked.current = false; setBusy(false); }
    }
  }

  return <main className={`${s.content} ${a.addresses}`}><h2 className={s.srOnly}>{t("addresses")}</h2>

    {loading ? <><p className={s.srOnly} role="status" aria-busy="true">{t("addressLoading")}</p>
      {/* Round 82: an address card in grey until the list arrives. */}
      <div className={`${s.card} ${s.skeleton}`} data-skeleton="" aria-hidden="true">
        <div className={s.row}><strong><i className={s.bone} style={{ width: "7em" }} /></strong></div>
        <p><i className={s.bone} style={{ width: "8em" }} /></p><p><i className={s.bone} style={{ width: "80%" }} /></p>
      </div></> : loadFailed ? <div className={s.card}><p role="alert">{t("addressLoadFailed")}</p><button onClick={() => setRevision(v => v + 1)}>{t("sessionRetry")}</button></div> : <>
      {notice && <p role="status" className={s.hint}>{t("addressNoDefault")}</p>}
      {addresses.length === 0 && <p className={s.empty}>{t("addressEmpty")}</p>}
      {addresses.map(row => <article className={s.card} key={row.id}>
        <div className={s.row}><strong>{row.contactName}</strong>{row.isDefault && <span className={s.pill}>{t("addressDefault")}</span>}</div>
        {row.label && <p className={s.hint}>{row.label}</p>}<p>{row.contactPhone}</p><p>{row.addressDetail}</p>
        <div className={`${s.row} ${a.actions}`}>{!row.isDefault && <button disabled={busy} onClick={() => void mutate("default", row)}>{t("addressSetDefault")}</button>}<button disabled={busy || adding || editing !== null} onClick={() => {
          setEditDraft({ contactName: row.contactName, contactPhone: row.contactPhone, addressDetail: row.addressDetail, label: row.label ?? "", isDefault: row.isDefault });
          setEditing(row.id); setError(null);
        }}>{t("addressEdit")}</button><button disabled={busy} onClick={() => { setError(null); setDeleting(row); }}>{t("remove")}</button></div>
      </article>)}
      {!adding && editing === null && <button className={s.secondary} disabled={busy} onClick={() => { setAdding(true); setError(null); }}>{t("newAddress")}</button>}
      {(adding || editing !== null) && <form className={s.card} noValidate onSubmit={event => { event.preventDefault(); void mutate(editing !== null ? "edit" : "add"); }}><h3>{t(editing !== null ? "addressEdit" : "addressForm")}</h3>
        <label className={s.field}>{t("contactName")} *<input required autoComplete="name" disabled={busy} value={draft.contactName} onChange={e => setDraft(v => ({ ...v, contactName: e.target.value }))} /></label>
        <label className={s.field}>{t("phone")} *<input type="tel" required autoComplete="tel" disabled={busy} value={draft.contactPhone} onChange={e => setDraft(v => ({ ...v, contactPhone: e.target.value }))} /></label>
        <label className={s.field}>{t("fullAddress")} *<textarea required autoComplete="street-address" disabled={busy} value={draft.addressDetail} onChange={e => setDraft(v => ({ ...v, addressDetail: e.target.value }))} /></label>
        <label className={s.field}>{t("addressLabel")}<input disabled={busy} value={draft.label} onChange={e => setDraft(v => ({ ...v, label: e.target.value }))} /></label>
        {adding && <label className={a.check}><input type="checkbox" disabled={busy} checked={draft.isDefault} onChange={e => setDraft(v => ({ ...v, isDefault: e.target.checked }))} />{t("addressSetDefault")}</label>}
        <button type="submit" className={s.primary} disabled={busy}>{t(busy ? "addressSaving" : "addressSave")}</button><button type="button" className={s.secondary} disabled={busy} onClick={() => { setAdding(false); setEditing(null); setEditDraft(emptyDraft); setError(null); }}>{t("cancel")}</button>
      </form>}
    </>}
    {error && <p role="alert" className={s.error}>{t(error)}</p>}
    {deleting && <dialog ref={dialog} className={s.logoutDialog} aria-labelledby="address-delete-title" aria-describedby="address-delete-description" onClose={() => setDeleting(null)}>
      <h2 id="address-delete-title">{t("remove")}</h2><p id="address-delete-description">{t("addressDeleteConfirm")}</p><p>{deleting.contactName}</p>
      <button type="button" className={s.secondary} disabled={busy} autoFocus onClick={() => dialog.current?.close()}>{t("cancel")}</button><button type="button" className={s.primary} disabled={busy} onClick={() => void mutate("delete", deleting)}>{t(busy ? "addressWorking" : "remove")}</button>
    </dialog>}
  </main>;
}
