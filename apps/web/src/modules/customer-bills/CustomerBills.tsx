"use client";

import { useContext } from "react";
import { CloudOff, Languages, LoaderCircle, ReceiptText, RefreshCw } from "lucide-react";
import { labels, type BillLanguage } from "./labels";
import { useStatement, type LoadStatement } from "./useStatement";
import { Statement } from "./Statement";
import { WebBillLanguage } from "./web-language";
import s from "./bills.module.css";

type Props = {
  load: LoadStatement;
  mobileLanguage?: "th" | "en";
  sessionEvent?: string;
};

export default function CustomerBills({ load, mobileLanguage, sessionEvent }: Props) {
  const web = useContext(WebBillLanguage);
  const lang = mobileLanguage ?? web?.language ?? "zh";
  const t = labels[lang];
  const { view, retry } = useStatement(load, sessionEvent);

  return <main className={s.root} lang={lang} data-app={mobileLanguage ? "double-h" : "web"} aria-label={t.title}>
    <div className={s.heading}>
      <div className={s.identity}>
        <span className={s.symbol}><ReceiptText size={21} aria-hidden /></span>
        <div>
          {view.state === "ok" ? <>
            <h2><bdi>{view.mark}</bdi></h2>
            <time className={s.subtitle} dateTime={view.serverTime}>
              {t.asOf} {view.serverTime.slice(0, 16).replace("T", " ")} · {t.timezone}
            </time>
          </> : <h2>{t.account}</h2>}
        </div>
      </div>
      {!mobileLanguage && web && <label className={s.language}>
        <Languages size={16} aria-hidden />
        <select aria-label={t.language} value={lang} onChange={e => web.setLanguage(e.target.value as BillLanguage)}>
          <option value="zh">中文</option>
          <option value="th">ไทย</option>
          <option value="en">English</option>
        </select>
      </label>}
    </div>
    {view.state === "ok" ? <Statement data={view} t={t} /> :
      <div role="status" className={s.notice}>
        {view.state === "loading" && <><LoaderCircle className={s.loader} size={32} aria-hidden />{t.loading}</>}
        {view.state === "empty" && <><ReceiptText size={36} aria-hidden />{t.empty}</>}
        {view.state === "unavailable" && <>
          <CloudOff size={36} aria-hidden />{t.unavailable}
          <button type="button" className={s.action} onClick={retry}>
            <RefreshCw size={15} aria-hidden /> {t.retry}
          </button>
        </>}
      </div>}
  </main>;
}
