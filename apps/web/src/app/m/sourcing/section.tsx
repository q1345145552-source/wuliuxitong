"use client";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { readCustomerSession, safeMobileNext } from "../customer-session";
import { useLanguage } from "../language-provider";
import { navigateWithTransition } from "../mobile-shell";
import { ClearanceDialog } from "../clearance/clearance-ui";
import s from "../clearance/clearance.module.css";

const tabs = [
  ["/m/sourcing", "clearanceTabProducts"],
  ["/m/sourcing/inquiries", "sourceInquiries"],
  ["/m/sourcing/quotes", "sourceQuotes"],
] as const;

export function Tabs({ ask }: { ask?: (path: string) => void }) {
  const { t } = useLanguage();
  const current = usePathname();
  const router = useRouter();
  return <nav className={s.sections} aria-label={t("sourcing")}>
    {tabs.map(([href, key]) => <a key={href} href={href} aria-current={current === href ? "page" : undefined}
      aria-haspopup={ask && current !== href ? "dialog" : undefined} onClick={event => {
        event.preventDefault();
        if (current === href) return;
        if (ask) ask(href);
        else navigateWithTransition("tab", () => router.replace(href));
      }}>{t(key)}</a>)}
  </nav>;
}

export function ComingSoon() {
  const { t } = useLanguage();
  return <main className={s.content}><Tabs /><section className={s.empty}><h2>{t("comingSoon")}</h2></section></main>;
}

export function useBrowse() {
  const { t } = useLanguage();
  const router = useRouter();
  const [signedIn] = useState(() => !!readCustomerSession());
  const [next, ask] = useState("");
  const close = () => ask("");
  const dialog = next && <ClearanceDialog labelId="source-login" close={close}>
    <h2 id="source-login">{t("sourceLogin")}</h2>
    <div className={s.dialogActions}>
      <button className={s.secondaryButton} onClick={close}>{t("close")}</button>
      <button className={s.primaryButton} autoFocus onClick={() => {
        navigateWithTransition("tab", () => router.push(`/m/login?${new URLSearchParams({ next: safeMobileNext(next) })}`));
      }}>{t("clearanceGoLogin")}</button>
    </div>
  </ClearanceDialog>;
  return { signedIn, ask, dialog };
}
