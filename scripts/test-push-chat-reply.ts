/**
 * Double H App 手机推送：客服回复推送（2026-12-12，手机推送第 54 轮）—— 不连库的那一半。
 * 连库的那一半（真的走一遍员工发消息：谁收到、文字、60 秒一次、不推的几种、出错不拖累、和浏览器通知互不影响）在 test-push-chat-reply-db.ts。
 *
 * 盯：
 *   T1 文字和页面地址：跟任务原文一个字不差；不带任何别的东西；页面地址过得了 safePushPath；源码里没有看不见的字符
 *   T2 60 秒一次：窗口里第 2 到第 N 次不交给发送；59.999 秒还不行、60 秒整可以；按「公司 + 客户」各算各的；钟往回拨不会卡死
 *   T3 同一刻进来的好几次（同步连着调）只算一次；参数不对、取时间出错都不抛、不推
 *   T4 内存不会一直涨：记满了先清过期的
 *   T5 接线：只有 POST /staff/chat/send 调，在 sendMessage 成功之后、在浏览器通知那句之前；客户发送、撤回、cs-chat/push.ts 都没碰它；
 *      这个文件不查库、不 await、不写日志、不取消息内容；测试用的入口正式运行时用不了
 *
 * 用法：npm run test:push-chat-reply
 */
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never?connect_timeout=1";
process.env.NODE_ENV = "test";
for (const n of Object.keys(process.env)) if (n.startsWith("APP_PUSH_")) delete process.env[n];
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  buildChatReplyPush, CHAT_REPLY_PUSH_MEMORY_MAX, CHAT_REPLY_PUSH_WINDOW_MS, chatReplyPushMemorySizeForTest,
  notifyChatReplyPush, resetChatReplyPushForTest, setChatReplyPushClockForTest,
} from "../apps/api/src/modules/push-devices/chat-reply-push";
import { safePushPath } from "../apps/api/src/modules/push-devices/message";

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
/** 去掉注释的源码（注释里会提到不许出现的词） */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
const FILE = "apps/api/src/modules/push-devices/chat-reply-push.ts";

let passed = 0;
let failed = 0;
async function check(label: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`  ✅ ${label}`); }
  catch (e) { failed++; console.log(`  ❌ ${label}\n     ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 10).join("\n     ")}`); }
}

async function main(): Promise<void> {
  // 这里没配推送通道，发送那边什么都不发；T4 一口气调上万次会让它记一堆「排队的太多了」，不看
  console.warn = () => {};
  let now = 1_800_000_000_000;
  setChatReplyPushClockForTest(() => now);
  const fire = (clientId: string, companyId = "c1") => notifyChatReplyPush({ companyId, clientId });

  await check("T1 文字和页面地址跟任务原文一个字不差；只有这几样；源码里没有看不见的字符", () => {
    assert.deepEqual(buildChatReplyPush(), {
      th: { title: "Double H", body: "ฝ่ายบริการลูกค้าตอบกลับคุณแล้ว" },
      en: { title: "Double H", body: "Customer service has replied to you" },
      path: "/m/messages",
    });
    assert.equal(safePushPath(buildChatReplyPush().path), "/m/messages");
    assert.ok(fs.existsSync(path.join(ROOT, "apps/web/src/app/m/messages/page.tsx")), "消息页不在 /m/messages 了");
    // CLAUDE.md 第 48 条：零宽字符、特殊空格、私用区一个都不该有（泰文的声调符号是正常的）
    for (const rel of [FILE, "scripts/test-push-chat-reply.ts", "scripts/test-push-chat-reply-db.ts"]) {
      assert.doesNotMatch(read(rel), /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00A0\u00AD\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF\uE000-\uF8FF]/, rel);
    }
  });

  await check("T2 60 秒一次：窗口里后面的不推；59.999 秒不行、60 秒整可以；公司、客户各算各的；钟往回拨不卡死", () => {
    resetChatReplyPushForTest();
    assert.equal(CHAT_REPLY_PUSH_WINDOW_MS, 60_000);
    assert.equal(fire("A"), true);
    for (let i = 0; i < 4; i++) { now += 1000; assert.equal(fire("A"), false); }
    // 别的客户、别的公司的同名客户不受影响
    assert.equal(fire("B"), true);
    assert.equal(fire("A", "c2"), true);
    now += 60_000 - 4000 - 1;
    assert.equal(fire("A"), false, "59.999 秒就又推了");
    now += 1;
    assert.equal(fire("A"), true, "满 60 秒没推");
    // 窗口从「上一次推」算起，中间没推的那几次不往后顺延
    now += 59_999;
    assert.equal(fire("A"), false);
    now += 1;
    assert.equal(fire("A"), true);
    // 钟往回拨
    now -= 10 * 60_000;
    assert.equal(fire("A"), true);
    assert.equal(fire("A"), false);
  });

  await check("T3 同一刻进来的好几次只算一次；参数不对、取时间出错：不抛、不推", () => {
    resetChatReplyPushForTest();
    assert.deepEqual(Array.from({ length: 10 }, () => fire("C")), [true, ...Array(9).fill(false)]);
    for (const bad of [undefined, null, {}, { companyId: "c1" }, { clientId: "C" }, { companyId: "", clientId: "C" }, { companyId: "c1", clientId: 7 }]) {
      assert.equal(notifyChatReplyPush(bad as any), false);
    }
    setChatReplyPushClockForTest(() => { throw new Error("boom"); });
    assert.equal(fire("D"), false);
    setChatReplyPushClockForTest(() => now);
    assert.equal(fire("D"), true, "出错那一次把名额占掉了");
  });

  await check("T4 内存不会一直涨：记满了先清过期的", () => {
    resetChatReplyPushForTest();
    for (let i = 0; i < CHAT_REPLY_PUSH_MEMORY_MAX; i++) assert.equal(fire(`M${i}`), true);
    assert.equal(chatReplyPushMemorySizeForTest(), CHAT_REPLY_PUSH_MEMORY_MAX);
    // 还在窗口里又来一位新客户：照样推，条数不超过上限
    assert.equal(fire("NEW1"), true);
    assert.ok(chatReplyPushMemorySizeForTest() <= CHAT_REPLY_PUSH_MEMORY_MAX);
    assert.equal(fire("NEW1"), false);
    // 过了窗口：过期的全清掉
    for (let i = 0; i < CHAT_REPLY_PUSH_MEMORY_MAX; i++) fire(`N${i}`);
    now += CHAT_REPLY_PUSH_WINDOW_MS;
    assert.equal(fire("NEW2"), true);
    assert.equal(chatReplyPushMemorySizeForTest(), 1);
    resetChatReplyPushForTest();
  });

  await check("T5 接线：只有员工发消息那一处调；客户发送、撤回、浏览器通知都没碰；不查库、不等、不写日志；测试入口正式运行用不了", () => {
    const routes = code("apps/api/src/modules/cs-chat/routes.ts");
    assert.equal((routes.match(/notifyChatReplyPush\(/g) ?? []).length, 1);
    assert.match(routes, /import \{ notifyChatReplyPush \} from "\.\.\/push-devices\/chat-reply-push";/);
    const at = (needle: string, from = 0) => { const i = routes.indexOf(needle, from); assert.ok(i >= 0, needle); return i; };
    const staffSend = at('app.post("/staff/chat/send"');
    const block = routes.slice(staffSend, at("app.post(", staffSend + 10));
    // 存下来之后才调；在浏览器通知那一句之前（那一句出不出错都轮得到这一条）；返回那两句没动
    assert.match(block, /const \{ msg, preview \} = await sendMessage\(\{[^\n]*\n\s*notifyChatReplyPush\(\{ companyId: auth\.companyId, clientId: found\.clientId \}\);\n\s*notifyChatMessage\(\{ companyId: auth\.companyId, clientId: found\.clientId, fromRole: auth\.role, preview \}\);\n\s*const live = await loadRefLive\(auth\.companyId, found\.clientId, \[msg\]\);\n\s*ok\(res, \{ message: toWireMessage\(msg, auth, live\) \}\);/);
    // 被拒绝的几种都在它前面 return
    for (const early of ['"error" in found', '"error" in parsed', "if (limited)"]) assert.ok(block.indexOf(early) >= 0 && block.indexOf(early) < block.indexOf("notifyChatReplyPush("), early);
    // 浏览器通知那个文件一个字没碰这一套
    assert.doesNotMatch(read("apps/api/src/modules/cs-chat/push.ts"), /chat-reply-push|notifyChatReplyPush|sendPushToClient|push-devices/);
    // 别处没人调
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p); } };
    walk(path.join(ROOT, "apps/api/src"));
    const users = files.filter((f) => /notifyChatReplyPush|chat-reply-push"/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(ROOT, f)).sort();
    assert.deepEqual(users, ["apps/api/src/modules/cs-chat/routes.ts", FILE]);

    const src = code(FILE);
    assert.deepEqual([...src.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]), ["./message", "./send"]);
    assert.doesNotMatch(src, /prisma|await |async |logger|console\.|setTimeout|setInterval/);
    assert.doesNotMatch(src, /content|preview|senderName|staffName|\bname\b|imagePath|refNo|refTitle/);
    assert.equal((src.match(/sendPushToClient\(/g) ?? []).length, 1);
    assert.match(src, /sendPushToClient\(\{ companyId, clientId, category: "chatReply", \.\.\.buildChatReplyPush\(\) \}\);/);
    // 先记下再发，中间没有别的事
    assert.match(src, /lastPushedAt\.set\(key, now\);\n\s*sendPushToClient\(/);
    assert.equal((src.match(/assertPushTestOnly\("/g) ?? []).length, 3);

    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      assert.throws(() => resetChatReplyPushForTest(), /只许在测试里用/);
      assert.throws(() => setChatReplyPushClockForTest(null), /只许在测试里用/);
      assert.throws(() => chatReplyPushMemorySizeForTest(), /只许在测试里用/);
    } finally { process.env.NODE_ENV = saved; }

    // 登记：package.json 两项、CI 两处
    const pkg = JSON.parse(read("package.json")).scripts as Record<string, string>;
    assert.equal(pkg["test:push-chat-reply"], "tsx scripts/test-push-chat-reply.ts");
    assert.equal(pkg["test:push-chat-reply-db"], "tsx scripts/test-push-chat-reply-db.ts");
    const ci = read(".github/workflows/ci.yml");
    assert.match(ci, /run: npm run test:push-chat-reply\n/);
    assert.match(ci, /run: bash \.github\/scripts\/run-db-test\.sh test:push-chat-reply-db\n/);
  });

  setChatReplyPushClockForTest(null);
  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
