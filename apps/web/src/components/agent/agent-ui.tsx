"use client";

/**
 * 代理工作台各分区共用的小件（2026-09-16）。外观照现有 A3 工作台：白底、细线表格、不放顶部数字条。
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { formatBeijingTime } from "../../modules/staff/utils";
import { useLiveRefresh } from "../../modules/realtime/useRealtime";
import { createYieldGuard } from "../../modules/realtime/yield-guard";
import SearchingState from "../../modules/layout/SearchingState";

export const PREALERT_STATUS_ZH: Record<string, string> = {
  pending: "待签收",
  received_pending_payment: "待付款",
  payment_submitted: "待审核",
  paid: "已付款",
  loading: "装柜中",
  shipped: "已发运",
  thailand_received: "泰国已签收",
  cancelled: "已取消",
};

export const PLAN_STATUS_ZH: Record<string, string> = {
  planning: "计划中",
  collecting: "集货中",
  loading: "装柜中",
  shipped: "已发运",
  completed: "已完成",
  cancelled: "已取消",
};

export const CARGO_ZH: Record<string, string> = { normal: "普货", inspection: "商检货", sensitive: "敏感货", special: "特货" };

const TAG: Record<string, { bg: string; color: string }> = {
  planning: { bg: "#EEF2FB", color: "#1e3a8a" },
  collecting: { bg: "var(--c-blue-bg-2)", color: "var(--c-blue-deep)" },
  loading: { bg: "#EEF2FB", color: "#1e3a8a" },
  shipped: { bg: "#EEF2FB", color: "#1e3a8a" },
  completed: { bg: "var(--c-green-bg)", color: "var(--c-green-deep)" },
  cancelled: { bg: "var(--c-red-bg)", color: "var(--c-red-dark)" },
  pending: { bg: "var(--c-amber-bg)", color: "var(--c-amber-deep)" },
  received_pending_payment: { bg: "var(--c-amber-bg)", color: "var(--c-amber-deep)" },
  payment_submitted: { bg: "var(--c-blue-bg-2)", color: "var(--c-blue-deep)" },
  paid: { bg: "var(--c-green-bg)", color: "var(--c-green-deep)" },
  thailand_received: { bg: "var(--c-green-bg)", color: "var(--c-green-deep)" },
  unpaid: { bg: "var(--c-amber-bg)", color: "var(--c-amber-deep)" },
};

export function StatusTag({ status, label }: { status: string; label?: string }) {
  const c = TAG[status] ?? { bg: "var(--s-sunken)", color: "var(--t-muted)" };
  return (
    <span style={{ display: "inline-block", padding: "1px 8px", borderRadius: 4, fontSize: 12, background: c.bg, color: c.color, whiteSpace: "nowrap" }}>
      {label ?? PREALERT_STATUS_ZH[status] ?? PLAN_STATUS_ZH[status] ?? status}
    </span>
  );
}

export const th: CSSProperties = { padding: "8px 10px", textAlign: "left", fontSize: 12, fontWeight: 600, color: "var(--t-body)", borderBottom: "1px solid var(--l-soft)", whiteSpace: "nowrap" };
export const td: CSSProperties = { padding: "8px 10px", fontSize: 13, borderBottom: "1px solid var(--s-sunken)", verticalAlign: "top" };
export const tdNum: CSSProperties = { ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };
export const mono: CSSProperties = { fontFamily: "var(--a3-mono, monospace)", whiteSpace: "nowrap" };
export const btn: CSSProperties = { padding: "6px 14px", border: "1px solid var(--l-strong)", background: "var(--white)", color: "var(--t-body)", borderRadius: 6, cursor: "pointer", fontSize: 13 };
export const btnPrimary: CSSProperties = { ...btn, background: "var(--c-blue)", borderColor: "var(--c-blue)", color: "var(--white)", fontWeight: 600 };
export const input: CSSProperties = { padding: "6px 10px", border: "1px solid var(--l-strong)", borderRadius: 6, fontSize: 13, boxSizing: "border-box" };

export function fmtTime(value: string | null | undefined): string {
  return formatBeijingTime(value ?? null, "—");
}
export function fmtMoney(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `¥${n.toFixed(2)}`;
}
export function fmtM3(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return String(Number(n.toFixed(3)));
}
export function priceText(p: { normal: number; inspection: number; sensitive: number; special?: number }): string {
  return `普货 ${p.normal} / 商检 ${p.inspection} / 敏感 ${p.sensitive}${p.special != null ? ` / 特货 ${p.special}` : ""} 元/方`;
}

export function SectionHeader({ title, desc, actions }: { title: string; desc?: string; actions?: ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "var(--t-heading)" }}>{title}</h2>
        {desc ? <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--t-muted)" }}>{desc}</p> : null}
      </div>
      {actions ? <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{actions}</div> : null}
    </div>
  );
}

export function Panel({ title, children, extra }: { title?: ReactNode; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="dashboard-panel" style={{ marginBottom: 14, padding: 16 }}>
      {title || extra ? (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 10 }}>
          {title ? <div className="dashboard-panel-title" style={{ marginBottom: 0 }}>{title}</div> : <span />}
          {extra}
        </div>
      ) : null}
      {children}
    </div>
  );
}

/** searchingLabel：搜运单那种页面传「查询中」，加载时放带动画的「查询中」（2026-12-25 老板要）；别的页面不传，照旧一行「加载中…」 */
export function LoadState({ loading, error, onRetry, searchingLabel }: { loading: boolean; error: string; onRetry?: () => void; searchingLabel?: string }) {
  if (error) {
    return (
      <div role="alert" style={{ padding: "12px 14px", borderRadius: 8, background: "var(--c-red-bg)", color: "var(--c-red-dark)", fontSize: 13, marginBottom: 12 }}>
        加载失败：{error}
        {onRetry ? <button type="button" style={{ ...btn, marginLeft: 12, padding: "2px 10px" }} onClick={onRetry}>重试</button> : null}
      </div>
    );
  }
  if (loading && searchingLabel) return <SearchingState variant="inline" title={searchingLabel} className="agent-load-searching" />;
  if (loading) return <div style={{ padding: "12px 0", fontSize: 13, color: "var(--t-muted)" }}>加载中…</div>;
  return null;
}

/**
 * 列表超过接口上限时的提示（CLAUDE.md #21：列表不许静默截断）。没截断 / 老接口没给总数时什么都不画。
 * 文案照员工端批量导入那句：「共 N 条，只显示前 M 条」。
 */
export function TruncatedNote({
  total,
  limit,
  truncated,
  unit = "条",
  label = "",
  which = "前",
  hint,
}: {
  total?: number;
  limit?: number;
  truncated?: boolean;
  /** 量词：条 / 张 / 个 */
  unit?: string;
  /** 量词后面跟的名字（只在「共 N …」里出现一次），如「集货计划」 */
  label?: string;
  /** 「前」「最早的」「最近的」—— 跟列表排序一致 */
  which?: string;
  hint?: string;
}) {
  if (!truncated || total == null || limit == null) return null;
  return (
    <div role="note" style={{ margin: "0 0 8px", padding: "6px 10px", borderRadius: 6, background: "var(--c-amber-bg)", color: "var(--c-amber-deep)", fontSize: 13 }}>
      共 {total} {unit}{label}，只显示{which} {limit} {unit}{hint ? `。${hint}` : ""}
    </div>
  );
}

/** 表格外面包一层可横向滚动的框（手机上宽表不撑破页面） */
export function TableWrap({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="table-card" role="region" aria-label={label} tabIndex={0} style={{ overflowX: "auto" }}>
      {children}
    </div>
  );
}

/**
 * 拉一次接口的小钩子：只认最后一次请求的结果（切得快时旧请求晚回来不许盖掉新的）。
 */
export function useAgentLoad<T>(loader: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const seq = useRef(0);
  /** 代理点搜索 / 翻页 / 重试还在路上时，有变化的悄悄重拉先让路（modules/realtime/yield-guard.ts，Codex 复查 2026-10-05） */
  const userYield = useRef(createYieldGuard()).current;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(loader, deps);
  const reload = useCallback(() => {
    const mine = ++seq.current;
    const endUser = userYield.begin();
    setLoading(true);
    setError("");
    run()
      .then((d) => { if (mine === seq.current) setData(d); })
      .catch((e: unknown) => { if (mine === seq.current) setError(e instanceof Error ? e.message : "请稍后重试"); })
      .finally(() => {
        if (mine === seq.current) setLoading(false);
        endUser();
      });
  }, [run, userYield]);
  useEffect(() => { reload(); }, [reload]);
  /* 实时更新（2026-10-05 老板：「不能有延迟」）：代理端各页都走这个钩子，所以在这里统一接一次 ——
     员工改了运单状态、自己名下客户下了单、返现单出了 / 付了，服务器马上推过来，悄悄重拉：
     不开「加载中」、失败不换成报错（接着显示手上的）；跟 reload 共用序号，谁后出发谁算数。 */
  const silentReload = useCallback(async (): Promise<void> => {
    // 让路以后补的那一次要用最新的条件（代理可能在等的时候改了搜索），所以经 ref 调最新的那个
    if (!userYield.allowSilent(() => void silentReloadRef.current())) return;
    const mine = ++seq.current;
    try {
      const d = await run();
      if (mine === seq.current) { setData(d); setError(""); }
    } catch { /* 悄悄重拉失败：接着显示手上的 */ }
    finally { if (mine === seq.current) setLoading(false); }
  }, [run, userYield]);
  const silentReloadRef = useRef(silentReload);
  silentReloadRef.current = silentReload;
  useLiveRefresh({ topics: ["shipping", "accounts", "config"], refresh: () => silentReload() });
  return { data, loading, error, reload };
}

/** 签收照片缩略图，点开看大图 */
export function ProofThumbs({ proofs, label }: { proofs: Array<{ base64Path: string; mime: string }>; label: string }) {
  const [zoom, setZoom] = useState<string | null>(null);
  if (proofs.length === 0) return null;
  const src = (p: { base64Path: string; mime: string }) =>
    p.base64Path.startsWith("data:") || p.base64Path.startsWith("/") || p.base64Path.startsWith("http")
      ? p.base64Path
      : `data:${p.mime || "image/jpeg"};base64,${p.base64Path}`;
  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ fontSize: 12, color: "var(--t-muted)", marginBottom: 4 }}>{label}（{proofs.length}张）</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {proofs.map((p, i) => (
          <img key={i} src={src(p)} alt={`${label} ${i + 1}`} onClick={() => setZoom(src(p))} style={{ width: 96, height: 72, objectFit: "cover", borderRadius: 6, border: "1px solid var(--l-soft)", cursor: "zoom-in" }} />
        ))}
      </div>
      {zoom ? (
        <div onClick={() => setZoom(null)} style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.85)", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, cursor: "zoom-out" }}>
          <img src={zoom} alt="查看大图" style={{ maxWidth: "100%", maxHeight: "100%", borderRadius: 8 }} />
        </div>
      ) : null}
    </div>
  );
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <nav aria-label="分页" style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, fontSize: 13, color: "var(--t-muted)", flexWrap: "wrap" }}>
      <span>共 {total} 条</span>
      <button type="button" style={btn} disabled={page <= 1} onClick={() => onPage(page - 1)}>上一页</button>
      <span>{page} / {pages}</span>
      <button type="button" style={btn} disabled={page >= pages} onClick={() => onPage(page + 1)}>下一页</button>
    </nav>
  );
}
