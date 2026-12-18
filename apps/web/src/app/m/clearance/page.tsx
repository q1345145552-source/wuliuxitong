"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLanguage } from "../language-provider";
import { readCustomerSession } from "../customer-session";
import {
  CLEARANCE_PAGE_SIZE, CLEARANCE_PATH, clearanceProductPath, clearanceUnitKey, fetchClearanceCategories, fetchClearancePage, fill, formatBaht, formatQty,
  type ClearanceItem,
} from "../clearance-data";
import { emptyClearanceCache, useClearanceState } from "./clearance-state";
import { ClearanceTabs, LoginPrompt, showIfLoaded, showLoaded } from "./clearance-ui";
import { NewArrivalsBanner } from "./new-arrivals-banner";
import s from "./clearance.module.css";
import { restorePageScroll } from "../mobile-shell";

/** Square main picture, centre-cropped; a picture that cannot be loaded shows "No product image" instead of a broken icon. */
function Thumb({ src }: { src: string | null }) {
  const { t } = useLanguage();
  const [failed, setFailed] = useState<string | null>(null);
  // Round 82: the square is reserved; the picture fades in once loaded (at once if it is already in the cache).
  return <span className={s.thumb}>{src && failed !== src ? <img src={src} alt="" loading="lazy" decoding="async" ref={showIfLoaded} onLoad={showLoaded} onError={() => setFailed(src)} /> : <span className={s.noImage}>{t("clearanceNoImage")}</span>}</span>;
}

/**
 * Clearance product list (round 75). Signed-out visitors may open this page: they get the public list (main image,
 * name, price and unit only) and tapping a card asks them to sign in, then brings them back to that product.
 */
export default function ClearanceListPage() {
  const { t } = useLanguage();
  // The memory boundary remounts this page whenever the identity changes, so reading once is enough.
  const [signedIn] = useState(() => !!readCustomerSession());
  const { categoryId, setCategoryId, categories, setCategories, cache, setCache, scroll, setScroll, setOpenedFromList } = useClearanceState();
  const [prompt, setPrompt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const loadMore = useRef<(() => void) | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const saved = useRef(cache);
  saved.current = cache;
  const key = JSON.stringify([signedIn, categoryId]);
  const visible = cache.key === key ? cache : emptyClearanceCache(key);
  const hasMore = visible.page === 0 || visible.page * CLEARANCE_PAGE_SIZE < visible.total;

  // Coming back from a product: put the list where it was.
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => restorePageScroll(scroll));
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A failed request leaves categories null, so refresh must also trigger this effect via reload.
  useEffect(() => {
    if (categories) return;
    const controller = new AbortController();
    fetchClearanceCategories(signedIn, controller.signal).then(items => { if (!controller.signal.aborted) setCategories(items); })
      .catch(() => undefined); // Without categories the list still works under "All".
    return () => controller.abort();
  }, [categories, signedIn, setCategories, reload]);

  useEffect(() => {
    const controller = new AbortController();
    let current = saved.current.key === key && reload === 0 ? saved.current : emptyClearanceCache(key);
    let busy = false;
    setCache(current);
    setLoading(false);
    async function load() {
      if (busy || controller.signal.aborted || (current.page > 0 && current.page * CLEARANCE_PAGE_SIZE >= current.total)) return;
      busy = true;
      setLoading(true);
      current = { ...current, error: false };
      setCache(current);
      try {
        const page = current.page + 1;
        const result = await fetchClearancePage(signedIn, categoryId, page, controller.signal);
        if (controller.signal.aborted) return;
        // Newly listed products push older ones down a page: keep each product once.
        const merged = new Map(current.items.map(item => [item.id, item]));
        result.items.forEach(item => merged.set(item.id, item));
        current = { key, items: [...merged.values()], page, total: result.total, error: false };
        setCache(current);
      } catch {
        if (!controller.signal.aborted) { current = { ...current, error: true }; setCache(current); }
      } finally {
        busy = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    loadMore.current = () => { void load(); };
    if (current.page === 0) void load();
    return () => { controller.abort(); loadMore.current = null; };
  }, [key, signedIn, categoryId, reload, setCache]);

  // Reaching the bottom loads the next page.
  useEffect(() => {
    if (loading || visible.error || !hasMore || !sentinel.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMore.current?.();
    }, { rootMargin: "0px 0px 200px 0px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [loading, visible.error, visible.page, hasMore]);

  function chooseCategory(id: string) {
    if (id === categoryId) return;
    setScroll(0);
    setCategoryId(id);
    window.scrollTo(0, 0);
  }

  function refresh() {
    setScroll(0);
    setCategories(null);
    setReload(value => value + 1);
    window.scrollTo(0, 0);
  }

  function card(item: ClearanceItem) {
    const unit = t(clearanceUnitKey(item.unit));
    const body = <>
      <Thumb src={item.mainImageUrl} />
      <span className={s.cardText}>
        <strong className={s.cardName}>{item.name}</strong>
        <span className={s.price}>{formatBaht(item.unitPriceSatang)} <small>/ {unit}</small></span>
        {item.minOrderQty !== undefined && <span className={s.meta}>{fill(t("clearanceMinOrder"), { qty: formatQty(item.minOrderQty), unit: t(clearanceUnitKey(item.unit, item.minOrderQty)) })}</span>}
        {item.availableQty !== undefined && <span className={s.meta}>{fill(t("clearanceAvailable"), { qty: formatQty(item.availableQty), unit: t(clearanceUnitKey(item.unit, item.availableQty)) })}</span>}
      </span>
    </>;
    return signedIn
      ? <Link key={item.id} className={s.card} href={clearanceProductPath(item.id)} prefetch={false} onClick={() => { setScroll(window.scrollY); setOpenedFromList(true); }}>{body}</Link>
      : <button key={item.id} type="button" className={s.card} aria-haspopup="dialog" onClick={() => setPrompt(clearanceProductPath(item.id))}>{body}</button>;
  }

  const empty = !visible.items.length && !hasMore && !loading && !visible.error;
  return <main className={s.content}>
    <ClearanceTabs current={CLEARANCE_PATH} guest={!signedIn} />
    {!signedIn && <p className={s.guestHint}>{t("clearanceGuestHint")}</p>}
    <div className={s.toolbar}>
      <div className={s.categories} role="group" aria-label={t("clearanceCategories")}>
        {[{ id: "", name: t("all") }, ...(categories ?? [])].map(category => <button key={category.id || "all"} type="button" aria-pressed={categoryId === category.id} onClick={() => chooseCategory(category.id)}>{category.name}</button>)}
      </div>
      <button type="button" className={s.refresh} onClick={refresh} disabled={loading}>{t("clearanceRefresh")}</button>
    </div>
    <NewArrivalsBanner signedIn={signedIn} />
    <div className={s.grid}>{visible.items.map(card)}{/* Round 82: grey cards of the real size while the first page loads. */}
      {!visible.items.length && !visible.error && (loading || visible.page === 0) && [0, 1, 2, 3].map(n => <div key={n} className={`${s.card} ${s.skeleton}`} data-skeleton="" aria-hidden="true">
        <span className={s.thumb} />
        <span className={s.cardText}><strong className={s.cardName}><i className={s.bone} style={{ width: "85%" }} /></strong><span className={s.price}><i className={s.bone} style={{ width: "5em" }} /></span>
          {signedIn && <><span className={s.meta}><i className={s.bone} style={{ width: "70%" }} /></span><span className={s.meta}><i className={s.bone} style={{ width: "60%" }} /></span></>}</span>
      </div>)}</div>
    {visible.error ? <div className={s.empty} role="alert"><p>{t("clearanceFailed")}</p><button type="button" className={s.secondaryButton} onClick={() => loadMore.current?.()}>{t("sessionRetry")}</button></div>
      : loading || visible.page === 0 ? <p className={visible.items.length ? s.status : s.visuallyHidden} role="status" aria-busy="true">{t("clearanceLoading")}</p>
      : empty ? <section className={s.empty}><h2>{t(categoryId ? "clearanceEmptyCategory" : "clearanceEmpty")}</h2><p>{t("clearanceEmptyHint")}</p></section>
      : !hasMore ? <p className={s.status} role="status">{t("ordersEnd")}</p> : null}
    <div ref={sentinel} aria-hidden="true" />
    {prompt && <LoginPrompt next={prompt} close={() => setPrompt(null)} />}
  </main>;
}
