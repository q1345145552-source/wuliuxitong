"use client";

import { useLanguage } from "../language-provider";
import { legalInfo } from "../legal-info";
import type { MessageKey } from "../i18n";
import styles from "./page.module.css";

const sections = ["Who", "Collect", "No", "Use", "Share", "Keep", "Rights", "Children", "Changes", "Contact"] as const;

export default function PrivacyPage() {
  const { t } = useLanguage();
  const text = (key: MessageKey) => t(key).replace(/\{(companyEn|companyTh|address|email)\}/g,
    (_, field: "companyEn" | "companyTh" | "address" | "email") => legalInfo[field]);
  return <main className={styles.policy}>
    <p>{t("privacyEffective")}: <time dateTime={legalInfo.effectiveDate}>{legalInfo.effectiveDate}</time></p>
    {sections.map(section => <section key={section}>
      <h2>{t(`privacy${section}Title`)}</h2>
      <p>{text(`privacy${section}`)}</p>
    </section>)}
  </main>;
}
