"use client";

import { useLanguage } from "../language-provider";
import { legalInfo } from "../legal-info";
import type { MessageKey } from "../i18n";
import styles from "./page.module.css";

const sections = ["Who", "Collect", "No", "Use", "Clearance", "Listings", "Sourcing", "Push", "Share", "Keep", "Rights", "Children", "Changes", "Contact"] as const;

export default function PrivacyPage() {
  const { language, t } = useLanguage();
  const text = (key: MessageKey) => t(key).split(/(\{(?:companyEn|companyTh|address|email|website)\})/g).map((part, index) => {
    switch (part) {
      case "{companyEn}": return legalInfo.companyEn;
      case "{companyTh}": return legalInfo.companyTh;
      case "{address}": return language === "th" ? legalInfo.addressTh : legalInfo.addressEn;
      case "{email}": return <a key={index} href={`mailto:${legalInfo.email}`}>{legalInfo.email}</a>;
      case "{website}": return <a key={index} href={legalInfo.website} target="_blank" rel="noopener noreferrer">{legalInfo.website}</a>;
      default: return part;
    }
  });
  return <main className={styles.policy}>
    <p>{t("privacyEffective")}: <time dateTime={legalInfo.effectiveDate}>{legalInfo.effectiveDate}</time></p>
    {sections.map(section => <section key={section}>
      <h2>{t(`privacy${section}Title`)}</h2>
      <p>{text(`privacy${section}`)}</p>
    </section>)}
  </main>;
}
