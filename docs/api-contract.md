# 湘泰国际物流 - API 契约

## 1. 基础约定
- Base URL: /api/v1
- Auth: Authorization: Bearer <token>
- Content-Type: application/json
- 时间格式：ISO 8601（例如 2026-02-18T08:00:00.000Z）

## 2. 统一成功响应格式
{
  "code": "OK",
  "message": "success",
  "data": {},
  "requestId": "req_xxx",
  "timestamp": "2026-02-18T08:00:00.000Z"
}

## 3. 统一失败响应格式
{
  "code": "FORBIDDEN",
  "message": "no permission",
  "errors": [
    {
      "field": "status",
      "reason": "invalid transition"
    }
  ],
  "requestId": "req_xxx",
  "timestamp": "2026-02-18T08:00:00.000Z"
}

## 4. 分页规范
请求参数：
- page: number（从 1 开始）
- pageSize: number（建议 1-100）
- sortBy?: string
- sortOrder?: "asc" | "desc"

分页返回 data 示例：
{
  "items": [],
  "page": 1,
  "pageSize": 20,
  "total": 100
}

## 5. 最小接口（先做这 4 个）

### 5.1 POST /auth/login
请求：
{
  "account": "demo",
  "password": "123456"
}

响应 data：
{
  "token": "jwt_token",
  "user": {
    "id": "u_001",
    "name": "Tom",
    "role": "staff"
  },
  "permissions": ["shipment.read", "shipment.updateStatus"]
}

### 5.2 GET /shipments
用途：运单列表（支持分页与筛选）

### 5.3 GET /shipments/:id
用途：运单详情

### 5.4 PATCH /shipments/:id/status
请求：
{
  "fromStatus": "inTransit",
  "toStatus": "customsTH",
  "remark": "arrived thailand customs"
}

规则：
- 必须校验状态流转是否合法
- 必须记录操作日志（谁在什么时间改了什么状态）

## 6. 错误码约定
- OK
- BAD_REQUEST
- UNAUTHORIZED
- FORBIDDEN
- NOT_FOUND
- VALIDATION_ERROR
- INTERNAL_ERROR

## 7. 一致性要求
1. 三个端都使用本文件定义的接口和字段名。
2. 新增接口先改本文件，再开发代码。
3. 破坏性改动必须升级版本（例如 /api/v2）。

## 8. Client V1 接口补充

### 8.1 POST /client/prealerts
用途：创建物流预报单

请求：
{
  "itemName": "手机壳",
  "packageCount": 2,
  "productQuantity": 200,
  "domesticTrackingNo": "SF12345678",
  "transportMode": "sea",
  "receiverNameTh": "Somchai",
  "receiverPhoneTh": "0812345678",
  "receiverAddressTh": "Bangkok ..."
}

响应 data：
{
  "prealertId": "pa_001",
  "createdAt": "2026-02-18T08:00:00.000Z"
}

### 8.2 GET /client/shipments/search
用途：客户端运单查询（多条件）

查询参数：
- trackingNo?
- domesticTrackingNo?
- itemName?
- dateFrom?
- dateTo?
- transportMode? (sea | land)
- page
- pageSize

### 8.3 GET /client/orders
用途：我的订单列表（未完成/已完成）

查询参数：
- statusGroup? (unfinished | completed)
- itemName?
- dateFrom?
- dateTo?
- transportMode? (sea | land)
- trackingNo?
- domesticTrackingNo?
- shipmentId?（2026-10-14：按运单 id 找这一票，客服卡片用；只认自己名下的）
- page
- pageSize

返回补充字段：
- paymentStatus: "unpaid" | "paid" （付款状态，由员工确认）
- 每条 `shipmentId`（列表这一行那张父运单的 id）；回包顶层 `supportsShipmentIdQuery: true`（2026-10-14，页面靠它分清后端认不认按 id 找）
- paidAt?: string （确认付款时间）
- paidBy?: string （确认付款的员工ID）

## 9. Staff V1 接口补充（状态操作与仓库范围）

### 9.1 GET /staff/shipments
用途：员工运单查询（可跨仓只读）

查询参数：
- trackingNo?
- domesticTrackingNo?
- itemName?
- dateFrom?
- dateTo?
- transportMode? (sea | land)
- warehouseId?
- page
- pageSize

返回补充字段：
- canEdit: boolean （当前员工是否有该单修改权限）

### 9.2 PATCH /staff/shipments/:id/status
用途：员工修改运单状态（仅授权仓库可改）

请求：
{
  "fromStatus": "inTransit",
  "toStatus": "customsTH",
  "remark": "arrived thailand customs"
}

后端校验：
1. 状态流转是否合法（必须遵循状态机）
2. 订单/运单是否属于员工授权仓库

成功响应 data：
{
  "shipmentId": "s_001",
  "fromStatus": "inTransit",
  "toStatus": "customsTH",
  "auditLogId": "al_001",
  "changedAt": "2026-02-18T08:00:00.000Z"
}

失败示例：
- 越权修改：FORBIDDEN
- 非法流转：VALIDATION_ERROR

## 10. Staff V1 接口补充（订单创建与物流信息补录）

### 10.1 POST /staff/orders
用途：员工创建订单

请求：
{
  "clientId": "CLIENT_MARK",
  "trackingNo": "YW0000001",
  "warehouseId": "wh_yiwu_01",
  "arrivedAt": "2026-08-27",
  "itemName": "手机壳",
  "packageCount": 2,
  "packageUnit": "box",
  "productQuantity": 200,
  "transportMode": "sea",
  "products": [
    {
      "itemName": "手机壳-A款",
      "packageCount": 1,
      "lengthCm": 60,
      "widthCm": 40,
      "heightCm": 30,
      "productQuantity": 100,
      "weightKg": 12
    },
    {
      "itemName": "手机壳-B款",
      "packageCount": 1,
      "lengthCm": 50,
      "widthCm": 35,
      "heightCm": 25,
      "productQuantity": 100,
      "weightKg": 10
    }
  ]
}

`products[]` 中的 `weightKg` 是单箱重量。传入产品明细时，后端以明细为事实源重新汇总
`packageCount`、`productQuantity`、`weightKg` 和 `volumeM3`；批量导入会先按 `trackingNo`
把 Excel 多行合并成一次请求。

响应 data：
{
  "orderId": "o_001",
  "createdBy": "staff_001",
  "createdAt": "2026-02-18T08:00:00.000Z"
}

### 10.2 PATCH /staff/orders/:id/logistics-info
用途：员工补录或更新物流关键字段

请求：
{
  "trackingNo": "THCN0001",
  "domesticTrackingNo": "SF12345678",
  "weightKg": 120.5,
  "volumeM3": 1.28,
  "packageCount": 12,
  "packageUnit": "bag"
}

权限：
- staff/admin: allow
- client: deny（返回 FORBIDDEN）

响应 data：
{
  "orderId": "o_001",
  "trackingNo": "THCN0001",
  "domesticTrackingNo": "SF12345678",
  "updatedAt": "2026-02-18T08:00:00.000Z"
}

### 10.4 POST /staff/orders/set-receivable
用途：员工/管理员为已审核订单补录或修正"最终应收金额"

请求：
{
  "orderId": "o_1771783226942",
  "receivableAmountCny": 1234.56,
  "receivableCurrency": "CNY"
}

### 10.5 POST /staff/orders/set-payment
用途：员工/管理员确认订单账单付款状态（客户端据此展示"待付款/已付款"）

请求：
{
  "orderId": "o_1771783226942",
  "paymentStatus": "paid",
  "proofFileName": "流水单.png",
  "proofMime": "image/png",
  "proofBase64": "<base64-contents>"
}

### 10.3 GET /client/orders 与 GET /client/shipments/search 返回字段补充
客户端返回中需包含：
- trackingNo
- domesticTrackingNo
- weightKg
- volumeM3
- packageCount
- packageUnit
- receivableAmountCny （最终应收金额，员工审核时录入/确认）
- receivableCurrency （币种，默认 CNY）

## 11. Admin V1 接口补充

### 11.1 GET /admin/dashboard/overview
用途：管理员运营看板总览

2026-09-20：时效图已移除，本接口不再计算或返回 `transitTrend`。账号/订单统计、柜子分段统计与 `stalledContainers` 预警口径不变；不影响运单轨迹接口。以下仅列基础统计示例。

响应 data：
{
  "staffAccountCount": 25,
  "clientAccountCount": 680,
  "newOrderCountToday": 120,
  "inTransitOrderCount": 430,
  "receivedVolumeM3Today": 98.6
}

### 11.2 GET /admin/users
用途：获取员工/客户账号列表

查询参数：
- role? (staff | client)
- keyword?
- page
- pageSize

### 11.3 POST /admin/staff-users
用途：创建员工账号

请求：
{
  "name": "Alice",
  "phone": "13800000000",
  "warehouseIds": ["wh_bkk_01"]
}

### 11.4 PATCH /admin/staff-users/:id/warehouses
用途：更新员工仓库授权

请求：
{
  "warehouseIds": ["wh_bkk_01", "wh_bkk_02"]
}

### 11.5 PATCH /admin/dictionaries/status
用途：维护状态字典（新增/启停/排序）

### 11.6 PATCH /admin/system/transport-modes
用途：维护运输方式（sea / land 等）

### 11.7 PATCH /admin/shipments/:id/status
用途：管理员修改运单状态（需审计）

请求：
{
  "fromStatus": "customsTH",
  "toStatus": "outForDelivery",
  "remark": "manual correction by admin"
}

### 11.8 GET /admin/audit-logs
用途：查询管理员操作日志

查询参数：
- operatorId?
- operationType?
- targetType?
- dateFrom?
- dateTo?
- page
- pageSize

## 12. Client V1 AI 接口补充（DeepSeek）

### 12.1 POST /client/ai/chat
用途：客户 AI 对话（订单进度 / 发货汇总）

请求：
{
  "message": "我的单号 THCN0001 到哪了？",
  "sessionId": "sess_001"
}

限制（2026-08-28 新增，按**账号**计数，不按 IP）：

| 限制 | 默认值 | 超了返回 | 可用环境变量改 |
|---|---|---|---|
| 每分钟条数 | 10 | `429` + `code: BAD_REQUEST` | `AI_CHAT_MAX_PER_MINUTE` |
| 每天条数 | 200 | `429` + `code: BAD_REQUEST` | `AI_CHAT_MAX_PER_DAY` |
| `message` 长度 | 500 字 | `400` + `code: BAD_REQUEST` | `AI_CHAT_MAX_MESSAGE_CHARS` |
| `sessionId` 长度 | 100 字 | `400` + `code: BAD_REQUEST` | 无（写死） |

- 日上限按**北京日历日**分桶，到北京 0 点换新桶。
- ⚠️ 计数存在 API 进程内存里，**重启就清零**；多进程部署时各算各的。
- 环境变量填了非正整数会被忽略、退回默认值，并在日志里留一条 WARN。
- 前端「AI问答」输入框（`app/client/page.tsx`）没有限字数，超长只靠后端这道闸挡。
- ⚠️ 前端 `apiRequest` 遇到 429 会自动重试 2 次（`core-api.ts`），重试也会计数，
  但不会再往后走、不花钱，窗口也不会被延长。

后端流程：
1. 鉴权并识别公司ID
2. 四道闸：每分钟 → 每天 → message 长度 → sessionId 长度
3. 按公司范围读取业务数据
4. 组装结构化上下文并调用 DeepSeek（一条消息固定两次：猜意图 + 润色答复）
5. **校验模型有没有改数字**，改了就丢弃润色稿、发原始草稿
6. 返回答案与证据摘要
7. 写入 AI 查询审计日志（存的是校验后、真正发出去的那一句）

响应 data：
{
  "sessionId": "sess_001",
  "answer": "单号 THCN0001 当前状态为 inTransit，最近节点为 Bangkok Hub。",
  "evidence": {
    "shipmentIds": ["s_001"],
    "orderIds": ["o_001"],
    "updatedAt": "2026-02-18T08:00:00.000Z"
  }
}

### 12.2 GET /client/ai/suggestions
用途：返回常用提问模板

响应 data：
{
  "suggestions": [
    "我的单号 THCN0001 到哪了？",
    "我这个月一共发了多少货？",
    "最近7天在途订单有多少？"
  ]
}

### 12.3 AI 安全约束
- DeepSeek API Key 仅保存在后端。
- 同公司范围内可查询，跨公司必须返回 FORBIDDEN。
- AI 响应必须包含 `evidence.updatedAt`，确保结果可核对。

## 13. 万能查快递接口补充（快递100代理）

### 13.1 GET /client/express/universal
用途：客户端/员工/管理员通过后端代理查询第三方快递轨迹（万能查快递）。

查询参数：
- trackingNo（必填）
- companyCode?（可选，快递公司编码，例如 shunfeng）

响应 data：
{
  "trackingNo": "SF1234567890",
  "companyCode": "shunfeng",
  "statusCode": "3",
  "statusText": "已签收",
  "events": [
    {
      "time": "2026-03-27 13:28:02",
      "content": "【深圳市】快件已签收，签收人：本人"
    }
  ]
}

后端配置：
- KUAIDI100_CUSTOMER（必填）
- KUAIDI100_KEY（必填）
- KUAIDI100_QUERY_URL（可选，默认 `https://poll.kuaidi100.com/poll/query.do`）

## 14. 汇率实时同步规则（CNY/THB）

- 钱包接口 `GET /client/wallet/overview` 返回 `exchangeRate` 时，会优先读取当日汇率缓存。
- 若距离上次汇率更新时间超过 2 小时，后端会调用外部行情接口拉取 `CNY -> THB` 并写入 `client_exchange_rates`。
- 服务启动后会自动执行一次汇率刷新，并每 2 小时执行一次定时刷新。

后端配置：
- `EXCHANGE_RATE_API_URL`（可选，默认 `https://open.er-api.com/v6/latest/CNY`）

## 15. 尾端派送导出数据接口

> 两个接口都返回第 2 节定义的 JSON 成功包装，由 Web 端把 `data` 填入已确认的 XLSX 模板；接口本身不直接返回 Excel 文件。

### 15.1 GET /staff/loading-manifests/export-data

用途：从「装柜管理」按整个柜子取尾端拆柜仓清单数据。不生成 WD，也不依赖司机或车辆。

权限：
- Bearer 鉴权必填。
- `staff` 和 `admin` 可访问；`client` 禁止访问。
- 只能读取当前登录用户 `companyId` 下的柜子；柜子不存在或跨公司均返回 `NOT_FOUND`。

查询参数：
- `id`（必填）：装柜管理中的 `Container.id`，不是柜号文本。

返回要点：
- `scope` 固定为 `"container"`，包含 `containerId`、`containerNo`、`containerType` 和客户/运单明细。
- 每条实际装柜记录对应一条运单明细；件数与方数使用该柜实际装入值。
- 数据用于内部拆柜仓模板，因此允许包含柜号。
- ⚠️ **`weightKg` 可能为 `null`**（这票货和它所属订单都没填重量）。
  **消费方必须判空，不要当成 0** —— 导出的是给客户签字的单据，印「0 kg」等于说这箱货没有重量。
- `volumeM3` **始终是数字**：它取自 `shipment_container_items.loaded_volume_m3`，
  该列在数据库里是非空的（schema + 初始迁移 + 实际数据均已确认）。

错误：
- 缺少 `id`：`BAD_REQUEST`。
- 空柜：`VALIDATION_ERROR`。
- 柜子不存在或不属于当前公司：`NOT_FOUND`。

### 15.2 GET /admin/lastmile/customer-export-data

用途：WD 派送单创建后，只取其中一个客户的派送/签收单数据。一张 WD 可包含多客户、多地址和多运单。

权限：
- Bearer 鉴权必填。
- 尽管路径位于 `/admin`，`staff` 和 `admin` 都可访问；`client` 禁止访问。
- 先按当前用户 `companyId + deliveryNo` 限定 WD，再用 `clientId` 精确限定客户。

查询参数：
- `deliveryNo`（必填）：WD 开头的派送单号。
- `clientId`（必填）：该 WD 中要导出的客户唛头，必须精确匹配。

返回与隐私契约：
- `scope` 固定为 `"customer"`，`customerCount` 固定为 `1`，`customers` 只能包含所选 `clientId`。
- 不得查询或返回实际柜号。为兼容共用数据结构，`containerId`、`containerNo`、`containerType` 必须为空字符串，顶层和运单明细内的 `containerNos` 必须为空数组。
- 不得返回同一 WD 中其它客户的姓名、电话、地址或运单。
- ⚠️ **`weightKg` 和 `volumeM3` 都可能为 `null`**（这票货和它所属订单都没填）。
  **消费方必须判空，不要 `?? 0`。**
  2026-08-26 修过一次：接口原来写 `weightKg ?? 0`，把「没填」抹成了 0，
  客户签收单上就印成「0 m³ / 0 kg」。生成器本来就会把 `null` 写成空格子，
  问题一直卡在接口这一层。

错误：
- 缺少 `deliveryNo` 或 `clientId`：`BAD_REQUEST`。
- WD 不存在或不属于当前公司：`NOT_FOUND`。
- 所选客户不在该 WD 内：`NOT_FOUND`。

## 16. 整柜询价接口补充（2026-09-01 Codex 复核收尾补记）

> 2026-08-31 Codex 二轮把询价列表改成了真分页 + 大字段按需取，这里把契约补齐。

### 16.1 GET /client/fcl-inquiries（列表）

用途：整柜询价列表。表格只需要小字段，所以**列表不再返回 `certFileBase64` 和 `productImages`**（原来整包下发，纯浪费流量）；要看大字段走 16.2 的详情接口。

权限：
- Bearer 鉴权必填；`client` / `staff` / `admin` 均可访问。
- `client` 只能看到自己的询价（`clientId` = 本人）；`staff` / `admin` 看本公司全部。

查询参数（分页，2026-09-01 起严格校验）：
- `page?`（默认 1）：必须是正的安全整数，否则 `BAD_REQUEST`「页码不合法」。
  ⚠️ 不再是「非法就当 1」——原来 `page=1e400` 会算出 Infinity 的 skip，Prisma 直接 500。
- `pageSize?`（默认 50，上限 200）：必须是正的安全整数，否则 `BAD_REQUEST`「每页条数不合法」；超过 200 按 200 处理。

响应 data（第 4 节分页包装）：
{
  "items": [
    {
      "id": "...", "clientId": "...", "productName": "...",
      "cargoValue": "...", "cargoWeight": "...", "address": "...",
      "containerType": "1*40HQ", "serviceType": "清提派",
      "loadingDate": "...", "certFileName": "...",
      "status": "pending", "remark": "...",
      "createdByRole": "client", "createdAt": "ISO 8601"
    }
  ],
  "page": 1, "pageSize": 50, "total": 123
}

字段说明：
- `remark` 是管理员内部备注（可能写着利润）：**`client` 角色一律不返回该字段**，只有 staff/admin 能看到。
- `certFileBase64`、`productImages`：列表**不返回**（连库都不读），只在 16.2 详情里给。

### 16.2 GET /client/fcl-inquiries/detail（详情，2026-08-31 新增）

用途：按 id 取单条询价详情，认证文件 Base64 和产品图片这两个大字段只在这里下发。

权限：
- Bearer 鉴权必填；`client` / `staff` / `admin` 均可访问。
- `client` 只能看自己的那条（查询自带 `clientId` = 本人过滤）；跨公司一律查不到。

查询参数：
- `id`（必填）：询价单 id。缺少时 `BAD_REQUEST`「缺少询价单 id」。

响应 data：列表字段全集，另加
- `certFileBase64`：认证文件内容（可能为 null）。
- `productImages`：**一定是数组**（2026-09-01 终验收尾在接口出口做了规整）。
  存库是任意 JSON 字符串（创建接口不校验形状），正常前端写入的是
  `[{ "fileName": "...", "base64": "..." }]` 数组；历史数据/直连 API 可能存着 JSON 对象，
  出口规则：数组原样给；单个对象包成单元素数组；标量、解析失败、空值一律给 `[]`。
  消费方可以放心 `.map()`，不用再判断类型。
- `remark`：同列表——**`client` 角色不返回**。

错误：
- 缺少 `id`：`BAD_REQUEST`。
- 记录不存在 / 不属于本公司 / 客户看别人的：一律 `NOT_FOUND`「询价记录不存在」。

## 17. 集货余额流水接口补充（2026-09-01 终验收尾补记）

### 17.1 GET /client/wallet/ledger（流水列表）

用途：客户端集货余额流水对账。充值到账、集货付款、管理员撤销退款，每一笔都在这里。

权限：
- Bearer 鉴权必填；仅 `client` 可访问，只能看自己的流水（`companyId` + `clientId` = 本人）。

查询参数（分页，2026-09-01 起严格校验，规则与 16.1 整柜询价列表相同）：
- `page?`（默认 1）：必须是正的安全整数，否则 `BAD_REQUEST`「页码不合法」。
  ⚠️ 不再是「非法就夹紧到 1」——与 16.1 同一套严格校验（没传/空串才用默认值）。
- `pageSize?`（默认 50，上限 500）：必须是正的安全整数，否则 `BAD_REQUEST`「每页条数不合法」；超过 500 按 500 处理。
  ⚠️ 上限是 500，不是 16.1 的 200——流水是对账场景，单页允许多拿一些。

排序规则：
- 固定按 `createdAt` 倒序（最新一笔在最前）；`createdAt` 相同再按 `id` 倒序兜底
  （同一秒多笔不会跨页重复/漏行）。不支持 `sortBy` / `sortOrder`。

响应 data（第 4 节分页包装）：
{
  "items": [
    {
      "id": "...",
      "type": "recharge",
      "typeLabel": "充值到账",
      "amount": 100.5,
      "balanceAfter": 1200.5,
      "source": "充值单",
      "refNo": "...",
      "remark": "",
      "createdAt": "ISO 8601"
    }
  ],
  "page": 1, "pageSize": 50, "total": 321
}

字段说明：
- `type` / `typeLabel`：`recharge`=充值到账、`pay`=集货付款、`refund`=撤销退款；
  未知类型 `typeLabel` 原样回显 `type`。
- `amount`：数字，**正数进账、负数出账**。
- `balanceAfter`：该笔发生后的余额快照，数字。
- `source`：关联单据类型的中文名（`whr`=仓库版集货、`normal`=普通版集货、`recharge`=充值单）；
  无关联时为空字符串。
- `refNo` / `remark`：无值时为空字符串（不是 null）。
- `total`：过滤后的**真实总数**（2026-09-01 起，不再是「本次返回了几条」），前端按它翻页。

## 18. 轨迹删除与货型校验补充（2026-09-12）

### 18.1 GET /client/shipments/track

- 调用方明确传 `trackingNo` 或 `shipmentId`；单号再长也不应按长度猜成内部 ID。两者都传时，现有后端优先 `shipmentId`。
- `timeline[]` 及 `children[].timeline[]` 增加 `canDelete: boolean`。员工/管理员的普通轨迹为 `true`；客户、派送业务自动生成的轨迹、显示当前状态的最后一条为 `false`。
- （2026-09-17）员工/管理员的每条轨迹再带 `isCurrentStatus: boolean`：该条 `toStatus` 等于**它所属运单**的当前状态，且那票运单只剩这一条是这个状态时为 `true`（父单页签里的子单记录按子单自己的状态算）。客户不下发此字段。
- 客户的日志 `id`、操作人继续隐藏。既有品名、件数、状态和父子单合并逻辑不变。

### 18.2 POST /staff/shipments/track/delete-log

- 仅员工/管理员，请求 `{ logId: string }`，仍按本公司校验。
- 派送业务生成的轨迹（创建、改派、签收、撤销签收、删除派送单）返回 HTTP `409` / `VALIDATION_ERROR`，请从尾端派送处理业务，不单独回退日志。
- 运单加锁后重读日志；已被处理则 HTTP `404`，不继续写入。
- ~~普通轨迹保留原删除/回退能力~~ → **2026-09-17 起只删记录，不改任何运单 / 父单的状态**（原来按剩下的最后一条重算，记录时间是补的，9-15 把 12 张父单改成了「已创建」）。
- 显示当前状态的最后一条（同 18.1 `isCurrentStatus`，锁内重读状态和条数判断）返回 HTTP `409` / `VALIDATION_ERROR`，提示到「装柜管理」撤销；同一状态还有别的记录时可以删。
- 成功返回 `{ deleted: true, trackingNo, currentStatus }`，`currentStatus` 是没变的当前状态（原来的 `hasLogsLeft` 去掉，前端没用过）。
- 不按用户备注里是否出现“派送”二字判定来源。
- 本次不清理历史记录，也不修改签收图片或件数、体积、重量。

### 18.5 推进账本（2026-09-17 老板定，替代 18.2 / 18.4 的做法）

- **新表**（迁移 `20260917_container_push_ledger`，只增不删）：`container_push_batches`（每推一次柜子状态一笔：seq、柜子推之前/推之后的状态、推之前的 statusDates / 开船日期 / 到港日期）、`container_push_entries`（这一笔里每票货推之前/推之后的状态、这一步写的轨迹 id，kind=`push` / `late_add`）。
- **POST /admin/containers/status** 的 `date`（2026-10-14 起）：这一步发生的时间。页面发北京时间 `2026-10-12T14:30`（T 也可以是空格；带秒也认、秒丢掉）；只给日期 `2026-10-12` 的老写法照旧记成服务器时区那天 0 点；不传 / 空串 / `null` = 服务器当前时间。不是真实存在的日子、时分越界、别的格式、不是字符串 → `400`；晚于现在（带时分的留 10 分钟余量；只给日期的晚于北京今天）→ `400`。`GET /staff/loading-manifests/detail` 多给 `statusChangedAt`（当前这一步的时间，老柜子没有为 `null`），页面推下一步时拿它提醒「比上一步还早」。
- **POST /admin/containers/status**：记一笔账。退回/取消的货、比这一步靠后的预约派送/派送中/已签收的货跳过不挡整柜（派送三步单独排先后：这一步不是派送三步就一律跳过，陆运也一样），列在 `skippedShipments: [{ trackingNo, status }]`；推进被挡的提示给运单号。
- **POST /staff/loading-manifests/transport-mode**：选的跟现在一样直接返回、不做任何事。除了当前状态，柜子**走过的**步骤里有目标运输方式没有的也不许改（提示先撤销回这些步骤之前）。没标运输方式的柜子标成海运不换流程，但仍须核对柜内货物（§34）。走过的步骤只看柜子自己身上的：时间表的键、推进账本每一笔的前后状态、开船日期（=运输中）/ 到港日期（=已到港，两个日期只在柜子现在已经走到那一步或更后面时才算）；「目标流程没有的」按两条真流程算。**不看**柜里货的推进记录（`sl_ctn_` 上没记是哪个柜推的），仅凭这种证据不判定柜子走过该步骤，由整柜撤销那一刻核对。柜里的货**现在**停在另一种运输方式才有的状态上（比如撤销后退回「已到港」）也不许改；例外是上面那条「没标运输方式 → 标成海运」，它不换流程，只跳过流程检查，不跳过柜货运输方式检查。
- **POST /staff/loading-manifests/add-shipment**：柜子已经推过（不在装柜中）且有账本时，先单独写一条「装入柜子 柜号」（loaded→loaded），每一步都写「随柜补记」；并记进每一笔账（`late_add`，起点按第一笔之前柜子的状态），撤销时这票货也跟着退、补记一起删，「装入柜子」不删。没有账本的老柜子照上线前的写法（最后一步那条当「装入柜子」）。
- **GET /admin/containers/status/undo-preview?id=**（员工/管理员）：`{ mode: "ledger"|"legacy", currentStatus, prevStatus, revertCount, keep: [{ trackingNo, reason }], undoToken }`，跟真撤销同一份判断，只读。
  `undoToken`（2027-01-02）：这次预览认的是哪一步，页面真撤时原样带回去（`containers/undo-step.ts`）。有账本 = `ledger:<最近一笔的 id>`；没账本的老柜子 = `legacy:<柜子 id + 状态 + 运输方式 + 时间表 + 封柜时间 + 这次推进的时间 + 退到哪 + 这一步要撤的那批推进记录（每条 id、哪票货、推之前的状态）的摘要>`（推进时间按时间表、没有就取柜里货最后一条推进记录 —— 删掉一条重复的推进记录，柜子身上不变、记号会变；封柜时间是给不记账本的单独「封柜」接口 `/staff/loading-manifests/seal` 用的）。预览和撤销都只查一次最近一笔账本，整柜拦不拦、走账本还是老柜子都按这一次（2027-01-02）。时间表里这一步的时间认不出来 → 预览、撤销都 `409`「…时间记录认不出来，没法撤销，请联系技术处理」。
- **POST /admin/containers/status/undo** `{ id, expectStatus?, undoToken? }`：
  - `expectStatus` 跟柜子现在的状态对不上 → `409`（页面没刷新连点两下不会多撤一步）。
  - `undoToken` 带了却是空的 / 不是字符串 → `400`（不当成老页面放过）。
  - `undoToken`（2027-01-02）跟预览时不一样（预览之后别人撤了这一步又推回同一个状态、同状态续写了一笔、老柜子时间表变了、删过推进记录……）→ `409`「这个柜子的记录刚刚变了，这次没有撤销…」，什么都不动；重新预览拿新的再撤。不带 `undoToken`（老页面）不比这一句。
  - 锁里（带不带 `undoToken` 都核）：有账本 —— 最近一笔不是进门读到的那笔、或状态变了 → `409`（原来 400）；老柜子 —— 状态、运输方式变了 → `409`（原来 400），这期间推出了账本 → `409`，锁住柜里的运单（删轨迹锁的也是运单；锁的时候某票货没了也 `409`）后按锁后读到的柜里货、时间表、推进记录重算「推进时间、退到哪、要撤的那批推进记录」，跟进门时算的不一样 → `409`。之后删的就是那一批推进记录（按 id），时间表、开船 / 到港日期、柜里货都按锁后读到的写。
  - 柜子要退到的状态、柜里要跟着退的货要退回的状态，有一个是柜子**现在的运输方式**流程里没有、另一种运输方式才有的 → `409`，提示先把运输方式改回去，什么都不动（有账本 / 没账本两条路都核；撤销预览同样 `409`）。柜子现在的状态本身不在自己流程里的乱数据照原来不拦。
  - 有账本：撤最近一笔。柜子恢复成那笔记的「推之前」；还在柜里、还停在这一步的货回到记的状态，只删这些货这一步的轨迹；不在柜里 / 已经走到别的状态的不动、轨迹不删，列在 `skippedShipments: [{ trackingNo, reason }]`。账本最后一笔跟柜子状态对不上（锁内确认）→ `409` 请联系技术；被别人抢先 → 「刚刚被别人改过，请刷新」。柜里这批货的父单都重算。写 `audit_logs`（action=UNDO，`beforeJson.undoneLogIds` = 这一步撤掉的全部记录 id，含员工之前删掉的）。
  - 没有账本（上线前推的步骤）：沿用 18.4，但上一步按流程顺序找（时间表里混着另一条流程状态时才按日期）；状态没变的不算进 `affectedShipmentCount`；也写 UNDO 日志（`undoneLogIds` 含这次推进写的、员工之前删掉的同一批记录）。
  - 两条路：货退回的那一步轨迹里一条记录都没有时，从删除存底里把「装入柜子 <本柜号>」（整号匹配）原样放回，写 RESTORE 日志；返回 `restoredLogs`。
- **POST /staff/shipments/track/delete-log**：在 18.2 基础上，柜子推进（`sl_ctn_`）/ 随柜补记（`sl_mnf_`）里改了状态的记录 → `409`（提示去装柜管理撤销）；删之前把原记录整条写进 `audit_logs`（action=DELETE、resourceType=StatusLog、remark=`删除物流轨迹 <单号>`）。
- **GET /client/shipments/track**：员工/管理员每条轨迹多 `deleteBlockedReason: "lastmile" | "containerPush" | "currentStatus" | null`，跟删除接口同一份判断（`deleteBlockedReasonOf`）；客户不下发。`partialAhead` 按 `shipment.transportMode ?? order.transportMode`（代理端 `/agent/shipments/track` 同）。
- **GET /admin/shipments/track/deleted-logs?trackingNo=**（仅管理员）：这票货和它子单删过的记录（按运单 id 找存底，改过号也查得到；同一条只列最近一次；全部列出不截断）`{ total, items: [{ auditId, deletedBy, deletedByName, deletedAt, restored, log }] }`。整柜撤销自动放回、老柜子撤销找员工删过的推进记录也按运单 id 找。
- **POST /admin/shipments/track/restore-log** `{ auditId }`（仅管理员，员工 403）：原样放回，不改状态；海运、陆运两条流程里任一条记录的状态排在货现在的状态后面（那一步已经撤了）→ `409`；两条流程都比不出先后且不是同一个状态 → `409`；记录 id 在某次整柜撤销的 `undoneLogIds` 里（状态没变的重复记录，比如「已封柜」）→ `409`；已经恢复过 → `409`；存底读不出来 → `404`。

### 18.4 POST /admin/containers/status/undo（2026-09-17）

- 柜里的运单退回「这次推进之前的状态」，取这次推进写的那条轨迹（`sl_ctn_`，`changedAt` + `toStatus` 匹配）里的 `fromStatus`；同一票有多条匹配取最早写的。
- 只退**锁内重读后仍停在这次推进状态**的运单；之后单独往前走了的、没有这次推进记录的（后装进柜的）不动。原来「按剩下的最后一条轨迹重算」在卸柜重装、补推过去日期的柜子上会把运单退成「已装柜」。
- `affectedShipmentCount` 改为真正退回的运单数。

### 18.3 POST /admin/orders/update

- `cargoType` 与各 `products[].cargoType` 共用建单校验：有效值为 `normal` / `inspection` / `sensitive` / `special`，非法值返回 HTTP `400` / `VALIDATION_ERROR`；兼容缺省/空值为普货。
- 提交非空产品列表时，保存后按锁内完整产品集合的最严货型同步整票；旧行省略货型时保留原值，新行省略则普货。
- 已有产品行时，仅修改整票货型（不发产品行）必须等于现有产品明细的最严货型（明细是不是同一种都一样），不一致返回 `400`，提示在产品行修改（并提示页面不是最新的话先刷新）；不偷偷覆盖明细。一致则放行。没带 `cargoPerRow: true` 而产品行又不止一种的，先按下一条拦。
- 2026-11-26（货型从 11-24 的「一票一个」改回「每条产品行各选各的」）：现在的页面（编辑运单弹窗、到货通知「修改已转运单」）请求里都带 `cargoPerRow: true`，也不发整票 `cargoType`。**没带** `cargoPerRow: true`（只有布尔 `true` 算，`"true"` / `1` / `false` 都不算）、库里这票的产品行**现在不止一种货型**（按库里原样数，不先校验货型值），并且是下面两种样子之一 → 返回 `400`「这个页面不是最新的…请刷新页面后再改」，订单 / 运单 / 产品行都不写（改了运单号时，事务前那一步「到货通知跟号修复」照旧会跑）；排在锁订单、核 `expectedOrderUpdatedAt` 之后：
  - ① 发来的每条产品行都明写着货型、而且全是同一种（带没带整票 `cargoType` 都算；删到只剩一行也算）；
  - ② 没发产品行、只带了整票 `cargoType`（不管它跟最严的一不一样）。这一次本身不碰产品行，但 11-24～11-26 那版「编辑运单」弹窗存成功一次就不再发整票 `cargoType`，下一次改产品行就是 ① —— 所以那版页面在混着几种的单上，只要这次带了整票货型或产品行就存不成功，这条不能放宽（不带整票货型、也不带产品行的，比如库里是 普货 + 认不出来的值 时那版页面只改备注，不碰货型，照常存）。
  - 这两种是 11-24～11-26 那版页面没刷新时发的样子（那版把认不出来的 / 大小写不一样的 / 空的货型值都当普货，所以不能只认「带了整票 `cargoType`」的）。产品行各写各的、只写了一部分行、或都不写货型的（直接调接口），照上面几条（省略货型的旧行保留原值）。
  - 直接调接口要把混着的特意统一成一种：带 `cargoPerRow: true`。带了它又只发整票 `cargoType` 的，不按这条拦，照上面「仅修改整票货型」那条。
  - 有意的取舍：11-24 之前就开着的页面也不带 `cargoPerRow`，它特意把混着的改成同一种（包括删到只剩一行）也会被拦、提示刷新，刷新后照常能改。
- 不涉及货型的编辑不重新分类历史数据；没有产品行的老单仍可直接修改有效整票货型。
- `shipDate`（到仓日期，2026-12-11 起）：传空 / `null` = 清空；有值去掉两头空格、取前 10 位，**必须是真实存在的 `YYYY-MM-DD`**（跟建单、收货、到货通知同一个口径；跟 `patch-shipment-bundle` 共用 `orders/routes.ts` 的 `isRealYmd`，那三处各自写了一份等价的判法），否则 `400` / `BAD_REQUEST`「到仓日期要写成 2026-12-05 这种格式，而且得是真实存在的日子（收到「…」）」、什么都不改。原来用 `new Date` 核，「2026-02-31」这种月份对、日子超出当月的会被顺延放过去、原样存进库（13 月、短写法原来就拒）；页面上是选日期的框，填不出这种日子，只有直接调接口才会碰到。不传照旧不动。

## 19. 返现单「已返 / 撤回已返」与操作流水（2026-09-18 老板拍板）

老板原话：「能撤回，但是能看到记录。应该有流水的」。**不加新表**，流水存在已有的 `audit_logs` 里。

- **POST /admin/agents/rebates/mark-paid** `{ id }`（仅管理员）：不变 —— 只改状态、已返时间、操作人，金额和明细一个字不动；重复点返回 `{ alreadyPaid: true }` 且**不写流水**。现在改成**先锁这行（`FOR UPDATE`）→ 锁后重读 → 真要改才写**，改完在**同一个事务**里记一条流水。
- **POST /admin/agents/rebates/undo-paid** `{ id, reason }`（仅管理员）：撤回「已返」。
  - `reason` 必填，去掉两头空格后 1～200 字，否则 `400`；别家公司的单 `404`。
  - 成功：`status` 回到 `unpaid`，`paidAt` / `paidBy` 清空，**金额、方数、明细不动**（还是「出了单就不改」）。返回 `{ id, status: "unpaid", alreadyUnpaid: false }`。
  - 已经是未返（别人刚撤过）：`{ alreadyUnpaid: true }`，不报错、也不写第二条流水。
  - 代理端 `/agent/rebates`、`/agent/rebates/detail` 跟着显示回「未返」（代理本来就看得到状态）；**流水不给代理**。
- **流水**（`audit_logs`）：`action=STATUS_CHANGE`、`resourceType=AgentRebateStatement`、`resourceId=返现单 id`；`beforeJson` / `afterJson` 记「状态 + 已返时间 + 操作人」，`afterJson` 另带 `month` / `agentId` / `totalRebate`；`remark` 记撤回原因（点「已返」是空串）。动作从 before/after 的状态推出来，不另存字段。
- **GET /admin/agents/rebates/detail?id=** 多返回 `history: [{ at, actorName, actorRole, action: "paid"|"undoPaid"|"other", reason, amount }]`，最近的在最前面，最多 50 条；按 `companyId` 过滤。操作人名字只在这个**只给超管**的接口里给（`operator-visibility.ts` 的规矩）。

## 20. 仓库版集货定价改回「每个柜当场填」＋代理端集货相关分区暂时关闭（2026-09-18 老板拍板）

老板原话：「那个集货拼柜的功能，我搞错了。得修一下，不要去设置价格，之前的逻辑是正确的，每次柜价格都不一样的。所以所有人都不需要设置价格，包括代理。代理的话直接把这个功能的前端页面先屏蔽掉吧……但是后端暂时保留一下，以后可能会用。」

### 20.1 定价：回到 9-16 之前那套

- **POST /admin/whr-consolidation/plans**（建柜，仅超管）：`customers[]` 重新**收三档单价** `unitPriceNormal` / `unitPriceInspection` / `unitPriceSensitive`，每档必填、`requireUnitPrice`（≥ 0.01、最多 2 位小数、整数部分最多 8 位），缺档或不合法 `400`，整柜不建。**不再读客户长期价**，没配过长期价的客户照样能建柜；但**「客户价排队锁」还是要拿**（按 clientId 排序逐个）—— 改客户归属那条路靠它保证「数完业务记录到改完归属之间不会有人插进来建柜」。
- **POST /admin/whr-consolidation/customers/add**（加客户，超管 + 员工）：同样**当场填三档价**，缺档 / 不合法 `400`。锁序【客户价排队锁 → 代理价下限 → 计划行】，锁后重判计划状态和重复客户。
- **POST /admin/whr-consolidation/customers/price**（改单价，仅超管；员工 `403`）：**恢复**（9-16 到 9-18 之间是 410）。只改传上来的那几档（留空不改）、一档都没传 `400`；**只有 `REPRICE_PLAN_STATUSES`（计划中 / 收货中 / 装柜中）的柜能改**：已完成 `400`、已取消由 `lockPlanAliveById` 拦，前端按钮同步收起来。
  锁序【客户价排队锁 → `lockAgentPriceFloors`（agents `FOR SHARE`，**只拿锁读下限、不判断**）→ 计划行】，**锁到计划之后重读这位客户在柜里那一行**：锁那一刻被移出柜 → `404`「这个客户刚刚被移出这个柜了」（不再 P2025 变 500）；重读之后才用「改完之后的三档」判下限（`assertNotBelowAgentFloors`，不碰库）。
  ⚠️ 判断**不许用事务外那份快照**：这次只改一档、其余沿用现价，事务外读到的另外两档可能已经被别人改好 / 改坏，用它判会把合法的改动误拦（Opus 第三轮复核第 10 条）。
  改完这位客户**没付款**的单按新价重算（`recalcUnpaidPrealertFees` + `recalcCustomerTotals`，跟长期价那条路同一份口径），已付款的金额不动。
  ⚠️⚠️ **「已发运的柜」不在这道状态闸里**：柜子的 `shipped` 状态**全系统没有任何代码会写**（唯一写柜状态的是 `whr-consolidation/utils.ts` 的 `syncPlanStatus`，只写 collecting / loading / completed；发运接口改的是预报单的状态）。所以货已经发运的柜状态还是 `loading`，**照样能改单价** —— 跟 9-16 之前的老行为一致。（2026-09-18 只读查过生产：柜状态只有 collecting 4 / loading 1 / completed 1，没有 shipped。）
- **代理客户的柜价不能低于「湘泰给代理的价」**（9-15 确认单 4.7，原来由长期价那条路把着）：查客户所属代理 → 按 agentId 排序逐个 `SELECT ... FROM agents ... FOR SHARE` → 逐档比分，低了 `400`。
  三个入口分两种用法：**建柜 / 加客户**三档价来自请求本身，用合二为一的 `assertPlanPricesNotBelowAgent`（拿锁 + 判断一步做完）；**改单价**得等锁住计划、重读柜里那一行才知道最终三档，所以拆成 `lockAgentPriceFloors`（按锁序拿锁、只读下限）+ `assertNotBelowAgentFloors`（锁后判断，不碰库）。
  **湘泰自己的客户（没代理）不受管** —— 但他也会进那张下限表，只是 `floor` 记 `null`；表里**根本没有**某个客户 = 上一步没给他查过，一律 `400`「这个客户刚刚被换过了…」，不许当成「没有下限」放行。代理行查不到也 `400`。
  报错文案分人（`viewerRole` **必填**，不给默认值 —— 默认成超管的话，以后谁漏传就是把代理价报给员工）：**超管**看得到具体下限（「…不能低于给代理的价 500 元/方」），**员工**只看到「…单价填低了，这个客户有最低价限制，请联系超级管理员确认后再填」。「代理行查不到」那句同样分人：超管看到「这个客户所属的代理不存在」，员工只看到「这个客户的价格设置有问题，请联系超级管理员」——员工在任何地方都不许知道客户归哪个代理。
  客户在 `users` 里**查不到**（companyId / role 对不上）时 `400` 拦下，**不许静默跳过**（CLAUDE.md #27：跳过等于这道算钱的闸不存在）。
- **锁序（三个入口统一）**：【客户价排队锁 `pg_advisory_xact_lock(83020, hashtext(clientId))` → `agents` 行 `FOR SHARE` → 计划行 `FOR UPDATE` → 预报单 / plan_customers】。超管**调高代理价**那条路拿的是同一行的 `FOR UPDATE`，两边自然排队；顺序反过来就是反向等待（`scripts/test-lock-order.ts` 第 11 项盯着）。
- **超管调高代理价**（`/admin/agents/update`）：拦截判断改成查**在跑的柜里当场填的价**（`whr_consolidation_plan_customers`，柜状态在 `REPRICE_PLAN_STATUSES` 里），不再查已经没人写的长期价表；点名的是「哪个客户、哪个柜、哪一档」，最多点名 10 处、超了写「……还有 N 处（共 M 处）」。
  提示给的出口只有两个：**去「集货拼柜(仓库版)」柜详情里「改单价」把柜价改上去**，或者**等这些柜走完（柜里每一票都泰国签收、柜子变成「已完成」）**。⚠️ 别再写「等发运完再调」—— 那是个等不到的状态（同上：没人写 `shipped`）。
  这道闸**故意偏保守**：柜子只要还没走完，客户就可能再往里报新单、按柜里的单价收钱，低于代理价就是每方少收，所以「柜里的单已经全付完」也照样拦。
- **GET /client/whr-consolidation/plans**：不再下发 `hasLongTermPrice`（客户端页顶那句「暂未配对价格，请联系管理员」跟着去掉）；柜里那行的 `myUnitPrice*` 照旧给。
- **保留但前端没有入口**：`client_whr_prices` 表、`long-term-price.ts`、`GET /admin/whr-consolidation/client-prices`（读，还活着）、代理端那套长期价接口。
- **两个「写长期价」的接口在功能关闭期间一律 `400`**：`POST /admin/clients/whr-price`（超管）和 `POST /agent/clients/price`（代理），开关是 `long-term-price.ts` 的 `LONG_TERM_PRICE_WRITE_ENABLED = false`，提示「客户长期价这个功能暂时关闭了…」。不拦的话谁直接打一次接口，`setClientWhrPrice` 就把这位客户**所有**在跑的柜里当场填的价一次覆盖掉、还重算没付款的单。
- **以后要重新开这个功能时注意**：① `setClientWhrPrice` 会连带改「计划中/收货中/装柜中」柜里这位客户的单价并重算没付款的单，重开之前先想清楚跟「每柜当场填」怎么共存；② 两条接口的业务逻辑都搬进了 `long-term-price.ts`，接口层只剩判角色 / 判开关 / 收参数（`/admin/clients/whr-price` 里事务外那两句「客户不存在 404 / 代理客户 403」留着当**早点给个好看的提示**，说了算的是锁里那一道，CLAUDE.md #28），测试直接测这两个函数（接口被开关挡着走不到）：代理那条是 `setAgentClientWhrPrice`（客户价锁 → 锁里判「是不是你名下的客户」→ 改价），超管那条是 `setNonAgentClientWhrPrice`（客户价锁 → 锁里重判「是不是代理客户」→ `403`「这个客户归代理管…」→ 改价）。
- **改客户所属代理**（`POST /admin/users/client/update`）：那道「客户长期价不能低于新代理价」的闸 2026-09-18 **删了**。① 长期价已停用，拦下来也没人能去改高，提示指向一条走不通的路；② 真正要守的「柜里的价不能低于代理价」那种客户根本走不到这里（「有业务记录就不许改归属」已经把进过任何一个仓库版集货柜的客户挡住了）。⚠️ 这是**行为变化**：「有长期价那一行、但一张单一个柜都没有」的客户，以前 `409`、现在放过（他名下没有柜，新柜的价由建柜 / 加客户当场填并过下限闸）。

### 20.2 代理工作台：集货相关分区暂时关闭

- 前端开关 `apps/web/src/modules/agent/agent-features.ts` 的 `AGENT_WHR_FEATURES_ENABLED = false`：菜单和分区里去掉**仓库版集货、客户和价格、集货余额、我的价格**；旧链接（`/agent#whr` 等）回首页（地址栏用 `replaceHash` **换掉**那条历史记录，不是新增一条 —— 新增的话按「后退」又被推回首页，出不去；`replaceHash` 改完地址还会**补发一次 `hashchange`**，因为左边菜单的高亮是外壳 `RoleShell` 监听这个事件记的）；首页那三张集货催单卡片换成一句话，**关着时不发 `/agent/home` 请求**。保留**首页、运单、返现单**。
- **后端一个接口都没删**（`/agent/whr*`、`/agent/wallet*`、`/agent/clients*`、`/agent/me`），改开关就能整套回来。
- 湘泰自己的客户端集货余额、超管/员工的集货拼柜都不受影响。

## 21. 实时推送与装柜运单归属（2026-10-05，老板要做 app：「数据都能连接上，不能有延迟」）

### 21.1 GET /auth/events（实时推送长连接，SSE）
- **认人**：只认 `Authorization: Bearer <令牌>` 请求头（不收网址里的令牌——网址会进 nginx 访问日志）。跟普通接口同一套认法：验签、退出登录拉黑、查库看封号 / 改密码 / 改角色；四种角色都能连。认不出人回 `401`（统一失败格式，`UNAUTHORIZED`）。
- **成功**：`200`，`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`。一连上先写 `retry: 3000` 和一行注释 `: ok`（把响应头推出去）。
- **推送内容**：`data: {"t":["shipping","chat"]}` —— 只说「哪几类变了」，**不带任何记录内容**；页面收到后照旧调自己原来的接口重拉。类别：`shipping` 运单 / 预报单 / 装柜 / 尾端派送 / 地址，`consolidation` 普通版集货，`whr` 仓库版集货，`fcl` 整柜管理与整柜询价，`chat` 客服对话，`wallet` 集货余额 / 充值，`accounts` 账号 / 代理 / 返现单，`config` 运费 / 状态名 / 清关等配置，`ai` AI 知识库 / 知识缺口 / 会话记忆。归类规则见 `apps/api/src/modules/realtime/topics.ts`（新加的改数据接口不归类也会落到 `shipping`，宁多勿漏）。
- **谁收得到**（`modules/realtime/hub.ts` 的 `shouldDeliver`）：一律只收本公司的。员工 / 管理员收全部类别；客户收除 `accounts` / `ai` 以外的，且只收「自己做的、员工做的、自己所属代理做的」，员工回客服只推给那一个客户；代理只收 `shipping` / `accounts` / `config`，只认「员工做的、自己做的、自己名下客户做的」。员工的操作不知道影响哪个客户 / 代理时，广播给本公司全部客户和代理，各自重拉自己那份（推送不带内容，不会多看到东西）。
- **什么时候推**：`POST` / `DELETE` 接口成功（2xx）跑完之后；删除前的预览（请求体 `dryRun` 为真）不推。定时任务改数据的自己推（目前：每小时出返现单 → 推给那个代理和员工 / 管理员）。服务器在 150 毫秒内把同一条连接的多条合成一条。
- **心跳**：每 20 秒一行注释 `: ping`（nginx 默认 60 秒没动静就断、Next 转发 30 秒）。
- **断开**：服务器断开前写 `event: bye` + `data: {"reason":"..."}`。`reason` 以 `auth:` 开头 = 登录失效（退出 / 封号 / 改密码 / 过期，每 60 秒左右复查一次），客户端**别再拿这张令牌重连**；以 `busy:` 开头 = 被挤掉（同一账号超过 8 条，挤掉最早的；或全服务器超过 3000 条），客户端**停下，等用户切回 / 点回这个页面再连**，不能马上重连（会回头挤掉别的页面，轮着互挤）。对方读不动、积压超过 64KB 也会断开。
- **客户端规矩**（网页的实现在 `apps/web/src/services/realtime.ts`，app 照此）：一个页面只开一条连接；断了 1 秒起退避重连、最长 30 秒；**每次连上都让所有页面补拉一次**（断线期间、开页到连上之间的变化靠这一下补齐）；页面在后台超过 15 秒就主动断开、回到前台马上重连（线上是 HTTP/1.1，浏览器对同一网站最多 6 条连接）。
- 只在一个 API 进程的内存里；哪天开第二个 API 容器要换成 Redis 发布订阅。

### 21.2 GET /staff/loading-manifests/shipment-map
- 员工 / 管理员。返回本公司「哪票运单装在哪个柜」：`{ items: [{ shipmentId, manifestNo, trackingNo, parentTrackingNo, packageCount }] }`（后三项 2026-10-14 加：装柜一律切子单，页面按 `parentTrackingNo` 把已装子单归到父单那一行）。同一票在好几个柜里时取**最早建的那个柜**（跟原来前端把每个柜详情挨个拉一遍拼出来的结果一样）。
- 给装柜页「可选运单」那张表标「已装 → 柜号」用，替掉原来的按柜逐个拉详情（线上 353 个柜 = 353 个请求）。

## 22. 到货通知（2026-10-06）

全部只给员工 / 管理员（客户、代理 `403`），一律只看本公司（别家的 id `404`）。业务规则见 `docs/domain-dictionary.md` 第 14 节和 4.1 节。
⚠️ 网址都比页面 `/staff/arrival-notices` 多一段（Next 先匹配页面再转发接口，`GET /staff/arrival-notices` 会被页面接走）。

### 22.1 GET /staff/arrival-notices/list
- 查询参数：`tab`（`todo` 待通知 = 还没标已通知的，**转没转运单都算**（2026-10-08 F02），所以它的数字会和待入库、已转正式重叠，前端只显示不相加 / `notified` 已通知没转 / `inbound` 待入库 / `formal` 已转正式 / `all`，默认 all）、`keyword`（唛头、运单号、国内快递单号、品名模糊搜；国内单号和品名按**任何一款产品**都能搜到，2026-10-09）、`page`、`pageSize`（默认 50，最多 200）、`warehouse`（2026-11-20 按仓库看：`wh_yiwu_01` / `wh_guangzhou_01` / `wh_dongguan_01` / `wh_shenzhen_01` 只看那个仓；`other` = 没选仓库的 + 存的仓库不在这四个里的老数据；不传或认不出 = 全部）。
- 返回：`{ items, total, page, pageSize, counts: { todo, notified, inbound, formal, all }, warehouseCounts: { all, wh_yiwu_01, wh_guangzhou_01, wh_dongguan_01, wh_shenzhen_01, other } }`。`counts`（页签数字）按选的仓库数；`warehouseCounts`（仓库按钮上的数字）按现在的页签和搜索词数、不管选了哪个仓，`all` = 各仓加起来。每条带登记的各项（含 `cargoType`：`"inspection" | "sensitive" | null`，null = 普货）+ `images[{ id, fileName, imageUrl, thumbUrl? }]`（`thumbUrl` 是列表用的小图，没有小图时等于 `imageUrl`；大图 / 复制 / 保存一律用 `imageUrl`）、`prealertMatches[]`（见 22.8，空数组 = 没撞上）、`notifiedAt`、`convertedTo`（null / inbound / formal）、`shipmentId`、`shipmentStatus`、`shipmentGone`（转过但运单已被删，按「没转」算，页签也这么分）、`createdAt`、`updatedAt`。`trackingNo`：转过单且运单还在 = 运单**现在**的号（运单管理里改了号会跟着变，按新号能搜到，旧号不再被占），否则 = 登记的号（2026-10-08 F06）。`createdByName` / `notifiedByName` 只有超管拿得到，员工拿到 null。
- 产品（2026-10-09 多款，见 22.10）：每条带 `products: [{ itemName, packageCount, lengthCm, widthCm, heightCm, productQuantity, weightKg, cargoType, domesticTrackingNo }]`，按顺序，不带 id；`weightKg` 是**单箱重**，`cargoType` 是 `"normal" | "inspection" | "sensitive"`。顶层的 `itemName` / `packageCount` / `domesticTrackingNo` / `cargoType` 保留，是各款的**汇总**（只给没刷新的老页面看）：品名「灯具 / 鞋」、件数每款都填了才有合计、国内单号用「、」拼、货型取最严（普货是 null）。顶层 `weightKg` / `volumeM3` 是整票总重量、总体积。

### 22.2 POST /staff/arrival-notices/save
- 不带 `id` = 新登记，带 `id` = 修改。各项都能传 null / 空串（当没填）；填了的按「创建订单」同一套规则校验，填错 `400` 中文说清哪项。
- 请求体（2026-10-09 多款）：`{ id?, clientId, trackingNo, weightKg, volumeM3, transportMode, warehouseId, arrivedAt, remark, products: [{ itemName, packageCount, lengthCm, widthCm, heightCm, productQuantity, weightKg /*单箱*/, cargoType, domesticTrackingNo }], itemName, packageCount, domesticTrackingNo, cargoType /*平铺镜像*/, base? }`。
  - `products: []` 合法（一款都没登记）；这个键在但不是数组、或里面有不是对象的 → `400`「产品明细格式不对，请刷新页面」；超过 50 款 → `400`「一条到货通知最多 50 款产品」。
  - 每款：品名 ≤ 200 字、国内单号 ≤ 100 字、件数 / 单箱数量正整数、单箱重同「创建订单」的 Decimal(10,2)、长宽高 ≥ 0 且 < 1 亿、货型空着 = 普货、认不出 `400`。**没写品名的款也能存**。合计（件数、单箱数量 × 件数、单箱重 × 件数、体积）不许超库里能存的上限。
  - 报错带「第N款」：**请求里有两款及以上**才加，序号按请求数组里原来的位置（先校验、后丢空白款）；只有一款时提示跟改版前一字不差。
  - 完全空白的款（除货型外都没填、货型是普货）校验完丢掉，剩下的 `sort_order` 从 0 重新编。
  - 整票重量 / 体积**后端一定重算**：产品行算得出（Σ 单箱重 × 件数、Σ 长 × 宽 × 高 × 件数 ÷ 1e6，只算填了的款）就用算出来的，算不出才用手填的（同「创建订单」）。
  - 平铺的 `itemName` / `packageCount` / `domesticTrackingNo` / `cargoType` 只给回滚后的旧后端看：带了 `products` 时**一律不读、不校验**。
- 没刷新的老页面（请求体里**没有 `products` 这个键**）：新登记把平铺那四项拼成一款；修改时在锁里看库里：已经两款及以上 → `400`「这条到货通知现在有 N 款产品，你的页面是旧版的、只显示得了一款，这次没有保存。请刷新页面后再改」（排在 base 比对之前）；0 / 1 款 → 平铺四项盖到那一款上，长宽高、单箱数量、单箱重沿用库里的，没传货型这个键就沿用库里的货型。
- `base`（修改时传）：打开「修改」弹窗那一刻看到的那份资料，写法跟请求体一样。服务器锁住这一行后跟库里现在的比，有人在这期间改过就**不存**，回 `400`「这条刚刚被同事改过（产品明细变了）…」。比的是唛头、运单号、产品明细（整份比，去掉空白款、数字和文字整理成同一种写法；任何一款任何一项变了或顺序变了都算）、重量、体积、运输方式、仓库、到仓日期、备注：同事点「标已通知」、传照片不算冲突。不传 = 不比（上线前打开的老页面）；传了读不懂（包括 `products` 不是数组）按冲突处理；base 里没有 `products`（老页面）按上一条的办法拼成一款再比。
- 已转正式的不能改；待入库的改了同一事务同步到那张运单，运单号 / 唛头不能清空。
- `cargoType`（2026-10-08 F11；2026-10-09 起按款记，在 `products[].cargoType`）：空串 / null = 普货；别的值 `400`「货型只能选普货、商检货、敏感货」（多款时带「第N款」）。老页面平铺的那个见上面的兼容规则。
- 改唛头（2026-10-08 G01）：原来有唛头、这次换成别的或清空 → 在锁里一起清掉「已通知」（`notifiedAt` / `notifiedBy` / `notifiedByName`），回包 `item.notifiedAt` 是 null。原来没唛头、这次补上的不动。
- 返回 `{ item }`（同 22.1 的一条）。

### 22.3 POST /staff/arrival-notices/notify
- `{ id, notified: true | false, clientId? }`：标「已通知客户」/ 改回未通知。返回 `{ item }`。
- `clientId`（2026-10-08 G01，可选，只在 `notified: true` 且请求体里有这个键时生效）：页面上看到的唛头。跟库里现在的对不上（同事刚改了唛头）→ `409`「这条的唛头刚被同事改成「X」了，没有标已通知…」，什么都不改。

### 22.4 POST /staff/arrival-notices/convert
- `{ id, to: "formal" | "inbound" }`。缺必填项 `400`「转正式运单还缺：品名、重量…」；多款时按款点名：「转正式运单还缺：第2款件数、重量…」（顺序：运单号、唛头、品名、仓库、运输方式、到仓日期、件数、单箱数量（有一款填了，没填的各报一条）、重量、体积；规则在 `packages/shared-types/arrival-notice-products.ts` 的 `missingForFormalNotice`，页面同一份）。转正式 = 新建订单 + 运单（已入库）+ 第一条轨迹，跟 `POST /staff/orders` 用同一份 `buildNewOrderRows`；待入库再转正式 = 同一张运单改成已入库并写一条轨迹。照片复制一份成运单的产品图片，复制时到货照片的文件找不到（或是空的）就整个回滚、点名哪张。待入库再转正式：已经复制到运单上的照片只核实运单那份还在（记录在、文件不空）—— 在就算数；不在就从到货照片补一份，到货照片也没了才整个回滚。两人同时点只成功一个。返回 `{ item }`。
- `acknowledgedPrealertIds?: string[]`（2026-10-08 F01）：员工在确认框里看过、确认是两票不同货的预报单（填 `prealertMatches[].orderId`）。服务器在锁里重查一遍撞上的预报单，只要有一张不在这个列表里就 `409`「国内单号 X 客户报过预报单（…）…请刷新后再点转、在确认框里确认」，什么都不建。待入库再转正式也照样查。
- 转待入库时没填的件数：运单 `package_count` 存 **null**，订单 `package_count` 存 0（这列不许空，0 = 没填），没件数就不建产品行（补上件数或转正式时再建）；品名没填存空串（2026-10-08 F03）。
- 多款（2026-10-09）转出去的订单 / 运单 / 产品行（新建和待入库同步同一份）：
  - 产品行**要么全建、要么全不建**：每款都有品名和件数才每款建一行（长宽高、单箱数量、单箱重、货型照抄本款，国内单号空着写「货拉拉」），否则一行都不建。
  - 订单品名：建了产品行取第一款的；没建取各款品名拼起来「灯具 / 鞋」。件数：每款都填了才是合计，否则运单 null、订单 0。重量 / 体积：到货通知存的整票数。
  - 订单 `productQuantity`：建了产品行才是 Σ 单箱数量 × 件数（单箱数量没填全是 0），否则 0（原来新建写死 0、待入库同步不写）。
  - 订单 / 运单的国内单号取**第一个非空**的那款（不拼起来）；货型取各款最严的。
  - 转正式时要建的产品行再过一遍「创建订单」的 `validateProductRows`，不过 `400`「转正式运单前请先改：…」（正常情况上面的缺项已经拦住）。

### 22.5 POST /staff/arrival-notices/delete
- `{ id }`。只能删还没转运单的（转了的去「运单管理」删运单）。照片记录和文件一起删。返回 `{ deleted: true, id }`。

### 22.6 POST /staff/arrival-notices/images
- `{ noticeId, fileName, mime, contentBase64, thumbBase64?, thumbMime? }`，一次一张，页面先压缩；大小上限同其它图片上传。一条最多 20 张（前端 `photo-upload.ts` 的 `MAX_NOTICE_IMAGES` 跟后端同一个数，测试 A9 比对）。
- 小图（2026-10-08 G03）：页面用 canvas 画一张小图（先铺白底），`thumbMime` 以 `image/` 开头、`thumbBase64` 非空且不超过 `THUMB_MAX_BASE64 = 200_000` 才带；带了不合格 `400`「照片小图不对，请刷新页面后重新传」。删照片 / 删整条时小图文件一起删；转运单只复制原图。已转正式的不能传；待入库的同时进那张运单的产品图片。返回 `{ item }`。

### 22.7 POST /staff/arrival-notices/images/delete
- `{ id }`（照片 id）。待入库的连运单那份副本一起删；已转正式的不能删。返回 `{ item }`。

### 22.8 `prealertMatches`：撞上的预报单（2026-10-08 F01）
- `[{ orderId, trackingNo, clientId, domesticTrackingNo, received }]`：同公司里，国内单号整号相等的预报单（`approvalStatus` 是 shipped 或 received；不管唛头是否相同）。`received: true` = 预报单已经在「预报单审核」确认收货。
- 拆号规则：国内单号按空白和 `,，、;；/` 拆开、转大写，只留 6 位以上且带数字的号（中间带空格的会被当成两个号）。
- 多款（2026-10-09）：每款的国内单号各自拆号（每款最多 10 个），合并去重后一起比，合并后不再截断 —— 第二款的号撞上照样提醒。
- 候选每批 200 条，按创建时间和 id 稳定翻页查完，不能把截断当作「没撞单」；列表和转换共用查询。
- 只是提醒，不硬拦：转运单时员工在确认框里确认后带 `acknowledgedPrealertIds` 才转（22.4）。

### 22.9 其它接口跟着改的（2026-10-08 到货通知审查 19 条）
- `/staff/shipments`、`/admin/orders`：待入库的单 `canEdit: false`（超管运单管理点「编辑」只出提示，资料到「到货通知」里补，F08）；`packageCount` 为空给 undefined，`/staff/shipments` 的 `totalPackageCount` 在父单件数为空且没有子单时给 undefined；`itemName` 空串给 undefined（F10）。
- `/client/orders`、`/client/prealerts`、`/agent/shipments`：`packageCount` 照旧是数字，**0 = 没填**，前端一律用 `knownPackageCount()` 判断、显示「—」（F03 / 裁决 R6）。
- `/client/shipments/track`、`/agent/shipments/track` 的 `itemName` 空串给 null；`/client/chat/refs` 的 `title`、聊天消息里 `ref.title` 空串给 null（F10）。
- `GET /admin/dashboard/overview` 的 `receivedVolumeM3Today`：字段名不变，口径改成「今天新建且不是待入库的」并上「今天在到货通知里转正式的」，一张单只算一次（G02）。
- `POST /admin/shipments/track/restore-log`：「待入库」那条轨迹可以恢复了（排在「已入库」前面，F09）。
- `/admin/orders/update`、运单管理改号（patch-shipment-bundle）：事务提交后把转过单的到货通知的运单号跟着改（`arrival-notices/follow-tracking-no.ts`，撞号或失败只记警告、不影响改号本身，F06）。
- 改号占号检查（修复第 1~4 轮）：运单管理 / 超管改号时，新号若被一条**还没转**的到货通知登记着（含别家公司的），改号 `400` 并点名那条；改号和登记到货通知按号排队（号锁），不会两边都成功。
- `/admin/orders/update` 改了订单客户：事务提交后到货通知的唛头跟着改、「已通知」清掉（`followShipmentClientIds`）。
- `POST /staff/arrival-notices/images` 只收 `PHOTO_MIME_ALLOWED`（jpeg / png / gif / webp / bmp），HEIC / TIFF / SVG 之类电脑浏览器看不了的 `400`；页面选照片时就列出来不收。
- 客户「预报单」列表状态格（前端 `prealertApprovalZh`）：approved 写「已审核」（原来员工建的单一律写「已发货」），跟详情、导出一致。
- 预报单「确认收货」改了件数：只有一行产品时产品行件数跟着改成实收数；多行产品合计对不上时打标签会拦下并提示。
- 上线后手工体检：`scripts/check-arrival-notice-tracking-no.sql`（只读），列出迁移回填跳过的、号对不上的老到货通知。

### 22.10 多款产品（2026-10-09，老板 10-08「到货通知只能填一款产品，很多时候有好几款」）
- 产品存在子表 `arrival_notice_products`（迁移 `20261009_arrival_notice_products`：建表 + 把老数据回填成一款，品名 / 件数 / 国内单号 / 货型照抄，**整票重量体积不抄**，国内单号空着还是空），删通知时跟着删。
- 主表 `arrival_notices` 的 `item_name` / `package_count` / `domestic_tracking_no` / `cargo_type` 留着当**镜像列**：新代码每次保存按各款汇总写一遍，只给回滚后的旧代码 / 部署期间的旧容器看；新代码自己读产品行。例外：一条通知**没有产品行但镜像列有值**（部署窗口里旧代码登记的），读的时候把镜像列当一款。
- 上线后手工体检：`scripts/check-arrival-notice-products.sql`（只读，不进 deploy.sh），列出「没有产品行但镜像列有值」（`no_products`）和「镜像列跟产品行汇总对不上」（`mismatch`，部署窗口里旧代码改过的）。有输出先给老板看，修不修老板定。
- 自动合计最后统一舍入：重量 2 位、体积 3 位（各款先求和再舍入）；后端有自动值时忽略请求的整票合计，手填的精度校验保持。微小正体积舍成 0 仍作为自动合计保存，不退回手填值。
- 待入库没有完整产品行时：运单级国内单号保留各款去重后的「、」拼接串，订单级仍是第一款；补齐产品行后恢复各行独立存号。无产品行的待入库单不许打印，提示到「到货通知」补品名和件数。
- 客户真实主页面 `/client/orders` 和代理列表、导出在待入库时取父运单的国内单号；代理搜索也查待入库父单汇总号和产品行国内号，名下范围不变。
- 回滚后再次上线，开放编辑前再次手工跑产品体检；迁移不会自动同步旧版期间改过的镜像。`mismatch` 包括镜像四项和可由产品行算出的总重量、总体积（部分行合计规则不变，纯手填无派生值的不比较）。保存、转单入口在通知行锁内核对，不一致即 `409`，两边都不写，堵住手工体检前的覆盖窗口；不自动回写，处理前要老板同意。
- 前后端共用的纯函数：`packages/shared-types/arrival-notice-products.ts`（`noticeProductTotals` / `noticeLegacySummary` / `missingForFormalNotice` / `noticeFieldLabel` / `isBlankNoticeProduct` / `noticeProductsComplete` / `firstDomesticTrackingNo`，`MAX_NOTICE_PRODUCTS = 50`）。

### 22.11 超管在到货通知里改「已转正式运单」的那条（2026-10-16）
- 列表每条多 `canEditConverted: boolean`：看的人是超管、已转正式、运单还在 → `true`（卡片给「修改」）；员工一律 `false`。老后端不回 = 不给改。
- `GET /staff/arrival-notices/converted-detail?id=&v=2`（**只给超管**，员工 `403`）：在一个只读快照里读运单现在的样子。**不带 `v=2` → `409`「你的页面是旧版的…请刷新」**（698ea50 那版页面不带版本核对，挡在这里它就走不到改运单那一步）。返回 `{ item, orderId, shipmentId, orderUpdatedAt, productIds, blockedReason }`：
  - `item` 跟列表一条同形状，资料换成运单的（订单 + 运单 + 订单产品行；产品行上「货拉拉」当没填；没有产品行的老单按订单那几列当一款），备注 / 照片 / 已通知仍是到货通知自己的；
  - `productIds` 跟 `item.products` 一一对应（订单产品行 id）；`orderUpdatedAt` 是订单现在的 updatedAt；
  - `blockedReason`：整柜的单 = `FCL_EDIT_ELSEWHERE_MESSAGE`（去「整柜管理」改），能改是 `null`；
  - 这条没转 / 转的是待入库 / 运单被删了 → `400`；别家公司 / 不存在 → `404`。（转正式后运单又被改回「待入库」这种异常：照常 `200`，`blockedReason` 说请刷新后按待入库的方式改。）
- 页面保存：先重读 converted-detail 跟打开时比（只比运单那几项和产品行号）→ `POST /admin/orders/update`（同超管「运单管理」编辑：只发改过的项；产品行带 `id`；订单那一格国内单号不跟产品行改；带 `expectedOrderUpdatedAt`）→ `POST /staff/arrival-notices/converted-refresh`。
- `POST /admin/orders/update` 多一个可选 `expectedOrderUpdatedAt`：锁住订单后核对 `updatedAt`，对不上 `409`「这票刚刚被别人改过…」什么都不改。不带 = 跟原来一样（运单管理自己的弹窗不带）。
- `POST /staff/arrival-notices/converted-refresh`（**只给超管**）：`{ id, remark?, expectedRemark? }`。锁这一行 → 订单 → 运单，把资料对齐成运单现在的样子（一样就不写）；**运单号、唛头不动**（仍归 follow-tracking-no.ts）。`remark` 不带 = 备注不动，带了空串 = 清掉；**带了 `remark` 就必须带 `expectedRemark`**（打开时看到的；不带 = 老页面 → `409`），锁里对不上 `409`。没转 / 运单被删了 → `400`。返回 `{ item }`。
- 运单管理改完卡片跟着变：`/admin/orders/update`、`/staff/orders/patch-shipment-bundle` 事务提交后调 `syncConvertedNoticesFromShipments`（只管已转正式的，一条一个短事务，失败记警告接着做下一条，不影响改单本身）。整柜管理改单不调（到货通知转出来的单不会是整柜）。
- `/staff/orders/patch-shipment-bundle` 改成**只给超管**（员工端运单管理 4-01 起只能看，原来接口漏挡，员工 `403`）。
- `POST /staff/prealerts/receive`（确认收货）：**只认客户报的、还没收货的预报单（`approvalStatus = shipped`）**，锁外锁里都核；员工建的单、到货通知转出来的单（approved）→ `400`「这张单不是客户报的待收货预报单…」（预报单页本来只列 shipped / received，原来接口漏挡，员工能拿别的单号来改资料）。

### 22.12 转正式运单时存原样（2026-10-19，老板选 B）
- 表 `arrival_notice_snapshots`（迁移 `20261019_arrival_notice_snapshots`，只加不删）：`POST /staff/arrival-notices/convert` 转**正式**时，在同一个事务里存一行（转之前那一刻的到货通知：唛头、运单号、仓库、运输方式、到仓日期、整票重量体积、备注、各款产品；`data` 是 JSON，`v: 1`）+ 谁转的、什么时候。转待入库不存；运单被删、重转再存一行。删到货通知跟着删；不挂运单外键。写了就不改。
- 列表 / 单条回包每条多 `snapshotCount`（存了几份；0 = 上线前转的或没转过正式）。老后端不回 = 当 0。
- `GET /staff/arrival-notices/snapshots?id=`（员工 / 超管；客户、代理 `403`）：没带 id `400`，别家公司 / 不存在 `404`。返回 `{ items: [{ id, convertedAt, convertedByName, data }], current }`：`items` 新的在前；`convertedByName` 只给超管（员工是 `null`）；`data` 逐字段核类型，坏的 / 认不出的格式给 `null`；`current` = 这条到货通知现在的样子（跟列表一条同形状），跟 `items` 在同一个「可重复读」事务里读，页面拿它比。

## 23. 2026-10-14 全系统审查修复（接口口径变化）

清单和核实依据：`.audit/2026-10-14/full-review/核实结果.md`；修复过程 `docs/sessions/2026-10-14-full-review-fixes.md`。
- `GET /client/wallet/ledger` 的 `remark`、`GET /client/wallet/recharges` 的 `reviewRemark`、`GET /agent/whr/plan-detail` 的 `cancelReason` / `paymentRejectReason` / `statusLogs[].remark`：员工手写的柜号抹掉（`core/client-privacy.ts` 的 `maskFreeTextForClient`，「柜号:」后抹到标点 + 本公司柜号名单 + 标准柜号样子）。
- `POST /admin/lastmile/orders`：锁后重读的运单状态不在「已到仓 / 预约派送 / 派送中 / 已签收」（`LASTMILE_DISPATCHABLE_STATUSES`）就 `409`，整车不建；已经在这张派送单里的票不查。
- `POST /client/consolidation/prealerts/update`、`POST /admin/consolidation/prealerts/force-edit`：可带 `baseProductIds: string[]`（打开编辑框那一刻的行 id）；单上有既不在它里面、也不在提交里的行 → `409`「这张预报单上有你页面上没有的货物行…请刷新」，一行不动。不带 = 老页面照旧；带了但不是字符串数组（含 null）→ `400`。
- `POST /admin/consolidation/prealerts/delete`、`force-edit`：锁后预报单已经不在 → `404`「刚刚已经被删掉了」（原来 500）。`POST /staff/consolidation/tasks/cancel` 记的原状态用锁后重读的。
- `POST /staff/orders`：`warehouseId` 只认四个仓库 id、`transportMode` 只认 sea / land、`packageUnit` 只认 box / bag，别的 `400`。`POST /client/prealerts`：`transportMode` / `packageUnit` 同样；`shipDate` 只认 `YYYY-MM-DD` 且得是真有的日子，不是文字 `400`（没传 / null / 空照旧当北京今天）。`POST /staff/prealerts/receive`：传了 `transportMode` / `packageUnit` 同样只认内部值。
- `POST /staff/prealerts/receive`：带 `domesticTrackingNoEdited: true` 时国内单号同步到运单和唯一那行产品；不带（老页面）照旧只改订单那一格。
- `GET /admin/dashboard/overview` 的 `receivedVolumeM3Today`：按整票算（订单合计优先，缺了合计父子单），当天装柜不再往下掉。
- 客服对话：整柜卡片 `ref.no` 给现在的提单号。
- 装柜单号不填柜号时自动编号按北京日期。


## 24. 封禁的客户唛头不许再挂新单（2026-10-17，老板「为什么客户账号已经封禁了，还是能加进去运单？」选 A）

规则和锁的设计：`apps/api/src/modules/core/client-ban.ts` 文件头。封禁 = `users.status` 不是 `active`（同登录口径）。
- 遇到封禁的唛头一律 `400`「账号已封禁」（老板 10-17 定的字），一张不建 / 一个字不改：
  - `POST /staff/orders`（员工 / 超管「创建订单」、两边批量导入都走这条）；
  - `POST /staff/arrival-notices/save`：新登记；修改时**换成**封禁的唛头（含原来没唛头、这次补上；已转待入库的按那张运单现在的唛头比）；
  - `POST /staff/arrival-notices/convert`：要新建一张运单的一律拦；待入库 → 正式（同一张运单）唛头没变照常转；
  - `POST /staff/fcl-containers/create`（带 `inquiryId` 从询价单转的也拦，询价单状态不动）；`POST /staff/fcl-containers/update` 唛头**换成**封禁的；
  - `POST /admin/orders/update` 唛头**换成**封禁的（页面原样带回原唛头不算换）；
  - `POST /client/prealerts`：进门时还没封、提交时已经封了的那一下，`400`「账号已被封禁」（平时封禁的客户登录检查就挡在门外）。
- 不拦（已有的单照常）：上面几条路不换唛头的修改、`/staff/prealerts/receive`、装柜 / 派送 / 签收 / 删单、整柜询价、集货。
- 排队（`core/client-ban.ts` 文件头）：挂单的事务在各自锁序最后拿 `pg_advisory_xact_lock_shared(83070, hashtext(公司:唛头))`（共享档，挂单之间不互等）再读状态。`POST /admin/users/toggle-ban` 改成事务：先用 `pg_try_advisory_xact_lock` **只试不排队**地拿独占档（拿不到隔 0.1 秒再试，最多 10 秒），拿到再 `lock_timeout 1s` 锁客户行、写 status、提交 —— 正在挂单的都提交了才生效，封禁生效以后不会再冒出新单；封禁从不在锁队列里排着、试锁期间也不锁客户行，后来的挂单最多等它拿着独占的那 1 秒，同一客户存地址 / 发消息不受影响。试不到、客户行 1 秒等不到、事务到点，都回 `409`「刚好有同事正在给这个客户建单 / 改单，这次没改成，过几秒再点一次」（翻成什么照旧按进门时读到的定）。
- `GET /staff/clients` 每项多 `status`（名单照旧全给）。员工页整页、到货通知页加订 `accounts` 推送，收到重拉客户名单；超管「创建订单」改用页面上的 `clientList`（`/admin/users?role=client`，本来就带 status、跟推送刷新）。

## 25. 2026-10-18 全系统审查修复（老板选 B，接口口径变化）

清单：`.audit/2026-10-18/full-review/核实结果.md` 第一档 + 第二档第 6 条。只加不改，老页面照旧能用。
- `GET /admin/orders`、`GET /staff/shipments` 每项多 `orderUpdatedAt`：**订单**的 updatedAt（原来那个 `updatedAt` 是运单的）。改单时带回来核对用。
- `POST /admin/orders/update`：`expectedOrderUpdatedAt` 10-16 起就有（到货通知改已转正式那条带）；10-18 起「运单管理」改单弹窗**每次保存都带**（审查第 2 轮：只在改产品行时带的话，只改备注那次存完基线换成新版本，旧产品行就配上了新版本，下次改产品行会漏拦），锁住订单后跟订单现在的 updatedAt 比，对不上 `409`「这票刚刚被别人改过……请关掉重新打开，看最新的再改」、什么都不写。不带（老页面）照旧不核对。返回的 `updatedAt` 现在等于库里订单的 updatedAt（同一次请求里第二次写订单货型也用同一个时刻），页面拿它当新版本接着存。
- `POST /staff/orders/patch-shipment-bundle`（超管在员工页「保存订单信息」）：新增可选 `expectedOrderUpdatedAt`，锁住订单后核对，对不上 `409`「这票刚刚被别人改过（「运单管理」或别的页面），本次修改都没有保存。请关掉重新打开，看最新的再改」、什么都不写；不传（上线那一刻开着的老页面）照旧。返回的 `updatedAt` 等于库里订单的。
- 导出 / 代理端列表的「国内单号」口径（前端，`packages/shared-types/product-names.ts` 的 `domesticNosLabel`）：分了产品行的按产品行的号（sortOrder、去重、「、」隔开，没号的行是「货拉拉」），整票上另有真单号且产品行里没有的补在最后；没产品行用整票号。
- `POST /client/prealerts`：新增可选 `requestId`（字母数字和「-」，16～64 位，不对 `400`）。客户批量下单每一行上传解析时给一个、重试不变；服务器拿它当订单 id（`o_req_<编号>`），已经建过就回第一次的结果（多一个 `alreadyCreated: true`）、不再建，两个同编号同时进来后到的撞主键也按已建好回；编号是别的客户的 `409`。不带（单张下单、老页面）照旧每次新建。批量那一行请求前端加了 30 秒超时（有编号才加）。

## 26. 对接海外仓财务系统（2026-11-04，第 1 轮）

老板原话：「物流系统要对接运单状态，只要运单就行了，集货的不要……登陆一次账号后就可以一直看到物流系统的运单状态了」。约定原文在财务仓库 `docs/物流运单对接修改清单.md` 第五节。代码 `apps/api/src/modules/finance-link/`，授权页 `apps/web/src/app/login/authorize/page.tsx`。

**配置**：`FINANCE_LINK_ENABLED`（只认 `true`，默认关）、`FINANCE_LINK_SECRET`（财务 `LOGISTICS_LINK_SECRET` 同一个值，门槛同拆派仓 `isSafeSecret`）、`FINANCE_LINK_RETURN_URL`（生产只认 https，不许带 `?` `#`）。不合格按关闭处理，不让进程退出。

**财务后端调的 5 条**（带 `Authorization: Bearer <FINANCE_LINK_SECRET>`；这 5 条精确路径不跑登录解析，拆派仓那 3 条是另一组，各自放行）。成功回裸 JSON：

| 接口 | 另带 | 请求 | 成功 |
|---|---|---|---|
| `POST /integrations/finance/v1/link-requests` | | `{ warehouseRef, warehouseName }` | 201 `{ requestId, authorizeUrl, expiresAt }`（10 分钟过期） |
| `POST /integrations/finance/v1/link-tokens` | | `{ requestId, code }` | 200 `{ token, authorizationId, account: { account, name, role } }`，token 只回这一次 |
| `POST /integrations/finance/v1/link-tokens/revoke` | `X-Link-Token` | | 200 `{ ok: true }`，重复也 200；没带 `X-Link-Token` 400 |
| `GET /integrations/finance/v1/waybills` | `X-Link-Token` | `page, pageSize（上限 100）, trackingNo, keyword, clientId, statusGroup`（筛选规则沿用 `/agent/shipments`，不接到仓日期，也不接仓库 —— 见第 30 节）、`orderMonth`（2026-11-07 加，见下） | 200 `{ account: { account, role }, page, pageSize, total, clients, items }` |
| `GET /integrations/finance/v1/waybills/track` | `X-Link-Token` | `trackingNo` | 200 `{ trackingNo, currentStatus, statusZh, logs, children }` |

**名字（2026-11-04 老板选全部填唛头）**：`account.name`、`clients[].name`、`clientName` 字段名沿用约定，值一律是唛头，客户名字不出物流系统。

`items` 每一行：`trackingNo`（没有运单的订单是 null）、`clientId`、`clientName`（只有代理账号有，值是唛头）、`productNames`、`packageCount`、`packageUnit`、`weightKg`、`volumeM3`、`totalWeightKg`、`totalVolumeM3`、`transportMode`、`domesticTrackingNo`（同代理端列表：一票多款用「、」拼起来，产品行没填号的显示「货拉拉」；没有产品行又没整票号才是 null）、`currentStatus`、`statusZh`、`partialAhead`（状态码，同 `currentStatus` 那一套；没有是 null）、`statusGroup`、`updatedAt`。`clients` 只有代理账号有内容：`[{ clientId, name }]`（`name` 是唛头）。

**2026-11-07 代理利润第 1 轮多给的**（财务系统拿去算代理利润；价格全在财务系统，这边照旧不给任何金额。老字段的名字和值一个不变，老版本财务系统会忽略新字段）：

- `orderedAt`：订单的 `createdAt`，ISO、UTC，例 `"2026-11-07T03:15:00.000Z"`。
- `cargoType`：整票货型，只会是 `normal` / `inspection` / `sensitive` / `special`；库里是别的值给 `null`，不当普货。
- `estimated`：`approvalStatus` 是 `shipped`（客户报的预报单、仓库还没确认收货）给 `true`，别的给 `false`。方数谁填的：客户预报单是客户报的（按产品行尺寸算，算不出来时用客户手填的整票方数），仓库确认收货时员工可以改成量出来的数（弹窗里预先填着客户报的数，员工不改就还是客户报的）；员工建单、到货通知转出来的运单是员工在仓库填的，`estimated` 都是 `false`。`estimated` 只看审核状态，不记方数到底是谁填的：确认收货时员工没改方数，`estimated` 也是 `false`（方数仍是客户报的）；反过来，还没确认收货的预报单被超管在运单编辑里改了方数，仍是 `true`。
- `products`：按 `sortOrder` 排，每项只有 `{ cargoType, declaredVolumeM3 }`。`cargoType` 同上；`declaredVolumeM3` = 长 × 宽 × 高 × 件数 ÷ 1,000,000（跟建单算整票方数同一个公式），保留 6 位小数（按十进制精确算、四舍五入，正好半立方厘米的进位），四样里有一样没填或不大于 0 给 `null`。没有产品行的老单是 `[]`。这个数只用来按客户报的比例分整票方数；整票方数用 `totalVolumeM3`（落库 3 位小数），各行加起来不一定正好等于它，别拿各行加总当整票。确认收货不改产品行的长宽高和货型（员工在收货弹窗改货型只改整票那一格）；只有一个产品行时，员工改的箱数会同步到那一行，这一行的方数跟着变。

**下单月份 `orderMonth`**（2026-11-07 加）：只认 `YYYY-MM`（年 2020～2100、月 01～12）。没传或空串不筛；别的写法（`2026-99-99`、`2026-13`、`2026-1`、`26-11`、`abc`、带空格、全角数字）400 `BAD_REQUEST`「下单月份格式不对，请写成 2026-11 这种格式」。按**泰国时间（UTC+7）**筛订单的 `createdAt`：`2026-11` = `2026-10-31T17:00:00.000Z`（含）到 `2026-11-30T17:00:00.000Z`（不含），`2026-12` 结束是 `2026-12-31T17:00:00.000Z`。先按上面那几个筛选拿到范围内的订单，再按月份筛，顺序不变；`total` 和分页都按筛完的算。同一个参数传两次，按最后一个算（整个后台读网址参数都这样）。不复用代理端的 `dateFrom` / `dateTo`（那组筛的是到仓日期）。规则在 `modules/finance-link/order-month.ts`。

`logs` 每一条：`{ at, status, statusZh, remark, nextStop }`，父单 = 自己 + 同一张订单的全部子单、按时间排；备注和下一站都抹柜号（含手写的「柜号：XXX」）和系统拼的「管理员」。`children` 每一条：`{ trackingNo, currentStatus, statusZh }`。不在范围、不存在、没审过、整柜、集货都回同一个 404。

一律不给：柜号（`batchNo`、`containerNo`）、金额（`receivableAmountCny`）、收件人姓名电话地址、员工和操作人、内部备注、内部 id、订单号、客户名字。

**授权页用的 2 条**（用户浏览器调，不带登录令牌、不签登录令牌）：

- `GET /auth/finance-link/request?request=<requestId>`：200 `{ warehouseName, expired }`。仓名只从数据库取；不存在、过期、已授权过都是 `{ warehouseName: null, expired: true }`。
- `POST /auth/finance-link/authorize`，请求 `{ requestId, account, password }`：200 `{ redirectUrl: "<FINANCE_LINK_RETURN_URL>#request=...&code=..." }`。`code` 一次性、5 分钟过期、数据库只存哈希。限流、失败计数、失败提示跟 `/auth/login` 同一份（键也一样，两边加起来算）。员工和管理员 403「这个账号不能授权」。链接失效 400 `LINK_REQUEST_INVALID`。

**错误码**（`code`、`reason` 在最外层）：

| 情况 | 返回 |
|---|---|
| 总开关没开或配置不合格（7 条都是） | 503 `LINK_DISABLED` |
| 对接密钥不对 | 401 `LINK_SECRET_INVALID` |
| 授权无效 | 401 `LINK_REVOKED`，`reason`：`PASSWORD_CHANGED` / `ACCOUNT_DISABLED` / `ROLE_CHANGED` / `REVOKED` |
| 一次性码用过、过期、登录后改过密码 / 角色 / 公司、账号被封 | 400 `LINK_CODE_INVALID` |
| 参数不对 | 400 `BAD_REQUEST` |
| 运单不在范围 | 404 `NOT_FOUND` |

每次查运单都按账号现在的状态核对：封禁 → 角色 → 密码，不对就把这条授权写成已撤销（解封、改回去也不恢复，要重新授权）。同一个账号 + 同一个 `warehouseRef` 再次授权：撤销旧的，发新的。

**财务那边要知道的**：`LOGISTICS_API_BASE` 填 `https://xianlianth.com`（填 `https://api.xianlianth.com` 也行，授权页地址都指回主域名）。换物流的 `AUTH_SECRET` 时全部授权会变成 `PASSWORD_CHANGED`，要重新授权。

### 26.2 代理申请（2026-11-08，老板原话：「财务提交，物流审批」）

别的海外仓想当湘泰的代理：在海外仓财务系统里提交申请，财务后端调下面两条交给物流；物流超管在「代理管理 → 代理申请」通过（当场开代理号）或驳回。老板 2026-11-08 定的：

1. 已经是普通客户的，**另开一个代理号**，原来的客户号不动（不做「客户改代理」）。
2. 密码由超管审批时设好，**线下告诉对方**（不做自助设密码页）。
3. 通过以后，对方要在海外仓财务系统用新代理号**授权登录一次**才绑上（不自动绑定，26 节授权流程一行不改）。

代码：`apps/api/src/modules/finance-link/agent-applications.ts`（两条接口）、`agent-application-views.ts`（字段规则、返回格式）；超管那三条在 `apps/api/src/modules/agents/application-routes.ts`；表 `agent_applications`（迁移 `20261108_agent_applications`）。

**认证、开关、外层格式跟本节上面完全一样**：带 `Authorization: Bearer <FINANCE_LINK_SECRET>`；开关没开 / 配置不合格 503 `LINK_DISABLED`；密钥不对 401 `LINK_SECRET_INVALID`。路径 `/integrations/finance/v1/agent-applications` 加进了 `FINANCE_LINK_PATHS`（精确路径，不跑登录解析）。成功回裸 JSON；出错是 `{ code, message, ... }`，`requestId`、`timestamp` 照旧。

**申请算哪家公司**：这两条没有登录用户。拆派仓用环境变量 `CHAIPAI_COMPANY_ID` 指定公司，这一轮不加环境变量 —— 取「有正常超管账号的那家公司」，**只认正好一家**，而且要跟表里**已经收进来的申请**是同一家；没有、不止一家、跟已有申请对不上，都 503 `AGENT_APPLY_UNAVAILABLE`「物流系统现在收不了代理申请，请联系湘泰」，不猜、不悄悄改记到别家。交申请时「定公司 → 核对 → 写进去」在一个事务里排队做完。（2026-11-08 线上只读核过：只有一家公司。）

#### POST /integrations/finance/v1/agent-applications（交申请）

```json
{
  "warehouseId": 12,
  "warehouseName": "曼谷 A 仓",
  "submittedBy": "张三",
  "agentName": "曼谷 A 仓",
  "contactName": "李四",
  "contactPhone": "0812345678",
  "loginId": "bkk-a",
  "remark": "可以不传"
}
```

| 字段 | 规则 | 不对时的提示（400 `BAD_REQUEST`） |
|---|---|---|
| `warehouseId` | 海外仓财务系统的仓 id，JSON 数字，正整数 1～2147483647（字符串 `"12"` 不认） | 「请填仓库编号」/「仓库编号要是正整数」 |
| `warehouseName` | 1～100 字 | 「请填仓名」/「仓名太长了（最多 100 个字）」 |
| `submittedBy` | 1～100 字 | 「请填提交人」/「提交人太长了（最多 100 个字）」 |
| `agentName` | 1～50 字（跟开代理同一上限） | 「请填代理名字」/「代理名字太长了（最多 50 个字）」 |
| `contactName` | 1～50 字 | 「请填联系人」/「联系人太长了（最多 50 个字）」 |
| `contactPhone` | 1～40 字 | 「请填联系电话」/「联系电话太长了（最多 40 个字）」 |
| `loginId` | 想用的代理登录账号，跟开代理同一规则：字母、数字和 `_ . @ -`，3～40 位 | 「请填登录账号」/「登录账号只能用字母、数字和 _ . @ -，3 到 40 位」 |
| `remark` | 选填，0～500 字；不传、`null`、只有空格都存成 `null` | 「备注太长了（最多 500 个字）」 |

- 文字一律先去掉控制字符、再去首尾空格，然后量长度（长度按 JavaScript 字符串长度算）。不是字符串的回「xx要是文字」。
- 多传不认识的字段回 400「不认识的字段：xxx」；请求体不是 JSON 对象回 400。
- **不检查登录账号有没有被占用**（不然能拿这个接口试探物流有哪些账号）。撞了由超管审批时换一个，实际开出来的账号看 `approvedLoginId`。
- 这个仓已经有一张在审的：409 `APPLICATION_PENDING`「这个仓已经有一张在审的申请」。数据库唯一约束兜底，两个请求同时交只留一张。通过或驳回之后这个仓可以再交。

成功 201：

```json
{
  "application": {
    "id": "cmw8...",
    "status": "pending",
    "agentName": "曼谷 A 仓",
    "contactName": "李四",
    "contactPhone": "0812345678",
    "loginId": "bkk-a",
    "remark": "可以不传",
    "submittedBy": "张三",
    "createdAt": "2026-11-08T09:00:00.000Z",
    "reviewedAt": null,
    "rejectReason": null,
    "approvedLoginId": null
  }
}
```

#### GET /integrations/finance/v1/agent-applications?warehouseId=12（按仓查）

- `warehouseId` 只认十进制正整数（不带正负号、小数点、空格、前导 0，最大 2147483647），不带或乱写 400「请带上仓库编号 warehouseId」/「仓库编号要是正整数」。
- 只给这个仓的，新的在前（按提交时间），**最多 20 张**。没交过的仓 200 `{ "items": [] }`。

成功 200：`{ "items": [ <申请>, ... ] }`。

#### 「申请」的字段（就这 12 个，一个不多）

| 字段 | 说明 |
|---|---|
| `id` | 申请编号 |
| `status` | `pending`（在审）/ `approved`（已通过）/ `rejected`（已驳回） |
| `agentName`、`contactName`、`contactPhone`、`remark`、`submittedBy` | 交的时候填的（已去空格、控制字符） |
| `loginId` | 申请时想用的登录账号 |
| `createdAt` | 提交时间，ISO、UTC |
| `reviewedAt` | 处理时间，ISO、UTC；没处理是 `null` |
| `rejectReason` | 驳回原因（超管写的，1～200 字）；不是驳回是 `null` |
| `approvedLoginId` | 真正开出来的代理登录账号，可能跟 `loginId` 不一样；没通过是 `null` |

**不给**：代理价、密码或哈希、审批人、代理 id、公司、仓号、在审标记、别的仓的申请。

#### 错误码一览

| 情况 | 返回 |
|---|---|
| 开关没开或配置不合格 | 503 `LINK_DISABLED` |
| 对接密钥不对 / 没带 | 401 `LINK_SECRET_INVALID` |
| 物流认不出该算哪家公司（没有或不止一家有正常超管，或跟已有申请的公司对不上） | 503 `AGENT_APPLY_UNAVAILABLE` |
| 字段不对、多传字段、仓号乱写 | 400 `BAD_REQUEST`（`message` 是中文提示） |
| 这个仓已经有在审的 | 409 `APPLICATION_PENDING` |

#### 物流超管那边（只给物流自己的页面用，财务不用调）

`GET /admin/agents/applications/list?status=pending|approved|rejected|all`、`POST /admin/agents/applications/approve`（`applicationId` + 跟 `/admin/agents/create` 完全一样的字段和校验）、`POST /admin/agents/applications/reject`（`applicationId` + `reason` 1～200 字）。只给超管（员工、客户、代理 403），按公司过滤。通过时「申请改成已通过 + 建代理和代理登录号 + 记下开出来的账号」在同一个事务里，任何一步失败全部回滚（申请还是在审、不留代理和登录号、logo 删掉）；已经处理过的再通过 / 驳回 409「这张申请已经处理过了」。`/admin/agents/create` 的行为没变。

## 27. 给财务系统2 的只读接口（2026-11-19，第 7 期物流这一边）

约定原文在财务系统2 项目 `docs/物流系统接口约定.md`（第二版）；本仓库的核对、差异、上线步骤见 `docs/finance2-对接-核对.md`，真跑出来的样例 `docs/finance2-接口样例.json`。

**配置**：`FINANCE2_COMPANY_ID`（只给这一家的单）、`FINANCE2_API_KEY_SHA256`（密钥的 sha256 指纹，不是密钥本身）、`FINANCE2_API_KEY_SHA256_PREV`（换密钥期间上一把的指纹）。没配齐一律 503 `{error:"disabled"}`。

**认证**：`Authorization: Bearer <密钥>`，只比指纹、定长比较、新旧两把都认；不对 401 `{error:"unauthorized"}`。这几条路径不跑登录解析（`finance2/paths.ts` 的精确路径 + `/waybills/<运单号>`）。

**接口**（GET，只读，查库在数据库只读事务里；响应不包 `{code,data}`，照约定是 `{serverTime, items, nextCursor, hasMore}` / `{serverTime, item}`，出错 `{serverTime, error, message}`）：
- `/integrations/finance2/v1/waybills/changes?since=<带时区>&cursor=&limit=`（默认 200、最大 500）
- `/integrations/finance2/v1/waybills/<运单号>`（子运单号返回母运单那一票；删掉的给删除记录；没有过的 404）
- `/integrations/finance2/v1/waybills/numbers?createdFrom=&createdTo=&cursor=&limit=`
- `/integrations/finance2/v1/customers?cursor=&limit=`
- `/integrations/finance2/v1/customers/agent-changes?since=&cursor=&limit=`（约定以外多给：客户换代理记录）
- `/integrations/finance2/v1/agents`

**「改过」怎么来的**：迁移 `20261119_finance2_readonly_api` 的触发器往 `finance2_waybill_changes` 记（订单 / 运单 / 产品行 / 装柜明细 / 轨迹 / 柜子有关的列一变就记，记失败不影响原操作），业务代码一行没改。原来给海外仓财务系统的 `/integrations/finance/v1/…` 不变。

## 28. 货型从「一票一个」改回「每条产品行各选各的」（2026-11-26，老板「一票只有一个货型的改回去吧」）

11-24 上线的「一票只有一个货型」（8ee373f）撤回：运单、到货通知、整柜都回到每条产品行 / 每款 / 清单每一行各选各的货型，整票记最严的（跟 11-24 之前一样）。为了不让上线那一刻还开着 11-24～11-26 那版页面的人把同事分开选的货型又改成同一种，三个写接口各加了一道「老页面碰上混着几种货型的数据就不让存、叫他刷新」：

- `POST /admin/orders/update`：见 18.3（现在的页面带 `cargoPerRow: true`；没带的，发来的每条产品行都明写着货型且全是同一种、或没发产品行只发整票 `cargoType`，而库里不止一种 → 拦）。
- `POST /staff/arrival-notices/save`（改已有的那条，带 `id`）：现在的页面请求里带 `cargoPerRow: true`。**没带**这一项、库里这条通知几款的货型不止一种、而这次发来的各款货型不超过一种 → `400`「这个页面不是最新的…请刷新页面后再改」，什么都不写；排在 `base` 比对之前。没带但各款还是各发各的、或库里本来就一种的，照常存。新登记（不带 `id`）不看这一项。只发平铺四项的更老页面照旧走 22.10 那套。
- `POST /staff/fcl-containers/update`：现在的页面请求里带 `cargoPerRow: true`。**没带**这一项、库里这个整柜清单的货型不止一种、而这次发来的清单货型不超过一种 → `400`「这个页面不是最新的…请刷新页面后再改」，这个整柜的订单 / 运单 / 产品行都不写（改了提单号时，事务前那一步「到货通知跟号修复」照旧会跑，同 18.3）；排在版本号（`expectUpdatedAt`）核对之后。新建整柜不看这一项。
- 直接调这三个接口、要把混着的货型特意改成同一种的，也得带 `cargoPerRow: true`（只有布尔 `true` 算，`"true"` / `1` 不算）。
- 这三道拦截的「库里不止一种」都按产品行原样数（不把认不出来的老货型值当普货）。
- 有意的取舍：11-24 之前就开着的页面也不带 `cargoPerRow`，它要是特意把混着的几款 / 几行改成同一种，也会被拦、提示刷新（刷新后照常能改）；各发各的不受影响。后端分不出这种页面和 11-24～11-26 那版，放宽就等于把那版的覆盖路重新打开。
- 三个接口的标记是同一个名字、同一个意思：`cargoPerRow: true` = 「这个页面是逐行选货型的」。直接调接口想把混着的特意统一成一种，三个接口都要带它。
- 员工批量导入：11-24～11-26 下载的模板「填写说明」里写着「空着的跟着填了的那行」，现在空着 = 普货。页面读表格时认出这份旧模板（随便哪张工作表里有这句话，不看表名）就整份不读、提示重新下载模板；这是前端的事，接口没变。认不出来的：把说明那张表整张删了、把那句话删了或改写了、或另存成只有明细的文件。

## 29. 财务系统2 客户余额（2026-11-27，财务系统2 ADR 0191；这一组会动客户的钱）

约定原文在财务系统2 项目 `docs/物流系统接口约定.md` 第 12 节（格式、出错见同一份的 1.1～1.3）。老板 11-27 定：客户的余额只有一本账，就是集货余额那一本（`client_wallet_accounts` + `consolidation_balance_ledger`）。财务系统2 的账单发给客户时来扣（扣完为止），作废时来退；另外来读余额和流水。代码在 `apps/api/src/modules/finance2-balance/`（跟第 27 节那组只读接口分开放），动钱的两个函数在 `wallet/consolidation-balance.ts`（`chargeBillUpTo` / `refundBillCharge`）。集货付款、撤销、退款、充值审核一行没改。

**配置**：`FINANCE2_BALANCE_ENABLED`（只认 `true`，默认关）、`FINANCE2_COMPANY_ID`（跟第 27 节同一个）、`FINANCE2_BALANCE_KEY_SHA256`（密钥的 sha256 指纹，**单独一把**，跟第 27 节那把一样就按没配齐）、`FINANCE2_BALANCE_KEY_SHA256_PREV`（换密钥期间上一把）。关着 / 没配齐：四个接口一律 `503 {serverTime, error:"disabled", message}`（先看开关再看密钥）。

**认证**：`Authorization: Bearer <密钥>`，只比指纹、定长比较、新旧两把都认；不对 / 没带 `401 {error:"unauthorized"}`。这四条精确路径不跑登录解析（`finance2-balance/paths.ts`），不按 `/integrations/` 前缀整段放。

**外壳**：不包 `{code,data}`，照约定是裸 JSON、每个响应带 `serverTime`（带 Z）；出错 `{serverTime, error, message}`（约定写的是 `{error, serverTime}`，多给一个中文 `message`，跟第 27 节一样）。金额一律两位小数的字符串（`"530.00"`、`"-120.00"`），时间带 Z，能空的给 `null`。没接住的异常走 server.ts 的 500（`{code:"INTERNAL_ERROR",…}`），财务按 5xx 原样重发。

**客户**：`customerMark` = `users.id`，必须是 `FINANCE2_COMPANY_ID` 这家的 `role=client`（封禁的也算）；别的当不认识。

### 29.1 `GET /integrations/finance2-balance/v1/balances?marks=a,b,c`
- `marks` 逗号分隔，最多 200 个；没带、空、有空的一段、某个唛头超过 128 个字 / 带控制字符 / 首尾空白 → `400 bad_request`。
- 回 `{serverTime, items:[{customerMark, balance, updatedAt}]}`：按传进来的顺序、重复的只给一次；不认识的不出现；从没有过钱包行的 `balance:"0.00", updatedAt:null`；余额可以是负数。

### 29.2 `POST /integrations/finance2-balance/v1/charges`（扣完为止）
- 请求 `{requestId, customerMark, billNo, billKind:"bulk"|"fcl", maxAmount}`。`requestId` 1～64 位字母数字 `-` `_`；`billNo` 1～64 个字、无控制字符、无首尾空白；`maxAmount` 大于 0 的两位小数字符串（整数部分最多 12 位）。多带的字段不管。格式不对 `400 bad_request`。
- 实扣 = min(`maxAmount`, max(余额, 0))。实扣大于 0：改余额、写一笔流水 `type=bill_charge`、金额为负、`ref_type=finance2_charge`、`ref_id=requestId`、`ref_no=billNo`、操作人空。余额 0 / 负数 / 从没有过钱包行：扣 0、不写流水、不建钱包行，编号照记。
- 回 `{serverTime, requestId, customerMark, charged, balanceAfter, ledgerId, duplicate}`（一分没扣 `ledgerId:null`）。
- 不认识的客户 `404 unknown_customer`（什么都不记）。

### 29.3 `POST /integrations/finance2-balance/v1/refunds`
- 请求 `{requestId, chargeRequestId, amount, reason:"billVoided"|"receiptVoided"|"overCharged"}`，格式同上。
- `chargeRequestId` 必须是这家公司登记过的一次**扣款**，否则 `404 unknown_charge`。客户、账单号以那次扣款为准。
- 锁住钱包后按流水重算「这次扣款还能退多少」= −（`ref_type=finance2_charge`、`ref_id=chargeRequestId` 的流水加总）；要退的超了 `409 over_refund`，一分不动、编号不记。没超：加回余额、写一笔 `type=bill_refund`、金额为正、挂在原来那次扣款的编号上、`ref_no` 是那张账单号。
- 回 `{serverTime, requestId, chargeRequestId, refunded, balanceAfter, ledgerId, duplicate}`。

### 29.4 同一个请求编号（两个写接口共用一套编号，表 `finance2_balance_requests`，主键 = 编号）
- 同号同内容（内容 = 扣款的 客户 / 账单号 / 种类 / 上限，退回的 扣款编号 / 金额 / 原因）：不再动钱，原样回第一次的结果（`balanceAfter` 也是第一次那时候的），`duplicate:true`。
- 同号不同内容（包括拿扣款的编号来退、拿退回的编号来扣）：`409 request_conflict`，不动钱。
- 只有成功（200）的才记编号：回过 `400` / `404` / `409` 的编号没记，之后拿同一个编号发对的内容照常办。
- 做法：事务第一句拿这个编号的排队锁（咨询锁 83092 + 编号哈希）→ 锁里查登记过没有 → 没有才动钱、并在同一个事务里把编号和结果写进去；主键唯一兜底（万一两个都走到写那一步，后写的整个回滚、再按第一条回）。锁序「编号 → 钱包」，跟集货「单据 → 钱包」同向。

### 29.5 `GET /integrations/finance2-balance/v1/ledger?cursor=&limit=`
- 全公司全部类型的流水（集货付款 / 撤销退款 / 充值到账也在），从旧到新；`limit` 默认 200、1～500，别的 `400`；不带 `cursor` 从头；`cursor` 乱写 `400`。
- 回 `{serverTime, items, nextCursor, hasMore}`，`nextCursor` 一直给（这一页一条都没有就把来的那个原样给回去）。每条 11 个字段：`id, customerMark, type, amount, balanceAfter, refType, refId, refNo, remark, operatorName, createdAt`。`operatorName`：客户自己付的那笔给唛头（跟超管看记录同一条规则），系统自动的 / 财务来扣的 `null`，员工管理员照写名字。
- **不漏的做法**：流水表加了一列 `tx_id`（写这一笔的数据库事务号，库自己填 `pg_current_xact_id()`，上线前的老流水是 0）。按（`tx_id`，`created_at`，`id`）排、游标就是上一页最后一条的这三样；每一页**只给 `tx_id` 小于「这一刻还没结束的最老那个事务的号」**（`pg_snapshot_xmin(pg_current_snapshot())`）的流水。比它小的事务都已经结束、以后不会再冒出更小的号，所以「先开始写、后提交」的那笔一定排在游标后面，下一轮拉得到。代价：有写库事务一直不结束时，之后的流水先压着不给（`hasMore:false`），结束了再一起给（晚到、不漏）。「从旧到新」指的是写入事务的先后。

### 29.6 推送
- 扣 / 退真动了钱（不是重复请求、实扣大于 0）：给这一个客户推「wallet」那一类（客户开着的余额页自己刷新）；员工 / 管理员照旧收全公司的；别的客户、代理收不到。对接请求没有登录身份，server.ts 的自动推送不推，这里自己推。

### 29.7 客户余额页（`GET /client/wallet/ledger`）跟着补的
- `typeLabel` 新加：`bill_charge`「运费账单扣款」、`bill_refund`「账单作废退回」，第 2 轮要用的 `topup`「管理员充值」、`topup_reversal`「冲掉充值」、`deduction`「管理员减金额」；`source` 新加 `finance2_charge`「运费账单」。返回结构没变，前端没改。

### 29.8 管理员加 / 减 / 冲掉客户余额、按客户看流水（2026-11-27 第 2 轮）

老板：「充值的话线下转，然后管理员去加金额」「加了就算数」。代码 `apps/api/src/modules/wallet/admin-adjust-routes.ts`，钱走 `consolidation-balance.ts` 的 `adminTopup` / `adminDeduct` / `adminReverseTopup`。新表 `wallet_adjustments`（迁移 `20261127_wallet_adjustments`）：一次加 / 减一行，冲掉记在同一行的 `reversed_*`。流水关联类型 `admin_adjust`、`ref_id` = 调整单号（`adj_…`，冲掉那笔也挂原来那张单）、单号空、备注 = 管理员写的备注 / 原因、操作人 = 这个管理员。客户提交充值 → 管理员通过 / 拒绝那条路不变。

**一次性提交编号 `submitKey`**（三个写接口都必带，16～64 位字母数字 `-` `_`）：页面在弹窗打开时生成。同一个编号再来：内容一样 → 不再动钱，回第一次的结果（`duplicate: true`）；内容不一样 → `409`。做法：事务第一句拿这个编号的排队锁（咨询锁 83093 + 编号哈希）→ 锁里查办过没有 → 没办过才动钱，同一个事务里把编号写进 `submit_key` / `reverse_submit_key`（都唯一，兜底）。

- `POST /admin/wallet/adjustments/topup`（只给 admin）`{clientId, amount, remark?, proofImage?, submitKey}`：`amount` 大于 0、最多两位小数（字符串或数字，按字符串核）；`remark` ≤200 字；`proofImage` 可不传，传了只认图片 data URL（png/jpg/gif/webp/bmp）或站内 `/images/xxx`、8MB 以内（同客户充值凭证那道闸）。客户必须是本公司的客户角色，否则 404。余额是负数也能加。回 `{adjustment:{id,kind,clientId,amount,remark,hasProof,createdAt}, balanceAfter, duplicate}`。
- `POST /admin/wallet/adjustments/deduct`（只给 admin）`{clientId, amount, reason, submitKey}`：原因必填；不收水单；锁里判断，减完小于 0 → `400`「余额不够减：现在 ¥x，要减 ¥y」，一分不动、编号不记。回同上。
- `POST /admin/wallet/adjustments/reverse`（只给 admin）`{adjustmentId, clientId, reason, submitKey}`：整笔冲掉一笔**管理员充值**；原因必填；`clientId` 必须是那一笔的客户（否则 400，推送靠它只推这一个客户）；先锁住那张调整单再看冲过没有：冲过 → `409`「刚刚已经被冲掉了」；减金额那种 → `400`；没有 / 别家公司 → `404`。余额不够冲也照冲，可以成负数。回 `{adjustmentId, clientId, amount, reason, reversedAt, balanceAfter, duplicate}`。
- `GET /admin/wallet/adjustments/proof?id=`（只给 admin）：`{id, proofImage}`（列表里不带图）。
- `GET /staff/wallet/clients?keyword=&onlyNonZero=`（员工、管理员）：本公司全部客户 `{clientId, status, balance, updatedAt}`（只给唛头、不给名字；没钱包的 0 / null；按唛头模糊搜）。
  顺序（2026-11-27 第 5 轮，老板看了正式站「122 个客户满屏 ¥0.00」）在后端排：余额是负数的最前（负得多的在上）→ 余额大于 0 的（多的在上）→ 余额是 0 的；一样多的照旧按唛头。金额用 Decimal 比。
  `onlyNonZero=1` 只列余额不是 0 的（含负数）；不传或 `0` 全列；别的值 400。跟 `keyword` 能叠着用。
  回 `clients`、`total`（这次列出来的条数）、`matched`（按搜索词搜到的客户数，不受开关影响）、`positiveCount` / `negativeCount`（搜到的里面余额大于 0 / 小于 0 的个数）。
- `GET /staff/wallet/ledger?clientId=&page=&pageSize=`（员工、管理员）：这个客户的流水，新的在前、真分页（默认 50、最多 500），带 `balance`。每行 `{id,type,typeLabel,amount,balanceAfter,source,refNo,remark,operatorName?,createdAt,adjustment}`；`adjustment` = `{id,kind,canReverse,hasProof,reversed:{at,reason,byName?}|null}`（只有管理员调整的那几行有）。`operatorName` 和 `reversed.byName` 只给管理员（员工拿不到这两个字段）。

- `GET /staff/wallet/balances`（员工页「客户余额」，只列有钱包的客户）：同样负数最前 → 多的在上 → 0 的；一样多按唛头（第 5 轮）。2026-12-01 起只列**这家公司、角色是客户**的账号的钱包（封禁的照列；不是客户的账号、钱包记到别家公司的不列）。
- 口径（2026-12-01，财务页「客户余额」卡片点进去看名单）：财务页 `GET /admin/finance/summary` 的 `balanceAmount`（人民币余额加起来，负数抵减）/ `balanceClientCount`（其中大于 0 的个数）、`GET /staff/wallet/clients` 的余额、`GET /staff/wallet/balances` 的 `cny` 三处都只算**这家公司、角色是客户**的账号，人民币（`CONSOLIDATION_CURRENCY`）的数对得上。`/staff/wallet/balances` 不按币种过滤：照旧也给 `thb`、只列至少有一个钱包的客户（只有泰铢钱包的客户也会列出来，`cny` 是 0）。卡片链到 `/admin/client-balance?onlyNonZero=1`：页面一进来就勾上「只看有余额的」；从左边菜单进来不带参数、不勾。连库测试 `test:wallet-adjust-db` 的 S2 钉住三处对得上。

推送：三个写接口路径带 `/wallet/`，自动推「wallet」；请求里的 `clientId` 让它只推给这一个客户（员工、管理员照旧收全公司）。
客户余额页（`/client/wallet/ledger`）：`typeLabel` 管理员充值 / 冲掉充值 / 管理员减金额，`source`「后台调整」；认不出的类型 / 来源一律写「其他」（原来会把英文代码原样给客户）。

## 30. 代理运单按仓库分（2026-12-01，老板「代理功能好像没分仓库」→「应该是跟正式的一样」）

- `GET /agent/shipments`、`GET /agent/shipments/export-data` 多一个查询参数 `warehouseId`（国内仓 id：`wh_yiwu_01` / `wh_guangzhou_01` / `wh_dongguan_01` / `wh_shenzhen_01`）：完全相等、在后端筛（列表 `total` 是按仓筛完的真实数）；能跟 `clientId`、`statusGroup`、`trackingNo`、`keyword`、日期、导出的 `orderIds` 叠。空着或只有空格 = 不筛；认不出的值 = 查不到（200、空列表），不报错。
- 两个接口的 `items` 每一行多 `warehouseId`（订单上的仓，跟客户运单页 `/client/orders` 同一个字段；员工 / 超管列表用父运单上的仓。页面上能走到的改仓库的路都是订单和父运单一起改，线上 2026-12-01 查过 3525 张全一致；例外是只给超管的旧接口 `/staff/orders/patch-shipment-bundle` 不拦子单 id，手工拿子单 id 改仓会只改订单 + 子单，页面只传父单）。
- 两个接口的回包多 `appliedWarehouseId`（这次按哪个仓筛的，没筛是 `null`）。页面选了仓、回包里**没有这个字段**（后台还是老版本，上线出问题退回旧版时；老后台不认仓库、给的是全部仓的单）或者**值跟选的不是同一个**（审查第 3 轮加固）：列表不显示、写「请刷新页面」（附「刷新后还这样，先把仓库选回「全部仓库」」），导出不生成文件、提示刷新（`isStaleWarehouseBackend`）。页面只拿对得上当前条件的回包来比，所以比值不会误报。
- 页面：代理「运单」查询那排加「仓库」下拉（全部仓库 + 四个仓，同员工页 `ShipmentSearch`），列表在「到仓日期」前加一列「仓库」（手机上表格自动摊成一行一块，跟别的列一样），导出弹窗多「仓库」条件（「全部」+ 四个仓，同三端导出弹窗）、表里多一列「所属仓库」（列名同员工端导出）。
- 页面（2026-12-01 审查第 2 轮）：每份结果记下按哪组条件取的，屏上只放对得上当前条件的；换条件 / 翻页等结果时、没取到时不摆上一个条件的单，只显示「加载中…」或「加载失败 + 重试」（原来 `useAgentLoad` 留着上一份，换客户 / 状态时也会摆旧单）。实时推送悄悄重拉是同一组条件，照旧刷新、失败照旧显示手上的。两个「客户」下拉用最后一次取到的名下客户。行为测试 `test:agent-shipments-page-behavior`。
- 财务对接 `GET /integrations/finance/v1/waybills` **不接** `warehouseId`：它只挑 `trackingNo / clientId / statusGroup / keyword` 四个往下传（财务那边的「仓」是海外仓编号，不是这里的国内仓），`items` 也不带仓（`mapWaybillRow` 逐字段挑）。`test:finance-link-source` 的 W3b、V1 钉着。

## 31. Double H 客户界面（/m）运单按仓库分（2026-12-01，老板「Double H 那个也加上仓库」）

- `GET /client/orders` 多一个查询参数 `warehouseId`（国内仓 id）：订单上的仓、完全相等、在 where 里筛（`total` 是筛完的，跟状态 / 品名那几个「拉一页再在页里挑」不一样）；空着或只有空格 = 不筛；认不出的值 = 查不到（200、空列表）。湘泰客户端自己在页面上筛、不传它；Double H 运单列表传它。回包每行照旧有 `warehouseId`（原来就有）。
- Double H 页面：运单列表搜索框下面加「China warehouse / คลังรับสินค้าในจีน」下拉（All + 四个仓，文字是 App 里原有的），卡片第三行加仓库名（「3 boxes · Sea freight · Guangzhou warehouse」），「没有结果」时只按仓库筛空了也给「Clear filters」、清除会把仓库一起清回 All；运单详情「Shipment information」加一行「China warehouse」（取自详情页本来就查的那条运单列表记录，子单跟父单同一个订单、同一个仓）。首页搜单号、交完预报单、首页「查看全部」、从外面带单号进来，列表条件重置时仓库都回到 All。
- 旧后台兜底：页面选了仓、后台不认这个参数时，页面自己把别的仓的单挑掉（每行本来就带 `warehouseId`）；Double H 列表本来就会在挑完是空页时接着往下拉，不漏单。所以这里不需要代理那边的 `appliedWarehouseId`。
- 测试：`test:mobile-orders`（请求带仓库、挑掉别的仓、每行带仓库、页面接线、四处重置）、`test:mobile-tracking`（详情带仓库、页面一行）——Double H 自带的这两个原来没登记，这次登记进 package.json 和 ci.yml 构建组（只引 .ts，不引 react）；Double H 别的 test-mobile-* 照旧没登记。后台按仓筛由 `test:agent-portal-isolation` 连库那项钉着。

## 32. 客户查运单列表按到仓日期排（2026-12-10，老板：「今天有客户反馈查询运单的时间很乱」「把管理员的改动逻辑同步到客户端」）

- `GET /client/orders` 多一个查询参数 `sort`：`sort=arrival` 时按 **到仓日期（`shipDate`）新的在上（没填的排最后）→ 同一天后录入的在上（`createdAt` desc）→ `id` desc** 排（数据不变时翻页不重不漏）；不传或别的值照旧按录入先后（`createdAt` asc、`id` asc），回包一个字节不变。传了 `sort=arrival` 回包多 `appliedSort: "arrival"`：Double H 没见到它就当这一页作废、报加载失败让客户重试（上线那几秒新页面碰上老后台，老后台给录入先后，跟新后台的到仓日期先后拼在一起会少单）。
- 规则跟员工页「运单管理」11-23 起那个比较函数一样（`apps/web/src/modules/shipment/waybill-sort.ts` 的 `compareWaybillsByArrival`；管理员页同一套，只是没填到仓日期时退到建单日期，客户这边排最后）。线上 12-10 只读核过 70 个客户 3715 张，数据库排的跟页面比较函数一张不差。已知差别：页面去空格、只看开头 10 位，不存在的日子（2 月 31 日）/ 短写法（2026-8-7）/ 空串 / 没填当没填排最后；数据库按整串排 —— 所以这几种写法加上前后空格、带时间的，两边先后可能不一样（线上 12-10 没有这几种，只有 0226 / 0026 年份手误，两边排法一样）；管理员改单（`admin/orders/update`）原来收得进「2 月 31 日」，2026-12-11 起也拦住了（见 18.3），各条写到仓日期的路都只收真实存在的日子，这几种只可能是老数据。最后一道兜底数据库用 `id`、页面用运单号，只有到仓日期和录入时间都一样时才用得上。
- 湘泰客户网页「我的运单」不传它：拿全量后在页面上用员工页同一个比较函数（`compareWaybillsByArrival`）排；表格「物流状态」后面加「到仓日期」一列；手机宽度灰字「发货」改叫「到仓」。「导出 Excel」（重新拉全量、按弹窗条件筛）2026-12-11 起筛完也用同一个比较函数排，跟页面先后一样（老板「改到仓日期」；员工 / 管理员的导出本来就跟着各自排好的列表走）。
- Double H 运单列表传 `sort=arrival`；卡片上原来的「Last updated / อัปเดตล่าสุด」换成到中国仓的日期（`orderArrivedCN`：「Arrived at China warehouse / วันที่เข้าคลังจีน」，YYYY-MM-DD 不转时区，不存在的日子照原样，空的写「—」）。首页「最近运单」不传（它读录入顺序的最后几张）。
- 测试：`test:client-waybill-sort`（新，进 CI build 组）、`test:mobile-orders`（改）、`test-list-loading` S7（改成两种先后都要有 id 兜底）。

## 33. 装柜管理按客户导出派送单（2026-12-14，老板「要」「确认没问题就改」）

- 为什么：每个客户一份的派送单原来只有尾端派送建了派送单（WD）才能导，而尾端派送只收已到泰国仓的货（`LASTMILE_DISPATCHABLE_STATUSES`）。客服想在货到仓、派送之前先准备，只能先把柜子推到「已到仓」，客户轨迹跟着变。
- **`GET /staff/loading-manifests/customer-export-data?id=<柜 id>&clientId=<唛头>`**（员工、管理员；只认本公司的柜）：回 `LastmileExportData`，`scope: "customer"`，只有这个柜里这个客户的货。
  - 件数、重量、产品展开、已知方数同整柜清单（本柜实际装的数）。运单方数未知且装柜量为占位 0 时，客户单该票 `volumeM3: null`，整份都未知时 `totalVolumeM3: null`；实际填了 0 则保留 0。表格按地址分别合计，整页未知印空。
  - 每票收货人、电话、地址分别用本订单泰国收货信息 → 客户默认地址，电话还可退到账号电话；绝不退到客户名字。多票时客户层仅提供默认信息，不让第一票覆盖其他票；单票时客户层与本票一致。
  - 给客户签字的单：`containerId / containerNo / containerType / origin / destination / carrierInfo` 置空、`containerNos: []`（每票的也置空）。备注由 `sanitizeReceiptRemark` 按公司柜号清单遮盖，另覆盖分段空格、全角空格和「柜号：」标注；客户自己的运单号仍作为运单号展示。备注不是内部便签，不能填不应给客户看的内容。
  - 已登记的 1–3 位纯数字短号只在整条备注为该号或有柜号语境时遮盖，包括「123号柜」「柜号是123」「柜号为123、12」。长短柜号重叠时先遮完整长号；「柜号是12 3件」中的数量不拼进柜号。保留「123件」「共123柜」「电话 08 123」「123号柜台」等说明。只处理客户单，不改原备注和内部整柜清单。
  - `deliveryNo / carrierName / driverName / licensePlate / phoneNumber / deliveryDate / status` 置空，`signedCount: 0`：这时还没定，现场手写，或货到仓后在尾端派送建派送单再导正式的。
  - 只读：不改货的状态、不写轨迹、不建派送单；柜子什么状态都能导。
  - 400：`id` 或 `clientId` 没传 / 空白；`clientId` 是「未关联客户」（没挂客户的货不能按客户导）。404：柜不存在或不是本公司的（「装柜任务不存在」）；柜里没有这个客户的货（「这个柜里没有这个客户的货」）。
- `GET /staff/loading-manifests/export-data`（整柜清单）不变：查询和算数挪进共用的 `loadContainerForExport` / `buildContainerExportPayload`，新旧两版在同一批数据上输出逐字比过一样。
- 页面：装柜管理打开一个柜，「导出整柜派送清单」旁边加「按客户导出派送单」（空柜点不了），点开列出这个柜里的客户（唛头、几票、几件，按「已装运单」算；没挂唛头的那几票灰掉），每个客户「导出派送单」→ 用尾端派送「导出该客户派送单」同一个模板（`customer-receipt-template.xlsx`）生成，文件名「唛头_客户派送签收单_北京日期.xlsx」，不带柜号。后台回来的不是这个客户的客户单（`scope` 不是 customer、带柜号、客户不止一个或对不上）就报错不导。换了柜子客户列表自动收起。
- 切柜或离开页面会取消本次客户导出，切回原柜也不会下载旧文件；失败后可重新导出。
- 测试：`test:container-customer-export`（构建组，页面接线、下载函数、真模板生成、模板本身不印柜号）、`test:container-customer-export-db`（连库组，只给这个客户、抹柜号、收货人、拦截、只读、整柜清单照旧）。

## 34. 普通柜按运单强制匹配海陆运（2026-12-16）

- 员工、管理员同一规则。运单取自身的 `transportMode`，仅为空值（null）时沿用关联订单的方式。柜、货都必须为 `sea` 或 `land` 且相同，不能以缺省的海运流程代替登记值。整柜（FCL）仍走专用业务。
- **POST /staff/loading-manifests/add-shipment**：在柜、父运单锁内重读；运输方式不符或缺失返回 `409 VALIDATION_ERROR`，不创建子单、不扣件数、不写柜内关联、推进账本或轨迹。无确认放行参数。成功兼容返回 `warning: null`，原扣货校验及 `holdNotice` 不变。批量操作仍逐票提交，操作期间数据有变化时可能部分成功。
- **GET /staff/shipments**：原订单口径 `transportMode` 不变，运单有独立且不同的值时另给 `loadingTransportMode`，装柜候选优先用它。**GET /staff/loading-manifests/detail** 的 `bills[].transportMode` 返回该票有效方式。
- **POST /staff/loading-manifests/transport-mode**：变更或补标时，目标方式必须与柜内全部运单一致，原有流程校验仍生效。普通柜的两处新建及实际变更与操作人、柜号和方式的 `audit_logs` 记录同事务提交，不写客户轨迹。
- **POST /staff/loading-manifests/seal** 及 **POST /admin/containers/status** 在从 `LOADING / HOLD_LOADING / SEALED` 推进时复核柜货，包含直接跳步。旧错配允许按原规则卸柜、撤销或纠正，不批量改历史记录，不额外冻结已经在途的柜。
- **POST /admin/orders/update**、**POST /staff/orders/patch-shipment-bundle**、**POST /staff/prealerts/receive**：订单下还有已装柜的运单（含子单）时，不能单独改运输方式，整次修改回滚。方式不变的其他修改仍按原规则处理。

## 35. 普通运单客户轨迹与内部纠错分开（2026-12-16）

- **POST /staff/loading-manifests/remove-shipment** 的请求体、**DELETE /admin/containers** 的查询参数新增 `reason`。新页面卸柜或删除有货的柜必须显式选 `return`（实际退仓）或 `correction`（内部纠错），不预选；同柜两种原因先分别卸。旧调用方缺省按真实退仓处理，非法值拒绝。新页面同时带回装柜件数 `expectedPieces` 或 **GET /staff/loading-manifests/detail** 的 `cargoRevision`（整柜装载明细版本），服务端在事务里核对，不把确认套到新货上。
- 退回状态和件数仍按真实业务计算；`status_logs.internal_correction` 只控制可见性。**GET /client/shipments/track** 客户、**GET /agent/shipments/track** 外部代理及 **GET /client/orders** 的物流备注，按单独的运单升序投影，再执行原脱敏与父子合并。排除标记的纠错；旧整票纠错退仓也撤下同票紧邻的错误装柜。连续装柜和封柜合成后者时间，保留有效船期和下一站，真实退仓分隔两个批次，不跨子单。通知列表和推送候选也排除内部纠错，不追撤已送达的设备通知。
- **GET /client/shipments/track** 员工/管理员仍看原始轨迹（含 `internalCorrection`）。新发生的柜状态撤销、子单纠错删除和部分纠错卸柜在同一事务中另存父单级 `Shipment/CORRECTION` 审计。父单的 `corrections[]`（有才返回）只读展示操作时间、子单号、类型、作废轨迹或部分纠错件数，不能拿旧事件再次操作，不给客户或代理，不暴露原始审计 JSON。原撤销账本、删除与恢复权限不变。
- 客户网页轨迹弹窗和已提交的运单查询跟随 shipping 消息并定期重查；编辑筛选条件不自动提交。手机网页详情前台每 10 秒、回前台重读，更新返回列表时的卡片。未登录/无权或运单消失清旧内容；临时断网保留上次成功结果并重试。
- 部署顺序：先备份、应用 `20261218_internal_correction` 迁移，再切 API、网页。只回标 GZ8027721 已核实的那条纠错，核对记录 ID、所属运单、公司一致、时间和状态方向。不按备注、相邻时间或同柜批量推断；旧系统已删的子单不靠猜测重建。

**ADR 草稿**：纠错用业务标记而非文案匹配；对外合并仅作用于查询，原始记录保留给内部。代价是旧数据需要逐条核实，新撤销增加按票审计。术语建议：内部纠错 = 修正误录的装柜或推进，非实物退仓，不构成客户物流节点。

## 36. 客户「我的账单」（2026-12-17，财务系统2 交接包 §13 / ADR 0239）

**GET /client/finance2-bills**，无参数。湘泰网页、Double H 共用物流客户登录令牌；无登录或已登出 401，员工、管理员、代理本人 403，代理名下客户可查自己。只使用登录账号 `auth.userId`，忽略页面传来的唛头。物流按公司和客户角色核对账号，忽略大小写和首尾空白会重名时不查（含已停用账号）。

后端用现有 `FINANCE2_COMPANY_ID` 限定公司，复用代理钱包的 `FINANCE2_API_BASE` 与 `FINANCE2_HOLDS_SECRET`，与扣货开关独立。向财务发一次 `GET /integrations/logistics/v1/customer-bills?mark=…`，10 秒超时，最多 4 MiB。返回账单或空状态前再核对一次客户归属和当前登录有效性。客户响应不缓存（`private, no-store`）。物流标准成功信封中 `data` 的三种形状（类型见 `packages/shared-types/customer-bills.ts`）：

- `{state:"ok", serverTime, mark, currency, summary, bills, payments}`：按客户侧只显示唛头的约定（`test:mark-display`），财务 §13 的内部姓名 `name` 不进入物流客户响应。其余约定字段逐层投影。财务负责只给已发送且未作废的账单；物流检查唛头、格式、账单数量、单号唯一和分配归属，不自行计价、汇总或重判状态。200 空列表也保留汇总、余额和付款。上游样例见 `scripts/fixtures/finance2-bills.json`。
- `{state:"empty"}`：仅限财务 404 且不超过 8 KiB 的 JSON 正文明确写了 `error: "not_found"`。网关 HTML 404、未知错误、超长或损坏正文均为 unavailable。
- `{state:"unavailable"}`：配置不全、归属不明、回包不符、连接失败、超时或其他财务错误（包括财务 401/403）；不是欠款为零，也不让物流用户退出登录。

**对账口径**：`summary` 是人民币，`checking` 尚未计入 `paid`；`thb` 和 `thbAmount` 为财务另给的泰铢数。金额原样使用两位小数字符串。付款含代理代付、余额扣款和抵扣，不能把所有 `payments.amount` 当客户本人转账总额；核对中多付的部分也不能当作已确认余额。

**客户端**：湘泰「服务 → 我的账单」`/client/bills` 与 Double H 运费账单 `/m/bills` 共用。湘泰的账单菜单、顶栏和内容共用同一个语言选择；不改变其他菜单或 Double H 语言。明确显示仅统计已发送的账单，零欠款不代表全部费用已结清。按发出日、登记日分别倒序；只做显示排序、千位分组和筛选。减免与汇差减免分列，不合算。与物流余额、尾货清仓账单是不同业务。

**ADR 草稿**：财务是账单与到账信息的唯一来源；物流不落表、不缓存旧账、归属不确定就不返回。代价是依赖财务实时可用。每次正常取账前后各读取一次本公司客户 ID，和回包统一按 JS `trim().toLowerCase()` 查重，避免数据库排序环境导致非 ASCII 比较不一致；不跨网络持有事务。暂不新增列、索引或缓存。术语建议：「核对中」是待财务确认的登记金额，不是已到账。

## 37. 国内仓整票转出（2026-12-18，财务系统2）

**使用范围**：员工或管理员，本公司国内普通散货母单，已正式入库，尚未装柜、分票或发走。不能通过通用轨迹接口进入、退出转出状态。订单仍在，原单号和最早入库日期不变。员工与管理员从「运单管理 → 详情 → 国内仓整票转出」办理；客户查公开轨迹，不返回客户指令、接货方、新单号、凭证、内部人员或财务核对内容。

**物流接口**（均在 `/staff/origin-transfer/` 下，无缓存）：

- `GET detail?shipmentId=…` 取运单快照、当前申请、财务核对状态，凭证另取。三种 POST 必须原样带回快照中的 `shipmentId, trackingNo, clientId, packageCount, version`，后两种还需 `transferId`。状态或版本冲突返回 409，重读，不能假定未办理。
- `POST request`：`method` 为 pickup（自提）、carrier（转交其他物流）或 forward（代客转寄），另填 `reason, destination, instruction`（原因、接货方和去向、客户指令凭据）。进入 `originTransferPending`，立即停止本票装柜、改删单；实物仍在仓，库位不释放。
- `POST withdraw`：仅限实物仍在仓且未交接的待转出票。服务端向财务重新查询本次申请，只有明确许可才恢复 `inWarehouseCN`，不接受页面自报许可。交易内保留申请时间、撤回核验时间和原库位；不解除扣货。撤回后通知财务同步恢复计费，再申请必须等新回执。
- `POST complete`：`actualCount` 等于整票件数，`proof` 为 JPEG 纯 base64，解码后 ≤2 MiB；非自提须有 `carrier, externalNo`。费用已核对登记 `expensesChecked: true`，并带回当前 `hasSurcharges`。服务端重查财务、扣货与登录，再锁订单和运单复核；同一事务写交接、轨迹、审计、释放原国内库位，进入终态 `originTransferred`。没有成功提示先查单，不能自动重试、重复交货或撤回。
- `GET proof?id=…`：按本公司已完成的申请 ID 单独读取凭证，不随列表下发。

**双向对接**：沿用财务拉物流母单的只读接口、限定公司及两个方向各自的密钥。财务同步待转出后暂停本票出账；物流不直写财务库。物流调 `GET /integrations/logistics/v1/origin-transfer/check?customerMark=…&waybillNo=…`，逐项匹配唛头、单号及本次状态时间 `statusChangedAt`（UTC ISO 毫秒）。200 回包必须含 `state`（waiting / review / ready / completed）、布尔 `hasSurcharges`（有无未作废的人工附加费，无金额）和布尔 `canWithdraw`（本次能否恢复承运）。

| 财务回执 | 交接给客户或其他承运商 | 撤回并恢复待装柜 |
| --- | --- | --- |
| 未同步、错票、旧申请、旧版缺字段、回执异常、review、已完成 | 不允许 | 不允许 |
| 本次 ready、canWithdraw=false | 还须实时查扣货及核对交接资料 | 不允许 |
| 本次 ready、canWithdraw=true | 同上 | 允许，保留原库位和扣货 |

`canWithdraw=true` 与非 ready 同时出现视为异常。物流详情中的 held / unavailable 可能仅表示实时 `holds/check` 扣货、超时或结果失效，此时不许交货；若转出回执本身有效，仍可按其许可撤回，撤回不是放货。不沿用缓存、观察开关或上一次详情页的判断。两个写操作均在网络请求后重查登录，锁订单与运单核对最新申请、轨迹和版本，取得核对结果后超过 5 秒不再提交。发生冲突重新查单。

**计费**：ready 不是已收清。转出同步后，未提供的中泰运输及自动陆运加收不收；按约定已发生的人工费用仍可收、计入额度，已有垫付保留，不重复加到应收、不造付款流水。未发的原运费账单须先由财务作废重出，已发的须核对本票各项已批准减项和处理记录，不能用文字代替审批，不自动冲销。原运费已出账、有相关减项、改号关联或未决异常时，不得直接恢复装柜。先核实旧号、原账、付款人，不能为继续操作而虚假确认不是同一票。

**ADR 草稿及术语建议**：采用「国内仓待转出」（货在仓、不可装柜、须许可才能撤回）与「国内仓已转出」（实物已交接、不可撤回）两种状态，不复用取消、退回或已签收。「交接许可」和「撤回许可」分开判定；前者不能证明可以恢复计费，后者不能证明可放货。代价是申请后需等财务同步，跨系统不是一个原子事务，故操作前重新核对，操作后再检查财务已同步。先升级财务，再切物流；切换时停办转出，旧物流服务退出前不得开放。

## 38. 普通装柜报关资料（本地，未发布）

- 入口：装柜管理 → 选择普通柜 → 报关资料。仅本公司员工、管理员；不含 FCL。柜子按内部 ID 隔离，跨公司、柜已删除或目标版本不存在均不提供资料。客户和代理无权访问。
- **GET /staff/customs-sheets?id=柜ID**：返回物流原值 `source`、独立申报表 `form`、来源摘要 `sourceHash`、当前可导版本 `version`（0 表示待建档或待复核）、最新版本号 `latest`、历史摘要及本次修改。加 `version` 读指定历史快照。货物变化时，保留关联 ID 及原值都未变的票，其余票重新带入并列出 `resetBills`，旧版仍可重导。
- **GET /staff/customs-sheets/photo?id=柜ID&imageId=图ID**：按需返回本柜订单图片的 `mime` 和 `base64`。带 `version` 时只取该版本选中的留档图。列表不返回原图，不接收用户指定路径。
- **POST /staff/customs-sheets/save?id=柜ID**：提交 `{baseVersion,sourceHash,form,note,reviewed}`。服务端在事务内重读所属公司、柜货、产品行及上一版本，只追加新版本，返回更新后的资料。并发或来源过期返回 409；货物变更后须复核并填写说明。分柜多产品逐行分配，上限为产品件数，合计必须等于该票实装；本柜未装的行填 0、不导出。不按行号猜图，不修改运单、计费、派送或轨迹，不发送物流变更通知。
- 仅导出已保存版本，始终按整柜，不受列表筛选影响。直接填入员工指定 Excel 原表的脱敏空副本，不新建工作簿。按件数计算总数量、总重和体积（cm³ 转 m³）。单箱数量、单件重量、尺寸、材质、图片或日期待补时，在页面和文件名标明草稿；版本号只入文件名，不新增 O7。缺重量、尺寸不补零，货值允许留空。差异依据只留在系统，不写入清单。申报值和物流值有差异时须填依据，资料齐全不代表已向海关申报。
- 模板 `apps/web/public/templates/customs/declaration-v1.xlsx` 仅含通用表头、原有版式、明细公式和透明占位图。浏览器校验模板 SHA-256，缺失、不匹配或无法校验时停止导出，绝不回退重画。不要直接把含业务数据的源文件放入公开目录。原表保留打印区域 A1:M34、筛选范围 A1:Q34，均不会随实际行数自动扩展；要打印全部数据须自行选择范围。分组相同则沿用原合并区域和图框；行数变化时按实际分组使用原表的边框和图框，超出 44 行复制普通明细行，展开明细公式。O2:O4 保留原标签、按实际明细联动，O5 沿用月.日。
- 迁移 `20261224_customs_sheets`（原名 20261222，合主线时改名排到最后） 只新增版本表和配图表。测试：`test:customs-sheet`、`test:customs-sheet-db`。发布前另行确认存储和保留期限；未在生产执行迁移。
- **2026-12-20 接手后补**（Claude，老板「A，你接手」）：
  - 两张表的归属从 `container_id` 改成 `sheet_kind`（`container` / `preload`）+ `sheet_id`，同一套接口也能挂在预装柜清单上：上面三个接口都可以把 `?id=柜ID` 换成 `?preload=清单ID`（两个都给 400）。回包多一段 `sheet`：`{kind, no, editable, status?, containerId?, containerNo?}`。
  - 清单「预装中」才能存；确认装柜 / 取消后存版本 409（锁住清单再判断），页面直接打开最后一版只读，并指向柜子那份。确认装柜时把清单最后一版带到新柜子存成第 1 版（见 §39）。
  - 存版本撞上同时在改这张清单 / 这个柜（RepeatableRead 锁到刚被别人改过的行，PostgreSQL 40001）回 409「请重新加载后核对」，不是 500。
  - 版本列表里「谁存的」（`history[].authorName`）只给超级管理员（老板 2026-09-15：操作人只给超管看），员工的回包里整个没有这个字段；库里照记。
  - 导出文件名：柜子那份照旧「清单柜号：柜号_V版本」；清单那份还没柜号，用「预装清单：清单号_V版本」，表里柜号一格留空。

**ADR 草稿**：采用独立、追加式的申报快照而非覆盖物流字段。按公司、柜 ID、版本唯一；同柜的同一图片 ID 只归档一次，避免原图移除后无法重导。代价是额外的数据库及备份占用；删柜后不再提供历史入口，存档不会随之自动清理。术语建议：报关资料版本 = 一次保存的物流原值、申报值、配图引用、操作人、时间及说明，不是物流状态或报关回执。

## 39. 预装柜清单（2026-12-20，本地分支，未发布）

老板：「但还没柜号，没发创建柜子啊」→ 先做清单、再装柜。规则 **A**：同一票货，所有「预装中」的清单加起来不超过父单还剩的箱数，取消 / 移出就放回去。**B**：装柜管理里直接装柜不拦（被清单占着的箱数照样能装），只提醒；所以确认装柜时清单里的箱数可能不够 —— 报错、让员工调整。

- 排进清单**不改运单状态、不写轨迹**，客户看不到任何变化。只收父单；子单、整柜、待入库、转出中、已完结、海陆运对不上、已经没有剩余箱数的不收（跟装柜同一套闸）。只给员工、超管；一律按公司隔离，别家的清单当不存在（404）。
- 页面：`/staff/container-loading/preloads`（装柜管理顶上有入口）。报关资料：`/staff/container-loading/declaration?preload=清单ID`。
- **GET /staff/container-preloads?status=open|loaded|cancelled|all&q=**：最新的 500 张 + `total`；`q` 搜清单号、备注、里面的运单号。
- **POST /staff/container-preloads** `{warehouseId, transportMode: sea|land, note?}`：清单号 `YZ-YYYYMMDD-NNN`（北京日期，当天最大号 + 1，撞号重取）。
- **GET /staff/container-preloads/detail?id=**：抬头 + 每票 `{pieces, remaining, reservedOther, others[], maxPieces, weightKg, volumeM3, problem, warning}` + `totals` + `customsVersion` + `problems[]`。`problem` = 现在装不上（确认装柜会被挡）；`warning` = 跟别的清单加起来超了（先确认的先装）。重量方数按「这张放几箱 / 父单还剩几箱」分摊，跟装柜拆子单同一个算法；清单装柜 / 取消后给 null。
- **GET /staff/container-preloads/candidates?id=&q=**：后台筛好的能放的父单（海陆运、转出中都在查询里筛，最多 3000 票，超了 `truncated`），每票带还剩、别的清单占、这张已放、最多能放。页面最多画 200 行，画不下写明共几票、请搜单号 / 唛头。
- **POST /staff/container-preloads/items?id=** `{items: [{trackingNo, pieces?}]}`（一次最多 200 票）：不填箱数 = 这张最多能放的全部；已在清单里的再放 = 改箱数。每票一个事务，锁序 清单 → 订单（KEY SHARE）→ 运单（FOR UPDATE），锁后按 A 核箱数；逐票回 `{ok, pieces, updated, message}`，不悄悄跳过。
- **POST …/items/remove?id=** `{itemId}`、**POST …/note?id=** `{note}`、**POST …/cancel?id=**：只有「预装中」能改（锁住清单再判断，否则 409）。
- **POST /staff/container-preloads/confirm?id=** `{containerNo, carrierInfo?, expectedItems?: [{id, pieces}]}`：`expectedItems` = 员工点确认时屏幕上的清单，锁住清单后跟现在的比，对不上 409「刚刚被改过，请刷新看一眼」（页面一律带）。先在事务外把装不上的票全部核一遍、一次列全（409，一票不装）；再一个事务（等连接最多 3 秒、事务最多 35 秒，事务开头设数据库自己的等锁上限 5 秒、单句上限 10 秒 —— Prisma 的时限打断不了正在等锁的那一句；线上 nginx 没设超时、默认 60 秒断开，加上超时后的回查最坏约 50.5 秒，在它之前回话。等锁超时说「刚好有人在改，本次没装」、单句超时说「有一步 10 秒没跑完，已撤回」；等不到连接 / 事务没开始的直接说「系统正忙，没开始装」；事务时限 P2028 等半秒再回查清单（最多等 2 秒）：已装好就说「其实已经装好了，柜号 X」，已取消就说取消了，还是预装中就说「按说已撤回，请刷新看状态」）：锁清单 → 建柜（`createLoadingContainer`，跟装柜管理新建同一段）→ 这一批订单按号 KEY SHARE、运单走 `lockShipmentsChildrenFirst` → 一票一票走装柜那一段（`loadShipmentIntoContainer`：拆子单、扣父单、补轨迹、推进账本、扣货名单都是原来那套）→ 把清单上最后一版报关资料带到柜子 → 清单标「已装柜」。任何一票装不上整个撤掉，柜子也不留。回 `{containerId, containerNo, bills, partial, customs: {carried, version, fromVersion, reset[]}}`。
- 报关资料带过去：只带「同一票、同样的货」（唛头、件数、产品行、可选的图都一样）的申报值；单号没改过的换成柜里这一票的单号；配图留档原样抄过去。**柜子的第 1 版只存带得过来的那几票**（来源也只记这几票，整份过存版本的校验）；带不过来的不硬塞（多款产品只装一部分的票原值起出来是 0 件，过不了校验），员工打开柜子的报关资料时走「货有变化、请核对」：带过来的原样保留，没带过来的列出来、核对后存第 2 版。一票都带不过来就不存。只存了一部分票的那一版在快照里记 `omitted`（缺哪几票），当历史版本看时提示、不许导出（导出会悄悄少几票）；缺的票后来不在柜里了、柜里的货跟这一版一模一样时，当「当前资料」看就是完整的，不再标缺票。配图留档每批 5 张抄（一句插太多原图会撞单句上限）。
- **B 的提醒**：`POST /staff/loading-manifests/add-shipment` 回包的 `warning`（原来恒为 null）现在带预装清单提醒：「X：这票货在预装清单 … 里一共排了 N 箱，现在只剩 M 箱，那张清单确认装柜时会不够，记得去调整」或「…也排在预装清单 … 里（现在还剩 M 箱，够）」。装柜成功后只读查，出错不影响装柜。装柜管理页把它留在页面上。
- 谁建的 / 谁确认、取消的（`createdByName` / `closedByName`）只给超管，员工的回包里整个没有。
- 迁移 `20261225_container_preloads`：两张新表 `container_preloads`（15 列）、`container_preload_items`（7 列）；柜子删了清单的 `container_id` 置空，运单删了清单行跟着删。
- 测试：`test:container-preloads`（不连库 17 项）、`test:container-preloads-db`（真库 22 项，含等锁有头、含并发抢同一票、两张清单同几票货反着排同时确认不等死、同一柜号同时确认、锁里才发现的问题整个撤掉、带不过来的票、保存撞并发、清单内容对不上、陆运候选）。

## 40. 录入「数不太正常」提醒（2026-12-22 老板定，本地分支 `liuyujiang2005-spec/data-sanity`，未发布）

起因：YW0001826 把 5 托录成 500 箱 → 456.5 方、100 万公斤，财务算出运费 ¥365,200。数和说法只有一份：`packages/shared-types/waybill-sanity.ts`（**跟财务系统2 那边的检查同一套数，改要两边一起改**）。

- 规则（超出就提醒，**不拦死**）：整票 > 60 方；每方（整票重量 ÷ 整票方数）> 1,500 或 < 20 公斤；单件（产品行单件重；没有就整票 ÷ 件数）> 3,000 公斤；一个柜装进去的方数合计 > 85 方（柜型一栏不可信，不分柜型）。
- 管的接口：`POST /staff/orders`、`/admin/orders/update`、`/client/prealerts`、`/staff/prealerts/receive`、`/staff/orders/patch-shipment-bundle`、`/staff/arrival-notices/save`、`/staff/arrival-notices/convert`（单据；转运单时登记时已确认过同一份数的不再问）；`/staff/loading-manifests/add-shipment`（装柜记录写完、扣货名单之前看）、`/staff/container-preloads/confirm`（柜子合计）。整柜、集货不管。
- 精度：方数按 3 位小数、重量按 2 位、比重按 1 位取整后**再判断**（跟库里存的一样），弹框上「现在多少」就是判断用的那个数，一定在界限外面；单件重只要产品行填了就看（件数空着也看）。
- 什么时候问：用**最终要写进库的数**算；新建有问题就问；修改时问题跟库里原来那份一模一样（只改备注之类）不问，问题变了 / 新冒出来才问。
- 要确认时：`409 VALIDATION_ERROR`，`data = { sanityConfirm: true, sanityLabel?, sanityIssues: [{ code, value, limit, itemName? }], sanityKey }`，一个字不写（事务整个回滚）。code：`VOLUME_HIGH` / `DENSITY_HIGH` / `DENSITY_LOW` / `PIECE_WEIGHT_HIGH` / `CONTAINER_VOLUME_HIGH`。message 写给没刷新的老页面看（「刷新页面后再保存」）。例外（原有行为，Codex 终审提的）：建单 / 改号前的 `followStaleArrivalNoticeHolding()`（把「转过却没跟上号」的老到货通知修成新号）在保存事务之前、自己一个小事务里做，保存被 409 时它不回滚 —— 幂等的老数据纠正，别的报错（号已存在等）原来也一样。
- 确认后重发：请求体原样加 `sanityAck: <sanityKey>`（指纹 = 各项 code:值，不带品名）；跟后端现算的指纹一样才存，存的同一个事务里写一条 `data_sanity_confirmations`（谁 / 角色 / 名字 / 时间 / 哪张单或哪个柜 / 当时的提醒 / 从哪个入口）。带了对的确认就记，哪怕数跟库里一样（第二个确认人也留痕）。确认人名字只给超管（已登记进 operator-visibility）。
- 前台：全站请求口子（`services/core-api.ts` 的 fetchWithSession、手机 app 的 requestMobileApi）碰到这个 409 自动弹框（`modules/data-sanity/`，中文；`<html lang>` 是 th / en 时泰文 / 英文），点「我核对过，确实是这个数」带 sanityAck 重发一次（重发自己 60 秒计时）；点「回去改」不存。批量导入逐票弹。

## 41. 签收图多张（2026-12-24 老板「改」，本地分支 `liuyujiang2005-spec/multi-sign-photos`，未发布）

规则只有一份：`apps/api/src/modules/admin-ops/sign-photos.ts`，张数上限 `packages/shared-types/sign-photos.ts` 的 `MAX_SIGN_PHOTOS = 5`（前后端共用）。

- 存法：
  - 第一张还在 `admin_lastmile_orders.sign_product_image_base64`。签收时选的第一张、重新签收、拆派仓自动签收都只换它。
  - 补传的进新表 `admin_lastmile_sign_photos`（迁移 `20261229_lastmile_sign_photos`，12 列）：生图 bytea；作废记 `voided_at / voided_by / voided_by_name`，不真删；派送单行删了跟着删。
  - 同一张图只存一份：补传重复的回 `duplicate: true`；签收接口、拆派仓回传换上来的第一张跟某张补传的一样，删掉那张补传的。
  - 补传、作废都不改派送单那一行的 `updated_at`（轨迹按它挑最新那张派送单）。
- 轨迹（`GET /client/shipments/track`、`GET /agent/shipments/track`）：
  - `lastmile`（父单、每张子单各一份）不再有 `signImageBase64`，改成 `signPhotos: string[]` 编号，第一张在前。
  - 编号格式：第一张 `m.<派送单行 id>.<图内容 md5 前 16 位>`，换图才变；补传的 `p.<图 id>`。
  - 客户看轨迹，子单也只给自己订单上的（脏子单不给）。
- 单张取：
  - `GET /client/shipments/sign-photo?trackingNo=&ref=`（客户 / 员工 / 管理员）、`GET /agent/shipments/sign-photo?trackingNo=&ref=`（代理），返回 `{ mime, base64 }`。
  - 能看哪几票跟轨迹一样：`trackingNo` 那票加它的子单。客户只认自己的单（子单也叠这个条件），代理只认名下客户的。
  - 查不到、别人的、作废的、第一张已经换掉的旧编号，一律 `404`。`ref` 认不出 `400`。
  - 这几个读接口（含 `/admin/lastmile/sign-photo(s)`、老的 `/admin/lastmile/sign-image`）响应都带 `Cache-Control: private, no-store`。
- 尾端派送：
  - `GET /admin/lastmile/sign-photos?id=`（员工 / 管理员）：返回 `{ refs, max, status }`。
  - `GET /admin/lastmile/sign-photo?id=&ref=`：返回 `{ mime, base64 }`，只认这一行的图。
  - 派送单列表每行多 `signPhotoCount`（第一张加上没作废的补传）。
  - 老的 `GET /admin/lastmile/sign-image` 照旧只给第一张，留给老页面。
- `POST /admin/lastmile/sign-photos` `{ id, imageBase64 }`（员工 / 管理员）：
  - 只给已签收的行，否则 `400`。跟已有的一模一样回 `200 { duplicate: true }`（满 5 张也一样）；满 5 张传新的 `400`；不是图、超大 `400`（跟签收同一套检查）；派送单不存在或是别家的 `404`。
  - 签收了却没有图的老行，补的第一张放回老那一列。
  - 成功返回 `{ count, max, duplicate }`。
- `POST /admin/lastmile/sign-photos/void` `{ id, ref }`（只给管理员，员工 `403`）：
  - 这一行不是已签收（比如撤销签收了）`400`；只剩一张 `400`；不在这一行或已作废 `404`。
  - 作废第一张：编号里的版本要等于现在那张图的 md5 前 16 位，不然 `409`（图刚被换过）。然后最早那张补传的挪上去当第一张，原图挪进新表留底（`was_main = true`）。
- 补传、作废都先 `FOR UPDATE` 锁派送单那一行，锁后重读再数。
- 测试：`test:sign-photos-multi`（不连库 9 项，含轨迹弹窗小图组件真跑）、`test:sign-photos-multi-db`（真库 25 项）、`test:chaipai-db` H5（拆派仓换图删重复补传）。
