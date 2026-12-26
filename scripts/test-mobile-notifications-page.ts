import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock } from "node:test";
import { fetchMobileNotifications, bangkokDayKey, groupNotificationsByDay, notificationClock, notificationDayLabel, notificationTrackingPath, watchBangkokDay, type MobileNotification } from "../apps/web/src/app/m/notifications-data";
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
  const documentEvents = new EventTarget();
  let visibility = "visible";
  Object.assign(globalThis, { document: { get visibilityState() { return visibility; },
    addEventListener: documentEvents.addEventListener.bind(documentEvents), removeEventListener: documentEvents.removeEventListener.bind(documentEvents) } });
  const session = (token = "one") => saveCustomerSession({ userId: token, companyId: "co", role: "client", token });
  session();
  let status = 200;
  let items: unknown[] = [
    // "old" 是没更新的后台给的旧返回：没有品名这一项。
    { id: "old", trackingNo: "NORMAL", parentTrackingNo: null, status: "inWarehouseCN", changedAt: "2026-12-01T00:00:00Z" },
    { id: "new", trackingNo: "P-1", parentTrackingNo: "P", status: "departed", changedAt: "2026-12-02T00:00:00Z", itemName: " รองเท้า / กระเป๋า ",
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
  // 品名：有就原样（去掉两头空白），旧返回没有这一项、或给了空的 / 不是文字的，一律当没有，不报错。
  assert.deepEqual(rows.map(row => row.itemName), ["รองเท้า / กระเป๋า", null]);
  // displayTrackingNo（2026-12-26）：给人看的号。旧后台不给 → 照旧用 trackingNo
  assert.deepEqual(Object.keys(rows[0]).sort(), ["changedAt", "displayTrackingNo", "id", "itemName", "parentTrackingNo", "status", "trackingNo"]);
  assert.deepEqual(rows.map(row => row.displayTrackingNo), ["P-1", "NORMAL"]);
  const saved = items;
  // 后台给了显示号（没分柜的子单 = 原单号）：显示它；点开的地址照旧按原单号 / 运单号
  items = [{ ...(saved[1] as object), displayTrackingNo: "P" }];
  const whole = (await fetchMobileNotifications(signal))[0];
  assert.equal(whole.displayTrackingNo, "P");
  assert.equal(whole.trackingNo, "P-1");
  assert.equal(notificationTrackingPath(whole), "/m/orders/P");
  // 给了空的 / 不是文字的：当没给，照旧用 trackingNo，不报错
  for (const value of [undefined, null, "", 123, {}, ["x"]]) {
    items = [{ ...(saved[1] as object), displayTrackingNo: value }];
    assert.equal((await fetchMobileNotifications(signal))[0].displayTrackingNo, "P-1", `displayTrackingNo ${JSON.stringify(value)} falls back to trackingNo`);
  }
  items = saved;
  for (const value of [undefined, null, "", "   ", 123, {}, ["x"]]) {
    items = [{ ...(saved[0] as object), itemName: value }];
    assert.equal((await fetchMobileNotifications(signal))[0].itemName, null, `itemName ${JSON.stringify(value)} is shown as no name`);
  }
  items = [{ ...(saved[0] as object), itemName: "长".repeat(200) }];
  assert.equal((await fetchMobileNotifications(signal))[0].itemName, "长".repeat(200));
  items = saved;
  const before = requests;
  for (const language of ["th", "en"] as const) {
    for (const step of ["inWarehouseCN", "departed", "inVietnam", "customsCleared", "inWarehouseTH", "outForDelivery", "delivered"]) {
      assert.equal(dictionary[language][trackingStatus(step)], dictionary[language][mobileStatusKey(step, "pending")]);
      assert.doesNotMatch(dictionary[language][trackingStatus(step)], /[\u4e00-\u9fff]/);
    }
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
  // —— 按曼谷时间分组（和轨迹页一致，不看手机时区）、组内只显示几点几分 ——
  // bkk(...) 是曼谷钟面上的那一刻（曼谷固定比 UTC 快 7 小时）。
  const bkk = (year: number, month: number, day: number, hour: number, minute: number, second = 0) => Date.UTC(year, month - 1, day, hour - 7, minute, second);
  const at = (id: string, ...clock: [number, number, number, number, number]): MobileNotification =>
    ({ id, trackingNo: id, parentTrackingNo: null, status: "departed", itemName: null, changedAt: new Date(bkk(...clock)).toISOString() });
  // 曼谷零点前后各一条（t1 / y2）：一条落在今天、一条落在昨天；更早的按具体日期各成一组。
  const list = [at("t2", 2026, 12, 9, 13, 5), at("t1", 2026, 12, 9, 0, 0), at("y2", 2026, 12, 8, 23, 59), at("y1", 2026, 12, 8, 0, 1),
    at("d2", 2026, 12, 7, 9, 30), at("d1", 2026, 11, 30, 18, 0)];
  const originalZone = process.env.TZ;
  const seenByZone: string[] = [];
  for (const zone of ["America/New_York", "Asia/Shanghai", "Asia/Bangkok", "UTC", "Pacific/Kiritimati", "Asia/Kathmandu"]) {
    process.env.TZ = zone;
    assert.notEqual(new Date(2026, 0, 1).getTimezoneOffset(), zone === "Asia/Bangkok" ? 0 : -420, `${zone} is really in effect`);
    const today = bangkokDayKey(bkk(2026, 12, 9, 0, 0, 30));
    assert.equal(today, "2026-12-09", zone);
    assert.equal(bangkokDayKey(bkk(2026, 12, 8, 23, 59, 59)), "2026-12-08", zone);
    const groups = groupNotificationsByDay(list, today);
    assert.deepEqual(groups.map(group => [group.key, group.kind, group.items.map(row => row.id).join()]), [
      ["2026-12-09", "today", "t2,t1"], ["2026-12-08", "yesterday", "y2,y1"], ["2026-12-07", "date", "d2"], ["2026-11-30", "date", "d1"]], zone);
    // 组从新到旧，组内从晚到早，一条不多一条不少。
    assert.deepEqual(groups.flatMap(group => group.items), list);
    assert.deepEqual(list.map(row => notificationClock(row.changedAt)), ["13:05", "00:00", "23:59", "00:01", "09:30", "18:00"], zone);
    // 和轨迹页同一只钟：trackingTime 的日期 + 时间 = 这里的分组日期 + 几点几分。
    for (const row of list) assert.equal(trackingTime(row.changedAt), `${bangkokDayKey(row.changedAt)} ${notificationClock(row.changedAt)}`, zone);
    // 页面开着跨过曼谷零点：同一份清单，「今天」那组变成「昨天」。
    const next = groupNotificationsByDay(list, bangkokDayKey(bkk(2026, 12, 10, 0, 0, 1)));
    assert.deepEqual(next.map(group => group.kind), ["yesterday", "date", "date", "date"], zone);
    // 月初、年初的「昨天」。
    assert.equal(groupNotificationsByDay([at("m", 2026, 11, 30, 23, 0)], "2026-12-01")[0].kind, "yesterday");
    assert.equal(groupNotificationsByDay([at("n", 2026, 12, 31, 23, 0)], "2027-01-01")[0].kind, "yesterday");
    // 手机时间比后台慢时，「明天」的通知按具体日期显示，不冒充今天。
    assert.equal(groupNotificationsByDay([at("f", 2026, 12, 10, 0, 5)], "2026-12-09")[0].kind, "date");
    assert.equal(notificationDayLabel("2026-12-07", "en"), "7 Dec 2026");
    assert.match(notificationDayLabel("2026-12-07", "th"), /^7 ธ\.ค\. 2026$/);
    assert.doesNotMatch(notificationDayLabel("2026-12-07", "th") + notificationDayLabel("2026-12-07", "en"), /[\u4e00-\u9fff]/);
    seenByZone.push(JSON.stringify([groups.map(group => [group.kind, notificationDayLabel(group.key, "th"), notificationDayLabel(group.key, "en"), group.items.map(row => [row.id, notificationClock(row.changedAt)])])]));
  }
  // 纽约、上海、曼谷等手机时区下，同一批通知的分组、标题和时间完全一样。
  assert.equal(new Set(seenByZone).size, 1);
  assert.equal(notificationClock("not a date"), "—");
  // 页面一直开着跨过曼谷零点：到点通知页面重新分组（手机在纽约、上海、曼谷都一样）；退到后台不计时，回前台马上再核一次。
  for (const zone of ["America/New_York", "Asia/Shanghai", "Asia/Bangkok"]) {
    process.env.TZ = zone;
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: bkk(2026, 12, 9, 23, 59, 30) + 250 });
    let dayChecks = 0;
    const stopDay = watchBangkokDay(() => { dayChecks++; });
    assert.equal(dayChecks, 1); assert.equal(bangkokDayKey(Date.now()), "2026-12-09");
    mock.timers.tick(29000); assert.equal(dayChecks, 1);
    mock.timers.tick(749); assert.equal(dayChecks, 1, "Not before Bangkok midnight");
    mock.timers.tick(1); assert.equal(dayChecks, 2, zone); assert.equal(bangkokDayKey(Date.now()), "2026-12-10");
    mock.timers.tick(24 * 3600000 - 1); assert.equal(dayChecks, 2);
    mock.timers.tick(1); assert.equal(dayChecks, 3); assert.equal(bangkokDayKey(Date.now()), "2026-12-11");
    visibility = "hidden"; documentEvents.dispatchEvent(new Event("visibilitychange"));
    mock.timers.tick(48 * 3600000); assert.equal(dayChecks, 3, "No timer in the background");
    visibility = "visible"; documentEvents.dispatchEvent(new Event("visibilitychange")); assert.equal(dayChecks, 4);
    stopDay(); mock.timers.tick(48 * 3600000);
    documentEvents.dispatchEvent(new Event("visibilitychange")); assert.equal(dayChecks, 4, "Stopped watcher is silent");
    mock.timers.reset();
  }
  if (originalZone === undefined) delete process.env.TZ; else process.env.TZ = originalZone;

  const page = readFileSync("apps/web/src/app/m/notifications/page.tsx", "utf8");
  const css = readFileSync("apps/web/src/app/m/notifications/page.module.css", "utf8");
  assert.match(page, /useSyncExternalStore\(watchBangkokDay, currentDay, serverDay\)/);
  assert.match(page, /groupNotificationsByDay\(items, today\)/);
  assert.match(page, /\{notificationClock\(row\.changedAt\)\}/);
  assert.doesNotMatch(page, /trackingTime/, "Rows show hour and minute only");
  assert.match(page, /\{row\.itemName && <span className=\{styles\.itemName\}>\{row\.itemName\}<\/span>\}/, "No product-name row when it is empty");
  assert.match(css, /\.itemName \{[^}]*-webkit-line-clamp:2;[^}]*overflow:hidden;/);
  assert.match(css, /\.notification \{[^}]*overflow-wrap:anywhere;/);
  assert.equal(dictionary.th.notificationsToday, "วันนี้"); assert.equal(dictionary.en.notificationsToday, "Today");
  assert.equal(dictionary.th.notificationsYesterday, "เมื่อวาน"); assert.equal(dictionary.en.notificationsYesterday, "Yesterday");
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
  console.log("PASS notifications page: seven accepted/eight rejected steps, safe projection, item name with old/new responses, Bangkok-day groups identical on New York/Shanghai/Bangkok phones, Bangkok midnight rollover, hour-minute time, newest first, parent links, shared status/time, empty, failure/retry, invalid login, late account response, effect lifetime and exact bilingual copy");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
