# 2026-12-02 四端运单导出的创建 / 更新时间改北京时间

## 来由

- 老板问「附加费功能没问题吧」，我说附加费导出的时间是接口原样时间串（像 `2026-12-02T04:10:00.000Z`，比北京时间慢 8 小时）。顺带查出四端运单导出的「创建时间 / 更新时间」一直也是这样。问他要不要一起改，他回「要」。
- 之后查出财务系统2 自己有附加费（仓管记、进账单），他定「还是在财务系统记」，物流附加费那批不上线（分支 `claude/order-surcharges` 留着不删，见 `docs/sessions/2026-11-17-order-surcharges.md` 在那个分支上的记录）。
- 这一处跟附加费无关，从线上版本 55ac9f0 单独做，分支 `claude/export-beijing-time`。

## 改了什么

- 超管 `exportOrdersToExcel`、员工运单导出、客户「我的运单」导出、代理 `toExcelRow`：「创建时间」「更新时间」用 `formatBeijingTimeShort(…, "-")`，写成北京时间 `2026-12-02 12:10`，空的照旧写「-」。员工那份只有「更新时间」。
- 接口给的都是 `toISOString()`（世界标准时间）：超管 `/admin/orders`、员工 `/staff/shipments`、客户 `/client/orders`、代理 `/agent/shipments` 都核过。
- 「到仓日期」是 `orders.ship_date` 字符串（日期文字），不动。别的导出粗查没再看到原样写时间串的列。

## 验证

- `scripts/test-shipment-export.ts` 第 12 项：换算（含跨北京半夜、空值）+ 四处源码都用北京时间 + 原样写法一处不许留。
- `scripts/test-agent-shipments-page-behavior.ts` A7：真跑代理导出，核「创建时间 / 更新时间」是 `2026-11-20 08:00`。
- 改坏 5 种（四处改回原样 + 代理换成不换时区的 `formatDateTime`）全红。
- 本机照 CI 的 build 组：93/93 全过（第 3 步网页类型检查、第 93 步真构建都过；`.audit/2026-12-02/order-surcharges/ci/run-build-export-only.log`）。test-db 组没跑：只改网页导出和不连库的测试。

## 上线

只改网页导出和不连库的测试，没有迁移、没有接口变化。等老板说「上」再推、再 deploy.sh。
