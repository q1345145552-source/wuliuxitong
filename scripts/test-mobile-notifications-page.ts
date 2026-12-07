import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fetchMobileNotifications, notificationTrackingPath } from "../apps/web/src/app/m/notifications-data";
import { saveCustomerSession } from "../apps/web/src/app/m/customer-session";
import { MobileApiError } from "../apps/web/src/app/m/mobile-api";
import { trackingStatus, trackingTime } from "../apps/web/src/app/m/tracking-data";
import { mobileStatusKey } from "../apps/web/src/app/m/orders-data";
import { dictionary } from "../apps/web/src/app/m/i18n";

async function main() {
  const storage = new Map<string, string>();
  const events = new EventTarget();
  globalThis.window = { location: new URL("http://localhost/m/notifications"),
    dispatchEvent: (event: Event) => events.dispatchEvent(event),
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key), key: (i: number) => [...storage.keys()][i], get length() { return storage.size; } },
  } as unknown as Window & typeof globalThis;
  const session = (token = "one") => saveCustomerSession({ userId: token, companyId: "co", role: "client", token });
  session();
  let status = 200;
  let items: unknown[] = [
    { id: "old", trackingNo: "NORMAL", parentTrackingNo: null, status: "inWarehouseCN", changedAt: "2026-12-01T00:00:00Z" },
    { id: "new", trackingNo: "P-1", parentTrackingNo: "P", status: "departed", changedAt: "2026-12-02T00:00:00Z",
      remark: "员工备注 内部备注 柜号 泰国边境 测试员工", operatorName: "secret" },
  ];
  let requests = 0;
  let hold: (() => void) | undefined;
  globalThis.fetch = async (input, init) => {
    requests++;
    assert.equal(new URL(String(input)).pathname, "/client/notifications");
    assert.equal(init?.cache, "no-store");
    assert.ok(init?.signal);
    if (hold) await new Promise<void>(resolve => { hold = resolve; });
    return Response.json({ code: "OK", data: { items } }, { status });
  };
  const signal = new AbortController().signal;
  const rows = await fetchMobileNotifications(signal);
  assert.deepEqual(rows.map(row => row.id), ["new", "old"]);
  assert.equal(notificationTrackingPath(rows[0]), "/m/orders/P");
  assert.equal(notificationTrackingPath(rows[1]), "/m/orders/NORMAL");
  assert.equal(notificationTrackingPath({ ...rows[0], parentTrackingNo: "P /?#" }), "/m/orders/P%20%2F%3F%23");
  assert.doesNotMatch(JSON.stringify(rows), /remark|operator|员工|内部|柜号|边境/);
  const before = requests;
  for (const language of ["th", "en"] as const) {
    for (const step of ["inWarehouseCN", "departed", "inVietnam", "customsCleared", "inWarehouseTH", "outForDelivery", "delivered"]) {
      assert.equal(dictionary[language][trackingStatus(step)], dictionary[language][mobileStatusKey(step, "pending")]);
      assert.doesNotMatch(dictionary[language][trackingStatus(step)], /[\u4e00-\u9fff]/);
    }
    assert.equal(trackingTime(rows[0].changedAt), "2026-12-02 07:00");
  }
  assert.equal(requests, before);
  items = []; assert.deepEqual(await fetchMobileNotifications(signal), []);
  status = 500; await assert.rejects(fetchMobileNotifications(signal), error => error instanceof MobileApiError && error.status === 500);
  status = 200; assert.deepEqual(await fetchMobileNotifications(signal), []);
  for (const step of ["inWarehouseCN", "departed", "inVietnam", "customsCleared", "inWarehouseTH", "outForDelivery", "delivered"]) {
    items = [{ ...rows[0], status: step }];
    assert.equal((await fetchMobileNotifications(signal))[0].status, step, `${step} must load successfully`);
  }
  for (const step of ["loaded", "atPortCN", "exportCleared", "laosCleared", "unloading", "customsInspectCN", "borderDelay", "customsTH"]) {
    items = [{ ...rows[0], status: step }];
    await assert.rejects(fetchMobileNotifications(signal), error => error instanceof MobileApiError && error.kind === "response");
  }
  status = 401;
  await assert.rejects(fetchMobileNotifications(signal), error => error instanceof MobileApiError && error.kind === "invalid");
  assert.equal(storage.has("auth_session_v1"), false);
  session(); status = 200; items = [];
  hold = () => undefined;
  const pending = fetchMobileNotifications(signal);
  session("two"); hold!(); hold = undefined;
  await assert.rejects(pending, error => error instanceof MobileApiError && error.kind === "changed");
  const page = readFileSync("apps/web/src/app/m/notifications/page.tsx", "utf8");
  assert.match(page, /useNotifications\(\)/);
  assert.match(page, /if \(items !== null\) markSeen\(items\)/);
  assert.match(page, /href=\{notificationTrackingPath\(row\)\}/);
  assert.doesNotMatch(page, /router\.|setInterval|localStorage|notificationsClosed|remark|nextStop|operatorName/);
  assert.equal(dictionary.en.notificationsEmpty, "No notifications yet");
  assert.equal(dictionary.th.notificationsEmpty, "ยังไม่มีการแจ้งเตือน");
  assert.equal(dictionary.en.notificationsEmptyHint, "Updates on your shipments will appear here");
  assert.equal(dictionary.th.notificationsEmptyHint, "เมื่อสถานะพัสดุของคุณเปลี่ยน จะแสดงที่นี่");
  assert.equal(dictionary.en.notificationsLoading, "Loading notifications…");
  assert.equal(dictionary.th.notificationsLoading, "กำลังโหลดการแจ้งเตือน…");
  assert.equal(dictionary.en.notificationsFailed, "Could not load notifications. Please try again.");
  assert.equal(dictionary.th.notificationsFailed, "โหลดการแจ้งเตือนไม่สำเร็จ กรุณาลองอีกครั้ง");
  assert.match(page, /t\("notificationsLoading"\)/);
  assert.match(page, /t\("notificationsFailed"\)/);
  assert.match(page, /t\("sessionRetry"\)/);
  assert.doesNotMatch(page, /ordersLoading|ordersFailed/);
  assert.ok(!("notificationsClosed" in dictionary.en));
  console.log("PASS notifications page: seven accepted/eight rejected steps, safe projection, newest first, parent links, shared status/time, empty, failure/retry, invalid login, late account response, effect lifetime and exact bilingual copy");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
