# 2026-12-01 代理「运单」页按仓库分（工作区 dace，分支 liuyujiang2005-spec/agent-warehouse-separation；没提交、没推、没上线）

老板：「看一下里面的代理功能，好像没分仓库」。我查完给了 A（像到货通知那样上面一排仓库按钮）/ B（跟员工、客户运单页一样查询那排加下拉），他回「应该是跟正式的一样啊」。
**我的理解**（他没逐字说）：「正式的」= 员工 / 客户正式的运单页 → 按 B 做：查询那排加「仓库」下拉、列表加一列「仓库」、导出加仓库条件和「所属仓库」一列。开工前回他「就照员工、客户那边正式运单页的样子来做」，他没再说话。

## 查到的（线上 e16c62e 跟本地这几处文件一样）
- 代理工作台 `/agent#shipments`（`components/agent/AgentShipments.tsx`）原来：查询只有运单号 / 品名或国内单号 / 客户 + 状态分组；列表 13 列、导出 Excel 都没有仓库。后端 `agent-portal/routes.ts` 的 `ShipmentFilters` / `readShipmentFilters` 不认仓库、`loadShipmentRows` 不选 `warehouseId`。
- 对照：客户运单查询有「仓库」下拉（在条件里）+ 手机卡片显示仓名；员工 / 管理员 `ShipmentSearch` 第一排有「仓库」下拉（全部仓库 + 四个仓），员工导出有「所属仓库」列；管理员导出**没有**仓库列（没报，不是这次的事）；三端桌面表格都没有单独「仓库」列（在详情 / 手机卡片里看）——代理没有详情弹窗，所以列表加了一列。
- 线上只读（12-01）：4 个代理（泉州精言 0 客户、湘泰海外仓 0、雨江测试 1、验收测试代理 0），代理名下运单只有「雨江测试」2 张（义乌仓）；全库订单 深圳 1547 / 义乌 1041 / 广州 818 / 东莞 120，没有别的仓值；订单和父运单的仓 3525 张全一致（所以代理按订单的仓筛 = 员工按父运单的仓看到的一样）。

## 做法
- 后端 `agent-portal/routes.ts`：`ShipmentFilters.warehouseId`；`listScopedOrderIds` 的 where 加 `warehouseId`（完全相等、后端筛，total 准）；`loadShipmentRows` 选并返回 `warehouseId`（订单上的）；`readShipmentFilters` 读 `warehouseId`（`queryText` 去空格、限 40 字，不校验：认不出 = 查不到）。
- ⚠️ 财务对接 `finance-link/routes.ts` 也调 `readShipmentFilters` / `listScopedOrderIds` / `loadShipmentRows`：它只挑四个筛选往下传、`mapWaybillRow` 逐字段挑，所以不认仓库、也不带出仓。没改财务那边一行；测试 W3b 钉住「只挑四个」，FULL_ROW 加 `warehouseId` 让 V1 证明带不出去。
- 前端 `services/agent-api.ts`：`AgentShipmentItem.warehouseId?`（可选：上线那一刻老后端没有这个字段时显示「—」不白屏）、`AgentShipmentQuery.warehouseId?`（`qs` 自动拼）。
- 前端 `AgentShipments.tsx`：`WAREHOUSE_OPTIONS`（四个 id 同员工页，中文名走 `warehouseLabelFromId`）；查询那排「客户」右边加「仓库」下拉（选了就查，跟客户下拉一个用法）；「清空条件」清仓库；空列表提示把仓库算作条件；表格在「到仓日期」前加「仓库」列（minWidth 1100 → 1180）；导出弹窗加「仓库」条件（打开时带列表的、清空会清、真传后端）；Excel 在「到仓日期」前加「所属仓库」（列名同员工端导出，没值写「-」）；页面提示补「多一列所属仓库」。
- 文档 `docs/api-contract.md` 第 30 节；26 节财务那行补「也不接仓库」。

## 测试（第一版、送审前的数字；现在的见文末「现在」）
- `test:agent-portal-isolation`（真接口，连库）加一项：临时给甲客一加一张别的仓的单 → 行里带仓、两个仓各筛各的、乙同仓的单不出、认不出的仓空、只有空格 = 不筛、跟客户 / 状态 / 勾选导出叠、导出也按仓；测完删掉。本机一次性库 36/36。
- `test:shipment-export` 第 9 项扩（导出仓库条件 / 带入 / 清空 / 传后端 / 所属仓库列位置），新第 10 项（查询下拉、清空、空提示、四个仓跟员工页一致、表头和格子同位置且仓库挨着到仓日期）；10/10。
- `test:finance-link-source` 加 W3b、FULL_ROW 加 warehouseId；39/39。
- 改坏 18 处全红（后端 4 处连库 + 财务 3 处 + 前端 11 处；脚本 scratchpad `tools/mutate.py`）。
- 基线（改动前副本）：构建组 88/88；连库组跑到第 40 项被后台时限停掉，39 过 1 红 —— 第 27 项 `test:finance2-agent-wallet-db` N3「财务 10 秒不回按时断开」等了 297 秒（跟这次无关，没碰那块；见下面全套结果再判断是不是偶发）。
- 浏览器（Orca 内置浏览器；一次性库 55532 = db push + seed + 造代理 zzagent、ZZK01/ZZK02、四个仓 6 张单；临时后端 4551、前端 3251 都从本工作区起，老板 3000/3001 没动）：查询那排有仓库下拉、列表有仓库列；深圳 2 → 加在途 1 → 换义乌 1 → 东莞 + 在途空（提示请调整查询条件）→ 清空条件回 6 张、下拉回全部仓库；选广州仓开导出弹窗仓库带成广州仓，导出 1 条、表头有「所属仓库」在到仓日期前、没有柜号（测试导出文件已从「下载」删掉）；390 宽查询那排正常折行、卡片里「仓库 广州仓」；控制台只有一条老的 React 样式警告（状态分组按钮 btn/btnPrimary 的 border 简写，10-16 就那样，开发环境才打印），这次没动。都关了（标签页、3251、4551、55532）。

- **改动后全套**（干净副本，照 CI 逐步跑；Homebrew PG16 一次性库 55533，跑完停了）：构建组 88/88（含前端生产打包）、连库组 44/44（代理隔离真接口 36/36、财务对接、代理钱包都过）。基线红的那项代理钱包 N3 这次 10.5 秒过、基线第 39 项 17 分钟这次 1.8 秒 —— 基线那次是机器当时忙（同时跑类型检查和别的会话），偶发，跟这次无关。

## 审查（老板「检查改动是否有问题」→ Codex gpt-5.6-sol max + dsh，只读；原文 `.audit/2026-12-01/agent-warehouse/`，主目录下不进 git）
- **第 1 轮**：dsh 没有必须修、建议 4 条；Codex 必须修 3、建议 2。逐条核过：
  - 改了：① 老后台保护（Codex 必须修 2：新页面碰上旧后台时选了仓会拿到全部仓的单、导出也是）—— 两个接口回包加 `appliedWarehouseId`，`isStaleWarehouseBackend` 只看字段在不在（换仓时屏上那份是上一个条件的新后台数据，比值会误报）；列表不显示、写「请刷新页面」，导出不生成文件。上线脚本是先换后台再换网页，正常上线碰不上，只有上线出问题后台退回旧版时开着的新页面会碰上。② 导出弹窗仓库那格「全部仓库」改「全部」（dsh：三端导出弹窗都是「全部」，查询那排才是「全部仓库」），提示文字改成「跟管理员那套比：没有柜号，多一列所属仓库」。③ 测试加严（两家都提）：连库加「订单记 A 仓、父运单记 B 仓」的单钉住按订单的仓；导出测试第 11 项不连库钉后端那几句 + 真跑判断函数。④ 注释 / 文档「一直同步改」改准。
  - 没改：Codex 必须修 1（`/staff/orders/patch-shipment-bundle` 不拦子单 id）—— 原有旧接口只给超管，页面唯一调用方员工页「保存订单信息」传的一定是父单（列表 `filter(s => !s.parentTrackingNo)`），线上 3526 张订单 3525 张各 1 张父运单、1 张没运单、仓全一致，不是这次带来的，只改准注释文档。Codex 必须修 3（手机没卡片）不成立 —— `usePhoneTables` 窄屏把表格摊成一行一块，390 宽截图「仓库 广州仓」直接可见（dsh 也核到）。Codex 建议 1 组件行为测试（`updateQuery` 原有共用逻辑没改）、dsh 建议 2 多父单（线上没有）、dsh 建议 4 仓库清单抽共享（重构）—— 不做。
- 第 1 轮之后：改坏 19 处全红（`tools/mutate2.py`）；本机一次性库代理隔离 36/36、导出 11/11、财务对接源码 39/39、三个类型检查 0 错。浏览器（Orca 内置）：改动前原样代码起「旧后台」+ 新页面 —— 不选仓 6 张照常、选深圳仓显示「请刷新页面」不出单、导出只提示刷新下载目录没多文件、清空条件恢复；换成新后台 —— 选深圳仓 2 张、导出弹窗「全部 + 四个仓」、导出 2 条「所属仓库」在到仓日期前；控制台 0 条。都关了。
- 第 1 轮改完后全套（干净副本，一次性库 55533 跑完停了）：构建组 88/88、连库组 44/44（代理隔离真接口 36/36 含订单仓 ≠ 运单仓那张、导出 11/11）。
- **第 2 轮**：两家同一条必须修 —— 换条件（仓库 / 客户 / 状态 / 翻页 / 清空）以后新结果没回来、或者没取到，表格照旧摆着上一个条件的单（下拉已经是新的）。核过：`useAgentLoad` 换条件时、失败时都留着上一份，换客户 / 状态原来就这样，不是这次带来的；但加了仓库以后就是「选了深圳仓、表格是别的仓的单」，两家都定必须修 → 修（同一处，换客户 / 状态的同样毛病一起好了）。
  - 修法（只动 `AgentShipments.tsx`，没动共用的 `useAgentLoad`）：每份结果记下按哪组条件取的（`queryKey = JSON.stringify(query)`），屏上只放对得上当前条件的（`data`）；对不上就当没有，上面只显示「加载中…」或「加载失败 + 重试」。悄悄重拉是同一组条件，照旧刷新、失败照旧显示手上的。名下客户（两个「客户」下拉）跟条件无关，用最后一次取到的（`clients`），换条件等结果时下拉不变空。代价：换条件 / 翻页时表格先消失、结果回来再出现（原来是先摆着旧的）。
  - dsh 另外：采纳 —— 第 10 项连中文名一起比（`warehouseLabelFromId` 真跑 vs 员工页 `label`）、第 11 项列表 / 导出两个回包分开钉、`updateQuery` 回第 1 页 + 清勾选（改成新真跑测试 A6 钉）、本文件数字前后对齐；没采纳 —— 「请刷新页面」没用（后台退回旧版时网页也一起退回，刷新后是旧页面、没有仓库下拉，碰不到这句）。
  - Codex 另外：「没改」五条的理由，四条它认（旧接口、手机卡片、多父单、不抽共享），组件行为测试那条它不认 → 做了真跑测试。
  - 新测试 `scripts/test-agent-shipments-page-behavior.ts`（`npm run test:agent-shipments-page-behavior`，进了 package.json 和 ci.yml 构建组）：照 test-client-balance-page-behavior 用假 React 跑真页面 + 真 `useAgentLoad`，接口手动放行 / 失败：A1 换仓等结果、A2 没取到 / 重试 / 清空后没取到、A3 先发的晚回来、A4 悄悄重拉、A5 旧后台、A6 翻页和换仓的页码 / 勾选、A7 导出。7/7。
  - 改坏 15 处全红（`tools/mutate3.py`：不比条件、客户下拉跟着变空、结果不记条件、页面 / 导出不判旧后台、不回第 1 页、不清勾选、清空不清仓、导出不带 / 不传仓、没有 / 放错「所属仓库」、悄悄重拉失败清掉、代理仓名改了、导出回包不说而列表多抄一句）。
  - 浏览器（Orca 内置，一次性库 + 临时 4551 / 3251）：选深圳仓 2 张 → 停掉后台 → 换广州仓：只显示「加载失败：服务器繁忙，请稍后重试 + 重试」，深圳那 2 张不再摆着 → 后台开回来点重试：广州 1 张 → 切回全部 6 张 → 点「在途」3 张。控制台只有状态分组按钮那条老样式警告。都关了。

- **第 3 轮**（确认轮）：Codex 额度用完（到 2026-12-07 21:15），只有 dsh。dsh **没有必须修**，确认第 2 轮那条修对了（它自己改坏验过）。建议 6 条：
  - 采纳：① `isStaleWarehouseBackend` 比值加固 —— 字段不在**或者值跟选的不是同一个**都算后台没按这个仓筛（页面只拿对得上当前条件的回包来比，不会误报；Codex 第 2 轮也提过）；② 「请刷新页面」后面补「刷新后还这样，先把仓库选回「全部仓库」」（导出那句同样补「选回「全部」再导」，防后台单独退回旧版）；③ 测试补：A1 导出弹窗的客户下拉也不变空、A5 旧后台选仓先没取到只报错、新 A8 后台说的仓对不上也叫刷新、A7 后台说的仓对不上也不写文件；④ 连库测试造临时数据挪进 try（建到一半出错也清）。
  - 没采纳：键顺序不同算两组条件（`JSON.stringify` 跟着插入顺序）—— 结果只留最后一份，顺序不同只会多查一次、不会显示错的单；共用 `useAgentLoad` 在代理别的页（集货余额等，关着的）也会留上一份、静默重拉成功后重试失败会把成功的作废 —— 原来就有、不是这次的事，记在这里不改。
  - 之后：改坏 7 处全红（`tools/mutate4.py`）；页面真跑 8/8、导出 11/11、财务对接源码 39/39、代理隔离连库 36/36、三组类型检查 0 错。
  - **最后一遍全套**（干净副本，一次性库 55533 跑完停了，这次没跟审查同时跑）：构建组 89/89、连库组 44/44（`test:finance2-db` 40/40）。
- 第 2 轮改完后那次全套：构建组 89/89；连库组 43/44 —— 红的是 `test:finance2-db` C7（改体积后按时间点拉变化没拉到，掐时间的；当时 dsh 第 3 轮同时在跑测试），它测的「超管改单」和「财务系统2 拉变化」这次都没碰；同一份代码单独重跑 3 遍 40/40 全过 —— 偶发，跟这次无关。

- **上线前终审**（老板「问一下codex能不能上线了」→ Codex 额度到 12-07 21:15 → 他说「那你开个新Claude会话去问」→ 一个 opus5-high 子代理，只读，原文 `.audit/2026-12-01/agent-warehouse/claude-golive.md`）：**可以上线**，没有必须修。提醒：没有迁移、退回上一版安全；切换那几秒新网页可能显示「加载失败 + 重试」、不摆错单；上线时开着的老页面要刷新才有仓库下拉；上线后用代理账号选一个仓、导出一次、看控制台。建议（不挡）：旧接口 patch-shipment-bundle 以后可以加「只认父单」；换条件表格先空一下，老板嫌闪再说。
- 线上 12-01 晚只读：服务器 HEAD = GitHub main = 本地 HEAD = `b1da572`（Double H 那次 12-01 北京 18:23 上的），不分叉。

## 现在（第 3 轮审查改完）
- （第 3 轮审查改完时）改动 12 个文件：代码 3（`agent-portal/routes.ts`、`AgentShipments.tsx`、`agent-api.ts`）、测试 4（`test-agent-portal-isolation`、`test-shipment-export`、`test-finance-link-source`、新的 `test-agent-shipments-page-behavior`）、`package.json`、`ci.yml`、文档 3（`api-contract.md`、`journal.md`、本文件）。没有迁移、不改表结构、不动数据。
- 测试现在：导出 11/11、代理运单页真跑 8/8、代理隔离连库 36/36、财务对接源码 39/39、三组类型检查 0 错；改坏一共 18 + 19 + 15 + 7 = 59 处全红。

## Double H 客户界面加仓库（老板「Double H 那个也加上仓库」，同一个工作区接着做）
- 起因：他问「代理的都改好了吗」，我逐页过完说代理开着的 4 页里只有运单有单子、已加仓库；顺带说了今天下午刘雄上的 Double H 客户 App（/m）运单列表也没仓库 → 他说加上。
- 先查另一个窗口：本机 `claude/phone-smooth`（在 `.claude/worktrees/balance-card-link` 那个工作树，b51ba3e + 8 个没提交）在改手机卡顿，**也改了 `AgentShipments.tsx`**（手机上代理运单改成一单一块，卡片里没有仓库）和 `orders/routes.ts`（`/client/orders` 排序加 id 兜底，离我加的筛选那几行 20 多行，能自动合）；没碰 `/m`。主目录 `AgentShipments.tsx` 那份没提交的是 11-17 附加费的老改动。→ **上线时：等那个窗口先上，我把这边合上去、手机卡片补上仓库、重测再上**（已跟老板说）。
- 后端 `orders/routes.ts` `GET /client/orders`：读 `warehouseId`（trim、限 40 字），where 里 `warehouseId` 完全相等（total 跟着准）。调用方：Double H 运单列表、Double H 轨迹详情（按单号查一张，不传仓）、湘泰客户端客服对话两处（不传仓），都不受影响。
- 前端 `/m`：`orders-data.ts`（MobileOrder 加 warehouseId；`fetchMobileOrders(..., pageSize, warehouse)` 传参数 + 兜底挑掉别的仓）、`demo-state.tsx`（ListState 加 warehouse）、`orders/page.tsx`（缓存 key 带仓库、下拉、卡片、清除、外面带单号进来重置）、`page.tsx` / `prealert/review/page.tsx` / `recent-orders.tsx`（三处重置带 warehouse:""，类型检查查出来的两处是漏改）、`tracking-data.ts` + `orders/[id]/page.tsx`（详情一行仓库）。文字全用 App 里原有的 `warehouse`、`all`、`warehouseYiwu…`，没加新词。首页最近 3 张没加（快捷入口，点进去能看）。
- 测试：Double H 自带的 9 个不连库测试全过（`test-mobile-orders`、`test-mobile-tracking` 加了断言；这些原来就没进 CI，没动登记）；`test:agent-portal-isolation` 连库那项加客户接口按仓筛（36/36）；三组类型检查 0 错；改坏 17 处全红（`tools/mutate5.py`）。
- 浏览器（Orca 内置，390 宽；一次性库给 u_client_001 补了广州 / 东莞 / 深圳各一张，代理名下的 ZZK01 Double H 不让登录、提示用代理的登录页 —— 原有规矩）：英文 / 泰文下拉和卡片都对；全部 8 张 → 广州 1 → 义乌 5 → 深圳 + 已签收空、出「Clear filters」→ 点了仓库回 All、8 张回来；详情「China warehouse: Guangzhou warehouse」；控制台 0 条。都关了。
- 加了 Double H 之后本机全套（干净副本，一次性库 55533 跑完停了）：构建组 89/89、连库组 44/44（客户订单那几项连库测试都过）。
- **审查**（老板「Double H 那部分也开个新 Claude 审一下」→ 一个 opus5-high 子代理只读，原文 `.audit/2026-12-01/agent-warehouse/claude-doubleh.md`）：**可以上线**，没有必须修。采纳：把 `test-mobile-orders` / `test-mobile-tracking` 登记进 package.json 和 ci.yml 构建组（核过只引 .ts）、两个测试失败时打出哪条红（改坏一处实测退出码 1、打出断言原文）。没采纳：选着仓搜别的仓单号显示「没有结果」（跟状态筛选一样按「且」叠、有清除）、认不出的仓不显示名字（Double H 只许泰文英文）。它还核到：那个窗口现在是 b51ba3e + 4afe88d + bf1a1af、没有没提交的；试合 `orders/routes.ts` 能自动合，`package.json` / `ci.yml` / `AgentShipments.tsx` 会冲突（都是代理那块，前两个两边都留）。
- 12-02 只读：GitHub main、服务器都还是 b1da572，那个窗口还没推、没上线。

## 合并（12-02，老板「那个窗口正在上线，你监控一下。好了你直接合」）
- 那个窗口（`claude/phone-smooth`）12-02 北京 02:49 上线 `8831e7c`：服务器日志 DEPLOY_EXIT=0、HEAD 8831e7c、api / web 容器 UTC 12-01 18:49 新建 healthy（我盯日志的后台循环用了 `S="ssh …"; $S` 的写法，zsh 不拆变量，静默卡住了 —— 是那个窗口提醒的，已停；上线结果是直接 ssh 核的）。
- 本机先提交 `dacf871`（就是上面那 23 个文件），再合 `8831e7c` → `d318c31`。冲突 4 处都两边留：`ci.yml`、`package.json`（它加的 `test:list-loading` + 我加的三个）、`journal.md`（我这段在上）、`AgentShipments.tsx`（它加的手机一单一块 + 我加的仓库）。它的手机卡片第一行补上仓库名：「深圳仓 · 到仓 2026-11-25 · 普货」，没仓库的单不显示空位。`orders/routes.ts` 自动合（它把 `/client/orders` 排序改成建单时间 + id，离我加的仓库筛选 10 多行）。
- 合完页面真跑测试先红了一次（`window is not defined`：它新引的 `useIsPhone` 在假 React 里没有 window）→ 测试里替身掉 `useIsPhone` / `ShipmentPhoneList`，加 A9「手机上一单一块，卡片第一行带仓库名」→ 9/9。
- 又合 GitHub `fc296fa`（8831e7c + 一条上线日志，只有 journal 冲突，两段都留、我这段在上）。
- 合并后（d318c31，干净副本，一次性库 55533）：构建组 92/92（多了那个窗口的 `test:list-loading` 等）、连库组 44/44（fc296fa 只多日志，没重跑）。浏览器（Orca 内置，一次性库 55532 + 临时后台 4551 / 前端 3251，代理 zzagent）：电脑宽仓库下拉 + 仓库列在；390 宽是卡片、第一行带仓库名、没有大表头；控制台 0 条报错。都关了，`next-env.d.ts` 已还原。

## 上线（12-02 北京 03:14，老板「上」）
- 上线前：`git fetch` GitHub main 还是 fc296fa，本地 1dde368 多 3 个提交，快进推 `fc296fa..1dde368`；服务器只读：HEAD 8831e7c、只有 package-lock 和 4 个 .env.bak、新加的两个文件不撞、没有别的上线在跑、磁盘剩 39G、可用内存 2.9G、容器 healthy；没有迁移。
- 服务器 `nohup setsid bash -c "bash deploy.sh; echo DEPLOY_EXIT=$?"`：DEPLOY_EXIT=0，没有待执行的迁移（跳过备份）、结构与设计图一致、新容器连得上库、「部署完成，一切正常」，新版本 1dde368；日志用完删了。
- 核对：服务器 HEAD = GitHub = 本地 = 1dde368；api / web 容器 UTC 12-01 19:14 新建、healthy、重启 0；后端容器 `apps/api/src/modules/agent-portal/routes.ts` 有 3 处 `appliedWarehouseId`、`orders/routes.ts` 第 1368 / 1380 行是 `warehouseIdQuery`；前端容器 `.next/static/chunks` 里代理运单那个包有两句「要先刷新一下页面」，Double H 运单那个包有 `t.warehouseId!==l)continue`（旧后台兜底挑单）；切换后 10 分钟后端、前端 0 条报错；外网 /login、/agent、/m、/m/orders、/client、/staff、/admin 都 200；`/agent/shipments?warehouseId=…`、`/client/orders?warehouseId=…` 不登录 401；Orca 内置浏览器开 https://xianlianth.com/agent 跳登录页，控制台 0 条。GitHub 自动检查（1dde368）三组 build / test-db / android 全过。
- 小坑：在容器里 `grep -r --exclude-dir=node_modules … 2>/dev/null` 什么都没找到 —— 容器里的 grep 不认这个参数、报错又被吞了；直接 grep 那两个文件才看到。核线上别吞报错。
- 没验的：登录后的页面没在线上点（没有代理 / 客户测试号密码，不用别人的号）→ 请老板用代理账号看「运单」选仓、导出、手机卡片；Double H 看运单仓库下拉。开着的老页面要刷新才有仓库下拉。

## 没做 / 待办
- 已上线（1dde368）。`apps/web/next-env.d.ts` 是开发服务器改的，已还原、不进提交。
- 等老板（或真代理）在线上用过：可以去访问记录看有没有带 `warehouseId` 的 `/agent/shipments`、`/client/orders` 请求、有没有报错。
- 记着没改的（不挡）：旧接口 patch-shipment-bundle 以后可以加「只认父单」；共用 `useAgentLoad` 在代理别的页（集货余额等，关着的）也会留上一份。
