"use client";

/**
 * 系统后台「尾货清仓 → 举报」（/staff/clearance/reports，尾货客户上传第 100 轮）。所有员工和管理员都能看、能处理。
 *
 * 买家在 App 商品页举报（第 102 轮做按钮；接口第 99 轮已有）。这里：
 *   · 按状态分标签：未处理（默认）、已驳回、已下架商品、全部，标签上带条数。
 *   · 列表：时间、商品（主图、品名、来源、商品现在的状态）、原因、说明、举报人唛头、状态 / 处理结果。
 *   · 处理：「驳回」或「下架商品」，都必须写备注（页面先核，后端也挡）；下架商品前写明买家就看不到了。
 *   · 已处理的显示谁处理的（admin 看名字，员工看「我 / 同事」，core/operator-visibility.ts）、处理时间和备注。
 * 左边菜单「举报」旁边挂未处理数（useClearanceMenu）；处理完马上让菜单重问。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchClearanceReports, resolveClearanceReport, type ClearanceReport, type ClearanceReportList } from "../../services/clearance-admin-api";
import { subscribeRealtime } from "../../services/realtime";
import { Modal } from "../../components/admin/agents/agent-ui";
import { createRequestGate } from "../shared/request-gate";
import type { ClearanceMsgKey } from "./i18n";
import { REPORT_REASONS, REPORT_STATUSES, checkHandleNote, type ReportStatus } from "./rules";
import { sellerLine } from "./ProductDetails";
import { notifyClearanceMenu } from "./useClearanceMenu";
import { billCreatorLabel } from "./workbench-rules";
import {
  ClearanceFrame, ErrorLine, SourceTag, StatusBadge, Thumb, ToastLine, btnGhost, btnPrimary, btnSmall, dim, formatTime, inputStyle, tdStyle, thStyle,
  note, noteErr, renderNote, type ClearanceCtx, type Note,
} from "./ui";

export default function ClearanceReportsView() {
  return (
    <ClearanceFrame need="any" title="reportsTitle">
      {(ctx) => <ReportsBody ctx={ctx} />}
    </ClearanceFrame>
  );
}

const PAGE_SIZE = 30;
type Filter = ReportStatus | "all";
const FILTERS: readonly Filter[] = [...REPORT_STATUSES, "all"];

function ReportStatusBadge({ status, t }: { status: string; t: ClearanceCtx["t"] }) {
  const tone: Record<string, { bg: string; color: string }> = {
    open: { bg: "var(--c-red-bg)", color: "var(--c-red-deep)" },
    dismissed: { bg: "var(--s-sunken)", color: "var(--t-muted)" },
    actioned: { bg: "var(--c-green-bg)", color: "var(--c-green-deep)" },
  };
  const p = tone[status] ?? tone.dismissed;
  const known = (REPORT_STATUSES as readonly string[]).includes(status);
  return <span data-report-status={status} style={{ display: "inline-block", padding: "2px 8px", borderRadius: 10, fontSize: 12, background: p.bg, color: p.color, whiteSpace: "nowrap" }}>{known ? t(`rpt_${status}` as ClearanceMsgKey) : status}</span>;
}

function reasonLabel(t: ClearanceCtx["t"], reason: string): string {
  return (REPORT_REASONS as readonly string[]).includes(reason) ? t(`rr_${reason}` as ClearanceMsgKey) : reason;
}

function ReportsBody({ ctx }: { ctx: ClearanceCtx }) {
  const { t, err } = ctx;
  const show = (n: Note | null): string => renderNote(n, t, err);
  const isAdmin = ctx.role === "admin";
  const [filter, setFilter] = useState<Filter>("open");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ClearanceReportList | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [handling, setHandling] = useState<{ row: ClearanceReport; action: "dismiss" | "offline" } | null>(null);
  const [noteText, setNoteText] = useState("");
  const [noteError, setNoteError] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [toast, setToast] = useState<Note | null>(null);
  const gate = useRef(createRequestGate()).current;

  const load = useCallback(async () => {
    const ticket = gate.begin();
    try {
      const r = await fetchClearanceReports({ status: filter, page, pageSize: PAGE_SIZE });
      if (!gate.isCurrent(ticket)) return;
      setData(r);
      setLoadError(null);
    } catch (e) {
      if (gate.isCurrent(ticket)) setLoadError(e);
    }
  }, [filter, page, gate]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => subscribeRealtime(["clearance"], () => { void load(); }), [load]);

  function startHandle(row: ClearanceReport, action: "dismiss" | "offline") {
    if (busyRef.current) return;
    setHandling({ row, action });
    setNoteText("");
    setNoteError(null);
    setError(null);
  }

  function submitHandle() {
    const h = handling;
    if (!h || busyRef.current) return;
    const c = checkHandleNote(noteText);
    if (!c.ok) { setNoteError(note(c.error)); return; }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setToast(null);
    void (async () => {
      try {
        await resolveClearanceReport(h.row.id, h.action, c.note);
        setHandling(null);
        setToast(note(h.action === "offline" ? "tReportOffline" : "tDismissed"));
        notifyClearanceMenu();
        void load();
      } catch (e) {
        setError(note("failed", { action: note(h.action === "offline" ? "actReportOffline" : "actDismiss"), reason: noteErr(e) }));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    })();
  }

  const handledBy = (r: ClearanceReport): string => {
    const c = billCreatorLabel({ createdByMe: r.handledByMe, createdByName: r.handledByName, createdBy: r.handledBy ?? undefined }, isAdmin);
    return "name" in c ? c.name : t(c.key);
  };

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const noteOk = checkHandleNote(noteText).ok;

  return (
    <div data-reports-view>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 8, flexWrap: "wrap", borderBottom: "1px solid var(--l-soft)", marginBottom: 12 }}>
        <div role="tablist" style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              data-report-tab={f}
              aria-selected={filter === f}
              onClick={() => { setFilter(f); setPage(1); }}
              style={{
                padding: "8px 14px", border: "none", borderBottom: filter === f ? "2px solid var(--c-blue)" : "2px solid transparent",
                background: "transparent", cursor: "pointer", fontSize: 14, fontWeight: filter === f ? 700 : 400, color: filter === f ? "var(--c-blue)" : "var(--t-body)",
              }}
            >
              {f === "all" ? t("filterAll") : t(`rpt_${f}` as ClearanceMsgKey)}
              {f !== "all" && data ? <span style={{ fontSize: 12, color: f === "open" && (data.counts.open ?? 0) > 0 ? "var(--c-red)" : "var(--t-muted)" }}> ({data.counts[f] ?? 0})</span> : null}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => void load()} style={{ ...btnGhost, marginBottom: 6 }}>{t("refresh")}</button>
      </div>

      <ToastLine text={show(toast)} onClose={() => setToast(null)} />
      {!handling ? <ErrorLine text={show(error)} /> : null}
      {loadError ? (
        <div>
          <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
          <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
        </div>
      ) : null}

      {!data ? (loadError ? null : <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>)
        : items.length === 0 ? <p data-empty style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("rptEmpty")}</p>
          : (
            <div style={{ overflowX: "auto" }}>
              <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ background: "var(--s-alt)" }}>
                    <th style={thStyle}>{t("colTime")}</th>
                    <th style={thStyle}>{t("colProduct")}</th>
                    <th style={thStyle}>{t("colReason")}</th>
                    <th style={thStyle}>{t("colNote")}</th>
                    <th style={thStyle}>{t("colReporter")}</th>
                    <th style={thStyle}>{t("colStatus")}</th>
                    <th style={thStyle}>{t("colResult")}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((r) => (
                    <tr key={r.id} data-report-row={r.id} data-status={r.status}>
                      <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatTime(r.createdAt)}</td>
                      <td style={{ ...tdStyle, minWidth: 200 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <Thumb url={r.mainImageUrl} size={44} alt={r.productName} />
                          <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                            <div style={{ fontWeight: 600 }}>{r.productName || "—"}</div>
                            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 2 }}>
                              <SourceTag source={r.source} t={t} />
                              {r.productStatus === "deleted" ? <span style={{ fontSize: 11, color: "var(--t-muted)" }}>{t("productDeleted")}</span>
                                : r.productStatus ? <StatusBadge status={r.productStatus} t={t} /> : null}
                            </div>
                            {r.seller ? <div style={{ fontSize: 11, color: "var(--t-muted)" }}>{t("colSeller")}{t("colon")}{sellerLine(r.seller, false)}</div> : null}
                          </div>
                        </div>
                      </td>
                      <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{reasonLabel(t, r.reason)}</td>
                      <td style={{ ...tdStyle, minWidth: 140, maxWidth: 260, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{r.note || "—"}</td>
                      <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{r.reporterMark}</td>
                      <td style={tdStyle}><ReportStatusBadge status={r.status} t={t} /></td>
                      <td style={{ ...tdStyle, minWidth: 160 }}>
                        {r.status === "open" ? (
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <button type="button" data-report-dismiss={r.id} onClick={() => startHandle(r, "dismiss")} disabled={busy} style={dim(btnSmall, busy)}>{t("rptDismiss")}</button>
                            <button type="button" data-report-offline={r.id} onClick={() => startHandle(r, "offline")} disabled={busy} style={dim({ ...btnSmall, borderColor: "var(--c-red)", color: "var(--c-red)" }, busy)}>{t("rptOffline")}</button>
                          </div>
                        ) : (
                          <div data-report-handled style={{ fontSize: 12, color: "var(--t-muted)", overflowWrap: "anywhere" }}>
                            <div>{t("rptHandled", { who: handledBy(r), time: formatTime(r.handledAt) })}</div>
                            {r.handleNote ? <div style={{ color: "var(--t-strong)", whiteSpace: "pre-wrap", marginTop: 2 }}>{r.handleNote}</div> : null}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "flex-end", marginTop: 10, fontSize: 13, color: "var(--t-muted)" }}>
                <span>{t("pageInfo", { total, page, pages })}</span>
                <button type="button" onClick={() => setPage((n) => Math.max(1, n - 1))} disabled={page <= 1} style={dim(btnSmall, page <= 1)}>{t("prevPage")}</button>
                <button type="button" onClick={() => setPage((n) => Math.min(pages, n + 1))} disabled={page >= pages} style={dim(btnSmall, page >= pages)}>{t("nextPage")}</button>
              </div>
            </div>
          )}

      {handling ? (
        <Modal onClose={() => { if (!busyRef.current) setHandling(null); }}>
          <div data-report-handle={handling.action}>
            <h3 style={{ marginTop: 0 }}>{handling.action === "offline" ? t("rptOfflineTitle") : t("rptDismissTitle")}</h3>
            <div style={{ fontSize: 13, color: "var(--t-body)", marginBottom: 8, overflowWrap: "anywhere" }}>
              {t("colProduct")}{t("colon")}{handling.row.productName} · {reasonLabel(t, handling.row.reason)}
            </div>
            {handling.action === "offline" ? (
              <div style={{ marginBottom: 10, padding: "8px 12px", borderRadius: 8, background: "var(--c-red-bg)", color: "var(--c-red-deep)", fontSize: 13 }}>{t("rptOfflineWarn", { name: handling.row.productName })}</div>
            ) : null}
            <ErrorLine text={show(error)} />
            <label htmlFor="clearance-report-note" style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>{t("rptNoteLabel")}</label>
            <textarea
              id="clearance-report-note"
              data-report-note
              value={noteText}
              onChange={(e) => { setNoteText(e.target.value); setNoteError(null); }}
              rows={3}
              disabled={busy}
              placeholder={t("rptNotePlaceholder")}
              style={{ ...inputStyle, resize: "vertical", ...(noteError ? { border: "1px solid var(--c-red)" } : {}) }}
            />
            {noteError ? <div role="alert" style={{ fontSize: 12, color: "var(--c-red-deep)", marginTop: 4 }}>{show(noteError)}</div> : null}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
              <button type="button" onClick={() => setHandling(null)} disabled={busy} style={dim(btnGhost, busy)}>{t("cancel")}</button>
              <button type="button" data-action="report-confirm" onClick={submitHandle} disabled={busy || !noteOk}
                style={dim(handling.action === "offline" ? { ...btnPrimary, background: "var(--c-red)" } : btnPrimary, busy || !noteOk)}>
                {busy ? t("processing") : handling.action === "offline" ? t("rptOffline") : t("rptDismiss")}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
