/**
 * 客户余额第 2 轮（2026-11-27，财务系统2 ADR 0191）—— 不连库那一半。连库的在 test-wallet-adjust-db.ts。
 *
 *   W1 后端格式：金额（字符串核、不经浮点）、备注 / 原因、水单（只认图片 data URL 和站内 /images/）
 *   W2 后端规矩：加减冲只给管理员；事务第一句是提交编号排队锁（已登记锁序、83093 只此一处）；冲掉先锁调整单；钱走公共函数；
 *      减金额不许负、冲掉许负；关联类型 admin_adjust 不跟别的共用；看流水的操作人只给管理员
 *   W3 推送：加减冲只推给那一个客户（员工 / 管理员照旧收全公司）；别的钱包接口照旧
 *   W4 页面：管理员菜单「客户余额」；弹窗两步、确认时唛头和金额大字再显示；金额默认空；提交编号打开时生成、回去改才换；
 *      提交中禁用（ref 当场挡第二下）；员工能看流水不能调；客户余额页文案；负数标红
 *   W5 「集货余额」改名：给人看的字里一个不剩（注释、标识符不算）；菜单 / 标题 / 代理入口改名但不打开
 *   W6 前端手写类型跟后端返回字段对得上（CLAUDE.md 第 22 条）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
/** 去掉注释（看真代码用；JSX 的 {/* *\/} 也去） */
const code = (rel: string) => read(rel).replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
}

function walk(dir: string, exts: string[]): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === ".next" ? [] : walk(p, exts);
    return exts.some((x) => p.endsWith(x)) ? [p] : [];
  });
}

async function main(): Promise<void> {
  const routesMod = await import("../apps/api/src/modules/wallet/admin-adjust-routes");
  const { publishAfterWrite } = await import("../apps/api/src/modules/realtime/publish");
  const { topicForWrite } = await import("../apps/api/src/modules/realtime/topics");

  await check("W1 金额只认大于 0、最多两位小数（字符串核，不经浮点）；备注 ≤200 字无控制字符；水单只认图片 data URL / 站内 /images/、8MB 以内", () => {
    const amt = (v: unknown) => routesMod.parseAdjustAmount(v)?.toFixed(2) ?? null;
    assert.equal(amt("5000"), "5000.00");
    assert.equal(amt("0.01"), "0.01");
    assert.equal(amt(" 12.5 "), "12.50");
    assert.equal(amt(12.5), "12.50");
    assert.equal(amt("999999999999.99"), "999999999999.99");
    for (const bad of ["0", "0.00", "-1", "1.005", "1e3", "abc", "", "1,000", "01", "1000000000000", " ", null, undefined, true, [5], NaN, Infinity]) {
      assert.equal(amt(bad), null, JSON.stringify(bad));
    }
    assert.deepEqual(routesMod.parseAdjustText(undefined), { ok: true, text: "" });
    assert.deepEqual(routesMod.parseAdjustText("  线下转账  "), { ok: true, text: "线下转账" });
    assert.deepEqual(routesMod.parseAdjustText("第一行\n第二行"), { ok: true, text: "第一行\n第二行" });
    for (const bad of ["x".repeat(201), "a\u0000b", "a\tb", 12, {}]) assert.equal(routesMod.parseAdjustText(bad).ok, false);
    assert.equal(routesMod.proofImageIssue(""), null);
    assert.equal(routesMod.proofImageIssue("data:image/png;base64,iVBORw0KGgo="), null);
    assert.equal(routesMod.proofImageIssue("/images/a_b-1.jpg"), null);
    for (const bad of ["javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "data:image/svg+xml;base64,PHN2Zz4=", 'x" onerror="alert(1)', "/images/../x", "/images/..", "/images/.env", "/images/a..b.png", "https://evil.example/x.png", `data:image/png;base64,${"A".repeat(8 * 1024 * 1024)}`]) {
      assert.ok(routesMod.proofImageIssue(bad), bad.slice(0, 40));
    }
  });

  await check("W2 后端规矩：加减冲只给管理员、看流水员工也行；事务第一句是提交编号排队锁；冲掉先锁调整单再查冲过没有；钱走公共函数；减不许负、冲许负、加许负", () => {
    const r = code("apps/api/src/modules/wallet/admin-adjust-routes.ts");
    for (const p of ["/admin/wallet/adjustments/topup", "/admin/wallet/adjustments/deduct", "/admin/wallet/adjustments/reverse", "/admin/wallet/adjustments/proof"]) {
      const i = r.indexOf(`"${p}"`);
      assert.ok(i > 0, p);
      assert.match(r.slice(i, i + 200), /requireRole\(req, res, \["admin"\]\)/, `${p} 只给管理员`);
    }
    for (const p of ["/staff/wallet/clients", "/staff/wallet/ledger"]) {
      const i = r.indexOf(`"${p}"`);
      assert.match(r.slice(i, i + 200), /requireRole\(req, res, \["staff", "admin"\]\)/, `${p} 员工和管理员`);
    }
    const txs = r.split("prisma.$transaction(async (tx) => {").slice(1);
    assert.equal(txs.length, 2, "加减一个事务、冲掉一个事务");
    for (const t of txs) assert.match(t.trimStart(), /^await limitWaits\(tx\);\s*await lockWalletAdjustSubmit\(tx, input\.submitKey\);/, "事务开头必须是：设等锁时限 → 提交编号排队锁");
    assert.match(r, /SET LOCAL lock_timeout = '5s'/);
    // 水单原图不随调整单 / 流水读出来（只在库里算有没有、一样不一样）
    assert.doesNotMatch(r.slice(r.indexOf("const ADJ_SELECT = {"), r.indexOf("satisfies Prisma.WalletAdjustmentSelect")), /proofImage/);
    assert.match(r, /proof_image IS NOT NULL AS has_proof/);
    assert.equal((r.match(/select: \{ proofImage: true \}/g) ?? []).length, 1, "只有「看水单」那一个接口读原图");
    // 一个提交编号不许既拿来加 / 减又拿来冲掉
    assert.match(r, /const usedForReverse = await db\.walletAdjustment\.findUnique\(\{ where: \{ reverseSubmitKey: input\.submitKey \}/);
    assert.match(r, /const usedForCreate = await db\.walletAdjustment\.findUnique\(\{ where: \{ submitKey: input\.submitKey \}/);
    const rev = txs[1];
    assert.ok(rev.indexOf("FROM wallet_adjustments WHERE id = ${input.adjustmentId} AND company_id = ${auth.companyId} FOR UPDATE") < rev.indexOf("if (adj.reversedAt)"), "冲掉：先锁调整单再看冲过没有");
    assert.ok(rev.indexOf("if (adj.reversedAt)") < rev.indexOf("adminReverseTopup("), "看过没冲才动钱");
    assert.match(r, /const SUBMIT_LOCK_KEY = 83093;/);
    assert.match(r, /pg_advisory_xact_lock\(\$\{SUBMIT_LOCK_KEY\}::int, hashtext\(\$\{submitKey\}\)\)/);
    assert.match(read("scripts/test-lock-order.ts"), /lockWalletAdjustSubmit: \["advisory_wallet_adjust_submit"\]/);
    const hits = walk(path.join(ROOT, "apps/api/src"), [".ts"]).filter((f) => /\b83093\b/.test(fs.readFileSync(f, "utf8")));
    assert.deepEqual(hits.map((f) => path.relative(ROOT, f)), ["apps/api/src/modules/wallet/admin-adjust-routes.ts"]);
    // 钱只走公共函数，这个文件里不直接改钱包、不直接记流水
    assert.doesNotMatch(r, /clientWalletAccount\.(update|upsert|create)|consolidationBalanceLedger\.(create|update)|UPDATE client_wallet_accounts/);
    const w = code("apps/api/src/modules/wallet/consolidation-balance.ts");
    assert.match(w, /export async function adminTopup[\s\S]*?adminMove\(tx, args, "topup", 1, true\)/, "加金额：余额原来是负数也能加");
    assert.match(w, /export async function adminDeduct[\s\S]*?adminMove\(tx, args, "deduction", -1, false\)/, "减金额：不许减成负数");
    assert.match(w, /export async function adminReverseTopup[\s\S]*?adminMove\(tx, args, "topup_reversal", -1, true\)/, "冲掉：可以冲成负数");
    const move = w.slice(w.indexOf("async function adminMove"), w.indexOf("export async function adminTopup"));
    const iEnsure = move.indexOf("ensureWalletRow("), iLock = move.indexOf("lockAndReadWallet("), iCheck = move.indexOf("after.lt(0)"), iUpd = move.indexOf("clientWalletAccount.update");
    assert.ok(iEnsure > 0 && iEnsure < iLock && iLock < iCheck && iCheck < iUpd, "先保证行在 → 锁 + 读 → 锁里判断 → 改");
    assert.match(move, /refType: ADMIN_ADJUST_REF_TYPE,/);
    assert.match(w, /export const ADMIN_ADJUST_REF_TYPE = "admin_adjust";/);
    for (const f of ["apps/api/src/modules/consolidation/routes.ts", "apps/api/src/modules/whr-consolidation/routes.ts", "apps/api/src/modules/whr-consolidation/client-routes.ts", "apps/api/src/modules/admin/routes.ts", "apps/api/src/modules/finance2-balance/ops.ts"]) {
      assert.doesNotMatch(code(f), /admin_adjust|ADMIN_ADJUST_REF_TYPE/, `${f} 不许用 admin_adjust`);
    }
    // 看流水：操作人 / 谁冲的只给管理员；不整行展开
    assert.match(r, /const seeOperator = canSeeOperatorIdentity\(auth\.role\);/);
    assert.match(r, /byName: seeOperator \? \(adj\.reversed_by_name \?\? ""\) : undefined,/);
    assert.doesNotMatch(r, /\.\.\.\s*(r|row|adj|a|seen)\b(?!\w)(?!:)/, "不许整行展开（CLAUDE.md 第 31 条）");
    assert.match(read("apps/api/src/main.ts"), /\nregisterWalletAdjustRoutes\(app\);/);
  });

  await check("W3 推送：加 / 减 / 冲掉只推给那一个客户的 wallet（员工、管理员照旧收）；充值审核等老接口照旧推给全公司", () => {
    const sent: any[] = [];
    const hub = { publish: (e: unknown) => sent.push(e) } as any;
    const admin = { userId: "a1", companyId: "co1", role: "admin" as const, name: "", agentId: null };
    for (const p of ["/admin/wallet/adjustments/topup", "/admin/wallet/adjustments/deduct", "/admin/wallet/adjustments/reverse"]) {
      assert.equal(topicForWrite(p), "wallet", p);
      sent.length = 0;
      publishAfterWrite({ method: "POST", path: p, query: {}, headers: {}, body: { clientId: " C1 " }, auth: admin } as any, 200, hub);
      assert.deepEqual(sent.map((e) => [e.topic, e.clientIds]), [["wallet", ["C1"]]], p);
      sent.length = 0;
      publishAfterWrite({ method: "POST", path: p, query: {}, headers: {}, body: { clientId: "C1" }, auth: admin } as any, 400, hub);
      assert.deepEqual(sent, [], "没办成不推");
    }
    sent.length = 0;
    publishAfterWrite({ method: "POST", path: "/admin/wallet/recharges/approve", query: {}, headers: {}, body: { id: "r1" }, auth: admin } as any, 200, hub);
    assert.deepEqual(sent.map((e) => [e.topic, e.clientIds]), [["wallet", undefined]], "充值审核照旧");
    // 冲掉那条：后端核过 clientId 就是那一笔的客户
    assert.match(code("apps/api/src/modules/wallet/admin-adjust-routes.ts"), /if \(adj\.clientId !== input\.clientId\) return \{ kind: "wrongClient" as const \};/);
  });

  const page = code("apps/web/src/app/admin/client-balance/page.tsx");
  await check("W4 管理员「客户余额」页：菜单在充值审核旁边；弹窗两步、确认那一步唛头和金额大字再显示；金额默认空；提交编号打开时生成、回去改才换；提交中禁用、ref 当场挡第二下；只显示唛头", () => {
    const menu = read("apps/web/src/modules/layout/menu-config.ts");
    assert.match(menu, /label: "充值审核", href: "\/admin#wallet-recharges" \},\s*(\/\/[^\n]*\n\s*)*\{ id: "admin-func-client-balance", label: "客户余额", href: "\/admin\/client-balance" \}/);
    assert.match(read("apps/web/src/modules/layout/WorkbenchFrame.tsx"), /"\/admin\/client-balance": "客户余额",/);
    // 金额默认空：打开弹窗时清空，输入框不带 defaultValue
    assert.match(page, /const openCreate = \(kind: "topup" \| "deduct"\) => \{\s*setAmount\(""\);/);
    assert.match(page, /const \[amount, setAmount\] = useState\(""\);/);
    assert.doesNotMatch(page, /defaultValue/);
    // 提交编号：打开时生成；回去改换新的；网断重试不换
    assert.match(page, /setDialog\(\{ kind, step: "fill", submitKey: newSubmitKey\(\) \}\)/);
    assert.match(page, /setDialog\(\{ kind: "reverse", row, submitKey: newSubmitKey\(\) \}\)/);
    assert.match(page, /const backToFill = \(\) => \{[\s\S]*?submitKey: newSubmitKey\(\)/);
    assert.match(read("apps/web/src/modules/wallet/submit-keys.ts"), /crypto\.getRandomValues\(bytes\)/);
    // 交出去用哪个编号：同样的内容之前「不知道办成没有」→ 用回原来那个（2026-11-27 审查第 1 条）
    assert.match(page, /const ck = contentKeyOf\(content\);\s*const submitKey = pickSubmitKey\(uncertain, ck, dialog\.submitKey\);/);
    for (const fn of ["adminWalletTopup", "adminWalletDeduct", "adminWalletReverse"]) assert.match(page, new RegExp(`await ${fn}\\(\\{[^}]*submitKey \\}\\);\\s*uncertain\\.forget\\(ck\\);`), `${fn}：成功（含重复回话）才把记录清掉`);
    assert.match(page, /if \(e instanceof SubmitOutcomeUnknownError\) \{\s*uncertain\.remember\(ck, submitKey\);[\s\S]*?setReloadKey\(\(k\) => k \+ 1\);\s*void loader\.refreshSilently\(\);\s*\} else \{\s*uncertain\.forget\(ck\);/, "不知道办成没有：记下编号、重拉流水和余额；明确没办：清掉");
    // 两步：先「下一步：核对」，核对那一步大字显示唛头和金额，才有「确认加金额」
    assert.match(page, />下一步：核对</);
    assert.match(page, /请再核对一遍[\s\S]*?唛头：<strong style=\{\{ fontSize: 18 \}\}>\{selected\}<\/strong>[\s\S]*?<strong style=\{\{ fontSize: 22,[^}]*\}\}>\{parsedAmount === null \? "—" : yuan\(parsedAmount\)\}<\/strong>/);
    assert.match(page, /dialog\.kind !== "reverse" && dialog\.step === "fill" \? \(\s*<button type="button" style=\{primary\} onClick=\{goConfirm\}>下一步：核对<\/button>/);
    // 防连点
    // 冲掉的原因在记「交过」、开「提交中」之前查（复审第 4 轮必须修：空原因点一下不算交过、不闪「提交中…」）
    assert.match(page, /if \(!dialog \|\| !selected \|\| submittingRef\.current\) return;\s*if \(dialog\.kind === "reverse" && !text\.trim\(\)\) \{ setDialogError\("请写冲掉的原因"\); return; \}\s*submittingRef\.current = true;\s*dialogSubmittedRef\.current = true;/);
    assert.match(page, /disabled=\{submitting\} onClick=\{\(\) => void submit\(\)\}/);
    // 减金额要原因、冲掉要原因
    assert.match(page, /if \(!text\.trim\(\)\) \{ setDialogError\("请写减金额的原因"\); return; \}/);
    assert.equal((page.match(/请写冲掉的原因/g) ?? []).length, 1, "冲掉原因只在最前面查一处");
    // 只显示唛头：页面不读客户名字
    assert.doesNotMatch(page, /\.name\b|companyName/);
  });

  await check("W4b 员工「客户余额」：能点进去看流水（只读，不出冲掉按钮）；流水组件冲掉 / 水单只给管理员；客户余额页文案和负数标红", () => {
    const staff = code("apps/web/src/app/staff/page.tsx");
    assert.match(staff, /<ClientLedgerPanel clientId=\{walletLedgerClient\} isAdmin=\{false\} \/>/);
    assert.match(staff, /\{walletLedgerClient === b\.clientId \? "收起" : "看流水"\}/);
    const panel = code("apps/web/src/modules/wallet/ClientLedgerPanel.tsx");
    assert.match(panel, /\{isAdmin \? \(\s*<td/);
    assert.match(panel, /r\.adjustment\?\.canReverse && onReverse \?/);
    const wallet = code("apps/web/src/app/client/wallet/page.tsx");
    assert.match(wallet, /<h2 style=\{\{ margin: 0 \}\}>余额<\/h2>/);
    assert.equal((wallet.match(/运费账单出来会自动从这里扣/g) ?? []).length, 2, "两处都改");
    assert.doesNotMatch(wallet, /只能用于集货拼柜/);
    assert.match(wallet, /color: balance !== null && balance < 0 \? "var\(--c-red-deep\)"/);
    assert.match(wallet, /color: r\.balanceAfter < 0 \? "var\(--c-red-deep\)"/);
    assert.match(code("apps/web/src/app/admin/finance/page.tsx"), /个客户账上还有钱（负数余额已抵减）/);
  });

  await check("W4c 窄屏：流水和客户列表按这一块的宽度换成「一条一块」，冲掉按钮在块里（不用横着滚）；弹窗手机上能滚、底下留出底栏；两个集货付款弹窗负数余额写「−¥」标红", () => {
    const panel = code("apps/web/src/modules/wallet/ClientLedgerPanel.tsx");
    assert.match(panel, /const \{ ref: boxRef, narrow \} = useNarrowBox<HTMLDivElement>\(860\);/);
    assert.match(panel, /\) : narrow \? \(\s*<div style=\{\{ display: "grid", gap: 8 \}\}>[\s\S]*?<span>\{actions\(r\)\}<\/span>/, "一条一块里有「冲掉」");
    assert.match(page, /const \{ ref: listBoxRef, narrow \} = useNarrowBox<HTMLElement>\(640\);/);
    assert.match(page, /maxHeight: "calc\(100dvh - 84px - env\(safe-area-inset-bottom\)\)", overflowY: "auto"/);
    assert.match(page, /padding: "12px 12px calc\(72px \+ env\(safe-area-inset-bottom\)\)"/);
    const hook = read("apps/web/src/modules/wallet/useNarrowBox.ts");
    assert.match(hook, /new ResizeObserver\(sync\)/);
    for (const f of ["apps/web/src/app/client/consolidation/page.tsx", "apps/web/src/app/client/whr-consolidation/page.tsx"]) {
      assert.match(code(f), /当前余额：<strong style=\{\{ color: balance !== null && balance < 0 \? "var\(--c-red-deep\)" : undefined \}\}>\{balance === null \? "正在读取…（一直读不出来请刷新页面）" : `\$\{balance < 0 \? "−" : ""\}¥\$\{Math\.abs\(balance\)\.toFixed\(2\)\}`\}<\/strong>/, f);
    }
  });

  await check("W7 行为：提交编号跟内容绑在一起（不知道办成没有 → 同样内容再交用回原编号；成功 / 明确没办 → 清掉；改了内容 → 新的；记在浏览器里 24 小时）", async () => {
    const sk = await import("../apps/web/src/modules/wallet/submit-keys");
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
    let clock = 1_000_000;
    const store = sk.createUncertainStore(storage, () => clock);
    const c = (amount: string, text = "线下转账") => sk.contentKeyOf({ kind: "topup", clientId: "C1", amount, text, proof: "" });
    assert.equal(c("100"), c("100.00"), "100 和 100.00 是同一个数");
    assert.equal(c("100", " 线下转账 "), c("100"), "首尾空白不算");
    assert.notEqual(c("100"), c("100.01"));
    assert.notEqual(c("100"), c("100", "别的备注"));
    assert.notEqual(sk.contentKeyOf({ kind: "topup", clientId: "C1", amount: "100", text: "", proof: "" }), sk.contentKeyOf({ kind: "deduct", clientId: "C1", amount: "100", text: "", proof: "" }));
    assert.notEqual(sk.contentKeyOf({ kind: "topup", clientId: "C1", amount: "1", text: "", proof: "data:image/png;base64,AAA" }), sk.contentKeyOf({ kind: "topup", clientId: "C1", amount: "1", text: "", proof: "data:image/png;base64,AAB" }));
    assert.match(sk.newSubmitKey(), /^[0-9a-f]{32}$/);
    // 第一次交：没记录 → 用弹窗的新编号；不知道办成没有 → 记下
    const k1 = sk.pickSubmitKey(store, c("100"), "fresh-1");
    assert.equal(k1, "fresh-1");
    store.remember(c("100"), k1);
    // 返回修改没改 / 关掉重开填同一个数（弹窗给了新编号）→ 还是原来那个
    assert.equal(sk.pickSubmitKey(store, c("100.00"), "fresh-2"), "fresh-1");
    // 刷新页面（新的 store、同一个浏览器存储）→ 还认得
    assert.equal(sk.pickSubmitKey(sk.createUncertainStore(storage, () => clock), c("100"), "fresh-3"), "fresh-1");
    // 改了内容 → 新编号
    assert.equal(sk.pickSubmitKey(store, c("200"), "fresh-4"), "fresh-4");
    // 后端回了（成功 / 重复回话 / 明确没办）→ 清掉，之后同样的内容是新的一笔
    store.forget(c("100"));
    assert.equal(sk.pickSubmitKey(store, c("100"), "fresh-5"), "fresh-5");
    // 24 小时后作废
    store.remember(c("300"), "old");
    clock += 24 * 60 * 60 * 1000 + 1;
    assert.equal(sk.pickSubmitKey(store, c("300"), "fresh-6"), "fresh-6");
    // 浏览器存储坏了 / 拿不到：只记在内存里，照样认
    const broken = sk.createUncertainStore({ getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); } });
    broken.remember(c("1"), "m1");
    assert.equal(sk.pickSubmitKey(broken, c("1"), "f"), "m1");
    assert.equal(sk.pickSubmitKey(sk.createUncertainStore(null), c("1"), "f"), "f");
  });

  await check("W8 行为：加 / 减 / 冲掉的请求分清「后端明确没办」和「不知道办没办成」（网断、超时、5xx、2xx 读不全 → SubmitOutcomeUnknownError；4xx 照原因）", async () => {
    const api = await import("../apps/web/src/services/business-api");
    const sk = await import("../apps/web/src/modules/wallet/submit-keys");
    const realFetch = globalThis.fetch;
    const payload = { clientId: "C1", amount: "1.00", remark: "", proofImage: "", submitKey: "k".repeat(32) };
    const outcome = async (impl: () => Promise<Response>) => {
      (globalThis as any).fetch = impl;
      try { return { ok: await api.adminWalletTopup(payload) }; }
      catch (e) { return { unknown: e instanceof sk.SubmitOutcomeUnknownError, message: (e as Error).message }; }
      finally { (globalThis as any).fetch = realFetch; }
    };
    const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    assert.deepEqual(await outcome(async () => { throw new TypeError("Failed to fetch"); }), { unknown: true, message: (await outcome(async () => { throw new TypeError("x"); })).message });
    for (const status of [500, 502, 503, 504]) assert.equal((await outcome(json(status, { code: "INTERNAL_ERROR", message: "busy" }))).unknown, true, String(status));
    assert.equal((await outcome(async () => new Response("<html>bad gateway</html>", { status: 502 }))).unknown, true);
    assert.equal((await outcome(async () => new Response("{\"code\":\"OK\",\"da", { status: 200 }))).unknown, true, "2xx 读不全");
    const bad = await outcome(json(400, { code: "BAD_REQUEST", message: "余额不够减：现在 ¥1.00，要减 ¥2.00。没有减，一分没动" }));
    assert.equal(bad.unknown, false, "4xx 是后端明确没办");
    assert.match(bad.message!, /余额不够减/);
    const conflict = await outcome(json(409, { code: "VALIDATION_ERROR", message: "这次提交的编号已经用过了" }));
    assert.equal(conflict.unknown, false);
    const good = await outcome(json(200, { code: "OK", message: "success", data: { adjustment: { id: "adj_1" }, balanceAfter: 1, duplicate: false } }));
    assert.equal((good as any).ok.adjustment.id, "adj_1");
    assert.match((await outcome(async () => { throw new TypeError("x"); })).message!, /不确定办成没有.*请先看下面的流水，已经有这一笔就不要再点/);
  });

  await check("W9 行为：流水「加载中」不会卡死（前台在路上、静默刷新后发先回）；办完一笔回第 1 页、晚到的旧页用不上；静默失败不吭声", async () => {
    const { createLedgerLoader } = await import("../apps/web/src/modules/wallet/ledger-loader");
    type Pending = { q: { clientId: string; page: number }; resolve: (v: any) => void; reject: (e: Error) => void };
    const pending: Pending[] = [];
    const shown: Array<{ page: number; tag: string }> = [];
    const loadingLog: boolean[] = [];
    const errors: string[] = [];
    const loader = createLedgerLoader<string>({
      fetchPage: (q) => new Promise((resolve, reject) => pending.push({ q, resolve, reject })),
      onData: (d) => shown.push({ page: d.page, tag: d.items[0] }),
      onError: (m) => { if (m) errors.push(m); },
      onLoading: (l) => loadingLog.push(l),
    });
    const page = (tag: string, p: number) => ({ items: [tag], page: p, total: 200, balance: 0 });
    const tick = () => new Promise((r) => setTimeout(r, 0));
    // 审查说的那个时序：前台 A（回第 1 页）在路上，推送触发的静默刷新 B 后发、先回；A 后回
    const a = loader.goTo("C1", 1);
    const b = loader.refreshSilently();
    pending[1].resolve(page("B", 1));
    await b;
    pending[0].resolve(page("A", 1));
    await a;
    assert.equal(loadingLog.at(-1), false, "「加载中」熄了（原来这里永远是 true）");
    assert.deepEqual(shown, [{ page: 1, tag: "B" }], "后发先回的 B 用上了，比它旧的 A 不再盖回去");
    // 停在第 3 页时，静默刷新（第 3 页）在路上；管理员办完一笔 → 回第 1 页；第 3 页那次晚到也用不上
    const g3 = loader.goTo("C1", 3);
    pending[2].resolve(page("P3", 3));
    await g3;
    const s3 = loader.refreshSilently();
    const g1 = loader.goTo("C1", 1);
    pending[4].resolve(page("NEW", 1));
    await g1;
    pending[3].resolve(page("P3-late", 3));
    await s3;
    assert.deepEqual(shown.at(-1), { page: 1, tag: "NEW" }, "办完一笔回到第 1 页，看得到刚加的那一笔");
    assert.equal(loadingLog.at(-1), false);
    // 静默刷新失败：不吭声、不动「加载中」；前台失败：报出来、「加载中」照样熄
    const before = errors.length;
    const s = loader.refreshSilently();
    pending[5].reject(new Error("断了"));
    await s;
    assert.equal(errors.length, before, "静默失败不吭声");
    const f = loader.goTo("C1", 2);
    pending[6].reject(new Error("流水没加载出来：网络断了"));
    await f;
    assert.equal(errors.at(-1), "流水没加载出来：网络断了");
    assert.equal(loadingLog.at(-1), false);
    // 两个前台请求一前一后：先回的那个不许提前熄掉后一个的「加载中」
    const x = loader.goTo("C1", 1);
    const y = loader.goTo("C1", 2);
    pending[7].resolve(page("X", 1));
    await x;
    assert.equal(loadingLog.at(-1), true, "第二个还在路上，「加载中」还亮着");
    pending[8].resolve(page("Y", 2));
    await y;
    assert.equal(loadingLog.at(-1), false);
    assert.deepEqual(shown.at(-1), { page: 2, tag: "Y" });
    await tick();
  });

  await check("W10 客户列表的顺序在后端排（负数最前 → 多的在上 → 0 的按唛头，Decimal 比、稳定排序）；「只看有余额的」默认不勾、勾了带 onlyNonZero=1；计数那一句", async () => {
    const { sortByBalanceForList } = await import("../apps/api/src/modules/wallet/balance-order");
    const { Prisma } = await import("@prisma/client");
    const rows = [["A", "0"], ["B", "100"], ["C", "-50"], ["D", "100"], ["E", "-200.01"], ["F", "0.00"], ["G", "0.01"], ["H", "-200"]] as const;
    assert.deepEqual(sortByBalanceForList(rows, (r) => new Prisma.Decimal(r[1])).map((r) => r[0]), ["E", "H", "C", "B", "D", "G", "A", "F"]);
    assert.deepEqual(rows.map((r) => r[0]), ["A", "B", "C", "D", "E", "F", "G", "H"], "不改传进来的数组");
    const r = code("apps/api/src/modules/wallet/admin-adjust-routes.ts");
    assert.match(r, /const shown = sortByBalanceForList\(onlyNonZero \? rows\.filter\(\(r\) => !r\.balance\.isZero\(\)\) : rows, \(r\) => r\.balance\);/);
    assert.match(code("apps/api/src/modules/admin/routes.ts"), /const entries = sortByBalanceForList\(\[\.\.\.map\.entries\(\)\], \(\[, b\]\) => new Prisma\.Decimal\(b\.cny\)\);/, "员工那份也排");
    // 默认不勾 = 网址不带 onlyNonZero=1 就不勾（左边菜单的地址不带参数，W4 核了）；财务页卡片点进来带参数才勾（W11）。
    // 网址变了只重置列表那一块（真跑见 test-client-balance-page-behavior.ts P1～P4）
    assert.match(page, /const urlOnlyNonZero = useSearchParams\(\)\.get\("onlyNonZero"\) === "1";\s*const \[onlyNonZero, setOnlyNonZero\] = useState\(urlOnlyNonZero\);/, "默认不勾：初值就是网址带没带 onlyNonZero=1");
    assert.equal((page.match(/setOnlyNonZero\(/g) ?? []).length, 2, "只在勾选框和「网址变了」两处改勾");
    assert.match(page, /<input type="checkbox" checked=\{onlyNonZero\} onChange=\{\(e\) => setOnlyNonZero\(e\.target\.checked\)\} \/>\s*只看有余额的（含负数）/);
    // 取数走 client-list-loader（成功才作废，W12 真跑）：查什么就按什么查；勾一变、第一次打开都重拉；推送按上次查的条件重拉
    assert.match(page, /fetchList: \(q\) => fetchStaffWalletClients\(q\.keyword, q\.onlyNonZero\),/);
    assert.match(page, /useEffect\(\(\) => \{ void loader\.search\(keywordRef\.current, onlyNonZero\); \}, \[loader, onlyNonZero, listEpoch\]\);/);
    assert.match(page, /useLiveRefresh\(\{ topics: \["wallet", "consolidation", "whr"\], refresh: \(\) => loader\.refreshSilently\(\) \}\);/);
    assert.match(page, /if \(e\.key === "Enter"\) void loader\.search\(keyword, onlyNonZero\);/, "回车按输入框里的唛头 + 现在的勾查");
    assert.match(page, /onClick=\{\(\) => void loader\.search\(keyword, onlyNonZero\)\}>搜索</, "搜索按钮同上");
    assert.equal((page.match(/void loader\.refreshSilently\(\);/g) ?? []).length, 2, "办完一笔、不知道办成没有：列表都按上次查的条件悄悄重拉");
    assert.doesNotMatch(page, /listSeq|loadClients|onlyNonZeroRef/, "老的「只认最新一次」一处不剩");
    // 「下面只列出…」和空列表的提示按「现在显示的这份是怎么拉回来的」写，不按勾选框现在的样子
    assert.match(page, /onData: \(data, q\) => \{\s*setClients\(data\.clients\);\s*setCounts\(\{ matched: data\.matched, positive: data\.positiveCount, negative: data\.negativeCount \}\);\s*setShownOnlyNonZero\(q\.onlyNonZero\);\s*setLoaded\(true\);\s*\},\s*onError: setListError,/);
    assert.match(page, /\{shownOnlyNonZero \? ` · 下面只列出余额不是 0 的 \$\{clients\.length\} 个` : ""\}/);
    assert.match(page, /，其中有余额的 \$\{counts\.positive\} 个\$\{counts\.negative > 0 \? `、负数的 \$\{counts\.negative\} 个` : ""\}/, "负数是 0 时不写后半句");
    assert.doesNotMatch(page, /clients\.sort\(|\[\.\.\.clients\]\.sort/, "页面不自己排");
    assert.match(page, /shownOnlyNonZero && \(counts\?\.matched \?\? 0\) > 0 \? "搜到的客户余额都是 0；把「只看有余额的」去掉勾就能看到他们" : "没有找到客户"/, "勾着开关、搜到的都是 0 时说清楚");
    const api = read("apps/web/src/services/business-api.ts");
    assert.match(api, /if \(onlyNonZero\) q\.set\("onlyNonZero", "1"\);/);
    assert.match(api, /export async function fetchStaffWalletClients\(keyword\?: string, onlyNonZero = false\)/);
    for (const k of ["matched", "positiveCount", "negativeCount"]) assert.match(r, new RegExp(`\\b${k}[,:]`), `后端给了 ${k}`);
  });

  await check("W11 财务页「客户余额」卡片点了打开客户余额页、一进去只列有余额的（2026-12-01 老板「我要求点进去能看到」）；只有这一张能点；网址变了不整页重建；读网址参数那层包了 Suspense", () => {
    const fin = code("apps/web/src/app/admin/finance/page.tsx");
    assert.match(fin, /import Link from "next\/link";/);
    assert.match(fin, /\{ label: "客户余额", value: money\(data\.balanceAmount\), sub: `\$\{data\.balanceClientCount\} 个客户账上还有钱（负数余额已抵减）`, href: "\/admin\/client-balance\?onlyNonZero=1", hint: "查看是哪几个客户 →" \}/);
    // 只有这一张能点（复审 dsh 建议 5：只数 href 字面量不够 —— 别的卡片用变量 href、onClick、router 跳也得抓到）
    const rest = fin.replace('href: "/admin/client-balance?onlyNonZero=1"', "").replace("return kpi.href", "").replace("href={kpi.href}", "");
    assert.doesNotMatch(rest, /\bhref\b/, "href 只在客户余额那条数据和那一个 <Link> 上");
    assert.equal((fin.match(/<Link\b/g) ?? []).length, 1, "整页只有一个 <Link>");
    const kpiBlock = fin.slice(fin.indexOf('{ label: "待收款"'), fin.indexOf(": <div key={kpi.label} style={box}>{body}</div>;"));
    assert.ok(kpiBlock.includes('label: "未到收款环节"'), "截到了四张卡片那一段");
    assert.doesNotMatch(kpiBlock, /onClick|onKeyDown|onPointer|role=/, "卡片上没有别的点法");
    assert.doesNotMatch(fin, /useRouter|router\.|location\.(href|assign|replace)|window\.open/, "财务页没有别的跳转（翻页按钮只换页码）");
    for (const label of ["待收款", "已收款", "未到收款环节"]) {
      const row = new RegExp(`\\{ label: "${label}",[^\\n]*\\}`).exec(fin)?.[0] ?? "";
      assert.ok(row && !/href|hint/.test(row), `「${label}」那张不能点`);
    }
    assert.match(fin, /\{kpi\.hint \? <div style=\{\{ fontSize: 12, color: "var\(--c-blue\)", marginTop: 6 \}\}>\{kpi\.hint\}<\/div> : null\}/, "卡片上写着能点开看");
    assert.match(fin, /return kpi\.href\s*\? <Link key=\{kpi\.label\} href=\{kpi\.href\} style=\{\{ \.\.\.box, display: "block", color: "inherit", textDecoration: "none" \}\}>\{body\}<\/Link>\s*: <div key=\{kpi\.label\} style=\{box\}>\{body\}<\/div>;/);
    // 卡片带的参数就是客户余额页认的那个（参数名 / 值写错了不会报错，只会点进去还是满屏 0 —— 教训 16）
    const href = /href: "(\/admin\/client-balance\?[^"]+)"/.exec(fin)?.[1] ?? "";
    const u = new URL(href, "http://x");
    assert.equal(u.pathname, "/admin/client-balance");
    assert.equal(u.searchParams.get("onlyNonZero"), "1");
    // 网址变了不整页重建（复审第 2 轮 Codex / dsh 必须修：按网址整页重建会把弹窗、「提交中」、提交编号、办完的提示一起丢掉，
    // 再交一次就是第二笔）；只重置列表那一块 —— 行为真跑见 test-client-balance-page-behavior.ts
    assert.doesNotMatch(page, /<AdminClientBalanceView\b[^>]*\bkey=/, "页面不按网址整页重建");
    // 用 useSearchParams 的组件包在 Suspense 里（不包 next build 报错，照 staff/chat）
    assert.match(page, /import \{ useSearchParams \} from "next\/navigation";/);
    assert.match(page, /export default function AdminClientBalancePage\(\) \{\s*return \(\s*<Suspense fallback=\{<p style=\{\{ color: "var\(--t-muted\)", fontSize: 13 \}\}>加载中…<\/p>\}>\s*<AdminClientBalanceView \/>\s*<\/Suspense>\s*\);\s*\}/);
    assert.equal((page.match(/useSearchParams\(\)/g) ?? []).length, 1, "只读一次");
    assert.ok(page.indexOf("useSearchParams()") > page.indexOf("function AdminClientBalanceView() {"), "读参数在 Suspense 里面那个组件里");
  });

  await check("W12 行为：客户列表成功才作废（前台在路上、推送的静默刷新失败不作废它）；晚到的旧条件用不上；推送按上次查的条件重拉；只在该说的时候报错；「下面只列出…」按拉回来的条件写", async () => {
    const { createClientListLoader } = await import("../apps/web/src/modules/wallet/client-list-loader");
    type Q = { keyword: string; onlyNonZero: boolean };
    type Pending = { q: Q; resolve: (v: string) => void; reject: (e: Error) => void };
    const pending: Pending[] = [];
    const shown: Array<{ tag: string; onlyNonZero: boolean }> = [];
    const errors: string[] = [];
    const loader = createClientListLoader<string>({
      fetchList: (q) => new Promise((resolve, reject) => pending.push({ q, resolve, reject })),
      onData: (tag, q) => shown.push({ tag, onlyNonZero: q.onlyNonZero }),
      onError: (m) => errors.push(m),
    });
    const lastError = () => errors.filter((m) => m !== "").at(-1) ?? null;
    // 还没查过：推送来了不拉
    await loader.refreshSilently();
    assert.equal(pending.length, 0, "还没查过不拉");
    // 复审说的那个时序：前台 A（打开时、卡片带勾）在路上，推送触发的静默刷新 B 后发、失败了；A 晚回 —— A 要用上（原来被扔掉，一直「加载中」）
    const a = loader.search("", true);
    const b = loader.refreshSilently();
    assert.deepEqual(pending[1].q, { keyword: "", onlyNonZero: true }, "静默刷新按上次查的条件");
    pending[1].reject(new Error("推送那次断了"));
    await b;
    pending[0].resolve("A");
    await a;
    assert.deepEqual(shown, [{ tag: "A", onlyNonZero: true }], "前台 A 用上了");
    assert.equal(lastError(), null, "静默失败不吭声");
    // 换条件：前台 C（去掉勾）在路上，又点了搜索 D（唛头 ZZ、去掉勾）；D 先回、C 晚回 —— C 用不上，也不报错
    const c = loader.search("", false);
    const d = loader.search("ZZ", false);
    pending[3].resolve("D");
    await d;
    pending[2].reject(new Error("C 失败"));
    await c;
    assert.deepEqual(shown.at(-1), { tag: "D", onlyNonZero: false });
    assert.equal(lastError(), null, "已经不是现在要看的了，失败也不报");
    const e = loader.search("ZZ", true);
    const f = loader.search("ZZ", false);
    pending[5].resolve("F");
    await f;
    pending[4].resolve("E-late");
    await e;
    assert.deepEqual(shown.at(-1), { tag: "F", onlyNonZero: false }, "晚到的旧条件不盖回去；「下面只列出…」跟着拉回来的条件（这份不带勾）");
    // 推送按上次查的条件重拉（唛头 ZZ、不勾），不是输入框里的字；后发先回的静默结果用上了，比它旧的前台就不再盖回去
    const g = loader.search("ZZ", false);
    const s = loader.refreshSilently();
    assert.deepEqual(pending[7].q, { keyword: "ZZ", onlyNonZero: false });
    pending[7].resolve("S");
    await s;
    pending[6].resolve("G-older");
    await g;
    assert.deepEqual(shown.at(-1), { tag: "S", onlyNonZero: false }, "比已显示的旧的不再盖回去");
    // 前台失败、还是现在要看的、没被更新的盖过 → 报出来；之后成功一次就清掉
    const h = loader.search("XX", true);
    pending[8].reject(new Error("客户没加载出来：网络断了"));
    await h;
    assert.equal(lastError(), "客户没加载出来：网络断了");
    const i = loader.refreshSilently();
    pending[9].resolve("I");
    await i;
    assert.equal(errors.at(-1), "", "用上了新结果就把报错清掉");
    assert.deepEqual(shown.at(-1), { tag: "I", onlyNonZero: true });
    assert.deepEqual(loader.current(), { keyword: "XX", onlyNonZero: true });
    // 旧条件在新条件还没回来时就失败了：不报（现在要看的是新条件，报了就是报错地方）；新条件回来照常用上
    const j = loader.search("OLD", false);
    const k = loader.search("NEW", false);
    const n = errors.length;
    pending[10].reject(new Error("旧条件失败"));
    await j;
    assert.deepEqual(errors.slice(n).filter((m) => m !== ""), [], "旧条件失败不报");
    pending[11].resolve("K");
    await k;
    assert.deepEqual(shown.at(-1), { tag: "K", onlyNonZero: false });
    // 前台重新查：上一次的报错先收起来（复审第 2 轮 Codex 建议 3：第一次打开就断网、恢复后点搜索，旧报错一直挂着、「加载中…」出不来）
    const l = loader.search("YY", true);
    pending[12].reject(new Error("又断了"));
    await l;
    assert.equal(lastError(), "又断了");
    const m = errors.length;
    const r2 = loader.search("YY", true);
    assert.equal(errors[m], "", "前台重新查，旧报错先收起来");
    pending[13].resolve("R");
    await r2;
    // 静默刷新出发时不动报错
    const l2 = loader.search("ZZ", false);
    pending[14].reject(new Error("断"));
    await l2;
    const m2 = errors.length;
    const s2 = loader.refreshSilently();
    assert.equal(errors.length, m2, "静默刷新出发时不动报错");
    pending[15].resolve("S2");
    await s2;
  });

  await check("W5 「集货余额」给人看的字一个不剩（注释、标识符、老测试的历史数据不算）；菜单 / 标题改名；代理入口改名但照旧关着", () => {
    const left: string[] = [];
    for (const f of [...walk(path.join(ROOT, "apps/web/src"), [".ts", ".tsx"]), ...walk(path.join(ROOT, "apps/api/src"), [".ts"])]) {
      const src = fs.readFileSync(f, "utf8").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
      src.split("\n").forEach((l, i) => { if (l.includes("集货余额")) left.push(`${path.relative(ROOT, f)}:${i + 1} ${l.trim()}`); });
    }
    assert.deepEqual(left, [], `还有给人看的「集货余额」：\n${left.join("\n")}`);
    const menu = read("apps/web/src/modules/layout/menu-config.ts");
    assert.match(menu, /\{ id: "staff-func-wallet", label: "客户余额", href: "\/staff#staff-wallet" \}/);
    assert.match(menu, /\{ id: "client-func-wallet", label: "余额", href: "\/client\/wallet" \}/);
    assert.match(menu, /\.\.\.\(AGENT_WHR_FEATURES_ENABLED\s*\?\s*\[[\s\S]*?\{ id: "agent-func-wallet", label: "客户余额", href: "\/agent#wallet" \}/, "代理入口改名、照旧在开关后面");
    assert.match(read("apps/web/src/modules/agent/agent-features.ts"), /AGENT_WHR_FEATURES_ENABLED = false/);
    assert.match(read("apps/web/src/modules/layout/WorkbenchFrame.tsx"), /"\/client\/wallet": "余额",/);
  });

  await check("W6 前端手写类型跟后端返回字段对得上（客户列表、流水、加减结果、冲掉结果）", () => {
    const api = read("apps/web/src/services/business-api.ts");
    const fieldsOf = (iface: string) => {
      const body = api.slice(api.indexOf(`export interface ${iface} {`), api.indexOf("\n}", api.indexOf(`export interface ${iface} {`)));
      return [...body.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1]).sort();
    };
    assert.deepEqual(fieldsOf("StaffWalletClientItem"), ["balance", "clientId", "status", "updatedAt"]);
    assert.deepEqual(fieldsOf("StaffWalletLedgerItem"), ["adjustment", "amount", "balanceAfter", "createdAt", "id", "operatorName", "refNo", "remark", "source", "type", "typeLabel"]);
    assert.deepEqual(fieldsOf("StaffWalletLedgerAdjustment"), ["canReverse", "hasProof", "id", "kind", "reversed"]);
    const r = code("apps/api/src/modules/wallet/admin-adjust-routes.ts");
    // 后端那边逐个列出来的字段（流水一行）
    const ledgerItem = r.slice(r.indexOf("        return {\n          id: r.id,"), r.indexOf("      page,\n      pageSize,\n      total,"));
    for (const k of ["id", "type", "typeLabel", "amount", "balanceAfter", "source", "refNo", "remark", "operatorName", "createdAt", "adjustment", "canReverse", "hasProof", "reversed", "at", "reason", "byName"]) {
      assert.match(ledgerItem, new RegExp(`\\b${k}:`), `后端流水一行没有 ${k}`);
    }
    for (const k of ["clientId", "status", "balance", "updatedAt"]) assert.match(r.slice(r.indexOf("clients: shown.map"), r.indexOf("total: shown.length")), new RegExp(`\\b${k}:`));
    assert.match(r, /adjustment: \{\s*id: a\.id,\s*kind: a\.kind,\s*clientId: a\.clientId,\s*amount: Number\(a\.amount\),\s*remark: a\.remark \?\? "",\s*hasProof,\s*createdAt: a\.createdAt\.toISOString\(\),\s*\},\s*balanceAfter: Number\(a\.balanceAfter\),\s*duplicate,/);
    assert.match(api, /adjustment: \{ id: string; kind: string; clientId: string; amount: number; remark: string; hasProof: boolean; createdAt: string \};\s*balanceAfter: number;/);
    for (const k of ["adjustmentId", "clientId", "amount", "reason", "reversedAt", "balanceAfter", "duplicate"]) {
      assert.match(r.slice(r.indexOf("ok(res, {\n      adjustmentId"), r.indexOf("duplicate: out.duplicate,") + 30), new RegExp(`\\b${k}:`));
      assert.match(api.slice(api.indexOf("export async function adminWalletReverse"), api.indexOf("export async function fetchAdminAdjustmentProof")), new RegExp(`\\b${k}: `));
    }
  });

  console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
