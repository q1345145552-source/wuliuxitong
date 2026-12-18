import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roleFunctionGroups } from "../apps/web/src/modules/layout/menu-config";
import { TH, ZH, DEFAULT_CLEARANCE_LANG } from "../apps/web/src/modules/clearance-admin/messages";
import {
  canOpen, cartonCbm, factoryAge, fenToInput, freightPriceFen, freightRemark, freightRoutes, missingCarton, pages, parseCartonCm, parseUnitsPerCarton,
  priceFen, sourcingError, thaiYear, transitDays, units,
} from "../apps/web/src/modules/sourcing-admin/rules";
import { MSG, SOURCING_UNITS, cartonIncompleteMessage, categoryInUseMessage } from "../apps/api/src/modules/sourcing/common";
import { CARGO_TYPES, CARGO_TYPE_ZH, CARTON_SPEC_KEYS, CARTON_SPEC_ZH } from "../packages/shared-types/sourcing-freight";

assert.equal(DEFAULT_CLEARANCE_LANG, "th");
for (const role of ["admin", "staff"] as const) {
  const groups = roleFunctionGroups[role];
  const group = groups[groups.findIndex(g => g.groupLabel === "尾货清仓") + 1];
  assert.equal(group.groupLabel, "工厂货源");
  const access = group.items.filter(item => {
    const page = pages.find(k => item.href === "/staff/sourcing/" + k);
    assert.ok(page);
    assert.equal(item.id, role + "-func-sourcing-" + page);
    return canOpen(role, page);
  }).map(i => i.label);
  assert.deepEqual(access, ["询价工作台", "报价单", "工厂", "产品", "审核", "估算运价表", ...(role === "admin" ? ["分类"] : [])]);
}
// 第 100 轮：尾货也照货源第 93 轮放开，员工管理里两边的权限勾都不再显示（勾选组件整块删掉）
const adminPage = readFileSync("apps/web/src/app/admin/page.tsx", "utf8");
assert.doesNotMatch(adminPage, /useStaffSourcingPermissions|data-sourcing-perms|货源发布|货源审核/);
assert.doesNotMatch(adminPage, /StaffClearancePermissionChecks|尾货发布|尾货审核/);
for (const key of ["srcHistory", "srcTime", "srcRelisted", "srcOfflineReason", "srcRejected", "srcDeletedFactories"] as const) {
  assert.match(TH[key], /[ก-๙]/);
  assert.match(ZH[key], /[一-龥]/);
}
for (const page of pages) {
  assert.equal(canOpen("client", page), false);
  assert.match(readFileSync(`apps/web/src/app/staff/sourcing/${page}/page.tsx`, "utf8"), new RegExp(`page="${page}"`));
  assert.ok(TH[`src_${page}`] && ZH[`src_${page}`]);
}
assert.deepEqual(units, SOURCING_UNITS);
assert.deepEqual(units.map(u => TH[`unit_${u}`]), ["ชิ้น", "ชุด", "กล่อง", "กิโลกรัม", "เมตร"]);
assert.equal(priceFen("8.5"), 850);
assert.equal(priceFen("0.29"), 29);
assert.equal(priceFen("1000000.00"), 100000000);
for (const text of ["", "0", "-10", "8.555", "1e3", "1000000.01"]) assert.equal(priceFen(text), null);
assert.equal(factoryAge(String(thaiYear() - 10)), 10);
for (const year of ["1899", "2020.1", String(thaiYear() + 1)]) assert.equal(factoryAge(year), null);

const errors = [ZH.srcReasonInvalid, ...Object.values(MSG), categoryInUseMessage(7), "还有 3 件产品属于这个工厂",
  cartonIncompleteMessage(Object.values(CARTON_SPEC_ZH)), cartonIncompleteMessage(["发货仓"]),
  "外箱长要填大于 0、不超过 9999.9 的数（厘米，最多 1 位小数）", "外箱高要填大于 0、不超过 9999.9 的数（厘米，最多 1 位小数）",
  "每箱个数要填 1 到 1000000 的整数",
  "成立年份必须是 1900 到 2026 的整数", "工厂名请填写 1 到 120 个字", "城市请填写 1 到 40 个字",
  "起订量最多 2147483647", "规格说明最多 1000 个字", "退回意见最多 500 个字",
  // 第 95 轮运价表接口里带 仓库·方式（·货型）的报错（第 96 轮补泰语）
  "义乌·海运·普货：单价要填 0.01 元到 100 万元 / 方（按分填整数），或者清空", "广州·陆运·特货 重复提交了",
  "广州·陆运 时效：两个天数都要填 1 到 365 的整数，前一个不能大于后一个；或者都清空", "义乌·海运 时效重复提交了"];
for (const file of ["factories", "categories", "products", "permissions", "freight"]) {
  const code = readFileSync(`apps/api/src/modules/sourcing/${file}.ts`, "utf8");
  for (const m of code.matchAll(/(?:BusinessError\(|error: )"([^"]+)"/g)) errors.push(m[1]);
}
for (const msg of errors) {
  assert.equal(sourcingError(new Error(msg), "zh"), msg);
  assert.doesNotMatch(sourcingError(new Error(msg), "th"), /[\u4e00-\u9fff]/, msg);
}
assert.equal(sourcingError(new Error("广州·陆运·商检货：单价要填 0.01 元到 100 万元 / 方（按分填整数），或者清空"), "th"),
  TH.frPriceInvalid.replace("{name}", "กว่างโจว · ทางรถ · ต้องตรวจสอบสินค้า"));
assert.equal(sourcingError(new Error(cartonIncompleteMessage(["外箱宽", "发货仓"])), "th"), "ข้อมูลลังยังไม่ครบ: ขาด ความกว้างลัง, โกดังส่งสินค้า");
assert.equal(sourcingError(new Error(MSG.listedCartonClear), "th"), TH.srcCartonNoClear);
assert.equal(ZH.srcCartonNoClear, MSG.listedCartonClear);
assert.equal(ZH.srcCartonMissing.replace("{name}", "外箱长、货型"), cartonIncompleteMessage(["外箱长", "货型"]));

// 第 96 轮：装箱规格输入、每箱方数（共用算法）、缺项顺序同后台
for (const k of CARTON_SPEC_KEYS) assert.equal(ZH[`carton_${k}`], CARTON_SPEC_ZH[k]);
for (const c of CARGO_TYPES) assert.equal(ZH[`cargo_${c}`], CARGO_TYPE_ZH[c]);
assert.equal(parseCartonCm("42.5"), 42.5);
assert.equal(parseCartonCm(" "), null);
for (const text of ["0", "0.0", "12.34", "10000", "-1", "1e2", "abc"]) assert.equal(parseCartonCm(text), undefined, text);
assert.equal(parseCartonCm("9999.9"), 9999.9);
assert.equal(parseUnitsPerCarton("24"), 24);
assert.equal(parseUnitsPerCarton(""), null);
for (const text of ["0", "1.5", "1000001", "-3"]) assert.equal(parseUnitsPerCarton(text), undefined, text);
assert.equal(cartonCbm("50", "40", "42.5"), 0.085);
assert.equal(cartonCbm("100", "100", "100"), 1);
assert.equal(cartonCbm("50", "", "40"), null);
assert.deepEqual(missingCarton({ cartonLengthCm: 1, cartonWidthCm: null, cartonHeightCm: 2, unitsPerCarton: 3, cargoType: "", shipWarehouseId: undefined }),
  ["cartonWidthCm", "cargoType", "shipWarehouseId"]);
assert.deepEqual(missingCarton({ cartonLengthCm: 1, cartonWidthCm: 1, cartonHeightCm: 1, unitsPerCarton: 1, cargoType: "normal", shipWarehouseId: "wh_yiwu_01" }), []);

// 估算运价表：4 行固定顺序，元→分，时效两格
assert.deepEqual(freightRoutes.map(r => `${r.warehouseId}:${r.transportMode}`), ["wh_yiwu_01:sea", "wh_yiwu_01:land", "wh_guangzhou_01:sea", "wh_guangzhou_01:land"]);
assert.equal(freightPriceFen("580.5"), 58050);
assert.equal(freightPriceFen(""), null);
for (const text of ["0", "0.001", "1000000.01", "abc", "-5"]) assert.equal(freightPriceFen(text), undefined, text);
assert.equal(fenToInput(58050), "580.50");
assert.equal(fenToInput(50000), "500");
assert.equal(fenToInput(null), "");
assert.deepEqual(transitDays("5", "8"), [5, 8]);
assert.deepEqual(transitDays("7", "7"), [7, 7]);
assert.equal(transitDays(" ", ""), null);
for (const [a, b] of [["8", "5"], ["0", "3"], ["5", ""], ["1", "366"], ["1.5", "3"]]) assert.equal(transitDays(a, b), undefined, `${a}-${b}`);
assert.equal(freightRemark("义乌·海运·普货 ¥500/方 → ¥580.50/方", "th"), "อี้อู · ทางเรือ · สินค้าทั่วไป ¥500/คิว → ¥580.50/คิว");
assert.equal(freightRemark("广州·陆运·特货 ¥570/方 → 未设", "th"), "กว่างโจว · ทางรถ · สินค้าพิเศษ ¥570/คิว → ยังไม่ตั้ง");
assert.equal(freightRemark("广州·陆运 时效 未设 → 约 5–8 天", "th"), "กว่างโจว · ทางรถ ระยะเวลาขนส่ง ยังไม่ตั้ง → ประมาณ 5–8 วัน");
assert.equal(freightRemark("义乌·海运·普货 ¥500/方 → ¥580.50/方", "zh"), "义乌·海运·普货 ¥500/方 → ¥580.50/方");
assert.equal(freightRemark("别的格式", "th"), "别的格式");

// 新词条泰中都有字
const r96 = Object.keys(TH).filter(k => /^(fCarton|carton|cargo_|srcCarton|src_freight|fr)/.test(k)) as (keyof typeof TH)[];
assert.ok(r96.length >= 40);
for (const k of r96) {
  if (k === "cartonCmUnit" || /^frWh_|^frUnit$|^frDays$|^frAbout$/.test(k)) { assert.ok(TH[k] && ZH[k], k); continue; }
  assert.match(TH[k], /[ก-๙]/, k);
  assert.match(ZH[k], /[一-龥]/, k);
}
assert.ok(ZH.frNotice.includes("不影响财务系统2 的真实账单") && ZH.frNotice.includes("运费已含清关和进口税"));

// 页面接线：编辑页有装箱规格、详情显示 6 项、列表有缺规格标签、运价表员工只读 / 管理员改
const editor = readFileSync("apps/web/src/modules/sourcing-admin/Editor.tsx", "utf8");
assert.match(editor, /srcCartonMissing/);
assert.match(editor, /srcCartonNoClear/);
assert.match(editor, /cartonCbm/);
const productsPage = readFileSync("apps/web/src/modules/sourcing-admin/Products.tsx", "utf8");
assert.match(productsPage, /<CartonInfo ctx=\{ctx\} item=\{item\} \/>/);
assert.match(productsPage, /p\.status === "listed" && missingCarton\(p\)\.length > 0/);
const freightPage = readFileSync("apps/web/src/modules/sourcing-admin/FreightRates.tsx", "utf8");
assert.match(freightPage, /const admin = ctx\.role === "admin"/);
assert.match(freightPage, /\{admin && <FreightHistory/);
assert.match(freightPage, /\{admin && <div className="src-row">/);
console.log("货源菜单、权限、单位、人民币、成立年限、装箱规格、估算运价表及后台错误词条检查通过");
