# 2026-12-22 录入「数不太正常」提醒（分支 `liuyujiang2005-spec/data-sanity`，基于 main f7346d45）

## 来由 / 老板定的
- 起因：YW0001826 5 托录成 500 箱 → 456.5 方、100 万公斤 → 财务算出运费 ¥365,200；柜子 SNBU8368894 合计 532 方也没人发现。12-22 凌晨已直接改线上库修好（另两票 YW0001790、YW0001775 同样修了，见 `.audit/2026-12-21/`）。
- 老板转来财务窗口写的提示词，并回答了选择题：
  - 整票超过 **60 方**；每方比重超过 **1,500 公斤** 或低于 **20 公斤**（他原话「不完全拦，提醒就行了」，没改数 → 沿用，跟财务一样）；单件超过 **3,000 公斤**（他选的）；一个柜装进去合计超过 **85 方**（「不完全拦，会提示」；柜型一栏 717 个柜 656 个写 20GP，不可信 → 先不分柜型）。
  - **不拦死**：超出就弹提醒（哪一项、现在多少、正常多少），点「我核对过，确实是这个数」才存；记下谁、什么时候确认。中文；有泰文界面的地方要泰文；手机电脑都能点。老数据不自动改，只读列出来。两边阈值一致，以后一起改。上线前问他。
- 现有数据扫过（改完三票后）：>60 方 0 票；比重 >1500 23 票（9 票焊条是真的）；<20 4 票；单件 >1000 9 票全是真的托盘货。

## 设计（草稿）
- 共用：`packages/shared-types/waybill-sanity.ts` —— 阈值常量、`waybillSanityIssues()`、`containerSanityIssue()`、`sanityKey()`（按显示精度取整的值拼成，前后端算法同一份）。
- 后端：保存时用**最终要写进库的数**算；有问题且（新建 / 数变了）且 `sanityAck` 跟 key 对不上 → 409 `SANITY_CONFIRM` + `{ sanityIssues, sanityKey }`；对上了 → 同一个事务里写一条确认记录（新表 `data_sanity_confirmations`：谁、角色、名字、什么时候、哪张单 / 哪个柜、当时的问题和数）。只改备注这类不动数的保存不提醒。
- 前台：一个全站共用的提醒框（Promise 式），保存请求统一过 fetchWithSession（手机 requestMobileApi）：碰到 409（data.sanityConfirm）弹框 → 点「我核对过」带上 key 重发；点取消就不存。批量导入是**一条条弹**（逐票请求、哪票不正常哪票弹，取消的那票记失败、后面接着建）—— 没做「先本地算一遍、一次确认」，焊条这类大票批量导入很少见，先这样（dsh 第 1 轮 #7 提过）。
- 老页面（上线那一刻还开着的）不认识这个 409：后端提示语写「请刷新页面再保存，会弹出核对提示」。

## 要覆盖的入口（12-22 盘点）
| 入口 | 后端 | 前台调用方 |
|---|---|---|
| 员工 / 超管建单 | POST /staff/orders | staff/page.tsx submitOrder、staff 批量（~1184）、admin/page.tsx 建单（~3226）、admin 批量（~3443） |
| 改运单 | POST /admin/orders/update | orders/WaybillEditDialog.tsx（超管 + 员工）、arrival-notice/converted-edit（到货通知里改已转运单） |
| 客户预报 | POST /client/prealerts | client/page.tsx（~1636）、client/imports/page.tsx（批量）、/m 手机预报（泰文） |
| 确认收货 | POST /staff/prealerts/receive | business-api.ts ~1199 的调用方 |
| 改运单资料包 | POST /staff/orders/patch-shipment-bundle | business-api.ts ~1730 的调用方 |
| 到货通知 | POST /staff/arrival-notices/save、/convert | ArrivalNoticesView |
| 装柜（柜子合计） | loadShipmentIntoContainer（loading-manifests add-shipment、预装柜清单确认装柜）、loading-manifests ~1432 改装柜件数 | 装柜管理、预装柜清单 |
- 不管：整柜（fcl-containers，本来就是一整柜）、集货（consolidation / whr-consolidation，不是运单、有自己的计价）、set-container（只写柜号文字）。

## 进度
- [x] 共用模块 `packages/shared-types/waybill-sanity.ts`（阈值、问题、指纹、要不要问、中泰说法、回包形状）
- [x] 新表 `data_sanity_confirmations` + 迁移 `20261227_data_sanity_confirmations` + 体检清单登记（109 张表 / 1309 字段）
- [x] 后端 `core/data-sanity.ts`：SanityConfirmRequired（409 + data）、checkSanityAck、recordSanityConfirmation、orderSanityIssues、checkContainerSanity；BusinessError 加可选 data、server.ts 带出去
- [x] 各入口：/staff/orders（事务里、号 / 预报单 / 封禁检查之后）、/client/prealerts（事务前算、事务里记）、/staff/prealerts/receive（锁内跟原来比）、
      /staff/orders/patch-shipment-bundle（锁内跟原来比）、/admin/orders/update（锁后记原来、存完读回真存下的再比，不对就整个回滚）、
      /staff/arrival-notices/save（新登记 / 修改）、装柜 add-shipment（装完看合计，装之前 = 合计 − 这票）、预装柜清单确认装柜（新柜子装之前 0）
- [x] 前台：`modules/data-sanity/confirm-dialog.ts`（全站一个原生弹框，焦点在「回去改」、Esc / 点外面 = 回去改、按钮颜色写在 style）、
      `sanity-fetch.ts`（409 → 弹框 → 确认带 sanityAck 重发，重发自己 60 秒计时；取消回 409「没有保存」）；接在 fetchWithSession 和手机 requestMobileApi
- [x] 测试：`test:data-sanity`（16 项，进构建组）、`test:data-sanity-db`（12 项，进连库组）都过
- [x] 老数据清单：`主仓库 .audit/2026-12-22/录入数不正常提醒/现有数据超出清单.xlsx`（27 票：9 焊条 / 8 金属件 / 4 测试 / 2 波纹管 / 4 像填错）
- [x] 本机整套 CI 第二遍：构建组 150/150；连库组 64/65（红的是「货源」，本机数据库泰文编码老毛病，主线在本机同样红、GitHub 绿）
- [x] dsh 第 1 轮（`主仓库 .audit/2026-12-22/录入数不正常提醒/dsh-r1.md`）：必须修 5 条全改 ——
      ① 弹框「现在多少」被取整到界限上（60.001 写成 60）→ 按库里精度（方数 3 位、重量 2 位、比重 1 位）取整后**再判断**，显示的就是判断用的数；
      ② 产品行算出来的合计没按库里精度取整（60.0004 问了，存进去却是 60.000）→ 同 ①；
      ③ 到货通知整票件数用了不存在的合计、件数没填的行单件重不看 → 用 noticeLegacySummary（真存的那个）、单件重不看件数；
      ④ 扣货试运行日志不跟事务走，柜子合计 409 回滚后留一条假「本来会拦」→ 装柜函数加钩子 afterItemCreated，柜子合计在装柜记录写完、扣货名单之前看；
      ⑤ 到货通知转运单没接 → 接上：登记时确认过同一份数（有确认记录、指纹一样）不再问，没有的（上线前登记的）转的时候问。
      建议改：#8 手机 app 英文界面 → 补英文；#9 收货单产品行改名 → next 跟着改名、指纹去掉品名；#10 第二个确认人 → 带了对的确认就记（哪怕数没变）；#11 测试补齐（不连库 18、连库 16，改坏 6 + 5 处全抓到）。
- [x] dsh 第 2 轮（`dsh-r2.md`）：**没有必须修**，第 1 轮 5 条逐条核过都改对了。照建议小改：比重先抹除法的浮点尾巴（20100.67 ÷ 13.4 = 1500.05）、刚超出一点（不到 1 公斤）显示判断用的那位小数；两处注释；测试补 3000.4 单件（连库）、「先转待入库再转正式」（D17），删 S8b 里不起作用的那句。
      没做：扣货试运行日志那条真库用例（要搭扣货名单开关 + 名单，先靠 S14b 钉住钩子在扣货之前）；手机端取消 / 超时文案被 prealertError 吞（手机预报单不收尺寸重量，碰不到）。
      没改：#6 followStaleArrivalNoticeHolding 在保存事务前修老数据（到货通知「转过却没跟上号」那种），409 时不回滚 —— 原来别的报错（号已存在等）也一样不回滚，是幂等的老数据修复，照旧；#7 批量一条条弹（见上）。
- [x] 本机真点（12-22 凌晨，本机临时库 + 4553 / 3253，截图 `主仓库 .audit/2026-12-22/录入数不正常提醒/走查截图/`）：
      超管建单 500 箱 110×83×110 → 弹框「整票 502.15 方，正常一票不超过 60 方」、焦点在「回去改」；点回去改 → 建单框写「创建失败：没有保存：数不太正常…」、表单还在、库里没单；
      再点创建 → 点「我核对过」→ 建好、列表刷出来、确认记录（走查超管 / admin / staff_orders）；
      装柜管理：两票 30 方加进去（60 方）不弹，第三票 → 弹「这个柜装进去合计 90 方，一个柜正常不超过 85 方」、弹着的时候柜里还是 60 方；确认 → 3 票 90 方、记一条（container）；
      客户预报单手机宽 390：弹框按钮上下排满宽、字换行正常；把 <html lang> 换成 th / en 再提交，泰文 / 英文框都对；点回去改没建单。
      控制台只有客户首页图表那条老警告（width(-1)），没有报错；后端日志只有这几次 409 和本机推送配置提示。
      没在页面上点的：运单编辑框、到货通知、预装柜清单确认装柜、批量导入 —— 后端连库测试都覆盖了，前台走的是同一个请求口子。
- [x] Codex 上线前终审（12-22，`主仓库 .audit/2026-12-22/录入数不正常提醒/codex-r1.md`）：**可以上线，没有必须修**。两条建议：
      ① 接口约定写「一个字不写」太绝对 —— followStaleArrivalNoticeHolding 那个原有例外（保存事务前修老到货通知的号，409 时不回滚）→ 已在 docs/api-contract.md §40 写明（98d7b8f7）；
      ② 柜子合计那句查询没有 container_id 打头的索引 → 线上只读实测（12-22）：表 3,889 行 / 712 个柜 / 1 MB，最多一柜 47 票，全表扫一次 0.4 到 1.5 毫秒；先不加，表涨到几万行再加 `@@index([containerId])` + 一个迁移。
- [x] 上线 f3288b09（12-22 北京 02:51，老板「上吧」；deploy.sh 退出 0、迁移已应用、独立核对全过，见 docs/journal.md 同日那条）
- [ ] 财务窗口对齐阈值（单件 3,000、柜子 85、比重只提醒）：财务窗口不在线，话给了老板转

## 发现 / 坑
- 写文件工具又把 `\u0E00` 这类转义解成了原字（教训 48），测试文件里修了；修的时候别把「一」（U+4E00 是常用字）也换掉。
- 手机预报单（/m）不收尺寸和重量，这几条永远碰不到；泰文那套说法现在实际用不上，接口子是为了以后。
- 到货通知转正式（/convert）：登记 / 修改时确认过同一份数的不再问；上线前登记、没有确认记录的转的时候问一次（dsh 第 1 轮 #5 改的）。
