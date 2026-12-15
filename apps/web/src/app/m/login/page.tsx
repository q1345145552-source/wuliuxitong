"use client";

import { Suspense, useRef, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, Package } from "lucide-react";
import { useLanguage } from "../language-provider";
import { LanguageSwitch, navigateWithTransition } from "../mobile-shell";
import type { MessageKey } from "../i18n";
import { clearCustomerSession, safeMobileNext, saveCustomerSession } from "../customer-session";
import styles from "./page.module.css";

export default function MobileLoginPage() {
  return <Suspense><MobileLogin /></Suspense>;
}

function MobileLogin() {
  const { t } = useLanguage();
  const router = useRouter();
  const [account, setAccount] = useState(() => {
    try {
      const savedAccount = window.sessionStorage.getItem("double-h.login-account") ?? "";
      window.sessionStorage.removeItem("double-h.login-account");
      return savedAccount;
    } catch { return ""; }
  });
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const submitting = useRef(false);
  const params = useSearchParams();
  const [dismissedExpiry, setDismissedExpiry] = useState(false);
  const expired = params.get("reason") === "expired" && !dismissedExpiry;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    if (!account.trim() || !password.trim()) { setError("loginRequired"); return; }
    submitting.current = true;
    setBusy(true);
    setError(null);
    setDismissedExpiry(true);
    // An attempted account switch must never leave another identity on a failed login.
    clearCustomerSession();
    try {
      const response = await fetch("/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account: account.trim(), password: password.trim(), role: "client" }),
        cache: "no-store", signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        setError(response.status === 429 ? "loginTooMany" : response.status === 400 || response.status === 401 || response.status === 403 ? "loginInvalid" : "loginServer");
        return;
      }
      // Never display the backend's error text. Validate the successful response before saving.
      const body = await response.json();
      const data = body?.data;
      const user = data?.user;
      if (typeof data?.token !== "string" || !data.token || typeof user?.id !== "string" || !user.id ||
          typeof user.companyId !== "string" || !user.companyId) {
        setError("loginServer"); return;
      }
      if (user.role !== "client" || data.brand !== null) {
        // Keep the rejected token only in this request's memory; revoke it before finishing.
        try {
          const logout = await fetch("/auth/logout", {
            method: "POST", headers: { Authorization: `Bearer ${data.token}` },
            cache: "no-store", signal: AbortSignal.timeout(15000),
          });
          if (!logout.ok) { setError("loginServer"); return; }
        } catch {
          setError("loginServer");
          return;
        }
        setError(user.role !== "client" ? "loginInvalid" : data.brand ? "loginAgentEntry" : "loginServer");
        return;
      }
      saveCustomerSession({ userId: user.id, companyId: user.companyId, role: "client", token: data.token });
      try { window.sessionStorage.removeItem("double-h.login-account"); } catch { /* Optional storage. */ }
      setPassword("");
      const next = safeMobileNext(new URLSearchParams(window.location.search).get("next"));
      navigateWithTransition("tab", () => router.replace(next));
    } catch (cause) {
      setError(cause instanceof SyntaxError ? "loginServer" : "loginNetwork");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <main className={styles.login}>
    {/* Round 79: the shell no longer has a language bar; the login page keeps its own switch beside the mark. */}
    <div className={styles.head}><div className={styles.mark} aria-hidden="true"><Package /></div><LanguageSwitch /></div>
    <h2>Double H Cargo</h2>
    <p className={styles.intro}>{t("existingAccount")}</p>
    {params.get("reason") === "password-changed" && <p role="status">{t("passwordChanged")}</p>}
    {expired && <p className={styles.error} role="alert">{t("sessionExpired")}</p>}
    <form onSubmit={submit} noValidate aria-busy={busy}>
      <label htmlFor="mobile-customer-id">{t("loginCustomerId")}</label>
      <input id="mobile-customer-id" name="account" autoComplete="username" autoCapitalize="none" spellCheck={false} value={account} onChange={(event) => setAccount(event.target.value)} disabled={busy} aria-describedby={error ? "mobile-login-error" : undefined} />
      <label htmlFor="mobile-password">{t("password")}</label>
      <div className={styles.password}>
        <input id="mobile-password" name="password" type={visible ? "text" : "password"} autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} aria-describedby={error ? "mobile-login-error" : undefined} />
        <button type="button" onClick={() => setVisible(!visible)} aria-label={t(visible ? "loginHidePassword" : "loginShowPassword")} aria-pressed={visible}>{visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}</button>
      </div>
      {error && <p id="mobile-login-error" className={styles.error} role="alert">{t(error)}</p>}
      <button className={styles.submit} type="submit" disabled={busy}>{t(busy ? "loginPending" : "loginSignIn")}</button>
    </form>
    {/* Round 75: a weaker second button. Signed-out visitors may browse the clearance list; the login flow above is unchanged. */}
    <button className={styles.browse} type="button" disabled={busy} onClick={() => {
      try { window.sessionStorage.setItem("double-h.login-account", account); } catch { /* Optional storage. */ }
      navigateWithTransition("forward", () => { router.push("/m/clearance"); });
    }}>{t("clearanceBrowse")}</button>
    <p className={styles.privacy}><a href="/m/privacy" onClick={event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      try { window.sessionStorage.setItem("double-h.login-account", account); } catch { /* Optional storage. */ }
      navigateWithTransition("forward", () => router.push("/m/privacy"));
    }}>{t("privacyTitle")}</a></p>
  </main>;
}
