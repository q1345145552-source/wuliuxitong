# 签收图多张（2026-12-24）

## 来由
- 老板贴员工看的物流轨迹截图（YW0001771-2，派送信息里 1 张签收图）：「签收图也可以多张」。
- 只读查完报给他；他让问 Codex，Codex 建议「先做小的：签收后补传、员工看多张、客户照旧一张」。
- 老板：「为什么看一张？签收单本来就是给客户看的啊」→ 我把两边合起来的方案报上去 → 他回「改」。方案里写明了要加一张表，他选「改」就算同意加表。
- 上线要他另外点头。

## 定下来的规则
- 一票货（一张派送单行）最多 5 张有效签收图，前后端共用 `packages/shared-types/sign-photos.ts` 的 `MAX_SIGN_PHOTOS`。
- 第一张还在老那一列 `admin_lastmile_orders.sign_product_image_base64`。员工签收时选的第一张、员工重新签收、拆派仓自动签收都只换这一张，原来就这样。
- 补传的进新表 `admin_lastmile_sign_photos`，生图存 bytea。两边不存同一张。
- 补传只给已签收的行，员工、管理员都能传。签收了却没有图的老行，补的第一张放回老那一列。
- 作废只给管理员：
  - 不真删，记下谁、什么时候；作废后谁都看不到。
  - 至少留一张有效的，要换就先补传对的再作废错的。
  - 作废第一张时，编号里的版本（行更新时间）要对得上，不然 409。然后最早那张补传的挪上去当第一张，原图挪进新表留底（`was_main`）。
- 撤销误签收：图都留着。删派送单行：补传的跟着删（外键级联，跟原来删行连图一起删一样）。
- 「员工能删已签收的派送单行、图跟着没」是原来就有的。报给老板了，他没说管，就没动。

## 接口
- 轨迹（`/client/shipments/track`、`/agent/shipments/track`）不再带 `signImageBase64`，改给 `signPhotos` 编号：第一张 `m.<行 id>.<行更新时间毫秒>`，补传的 `p.<图 id>`。
  - 原来客户开着弹窗每 10 秒刷新一次，每次都把父单、子单的图整张重新下载。
- 单张取：
  - `/client/shipments/sign-photo?trackingNo&ref`：客户只能取自己的单，范围是弹窗那票加它的子单，子单也叠客户条件；员工、管理员同公司都能取。
  - `/agent/shipments/sign-photo`：只能取名下客户的。
  - 查不到、别人的、作废的，一律 404。
- 尾端派送：
  - `GET /admin/lastmile/sign-photos?id`：返回编号。
  - `GET /admin/lastmile/sign-photo?id&ref`：单张取。
  - `POST /admin/lastmile/sign-photos`：补传，员工、管理员都能用。
  - `POST /admin/lastmile/sign-photos/void`：作废，只给管理员。
  - 派送单列表多回一个 `signPhotoCount`。
  - 老的 `/admin/lastmile/sign-image` 和签收接口都没动，留给上线那一刻还开着的老页面。
- 补传 / 作废都先 `FOR UPDATE` 锁派送单那一行，锁后重读再数张数。锁序跟签收、撤销签收、删派送单一样。

## 页面
- 尾端派送（员工、管理员、整柜三处共用 `LastmileDispatchWorkspace`）：
  - 「上传签收」能一次选多张，先压小（`image-compress.ts`）再传：第一张走原来的签收接口，其余的走补传接口。
  - 签收后有「补传签收图」，满 5 张不出。
  - 「看凭证（N 张）」能左右翻；管理端多一个「作废这张」，只剩一张时点不了。
  - 选多了整批不传，说清楚还能传几张。
- 物流轨迹弹窗（`ShipmentTrackModal`，员工、管理员、客户、代理、客服对话共用）：
  - 签收图用 `SignPhotoStrip` 一排小图，按编号单张取、取过的记住，刷新编号没变不重取，同时最多取 2 张。
  - 大图能左右翻，按钮和键盘都行。
- Double H 客户 App（`/m`）按隐私白名单本来就不带照片，没动。
- 上线那一刻开着轨迹弹窗的老页面看不到签收图（老页面读的那个字段没了），刷新一下就好。

## 测试
- `scripts/test-sign-photos-multi.ts`（不连库，8 项）：编号、张数、拆派仓不碰新表、轨迹不查图、角色、先锁后数、页面约束；小图组件真跑。
- `scripts/test-sign-photos-multi-db.ts`（真库，16 项）：迁移文件零差异、补传 / 作废 / 看图 / 并发 / 真 HTTP。
- 改了的老测试：
  - `test-agent-portal-isolation`：代理取图、乙代理 404。
  - `test-branch-review-0928-source`：V6 select。
  - `test-lastmile-product-names`：桩多一张表。
  - `test-lastmile-dispatch-rules`：桩压图，读图失败提示晚一拍。
- 证据：`主仓库 .audit/2026-12-24/sign-photos-multi/`，包括 Codex 建议 codex-r1.md、只读查询、db/ 临时库脚本和全套结果。
