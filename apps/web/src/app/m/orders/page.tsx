"use client";
import Link from "next/link";
import { Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useDemoState } from "../demo-state";
import { useLanguage } from "../language-provider";
import { displayArrivalDay, fetchMobileOrders, mobileArrivalDate, mobileStatusKey, mobileUnitKey, ORDER_PAGE_SIZE, type OrderFilter } from "../orders-data";
import { emptyOrdersCache, useOrdersState } from "../orders-state";
import { warehouses, warehouseKeys } from "../prealert-data";
import s from "../subpages.module.css";
import { restorePageScroll } from "../mobile-shell";

function Orders() {
  const { t, language } = useLanguage();
  const incoming = useSearchParams().get("q") ?? "";
  const { list, setList } = useDemoState();
  const { cache, setCache } = useOrdersState();
  const query = incoming !== list.source ? incoming : list.query;
  const filter = incoming !== list.source ? "all" : list.filter;
  // China warehouse filter (2026-12-01): "" = all; a new incoming search starts from all warehouses, like the status filter.
  const warehouse = incoming !== list.source ? "" : list.warehouse;
  const tooShort = !!query.trim() && query.trim().length < 4;
  const key = JSON.stringify([filter, query.trim(), warehouse]);
  const saved = useRef(cache);
  saved.current = cache;
  const [loading, setLoading] = useState(false);
  const loadMore = useRef<(() => void) | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const visible = cache.key === key ? cache : emptyOrdersCache(key);
  const hasMore = visible.page === 0 || visible.page * ORDER_PAGE_SIZE < visible.total;

  useEffect(() => {
    if (incoming !== list.source) setList({ query: incoming, source: incoming, filter: "all", warehouse: "", scroll: 0 });
  }, [incoming, list.source, setList]);

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => restorePageScroll(list.scroll));
    return () => cancelAnimationFrame(frame);
    // Restore once after cached cards have rendered on re-entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let current = saved.current.key === key ? saved.current : emptyOrdersCache(key);
    let busy = false;
    setCache(current);
    setLoading(false);
    async function load() {
      if (tooShort || busy || controller.signal.aborted || (current.page > 0 && current.page * ORDER_PAGE_SIZE >= current.total)) return;
      busy = true;
      setLoading(true);
      current = { ...current, error: false };
      setCache(current);
      try {
        let keepGoing: boolean;
        do {
          const page = current.page + 1;
          // Newest China-warehouse arrival first, same as the admin waybill list (2026-12-10).
          const result = await fetchMobileOrders(page, filter, query, controller.signal, ORDER_PAGE_SIZE, warehouse, "arrival");
          if (controller.signal.aborted) return;
          const merged = new Map(current.items.map(item => [item.trackingNo, item]));
          result.items.forEach(item => merged.set(item.trackingNo, item));
          current = { key, items: [...merged.values()], page, total: result.total, error: false };
          setCache(current);
          // Status filtering is still applied within each page; skip empty pages, not matching pages.
          keepGoing = page * ORDER_PAGE_SIZE < result.total && result.items.length === 0;
        } while (keepGoing);
      } catch {
        if (!controller.signal.aborted) {
          current = { ...current, error: true };
          setCache(current);
        }
      } finally {
        busy = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    loadMore.current = () => { void load(); };
    // Debounce typing; cancel both queued and in-flight work on a new filter/query.
    const timer = !tooShort && current.page === 0 ? window.setTimeout(() => { void load(); }, query.trim() ? 300 : 0) : undefined;
    return () => { window.clearTimeout(timer); controller.abort(); loadMore.current = null; };
  }, [key, filter, query, warehouse, tooShort, setCache]);

  useEffect(() => {
    if (loading || visible.error || !hasMore || !sentinel.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMore.current?.();
    }, { rootMargin: "0px 0px 120px 0px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [loading, visible.error, visible.page, hasMore]);

  function changeFilter(next: OrderFilter) {
    setList(value => ({ ...value, filter: next, scroll: 0 }));
  }
  return <main className={s.content}>
    <h2 className={s.srOnly}>{t("myCargo")}</h2>
    {/* Round 79: the slim bar carries the title; the pre-alert entry keeps its own line, on the right. */}
    <div className={s.topAction}><Link href="/m/prealert">{t("newPrealert")}</Link></div>
    <label className={s.field}>{t("trackPlaceholder")}<input type="search" value={query} aria-invalid={tooShort} aria-describedby={tooShort ? "orders-search-hint" : undefined} onChange={event => setList(value => ({ ...value, query: event.target.value, scroll: 0 }))} /></label>
    {tooShort && <p className={s.hint} id="orders-search-hint" role="status">{t("searchMinimum")}</p>}
    <label className={s.field}>{t("warehouse")}<select value={warehouse} onChange={event => setList(value => ({ ...value, warehouse: event.target.value, scroll: 0 }))}><option value="">{t("all")}</option>{warehouses.map(w => <option key={w} value={w}>{t(warehouseKeys[w])}</option>)}</select></label>
    <div className={s.filters} role="group" aria-label={t("seeStatus")}>{(["all", "transit", "arrived", "delivered", "pending", "closed"] as const).map(value => <button key={value} aria-pressed={filter === value} onClick={() => changeFilter(value)}>{t(value)}</button>)}</div>
    <div className={s.stack}>{visible.items.map(order => <Link className={s.order} key={order.trackingNo} href={`/m/orders/${encodeURIComponent(order.trackingNo)}`} onClick={() => setList(value => ({ ...value, scroll: window.scrollY }))}>
      <div className={s.row}><strong>{order.trackingNo}</strong><span className={s.pill}>{t(mobileStatusKey(order.currentStatus, order.statusGroup))}</span></div>
      <p>{order.itemName}</p><p>{order.packageCount ?? "—"} {t(mobileUnitKey(order.packageUnit, order.packageCount))} · {t(order.transportMode === "land" ? "road" : "sea")}{warehouseKeys[order.warehouseId] ? <> · {t(warehouseKeys[order.warehouseId])}</> : null}</p>
      <div className={s.row}><span>{t("orderArrivedCN")} {displayArrivalDay(order.shipDate) ? <time dateTime={displayArrivalDay(order.shipDate)}>{mobileArrivalDate(order.shipDate, language)}</time> : <span>{mobileArrivalDate(order.shipDate, language)}</span>}</span><span>{t("viewTrack")}</span></div>
    </Link>)}</div>
    {/* Round 82: first page on its way: grey cards the size of real ones (screen readers still hear "loading"). */}
    {!tooShort && !visible.error && !visible.items.length && (loading || visible.page === 0) && <div className={`${s.stack} ${s.skeleton}`} data-skeleton="" aria-hidden="true">
      {[0, 1, 2, 3].map(n => <div key={n} className={s.order}>
        <div className={s.row}><strong><i className={s.bone} style={{ width: "8.5em" }} /></strong><span className={s.pill}><i className={s.bone} style={{ width: "4em" }} /></span></div>
        <p><i className={s.bone} style={{ width: "60%" }} /></p><p><i className={s.bone} style={{ width: "45%" }} /></p>
        <div className={s.row}><span><i className={s.bone} style={{ width: "9em" }} /></span><span><i className={s.bone} style={{ width: "4em" }} /></span></div>
      </div>)}
    </div>}
    {tooShort ? null : visible.error ? <div className={s.empty} role="alert"><p>{t("ordersFailed")}</p><button onClick={() => loadMore.current?.()}>{t("sessionRetry")}</button></div>
      : loading || visible.page === 0 ? <p className={visible.items.length ? s.hint : s.srOnly} role="status" aria-busy="true">{t("ordersLoading")}</p>
      : !visible.items.length && !hasMore ? <div className={s.empty}><h3>{t(query.trim() || filter !== "all" || warehouse ? "noResults" : "ordersEmpty")}</h3>{(query.trim() || filter !== "all" || warehouse) && <><p>{t("checkNumber")}</p><button onClick={() => setList(value => ({ ...value, query: "", filter: "all", warehouse: "", scroll: 0 }))}>{t("clear")}</button></>}</div> : null}
    {!tooShort && !hasMore && !loading && !visible.error && <p className={s.hint} role="status">{t("ordersEnd")}</p>}
    <div ref={sentinel} aria-hidden="true" />
  </main>;
}
export default function Page() { return <Suspense><Orders /></Suspense>; }
