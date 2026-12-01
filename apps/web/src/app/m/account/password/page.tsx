"use client";

import { useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { clearCustomerSession } from "../../customer-session";
import { MobileApiError, requestMobileApi } from "../../mobile-api";
import { useLanguage } from "../../language-provider";
import type { MessageKey } from "../../i18n";
import s from "../../subpages.module.css";
import styles from "./page.module.css";

const fields = ["oldPassword", "newPassword", "confirmPassword"] as const;

export default function PasswordPage() {
  const { t } = useLanguage();
  const [values, setValues] = useState({ oldPassword: "", newPassword: "", confirmPassword: "" });
  const [visible, setVisible] = useState({ oldPassword: false, newPassword: false, confirmPassword: false });
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const oldPassword = values.oldPassword.trim();
    const newPassword = values.newPassword.trim();
    const invalid = !oldPassword ? "passwordOldRequired" : !newPassword ? "passwordNewRequired"
      : newPassword.length > 128 ? "passwordTooLong" : newPassword === oldPassword ? "passwordSame"
      : newPassword !== values.confirmPassword.trim() ? "passwordMismatch" : null;
    setError(invalid);
    if (invalid) return;
    submitting.current = true;
    setBusy(true);
    try {
      const result = await requestMobileApi<{ changed: boolean }>("/auth/change-password", {
        method: "POST", body: JSON.stringify({ oldPassword, newPassword }),
      });
      if (result?.changed !== true) throw new MobileApiError("response");
      clearCustomerSession();
      // Discard private router/React memory as well as the shared login and caches.
      window.location.replace("/m/login?reason=password-changed");
    } catch (cause) {
      if (cause instanceof MobileApiError && ["guest", "invalid", "changed"].includes(cause.kind)) return;
      if (cause instanceof MobileApiError && cause.status === 400) {
        setValues(current => ({ ...current, oldPassword: "" }));
        setError("passwordWrong");
      } else {
        setError(cause instanceof MobileApiError && cause.kind === "connection" ? "loginNetwork"
          : cause instanceof MobileApiError && cause.status === 429 ? "passwordTooMany" : "loginServer");
      }
      submitting.current = false;
      setBusy(false);
    }
  }

  return <main className={s.content}>
    <form className={s.card} onSubmit={submit} noValidate aria-busy={busy}>
      {fields.map(field => <div key={field} className={s.field}>
        <label htmlFor={field}>{t(field)}</label>
        <div className={styles.password}>
          <input id={field} type={visible[field] ? "text" : "password"}
            autoComplete={field === "oldPassword" ? "current-password" : "new-password"}
            autoCapitalize="none" spellCheck={false} disabled={busy} value={values[field]}
            aria-describedby={error ? "password-error" : undefined}
            onChange={event => setValues(current => ({ ...current, [field]: event.target.value }))} />
          <button type="button" aria-label={`${t(visible[field] ? "loginHidePassword" : "loginShowPassword")} · ${t(field)}`}
            aria-pressed={visible[field]} onClick={() => setVisible(current => ({ ...current, [field]: !current[field] }))}>
            {visible[field] ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </button>
        </div>
      </div>)}
      {error && <p id="password-error" className={s.error} role="alert">{t(error)}</p>}
      <button type="submit" className={s.primary} disabled={busy}>{t(busy ? "passwordPending" : "security")}</button>
    </form>
  </main>;
}
