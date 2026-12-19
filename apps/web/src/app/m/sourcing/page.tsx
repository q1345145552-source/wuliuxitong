"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLanguage } from "../language-provider";
import { navigateWithTransition, restorePageScroll } from "../mobile-shell";
import { fill, formatQty } from "../clearance-data";
import { NewArrivalsBanner } from "../clearance/new-arrivals-banner";
import { ClearanceThumb } from "../clearance/clearance-ui";
import { SOURCE_PAGE_SIZE, productPath, unitKey, yuan, fetchCategories, fetchPage, type Card } from "../sourcing-data";
import { Tabs, useBrowse } from "./section";
import { emptyCache, useSection } from "./state";
import s from "../clearance/clearance.module.css";

export default function Products() {
  const { t } = useLanguage();
  const router = useRouter();
  const { signedIn, ask, dialog } = useBrowse();
  const { categoryId, setCategoryId, categories, setCategories, cache, setCache, scroll, setScroll, setFromList } = useSection();
  function remember() {
    setScroll(window.scrollY);
    setFromList(true);
  }
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const loadMore = useRef<(() => void) | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const saved = useRef(cache);
  saved.current = cache;
  const key = JSON.stringify([signedIn, categoryId]);
  const visible = cache.key === key ? cache : emptyCache(key);
  const hasMore = visible.page === 0 || visible.page * SOURCE_PAGE_SIZE < visible.total;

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
    fetchCategories(signedIn, controller.signal).then(items => { if (!controller.signal.aborted) setCategories(items); })
      .catch(() => undefined); // Without categories the list still works under "All".
    return () => controller.abort();
  }, [categories, signedIn, setCategories, reload]);

  useEffect(() => {
    const controller = new AbortController();
    let current = saved.current.key === key && reload === 0 ? saved.current : emptyCache(key);
    let busy = false;
    setCache(current);
    setLoading(false);
    async function load() {
      if (busy || controller.signal.aborted || (current.page > 0 && current.page * SOURCE_PAGE_SIZE >= current.total)) return;
      busy = true;
      setLoading(true);
      current = { ...current, error: false };
      setCache(current);
      try {
        const page = current.page + 1;
        const result = await fetchPage(signedIn, categoryId, page, controller.signal);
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

  function card(item: Card) {
    const unit = t(unitKey(item.unit));
    const body = <>
      <ClearanceThumb className={s.thumb} src={item.mainImageUrl} />
      <span className={s.cardText}>
        <strong className={s.cardName}>{item.productName}</strong>
        <span className={`${s.price} ${s.priceLine}`}><span className={s.priceTag}>{t("sourceExFactory")}</span><span className={s.priceAmount}>{yuan(item.unitPriceFen)}</span><small>/ {unit}</small></span>
        <span className={s.meta}>{fill(t("sourceMin"), { qty: formatQty(item.minOrderQty), unit: t(unitKey(item.unit, item.minOrderQty)) })}</span>
      </span>
    </>;
    return signedIn
      ? <Link key={item.id} className={s.card} href={productPath(item.id)} prefetch={false} onClick={remember}>{body}</Link>
      : <button key={item.id} type="button" className={s.card} aria-haspopup="dialog" onClick={() => ask(productPath(item.id))}>{body}</button>;
  }

  const empty = !visible.items.length && !hasMore && !loading && !visible.error;
  return <main className={s.content}>
    <Tabs ask={signedIn ? undefined : ask} />
    <section className={s.pushBanner}>
      <p>{t("sourcePitch")}</p>
      <div><button type="button" aria-haspopup={signedIn ? undefined : "dialog"} onClick={() => {
        const href = "/m/sourcing/find";
        if (!signedIn) return ask(href);
        remember();
        navigateWithTransition("forward", () => router.push(href));
      }}>{t("sourceFind")}</button></div>
    </section>
    <div className={s.toolbar}>
      <div className={s.categories} role="group" aria-label={t("clearanceCategories")}>
        {[{ id: "", categoryName: t("all") }, ...(categories ?? [])].map(category => <button key={category.id || "all"} type="button" aria-pressed={categoryId === category.id} onClick={() => chooseCategory(category.id)}>{category.categoryName}</button>)}
      </div>
      <button type="button" className={s.refresh} onClick={refresh} disabled={loading}>{t("clearanceRefresh")}</button>
    </div>
    <NewArrivalsBanner signedIn={signedIn} />
    <div className={s.grid}>{visible.items.map(card)}{/* Round 82: grey cards of the real size while the first page loads. */}
      {!visible.items.length && !visible.error && (loading || visible.page === 0) && [0, 1, 2, 3].map(n => <div key={n} className={`${s.card} ${s.skeleton}`} data-skeleton="" aria-hidden="true">
        <span className={s.thumb} />
        <span className={s.cardText}><strong className={s.cardName}><i className={s.bone} style={{ width: "85%" }} /></strong><span className={s.price}><i className={s.bone} style={{ width: "5em" }} /></span>
          <span className={s.meta}><i className={s.bone} style={{ width: "70%" }} /></span></span>
      </div>)}</div>
    {visible.error ? <div className={s.empty} role="alert"><p>{t("clearanceFailed")}</p><button type="button" className={s.secondaryButton} onClick={() => loadMore.current?.()}>{t("sessionRetry")}</button></div>
      : loading || visible.page === 0 ? <p className={visible.items.length ? s.status : s.visuallyHidden} role="status" aria-busy="true">{t("clearanceLoading")}</p>
      : empty ? <section className={s.empty}><h2>{t(categoryId ? "clearanceEmptyCategory" : "sourceEmpty")}</h2><p>{t("clearanceEmptyHint")}</p></section>
      : !hasMore ? <p className={s.status} role="status">{t("ordersEnd")}</p> : null}
    <div ref={sentinel} aria-hidden="true" />
    {dialog}
  </main>;
}
