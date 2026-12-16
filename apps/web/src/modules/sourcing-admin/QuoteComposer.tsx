import { useCallback, useRef, useState } from "react";
import { Modal } from "../../components/admin/agents/agent-ui";
import { createQuote, searchGoods, type Amounts, type Goods, type Inquiry, type LineType, type Unit } from "../../services/sourcing-workbench-api";
import { btnGhost, btnPrimary, ErrorLine, inputStyle, Thumb } from "../clearance-admin/ui";
import { Loading, Pager, Search, useAction, useQuery, type Ctx } from "./shared";
import { units } from "./rules";
import { calculate, draft, kinds, money, parseLine, type Draft } from "./workbench-rules";

export function Totals({ ctx: { t }, value }: { ctx: Ctx; value: Amounts }) {
  return <div className="sq-totals">
    <strong>{t("sqTotal")} {money(value.totalFen)}</strong>
    <span>{t("sqDeposit")} ({value.depositPercent}%) {money(value.depositFen)}</span>
    <span>{t("sqBalance")} {money(value.balanceFen)}</span>
  </div>;
}

function Picker({ ctx, factoryId, pick, close }: {
  ctx: Ctx; factoryId: string; pick: (p?: Goods) => void; close: () => void;
}) {
  const { t } = ctx;
  const [q, search] = useState("");
  const [page, go] = useState(1);
  const result = useQuery(useCallback(() => searchGoods(q, factoryId, page), [q, factoryId, page]));
  return <Modal onClose={close}>
    <div className="src-row"><strong>{t("sqSelect")}</strong><button style={btnGhost} onClick={close}>{t("close")}</button></div>
    <Search ctx={ctx} value={q} search={v => { search(v); go(1); }} refresh={result.reload} />
    <Loading ctx={ctx} query={result} />
    {result.data?.items.map(p => <button className="sq-card" key={p.id} onClick={() => pick(p)}>
      <Thumb url={p.mainImageUrl} alt={p.nameTh} />
      <span><strong>{p.nameTh}</strong> {p.nameZh} {p.factoryId === factoryId && <b className="sq-tag">{t("sqSame")}</b>}
        <br />{money(p.unitPriceFen)} / {t(`unit_${p.unit}`)} · {t("srcQty")} {p.minOrderQty}</span>
    </button>)}
    {result.data && (result.data.total ? <Pager ctx={ctx} list={result.data} go={go} /> : t("sqEmpty"))}
  </Modal>;
}

export function QuoteComposer({ ctx, inquiry, product, close, created }: {
  ctx: Ctx; inquiry: Inquiry; product?: Goods; close: () => void; created: () => void;
}) {
  const { t } = ctx;
  const [rows, setRows] = useState<Draft[]>(() => product ? [draft(0, "product", product, inquiry.qty)] : []);
  const key = useRef(1);
  const [picker, choose] = useState<"product" | "sample">();
  const [percent, setPercent] = useState("30");
  const [delivery, setDelivery] = useState("");
  const [remark, setRemark] = useState("");
  const [confirm, review] = useState(false);
  const { run, busy, message, clear } = useAction(ctx);
  const result = calculate(rows, percent);
  function add(type: LineType, item?: Goods) {
    if (rows.length >= 20) return;
    setRows([...rows, draft(key.current++, type, item)]);
    choose(undefined);
  }
  function update(row: Draft, patch: Partial<Draft>) {
    setRows(rows.map(r => r.key === row.key ? { ...r, ...patch } : r));
  }
  function submit() {
    if (result.error || !confirm) return;
    run(async () => {
      await createQuote(inquiry.id, result.lines, result.depositPercent, delivery.trim(), remark.trim());
      created();
    });
  }
  return <Modal wide onClose={() => { if (!busy && !picker && !confirm) close(); }}>
    <div data-quote-composer>
      <div className="src-row"><h3>{t("sqCreate")} · {inquiry.clientMark}</h3><span className="sq-tag">{t("sqWeek")}</span>
        <button style={{ ...btnGhost, marginLeft: "auto" }} onClick={close} disabled={busy || confirm}>{t("close")}</button></div>
      <fieldset className="sq-form" disabled={busy || confirm || !!picker}>
        <div className="src-table"><table><thead><tr>
          {(["sqType", "colName", "colQty", "fUnit", "srcPrice", "colSubtotal"] as const).map(k => <th key={k}>{t(k)}</th>)}<th />
        </tr></thead><tbody>
          {rows.map(r => {
            const line = parseLine(r);
            return <tr key={r.key} data-line={r.type}>
              <td>{t(kinds[r.type])}</td>
              <td>{r.productId ? r.itemName : <input style={inputStyle} maxLength={120} aria-label={t("colName")} value={r.itemName}
                onChange={e => update(r, { itemName: e.target.value })} />}</td>
              <td><input style={inputStyle} inputMode="numeric" aria-label={t("colQty")} value={r.qty} onChange={e => update(r, { qty: e.target.value })} /></td>
              <td>{r.productId ? t(`unit_${r.unit}`) : <select style={inputStyle} value={r.unit} aria-label={t("fUnit")}
                onChange={e => update(r, { unit: e.target.value as Unit })}>
                {([...units, "item"] as const).map(u => <option value={u} key={u}>{t(`unit_${u}`)}</option>)}</select>}</td>
              <td><input style={inputStyle} inputMode="decimal" aria-label={t("srcPrice")} value={r.price}
                onBlur={() => { if (line) update(r, { price: (line.unitPriceFen / 100).toFixed(2) }); }}
                onChange={e => update(r, { price: e.target.value })} /></td>
              <td>{line ? money(line.unitPriceFen * line.qty) : "—"}</td>
              <td><button style={btnGhost} onClick={() => setRows(rows.filter(x => x !== r))}>{t("removeImage")}</button></td>
            </tr>;
          })}
        </tbody></table></div>
        <div className="src-row">
          <button style={btnGhost} disabled={rows.length >= 20} onClick={() => choose("product")}>+ {t("sqGoods")}</button>
          <button style={btnGhost} disabled={rows.length >= 20} onClick={() => choose("sample")}>+ {t("sqSample")} · {t("sqSelect")}</button>
          <button style={btnGhost} disabled={rows.length >= 20} onClick={() => add("sample")}>+ {t("sqSample")} · {t("sqManual")}</button>
          <button style={btnGhost} disabled={rows.length >= 20} onClick={() => add("other")}>+ {t("sqOther")}</button>
          <small>{rows.length} / 20</small>
        </div>
        <div className="src-grid">
          <label>{t("sqPercent")}<input style={inputStyle} inputMode="numeric" maxLength={3} value={percent} onChange={e => setPercent(e.target.value)} /></label>
          <label>{t("sqDelivery")}<textarea style={inputStyle} maxLength={200} value={delivery} onChange={e => setDelivery(e.target.value)} /></label>
          <label>{t("sqRemark")}<textarea style={inputStyle} maxLength={1000} value={remark} onChange={e => setRemark(e.target.value)} /></label>
        </div>
        {result.error ? <p className="src-warning">{t(result.error)}</p> : <Totals ctx={ctx} value={result} />}
        <button style={btnPrimary} disabled={!!result.error} onClick={() => { clear(); review(true); }}>{t("sqCreate")}</button>
      </fieldset>
      {picker && <Picker ctx={ctx} factoryId={product?.factoryId ?? ""} pick={item => add(picker, item)} close={() => choose(undefined)} />}
      {confirm && <Modal onClose={() => { if (!busy) review(false); }}>
        <strong>{t("sqConfirm")} · {inquiry.clientMark}</strong>
        <Totals ctx={ctx} value={result} />
        <ErrorLine text={message} />
        <div className="src-row">
          <button style={btnGhost} disabled={busy} onClick={() => review(false)}>{t("cancel")}</button>
          <button style={btnPrimary} disabled={busy} onClick={submit}>{t("sqConfirm")}</button>
        </div>
      </Modal>}
    </div>
  </Modal>;
}
