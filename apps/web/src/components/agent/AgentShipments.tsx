"use client";

/**
 * 代理：名下客户的运单（3.2）、物流轨迹（3.2 / 3.5）、导出 Excel（3.8）。
 *
 * ⚠️ 导出的表跟管理端「运单管理 → 导出 Excel」同一套列，**去掉了「柜号」一列**（3.11 代理看柜号暂缓，
 *    后端 /agent/shipments/export-data 本来就不发柜号）。「客户」列是唛头。
 *    另外多一列「所属仓库」（2026-12-01 老板：代理功能要跟正式的一样分仓库；列名同员工端导出）。
 * ⚠️ 仓库（2026-12-01）：查询那排「仓库」下拉、列表「仓库」一列、导出弹窗「仓库」条件 + 「所属仓库」列，
 *    跟员工 / 客户运单页一样按国内仓（义乌 / 广州 / 东莞 / 深圳）分。筛选在后端（分页的，不能拉一页回来筛，CLAUDE.md #19）。
 * ⚠️ 轨迹弹窗走 /agent/shipments/track（代理令牌打 /client/* 会被服务端 403）。
 */
import { useRef, useState } from "react";
import EmptyStateCard from "../../modules/layout/EmptyStateCard";
import { useIsPhone } from "../../modules/layout/useIsPhone";
import ShipmentPhoneList, { type PhoneShipmentRow } from "../../modules/shipment/ShipmentPhoneList";
import ShipmentExportPanel from "../../modules/shipment/ShipmentExportPanel";
import { openShipmentTrack } from "../../modules/shipment/ShipmentTrackModal";
import { knownPackageCount } from "../../modules/shipment/ShipmentTableGrid";
import { formatBeijingTimeShort, shipmentStatusWithPartialZh, transportModeLabel, warehouseLabelFromId } from "../../modules/staff/utils";
import { CLIENT_STATUS_GROUP_ZH, type ClientStatusGroup } from "../../../../../packages/shared-types/shipment-status";
import { cargoTypeLabel } from "../../../../../packages/shared-types/cargo-type";
import { domesticNosLabel } from "../../../../../packages/shared-types/product-names";
import {
  fetchAgentShipmentExportData,
  fetchAgentShipments,
  isStaleWarehouseBackend,
  type AgentShipmentItem,
  type AgentShipmentQuery,
} from "../../services/agent-api";
import { LoadState, Pager, SectionHeader, TableWrap, btn, btnPrimary, fmtM3, input, mono, td, tdNum, th, useAgentLoad } from "./agent-ui";
import ExportConditionFields, { type ExportFieldDef } from "../../modules/shipment/ExportConditionFields";
import { beijingToday } from "../../modules/shared/beijing-date";

const GROUPS: Array<{ value: string; label: string }> = [
  { value: "all", label: "全部" },
  { value: "pending", label: CLIENT_STATUS_GROUP_ZH.pending },
  { value: "transit", label: CLIENT_STATUS_GROUP_ZH.transit },
  { value: "arrived", label: CLIENT_STATUS_GROUP_ZH.arrived },
  { value: "delivered", label: CLIENT_STATUS_GROUP_ZH.delivered },
  { value: "closed", label: CLIENT_STATUS_GROUP_ZH.closed },
  { value: "attention", label: "异常" },
];
const PAGE_SIZE = 50;

/** 「仓库」下拉的四个国内仓：id 跟员工 / 管理员 / 客户运单页那份一样，中文名走 warehouseLabelFromId（2026-12-01 代理分仓库） */
const WAREHOUSE_OPTIONS: Array<{ value: string; label: string }> = ["wh_yiwu_01", "wh_guangzhou_01", "wh_dongguan_01", "wh_shenzhen_01"]
  .map((id) => ({ value: id, label: warehouseLabelFromId(id) }));

/** 方数 / 重量：接口给数字或空，防一手字符串 */
function numOrNull(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * 手机上一单一块（2026-12-01 老板选 B 里那条「代理运单改成一单一块」）：电脑那张 14 列的表在手机上原来被摊成十几行、
 * 第一屏一张单都看不到。卡片前三行跟员工 / 客户那份一样（单号 + 状态、唛头 + 品名、箱数方数重量运输方式），
 * 表里其余几列一样不少，写在底下灰字里：仓库 · 到仓日期 · 货型；国内单号；泰国收货（名字 电话 地址）。
 */
function agentPhoneRow(o: AgentShipmentItem): PhoneShipmentRow {
  // 仓库放最前（2026-12-01 代理分仓库，合进手机卡片时补的；跟员工 / 管理员手机卡片「仓库 · 到仓日期」一个写法）。
  // 行里没有仓（只可能是上线那一刻的老后台）就不写，不显示成「—」
  const lines = [[o.warehouseId ? warehouseLabelFromId(o.warehouseId) : "", `到仓 ${o.shipDate ?? "—"}`, cargoTypeLabel(o.products.map((p) => p.cargoType), o.cargoType)]
    .filter(Boolean).join(" · ")];
  const domestic = domesticNosLabel(o.products, o.domesticTrackingNo);
  if (domestic) lines.push(`国内单号 ${domestic}`);
  const receiver = [o.receiverNameTh, o.receiverPhoneTh, o.receiverAddressTh].map((x) => (x ?? "").trim()).filter(Boolean).join(" ");
  if (receiver) lines.push(`泰国收货 ${receiver}`);
  return {
    id: o.id,
    number: o.trackingNo ?? "—",
    // 代理端照旧显示客户名字（9-19 保留），跟电脑表「客户」那一列一样
    mark: o.clientName && o.clientName !== o.clientId ? `${o.clientId}（${o.clientName}）` : o.clientId,
    itemName: o.productNames || o.itemName,
    status: o.currentStatus,
    statusText: o.currentStatus ? shipmentStatusWithPartialZh(o.currentStatus, o.partialAhead) : "—",
    packageCount: knownPackageCount(o.packageCount) ?? null,
    packageUnit: o.packageUnit === "bag" ? "袋" : "箱",
    volume: numOrNull(o.totalVolumeM3 ?? o.volumeM3),
    weight: numOrNull(o.totalWeightKg ?? o.weightKg),
    transport: transportModeLabel(o.transportMode),
    meta: lines.join("\n"),
  };
}

// received：代理的运单列表 9-28 起带已收货的单（跟客户端一个口径），这一列要翻成中文
const APPROVAL_ZH: Record<string, string> = { pending: "待审核", approved: "已审核", shipped: "已发货", received: "已收货" };

/** 一行运单 → Excel 一行。列名、顺序照管理端 exportOrdersToExcel，去掉柜号；「所属仓库」放在到仓日期前面（2026-12-01） */
function toExcelRow(o: AgentShipmentItem) {
  return {
    运单号: o.trackingNo ?? "-",
    客户: o.clientId ?? "-",
    品名: o.productNames || o.itemName || "-",
    货型: cargoTypeLabel(o.products.map((p) => p.cargoType), o.cargoType),
    运输方式: transportModeLabel(o.transportMode),
    // 带上产品行的号（2026-10-18 全系统审查第一档第 1 条：多款产品的号在产品行上，原来只导整票那个）
    国内单号: domesticNosLabel(o.products, o.domesticTrackingNo) || "-",
    审批状态: APPROVAL_ZH[o.approvalStatus] ?? o.approvalStatus,
    产品数量: o.productQuantity ?? "-",
    // 件数 0 = 没填（到货通知转待入库，订单表只能存 0），导出「-」（2026-10-08 审查 F03）
    包裹数量: knownPackageCount(o.packageCount) ?? "-",
    // 跟下面列表那两列同一个取数（2026-09-28 审查修复 #10，四个导出一起对齐）。代理接口的 weightKg/volumeM3
    // 本来就是订单整票；差别只在订单上没填总重/总方的老单 —— 列表显示父子单合计，导出原来是「-」
    重量: o.totalWeightKg ?? o.weightKg ?? "-",
    体积: o.totalVolumeM3 ?? o.volumeM3 ?? "-",
    长cm: o.lengthCm ?? "-",
    宽cm: o.widthCm ?? "-",
    高cm: o.heightCm ?? "-",
    // 列名同员工端导出「所属仓库」；没有仓（只可能是上线那一刻的老后端）写「-」，跟这张表别的空格一样
    所属仓库: o.warehouseId ? warehouseLabelFromId(o.warehouseId) : "-",
    到仓日期: o.shipDate ?? "-",
    状态组: CLIENT_STATUS_GROUP_ZH[o.statusGroup as ClientStatusGroup] ?? o.statusGroup ?? "-",
    // 北京时间「2026-12-02 12:10」（2026-12-02 老板「要」：原来原样写接口时间串，比北京时间慢 8 小时；四个端一起改）
    创建时间: formatBeijingTimeShort(o.createdAt, "-"),
    更新时间: formatBeijingTimeShort(o.updatedAt, "-"),
  };
}

export default function AgentShipments() {
  const isPhone = useIsPhone();
  const [trackingDraft, setTrackingDraft] = useState("");
  const [keywordDraft, setKeywordDraft] = useState("");
  const [query, setQuery] = useState<AgentShipmentQuery>({ page: 1, pageSize: PAGE_SIZE, statusGroup: "all" });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /* 导出弹窗自己的一套条件（2026-09-23 老板：导出不能只让选日期）。
     打开弹窗时把列表上的条件带进来，可以改、可以清空；列表本身不受影响。 */
  const [exportCond, setExportCond] = useState<Record<string, string>>({
    statusGroup: "all", dateFrom: "", dateTo: "", clientId: "", warehouseId: "", trackingNo: "", keyword: "",
  });
  const [exporting, setExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState("");
  const exportInFlight = useRef(false);

  /* 每份结果记下是按哪组条件取的（2026-12-01 两家审查第 2 轮）：useAgentLoad 换条件时、取数失败时都留着上一份，
     原来换客户 / 换状态 / 翻页时，新结果没回来或没取到，表格照旧摆着上一个条件的单（下拉、按钮已经是新的）——
     加了仓库以后就成了「选了深圳仓、表格里是别的仓的单」。现在屏上只放「这一次条件」的结果；对不上就当没有，
     上面只显示「加载中…」或「加载失败 + 重试」。悄悄重拉（实时推送）是同一组条件，照旧刷新。 */
  const queryKey = JSON.stringify(query);
  const { data: loaded, loading, error, reload } = useAgentLoad(
    () => fetchAgentShipments(query).then((reply) => ({ key: queryKey, reply })),
    [query],
  );
  const data = loaded && loaded.key === queryKey ? loaded.reply : null;
  /** 名下客户（两个「客户」下拉用）跟查询条件无关：拿最后一次取到的，换条件等结果时下拉不会变空 */
  const clients = loaded?.reply.clients ?? [];
  /* 选了仓、后台却没按这个仓筛（没说按哪个仓 = 老后台，上线出问题退回旧版时；或者说的不是这个仓）：
     回来的单不是这个仓的，不显示、叫刷新（2026-12-01 审查）。data 一定是这一次条件的回包（上面对过），所以连值一起比不会误报 */
  const staleBackend = isStaleWarehouseBackend(query.warehouseId, data);
  const items = staleBackend ? [] : data?.items ?? [];
  const dateInvalid = Boolean(exportCond.dateFrom && exportCond.dateTo && exportCond.dateFrom > exportCond.dateTo);

  const updateQuery = (patch: Partial<AgentShipmentQuery>) => {
    setSelected(new Set());
    setQuery((q) => ({ ...q, page: 1, ...patch }));
  };

  const allOnPageSelected = items.length > 0 && items.every((o) => selected.has(o.id));
  const togglePage = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) items.forEach((o) => next.delete(o.id));
      else items.forEach((o) => next.add(o.id));
      return next;
    });
  };

  const prefillExportCond = () => {
    setExportFeedback("");
    setExportCond({
      statusGroup: query.statusGroup ?? "all",
      dateFrom: "",
      dateTo: "",
      clientId: query.clientId ?? "",
      warehouseId: query.warehouseId ?? "",
      trackingNo: query.trackingNo ?? "",
      keyword: query.keyword ?? "",
    });
  };
  const exportCommonFields: ExportFieldDef[] = [
    { key: "statusGroup", label: "运单分组", type: "select", options: GROUPS },
    { key: "dateFrom", label: "到仓开始日期", type: "date" },
    { key: "dateTo", label: "到仓截止日期", type: "date" },
    { key: "clientId", label: "客户", type: "select", options: [{ value: "", label: "全部客户" }, ...clients.map((c) => ({ value: c.clientId, label: c.clientId }))] },
    // 「全部」跟员工 / 管理员 / 客户导出弹窗那格一样（查询那排的下拉才叫「全部仓库」，同 ShipmentSearch）
    { key: "warehouseId", label: "仓库", type: "select", options: [{ value: "", label: "全部" }, ...WAREHOUSE_OPTIONS] },
    { key: "trackingNo", label: "运单号（精确）", type: "text" },
    { key: "keyword", label: "品名 / 国内单号", type: "text" },
  ];

  const handleExport = async () => {
    if (exportInFlight.current || dateInvalid) return;
    exportInFlight.current = true;
    setExporting(true);
    setExportFeedback("");
    try {
      const result = await fetchAgentShipmentExportData({
        statusGroup: (exportCond.statusGroup || "all") as AgentShipmentQuery["statusGroup"],
        clientId: exportCond.clientId || undefined,
        warehouseId: exportCond.warehouseId || undefined,
        trackingNo: exportCond.trackingNo.trim() || undefined,
        keyword: exportCond.keyword.trim() || undefined,
        dateFrom: exportCond.dateFrom || undefined,
        dateTo: exportCond.dateTo || undefined,
        orderIds: selected.size > 0 ? [...selected] : undefined,
      });
      // 选了仓、后台没按这个仓筛（老后台等）：不生成文件（别把全部仓的单导成「那个仓的」，2026-12-01 审查）
      if (isStaleWarehouseBackend(exportCond.warehouseId || undefined, result)) {
        // 后半句（审查第 3 轮 dsh）：万一刷新后还是这样（后台单独退回旧版），告诉他先不按仓库导也能导出来
        setExportFeedback("系统刚更新过，按仓库导出要先刷新一下页面。刷新后还这样，先把仓库选回「全部」再导。");
        return;
      }
      if (result.items.length === 0) {
        setExportFeedback(selected.size > 0 ? "勾选的运单里没有符合这些条件的。" : "没有符合这些条件的运单。");
        return;
      }
      const XLSX = await import("xlsx");
      const ws = XLSX.utils.json_to_sheet(result.items.map(toExcelRow));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "订单列表");
      XLSX.writeFile(wb, `运单数据_${beijingToday()}.xlsx`);
      setExportFeedback(`已导出 ${result.items.length} 条`);
    } catch (e) {
      setExportFeedback(`导出失败：${e instanceof Error ? e.message : "请稍后重试"}`);
    } finally {
      exportInFlight.current = false;
      setExporting(false);
    }
  };

  return (
    <section aria-labelledby="agent-shipments-title">
      <SectionHeader title="运单" desc="名下客户的运单和物流进度。点「轨迹」看物流记录、派送司机和签收照片。" />

      <form
        onSubmit={(e) => { e.preventDefault(); updateQuery({ trackingNo: trackingDraft.trim() || undefined, keyword: keywordDraft.trim() || undefined }); }}
        className="agent-ship-filters"
        style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}
      >
        <label style={{ fontSize: 13 }}>
          <span className="workbench-sr-only">运单号</span>
          <input style={{ ...input, width: 180 }} placeholder="运单号（精确）" value={trackingDraft} onChange={(e) => setTrackingDraft(e.target.value)} />
        </label>
        <label style={{ fontSize: 13 }}>
          <span className="workbench-sr-only">品名或国内单号</span>
          <input style={{ ...input, width: 180 }} placeholder="品名 / 国内单号" value={keywordDraft} onChange={(e) => setKeywordDraft(e.target.value)} />
        </label>
        <label style={{ fontSize: 13 }}>
          <span className="workbench-sr-only">客户</span>
          <select style={input} value={query.clientId ?? ""} onChange={(e) => updateQuery({ clientId: e.target.value || undefined })}>
            <option value="">全部客户</option>
            {clients.map((c) => <option key={c.clientId} value={c.clientId}>{c.clientId}{c.name && c.name !== c.clientId ? `（${c.name}）` : ""}</option>)}
          </select>
        </label>
        {/* 仓库（2026-12-01）：跟员工运单页查询第一排那个「仓库」一样，选了就查，跟上面「客户」下拉一个用法 */}
        <label style={{ fontSize: 13 }}>
          <span className="workbench-sr-only">仓库</span>
          <select style={input} value={query.warehouseId ?? ""} onChange={(e) => updateQuery({ warehouseId: e.target.value || undefined })}>
            <option value="">全部仓库</option>
            {WAREHOUSE_OPTIONS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
          </select>
        </label>
        <button type="submit" style={btnPrimary}>查询</button>
        <button type="button" style={btn} onClick={() => { setTrackingDraft(""); setKeywordDraft(""); updateQuery({ trackingNo: undefined, keyword: undefined, clientId: undefined, warehouseId: undefined, statusGroup: "all" }); }}>清空条件</button>
      </form>

      <div role="group" aria-label="按状态分组" className="agent-ship-groups" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {GROUPS.map((g) => (
          <button key={g.value} type="button" aria-pressed={query.statusGroup === g.value} style={query.statusGroup === g.value ? btnPrimary : btn} onClick={() => updateQuery({ statusGroup: g.value })}>{g.label}</button>
        ))}
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
        <ShipmentExportPanel onOpen={prefillExportCond}>
          <div role="group" aria-label="导出 Excel" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <ExportConditionFields
              value={exportCond}
              onChange={(key, next) => { setExportFeedback(""); setExportCond((prev) => ({ ...prev, [key]: next })); }}
              common={exportCommonFields}
              onClear={() => { setExportFeedback(""); setExportCond({ statusGroup: "all", dateFrom: "", dateTo: "", clientId: "", warehouseId: "", trackingNo: "", keyword: "" }); }}
              hint={selected.size > 0
                ? `只导出已勾选的 ${selected.size} 条里符合这些条件的；条件是打开弹窗时从上面带过来的，可以改。`
                : "按上面的条件导出（打开弹窗时从上面的查询条件带过来的，可以改）；勾了单子就只导勾的那些。"}
            />
            <button type="button" style={btnPrimary} disabled={exporting || dateInvalid} onClick={() => void handleExport()}>{exporting ? "导出中…" : "导出 Excel"}</button>
            <span style={{ fontSize: 12, color: "var(--t-muted)" }}>导出的表跟管理员那套比：没有柜号那一列，多一列所属仓库</span>
          </div>
          {dateInvalid ? <p role="alert" style={{ color: "var(--c-red-dark)", fontSize: 13 }}>起始日期晚于截止日期，请调整。</p> : null}
          <p role="status" aria-live="polite" style={{ margin: exportFeedback ? "12px 0 0" : 0, fontSize: 13 }}>{exportFeedback}</p>
        </ShipmentExportPanel>
        {selected.size > 0 ? <span style={{ fontSize: 13, color: "var(--t-muted)" }}>已勾选 {selected.size} 条 <button type="button" style={{ ...btn, padding: "2px 8px" }} onClick={() => setSelected(new Set())}>清除勾选</button></span> : null}
      </div>

      <LoadState loading={loading} error={error} onRetry={reload} searchingLabel="查询中" />
      {staleBackend && !loading ? (
        <EmptyStateCard title="请刷新页面" description="系统刚更新过，按仓库查要先刷新一下页面。刷新后还这样，先把仓库选回「全部仓库」。" />
      ) : null}
      {data && !loading && !staleBackend && items.length === 0 ? (
        <EmptyStateCard title="没有运单" description={query.trackingNo || query.keyword || query.clientId || query.warehouseId || query.statusGroup !== "all" ? "请调整查询条件。" : "名下客户还没有运单。"} />
      ) : null}
      {items.length > 0 && isPhone ? (
        <>
          <div className="agent-ship-list">
            <ShipmentPhoneList
              rows={items.map(agentPhoneRow)}
              onOpen={(id) => {
                // 点整块 = 看轨迹（电脑上每行就这一个按钮；代理这边没有单独的详情弹窗，表里的几列都写在卡片上了）
                const o = items.find((x) => x.id === id);
                if (o?.shipmentId) openShipmentTrack({ shipmentId: o.shipmentId }, { endpoint: "/agent/shipments/track" });
              }}
              actions={[{
                label: "轨迹",
                onClick: (id) => {
                  const o = items.find((x) => x.id === id);
                  if (o?.shipmentId) openShipmentTrack({ shipmentId: o.shipmentId }, { endpoint: "/agent/shipments/track" });
                },
              }]}
              selection={{
                isSelected: (id) => selected.has(id),
                onToggle: (id) => setSelected((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; }),
                all: {
                  checked: allOnPageSelected,
                  partial: !allOnPageSelected && items.some((o) => selected.has(o.id)),
                  total: items.length,
                  onToggle: togglePage,
                  // 跟电脑表头那个勾选框一样只勾这一页
                  label: `勾选本页全部（${items.length} 条）`,
                },
              }}
            />
          </div>
          <Pager page={data?.page ?? 1} pageSize={data?.pageSize ?? PAGE_SIZE} total={data?.total ?? 0} onPage={(p) => setQuery((q) => ({ ...q, page: p }))} />
        </>
      ) : items.length > 0 ? (
        <>
          <TableWrap label="运单列表，可横向滚动">
            <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", minWidth: 1180 }}>
              <thead>
                <tr>
                  <th scope="col" style={th}><input type="checkbox" aria-label="勾选本页全部" checked={allOnPageSelected} onChange={togglePage} /></th>
                  <th scope="col" style={th}>客户</th>
                  <th scope="col" style={th}>运单号</th>
                  <th scope="col" style={th}>物流状态</th>
                  {/* 仓库（2026-12-01）挨着到仓日期：哪个仓、哪天到的。⚠️ 下面 <td> 同一个位置（CLAUDE.md #10） */}
                  <th scope="col" style={th}>仓库</th>
                  <th scope="col" style={th}>到仓日期</th>
                  <th scope="col" style={th}>品名</th>
                  <th scope="col" style={th}>货型</th>
                  <th scope="col" style={{ ...th, textAlign: "right" }}>箱数</th>
                  <th scope="col" style={{ ...th, textAlign: "right" }}>体积 (m³)</th>
                  <th scope="col" style={{ ...th, textAlign: "right" }}>重量 (kg)</th>
                  <th scope="col" style={th}>运输方式</th>
                  <th scope="col" style={th}>国内单号</th>
                  <th scope="col" style={th}>泰国收货</th>
                  <th scope="col" style={th}>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((o) => (
                  <tr key={o.id}>
                    <td style={td}><input type="checkbox" aria-label={`勾选 ${o.trackingNo ?? o.id}`} checked={selected.has(o.id)} onChange={() => setSelected((prev) => { const next = new Set(prev); if (next.has(o.id)) next.delete(o.id); else next.add(o.id); return next; })} /></td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{o.clientId}{o.clientName && o.clientName !== o.clientId ? <div style={{ fontSize: 12, color: "var(--t-faint)" }}>{o.clientName}</div> : null}</td>
                    <td style={{ ...td, ...mono }}>{o.trackingNo ?? "—"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{o.currentStatus ? shipmentStatusWithPartialZh(o.currentStatus, o.partialAhead) : "—"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{warehouseLabelFromId(o.warehouseId)}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{o.shipDate ?? "—"}</td>
                    <td style={{ ...td, minWidth: 140 }}>{o.productNames || o.itemName || "—"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{cargoTypeLabel(o.products.map((p) => p.cargoType), o.cargoType)}</td>
                    <td style={tdNum}>{knownPackageCount(o.packageCount) ?? "—"}</td>
                    <td style={tdNum}>{fmtM3(o.totalVolumeM3 ?? o.volumeM3)}</td>
                    <td style={tdNum}>{o.totalWeightKg ?? o.weightKg ?? "—"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{transportModeLabel(o.transportMode)}</td>
                    <td style={td}>{domesticNosLabel(o.products, o.domesticTrackingNo) || "—"}</td>
                    <td style={{ ...td, minWidth: 180 }}>{o.receiverNameTh}{o.receiverPhoneTh ? ` ${o.receiverPhoneTh}` : ""}<div style={{ fontSize: 12, color: "var(--t-muted)" }}>{o.receiverAddressTh}</div></td>
                    <td style={td}>
                      {o.shipmentId ? (
                        <button type="button" style={btn} onClick={() => openShipmentTrack({ shipmentId: o.shipmentId! }, { endpoint: "/agent/shipments/track" })}>轨迹</button>
                      ) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <Pager page={data?.page ?? 1} pageSize={data?.pageSize ?? PAGE_SIZE} total={data?.total ?? 0} onPage={(p) => setQuery((q) => ({ ...q, page: p }))} />
        </>
      ) : null}
    </section>
  );
}
