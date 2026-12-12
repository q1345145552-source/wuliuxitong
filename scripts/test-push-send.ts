/**
 * Double H App 手机推送：接通谷歌和苹果的推送通道（2026-12-12，手机推送第 52 轮）—— 不连库的那一半。
 * 连库的（取手机清单、未读数字、删作废的登记、并发上限、全链路）在 test-push-send-db.ts。
 *
 * 没有真钥匙、不许往真的谷歌 / 苹果发请求：钥匙现场生成（只在内存里），两家的服务用本机假服务顶替（push-test-fakes.ts）。
 * 真发送的那段代码（签令牌、换令牌、请求、解析回话）在这里原样跑，只是地址被换成了本机。
 *
 *   C1 配置：两家都没配 = 都不开，说得出缺哪一项；只配一家只开一家；填错的（乱码、钥匙种类不对、太短的 RSA、编号不对、环境不认识）都不开；
 *      「缺什么」和启动日志里只有配置项的名字，没有钥匙内容
 *   P1 页面地址：只许 /m 下面的站内路径；外部网址、两个斜杠开头、反斜杠、往上跳、转义过的斜杠、不在 /m 下的一律不要
 *   P2 选语言和截短：en 用英文、其余用泰语、缺一种用另一种；截短不劈表情、不拆泰文的声调；截完没有乱码
 *   P3 两家的正文长什么样；标题正文再长、推送地址再长、全是引号，都不超过 4096 字节
 *   G1 谷歌令牌：签出来的短期令牌能用公钥验签，头和内容符合文档；换令牌的请求符合文档；同时发 5 条只换一次；快过期才再换
 *   G2 谷歌发送：路径、头、正文符合文档；泰文和表情原样到达
 *   G3 谷歌回话：只有 UNREGISTERED 算地址作废；光 404、INVALID_ARGUMENT、发送方不符、限速、服务器错误、乱回、超时、连不上、跳转都不算，且只请求一次
 *   G4 谷歌令牌服务出问题：被拒 / 超时都只记原因，30 秒内不再去换；访问令牌被拒（401）下一条重新换
 *   A1 苹果令牌：能用公钥验签（ES256，64 字节签名），头和内容符合文档；50 分钟内复用同一个
 *   A2 苹果发送：HTTP/2，方法、路径、头、正文符合文档；连接复用；对方一次只许一条流时 5 条照样发完
 *   A3 苹果回话：只有 410 算地址作废（带上对方说的作废时刻）；400 BadDeviceToken、403、429、500、503、乱回、超时、连不上都不算，且只请求一次
 *   A4 苹果：令牌过期的回话要这个令牌用满 20 分钟才换；对方说要关连接（GOAWAY）后换一条新连接；不是十六进制的地址根本不发
 *   S1 两家都没配置时调用发推送：不报错、不碰库、不发；参数不对只记日志
 *   W1 真实地址写死、只有测试能换：正式运行时那几个「只给测试用」的开关一调就报错；只许换成本机地址；源码里没有别处调它们
 *   W2 接线：启动时记通道状态；六个配置项容器清单透传了、两份配置示例里都有；这一轮没有任何业务动作调发推送；浏览器系统通知没被动
 *
 * 用法：npm run test:push-send
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { makeFakeApnsKey, makeFakeServiceAccount, readJwt, startFakeApns, startFakeGoogle, type Reply } from "./push-test-fakes";

// 这一项不许碰库：连接地址指到一个连不上的地方，谁去查库谁就报错
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never?connect_timeout=1";
process.env.NODE_ENV = "test";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
/** 去掉注释以后的代码 */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 8).join("\n   ")}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const ENV_NAMES = [
  "APP_PUSH_FCM_SERVICE_ACCOUNT_B64", "APP_PUSH_APNS_TEAM_ID", "APP_PUSH_APNS_KEY_ID",
  "APP_PUSH_APNS_PRIVATE_KEY_B64", "APP_PUSH_APNS_BUNDLE_ID", "APP_PUSH_APNS_ENVIRONMENT",
];
// 零宽连接符（把几个表情粘成一个）用码位拼出来，源码里不留看不见的字符
const ZWJ = String.fromCodePoint(0x200d);
const FAMILY = ["👨", "👩", "👧", "👦"].join(ZWJ);

async function main(): Promise<void> {
  for (const n of ENV_NAMES) delete process.env[n];
  const cfg = await import("../apps/api/src/modules/push-devices/config");
  const msg = await import("../apps/api/src/modules/push-devices/message");
  const fcm = await import("../apps/api/src/modules/push-devices/fcm");
  const apns = await import("../apps/api/src/modules/push-devices/apns");
  const send = await import("../apps/api/src/modules/push-devices/send");

  const account = makeFakeServiceAccount();
  const apnsKey = makeFakeApnsKey();
  const APNS_ENV = {
    APP_PUSH_APNS_TEAM_ID: "QGT4FY4CN3", APP_PUSH_APNS_KEY_ID: "ABC123DEFG", APP_PUSH_APNS_PRIVATE_KEY_B64: apnsKey.b64,
    APP_PUSH_APNS_BUNDLE_ID: "com.doubleh.logistics.dev", APP_PUSH_APNS_ENVIRONMENT: "development",
  };
  const FCM_ENV = { APP_PUSH_FCM_SERVICE_ACCOUNT_B64: account.b64 };
  /** 钥匙内容里随便哪一段都不许出现在给人看的文字里 */
  const secretPieces = [
    account.b64.slice(0, 40), account.b64.slice(200, 240), apnsKey.b64.slice(0, 40), apnsKey.b64.slice(60, 100),
    account.privatePem.split("\n")[1].slice(0, 30), apnsKey.privatePem.split("\n")[1].slice(0, 30),
  ];
  const noSecrets = (text: string, what: string) => { for (const p of secretPieces) assert.ok(!text.includes(p), `${what} 里带出了钥匙内容`); };

  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  const captureLogs = () => { for (const level of ["debug", "info", "warn", "error"] as const) console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); }; };
  const releaseLogs = () => { Object.assign(console, origConsole); };

  /* ==================== 配置 ==================== */
  await check("C1 配置：都没配都不开并说出缺哪项；只配一家只开一家；填错的都不开；原因和启动日志里没有钥匙内容", () => {
    const none = cfg.readPushChannels({});
    assert.equal(none.fcm.config, null);
    assert.equal(none.apns.config, null);
    assert.equal(none.fcm.problem, "缺 APP_PUSH_FCM_SERVICE_ACCOUNT_B64");
    assert.equal(none.apns.problem, "缺 APP_PUSH_APNS_TEAM_ID、APP_PUSH_APNS_KEY_ID、APP_PUSH_APNS_PRIVATE_KEY_B64、APP_PUSH_APNS_BUNDLE_ID、APP_PUSH_APNS_ENVIRONMENT");
    assert.deepEqual([...cfg.PUSH_ENV_NAMES], ENV_NAMES);

    const onlyFcm = cfg.readPushChannels({ ...FCM_ENV });
    assert.ok(onlyFcm.fcm.config && !onlyFcm.apns.config);
    assert.deepEqual([onlyFcm.fcm.config.projectId, onlyFcm.fcm.config.clientEmail, onlyFcm.fcm.config.privateKeyId], ["doubleh-test-push", account.clientEmail, account.keyId]);
    const onlyApns = cfg.readPushChannels({ ...APNS_ENV });
    assert.ok(!onlyApns.fcm.config && onlyApns.apns.config);
    assert.deepEqual([onlyApns.apns.config.teamId, onlyApns.apns.config.keyId, onlyApns.apns.config.bundleId, onlyApns.apns.config.environment], ["QGT4FY4CN3", "ABC123DEFG", "com.doubleh.logistics.dev", "development"]);
    const both = cfg.readPushChannels({ ...FCM_ENV, ...APNS_ENV, APP_PUSH_APNS_ENVIRONMENT: " Production ", APP_PUSH_APNS_BUNDLE_ID: "com.doubleh.logistics" });
    assert.ok(both.fcm.config && both.apns.config);
    assert.deepEqual([both.apns.config.environment, both.apns.config.bundleId], ["production", "com.doubleh.logistics"]);
    // 配置原文没变：返回同一份（令牌缓存靠它认）
    const env1 = { ...FCM_ENV, ...APNS_ENV };
    assert.equal(cfg.readPushChannels(env1), cfg.readPushChannels({ ...env1 }));
    // 直接贴原文也认（少踩坑）：json 原文、换行写成 \n 的钥匙原文
    const rawJson = Buffer.from(account.b64, "base64").toString("utf8");
    assert.ok(cfg.readFcmChannel({ APP_PUSH_FCM_SERVICE_ACCOUNT_B64: rawJson }).config);
    assert.ok(cfg.readApnsChannel({ ...APNS_ENV, APP_PUSH_APNS_PRIVATE_KEY_B64: apnsKey.privatePem.trim().replace(/\n/g, "\\n") }).config);

    // 缺哪项说哪项
    for (const name of Object.keys(APNS_ENV)) {
      const r = cfg.readApnsChannel({ ...APNS_ENV, [name]: "  " });
      assert.equal(r.config, null);
      assert.equal(r.problem, `缺 ${name}`);
    }
    // 填错的都不开
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const weakRsa = generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const p384 = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const b64 = (s: string) => Buffer.from(s).toString("base64");
    const sa = (patch: Record<string, unknown>) => b64(JSON.stringify({ ...JSON.parse(rawJson), ...patch }));
    const badFcm = [
      "不是base64的中文", "!!!!", b64("not json"), b64("[1,2]"), b64("null"), sa({ project_id: "" }), sa({ project_id: "Bad_Project/../x" }),
      sa({ project_id: "ab" }), sa({ client_email: "" }), sa({ client_email: "no-at-sign" }), sa({ client_email: "a@b.c\r\nx: y" }),
      sa({ private_key: "" }), sa({ private_key: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n" }),
      sa({ private_key: apnsKey.privatePem }), sa({ private_key: weakRsa }), sa({ private_key: 12345 }),
    ];
    for (const v of badFcm) {
      const r = cfg.readFcmChannel({ APP_PUSH_FCM_SERVICE_ACCOUNT_B64: v });
      assert.equal(r.config, null, `没拒绝：${v.slice(0, 30)}`);
      assert.ok(r.problem && r.problem.includes("APP_PUSH_FCM_SERVICE_ACCOUNT_B64"));
      noSecrets(r.problem, "谷歌的原因");
      assert.ok(!r.problem.includes(weakRsa.split("\n")[1].slice(0, 20)));
    }
    const badApns: Array<Record<string, string>> = [
      { APP_PUSH_APNS_TEAM_ID: "short" }, { APP_PUSH_APNS_TEAM_ID: "qgt4fy4cn3" }, { APP_PUSH_APNS_TEAM_ID: "QGT4FY4CN3X" },
      { APP_PUSH_APNS_KEY_ID: "ABC-123DEF" }, { APP_PUSH_APNS_KEY_ID: "ABC123DEF" },
      { APP_PUSH_APNS_BUNDLE_ID: "com.doubleh logistics" }, { APP_PUSH_APNS_BUNDLE_ID: "com.doubleh/../x" }, { APP_PUSH_APNS_BUNDLE_ID: ".com" },
      { APP_PUSH_APNS_ENVIRONMENT: "prod" }, { APP_PUSH_APNS_ENVIRONMENT: "sandbox" }, { APP_PUSH_APNS_ENVIRONMENT: "true" },
      { APP_PUSH_APNS_PRIVATE_KEY_B64: "乱码" }, { APP_PUSH_APNS_PRIVATE_KEY_B64: b64("hello") }, { APP_PUSH_APNS_PRIVATE_KEY_B64: b64(rsa) },
      { APP_PUSH_APNS_PRIVATE_KEY_B64: b64(p384) },
    ];
    for (const patch of badApns) {
      const r = cfg.readApnsChannel({ ...APNS_ENV, ...patch });
      assert.equal(r.config, null, `没拒绝：${JSON.stringify(patch).slice(0, 60)}`);
      assert.ok(r.problem && r.problem.includes(Object.keys(patch)[0]), `原因没说是哪一项：${r.problem}`);
      noSecrets(r.problem, "苹果的原因");
    }

    // 启动日志：两家各一句；没开的说缺什么，开了的说发到哪；全程没有钥匙内容
    captureLogs();
    try {
      cfg.logPushChannelStatus({});
      cfg.logPushChannelStatus({ ...FCM_ENV });
      cfg.logPushChannelStatus({ ...FCM_ENV, ...APNS_ENV });
      cfg.logPushChannelStatus({ APP_PUSH_FCM_SERVICE_ACCOUNT_B64: badFcm[12], ...APNS_ENV, APP_PUSH_APNS_PRIVATE_KEY_B64: b64(rsa) });
    } finally { releaseLogs(); }
    assert.equal(logLines.length, 8);
    assert.match(logLines[0], /\[WARN\] 手机推送：谷歌通道（安卓）没开，安卓手机不发推送 —— 缺 APP_PUSH_FCM_SERVICE_ACCOUNT_B64/);
    assert.match(logLines[1], /\[WARN\] 手机推送：苹果通道没开，苹果手机不发推送 —— 缺 APP_PUSH_APNS_TEAM_ID、APP_PUSH_APNS_KEY_ID、/);
    assert.match(logLines[2], /\[INFO\] 手机推送：谷歌通道（安卓）已开 .*"projectId":"doubleh-test-push"/);
    assert.match(logLines[3], /苹果通道没开/);
    assert.match(logLines[5], /\[INFO\] 手机推送：苹果通道已开 .*"environment":"测试环境","bundleId":"com\.doubleh\.logistics\.dev"/);
    assert.match(logLines[6], /谷歌通道（安卓）没开.*private_key 没有或读不出来/);
    assert.match(logLines[7], /苹果通道没开.*APP_PUSH_APNS_PRIVATE_KEY_B64 读不出来/);
    noSecrets(logLines.join("\n"), "启动日志");
    assert.ok(!logLines.join("\n").includes(account.clientEmail));
    logLines.length = 0;
  });

  /* ==================== 页面地址、文字、正文 ==================== */
  await check("P1 页面地址：只许 /m 下面的站内路径，别的一律不要", () => {
    for (const ok of ["/m", "/m/", "/m/orders", "/m/orders/DHQAC10061-1", "/m/orders?q=SF123&tab=2", "/m/chat", "/m/notifications", "/m/a_b/c.d~e", "/m?x=1", "/m/orders/%E0%B8%81"]) {
      assert.equal(msg.safePushPath(ok), ok, `${ok} 应该合格`);
    }
    const bad: unknown[] = [
      "https://evil.example.com/m", "http://evil.example.com", "//evil.example.com/m", "//m", "/\\evil.example.com", "\\\\evil.example.com", "/m\\..\\admin",
      "javascript:alert(1)", "data:text/html,x", "evil.example.com/m", "m/orders", "/", "", " /m", "/m ", "/m/orders\n", "/m/or ders",
      "/admin", "/admin/m", "/client/chat", "/staff", "/mx", "/m2", "/M", "/m.evil", "/m@evil.example.com", "/m:8080",
      "/m/../admin", "/m/..", "/m/./x", "/m/a/../../admin", "/m//evil.example.com", "/m/a//b", "/m/%2e%2e/admin", "/m/%2E%2E%2Fadmin", "/m/%2fevil", "/m/%5cevil",
      "/m/%252e%252e", "/m/%00", "/m/%zz", "/m/%", "/m/orders#frag", "/m#//evil.example.com", "/m/ก", "/m/中文", "/m/<script>", "/m/\"x", "/m/'x",
      `/m/${"a".repeat(msg.PUSH_PATH_MAX)}`, null, undefined, 5, true, {}, ["/m"], { toString: () => "/m" },
    ];
    for (const b of bad) assert.equal(msg.safePushPath(b), null, `${JSON.stringify(b)?.slice(0, 50)} 没被挡住`);
    assert.equal(msg.safePushPath(`/m/${"a".repeat(msg.PUSH_PATH_MAX - 3)}`)?.length, msg.PUSH_PATH_MAX);
  });

  const TH = { title: "สินค้าถึงโกดังไทยแล้ว", body: "พัสดุ DH123 ถึงโกดังกรุงเทพฯ แล้ว 📦 พร้อมจัดส่ง" };
  const EN = { title: "Arrived at Thailand warehouse", body: "Parcel DH123 has arrived at the Bangkok warehouse 📦" };

  await check("P2 选语言和截短：en 用英文、其余用泰语、缺一种用另一种；不劈表情、不拆泰文声调；没有乱码", () => {
    assert.deepEqual(msg.pickPushText("en", TH, EN), EN);
    for (const locale of ["th", "", "zh", "EN", "th-TH"]) assert.deepEqual(msg.pickPushText(locale, TH, EN), TH, locale);
    assert.deepEqual(msg.pickPushText("en", TH, { title: "", body: "  " }), TH);
    assert.deepEqual(msg.pickPushText("th", null, EN), EN);
    assert.deepEqual(msg.pickPushText("th", { title: 5, body: ["x"] }, EN), EN);
    assert.deepEqual(msg.pickPushText("th", { title: "", body: "มีแต่เนื้อหา" }, EN), { title: "", body: "มีแต่เนื้อหา" });
    assert.equal(msg.pickPushText("th", { title: "", body: "" }, { title: " ", body: "" }), null);
    assert.equal(msg.pickPushText("th", undefined, undefined), null);
    // 控制字符、换行换成空格；头尾空白去掉
    assert.deepEqual(msg.pickPushText("en", TH, { title: "  Hi\u0000there\r\n ", body: "a\tb\u0007c" }), { title: "Hi there", body: "a b c" });
    // 落单的半个表情（坏的输入）不会原样发出去
    const lone = msg.pickPushText("en", TH, { title: `ok${"📦".slice(0, 1)}`, body: `x${"📦".slice(1)}y` })!;
    assert.ok(lone.title.startsWith("ok") && !/[\uD800-\uDFFF]/u.test(lone.title) && !/[\uD800-\uDFFF]/u.test(lone.body));

    // 不超长的原样
    assert.equal(msg.clipPushText("สวัสดี", 100), "สวัสดี");
    // 表情：一个「全家福」是 4 个表情用连接符粘的（25 字节），要么整个留、要么整个不要
    const fam = `${"a".repeat(10)}${FAMILY}${"b".repeat(10)}`;
    for (let max = 8; max <= bytes(fam); max++) {
      const out = msg.clipPushText(fam, max);
      assert.ok(bytes(out) <= max, `截到 ${max} 字节，实际 ${bytes(out)}`);
      if (out !== fam) {
        assert.ok(out.endsWith("…"));
        const kept = out.slice(0, -1);
        assert.ok(fam.startsWith(kept));
        assert.ok(!kept.includes("👨") || kept.includes(FAMILY), `全家福被劈开了（${max}）`);
        assert.ok(!/[\uD800-\uDFFF]/u.test(out), "截出了半个表情");
        assert.ok(!kept.endsWith(ZWJ));
      }
    }
    // 泰文：声调和上下元音跟着底下的字走（น้ำ、ที่、กรุ 这些），不会单独剩一个符号或者丢了符号
    const thai = "น้ำที่กรุงเทพฯ ผู้รับสินค้าได้รับพัสดุเรียบร้อยแล้วครับ".repeat(4);
    const whole = [...new Intl.Segmenter("th", { granularity: "grapheme" }).segment(thai)].map((s) => s.segment);
    for (let max = 6; max <= 200; max++) {
      const out = msg.clipPushText(thai, max);
      assert.ok(bytes(out) <= max);
      assert.ok(out.endsWith("…"));
      const kept = [...new Intl.Segmenter("th", { granularity: "grapheme" }).segment(out.slice(0, -1))].map((s) => s.segment);
      assert.deepEqual(kept, whole.slice(0, kept.length), `泰文被从一个字中间劈开了（${max}）`);
    }
    // 标题、正文各自的上限
    const long = msg.pickPushText("th", { title: "ก".repeat(500), body: `${"ข้".repeat(900)}📦` }, EN)!;
    assert.ok(bytes(long.title) <= msg.PUSH_TITLE_MAX_BYTES && long.title.endsWith("…"));
    assert.ok(bytes(long.body) <= msg.PUSH_BODY_MAX_BYTES && long.body.endsWith("…"));
    assert.equal(Buffer.from(long.body, "utf8").toString("utf8"), long.body);
  });

  const ANDROID_TOKEN = `fGcm-${"Ab1_".repeat(35)}:APA91b-zz-unit`;
  const IOS_TOKEN = "00fc13adff785122b4ad28809a3420982341241421348097878e577c991de8f0";

  await check("P3 两家的正文：结构符合文档；再长也不超过 4096 字节；泰文和表情解析回来一个字不差", () => {
    const content = { ...TH, category: "shipmentStatus" as const, path: "/m/orders/DH123" };
    const f = JSON.parse(msg.buildFcmBody(ANDROID_TOKEN, content));
    assert.deepEqual(f, {
      message: {
        token: ANDROID_TOKEN,
        notification: { title: TH.title, body: TH.body },
        data: { category: "shipmentStatus", path: "/m/orders/DH123" },
        android: { priority: "high", ttl: "86400s" },
      },
    });
    // data 的键和值都必须是字符串，不能用谷歌保留的键
    for (const [k, v] of Object.entries(f.message.data)) {
      assert.equal(typeof v, "string");
      assert.ok(!/^(from|message_type|google\..*|gcm\..*)$/.test(k));
    }
    // 安卓不带未读数字（系统自己按通知栏里的条数算）
    assert.ok(!JSON.stringify(f).includes("notification_count") && !JSON.stringify(f).includes("badge"));
    const a = JSON.parse(msg.buildApnsPayload({ ...EN, category: "chatReply", path: "/m/chat" }, 3));
    assert.deepEqual(a, { aps: { alert: { title: EN.title, body: EN.body }, badge: 3, sound: "default" }, category: "chatReply", path: "/m/chat" });
    // 页面地址不合格（null）：两家都没有 path 这个键
    assert.deepEqual(JSON.parse(msg.buildFcmBody(ANDROID_TOKEN, { ...content, path: null })).message.data, { category: "shipmentStatus" });
    assert.deepEqual(Object.keys(JSON.parse(msg.buildApnsPayload({ ...content, path: null }, 1))), ["aps", "category"]);
    // 角标只会是 0 到 9999 的整数
    for (const [given, want] of [[1, 1], [0, 0], [-5, 0], [2.9, 2], [123456, 9999], [Number.NaN, 0], [Number.POSITIVE_INFINITY, 0]] as const) {
      assert.equal(JSON.parse(msg.buildApnsPayload(content, given)).aps.badge, want);
    }
    // 特别长：泰文 + 表情 + 一堆要转义的引号和反斜杠；推送地址取允许的最长 2048 个字
    const nasty = [
      { title: "ก".repeat(3000), body: `${"ข้อความ📦".repeat(3000)}` },
      { title: `${FAMILY}`.repeat(300), body: `${FAMILY}`.repeat(3000) },
      { title: "\"".repeat(3000), body: "\\\"".repeat(6000) },
      { title: "T", body: "<&>'\"\\/".repeat(4000) },
    ];
    for (const raw of nasty) {
      const text = msg.pickPushText("th", raw, EN)!;
      const full = { ...text, category: "newArrivals" as const, path: `/m/${"p".repeat(msg.PUSH_PATH_MAX - 3)}` };
      for (const token of [ANDROID_TOKEN, "t".repeat(2048)]) {
        const body = msg.buildFcmBody(token, full);
        assert.ok(bytes(body) <= msg.PUSH_PAYLOAD_MAX_BYTES, `谷歌正文 ${bytes(body)} 字节`);
        const parsed = JSON.parse(body).message;
        assert.equal(parsed.token, token);
        // 正文可能被截得很短（地址取最长 2048 个字、正文全是要转义的引号时甚至一个字不剩），但留下的一定是原文的开头
        const kept: string = parsed.notification.body ?? "";
        assert.ok(raw.body.startsWith(kept.replace(/…$/, "")), "正文不是原文的开头");
        if (token === ANDROID_TOKEN) assert.ok(kept.length > 100, "正常长度的地址，正文被截得太狠");
        assert.ok(!/[\uD800-\uDFFF]/u.test(kept + (parsed.notification.title ?? "")));
        assert.equal(parsed.data.category, "newArrivals");
        assert.equal(Buffer.from(body, "utf8").toString("utf8"), body);
      }
      const payload = msg.buildApnsPayload(full, 7);
      assert.ok(bytes(payload) <= msg.PUSH_PAYLOAD_MAX_BYTES, `苹果正文 ${bytes(payload)} 字节`);
      const p = JSON.parse(payload);
      assert.ok(raw.body.startsWith(p.aps.alert.body.replace(/…$/, "")));
      assert.ok(p.aps.alert.body.length > 100, "正文被截得太狠");
      assert.equal(p.aps.badge, 7);
      assert.equal(p.category, "newArrivals");
    }
  });

  /* ==================== 谷歌 ==================== */
  const google = await startFakeGoogle();
  const fcmConfig = cfg.readFcmChannel(FCM_ENV).config!;
  fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: google.fcmOrigin });
  const fcmBody = msg.buildFcmBody(ANDROID_TOKEN, { ...TH, category: "shipmentStatus", path: "/m/orders/DH123" });
  const resetGoogle = () => { google.tokenRequests.length = 0; google.sendRequests.length = 0; };
  const defaultSend = google.onSend, defaultToken = google.onToken;
  const fcmError = (httpStatus: number, status: string, errorCode?: string): Reply => ({
    status: httpStatus,
    json: { error: { code: httpStatus, message: `fake ${status} for ${ANDROID_TOKEN}`, status, details: errorCode ? [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode }] : [] } },
  });

  await check("G1 谷歌令牌：短期令牌能用公钥验签、头和内容符合文档；换令牌的请求符合文档；同时发 5 条只换一次；快过期才再换", async () => {
    const before = Math.floor(Date.now() / 1000);
    const results = await Promise.all(Array.from({ length: 5 }, () => fcm.sendFcm(fcmConfig, fcmBody)));
    assert.deepEqual(results, Array(5).fill({ ok: true }));
    assert.equal(google.tokenRequests.length, 1, "5 条同时发应该只换一次令牌");
    const t = google.tokenRequests[0];
    assert.equal(t.method, "POST");
    assert.equal(t.headers["content-type"], "application/x-www-form-urlencoded");
    const form = new URLSearchParams(t.body);
    assert.deepEqual([...form.keys()].sort(), ["assertion", "grant_type"]);
    assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
    assert.ok(t.body.includes("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer"));
    const jwt = readJwt(form.get("assertion")!, account.publicKey, "RS256");
    assert.equal(jwt.signatureOk, true, "用服务账号的公钥验不过");
    assert.deepEqual(jwt.header, { alg: "RS256", typ: "JWT", kid: account.keyId });
    assert.deepEqual(Object.keys(jwt.claims).sort(), ["aud", "exp", "iat", "iss", "scope"]);
    assert.equal(jwt.claims.iss, account.clientEmail);
    assert.equal(jwt.claims.scope, "https://www.googleapis.com/auth/firebase.messaging");
    // aud 是谷歌真实的令牌地址（不是被测试换掉的本机地址，更不是钥匙文件里自带的那个）
    assert.equal(jwt.claims.aud, "https://oauth2.googleapis.com/token");
    const iat = jwt.claims.iat as number, exp = jwt.claims.exp as number;
    assert.ok(Number.isInteger(iat) && iat >= before - 1 && iat <= before + 5);
    assert.equal(exp - iat, 3600, "有效期最多一小时");
    // 换一把钥匙验不过（对照：验签是真的在验）
    assert.equal(readJwt(form.get("assertion")!, makeFakeServiceAccount().publicKey, "RS256").signatureOk, false);

    // 没过期：再发 3 条不再换
    for (let i = 0; i < 3; i++) assert.deepEqual(await fcm.sendFcm(fcmConfig, fcmBody), { ok: true });
    assert.equal(google.tokenRequests.length, 1);
    assert.ok(google.sendRequests.every((r) => r.headers.authorization === `Bearer ${google.issued[0]}`));
    // 还剩 6 分钟：照用；只剩 4 分钟：换新的
    fcm.ageFcmAccessTokenForTest(6 * 60_000);
    await fcm.sendFcm(fcmConfig, fcmBody);
    assert.equal(google.tokenRequests.length, 1);
    fcm.ageFcmAccessTokenForTest(4 * 60_000);
    await fcm.sendFcm(fcmConfig, fcmBody);
    assert.equal(google.tokenRequests.length, 2);
    assert.equal(google.sendRequests.at(-1)!.headers.authorization, `Bearer ${google.issued[1]}`);
    // 单独签一个：给定时刻，内容就是那个时刻
    const fixed = readJwt(fcm.signGoogleAssertion(fcmConfig, 1_800_000_000), account.publicKey, "RS256");
    assert.deepEqual([fixed.signatureOk, fixed.claims.iat, fixed.claims.exp], [true, 1_800_000_000, 1_800_003_600]);
  });

  await check("G2 谷歌发送：POST /v1/projects/<项目>/messages:send，Bearer 令牌，JSON 正文原样到达（泰文表情不乱码）", async () => {
    resetGoogle();
    assert.deepEqual(await fcm.sendFcm(fcmConfig, fcmBody), { ok: true });
    assert.equal(google.sendRequests.length, 1);
    const r = google.sendRequests[0];
    assert.equal(r.method, "POST");
    assert.equal(r.path, "/v1/projects/doubleh-test-push/messages:send");
    assert.match(String(r.headers.authorization), /^Bearer ya29\.fake-access-\d+-x+$/);
    assert.equal(r.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(r.body, fcmBody);
    assert.equal(Number(r.headers["content-length"]), bytes(fcmBody));
    const m = JSON.parse(r.body).message;
    assert.deepEqual([m.token, m.notification.title, m.notification.body], [ANDROID_TOKEN, TH.title, TH.body]);
    assert.deepEqual(m.data, { category: "shipmentStatus", path: "/m/orders/DH123" });
    assert.equal(fcm.FCM_ORIGIN, "https://fcm.googleapis.com");
    assert.equal(fcm.GOOGLE_TOKEN_URL, "https://oauth2.googleapis.com/token");
  });

  await check("G3 谷歌回话：只有 UNREGISTERED 算地址作废；别的都不算、都只请求一次、原因里没有地址和令牌", async () => {
    msg.pushTiming.requestMs = 400;
    const cases: Array<{ name: string; reply: Reply; invalid: boolean; reason: RegExp }> = [
      { name: "地址作废", reply: fcmError(404, "NOT_FOUND", "UNREGISTERED"), invalid: true, reason: /^谷歌 HTTP 404 UNREGISTERED$/ },
      { name: "光是 404（比如项目编号填错）", reply: fcmError(404, "NOT_FOUND"), invalid: false, reason: /^谷歌 HTTP 404 NOT_FOUND$/ },
      { name: "参数不对", reply: fcmError(400, "INVALID_ARGUMENT", "INVALID_ARGUMENT"), invalid: false, reason: /^谷歌 HTTP 400 INVALID_ARGUMENT$/ },
      { name: "发送方不符", reply: fcmError(403, "PERMISSION_DENIED", "SENDER_ID_MISMATCH"), invalid: false, reason: /^谷歌 HTTP 403 SENDER_ID_MISMATCH$/ },
      { name: "限速", reply: { ...fcmError(429, "RESOURCE_EXHAUSTED", "QUOTA_EXCEEDED"), headers: { "retry-after": "1" } }, invalid: false, reason: /^谷歌 HTTP 429 QUOTA_EXCEEDED$/ },
      { name: "服务器忙", reply: { ...fcmError(503, "UNAVAILABLE", "UNAVAILABLE"), headers: { "retry-after": "1" } }, invalid: false, reason: /^谷歌 HTTP 503 UNAVAILABLE$/ },
      { name: "服务器内部错误", reply: fcmError(500, "INTERNAL", "INTERNAL"), invalid: false, reason: /^谷歌 HTTP 500 INTERNAL$/ },
      { name: "回的不是 JSON", reply: { status: 502, raw: `<html>Bad Gateway ${ANDROID_TOKEN}</html>` }, invalid: false, reason: /^谷歌 HTTP 502$/ },
      { name: "回的 JSON 形状不对", reply: { status: 404, json: { error: "UNREGISTERED" } }, invalid: false, reason: /^谷歌 HTTP 404$/ },
      { name: "错误代码里夹怪东西", reply: { status: 400, json: { error: { status: `X\n${ANDROID_TOKEN} <b>`, details: "UNREGISTERED" } } }, invalid: false, reason: /^谷歌 HTTP 400$/ },
      { name: "跳转到别处", reply: { status: 302, headers: { location: "http://127.0.0.1:9/elsewhere" } }, invalid: false, reason: /^谷歌连不上 / },
      { name: "一直不回（超时）", reply: { status: 200, hang: true }, invalid: false, reason: /^谷歌超时$/ },
      { name: "回得太晚（超时）", reply: { status: 200, json: {}, delayMs: 900 }, invalid: false, reason: /^谷歌超时$/ },
    ];
    for (const c of cases) {
      resetGoogle();
      google.onSend = () => c.reply;
      const started = Date.now();
      const r = await fcm.sendFcm(fcmConfig, fcmBody);
      assert.equal(r.ok, false, c.name);
      if (r.ok) continue;
      assert.equal(r.invalid, c.invalid, `${c.name}：invalid`);
      assert.match(r.reason, c.reason, c.name);
      assert.ok(r.reason.length <= 80 && !r.reason.includes(ANDROID_TOKEN.slice(0, 12)) && !r.reason.includes("ya29"), `${c.name}：原因里带了不该带的`);
      assert.equal(google.sendRequests.length, 1, `${c.name}：不许重发`);
      assert.ok(Date.now() - started < 2500, `${c.name}：等太久`);
    }
    google.onSend = defaultSend;
    // 连不上（假服务关了以后的端口）
    const dead = await startFakeGoogle();
    await dead.close();
    fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: dead.fcmOrigin });
    const refused = await fcm.sendFcm(fcmConfig, fcmBody);
    assert.ok(!refused.ok && !refused.invalid && /^谷歌连不上 [A-Za-z0-9_]+$/.test(refused.reason), JSON.stringify(refused));
    fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: google.fcmOrigin });
    msg.pushTiming.requestMs = 10_000;
  });

  await check("G4 谷歌令牌服务出问题：被拒 / 超时只记原因，短时间内不再去换；访问令牌被拒（401）下一条重新换", async () => {
    msg.pushTiming.requestMs = 400;
    // 401：这一条失败（不重发），缓存的令牌扔掉，下一条重新换
    resetGoogle();
    await fcm.sendFcm(fcmConfig, fcmBody);
    assert.equal(google.tokenRequests.length, 1);
    google.onSend = () => fcmError(401, "UNAUTHENTICATED");
    const denied = await fcm.sendFcm(fcmConfig, fcmBody);
    assert.deepEqual(denied, { ok: false, invalid: false, reason: "谷歌 HTTP 401 UNAUTHENTICATED" });
    assert.equal(google.sendRequests.length, 2);
    google.onSend = defaultSend;
    assert.deepEqual(await fcm.sendFcm(fcmConfig, fcmBody), { ok: true });
    assert.equal(google.tokenRequests.length, 2, "401 以后应该重新换一次令牌");

    // 令牌服务拒绝（钥匙被停用之类）
    fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: google.fcmOrigin });
    resetGoogle();
    google.onToken = () => ({ status: 400, json: { error: "invalid_grant", error_description: `Invalid JWT Signature. ${account.clientEmail}` } });
    const rejected = await Promise.all([fcm.sendFcm(fcmConfig, fcmBody), fcm.sendFcm(fcmConfig, fcmBody), fcm.sendFcm(fcmConfig, fcmBody)]);
    for (const r of rejected) assert.deepEqual(r, { ok: false, invalid: false, reason: "换谷歌访问令牌被拒 HTTP 400 invalid_grant" });
    assert.equal(google.tokenRequests.length, 1);
    assert.equal(google.sendRequests.length, 0, "没有令牌就不该去发");
    // 刚失败过：马上再发也不再去换（不打爆令牌服务）
    google.onToken = defaultToken;
    assert.equal((await fcm.sendFcm(fcmConfig, fcmBody)).ok, false);
    assert.equal(google.tokenRequests.length, 1);

    // 令牌服务超时
    fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: google.fcmOrigin });
    resetGoogle();
    google.onToken = () => ({ status: 200, hang: true });
    const started = Date.now();
    assert.deepEqual(await fcm.sendFcm(fcmConfig, fcmBody), { ok: false, invalid: false, reason: "换谷歌访问令牌超时" });
    assert.ok(Date.now() - started < 2000);
    // 令牌服务回了个不像样的东西（没有令牌 / 令牌里带换行）
    for (const json of [{}, { access_token: "", expires_in: 3600 }, { access_token: "abc\r\nX-Evil: 1".padEnd(20, "x"), expires_in: 3600 }, { access_token: "a".repeat(20) }, { access_token: "a".repeat(20), expires_in: -1 }]) {
      fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: google.fcmOrigin });
      google.onToken = () => ({ status: 200, json });
      assert.deepEqual(await fcm.sendFcm(fcmConfig, fcmBody), { ok: false, invalid: false, reason: "换谷歌访问令牌的回话不对" });
    }
    assert.equal(google.sendRequests.length, 0);
    google.onToken = defaultToken;
    fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: google.fcmOrigin });
    msg.pushTiming.requestMs = 10_000;
  });

  /* ==================== 苹果 ==================== */
  const apple = await startFakeApns();
  const apnsConfig = cfg.readApnsChannel(APNS_ENV).config!;
  apns.setApnsOriginForTest({ origin: apple.origin });
  const apnsPayload = msg.buildApnsPayload({ ...TH, category: "shipmentStatus", path: "/m/orders/DH123" }, 2);
  const expiresAt = Math.floor(Date.now() / 1000) + 86_400;
  const defaultApple = apple.onRequest;

  await check("A1 苹果令牌：ES256、64 字节签名能用公钥验过，头和内容符合文档；50 分钟内复用同一个，之后换新的", async () => {
    const before = Math.floor(Date.now() / 1000);
    assert.deepEqual(await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt), { ok: true });
    const auth = String(apple.requests[0].headers.authorization);
    assert.match(auth, /^bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const jwt = readJwt(auth.slice("bearer ".length), apnsKey.publicKey, "ES256");
    assert.equal(jwt.signatureOk, true, "用 .p8 的公钥验不过");
    assert.deepEqual(jwt.header, { alg: "ES256", kid: "ABC123DEFG" });
    assert.deepEqual(Object.keys(jwt.claims).sort(), ["iat", "iss"]);
    assert.equal(jwt.claims.iss, "QGT4FY4CN3");
    const iat = jwt.claims.iat as number;
    assert.ok(Number.isInteger(iat) && iat >= before - 1 && iat <= before + 5, "iat 要是现在（秒）");
    assert.equal(readJwt(auth.slice(7), makeFakeApnsKey().publicKey, "ES256").signatureOk, false);
    // 复用：再发几条、过了 49 分钟，都还是同一个令牌
    await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt);
    apns.ageApnsTokenForTest(49 * 60_000);
    await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt);
    assert.deepEqual(apple.requests.map((r) => r.headers.authorization), [auth, auth, auth]);
    // 满 50 分钟：换新的（新的同样验得过）
    apns.ageApnsTokenForTest(50 * 60_000 + 1000);
    await sleep(1100);
    await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt);
    const auth2 = String(apple.requests[3].headers.authorization);
    assert.notEqual(auth2, auth);
    assert.equal(readJwt(auth2.slice(7), apnsKey.publicKey, "ES256").signatureOk, true);
    const fixed = readJwt(apns.signApnsToken(apnsConfig, 1_800_000_000), apnsKey.publicKey, "ES256");
    assert.deepEqual([fixed.signatureOk, fixed.claims.iat], [true, 1_800_000_000]);
  });

  await check("A2 苹果发送：HTTP/2，POST /3/device/<令牌>，头和正文符合文档；连接复用；对方一次只许一条流时 5 条照样发完", async () => {
    apple.requests.length = 0;
    const sessionsBefore = apple.sessions;
    assert.deepEqual(await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt), { ok: true });
    const r = apple.requests[0];
    assert.equal(r.method, "POST");
    assert.equal(r.path, `/3/device/${IOS_TOKEN}`);
    assert.equal(r.headers[":scheme"], "http");
    assert.equal(r.headers["apns-topic"], "com.doubleh.logistics.dev");
    assert.equal(r.headers["apns-push-type"], "alert");
    assert.equal(r.headers["apns-priority"], "10");
    assert.equal(r.headers["apns-expiration"], String(expiresAt));
    assert.equal(r.headers["content-type"], "application/json");
    assert.equal(r.body, apnsPayload);
    assert.ok(bytes(r.body) <= 4096);
    const p = JSON.parse(r.body);
    assert.deepEqual(p, { aps: { alert: { title: TH.title, body: TH.body }, badge: 2, sound: "default" }, category: "shipmentStatus", path: "/m/orders/DH123" });
    // 没有多余的头把地址、钥匙带出去
    const known = [":method", ":path", ":scheme", ":authority", "authorization", "apns-topic", "apns-push-type", "apns-priority", "apns-expiration", "content-type", "content-length"];
    assert.deepEqual(Object.keys(r.headers).filter((h) => !known.includes(h) && typeof h === "string"), []);
    // 5 条同时发：假苹果一条连接一次只许一条流，照样全部发完，而且用的还是同一条连接
    const five = await Promise.all(Array.from({ length: 5 }, (_, i) => apns.sendApns(apnsConfig, `${IOS_TOKEN.slice(0, 62)}0${i}`, apnsPayload, expiresAt)));
    assert.deepEqual(five, Array(5).fill({ ok: true }));
    assert.equal(apple.requests.length, 6);
    assert.equal(apple.sessions, sessionsBefore, "应该一直复用同一条连接");
    assert.deepEqual(apns.APNS_ORIGINS, { production: "https://api.push.apple.com", development: "https://api.sandbox.push.apple.com" });
  });

  await check("A3 苹果回话：只有 410 算地址作废（带作废时刻）；别的都不算、都只请求一次、原因里没有地址和令牌", async () => {
    msg.pushTiming.requestMs = 400;
    const cases: Array<{ name: string; reply: Reply; invalid: boolean; reason: RegExp; stale?: number | null }> = [
      { name: "地址作废", reply: { status: 410, json: { reason: "Unregistered", timestamp: 1_797_000_000_000 } }, invalid: true, reason: /^苹果 HTTP 410 Unregistered$/, stale: 1_797_000_000_000 },
      { name: "地址过期", reply: { status: 410, json: { reason: "ExpiredToken" } }, invalid: true, reason: /^苹果 HTTP 410 ExpiredToken$/, stale: null },
      { name: "地址不对或环境配反", reply: { status: 400, json: { reason: "BadDeviceToken" } }, invalid: false, reason: /^苹果 HTTP 400 BadDeviceToken$/ },
      { name: "应用标识不符", reply: { status: 400, json: { reason: "DeviceTokenNotForTopic" } }, invalid: false, reason: /^苹果 HTTP 400 DeviceTokenNotForTopic$/ },
      { name: "令牌不对", reply: { status: 403, json: { reason: "InvalidProviderToken" } }, invalid: false, reason: /^苹果 HTTP 403 InvalidProviderToken$/ },
      { name: "正文太大", reply: { status: 413, json: { reason: "PayloadTooLarge" } }, invalid: false, reason: /^苹果 HTTP 413 PayloadTooLarge$/ },
      { name: "限速", reply: { status: 429, json: { reason: "TooManyRequests" } }, invalid: false, reason: /^苹果 HTTP 429 TooManyRequests$/ },
      { name: "服务器内部错误", reply: { status: 500, json: { reason: "InternalServerError" } }, invalid: false, reason: /^苹果 HTTP 500 InternalServerError$/ },
      { name: "服务器要关了", reply: { status: 503, json: { reason: "Shutdown" } }, invalid: false, reason: /^苹果 HTTP 503 Shutdown$/ },
      { name: "回的不是 JSON", reply: { status: 502, raw: `oops ${IOS_TOKEN}` }, invalid: false, reason: /^苹果 HTTP 502$/ },
      { name: "原因里夹怪东西", reply: { status: 400, json: { reason: `Bad ${IOS_TOKEN}\n<b>`, timestamp: 5 } }, invalid: false, reason: /^苹果 HTTP 400$/ },
      { name: "一直不回（超时）", reply: { status: 200, hang: true }, invalid: false, reason: /^苹果超时$/ },
      { name: "回得太晚（超时）", reply: { status: 200, delayMs: 900 }, invalid: false, reason: /^苹果超时$/ },
    ];
    for (const c of cases) {
      apple.requests.length = 0;
      apple.onRequest = () => c.reply;
      const started = Date.now();
      const r = await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt);
      assert.equal(r.ok, false, c.name);
      if (r.ok) continue;
      assert.equal(r.invalid, c.invalid, `${c.name}：invalid`);
      assert.match(r.reason, c.reason, c.name);
      assert.ok(!r.reason.includes(IOS_TOKEN.slice(0, 12)), `${c.name}：原因里带了地址`);
      assert.ok(r.reason.length <= 80 && !r.reason.includes("bearer") && !r.reason.includes("eyJ"));
      if (c.stale !== undefined) assert.equal(r.staleSince?.getTime() ?? null, c.stale, `${c.name}：作废时刻`);
      else assert.equal(r.staleSince ?? null, null);
      assert.equal(apple.requests.length, 1, `${c.name}：不许重发`);
      assert.ok(Date.now() - started < 2500, `${c.name}：等太久`);
    }
    // 超时以后那条连接扔掉了：下一条照样发得出去
    apple.onRequest = defaultApple;
    assert.deepEqual(await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt), { ok: true });
    // 连不上
    const dead = await startFakeApns();
    await dead.close();
    apns.setApnsOriginForTest({ origin: dead.origin });
    const refused = await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt);
    assert.ok(!refused.ok && !refused.invalid && /^苹果(连不上 [A-Za-z0-9_]+|超时)$/.test(refused.reason), JSON.stringify(refused));
    apns.setApnsOriginForTest({ origin: apple.origin });
    msg.pushTiming.requestMs = 10_000;
  });

  await check("A4 苹果：令牌过期的回话要用满 20 分钟才换；对方说要关连接后换新连接；不是十六进制的地址根本不发", async () => {
    apple.requests.length = 0;
    await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt);
    const first = apple.requests[0].headers.authorization;
    // 令牌才用了 5 分钟，苹果说过期：不换（换勤了苹果会回 TooManyProviderTokenUpdates）
    apns.ageApnsTokenForTest(5 * 60_000);
    apple.onRequest = () => ({ status: 403, json: { reason: "ExpiredProviderToken" } });
    assert.deepEqual(await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt), { ok: false, invalid: false, reason: "苹果 HTTP 403 ExpiredProviderToken", staleSince: null });
    apple.onRequest = defaultApple;
    await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt);
    assert.equal(apple.requests[2].headers.authorization, first);
    // 用满 20 分钟，苹果说过期：这一条失败（不重发），下一条换新令牌
    apns.ageApnsTokenForTest(21 * 60_000);
    apple.onRequest = () => ({ status: 403, json: { reason: "ExpiredProviderToken" } });
    await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt);
    apple.onRequest = defaultApple;
    await sleep(1100);
    assert.deepEqual(await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt), { ok: true });
    assert.equal(apple.requests.length, 5);
    assert.notEqual(apple.requests[4].headers.authorization, first);

    // 对方发 GOAWAY：下一条换一条新连接，照样成功
    const sessions = apple.sessions;
    apple.goaway();
    await sleep(100);
    assert.deepEqual(await apns.sendApns(apnsConfig, IOS_TOKEN, apnsPayload, expiresAt), { ok: true });
    assert.equal(apple.sessions, sessions + 1);

    // 不是十六进制的地址（要拼进路径）：不发，也不算地址作废
    apple.requests.length = 0;
    for (const bad of [ANDROID_TOKEN, `${IOS_TOKEN}/../../3/device/abc`, `${IOS_TOKEN}?x=1`, `${IOS_TOKEN} `, `${IOS_TOKEN.slice(0, 60)}zz!!`, "abc", ""]) {
      const r = await apns.sendApns(apnsConfig, bad, apnsPayload, expiresAt);
      assert.deepEqual(r, { ok: false, invalid: false, reason: "苹果的推送地址不是十六进制，没发" });
    }
    assert.equal(apple.requests.length, 0);
  });

  /* ==================== 发推送入口（不连库的部分） ==================== */
  await check("S1 两家都没配置时调用发推送：不报错、不碰库、什么都不发、不刷日志；参数不对只记一条日志", async () => {
    for (const n of ENV_NAMES) delete process.env[n];
    const calls: string[] = [];
    send.setPushGatewaysForTest({
      android: async () => { calls.push("android"); return { ok: true }; },
      ios: async () => { calls.push("ios"); return { ok: true }; },
    });
    captureLogs();
    try {
      const out = send.sendPushToClient({ companyId: "c1", clientId: "DH001", category: "shipmentStatus", th: TH, en: EN, path: "/m/orders/DH123" });
      assert.equal(out, undefined, "不该返回 Promise：调用方不用等");
      for (let i = 0; i < 20; i++) send.sendPushToClient({ companyId: "c1", clientId: `DH${i}`, category: "chatReply", th: TH, en: EN });
      await send.waitForPushSendsForTest();
      // 库的地址是连不上的：真去查了库会留下一条「手机推送出错」
      assert.deepEqual(logLines, []);
      assert.deepEqual(calls, []);
      // 参数不对：不抛错，只记日志
      const bad: unknown[] = [
        undefined, null, {}, "x", 5,
        { companyId: "c1", clientId: "DH001", category: "nope", th: TH, en: EN },
        { companyId: "c1", clientId: "", category: "chatReply", th: TH, en: EN },
        { companyId: 5, clientId: "DH001", category: "chatReply", th: TH, en: EN },
        { companyId: "c1", clientId: "DH001", category: "__proto__", th: TH, en: EN },
        { get companyId(): string { throw new Error(`boom ${ANDROID_TOKEN}`); } },
      ];
      for (const b of bad) assert.doesNotThrow(() => send.sendPushToClient(b as never));
      await send.waitForPushSendsForTest();
      const after: string[] = [...logLines];
      assert.equal(after.length, bad.length);
      assert.ok(after.every((l) => l.includes("手机推送")));
      assert.ok(!after.join("\n").includes(ANDROID_TOKEN.slice(0, 12)));
    } finally { releaseLogs(); send.setPushGatewaysForTest(null); logLines.length = 0; }
  });

  /* ==================== 只有测试能换地址 / 接线 ==================== */
  await check("W1 真实地址写死、只有测试能换：正式运行时那几个开关一调就报错；只许换成本机；源码里没有别处调它们，也不从配置读地址", () => {
    const testOnly: Array<[string, () => void]> = [
      ["setFcmEndpointsForTest", () => fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: google.fcmOrigin })],
      ["setFcmEndpointsForTest(null)", () => fcm.setFcmEndpointsForTest(null)],
      ["ageFcmAccessTokenForTest", () => fcm.ageFcmAccessTokenForTest(1)],
      ["setApnsOriginForTest", () => apns.setApnsOriginForTest({ origin: apple.origin })],
      ["ageApnsTokenForTest", () => apns.ageApnsTokenForTest(1)],
      ["setPushGatewaysForTest", () => send.setPushGatewaysForTest({})],
      ["takePushPeakForTest", () => { send.takePushPeakForTest(); }],
    ];
    for (const env of ["production", "development", "", undefined]) {
      if (env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = env;
      try {
        for (const [name, fn] of testOnly) assert.throws(fn, /只许在测试里用/, `NODE_ENV=${env} 时 ${name} 居然能用`);
      } finally { process.env.NODE_ENV = "test"; }
    }
    // 测试里也只许换成本机地址
    for (const url of ["https://evil.example.com/token", "http://10.0.0.5/token", "http://127.0.0.1.evil.example.com/token", "http://localhost.evil.example.com/"]) {
      assert.throws(() => fcm.setFcmEndpointsForTest({ tokenUrl: url, fcmOrigin: google.fcmOrigin }), /只许是本机/);
      assert.throws(() => fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: url }), /只许是本机/);
      assert.throws(() => apns.setApnsOriginForTest({ origin: url }), /只许是本机/);
    }
    fcm.setFcmEndpointsForTest({ tokenUrl: google.tokenUrl, fcmOrigin: google.fcmOrigin });
    apns.setApnsOriginForTest({ origin: apple.origin });

    const dir = path.join(ROOT, "apps/api/src");
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p); } };
    walk(dir);
    assert.ok(files.length > 100);
    const owners: Record<string, string> = {
      setFcmEndpointsForTest: "fcm.ts", ageFcmAccessTokenForTest: "fcm.ts", setApnsOriginForTest: "apns.ts", ageApnsTokenForTest: "apns.ts",
      setPushGatewaysForTest: "send.ts", takePushPeakForTest: "send.ts", waitForPushSendsForTest: "send.ts",
    };
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
      for (const [name, owner] of Object.entries(owners)) {
        const n = (src.match(new RegExp(`\\b${name}\\b`, "g")) ?? []).length;
        if (f.endsWith(`push-devices/${owner}`)) assert.ok(n >= 2, `${name} 应该定义在 ${owner}`);
        else assert.equal(n, 0, `${path.relative(ROOT, f)} 里调了只给测试用的 ${name}`);
      }
    }
    // 三个文件里读环境变量的只有 NODE_ENV（判断是不是测试）；地址是写死的常量
    for (const rel of ["fcm.ts", "apns.ts", "send.ts", "message.ts"]) {
      const src = code(`apps/api/src/modules/push-devices/${rel}`);
      assert.deepEqual([...new Set([...src.matchAll(/process\.env\.?\[?["']?(\w*)/g)].map((m) => m[1]))].filter((n) => n !== "NODE_ENV"), [], `${rel} 读了别的环境变量`);
      assert.ok(!/\benv\b\s*[.[]/.test(src.replace(/process\.env/g, "")), `${rel} 里还有别的读配置的地方`);
    }
    const fcmSrc = code("apps/api/src/modules/push-devices/fcm.ts");
    assert.match(fcmSrc, /export const GOOGLE_TOKEN_URL = "https:\/\/oauth2\.googleapis\.com\/token";/);
    assert.match(fcmSrc, /export const FCM_ORIGIN = "https:\/\/fcm\.googleapis\.com";/);
    assert.ok(!/token_uri/.test(code("apps/api/src/modules/push-devices/config.ts")), "钥匙文件里自带的地址不许认");
    // 只有 assertPushTestOnly 把关的函数才改得了地址
    assert.equal((fcmSrc.match(/endpoints = /g) ?? []).length, 3);
    assert.match(fcmSrc, /export function setFcmEndpointsForTest\([^)]*\): void \{\s*assertPushTestOnly\(/);
    const apnsSrc = code("apps/api/src/modules/push-devices/apns.ts");
    assert.equal((apnsSrc.match(/testOrigin = /g) ?? []).length, 1);
    assert.match(apnsSrc, /export function setApnsOriginForTest\([^)]*\): void \{\s*assertPushTestOnly\(/);
    assert.match(code("apps/api/src/modules/push-devices/send.ts"), /export function setPushGatewaysForTest\([^)]*\): void \{\s*assertPushTestOnly\(/);
    // 不装第三方包：两家都只用 Node 自带的
    for (const rel of ["fcm.ts", "apns.ts", "send.ts", "message.ts", "config.ts"]) {
      const imports = [...read(`apps/api/src/modules/push-devices/${rel}`).matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
      for (const i of imports) assert.ok(i.startsWith("node:") || i.startsWith("./") || i.startsWith("../"), `${rel} 引了第三方包 ${i}`);
    }
  });

  await check("W2 接线：启动时记通道状态；六个配置项容器清单透传、两份配置示例都有；这一轮没有业务动作调发推送；浏览器系统通知没被动；三处对新加的列一致", () => {
    const main = code("apps/api/src/main.ts");
    assert.match(main, /import \{ logPushChannelStatus \} from "\.\/modules\/push-devices\/config";/);
    assert.equal((main.match(/logPushChannelStatus\(\);/g) ?? []).length, 1);
    const compose = read("docker-compose.yml");
    const api = compose.slice(compose.indexOf("\n  api:"), compose.indexOf("\n  web:") > 0 ? compose.indexOf("\n  web:") : undefined);
    for (const n of ENV_NAMES) {
      assert.ok(api.includes(`      ${n}: \${${n}:-}`), `docker-compose.yml 的 api 没透传 ${n}`);
      for (const example of ["env.example", ".env.example"]) {
        assert.match(read(example), new RegExp(`^${n}=$`, "m"), `${example} 里没有 ${n}`);
        assert.ok(read(example).split(`${n}`).length >= 3, `${example} 里没写 ${n} 怎么填`);
      }
    }
    // 两份示例里这一段一个字不差
    const section = (rel: string) => { const s = read(rel); return s.slice(s.indexOf("# ============ Double H App 手机推送"), s.indexOf("APP_PUSH_APNS_ENVIRONMENT=\n")); };
    assert.ok(section("env.example").length > 500);
    assert.equal(section("env.example"), section(".env.example"));
    // 除了 send.ts 自己，只有货物状态推送的定时检查调 sendPushToClient（第 53 轮加的；推进状态的入口一个都不调）
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p); } };
    walk(path.join(ROOT, "apps/api/src"));
    const callers = files.filter((f) => /sendPushToClient/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(ROOT, f));
    // 第 54 轮又加了客服回复推送（chat-reply-push.ts，只在员工发消息成功之后调，规矩在 test-push-chat-reply.ts）
    assert.deepEqual(callers.sort(), ["apps/api/src/modules/push-devices/chat-reply-push.ts", "apps/api/src/modules/push-devices/send.ts", "apps/api/src/modules/push-devices/shipment-status-push.ts"]);
    // 浏览器系统通知那一套没有出现这一轮的东西
    for (const rel of ["apps/api/src/modules/cs-chat/push.ts", "apps/api/src/modules/cs-chat/routes.ts"]) {
      const src = read(rel).replace('import { notifyChatReplyPush } from "../push-devices/chat-reply-push";\n', "");
      assert.ok(!/push-devices|APP_PUSH_|sendPushToClient|unread_count|PushDevice/.test(src), `${rel} 被这一轮动过`);
    }
    // 新加的一列：设计图、迁移、体检清单三处一致；迁移里是建表时就有（不另起迁移、不写 ALTER）
    const schema = read("apps/api/prisma/schema.prisma");
    const model = schema.match(/^model PushDevice \{([\s\S]*?)^\}/m)?.[1] ?? "";
    assert.match(model, /^\s+unreadCount\s+Int\s+@default\(0\)\s+@map\("unread_count"\)$/m);
    const sql = read("apps/api/prisma/migrations/20261212_push_devices/migration.sql");
    const table = sql.match(/CREATE TABLE IF NOT EXISTS "push_devices" \(([\s\S]*?)\n\);/)?.[1] ?? "";
    assert.match(table, /^\s+"unread_count" INTEGER NOT NULL DEFAULT 0,$/m);
    assert.ok(!/\bALTER\b/i.test(sql.replace(/--.*$/gm, "")));
    assert.equal((read("scripts/check-schema-drift.sql").match(/\('push_devices','unread_count'\)/g) ?? []).length, 1);
    assert.equal(fs.readdirSync(path.join(ROOT, "apps/api/prisma/migrations")).filter((d) => /push/.test(d) && d.startsWith("202612")).length, 1, "不许另起一份迁移");
    // 登记时清零：新登记写 0，重复登记也改回 0
    const svc = code("apps/api/src/modules/push-devices/service.ts");
    assert.match(svc, /last_used_at, unread_count\)\s+VALUES \([\s\S]*?, 0\)\s+ON CONFLICT \(token\) DO UPDATE SET[\s\S]*?unread_count = 0`/);
  });

  fcm.setFcmEndpointsForTest(null);
  apns.setApnsOriginForTest(null);
  await google.close();
  await apple.close();
  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
