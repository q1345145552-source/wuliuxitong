import assert from "node:assert/strict";
import { fetchMobileOrders, mobileStatusKey, mobileOrderDate, mobileUnitKey } from "../apps/web/src/app/m/orders-data";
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
    token: `test.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 3600 })).toString("base64url")}.test` }, "Test");
  try {
    const requests: URL[] = [];
    globalThis.fetch = async (input) => {
      const url = new URL(String(input)); requests.push(url);
      const page = Number(url.searchParams.get("page"));
      return Response.json({ code: "OK", data: { total: 66, page, pageSize: 20,
        items: page === 1 ? [] : [{ id: "one", trackingNo: "DHQAC10005", itemName: "原文สินค้า", packageCount: 2,
          packageUnit: "箱", transportMode: "land", currentStatus: "inVietnam", statusGroup: "transit",
          updatedAt: "2026-01-01T00:00:00Z", logisticsRecords: [{ changedAt: "2026-01-02T20:00:00Z", remark: "内部备注 MSKU" }],
          paymentStatus: "unpaid", receivableAmountCny: 100, remark: "员工备注" }] } });
    };
    const first = await fetchMobileOrders(1, "transit", "  ", new AbortController().signal);
    assert.equal(first.items.length, 0); assert.equal(first.total, 66);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get("pageSize"), "20");
    assert.equal(requests[0].searchParams.get("statusGroup"), "transit");
    const second = await fetchMobileOrders(2, "all", " SFQAC100005 ", new AbortController().signal);
    assert.equal(second.items.length, 1, "OR results must be deduplicated");
    assert.equal(requests[1].searchParams.get("trackingNo"), "SFQAC100005");
    assert.equal(requests[2].searchParams.get("domesticTrackingNo"), "SFQAC100005");
    assert.equal(second.items[0].updatedAt, "2026-01-02T20:00:00Z");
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
    assert.equal(mobileOrderDate("2026-01-01T20:00:00Z", "en"), "02 Jan 2026");
    assert.equal(mobileUnitKey("箱"), "boxes");
    assert.equal(mobileUnitKey("bag"), "orderBags");
    console.log(`PASS: page size, sparse-page totals, trimmed exact OR search, deduplication, privacy allowlist, all ${Object.keys(SHIPMENT_STATUS_ZH).length} status spellings, group fallback and Bangkok date`);
  } finally { globalThis.window = originalWindow; globalThis.fetch = originalFetch; }
}
main().catch(() => { console.error("Mobile orders checks failed"); process.exitCode = 1; });
