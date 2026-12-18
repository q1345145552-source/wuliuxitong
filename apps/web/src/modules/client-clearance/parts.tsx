"use client";

/**
 * 「我的尾货」几页共用的小部件（第 101 轮）：状态标签、卖家价、改动那一行、改库存小弹窗、下架按钮。
 */
import { useRef, useState, type ReactNode } from "react";
import { Modal } from "../../components/admin/agents/agent-ui";
import { setMyProductStock } from "../../services/client-clearance-api";
import type { ClearanceMsgKey, ClearanceT } from "../clearance-admin/i18n";
import type { ClearanceLang } from "../clearance-admin/messages";
import { formatSatang } from "../clearance-admin/rules";
import { ErrorLine, btnDanger, btnGhost, btnPrimary, dim, inputStyle, labelStyle, note, noteErr, renderNote, type Note } from "../clearance-admin/ui";
import { SELLER_STATUSES, checkNewStock, offlineState, revisionBadge } from "./rules";

export interface MyCtx {
  lang: ClearanceLang;
  t: ClearanceT;
  err: (e: unknown) => string;
}

export const num = (n: number) => n.toLocaleString("en-US");

export function SellerStatusBadge({ status, t }: { status: string; t: ClearanceT }) {
  const tone: Record<string, { bg: string; color: string }> = {
    draft: { bg: "var(--s-sunken)", color: "var(--t-muted)" },
    pending: { bg: "var(--c-amber-bg)", color: "var(--c-amber-deep)" },
    listed: { bg: "var(--c-green-bg)", color: "var(--c-green-deep)" },
    rejected: { bg: "var(--c-red-bg)", color: "var(--c-red-deep)" },
    offline: { bg: "var(--s-sunken)", color: "var(--t-muted)" },
    sold_out: { bg: "var(--s-sunken)", color: "var(--t-muted)" },
  };
  const p = tone[status] ?? tone.draft;
  const known = (SELLER_STATUSES as readonly string[]).includes(status);
  return (
    <span data-status={status} style={{ display: "inline-block", padding: "2px 8px", borderRadius: 10, fontSize: 12, background: p.bg, color: p.color, whiteSpace: "nowrap" }}>
      {known ? t(`myStatus_${status}` as ClearanceMsgKey) : status}
    </span>
  );
}

/** 「฿120.00 / 件」；没填卖家价写「未填」 */
export function SellerPrice({ p, t }: { p: { sellerPriceSatang: number | null; unit: string }; t: ClearanceT }) {
  if (p.sellerPriceSatang === null) return <span style={{ color: "var(--t-faint)" }}>{t("myNoPrice")}</span>;
  return <span>{t("pricePerUnit", { price: formatSatang(p.sellerPriceSatang), unit: t(`unit_${p.unit}` as ClearanceMsgKey) })}</span>;
}

/** 改动那一行：改动审核中 / 改动被退回：原因 */
export function RevisionLine({ p, t }: { p: Parameters<typeof revisionBadge>[0]; t: ClearanceT }) {
  const b = revisionBadge(p);
  if (!b) return null;
  if (b.kind === "pending") {
    return <div data-revision="pending" style={{ marginTop: 4, fontSize: 12, color: "var(--c-amber-deep)", fontWeight: 600 }}>{t("myRevPending")}</div>;
  }
  return <div data-revision="rejected" style={{ marginTop: 4, fontSize: 12, fontWeight: 400, color: "var(--c-red-deep)", whiteSpace: "pre-wrap" }}>{t("myRevRejected", { reason: b.reason })}</div>;
}

/* ────────────────────────── 改库存小弹窗（列表、编辑页共用） ────────────────────────── */

export function StockDialog({ ctx, product, onClose, onSaved }: {
  ctx: MyCtx;
  product: { id: string; name: string; stock: number; frozenQty: number; unit: string };
  onClose: () => void;
  /** 改成功（参数是新库存） */
  onSaved: (stock: number, detail: Awaited<ReturnType<typeof setMyProductStock>>) => void;
}) {
  const { t, err } = ctx;
  const [value, setValue] = useState(String(product.stock));
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const check = checkNewStock(value, product.frozenQty);
  // 输入时当场提示低于冻结（不用等点保存）
  const live: Note | null = !check.ok && check.error === "myStockBelowFrozen" ? note(check.error, check.vars) : null;

  function save() {
    if (busyRef.current) return;
    if (!check.ok) { setError(note(check.error, check.vars)); return; }
    if (check.stock === product.stock) { setError(note("myStockSame")); return; }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const d = await setMyProductStock(product.id, check.stock);
        onSaved(check.stock, d);
      } catch (e) {
        setError(note("failed", { action: note("myActStock"), reason: noteErr(e) }));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    })();
  }

  return (
    <Modal onClose={() => { if (!busyRef.current) onClose(); }}>
      <div data-stock-dialog>
        <h3 style={{ marginTop: 0 }}>{t("myStockTitle")}</h3>
        <p style={{ margin: "0 0 6px", fontSize: 14, fontWeight: 600, overflowWrap: "anywhere" }}>{product.name}</p>
        <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--t-muted)" }}>{t("myStockNow", { stock: num(product.stock), frozen: num(product.frozenQty) })}</p>
        <label>
          <span style={labelStyle}>{t("myStockLabel")} · {t(`unit_${product.unit}` as ClearanceMsgKey)}</span>
          <input
            data-field="newStock" inputMode="numeric" value={value} autoFocus
            onChange={(e) => { setValue(e.target.value); setError(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") save(); }}
            style={{ ...inputStyle, ...(live ? { border: "1px solid var(--c-red)" } : {}) }}
          />
        </label>
        {live ? <div data-stock-below style={{ marginTop: 6, fontSize: 13, color: "var(--c-red-deep)" }}>{renderNote(live, t, err)}</div> : null}
        <p style={{ fontSize: 12, color: "var(--t-muted)", margin: "8px 0 0" }}>{t("myStockHint")}</p>
        <div style={{ marginTop: 10 }}><ErrorLine text={renderNote(error, t, err)} /></div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <button type="button" onClick={onClose} disabled={busy} style={dim(btnGhost, busy)}>{t("cancel")}</button>
          <button type="button" data-confirm onClick={save} disabled={busy || !!live} style={dim(btnPrimary, busy || !!live)}>{busy ? t("saving") : t("save")}</button>
        </div>
      </div>
    </Modal>
  );
}

/** 有冻结时下架按钮灰掉写原因（编辑页用） */
export function OfflineButton({ ctx, p, busy, onClick }: { ctx: MyCtx; p: { status: string; frozenQty: number }; busy: boolean; onClick: () => void }): ReactNode {
  const off = offlineState(p);
  if (!off.show) return null;
  const blocked = off.blocked;
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
      <button type="button" data-action="offline" onClick={() => { if (!blocked) onClick(); }} disabled={busy || !!blocked} style={dim(btnDanger, busy || !!blocked)}>
        {ctx.t("takeOffline")}
      </button>
      {blocked ? <span data-offline-blocked style={{ fontSize: 11, color: "var(--c-amber-deep)" }}>{ctx.t(blocked.key, { n: blocked.n })}</span> : null}
    </span>
  );
}
