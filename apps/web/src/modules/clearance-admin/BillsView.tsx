"use client";

/**
 * 系统后台「尾货清仓 → 账单」（/staff/clearance/bills，尾货清仓第 74 轮）。所有员工和管理员都能用（不要尾货权限）。
 *
 * 按状态分标签（待确认、已确认、已作废、已失效）；能按账单号、唛头搜（后端没有搜索参数：在当前这一页里筛，每页最多 100 张）。
 * 每张显示账单号、唛头、件数、总价、状态、出单人（admin 看名字，员工只看得到「我 / 同事」）、出单时间、是否已收款。
 * 点开看详情、作废、记已收款、撤销（BillDetails.tsx）。新数据实时出现（clearance 主题），另外 60 秒兜底刷一次。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchStaffBills, type BillStatus, type StaffBillSummary } from "../../services/clearance-workbench-api";
import { subscribeRealtime } from "../../services/realtime";
import { createRequestGate } from "../shared/request-gate";
import { BillDetailModal, BillStatusBadge, PaidBadge, creatorText } from "./BillDetails";
import { formatSatang } from "./rules";
import { ClearanceFrame, ErrorLine, btnGhost, btnSmall, dim, formatTime, inputStyle, tdStyle, thStyle, type ClearanceCtx } from "./ui";
import { BILL_TABS, matchesBillSearch } from "./workbench-rules";

export default function ClearanceBillsView() {
  return (
    <ClearanceFrame need="any" title="billsTitle">
      {(ctx) => <BillsBody ctx={ctx} />}
    </ClearanceFrame>
  );
}

const PAGE_SIZE = 100;
const FALLBACK_MS = 60_000;

function BillsBody({ ctx }: { ctx: ClearanceCtx }) {
  const { t, err } = ctx;
  const [tab, setTab] = useState<BillStatus>("pending");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: StaffBillSummary[]; total: number } | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const gate = useRef(createRequestGate()).current;

  const load = useCallback(async () => {
    const ticket = gate.begin();
    try {
      const r = await fetchStaffBills({ status: tab, page, pageSize: PAGE_SIZE });
      if (!gate.isCurrent(ticket)) return;
      setData({ items: r.items, total: r.total });
      setLoadError(null);
    } catch (e) {
      if (gate.isCurrent(ticket)) setLoadError(e);
    }
  }, [gate, tab, page]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => subscribeRealtime(["clearance"], () => { void load(); }), [load]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, FALLBACK_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const shown = useMemo(() => (data?.items ?? []).filter((b) => matchesBillSearch(b, search)), [data, search]);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));

  return (
    <div data-bills-page>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        <div role="tablist" aria-label={t("billsTitle")} style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {BILL_TABS.map((k) => (
            <button key={k} type="button" role="tab" data-tab={k} aria-selected={tab === k}
              onClick={() => { setTab(k); setPage(1); setData(null); }}
              style={{ border: `1px solid ${tab === k ? "var(--c-blue)" : "var(--l-strong)"}`, background: tab === k ? "var(--c-blue)" : "var(--white)", color: tab === k ? "var(--white)" : "var(--t-strong)", borderRadius: 6, padding: "6px 14px", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
              {t(`bill_${k}`)}
            </button>
          ))}
        </div>
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("billSearchPlaceholder")} aria-label={t("billSearchPlaceholder")} style={{ ...inputStyle, width: 260 }} />
        <span data-search-scope style={{ fontSize: 11, color: "var(--t-faint)" }}>{t("searchScope")}</span>
        <button type="button" onClick={() => void load()} style={btnGhost}>{t("refresh")}</button>
      </div>
      {loadError ? (
        <div>
          <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
          <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
        </div>
      ) : null}
      {!data && !loadError ? <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p> : null}
      {data ? (
        <>
          {search.trim() && data.total > data.items.length ? <div style={{ fontSize: 12, color: "var(--c-amber-deep)", marginBottom: 6 }}>{t("searchInPage")}</div> : null}
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={thStyle}>{t("colBillNo")}</th>
                  <th style={thStyle}>{t("colMark")}</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>{t("colItemCount")}</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>{t("colTotal")}</th>
                  <th style={thStyle}>{t("colStatus")}</th>
                  <th style={thStyle}>{t("colCreator")}</th>
                  <th style={thStyle}>{t("colCreatedAt")}</th>
                  <th style={thStyle}>{t("colPaid")}</th>
                  <th style={thStyle}>{t("colActions")}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((b) => (
                  <tr key={b.id} data-bill-row={b.billNo}>
                    <td style={{ ...tdStyle, fontFamily: "var(--a3-mono, monospace)", whiteSpace: "nowrap" }}>{b.billNo}</td>
                    <td style={{ ...tdStyle, fontFamily: "var(--a3-mono, monospace)" }}>{b.clientMark}</td>
                    <td style={{ ...tdStyle, textAlign: "right" }}>{t("itemCount", { n: b.itemCount })}</td>
                    <td style={{ ...tdStyle, textAlign: "right", whiteSpace: "nowrap" }}>฿{formatSatang(b.totalSatang)}</td>
                    <td style={tdStyle}><BillStatusBadge ctx={ctx} status={b.status} /></td>
                    <td style={tdStyle}>{creatorText(ctx, b)}</td>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatTime(b.createdAt)}</td>
                    <td style={tdStyle}><PaidBadge ctx={ctx} paid={b.paid} /></td>
                    <td style={tdStyle}><button type="button" data-open-bill={b.billNo} onClick={() => setOpenId(b.id)} style={btnSmall}>{t("viewDetail")}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown.length === 0 ? <p style={{ color: "var(--t-faint)", fontSize: 14, padding: "12px 0" }}>{search.trim() ? t("billEmptySearch") : t("billEmpty")}</p> : null}
          {pages > 1 ? (
            <div style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "flex-end", marginTop: 10, fontSize: 13 }}>
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} style={dim(btnGhost, page <= 1)}>{t("prevPage")}</button>
              <span>{t("pageInfo", { total: data.total, page, pages })}</span>
              <button type="button" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} style={dim(btnGhost, page >= pages)}>{t("nextPage")}</button>
            </div>
          ) : null}
        </>
      ) : null}
      {openId ? <BillDetailModal ctx={ctx} billId={openId} onClose={() => setOpenId(null)} onChanged={() => void load()} /> : null}
    </div>
  );
}
