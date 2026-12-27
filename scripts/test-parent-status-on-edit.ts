/**
 * 改了原单「还剩几箱」以后，原单状态跟着重算（2026-12-27，计划书 #1；老板「改吧，不推送」）—— 不连库那一半。
 *
 *  1 规矩表：resyncParentStatusAfterPieceEdit 在假库上逐条跑（改完 0 箱跟子单、0 → 有货退回已入库、别的一律不动；陆运按陆运流程）
 *  2 不推送：整个函数碰都不碰轨迹表（假库里压根没有 statusLog，碰了就报错）
 *  3 三处接线：编辑运单、管理员旧编辑框、预报单收货 —— 都在「写完运单」之后、同一个事务里调；拿的是改之前 / 写进去的那两个箱数
 *  4 CI：package.json 和 ci.yml 都挂上了这两个测试
 * 连库那一半在 test-parent-status-on-edit-db.ts（真接口、并发）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pickSlowestStatus, resyncParentStatusAfterPieceEdit, syncParentStatusFromChildren } from "../apps/api/src/modules/shipments/parent-status";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const failures: string[] = [];
let ran = 0;
async function check(name: string, body: () => Promise<void> | void): Promise<void> {
  ran += 1;
  try { await body(); console.log(`  ✅ ${name}`); }
  catch (e) { failures.push(name); console.log(`  ❌ ${name}\n     ${(e instanceof Error ? e.message : String(e)).split("\n").slice(0, 8).join("\n     ")}`); }
}

type Ship = { id: string; trackingNo: string; parentTrackingNo: string | null; companyId: string; orderId: string; currentStatus: string; packageCount: number | null; transportMode: string };
/** 只够这个函数（和它里面调的 syncParentStatusFromChildren）用的假库；没有 statusLog —— 碰了就报错 */
function fakeTx(ships: Ship[], lastmile: string[] = [], orders: Record<string, { transportMode: string | null }> = {}) {
  const writes: Array<{ id: string; currentStatus: string }> = [];
  /** 读了哪几张订单（看「原单记了海陆运就不去读订单」） */
  const orderReads: string[] = [];
  const match = (s: Ship, where: any) => Object.entries(where).every(([k, v]) => (s as any)[k] === v);
  const tx: any = {
    writes,
    $queryRaw: async () => [{ id: "locked" }],
    shipment: {
      findFirst: async ({ where }: any) => ships.find((s) => match(s, where)) ?? null,
      findMany: async ({ where }: any) => ships.filter((s) => match(s, where)),
      count: async ({ where }: any) => ships.filter((s) => match(s, where)).length,
      update: async ({ where, data }: any) => {
        const s = ships.find((x) => x.id === where.id)!;
        if (data.currentStatus) { s.currentStatus = data.currentStatus; writes.push({ id: s.id, currentStatus: data.currentStatus }); }
        return s;
      },
    },
    adminLastmileOrder: { count: async ({ where }: any) => lastmile.filter((id) => id === where.shipmentId).length },
    order: { findFirst: async ({ where }: any) => { orderReads.push(where.id); return orders[where.id] ?? null; } },
    orderReads,
  };
  return tx;
}
const fam = (parentStatus: string, parentPkg: number | null, kids: string[], mode = "sea"): Ship[] => [
  { id: "p", trackingNo: "P", parentTrackingNo: null, companyId: "c", orderId: "o1", currentStatus: parentStatus, packageCount: parentPkg, transportMode: mode },
  ...kids.map((st, i) => ({ id: `k${i}`, trackingNo: `P-${i + 1}`, parentTrackingNo: "P", companyId: "c", orderId: "o1", currentStatus: st, packageCount: 1, transportMode: mode })),
];
const run = (tx: any, before: number | null | undefined, after: number | null | undefined) =>
  resyncParentStatusAfterPieceEdit(tx, { parentTrackingNo: "P", companyId: "c", beforePackageCount: before, afterPackageCount: after });

async function main(): Promise<void> {
  console.log("【1 规矩表】");
  await check("1a 改完原单 0 箱（原来 1 箱）、有子单 → 跟最慢的子单（一张已发运、一张已装柜 → 已装柜）", async () => {
    const ships = fam("inWarehouseCN", 0, ["departed", "loaded"]);
    const tx = fakeTx(ships);
    assert.equal(await run(tx, 1, 0), "synced");
    assert.equal(ships[0].currentStatus, "loaded");
  });
  await check("1b 原单从 0 箱变成有货、货往前走过（已装柜 / 已发运 / 已到泰国仓 / 已签收）→ 退回已入库", async () => {
    for (const st of ["loaded", "departed", "inWarehouseTH", "outForDelivery", "delivered"]) {
      const ships = fam(st, 1, ["loaded"]);
      assert.equal(await run(fakeTx(ships), 0, 1), "reverted", st);
      assert.equal(ships[0].currentStatus, "inWarehouseCN", st);
    }
  });
  await check("1c 原单从 0 箱变成有货、但状态是 已创建 / 已入库 / 暂缓装柜 / 待入库 / 异常 / 退回 / 取消 / 转出 → 不动", async () => {
    for (const st of ["created", "inWarehouseCN", "holdLoading", "pendingInbound", "exception", "returned", "cancelled", "originTransferPending", "originTransferred"]) {
      const ships = fam(st, 1, ["loaded"]);
      const tx = fakeTx(ships);
      assert.equal(await run(tx, 0, 1), "none", st);
      assert.deepEqual(tx.writes, [], st);
    }
  });
  await check("1d 陆运按陆运流程：「过境越南」算往前走过 → 退回；海运才有的「已发运」写在陆运单上（串了流程）→ 不动", async () => {
    const a = fam("inVietnam", 1, ["inVietnam"], "land");
    assert.equal(await run(fakeTx(a), 0, 1), "reverted");
    const b = fam("departed", 1, ["departed"], "land");
    assert.equal(await run(fakeTx(b), 0, 1), "none");
  });
  await check("1e 不动的几种：没改箱数（undefined）、箱数没变、没有子单、原单本来就有货（3 → 4）、原单件数 null → 0（null 按 0 算，等于没变）", async () => {
    for (const [label, ships, before, after] of [
      ["没改箱数", fam("loaded", 0, ["loaded"]), 0, undefined],
      ["箱数没变", fam("inWarehouseCN", 0, ["loaded"]), 0, 0],
      ["没有子单", fam("departed", 0, []), 3, 0],
      ["原单本来就有货", fam("departed", 4, ["loaded"]), 3, 4],
      ["null → 0", fam("inWarehouseCN", 0, ["loaded"]), null, 0],
    ] as const) {
      const tx = fakeTx(ships as Ship[]);
      assert.equal(await run(tx, before as any, after as any), "none", label);
      assert.deepEqual(tx.writes, [], label);
    }
  });
  await check("1f 原单自己上过派送单（9-17 那 10 票的样子）→ 两个方向都不动", async () => {
    for (const [before, after, st] of [[1, 0, "inWarehouseCN"], [0, 1, "delivered"]] as const) {
      const ships = fam(st, after, ["inWarehouseTH"]);
      const tx = fakeTx(ships, ["p"]);
      assert.equal(await run(tx, before, after), "none");
      assert.deepEqual(tx.writes, []);
    }
  });
  await check("1g 找不到这张原单（或者它其实是子单）→ 不动", async () => {
    const ships = fam("loaded", 1, ["loaded"]);
    ships[0].parentTrackingNo = "X"; // 「原单」自己记着上级：不是原单
    const tx = fakeTx(ships);
    assert.equal(await run(tx, 0, 1), "none");
  });

  await check("1h 改完原单 0 箱、但原单是 异常 / 退回 / 取消 / 待入库 / 转出 → 也不跟子单（dsh 第 1 轮：不把问题藏起来、不把终止的单救活）", async () => {
    for (const st of ["exception", "returned", "cancelled", "pendingInbound", "originTransferPending", "originTransferred"]) {
      const ships = fam(st, 0, ["loaded"]);
      const tx = fakeTx(ships);
      assert.equal(await run(tx, 1, 0), "none", st);
      assert.deepEqual(tx.writes, [], st);
    }
  });
  await check("1i 原单没记海运陆运、订单记着陆运（老数据）：按陆运流程判断 →「过境越南」退回已入库（dsh 第 1 轮）", async () => {
    const ships = fam("inVietnam", 1, ["inVietnam"], "land");
    (ships[0] as any).transportMode = null;
    assert.equal(await run(fakeTx(ships, [], { o1: { transportMode: "land" } }), 0, 1), "reverted");
    assert.equal(ships[0].currentStatus, "inWarehouseCN");
  });

  await check("1j 改完原单 0 箱、原单没记海陆运、订单是陆运：跟子单时按陆运流程比（Codex / dsh 第 2 轮）——「已装柜」+「过境越南」→ 已装柜", async () => {
    const ships = fam("inWarehouseCN", 0, ["loaded", "inVietnam"], "land");
    (ships[0] as any).transportMode = null;
    assert.equal(await run(fakeTx(ships, [], { o1: { transportMode: "land" } }), 1, 0), "synced");
    assert.equal(ships[0].currentStatus, "loaded");
  });
  await check("1k 家里有挂错订单的子单（历史脏数据）：两个方向都不动（Codex 第 2 轮）", async () => {
    for (const [st, pkg, before] of [["inWarehouseCN", 0, 1], ["loaded", 1, 0]] as const) {
      const ships = fam(st, pkg, ["departed", "loaded"]);
      ships[1].orderId = "o2"; // 一张子单挂在别的订单上
      const tx = fakeTx(ships);
      assert.equal(await run(tx, before, pkg), "none", `${before} → ${pkg}`);
      assert.deepEqual(tx.writes, []);
    }
  });
  await check("1l 改完剩几箱以锁里读到的为准（dsh 第 2 轮）：调用方传的是旧的 0、库里其实已经是 1 箱 → 按 0 → 1 退回已入库", async () => {
    const ships = fam("loaded", 1, ["loaded"]);
    assert.equal(await run(fakeTx(ships), 0, 0), "reverted");
    assert.equal(ships[0].currentStatus, "inWarehouseCN");
  });

  await check("1m 比快慢：陆运也认「预约派送」，排在「已到泰国仓」和「派送中」之间（Codex 第 3 轮）；海运照旧", () => {
    assert.equal(pickSlowestStatus(["inWarehouseTH", "deliveryBooked"], "land"), "inWarehouseTH", "陆运：还有一张在泰国仓，整票就是泰国仓");
    assert.equal(pickSlowestStatus(["deliveryBooked", "outForDelivery"], "land"), "deliveryBooked");
    assert.equal(pickSlowestStatus(["deliveryBooked", "delivered"], "land"), "deliveryBooked");
    assert.equal(pickSlowestStatus(["inWarehouseTH", "deliveryBooked"], "sea"), "inWarehouseTH", "海运照旧");
    assert.equal(pickSlowestStatus(["inVietnam", "loaded"], "land"), "loaded", "陆运别的步骤照旧");
  });
  await check("1n 陆运原单「预约派送」、从 0 箱变成有货 → 算往前走过，退回已入库（Codex 第 3 轮）", async () => {
    const ships = fam("deliveryBooked", 1, ["deliveryBooked"], "land");
    assert.equal(await run(fakeTx(ships), 0, 1), "reverted");
    assert.equal(ships[0].currentStatus, "inWarehouseCN");
  });
  await check("1o 陆运改到原单 0 箱、子单一张泰国仓一张预约派送 → 跟泰国仓（Codex 第 3 轮）", async () => {
    const ships = fam("inWarehouseCN", 0, ["inWarehouseTH", "deliveryBooked"], "land");
    assert.equal(await run(fakeTx(ships), 1, 0), "synced");
    assert.equal(ships[0].currentStatus, "inWarehouseTH");
  });
  await check("1p 直接调 syncParentStatusFromChildren（装柜、推柜子、派送走的就是它，dsh 第 3 轮）：原单没记海陆运看订单；原单记了就不去读订单（第 3 轮：别每张都多读）", async () => {
    const a = fam("inWarehouseCN", 0, ["loaded", "inVietnam"], "land");
    (a[0] as any).transportMode = null;
    const ta = fakeTx(a, [], { o1: { transportMode: "land" } });
    assert.equal(await syncParentStatusFromChildren(ta, "P", "c"), "loaded");
    assert.deepEqual(ta.orderReads, ["o1"]);
    const b = fam("inWarehouseCN", 0, ["loaded", "departed"], "sea");
    const tb = fakeTx(b, [], { o1: { transportMode: "land" } });
    assert.equal(await syncParentStatusFromChildren(tb, "P", "c"), "loaded");
    assert.deepEqual(tb.orderReads, [], "原单记了海运：不读订单");
  });
  await check("1q 调用方传了 null（= 0 箱）也照样往下、以锁里读到的为准（dsh 第 3 轮）；只有没传（undefined）才算没改", async () => {
    const ships = fam("loaded", 1, ["loaded"]);
    assert.equal(await run(fakeTx(ships), 0, null), "reverted");
    const ships2 = fam("loaded", 1, ["loaded"]);
    const tx2 = fakeTx(ships2);
    assert.equal(await run(tx2, 0, undefined), "none");
    assert.deepEqual(tx2.writes, []);
  });

  await check("1r 读原单时不顺带读订单（Codex 第 4 轮：假库不看 select，上一条照不出「把订单关联加回去」）：两个函数读原单那句的 select 里都没有 order", () => {
    const src = read("apps/api/src/modules/shipments/parent-status.ts");
    const syncBody = src.slice(src.indexOf("export async function syncParentStatusFromChildren"), src.indexOf("export type PieceEditArgs"));
    const resyncBody = src.slice(src.indexOf("export async function resyncParentStatusAfterPieceEdit"));
    for (const [name, body] of [["syncParentStatusFromChildren", syncBody], ["resyncParentStatusAfterPieceEdit", resyncBody]] as const) {
      const selects = body.match(/tx\.shipment\.findFirst\(\{[\s\S]*?select: \{([^}]*)\}/g) ?? [];
      assert.ok(selects.length >= 1, `${name}：找不到读原单那句`);
      for (const sel of selects) assert.doesNotMatch(sel, /\border\s*:/, `${name}：读原单时顺带读了订单 —— 原单记了海陆运就不该去读`);
      assert.match(body, /parent\.transportMode \?\? \(await orderTransportMode\(tx, parent\.orderId\)\)/, `${name}：原单没记海陆运时才去读订单`);
    }
  });

  console.log("\n【2 不推送】");
  await check("2 函数本身不写轨迹（推送、通知都是看轨迹发的）：源码里一个 statusLog 都没有", () => {
    const src = read("apps/api/src/modules/shipments/parent-status.ts");
    const body = src.slice(src.indexOf("export async function resyncParentStatusAfterPieceEdit"));
    assert.ok(body.length > 100, "找不到函数");
    assert.doesNotMatch(body, /statusLog/);
  });
  await check("2b 函数第一件事锁住这张原单（Codex 第 1、2 轮）：FOR UPDATE 排在所有提前返回、读原单、改原单前面", () => {
    const src = read("apps/api/src/modules/shipments/parent-status.ts");
    const body = src.slice(src.indexOf("export async function resyncParentStatusAfterPieceEdit"));
    const lock = body.search(/SELECT id FROM shipments\s+WHERE tracking_no = \$\{parentTrackingNo\} AND company_id = \$\{companyId\}\s+FOR UPDATE/);
    assert.ok(lock > 0, "函数里找不到锁原单那一句");
    assert.ok(lock < body.indexOf("return \"none\""), "锁要排在所有提前返回之前（调用它就一定锁了原单，跟加锁顺序测试里登记的一致）");
    assert.ok(lock < body.indexOf("tx.shipment.findFirst"), "锁要在读原单之前");
    assert.ok(lock < body.indexOf("tx.shipment.update"), "锁要在改原单之前");
  });

  console.log("\n【3 三处接线】");
  /** 截出一个接口的处理函数（从注册那一行到下一个 app.xxx(" 注册） */
  const handler = (rel: string, route: string) => {
    const src = read(rel);
    const i = src.indexOf(`app.post("${route}"`);
    assert.ok(i >= 0, `${rel} 里找不到 ${route}`);
    const j = src.indexOf("\n  app.", i + 10);
    return src.slice(i, j > 0 ? j : undefined);
  };
  await check("3a 编辑运单（/admin/orders/update）：写完原单（packageCount: parentPackageCount）之后调，拿锁里读的「改之前」箱数和写进去的剩余箱数", () => {
    const h = handler("apps/api/src/modules/admin/routes.ts", "/admin/orders/update");
    const write = h.indexOf("packageCount: parentPackageCount,");
    const callAt = h.indexOf("resyncParentStatusAfterPieceEdit(tx,");
    assert.ok(write > 0 && callAt > write, "要在写原单之后调");
    assert.match(h.slice(callAt, callAt + 400), /beforePackageCount: resyncParent\.packageCount,\s*afterPackageCount: parentPackageCount/);
    assert.match(h, /select: \{ id: true, trackingNo: true, packageCount: true,/, "锁里重读原单时要把箱数一起读出来");
    // 一张订单不止一张原单（历史脏数据）不重算（Codex 第 1 轮）
    assert.match(h, /const only = lockedParents\.length === 1 \? lockedParents\[0\] : null;/);
  });
  await check("3b 管理员旧编辑框（patch-shipment-bundle）：写完运单之后调；只管原单（parentTrackingNo 为空）、名下有子单", () => {
    const h = handler("apps/api/src/modules/orders/routes.ts", "/staff/orders/patch-shipment-bundle");
    const write = h.indexOf("await tx.shipment.update({\n        where: { id: shipmentId },");
    const callAt = h.indexOf("resyncParentStatusAfterPieceEdit(tx,");
    assert.ok(write > 0 && callAt > write, "要在写运单之后调");
    assert.match(h.slice(callAt - 200, callAt), /if \(!lockedShipment\.parentTrackingNo && loadedForOrder\._count > 0\)/);
    assert.match(h.slice(callAt, callAt + 300), /beforePackageCount: lockedShipment\.packageCount,\s*afterPackageCount: packageCount/);
  });
  await check("3c 预报单收货（/staff/prealerts/receive）：写完运单和收货那条轨迹之后调；拆过柜的才调", () => {
    const h = handler("apps/api/src/modules/orders/routes.ts", "/staff/prealerts/receive");
    const write = h.indexOf("await tx.shipment.update({ where: { id: shipment.id }, data: sUpdate });");
    const log = h.indexOf("await tx.statusLog.create(", write);
    const callAt = h.indexOf("resyncParentStatusAfterPieceEdit(tx,");
    assert.ok(write > 0 && callAt > write, "要在写运单之后调");
    assert.ok(log > write && callAt > log, "要在收货那条「已入库」轨迹之后调");
    assert.match(h.slice(callAt - 200, callAt), /if \(loadedChildren > 0 && lockedParentNo\)/);
    assert.match(h.slice(callAt, callAt + 300), /beforePackageCount: lockedParentPkg,\s*afterPackageCount: sUpdate\.packageCount/);
  });
  await check("3d 三处都在事务里（拿的是 tx，不是 prisma）", () => {
    for (const rel of ["apps/api/src/modules/admin/routes.ts", "apps/api/src/modules/orders/routes.ts"]) {
      assert.doesNotMatch(read(rel), /resyncParentStatusAfterPieceEdit\(prisma/, rel);
    }
    const all = read("apps/api/src/modules/admin/routes.ts") + read("apps/api/src/modules/orders/routes.ts");
    assert.equal((all.match(/resyncParentStatusAfterPieceEdit\(tx,/g) ?? []).length, 3, "正好三处");
  });

  console.log("\n【4 CI】");
  await check("4 package.json、ci.yml 都挂上了（不连库的在构建组、连库的在 test-db 组）", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.scripts["test:parent-status-on-edit"], "tsx scripts/test-parent-status-on-edit.ts");
    assert.equal(pkg.scripts["test:parent-status-on-edit-db"], "tsx scripts/test-parent-status-on-edit-db.ts");
    const ci = read(".github/workflows/ci.yml");
    assert.match(ci, /run: npm run test:parent-status-on-edit\n/);
    assert.match(ci, /run: bash \.github\/scripts\/run-db-test\.sh test:parent-status-on-edit-db\n/);
  });

  console.log("\n【5 加锁顺序测试】");
  await check("5 scripts/test-lock-order.ts 把它登记成锁 shipments 的 helper（Codex / dsh 第 1 轮：不登记，那边的检查就看不见它）", () => {
    assert.match(read("scripts/test-lock-order.ts"), /\n  resyncParentStatusAfterPieceEdit: \["shipments"\],\n/);
  });

  console.log(`\n共 ${ran} 项，失败 ${failures.length} 项`);
  if (failures.length) { console.log("失败：\n  " + failures.join("\n  ")); process.exitCode = 1; }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
