/**
 * Double H App 手机推送：设备登记 + 通知开关（2026-12-12，手机推送第 51 轮）—— 不连库的那一半。
 * 连库的（真迁移、真 HTTP、并发、内部取清单）在 test-push-devices-db.ts。
 *
 *   U1 登记请求怎么收：平台只认 android / ios；语言没给或给错按泰语；地址太短、太长、带空白或别的文字、不是文字都拒绝；版本太长截短
 *   U2 改开关请求怎么收：只认三项、提到哪项改哪项；不是真假值就拒绝；一项没提也拒绝；塞别的字段不看
 *   U3 四个入口都注册了、只有这四个；不登录 401、员工 / 管理员 / 代理 403，而且还没碰库就被挡回去
 *   U4 接线：main.ts 注册了；三个改数据的入口归到「不推」；两张表的客户编号列进了「记账号的列」清单；上线体检清单跟迁移逐列对得上
 *   U5 保密：两个文件都不写日志；入口的返回只有「成功」和三个开关，不带设备记录；迁移只建不删、不碰浏览器系统通知那张表
 *   U6 不改老的：浏览器系统通知那一套的两个文件里没有出现这一轮的东西
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../apps/api/src/server";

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
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
}

const GOOD = `fGcm-${"Ab1_".repeat(35)}:APA91b`;

async function main(): Promise<void> {
  const svc = await import("../apps/api/src/modules/push-devices/service");
  const { registerPushDeviceRoutes } = await import("../apps/api/src/modules/push-devices/routes");
  const { topicForWrite } = await import("../apps/api/src/modules/realtime/topics");
  const { agentGateRejection } = await import("../apps/api/src/modules/core/agent-scope");
  const refs = await import("../apps/api/src/modules/admin/user-references");

  await check("U1 登记请求：平台只认 android / ios；语言没给或给错按泰语；地址不合格都拒绝；版本太长截短", () => {
    assert.deepEqual(svc.parsePushDeviceInput({ platform: "android", token: GOOD, locale: "en", appVersion: "1.1.0" }), { platform: "android", token: GOOD, locale: "en", appVersion: "1.1.0" });
    assert.deepEqual(svc.parsePushDeviceInput({ platform: "ios", token: "a1".repeat(32) }), { platform: "ios", token: "a1".repeat(32), locale: "th", appVersion: null });
    for (const platform of ["web", "Android", "IOS", " ios", "", 1, null, undefined, ["ios"], {}]) {
      assert.ok("error" in svc.parsePushDeviceInput({ platform, token: GOOD }), `平台 ${JSON.stringify(platform)} 没被拒绝`);
    }
    for (const locale of [undefined, null, "", "zh", "EN", "th-TH", 1, ["en"], {}]) {
      const r = svc.parsePushDeviceInput({ platform: "ios", token: GOOD, locale });
      assert.ok(!("error" in r) && r.locale === "th", `语言 ${JSON.stringify(locale)} 没按泰语`);
    }
    const badTokens: unknown[] = [
      "", "abcde", "a".repeat(svc.PUSH_TOKEN_MIN - 1), "a".repeat(svc.PUSH_TOKEN_MAX + 1), "a".repeat(5000),
      `${GOOD} `, ` ${GOOD}`, `${GOOD.slice(0, 20)} ${GOOD.slice(20)}`, `${GOOD}\n`, `${GOOD.slice(0, 20)}\r\n${GOOD.slice(20)}`, `${GOOD}\t`,
      `${GOOD}\u00A0`, `${GOOD}\u3000`, `${GOOD}\u200B`, `${GOOD}\u0000`, `${GOOD}\u007F`, `${GOOD}ก`, `${GOOD}中`,
      123456789012345678901234567890123, [GOOD], { token: GOOD }, null, undefined, true,
    ];
    for (const token of badTokens) {
      const r = svc.parsePushDeviceInput({ platform: "android", token });
      assert.ok("error" in r, `地址 ${JSON.stringify(token)?.slice(0, 60)} 没被拒绝`);
      // 给人看的原因里不带地址本身
      if (typeof token === "string" && token.length >= 8) assert.ok(!(r as { error: string }).error.includes(token.slice(0, 8)));
      assert.equal(svc.isValidPushToken(token), false);
      assert.ok("error" in svc.parsePushTokenOnly({ token }));
    }
    for (const token of ["a".repeat(svc.PUSH_TOKEN_MIN), "a".repeat(svc.PUSH_TOKEN_MAX), GOOD, "0123456789abcdef".repeat(4)]) {
      assert.ok(!("error" in svc.parsePushDeviceInput({ platform: "android", token })));
      assert.deepEqual(svc.parsePushTokenOnly({ token }), { token });
    }
    // 最长的地址唯一索引放得下（索引一行最多约 2700 字节；只许英文字符所以字数 = 字节数）
    assert.ok(svc.PUSH_TOKEN_MAX <= 2048 && svc.PUSH_TOKEN_MIN >= 16);
    for (const body of [undefined, null, [], [{ platform: "android", token: GOOD }], "x", 5, true]) {
      assert.ok("error" in svc.parsePushDeviceInput(body));
      assert.ok("error" in svc.parsePushTokenOnly(body));
    }
    const version = (appVersion: unknown) => (svc.parsePushDeviceInput({ platform: "ios", token: GOOD, appVersion }) as { appVersion: string | null }).appVersion;
    assert.equal(version("1".repeat(500)), "1".repeat(svc.PUSH_APP_VERSION_MAX));
    assert.equal(version(" 1.2.3 (45)\n"), "1.2.3(45)");
    for (const v of [undefined, null, 12, ["1.0"], {}, "", "   "]) assert.equal(version(v), null);
    assert.equal(svc.PUSH_DEVICES_PER_CLIENT, 10);
  });

  await check("U2 改开关请求：提到哪项改哪项；不是真假值、一项没提都拒绝；别的字段不看；默认值是开、开、关", () => {
    assert.deepEqual(svc.DEFAULT_PUSH_PREFERENCES, { shipmentStatus: true, chatReply: true, newArrivals: false });
    assert.deepEqual([...svc.PUSH_CATEGORIES], ["shipmentStatus", "chatReply", "newArrivals"]);
    assert.deepEqual(svc.parsePushPreferencePatch({ chatReply: false }), { chatReply: false });
    assert.deepEqual(svc.parsePushPreferencePatch({ shipmentStatus: false, chatReply: true, newArrivals: true }), { shipmentStatus: false, chatReply: true, newArrivals: true });
    assert.deepEqual(svc.parsePushPreferencePatch({ newArrivals: true, clientId: "X", companyId: "Y", id: "Z", other: 1 }), { newArrivals: true });
    assert.deepEqual(svc.parsePushPreferencePatch({ newArrivals: true, chatReply: undefined }), { newArrivals: true });
    for (const bad of [
      { chatReply: "false" }, { chatReply: "true" }, { chatReply: 0 }, { chatReply: 1 }, { chatReply: null }, { chatReply: [] }, { chatReply: {} },
      { shipmentStatus: true, newArrivals: "1" }, {}, { clientId: "X" }, { chatreply: false }, [], [{ chatReply: false }], "x", 1, null, undefined,
    ]) assert.ok("error" in svc.parsePushPreferencePatch(bad), `${JSON.stringify(bad)} 没被拒绝`);
  });

  const routes = new Map<string, (req: HttpRequest, res: HttpResponse) => Promise<void> | void>();
  const fake = {
    get: (p: string, h: any) => routes.set(`GET ${p}`, h),
    post: (p: string, h: any) => routes.set(`POST ${p}`, h),
    delete: (p: string, h: any) => routes.set(`DELETE ${p}`, h),
  } as unknown as MinimalHttpApp;
  registerPushDeviceRoutes(fake);
  const FOUR = ["GET /client/push/preferences", "POST /client/push/devices/register", "POST /client/push/devices/unregister", "POST /client/push/preferences/update"];
  async function call(key: string, auth: unknown, body: unknown): Promise<{ status: number; out: any }> {
    let status = 0; let out: any;
    const res: any = { status(s: number) { status = s; return res; }, json(p: unknown) { out = p; } };
    const [method, p] = key.split(" ");
    await routes.get(key)!({ method, path: p, query: {}, headers: {}, body, auth } as unknown as HttpRequest, res);
    return { status, out };
  }

  await check("U3 四个入口都注册了、只有这四个；不登录 401、员工 / 管理员 / 代理 403，还没碰库就被挡回去；代理过不了统一闸，代理名下的客户过得了", async () => {
    assert.deepEqual([...routes.keys()].sort(), FOUR);
    const bodies: Record<string, unknown> = {
      "POST /client/push/devices/register": { platform: "android", token: GOOD },
      "POST /client/push/devices/unregister": { token: GOOD },
      "POST /client/push/preferences/update": { chatReply: false },
    };
    for (const key of FOUR) {
      const anon = await call(key, undefined, bodies[key]);
      assert.deepEqual([anon.status, anon.out.code], [401, "UNAUTHORIZED"], key);
      for (const role of ["staff", "admin", "agent"]) {
        const r = await call(key, { userId: "u1", companyId: "c1", role, userName: "x", agentId: role === "agent" ? "ag" : null }, bodies[key]);
        assert.deepEqual([r.status, r.out.code], [403, "FORBIDDEN"], `${role} ${key}`);
        assert.equal(r.out.data, undefined);
      }
      const p = key.split(" ")[1];
      assert.ok(agentGateRejection({ role: "agent", agentId: "ag" }, p), `代理本人能碰 ${p}`);
      assert.equal(agentGateRejection({ role: "client", agentId: "ag" }, p), null, `代理名下的客户被统一闸挡在 ${p} 外面`);
    }
    // 客户身份但请求不合格：400，同样没碰库（碰了会因为连不上库报错）
    const client = { userId: "u1", companyId: "c1", role: "client", userName: "x", agentId: null };
    assert.equal((await call("POST /client/push/devices/register", client, { platform: "web", token: GOOD })).status, 400);
    assert.equal((await call("POST /client/push/devices/unregister", client, { token: "short" })).status, 400);
    assert.equal((await call("POST /client/push/preferences/update", client, { chatReply: "false" })).status, 400);
  });

  await check("U4 接线：main.ts 注册了；三个改数据的入口不推实时；客户编号列进了清单；上线体检清单跟迁移逐列对得上、跟 schema 的表名对得上", () => {
    const main = code("apps/api/src/main.ts");
    assert.match(main, /import \{ registerPushDeviceRoutes \} from "\.\/modules\/push-devices\/routes";/);
    assert.equal((main.match(/registerPushDeviceRoutes\(app\);/g) ?? []).length, 1);
    for (const key of FOUR.filter((k) => k.startsWith("POST "))) assert.equal(topicForWrite(key.split(" ")[1]), null, key);
    const listed = refs.USER_REFERENCE_COLUMNS.map(([t, c]) => `${t}.${c}`);
    assert.ok(listed.includes("push_devices.client_id") && listed.includes("push_preferences.client_id"));
    // 迁移里建的每一列，体检清单里都有；体检清单里这两张表也没有多写的
    const sql = read("apps/api/prisma/migrations/20261212_push_devices/migration.sql");
    const drift = read("scripts/check-schema-drift.sql");
    const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)" \(([\s\S]*?)\n\);/g)];
    // 第 53 轮在同一份迁移里加了第三张表 push_status_log_marks（货物状态推送「处理过的状态记录」，2 列）
    assert.deepEqual(tables.map((t) => t[1]), ["push_devices", "push_preferences", "push_status_log_marks"]);
    let total = 0;
    for (const [, table, body] of tables) {
      const cols = [...body.matchAll(/^\s+"(\w+)" [A-Z]/gm)].map((m) => m[1]);
      total += cols.length;
      const inDrift = [...drift.matchAll(new RegExp(`\\('${table}','(\\w+)'\\)`, "g"))].map((m) => m[1]);
      assert.deepEqual(inDrift, cols, `${table} 的体检清单跟迁移对不上`);
    }
    assert.equal(total, 21);
    const schema = read("apps/api/prisma/schema.prisma");
    for (const model of ["PushDevice", "PushPreference"]) {
      const body = schema.match(new RegExp(`^model ${model} \\{([\\s\\S]*?)^\\}`, "m"))?.[1] ?? "";
      const table = body.match(/@@map\("(\w+)"\)/)?.[1];
      assert.ok(table && tables.some((t) => t[1] === table), `${model} 的表名跟迁移对不上`);
      // 设计图里的每一列（@map 后的名字）迁移里都有
      const want = body.split("\n").map((l) => l.match(/^\s+(\w+)\s+(String|Boolean|DateTime|Int)\??\s?(.*)$/)).filter(Boolean)
        .map((m) => m![3].match(/@map\("(\w+)"\)/)?.[1] ?? m![1]);
      const have = [...tables.find((t) => t[1] === table)![2].matchAll(/^\s+"(\w+)" [A-Z]/gm)].map((m) => m[1]);
      assert.deepEqual(want, have, `${model} 的列跟迁移对不上`);
    }
    assert.match(schema, /token\s+String\s+@unique/);
    assert.match(schema, /@@unique\(\[companyId, clientId\]\)\s+@@map\("push_preferences"\)/);
  });

  await check("U5 保密：不写日志；入口的返回只有「成功」和三个开关；清单函数不删不改；迁移只建不删、不碰浏览器系统通知那张表", () => {
    const routesSrc = code("apps/api/src/modules/push-devices/routes.ts");
    const svcSrc = code("apps/api/src/modules/push-devices/service.ts");
    for (const src of [routesSrc, svcSrc]) assert.ok(!/logger|console\./.test(src), "这两个文件里不许写日志（推送地址不能进日志）");
    // 入口只回这三种东西：{ ok: true }、读到的开关、改完的开关
    const oks = [...routesSrc.matchAll(/\bok\(res, ([^;]+)\);/g)].map((m) => m[1]);
    assert.deepEqual(oks.sort(), [
      "await getPushPreferences({ companyId: auth.companyId, clientId: auth.userId })",
      "await updatePushPreferences({ companyId: auth.companyId, clientId: auth.userId }, patch)",
      "{ ok: true }", "{ ok: true }",
    ]);
    // 客户和公司只从登录信息里取：入口里读请求的地方只有 req.body 整个交给校验函数
    assert.ok(!/req\.query|req\.body\.|req\.body\?\./.test(routesSrc));
    assert.equal((routesSrc.match(/requireRole\(req, res, \["client"\]\)/g) ?? []).length, 4);
    // 开关的返回只有三个真假值
    assert.match(svcSrc, /return \{ shipmentStatus: row\.shipment_status, chatReply: row\.chat_reply, newArrivals: row\.new_arrivals \};/);
    // 取清单那个函数是只读的
    const list = svcSrc.slice(svcSrc.indexOf("export async function listPushTargets"));
    assert.ok(list.length > 200 && !/delete|update|create|upsert|\$executeRaw/i.test(list), "listPushTargets 里出现了写库的调用");
    assert.match(list, /role: "client"/);
    assert.match(list, /isBannedStatus\(user\.status\)/);
    assert.match(list, /where: \{ companyId, clientId, passwordFp: fp \}/);
    const sql = read("apps/api/prisma/migrations/20261212_push_devices/migration.sql").replace(/--.*$/gm, "");
    assert.ok(!/\b(DROP|TRUNCATE|DELETE|UPDATE|ALTER|INSERT)\b/i.test(sql), "迁移里有建表建索引以外的语句");
    assert.ok(!/cs_push_subscriptions/.test(sql));
    assert.equal((sql.match(/IF NOT EXISTS/g) ?? []).length, 7, "三张表 + 四个索引都要能重复执行");
  });

  await check("U6 不改老的：浏览器系统通知那一套、登录 / 改密码 / 退出里没有出现这一轮的东西", () => {
    for (const rel of ["apps/api/src/modules/cs-chat/push.ts", "apps/api/src/modules/cs-chat/routes.ts", "apps/api/src/modules/auth/routes.ts"]) {
      // 第 54 轮：员工发消息的地方多了一句客服回复推送的引用（只这一行，规矩在 test-push-chat-reply.ts），别的照旧不许出现
      const src = read(rel).replace('import { notifyChatReplyPush } from "../push-devices/chat-reply-push";\n', "");
      assert.ok(!/push-devices|pushDevice|push_devices|pushPreference|push_preferences/.test(src), `${rel} 被这一轮动过`);
    }
  });

  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
