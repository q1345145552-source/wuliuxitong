"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { navigateWithTransition } from "./mobile-shell";
import { useLanguage } from "./language-provider";
import { useHomeQuery } from "./home-query-provider";
import { useDemoState } from "./demo-state";
import { RecentOrders } from "./recent-orders";
import { readCustomerSession } from "./customer-session";
import { mobileServices } from "./services";
import { FreightArt, ServiceIcon } from "./home-art";
import { PushPromptCard } from "./push-ui";
import { HomeBanner } from "./home-banner";
import styles from "./page.module.css";

export default function MobileHome() {
  const { t } = useLanguage();
  const { query, setQuery, banner } = useHomeQuery();
  const { setList } = useDemoState();
  const tooShort = !!query.trim() && query.trim().length < 4;
  const router = useRouter();
  const [customer] = useState(readCustomerSession);

  function track(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const number = query.trim();
    if (tooShort) return;
    setList({ query: number, source: number, filter: "all", warehouse: "", scroll: 0 });
    navigateWithTransition("forward", () => router.push(`/m/orders?q=${encodeURIComponent(number)}`));
  }

  if (!customer) return null;

  return <main className={styles.content}>
    <section className={styles.identity} aria-label={t("customerAccount")}>
      <span className={styles.avatar} aria-hidden="true">H</span>
      <div><p>{t("welcome")}</p><h2>{customer.userId}</h2></div>
    </section>
    <PushPromptCard />
    <form className={styles.trackForm} onSubmit={track} noValidate>
      <label className={styles.inputLabel} htmlFor="home-tracking">{t("trackPlaceholder")}</label>
      <div className={styles.searchBox}>
        <input className={styles.input} id="home-tracking" type="text" autoComplete="off" placeholder={t("trackPlaceholder")} value={query} aria-invalid={tooShort} aria-describedby={tooShort ? "tracking-error" : undefined} onChange={(event) => { setQuery(event.target.value); }} />
        <button type="submit">{t("search")}</button>
      </div>
      {tooShort && <p className={styles.error} id="tracking-error" role="alert">{t("searchMinimum")}</p>}
    </form>
    {/* Uploaded carousel images replace the original banner once one is ready; until then, and whenever there are none, it stays. */}
    <HomeBanner fallback={<section className={styles.campaign} aria-label={t("bannerSmall")}>
      <p className={styles.bannerSmall}>{t("bannerSmall")}</p>
      <h2>{t("bannerTitle").split("<br>").map((line) => <span key={line}>{line}</span>)}</h2>
      <p>{t("bannerBody")}</p>
      <div className={styles.freightArt}><FreightArt /></div>
    </section>} memory={banner} />
    <nav className={styles.serviceGrid} aria-label={t("services")}>
      {mobileServices.map((service) => service.open ? <Link key={service.path} href={`/m/${service.path}`}>
        <span className={`${styles.serviceIcon} ${styles[service.tone]}`}><ServiceIcon name={service.icon} /></span>
        <span>{t(service.key)}</span>
      </Link> : <a key={service.path} className={styles.serviceClosed} role="link" aria-disabled="true">
        {/* No href: not focusable, not clickable. Screen readers announce a dimmed link plus "Coming soon". */}
        <span className={styles.serviceIcon}><ServiceIcon name={service.icon} /></span>
        <span>{t(service.key)}</span>
        <small>{t("comingSoon")}</small>
      </a>)}
    </nav>
    <RecentOrders />
  </main>;
}
