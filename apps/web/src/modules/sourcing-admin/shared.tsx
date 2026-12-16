import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeRealtime } from "../../services/realtime";
import type { List } from "../../services/sourcing-admin-api";
import { btnGhost, dim, ErrorLine, inputStyle, type ClearanceCtx } from "../clearance-admin/ui";
import { thaiYear } from "./rules";
import type { ClearanceMsgKey } from "../clearance-admin/messages";

/** lang：第 96 轮加，给需要按语言拼字的地方（缺项清单、运价表修改记录）；没传按泰语 */
export type Ctx = Pick<ClearanceCtx, "role" | "err" | "t"> & Partial<Pick<ClearanceCtx, "lang">>;

export function useQuery<T>(fetcher: () => Promise<T>, live = false) {
  const [result, setResult] = useState<{ source: typeof fetcher; data?: T; error?: unknown }>();
  const sequence = useRef(0);
  const reload = useCallback(() => {
    const id = ++sequence.current;
    void fetcher().then(data => {
      if (id === sequence.current) setResult({ source: fetcher, data });
    }, error => {
      if (id === sequence.current) setResult(prev => ({ source: fetcher, data: prev?.source === fetcher ? prev.data : undefined, error }));
    });
  }, [fetcher]);
  useEffect(() => {
    reload();
    const stop = live ? subscribeRealtime(["sourcing"], reload) : undefined;
    return () => { ++sequence.current; stop?.(); };
  }, [reload, live]);
  // 写接口已返回完整详情时直接展示，并作废写入前发出的读取。
  function apply(data: T) {
    ++sequence.current;
    setResult({ source: fetcher, data });
  }
  return { ...(result?.source === fetcher ? result : {}), reload, apply };
}

export function useAction(ctx: Ctx) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [problem, setProblem] = useState<{ key: ClearanceMsgKey; file?: string }>();
  function invalid(key: ClearanceMsgKey, file?: string) { setProblem({ key, file }); }
  function clear() { setProblem(undefined); setError(undefined); }
  function run(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    clear();
    void work().catch(setError).finally(() => {
      lock.current = false;
      setBusy(false);
    });
  }
  const message = problem ? ctx.t(problem.key, { year: thaiYear(), name: problem.file ?? "" }) : error ? ctx.err(error) : "";
  return { busy, run, invalid, message, clear };
}

export function Loading({ ctx, query }: { ctx: Ctx; query: { data?: unknown; error?: unknown; reload: () => void } }) {
  if (query.error) return <><ErrorLine text={ctx.t("loadFailed", { reason: ctx.err(query.error) })} />
    <button style={btnGhost} onClick={query.reload}>{ctx.t("retry")}</button></>;
  return query.data ? null : <p>{ctx.t("loading")}</p>;
}

export function Pager({ ctx: { t }, list, go }: { ctx: Ctx; list: List<unknown>; go: (page: number) => void }) {
  const { page, total, pageSize } = list;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return <div className="src-row">
    <button style={dim(btnGhost, page <= 1)} disabled={page <= 1} onClick={() => go(page - 1)}>{t("prevPage")}</button>
    {t("pageInfo", { page, pages, total })}
    <button style={dim(btnGhost, page >= pages)} disabled={page >= pages} onClick={() => go(page + 1)}>{t("nextPage")}</button>
  </div>;
}

export function Search({ ctx: { t }, value, search, refresh, factory }: {
  ctx: Ctx; value: string; search: (text: string) => void; refresh: () => void; factory?: boolean;
}) {
  const [input, setInput] = useState(value);
  return <form className="src-row" onSubmit={e => { e.preventDefault(); search(input.trim()); }}>
    <input style={{ ...inputStyle, maxWidth: 340 }} placeholder={t(factory ? "factorySearch" : "srcSearch")} value={input} onChange={e => setInput(e.target.value)} />
    <button style={btnGhost}>{t("search")}</button>
    <button type="button" style={btnGhost} onClick={() => { setInput(""); search(""); }}>{t("clearSearch")}</button>
    <button type="button" style={btnGhost} onClick={refresh}>{t("refresh")}</button>
  </form>;
}
