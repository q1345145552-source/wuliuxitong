"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { readCustomerSession } from "../customer-session";
import { logoutCustomer } from "../customer-logout";
import { LanguageSwitch, navigateWithTransition } from "../mobile-shell";
import { useLanguage } from "../language-provider";
import { PushSettings } from "../push-ui";
import s from "../subpages.module.css";

export default function Page() {
  const { t } = useLanguage();
  const router = useRouter();
  const [customer] = useState(() => readCustomerSession());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (confirming) dialog.current?.showModal();
  }, [confirming]);

  async function confirmLogout() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    await logoutCustomer();
    // A fresh document discards all private React/router memory. Older history
    // entries are still guarded by the local-session check before content paints.
    window.location.replace("/m/login");
  }

  return <main className={s.content}><div className={s.hero}><div className={s.row}><span className={s.avatar}>H</span><div><h2>{customer?.userId}</h2><p>{t("customerCode")}</p></div></div><p>Double H · {t("customerAccount")}</p></div>
    <div className={s.card}><Link className={s.menu} href="/m/addresses">{t("addresses")} <span>›</span></Link><Link className={s.menu} href="/m/account/password">{t("security")} <span>›</span></Link><h3>{t("language")}</h3><LanguageSwitch /></div>
    <PushSettings />
    <div className={s.card}><h3>{t("help")}</h3><Link className={s.menu} href="/m/privacy">{t("privacyTitle")} <span>›</span></Link><h3>{t("tracking")}</h3><p>{t("helpTracking")}</p><h3>{t("prealert")}</h3><p>{t("helpPrealert")}</p><h3>{t("addresses")}</h3><p>{t("helpAddresses")}</p><button type="button" className={s.secondary} onClick={() => navigateWithTransition("tab", () => router.replace("/m/messages"))}>{t("contact")}</button></div>
    <button type="button" className={s.secondary} disabled={busy} onClick={() => setConfirming(true)}>{t("logout")}</button>
    {confirming && <dialog ref={dialog} className={s.logoutDialog} aria-labelledby="logout-title" aria-describedby="logout-description" onClose={() => setConfirming(false)}>
      <h2 id="logout-title">{t("logout")}</h2><p id="logout-description">{t("logoutConfirm")}</p>
      <button type="button" className={s.secondary} disabled={busy} autoFocus onClick={() => dialog.current?.close()}>{t("cancel")}</button>
      <button type="button" className={s.primary} disabled={busy} onClick={confirmLogout}>{t(busy ? "logoutPending" : "logout")}</button>
    </dialog>}
  </main>;
}
