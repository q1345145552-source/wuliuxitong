import { dictionary } from "../i18n";
import { formatQty } from "../clearance-data";
import { bangkokDateTime } from "../clearance-orders-data";
import { downloadDocumentImage, renderDocumentImage } from "../clearance/bill-image";
import { unitKey, yuan } from "../sourcing-data";
import { quoteStatus, statusLabel, type QuoteDetail } from "../sourcing-orders-data";

export function quoteImageText(q: QuoteDetail, now = Date.now()) {
  const th = dictionary.th;
  const status = quoteStatus(q, now);
  const label = th[statusLabel(status)];
  return {
    brand: "Double H Cargo", title: th.sourceQuote,
    rows: [
      [th.sourceQuoteNo, q.quoteNo], [th.clearanceBillDate, bangkokDateTime(q.createdAt, "th")],
      [th.customerCode, q.clientId],
    ] as [string, string][],
    status: label, statusLabel: th.clearanceBillStatus,
    deadline: `${th.sourceValid} ${bangkokDateTime(q.expiresAt, "th")}`,
    head: [th.clearanceBillPicture, th.clearanceBillProduct, th.clearanceBillQty, th.clearanceBillUnitPrice, th.clearanceBillSubtotal],
    lines: q.lines.map(line => ({
      title: (line.type === "product" ? "" : `[${line.type === "sample" ? th.sourceSample : th.sourceOther}] `) + line.productName,
      image: line.mainImageUrl, qty: `${formatQty(line.qty)} ${th[unitKey(line.unit, line.qty)]}`,
      price: yuan(line.unitPriceFen), subtotal: yuan(line.subtotalFen),
    })),
    totalLabel: th.clearanceBillTotal, total: yuan(q.totalFen), shipping: th.clearanceImgNoShipping,
    accountTitle: th.sourcePayment,
    account: [
      [`${th.sourceDeposit} (${q.depositPercent}%)`, yuan(q.depositFen)],
      [th.sourceBalance, yuan(q.balanceFen)], [th.sourceDelivery, q.deliveryNote || "—"],
    ] as [string, string][],
    noImage: th.clearanceNoImage, stamp: status === "voided" || status === "expired" ? label : null,
  };
}

export async function saveQuoteImage(q: QuoteDetail) {
  const blob = await renderDocumentImage(quoteImageText(q));
  downloadDocumentImage(blob, { billNo: q.quoteNo });
}
