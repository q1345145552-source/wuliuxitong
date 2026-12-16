"use client";

import Link from "next/link";
import { useLanguage } from "../../language-provider";
import { fill, formatQty } from "../../clearance-data";
import { ClearanceThumb, ListSkeleton } from "../../clearance/clearance-ui";
import { unitKey } from "../../sourcing-data";
import { fetchInquiries, inquiryPath } from "../../sourcing-orders-data";
import { InquiryChip, Retry, Tabs, useLive } from "../section";
import s from "../../clearance/clearance.module.css";

export default function Inquiries() {
  const { t } = useLanguage();
  const { data, failed, retry } = useLive(fetchInquiries, true, 5000);
  return <main className={s.content}>
    <Tabs inquiries={data ?? []} />
    {failed && <Retry retry={retry} />}
    {!data ? !failed && <ListSkeleton label={t("sourceLoading")} /> :
      !data.length ? <section className={s.empty}><h2>{t("sourceNoInquiries")}</h2></section> :
      <div className={s.rows}>{data.map(item => <Link key={item.id} className={s.row} href={inquiryPath(item.id)} prefetch={false}>
        <ClearanceThumb src={item.mainImageUrl} />
        <span className={s.rowText}>
          {item.type === "find" && <span><span className={s.chip}>{t("sourceFind")}</span></span>}
          <strong className={s.rowTitle}>{item.type === "find" ? item.description : item.productName}</strong>
          {item.qty != null && <span className={s.rowMeta}>{fill(t("clearanceQtyLine"), {
            qty: formatQty(item.qty), unit: item.unit ? t(unitKey(item.unit, item.qty)) : "",
          })}</span>}
          <span className={s.rowMeta}><InquiryChip status={item.status} /></span>
        </span>
        {item.unreadCount > 0 && <span className={s.unreadDot} aria-label={fill(t("clearanceUnread"), { n: item.unreadCount })}>{item.unreadCount}</span>}
      </Link>)}</div>}
  </main>;
}
