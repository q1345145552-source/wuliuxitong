"use client";

import { Suspense, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, Package } from "lucide-react";
import { AUTH_SESSION_STORAGE_KEY, getOptionalSession } from "../../../auth/auth-session";
import { discardResponseBody, withRequestTimeout } from "../../../modules/shared/request-deadline";
import { useLanguage } from "../language-provider";
import { LanguageSwitch, navigateWithTransition } from "../mobile-shell";
import type { MessageKey } from "../i18n";
import { clearCustomerSession, MOBILE_CUSTOMER_CHANGED, safeMobileNext, saveCustomerSession } from "../customer-session";
import styles from "./page.module.css";

// Clearing an already empty session does not notify another tab. This temporary
// marker identifies the latest submit, without storing an account, password or token.
const LOGIN_ATTEMPT = "double-h.login-attempt";

function beginLoginAttempt() {
  try {
    const storage = window.localStorage;
    const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
    storage.setItem(LOGIN_ATTEMPT, id);
    const ownsMarker = () => {
      // null means storage failed, not that another tab took over.
      try { return storage.getItem(LOGIN_ATTEMPT) === id; } catch { return null; }
    };
    if (!ownsMarker()) return null;
    return {
      controller: new AbortController(),
      ownsMarker,
      release() {
        try { if (ownsMarker()) storage.removeItem(LOGIN_ATTEMPT); } catch { /* Storage became unavailable. */ }
      },
    };
  } catch {
    return null;
  }
}

async function revokeLogin(token: string) {
  try {
    const response = await withRequestTimeout(15_000, signal => fetch("/auth/logout", {
      method: "POST", headers: { Authorization: `Bearer ${token}` },
      cache: "no-store", signal,
    }));
    void discardResponseBody(response);
    return response.ok;
  } catch {
    return false;
  }
}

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
  const submitting = useRef<ReturnType<typeof beginLoginAttempt>>(null);
  const visit = useRef(0);
  const params = useSearchParams();
  const [dismissedExpiry, setDismissedExpiry] = useState(false);
  const expired = params.get("reason") === "expired" && !dismissedExpiry;

  function cancelLogin() {
    visit.current++;
    submitting.current?.controller.abort();
  }

  // A login belongs to this visit, not to a later visit to the same URL.
  useLayoutEffect(() => {
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === AUTH_SESSION_STORAGE_KEY || event.key === "mock_session_v1" ||
          (event.key === LOGIN_ATTEMPT && submitting.current?.ownsMarker() === false)) cancelLogin();
    };
    window.addEventListener("pagehide", cancelLogin);
    window.addEventListener("popstate", cancelLogin);
    window.addEventListener("storage", storage);
    window.addEventListener(MOBILE_CUSTOMER_CHANGED, cancelLogin);
    return () => {
      cancelLogin();
      window.removeEventListener("pagehide", cancelLogin);
      window.removeEventListener("popstate", cancelLogin);
      window.removeEventListener("storage", storage);
      window.removeEventListener(MOBILE_CUSTOMER_CHANGED, cancelLogin);
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    if (!account.trim() || !password.trim()) { setError("loginRequired"); return; }
    setError(null);
    setDismissedExpiry(true);
    // An attempted account switch must never leave another identity on a failed login.
    clearCustomerSession();
    const attempt = beginLoginAttempt();
    if (!attempt) { setError("loginStorage"); return; }
    const current = () => !attempt.controller.signal.aborted && window.location.pathname === "/m/login";
    setBusy(true);
    submitting.current = attempt;
    try {
      const { response, body } = await withRequestTimeout(15_000, async signal => {
        const response = await fetch("/auth/login", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ account: account.trim(), password: password.trim(), role: "client" }),
          cache: "no-store", signal,
        });
        if (!response.ok) void discardResponseBody(response);
        return { response, body: response.ok ? await response.json() : null };
      }, attempt.controller.signal);
      // A body already handed to the browser may settle even after cancellation.
      if (!current()) return;
      const ownsMarker = attempt.ownsMarker();
      if (ownsMarker === false || getOptionalSession()) return;
      if (!response.ok) {
        setError(response.status === 429 ? "loginTooMany" : response.status === 400 || response.status === 401 || response.status === 403 ? "loginInvalid" : "loginServer");
        return;
      }
      // Never display the backend's error text. Validate the successful response before saving.
      const data = body?.data;
      const user = data?.user;
      if (typeof data?.token !== "string" || !data.token || typeof user?.id !== "string" || !user.id ||
          typeof user.companyId !== "string" || !user.companyId) {
        setError("loginServer"); return;
      }
      if (ownsMarker === null) {
        setError("loginStorage");
        void revokeLogin(data.token);
        return;
      }
      if (user.role !== "client" || data.brand !== null) {
        // Keep the rejected token only in this request's memory; revoke it before finishing.
        const revoked = await revokeLogin(data.token);
        if (!current()) return;
        if (!revoked) { setError("loginServer"); return; }
        setError(user.role !== "client" ? "loginInvalid" : data.brand ? "loginAgentEntry" : "loginServer");
        return;
      }
      submitting.current = null; // Our own session event must not invalidate this navigation.
      saveCustomerSession({ userId: user.id, companyId: user.companyId, role: "client", token: data.token });
      if (getOptionalSession()?.token !== data.token) {
        setError("loginStorage");
        void revokeLogin(data.token);
        return;
      }
      try { window.sessionStorage.removeItem("double-h.login-account"); } catch { /* Optional storage. */ }
      setPassword("");
      const next = safeMobileNext(new URLSearchParams(window.location.search).get("next"));
      const origin = visit.current;
      navigateWithTransition("tab", () => {
        if (visit.current === origin && current() && getOptionalSession()?.token === data.token) router.replace(next);
      });
    } catch (cause) {
      if (current()) setError(cause instanceof SyntaxError ? "loginServer" : "loginNetwork");
    } finally {
      attempt.release();
      submitting.current = null;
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
      cancelLogin(); // Cancel before the view transition starts, not just on unmount.
      try { window.sessionStorage.setItem("double-h.login-account", account); } catch { /* Optional storage. */ }
      navigateWithTransition("forward", () => router.push("/m/privacy"));
    }}>{t("privacyTitle")}</a></p>
  </main>;
}
