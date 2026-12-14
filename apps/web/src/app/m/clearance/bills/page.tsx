"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLanguage } from "../../language-provider";
import { watchChatForeground } from "../../chat";
import { CLEARANCE_BILLS_PATH, fill, formatBaht } from "../../clearance-data";
import {
  BILL_GROUPS, BILL_PAGE_SIZE, bangkokDateTime, billGroupKey, clearanceBillPath, fetchBillPage, type BillGroup, type BillSummary,
} from "../../clearance-orders-data";
import { ClearanceTabs, ClearanceThumb, ListSkeleton } from "../clearance-ui";
import { BillStatusChip, Countdown } from "../clearance-parts";
import s from "../clearance.module.css";

const REFRESH_MS = 15_000;
type Loaded = { group: BillGroup; items: BillSummary[]; total: number; counts: Record<BillGroup, number> };

/**
 * My bills (round 76): split into To confirm / Confirmed / Voided and expired, with how many each holds.
 * Each bill shows its number, date, number of items, total and status; one waiting for confirmation also shows
 * how long is left to confirm it. Tapping one opens the bill.
 */
export default function ClearanceBillsPage() {
  const { t, language } = useLanguage();
  const [group, setGroup] = useState<BillGroup>("pending");
  const [data, setData] = useState<Loaded | null>(null);
  const [pages, setPages] = useState(1);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const generation = useRef(0);

  const load = useCallback(async (which: BillGroup, count: number) => {
    const current = ++generation.current;
    setLoading(true);
    try {
      const results = [];
      for (let page = 1; page <= count; page++) results.push(await fetchBillPage(which, page));
      if (current !== generation.current) return;
      const byId = new Map<string, BillSummary>();
      results.flatMap(result => result.items).forEach(item => { if (!byId.has(item.id)) byId.set(item.id, item); });
      const last = results.at(-1)!;
      setData({ group: which, items: [...byId.values()], total: last.total, counts: last.counts }); setPages(count); setFailed(false); setNow(Date.now());
    } catch {
      if (current === generation.current) setFailed(true);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, []);

  const state = useRef({ group, pages });
  state.current = { group, pages };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = false;
    const tick = () => { clearTimeout(timer); if (!active) return; void load(state.current.group, state.current.pages).finally(() => { if (active) timer = setTimeout(tick, REFRESH_MS); }); };
    const stop = watchChatForeground(foreground => { active = foreground; if (foreground) tick(); else { clearTimeout(timer); ++generation.current; } });
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => { active = false; clearTimeout(timer); clearInterval(clock); stop(); ++generation.current; };
  }, [load]);

  function choose(next: BillGroup) {
    if (next === group) return;
    setGroup(next); setPages(1); setFailed(false);
    void load(next, 1);
  }

  const visible = data?.group === group ? data : null;
  const hasMore = visible !== null && visible.items.length < visible.total;
  return <main className={s.content}>
    <ClearanceTabs current={CLEARANCE_BILLS_PATH} />
    <div className={s.groups} role="group" aria-label={t("clearanceBillGroups")}>
      {BILL_GROUPS.map(key => <button key={key} type="button" aria-pressed={group === key} onClick={() => choose(key)}>
        {t(billGroupKey(key))}{data ? <small>{data.counts[key]}</small> : <small className={s.countSkeleton} aria-hidden="true" />}
      </button>)}
    </div>
    {!visible ? (failed
      ? <div className={s.empty} role="alert"><p>{t("clearanceBillsFailed")}</p><button type="button" className={s.secondaryButton} onClick={() => void load(group, 1)}>{t("sessionRetry")}</button></div>
      : <ListSkeleton label={t("clearanceBillsLoading")} amount />)
      : !visible.items.length ? <section className={s.empty}><h2>{t("clearanceBillsEmpty")}</h2><p>{t("clearanceBillsEmptyHint")}</p></section>
      : <>
        {failed && <p className={s.buyNote} role="alert">{t("clearanceBillsFailed")}</p>}
        <div className={s.rows}>{visible.items.map(bill => <Link key={bill.id} className={s.row} href={clearanceBillPath(bill.id)} prefetch={false}>
          <ClearanceThumb src={bill.firstImageUrl} />
          <span className={s.rowText}>
            <strong className={s.rowTitle}>{bill.billNo}</strong>
            <span className={s.rowMeta}><span>{bangkokDateTime(bill.createdAt, language, false)}</span><span>{fill(t(bill.itemCount === 1 ? "clearanceBillItemsOne" : "clearanceBillItemsMany"), { n: bill.itemCount })}</span></span>
            <span className={s.rowMeta}><BillStatusChip status={bill.status} />{bill.status === "pending" && <Countdown until={bill.confirmUntil} now={now} />}</span>
          </span>
          <span className={s.rowSide}><span className={s.amount}>{formatBaht(bill.totalSatang)}</span></span>
        </Link>)}</div>
        {hasMore ? <button type="button" className={`${s.secondaryButton} ${s.loadMore}`} disabled={loading} onClick={() => void load(group, Math.ceil(visible.items.length / BILL_PAGE_SIZE) + 1)}>{t(loading ? "clearanceBillsLoading" : "clearanceLoadMore")}</button>
          : <p className={s.status} role="status">{t("ordersEnd")}</p>}
      </>}
  </main>;
}
