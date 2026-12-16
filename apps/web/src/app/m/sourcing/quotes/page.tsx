"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { useLanguage } from "../../language-provider";
import { fill } from "../../clearance-data";
import { ListSkeleton } from "../../clearance/clearance-ui";
import { bangkokDateTime } from "../../clearance-orders-data";
import { yuan } from "../../sourcing-data";
import { daysLeft, fetchQuotes, groups, quotePath, quoteStatus, statusLabel, type Group } from "../../sourcing-orders-data";
import { Retry, Tabs, useLive } from "../section";
import s from "../../clearance/clearance.module.css";

export default function Quotes() {
  const { t, language } = useLanguage();
  const [group, choose] = useState<Group>("pending");
  const [pages, setPages] = useState(1);
  const load = useCallback(async (signal: AbortSignal) => {
    const first = await fetchQuotes(group, 1, signal);
    const rows = new Map(first.items.map(q => [q.id, q]));
    for (let page = 2; page <= pages && (page - 1) * first.pageSize < first.total; page++) {
      const next = await fetchQuotes(group, page, signal);
      next.items.forEach(q => rows.set(q.id, q));
    }
    return { group, pages, items: [...rows.values()], total: first.total, pageSize: first.pageSize, now: Date.now() };
  }, [group, pages]);
  const { data, failed, retry } = useLive(load, true, 5000);
  const result = data?.group === group ? data : null;
  return <main className={s.content}>
    <Tabs pending={group === "pending" ? result?.total ?? 0 : undefined} />
    <div className={s.groups} role="group" aria-label={t("sourceGroups")}>
      {(Object.keys(groups) as Group[]).map(key => <button key={key} aria-pressed={key === group}
        onClick={() => { choose(key); setPages(1); }}>{t(groups[key])}</button>)}
    </div>
    {failed && <Retry retry={retry} />}
    {!result ? !failed && <ListSkeleton label={t("sourceLoading")} amount /> :
      !result.items.length ? <section className={s.empty}><h2>{t("sourceNoQuotes")}</h2></section> :
      <div className={s.rows}>{result.items.map(q => {
        const days = daysLeft(q, result.now);
        const status = quoteStatus(q, result.now);
        return <Link key={q.id} href={quotePath(q.id)} prefetch={false} className={s.row}>
          <span className={s.rowText}>
            <strong className={s.rowTitle}>{q.quoteNo}</strong>
            <span className={s.rowMeta}>{bangkokDateTime(q.createdAt, language, false)}</span>
            <span className={s.rowMeta}>{t(statusLabel(status, q.progress))}</span>
            {status === "pending" && <span className={s.countdown}>{fill(t(days === 1 ? "sourceDay" : "sourceDays"), { n: days })}</span>}
          </span>
          <span className={s.amount}>{yuan(q.totalFen)}</span>
        </Link>;
      })}
      {pages * result.pageSize < result.total && <button className={s.secondaryButton} disabled={result.pages !== pages}
        onClick={() => setPages(n => n + 1)}>{t("clearanceLoadMore")}</button>}</div>}
  </main>;
}
