import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fetchMobileOrders, mobileStatusKey, mobileArrivalDate, mobileUnitKey, ORDER_PAGE_SIZE, displayArrivalDay } from "../apps/web/src/app/m/orders-data";
import { MobileApiError } from "../apps/web/src/app/m/mobile-api";
import { SHIPMENT_STATUS_ZH } from "../apps/web/src/modules/shipment/shipment-status";
import { dictionary } from "../apps/web/src/app/m/i18n";
import { saveCustomerSession } from "../apps/web/src/app/m/customer-session";

async function main() {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const storage = new Map<string, string>();
  globalThis.window = {
    location: new URL("http://localhost/m/orders"), dispatchEvent: () => true,
    localStorage: { getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key),
      key: (index: number) => [...storage.keys()][index] ?? null, get length() { return storage.size; } },
  } as unknown as Window & typeof globalThis;
  saveCustomerSession({ userId: "test", companyId: "test", role: "client",
    token: `test.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 3600 })).toString("base64url")}.test` });
  try {
    const requests: URL[] = [];
    globalThis.fetch = async (input) => {
      const url = new URL(String(input)); requests.push(url);
      const page = Number(url.searchParams.get("page"));
      return Response.json({ code: "OK", data: { total: 66, page, pageSize: 20, supportsFuzzySearch: true,
        ...(url.searchParams.get("sort") === "arrival" ? { appliedSort: "arrival" } : {}),
        items: page === 1 ? [] : [{ id: "one", trackingNo: "DHQAC10005", itemName: "原文สินค้า", packageCount: 2,
          packageUnit: "箱", transportMode: "land", currentStatus: "inVietnam", statusGroup: "transit",
          updatedAt: "2026-01-01T00:00:00Z", shipDate: " 2026-01-01 ", logisticsRecords: [{ changedAt: "2026-01-02T20:00:00Z", remark: "内部备注 MSKU" }],
          paymentStatus: "unpaid", receivableAmountCny: 100, remark: "员工备注" }] } });
    };
    const first = await fetchMobileOrders(1, "transit", "  ", new AbortController().signal);
    assert.equal(first.items.length, 0); assert.equal(first.total, 66);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get("pageSize"), "20");
    assert.equal(requests[0].searchParams.get("statusGroup"), "transit");
    const second = await fetchMobileOrders(2, "all", " SFQAC100005 ", new AbortController().signal);
    assert.equal(second.items.length, 1, "OR results must be deduplicated");
    assert.equal(requests[1].searchParams.get("search"), "SFQAC100005");
    assert.equal(requests.length, 2, "one fuzzy request per page");
    assert.equal(requests[1].searchParams.has("trackingNo"), false);
    assert.equal(requests[1].searchParams.has("domesticTrackingNo"), false);
    assert.equal(second.items[0].updatedAt, "2026-01-02T20:00:00Z");
    assert.equal(second.items[0].shipDate, "2026-01-01", "China-warehouse arrival date is kept (trimmed) for the card");
    // Sort (2026-12-10): only an explicit "arrival" asks the API for the admin waybill-list order; the default keeps entry order.
    assert.equal(requests[0].searchParams.has("sort"), false);
    assert.equal(requests[1].searchParams.has("sort"), false);
    await fetchMobileOrders(3, "all", "", new AbortController().signal, ORDER_PAGE_SIZE, "", "arrival");
    assert.equal(requests[2].searchParams.get("sort"), "arrival");
    // Rollout guard: an API that does not confirm appliedSort=arrival (old backend) must not feed the arrival-ordered list.
    // (Also covers an API that already sorts but does not answer the flag: the guard only trusts appliedSort.)
    const keep = globalThis.fetch;
    try {
      globalThis.fetch = async () => Response.json({ code: "OK", data: { total: 1, page: 1, pageSize: 20, items: [] } });
      await assert.rejects(fetchMobileOrders(1, "all", "", new AbortController().signal, ORDER_PAGE_SIZE, "", "arrival"),
        (error: unknown) => error instanceof MobileApiError && error.kind === "response");
      assert.equal((await fetchMobileOrders(1, "all", "", new AbortController().signal)).total, 1, "entry-order callers need no flag");
    } finally { globalThis.fetch = keep; }
    assert.equal(second.items[0].itemName, "原文สินค้า");
    assert.doesNotMatch(JSON.stringify(second.items), /remark|MSKU|payment|receivable|内部|员工/);
    for (const code of Object.keys(SHIPMENT_STATUS_ZH)) {
      const key = mobileStatusKey(code, "pending");
      assert.notEqual(key, "pending", `Missing status ${code}`);
      for (const language of ["th", "en"] as const) {
        assert.ok(dictionary[language][key]);
        assert.doesNotMatch(dictionary[language][key], /[\u4e00-\u9fff]/);
      }
    }
    for (const group of ["pending", "transit", "arrived", "delivered", "closed"] as const)
      assert.equal(mobileStatusKey("futureUnknownCode", group), group);
    // Arrival date is a plain YYYY-MM-DD: no time-zone shift; a value that is not a real day (2026-02-31) or a year typo
    // (0026-08-07) is shown as typed, never rolled over; only a real day gets a machine-readable <time dateTime>.
    assert.equal(mobileArrivalDate("2026-01-01", "en"), "01 Jan 2026");
    assert.equal(mobileArrivalDate("2026-12-05", "th"), "05 ธ.ค. 2026");
    assert.equal(mobileArrivalDate("2026-02-31", "en"), "2026-02-31");
    assert.equal(mobileArrivalDate("0026-08-07", "en"), "0026-08-07");
    assert.equal(mobileArrivalDate("", "en"), "—");
    assert.equal(mobileArrivalDate("0226-06-14", "en"), "0226-06-14", "a 3-digit year typo is shown as typed, not as year 226");
    assert.equal(displayArrivalDay(" 2026-12-05 "), "2026-12-05");
    assert.equal(displayArrivalDay("2026-12-05 08:00:00"), "2026-12-05");
    for (const bad of ["2026-02-31", "2026-99-99", "0026-08-07", "0226-06-14", "2026-8-7", "", "   "]) assert.equal(displayArrivalDay(bad), "", bad);
    for (const language of ["th", "en"] as const) {
      assert.ok(dictionary[language].orderArrivedCN);
      assert.doesNotMatch(dictionary[language].orderArrivedCN, /[\u4e00-\u9fff]/);
    }
    assert.equal(mobileUnitKey("箱"), "boxes");
    assert.equal(mobileUnitKey("bag"), "orderBags");
    // China warehouse filter (2026-12-01): sent to the API, and any other warehouse's row is dropped too
    // (an older API ignores the parameter); every row keeps its warehouseId for the card.
    const sent: URL[] = [];
    globalThis.fetch = async (input) => {
      const url = new URL(String(input)); sent.push(url);
      const row = (trackingNo: string, warehouseId: string) => ({ id: trackingNo, trackingNo, itemName: "x", packageCount: 1, packageUnit: "box",
        transportMode: "sea", currentStatus: "loaded", statusGroup: "transit", updatedAt: "2026-01-01T00:00:00Z", warehouseId });
      return Response.json({ code: "OK", data: { total: 2, page: 1, pageSize: 20, supportsFuzzySearch: true, items: [row("YW1", "wh_yiwu_01"), row("SZ1", "wh_shenzhen_01")] } });
    };
    const yiwu = await fetchMobileOrders(1, "all", "", new AbortController().signal, ORDER_PAGE_SIZE, "wh_yiwu_01");
    assert.equal(sent[0].searchParams.get("warehouseId"), "wh_yiwu_01");
    assert.deepEqual(yiwu.items.map(o => o.trackingNo), ["YW1"], "another warehouse's row must not show under this filter");
    assert.equal(yiwu.items[0].warehouseId, "wh_yiwu_01");
    const everyWarehouse = await fetchMobileOrders(1, "all", "", new AbortController().signal);
    assert.equal(sent[1].searchParams.has("warehouseId"), false);
    assert.deepEqual(everyWarehouse.items.map(o => o.warehouseId), ["wh_yiwu_01", "wh_shenzhen_01"]);
    await fetchMobileOrders(1, "all", "YW12", new AbortController().signal, ORDER_PAGE_SIZE, "wh_yiwu_01");
    assert.deepEqual(sent.slice(2).map(u => u.searchParams.get("warehouseId")), ["wh_yiwu_01"], "fuzzy search keeps the warehouse");
    // The list page wires the warehouse into the cache key, the request, the select, the card and every reset.
    const page = readFileSync("apps/web/src/app/m/orders/page.tsx", "utf8");
    assert.match(page, /const key = JSON\.stringify\(\[filter, query\.trim\(\), warehouse\]\);/);
    assert.match(page, /fetchMobileOrders\(page, filter, query, controller\.signal, ORDER_PAGE_SIZE, warehouse, "arrival"\)/);
    // The card shows the arrival date the list is sorted by, not the last-updated time (2026-12-10).
    assert.ok(page.includes('{t("orderArrivedCN")} {displayArrivalDay(order.shipDate) ? <time dateTime={displayArrivalDay(order.shipDate)}>{mobileArrivalDate(order.shipDate, language)}</time> : <span>{mobileArrivalDate(order.shipDate, language)}</span>}'),
      "card label, machine-readable date (real days only) and shown date all come from order.shipDate");
    assert.doesNotMatch(page, /orderUpdated/);
    assert.match(page, /<select value=\{warehouse\} onChange=\{event => setList\(value => \(\{ \.\.\.value, warehouse: event\.target\.value, scroll: 0 \}\)\)\}><option value="">\{t\("all"\)\}<\/option>\{warehouses\.map\(/);
    assert.match(page, /warehouseKeys\[order\.warehouseId\] \? <> · \{t\(warehouseKeys\[order\.warehouseId\]\)\}<\/> : null/);
    assert.match(page, /\(query\.trim\(\) \|\| filter !== "all" \|\| warehouse\) &&/, "a warehouse-only empty result must offer Clear");
    for (const file of ["apps/web/src/app/m/page.tsx", "apps/web/src/app/m/recent-orders.tsx", "apps/web/src/app/m/prealert/review/page.tsx", "apps/web/src/app/m/orders/page.tsx"]) {
      const resets = readFileSync(file, "utf8").match(/setList\((?:value => \(\{ \.\.\.value, )?\{?[^)]*filter: "all"[^)]*\)/g) ?? [];
      assert.ok(resets.length > 0, `${file}: list reset not found`);
      for (const call of resets) assert.match(call, /warehouse: ""/, `${file} resets the list but keeps the warehouse`);
    }
    console.log(`PASS: page size, sparse-page totals, trimmed exact OR search, deduplication, privacy allowlist, all ${Object.keys(SHIPMENT_STATUS_ZH).length} status spellings, group fallback, arrival date and sort, warehouse filter and resets`);
  } finally { globalThis.window = originalWindow; globalThis.fetch = originalFetch; }
}
main().catch((e) => { console.error("Mobile orders checks failed:", e instanceof Error ? e.message : e); process.exitCode = 1; });
