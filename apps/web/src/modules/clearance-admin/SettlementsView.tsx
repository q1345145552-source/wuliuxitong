"use client";

/**
 * 系统后台「尾货清仓 → 卖家结算」（/staff/clearance/settlements，尾货客户上传第 100 轮）。所有员工和管理员都能看。
 *
 * 买家确认账单时，客户上传的商品按「数量 × 卖家价」生成一条结算记录（后端 settlements.ts）；员工确认收到买家款后线下转给卖家，系统只做记录。
 *   · 列表：时间、卖家（唛头 + 名字）、品名、数量、卖家价、应付卖家、账单是否已收买家款、状态（待结算 / 已转卖家 / 作废）。
 *   · 按状态（标签）、按卖家唛头筛（输入框，或者点行里的卖家）。页面顶部显示当前卖家筛选下的「待结算合计」。
 *   · admin：勾选多条「标记已转卖家」（页面里的确认框列出合计金额）；单条「撤销已转」。员工只能看（按钮不出现，后端也只给 admin）。
 *   · 谁标的已转：admin 看名字；员工只看「我 / 同事」（core/operator-visibility.ts）。
 * 新数据实时出现（clearance 主题）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchClearanceSettlements, markClearanceSettlements, unmarkClearanceSettlement,
  type ClearanceSettlement, type ClearanceSettlementList,
} from "../../services/clearance-admin-api";
import { subscribeRealtime } from "../../services/realtime";
import { createRequestGate } from "../shared/request-gate";
import { PaidBadge } from "./BillDetails";
import type { ClearanceMsgKey } from "./i18n";
import { sellerName, unitLabel } from "./ProductDetails";
import { SETTLEMENT_MARK_MAX, SETTLEMENT_STATUSES, formatSatang, settlementSelection, type SettlementStatus } from "./rules";
import { billCreatorLabel } from "./workbench-rules";
import {
  ClearanceFrame, ConfirmDialog, ErrorLine, ToastLine, btnGhost, btnPrimary, btnSmall, dim, formatTime, inputStyle, tdStyle, thStyle,
  note, noteErr, renderNote, type ClearanceCtx, type Note,
} from "./ui";

export default function ClearanceSettlementsView() {
  return (
    <ClearanceFrame need="any" title="settlementsTitle">
      {(ctx) => <SettlementsBody ctx={ctx} />}
    </ClearanceFrame>
  );
}

const PAGE_SIZE = 50;
type Filter = "all" | SettlementStatus;
const FILTERS: readonly Filter[] = ["pending", "transferred", "voided", "all"];

export function StlStatusBadge({ status, t }: { status: string; t: ClearanceCtx["t"] }) {
  const tone: Record<string, { bg: string; color: string }> = {
    pending: { bg: "var(--c-amber-bg)", color: "var(--c-amber-deep)" },
    transferred: { bg: "var(--c-green-bg)", color: "var(--c-green-deep)" },
    voided: { bg: "var(--s-sunken)", color: "var(--t-muted)" },
  };
  const p = tone[status] ?? tone.voided;
  const known = (SETTLEMENT_STATUSES as readonly string[]).includes(status);
  return <span data-stl-status={status} style={{ display: "inline-block", padding: "2px 8px", borderRadius: 10, fontSize: 12, background: p.bg, color: p.color, whiteSpace: "nowrap" }}>{known ? t(`stl_${status}` as ClearanceMsgKey) : status}</span>;
}

function SettlementsBody({ ctx }: { ctx: ClearanceCtx }) {
  const { t, err } = ctx;
  const show = (n: Note | null): string => renderNote(n, t, err);
  const isAdmin = ctx.role === "admin";
  const [filter, setFilter] = useState<Filter>("pending");
  const [sellerInput, setSellerInput] = useState("");
  const [sellerId, setSellerId] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ClearanceSettlementList | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<{ kind: "mark"; ids: string[]; total: number } | { kind: "unmark"; row: ClearanceSettlement } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [toast, setToast] = useState<Note | null>(null);
  const gate = useRef(createRequestGate()).current;

  const load = useCallback(async () => {
    const ticket = gate.begin();
    try {
      const r = await fetchClearanceSettlements({ status: filter, sellerId: sellerId || undefined, page, pageSize: PAGE_SIZE });
      if (!gate.isCurrent(ticket)) return;
      setData(r);
      setLoadError(null);
      // 勾选只留还在这一页、还是待结算的
      setPicked((cur) => new Set([...cur].filter((id) => r.items.some((x) => x.id === id && x.status === "pending"))));
    } catch (e) {
      if (gate.isCurrent(ticket)) setLoadError(e);
    }
  }, [filter, sellerId, page, gate]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => subscribeRealtime(["clearance"], () => { void load(); }), [load]);

  async function guarded(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setToast(null);
    try { await work(); } finally { busyRef.current = false; setBusy(false); }
  }

  const items = data?.items ?? [];
  const selection = settlementSelection(items, picked);
  const pendingRows = items.filter((r) => r.status === "pending");
  const allPicked = pendingRows.length > 0 && pendingRows.every((r) => picked.has(r.id));
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function toggle(id: string, on: boolean) {
    setPicked((cur) => {
      const n = new Set(cur);
      if (on) n.add(id); else n.delete(id);
      return n;
    });
  }

  function askMark() {
    if (busyRef.current || selection.ids.length === 0) return;
    setConfirm({ kind: "mark", ids: selection.ids.slice(0, SETTLEMENT_MARK_MAX), total: settlementSelection(items, new Set(selection.ids.slice(0, SETTLEMENT_MARK_MAX))).totalSatang });
  }

  function doConfirm() {
    const c = confirm;
    if (!c) return;
    void guarded(async () => {
      try {
        if (c.kind === "mark") {
          await markClearanceSettlements(c.ids);
          setPicked(new Set());
          setToast(note("tMarked", { n: c.ids.length }));
        } else {
          await unmarkClearanceSettlement(c.row.id);
          setToast(note("tUnmarked"));
        }
        void load();
      } catch (e) {
        setError(note("failed", { action: note(c.kind === "mark" ? "actMark" : "actUnmark"), reason: noteErr(e) }));
      } finally {
        setConfirm(null);
      }
    });
  }

  const byWho = (r: ClearanceSettlement): string => {
    const c = billCreatorLabel({ createdByMe: r.transferredByMe, createdByName: r.transferredByName, createdBy: r.transferredBy ?? undefined }, isAdmin);
    return "name" in c ? c.name : t(c.key);
  };

  const pendingSum = data?.totals.pending ?? { count: 0, amountSatang: 0 };

  return (
    <div data-settlements-view>
      <div data-pending-total style={{ marginBottom: 12, padding: "10px 14px", borderRadius: 8, background: "var(--c-amber-bg)", color: "var(--c-amber-deep)", fontSize: 15, fontWeight: 700 }}>
        {t("stlPendingTotal", { amount: formatSatang(pendingSum.amountSatang), n: pendingSum.count })}
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        <form onSubmit={(e) => { e.preventDefault(); setPage(1); setSellerId(sellerInput.trim()); }} style={{ display: "flex", gap: 6, alignItems: "center", flex: "1 1 260px", maxWidth: 420 }}>
          <input data-seller-filter value={sellerInput} onChange={(e) => setSellerInput(e.target.value)} placeholder={t("stlSellerPlaceholder")} style={inputStyle} />
          <button type="submit" style={btnGhost}>{t("stlFilterSeller")}</button>
          {sellerId ? <button type="button" onClick={() => { setSellerInput(""); setSellerId(""); setPage(1); }} style={btnGhost}>{t("clearSearch")}</button> : null}
        </form>
        <button type="button" onClick={() => void load()} style={btnGhost}>{t("refresh")}</button>
      </div>
      {sellerId ? <div data-seller-active style={{ fontSize: 13, color: "var(--t-muted)", marginBottom: 8 }}>{t("stlSellerIs", { mark: sellerId })}</div> : null}

      <div role="tablist" style={{ display: "flex", gap: 4, borderBottom: "1px solid var(--l-soft)", marginBottom: 12, flexWrap: "wrap" }}>
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            role="tab"
            data-stl-tab={f}
            aria-selected={filter === f}
            onClick={() => { setFilter(f); setPage(1); }}
            style={{
              padding: "8px 14px", border: "none", borderBottom: filter === f ? "2px solid var(--c-blue)" : "2px solid transparent",
              background: "transparent", cursor: "pointer", fontSize: 14, fontWeight: filter === f ? 700 : 400, color: filter === f ? "var(--c-blue)" : "var(--t-body)",
            }}
          >
            {f === "all" ? t("filterAll") : t(`stl_${f}` as ClearanceMsgKey)}
            {f !== "all" && data ? <span style={{ fontSize: 12, color: "var(--t-muted)" }}> ({data.totals[f].count})</span> : null}
          </button>
        ))}
      </div>

      {isAdmin ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
          <button type="button" data-action="mark-transferred" onClick={askMark} disabled={busy || selection.ids.length === 0} style={dim(btnPrimary, busy || selection.ids.length === 0)}>
            {t("stlMarkSelected", { n: selection.ids.length })}
          </button>
          {selection.ids.length > 0 ? <span style={{ fontSize: 13, color: "var(--t-muted)" }}>฿{formatSatang(selection.totalSatang)}</span> : null}
        </div>
      ) : (
        <div data-stl-readonly style={{ fontSize: 12, color: "var(--t-muted)", marginBottom: 10 }}>{t("stlReadonly")}</div>
      )}

      <ToastLine text={show(toast)} onClose={() => setToast(null)} />
      <ErrorLine text={show(error)} />
      {loadError ? (
        <div>
          <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
          <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
        </div>
      ) : null}

      {!data ? (loadError ? null : <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>)
        : items.length === 0 ? <p data-empty style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("stlEmpty")}</p>
          : (
            <div style={{ overflowX: "auto" }}>
              <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ background: "var(--s-alt)" }}>
                    {isAdmin ? (
                      <th style={thStyle}>
                        <input type="checkbox" aria-label={t("selectAllPage")} data-pick-all checked={allPicked} disabled={busy || pendingRows.length === 0}
                          onChange={(e) => setPicked(e.target.checked ? new Set(pendingRows.map((r) => r.id)) : new Set())} />
                      </th>
                    ) : null}
                    <th style={thStyle}>{t("colTime")}</th>
                    <th style={thStyle}>{t("colSeller")}</th>
                    <th style={thStyle}>{t("colName")}</th>
                    <th style={{ ...thStyle, textAlign: "right" }}>{t("colQty")}</th>
                    <th style={{ ...thStyle, textAlign: "right" }}>{t("colSellerPrice")}</th>
                    <th style={{ ...thStyle, textAlign: "right" }}>{t("colPayable")}</th>
                    <th style={thStyle}>{t("colBillPaid")}</th>
                    <th style={thStyle}>{t("colStatus")}</th>
                    {isAdmin ? <th style={thStyle}>{t("colActions")}</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {items.map((r) => (
                    <tr key={r.id} data-settlement-row={r.id} data-status={r.status}>
                      {isAdmin ? (
                        <td style={tdStyle}>
                          {r.status === "pending" ? <input type="checkbox" data-pick={r.id} aria-label={r.productName} checked={picked.has(r.id)} disabled={busy} onChange={(e) => toggle(r.id, e.target.checked)} /> : null}
                        </td>
                      ) : null}
                      <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatTime(r.createdAt)}</td>
                      <td style={{ ...tdStyle, minWidth: 120, overflowWrap: "anywhere" }}>
                        <button type="button" data-seller-pick={r.seller.id} title={t("stlOnlySeller")} onClick={() => { setSellerInput(r.seller.id); setSellerId(r.seller.id); setPage(1); }}
                          style={{ border: "none", background: "transparent", padding: 0, color: "var(--c-blue)", cursor: "pointer", fontSize: 13, fontWeight: 600, textAlign: "left" }}>
                          {r.seller.id}
                        </button>
                        {sellerName(r.seller) ? <div style={{ fontSize: 12, color: "var(--t-muted)" }}>{sellerName(r.seller)}</div> : null}
                      </td>
                      <td style={{ ...tdStyle, minWidth: 160, overflowWrap: "anywhere" }}>
                        {r.productName}
                        <div style={{ fontSize: 11, color: "var(--t-muted)" }}>{t("colBillNo")}{t("colon")}{r.billNo}</div>
                      </td>
                      <td style={{ ...tdStyle, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{r.qty.toLocaleString("en-US")} {unitLabel(ctx, r.unit)}</td>
                      <td style={{ ...tdStyle, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>฿{formatSatang(r.sellerPriceSatang)}</td>
                      <td style={{ ...tdStyle, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>฿{formatSatang(r.amountSatang)}</td>
                      <td style={tdStyle}><PaidBadge ctx={ctx} paid={r.billPaid} /></td>
                      <td style={{ ...tdStyle, minWidth: 120 }}>
                        <StlStatusBadge status={r.status} t={t} />
                        {r.status === "transferred" ? (
                          <div style={{ fontSize: 11, color: "var(--t-muted)", marginTop: 2 }}>
                            {t("stlTransferredAt", { time: formatTime(r.transferredAt) })}<br />{t("stlBy", { name: byWho(r) })}
                          </div>
                        ) : null}
                        {r.status === "voided" && r.voidReason ? <div style={{ fontSize: 11, color: "var(--t-muted)", marginTop: 2, overflowWrap: "anywhere" }}>{r.voidReason}</div> : null}
                      </td>
                      {isAdmin ? (
                        <td style={tdStyle}>
                          {r.status === "transferred" ? (
                            <button type="button" data-unmark={r.id} onClick={() => { if (!busyRef.current) setConfirm({ kind: "unmark", row: r }); }} disabled={busy} style={dim(btnSmall, busy)}>{t("stlUnmark")}</button>
                          ) : null}
                        </td>
                      ) : null}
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

      {confirm ? (
        <ConfirmDialog
          title={confirm.kind === "mark" ? t("stlMarkTitle") : t("stlUnmarkTitle")}
          text={confirm.kind === "mark"
            ? t("stlMarkText", { n: confirm.ids.length, amount: formatSatang(confirm.total) })
            : t("stlUnmarkText", { name: confirm.row.productName, amount: formatSatang(confirm.row.amountSatang) })}
          confirmLabel={busy ? t("processing") : confirm.kind === "mark" ? t("actMark") : t("stlUnmark")}
          cancelLabel={t("cancel")} busy={busy} danger={confirm.kind === "unmark"}
          onConfirm={doConfirm} onCancel={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}
