import {
  displayTrackingNoOf,
  type DisplayNoFamily,
} from "../../../../../packages/shared-types/display-tracking-no";

/**
 * 后台给运单算「对外显示的号」（2026-12-26，规矩见 packages/shared-types/display-tracking-no.ts）。
 *
 * 各接口把这里算出来的号作为 `displayTrackingNo` 下发；推送这类后台自己拼的字也用它。
 * 2026-12-30 第二批起员工 / 管理员看的也用它：装柜管理、尾端派送、扣货名单、报关资料、柜子派送清单、报错文字。
 * ⚠️ 只给人看：存库、比对、调接口、对接外部系统一律照旧用 trackingNo / id。
 * ⚠️ 一次查完这一批，不要在循环里查 —— 列表一页 500 行，N+1 会把库打爆。
 * `db` 传 prisma 或者事务里的 tx 都行；只读、不加锁。
 */

type ShipmentNoRow = { trackingNo: string; parentTrackingNo?: string | null };

type FamilyRow = {
  parent_tracking_no: string;
  parent_package_count: number | null;
  parent_order_id: string | null;
  parent_in_container: boolean;
  child_tracking_no: string | null;
  child_order_id: string | null;
  child_has_children: boolean | null;
};

/**
 * 一次查完这批原单的家底：原单自己剩几件、所在订单、自己在不在柜里；名下每张子单的订单、它下面还有没有子单。
 *
 * ⚠️ 必须是一句查询（2026-12-26 Codex 审查第 1 轮）：原来分两句查，卸柜正好在两句中间提交时，会拼出一个从没真实存在过的样子
 *    （原单件数读的是卸柜前的 0 件、子单张数读的是卸柜后的 1 张）→ 把剩下的 -1 显示成原单号；推送正文、导出的签收单印出去就收不回来了。
 *    PostgreSQL 一句话里看到的是同一个时刻的数据。
 * ⚠️ 手写 SQL：表名列名都对过 schema.prisma 的 @map（shipments / shipment_container_items 的列都是下划线的，CLAUDE.md 第 26 条）。
 * 原单号整批作为一个数组参数传进去（`= ANY($2::text[])`，2026-12-30 第二批 Codex 审查第 1 轮）：原来 `IN ($2, $3, …)` 一个号一个参数，
 *   柜子明细图、派送单列表一次要查全公司几千个原单号，而且只增不减，迟早碰到 PostgreSQL 一句 65535 个参数的上限；拆成几句又会丢掉
 *   「同一个时刻」。数组参数还是一句，没有上限。
 * 「原单自己在柜里」：有装柜记录，或者旧的「柜号」那一格（container_no，超管编辑 / 设柜号还写得进去）填了，都算（dsh 审查第 2 轮；
 *   线上原单这一格 0 张填了）。柜号只拿来判断填没填，不往外传。
 */
export async function loadDisplayFamilies(
  db: any,
  companyId: string,
  parentTrackingNos: Iterable<string | null | undefined>,
): Promise<Map<string, DisplayNoFamily>> {
  const out = new Map<string, DisplayNoFamily>();
  const parents = [...new Set([...parentTrackingNos].filter((no): no is string => typeof no === "string" && no.length > 0))];
  if (parents.length === 0) return out;

  // 「原单」必须自己不是子单（parent_tracking_no 为空）、同一公司；子单也只认同一公司的。
  // 多级的（子单的原单本身是子单）在这里查不到家底，照旧显示自己的号
  const rows: FamilyRow[] = await db.$queryRaw`
    SELECT p.tracking_no AS parent_tracking_no,
           p.package_count AS parent_package_count,
           p.order_id AS parent_order_id,
           (NULLIF(btrim(p.container_no), '') IS NOT NULL
             OR EXISTS (SELECT 1 FROM shipment_container_items AS i WHERE i.shipment_id = p.id)) AS parent_in_container,
           c.tracking_no AS child_tracking_no,
           c.order_id AS child_order_id,
           CASE WHEN c.id IS NULL THEN NULL
                ELSE EXISTS (SELECT 1 FROM shipments AS g WHERE g.parent_tracking_no = c.tracking_no AND g.company_id = c.company_id)
           END AS child_has_children
      FROM shipments AS p
      LEFT JOIN shipments AS c ON c.parent_tracking_no = p.tracking_no AND c.company_id = p.company_id
     WHERE p.company_id = ${companyId}
       AND p.parent_tracking_no IS NULL
       AND p.tracking_no = ANY(${parents}::text[])`;

  for (const r of rows) {
    let fam = out.get(r.parent_tracking_no);
    if (!fam) {
      fam = {
        parentTrackingNo: r.parent_tracking_no,
        parentPackageCount: r.parent_package_count == null ? null : Number(r.parent_package_count),
        parentInContainer: r.parent_in_container === true,
        parentOrderId: r.parent_order_id ?? null,
        childCount: 0,
        onlyChild: null,
      };
      out.set(r.parent_tracking_no, fam);
    }
    if (r.child_tracking_no) {
      fam.childCount += 1;
      // 第一张记下来；数到第二张就不再是「只有一张」
      fam.onlyChild = fam.childCount === 1
        ? { trackingNo: r.child_tracking_no, orderId: r.child_order_id ?? null, hasChildren: r.child_has_children === true }
        : null;
    }
  }
  return out;
}

/** 给一批运单（原单、子单混着也行）算显示号。返回「运单号 → 显示号」；运单号全局唯一，拿它当钥匙 */
export async function loadDisplayTrackingNos(
  db: any,
  companyId: string,
  rows: Iterable<ShipmentNoRow>,
): Promise<Map<string, string>> {
  const list = [...rows];
  const families = await loadDisplayFamilies(db, companyId, list.map((r) => r.parentTrackingNo));
  const out = new Map<string, string>();
  for (const r of list) out.set(r.trackingNo, displayNoFrom(families, r));
  return out;
}

/** 已经查好家底时，按单号取显示号；查不到就照旧用自己的号 */
export function displayNoFrom(
  families: Map<string, DisplayNoFamily>,
  row: ShipmentNoRow,
): string {
  return displayTrackingNoOf(row, row.parentTrackingNo ? families.get(row.parentTrackingNo) : null);
}

/**
 * 报错、提示里写单号用（2026-12-30 第二批：员工 / 管理员看的）。跟 loadDisplayTrackingNos 一样，只是这一句出错时返回空表，
 * 调用方照旧写子单自己的号 —— 报错路上不能因为换个号再报出别的错。
 * ⚠️ 只在「接下来就要报错回滚」的地方、或者事务外面用：在事务里这一句要是出错，PostgreSQL 会把整个事务作废，
 *    后面的语句都会失败。成功路上要写的提示，先提交再换号。
 */
export async function displayNosForMessage(
  db: any,
  companyId: string,
  rows: Iterable<ShipmentNoRow>,
): Promise<Map<string, string>> {
  try {
    return await loadDisplayTrackingNos(db, companyId, rows);
  } catch {
    return new Map();
  }
}

/** 一段话里的单号：查到显示号就写显示号，没有就照旧写自己的号 */
export function displayNoOr(displayNos: Map<string, string>, trackingNo: string): string {
  return displayNos.get(trackingNo) ?? trackingNo;
}
