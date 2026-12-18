"use client";

/**
 * 「我的尾货 → 成交和结算」（第 101 轮）。数据：GET /client/clearance-my-products/settlements（只给自己的）。
 * 顶部「待结算合计」「已结算合计」（后端按全部记录算，不跟分页签走）；分页签 全部 / 待结算 / 已结算 / 作废。
 * 每行：时间、品名、数量、卖家价、应收金额（= 数量 × 卖家价）、状态。买家、账单号、对外价后端不给，这里也不留栏位。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchMySettlements, type SellerSettlementList } from "../../services/client-clearance-api";
import { subscribeRealtime } from "../../services/realtime";
import { createRequestGate } from "../shared/request-gate";
import type { ClearanceMsgKey } from "../clearance-admin/i18n";
import { formatSatang } from "../clearance-admin/rules";
import { ErrorLine, btnGhost, btnSmall, dim, formatTime, tdStyle, thStyle } from "../clearance-admin/ui";
import type { MyCtx } from "./parts";
import { SETTLEMENT_TABS, type SettlementTab } from "./rules";

const PAGE_SIZE = 30;

const STATUS_TONE: Record<string, { bg: string; color: string }> = {
  pending: { bg: "var(--c-amber-bg)", color: "var(--c-amber-deep)" },
  transferred: { bg: "var(--c-green-bg)", color: "var(--c-green-deep)" },
  voided: { bg: "var(--s-sunken)", color: "var(--t-muted)" },
};

export function SettlementsPanel({ ctx }: { ctx: MyCtx }) {
  const { t, err } = ctx;
  const [tab, setTab] = useState<SettlementTab>("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<SellerSettlementList | null>(null);
  const [error, setError] = useState<unknown>(null);
  const gate = useRef(createRequestGate()).current;

  const load = useCallback(async () => {
    const ticket = gate.begin();
    try {
      const r = await fetchMySettlements({ status: tab, page, pageSize: PAGE_SIZE });
      if (!gate.isCurrent(ticket)) return;
      setData(r);
      setError(null);
    } catch (e) {
      if (gate.isCurrent(ticket)) setError(e);
    }
  }, [tab, page, gate]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => subscribeRealtime(["clearance"], () => { void load(); }), [load]);

  const totals = data?.totals;
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const card = (key: "pending" | "transferred", label: ClearanceMsgKey) => (
    <div data-total={key} style={{ flex: "1 1 180px", minWidth: 0, padding: "12px 16px", borderRadius: 10, border: "1px solid var(--l-soft)", background: key === "pending" ? "var(--c-amber-bg)" : "var(--c-green-bg)" }}>
      <div style={{ fontSize: 13, color: "var(--t-body)" }}>{t(label)}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: key === "pending" ? "var(--c-amber-deep)" : "var(--c-green-deep)", fontVariantNumeric: "tabular-nums" }}>
        ฿{formatSatang(totals?.[key].amountSatang ?? 0)}
      </div>
      <div style={{ fontSize: 12, color: "var(--t-muted)" }}>{t("myStlCount", { n: totals?.[key].count ?? 0 })}</div>
    </div>
  );

  return (
    <div data-my-settlements>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
        {card("pending", "myStlPendingTotal")}
        {card("transferred", "myStlDoneTotal")}
      </div>
      <p data-settlement-notice style={{ margin: "0 0 12px", fontSize: 13, color: "var(--t-muted)" }}>{t("myStlNotice")}</p>

      <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap", borderBottom: "1px solid var(--l-soft)", marginBottom: 12 }}>
        <div role="tablist" style={{ display: "flex", gap: 2, flexWrap: "wrap", flex: "1 1 auto" }}>
          {SETTLEMENT_TABS.map((s) => (
            <button
              key={s}
              type="button"
              role="tab"
              data-stl-tab={s}
              aria-selected={tab === s}
              onClick={() => { setTab(s); setPage(1); }}
              style={{
                padding: "7px 10px", border: "none", borderBottom: tab === s ? "2px solid var(--c-blue)" : "2px solid transparent",
                background: "transparent", cursor: "pointer", fontSize: 14, fontWeight: tab === s ? 700 : 400, color: tab === s ? "var(--c-blue)" : "var(--t-body)", whiteSpace: "nowrap",
              }}
            >
              {t(`myStlTab_${s}` as ClearanceMsgKey)}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => void load()} style={{ ...btnGhost, marginBottom: 4 }}>{t("refresh")}</button>
      </div>

      {error ? (
        <div>
          <ErrorLine text={t("loadFailed", { reason: err(error) })} />
          <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
        </div>
      ) : null}
      {!data ? (
        error ? null : <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>
      ) : data.items.length === 0 ? (
        <p data-empty style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("myStlEmpty")}</p>
      ) : (
        <div>
          <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--s-alt)" }}>
                <th style={thStyle}>{t("myStlColTime")}</th>
                <th style={thStyle}>{t("colName")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("colQty")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("myColSellerPrice")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("myStlColAmount")}</th>
                <th style={thStyle}>{t("colStatus")}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((s) => {
                const unit = s.unit ? t(`unit_${s.unit}` as ClearanceMsgKey) : "";
                const tone = STATUS_TONE[s.status] ?? STATUS_TONE.voided;
                const known = s.status === "pending" || s.status === "transferred" || s.status === "voided";
                return (
                  <tr key={s.id} data-settlement-row={s.id}>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatTime(s.createdAt)}</td>
                    <td style={{ ...tdStyle, minWidth: 140, overflowWrap: "anywhere", textDecoration: s.status === "voided" ? "line-through" : undefined }}>{s.productName}</td>
                    <td style={{ ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{s.qty.toLocaleString("en-US")} {unit}</td>
                    <td style={{ ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{t("pricePerUnit", { price: formatSatang(s.sellerPriceSatang), unit })}</td>
                    <td style={{ ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", fontWeight: 600 }}>฿{formatSatang(s.amountSatang)}</td>
                    <td style={tdStyle}>
                      <span data-stl-status={s.status} style={{ display: "inline-block", padding: "2px 8px", borderRadius: 10, fontSize: 12, background: tone.bg, color: tone.color, whiteSpace: "nowrap" }}>
                        {known ? t(`myStlTab_${s.status}` as ClearanceMsgKey) : s.status}
                      </span>
                      {s.status === "transferred" && s.transferredAt ? <div style={{ fontSize: 11, color: "var(--t-muted)", marginTop: 2 }}>{t("myStlTransferredAt", { time: formatTime(s.transferredAt) })}</div> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", marginTop: 10, fontSize: 13, color: "var(--t-muted)" }}>
            <span>{t("myStlCount", { n: total })} · {page}/{pages}</span>
            <button type="button" onClick={() => setPage((n) => Math.max(1, n - 1))} disabled={page <= 1} style={dim(btnSmall, page <= 1)}>{t("prevPage")}</button>
            <button type="button" onClick={() => setPage((n) => Math.min(pages, n + 1))} disabled={page >= pages} style={dim(btnSmall, page >= pages)}>{t("nextPage")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
