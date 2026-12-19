# 我的账单 · 第 1 轮复审整改与第 2 轮交付

**状态：本地完成，等待第 3 轮确认。** 2026-12-17，独立分支 `codex/customer-bills-1217`，基线 `afc2be8d`。未提交、推送、合并或上线。本地跟踪的 `origin/main` 已领先 10 个提交，未把其他功能带入本轮。未连接正式财务、未读取正式密钥、未使用真实客户或正式库。与本任务无关的旧隐私页笔记未动。

## 页面

| 位置 | 入口与语言 |
| --- | --- |
| 湘泰网页 | 客户工作台 → 服务 → 我的账单（手机先展开导航），`/client/bills`。账单内容默认中文，页内可切泰文、英文；原工作台菜单、顶栏和底栏沿用中文。 |
| Double H | 首页原运费账单图标 → `/m/bills`。沿用应用泰、英语言。该入口与尾货清仓的采购账单不同。 |

- 对账页显示财务给出的未付、其中逾期、总额、已到账、核对中、减免、汇差减免和多付款。没有重新计算金额、折算币种或按当前日期改判状态。泰铢账单、泰铢付款按财务给的泰铢大字、人民币小字排版。
- 默认列未付清，切到“全部”可看历史。付款记录显示每笔分配、转余额、核对状态；区分代理代付、银行转账、余额扣款与多付款抵扣。没有付款、下载、编辑操作。正常数据、已付清、无账单、加载、失败可重试分开处理。
- 本地截图：`outputs/customer-bills-1217/index.html`，同目录 `screens/` 共 58 张 PNG。压缩包解压后打开 index.html。样例 1～6 两端各有 1360×940 电脑、390×844 手机首屏，另有空状态、暂时不可用、加载、付款记录和长列表。长图只加高同宽窗口，非真手机或正式环境验收。

## 文件清单

| 文件 | 本轮内容 |
| --- | --- |
| `apps/api/src/server.ts` | 复用现有登录解析，发回本人数据前再验证。 |
| `apps/api/src/modules/finance2-bills/{routes,views}.ts` | 查账前后复核公司和归属；统一大小写、空白规则；拒绝重复付款 ID 和不可能的未付数量。 |
| `apps/api/src/modules/finance2-holds/client.ts` | 仅账单调用显式开启 404 正文核验，保留钱包、扣货请求默认行为。 |
| `packages/shared-types/customer-bills.ts` | 服务端和前端共用的账单、付款、汇总和状态类型。 |
| `apps/web/src/modules/customer-bills/{CustomerBills.tsx,Statement.tsx,useStatement.ts,model.ts,labels.ts,bills.module.css}` | 页面、金额排版、排序、语言、样式、请求取消及防跨账号迟到响应。 |
| `apps/web/src/app/client/bills/page.tsx`、`apps/web/src/modules/layout/{menu-config.ts,WorkbenchFrame.tsx}` | 湘泰页面、客户菜单和标题。 |
| `apps/web/src/app/m/{bills/page.tsx,services.ts,mobile-shell.tsx}` | 打开 Double H 原运费账单入口，仅该页退出占位演示提示，复用移动端认证与语言。 |
| `scripts/test-finance2-bills{,-db,-page}.ts`、`scripts/test-mobile-{home-services,topbar}.ts`、`package.json`、`.github/workflows/ci.yml` | 数据、登录、界面和导航测试及命令注册。 |
| `docs/{api-contract,journal,lessons}.md`、本记录 | 接口 §36、ADR/术语建议及复审教训。项目暂无独立的索引、ADR 目录和术语表，后续建档时可按 §36 补录。 |

前轮的 API 注册、路径和 8 个样例分别在 `apps/api/src/main.ts`、`apps/api/src/modules/finance2-bills/paths.ts`、`scripts/fixtures/finance2-bills.json`。后端仅提供 `GET /client/finance2-bills`；不接收前端指定查哪一户，不改表，不新增业务写入。未改 rewrite 规则、登录流程、原余额、清仓业务。

## 验证证据与范围

1. 逐字段比对交接 ZIP：除演示唛头和客户名外，8 份样例一致；6 份成功响应共 50 张账单，46 笔付款。第 4、5 份样例顺序并非全为最新在前，因此按接口日期降序展示，不改原数组。名称保留原文，不翻译客户名。
2. `npm run test:finance2-bills` 12/12；`bash .github/scripts/run-db-test.sh test:finance2-bills-db` 37/37（先 35 项，后补角色和公司切换两项再复跑）；`npm run test:finance2-bills-page` 6/6。涵盖未登录、非客户、跨户、重名、迟到响应、上游 404/401/403/5xx、约 10 秒超时、恢复、筛选与付款类型。仅明确的 404 + not_found 显示无账单。
3. 代理钱包连库回归 12/12，另 18 组通过：`test:api-response`、`test:finance-link-source`、`test:finance2-holds-source`、`test:finance2-wallet-source`、`test:finance2-balance-source`、`test:wallet-adjust-source`、`test:agent-branding`、`test:sidebar-expanded-groups`、`test:session-api`、`test:session-stability`、`test:mobile-session`、`test:mobile-logout`、`test:mobile-home-services`、`test:mobile-topbar`、`test:mobile-page-transitions`、`test:mobile-clearance`、`test:mobile-clearance-orders`、`test:mobile-privacy`。API、Web、脚本三组类型检查与 `npm run build`（78/78）通过。非全仓测试，未运行远端 CI。
4. 本地 Chrome 自动化使用 Next 生产构建、真实物流登录和账单路由、隔离 PostgreSQL 16、回环地址假财务。品牌、消息等无关请求使用测试替身。截图使用这批本机登录生成的测试会话；另用湘泰电脑、湘泰手机视口、Double H 手机视口实际填写登录表单 → 菜单 → 账单 → 付款记录 → 账单 → 全部。逐张核对日期、金额、笔数、金额分配和币种，检查页面、容器和内容宽度 116 次，未见横向溢出。样例 3、5 加测 320、360、375、414、640、768、900、1024 宽。验收脚本第一次对出错提示做整节点文本匹配时包含了重试按钮，改为按状态区域中的提示文字匹配后全量复跑，无控制台错误或页面异常。
5. 访客不会触发查账；两端分别在查账中及成功后跨标签切换账号，旧账不再显示。另模拟错误归属、暂时不可用后重试成功，以及网页 pagehide / pageshow 恢复重新读取。浏览器截图回看后压缩了手机首屏间距，移除了该页原占位提示。离线相册的 58 个链接均实际解码并核对尺寸。
6. 临时库按当前 Prisma schema 从空库生成，未用 db push。未重放已知有旧约束问题的历史迁移链（见首轮记录）。测试 Web、API、假财务、临时 PostgreSQL 已停，临时库、凭据、脚本和日志已清理。截图在被忽略的本地 outputs 目录。

## 后续边界

- 不跨网络持有数据库事务或缓存客户账单。每次成功查询两次核对本公司客户 ID，时间、空间与本公司客户数 U 成正比；规模增长时应评估统一规范化标识和索引。账单及付款排序分别为 O(B log B)、O(P log P)，列表与分配明细占用 O(B + P + A)，B 为账单数，P 为付款数，A 为分配行数。
- 只有老板确认财务系统 2 的 §13 已上线并同意继续，才开始第 3 轮。届时另核现有三项环境配置、实际唛头匹配、2～3 户真账及旧设备兼容性。物流发布另需授权。
