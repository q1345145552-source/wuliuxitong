import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as customer from "../apps/web/src/app/m/customer-session";
import * as data from "../apps/web/src/app/m/notifications-data";
import * as read from "../apps/web/src/app/m/notification-read";
import { watchChatForeground } from "../apps/web/src/app/m/chat";
import type { NotificationSnapshot } from "../apps/web/src/app/m/notification-store";

async function main() {
  const events = new EventTarget(), documentEvents = new EventTarget();
  const values = new Map<string, string>();
  let visibility = "visible", blocked = false;
  let native!: (state: { isActive: boolean }) => void;
  let removed = 0;
  Object.assign(globalThis, {
    window: {
      location: new URL("http://localhost/m"),
      localStorage: {
        getItem(key: string) { if (blocked && key.startsWith("double-h.notifications")) throw new Error("denied"); return values.get(key) ?? null; },
        setItem(key: string, value: string) { if (blocked && key.startsWith("double-h.notifications")) throw new Error("denied"); values.set(key, value); },
        removeItem(key: string) { if (blocked && key.startsWith("double-h.notifications")) throw new Error("denied"); values.delete(key); },
        key: (i: number) => [...values.keys()][i], get length() { return values.size; },
      },
      addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
      Capacitor: { isNativePlatform: () => true, Plugins: { App: { addListener: async (_: string, cb: typeof native) => {
        native = cb; return { remove: async () => { removed++; } };
      } } } },
    },
    document: { get visibilityState() { return visibility; }, addEventListener: documentEvents.addEventListener.bind(documentEvents), removeEventListener: documentEvents.removeEventListener.bind(documentEvents) },
  });
  const login = (userId = "one", companyId = "co") => customer.saveCustomerSession({ userId, companyId, token: `${userId}-${companyId}`, role: "client" });
  login();
  let requests = 0, offline = false, hold = false;
  const pending: Array<() => void> = [];
  const row = (id: number): data.MobileNotification => ({ id: String(id), trackingNo: `DEMO${id}`, parentTrackingNo: null, status: id === 2 ? "inVietnam" : id === 3 ? "customsCleared" : "outForDelivery", itemName: id % 2 ? `item ${id}` : null, changedAt: new Date(1700000000000 + id * 1000).toISOString() });
  let items = [row(1)];
  globalThis.fetch = async (input, init) => {
    assert.equal(new URL(String(input)).pathname, "/client/notifications");
    requests++; assert.ok(init?.signal);
    const batch = [...items];
    if (hold) await new Promise<void>(resolve => pending.push(resolve));
    if (offline) throw new TypeError("offline");
    return Response.json({ code: "OK", data: { items: batch } });
  };
  const ticks = new Set<() => void>();
  const exports: any = {};
  const source = ts.transpileModule(readFileSync("apps/web/src/app/m/notification-store.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  runInNewContext(source, { exports, window, AbortController,
    setInterval: (cb: () => void, ms: number) => { assert.ok(ms <= 30000); ticks.add(cb); return cb; },
    clearInterval: (cb: () => void) => ticks.delete(cb),
    require(name: string) { return name === "./chat" ? { watchChatForeground } : name === "./customer-session" ? customer : name === "./notifications-data" ? data : name === "./notification-read" ? read : assert.fail(name); },
  });
  const store: { start: () => () => void; getSnapshot: () => NotificationSnapshot; retry: () => void; markSeen: (rows: data.MobileNotification[]) => void } = exports.createNotificationStore();
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
  const tick = async () => { ticks.forEach(cb => cb()); await settle(); };
  const stop = store.start(); await settle();
  assert.equal(store.getSnapshot().count, 0, "First use silently baselines existing notifications");
  assert.equal(read.readNotificationSeen(customer.readCustomerSession()!), Date.parse(row(1).changedAt));
  items = [row(2), row(1)]; await tick(); assert.equal(store.getSnapshot().count, 1);
  items = [row(3), ...items]; await tick(); assert.equal(store.getSnapshot().count, 2);
  assert.deepEqual(store.getSnapshot().items!.slice(0, 2).map(row => row.status), ["customsCleared", "inVietnam"]);
  // 非通知步骤即使误入响应，也不能变成新通知或破坏已有列表。
  const accepted = items;
  const acceptedSnapshot = store.getSnapshot();
  for (const status of ["loaded", "atPortCN", "exportCleared", "laosCleared", "unloading", "customsInspectCN", "borderDelay", "customsTH"]) {
    items = [{ ...row(4), status }, ...accepted]; await tick();
    assert.equal(store.getSnapshot(), acceptedSnapshot);
  }
  items = accepted;

  // Execute the actual notification page. Effects run after its JSX was returned.
  const pageSource = ts.transpileModule(readFileSync("apps/web/src/app/m/notifications/page.tsx", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  function openPage() {
    const cutoff = { current: null };
    const effects: Array<() => void> = [];
    const page: any = {};
    const jsx = (type: unknown, props: unknown) => ({ type, props });
    runInNewContext(pageSource, { exports: page, require(name: string) {
      if (name === "react") return { useRef: () => cutoff, useEffect: (cb: () => void) => effects.push(cb), useSyncExternalStore: (_: unknown, get: () => string) => get() };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "../notification-provider") return { useNotifications: () => ({ ...store.getSnapshot(), markSeen: store.markSeen, retry: store.retry }) };
      if (name === "../language-provider") return { useLanguage: () => ({ t: (key: string) => key, language: "en" }) };
      if (name === "../notifications-data") return data;
      if (name === "../tracking-data") return { trackingStatus: (s: string) => s, trackingTime: (s: string) => s };
      // Class names resolve to their own name, through the default import the page uses.
      if (name.endsWith(".css")) { const css: object = new Proxy({}, { get: (_, prop) => prop === "__esModule" ? true : prop === "default" ? css : prop }); return css; }
      return {};
    } });
    function render() {
      const tree = page.default();
      const found: any[] = [];
      const walk = (node: any) => { if (!node || typeof node !== "object") return; if (Array.isArray(node)) { node.forEach(walk); return; } if (node.type === "i") found.push(node); walk(node.props?.children); };
      walk(tree); effects.splice(0).forEach(cb => cb()); return found.length;
    }
    /** Every element of the rendered page, for layout assertions. */
    function nodes() {
      const all: any[] = [];
      const walk = (node: any) => { if (!node || typeof node !== "object") return; if (Array.isArray(node)) { node.forEach(walk); return; } all.push(node); walk(node.props?.children); };
      walk(page.default()); effects.splice(0);
      return all;
    }
    return { render, nodes };
  }
  const page = openPage(); assert.equal(page.render(), 2); assert.equal(store.getSnapshot().count, 0);
  assert.equal(page.render(), 2, "Dots survive acknowledgement in the current visit");
  assert.equal(openPage().render(), 0, "A new visit has no old unread dots");
  items = [row(4), ...items]; await tick(); assert.equal(store.getSnapshot().items![0].id, "4");
  page.render(); assert.equal(store.getSnapshot().count, 0, "Displayed incoming rows are acknowledged");
  const countBefore = requests;
  for (let i = 0; i < 20; i++) { window.location.pathname = ["/m", "/m/messages", "/m/notifications", "/m/account"][i % 4]; }
  assert.equal(requests, countBefore); assert.equal(ticks.size, 1);
  hold = true; ticks.forEach(cb => cb()); ticks.forEach(cb => cb()); store.retry();
  assert.equal(requests, countBefore + 1, "One in-flight request, no polling pileup");
  native({ isActive: false }); assert.equal(ticks.size, 0);
  pending.splice(0).forEach(cb => cb()); hold = false; await settle();
  const beforeResume = requests; native({ isActive: true }); await settle(); assert.equal(requests, beforeResume + 1);
  visibility = "hidden"; documentEvents.dispatchEvent(new Event("visibilitychange")); assert.equal(ticks.size, 0);
  const beforeBackground = requests; await tick(); assert.equal(requests, beforeBackground);
  items = [row(5), ...items]; visibility = "visible"; documentEvents.dispatchEvent(new Event("visibilitychange")); await settle();
  assert.equal(store.getSnapshot().count, 1);
  const stable = store.getSnapshot(); offline = true; await tick(); await tick(); assert.equal(store.getSnapshot(), stable);
  assert.ok(customer.readCustomerSession(), "Outage does not log out");
  offline = false; items = [row(6), ...items]; await tick(); assert.equal(store.getSnapshot().count, 2);
  // An unrelated chat event cannot change notification state or start a request.
  const chatBefore = requests; events.dispatchEvent(new Event("double-h:chat-unread-changed")); assert.equal(requests, chatBefore);
  hold = true; ticks.forEach(cb => cb());
  customer.clearCustomerSession(); assert.equal(store.getSnapshot().items, null); assert.equal(store.getSnapshot().count, 0);
  assert.equal([...values.keys()].filter(key => key.startsWith("double-h.notifications")).length, 0);
  login("two"); items = []; pending.splice(0).forEach(cb => cb()); hold = false; await settle();
  await tick(); assert.equal(store.getSnapshot().count, 0); assert.deepEqual(store.getSnapshot().items, []);
  customer.clearCustomerSession(); items = [row(6), row(5)]; login(); await settle(); assert.equal(store.getSnapshot().count, 0);
  assert.equal(openPage().render(), 0);
  customer.clearCustomerSession(); blocked = true; login(); await settle(); items = [row(7), ...items]; await tick();
  assert.equal(store.getSnapshot().count, 0); assert.equal(openPage().render(), 0, "Storage denied behaves as first use");
  blocked = false; store.markSeen(store.getSnapshot().items!);
  // 品名和日期分组：真跑页面，今天 / 昨天 / 更早各一组；有品名才有那一行；每条只显示几点几分。
  // 按曼谷时间：曼谷今天零点（曼谷固定比 UTC 快 7 小时），和跑测试的机器时区无关。
  const bangkokMidnight = Math.floor((Date.now() + 7 * 3600000) / 86400000) * 86400000 - 7 * 3600000;
  const dated = (id: string, daysAgo: number, minute: number, itemName: string | null): data.MobileNotification =>
    ({ id, trackingNo: `DEMO-${id}`, parentTrackingNo: null, status: "departed", itemName, changedAt: new Date(bangkokMidnight - daysAgo * 86400000 + minute * 60000).toISOString() });
  items = [dated("a", 0, 1, "shoes / bags"), dated("b", 0, 0, null), dated("c", 0, -1, "x".repeat(200)), dated("d", 9, 720, null)];
  await tick();
  const rendered = openPage().nodes();
  const text = (node: any): string => typeof node === "string" ? node : Array.isArray(node) ? node.map(text).join("") : node && typeof node === "object" ? text(node.props?.children) : "";
  const titles = rendered.filter(node => node.type === "h3").map(text);
  assert.deepEqual(titles.slice(0, 2), ["notificationsToday", "notificationsYesterday"]);
  assert.equal(titles.length, 3); assert.match(titles[2], /^\d{1,2} [A-Z][a-z]{2} \d{4}$/);
  assert.deepEqual(rendered.filter(node => node.type === "time").map(text), ["00:01", "00:00", "23:59", "12:00"]);
  assert.deepEqual(rendered.filter(node => node.type === "strong").map(text), ["DEMO-a", "DEMO-b", "DEMO-c", "DEMO-d"]);
  assert.deepEqual(rendered.filter(node => node.props?.className === "itemName").map(text), ["shoes / bags", "x".repeat(200)], "Rows without a product name have no name line");
  assert.equal(rendered.filter(node => node.props?.className === "group").length, 3);
  assert.equal(rendered.filter(node => node.type === "li").length, 4);
  items = Array.from({ length: 100 }, (_, i) => row(100 + i)); await tick();
  assert.equal(store.getSnapshot().count, 100); assert.equal(exports.notificationBadge(100), "99+"); assert.equal(exports.notificationBadge(99), "99");
  stop(); await settle(); assert.equal(ticks.size, 0); assert.equal(removed, 1);
  const stopped = requests; events.dispatchEvent(new Event(customer.MOBILE_CUSTOMER_CHANGED)); documentEvents.dispatchEvent(new Event("visibilitychange")); await tick(); assert.equal(requests, stopped);
  console.log("PASS notification unread: item names and day groups rendered, first use, Vietnam/clearance 1→2 and excluded steps, visit dots/read/revisit, live list/read, single flight, 20 route changes, native/browser background/resume, outage/recovery, independent chat, logout/account race/relogin, denied storage, 100/99+, full cleanup");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
