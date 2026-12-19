"use client";

/**
 * 尾货清仓后台页面共用的外框和小部件（尾货清仓第 71 轮）。
 *
 * ClearanceFrame：每一页最外面套一层 ——
 *   · 右上角「ไทย / 中文」切换（默认泰语，选过记在浏览器本地，见 i18n.ts）；
 *   · 现问后端自己有哪几项尾货权限，没有这一页要的权限就只显示「没有权限」，页面内容一概不画、不发别的请求
 *     （菜单里藏掉只是看不到入口，直接打开网址也要挡住；后端每个接口另外还会再核一次）。
 * 弹窗一律用页面里画的（agent-ui 的 Modal，带 role="dialog"），不用浏览器自带的 alert / confirm / prompt。
 */
import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { getOptionalSession } from "../../auth/auth-session";
import { Modal } from "../../components/admin/agents/agent-ui";
import { fetchMyClearancePermissions } from "../../services/clearance-admin-api";
import { useClearanceLang, type ClearanceLang, type ClearanceMsgKey, type ClearanceT } from "./i18n";
import { CLEARANCE_PERMISSIONS, canUseClearancePage, isOneOf, type ClearancePageNeed, type ClearancePermission } from "./rules";
import { errorText } from "./server-errors";

export interface ClearanceCtx {
  lang: ClearanceLang;
  t: ClearanceT;
  /** catch 到的错误 → 当前语言 */
  err: (e: unknown) => string;
  role: string;
  userId: string;
  perms: ReadonlySet<ClearancePermission>;
}

type Gate = { state: "checking" } | { state: "error"; error: unknown } | { state: "ready"; role: string; userId: string; perms: ReadonlySet<ClearancePermission> };

export function LangSwitch({ lang, setLang, t }: { lang: ClearanceLang; setLang: (l: ClearanceLang) => void; t: ClearanceT }) {
  const btn = (value: ClearanceLang, label: string): ReactNode => (
    <button
      type="button"
      data-lang={value}
      aria-pressed={lang === value}
      onClick={() => setLang(value)}
      style={{
        padding: "4px 12px", fontSize: 13, border: "none", cursor: "pointer", borderRadius: 6,
        background: lang === value ? "var(--c-blue)" : "transparent", color: lang === value ? "var(--white)" : "var(--t-strong)", fontWeight: lang === value ? 600 : 400,
      }}
    >
      {label}
    </button>
  );
  return (
    <div role="group" aria-label={t("langSwitchLabel")} style={{ display: "inline-flex", gap: 2, padding: 2, border: "1px solid var(--l-strong)", borderRadius: 8, background: "var(--white)" }}>
      {btn("th", "ไทย")}
      {btn("zh", "中文")}
    </div>
  );
}

export function ClearanceFrame({ need, title, deniedHint, actions, children }: {
  need: ClearancePageNeed;
  title: ClearanceMsgKey;
  /** 没权限时下面那句小字（默认：admin 页写「只有管理员能管理分类」，别的写「找管理员开通」） */
  deniedHint?: ClearanceMsgKey;
  actions?: (ctx: ClearanceCtx) => ReactNode;
  children: (ctx: ClearanceCtx) => ReactNode;
}) {
  const { lang, setLang, t } = useClearanceLang();
  const [gate, setGate] = useState<Gate>({ state: "checking" });
  const err = useCallback((e: unknown) => errorText(e, lang), [lang]);

  const check = useCallback(async () => {
    setGate({ state: "checking" });
    const session = getOptionalSession();
    if (!session || (session.role !== "admin" && session.role !== "staff")) {
      setGate({ state: "ready", role: session?.role ?? "", userId: session?.userId ?? "", perms: new Set() });
      return;
    }
    try {
      const list = await fetchMyClearancePermissions();
      setGate({ state: "ready", role: session.role, userId: session.userId, perms: new Set(list.filter((p): p is ClearancePermission => isOneOf(CLEARANCE_PERMISSIONS, p))) });
    } catch (e) {
      setGate({ state: "error", error: e });
    }
  }, []);
  useEffect(() => { void check(); }, [check]);

  const allowed = gate.state === "ready" && canUseClearancePage(need, { role: gate.role, perms: gate.perms });
  const ctx: ClearanceCtx | null = gate.state === "ready" ? { lang, t, err, role: gate.role, userId: gate.userId, perms: gate.perms } : null;

  return (
    <div lang={lang} data-clearance-page={need} style={{ maxWidth: "100%", padding: "20px 24px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>{t(title)}</h2>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {allowed && ctx && actions ? actions(ctx) : null}
          <LangSwitch lang={lang} setLang={setLang} t={t} />
        </div>
      </div>
      {gate.state === "checking" ? (
        <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("checkingPermission")}</p>
      ) : gate.state === "error" ? (
        <div>
          <ErrorLine text={t("permissionCheckFailed", { reason: err(gate.error) })} />
          <button type="button" onClick={() => void check()} style={btnGhost}>{t("retry")}</button>
        </div>
      ) : !allowed || !ctx ? (
        <div data-no-permission style={{ padding: "28px 20px", border: "1px solid var(--l-soft)", borderRadius: 10, background: "var(--s-alt)", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 600, color: "var(--t-strong)", marginBottom: 6 }}>{t("noPermission")}</div>
          <div style={{ fontSize: 13, color: "var(--t-muted)" }}>{deniedHint ? t(deniedHint) : need === "admin" ? t("categoryAdminOnly") : t("noPermissionHint")}</div>
        </div>
      ) : (
        children(ctx)
      )}
    </div>
  );
}

/* ────────────────────────── 小部件 ────────────────────────── */

export const btnPrimary: CSSProperties = { padding: "8px 16px", background: "var(--c-blue)", color: "var(--white)", border: "none", borderRadius: 6, cursor: "pointer", fontWeight: 600, fontSize: 13, whiteSpace: "nowrap" };
export const btnGhost: CSSProperties = { padding: "7px 14px", border: "1px solid var(--l-strong)", color: "var(--t-strong)", background: "var(--white)", borderRadius: 6, cursor: "pointer", fontSize: 13, whiteSpace: "nowrap" };
export const btnDanger: CSSProperties = { ...btnGhost, border: "1px solid var(--c-red)", color: "var(--c-red)" };
export const btnSmall: CSSProperties = { padding: "3px 10px", border: "1px solid var(--l-strong)", color: "var(--t-strong)", background: "var(--white)", borderRadius: 6, cursor: "pointer", fontSize: 12, whiteSpace: "nowrap" };
export const inputStyle: CSSProperties = { width: "100%", padding: "7px 10px", border: "1px solid var(--l-strong)", borderRadius: 6, fontSize: 13, boxSizing: "border-box", background: "var(--white)", fontFamily: "inherit" };
export const labelStyle: CSSProperties = { display: "block", fontSize: 13, color: "var(--t-body)", fontWeight: 600, marginBottom: 4 };
export const thStyle: CSSProperties = { padding: "6px 10px", textAlign: "left", fontSize: 12, fontWeight: 600, color: "var(--t-body)", borderBottom: "2px solid var(--l-soft)", whiteSpace: "nowrap" };
export const tdStyle: CSSProperties = { padding: "7px 10px", fontSize: 13, borderBottom: "1px solid var(--s-sunken)", verticalAlign: "middle" };

/** 按钮灰掉时的样子 */
export function dim(style: CSSProperties, disabled: boolean): CSSProperties {
  return disabled ? { ...style, opacity: 0.45, cursor: "not-allowed" } : style;
}

export { note, noteErr, renderNote, type Note, type NoteArg } from "./notes";

export function ErrorLine({ text }: { text: string }) {
  if (!text) return null;
  return <div role="alert" style={{ marginBottom: 12, padding: 10, background: "var(--c-red-bg)", borderRadius: 8, color: "var(--c-red-deep)", fontSize: 13, whiteSpace: "pre-wrap" }}>{text}</div>;
}

export function ToastLine({ text, onClose }: { text: string; onClose: () => void }) {
  if (!text) return null;
  return (
    <div role="status" onClick={onClose} style={{ cursor: "pointer", marginBottom: 12, padding: "10px 16px", background: "var(--c-green-bg)", color: "var(--c-green-deep)", borderRadius: 8, fontSize: 13 }}>
      {text}
    </div>
  );
}

export function StatusBadge({ status, t }: { status: string; t: ClearanceT }) {
  const tone: Record<string, { bg: string; color: string }> = {
    draft: { bg: "var(--s-sunken)", color: "var(--t-muted)" },
    pending: { bg: "var(--c-amber-bg)", color: "var(--c-amber-deep)" },
    listed: { bg: "var(--c-green-bg)", color: "var(--c-green-deep)" },
    offline: { bg: "var(--c-red-bg)", color: "var(--c-red-deep)" },
  };
  const p = tone[status] ?? tone.draft;
  const key = (`status_${status}` as ClearanceMsgKey);
  return <span data-status={status} style={{ display: "inline-block", padding: "2px 8px", borderRadius: 10, fontSize: 12, background: p.bg, color: p.color, whiteSpace: "nowrap" }}>{isStatus(status) ? t(key) : status}</span>;
}

function isStatus(s: string): boolean {
  return s === "draft" || s === "pending" || s === "listed" || s === "offline";
}

export function MineTag({ t }: { t: ClearanceT }) {
  return <span data-mine style={{ display: "inline-block", marginLeft: 6, padding: "1px 6px", borderRadius: 8, fontSize: 11, background: "var(--c-blue-bg, #e8f0fe)", color: "var(--c-blue)", whiteSpace: "nowrap" }}>{t("mine")}</span>;
}

/** 来源标签：员工发布 / 客户上传（第 100 轮） */
export function SourceTag({ source, t }: { source: string; t: ClearanceT }) {
  const seller = source === "seller";
  return (
    <span data-source={source} style={{ display: "inline-block", padding: "1px 6px", borderRadius: 8, fontSize: 11, whiteSpace: "nowrap", background: seller ? "var(--c-amber-bg)" : "var(--s-sunken)", color: seller ? "var(--c-amber-deep)" : "var(--t-muted)" }}>
      {t(seller ? "source_seller" : "source_staff")}
    </span>
  );
}

export function Thumb({ url, size = 56, alt, onClick }: { url: string | null; size?: number; alt: string; onClick?: () => void }) {
  const box: CSSProperties = { width: size, height: size, borderRadius: 6, overflow: "hidden", background: "var(--s-sunken)", border: "1px solid var(--l-soft)", display: "flex", alignItems: "center", justifyContent: "center", flex: "none", cursor: onClick ? "zoom-in" : undefined, padding: 0 };
  const inner = url
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={url} alt={alt} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
    : <span style={{ fontSize: 11, color: "var(--t-faint)" }}>—</span>;
  return onClick ? <button type="button" onClick={onClick} style={box}>{inner}</button> : <div style={box}>{inner}</div>;
}

/** 页面里的确认框（不用浏览器自带的 confirm） */
export function ConfirmDialog({ title, text, confirmLabel, cancelLabel, busy, danger, onConfirm, onCancel }: {
  title: string; text: string; confirmLabel: string; cancelLabel: string; busy: boolean; danger?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <Modal onClose={() => { if (!busy) onCancel(); }}>
      <h3 style={{ marginTop: 0 }}>{title}</h3>
      <p style={{ fontSize: 14, color: "var(--t-body)", margin: "0 0 8px", whiteSpace: "pre-wrap" }}>{text}</p>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
        <button type="button" onClick={onCancel} disabled={busy} style={dim(btnGhost, busy)}>{cancelLabel}</button>
        <button type="button" data-confirm onClick={onConfirm} disabled={busy} style={dim({ ...btnPrimary, ...(danger ? { background: "var(--c-red)" } : {}) }, busy)}>{confirmLabel}</button>
      </div>
    </Modal>
  );
}

/** 点图放大（审核页、详情页用）：上一张 / 下一张、Esc 关、左右方向键翻 */
export function ImageLightbox({ urls, index, onIndex, onClose, t }: { urls: (string | null)[]; index: number; onIndex: (i: number) => void; onClose: () => void; t: ClearanceT }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      if (e.key === "ArrowRight" && index < urls.length - 1) onIndex(index + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, urls.length, onIndex, onClose]);
  const url = urls[index];
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.82)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12 }}>
      <div role="dialog" aria-modal="true" aria-label={t("imageOf", { i: index + 1, n: urls.length })} onClick={(e) => e.stopPropagation()} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img data-lightbox-image src={url} alt={t("imageOf", { i: index + 1, n: urls.length })} style={{ maxWidth: "92vw", maxHeight: "80vh", objectFit: "contain", background: "#fff", borderRadius: 6 }} />
        ) : <div style={{ color: "#fff" }}>—</div>}
        <div style={{ display: "flex", gap: 10, alignItems: "center", color: "#fff", fontSize: 14 }}>
          <button type="button" onClick={() => onIndex(index - 1)} disabled={index === 0} style={dim(btnGhost, index === 0)}>{t("prevImage")}</button>
          <span>{t("imageOf", { i: index + 1, n: urls.length })}</span>
          <button type="button" onClick={() => onIndex(index + 1)} disabled={index >= urls.length - 1} style={dim(btnGhost, index >= urls.length - 1)}>{t("nextImage")}</button>
          <button type="button" onClick={onClose} style={btnGhost}>{t("close")}</button>
        </div>
      </div>
    </div>
  );
}

/** 「2026-12-14 15:30」（泰国时间，后台员工都在泰国） */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}
