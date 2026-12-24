/**
 * 2026-12-24 签收图多张：不连库的那一半（编号、规则数、源码约束、轨迹弹窗小图组件真跑）。
 * 连库的在 scripts/test-sign-photos-multi-db.ts。
 *
 *   S1 编号：第一张 m.<行 id>.<更新时间毫秒>、补传 p.<图 id>，认得回来；乱写的认不出
 *   S2 张数：前后端共用 5 张；老后端没给张数按「有没有图」算
 *   S3 拆派仓只换第一张：拆派仓那几个文件碰都不碰补传的签收图表
 *   S4 轨迹（客户 / 员工、代理）不再查图那一列、只给编号；单张取的接口按角色核能看哪几票
 *   S5 补传给员工和管理员，作废只给管理员；补传 / 作废都先锁派送单那一行再数张数
 *   S6 尾端派送：选照片能多选、先压小；签收第一张走原来的签收接口、其余走补传；作废按钮只给管理端；满 5 张不出补传
 *   S7 轨迹弹窗：签收图用小图组件；代理走 /agent 的单张取
 *   S8 小图组件真跑：刷新轨迹编号没变不重取；多了一张只取那一张；同时最多取 2 张；取失败点重试只重取那一张
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const read = (rel: string) => fs.readFileSync(path.resolve(rel), "utf8");
let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e: any) { failed++; console.log(`❌ ${name}\n   ${e?.message ?? e}`); }
}
/** 截一段源码：从 start 到它后面第一次出现的 end */
function slice(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  assert.ok(i >= 0, `源码里找不到：${start}`);
  const j = src.indexOf(end, i + start.length);
  assert.ok(j > i, `找不到 ${start} 那一段的结尾`);
  return src.slice(i, j);
}

async function main(): Promise<void> {
  process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://blocked:blocked@127.0.0.1:1/never";
  const sp = await import("../apps/api/src/modules/admin-ops/sign-photos");
  const shared = await import("../packages/shared-types/sign-photos");

  await check("S1 编号：第一张 m.<行 id>.<更新时间毫秒>、补传 p.<图 id>，认得回来；乱写的认不出", () => {
    const at = new Date(1797000000123);
    assert.equal(sp.mainRef("lm_1795760090515_7gn2", at), "m.lm_1795760090515_7gn2.1797000000123");
    assert.deepEqual(sp.parseSignPhotoRef("m.lm_1795760090515_7gn2.1797000000123"), { kind: "main", lastmileId: "lm_1795760090515_7gn2", version: 1797000000123 });
    assert.deepEqual(sp.parseSignPhotoRef("m.lm_cp_a.b.5"), { kind: "main", lastmileId: "lm_cp_a.b", version: 5 }, "行 id 里带点也认得");
    assert.deepEqual(sp.parseSignPhotoRef(sp.photoRef("lsp_1_abc")), { kind: "photo", photoId: "lsp_1_abc" });
    for (const bad of ["", "m.", "m.lm1", "m.lm1.", "x.lm1.5", "p.", "p.a b", "p.<script>", "m.lm1.5;drop", "p." + "a".repeat(300), 5, null, undefined, ["p.a"]]) {
      assert.equal(sp.parseSignPhotoRef(bad), null, `认出了乱写的：${String(bad).slice(0, 30)}`);
    }
  });

  await check("S2 张数：前后端共用 5 张；老后端没给张数按「有没有图」算", () => {
    assert.equal(shared.MAX_SIGN_PHOTOS, 5);
    assert.equal(sp.MAX_SIGN_PHOTOS, 5);
    assert.equal(shared.signPhotoCountOf({ signPhotoCount: 3, hasSignImage: true }), 3);
    assert.equal(shared.signPhotoCountOf({ signPhotoCount: 0, hasSignImage: true }), 0, "新后端说 0 就是 0");
    assert.equal(shared.signPhotoCountOf({ hasSignImage: true }), 1);
    assert.equal(shared.signPhotoCountOf({ hasSignImage: false }), 0);
    assert.equal(shared.signPhotoCountOf({}), 0);
  });

  await check("S3 拆派仓只换第一张：拆派仓那几个文件碰都不碰补传的签收图表", () => {
    for (const f of fs.readdirSync("apps/api/src/modules/chaipai")) {
      const src = read(`apps/api/src/modules/chaipai/${f}`);
      assert.ok(!/adminLastmileSignPhoto|admin_lastmile_sign_photos|sign-photos/.test(src), `拆派仓的 ${f} 动了补传的签收图`);
    }
  });

  await check("S4 轨迹（客户 / 员工、代理）不再查图那一列、只给编号；单张取的接口按角色核能看哪几票", () => {
    const c = read("apps/api/src/modules/containers/routes.ts");
    const trackEp = slice(c, `app.get("/client/shipments/track"`, `app.get("/client/shipments/sign-photo"`);
    assert.ok(!/signImageBase64/.test(trackEp), "客户 / 员工轨迹还在碰签收图那一列");
    assert.match(trackEp, /signPhotos: signPhotoRefs\.get\(lm\.id\) \?\? \[\]/);
    const photoEp = slice(c, `app.get("/client/shipments/sign-photo"`, "\n  });");
    assert.match(photoEp, /requireRole\(req, res, \["client", "staff", "admin"\]\)/);
    assert.match(photoEp, /const own = auth\.role === "client" \? \{ order: \{ clientId: auth\.userId \} \} : \{\};/, "客户只能看自己的单");
    assert.match(photoEp, /where: \{ trackingNo, companyId: auth\.companyId, \.\.\.own \}/);
    assert.match(photoEp, /where: \{ parentTrackingNo: shipment\.trackingNo, companyId: auth\.companyId, \.\.\.own \}/, "子单也要叠客户条件");
    assert.match(photoEp, /readSignPhoto\(prisma, auth\.companyId, ref, \[shipment\.id, \.\.\.children\.map\(\(c\) => c\.id\)\]\)/);
    const a = read("apps/api/src/modules/agent-portal/routes.ts");
    const agentTrack = slice(a, `app.get("/agent/shipments/track"`, `app.get("/agent/shipments/sign-photo"`);
    assert.ok(!/signImageBase64/.test(agentTrack), "代理轨迹还在碰签收图那一列");
    const agentPhoto = slice(a, `app.get("/agent/shipments/sign-photo"`, "\n  });");
    assert.match(agentPhoto, /requireAgent\(req, res\)/);
    assert.match(agentPhoto, /order: \{ companyId: auth\.companyId, clientId: \{ in: clientIds \} \}/, "代理只能看名下客户的单");
    assert.match(agentPhoto, /where: \{ parentTrackingNo: shipment\.trackingNo, \.\.\.own \}/, "子单也要叠名下条件");
    // 单张取的作废条件
    const helper = read("apps/api/src/modules/admin-ops/sign-photos.ts");
    const readFn = slice(helper, "export async function readSignPhoto(", "\n}\n");
    assert.match(readFn, /voidedAt: null/, "作废的图还能取");
    assert.match(readFn, /shipmentId: \{ in: \[\.\.\.shipmentIds\] \}/, "单张取没按能看的那几票限制");
  });

  await check("S5 补传给员工和管理员，作废只给管理员；补传 / 作废都先锁派送单那一行再数张数", () => {
    const r = read("apps/api/src/modules/admin-ops/routes.ts");
    assert.match(slice(r, `app.post("/admin/lastmile/sign-photos",`, "\n  });"), /requireRole\(req, res, \["staff", "admin"\]\)/);
    assert.match(slice(r, `app.post("/admin/lastmile/sign-photos/void"`, "\n  });"), /requireRole\(req, res, \["admin"\]\)/);
    assert.match(slice(r, `app.get("/admin/lastmile/sign-photo",`, "\n  });"), /requireRole\(req, res, \["staff", "admin"\]\)/);
    const helper = read("apps/api/src/modules/admin-ops/sign-photos.ts");
    // 锁直接写在每个事务里（tests/test-lock-order 的静态检查认这个写法），锁完才重读、数张数
    for (const fn of ["export async function addSignPhoto(", "export async function voidSignPhoto("]) {
      assert.match(slice(helper, fn, "\n}\n"), /prisma\.\$transaction\(async \(tx\) => \{\s*\/\/[^\n]*\n\s*await tx\.\$queryRaw`SELECT id FROM admin_lastmile_orders WHERE id = \$\{lastmileId\} AND company_id = \$\{companyId\} FOR UPDATE`;\s*const cur = await countAfterLock\(tx, companyId, lastmileId\);/, `${fn} 没有先锁再数`);
    }
    assert.ok(!/FOR UPDATE/.test(slice(helper, "async function countAfterLock(", "\n}\n")), "数张数那个函数不该自己再锁（锁在事务开头）");
    const voidFn = slice(helper, "export async function voidSignPhoto(", "\n}\n");
    assert.match(voidFn, /ref\.version !== cur\.row\.updatedAt\.getTime\(\)/, "作废第一张没核编号版本（会作废一张管理员没看过的图）");
    assert.ok((voidFn.match(/cur\.count <= 1/g) ?? []).length === 2, "两条作废的路都要「至少留一张」");
  });

  await check("S6 尾端派送：选照片能多选、先压小；签收第一张走原来的签收接口、其余走补传；作废按钮只给管理端；满 5 张不出补传", () => {
    const w = read("apps/web/src/modules/lastmile/LastmileDispatchWorkspace.tsx");
    assert.match(slice(w, "ref={signFileRef}", "/>"), /\bmultiple\b/, "选照片不能多选");
    const handle = slice(w, "const handleSignFiles = async", "\n  };\n");
    assert.match(handle, /compressImageForUpload\(file\)/, "没先压小");
    assert.match(handle, /\/admin\/lastmile\/status[\s\S]*?signImageBase64: images\[0\]/, "签收第一张没走原来的签收接口");
    assert.match(handle, /for \(const imageBase64 of images\.slice\(done\)\)[\s\S]*?\/admin\/lastmile\/sign-photos/, "其余的没走补传接口");
    assert.match(handle, /if \(files\.length > room\)/, "选多了要整批挡、说清楚");
    assert.ok(!/files\.slice\(0, room\)|slice\(0, MAX_SIGN_PHOTOS\)/.test(handle), "不许偷偷只传前几张");
    assert.match(w, /const canVoid = props\.canUnsign === true;/, "作废按钮只给管理端");
    assert.match(w, /order\.status === "SIGNED" && signPhotoCountOf\(order\) < MAX_SIGN_PHOTOS && \(/, "满 5 张还出补传按钮");
  });

  await check("S7 轨迹弹窗：签收图用小图组件；代理走 /agent 的单张取", () => {
    const m = read("apps/web/src/modules/shipment/ShipmentTrackModal.tsx");
    assert.ok(!/signImageBase64/.test(m), "弹窗还在读 signImageBase64");
    assert.match(m, /<SignPhotoStrip\s+key=\{tab\.trackingNo\}\s+refs=\{tab\.lastmile\.signPhotos \?\? \[\]\}/);
    assert.match(m, /signPhotoEndpoint=\{endpoint === "\/agent\/shipments\/track" \? "\/agent\/shipments\/sign-photo" : "\/client\/shipments\/sign-photo"\}/);
  });

  await check("S8 小图组件真跑：刷新轨迹编号没变不重取；多了一张只取那一张；同时最多取 2 张；取失败点重试只重取那一张", async () => {
    const Strip = loadStrip();
    const calls: string[] = [];
    let inflight = 0, maxInflight = 0;
    const pending = new Map<string, { resolve: (v: string) => void; reject: (e: Error) => void }>();
    const load = (ref: string) => new Promise<string>((resolve, reject) => {
      calls.push(ref); inflight++; maxInflight = Math.max(maxInflight, inflight);
      pending.set(ref, { resolve: (v) => { inflight--; resolve(v); }, reject: (e) => { inflight--; reject(e); } });
    });
    const tick = async () => { for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r)); };
    const ui = Strip.mount({ refs: ["a", "b", "c"], load, onZoom: () => {} });
    await tick();
    assert.deepEqual(calls, ["a", "b"], "同时最多取 2 张");
    pending.get("a")!.resolve("data:a"); await tick();
    assert.deepEqual(calls, ["a", "b", "c"]);
    pending.get("b")!.resolve("data:b"); pending.get("c")!.reject(new Error("断网")); await tick();
    assert.deepEqual(ui.texts(), ["img:data:a", "img:data:b", "retry"]);
    // 轨迹每 10 秒刷新一次：编号一样（新数组）不重取
    ui.update({ refs: ["a", "b", "c"], load, onZoom: () => {} }); await tick();
    assert.deepEqual(calls, ["a", "b", "c"], "编号没变还重取了");
    // 补传了一张：只取新的
    ui.update({ refs: ["a", "b", "c", "d"], load, onZoom: () => {} }); await tick();
    assert.deepEqual(calls, ["a", "b", "c", "d"], "多了一张却把旧的也重取了");
    pending.get("d")!.resolve("data:d"); await tick();
    // 点取失败那张的重试：只重取它
    ui.clickRetry(); await tick();
    assert.deepEqual(calls, ["a", "b", "c", "d", "c"]);
    pending.get("c")!.resolve("data:c"); await tick();
    assert.deepEqual(ui.texts(), ["img:data:a", "img:data:b", "img:data:c", "img:data:d"]);
    // 作废了一张：编号少了，不重取别的
    ui.update({ refs: ["a", "c", "d"], load, onZoom: () => {} }); await tick();
    assert.equal(calls.length, 5, "作废了一张却重取了别的");
    assert.deepEqual(ui.texts(), ["img:data:a", "img:data:c", "img:data:d"]);
    assert.ok(maxInflight <= 2, `同时取了 ${maxInflight} 张`);
  });

  console.log(`\n签收图多张（不连库）：通过 ${passed}，不通过 ${failed}`);
  process.exit(failed ? 1 : 0);
}

/** 把真 SignPhotoStrip（TSX）装进 vm，用一个最小的 hooks 实现真跑（渲染完跑 effect，effect 依赖变了才重跑） */
function loadStrip() {
  type Hook = { value: any; deps?: any[]; cleanup?: () => void };
  const file = path.resolve("apps/web/src/modules/shipment/SignPhotoStrip.tsx");
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  let hooks: Hook[] = []; let cursor = 0; let effects: Array<() => void> = []; let rerender: () => void = () => {};
  const react = {
    useRef: (v: any) => { const i = cursor++; if (!hooks[i]) hooks[i] = { value: { current: v } }; return hooks[i].value; },
    useReducer: (fn: (s: any) => any, init: any) => {
      const i = cursor++; if (!hooks[i]) hooks[i] = { value: init };
      return [hooks[i].value, () => { hooks[i].value = fn(hooks[i].value); rerender(); }];
    },
    useEffect: (fn: () => (void | (() => void)), deps: any[]) => {
      const i = cursor++; const h = hooks[i];
      if (h && h.deps && deps.length === h.deps.length && deps.every((d, k) => Object.is(d, h.deps![k]))) return;
      effects.push(() => { h?.cleanup?.(); const c = fn(); hooks[i] = { value: null, deps, cleanup: typeof c === "function" ? c : undefined }; });
      if (!h) hooks[i] = { value: null };
    },
  };
  const jsx = (type: any, props: any, key?: any) => ({ type, props: props ?? {}, key });
  const mod = { exports: {} as any };
  const ctx = vm.createContext({ console, AbortController, setTimeout, clearTimeout, setImmediate, Error, Map, Set, Promise });
  vm.runInContext(`(function(require,module,exports){${code}\n})`, ctx, { filename: file })((name: string) => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
    throw new Error(`没备桩的 import：${name}`);
  }, mod, mod.exports);
  const Strip = mod.exports.SignPhotoStrip;
  return {
    mount(initial: any) {
      let props = initial; let tree: any = null;
      const render = () => { cursor = 0; effects = []; tree = Strip(props); const run = effects; effects = []; run.forEach((e) => e()); };
      rerender = render;
      render();
      const flat = (n: any): any[] => (n == null || typeof n !== "object" ? [] : [n, ...[].concat(n.props?.children ?? []).flatMap(flat)]);
      return {
        update(next: any) { props = next; render(); },
        texts() {
          return flat(tree).filter((n) => n.type === "img" || n.type === "button" || (n.type === "div" && typeof n.props.children === "string" && /加载中/.test(n.props.children)))
            .map((n) => (n.type === "img" ? `img:${n.props.src}` : n.type === "button" ? "retry" : "loading"));
        },
        clickRetry() { const b = flat(tree).find((n) => n.type === "button"); assert.ok(b, "没有重试按钮"); b.props.onClick(); },
      };
    },
  };
}

main().catch((e) => { console.error(e); process.exit(1); });
