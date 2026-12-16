import { useCallback, useState } from "react";
import { listInquiries, type Inquiry } from "../../services/sourcing-workbench-api";
import { btnGhost, btnPrimary, inputStyle, Thumb } from "../clearance-admin/ui";
import { handlerText, matchesInquirySearch } from "../clearance-admin/workbench-rules";
import { Loading, Pager, useQuery, type Ctx } from "./shared";
import { statuses } from "./workbench-rules";
import { InquiryThread } from "./InquiryThread";

export function InquiryWorkbench({ ctx }: { ctx: Ctx }) {
  const { t } = ctx;
  const [status, setStatus] = useState("open");
  const [type, setType] = useState("all");
  const [page, go] = useState(1);
  const [q, search] = useState("");
  const [selected, select] = useState<Inquiry>();
  const list = useQuery(useCallback(() => listInquiries(status, type, page), [status, type, page]), true);
  const rows = list.data?.items.filter(x => matchesInquirySearch({ clientMark: x.clientMark, productName: x.productName || x.description || "" }, q));
  function reset() { select(undefined); go(1); }
  return <div className={selected ? "cs-inbox cs-inbox--open sq-inbox" : "cs-inbox sq-inbox"}>
    <aside className="cs-inbox-list sq-side">
      <div className="src-row" role="tablist">{Object.entries(statuses).map(([key, label]) =>
        <button key={key} data-tab={key} role="tab" aria-selected={key === status} style={key === status ? btnPrimary : btnGhost}
          onClick={() => { setStatus(key); reset(); }}>{t(label)}</button>)}</div>
      <select aria-label={t("sqType")} style={inputStyle} value={type} onChange={e => { setType(e.target.value); reset(); }}>
        <option value="all">{t("sqAll")}</option><option value="product">{t("sqProduct")}</option><option value="find">{t("sqFind")}</option>
      </select>
      <input style={inputStyle} placeholder={t("inquirySearchPlaceholder")} value={q} onChange={e => search(e.target.value)} />
      <small>{t("searchScope")}</small>
      <Loading ctx={ctx} query={list} />
      <div className="sq-scroll">
        {rows?.length === 0 && <p>{t("sqEmpty")}</p>}
        {rows?.map(x => <button key={x.id} data-inquiry={x.id} className="sq-card" aria-current={x.id === selected?.id} onClick={() => select(x)}>
          <Thumb url={x.mainImageUrl} alt={x.productName || t("sqFind")} />
          <span><strong>{x.clientMark}</strong> · {x.qty ?? "—"} {x.unit && t(`unit_${x.unit}`)}
            <span className="sq-preview">{x.productName || x.description}</span>
            <small>{handlerText(x.handler, t)}</small></span>
          {x.unreadCount > 0 && <b className="sq-unread" aria-label={t("unreadN", { n: x.unreadCount })}>{x.unreadCount}</b>}
        </button>)}
      </div>
      {list.data && list.data.total > list.data.pageSize && <Pager ctx={ctx} list={list.data} go={p => { select(undefined); go(p); }} />}
    </aside>
    <section className="cs-inbox-thread sq-thread">
      {selected ? <InquiryThread key={selected.id} ctx={ctx} initial={selected} back={() => select(undefined)} changed={list.reload} />
        : <p className="sq-center">{t("sqPick")}</p>}
    </section>
  </div>;
}
