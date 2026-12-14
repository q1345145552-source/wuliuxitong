/**
 * Double H App 尾货清仓第 72 轮（2026-12-14）询单、冻结、询单对话 —— 不连库的那一半（连库的在 test-clearance-inquiries-db.ts）。
 *
 *   R1 读请求：提交询单的数量只收正整数（0、负数、小数、字符串、超上限都挡）；取消必须写原因；发消息照客服对话的规矩、不能关联运单；客服列表的状态筛选只认几个
 *   R2 数量规矩：不小于起批量、不大于可选数量；可选数量小于起批量时只能等于可选数量；读的时候的状态（到期 = 已超时）、剩余秒数
 *   R3 入口：一共 13 个；客户的只给 client，客服的只给 admin / staff（不要尾货权限）；不放在 /staff/clearance/ 下面；由 registerClearanceRoutes 登记
 *   R4 实时通道：改数据的入口全部归 clearance、客户也收；每分钟扫描自己推、只推给那个客户
 *   R5 迁移 / 设计图 / 体检清单 / 记账号的列 / 操作人字段逐列一致；询单锁 83113 只此一处、登记进 test-lock-order
 *   R6 消息给出去的样子：客户那边没有任何员工名字、账号；后台看得到是谁
 *   R7 并发和排队：提交询单第一句拿商品锁、锁里才数冻结；改状态的先商品锁后询单锁；发消息只拿询单锁；不碰原来的客服对话表
 *   R8 每分钟扫描：main.ts 启动和停机都接上、可以关、出错不往外抛
 *   R9 新文件里没有看不见的字符（CLAUDE.md 第 48 条）
 *
 * 用法：npm run test:clearance-inquiries
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
const MOD = "apps/api/src/modules/clearance";

let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
}

const fn = (src: string, name: string) => {
  const m = src.match(new RegExp(`(?:export )?async function ${name}\\b[\\s\\S]*?\\n\\}`));
  assert.ok(m, `找不到 ${name}`);
  return m[0];
};

async function main(): Promise<void> {
  const inq = await import("../apps/api/src/modules/clearance/inquiries");
  const isErr = (r: unknown) => typeof r === "object" && r !== null && "error" in r;

  await check("R1 提交询单：要商品编号；数量只收正整数（0、负数、小数、字符串、null、超上限都挡）；请求里带的公司 / 客户不进结果", () => {
    assert.deepEqual(inq.parseInquiryCreate({ productId: " p1 ", qty: 300, companyId: "x", clientId: "y" }), { productId: "p1", qty: 300 });
    for (const qty of [0, -1, 1.5, "10", null, undefined, true, 100_000_001, Number.NaN]) {
      assert.ok(isErr(inq.parseInquiryCreate({ productId: "p", qty })), `没挡住 ${String(qty)}`);
    }
    assert.ok(isErr(inq.parseInquiryCreate({ qty: 1 })));
    assert.ok(isErr(inq.parseInquiryCreate({ productId: "x".repeat(65), qty: 1 })));
  });

  await check("R1 取消必须写原因（空格不算、最多 500 字）；发消息：空的、关联运单、假图片、不认的类型都挡，文字 / 图片照客服对话；状态筛选只认 active / all / 六种", () => {
    assert.ok(isErr(inq.parseInquiryCancel({ id: "i" })));
    assert.ok(isErr(inq.parseInquiryCancel({ id: "i", reason: "  " })));
    assert.ok(isErr(inq.parseInquiryCancel({ id: "i", reason: "ก".repeat(501) })));
    assert.ok(isErr(inq.parseInquiryCancel({ reason: "x" })));
    assert.deepEqual(inq.parseInquiryCancel({ id: "i", reason: " ลูกค้าไม่เอา " }), { id: "i", reason: "ลูกค้าไม่เอา" });
    assert.deepEqual(inq.parseInquirySend({ id: "i", content: " hi " }), { id: "i", content: "hi", image: null });
    assert.ok(isErr(inq.parseInquirySend({ id: "i" })));
    assert.ok(isErr(inq.parseInquirySend({ content: "x" })));
    assert.ok(isErr(inq.parseInquirySend({ id: "i", content: "x", ref: { type: "shipment", id: "s" } })));
    assert.ok(isErr(inq.parseInquirySend({ id: "i", content: "ก".repeat(2001) })));
    assert.ok(isErr(inq.parseInquirySend({ id: "i", image: { mime: "image/jpeg", base64: Buffer.from("text").toString("base64") } })));
    assert.ok(isErr(inq.parseInquirySend({ id: "i", image: { mime: "application/pdf", base64: "AAAA" } })));
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]).toString("base64");
    const ok = inq.parseInquirySend({ id: "i", image: { mime: "image/jpeg", base64: jpg } });
    assert.ok(!isErr(ok) && (ok as { image: unknown }).image);
    for (const s of ["active", "all", "open", "following", "billed", "done", "cancelled", "expired"]) assert.ok(!isErr(inq.parseStaffInquiryQuery({ status: s })), s);
    assert.equal((inq.parseStaffInquiryQuery({}) as { status: string }).status, "active");
    assert.ok(isErr(inq.parseStaffInquiryQuery({ status: "paid" })));
    assert.equal((inq.parseStaffInquiryQuery({ pageSize: "999" }) as { pageSize: number }).pageSize, 100);
  });

  await check("R2 数量规矩：起批量 100 可选 1000 → 99 / 1001 拒、100 / 1000 收；起批量 500 可选 300 → 只收 300；可选 0 → 拒", () => {
    assert.equal(inq.checkInquiryQty(99, 100, 1000), "数量不能少于起批量 100");
    assert.equal(inq.checkInquiryQty(1001, 100, 1000), "数量不能超过可选数量 1000");
    assert.equal(inq.checkInquiryQty(100, 100, 1000), null);
    assert.equal(inq.checkInquiryQty(1000, 100, 1000), null);
    assert.equal(inq.checkInquiryQty(300, 500, 300), null);
    assert.equal(inq.checkInquiryQty(200, 500, 300), "剩下的不够起批量，只能一次买走剩下的全部 300");
    assert.equal(inq.checkInquiryQty(500, 500, 300), "剩下的不够起批量，只能一次买走剩下的全部 300");
    assert.equal(inq.checkInquiryQty(1, 1, 0), "这件商品已经没有可选数量了");
    assert.equal(inq.checkInquiryQty(0, 1, 10), "数量必须是正整数");
    assert.equal(inq.checkInquiryQty(1.5, 1, 10), "数量必须是正整数");
  });

  await check("R2 读的时候的状态：进行中、到期时间已过 = 已超时（剩余秒数为空）；没过 = 原状态、剩余秒数向下取整；已结束的原样", () => {
    const now = new Date("2026-12-14T10:00:00Z");
    const at = (ms: number) => new Date(now.getTime() + ms);
    for (const s of ["open", "following", "billed"]) {
      assert.equal(inq.effectiveInquiryStatus({ status: s, frozenUntil: at(0) }, now), "expired", `${s} 正好到期`);
      assert.equal(inq.effectiveInquiryStatus({ status: s, frozenUntil: at(-1) }, now), "expired");
      assert.equal(inq.effectiveInquiryStatus({ status: s, frozenUntil: at(1) }, now), s);
      assert.equal(inq.frozenRemainingSec({ status: s, frozenUntil: at(-1) }, now), null);
    }
    assert.equal(inq.frozenRemainingSec({ status: "open", frozenUntil: at(90_999) }, now), 90);
    for (const s of ["done", "cancelled", "expired"]) {
      assert.equal(inq.effectiveInquiryStatus({ status: s, frozenUntil: at(60_000) }, now), s);
      assert.equal(inq.frozenRemainingSec({ status: s, frozenUntil: at(60_000) }, now), null, `${s} 不该有剩余秒数`);
    }
    assert.equal(inq.INQUIRY_FREEZE_MS, 24 * 3600_000);
    assert.equal(inq.INQUIRY_EXTEND_MS, 24 * 3600_000);
    assert.equal(inq.INQUIRY_URGENT_MS, 2 * 3600_000);
  });

  const routesSrc = code(`${MOD}/inquiry-routes.ts`);
  const endpoints = [...routesSrc.matchAll(/app\.(get|post)\("([^"]+)", async \(req, res\) => \{([\s\S]*?)\n  \}\);/g)].map((m) => ({ method: m[1], path: m[2], body: m[3] }));
  await check("R3 入口一共 14 个：客户 5 个只给 client、客服 9 个只给 admin / staff（不看尾货权限；第 74 轮加了只读的商品详情）；都不在 /staff/clearance/ 下；由 registerClearanceRoutes 登记", () => {
    assert.deepEqual(endpoints.map((e) => `${e.method} ${e.path}`), [
      "post /client/clearance-inquiries/create", "get /client/clearance-inquiries/list", "get /client/clearance-inquiries/messages",
      "post /client/clearance-inquiries/send", "post /client/clearance-inquiries/read",
      "get /staff/clearance-inquiries/list", "get /staff/clearance-inquiries/badge", "get /staff/clearance-inquiries/messages",
      "post /staff/clearance-inquiries/send", "post /staff/clearance-inquiries/read", "post /staff/clearance-inquiries/claim",
      "post /staff/clearance-inquiries/extend", "post /staff/clearance-inquiries/cancel",
      "get /staff/clearance-inquiries/product",
    ]);
    for (const e of endpoints) {
      const want = e.path.startsWith("/client/") ? "clientActor" : "staffActor";
      assert.match(e.body, new RegExp(`^\\s*const actor = ${want}\\(req, res\\);\\s*if \\(!actor\\) return;`), e.path);
      assert.ok(!/loadClearancePermissions|gate\(/.test(e.body), `${e.path} 不该要尾货权限`);
      assert.ok(!e.path.startsWith("/staff/clearance/"), e.path);
    }
    assert.match(routesSrc, /function clientActor[\s\S]{0,120}requireRole\(req, res, \["client"\]\)/);
    assert.match(routesSrc, /function staffActor[\s\S]{0,120}requireRole\(req, res, \["admin", "staff"\]\)/);
    assert.ok(!/req\.body[^;]*companyId|req\.query\.company|clientId: req/.test(routesSrc), "入口看了请求里带的公司 / 客户");
    // 第 73 轮的账单入口接在它后面一起登记
    assert.match(code(`${MOD}/routes.ts`), /registerClearanceInquiryRoutes\(app\);\s*registerClearanceBillRoutes\(app\);\n\}/);
    assert.match(read("apps/api/src/main.ts"), /registerClearanceRoutes\(app\);/);
  });

  await check("R4 实时通道：8 个改数据的入口全部归 clearance、客户也收；扫描超时自己推，只推给那张询单的客户（员工照样收）", async () => {
    const { topicForWrite, CLIENT_TOPICS } = await import("../apps/api/src/modules/realtime/topics");
    const { shouldDeliver } = await import("../apps/api/src/modules/realtime/hub");
    const writes = endpoints.filter((e) => e.method === "post");
    assert.equal(writes.length, 8);
    for (const e of writes) assert.equal(topicForWrite(e.path), "clearance", e.path);
    assert.ok(CLIENT_TOPICS.has("clearance"));
    const src = code(`${MOD}/inquiries.ts`);
    assert.match(src, /realtimeHub\.publish\(\{ companyId, topic: "clearance", actor: \{ userId: "system", role: "admin", agentId: null \}, clientIds \}\)/);
    assert.match(fn(src, "runInquiryExpiryOnce"), /if \(hit\) \{ n\+\+; publishInquiryChange\(hit\.companyId, \[hit\.clientId\]\); \}/);
    const ev = { companyId: "co", topic: "clearance" as const, actor: { userId: "system", role: "admin" as const, agentId: null }, clientIds: ["C1"] };
    assert.equal(shouldDeliver({ userId: "C1", companyId: "co", role: "client", agentId: null }, ev), true);
    assert.equal(shouldDeliver({ userId: "C2", companyId: "co", role: "client", agentId: null }, ev), false);
    assert.equal(shouldDeliver({ userId: "s", companyId: "co", role: "staff", agentId: null }, ev), true);
    assert.equal(shouldDeliver({ userId: "s", companyId: "other", role: "staff", agentId: null }, ev), false);
  });

  await check("R5 迁移 / schema.prisma / 体检清单逐列一致；只建这两张表；体检清单总数改了；记账号的列、操作人字段登记了", () => {
    const sql = read("apps/api/prisma/migrations/20261215_clearance_inquiries/migration.sql");
    const schema = read("apps/api/prisma/schema.prisma");
    const drift = read("scripts/check-schema-drift.sql");
    const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)" \(([\s\S]*?)\n\);/g)];
    assert.deepEqual(tables.map((t) => t[1]), ["clearance_inquiries", "clearance_inquiry_messages"]);
    for (const [, table, body] of tables) {
      const cols = [...body.matchAll(/^\s+"(\w+)" /gm)].map((m) => m[1]);
      assert.deepEqual([...drift.matchAll(new RegExp(`\\('${table}','(\\w+)'\\)`, "g"))].map((m) => m[1]), cols, `${table} 体检清单跟迁移对不上`);
      const end = schema.indexOf(`@@map("${table}")`);
      const model = schema.slice(schema.lastIndexOf("\nmodel ", end), end);
      const mapped = [...model.matchAll(/^\s+(\w+)\s+(String|Int|DateTime|Boolean)\??[^\n]*$/gm)].map((m) => m[0].match(/@map\("(\w+)"\)/)?.[1] ?? m[1]);
      assert.deepEqual(mapped, cols, `${table} 设计图跟迁移对不上`);
    }
    // 第 73 轮又加了三张表，总数往前挪成「加之前共 83 张表 / 987 个字段；…第 72 轮…」
    assert.match(drift, /共 83 张表 \/ 987 个字段[（；]2026-12-14 Double H App 尾货清仓（第 72 轮）加两张表 clearance_inquiries 18 个字段、clearance_inquiry_messages 11 个字段/);
    assert.match(sql, /"status" IN \('open', 'following', 'billed', 'done', 'cancelled', 'expired'\)/);
    assert.match(sql, /"kind" IN \('text', 'bill', 'system'\)/);
    const dirs = fs.readdirSync(path.join(ROOT, "apps/api/prisma/migrations")).sort();
    assert.ok(dirs.indexOf("20261215_clearance_inquiries") > dirs.indexOf("20261214_clearance_products"), "迁移要排在商品表那份后面");
    const refs = read("apps/api/src/modules/admin/user-references.ts");
    for (const [t, c] of [["clearance_inquiries", "client_id"], ["clearance_inquiries", "claimed_by"], ["clearance_inquiries", "cancelled_by"], ["clearance_inquiry_messages", "sender_id"]]) {
      assert.ok(refs.includes(`["${t}", "${c}"]`), `${t}.${c} 没登记`);
    }
    const vis = read("apps/api/src/modules/core/operator-visibility.ts");
    for (const f of ["claimedBy", "cancelledBy", "senderName"]) assert.ok(vis.includes(`"${f}"`), `${f} 没登记`);
  });

  await check("R5 询单锁 83113 全仓只此一处（common.ts）、登记进 test-lock-order；商品锁还是 83111", () => {
    const all: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith(".ts")) all.push(...[...fs.readFileSync(full, "utf8").matchAll(/advisory_xact_lock(?:_shared)?\((\d+)/g)].map((m) => `${m[1]}@${path.relative(ROOT, full)}`));
      }
    };
    walk(path.join(ROOT, "apps/api/src"));
    for (const n of ["83111", "83113"]) assert.deepEqual(all.filter((h) => h.startsWith(`${n}@`)), [`${n}@${MOD}/common.ts`], n);
    assert.match(read("scripts/test-lock-order.ts"), /^\s+lockClearanceInquiry: \["advisory_clearance_inquiry"\],$/m);
  });

  await check("R6 消息给客户的样子：没有任何发送人字段 / 员工名字；系统提示只有事件键；后台看得到是谁（客户是唛头、客服是名字、系统提示是谁做的）", () => {
    const base = { id: "m", billId: null, createdAt: new Date("2026-12-14T10:00:00Z"), imagePath: null };
    const staffText = { ...base, senderId: "u_staff", senderRole: "staff", senderName: "พนักงาน", kind: "text", content: "ราคา" };
    const claimed = { ...base, senderId: "u_staff", senderRole: "staff", senderName: "พนักงาน", kind: "system", content: "claimed" };
    const expired = { ...base, senderId: "system", senderRole: "system", senderName: null, kind: "system", content: "expired" };
    const mine = { ...base, senderId: "C1", senderRole: "client", senderName: null, kind: "text", content: "hi", imagePath: "/images/a.jpg" };
    for (const m of [staffText, claimed, expired, mine]) {
      const c = inq.toClientInquiryMessage(m, "C1");
      assert.deepEqual(Object.keys(c).sort(), ["billId", "content", "createdAt", "event", "id", "imageUrl", "kind", "mine", "side"]);
      assert.ok(!JSON.stringify(c).includes("u_staff") && !JSON.stringify(c).includes("พนักงาน"), JSON.stringify(c));
    }
    assert.deepEqual(inq.toClientInquiryMessage(claimed, "C1"), { id: "m", kind: "system", side: "system", mine: false, content: null, imageUrl: null, billId: null, event: "claimed", createdAt: "2026-12-14T10:00:00.000Z" });
    assert.equal(inq.toClientInquiryMessage(staffText, "C1").side, "cs");
    assert.equal(inq.toClientInquiryMessage(mine, "C1").mine, true);
    assert.equal(inq.toClientInquiryMessage(mine, "C1").imageUrl, "/images/a.jpg");
    assert.equal(inq.toClientInquiryMessage({ ...mine, imagePath: "https://evil/x.jpg" }, "C1").imageUrl, null, "只认本系统的图片地址");
    assert.equal(inq.toStaffInquiryMessage(staffText, "u_other").senderLabel, "พนักงาน");
    assert.equal(inq.toStaffInquiryMessage(staffText, "u_staff").mine, true);
    assert.equal(inq.toStaffInquiryMessage(mine, "u_staff").senderLabel, "C1");
    assert.equal(inq.toStaffInquiryMessage(claimed, "x").senderLabel, "พนักงาน");
    assert.equal(inq.toStaffInquiryMessage(expired, "x").senderLabel, null);
    assert.equal(inq.toStaffInquiryMessage({ ...claimed, senderId: "C1", senderRole: "client", senderName: null, content: "submitted" }, "x").senderLabel, "C1");
    const src = code(`${MOD}/inquiries.ts`);
    assert.ok(!/\.\.\.row\b|\.\.\.r\b|\.\.\.m\b/.test(src.replace(/\.\.\.base\b/g, "")), "不许整行展开");
    const clientItem = src.match(/async function loadClientItems[\s\S]*?\n\}/)![0];
    for (const k of ["claimedBy", "clientMark", "closeReason", "cancelledBy", "handler"]) assert.ok(!clientItem.includes(k), `客户的询单里有 ${k}`);
  });

  await check("R7 排队：提交询单事务第一句拿商品锁、锁里才数冻结和核数量；改状态的先商品锁后询单锁；发消息只拿询单锁；超时在两把锁里重读再改", () => {
    const src = code(`${MOD}/inquiries.ts`);
    const create = fn(src, "createInquiry");
    assert.match(create, /prisma\.\$transaction\(async \(tx: Tx\) => \{\s*await lockClearanceProduct\(tx, input\.productId\);/);
    for (const step of ["expireDueForProduct(", "clearanceProduct.findFirst(", "getFrozenQuantity(", "checkInquiryQty(", "clearanceInquiry.create("]) {
      assert.ok(create.indexOf("lockClearanceProduct(") < create.indexOf(step), step);
    }
    assert.ok(create.indexOf("getFrozenQuantity(") < create.indexOf("clearanceInquiry.create("));
    const mutate = fn(src, "mutateInquiry");
    assert.match(mutate, /await lockClearanceProduct\(tx, head\.productId\);\s*await lockClearanceInquiry\(tx, id\);/);
    for (const name of ["claimInquiry", "extendInquiry", "cancelInquiry"]) assert.match(fn(src, name), /return mutateInquiry\(actor, id, /, name);
    const send = fn(src, "sendInquiryMessage");
    assert.match(send, /prisma\.\$transaction\(async \(tx: Tx\) => \{\s*await lockClearanceInquiry\(tx, input\.id\);/);
    assert.ok(!send.includes("lockClearanceProduct("), "发消息拿着询单锁再去拿商品锁会跟改状态反向");
    const scan = fn(src, "runInquiryExpiryOnce");
    assert.match(scan, /await lockClearanceProduct\(tx, d\.productId\);\s*await lockClearanceInquiry\(tx, d\.id\);\s*return expireInquiryLocked\(tx, d\.id, now\);/);
    assert.match(fn(src, "expireInquiryLocked"), /if \(!row \|\| !ACTIVE\.includes\(row\.status\) \|\| row\.frozenUntil\.getTime\(\) > now\.getTime\(\)\) return null;/);
    // 冻结数量只认进行中、没到期的
    const frozen = code(`${MOD}/products.ts`).match(/export async function getFrozenQuantities[\s\S]*?\n\}/)![0];
    assert.match(frozen, /status: \{ in: \[\.\.\.INQUIRY_ACTIVE_STATUSES\] \}, frozenUntil: \{ gt: now \}/);
    // 原来的客服对话：尾货模块一处都不读写它的表，只借用发消息的校验和限频数字
    for (const f of fs.readdirSync(path.join(ROOT, MOD))) {
      const s = code(`${MOD}/${f}`);
      assert.ok(!/csMessage|csConversation|cs_messages|cs_conversations/.test(s), `${f} 碰了原来的客服对话表`);
    }
    assert.match(src, /import \{ CS_IMAGE_PER_DAY, CS_IMAGE_PER_MINUTE, CS_SEND_PER_MINUTE, parseSendBody \} from "\.\.\/cs-chat\/routes";/);
    // 第 72 轮不发手机推送
    assert.ok(!/push-devices|sendPushToClient/.test(src), "这一轮不该发手机推送");
  });

  await check("R8 每分钟扫描：main.ts 启动、两处停机都接上；CLEARANCE_INQUIRY_EXPIRY=off 能关；扫描出错不往外抛", async () => {
    const main = read("apps/api/src/main.ts");
    assert.match(main, /startInquiryExpiryScheduler\(\);/);
    assert.equal((main.match(/await stopInquiryExpiryScheduler\(\);/g) ?? []).length, 2);
    const exp = await import("../apps/api/src/modules/clearance/inquiry-expiry");
    assert.equal(exp.inquiryExpiryEnabled({ CLEARANCE_INQUIRY_EXPIRY: "off" } as never), false);
    assert.equal(exp.inquiryExpiryEnabled({ CLEARANCE_INQUIRY_EXPIRY: " OFF " } as never), false);
    assert.equal(exp.inquiryExpiryEnabled({} as never), true);
    assert.equal(exp.INQUIRY_EXPIRY_INTERVAL_MS, 60_000);
    const tick = code(`${MOD}/inquiry-expiry.ts`).match(/export async function runInquiryExpiryTick[\s\S]*?\n\}/)![0];
    assert.match(tick, /try \{[\s\S]*\} catch \(e\) \{[\s\S]*return -1;/);
    assert.match(code(`${MOD}/inquiry-expiry.ts`), /if \(stopping \|\| inFlight\) return;/);
  });

  await check("R9 新文件里没有看不见的字符 / 没分配的码位 / 特殊空格（CLAUDE.md 第 48 条）", () => {
    const files = [
      `${MOD}/inquiries.ts`, `${MOD}/inquiry-routes.ts`, `${MOD}/inquiry-expiry.ts`,
      "apps/api/prisma/migrations/20261215_clearance_inquiries/migration.sql",
      "scripts/test-clearance-inquiries.ts", "scripts/test-clearance-inquiries-db.ts",
    ];
    for (const f of files) {
      const bad = [...read(f)].filter((ch) => /[\p{Cf}\p{Cn}\p{Co}\u00a0\u2000-\u200b\u3000]/u.test(ch) || (/\p{Cc}/u.test(ch) && ch !== "\n"));
      assert.deepEqual(bad.map((c) => c.codePointAt(0)!.toString(16)), [], f);
    }
  });

  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
