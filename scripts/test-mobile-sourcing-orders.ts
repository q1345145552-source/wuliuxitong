import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { setAuthSession } from "../apps/web/src/auth/auth-session";
import * as orders from "../apps/web/src/app/m/sourcing-orders-data";
import { quoteImageText } from "../apps/web/src/app/m/sourcing/quote-image";
import { renderDocumentImage } from "../apps/web/src/app/m/clearance/bill-image";
import { dictionary } from "../apps/web/src/app/m/i18n";

const now = Date.parse("2026-12-16T04:00:00Z");
const expiresAt = new Date(now + 7 * 86400000).toISOString();
const quote: orders.QuoteDetail = {
  id: "q", quoteNo: "DHS-20261216-001", status: "pending", progress: null, clientId: "DEMO-001",
  totalFen: 856000, depositPercent: 40, depositFen: 342400, balanceFen: 513600,
  createdAt: new Date(now).toISOString(), expiresAt, deliveryNote: "ภายใน 7 วัน", remark: null, trackingNo: null,
  confirmedAt: null, depositPaidAt: null, orderedAt: null, producingAt: null, leftFactoryAt: null, inWarehouseAt: null, shippedAt: null,
  lines: Array.from({ length: 10 }, (_, i) => ({
    id: String(i), type: i === 0 ? "sample" : i === 1 ? "other" : "product", productName: "สินค้า " + (i + 1),
    mainImageUrl: null, unit: "item", qty: 1, unitPriceFen: 85600, subtotalFen: 85600,
  })),
};

async function main() {
  assert.equal(orders.daysLeft(quote, now), 7);
  assert.equal(orders.quoteStatus(quote, Date.parse(expiresAt) - 1), "pending");
  assert.equal(orders.quoteStatus(quote, Date.parse(expiresAt)), "expired");
  assert.equal(orders.quoteStatus({ ...quote, status: "voided" }, Date.parse(expiresAt)), "voided");
  assert.deepEqual(Object.keys(orders.inquiryLabels).map(k => orders.isInquiryActive(k as orders.Inquiry["status"])), [true,true,true,false,false]);
  assert.equal(orders.inquiryPath("a/b"), "/m/sourcing/inquiries/a%2Fb");
  assert.equal(orders.quotePath("q"), "/m/sourcing/quotes/q");
  assert.equal(orders.steps.length, 7);
  for (const [progress, , label] of orders.steps) {
    assert.equal(orders.statusLabel("confirmed", progress), label);
    assert.ok(dictionary.en[label] && dictionary.th[label]);
  }
  for (const event of ["submitted","claimed","cancelled","quote_confirmed","quote_voided","quote_expired","rollback_ordered","balance_revoked","shipment_linked"])
    assert.notEqual(orders.inquiryEventKey(event), "sourceUpdatedEvent");

  const store = new Map<string, string>();
  const calls: string[] = [];
  const message = { id: "m", kind: "quote", quoteId: "q", content: quote.quoteNo, side: "cs", senderLabel: "private" };
  const inquiry = { id: "i", status: "quoted", type: "product", unreadCount: 2, mainImageUrl: "/images/a.png" };
  Object.assign(globalThis, { window: {
    location: new URL("http://localhost/m/sourcing"),
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
  }, fetch: async (url: URL, init: RequestInit) => {
    calls.push(url.pathname);
    const body = JSON.parse(String(init.body ?? "{}"));
    if (url.pathname.endsWith("/send")) assert.deepEqual(body, { id: "i", content: "hello", image: { mime: "image/png", base64: "abcd" } });
    if (url.pathname.endsWith("/confirm")) assert.deepEqual(body, { id: "q" });
    const data = url.pathname.endsWith("inquiries/list") ? {
      items: [url.searchParams.get("page") === "1" ? { ...inquiry, id: "f", type: "find", status: "cancelled", description: "test" } : inquiry],
      total: 2, pageSize: 1,
    } : { message, messages: [message], inquiry, item: { ...quote, lines: quote.lines.map(({ productName, ...rest }) => ({ ...rest, name: productName })) } };
    return Response.json({ code: "OK", data });
  } });
  setAuthSession({ userId: "customer", companyId: "company", role: "client", token: "test" });
  const rows = await orders.fetchInquiries(new AbortController().signal);
  assert.deepEqual(rows.map(row => row.id), ["i", "f"]);
  assert.equal(rows[1].description, "test");
  assert.equal(rows.reduce((n, r) => n + r.unreadCount, 0), 4);
  const { messages } = await orders.fetchInquiryMessages("i", {});
  assert.equal(messages[0].quoteId, "q");
  assert.ok(!("senderLabel" in messages[0]));
  await orders.markInquiryRead("i", quote.createdAt);
  await orders.sendInquiryMessage("i", "hello", { mime: "image/png", base64: "abcd", fileName: "local.png" });
  assert.deepEqual(await orders.fetchQuote("q"), quote);
  await orders.confirmQuote("q");
  assert.ok(calls.every(path => path.startsWith("/client/sourcing-")));

  const text = quoteImageText(quote, now);
  const drawn: string[] = [];
  let height = 0;
  class Canvas {
    height = 0; width = 0;
    getContext() {
      return new Proxy({ canvas: this, measureText: (s: string) => ({ width: s.length * 12 }),
        fillText: (s: string, _x: number, y: number) => { assert.ok(y + 40 < this.height); drawn.push(s); },
      }, { get: (obj, key) => Reflect.get(obj, key) ?? (() => undefined) });
    }
    toBlob(done: (blob: Blob) => void) { assert.equal(this.width, 1080); height = this.height; done(new Blob()); }
  }
  class Logo { onload?: () => void; set src(_: string) { this.onload?.(); } }
  Object.assign(globalThis, { Image: Logo, document: { createElement: () => new Canvas() } });
  await renderDocumentImage(text);
  assert.ok(height > 2000);
  for (const word of ["ใบเสนอราคา", "ตัวอย่าง", "ค่าใช้จ่ายอื่น ๆ", "สินค้า 10", "¥8560.00", "40%", "¥3424.00", "¥5136.00", "ไม่รวมค่าขนส่ง", quote.clientId])
    assert.ok(drawn.some(value => value.includes(word)), word);
  const root = "apps/web/src/app/m/sourcing/";
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(path => /\.tsx?$/.test(path));
  const source = files.map(path => readFileSync(root + path, "utf8")).join("\n");
  assert.doesNotMatch(source + drawn.join(" "), /฿|บาท|อัตราแลกเปลี่ยน|exchange rate|汇率|voidReason|senderLabel|CHAT_UNREAD_CHANGED|\/client\/chat\/|\/client\/notifications/i);
  assert.match(source, /interactiveWidget: "resizes-content"/);
  assert.match(source, /copy recall=\{false\}/);
  assert.match(source, /lock\.current \|\| !q \|\| quoteStatus\(q\) !== "pending"/);
  console.log("Sourcing orders: paging, messages, read and send, quote, progress, expiry and 10-line Thai image passed");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
