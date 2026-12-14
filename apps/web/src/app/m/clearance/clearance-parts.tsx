"use client";

import { useLanguage } from "../language-provider";
import { fill } from "../clearance-data";
import { billStatusKey, countdown, inquiryStatusKey, type BillStatus, type InquiryStatus } from "../clearance-orders-data";
import s from "./clearance.module.css";

/** Round 76: small pieces shared by My inquiries, the inquiry chat and My bills. */

const inquiryTones: Record<InquiryStatus, string> = { open: "gold", following: "blue", billed: "gold", done: "green", cancelled: "grey", expired: "grey" };
export function InquiryStatusChip({ status }: { status: InquiryStatus }) {
  const { t } = useLanguage();
  return <span className={s.chip} data-tone={inquiryTones[status]}>{t(inquiryStatusKey(status))}</span>;
}

const billTones: Record<BillStatus, string> = { pending: "gold", confirmed: "green", voided: "red", expired: "grey" };
export function BillStatusChip({ status }: { status: BillStatus }) {
  const { t } = useLanguage();
  return <span className={s.chip} data-tone={billTones[status]}>{t(billStatusKey(status))}</span>;
}

/** "18 hours left"; red under two hours; nothing once the time is up. */
export function Countdown({ until, now, className }: { until: number | null; now: number; className?: string }) {
  const { t } = useLanguage();
  const left = countdown(until, now);
  if (!left) return null;
  return <span className={className ?? s.countdown} data-urgent={left.urgent}>{fill(t(left.key), left.values)}</span>;
}
