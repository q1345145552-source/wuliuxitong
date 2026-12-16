import type { SourcingQuote } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { claimInquiryReply, pushTimestamp, REMIND_PER_SCAN } from "../clearance/push";
import { pushToClients } from "../push-devices/send";

type Recipient = { companyId: string; clientId: string };
type Quote = Pick<SourcingQuote, "id" | "quoteNo" | "companyId" | "clientId">;
const replies = new Map<string, number>();

function send(to: Recipient, path: string, th: string, en: string) {
  pushToClients({
    companyId: to.companyId, clientIds: [to.clientId], category: "chatReply", path,
    th: { title: "Double H · สินค้าตรงจากโรงงานจีน", body: th },
    en: { title: "Double H · Factory Direct", body: en },
  });
}

export function notifyInquiry(to: Recipient & { inquiryId: string }, kind: "reply" | "cancelled") {
  const path = `/m/sourcing/inquiries/${to.inquiryId}`;
  if (kind === "cancelled") {
    send(to, path, "คำขอราคาของคุณถูกยกเลิกแล้ว", "Your inquiry was cancelled.");
  } else if (claimInquiryReply(replies, to, Date.now())) {
    send(to, path, "ฝ่ายบริการลูกค้าตอบกลับคำขอราคาของคุณแล้ว", "Customer service replied to your inquiry.");
  }
}

// 只消费已提交的事件，忽略确认、收款、生产中、回退等其他事件。
export function notifyQuote(q: Quote, event: string) {
  const path = `/m/sourcing/quotes/${q.id}`;
  const no = q.quoteNo;
  switch (event) {
    case "quote_created": return send(q, path, `ออกใบเสนอราคา ${no} แล้ว กรุณายืนยัน`, `Quote ${no} is ready. Please confirm it.`);
    case "remind": return send(q, path, `ใบเสนอราคา ${no} จะหมดอายุในอีก 1 วัน กรุณายืนยัน`, `Quote ${no} expires in 1 day. Please confirm it.`);
    case "quote_voided": return send(q, path, `ใบเสนอราคา ${no} ถูกยกเลิกแล้ว`, `Quote ${no} has been voided.`);
    case "ordered": return send(q, path, `${no} · สั่งสินค้ากับโรงงานแล้ว`, `${no} · Order placed with factory`);
    case "left_factory": return send(q, path, `${no} · ออกจากโรงงานแล้ว`, `${no} · Left the factory`);
    case "in_warehouse": return send(q, path, `${no} · ถึงคลังสินค้า Double H แล้ว`, `${no} · Arrived at the Double H warehouse`);
  }
}

// 与尾货共用唯一记号表，先占位再发。排除已提醒的再分页，防止后面的报价一直排不到。
export async function remindExpiringQuotes(now: Date) {
  const until = new Date(now.getTime() + 86400000);
  const rows = await prisma.$queryRaw<Quote[]>`
    WITH due AS (
      SELECT id, company_id, client_id, quote_no FROM sourcing_quotes q
      WHERE status = 'pending' AND expires_at > ${pushTimestamp(now)} AND expires_at <= ${pushTimestamp(until)}
        AND NOT EXISTS (SELECT 1 FROM clearance_push_marks WHERE mark_key = 'quote1d:' || q.id)
      ORDER BY expires_at, id LIMIT ${REMIND_PER_SCAN}
    ), claimed AS (
      INSERT INTO clearance_push_marks (mark_key, created_at)
      SELECT 'quote1d:' || id, ${pushTimestamp(now)} FROM due ON CONFLICT DO NOTHING RETURNING mark_key
    )
    SELECT id, company_id AS "companyId", client_id AS "clientId", quote_no AS "quoteNo"
    FROM due JOIN claimed ON mark_key = 'quote1d:' || id`;
  for (const q of rows) notifyQuote(q, "remind");
  return rows.length;
}
