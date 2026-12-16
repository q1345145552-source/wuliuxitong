/**
 * 工厂货源 → 估算运价表（第 96 轮，接口是第 95 轮的 /staff/sourcing-freight/rates 等）。
 * - 行 = 仓库 × 运输方式，列 = 4 种货型（元/立方米），每行最后两格是时效「约 __ – __ 天」。
 * - 员工只读；管理员每格能改（元，最多 2 位小数，提交时换成分），只提交改过的格子，保存前确认改了哪几格。
 * - 清空一格 = 没设（App 上不显示那一项）。修改记录只给管理员看。
 */
import { useCallback, useState } from "react";
import * as api from "../../services/sourcing-admin-api";
import { CARGO_TYPES, formatYuan, type CargoType, type SourcingWarehouseId, type TransportMode } from "../../../../../packages/shared-types/sourcing-freight";
import { btnGhost, btnPrimary, ConfirmDialog, dim, ErrorLine, formatTime, inputStyle, tdStyle, thStyle, ToastLine } from "../clearance-admin/ui";
import { fenToInput, freightPriceFen, freightRemark, freightRoutes, transitDays } from "./rules";
import { Loading, Pager, useAction, useQuery, type Ctx } from "./shared";

type Route = { warehouseId: SourcingWarehouseId; transportMode: TransportMode };
const rateKey = (r: Route, c: CargoType) => `${r.warehouseId}:${r.transportMode}:${c}`;
const dayKey = (r: Route, end: "min" | "max") => `${r.warehouseId}:${r.transportMode}:${end}`;

function FreightHistory({ ctx, version }: { ctx: Ctx; version: number }) {
  const { t } = ctx;
  const [page, go] = useState(1);
  // version 变了（刚保存过）就重新取
  const query = useQuery(useCallback(() => { void version; return api.freightHistory(page); }, [page, version]));
  const list = query.data;
  return <section className="src-panel" data-freight-history>
    <strong>{t("frHistory")}</strong>
    <Loading ctx={ctx} query={query} />
    {list && (list.items.length === 0 ? <p>{t("srcEmptyHistory")}</p> : <>
      <div className="src-table"><table className="a3-table">
        <thead><tr>{(["srcTime", "srcActor", "frChange"] as const).map(k => <th key={k} style={thStyle}>{t(k)}</th>)}</tr></thead>
        <tbody>{list.items.map(row => <tr key={row.id}>
          <td style={{ ...tdStyle, whiteSpace: "nowrap" }}><time dateTime={row.createdAt}>{formatTime(row.createdAt)}</time></td>
          <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{row.actorName || "—"}</td>
          <td style={{ ...tdStyle, maxWidth: "none" }}>{freightRemark(row.remark, ctx.lang ?? "th")}</td>
        </tr>)}</tbody>
      </table></div>
      {list.total > list.pageSize && <Pager ctx={ctx} list={list} go={go} />}
    </>)}
  </section>;
}

export function FreightRates({ ctx }: { ctx: Ctx }) {
  const { t } = ctx;
  const admin = ctx.role === "admin";
  const query = useQuery(api.freightTable);
  const table = query.data;
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [changes, ask] = useState<{ body: api.FreightChange; lines: string[] }>();
  const [toast, notify] = useState("");
  const [version, bump] = useState(0);
  const action = useAction(ctx);

  const routeLabel = (r: Route) => `${t(`frWh_${r.warehouseId}`)} · ${t(`frMode_${r.transportMode}`)}`;
  const rateOf = (r: Route, c: CargoType) =>
    table?.rates.find(x => x.warehouseId === r.warehouseId && x.transportMode === r.transportMode && x.cargoType === c)?.pricePerCbmFen ?? null;
  const transitOf = (r: Route) => table?.transit.find(x => x.warehouseId === r.warehouseId && x.transportMode === r.transportMode);
  const saved = (key: string, r: Route, c?: CargoType) => {
    if (c) return fenToInput(rateOf(r, c));
    const days = transitOf(r);
    const n = key.endsWith(":min") ? days?.daysMin : days?.daysMax;
    return n == null ? "" : String(n);
  };
  const valueOf = (key: string, r: Route, c?: CargoType) => draft[key] ?? saved(key, r, c);
  const changed = (key: string, r: Route, c?: CargoType) => key in draft && draft[key].trim() !== saved(key, r, c);
  const priceText = (fen: number | null) => fen === null ? t("frUnset") : formatYuan(fen);
  const daysText = (days: [number, number] | null) => days ? t("frDaysText", { min: days[0], max: days[1] }) : t("frUnset");

  /** 只收改过的格子；有一格不对就在页面上说哪一格，不提交 */
  function review() {
    action.clear();
    notify("");
    const body: Required<api.FreightChange> = { rates: [], transit: [] };
    const lines: string[] = [];
    for (const r of freightRoutes) {
      for (const c of CARGO_TYPES) {
        const key = rateKey(r, c);
        if (!(key in draft)) continue;
        const fen = freightPriceFen(draft[key]);
        const label = `${routeLabel(r)} · ${t(`cargo_${c}`)}`;
        if (fen === undefined) return action.invalid("frPriceInvalid", label);
        const before = rateOf(r, c);
        if (fen === before) continue;
        body.rates.push({ ...r, cargoType: c, pricePerCbmFen: fen });
        lines.push(`${label}${t("colon")}${priceText(before)} → ${priceText(fen)}`);
      }
      if (dayKey(r, "min") in draft || dayKey(r, "max") in draft) {
        const days = transitDays(valueOf(dayKey(r, "min"), r), valueOf(dayKey(r, "max"), r));
        if (days === undefined) return action.invalid("frDaysInvalid", routeLabel(r));
        const old = transitOf(r);
        const before: [number, number] | null = old?.daysMin != null && old.daysMax != null ? [old.daysMin, old.daysMax] : null;
        if (days?.[0] === before?.[0] && days?.[1] === before?.[1]) continue;
        body.transit.push({ ...r, daysMin: days?.[0] ?? null, daysMax: days?.[1] ?? null });
        lines.push(`${routeLabel(r)} ${t("frTransit")}${t("colon")}${daysText(before)} → ${daysText(days)}`);
      }
    }
    if (!lines.length) return action.invalid("frNoChange");
    ask({ body, lines });
  }

  function save() {
    if (!changes) return;
    action.run(async () => {
      ask(undefined);
      const { changed: n, ...next } = await api.setFreight(changes.body);
      setDraft({});
      query.apply(next);
      notify(t("frSaved", { n }));
      bump(v => v + 1);
    });
  }

  function input(key: string, r: Route, c?: CargoType) {
    return <input value={valueOf(key, r, c)} style={{ ...inputStyle, width: c ? 110 : 60, textAlign: c ? "right" : "center" }}
      inputMode={c ? "decimal" : "numeric"} maxLength={c ? 10 : 3} disabled={action.busy} data-freight-cell={key}
      data-changed={changed(key, r, c)}
      aria-label={c ? `${routeLabel(r)} · ${t(`cargo_${c}`)} (${t("frUnit")})` : `${routeLabel(r)} ${t("frTransit")} (${t("frDays")})`}
      onChange={e => { const v = e.target.value; setDraft(d => ({ ...d, [key]: v })); }} />;
  }

  const dirty = freightRoutes.some(r => CARGO_TYPES.some(c => changed(rateKey(r, c), r, c)) || changed(dayKey(r, "min"), r) || changed(dayKey(r, "max"), r));
  return <>
    <p className="src-panel src-private" data-freight-notice>{t("frNotice", { sea: table?.minCbm.sea ?? 0.5, land: table?.minCbm.land ?? 0.3 })}</p>
    <Loading ctx={ctx} query={query} />
    {table && <section className="src-panel">
      <div className="src-row" style={{ justifyContent: "space-between" }}>
        <small>{t(admin ? "frClearHint" : "frReadOnly")}</small>
        {table.updatedAt && <small data-freight-updated>{t("frUpdated", { time: formatTime(table.updatedAt) })}{admin && table.updatedByName ? ` · ${table.updatedByName}` : ""}</small>}
      </div>
      <div className="src-table src-freight"><table className="a3-table">
        <thead><tr>
          <th style={thStyle}>{t("frRoute")}</th>
          {CARGO_TYPES.map(c => <th key={c} style={thStyle}>{t(`cargo_${c}`)}<div><small>{t("frUnit")}</small></div></th>)}
          <th style={thStyle} colSpan={2}>{t("frTransit")}<div><small>{t("frDays")}</small></div></th>
        </tr></thead>
        <tbody>{freightRoutes.map(r => {
          const days = transitOf(r);
          return <tr key={`${r.warehouseId}:${r.transportMode}`} data-freight-route={`${r.warehouseId}:${r.transportMode}`}>
            <td style={{ ...tdStyle, fontWeight: 600 }}>{routeLabel(r)}</td>
            {CARGO_TYPES.map(c => <td key={c} style={tdStyle}>
              {admin ? input(rateKey(r, c), r, c) : <span data-freight-cell={rateKey(r, c)} style={rateOf(r, c) === null ? { color: "var(--t-muted)" } : undefined}>{priceText(rateOf(r, c))}</span>}
            </td>)}
            {admin ? <>
              <td style={tdStyle}>{t("frAbout")} {input(dayKey(r, "min"), r)} –</td>
              <td style={{ ...tdStyle, textAlign: "left" }}>{input(dayKey(r, "max"), r)} {t("frDays")}</td>
            </> : <td style={tdStyle} colSpan={2} data-freight-cell={`${r.warehouseId}:${r.transportMode}:transit`}>
              {days?.daysMin != null && days.daysMax != null ? t("frDaysText", { min: days.daysMin, max: days.daysMax }) : <span style={{ color: "var(--t-muted)" }}>{t("frUnset")}</span>}
            </td>}
          </tr>;
        })}</tbody>
      </table></div>
      <ToastLine text={toast} onClose={() => notify("")} />
      <ErrorLine text={action.message} />
      {admin && <div className="src-row">
        <button style={dim(btnPrimary, action.busy)} disabled={action.busy} onClick={review} data-freight-save>{t("save")}</button>
        <button style={dim(btnGhost, action.busy || !dirty)} disabled={action.busy || !dirty} onClick={() => { setDraft({}); action.clear(); }}>{t("cancel")}</button>
        {action.busy && t("processing")}
      </div>}
    </section>}
    {admin && <FreightHistory ctx={ctx} version={version} />}
    {changes && <ConfirmDialog title={t("frConfirmTitle")} text={[t("frConfirmText", { n: changes.lines.length }), ...changes.lines].join("\n")}
      confirmLabel={t("save")} cancelLabel={t("cancel")} busy={action.busy} onCancel={() => ask(undefined)} onConfirm={save} />}
  </>;
}
