import assert from "node:assert/strict";
import { fetchRecentOrders } from "../apps/web/src/app/m/recent-orders-data";
import { saveCustomerSession } from "../apps/web/src/app/m/customer-session";

async function main() {
  const storage = new Map<string, string>();
  globalThis.window = { location: new URL("http://localhost/m"), dispatchEvent: () => true,
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key), key: (i: number) => [...storage.keys()][i], get length() { return storage.size; } },
  } as unknown as Window & typeof globalThis;
  saveCustomerSession({ userId: "one", companyId: "test", role: "client", token: "test" }, "One");
  const requests: { page: number; size: number }[] = [];
  let total = 66;
  let failRequest = 0;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/client/orders");
    assert.deepEqual([...url.searchParams.keys()].sort(), ["page", "pageSize"]);
    const page = Number(url.searchParams.get("page"));
    const size = Number(url.searchParams.get("pageSize"));
    requests.push({ page, size });
    if (requests.length === failRequest) return Response.json({}, { status: 500 });
    const start = (page - 1) * size;
    const items = Array.from({ length: Math.max(0, Math.min(size, total - start)) }, (_, i) => ({
      trackingNo: `P${start + i + 1}`, itemName: "品名原文 สินค้า", currentStatus: "inVietnam", statusGroup: "transit",
      // Older orders deliberately have newer updates: creation order must win.
      updatedAt: new Date(Date.UTC(2030, 0, 1) - (start + i) * 86400000).toISOString(),
      logisticsRecords: start + i === 0 ? [{ changedAt: "2031-02-01T01:00:00Z", remark: "内部备注" }] : [],
      amount: 99, remark: "员工备注", containerNo: "MSKU1234567", token: "private",
    }));
    return Response.json({ code: "OK", data: { total, items, page, pageSize: size } });
  };
  // Include every tail remainder, small/empty customers, and large customers.
  for (const count of [0, 1, 2, 3, 4, 5, 6, 61, 66, 1000, 1001, 1002]) {
    total = count; requests.length = 0;
    const recent = await fetchRecentOrders(new AbortController().signal);
    assert.deepEqual(recent.map(row => row.trackingNo),
      Array.from({ length: Math.min(3, total) }, (_, i) => `P${total - i}`));
    assert.ok(requests.length <= 3, `${total} orders must need at most three requests`);
    assert.deepEqual(requests[0], { page: 1, size: 1 }, "minimal count probe");
    if (total > 1) assert.deepEqual(requests[1], { page: Math.ceil(total / 3), size: 3 });
    if (requests.length === 3) assert.deepEqual(requests[2], { page: Math.ceil(total / 3) - 1, size: 3 });
    if (total) assert.equal(recent[0].itemName, "品名原文 สินค้า");
    assert.doesNotMatch(JSON.stringify(recent), /remark|amount|MSKU|token|内部|员工/);
  }
  total = 1000;
  for (failRequest of [1, 2, 3]) {
    requests.length = 0;
    await assert.rejects(fetchRecentOrders(new AbortController().signal));
  }
  failRequest = 0; requests.length = 0;
  assert.equal((await fetchRecentOrders(new AbortController().signal)).length, 3);
  const controller = new AbortController(); controller.abort(); requests.length = 0;
  await assert.rejects(fetchRecentOrders(controller.signal));
  assert.equal(requests.length, 0);
  console.log("PASS: newest-created three, minimal total probe, direct tail/previous page, 0–6/61/66/1000–1002 orders <=3 requests, original names, privacy allowlist, failure at each request/retry/cancellation");
}
main().catch(() => { console.error("Recent orders checks failed"); process.exitCode = 1; });
