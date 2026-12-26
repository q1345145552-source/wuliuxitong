/**
 * Double H App 手机推送：货物状态推送（2026-12-12，手机推送第 53 轮）—— 不连库的那一半。
 * 连库的那一半（真的检查一遍：只推一次、不补发、合并、不串、出错不拖累 …）在 test-push-shipment-status-db.ts。
 *
 * 盯：
 *   T1 七个步骤和它们的泰语 / 英文叫法只有一份（packages/shared-types/notification-steps.ts）：
 *      后台通知页、后台推送、App 页面三处都从它来；App 词条文件里同名的词条跟它一字不差；页面上每一步显示的就是它
 *   T2 推送的文字：逐条的标题 / 正文 / 页面地址（子单进父单的轨迹页），汇总的正文和页面地址；跟任务原文一个字不差
 *   T3 页面地址收紧：? 后面的参数里夹带网址的（两个斜杠、冒号、@，转义过的也算）一律丢掉；正常的参数保留
 *   T4 开关：不填就是开，只有 off / false / 0 / no 才是关
 *   T5 接线和规矩：main.ts 启动一次、正常关闭时先停；只有这个文件调 sendPushToClient；查询里不取备注、下一站、操作人、柜号、品名、客户名字；
 *      不写 status_logs、不加锁、不开事务；手写 SQL 只碰 push_status_log_marks（读 status_logs）
 *   T6 新表：设计图、迁移、上线体检清单三处一致；没有另起迁移；配置项在 docker-compose.yml 和两份示例里都有
 *   T7 通知页的查询用的是同一份口径（scope.ts），自己不再写一份
 *
 * 用法：npm run test:push-shipment-status
 */
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never?connect_timeout=1";
process.env.NODE_ENV = "test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import messages from "../apps/web/src/app/m/messages.json";
import { dictionary } from "../apps/web/src/app/m/i18n";
import { mobileStatusKey } from "../apps/web/src/app/m/orders-data";
import { trackingStatus } from "../apps/web/src/app/m/tracking-data";
import { notificationTrackingPath } from "../apps/web/src/app/m/notifications-data";
import { NOTIFICATION_STATUSES, NOTIFICATION_STEPS, notificationStepMessages, notificationStepName } from "../packages/shared-types/notification-steps";

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
/** 去掉注释的源码（注释里会提到不许出现的词） */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");

let passed = 0;
let failed = 0;
async function check(label: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`  ✅ ${label}`); }
  catch (e) { failed++; console.log(`  ❌ ${label}\n     ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 10).join("\n     ")}`); }
}

const SEVEN = ["inWarehouseCN", "departed", "inVietnam", "customsCleared", "inWarehouseTH", "outForDelivery", "delivered"];

async function main(): Promise<void> {
  const scope = await import("../apps/api/src/modules/client-notifications/scope");
  const ssp = await import("../apps/api/src/modules/push-devices/shipment-status-push");
  const msg = await import("../apps/api/src/modules/push-devices/message");

  await check("T1 状态名只有一份：后台、推送、App 页面三处用的是同一份，App 词条文件里同名的词条一字不差", () => {
    assert.deepEqual([...NOTIFICATION_STATUSES], SEVEN);
    assert.deepEqual(scope.NOTIFICATION_STATUSES, SEVEN);
    assert.equal(NOTIFICATION_STEPS.length, 7);
    for (const step of NOTIFICATION_STEPS) {
      // 页面上这一步用哪个词条：通知页（trackingStatus）和运单列表（mobileStatusKey）都是它
      assert.equal(trackingStatus(step.status), step.messageKey, step.status);
      assert.equal(mobileStatusKey(step.status, "pending"), step.messageKey, step.status);
      for (const language of ["th", "en"] as const) {
        // App 词条文件里的、页面真正显示的、后台推送用的，三个一字不差
        assert.equal(messages[language][step.messageKey], step[language], `messages.json ${language}.${step.messageKey} 跟 notification-steps.ts 对不上：两边要一起改`);
        assert.equal(dictionary[language][trackingStatus(step.status)], step[language]);
        assert.equal(notificationStepName(step.status)?.[language], step[language]);
        assert.ok(step[language].trim() === step[language] && step[language].length > 0);
      }
      assert.doesNotMatch(step.th + step.en, /[\u4e00-\u9fff]/);
      assert.match(step.th, /[\u0E00-\u0E7F]/);
    }
    assert.deepEqual(Object.keys(notificationStepMessages("th")).sort(), NOTIFICATION_STEPS.map((s) => s.messageKey).sort());
    assert.equal(notificationStepName("customsTH"), null);
    assert.equal(notificationStepName(""), null);
    // 页面别的词条没被动：除了这七个，整张词条表跟词条文件一模一样
    for (const language of ["th", "en"] as const) assert.deepEqual(dictionary[language], messages[language]);
    // 网页那边确实引用了共用的那一份，自己不再写七个步骤
    assert.match(read("apps/web/src/app/m/i18n.ts"), /notificationStepMessages\("en"\)[\s\S]*notificationStepMessages\("th"\)/);
    assert.match(read("apps/web/src/app/m/notifications-data.ts"), /new Set<string>\(NOTIFICATION_STATUSES\)/);
    assert.ok(!/"inVietnam"/.test(read("apps/web/src/app/m/notifications-data.ts")));
    // 后台没有第二份状态名：推送文件里不出现任何一步的泰语 / 英文叫法
    const push = read("apps/api/src/modules/push-devices/shipment-status-push.ts");
    for (const step of NOTIFICATION_STEPS) assert.ok(!push.includes(step.th) && !push.includes(`"${step.en}"`), `${step.status} 的叫法被抄进了推送文件`);
  });

  await check("T2 推送的文字和页面地址：逐条、子单、汇总；跟任务原文一个字不差；地址都过得了 safePushPath", () => {
    const one = ssp.buildShipmentStepPush("DHQAC10001", null, "outForDelivery");
    assert.deepEqual(one, {
      th: { title: "Double H", body: `พัสดุ DHQAC10001 : ${dictionary.th.statusOutForDelivery}` },
      en: { title: "Double H", body: `Shipment DHQAC10001: ${dictionary.en.statusOutForDelivery}` },
      path: "/m/orders/DHQAC10001",
    });
    assert.equal(one!.th.body, "พัสดุ DHQAC10001 : กำลังนำส่ง");
    assert.equal(one!.en.body, "Shipment DHQAC10001: Out for delivery");
    const child = ssp.buildShipmentStepPush("DHQAC10061-1", "DHQAC10061", "inWarehouseTH")!;
    assert.deepEqual([child.th.body, child.en.body, child.path], ["พัสดุ DHQAC10061-1 : ถึงคลังไทย", "Shipment DHQAC10061-1: At Thai warehouse", "/m/orders/DHQAC10061"]);
    // 没分柜的子单（2026-12-26）：正文写对外显示的号（原单号），点开的地址照旧
    const whole = ssp.buildShipmentStepPush("DHQAC10061-1", "DHQAC10061", "inWarehouseTH", "DHQAC10061")!;
    assert.deepEqual([whole.th.body, whole.en.body, whole.path], ["พัสดุ DHQAC10061 : ถึงคลังไทย", "Shipment DHQAC10061: At Thai warehouse", "/m/orders/DHQAC10061"]);
    // 显示号没查出来（空 / 没给）就照旧写子单自己的号，推送照发
    assert.equal(ssp.buildShipmentStepPush("DHQAC10061-1", "DHQAC10061", "inWarehouseTH", "")!.en.body, "Shipment DHQAC10061-1: At Thai warehouse");
    assert.equal(ssp.buildShipmentStepPush("DHQAC10061-1", "DHQAC10061", "inWarehouseTH", null)!.th.body, "พัสดุ DHQAC10061-1 : ถึงคลังไทย");
    // 和通知页点进去的地址是同一个
    const row = { id: "x", status: "inWarehouseTH", changedAt: "", itemName: null };
    assert.equal(child.path, notificationTrackingPath({ ...row, trackingNo: "DHQAC10061-1", parentTrackingNo: "DHQAC10061" }));
    assert.equal(one!.path, notificationTrackingPath({ ...row, trackingNo: "DHQAC10001", parentTrackingNo: null }));
    for (const status of SEVEN) {
      const m = ssp.buildShipmentStepPush("DH1", null, status)!;
      assert.deepEqual([m.th.title, m.en.title, m.th.body, m.en.body], ["Double H", "Double H", `พัสดุ DH1 : ${notificationStepName(status)!.th}`, `Shipment DH1: ${notificationStepName(status)!.en}`]);
      assert.equal(msg.safePushPath(m.path), m.path);
    }
    for (const status of ["customsTH", "loaded", "created", "", "DELIVERED"]) assert.equal(ssp.buildShipmentStepPush("DH1", null, status), null, status);
    assert.deepEqual(ssp.buildShipmentSummaryPush(5), {
      th: { title: "Double H", body: "พัสดุของคุณ 5 รายการมีความคืบหน้า" },
      en: { title: "Double H", body: "5 of your shipments have updates" },
      path: "/m/notifications",
    });
    assert.equal(msg.safePushPath("/m/notifications"), "/m/notifications");
    assert.equal(ssp.SHIPMENT_PUSH_MERGE_OVER, 3);
    // 文字模板跟任务原文对：源码里的泰文片段没有多打少打、没有看不见的字符
    const src = read("apps/api/src/modules/push-devices/shipment-status-push.ts");
    // 2026-12-26 起正文里的号是 shown（对外显示的号，没给就是 trackingNo）
    for (const piece of ["`พัสดุ ${shown} : ${name.th}`", "`Shipment ${shown}: ${name.en}`", "`พัสดุของคุณ ${count} รายการมีความคืบหน้า`", "`${count} of your shipments have updates`"]) {
      assert.ok(src.includes(piece), piece);
    }
    for (const rel of ["apps/api/src/modules/push-devices/shipment-status-push.ts", "packages/shared-types/notification-steps.ts"]) {
      assert.doesNotMatch(read(rel), /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u00A0\u0000-\u0008\u000B\u000C\u000E-\u001F]/, `${rel} 里有看不见的字符`);
    }
  });

  await check("T3 页面地址收紧：参数里夹带网址的丢掉，正常的保留", () => {
    for (const ok of ["/m/orders?q=10061", "/m/orders?q=SF123&tab=2", "/m/orders/DHQAC10061-1", "/m/notifications", "/m?x=1", "/m/orders?q=a.b-c_d~e,f+g%20h", "/m/orders?", "/m/orders?a=/x/y"]) {
      assert.equal(msg.safePushPath(ok), ok, `${ok} 应该保留`);
    }
    const bad = [
      "/m/login?next=//evil.com", "/m?u=https://evil.com", "/m?u=http://evil.com/m", "/m/orders?q=a@evil.com", "/m?next=@evil.com", "/m?t=12:30", "/m?u=javascript:alert(1)",
      "/m?u=https:evil.com", "/m?a=1&next=//evil.com", "/m?next=/x//y", "/m?u=https%3A%2F%2Fevil.com", "/m?u=https%3Aevil.com", "/m?u=a%40evil.com", "/m?next=%2F%2Fevil.com",
      "/m?u=https%3a//evil.com", "/m??next=//evil.com", "/m?x=1?u=mailto:a@b.c",
      // 上一轮就挡的照样挡
      "//evil.com/m", "https://evil.com/m", "/m//evil.com", "/m@evil.com", "/m:8080", "/m/../admin", "/admin", "/m/orders#frag",
    ];
    for (const b of bad) assert.equal(msg.safePushPath(b), null, `${b} 没被丢掉`);
  });

  await check("T4 开关：不填就是开；只有 off / false / 0 / no 是关", () => {
    assert.equal(ssp.SHIPMENT_PUSH_ENV, "APP_PUSH_SHIPMENT_STATUS");
    assert.equal(ssp.shipmentStatusPushEnabled({}), true);
    for (const v of ["", " ", "on", "true", "1", "yes", "ON"]) assert.equal(ssp.shipmentStatusPushEnabled({ APP_PUSH_SHIPMENT_STATUS: v }), true, JSON.stringify(v));
    for (const v of ["off", "OFF", " off ", "false", "0", "no"]) assert.equal(ssp.shipmentStatusPushEnabled({ APP_PUSH_SHIPMENT_STATUS: v }), false, JSON.stringify(v));
    assert.deepEqual([ssp.SHIPMENT_PUSH_INTERVAL_MS, ssp.SHIPMENT_PUSH_WINDOW_MS, ssp.SHIPMENT_PUSH_KEEP_MS], [60_000, 24 * 3600_000, 7 * 24 * 3600_000]);
    assert.ok(ssp.SHIPMENT_PUSH_MAX_MESSAGES < 500, "一次检查发的条数要比 send.ts 的排队上限小");
  });

  await check("T5 接线和规矩：main.ts 启动一次、关闭时先停；只取要用的列；不写状态记录、不加锁、不开事务", () => {
    const main = code("apps/api/src/main.ts");
    assert.match(main, /import \{ startShipmentStatusPushScheduler, stopShipmentStatusPushScheduler \} from "\.\/modules\/push-devices\/shipment-status-push";/);
    assert.equal((main.match(/startShipmentStatusPushScheduler\(\);/g) ?? []).length, 1);
    for (const signal of ["SIGINT", "SIGTERM"]) {
      assert.match(main, new RegExp(`process\\.on\\("${signal}", async \\(\\) => \\{[^}]*await stopShipmentStatusPushScheduler\\(\\);\\s*await prisma\\.\\$disconnect\\(\\);`), signal);
    }
    // 除了 send.ts 自己，货物状态只有这个文件调 sendPushToClient：推进状态的二十多个入口一个都没碰
    // （chat-reply-push.ts 是第 54 轮的客服回复推送，只发 chatReply 这一类，它的规矩在 test-push-chat-reply.ts）
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p); } };
    walk(path.join(ROOT, "apps/api/src"));
    const callers = files.filter((f) => /sendPushToClient/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(ROOT, f)).sort();
    assert.deepEqual(callers, ["apps/api/src/modules/push-devices/chat-reply-push.ts", "apps/api/src/modules/push-devices/send.ts", "apps/api/src/modules/push-devices/shipment-status-push.ts"]);
    assert.doesNotMatch(code("apps/api/src/modules/push-devices/chat-reply-push.ts"), /shipmentStatus/);
    const importers = files.filter((f) => /from "[^"]*shipment-status-push"/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(ROOT, f)).sort();
    assert.deepEqual(importers, ["apps/api/src/main.ts"]);

    const src = code("apps/api/src/modules/push-devices/shipment-status-push.ts");
    // 不取任何内部字段
    assert.doesNotMatch(src, /remark|nextStop|next_stop|operator|containerNo|container_no|itemName|item_name|receiver|products|\bname: true|clientName|batchNo/);
    // 不写状态记录、运单、订单；不加锁、不开事务
    assert.doesNotMatch(src, /statusLog\.(create|update|upsert|delete)|shipment\.(create|update|upsert|delete)|order\.(create|update|upsert|delete)/);
    assert.doesNotMatch(src, /FOR UPDATE|\$transaction|pg_advisory|LOCK TABLE/i);
    // 手写 SQL：只往 push_status_log_marks 写、删；status_logs 只读
    const sqlWrites = [...src.matchAll(/\b(INSERT INTO|DELETE FROM|UPDATE)\s+(\w+)/g)].map((m) => `${m[1]} ${m[2]}`);
    assert.deepEqual([...new Set(sqlWrites)].sort(), ["DELETE FROM push_status_log_marks", "INSERT INTO push_status_log_marks"]);
    assert.equal((src.match(/ON CONFLICT \(status_log_id\) DO NOTHING/g) ?? []).length, 3, "占位都要靠主键唯一");
    // 类别固定是货物状态
    assert.equal((src.match(/category: "shipmentStatus"/g) ?? []).length, (src.match(/sendPushToClient\(/g) ?? []).length);
    // 日志里不放运单号和正文
    for (const m of src.matchAll(/logger\.(info|warn|error)\(([^;]*);/g)) assert.doesNotMatch(m[2], /trackingNo|body|title|message\b|\.th\b|\.en\b/, m[2].slice(0, 60));
    // 测试用的参数正式运行时用不了
    assert.match(src, /if \(testOptions\) assertPushTestOnly\(/);
  });

  await check("T6 新表：设计图、迁移、体检清单三处一致；没有另起迁移；配置项透传进容器、两份示例都写了", () => {
    const schema = read("apps/api/prisma/schema.prisma");
    const model = schema.match(/^model PushStatusLogMark \{([\s\S]*?)^\}/m)?.[1] ?? "";
    assert.match(model, /^\s+statusLogId\s+String\s+@id\s+@map\("status_log_id"\)$/m);
    assert.match(model, /^\s+handledAt\s+DateTime\s+@default\(now\(\)\)\s+@map\("handled_at"\)$/m);
    assert.match(model, /^\s+@@index\(\[handledAt\]\)$/m);
    assert.match(model, /^\s+@@map\("push_status_log_marks"\)$/m);
    assert.equal([...model.matchAll(/ @map\("(\w+)"\)/g)].length, 2, "只有两列");
    const sql = read("apps/api/prisma/migrations/20261212_push_devices/migration.sql");
    const table = sql.match(/CREATE TABLE IF NOT EXISTS "push_status_log_marks" \(([\s\S]*?)\n\);/)?.[1] ?? "";
    assert.deepEqual([...table.matchAll(/^\s+"(\w+)" ([A-Z()0-9 _]+),?$/gm)].map((m) => `${m[1]} ${m[2]}`), ["status_log_id TEXT NOT NULL", "handled_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP"]);
    assert.match(table, /CONSTRAINT "push_status_log_marks_pkey" PRIMARY KEY \("status_log_id"\)/);
    assert.match(sql, /^CREATE INDEX IF NOT EXISTS "push_status_log_marks_handled_at_idx" ON "push_status_log_marks"\("handled_at"\);$/m);
    const bare = sql.replace(/--.*$/gm, "");
    assert.ok(!/\b(DROP|TRUNCATE|DELETE|UPDATE|ALTER|INSERT|REFERENCES)\b/i.test(bare), "迁移里有建表建索引以外的语句");
    assert.ok(!/"status_logs"/.test(bare), "迁移不许碰状态记录那张表");
    const drift = read("scripts/check-schema-drift.sql");
    assert.deepEqual([...drift.matchAll(/\('push_status_log_marks','(\w+)'\)/g)].map((m) => m[1]), ["status_log_id", "handled_at"]);
    assert.equal(fs.readdirSync(path.join(ROOT, "apps/api/prisma/migrations")).filter((d) => /push/.test(d) && d.startsWith("202612")).length, 1, "不许另起一份迁移");
    // 状态记录那张表的设计图没动：还是原来那几列、那一个索引
    const log = schema.match(/^model StatusLog \{([\s\S]*?)^\}/m)?.[1] ?? "";
    assert.deepEqual([...log.matchAll(/^\s+(\w+)\s+(?:String|DateTime)\??\s/gm)].map((m) => m[1]),
      ["id", "companyId", "shipmentId", "operatorId", "operatorRole", "operatorName", "fromStatus", "toStatus", "remark", "nextStop", "changedAt"]);
    assert.deepEqual([...log.matchAll(/@@\w+\([^)]*\)/g)].map((m) => m[0]), ["@@index([shipmentId, changedAt])", '@@map("status_logs")']);
    // 配置项
    const compose = read("docker-compose.yml");
    const api = compose.slice(compose.indexOf("\n  api:"), compose.indexOf("\n  web:") > 0 ? compose.indexOf("\n  web:") : undefined);
    assert.ok(api.includes("      APP_PUSH_SHIPMENT_STATUS: ${APP_PUSH_SHIPMENT_STATUS:-}"), "docker-compose.yml 的 api 没透传 APP_PUSH_SHIPMENT_STATUS");
    const section = (rel: string) => { const s = read(rel); return s.slice(s.indexOf("# APP_PUSH_SHIPMENT_STATUS"), s.indexOf("APP_PUSH_SHIPMENT_STATUS=\n") + 30); };
    for (const example of ["env.example", ".env.example"]) assert.match(read(example), /^APP_PUSH_SHIPMENT_STATUS=$/m, example);
    assert.ok(section("env.example").length > 100);
    assert.equal(section("env.example"), section(".env.example"));
  });

  await check("T7 通知页的查询用共用的口径，自己不再写七个步骤、订单范围和父单去重", () => {
    const routes = code("apps/api/src/modules/client-notifications/routes.ts");
    assert.match(routes, /import \{ NOTIFIABLE_ORDER, NOTIFICATION_STATUSES, stepsCoveredByChildren \} from "\.\/scope";/);
    assert.ok(!/"departed"|"approved"|EXCLUDE_FCL_ORDER/.test(routes));
    assert.match(routes, /\.\.\.NOTIFIABLE_ORDER,/);
    assert.match(routes, /stepsCoveredByChildren\(children\)/);
    assert.deepEqual(scope.NOTIFIABLE_ORDER.approvalStatus, { in: ["approved", "shipped", "received"] });
    assert.deepEqual(scope.NOTIFIABLE_ORDER.AND, [{ shipments: { none: { containerItems: { some: { container: { isFcl: true } } } } } }]);
    assert.deepEqual(scope.stepsCoveredByChildren([
      { parentTrackingNo: "P", statusLogs: [{ toStatus: "departed" }, { toStatus: "loaded" }] },
      { parentTrackingNo: "P", statusLogs: [{ toStatus: "departed" }, { toStatus: "delivered" }] },
      { parentTrackingNo: "Q", statusLogs: [{ toStatus: "delivered" }] },
      { parentTrackingNo: null, statusLogs: [{ toStatus: "inVietnam" }] },
    ]), [{ toStatus: "departed", parentTrackingNos: ["P"] }, { toStatus: "delivered", parentTrackingNos: ["P", "Q"] }]);
    // 推送那边用的也是这一份
    const push = code("apps/api/src/modules/push-devices/shipment-status-push.ts");
    assert.match(push, /import \{ NOTIFIABLE_ORDER, NOTIFICATION_STATUSES, stepsCoveredByChildren \} from "\.\.\/client-notifications\/scope";/);
    assert.ok(!/"departed"|"approved"|isFcl/.test(push));
  });

  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
