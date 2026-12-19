/**
 * Double H App 尾货清仓第 77 轮（2026-12-15）尾货推送 —— 不连库的一半（连库的在 test-clearance-push-db.ts）。
 *
 *   P   推送跳转：/m/clearance 下面只许栏目、商品详情、询单对话、账单详情四种；乱写的地址、外部网址不跳；别的 /m 地址照旧
 *   T   推送文字：泰语、英文各一份，固定句子只带品名 / 账单号；上新只在泰国时间 9:00–20:00（8:59 不发、9:00 发、20:00 不发）
 *   W   接线：审核通过记一笔上新（同一个事务）；作废重新上架不记；每分钟扫描最后做推送；即时提醒都在改动提交以后；
 *       客服回复推送、货物状态推送的文件一个字没动
 *   A   账户页第三个开关「上新通知」：说明文字、默认读后台的值（关）、打开 / 关闭只发这一项
 *   B   尾货列表的引导条：能推送且上新关时出现；点打开先问系统再打开开关；系统已拒绝时说明去设置里打开；点关闭以后这台手机不再出现；
 *       浏览器 / 旧版外壳（状态 off）、没登录、开关已开的都不出现
 *   I   新词条泰语、英文都有，不带中文
 *   G   第 102 轮给卖家的推送：文字（泰 / 英、只带品名或条数、不带价格原因）、点开进 /m、收件人只有卖家、分类 chatReply、出错不外抛
 *
 * 页面上的组件用真代码 + 一个很小的假 React（只实现用到的几个 hook，照 test-mobile-*.ts 用假环境跑真代码的做法）。
 *
 * 用法：npm run test:clearance-push
 */
process.env.NODE_ENV = "test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import messages from "../apps/web/src/app/m/messages.json";
import { safePushPath } from "../packages/shared-types/push-path";
import * as cpush from "../apps/api/src/modules/clearance/push";

const read = (p: string) => readFileSync(p, "utf8");
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); } catch (error) { console.log(`  ❌ ${name}`); throw error; }
}
const fnBody = (src: string, name: string) => src.match(new RegExp(`export async function ${name}[\\s\\S]*?\\n\\}`))![0];

/* ─────────── 一个很小的假 React：只够跑这两个组件 ─────────── */
type El = { type: unknown; props: Record<string, any> };
function mount(file: string, exportName: string, props: Record<string, unknown>, modules: Record<string, unknown>, window: Record<string, unknown>) {
  const code = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const slots: any[] = [];
  const deps: any[] = [];
  const cleanups: Array<(() => void) | undefined> = [];
  let idx = 0;
  let effects: Array<() => void> = [];
  let dirty = false;
  const react = {
    useState(init: unknown) {
      const i = idx++;
      if (!(i in slots)) slots[i] = typeof init === "function" ? (init as () => unknown)() : init;
      return [slots[i], (v: unknown) => { const next = typeof v === "function" ? (v as (x: unknown) => unknown)(slots[i]) : v; if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true; } }];
    },
    useRef(init: unknown) { const i = idx++; if (!(i in slots)) slots[i] = { current: init }; return slots[i]; },
    useEffect(fn: () => unknown, d: unknown[]) {
      const i = idx++;
      const prev = deps[i];
      if (!prev || d.length !== prev.length || d.some((x, j) => !Object.is(x, prev[j]))) {
        deps[i] = d;
        effects.push(() => { cleanups[i]?.(); const c = fn(); cleanups[i] = typeof c === "function" ? c as () => void : undefined; });
      }
    },
    useSyncExternalStore(_subscribe: unknown, get: () => unknown) { idx++; return get(); },
  };
  const jsx = (type: unknown, p: Record<string, any> | null) => ({ type, props: p ?? {} });
  const exportsObj: Record<string, any> = {};
  runInNewContext(code, {
    exports: exportsObj, window, Promise, AbortController, setTimeout, clearTimeout,
    require: (id: string) => {
      if (id === "react") return react;
      if (id === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (id.endsWith(".module.css")) return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      if (id in modules) return modules[id];
      throw new Error(`没给这个模块：${id}`);
    },
  });
  let tree: unknown = null;
  const expand = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(expand);
    if (node && typeof node === "object" && "type" in (node as El)) {
      const el = node as El;
      if (typeof el.type === "function") return expand((el.type as (p: unknown) => unknown)(el.props));
      return { type: el.type, props: { ...el.props, children: expand(el.props.children) } };
    }
    return node;
  };
  const render = () => {
    for (let round = 0; round < 30; round++) {
      idx = 0;
      dirty = false;
      tree = expand(exportsObj[exportName](props));
      const run = effects;
      effects = [];
      run.forEach((f) => f());
      if (!dirty && effects.length === 0) return;
    }
    throw new Error("一直在重新渲染");
  };
  render();
  const all = (node: unknown, out: El[] = []): El[] => {
    if (Array.isArray(node)) node.forEach((n) => all(n, out));
    else if (node && typeof node === "object" && "type" in (node as El)) { out.push(node as El); all((node as El).props.children, out); }
    return out;
  };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join("")
    : node && typeof node === "object" && "type" in (node as El) ? text((node as El).props.children)
    : typeof node === "string" || typeof node === "number" ? String(node) : "";
  return {
    get tree() { return tree; }, render, all: () => all(tree), text: () => text(tree),
    async flush() { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); render(); },
  };
}

async function main() {
  console.log("\n【推送跳转】");
  await check("P /m/clearance 下面的四种页面能跳；列表页、多一层、带参数、转义、点段、外部网址都不跳；别的 /m 地址照旧", () => {
    for (const ok of ["/m/clearance", "/m/clearance/products/cmabc123xyz", "/m/clearance/inquiries/cm_1-2", "/m/clearance/bills/cmbill9"]) assert.equal(safePushPath(ok), ok, ok);
    for (const bad of [
      "/m/clearance/", "/m/clearance/inquiries", "/m/clearance/bills", "/m/clearance/products", "/m/clearance/products/a/b", "/m/clearance/products/a/",
      "/m/clearance?tab=1", "/m/clearance/bills/x?y=1", "/m/clearance/products/..", "/m/clearance/products/%41", "/m/clearance/orders/1",
      "/m/clearance/products/" + "a".repeat(65), "/m/clearance/products/a.b", "/m/clearance/products/a~b", "https://evil.com/m/clearance", "//evil.com/m/clearance",
      "javascript:alert(1)", "/m/clearance/products/a#x", "/M/clearance",
    ]) assert.equal(safePushPath(bad), null, bad);
    // 其他规则不变
    for (const ok of ["/m", "/m/messages", "/m/notifications", "/m/orders/DH123", "/m/orders?q=10061&tab=2", "/m/clearancex"]) assert.equal(safePushPath(ok), ok, ok);
    for (const bad of ["/admin", "/m2", "/m/../admin", "/m/orders?next=//evil.com", "/m/a%2fb"]) assert.equal(safePushPath(bad), null, bad);
    // 后台拼出来的地址都合格
    for (const p of [cpush.CLEARANCE_PATH, cpush.clearanceProductPushPath("cm1"), cpush.clearanceInquiryPushPath("cm2"), cpush.clearanceBillPushPath("cm3")]) assert.equal(safePushPath(p), p);
  });

  console.log("\n【推送文字和时间】");
  await check("T 文字：泰语、英文各一份；上新 1 件进详情、多件进栏目；询单进对话、账单进详情", () => {
    assert.deepEqual(cpush.buildNewArrivalPush(3, null), {
      th: { title: "Double H · สินค้าโละสต็อก", body: "สินค้าโละสต็อกมาใหม่ 3 รายการ" }, en: { title: "Double H · Clearance", body: "3 new clearance items" }, path: "/m/clearance",
    });
    assert.deepEqual(cpush.buildNewArrivalPush(1, { id: "p1", name: "กระเป๋า" }), {
      th: { title: "Double H · สินค้าโละสต็อก", body: "สินค้าใหม่: กระเป๋า" }, en: { title: "Double H · Clearance", body: "New arrival: กระเป๋า" }, path: "/m/clearance/products/p1",
    });
    const inq = (k: Parameters<typeof cpush.buildInquiryPush>[0]) => cpush.buildInquiryPush(k, "i1", "ผ้า");
    assert.deepEqual([inq("reply").th.body, inq("reply").en.body], ["ฝ่ายบริการลูกค้าตอบกลับคำขอซื้อของคุณ: ผ้า", "Customer service replied to your inquiry: ผ้า"]);
    assert.deepEqual([inq("remind").th.body, inq("remind").en.body], ["สินค้าที่กันไว้ให้จะหมดเวลาในอีก 2 ชั่วโมง: ผ้า", "Your reserved goods will be released in 2 hours: ผ้า"]);
    assert.deepEqual([inq("expired").th.body, inq("expired").en.body], ["คำขอซื้อหมดเวลาแล้ว: ผ้า", "Your inquiry has expired: ผ้า"]);
    assert.deepEqual([inq("cancelled").th.body, inq("cancelled").en.body], ["คำขอซื้อถูกยกเลิกแล้ว: ผ้า", "Your inquiry was cancelled: ผ้า"]);
    for (const k of ["reply", "remind", "expired", "cancelled"] as const) assert.equal(inq(k).path, "/m/clearance/inquiries/i1");
    const bill = (k: Parameters<typeof cpush.buildBillPush>[0]) => cpush.buildBillPush(k, "b1", "DHC-20261215-001");
    assert.deepEqual([bill("created").th.body, bill("created").en.body], ["ฝ่ายบริการลูกค้าออกบิล DHC-20261215-001 ให้แล้ว กรุณายืนยัน", "Bill DHC-20261215-001 is ready. Please confirm it."]);
    assert.deepEqual([bill("remind").th.body, bill("remind").en.body], ["บิล DHC-20261215-001 จะหมดอายุในอีก 2 ชั่วโมง กรุณายืนยัน", "Bill DHC-20261215-001 expires in 2 hours. Please confirm it."]);
    assert.deepEqual([bill("voided").th.body, bill("voided").en.body], ["บิล DHC-20261215-001 ถูกยกเลิกแล้ว", "Bill DHC-20261215-001 has been voided."]);
    for (const k of ["created", "remind", "voided"] as const) assert.equal(bill(k).path, "/m/clearance/bills/b1");
  });

  await check("T 上新只在泰国时间 9:00–20:00：8:59 不发、9:00 发、19:59 发、20:00 不发、半夜不发；合并等 1 小时；冻结剩 2 小时提醒", () => {
    const at = (hhmm: string) => new Date(new Date(`2031-03-10T${hhmm}:00.000Z`).getTime() - 7 * 3600_000);
    assert.equal(cpush.inNewArrivalHours(at("08:59")), false);
    assert.equal(cpush.inNewArrivalHours(at("09:00")), true);
    assert.equal(cpush.inNewArrivalHours(at("19:59")), true);
    assert.equal(cpush.inNewArrivalHours(at("20:00")), false);
    assert.equal(cpush.inNewArrivalHours(at("00:30")), false);
    assert.equal(cpush.thaiHour(new Date("2031-03-10T02:00:00Z")), 9);
    assert.equal(cpush.NEW_ARRIVAL_MERGE_MS, 3600_000);
    assert.equal(cpush.FREEZE_REMIND_MS, 2 * 3600_000);
  });

  console.log("\n【接线】");
  await check("W 审核通过在同一个事务里记一笔上新；作废重新上架不记；扫描最后做推送；即时提醒都在提交以后；分类和开关", () => {
    const MOD = "apps/api/src/modules/clearance";
    const approve = fnBody(read(`${MOD}/products.ts`), "approveProduct");
    assert.match(approve, /data: \{ status: "listed"[\s\S]*await recordNewArrival\(tx, actor\.companyId, id, now\);\s*\}\);/);
    const bills = read(`${MOD}/bills.ts`);
    assert.doesNotMatch(fnBody(bills, "voidBill"), /recordNewArrival/);
    assert.equal((read(`${MOD}/products.ts`) + bills + read(`${MOD}/inquiries.ts`)).match(/recordNewArrival\(/g)?.length, 1, "只有审核通过记上新");
    const tick = read(`${MOD}/inquiry-expiry.ts`).match(/export async function runInquiryExpiryTick[\s\S]*?\n\}/)![0];
    assert.ok(tick.indexOf("runInquiryExpiryOnce(now)") < tick.indexOf("await runClearancePushOnce(now);"));
    assert.match(fnBody(bills, "createBill"), /\}, \{ timeout: 30000, maxWait: 10000 \}\);\s*\/\/[^\n]*\n\s*notifyBillCreated\(billId\);/);
    assert.match(fnBody(bills, "voidBill"), /if \(outcome && "voided" in outcome\) notifyBillVoided\(id\);/);
    const inq = read(`${MOD}/inquiries.ts`);
    assert.match(fnBody(inq, "cancelInquiry"), /\}\)\.then\(\(item\) => \{\s*\/\/[^\n]*\n\s*notifyInquiryCancelled\(id\);\s*return item;/);
    assert.match(fnBody(inq, "sendInquiryMessage"), /if \(side === "staff"\) notifyInquiryReply\(/);
    const push = read(`${MOD}/push.ts`);
    assert.equal((push.match(/"newArrivals", m\)/g) ?? []).length, 1);
    assert.equal((push.match(/"chatReply", build/g) ?? []).length, 4, "询单、账单的提醒都走客服回复那个开关");
    // 推送里不带消息原文、原因、价格：拼文字的地方只用品名和账单号
    assert.doesNotMatch(push, /closeReason|voidReason|content|unitPriceSatang|totalSatang/);
  });

  await check("W 客服回复推送、货物状态推送、推送开关的后台文件没动行为（文字、地址、60 秒窗口照旧）", async () => {
    const crp = await import("../apps/api/src/modules/push-devices/chat-reply-push");
    assert.deepEqual(crp.buildChatReplyPush(), {
      th: { title: "Double H", body: "ฝ่ายบริการลูกค้าตอบกลับคุณแล้ว" }, en: { title: "Double H", body: "Customer service has replied to you" }, path: "/m/messages",
    });
    assert.equal(crp.CHAT_REPLY_PUSH_WINDOW_MS, 60_000);
    const svc = await import("../apps/api/src/modules/push-devices/service");
    assert.deepEqual(svc.DEFAULT_PUSH_PREFERENCES, { shipmentStatus: true, chatReply: true, newArrivals: false });
    const send = await import("../apps/api/src/modules/push-devices/send");
    assert.equal(send.pushQueueRoom(), send.PUSH_QUEUE_MAX);
  });

  /* ─────────── 第 102 轮：给卖家的推送 ─────────── */
  console.log("\n【给卖家的推送（第 102 轮）】");
  await check("G 文字：五种事件泰语、英文各一份；只带品名或条数，提示去网站「我的尾货」；点开进 App 首页 /m（过 safePushPath）", async () => {
    const sn = await import("../apps/api/src/modules/clearance/seller-notify");
    const title = { th: "Double H · สินค้าโละสต็อก", en: "Double H · Clearance" };
    const site = { th: "เว็บไซต์ › สินค้าโละสต็อกของฉัน", en: "My clearance on the website" };
    const body = (k: Parameters<typeof sn.buildSellerPush>[0], info: { productName?: string; count?: number }) => {
      const m = sn.buildSellerPush(k, info);
      assert.deepEqual([m.th.title, m.en.title], [title.th, title.en]);
      assert.equal(m.path, "/m");
      assert.equal(safePushPath(m.path), "/m");
      return [m.th.body, m.en.body];
    };
    assert.deepEqual(body("product_approved", { productName: "กระเป๋า" }), [`สินค้าของคุณผ่านการตรวจสอบแล้ว: กระเป๋า (ดูได้ที่${site.th})`, `Your item has been approved: กระเป๋า (see ${site.en})`]);
    assert.deepEqual(body("product_rejected", { productName: "กระเป๋า" }), [`สินค้าของคุณถูกส่งกลับ กรุณาแก้ไขที่${site.th}: กระเป๋า`, `Your item was returned. Please edit it in ${site.en}: กระเป๋า`]);
    assert.deepEqual(body("revision_approved", { productName: "ผ้า" }), [`การแก้ไขสินค้าของคุณผ่านการตรวจสอบแล้ว: ผ้า (ดูได้ที่${site.th})`, `Your changes have been approved: ผ้า (see ${site.en})`]);
    assert.deepEqual(body("revision_rejected", { productName: "ผ้า" }), [`การแก้ไขสินค้าของคุณถูกส่งกลับ กรุณาแก้ไขที่${site.th}: ผ้า`, `Your changes were returned. Please edit them in ${site.en}: ผ้า`]);
    assert.deepEqual(body("settlements_created", { count: 3 }), [`มีคำสั่งซื้อสินค้าโละสต็อกของคุณ 3 รายการ (ดูได้ที่${site.th})`, `You have 3 new clearance orders (see ${site.en})`]);
    assert.equal(body("settlements_created", { count: 1 })[1], `You have 1 new clearance order (see ${site.en})`);
    // 不带价格、原因、买家：文字里没有泰铢符号、价格字样
    for (const k of ["product_approved", "product_rejected", "revision_approved", "revision_rejected", "settlements_created"] as const) {
      for (const t of body(k, { productName: "x", count: 2 })) assert.doesNotMatch(t, /฿|บาท|baht|price|ราคา|reason|เหตุผล|buyer|ผู้ซื้อ/i, `${k}: ${t}`);
    }
  });

  await check("G 接线：收件人只有卖家本人、分类 chatReply（客服回复，默认开）、品名现查且核对卖家；不碰退回意见、价格、买家、员工；挂钩都在事务提交以后（S6）", () => {
    const n = read("apps/api/src/modules/clearance/seller-notify.ts");
    assert.match(n, /sender\(\{ companyId: event\.companyId, clientIds: \[event\.sellerId\], category: "chatReply", th: m\.th, en: m\.en, path: m\.path \}\);/);
    assert.equal((n.match(/sender\(\{/g) ?? []).length, 1, "只有一处发送");
    assert.match(n, /select: \{ name: true, companyId: true, sellerId: true \}/, "只查品名和归属");
    assert.match(n, /if \(!p \|\| p\.companyId !== event\.companyId \|\| p\.sellerId !== event\.sellerId\) return;/);
    assert.doesNotMatch(n, /rejectComment|PriceSatang|unitPrice|amountSatang|clientId:|buyer|staffName|reviewedBy/);
    assert.match(n, /let sender: Sender = pushToClients;/);
  });

  await check("G 出错不外抛：发送函数抛错、事件里没有结算记录都不影响调用方；替身收到的收件人 = 卖家、分类 = chatReply", async () => {
    const sn = await import("../apps/api/src/modules/clearance/seller-notify");
    const got: Array<Record<string, any>> = [];
    sn.setSellerPushSenderForTest(((input: Record<string, any>) => { got.push(input); throw new Error("发送炸了"); }) as never);
    try {
      assert.doesNotThrow(() => sn.notifySeller({ kind: "settlements_created", companyId: "co1", sellerId: "SELLER1", settlementIds: ["s1", "s2"] }));
      assert.doesNotThrow(() => sn.notifySeller({ kind: "settlements_created", companyId: "co1", sellerId: "SELLER1", settlementIds: [] }));
      await sn.waitForSellerPushForTest();
      assert.equal(got.length, 1, "没有结算记录的不推");
      assert.deepEqual(got[0].clientIds, ["SELLER1"]);
      assert.equal(got[0].companyId, "co1");
      assert.equal(got[0].category, "chatReply");
      assert.equal(got[0].path, "/m");
      assert.match(got[0].th.body, /มีคำสั่งซื้อสินค้าโละสต็อกของคุณ 2 รายการ/);
      assert.match(got[0].en.body, /You have 2 new clearance orders/);
      assert.ok(sn.__recentSellerEventsForTest().length >= 2, "日志挂钩照旧");
    } finally {
      sn.setSellerPushSenderForTest(null);
    }
  });

  /* ─────────── 页面 ─────────── */
  const t = (language: "th" | "en") => (key: keyof typeof messages.th) => (messages[language] as Record<string, string>)[key];
  const lang = (language: "th" | "en") => ({ useLanguage: () => ({ language, t: t(language) }) });

  console.log("\n【账户页第三个开关】");
  for (const language of ["th", "en"] as const) {
    await check(`A（${language}）通知一栏三个开关；上新通知带说明，默认关（读后台）；打开、关闭只发这一项；原来两个不受影响`, async () => {
      let server = { shipmentStatus: true, chatReply: true, newArrivals: false };
      const saves: Array<[string, boolean]> = [];
      const push = {
        subscribePush: () => () => undefined, getPushSnapshot: () => ({ status: "granted", asking: false, card: false }), getServerPushSnapshot: () => ({ status: "off", asking: false, card: false }),
        enablePush() {}, dismissPushCard() {},
        fetchPushPreferences: async () => ({ ...server }),
        savePushPreference: async (key: string, value: boolean) => { saves.push([key, value]); server = { ...server, [key]: value }; return { ...server }; },
      };
      const ui = mount("apps/web/src/app/m/push-ui.tsx", "PushSettings", {}, { "./push": push, "./language-provider": lang(language) }, {});
      await ui.flush();
      const inputs = ui.all().filter((e) => e.type === "input");
      assert.equal(inputs.length, 3);
      assert.deepEqual(inputs.map((e) => e.props.checked), [true, true, false], "上新默认关");
      const text = ui.text();
      for (const key of ["pushShipmentStatus", "pushChatReply", "pushNewArrivals", "pushNewArrivalsHint"] as const) assert.ok(text.includes(t(language)(key)), key);
      inputs[2].props.onChange({ target: { checked: true } });
      await ui.flush();
      assert.deepEqual(saves, [["newArrivals", true]]);
      assert.deepEqual(ui.all().filter((e) => e.type === "input").map((e) => e.props.checked), [true, true, true]);
      ui.all().filter((e) => e.type === "input")[2].props.onChange({ target: { checked: false } });
      await ui.flush();
      assert.deepEqual(saves, [["newArrivals", true], ["newArrivals", false]]);
      assert.deepEqual(server, { shipmentStatus: true, chatReply: true, newArrivals: false });
    });
  }

  console.log("\n【尾货列表的引导条】");
  type Status = "off" | "prompt" | "granted" | "denied";
  function banner(opts: { status: Status; detecting?: boolean; newArrivals?: boolean; signedIn?: boolean; storage?: Map<string, string>; answer?: Status; language?: "th" | "en" }) {
    let status = opts.status;
    const storage = opts.storage ?? new Map<string, string>();
    const log: string[] = [];
    let server = { shipmentStatus: true, chatReply: true, newArrivals: opts.newArrivals ?? false };
    const push = {
      subscribePush: () => () => undefined,
      getPushSnapshot: () => ({ status, detecting: opts.detecting, asking: false, card: false }),
      getServerPushSnapshot: () => ({ status: "off", asking: false, card: false }),
      fetchPushPreferences: async () => { log.push("fetch"); return { ...server }; },
      requestPushPermission: async () => { log.push("ask"); status = opts.answer ?? "granted"; return status; },
      savePushPreference: async (key: string, value: boolean) => { log.push(`save ${key}=${value}`); server = { ...server, [key]: value }; return { ...server }; },
    };
    const window = { localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); } } };
    const view = mount("apps/web/src/app/m/clearance/new-arrivals-banner.tsx", "NewArrivalsBanner", { signedIn: opts.signedIn ?? true },
      { "../push": push, "../language-provider": lang(opts.language ?? "th") }, window);
    return { view, log, storage, server: () => server };
  }
  const buttons = (v: ReturnType<typeof mount>) => v.all().filter((e) => e.type === "button");

  await check("B 浏览器 / 旧版外壳（状态 off）、没登录、上新已经开着、这台手机关过的：都不出现，也不去问后台（off / 没登录 / 关过时）", async () => {
    for (const opts of [{ status: "off" as const }, { status: "prompt" as const, signedIn: false }, { status: "granted" as const, signedIn: false }]) {
      const b = banner(opts);
      await b.view.flush();
      assert.equal(b.view.tree, null);
      assert.deepEqual(b.log, []);
    }
    const on = banner({ status: "granted", newArrivals: true });
    await on.view.flush();
    assert.equal(on.view.tree, null);
    const closed = banner({ status: "prompt", storage: new Map([["double-h.clearance-new-arrivals-banner", "closed"]]) });
    await closed.view.flush();
    assert.equal(closed.view.tree, null);
    assert.deepEqual(closed.log, []);
  });

  for (const language of ["th", "en"] as const) {
    await check(`B（${language}）能推送、上新关：列表顶部出现「打开上新通知」，有打开和关闭两个按钮`, async () => {
      for (const status of ["prompt", "granted", "denied"] as const) {
        const b = banner({ status, language });
        await b.view.flush();
        assert.ok(b.view.text().includes(t(language)("clearancePushBanner")), status);
        const bs = buttons(b.view);
        assert.equal(bs.length, 2);
        assert.equal(b.view.text().includes(t(language)("pushTurnOn")), true);
        assert.equal(bs[1].props["aria-label"], t(language)("close"));
      }
    });
  }

  await check("B 有缓存时首帧直接展示，刷新到相反偏好只影响下次进入", async () => {
    const key = "double-h.clearance-new-arrivals-on";
    for (const on of [true, false]) {
      const storage = new Map([[key, on ? "1" : "0"]]);
      const b = banner({ status: "denied", storage, newArrivals: !on });
      const checkLayout = (view: typeof b.view, hidden: boolean) => {
        if (hidden) assert.equal(view.tree, null);
        else assert.equal(buttons(view).length, 2);
      };
      checkLayout(b.view, on);
      await b.view.flush();
      assert.deepEqual(b.log, ["fetch"]);
      checkLayout(b.view, on);
      assert.equal(storage.get(key), on ? "0" : "1");
      checkLayout(banner({ status: "off", detecting: true, storage }).view, !on);
    }
    const off = banner({ status: "off" });
    assert.equal(banner({ status: "off", detecting: true, storage: off.storage }).view.tree, null);
    const first = banner({ status: "off", detecting: true });
    assert.ok(first.view.all().some(el => el.props.className === "bannerPending"));
  });

  await check("B 系统还没问过：点打开先走申请权限，同意后把上新开关打开，引导条消失", async () => {
    const b = banner({ status: "prompt", answer: "granted" });
    await b.view.flush();
    buttons(b.view)[0].props.onClick();
    await b.view.flush();
    assert.deepEqual(b.log, ["fetch", "ask", "save newArrivals=true"]);
    assert.equal(b.server().newArrivals, true);
    assert.equal(b.view.tree, null);
  });

  await check("B 系统已允许：点打开直接打开上新开关；问了以后被拒：只说明去设置里打开，不动开关", async () => {
    const g = banner({ status: "granted" });
    await g.view.flush();
    buttons(g.view)[0].props.onClick();
    await g.view.flush();
    assert.deepEqual(g.log, ["fetch", "save newArrivals=true"]);
    assert.equal(g.view.tree, null);
    const refused = banner({ status: "prompt", answer: "denied" });
    await refused.view.flush();
    buttons(refused.view)[0].props.onClick();
    await refused.view.flush();
    assert.deepEqual(refused.log, ["fetch", "ask"]);
    assert.ok(refused.view.text().includes(t("th")("clearancePushDenied")));
  });

  await check("B 系统已经拒绝：点打开不再问系统，显示怎么去手机设置里打开", async () => {
    const d = banner({ status: "denied", language: "en" });
    await d.view.flush();
    buttons(d.view)[0].props.onClick();
    await d.view.flush();
    assert.deepEqual(d.log, ["fetch"]);
    assert.ok(d.view.text().includes(t("en")("clearancePushDenied")));
    assert.equal(d.server().newArrivals, false);
  });

  await check("B 点关闭：马上消失，这台手机记下来，以后不再出现", async () => {
    const storage = new Map<string, string>();
    const b = banner({ status: "prompt", storage });
    await b.view.flush();
    buttons(b.view)[1].props.onClick();
    await b.view.flush();
    assert.equal(b.view.tree, null);
    assert.equal(storage.get("double-h.clearance-new-arrivals-banner"), "closed");
    const again = banner({ status: "granted", storage });
    await again.view.flush();
    assert.equal(again.view.tree, null);
    // 引导条放在列表页商品格子的上面
    assert.match(read("apps/web/src/app/m/clearance/page.tsx"), /<NewArrivalsBanner signedIn=\{signedIn\} \/>\n    <div className=\{s\.grid\}>/);
  });

  console.log("\n【词条】");
  await check("I 新词条泰语、英文都有、不带中文；隐私政策新段落在", () => {
    for (const key of ["pushNewArrivals", "pushNewArrivalsHint", "clearancePushBanner", "clearancePushDenied", "privacyClearanceTitle", "privacyClearance"] as const) {
      for (const language of ["th", "en"] as const) {
        const v = (messages[language] as Record<string, string>)[key];
        assert.ok(v && v.trim(), `${language} ${key}`);
        assert.doesNotMatch(v, /[一-鿿]/, `${language} ${key}`);
      }
      assert.match((messages.th as Record<string, string>)[key], /\p{Script=Thai}/u, key);
    }
    assert.equal(messages.th.pushNewArrivals, "แจ้งเตือนสินค้าใหม่");
    assert.equal(messages.en.pushNewArrivals, "New arrivals");
    assert.equal(messages.en.pushNewArrivalsHint, "Notify me when new clearance items are listed");
    assert.equal(messages.en.clearancePushBanner, "Turn on new arrival alerts to see new stock first");
  });

  await check("docker-compose 把尾货两个设置透传进 api 容器（不透传线上改 .env 不生效）", () => {
    const compose = read("docker-compose.yml");
    assert.ok(compose.includes("      CLEARANCE_PUBLIC_COMPANY_ID: ${CLEARANCE_PUBLIC_COMPANY_ID:-}"), "缺 CLEARANCE_PUBLIC_COMPANY_ID");
    assert.ok(compose.includes("      CLEARANCE_INQUIRY_EXPIRY: ${CLEARANCE_INQUIRY_EXPIRY:-}"), "缺 CLEARANCE_INQUIRY_EXPIRY");
  });

  console.log(`\n通过 ${passed}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
