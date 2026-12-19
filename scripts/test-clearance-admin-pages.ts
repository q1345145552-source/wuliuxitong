/**
 * Double H App 尾货清仓第 71 轮（2026-12-14）：系统后台「尾货清仓」菜单和商品 / 审核 / 分类页面、员工管理两个勾。不连库、不起服务。
 * 页面真点一遍的验收在 Chrome 里做（见第 71 轮回复）；这里钉住规则和源码约定：
 *
 *   P1 词条：泰语、中文两份键一样、没有空的；占位符两边一致；泰语那份是泰文、中文那份没有泰文（语言名、฿ 符号除外）
 *   P2 后台提示：后端 clearance 模块源码里每一句中文提示（含 MSG、带数字的模板）都对得上泰语；中文原话照给；英文的 permission denied 两种语言都换掉
 *   P3 规则：单价泰铢 ↔ 萨当（两位小数、不经过浮点）、表单检查每个栏目的反面、提交前至少 1 张图且库存大于 0、上架中只发能改的四项（跟后端 LISTED_EDITABLE 一致）、
 *      上限和键跟后端 common.ts 一致、图片只认 JPG / PNG / WebP（GIF、PDF 拦）、长边缩到 1600、第 10 张进不来、上移下移拖动
 *   P4 菜单：管理员「尾货清仓」在「客服与 AI」后面（商品 / 审核 / 分类）、员工的在「客服」后面（商品 / 审核）；
 *      第 100 轮起所有员工都有发布、审核权限：只按角色藏（员工藏分类、收款账户），不用等权限接口；举报旁边挂未处理数
 *   P5 源码：页面里没有浏览器自带的弹窗；三页借员工端网址、外壳 staff+admin、顶栏标题登记；每页套 ClearanceFrame 且要的权限对；
 *      接口网址都在后端 routes.ts 里、都不在 /staff/clearance/ 下；RoleShell 接了藏菜单和待审核数字；实时通道有 clearance；
 *      员工管理不再出现尾货两个勾（第 100 轮）；表单底部常驻禁发提示、内部备注旁写明客户看不到；默认泰语、记在本地
 *   P9 第 100 轮：对外价检查和差价、改动对照逐栏比（跟后端键一致）、改动审核对外价默认值、结算勾选合计、举报备注必填、府名；
 *      商品 / 审核页来源标签和筛选、客户上传的审核要填对外价、商品改动分页、卖家结算（admin 才有按钮）、举报（处理要写备注）
 *   P6 CI 登记了这个测试
 *   P7 新文件里没有看不见的字符（CLAUDE.md 第 48 条）
 *   P8 提示 / 报错存词条键和原始错误，显示时按当前语言翻（切语言后已显示的提示也换）；三页顶栏标题跟着语言切
 *
 * 用法：npm run test:clearance-admin-pages
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as msgs from "../apps/web/src/modules/clearance-admin/messages";
import * as errs from "../apps/web/src/modules/clearance-admin/server-errors";
import * as rules from "../apps/web/src/modules/clearance-admin/rules";
import * as backend from "../apps/api/src/modules/clearance/common";
import { roleFunctionGroups } from "../apps/web/src/modules/layout/menu-config";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
const WEB = "apps/web/src/modules/clearance-admin";
const API = "apps/api/src/modules/clearance";
const THAI = /[\u0E00-\u0E7F]/;
const CJK = /[\u4E00-\u9FFF]/;

let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
}

async function main() {
  console.log("尾货清仓第 71 轮：后台页面");

  await check("P1 词条：两份键一样、不空、占位符一致；泰语是泰文、中文没有泰文", () => {
    const th = msgs.TH as Record<string, string>;
    const zh = msgs.ZH as Record<string, string>;
    assert.deepEqual(Object.keys(th).sort(), Object.keys(zh).sort(), "两份词条键不一样");
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    const neutral = new Set(["langTh", "langZh", "pricePerUnit", "emptyValue", "colon", "myMissingItem"]); // myMissingItem「· {name}」只有占位符（第 101 轮）
    for (const k of Object.keys(th)) {
      assert.ok(th[k].trim() || k === "colon", `泰语 ${k} 是空的`);
      assert.ok(zh[k].trim() || k === "colon", `中文 ${k} 是空的`);
      assert.equal(ph(th[k]), ph(zh[k]), `${k} 两边的占位符不一样`);
      if (!neutral.has(k)) {
        assert.ok(THAI.test(th[k]), `泰语 ${k} 里没有泰文：${th[k]}`);
        // ฿ 是泰铢符号（Unicode 落在泰文区），中文界面里也照用（第 100 轮「差价 ฿X（+Y%）」），不算混了泰文
        assert.ok(!THAI.test(zh[k].replace(/฿/g, "")), `中文 ${k} 里混了泰文：${zh[k]}`);
        assert.ok(!CJK.test(th[k]), `泰语 ${k} 里混了中文：${th[k]}`);
      }
    }
    assert.equal(msgs.DEFAULT_CLEARANCE_LANG, "th", "默认要泰语");
    assert.equal(msgs.clearanceText("th", "imageCount", { n: 3 }), "3/9 รูป");
    assert.equal(msgs.clearanceText("zh", "confirmOfflineText", { name: "{n}" }).includes("「{n}」"), true, "值里带 {xx} 要原样留着");
    assert.ok(msgs.ZH.forbiddenNotice === "不得发布带品牌标志、仿冒品牌的商品，也不得发布电池、液体、食品、药品、化妆品。", "禁发提示中文要照任务原文");
    assert.equal(msgs.ZH.noteHint, "只在后台显示，客户看不到");
    assert.equal(msgs.ZH.lockedListed, "先下架才能改");
    assert.equal(msgs.ZH.selfReview, "不能审核自己发布的商品");
    assert.equal(msgs.ZH.noPermission, "没有权限");
  });

  await check("P2 后台提示：后端源码里每一句都对得上泰语；中文照给原话；英文的两种语言都换", () => {
    const lines: string[] = [];
    for (const f of fs.readdirSync(path.join(ROOT, API)).filter((x) => x.endsWith(".ts"))) {
      const src = code(`${API}/${f}`);
      const re = /(?:error: |BusinessError\(|fail\(res, \d+, "[A-Z_]+", |bad\(res, )("[^"]*"|`[^`]*`)/g;
      for (const m of src.matchAll(re)) {
        const lit = m[1].slice(1, -1);
        if (lit.startsWith("MSG.")) continue;
        lines.push(lit.replace(/\$\{[^}]+\}/g, "9"));
      }
    }
    for (const v of Object.values(backend.MSG)) lines.push(v);
    lines.push(backend.frozenMessage(5), backend.categoryInUseMessage(3));
    assert.ok(lines.length >= 50, `只找到 ${lines.length} 句，抓提示的写法可能变了`);
    for (const line of new Set(lines)) {
      if (!CJK.test(line)) continue;
      assert.ok(errs.isKnownServerError(line), `后台这句没有泰语：${line}`);
      const th = errs.translateServerError(line, "th");
      assert.ok(THAI.test(th) && !th.startsWith("ทำรายการไม่สำเร็จ (ข้อความจากระบบ"), `「${line}」没对成泰语：${th}`);
      assert.equal(errs.translateServerError(line, "zh"), line, "中文要照给原话");
    }
    assert.equal(errs.translateServerError("已有 5 件被冻结", "th"), "มีสินค้า 5 หน่วยถูกจองอยู่ สต็อกต้องไม่น้อยกว่านี้");
    assert.equal(errs.translateServerError("permission denied", "zh"), "没有权限");
    assert.equal(errs.translateServerError("permission denied", "th"), "ไม่มีสิทธิ์");
    const unknown = errs.translateServerError("后端以后新加的一句", "th");
    assert.ok(THAI.test(unknown) && unknown.includes("后端以后新加的一句"), "认不出的要给泰语、附原话");
    for (const s of ["服务器繁忙，请稍后重试", "请求超时，请检查网络后重试", "网络连接异常，请检查网络后重试", "服务器出错了，请稍后再试（反复出现请联系技术）", "登录已过期，请重新登录", "请求太频繁，请稍后再试"]) {
      assert.ok(errs.isKnownServerError(s), `通用提示没有泰语：${s}`);
    }
  });

  await check("P3a 单价：泰铢 ↔ 萨当（最多两位小数，不经过浮点乘法）", () => {
    assert.equal(rules.parseBahtToSatang("12.5"), 1250);
    assert.equal(rules.parseBahtToSatang("0.29"), 29);
    assert.equal(rules.parseBahtToSatang("1,234.05"), 123405);
    assert.equal(rules.parseBahtToSatang("45"), 4500);
    for (const bad of ["", "abc", "1.234", "-1", "1e3", "12.", ".5", "1 2"]) assert.equal(rules.parseBahtToSatang(bad), null, bad);
    assert.equal(rules.formatSatang(123405), "1,234.05");
    assert.equal(rules.formatSatang(5), "0.05");
    assert.equal(rules.satangToInput(1250), "12.50");
    assert.equal(rules.parseBahtToSatang(rules.satangToInput(99999)), 99999);
  });

  await check("P3b 表单检查：每个栏目的反面都挡，对的转成后端要的样子", () => {
    const good: rules.ProductForm = { name: " ทดสอบ ", categoryId: "c1", price: "12.50", unit: "box", minOrderQty: "10", stock: "0", specText: " ", warehouse: "guangzhou", internalNote: " x " };
    const ok = rules.validateProductForm(good);
    assert.ok(ok.ok);
    if (ok.ok) assert.deepEqual(ok.payload, { name: "ทดสอบ", categoryId: "c1", unitPriceSatang: 1250, unit: "box", minOrderQty: 10, stock: 0, specText: null, warehouse: "guangzhou", internalNote: "x" });
    const bad = (patch: Partial<rules.ProductForm>, key: string) => {
      const r = rules.validateProductForm({ ...good, ...patch });
      assert.ok(!r.ok && r.error === key, `${JSON.stringify(patch)} 应报 ${key}，实际 ${JSON.stringify(r)}`);
    };
    bad({ name: "  " }, "vName");
    bad({ name: "ก".repeat(121) }, "vNameLong");
    bad({ name: "a\nb" }, "vNameLine");
    bad({ categoryId: "" }, "vCategory");
    bad({ price: "0" }, "vPrice");
    bad({ price: "1.234" }, "vPrice");
    bad({ price: "10000000.01" }, "vPriceMax");
    bad({ unit: "ton" }, "vUnit");
    bad({ minOrderQty: "0" }, "vMinQty");
    bad({ minOrderQty: "1.5" }, "vMinQty");
    bad({ minOrderQty: "100000001" }, "vQtyMax");
    bad({ stock: "-1" }, "vStock");
    bad({ stock: "100000001" }, "vQtyMax");
    bad({ specText: "a".repeat(1001) }, "vSpecLong");
    bad({ warehouse: "dongguan" }, "vWarehouse");
    bad({ internalNote: "a".repeat(1001) }, "vNoteLong");
    assert.equal(rules.submitBlocker(0, 5), "vNeedImage");
    assert.equal(rules.submitBlocker(1, 0), "vNeedStock");
    assert.equal(rules.submitBlocker(1, 1), null);
    assert.ok(rules.sameForm(good, { ...good, price: "12.5" }), "12.5 和 12.50 是同一个价");
    assert.ok(!rules.sameForm(good, { ...good, stock: "1" }));
  });

  await check("P3c 上架中只发能改的四项，跟后端 LISTED_EDITABLE 一致；上限和键跟后端 common.ts 一致", () => {
    const listedSrc = code(`${API}/products.ts`).match(/LISTED_EDITABLE = new Set<string>\(\[([^\]]+)\]\)/);
    assert.ok(listedSrc, "后端 LISTED_EDITABLE 的写法变了");
    const backendListed = [...listedSrc![1].matchAll(/"(\w+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual([...rules.LISTED_EDITABLE_FIELDS].sort(), backendListed);
    const p: rules.ProductPayload = { name: "n", categoryId: "c", unitPriceSatang: 1, unit: "kg", minOrderQty: 1, stock: 1, specText: null, warehouse: "yiwu", internalNote: null };
    assert.deepEqual(Object.keys(rules.payloadForStatus("listed", p)).sort(), backendListed);
    assert.deepEqual(rules.payloadForStatus("draft", p), p);
    assert.deepEqual(rules.CLEARANCE_PERMISSIONS, backend.CLEARANCE_PERMISSIONS);
    assert.deepEqual(rules.CLEARANCE_STATUSES, backend.CLEARANCE_STATUSES);
    assert.deepEqual(rules.CLEARANCE_UNITS, backend.CLEARANCE_UNITS);
    assert.deepEqual(rules.CLEARANCE_WAREHOUSES, backend.CLEARANCE_WAREHOUSES);
    for (const k of ["PRODUCT_NAME_MAX", "PRODUCT_SPEC_MAX", "PRODUCT_NOTE_MAX", "PRICE_MAX_SATANG", "QTY_MAX", "IMAGES_MAX", "IMAGE_MAX_BYTES", "CATEGORY_NAME_MAX", "REJECT_COMMENT_MAX"] as const) {
      assert.equal(rules[k], backend[k], `${k} 跟后端不一样`);
    }
  });

  await check("P3d 图片：只认 JPG / PNG / WebP（GIF、PDF 拦）、长边缩到 1600、最多 9 张；分类名、退回意见", () => {
    assert.ok(rules.isAcceptedImageType("image/jpeg") && rules.isAcceptedImageType("image/png") && rules.isAcceptedImageType("image/webp"));
    assert.ok(!rules.isAcceptedImageType("image/gif") && !rules.isAcceptedImageType("application/pdf") && !rules.isAcceptedImageType(""));
    assert.equal(rules.IMAGE_ACCEPT, "image/jpeg,image/png,image/webp");
    assert.equal(rules.sniffImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
    assert.equal(rules.sniffImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/png");
    assert.equal(rules.sniffImageMime(new Uint8Array(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]))), "image/webp");
    assert.equal(rules.sniffImageMime(new Uint8Array(Buffer.from("GIF89a"))), "other");
    assert.equal(rules.sniffImageMime(new Uint8Array(Buffer.from("%PDF-1.4"))), "other");
    assert.deepEqual(rules.scaledSize(4000, 3000), { width: 1600, height: 1200 });
    assert.deepEqual(rules.scaledSize(1000, 4000), { width: 400, height: 1600 });
    assert.deepEqual(rules.scaledSize(800, 600), { width: 800, height: 600 }, "小图不放大");
    assert.deepEqual(rules.imageSlots(8, 3), { take: 1, skipped: 2 });
    assert.deepEqual(rules.imageSlots(9, 1), { take: 0, skipped: 1 }, "第 10 张进不来");
    assert.deepEqual(rules.imageSlots(0, 3), { take: 3, skipped: 0 });
    assert.deepEqual(rules.moveItem(["a", "b", "c"], 0, "down"), ["b", "a", "c"]);
    assert.equal(rules.moveItem(["a", "b"], 0, "up"), null);
    assert.equal(rules.moveItem(["a", "b"], 1, "down"), null);
    assert.deepEqual(rules.dragItem(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
    assert.equal(rules.dragItem(["a"], 0, 0), null);
    assert.deepEqual(rules.checkCategoryName("  "), { ok: false, error: "vCategoryName" });
    assert.deepEqual(rules.checkCategoryName("ก".repeat(61)), { ok: false, error: "vCategoryLong" });
    assert.deepEqual(rules.checkCategoryName(" ของเล่น "), { ok: true, name: "ของเล่น" });
    assert.deepEqual(rules.checkRejectComment("   "), { ok: false, error: "vRejectEmpty" });
    assert.deepEqual(rules.checkRejectComment("a".repeat(501)), { ok: false, error: "vRejectLong" });
    const prep = code(`${WEB}/image-prepare.ts`);
    assert.match(prep, /scaledSize\(decoded\.width, decoded\.height\)/, "压缩没按 1600 缩");
    assert.match(prep, /blob\.size > IMAGE_MAX_BYTES\) throw new ClearanceImageError\("imgTooLarge"\)/, "压完超过 2MB 没拦");
    assert.match(prep, /ctx\.fillStyle = "#ffffff"/, "画布底色必须写死白色（CLAUDE.md #23）");
  });

  await check("P4 菜单：位置、三项 / 两项、按权限藏", () => {
    const admin = roleFunctionGroups.admin;
    const ai = admin.findIndex((g) => g.groupLabel === "客服与 AI");
    assert.equal(admin[ai + 1]?.groupLabel, "尾货清仓", "管理员的「尾货清仓」要在「客服与 AI」后面");
    // 第 74 轮在后面加了询单工作台、账单、收款账户（这三项的细节在 test-clearance-workbench-pages.ts）
    assert.deepEqual(admin[ai + 1].items.slice(0, 3), [
      { id: "admin-func-clearance-products", label: "商品", href: "/staff/clearance/products" },
      { id: "admin-func-clearance-review", label: "审核", href: "/staff/clearance/review" },
      { id: "admin-func-clearance-categories", label: "分类", href: "/staff/clearance/categories" },
    ]);
    const staff = roleFunctionGroups.staff;
    const cs = staff.findIndex((g) => g.groupLabel === "客服");
    assert.equal(staff[cs + 1]?.groupLabel, "尾货清仓", "员工的「尾货清仓」要在「客服」后面");
    assert.deepEqual(staff[cs + 1].items.map((i) => i.id).slice(0, 2), ["staff-func-clearance-products", "staff-func-clearance-review"]);
    assert.ok(!staff[cs + 1].items.some((i) => i.id.includes("categories") || i.id.includes("payment-account")), "员工菜单里没有分类、收款账户");
    const allIds = [...admin, ...staff].flatMap((g) => g.items.map((i) => i.id)).filter((id) => id.includes("clearance"));
    assert.deepEqual(allIds.sort(), Object.keys(rules.CLEARANCE_MENU_NEEDS).sort(), "菜单里的尾货项要都登记要什么权限");
    const P = (...p: rules.ClearancePermission[]) => new Set(p);
    // 第 100 轮：admin 全给；员工从没勾过也看得到商品、审核（只藏分类、收款账户）；客户、代理全藏
    assert.deepEqual(rules.clearanceHiddenMenuIds("admin"), []);
    const staffIds = staff[cs + 1].items.map((i) => i.id);
    const hiddenStaff = new Set(rules.clearanceHiddenMenuIds("staff"));
    assert.deepEqual(staffIds.filter((id) => !hiddenStaff.has(id)), staffIds, "员工菜单里的尾货项都要显示");
    assert.ok(staffIds.includes("staff-func-clearance-products") && staffIds.includes("staff-func-clearance-review"));
    assert.ok(hiddenStaff.has("admin-func-clearance-categories") && hiddenStaff.has("admin-func-clearance-payment-account"), "分类、收款账户只给 admin");
    assert.deepEqual(rules.clearanceHiddenMenuIds("client").sort(), Object.keys(rules.CLEARANCE_MENU_NEEDS).sort(), "客户全藏");
    assert.ok(rules.canUseClearancePage("admin", { role: "admin", perms: P() }));
    assert.ok(!rules.canUseClearancePage("admin", { role: "staff", perms: P("clearance_publish", "clearance_review") }));
    for (const need of ["publish", "review", "any"] as const) {
      assert.ok(rules.canUseClearancePage(need, { role: "staff", perms: P() }), `从没勾过的员工也能开 ${need} 页`);
      assert.ok(!rules.canUseClearancePage(need, { role: "client", perms: P("clearance_publish", "clearance_review") }));
      assert.ok(!rules.canUseClearancePage(need, { role: "agent", perms: P() }));
    }
    const shell = code("apps/web/src/modules/layout/RoleShell.tsx");
    assert.match(shell, /useClearanceMenu\(session, currentPath \+ currentHash\)/);
    assert.match(shell, /clearanceHiddenMenuIds\(session\.role\)/, "RoleShell 没按角色藏尾货菜单");
    assert.match(shell, /CLEARANCE_REPORT_MENU_IDS\.includes\(item\.id\) && clearanceMenu\.reports > 0/, "「举报」旁边没挂未处理数");
    assert.deepEqual(rules.CLEARANCE_REPORT_MENU_IDS, ["admin-func-clearance-reports", "staff-func-clearance-reports"]);
    const hook = code(`${WEB}/useClearanceMenu.ts`);
    assert.match(hook, /fetchClearanceReports\(\{ status: "open", page: 1, pageSize: 1 \}\)/, "菜单没问未处理举报数");
    assert.match(hook, /fetchClearanceRevisions\(\{ page: 1, pageSize: 1 \}\)/, "审核数字没算上待审改动");
    assert.ok(!/fetchMyClearancePermissions/.test(hook), "菜单不再等权限接口");
    assert.match(shell, /CLEARANCE_REVIEW_MENU_IDS\.includes\(item\.id\) && clearanceMenu\.pending > 0/, "「审核」旁边没挂待审核数量");
    assert.match(shell, /if \(items\.length === 0\) return null;/, "一组全藏了要整组不画");
    assert.deepEqual(rules.CLEARANCE_REVIEW_MENU_IDS, ["admin-func-clearance-review", "staff-func-clearance-review"]);
  });

  await check("P5a 页面：借员工端网址、外壳给 staff+admin、顶栏标题、每页要的权限；没有浏览器自带弹窗", async () => {
    const framePath = "../apps/web/src/modules/layout/WorkbenchFrame";
    const { resolveWorkbench } = await import(framePath);
    const pages: Array<[string, string, string]> = [
      ["products", "ProductsView", "publish"], ["review", "ReviewView", "review"], ["categories", "CategoriesView", "admin"],
      ["settlements", "SettlementsView", "any"], ["reports", "ReportsView", "any"],
    ];
    for (const [dir, view, need] of pages) {
      const r = resolveWorkbench(`/staff/clearance/${dir}`);
      assert.deepEqual(r.allowedRole, ["staff", "admin"]);
      assert.ok(!THAI.test(r.title) && CJK.test(r.title), `顶栏兜底标题只用中文（和左侧菜单一致），不泰中混在一句：${r.title}`);
      assert.match(read(`apps/web/src/app/staff/clearance/${dir}/page.tsx`), new RegExp(`modules/clearance-admin/${view}"`));
      assert.match(code(`${WEB}/${view}.tsx`), new RegExp(`<ClearanceFrame need="${need}"`), `${view} 要的权限不对`);
    }
    const files = [...fs.readdirSync(path.join(ROOT, WEB)).map((f) => `${WEB}/${f}`), "apps/web/src/services/clearance-admin-api.ts"];
    for (const f of files) {
      const src = code(f);
      assert.ok(!/\b(window\.)?(alert|confirm|prompt)\(/.test(src.replace(/ConfirmDialog|setConfirm\w*\(|confirm(Offline|Delete|DeleteNow)\(/g, "")), `${f} 里有浏览器自带的弹窗`);
    }
    const wf = code("apps/web/src/modules/layout/WorkbenchFrame.tsx");
    for (const [dir, key] of [["products", "productsTitle"], ["review", "reviewTitle"], ["categories", "categoriesTitle"], ["settlements", "settlementsTitle"], ["reports", "reportsTitle"]]) {
      assert.ok(wf.includes(`"/staff/clearance/${dir}": "${key}"`), `顶栏标题 ${dir} 没跟着语言切换`);
    }
    assert.match(wf, /const title = clearanceKey \? clearanceT\(clearanceKey\) : workbench\.title;/, "顶栏标题没用当前语言");
    const frame = code(`${WEB}/ui.tsx`);
    assert.match(frame, /fetchMyClearancePermissions\(\)/, "进页面要现问权限");
    assert.match(frame, /!allowed \|\| !ctx \? \(\s*<div data-no-permission/, "没权限要只显示「没有权限」");
    const i18n = code(`${WEB}/i18n.ts`);
    assert.match(i18n, /window\.localStorage\.setItem\(LANG_STORAGE_KEY, lang\)/, "选过的语言要记在浏览器本地");
    assert.match(i18n, /useSyncExternalStore\(subscribeLang, readClearanceLang, \(\) => DEFAULT_CLEARANCE_LANG\)/);
  });

  await check("P5b 接口：页面用到的网址后端都有、都不在 /staff/clearance/ 下；实时通道有 clearance", () => {
    const routes = read(`${API}/routes.ts`) + read(`${API}/seller-routes.ts`);
    const used = [...read("apps/web/src/services/clearance-admin-api.ts").matchAll(/["`](\/(?:staff|admin)\/clearance-[a-z-]+\/[a-z/-]+)/g)].map((m) => m[1]);
    assert.ok(new Set(used).size >= 20, `只找到 ${used.length} 个接口`);
    for (const u of new Set(used)) {
      assert.ok(routes.includes(`"${u}"`), `后端没有 ${u}`);
      assert.ok(!u.startsWith("/staff/clearance/"), `${u} 落在页面网址下面，请求到不了后端`);
    }
    assert.match(read("apps/web/src/services/realtime.ts"), /export type RealtimeTopic = [^;]*"clearance"/);
    assert.match(code(`${WEB}/useClearanceMenu.ts`), /subscribeRealtime\(\["clearance"\]/);
  });

  await check("P5c 表单和审核：禁发提示常驻、内部备注旁写明客户看不到、上架中变灰写明先下架、自己的不能审、退回必须写意见、下架先确认", () => {
    const ed = code(`${WEB}/ProductEditor.tsx`);
    assert.match(ed, /data-forbidden-notice[^>]*>\s*⚠ \{t\("forbiddenNotice"\)\}/, "表单底部没有常驻禁发提示");
    assert.match(ed, /data-note-hint[^>]*>\{t\("noteHint"\)\}/, "内部备注旁没写客户看不到");
    assert.match(ed, /listedLock && \(k === "name" \|\| k === "categoryId" \|\| k === "unit" \|\| k === "minOrderQty" \|\| k === "warehouse"\)/, "上架中变灰的栏目不对");
    assert.match(ed, /t\("lockedListed"\)/);
    assert.match(ed, /const blocker = submitBlocker\(imageCount, payload\.stock\);/, "提交前页面里没核图和库存");
    assert.match(ed, /setConfirm\("offline"\)/, "下架没先出确认框");
    assert.match(ed, /if \(busyRef\.current\) return;\s*busyRef\.current = true;/, "表单没挡连点");
    assert.match(ed, /setDetail\(before\);/, "调图片顺序失败没放回原样");
    const rv = code(`${WEB}/ReviewView.tsx`);
    assert.match(rv, /const selfBlocked = !!detail\?\.isMine && !isAdmin;/, "只挡员工自审，admin 可以审自己发的（第 100 轮）");
    assert.match(rv, /disabled=\{isBusy \|\| selfBlocked\}/, "自己的商品审核按钮没变灰");
    assert.match(rv, /t\("selfReview"\)/);
    assert.match(rv, /disabled=\{isBusy \|\| !commentOk\}/, "没写意见也能点退回");
    assert.match(rv, /setOfflineTarget\(p\)/, "审核页下架没先出确认框");
    const cat = code(`${WEB}/CategoriesView.tsx`);
    assert.match(cat, /disabled=\{isBusy \|\| c\.productCount > 0\}/, "在用的分类删除没变灰");
    assert.match(cat, /t\("inUse", \{ n: c\.productCount \}\)/);
    assert.match(cat, /setItems\(before\);/, "分类调顺序失败没放回原样");
  });

  await check("P5d 员工管理：不再出现尾货两个勾（第 100 轮，照货源第 93 轮）；后端勾选接口保留", () => {
    const page = code("apps/web/src/app/admin/page.tsx");
    const staffSection = page.slice(page.indexOf('<section id="staff"'), page.indexOf("</section>", page.indexOf('<section id="staff"')));
    assert.ok(staffSection.length > 100, "找不到员工管理那一段");
    assert.ok(!/尾货发布|尾货审核|clearance_publish|clearance_review|StaffClearancePermission|clearancePerms|data-clearance-perms/.test(page), "员工管理里还有尾货勾选");
    assert.ok(!fs.existsSync(path.join(ROOT, "apps/web/src/components/admin/StaffClearancePermissions.tsx")), "勾选组件整块不用了，应该删掉");
    const routes = read(`${API}/routes.ts`);
    assert.ok(routes.includes('"/admin/clearance-permissions/list"') && routes.includes('"/admin/clearance-permissions/set"'), "后端勾选接口要保留");
    assert.match(code(`${API}/permissions.ts`), /return new Set\(auth\.role === "admin" \|\| auth\.role === "staff" \? CLEARANCE_PERMISSIONS : \[\]\);/, "员工一律两项都有");
  });

  await check("P8 提示和报错存词条键、显示时才翻：切语言后已显示的提示也跟着换（后台原因同理）", async () => {
    const notes = await import("../apps/web/src/modules/clearance-admin/notes");
    const tOf = (lang: "th" | "zh") => (key: msgs.ClearanceMsgKey, vars?: Record<string, string | number>) => msgs.clearanceText(lang, key, vars);
    const errOf = (lang: "th" | "zh") => (e: unknown) => errs.errorText(e, lang);
    const toast = notes.note("tApproved");
    assert.equal(notes.renderNote(toast, tOf("th"), errOf("th")), msgs.TH.tApproved);
    assert.equal(notes.renderNote(toast, tOf("zh"), errOf("zh")), msgs.ZH.tApproved);
    const fail = notes.note("failed", { action: notes.note("actApprove"), reason: notes.noteErr(new Error("permission denied")) });
    const th = notes.renderNote(fail, tOf("th"), errOf("th"));
    const zh = notes.renderNote(fail, tOf("zh"), errOf("zh"));
    assert.ok(THAI.test(th) && !CJK.test(th), `泰语下的失败提示混了中文：${th}`);
    assert.ok(CJK.test(zh) && !THAI.test(zh), `中文下的失败提示混了泰文：${zh}`);
    assert.equal(notes.renderNote([notes.note("imgFull"), notes.note("imgFull")], tOf("zh"), errOf("zh")), `${msgs.ZH.imgFull}\n${msgs.ZH.imgFull}`);
    assert.equal(notes.renderNote(null, tOf("th"), errOf("th")), "");
    for (const view of ["ProductsView", "ProductEditor", "ReviewView", "CategoriesView", "RevisionsPanel", "SettlementsView", "ReportsView"]) {
      const src = code(`${WEB}/${view}.tsx`);
      assert.ok(!/const \[(error|toast|commentError), set\w+\] = useState\(""\)/.test(src), `${view} 的提示还存成文字`);
      for (const m of src.matchAll(/set(?:Toast|Error|CommentError)\(([^;\n]*?)\);/g)) {
        assert.ok(!/(^|[^\w.])(t|err)\(/.test(m[1]), `${view} 存进提示的是翻好的文字：${m[0]}`);
      }
      assert.ok(!/<(ErrorLine|ToastLine) text=\{(error|toast)\}/.test(src), `${view} 显示提示没按当前语言翻`);
    }
  });

  await check("P9a 对外价：格式、上限、不低于卖家价；差价和百分比（整数算，不出浮点尾巴）", () => {
    assert.deepEqual(rules.checkListPrice("", 10000), { ok: false, error: "vListPrice" });
    assert.deepEqual(rules.checkListPrice("0", 10000), { ok: false, error: "vListPrice" });
    assert.deepEqual(rules.checkListPrice("1.234", 10000), { ok: false, error: "vListPrice" });
    assert.deepEqual(rules.checkListPrice("10000000.01", null), { ok: false, error: "vListPriceMax" });
    assert.deepEqual(rules.checkListPrice("99.99", 10000), { ok: false, error: "vListPriceBelow", vars: { price: "100.00" } });
    assert.deepEqual(rules.checkListPrice("100", 10000), { ok: true, satang: 10000 }, "等于卖家价可以");
    assert.deepEqual(rules.checkListPrice("120", 10000), { ok: true, satang: 12000 });
    assert.deepEqual(rules.priceMarkup(12000, 10000), { diffSatang: 2000, pct: "20.0" });
    assert.deepEqual(rules.priceMarkup(10000, 10000), { diffSatang: 0, pct: "0.0" });
    assert.deepEqual(rules.priceMarkup(10050, 30000), { diffSatang: -19950, pct: "-66.5" });
    assert.deepEqual(rules.priceMarkup(1001, 3000), { diffSatang: -1999, pct: "-66.6" });
    assert.deepEqual(rules.priceMarkup(3001, 3000), { diffSatang: 1, pct: "0.0" });
    assert.deepEqual(rules.priceMarkup(13000, 10500), { diffSatang: 2500, pct: "23.8" });
    assert.equal(rules.priceMarkup(null, 10000), null);
    assert.equal(rules.priceMarkup(12000, null), null);
    assert.equal(msgs.clearanceText("zh", "priceDiff", { diff: "20.00", pct: "20.0" }), "差价 ฿20.00（+20.0%）");
    assert.equal(msgs.clearanceText("zh", "listPriceAtReview"), "待审核时填");
  });

  await check("P9b 改动对照：逐栏比的键跟后端 REVISION_CONTENT_KEYS 一致；改动审核对外价默认值；图片比地址和顺序", async () => {
    const view = await import("../apps/api/src/modules/clearance/revision-view");
    assert.deepEqual([...rules.REVISION_FIELD_KEYS], [...view.REVISION_CONTENT_KEYS]);
    const base = { name: "a", specText: null, categoryId: "c1", unit: "piece", minOrderQty: 2, sellerPriceSatang: 10000, locationProvince: "chiang_mai", pickupAddress: "x", pickupContactName: "n", pickupContactPhone: "1" };
    assert.deepEqual(rules.revisionDiffKeys(base, { ...base }), []);
    assert.deepEqual(rules.revisionDiffKeys(base, { ...base, name: "b", sellerPriceSatang: 10500, specText: "" }), ["name", "sellerPriceSatang"], "空串和 null 当成一样");
    assert.deepEqual(rules.revisionListPriceInit(12000, 10000, 10500), { required: true, initial: "" }, "卖家价变了：必须填、默认空");
    assert.deepEqual(rules.revisionListPriceInit(12000, 10000, 10000), { required: false, initial: "120.00" }, "没变：默认填现在的对外价");
    assert.ok(rules.sameImageList(["/a", "/b"], ["/a", "/b"]));
    assert.ok(!rules.sameImageList(["/a", "/b"], ["/b", "/a"]), "顺序变了也算改了");
    assert.ok(!rules.sameImageList(["/a"], ["/a", "/b"]));
  });

  await check("P9c 结算勾选合计、举报备注必填、状态键跟后端一致、府名（泰语泰文、中文带英文名）", () => {
    const items = [{ id: "a", status: "pending", amountSatang: 20000 }, { id: "b", status: "transferred", amountSatang: 5000 }, { id: "c", status: "pending", amountSatang: 1050 }];
    assert.deepEqual(rules.settlementSelection(items, new Set(["a", "b", "c", "zz"])), { ids: ["a", "c"], totalSatang: 21050 }, "只算待结算的");
    assert.deepEqual(rules.settlementSelection(items, new Set()), { ids: [], totalSatang: 0 });
    assert.deepEqual([...rules.SETTLEMENT_STATUSES], [...backend.SETTLEMENT_STATUSES]);
    assert.deepEqual([...rules.REPORT_STATUSES], [...backend.REPORT_STATUSES]);
    assert.deepEqual([...rules.REPORT_REASONS], [...backend.REPORT_REASONS]);
    assert.equal(rules.REPORT_HANDLE_NOTE_MAX, backend.REPORT_NOTE_MAX);
    assert.deepEqual(rules.checkHandleNote("  "), { ok: false, error: "vHandleNote" });
    assert.deepEqual(rules.checkHandleNote("ก".repeat(501)), { ok: false, error: "vHandleNoteLong" });
    assert.deepEqual(rules.checkHandleNote(" ok "), { ok: true, note: "ok" });
    for (const s of rules.SETTLEMENT_STATUSES) assert.ok(msgs.TH[`stl_${s}` as msgs.ClearanceMsgKey] && msgs.ZH[`stl_${s}` as msgs.ClearanceMsgKey]);
    for (const s of rules.REPORT_STATUSES) assert.ok(msgs.TH[`rpt_${s}` as msgs.ClearanceMsgKey]);
    for (const r of rules.REPORT_REASONS) assert.ok(msgs.TH[`rr_${r}` as msgs.ClearanceMsgKey] && msgs.ZH[`rr_${r}` as msgs.ClearanceMsgKey]);
    assert.equal(rules.provinceLabel("th", "chiang_mai"), "เชียงใหม่");
    assert.equal(rules.provinceLabel("zh", "chiang_mai"), "เชียงใหม่（Chiang Mai）");
    assert.equal(rules.provinceLabel("zh", null), "");
    assert.equal(rules.provinceLabel("th", "nowhere"), "nowhere");
    assert.ok(errs.isKnownServerError("请填写处理备注"));
  });

  await check("P9d 页面源码：来源标签和筛选、客户上传审核填对外价、商品改动分页、结算按钮只给 admin、举报处理写备注", () => {
    const pv = code(`${WEB}/ProductsView.tsx`);
    assert.match(pv, /fetchClearanceProducts\(\{ status, q, page, pageSize: PAGE_SIZE, source \}\)/, "商品列表没按来源筛");
    assert.match(pv, /<option value="seller">\{t\("source_seller"\)\}<\/option>/);
    assert.match(pv, /<SourceTag source=\{p\.source\} t=\{t\} \/>/, "商品列表没有来源标签");
    assert.match(pv, /const canEdit = \(p: \{ isMine: boolean; source: string \}\) => p\.source !== "seller" && \(p\.isMine \|\| isAdmin\);/, "admin 能编辑别的员工发的、客户上传的谁都不能编辑");
    const pd = code(`${WEB}/ProductDetails.tsx`);
    for (const k of ["fSeller", "fSellerPrice", "fListPrice", "listPriceAtReview", "fProvince", "fPickupAddress", "fPickupContact"]) assert.ok(pd.includes(`t("${k}")`), `详情里没有 ${k}`);
    assert.match(pd, /provinceLabel\(ctx\.lang, item\.locationProvince\)/);
    const rv = code(`${WEB}/ReviewView.tsx`);
    assert.match(rv, /if \(item\.source === "seller"\) \{\s*const c = checkListPrice\(listPrice, item\.sellerPriceSatang\);\s*if \(!c\.ok\) \{ setListPriceShown\(true\); return; \}/, "客户上传的审核通过前没核对外价");
    assert.match(rv, /await approveClearanceProduct\(item\.id, price\);/);
    assert.match(rv, /\{sellerDetail && !selfBlocked && !rejecting \? \(\s*<ListPriceBox/, "客户上传的审核没有对外价输入框");
    assert.match(rv, /setListPrice\(""\);/, "对外价默认空");
    assert.match(rv, /<RevisionsPanel /, "审核页没有商品改动分页");
    const lp = code(`${WEB}/ListPriceBox.tsx`);
    assert.match(lp, /priceMarkup\(parsed, sellerPriceSatang\)/, "没实时算差价");
    assert.match(lp, /t\("listPriceRef"/, "没显示卖家价作参考");
    const rp = code(`${WEB}/RevisionsPanel.tsx`);
    assert.match(rp, /revisionDiffKeys\(oldFields, newFields\)/, "改动对照没逐栏比");
    assert.match(rp, /data-changed=\{hit \? "1" : "0"\}/, "改了的栏目没高亮");
    assert.match(rp, /imageRow\("revImagesOld", oldUrls, "old"\)/);
    assert.match(rp, /imageRow\("revImagesNew", newUrls, "new"\)/);
    assert.match(rp, /if \(init\.required \|\| listPrice\.trim\(\) !== init\.initial\)/, "卖家价变了必须填 / 没变可以不改");
    assert.match(rp, /disabled=\{isBusy \|\| !commentOk\}/, "退回没写意见也能点");
    const sv = code(`${WEB}/SettlementsView.tsx`);
    assert.match(sv, /<ClearanceFrame need="any" title="settlementsTitle">/);
    assert.match(sv, /\{isAdmin \? \(\s*<div[^>]*>\s*<button type="button" data-action="mark-transferred"/, "标记已转只给 admin");
    assert.match(sv, /\{isAdmin \? \(\s*<td style=\{tdStyle\}>\s*\{r\.status === "transferred" \? \(\s*<button type="button" data-unmark/, "撤销只给 admin");
    assert.match(sv, /t\("stlMarkText", \{ n: confirm\.ids\.length, amount: formatSatang\(confirm\.total\) \}\)/, "确认框没列合计金额");
    assert.match(sv, /data\?\.totals\.pending/, "顶部没显示待结算合计");
    const rpv = code(`${WEB}/ReportsView.tsx`);
    assert.match(rpv, /<ClearanceFrame need="any" title="reportsTitle">/);
    assert.match(rpv, /const c = checkHandleNote\(noteText\);\s*if \(!c\.ok\) \{ setNoteError\(note\(c\.error\)\); return; \}/, "处理举报没核备注");
    assert.match(rpv, /disabled=\{busy \|\| !noteOk\}/, "没写备注也能点");
    assert.match(rpv, /billCreatorLabel\(\{ createdByMe: r\.handledByMe/, "处理人没照 operator-visibility（admin 名字、员工我 / 同事）");
    assert.match(rpv, /notifyClearanceMenu\(\);/, "处理完菜单数字没重问");
  });

  await check("P6 CI 登记了这个测试（build 任务）", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.scripts["test:clearance-admin-pages"], "tsx scripts/test-clearance-admin-pages.ts");
    const ci = read(".github/workflows/ci.yml");
    const buildJob = ci.slice(ci.indexOf("\n  build:"), ci.indexOf("\n  test-db:") > 0 ? ci.indexOf("\n  test-db:") : undefined);
    assert.match(buildJob, /run: npm run test:clearance-admin-pages/);
  });

  await check("P7 新文件里没有看不见的字符", () => {
    const files = [...fs.readdirSync(path.join(ROOT, WEB)).map((f) => `${WEB}/${f}`), "apps/web/src/services/clearance-admin-api.ts", "scripts/test-clearance-admin-pages.ts",
      "apps/web/src/app/staff/clearance/settlements/page.tsx", "apps/web/src/app/staff/clearance/reports/page.tsx"];
    for (const f of files) {
      const src = read(f);
      assert.ok(!/[\u200B-\u200D\u2060\uFEFF\u00AD]/.test(src), `${f} 里有零宽字符`);
      assert.ok(![...src].some((ch) => { const c = ch.codePointAt(0)!; return c >= 0x0E00 && c <= 0x0E7F && [0x0E3B, 0x0E3C, 0x0E3D, 0x0E3E, 0x0E5C, 0x0E5D].includes(c); }), `${f} 里有没分配的泰文码位`);
    }
  });

  console.log(`\n${passed} 通过，${failed} 失败`);
  if (failed > 0) process.exit(1);
}

void main();
