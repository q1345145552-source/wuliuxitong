import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { safePushPath } from "../packages/shared-types/push-path";
import { buildNewArrivalPush, claimInquiryReply } from "../apps/api/src/modules/clearance/push";
import { pushTarget, startPush, takePushOpened, PUSH_OPENED } from "../apps/web/src/app/m/push";
import messages from "../apps/web/src/app/m/messages.json";

const root = "/m/sourcing";
for (const suffix of ["", "/products/p-1", "/inquiries/i_2", "/quotes/3"]) {
  const path = root + suffix;
  assert.equal(pushTarget(path), path);
  for (const bad of ["?", "?a=1", "#x", "/", "/..", "%2f", "//x"]) assert.equal(safePushPath(path + bad), null);
}
for (const bad of ["/bills/1", "/find", "/quotes", "/products/中文", "/quotes/" + "a".repeat(65)]) {
  assert.equal(pushTarget(root + bad), null);
}
for (const bad of ["https://example.org/m/sourcing", "//example.org", "/m/sourcing/../account"]) assert.equal(pushTarget(bad), null);
const one = buildNewArrivalPush(1, { id: "p1", name: "เสื้อ" }, 1);
assert.equal(one.path, root + "/products/p1");
for (const name of ["฿50", "20 บาท", "THB", "Exchange rate", "อัตราแลกเปลี่ยน", "汇率"]) {
  const hidden = buildNewArrivalPush(1, { id: "p1", name }, 1);
  assert.equal(hidden.path, one.path);
  assert.ok(!hidden.en.body.includes(name) && !hidden.th.body.includes(name));
}
assert.equal(one.th.body, "สินค้าใหม่: เสื้อ");
assert.equal(one.en.body, "New arrival: เสื้อ");
assert.equal(buildNewArrivalPush(3, null, 3).path, root);
assert.equal(buildNewArrivalPush(3, null, 2).path, "/m");
const history = new Map<string, number>();
const id = { companyId: "co", clientId: "a", inquiryId: "i" };
assert.ok(claimInquiryReply(history, id, 0));
assert.ok(!claimInquiryReply(history, id, 59999));
assert.ok(claimInquiryReply(history, { ...id, inquiryId: "j" }, 59999));
assert.ok(claimInquiryReply(history, id, 60000));
for (const section of ["sourcing", "clearance"]) {
  const page = readFileSync(`apps/web/src/app/m/${section}/page.tsx`, "utf8");
  assert.match(page, /<NewArrivalsBanner signedIn=\{signedIn\} \/>\s*<div className=\{s.grid\}>/);
}
for (const m of [messages.th, messages.en]) assert.ok(m.pushSourcingHint.includes(m.sourcing));
console.log("✓ Sourcing push paths, bilingual arrivals, per-inquiry throttle and shared banner");

// 正在看询价时，收到通知沿用原前台刷新逻辑，只有主动点开才导航。
const callbacks = new Map<string, (payload: unknown) => void>();
const events = new EventTarget();
const data = { category: "chatReply", path: "/m/sourcing/inquiries/i_2" };
let opened = 0;
events.addEventListener(PUSH_OPENED, () => { opened++; });
Object.assign(globalThis, {
  document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
  window: Object.assign(events, { location: { pathname: data.path }, Capacitor: {
    isNativePlatform: () => true, Plugins: {
      DhPush: { isAvailable: async () => ({ available: true, platform: "android" }) },
      PushNotifications: {
        checkPermissions: async () => ({ receive: "granted" }), requestPermissions: async () => ({}), register: async () => {},
        addListener: (name: string, fn: (payload: unknown) => void) => callbacks.set(name, fn),
      },
    },
  } }),
});
startPush();
callbacks.get("pushNotificationReceived")!({ data });
assert.equal(opened, 0);
assert.equal(takePushOpened(), null);
callbacks.get("pushNotificationActionPerformed")!({ notification: { data } });
assert.equal(opened, 1);
assert.equal(takePushOpened(), data.path);
