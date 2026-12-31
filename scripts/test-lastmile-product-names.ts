/**
 * 尾端派送 / 派送单导出的「品名」要把全部产品名带出来（2026-09-10，老板反馈「品类不全」）。
 *
 * 病根：员工建单 / 客户预报单在有产品行时，订单的 itemName 只存**第一个产品名**
 * （orders/routes.ts 的 `products[0].itemName`），运单的 itemName 建单时根本不写（可能是空）。
 * 下游把它当整票品名用的地方，这里**真调路由**（Prisma 换成内存桩）逐个盯：
 *   ① 尾端派送卡片      GET /admin/lastmile/orders
 *   ② 客户签收单导出    GET /admin/lastmile/customer-export-data（分柜单不展开产品行那条路）
 *   ③ 整柜拆柜派送清单  GET /staff/loading-manifests/export-data（货拆在几个柜时不展开产品行）
 *
 * 2026-10-07 起（老板：整柜派送清单「没有分详细」）②③ 两个导出在「整张订单的货全在这一票」时
 * 也按产品展开 —— 现在整票装柜也会切出 -1 子单，原来一律不展开，等于所有装过柜的货都被压成一行。
 * 第 3c、4、4a、4c 项盯这条：整票的展开、拆开的不展开、合计数不变。
 *   ④ 可派送运单候选    真前端 fetchLastmileShipments → 真 GET /staff/shipments?all=1（翻两页）
 *   ⑤ 卡片上的「物流轨迹」子单页签  GET /client/shipments/track 的 children[]（Codex 2026-09-10 复核 P1）
 *
 * ⚠️ 桩是**严格**的（Codex 复核 P2 之后改）：
 *   · 只回 select / include 里点名的字段——查询里少选一个字段，这里就拿不到，测试当场红；
 *   · 没实现的模型 / 方法一被调到就抛错，不许静默通过。
 * ⚠️ 全程不连数据库：import 之前把 globalThis.__prisma 换成桩（照 test-client-status-group.ts 的写法）。
 */
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never?connect_timeout=1";
process.env.NODE_ENV = "test";

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { productNamesLabel } from "../packages/shared-types/product-names";

type Handler = (req: any, res: any) => Promise<void> | void;
const failures: string[] = [];
let total = 0;
async function check(name: string, body: () => Promise<void> | void): Promise<void> {
  total += 1;
  try { await body(); console.log(`  ✅ ${name}`); }
  catch (error) {
    failures.push(name);
    const message = error instanceof Error ? error.message : String(error);
    console.log(`  ❌ ${name}\n     ${message.split("\n").join("\n     ")}`);
  }
}

/* ── 严格桩：按 Prisma 的 select / include / orderBy / take 语义裁剪返回值 ── */
function sortBy(rows: any[], orderBy: any): any[] {
  if (!orderBy || !Array.isArray(rows)) return rows;
  const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const spec of specs) {
      const [key, dir] = Object.entries(spec as Record<string, string>)[0];
      const av = a[key], bv = b[key];
      if (av === bv) continue;
      const cmp = av > bv ? 1 : -1;
      return dir === "desc" ? -cmp : cmp;
    }
    return 0;
  });
}
/** select：只留点名的字段；include：标量全留、关系按子规则裁剪。两者都递归处理嵌套 */
function shape(row: any, args: any): any {
  if (row == null || !args) return row;
  const select = args.select as Record<string, any> | undefined;
  const include = args.include as Record<string, any> | undefined;
  const scalarsOnly = (v: any): any => {
    if (v == null || typeof v !== "object" || v instanceof Date) return v;
    if (Array.isArray(v)) return v.map(scalarsOnly);
    const out: any = {};
    for (const [key, value] of Object.entries(v)) if (value == null || typeof value !== "object" || value instanceof Date) out[key] = value;
    return out;
  };
  const relation = (value: any, spec: any) => {
    // 关系写成 `true`：只给那张表的标量，它下面的关系不给（Codex 第三轮 P3：原来原样带出整棵子树）
    if (spec === true) return scalarsOnly(value);
    if (spec == null) return value;
    let next = value;
    if (Array.isArray(next)) {
      next = sortBy(next, spec.orderBy);
      if (typeof spec.take === "number") next = next.slice(0, spec.take);
      return next.map((x: any) => shape(x, spec));
    }
    return shape(next, spec);
  };
  if (select) {
    const out: any = {};
    for (const [key, spec] of Object.entries(select)) {
      if (spec === false || spec == null) continue;
      out[key] = spec === true ? row[key] : relation(row[key], spec);
    }
    return out;
  }
  if (include) {
    // Prisma 的 include 语义：标量全给，**关系只给点名的**（Codex 第二轮 P2-1：原来 {...row} 把没 include 的关系也漏出去了）
    const isScalar = (v: any) => v == null || typeof v !== "object" || v instanceof Date;
    const out: any = {};
    for (const [key, value] of Object.entries(row)) if (isScalar(value)) out[key] = value;
    for (const [key, spec] of Object.entries(include)) {
      if (spec === false || spec == null) continue;
      out[key] = relation(row[key], spec);
    }
    return out;
  }
  // 既没 select 也没 include：只给标量，关系一律不给（跟 Prisma 一样）
  const out: any = {};
  for (const [key, value] of Object.entries(row)) if (value == null || typeof value !== "object" || value instanceof Date) out[key] = value;
  return out;
}
function strict(name: string, methods: Record<string, (args: any) => Promise<any>>) {
  return new Proxy(methods, {
    get(target, prop) {
      if (typeof prop === "symbol" || prop === "then") return undefined;
      if (!(prop in target)) throw new Error(`桩没实现 ${name}.${String(prop)}——路由多查了东西，先看是不是查询变了`);
      return target[prop as string];
    },
  });
}

/* ── 夹具：一张订单三个产品，第一个产品叫「鞋」——改前所有地方都只印「鞋」 ── */
const PRODUCTS = [
  { id: "p1", companyId: "c_001", orderId: "o1", itemName: "鞋", sortOrder: 0, packageCount: 2, lengthCm: 60, widthCm: 40, heightCm: 30, weightKg: 2, productQuantity: null, cargoType: "normal", domesticTrackingNo: "货拉拉" },
  { id: "p2", companyId: "c_001", orderId: "o1", itemName: "包", sortOrder: 1, packageCount: 2, lengthCm: 60, widthCm: 40, heightCm: 30, weightKg: 2, productQuantity: null, cargoType: "normal", domesticTrackingNo: "货拉拉" },
  { id: "p3", companyId: "c_001", orderId: "o1", itemName: "帽", sortOrder: 2, packageCount: 1, lengthCm: 60, widthCm: 40, heightCm: 30, weightKg: 2, productQuantity: null, cargoType: "normal", domesticTrackingNo: "货拉拉" },
  // 同名不同尺寸的第四行：拼出来只许出现一次「鞋」
  { id: "p4", companyId: "c_001", orderId: "o1", itemName: "鞋", sortOrder: 3, packageCount: 1, lengthCm: 50, widthCm: 40, heightCm: 30, weightKg: 2, productQuantity: null, cargoType: "normal", domesticTrackingNo: "货拉拉" },
];
const EXPECTED = "鞋 / 包 / 帽";
const client = { name: "客户一", phone: "0800000000", addresses: [] as any[] };
const orderBase = {
  id: "o1", orderNo: "NO-o1", clientId: "MARK1", itemName: "鞋", packageCount: 6, packageUnit: "box", weightKg: 12, volumeM3: 0.432,
  productQuantity: null, cargoType: "normal", transportMode: "sea", shipDate: "2026-09-01",
  receivableAmountCny: null, receivableCurrency: "CNY", paymentStatus: "unpaid",
  receiverNameTh: "收货人A", receiverPhoneTh: "0811111111", receiverAddressTh: "曼谷某路 1 号",
  client, products: PRODUCTS,
};

/** 整票（没分柜）运单 */
const wholeShipment = {
  id: "s1", orderId: "o1", trackingNo: "YW0001", parentTrackingNo: null, batchNo: null, containerNo: null, domesticTrackingNo: null,
  itemName: "鞋", packageCount: 6, packageUnit: "box", weightKg: 12, volumeM3: 0.432, remark: "", currentStatus: "inWarehouseTH",
  currentLocation: null, warehouseId: "wh_yiwu_01", updatedAt: new Date(0), createdAt: new Date(0), containerItems: [] as any[], statusLogs: [] as any[],
  order: { ...orderBase, shipments: [{ trackingNo: "YW0001", parentTrackingNo: null, packageCount: 6, weightKg: 12, volumeM3: 0.432 }] },
};
/** 分柜后的子单：客户单导出对它**不展开**产品行，整票只有一行 */
const childShipment = {
  ...wholeShipment,
  id: "s1c", trackingNo: "YW0001-1", parentTrackingNo: "YW0001", itemName: "鞋", packageCount: 2, weightKg: 4, volumeM3: 0.144,
  order: {
    ...orderBase,
    shipments: [
      { trackingNo: "YW0001", parentTrackingNo: null, packageCount: 4, weightKg: 8, volumeM3: 0.288 },
      { trackingNo: "YW0001-1", parentTrackingNo: "YW0001", packageCount: 2, weightKg: 4, volumeM3: 0.144 },
    ],
  },
};
/** 整票装柜：现在装柜一律切子单，整票装也会切出 -1，父单剩 0 件（2026-10-07） */
const wholeChild = {
  ...wholeShipment,
  id: "s1w", trackingNo: "YW0001-1", parentTrackingNo: "YW0001",
  order: {
    ...orderBase,
    shipments: [
      { trackingNo: "YW0001", parentTrackingNo: null, packageCount: 0, weightKg: 0, volumeM3: 0 },
      { trackingNo: "YW0001-1", parentTrackingNo: "YW0001", packageCount: 6, weightKg: 12, volumeM3: 0.432 },
    ],
  },
};
/** 没有产品行的老运单 */
const legacyOrder = { ...orderBase, id: "o9", orderNo: "NO-o9", itemName: "老单品名", products: [] as any[], shipments: [] as any[] };
const legacyShipment = { ...wholeShipment, id: "s9", orderId: "o9", trackingNo: "YW0009", itemName: "老单品名", order: legacyOrder };

/* ── 桩的数据源：各用例自己摆 ── */
let lastmileRows: any[] = [];
let lastmileQueries: any[] = [];       // adminLastmileOrder.findMany 收到的查询参数
let containerRow: any = null;
let shipmentPool: any[] = [];          // GET /staff/shipments 的列表
let trackParent: any = null;           // GET /client/shipments/track 的父单
let trackChildren: any[] = [];         // 它的子单

(globalThis as any).__prisma = new Proxy({
  orderProduct: strict("orderProduct", {
    async findMany(args) {
      const ids: string[] = args?.where?.orderId?.in ?? [];
      const rows = sortBy(PRODUCTS.filter((p) => ids.includes(p.orderId)), args?.orderBy);
      return rows.map((r) => shape(r, args));
    },
  }),
  orderProductImage: strict("orderProductImage", { async findMany() { return []; } }),
  // 2026-10-08：/staff/shipments 把 count + findMany 放进一个可重复读事务（删单那一刻看列表不 500）；事务里还是这几张表
  async $transaction(fn: any) { return typeof fn === "function" ? fn((globalThis as any).__prisma) : Promise.all(fn); },
  // 2026-12-30 没分柜不显示 -1 第二批：派送单 / 装柜记录和家底放进只读快照里读（shipments/read-snapshot.ts），事务一开头先声明只读；只认这一句
  async $executeRawUnsafe(sql: string) { assert.equal(sql, "SET TRANSACTION READ ONLY", `路由多了一句没见过的原生语句：${sql}`); return 0; },
  // 2026-09-28：签收单 / 轨迹多查一次本公司全部柜号（core/container-nos.ts，抹备注里的柜号用），跟品名无关；只认这一句
  async $queryRaw(strings: TemplateStringsArray) {
    const sql = strings.join("?").replace(/\s+/g, " ");
    // 2026-09-28 分支审查后这句还并上了运单 / 订单 / 集货任务的柜号（仍以 container_no 列名返回）；
    // 另一句取「看的这个客户自己的运单号」（这些不抹）
    if (/SELECT lower\(s\.tracking_no\) AS t FROM shipments s JOIN orders o ON o\.id = s\.order_id/.test(sql)) return [];
    // 2026-12-24 签收图多张：轨迹给签收图编号，第一张的版本在数据库里算（只回 id 和 md5 前 16 位，不把图读回来）；这里没有图
    if (/^ SELECT id, left\(md5\(sign_product_image_base64\), 16\) AS v FROM admin_lastmile_orders WHERE id IN \(\?\) AND company_id = \? AND sign_product_image_base64 IS NOT NULL AND sign_product_image_base64 <> '' ?$/.test(sql)) return [];
    // 2026-12-26 没分柜不显示 -1：签收单 / 轨迹查「对外显示的号」的家底（一句查完，shipments/display-tracking-no.ts）。这里只测品名，回空 = 照旧显示子单号
    if (/SELECT p\.tracking_no AS parent_tracking_no, .* FROM shipments AS p LEFT JOIN shipments AS c ON c\.parent_tracking_no = p\.tracking_no AND c\.company_id = p\.company_id WHERE p\.company_id = \? AND p\.parent_tracking_no IS NULL AND p\.tracking_no = ANY\(\?::text\[\]\)/.test(sql)) return [];
    assert.match(sql, /SELECT DISTINCT btrim\(v\.no\) AS container_no FROM \( SELECT c\.container_no AS no FROM containers c/, `路由多了一句没见过的原生查询：${sql}`);
    return [];
  },
  adminLastmileOrder: strict("adminLastmileOrder", {
    async findMany(args) {
      lastmileQueries.push(args); // 记下查询参数，第 2 项直接断言 select（Codex 第二轮 P2-2）
      // 列表接口第二次查询只取「有签收图的 id」：这里没有图，回空
      if (args?.where?.AND) return [];
      return lastmileRows.map((r) => shape(r, args));
    },
    async findFirst() { return null; },
  }),
  // 2026-12-24 签收图多张：补传的签收图表（列表数张数、轨迹给编号）。这里没有补传的图；数张数 / 给编号都不许把图本身查回来
  adminLastmileSignPhoto: strict("adminLastmileSignPhoto", {
    async findMany(args) { assert.ok(!args?.select?.content && args?.select, "签收图编号那次查询把图本身查回来了"); return []; },
    async groupBy(args) { assert.ok(!args?.select, "数张数那次查询不该 select 图"); return []; },
  }),
  container: strict("container", { async findFirst(args) { return shape(containerRow, args); } }),
  auditLog: strict("auditLog", { async findMany() { return []; } }),
  shipment: strict("shipment", {
    async count() { return shipmentPool.length; },
    async findFirst(args) { return shape(trackParent, args); },
    async findMany(args) {
      // 轨迹接口查子单
      if (args?.where?.parentTrackingNo) return trackChildren.map((r) => shape(r, args));
      // 列表接口的整票合计（total-metrics.ts）：只有 select 没有分页
      if (args?.select && args?.skip === undefined) return [];
      // /staff/shipments 列表本身：翻页
      const skip = args?.skip ?? 0, take = args?.take ?? shipmentPool.length;
      return shipmentPool.slice(skip, skip + take).map((r) => shape(r, args));
    },
  }),
}, {
  get(target, prop) {
    if (typeof prop === "symbol" || prop === "then") return undefined;
    if (!(prop in target)) throw new Error(`桩没实现模型 ${String(prop)}——路由多查了表，先看是不是查询变了`);
    return (target as any)[prop];
  },
});

/** 把真前端源码（TS 转 CJS）装进 vm 跑，fetch 直接打到真路由处理函数（照 test-attention-filter.ts 的写法） */
function loadWebModule(relative: string, fetchImpl: (input: string, init?: RequestInit) => Promise<Response>) {
  const root = process.cwd();
  const stored = new Map([["auth_session_v1", JSON.stringify({ userId: "staff1", companyId: "c_001", role: "staff", token: "fixture-token" })]]);
  const localStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k), key: (i: number) => [...stored.keys()][i] ?? null, get length() { return stored.size; } };
  const context = vm.createContext({ window: { localStorage, location: { pathname: "/staff" } }, console, URLSearchParams, Response, Request, Headers, AbortController, atob, setTimeout, clearTimeout, process: { env: {} }, fetch: fetchImpl });
  const cache = new Map<string, Record<string, any>>();
  function load(rel: string): Record<string, any> {
    const file = path.resolve(root, rel);
    if (cache.has(file)) return cache.get(file)!;
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const mod = { exports: {} }; cache.set(file, mod.exports);
    const require = (name: string) => { assert.ok(name.startsWith("."), "Unexpected external module: " + name); return load(path.resolve(path.dirname(file), name + (path.extname(name) ? "" : ".ts"))); };
    vm.runInContext(`(function(require,module,exports){${code}\n})`, context, { filename: file })(require, mod, mod.exports);
    return mod.exports;
  }
  return load(relative);
}

async function main(): Promise<void> {
  const routes = new Map<string, Handler>();
  const fakeApp: any = {
    get(p: string, h: Handler) { routes.set(`GET ${p}`, h); },
    post(p: string, h: Handler) { routes.set(`POST ${p}`, h); },
    put(p: string, h: Handler) { routes.set(`PUT ${p}`, h); },
    delete(p: string, h: Handler) { routes.set(`DELETE ${p}`, h); },
    listen() {},
  };
  const adminOps = await import("../apps/api/src/modules/admin-ops/routes");
  const manifests = await import("../apps/api/src/modules/loading-manifests/routes");
  const shipments = await import("../apps/api/src/modules/shipments/routes");
  const containers = await import("../apps/api/src/modules/containers/routes");
  (adminOps as any).registerAdminOpsRoutes(fakeApp);
  (manifests as any).registerLoadingManifestRoutes(fakeApp);
  (shipments as any).registerShipmentRoutes(fakeApp);
  (containers as any).registerContainerRoutes(fakeApp);
  const exporter = await import("../apps/web/src/modules/lastmile/exportDispatchWorkbooks");

  const staffAuth = { userId: "staff1", companyId: "c_001", role: "staff", name: "测试员工" };
  async function call(key: string, query: Record<string, string> = {}): Promise<{ status: number; data: any; raw: any }> {
    const handler = routes.get(key);
    assert.ok(handler, `没注册到 ${key}`);
    let status = 200;
    let payload: any = {};
    const res: any = { status(c: number) { status = c; return res; }, json(v: unknown) { payload = v; } };
    await handler!({ method: key.split(" ")[0], path: key.split(" ")[1], query, headers: {}, body: undefined, auth: staffAuth }, res);
    return { status, data: payload?.data ?? payload, raw: payload };
  }

  console.log("尾端派送 / 派送单的品名要带全部产品名");

  await check("1) 拼名字的共享函数：按录入顺序、去重、空的退回原品名", () => {
    assert.equal(productNamesLabel(PRODUCTS), EXPECTED);
    assert.equal(productNamesLabel([{ itemName: "帽", sortOrder: 2 }, { itemName: "鞋", sortOrder: 0 }]), "鞋 / 帽", "要按 sortOrder 排");
    assert.equal(productNamesLabel([], "老单品名"), "老单品名");
    assert.equal(productNamesLabel(undefined, "老单品名"), "老单品名");
    assert.equal(productNamesLabel([{ itemName: "  " }], "老单品名"), "老单品名", "全是空白当没有");
    assert.equal(productNamesLabel([{ itemName: " 鞋 " }, { itemName: "鞋" }]), "鞋", "前后空格要去掉再去重");
    // 变异自证：改前的行为（只取第一个）在这里必须是错的
    assert.notEqual(productNamesLabel(PRODUCTS), PRODUCTS[0].itemName, "只带出第一个产品名就是老病");
  });

  await check("2) 尾端派送卡片（GET /admin/lastmile/orders）：品名是三个产品全拼，且没把签收图查回来", async () => {
    lastmileRows = [{
      id: "lm1", deliveryNo: "WD000001", shipmentId: "s1", deliveryDate: "2026-09-10", carrierName: "自营",
      externalTrackingNo: "", driverName: "张三", licensePlate: "", phoneNumber: "", status: "DELIVERING", updatedAt: new Date(0),
      signImageBase64: "NEVER-SELECT-THIS",
      shipment: { ...wholeShipment, order: orderBase },
    }];
    lastmileQueries = [];
    const r = await call("GET /admin/lastmile/orders");
    assert.equal(r.status, 200, `应该 200，实际 ${r.status}`);
    assert.equal(r.data.items?.length, 1);
    assert.equal(r.data.items[0].itemName, EXPECTED, `卡片品名不对：${r.data.items[0].itemName}`);
    assert.equal(r.data.items[0].hasSignImage, false);
    assert.ok(!JSON.stringify(r.raw).includes("NEVER-SELECT-THIS"), "列表接口把签收图查回来了（8-22 那个 113MB 的坑）");
    // ⭐ 直接看 Prisma 查询参数，不只看响应（响应组装时会把多查的字段丢掉，看响应看不出「多查了」）
    const listQuery = lastmileQueries.find((q) => !q?.where?.AND);
    assert.ok(listQuery?.select, "列表查询必须用 select 点名字段，不许 include / 不写 select（会把签收图整列拖回来）");
    assert.notEqual(listQuery.select.signImageBase64, true, "列表查询把 signImageBase64 选进来了（8-22 那个 113MB 的坑）");
    assert.deepEqual(
      Object.keys(listQuery.select.shipment?.select?.order?.select?.products?.select ?? {}).sort(),
      ["itemName", "sortOrder"],
      "卡片只该多查产品的 itemName / sortOrder 两个字段，多一个都是白拖",
    );
    // 第二次「有没有签收图」的查询只许选 id（Codex 第三轮 P3）
    const flagQuery = lastmileQueries.find((q) => q?.where?.AND);
    assert.ok(flagQuery, "少了「有没有签收图」那次轻量查询");
    assert.deepEqual(Object.keys(flagQuery.select ?? {}), ["id"], "「有没有图」那次查询只许选 id，不许把图本身带回来");
  });

  await check("2b) 没有产品行的老运单 / 运单 itemName 为空：卡片退回原来的名字，不编造", async () => {
    lastmileRows = [
      { id: "lm2", deliveryNo: "WD000002", shipmentId: "s9", deliveryDate: "", carrierName: "自营", externalTrackingNo: "", driverName: "", licensePlate: "", phoneNumber: "", status: "DELIVERING", updatedAt: new Date(0), shipment: { ...legacyShipment, order: legacyOrder } },
      { id: "lm3", deliveryNo: "WD000002", shipmentId: "s9n", deliveryDate: "", carrierName: "自营", externalTrackingNo: "", driverName: "", licensePlate: "", phoneNumber: "", status: "DELIVERING", updatedAt: new Date(0), shipment: { ...legacyShipment, id: "s9n", trackingNo: "YW0009N", itemName: null, order: legacyOrder } },
    ];
    const r = await call("GET /admin/lastmile/orders");
    assert.equal(r.data.items[0].itemName, "老单品名");
    assert.equal(r.data.items[1].itemName, null, "运单没品名又没产品行：保持 null，前端显示「品名未填写」");
  });

  await check("3) 客户签收单（分柜子单，不展开产品行）：那一行的品名是三个产品全拼，件数是子单自己的", async () => {
    lastmileRows = [{
      id: "lm3", carrierName: "自营", driverName: "张三", licensePlate: "กท-1234", phoneNumber: "0800000000",
      deliveryDate: "2026-09-10", status: "DELIVERING", shipment: childShipment,
    }];
    const r = await call("GET /admin/lastmile/customer-export-data", { deliveryNo: "WD000003", clientId: "MARK1" });
    assert.equal(r.status, 200, `应该 200，实际 ${r.status}：${JSON.stringify(r.data).slice(0, 200)}`);
    const shipment = r.data.customers[0].shipments[0];
    assert.deepEqual(shipment.products, [], "分柜子单不该展开产品行（会把件数重复算回整票）");
    assert.equal(shipment.itemName, EXPECTED, `子单品名不对：${shipment.itemName}`);
    const lines = exporter.expandTemplateLines(r.data);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].itemName, EXPECTED);
    assert.equal(lines[0].packageCount, 2, "子单件数还是子单自己的 2");
  });

  await check("3b) 客户签收单（整票没分柜）：展开成一行一个产品，四行名字齐全", async () => {
    lastmileRows = [{
      id: "lm4", carrierName: "自营", driverName: "", licensePlate: "", phoneNumber: "",
      deliveryDate: "", status: "DELIVERING", shipment: wholeShipment,
    }];
    const r = await call("GET /admin/lastmile/customer-export-data", { deliveryNo: "WD000004", clientId: "MARK1" });
    assert.equal(r.status, 200);
    const shipment = r.data.customers[0].shipments[0];
    assert.equal(shipment.products.length, 4, "整票要展开全部产品行");
    assert.equal(shipment.itemName, EXPECTED);
    const lines = exporter.expandTemplateLines(r.data);
    assert.deepEqual(lines.map((l) => l.itemName), ["鞋", "包", "帽", "鞋"]);
    assert.equal(lines.reduce((s, l) => s + l.packageCount, 0), 6, "展开后件数合计仍是整票 6");
  });

  await check("3c) 客户签收单（整票装柜切出的 -1 子单，父单剩 0 件）：照样按产品展开，合计还是子单自己的", async () => {
    lastmileRows = [{
      id: "lm5", carrierName: "自营", driverName: "", licensePlate: "", phoneNumber: "",
      deliveryDate: "", status: "DELIVERING", shipment: wholeChild,
    }];
    const r = await call("GET /admin/lastmile/customer-export-data", { deliveryNo: "WD000005", clientId: "MARK1" });
    assert.equal(r.status, 200, `应该 200，实际 ${r.status}：${JSON.stringify(r.data).slice(0, 200)}`);
    const shipment = r.data.customers[0].shipments[0];
    assert.equal(shipment.products.length, 4, "整张订单都在这张子单里，要展开");
    assert.equal(shipment.productLinesKeepTotals, true, "分柜单展开要带标记，方数/重量按本票合计分摊");
    const lines = exporter.expandTemplateLines(r.data);
    assert.deepEqual(lines.map((l) => l.itemName), ["鞋", "包", "帽", "鞋"]);
    assert.equal(lines.reduce((s, l) => s + l.packageCount, 0), 6);
    assert.equal(Math.round(lines.reduce((s, l) => s + (l.volumeM3 ?? 0), 0) * 1000) / 1000, 0.432, "方数合计变了");
    assert.equal(lines.reduce((s, l) => s + (l.weightKg ?? 0), 0), 12, "重量合计变了");
  });

  await check("4) 整柜拆柜派送清单：整票装柜（-1 子单、父单 0 件）按产品一行一行展开，件数/方数/重量合计不变", async () => {
    containerRow = {
      id: "ct1", containerNo: "CT-2026-001", containerType: "40HQ", warehouseId: "wh_yiwu_01", transportMode: "sea",
      carrierName: "班次A", currentStatus: "loaded",
      items: [{ id: "ci1", loadedPieceCount: 6, loadedVolumeM3: 0.432, createdAt: new Date(0), shipment: wholeChild }],
    };
    const r = await call("GET /staff/loading-manifests/export-data", { id: "ct1" });
    assert.equal(r.status, 200, `应该 200，实际 ${r.status}：${JSON.stringify(r.data).slice(0, 200)}`);
    const shipment = r.data.customers[0].shipments[0];
    assert.equal(shipment.products.length, 4, "整张订单都在这一票，要带产品行");
    assert.equal(shipment.productLinesKeepTotals, true);
    // 合并行那几个字段照旧给（品名全拼、60/50 并排），件数 / 方数 / 重量是本柜实际装入的
    assert.equal(shipment.itemName, EXPECTED, `清单品名不对：${shipment.itemName}`);
    // 长宽高按产品对齐（2026-12-04，aligned-product-dims.ts）：两种尺寸 60×40×30、50×40×30，每列第 k 个是同一种的，
    // 所以宽是「40/40」不是「40」（原来三列各自去重，个数对不上）。整票展开时每行用产品自己的尺寸，这几个汇总值不印出来
    assert.equal(shipment.lengthCm, "60/50");
    assert.equal(shipment.widthCm, "40/40");
    assert.equal(shipment.heightCm, "30/30");
    assert.equal(shipment.packageCount, 6);
    assert.equal(shipment.volumeM3, 0.432);
    assert.equal(shipment.weightKg, 12);
    const lines = exporter.expandTemplateLines(r.data);
    assert.deepEqual(lines.map((l) => l.itemName), ["鞋", "包", "帽", "鞋"]);
    assert.deepEqual(lines.map((l) => l.packageCount), [2, 2, 1, 1]);
    assert.deepEqual(lines.map((l) => l.lengthCm), [60, 60, 60, 50], "每行是产品自己的长，不再是「60/50」");
    // 按「件数×长×宽×高」占比分 0.432：144000 : 144000 : 72000 : 60000
    assert.deepEqual(lines.map((l) => l.volumeM3), [0.148, 0.148, 0.074, 0.062]);
    assert.deepEqual(lines.map((l) => l.weightKg), [4, 4, 2, 2]);
  });

  await check("4a) 整柜清单：货拆在两个柜（这柜 2 件、父单还剩 4 件）→ 不展开，一行，数字是这柜自己的", async () => {
    containerRow = {
      id: "ct3", containerNo: "CT-2026-003", containerType: "40HQ", warehouseId: "wh_yiwu_01", transportMode: "sea",
      carrierName: "", currentStatus: "loaded",
      items: [{ id: "ci3", loadedPieceCount: 2, loadedVolumeM3: 0.144, createdAt: new Date(0), shipment: childShipment }],
    };
    const r = await call("GET /staff/loading-manifests/export-data", { id: "ct3" });
    assert.equal(r.status, 200);
    const shipment = r.data.customers[0].shipments[0];
    assert.deepEqual(shipment.products, [], "拆在两个柜的不许展开（会把整张订单 6 件印进这个只装了 2 件的柜）");
    assert.equal(shipment.productLinesKeepTotals, false);
    const lines = exporter.expandTemplateLines(r.data);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].itemName, EXPECTED);
    assert.equal(lines[0].packageCount, 2);
    assert.equal(lines[0].volumeM3, 0.144);
  });

  await check("4c) 判断「整张订单都在这一票」的边界：别处件数没填 / 产品行件数对不上 / 没产品行，一律不展开", async () => {
    const { holdsWholeOrder } = await import("../apps/api/src/modules/shipments/split-metrics");
    const family = [
      { trackingNo: "P", packageCount: 0 },
      { trackingNo: "P-1", packageCount: 6 },
    ];
    assert.equal(holdsWholeOrder("P-1", 6, family, PRODUCTS), true);
    assert.equal(holdsWholeOrder("P-1", 6, [{ trackingNo: "P", packageCount: null }, family[1]], PRODUCTS), false, "父单件数没填 = 不知道货在不在别处");
    assert.equal(holdsWholeOrder("P-1", 6, [...family, { trackingNo: "P-2", packageCount: 1 }], PRODUCTS), false, "别的子单还有货");
    assert.equal(holdsWholeOrder("P-1", 5, family, PRODUCTS), false, "装柜件数 ≠ 产品行合计");
    assert.equal(holdsWholeOrder("P-1", 6, family, []), false, "没产品行没得展开");
    assert.equal(holdsWholeOrder("P-1", 0, family, []), false);
    assert.equal(holdsWholeOrder("P-1", null, family, PRODUCTS), false);
  });

  await check("4b) 整柜清单里没有产品行的老运单：品名退回运单自己的，长宽高照旧留空", async () => {
    containerRow = {
      id: "ct2", containerNo: "CT-2026-002", containerType: "40HQ", warehouseId: "wh_yiwu_01", transportMode: "sea",
      carrierName: "", currentStatus: "loaded",
      items: [{ id: "ci2", loadedPieceCount: 1, loadedVolumeM3: 0.1, createdAt: new Date(0), shipment: legacyShipment }],
    };
    const r = await call("GET /staff/loading-manifests/export-data", { id: "ct2" });
    assert.equal(r.status, 200);
    const shipment = r.data.customers[0].shipments[0];
    assert.equal(shipment.itemName, "老单品名");
    assert.equal(shipment.lengthCm, null);
    assert.equal(exporter.expandTemplateLines(r.data)[0].lengthCm, null);
  });

  await check("5) 可派送候选列表：真前端 fetchLastmileShipments → 真 GET /staff/shipments?all=1，翻两页，父单/子单品名都全", async () => {
    const filler = Array.from({ length: 498 }, (_, i) => ({
      ...legacyShipment, id: `sf${i}`, orderId: "o9", trackingNo: `YW9${String(i).padStart(4, "0")}`,
    }));
    shipmentPool = [wholeShipment, childShipment, legacyShipment, ...filler];
    const pages: string[] = [];
    const api = loadWebModule("apps/web/src/services/business-api.ts", async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://fixture.invalid");
      assert.equal(url.pathname, "/staff/shipments");
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer fixture-token");
      const query: Record<string, string> = {}; url.searchParams.forEach((v, k) => { query[k] = v; });
      pages.push(query.page);
      assert.equal(query.all, "1", "候选列表必须带 all=1（子单也要能派）");
      const r = await call("GET /staff/shipments", query);
      return new Response(JSON.stringify(r.raw), { status: r.status });
    });
    const list = await api.fetchLastmileShipments();
    assert.equal(list.length, 501, `501 票要全拿到，实际 ${list.length}`);
    assert.deepEqual(pages, ["1", "2"], "501 票要翻两页");
    const byNo = new Map<string, any>(list.map((s: any) => [s.trackingNo, s] as [string, any]));
    assert.equal(byNo.get("YW0001")?.itemName, EXPECTED, "父单品名不全");
    assert.equal(byNo.get("YW0001-1")?.itemName, EXPECTED, "子单（同一张订单）品名不全");
    assert.equal(byNo.get("YW0009")?.itemName, "老单品名", "老单退回原品名");
    assert.equal(byNo.get("YW0001")?.packageCount, 6);
    assert.equal(byNo.get("YW0001-1")?.packageCount, 2, "子单件数还是子单自己的");
  });

  await check("6) 卡片「物流轨迹」的子单页签（GET /client/shipments/track）：子单品名带全，父单产品行不变", async () => {
    trackParent = wholeShipment;
    trackChildren = [
      { ...childShipment, statusLogs: [] },
      { ...childShipment, id: "s1d", trackingNo: "YW0001-2", itemName: null, packageCount: 1, statusLogs: [] },
    ];
    const r = await call("GET /client/shipments/track", { trackingNo: "YW0001" });
    assert.equal(r.status, 200, `应该 200，实际 ${r.status}：${JSON.stringify(r.data).slice(0, 200)}`);
    assert.deepEqual(r.data.products.map((p: any) => p.itemName), ["鞋", "包", "帽", "鞋"], "父单页签的产品行要原样");
    assert.equal(r.data.children?.length, 2);
    assert.equal(r.data.children[0].itemName, EXPECTED, `子单页签品名不对：${r.data.children[0].itemName}`);
    assert.equal(r.data.children[1].itemName, EXPECTED, "运单 itemName 为空的子单也要从订单产品行拼出来");
    assert.equal(r.data.children[0].packageCount, 2);
    assert.equal(r.data.children[1].packageCount, 1, "子单件数不许被父单的盖掉");
  });

  await check("7) 装柜管理柜内货物（GET /staff/loading-manifests/detail）：品名三个全拼，老单退回原品名（老板 9-10 追加）", async () => {
    containerRow = {
      id: "ct3", containerNo: "CT-2026-003", containerType: "40HQ", warehouseId: "wh_yiwu_01", transportMode: "sea",
      carrierName: "", currentStatus: "LOADING", sealedAt: null,
      items: [
        { id: "ci3", shipmentId: "s1", loadedPieceCount: 6, loadedVolumeM3: 0.432, createdAt: new Date(0), shipment: wholeShipment },
        { id: "ci4", shipmentId: "s9", loadedPieceCount: 1, loadedVolumeM3: 0.1, createdAt: new Date(1), shipment: legacyShipment },
      ],
    };
    const r = await call("GET /staff/loading-manifests/detail", { id: "ct3" });
    assert.equal(r.status, 200, `应该 200，实际 ${r.status}：${JSON.stringify(r.data).slice(0, 200)}`);
    assert.equal(r.data.bills.length, 2);
    assert.equal(r.data.bills[0].itemName, EXPECTED, `柜内货物品名不对：${r.data.bills[0].itemName}`);
    assert.equal(r.data.bills[0].loadedPieces, 6, "装入件数不许变");
    assert.equal(r.data.bills[0].packageCount, 6);
    assert.equal(r.data.bills[1].itemName, "老单品名");
  });

  await check("8) 运单列表（2026-09-11 老板点的第二件）：接口的 itemName 仍是存的那个，页面的搜索/导出自己拼全名", async () => {
    /**
     * ⚠️ 这一处**不能照前面几处在后端改** —— 运单列表的「详情」里有一个可编辑的品名输入框，
     * 它绑的就是这个接口返回的 itemName（buildShipmentOrderEditDraft → draft.itemName →
     * staff/page.tsx 的 <input value={draft.itemName}>）。后端要是直接回「鞋 / 包 / 帽」，
     * 员工一点保存就把这串字写回 order.itemName，**真把数据改脏**。
     * 所以接口保持原样，只在列表的搜索和导出上按产品行拼全名。
     */
    shipmentPool = [wholeShipment, childShipment, legacyShipment];
    const r = await call("GET /staff/shipments", { all: "1", pageSize: "500", page: "1" });
    assert.equal(r.status, 200, `应该 200，实际 ${r.status}`);
    const byNo = new Map<string, any>(r.data.items.map((i: any) => [i.trackingNo, i] as [string, any]));
    assert.equal(byNo.get("YW0001")?.itemName, "鞋", "接口的 itemName 必须还是存的第一个产品名，否则编辑框一保存就写脏数据");
    assert.equal(byNo.get("YW0009")?.itemName, "老单品名", "老单照旧");
    // 拼全名要用的产品行必须跟着下发，且带上顺序信息所需的行序
    assert.deepEqual(byNo.get("YW0001")?.products?.map((p: any) => p.itemName), ["鞋", "包", "帽", "鞋"]);
    assert.equal(productNamesLabel(byNo.get("YW0001").products, byNo.get("YW0001").itemName), EXPECTED);
    assert.equal(productNamesLabel(byNo.get("YW0009").products, byNo.get("YW0009").itemName), "老单品名");

    /**
     * ⚠️ 下面是**扫源码**，只能证明「页面里写了」，证明不了运行时
     *（跟 test-frontend-guards.ts 第 ③ 类一个性质，包进 if(false) 就抓不到）。
     * 真正的运行时验收走浏览器：三端各搜一次后续产品名、各导一次 Excel。
     */
    const pages: Array<[string, string]> = [
      ["管理端运单列表", "apps/web/src/app/admin/page.tsx"],
      ["客户端预报单列表", "apps/web/src/app/client/page.tsx"],
    ];
    for (const [label, file] of pages) {
      const code = fs.readFileSync(path.resolve(file), "utf8");
      assert.ok(code.includes('from "../../../../../packages/shared-types/product-names"'), `${label} 没引入共享的拼名字函数`);
      assert.ok(/品名: productNamesLabel\(|productNamesLabel\(item\.products|productNamesLabel\(o\.products/.test(code), `${label} 的品名没走共享函数`);
    }
    /* 员工端运单列表（2026-12-21 导出改成一种产品一行）：导出每行写这条产品行自己的品名，几行加起来就是全部产品名
       （产品行品名空着只有第一行退回整票的品名，第二行以后写「-」），没有产品行的老单退回原来的 itemName；搜索照旧按拼好的全名搜（staffShipmentFilterRow 里用共享函数）。 */
    const staffExport = fs.readFileSync(path.resolve("apps/web/src/modules/shipment/waybill-excel-export.ts"), "utf8");
    assert.ok(staffExport.includes('itemName: (p.itemName ?? "").trim() || (i === 0 ? (item.itemName ?? "").trim() : "") || "-"'), "员工端导出每条产品行要写它自己的品名（空着只有第一行退回整票的）");
    assert.ok(staffExport.includes('itemName: (item.itemName ?? "").trim() || "-"'), "员工端导出没有产品行的老单要退回原来的品名");
    const filterRow = fs.readFileSync(path.resolve("apps/web/src/modules/shipment/export-filter.ts"), "utf8");
    assert.ok(/export function staffShipmentFilterRow[\s\S]*?productNamesLabel\(item\.products/.test(filterRow), "员工端运单列表的搜索没走共享的拼名字函数");
    const staff = fs.readFileSync(path.resolve("apps/web/src/app/staff/page.tsx"), "utf8");
    assert.ok(staff.includes("buildWaybillExcelSheet(source, minVolumeMap)"), "员工端导出没接上那张表");
    assert.ok(staff.includes("value={draft.itemName}"), "编辑框必须继续绑原样的 itemName，不许换成拼好的全名");
    const utils = fs.readFileSync(path.resolve("apps/web/src/modules/staff/utils.ts"), "utf8");
    assert.ok(utils.includes("itemName: item.itemName ?? \"\""), "编辑草稿必须继续取接口原样的 itemName");
  });

  console.log(`\n共 ${total} 项，失败 ${failures.length} 项`);
  if (failures.length > 0) {
    console.log("失败：\n  - " + failures.join("\n  - "));
    process.exit(1);
  }
  console.log("✅ 全部通过");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
