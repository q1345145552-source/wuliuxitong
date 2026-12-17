import { useState } from "react";
import {
  ArrowDownLeft, CircleAlert, CircleCheck, Clock3, Container, FileText, History, Package, ReceiptText,
} from "lucide-react";
import type { CustomerBill, CustomerPayment, CustomerStatement } from "../../../../../packages/shared-types/customer-bills";
import { latestPayments, money, positive, visibleBills } from "./model";
import type { BillLabels } from "./labels";
import s from "./bills.module.css";

type Labels = { t: BillLabels };

function Summary({ totals, t }: Labels & { totals: CustomerStatement["summary"] }) {
  const adjustments = positive(totals.reduced) || positive(totals.fxWriteoff) || positive(totals.credit);
  return <section className={s.summary} aria-label={t.account}>
    <div className={s.hero}>
      <span>{t.outstanding} · CNY</span>
      <strong>{money(totals.outstanding)}</strong>
      <p className={s.scope}>{t.scope}{totals.outstanding === "0.00" && <> {t.zeroHint}</>}</p>
      {positive(totals.overdue) && <span className={s.overdue}>
        <CircleAlert size={15} aria-hidden /> {t.overdue} {money(totals.overdue)}
      </span>}
    </div>
    <div className={s.details}>
      <div className={s.totals}>
        <div>{t.billed}<strong>{money(totals.billed)}</strong></div>
        <div>{t.paid}<strong className={s.green}>{money(totals.paid)}</strong></div>
      </div>
      {adjustments && <div className={s.adjustments}>
        {positive(totals.reduced) && <span>{t.reduced} <b>{money(totals.reduced)}</b></span>}
        {positive(totals.fxWriteoff) && <span>{t.fx} <b>{money(totals.fxWriteoff)}</b></span>}
        {positive(totals.credit) && <span>{t.credit} <b className={s.green}>{money(totals.credit)}</b></span>}
      </div>}
      {positive(totals.checking) && <div className={s.checking}>
        <Clock3 size={16} aria-hidden />
        <div><b>{t.checking} {money(totals.checking)}</b><p>{t.checkingHint}</p></div>
      </div>}
      <p className={s.formula}>{t.formula}</p>
    </div>
  </section>;
}

function Value({ cny, thb }: { cny: string; thb?: string | null }) {
  return thb != null
    ? <><strong>{money(thb, "THB")}</strong><small>{money(cny)}</small></>
    : <strong>{money(cny)}</strong>;
}

function BillCard({ bill: b, t }: Labels & { bill: CustomerBill }) {
  const status = {
    paid: t.paidOff, unpaid: t.unpaid, partial: t.partial, overdue: t.late.replace("{days}", String(b.overdueDays)),
  };
  const Icon = b.kind === "fcl" ? Container : Package;
  const extra = positive(b.checking) || positive(b.reduced) || positive(b.fxWriteoff) || b.thb;
  return <article className={s.card}>
    <div className={s.cardHeader}>
      <div className={s.number}><Icon size={18} aria-hidden /><bdi>{b.billNo}</bdi></div>
      <span className={s.badge} data-tone={b.status}>{status[b.status]}</span>
    </div>
    <div className={s.meta}>
      <span>{t[b.kind]}{b.month && <> · <time aria-label={t.month}>{b.month}</time></>}</span>
      <span>{t.sent} <time>{b.sentOn}</time></span>
      {b.dueDate && <span>{t.due} <time>{b.dueDate}</time></span>}
    </div>
    <div className={s.amounts}>
      <div>{t.total}<Value cny={b.total} thb={b.thb?.total} /></div>
      <div>{t.settled}<Value cny={b.paid} thb={b.thb?.paid} /></div>
      <div data-tone={b.status}>{t.outstanding}<Value cny={b.outstanding} thb={b.thb?.outstanding} /></div>
    </div>
    {extra && <div className={s.notes}>
      {positive(b.checking) && <span className={s.pending}>{t.checking} {b.thb && money(b.thb.checking, "THB") + " · "}{money(b.checking)}</span>}
      {positive(b.reduced) && <span>{t.reduced} {money(b.reduced)}</span>}
      {positive(b.fxWriteoff) && <span>{t.fx} {money(b.fxWriteoff)}</span>}
      {b.thb && <span>{t.exchange} 1 CNY = {b.thb.rate} THB</span>}
    </div>}
  </article>;
}

function PaymentCard({ payment: p, t }: Labels & { payment: CustomerPayment }) {
  const checking = p.status === "checking";
  const kind = { transfer: t.transfer, credit: t.offset, balance: t.balance };
  return <article className={s.card}>
    <div className={s.cardHeader}>
      <div className={s.number}><ArrowDownLeft size={18} aria-hidden /><time>{p.receivedOn}</time></div>
      <span className={s.badge} data-tone={p.status}>{checking ? t.checking : t.paid}</span>
    </div>
    <div className={s.payment}>
      <div className={s.method}>
        {kind[p.kind]}
        {p.paidByAgent && <span className={s.agent}>{t.agent}</span>}
      </div>
      <div><Value cny={p.amount} thb={p.thbAmount} /></div>
    </div>
    {(p.allocations.length > 0 || positive(p.toCredit)) && <dl className={s.allocations}>
      {p.allocations.map((a, index) => <div key={index}>
        <dt><span>{checking ? t.pending : t.allocated}</span> <bdi>{a.billNo}</bdi></dt><dd>{money(a.amount)}</dd>
      </div>)}
      {positive(p.toCredit) && <div><dt>{checking ? t.pendingCredit : t.toCredit}</dt><dd>{money(p.toCredit)}</dd></div>}
    </dl>}
  </article>;
}

export function Statement({ data, t }: Labels & { data: CustomerStatement }) {
  const [all, setAll] = useState(false);
  const [payments, setPayments] = useState(false);
  const bills = visibleBills(data.bills, all);
  return <>
    <Summary totals={data.summary} t={t} />
    <div className={s.controls}>
      <div className={s.tabs} role="group" aria-label={t.title}>
        <button type="button" aria-pressed={!payments} onClick={() => setPayments(false)}>
          <FileText size={17} aria-hidden />{t.bills}<span>{data.summary.billCount}</span>
        </button>
        <button type="button" aria-pressed={payments} onClick={() => setPayments(true)}>
          <History size={17} aria-hidden />{t.payments}<span>{data.payments.length}</span>
        </button>
      </div>
      {!payments && data.bills.length > 0 && <div className={s.filter} role="group" aria-label={t.bills}>
        <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>{t.unpaidOnly} ({data.summary.unpaidCount})</button>
        <button type="button" aria-pressed={all} onClick={() => setAll(true)}>{t.all}</button>
      </div>}
    </div>
    <div className={s.list} aria-live="polite">
      {payments ? data.payments.length
        ? latestPayments(data.payments).map(p => <PaymentCard payment={p} t={t} key={p.id} />)
        : <div className={s.notice}><History aria-hidden />{t.noPayments}</div>
        : bills.length ? bills.map(b => <BillCard bill={b} t={t} key={b.billNo} />)
        : !data.bills.length ? <div className={s.notice}><ReceiptText aria-hidden />{t.empty}</div>
        : <div className={s.notice}>
          <CircleCheck className={s.green} size={34} aria-hidden />{t.allPaid}
          <button type="button" className={s.action} onClick={() => setAll(true)}>{t.viewAll}</button>
        </div>}
    </div>
  </>;
}
