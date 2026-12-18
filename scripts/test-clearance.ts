/**
 * Double H App 尾货清仓第 70 轮（2026-12-14）不连库的那一半（连库的在 test-clearance-db.ts）。
 *
 *   R1 读请求：新建商品每个栏目的反面都挡（单位 / 仓库列表外、起批量 0 / 负数 / 小数、单价 0 / 负数 / 超上限、品名空 / 超长 / 换行、
 *      规格 / 内部备注超长）；改商品只认认得的栏目；退回必须写意见；权限键只认两个；客户列表每页最多 30
 *   R2 图片：只收 JPG / PNG / WebP，按文件开头认、和声明对不上 / GIF / 文本 / 空 / 超 2MB 都挡
 *   R3 入口：后台入口全部先过 admin / staff 再现读权限；开关权限、分类改动只给 admin；客户入口只给 client；
 *      不用登录的只有一个、限流、不看请求里的公司；接口不放在第 71 轮页面的 /staff/clearance/ 下面
 *   R4 实时通道：改数据的入口全部归 clearance，客户也收这一类
 *   R5 迁移 / 设计图 / 体检清单 / 记账号的列逐列一致；三把排队锁登记了、编号不撞
 *   R6 留给第 72、73 轮的两个函数：冻结数量（第 72 轮已接上询单：进行中、没到期的数量之和）、改库存走它和「已有 X 件被冻结」；卖完自动下架只改上架中库存 0 的
 *   R7 新文件里没有看不见的字符（CLAUDE.md 第 48 条）
 *
 * 用法：npm run test:clearance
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

function fake(kind: "jpeg" | "png" | "webp" | "gif" | "text", size = 300): string {
  const head: Record<string, Buffer> = {
    jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]),
    png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    webp: Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBPVP8 ")]),
    gif: Buffer.from("GIF89a"),
    text: Buffer.from("just some text, not an image"),
  };
  const b = Buffer.alloc(size, 0x41);
  head[kind].copy(b, 0);
  return b.toString("base64");
}

async function main(): Promise<void> {
  const products = await import("../apps/api/src/modules/clearance/products");
  const perms = await import("../apps/api/src/modules/clearance/permissions");
  const cats = await import("../apps/api/src/modules/clearance/categories");
  const client = await import("../apps/api/src/modules/clearance/client");
  const common = await import("../apps/api/src/modules/clearance/common");

  const good = {
    name: "test r70 ทดสอบ", categoryId: "cat_1", unitPriceSatang: 12550, unit: "piece", minOrderQty: 10, stock: 0,
    specText: "  ไซส์ M  ", warehouse: "guangzhou", internalNote: "",
  };
  const isErr = (r: unknown) => typeof r === "object" && r !== null && "error" in r;

  await check("R1 新建：合格的收（规格去首尾空格、空备注存成空），每个栏目的反面都挡", () => {
    const ok = products.parseProductCreate(good);
    assert.ok(!isErr(ok));
    assert.deepEqual(ok, { ...good, specText: "ไซส์ M", internalNote: null });
    assert.ok(!isErr(products.parseProductCreate({ ...good, name: "ก".repeat(120), unitPriceSatang: 1_000_000_000 })));
    const bad: Array<Record<string, unknown>> = [
      { unit: "bag" }, { unit: "PIECE" }, { warehouse: "shenzhen" }, { warehouse: "wh_yiwu_01" },
      { minOrderQty: 0 }, { minOrderQty: -1 }, { minOrderQty: 1.5 }, { minOrderQty: "10" }, { minOrderQty: 100_000_001 },
      { unitPriceSatang: 0 }, { unitPriceSatang: -1 }, { unitPriceSatang: 1_000_000_001 }, { unitPriceSatang: 99.5 }, { unitPriceSatang: null },
      { stock: -1 }, { stock: 0.5 }, { stock: undefined },
      { name: "" }, { name: "  " }, { name: "ก".repeat(121) }, { name: "a\nb" }, { name: 5 },
      { categoryId: "" }, { categoryId: "x".repeat(65) }, { categoryId: undefined },
      { specText: "ข".repeat(1001) }, { specText: 5 }, { internalNote: "ค".repeat(1001) },
    ];
    for (const over of bad) assert.ok(isErr(products.parseProductCreate({ ...good, ...over })), `没挡住：${JSON.stringify(over).slice(0, 60)}`);
  });

  await check("R1 改商品：要编号、至少一项；只认认得的栏目（公司、状态、建的人、浏览次数带了也不看）", () => {
    assert.ok(isErr(products.parseProductUpdate({ stock: 1 })));
    assert.ok(isErr(products.parseProductUpdate({ id: "p1" })));
    assert.ok(isErr(products.parseProductUpdate({ id: "p1", status: "listed", companyId: "x", createdBy: "y", viewCount: 9 })));
    const r = products.parseProductUpdate({ id: "p1", stock: 5, status: "listed", companyId: "x" });
    assert.deepEqual(r, { id: "p1", fields: { stock: 5 } });
    assert.ok(isErr(products.parseProductUpdate({ id: "p1", unit: "bag" })));
    assert.deepEqual(products.parseProductUpdate({ id: "p1", specText: null }), { id: "p1", fields: { specText: null } });
  });

  await check("R1 退回必须写意见（空格不算、最多 500 字）；权限键只认两个、开关必须是真假值；客户列表每页最多 30", () => {
    assert.ok(isErr(products.parseReject({ id: "p" })));
    assert.ok(isErr(products.parseReject({ id: "p", comment: "  " })));
    assert.ok(isErr(products.parseReject({ id: "p", comment: "ก".repeat(501) })));
    assert.deepEqual(products.parseReject({ id: "p", comment: " รูปไม่ชัด " }), { id: "p", comment: "รูปไม่ชัด" });
    assert.ok(isErr(perms.parsePermissionChange({ userId: "u", permission: "admin", enabled: true })));
    assert.ok(isErr(perms.parsePermissionChange({ userId: "u", permission: "clearance_review", enabled: 1 })));
    assert.deepEqual(perms.parsePermissionChange({ userId: "u", permission: "clearance_review", enabled: false, companyId: "x" }), { userId: "u", permission: "clearance_review", enabled: false });
    assert.deepEqual(client.parseClientListQuery({ pageSize: "500" }), { categoryId: null, page: 1, pageSize: 30 });
    assert.deepEqual(client.parseClientListQuery({ page: "-1", pageSize: "abc" }), { categoryId: null, page: 1, pageSize: 20 });
    assert.equal(client.parseClientListQuery({ categoryId: "x".repeat(65) }).categoryId, "__invalid__");
    assert.ok(isErr(cats.parseCategoryCreate({ name: "ก".repeat(61) })));
    assert.ok(isErr(cats.parseCategoryOrder({ ids: ["a", "a"] })));
  });

  await check("R2 图片：JPG / PNG / WebP 收；GIF、文本、对不上、空、超 2MB 都挡；没带商品编号也挡", () => {
    for (const [kind, mime] of [["jpeg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"]] as const) {
      assert.ok(!isErr(products.parseImageUpload({ productId: "p", image: { mime, base64: fake(kind) } })), kind);
    }
    const bad: unknown[] = [
      { productId: "p", image: { mime: "image/gif", base64: fake("gif") } },
      { productId: "p", image: { mime: "image/png", base64: fake("gif") } },
      { productId: "p", image: { mime: "image/jpeg", base64: fake("text") } },
      { productId: "p", image: { mime: "image/png", base64: fake("jpeg") } },
      { productId: "p", image: { mime: "image/jpeg", base64: "" } },
      { productId: "p", image: { mime: "image/jpeg", base64: fake("jpeg", 2 * 1024 * 1024 + 1) } },
      { productId: "p", image: { mime: "image/jpeg", base64: "data:image/jpeg;base64,AAAA" } },
      { image: { mime: "image/jpeg", base64: fake("jpeg") } },
    ];
    for (const b of bad) assert.ok(isErr(products.parseImageUpload(b)));
    assert.ok(!isErr(products.parseImageUpload({ productId: "p", image: { mime: "image/jpeg", base64: fake("jpeg", 2 * 1024 * 1024) } })), "正好 2MB 该收");
    assert.ok(isErr(products.parseImageOrder({ productId: "p", ids: Array.from({ length: 10 }, (_, i) => `i${i}`) })));
  });

  const routes = code(`${MOD}/routes.ts`);
  const endpoints = [...routes.matchAll(/app\.(get|post)\("([^"]+)", async \(req, res\) => \{([\s\S]*?)\n  \}\);/g)].map((m) => ({ method: m[1], path: m[2], body: m[3] }));
  await check("R3 入口：一共 25 个；后台的先过 admin / staff（gate 或 requireRole）；开关权限、分类改动只给 admin；客户的只给 client", () => {
    assert.equal(endpoints.length, 25, endpoints.map((e) => e.path).join("\n"));
    for (const e of endpoints) {
      if (e.path.startsWith("/admin/")) assert.match(e.body, /adminActor\(req, res\)/, e.path);
      else if (e.path.startsWith("/staff/")) assert.match(e.body, /await gate\(req, res, "(publish|review|any)"\)|requireRole\(req, res, \["admin", "staff"\]\)/, e.path);
      else if (e.path.endsWith("/public")) assert.ok(!/requireRole|req\.auth/.test(e.body), "不用登录的入口不该看登录信息");
      else assert.match(e.body, /requireRole\(req, res, \["client"\]\)/, e.path);
    }
    assert.match(routes, /const auth = requireRole\(req, res, \["admin", "staff"\]\);\s*if \(!auth\) return null;\s*const perms = await loadClearancePermissions\(auth\);/);
    assert.match(routes, /function adminActor[\s\S]{0,120}requireRole\(req, res, \["admin"\]\)/);
    const need = (p: string) => endpoints.find((e) => e.path === p)!.body.match(/gate\(req, res, "(\w+)"\)/)?.[1];
    for (const p of ["create", "update", "images/upload", "images/delete", "images/reorder", "submit"]) assert.equal(need(`/staff/clearance-products/${p}`), "publish", p);
    for (const p of ["pending", "approve", "reject"]) assert.equal(need(`/staff/clearance-review/${p}`), "review", p);
    for (const p of ["/staff/clearance-products/list", "/staff/clearance-products/detail", "/staff/clearance-products/offline", "/staff/clearance-categories/list"]) assert.equal(need(p), "any", p);
  });

  await check("R3 不用登录的只有两个（商品列表、分类列表）：按 IP 限流、公司只按规则定（不看请求）、只回五个字段；接口都不在 /staff/clearance/ 下面", () => {
    const pub = endpoints.filter((e) => !/requireRole|gate\(|adminActor/.test(e.body));
    assert.deepEqual(pub.map((e) => e.path), ["/client/clearance-products/public", "/client/clearance-categories/public"]);
    for (const e of pub) {
      assert.ok(e.body.includes(`checkRateLimit(rateLimitKey(ip, "${e.path}"), PUBLIC_CLEARANCE_RATE_LIMIT, 60_000)`), `${e.path} 没限流`);
      assert.match(e.body, /const companyId = await resolvePublicClearanceCompanyId\(\);/);
      assert.ok(!/req\.(body|auth|headers\.x-company|query\.company)/.test(e.body), `${e.path} 看了请求里的东西`);
    }
    assert.match(pub[1].body, /ok\(res, \{ items: await listPublicCategories\(companyId\) \}\);/);
    const resolver = code(`${MOD}/client.ts`).match(/export async function resolvePublicClearanceCompanyId[\s\S]*?\n\}/)![0];
    assert.ok(!/req|query|headers/.test(resolver), "认公司的时候看了请求");
    const mapping = code(`${MOD}/client.ts`).match(/const items: PublicClearanceItem\[\] = rows\.map\(\(r\) => \(\{([\s\S]*?)\}\)\);/)![1];
    assert.deepEqual([...mapping.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]), ["id", "mainImageUrl", "name", "unitPriceSatang", "unit"]);
    for (const e of endpoints) assert.ok(!e.path.startsWith("/staff/clearance/") && !e.path.startsWith("/admin/clearance/"), `${e.path} 跟第 71 轮页面撞网址`);
    assert.match(read("apps/api/src/main.ts"), /registerClearanceRoutes\(app\);/);
  });

  await check("R3 客户详情逐个字段列出：没有内部备注、建的人、审的人、浏览次数", () => {
    const src = code(`${MOD}/client.ts`);
    const ret = src.match(/export async function getClientClearanceDetail[\s\S]*?return \{([\s\S]*?)\};\n\}/)![1];
    const keys = [...ret.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]);
    // 第 99 轮加了 locationProvince（货在泰国哪个府；员工发的是 null），别的一个不多
    assert.deepEqual(keys, ["id", "images", "name", "unitPriceSatang", "unit", "minOrderQty", "availableQty", "specText", "warehouse", "categoryId", "categoryName", "locationProvince"]);
    assert.ok(!/\.\.\.row|\.\.\.r\b/.test(src), "客户这边不许整行展开");
    for (const k of ["internalNote", "createdBy", "reviewedBy", "viewCount"]) assert.ok(!new RegExp(`\\b${k}\\b`).test(src.replace(/view_count/g, "")), `client.ts 里出现了 ${k}`);
  });

  await check("R4 实时通道：25 个入口里改数据的全部归 clearance；客户也收 clearance；GET 不推", async () => {
    const { topicForWrite, REALTIME_TOPICS, CLIENT_TOPICS } = await import("../apps/api/src/modules/realtime/topics");
    assert.ok((REALTIME_TOPICS as readonly string[]).includes("clearance"));
    assert.ok(CLIENT_TOPICS.has("clearance"));
    const writes = endpoints.filter((e) => e.method === "post");
    assert.equal(writes.length, 14);
    for (const e of writes) assert.equal(topicForWrite(e.path), "clearance", e.path);
    assert.equal(topicForWrite("/staff/chat/send"), "chat", "别的归类被带歪了");
    assert.equal(topicForWrite("/admin/app-banners/upload"), "config");
  });

  await check("R5 迁移 / schema.prisma / 体检清单逐列一致；只建这四张表；默认分类五个名字顺序对；记账号的列登记了", () => {
    const sql = read("apps/api/prisma/migrations/20261214_clearance_products/migration.sql");
    const schema = read("apps/api/prisma/schema.prisma");
    const drift = read("scripts/check-schema-drift.sql");
    const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)" \(([\s\S]*?)\n\);/g)];
    assert.deepEqual(tables.map((t) => t[1]), ["clearance_categories", "clearance_products", "clearance_product_images", "staff_permissions"]);
    // 第 99 轮给 clearance_products 加的 6 列在 20261223_clearance_seller_upload 里（那份的逐列核对在 test-clearance-seller.ts），这里比第 70 轮的
    const R99_COLS = new Set(["seller_id", "seller_price_satang", "location_province", "pickup_address", "pickup_contact_name", "pickup_contact_phone"]);
    for (const [, table, body] of tables) {
      const cols = [...body.matchAll(/^\s+"(\w+)" /gm)].map((m) => m[1]);
      assert.deepEqual([...drift.matchAll(new RegExp(`\\('${table}','(\\w+)'\\)`, "g"))].map((m) => m[1]).filter((c) => !R99_COLS.has(c)), cols, `${table} 体检清单跟迁移对不上`);
      const end = schema.indexOf(`@@map("${table}")`);
      const model = schema.slice(schema.lastIndexOf("\nmodel ", end), end);
      const mapped = [...model.matchAll(/^\s+(\w+)\s+(String|Int|DateTime|Boolean)\??[^\n]*$/gm)].map((m) => m[0].match(/@map\("(\w+)"\)/)?.[1] ?? m[1]).filter((c) => !R99_COLS.has(c));
      assert.deepEqual(mapped, cols, `${table} 设计图跟迁移对不上`);
    }
    assert.match(drift, /共 83 张表 \/ 987 个字段/);
    const names = [...sql.matchAll(/\((\d), '([^']+)'\)/g)].map((m) => [Number(m[1]), m[2]]);
    assert.deepEqual(names, [[1, "เสื้อผ้า รองเท้า กระเป๋า"], [2, "ของใช้ในบ้าน"], [3, "อุปกรณ์เสริมอิเล็กทรอนิกส์"], [4, "ของเล่นและเครื่องเขียน"], [5, "อื่นๆ"]]);
    assert.match(sql, /ON CONFLICT \("id"\) DO NOTHING;/);
    const dirs = fs.readdirSync(path.join(ROOT, "apps/api/prisma/migrations")).sort();
    assert.ok(dirs.indexOf("20261214_clearance_products") > dirs.indexOf("20261213_app_banners"));
    const refs = read("apps/api/src/modules/admin/user-references.ts");
    for (const [t, c] of [["clearance_products", "created_by"], ["clearance_products", "reviewed_by"], ["staff_permissions", "user_id"], ["staff_permissions", "granted_by"]]) {
      assert.ok(refs.includes(`["${t}", "${c}"]`), `${t}.${c} 没登记`);
    }
  });

  await check("R5 三把排队锁：编号 83110 / 83111 / 83112 全仓只此一处；登记进 test-lock-order", () => {
    const all: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith(".ts")) all.push(...[...fs.readFileSync(full, "utf8").matchAll(/advisory_xact_lock(?:_shared)?\((\d+)/g)].map((m) => `${m[1]}@${path.relative(ROOT, full)}`));
      }
    };
    walk(path.join(ROOT, "apps/api/src"));
    for (const n of ["83110", "83111", "83112"]) {
      const hits = all.filter((h) => h.startsWith(`${n}@`));
      assert.deepEqual(hits, [`${n}@${MOD}/common.ts`], `${n} 撞号或没用：${hits.join(",")}`);
    }
    const lo = read("scripts/test-lock-order.ts");
    for (const [h, t] of [["lockClearanceCategories", "advisory_clearance_categories"], ["lockClearanceProduct", "advisory_clearance_product"], ["lockStaffPermission", "advisory_staff_permission"]]) {
      assert.match(lo, new RegExp(`^\\s+${h}: \\["${t}"\\],$`, "m"));
    }
    // 先后只有一种：改商品先分类后商品
    const upd = code(`${MOD}/products.ts`).match(/export async function updateProduct[\s\S]*?\n\}/)![0];
    assert.ok(upd.indexOf("lockClearanceCategories(") < upd.indexOf("lockClearanceProduct("));
  });

  await check("R6 冻结数量 = 本公司进行中（open / following / billed）、冻结没到期的询单数量之和（第 72 轮接上）；改库存锁里读它、低于就回「已有 X 件被冻结」；卖完自动下架只改上架中库存 0 的、写 SOLD_OUT", async () => {
    const asked: Array<Record<string, any>> = [];
    const fakeDb = { clearanceInquiry: { groupBy: async (a: Record<string, any>) => { asked.push(a); return [{ productId: "a", _sum: { qty: 7 } }]; } } } as never;
    const now = new Date("2026-12-14T10:00:00Z");
    const m = await products.getFrozenQuantities(fakeDb, "co", ["a", "b"], now);
    assert.deepEqual([...m.entries()], [["a", 7], ["b", 0]]);
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0].where, { companyId: "co", productId: { in: ["a", "b"] }, status: { in: ["open", "following", "billed"] }, frozenUntil: { gt: now } });
    assert.deepEqual(asked[0]._sum, { qty: true });
    assert.deepEqual([...(await products.getFrozenQuantities({} as never, "co", [])).entries()], [], "没有商品时不该查库");
    assert.equal(await products.getFrozenQuantity(fakeDb, "co", "b", now), 0);
    assert.equal(common.frozenMessage(3), "已有 3 件被冻结");
    assert.equal(common.categoryInUseMessage(2), "还有 2 件商品在这个分类");
    const upd = code(`${MOD}/products.ts`).match(/export async function updateProduct[\s\S]*?\n\}/)![0];
    assert.match(upd, /const frozen = await getFrozenQuantity\(tx, actor\.companyId, id\);\s*if \(data\.stock < frozen\) throw new BusinessError\(frozenMessage\(frozen\)\);/);
    assert.ok(upd.indexOf("getFrozenQuantity(") < upd.indexOf("clearanceProduct.update("));
    assert.match(upd, /if \(data\.stock === 0\) await offlineIfSoldOut\(tx, actor, id\);/);
    const calls: string[] = [];
    const fakeTx = (row: Record<string, unknown> | null) => ({
      clearanceProduct: {
        findUnique: async () => row,
        update: async (a: { data: Record<string, unknown> }) => { calls.push(`update:${JSON.stringify(a.data)}`); return { ...row, ...a.data }; },
      },
      auditLog: { create: async (a: { data: { action: string } }) => { calls.push(`audit:${a.data.action}`); } },
    }) as never;
    const base = { id: "p", companyId: "co", name: "n", categoryId: "c", unitPriceSatang: 1, unit: "piece", minOrderQty: 1, specText: null, warehouse: "yiwu", internalNote: null, offlineReason: null, rejectComment: null, createdBy: "s", reviewedBy: null, reviewedAt: null, listedAt: null, deletedAt: null };
    const actor = { companyId: "co", userId: "u", role: "client" };
    assert.equal(await products.offlineIfSoldOut(fakeTx({ ...base, status: "listed", stock: 1 }), actor, "p"), false);
    assert.equal(await products.offlineIfSoldOut(fakeTx({ ...base, status: "draft", stock: 0 }), actor, "p"), false);
    assert.equal(await products.offlineIfSoldOut(fakeTx(null), actor, "p"), false);
    assert.deepEqual(calls, []);
    assert.equal(await products.offlineIfSoldOut(fakeTx({ ...base, status: "listed", stock: 0 }), actor, "p"), true);
    assert.deepEqual(calls, ['update:{"status":"offline","offlineReason":"sold_out"}', "audit:SOLD_OUT"]);
  });

  await check("R7 新文件里没有看不见的字符 / 没分配的码位 / 特殊空格（CLAUDE.md 第 48 条）", () => {
    const filesToScan = [
      ...fs.readdirSync(path.join(ROOT, MOD)).map((f) => `${MOD}/${f}`),
      "apps/api/prisma/migrations/20261214_clearance_products/migration.sql",
      "scripts/test-clearance.ts", "scripts/test-clearance-db.ts",
    ];
    for (const f of filesToScan) {
      const text = read(f);
      const bad = [...text].filter((ch) => /[\p{Cf}\p{Cn}\p{Co}\u00a0\u2000-\u200b\u3000]/u.test(ch) || (/\p{Cc}/u.test(ch) && ch !== "\n"));
      assert.deepEqual(bad.map((c) => c.codePointAt(0)!.toString(16)), [], f);
    }
  });

  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
