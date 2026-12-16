import { History } from "./History";
import { Fragment, useCallback, useEffect, useState } from "react";
import { deleteFactory, factories, saveFactory, type Factory, type FactoryRow } from "../../services/sourcing-admin-api";
import { btnGhost, btnPrimary, btnSmall, ConfirmDialog, dim, ErrorLine, inputStyle, tdStyle, thStyle, ToastLine } from "../clearance-admin/ui";
import { factoryAge } from "./rules";
import { Loading, Pager, Search, useAction, useQuery, type Ctx } from "./shared";

const privateFields = ["factoryName", "contactName", "phone", "wechat", "address", "internalNote"] as const;
const visibleFields = ["city", "foundedYear"] as const;

export function FactoryInfo({ ctx: { t }, item }: { ctx: Ctx; item: Factory }) {
  return <section className="src-panel src-private">
    <strong>{t("privateBlock")}</strong>
    <dl className="src-info">{privateFields.map(k => <Fragment key={k}><dt>{t(k)}</dt><dd>{item[k] || "—"}</dd></Fragment>)}</dl>
    <strong>{t("publicBlock")}</strong>
    <dl className="src-info">{visibleFields.map(k => <Fragment key={k}><dt>{t(k)}</dt><dd>{item[k]}</dd></Fragment>)}</dl>
  </section>;
}

export function FactoryForm({ ctx, item, cancel, saved }: {
  ctx: Ctx; item?: Factory; cancel: () => void; saved: (item: Factory) => void;
}) {
  const { t } = ctx;
  const action = useAction(ctx);
  const [form, setForm] = useState(() => ({
    factoryName: item?.factoryName ?? "", contactName: item?.contactName ?? "", phone: item?.phone ?? "",
    wechat: item?.wechat ?? "", address: item?.address ?? "", internalNote: item?.internalNote ?? "",
    city: item?.city ?? "", foundedYear: item ? String(item.foundedYear) : "",
  }));
  const age = factoryAge(form.foundedYear);
  function field(k: keyof typeof form) {
    const props = { name: k, style: inputStyle, value: form[k], disabled: action.busy,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value }) };
    return <label key={k}>{t(k)}{["factoryName", "city", "foundedYear"].includes(k) && " *"}
      {k === "internalNote" || k === "address" ? <textarea {...props} /> : <input {...props} inputMode={k === "foundedYear" ? "numeric" : "text"} />}
    </label>;
  }
  return <form className="src-fields" onSubmit={e => {
    e.preventDefault();
    action.run(async () => {
      if (!form.factoryName.trim() || !form.city.trim()) return action.invalid("factoryRequired");
      if (age === null) return action.invalid("yearInvalid");
      const result = await saveFactory({ ...form, foundedYear: Number(form.foundedYear) }, item?.id);
      saved(result);
    });
  }}>
    <h3>{t(item ? "factoryEdit" : "factoryNew")}</h3>
    <div className="src-grid">
      <section className="src-panel src-private"><strong>{t("privateBlock")}</strong>{privateFields.map(field)}</section>
      <section className="src-panel">
        <strong>{t("publicBlock")}</strong>{visibleFields.map(field)}
        <p>{t("previewCard")}</p>
        <div className="src-panel" style={{ background: "var(--s-alt)" }} aria-live="polite">
          {form.city.trim() || "—"} · {age === null ? "—" : age ? t("ageYears", { n: age }) : t("thisYear")}
        </div>
      </section>
    </div>
    <ErrorLine text={action.message} />
    <div className="src-row">
      <button style={btnPrimary} disabled={action.busy}>{t(action.busy ? "saving" : "save")}</button>
      <button type="button" style={btnGhost} disabled={action.busy} onClick={cancel}>{t("cancel")}</button>
    </div>
  </form>;
}

export function Factories({ ctx }: { ctx: Ctx }) {
  const { t } = ctx;
  const [deleted, showDeleted] = useState(false);
  const [q, search] = useState("");
  const [page, go] = useState(1);
  const [editing, edit] = useState<Factory | "new">();
  const [target, remove] = useState<FactoryRow>();
  const [toast, notify] = useState<"tSaved" | "tDeleted">();
  const action = useAction(ctx);
  const query = useQuery(useCallback(() => factories(q, page, deleted), [q, page, deleted]), true);
  const list = query.data;
  useEffect(() => { if (page > 1 && list?.items.length === 0) go(page - 1); }, [page, list]);
  if (editing) {
    if (deleted && editing !== "new") return <><button style={btnGhost} onClick={() => edit(undefined)}>{t("backToList")}</button><h3>{editing.factoryName}</h3><History ctx={ctx} kind="factories" id={editing.id} /></>;
    return <><FactoryForm ctx={ctx} item={editing === "new" ? undefined : editing} cancel={() => edit(undefined)}
      saved={() => { edit(undefined); notify("tSaved"); search(""); go(1); if (!q && page === 1) query.reload(); }} />
      {editing !== "new" && <History ctx={ctx} kind="factories" id={editing.id} />}</>;
  }
  return <>
    <div className="src-row">
      {!deleted && <button style={btnPrimary} onClick={() => edit("new")}>+ {t("factoryNew")}</button>}
      <button style={btnGhost} onClick={() => { showDeleted(!deleted); go(1); }}>{t(deleted ? "backToList" : "srcDeletedFactories")}</button>
    </div>
    <Search ctx={ctx} factory value={q} search={v => { search(v); go(1); }} refresh={query.reload} />
    <ToastLine text={toast ? t(toast) : ""} onClose={() => notify(undefined)} />
    <ErrorLine text={action.message} />
    <Loading ctx={ctx} query={query} />
    {list && (list.items.length === 0 ? <p>{t("factoryEmpty")}</p> : <>
      <div className="src-table"><table className="a3-table">
        <thead><tr>{(["factoryName", "city", "foundedYear", "colProductCount", "colActions"] as const).map(k => <th key={k} style={thStyle}>{t(k)}</th>)}</tr></thead>
        <tbody>{list.items.map(row => <tr key={row.id}>
          <td style={tdStyle}>{row.factoryName}</td><td style={tdStyle}>{row.city}</td><td style={tdStyle}>{row.foundedYear}</td>
          <td style={tdStyle}>{t("productCount", { n: row.productCount })}</td>
          <td style={tdStyle}><div className="src-row">
            <button style={btnSmall} onClick={() => edit(row)}>{t(deleted ? "srcHistory" : "edit")}</button>
            {!deleted && <><button style={dim(btnSmall, row.productCount !== 0)} disabled={row.productCount !== 0 || action.busy}
              onClick={() => remove(row)}>{t("factoryDelete")}</button>
              {row.productCount > 0 && <small>{t("inUse", { n: row.productCount })}</small>}</>}
          </div></td>
        </tr>)}</tbody>
      </table></div>
      <Pager ctx={ctx} list={list} go={go} />
    </>)}
    {target && <ConfirmDialog title={t("factoryDelete")} text={t("factoryConfirm", { factory: target.factoryName })}
      confirmLabel={t("factoryDelete")} cancelLabel={t("cancel")} danger busy={action.busy}
      onCancel={() => remove(undefined)} onConfirm={() => action.run(async () => {
        notify(undefined);
        try { await deleteFactory(target.id); notify("tDeleted"); }
        finally { remove(undefined); query.reload(); }
      })} />}
  </>;
}
