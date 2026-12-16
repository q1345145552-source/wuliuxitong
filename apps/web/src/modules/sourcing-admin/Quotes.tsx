import { useCallback, useEffect, useRef, useState } from "react";
import { Modal } from "../../components/admin/agents/agent-ui";
import { changeQuote, listQuotes, quoteDetail, type Action, type Quote } from "../../services/sourcing-workbench-api";
import { btnDanger, btnGhost, btnPrimary, ErrorLine, formatTime, inputStyle } from "../clearance-admin/ui";
import { matchesBillSearch, productName } from "../clearance-admin/workbench-rules";
import { actions, controls, groups, kinds, money, progressLabel, steps } from "./workbench-rules";
import { Loading, useAction, useQuery, type Ctx } from "./shared";
import { Totals } from "./QuoteComposer";

function Payment({ ctx: { t }, q }: { ctx: Ctx; q: Quote }) {
  return <div className="src-row">
    <span className="sq-tag" data-paid={!!q.depositPaidAt}>{t("sqDeposit")} · {t(q.depositPaidAt ? "sqPaid" : "sqUnpaid")}</span>
    <span className="sq-tag" data-paid={!!q.balancePaidAt}>{t("sqBalance")} · {t(q.balancePaidAt ? "sqPaid" : "sqUnpaid")}</span>
  </div>;
}

function creator(ctx: Ctx, q: Quote) {
  return ctx.role === "admin" ? q.createdBy : ctx.t(q.isMine ? "byMe" : "byColleague");
}

export function Quotes({ ctx }: { ctx: Ctx }) {
  const { t } = ctx;
  const [group, select] = useState("pending");
  const [q, search] = useState("");
  const [id, open] = useState("");
  const pending = useRef<AbortController | null>(null);
  const list = useQuery(useCallback(() => {
    pending.current?.abort();
    pending.current = new AbortController();
    return listQuotes(group, pending.current.signal);
  }, [group]), true);
  useEffect(() => () => pending.current?.abort(), []);
  const items = list.data?.filter(row => matchesBillSearch({ billNo: row.quoteNo, clientMark: row.clientId }, q));
  return <>
    <div className="src-row" role="tablist">{Object.entries(groups).map(([key, label]) =>
      <button key={key} role="tab" data-tab={key} aria-selected={key === group} style={key === group ? btnPrimary : btnGhost}
        onClick={() => select(key)}>{t(label)}</button>)}</div>
    <div className="src-row">
      <input style={{ ...inputStyle, maxWidth: 340 }} placeholder={t("sqSearch")} value={q} onChange={e => search(e.target.value)} />
      <button style={btnGhost} onClick={list.reload}>{t("refresh")}</button>
    </div>
    <Loading ctx={ctx} query={list} />
    {items?.length === 0 && <p>{t("sqEmpty")}</p>}
    <div className="src-grid">{items?.map(row => <button key={row.id} className="src-panel sq-summary" data-quote={row.id} onClick={() => open(row.id)}>
      <strong>{row.quoteNo}</strong> · {row.clientId}
      <div className="src-row"><b>{t(progressLabel(row))}</b></div>
      <div>{t("sqTotal")} {money(row.totalFen)} · {t("sqDeposit")} {money(row.depositFen)}</div>
      <Payment ctx={ctx} q={row} />
      <small>{t("colCreator")} · {creator(ctx, row)} · {formatTime(row.createdAt)}</small>
    </button>)}</div>
    {id && <QuotePanel ctx={ctx} id={id} close={() => open("")} changed={list.reload} />}
  </>;
}

function Timeline({ ctx: { role, t }, q }: { ctx: Ctx; q: Quote }) {
  const stamps = [
    ["created", "colCreatedAt"], ["confirmed", "sqConfirmed"], ["depositPaid", "sqPaidDeposit"], ["ordered", "sqOrdered"],
    ["producing", "sqProducing"], ["leftFactory", "sqLeft"], ["inWarehouse", "sqWarehouse"], ["balancePaid", "sqPaidBalance"],
    ["shipped", "sqShipped"], ["voided", "sqVoid"],
  ] as const;
  const rows = stamps.flatMap(([key, label]) => {
    const at = q[`${key}At`];
    return at ? [{ label: t(label), at, by: q[`${key}By`] }] : [];
  });
  if (q.status === "expired") rows.push({ label: t("sqExpired"), at: q.expiresAt, by: null });
  return <ol className="sq-timeline">{rows.sort((a, b) => a.at.localeCompare(b.at)).map(row =>
    <li key={row.label}><strong>{row.label}</strong><br />{formatTime(row.at)} {role === "admin" && row.by}</li>)}</ol>;
}

function version(q: Quote) {
  return [q.status, q.progress, q.depositPaidAt, q.balancePaidAt, q.trackingNo].join("|");
}

export function QuotePanel({ ctx, id, close, changed }: { ctx: Ctx; id: string; close: () => void; changed: () => void }) {
  const { t } = ctx;
  const result = useQuery(useCallback(() => quoteDetail(id), [id]), true);
  const q = result.data;
  const [intent, setIntent] = useState<{ action: Action; version: string }>();
  const [input, setInput] = useState("");
  const { busy, run, message, clear } = useAction(ctx);
  const dismiss = () => { if (!busy) setIntent(undefined); };
  const exit = () => { if (!busy && !intent) close(); };
  if (!q) return <Modal onClose={exit}><Loading ctx={ctx} query={result} /><button style={btnGhost} onClick={exit}>{t("close")}</button></Modal>;
  const admin = ctx.role === "admin";
  const { next, blocked, voidBlocked, undoBlocked } = controls(q, admin);
  const action = intent?.action;
  const reason = action === "rollback" || action === "void";
  const link = action === "link-shipment";
  const stale = intent && intent.version !== version(q);
  function label(a: Action) {
    return t(actions[a]) + (a === "advance" && next ? " · " + t(steps[next]) : "");
  }
  function button(a: Action, disabled = false) {
    return <button style={a === "void" ? btnDanger : a === "advance" ? btnPrimary : btnGhost} data-action={a}
      disabled={disabled || busy || !!intent} onClick={() => {
        clear();
        setInput(a === "link-shipment" ? q!.trackingNo ?? "" : "");
        setIntent({ action: a, version: version(q!) });
      }}>{label(a)}</button>;
  }
  const invalid = stale || ((reason || link) && !input.trim());
  const submit = () => {
    if (!action || invalid) return;
    run(async () => {
      const { item } = await changeQuote(action, { id, reason: reason ? input.trim() : undefined,
        trackingNo: link ? input.trim() : undefined, progress: action === "advance" ? next : undefined });
      result.apply(item);
      setIntent(undefined);
      changed();
    });
  };
  return <Modal wide onClose={exit}>
    <div data-quote-detail={id}>
      <div className="src-row"><h3>{q.quoteNo} · {q.clientId}</h3><b className="sq-tag">{t(progressLabel(q))}</b>
        <button style={{ ...btnGhost, marginLeft: "auto" }} onClick={exit} disabled={busy}>{t("close")}</button></div>
      <Loading ctx={ctx} query={result} />
      <div className="sq-columns"><div>
        <div className="src-table"><table><thead><tr>
          {(["sqType", "colName", "colQty", "fUnit", "srcPrice", "colSubtotal"] as const).map(k => <th key={k}>{t(k)}</th>)}
        </tr></thead><tbody>{q.lines.map(line => <tr key={line.id}>
          <td>{t(kinds[line.type])}</td><td>{productName(line)}</td><td>{line.qty}</td><td>{t(`unit_${line.unit}`)}</td>
          <td>{money(line.unitPriceFen)}</td><td>{money(line.subtotalFen)}</td>
        </tr>)}</tbody></table></div>
        <Totals ctx={ctx} value={q} />
        <Payment ctx={ctx} q={q} />
        <dl className="src-info">
          <dt>{t("colCreator")}</dt><dd>{creator(ctx, q)}</dd>
          <dt>{t("sqDelivery")}</dt><dd>{q.deliveryNote || "—"}</dd>
          <dt>{t("sqRemark")}</dt><dd>{q.remark || "—"}</dd>
          <dt>{t("confirmDeadline")}</dt><dd>{formatTime(q.expiresAt)}</dd>
          <dt>{t("sqTracking")}</dt><dd>{q.trackingNo || "—"}</dd>
          {q.voidReason && <><dt>{t("voidReason")}</dt><dd>{q.voidReason}</dd></>}
        </dl>
        {q.status === "confirmed" && <>
          <div className="src-row">
            {!q.depositPaidAt && button("mark-deposit")}
            {q.progress === "deposit_paid" && button("unmark-deposit", undoBlocked)}
            {q.depositPaidAt && !q.shippedAt && button(q.balancePaidAt ? "unmark-balance" : "mark-balance")}
            {q.progress === "in_warehouse" && button("link-shipment")}
          </div>
          <div className="src-row">
            {next && button("advance", !!blocked)}
            {q.progress !== "confirmed" && button("rollback", undoBlocked)}
          </div>
          {blocked && <p className="src-warning">{t(blocked)}</p>}
          {undoBlocked && <p className="src-warning">{t("sqUndoFirst")}</p>}
        </>}
        {(q.status === "confirmed" || q.status === "pending") && <div className="src-row">
          {button("void", voidBlocked)}{voidBlocked && <small>{t("sqAdmin")}</small>}
        </div>}
      </div><div><strong>{t("sqProgress")}</strong><Timeline ctx={ctx} q={q} /></div></div>
      {action && <Modal onClose={dismiss}>
        <h3>{label(action)}</h3>
        <strong>{q.quoteNo} · {q.clientId}</strong>
        <Totals ctx={ctx} value={q} />
        {(reason || link) && <label>{t(link ? "sqTracking" : action === "rollback" ? "sqReason" : "voidReasonLabel")}
          <input autoFocus style={inputStyle} disabled={busy} value={input} maxLength={link ? 200 : 500} onChange={e => setInput(e.target.value)} /></label>}
        <ErrorLine text={stale ? t("sqChanged") : message} />
        <div className="src-row">
          <button style={btnGhost} disabled={busy} onClick={dismiss}>{t("cancel")}</button>
          <button style={btnPrimary} data-confirm={action} disabled={busy || invalid} onClick={submit}>{t("confirm")}</button>
        </div>
      </Modal>}
    </div>
  </Modal>;
}
