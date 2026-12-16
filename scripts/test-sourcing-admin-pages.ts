import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roleFunctionGroups } from "../apps/web/src/modules/layout/menu-config";
import { TH, ZH, DEFAULT_CLEARANCE_LANG } from "../apps/web/src/modules/clearance-admin/messages";
import { canOpen, factoryAge, pages, priceFen, sourcingError, thaiYear, units } from "../apps/web/src/modules/sourcing-admin/rules";
import { MSG, SOURCING_UNITS, cartonIncompleteMessage, categoryInUseMessage } from "../apps/api/src/modules/sourcing/common";
import { CARTON_SPEC_ZH } from "../packages/shared-types/sourcing-freight";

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
  assert.deepEqual(access, ["询价工作台", "报价单", "工厂", "产品", "审核", ...(role === "admin" ? ["分类"] : [])]);
}
const checks = readFileSync("apps/web/src/components/admin/StaffClearancePermissions.tsx", "utf8");
assert.doesNotMatch(checks, /sourcing|货源/i);
assert.match(checks, /尾货发布.*尾货审核/);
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
  "起订量最多 2147483647", "规格说明最多 1000 个字", "退回意见最多 500 个字"];
for (const file of ["factories", "categories", "products", "permissions", "freight"]) {
  const code = readFileSync(`apps/api/src/modules/sourcing/${file}.ts`, "utf8");
  for (const m of code.matchAll(/(?:BusinessError\(|error: )"([^"]+)"/g)) errors.push(m[1]);
}
for (const msg of errors) {
  assert.equal(sourcingError(new Error(msg), "zh"), msg);
  assert.doesNotMatch(sourcingError(new Error(msg), "th"), /[\u4e00-\u9fff]/, msg);
}
console.log("货源菜单、权限、单位、人民币、成立年限及后台错误词条检查通过");
