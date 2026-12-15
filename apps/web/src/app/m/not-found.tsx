"use client";

import { useRouter } from "next/navigation";
import { navigateWithTransition } from "./mobile-shell";
import { useLanguage } from "./language-provider";
import styles from "./page.module.css";

export default function MobileNotFound() {
  const { t } = useLanguage();
  const router = useRouter();
  return <main className={styles.content}><section className={styles.paper}>
    <h2 className={styles.pageTitle}>{t("notFound")}</h2>
    <button className={styles.action} type="button" onClick={() => navigateWithTransition("back", () => router.replace("/m"))}>{t("backHome")}</button>
  </section></main>;
}
