"use client";

/**
 * 系统后台「尾货清仓 → 收款账户」（/staff/clearance/payment-account，尾货清仓第 74 轮）。只有 admin（员工直接打开网址只显示「没有权限」）。
 * 银行名、户名、账号三栏；页面里先按后端同样的规矩核（workbench-rules.ts checkAccountForm），保存前出页面里的确认框；
 * 显示最后谁改的、什么时候改的；写明「修改只影响以后出的账单，已经出的账单不变」。
 * 保存失败：表单里填的保持不动，按当前语言显示后台给的原因；连点只发一次。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchPaymentAccount, updatePaymentAccount, type PaymentAccountView } from "../../services/clearance-workbench-api";
import { ClearanceFrame, ConfirmDialog, ErrorLine, ToastLine, btnGhost, btnPrimary, dim, formatTime, inputStyle, labelStyle, note, noteErr, renderNote, type ClearanceCtx, type Note } from "./ui";
import { ACCOUNT_NAME_MAX, ACCOUNT_NO_MAX, BANK_NAME_MAX, checkAccountForm, sameAccount, type AccountForm } from "./workbench-rules";

export default function ClearancePaymentAccountView() {
  return (
    <ClearanceFrame need="admin" title="accountTitle" deniedHint="accountAdminOnly">
      {(ctx) => <AccountBody ctx={ctx} />}
    </ClearanceFrame>
  );
}

const EMPTY: AccountForm = { bankName: "", accountName: "", accountNo: "" };

function AccountBody({ ctx }: { ctx: ClearanceCtx }) {
  const { t, err } = ctx;
  const show = (n: Note | null) => renderNote(n, t, err);
  const [saved, setSaved] = useState<PaymentAccountView | null | undefined>(undefined);
  const [form, setForm] = useState<AccountForm>(EMPTY);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [fieldError, setFieldError] = useState<{ field: keyof AccountForm; note: Note } | null>(null);
  const [error, setError] = useState<Note | null>(null);
  const [toast, setToast] = useState<Note | null>(null);
  const [confirming, setConfirming] = useState<AccountForm | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const a = await fetchPaymentAccount();
      setSaved(a);
      setForm(a ? { bankName: a.bankName, accountName: a.accountName, accountNo: a.accountNo } : EMPTY);
      setLoadError(null);
    } catch (e) {
      setLoadError(e);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const unchanged = sameAccount(saved ?? null, form);

  function askSave() {
    if (busyRef.current) return;
    setError(null);
    setToast(null);
    const c = checkAccountForm(form);
    if (!c.ok) { setFieldError({ field: c.field, note: note(c.key) }); return; }
    setFieldError(null);
    setConfirming(c.value);
  }

  async function doSave() {
    const value = confirming;
    if (!value || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const a = await updatePaymentAccount(value);
      setSaved(a);
      if (a) setForm({ bankName: a.bankName, accountName: a.accountName, accountNo: a.accountNo });
      setConfirming(null);
      setToast(note("tAccountSaved"));
    } catch (e) {
      // 失败：表单里填的不动
      setConfirming(null);
      setError(note("failed", { action: note("actSave"), reason: noteErr(e) }));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div>
        <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
        <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
      </div>
    );
  }
  if (saved === undefined) return <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>;

  const field = (k: keyof AccountForm, label: string, max: number, mono?: boolean) => (
    <div style={{ marginBottom: 14 }}>
      <label style={labelStyle} htmlFor={`clr-acc-${k}`}>{label}</label>
      <input
        id={`clr-acc-${k}`}
        data-field={k}
        value={form[k]}
        maxLength={max + 20}
        disabled={busy}
        onChange={(e) => { setForm((f) => ({ ...f, [k]: e.target.value })); if (fieldError?.field === k) setFieldError(null); }}
        style={{ ...inputStyle, ...(mono ? { fontFamily: "var(--a3-mono, monospace)" } : {}), ...(fieldError?.field === k ? { borderColor: "var(--c-red)" } : {}) }}
        aria-invalid={fieldError?.field === k}
      />
      {fieldError?.field === k ? <div role="alert" style={{ color: "var(--c-red-deep)", fontSize: 12, marginTop: 4 }}>{show(fieldError.note)}</div> : null}
    </div>
  );

  return (
    <div data-account-page style={{ maxWidth: 560 }}>
      <div data-account-hint style={{ marginBottom: 14, padding: "10px 12px", borderRadius: 8, background: "var(--c-amber-bg)", color: "var(--c-amber-deep)", fontSize: 13 }}>{t("accountHint")}</div>
      <ErrorLine text={show(error)} />
      <ToastLine text={show(toast)} onClose={() => setToast(null)} />
      {!saved ? <div style={{ marginBottom: 12, fontSize: 13, color: "var(--c-red-deep)" }}>{t("accountEmpty")}</div> : null}
      {field("bankName", t("fBankName"), BANK_NAME_MAX)}
      {field("accountName", t("fAccountName"), ACCOUNT_NAME_MAX)}
      {field("accountNo", t("fAccountNo"), ACCOUNT_NO_MAX, true)}
      <div style={{ fontSize: 12, color: "var(--t-muted)", marginTop: -8, marginBottom: 14 }}>{t("accountNoHint")}</div>
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <button type="button" data-save disabled={busy || unchanged} onClick={askSave} style={dim(btnPrimary, busy || unchanged)}>{busy ? t("saving") : t("save")}</button>
        {saved ? (
          <span data-account-updated style={{ fontSize: 12, color: "var(--t-muted)" }}>
            {t("accountUpdated", { time: formatTime(saved.updatedAt), name: saved.updatedByName ?? saved.updatedBy ?? t("emptyValue") })}
          </span>
        ) : null}
      </div>
      {confirming ? (
        <ConfirmDialog
          title={t("accountConfirmTitle")}
          text={t("accountConfirmText", { bank: confirming.bankName, name: confirming.accountName, no: confirming.accountNo })}
          confirmLabel={busy ? t("saving") : t("save")}
          cancelLabel={t("cancel")}
          busy={busy}
          onConfirm={() => void doSave()}
          onCancel={() => setConfirming(null)}
        />
      ) : null}
    </div>
  );
}
