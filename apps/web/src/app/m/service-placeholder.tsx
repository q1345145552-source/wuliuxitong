"use client";

import { useLanguage } from "./language-provider";
import type { MessageKey } from "./i18n";
import styles from "./page.module.css";

export function ServicePlaceholder({ title, unavailable = false, query }: { title: MessageKey; unavailable?: boolean; query?: string }) {
  const { t } = useLanguage();
  return <main className={styles.content}>
    <h2 className={styles.pageTitle}>{t(title)}</h2>
    {query && <section className={styles.paper}><h3>{t("searchNumber")}</h3><p className={styles.queryNumber}>{query}</p></section>}
    <section className={styles.paper}>
      {unavailable && <h3>{t("unavailable")}</h3>}
      <p>{t(unavailable ? "unavailableHint" : "emptyPage")}</p>
    </section>
  </main>;
}
