import { billTitles, type BillLanguage } from "./navigation";

const zh = {
  title: billTitles.zh, language: "账单语言", account: "对账", asOf: "更新于", timezone: "泰国时间",
  scope: "仅统计已发送的账单。", zeroHint: "金额为 0 不代表全部费用已结清。",
  billed: "发给您的账单合计", paid: "已到账", checking: "核对中", outstanding: "还欠",
  overdue: "其中已过期", reduced: "减免", fx: "汇差减免", credit: "多付留在账上",
  checkingHint: "我们已经收到您的水单，正在核对，核对完会算进已到账。",
  formula: "发给您的账单 − 减免 − 已到账 = 还欠",
  bills: "账单", payments: "付款记录", unpaidOnly: "未付清", all: "全部",
  bulk: "散货", fcl: "整柜", month: "货物月份", sent: "发出", due: "应付",
  total: "账单金额", settled: "已付", unpaid: "未付款", partial: "部分已付", paidOff: "已付清",
  late: "已过期 {days} 天", exchange: "账单汇率", transfer: "转账", balance: "物流余额扣款",
  offset: "多付款抵扣", agent: "代理代付", allocated: "付至", pending: "待核对分配",
  toCredit: "多付转入余额", pendingCredit: "核对后转入余额",
  loading: "正在加载账单…", unavailable: "账单暂时看不到，请稍后再试", retry: "重试",
  empty: "暂未收到账单", noPayments: "还没有付款记录", allPaid: "已发账单已全部付清", viewAll: "查看全部账单",
};
export type BillLabels = typeof zh;
export type { BillLanguage } from "./navigation";

const th: BillLabels = {
  title: billTitles.th, language: "ภาษาของบิล", account: "สรุปยอด", asOf: "อัปเดต", timezone: "เวลาไทย",
  scope: "ยอดนี้รวมเฉพาะบิลที่ส่งให้คุณแล้ว", zeroHint: "ยอดศูนย์ไม่ได้หมายความว่าชำระค่าใช้จ่ายทั้งหมดแล้ว",
  billed: "ยอดรวมบิลที่ส่งให้คุณ", paid: "รับเงินแล้ว", checking: "กำลังตรวจสอบ", outstanding: "คงค้าง",
  overdue: "ในนี้เกินกำหนด", reduced: "ส่วนลด", fx: "ส่วนลดจากส่วนต่างอัตราแลกเปลี่ยน", credit: "ยอดชำระเกินคงเหลือ",
  checkingHint: "เราได้รับสลิปแล้วและกำลังตรวจสอบ เมื่อตรวจสอบแล้วจะนำไปรวมในยอดรับเงินแล้ว",
  formula: "ยอดรวมบิล − ส่วนลด − ยอดรับเงินแล้ว = ยอดคงค้าง",
  bills: "บิล", payments: "ประวัติการชำระ", unpaidOnly: "ยังชำระไม่ครบ", all: "ทั้งหมด",
  bulk: "ไม่เต็มตู้", fcl: "เต็มตู้", month: "เดือนของสินค้า", sent: "วันที่ส่งบิล", due: "ครบกำหนด",
  total: "ยอดบิล", settled: "ชำระแล้ว", unpaid: "ยังไม่ชำระ", partial: "ชำระบางส่วน", paidOff: "ชำระครบแล้ว",
  late: "เกินกำหนด {days} วัน", exchange: "อัตราในบิล", transfer: "โอนเงิน", balance: "หักจากยอดเงินในระบบขนส่ง",
  offset: "หักจากยอดชำระเกิน", agent: "ตัวแทนชำระให้", allocated: "ชำระบิล", pending: "รอตรวจสอบยอดสำหรับบิล",
  toCredit: "ยอดเกินที่เข้าบัญชี", pendingCredit: "ยอดเกินที่จะเข้าบัญชีหลังตรวจสอบ",
  loading: "กำลังโหลดบิล…", unavailable: "ไม่สามารถดูบิลได้ในขณะนี้ กรุณาลองใหม่ภายหลัง", retry: "ลองอีกครั้ง",
  empty: "ยังไม่มีบิลที่ส่งให้คุณ", noPayments: "ยังไม่มีประวัติการชำระ", allPaid: "ชำระครบทุกบิลที่ส่งให้คุณแล้ว", viewAll: "ดูบิลทั้งหมด",
};

const en: BillLabels = {
  title: billTitles.en, language: "Statement language", account: "Summary", asOf: "Updated", timezone: "Thai time",
  scope: "Only bills sent to you are included.", zeroHint: "A zero balance does not mean all charges are settled.",
  billed: "Total billed", paid: "Received", checking: "Under review", outstanding: "Outstanding",
  overdue: "Of which overdue", reduced: "Discounts", fx: "Exchange adjustment", credit: "Credit remaining",
  checkingHint: "We have your transfer slip. The payment will count as received once we verify it.",
  formula: "Total billed − reductions − received = outstanding",
  bills: "Bills", payments: "Payments", unpaidOnly: "Unpaid & partial", all: "All",
  bulk: "LCL", fcl: "FCL", month: "Shipment month", sent: "Sent", due: "Due",
  total: "Bill total", settled: "Paid", unpaid: "Unpaid", partial: "Partially paid", paidOff: "Paid in full",
  late: "{days} days overdue", exchange: "Billed rate", transfer: "Bank transfer", balance: "Logistics balance",
  offset: "Credit applied", agent: "Paid by agent", allocated: "Applied to", pending: "Pending allocation",
  toCredit: "Added to credit", pendingCredit: "Credit pending review",
  loading: "Loading bills…", unavailable: "Bills are unavailable. Please try again later.", retry: "Try again",
  empty: "No bills have been sent to you yet", noPayments: "No payments yet", allPaid: "All bills sent to you are paid in full", viewAll: "View all bills",
};

export const labels: Record<BillLanguage, BillLabels> = { zh, th, en };
