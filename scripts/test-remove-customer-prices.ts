/**
 * 超管「系统配置 → 运费配置」去掉「客户价格管理」（2026-12-21 老板）：
 *   截图问「这是什么鬼，为什么是英文」→ 查清那块每个客户 6 个单价 + 「取消低消」2026-06 做的、6-24 以后没有地方拿它算钱 →
 *   「物流系统应该没有运单价格吧？运单价格在财务系统」→「还是去掉吧，省得以后误导了」。
 *
 * 盯的：
 *   R1 后台只剩两条低消接口（GET / POST /admin/shipping/config），价格那几条（rates / client-config / client prices）没了；
 *   R2 页面那块没了（客户价格管理、取消低消、按客户查 / 存价格），两个低消还在、能存，说明不再说「按低消计算运费」；
 *   R3 前台接口函数、没人调的算钱函数 calcOrderAmountCny、默认运费常量都删干净了，员工导出照旧读低消；
 *   R4 数据没动：库里 pricing_rules 那张表还在（设计图里还有 PricingRule），这次没有迁移去删它。
 * 不连库。
 */
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (rel: string) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const exists = (rel: string) => fs.existsSync(new URL(`../${rel}`, import.meta.url));
/** 去掉注释只看代码（文件里写明「原来有客户价格管理、为什么删」的说明不算页面上还有） */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

async function main() {
  console.log("运费配置去掉「客户价格管理」（2026-12-21）");

  await check("R1 后台只剩两条低消接口，价格那几条没了", async () => {
    const paths: string[] = [];
    const recorder = {
      get: (p: string) => { paths.push(`GET ${p}`); },
      post: (p: string) => { paths.push(`POST ${p}`); },
      put: (p: string) => { paths.push(`PUT ${p}`); },
      delete: (p: string) => { paths.push(`DELETE ${p}`); },
      patch: (p: string) => { paths.push(`PATCH ${p}`); },
    };
    const mod = await import("../apps/api/src/modules/shipping-config/routes");
    mod.registerShippingConfigRoutes(recorder as never);
    assert.deepEqual(paths.sort(), ["GET /admin/shipping/config", "POST /admin/shipping/config"]);
    const src = code("apps/api/src/modules/shipping-config/routes.ts");
    assert.ok(!/prisma\.pricingRule/.test(src), "后台还在读写 pricing_rules");
  });

  await check("R2 页面：「客户价格管理」那块没了，两个低消还在、能存，说明写清楚只管导出的计费体积", () => {
    const cfg = code("apps/web/src/components/admin/ShippingConfig.tsx");
    for (const gone of ["客户价格管理", "取消低消", "fetchClientShippingConfig", "saveClientShippingConfig", "clientPrices", "rateItems", "clientList"]) {
      assert.ok(!cfg.includes(gone), `运费配置页还有「${gone}」`);
    }
    assert.ok(cfg.includes("海运低消（立方米）") && cfg.includes("陆运低消（立方米）"), "两个低消输入框没了");
    assert.match(cfg, /await updateShippingConfig\(\{ sea_min_volume: props\.shippingConfigSea, land_min_volume: props\.shippingConfigLand \}\);/, "低消保存没了");
    assert.ok(cfg.includes("只用在员工「运单管理 → 导出 Excel」的「计费体积」那一列") && cfg.includes("运费由财务系统算，这里不影响收多少钱"), "低消的说明没换");
    assert.ok(!cfg.includes("按低消计算运费"), "说明里还写着「按低消计算运费」（物流系统不算运费）");
    const admin = code("apps/web/src/app/admin/page.tsx");
    for (const gone of ["fetchAdminShippingRates", "fetchClientShippingConfig", "saveClientShippingConfig", "loadRates", "rateItems", "rateDefaults", "loadClientPrices", "DEFAULT_SHIPPING_PRICES", "onRatesReload", "clientMinVolumeDisabled"]) {
      assert.ok(!admin.includes(gone), `超管页还有「${gone}」`);
    }
    assert.match(admin, /<ShippingConfig\s+visible=\{activeSection === "shipping-config"\}[\s\S]{0,400}?onToast=\{setToast\}\s*\/>/, "超管页没接上运费配置（低消）");
    assert.match(admin, /fetchShippingConfig\(\)\.then\(/, "超管页不再读低消了（要真调用，不是只留 import）");
  });

  await check("R3 前台接口函数、没人调的算钱函数、默认运费常量都删干净；员工导出照旧读低消", () => {
    const api = code("apps/web/src/services/business-api.ts");
    for (const gone of ["fetchShippingPrices", "fetchAdminShippingRates", "fetchClientShippingConfig", "saveClientShippingConfig", "ShippingPriceItem", "/admin/shipping/rates", "/admin/shipping/client-config", "/client/shipping/prices"]) {
      assert.ok(!api.includes(gone), `business-api 还有「${gone}」`);
    }
    assert.match(api, /export async function fetchShippingConfig\(\)/, "低消读取函数没了");
    assert.ok(api.includes("export async function updateShippingConfig("), "低消保存函数没了");
    const billing = code("apps/web/src/modules/billing/billing-utils.ts");
    assert.ok(!billing.includes("export function calcOrderAmountCny"), "没人调的算钱函数还在");
    assert.match(billing, /export function formatCny\(/, "formatCny 被一起删了（别处还在用）");
    assert.ok(!exists("packages/shared-types/constants.ts"), "默认运费常量文件还在");
    assert.ok(code("apps/web/src/app/staff/page.tsx").includes("await fetchShippingConfig()"), "员工导出不再读低消了");
    assert.ok(!read("apps/web/src/app/globals.css").includes(".client-price-row"), "「客户价格管理」那一行的样式还在");
    assert.ok(!code("apps/api/prisma/seed.ts").includes("pricingRule"), "种子数据还在造计费规则");
  });

  await check("R4 数据没动：设计图里 PricingRule（pricing_rules 表）还在，这次没有迁移去删它", () => {
    const schema = read("apps/api/prisma/schema.prisma");
    assert.match(schema, /model PricingRule \{[\s\S]*?@@map\("pricing_rules"\)/, "pricing_rules 那张表从设计图里删了（删表要另外问老板）");
    const migrations = fs.readdirSync(new URL("../apps/api/prisma/migrations/", import.meta.url));
    for (const dir of migrations) {
      const file = new URL(`../apps/api/prisma/migrations/${dir}/migration.sql`, import.meta.url);
      if (!fs.existsSync(file)) continue;
      assert.ok(!/DROP TABLE[^;]*pricing_rules/i.test(fs.readFileSync(file, "utf8")), `迁移 ${dir} 在删 pricing_rules`);
    }
  });

  console.log(`运费配置去掉客户价格管理：${passed} 项全过`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
