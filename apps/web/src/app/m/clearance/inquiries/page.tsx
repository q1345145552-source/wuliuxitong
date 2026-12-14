"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLanguage } from "../../language-provider";
import { watchChatForeground } from "../../chat";
import { CLEARANCE_INQUIRIES_PATH, clearanceUnitKey, fill, formatQty } from "../../clearance-data";
import {
  INQUIRY_PAGE_SIZE, clearanceInquiryPath, fetchInquiryPage, isInquiryActive, type ClearanceInquiry,
} from "../../clearance-orders-data";
import { ClearanceTabs, ClearanceThumb } from "../clearance-ui";
import { Countdown, InquiryStatusChip } from "../clearance-parts";
import s from "../clearance.module.css";

/** Refresh the first page this often while it is on screen (countdowns, statuses and unread numbers move on their own). */
const REFRESH_MS = 15_000;

/**
 * My inquiries (round 76): in progress first (the server's order), each with the product's picture, name, quantity,
 * status, the hold countdown and unread messages. Tapping one opens its conversation.
 */
export default function ClearanceInquiriesPage() {
  const { t } = useLanguage();
  const [items, setItems] = useState<ClearanceInquiry[] | null>(null);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const generation = useRef(0);

  /** Reload every page loaded so far, so a refresh never shortens the list under the customer's finger. */
  const load = useCallback(async (count: number) => {
    const current = ++generation.current;
    setLoading(true);
    try {
      const results = [];
      for (let page = 1; page <= count; page++) results.push(await fetchInquiryPage(page));
      if (current !== generation.current) return;
      const byId = new Map<string, ClearanceInquiry>();
      results.flatMap(result => result.items).forEach(item => { if (!byId.has(item.id)) byId.set(item.id, item); });
      setItems([...byId.values()]); setTotal(results.at(-1)?.total ?? 0); setPages(count); setFailed(false); setNow(Date.now());
    } catch {
      if (current === generation.current) setFailed(true);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, []);

  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = false;
    const tick = () => { clearTimeout(timer); if (!active) return; void load(pagesRef.current).finally(() => { if (active) timer = setTimeout(tick, REFRESH_MS); }); };
    // Opening the page and coming back to the App both load once more.
    const stop = watchChatForeground(foreground => { active = foreground; if (foreground) tick(); else { clearTimeout(timer); ++generation.current; } });
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => { active = false; clearTimeout(timer); clearInterval(clock); stop(); ++generation.current; };
  }, [load]);

  const hasMore = items !== null && items.length < total;
  return <main className={s.content}>
    <ClearanceTabs current={CLEARANCE_INQUIRIES_PATH} />
    {items === null ? (failed
      ? <div className={s.empty} role="alert"><p>{t("clearanceInquiriesFailed")}</p><button type="button" className={s.secondaryButton} onClick={() => void load(1)}>{t("sessionRetry")}</button></div>
      : <p className={s.status} role="status" aria-busy="true">{t("clearanceInquiriesLoading")}</p>)
      : !items.length ? <section className={s.empty}><h2>{t("clearanceInquiriesEmpty")}</h2><p>{t("clearanceInquiriesEmptyHint")}</p></section>
      : <>
        {failed && <p className={s.buyNote} role="alert">{t("clearanceInquiriesFailed")}</p>}
        <div className={s.rows}>{items.map(item => <InquiryRow key={item.id} item={item} now={now} />)}</div>
        {hasMore ? <button type="button" className={`${s.secondaryButton} ${s.loadMore}`} disabled={loading} onClick={() => void load(Math.ceil(items.length / INQUIRY_PAGE_SIZE) + 1)}>{t(loading ? "clearanceInquiriesLoading" : "clearanceLoadMore")}</button>
          : <p className={s.status} role="status">{t("ordersEnd")}</p>}
      </>}
  </main>;
}

function InquiryRow({ item, now }: { item: ClearanceInquiry; now: number }) {
  const { t } = useLanguage();
  const unit = t(clearanceUnitKey(item.unit, item.qty));
  return <Link className={s.row} href={clearanceInquiryPath(item.id)} prefetch={false}>
    <ClearanceThumb src={item.mainImageUrl} />
    <span className={s.rowText}>
      <strong className={s.rowTitle}>{item.productName}</strong>
      <span className={s.rowMeta}><span>{fill(t("clearanceQtyLine"), { qty: formatQty(item.qty), unit })}</span></span>
      <span className={s.rowMeta}><InquiryStatusChip status={item.status} />{isInquiryActive(item.status) && <Countdown until={item.frozenUntil} now={now} />}</span>
    </span>
    <span className={s.rowSide}>
      {item.unreadCount > 0 && <span className={s.unreadDot} aria-label={fill(t("clearanceUnread"), { n: item.unreadCount })}>{item.unreadCount > 99 ? "99+" : item.unreadCount}</span>}
    </span>
  </Link>;
}
