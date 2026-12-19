"use client";

/**
 * 网站客户后台「我的尾货」（/client/my-clearance，2026-12-18 第 101 轮）。需求见 开发队列/需求定稿_尾货客户上传.md、101_网站客户后台我的尾货.md。
 *
 * 谁：只给客户账号（外壳 WorkbenchFrame 的 /client 只放 client；这里再核一次，员工、代理直接打开网址只看到「没有权限」）。
 *   后端每个接口只认登录信息里的客户，只给自己上传的（别人的 id 一律「找不到这件商品」）。
 * 两个分页签：
 *   · 我的商品：顶部「上传尾货」；按状态分页签（全部 / 草稿 / 待审核 / 已上架 / 被退回 / 已下架 / 已售完，带件数）；
 *     每行主图、品名、卖家价、库存、冻结中、可卖、已卖出、状态；被退回的写退回原因；上架中有改动的写「改动审核中」或「改动被退回：原因」。
 *     行上的快捷操作：编辑 / 查看、改库存（小弹窗，马上生效）、下架（确认框；有冻结时灰掉写原因）、重新提交审核（被退回 / 已下架 / 已售完）。
 *   · 成交和结算：SettlementsPanel。
 * 网址带 ?tab=settlements / ?id=商品 / ?new=1，刷新还在原处；改 id 打开别人的商品只会显示「找不到这件商品」。
 * 绝不显示对外价、买家、账单号（后端本来就不给，这里也不留栏位）。
 * 手机：表格由外壳的 usePhoneTables 摊成一行一块；其余都是会换行的弹性布局，390px 宽不横向溢出。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { getOptionalSession } from "../../auth/auth-session";
import { fetchMyProducts, offlineMyProduct, submitMyProduct, type SellerProduct, type SellerProductList } from "../../services/client-clearance-api";
import { subscribeRealtime } from "../../services/realtime";
import { createRequestGate } from "../shared/request-gate";
import type { ClearanceMsgKey } from "../clearance-admin/i18n";
import { errorText } from "../clearance-admin/server-errors";
import {
  ConfirmDialog, ErrorLine, LangSwitch, Thumb, ToastLine, btnGhost, btnPrimary, btnSmall, dim, tdStyle, thStyle,
  note, noteErr, renderNote, type Note,
} from "../clearance-admin/ui";
import { useMyClearanceLang } from "./i18n";
import { RevisionLine, SellerPrice, SellerStatusBadge, StockDialog, num, type MyCtx } from "./parts";
import { MY_CLEARANCE_PATH, SELLER_TABS, canEditContent, canResubmit, isSellerTab, offlineState, type SellerTab } from "./rules";
import { SellerEditor } from "./SellerEditor";
import { SettlementsPanel } from "./SettlementsPanel";

const PAGE_SIZE = 20;
type View = { kind: "list" } | { kind: "edit"; id: string | null };
type Main = "products" | "settlements";

/** 网址 → 打开哪一页（只在第一次进来时读） */
function readUrl(): { main: Main; view: View; tab: SellerTab } {
  try {
    const q = new URLSearchParams(window.location.search);
    const main: Main = q.get("tab") === "settlements" ? "settlements" : "products";
    const id = q.get("id");
    const view: View = main === "products" && id ? { kind: "edit", id } : main === "products" && q.get("new") === "1" ? { kind: "edit", id: null } : { kind: "list" };
    const s = q.get("status");
    return { main, view, tab: isSellerTab(s) ? s : "all" };
  } catch {
    return { main: "products", view: { kind: "list" }, tab: "all" };
  }
}

function writeUrl(main: Main, view: View, tab: SellerTab): void {
  const q = new URLSearchParams();
  if (main === "settlements") q.set("tab", "settlements");
  else if (view.kind === "edit") q.set(view.id ? "id" : "new", view.id ?? "1");
  else if (tab !== "all") q.set("status", tab);
  const next = `${MY_CLEARANCE_PATH}${q.toString() ? `?${q.toString()}` : ""}`;
  try {
    if (`${window.location.pathname}${window.location.search}` !== next) window.history.replaceState(window.history.state, "", next);
  } catch { /* 改不了网址不影响使用 */ }
}

export default function MyClearanceView() {
  const { lang, setLang, t } = useMyClearanceLang();
  const err = useCallback((e: unknown) => errorText(e, lang), [lang]);
  const [role, setRole] = useState<string | null>(null);
  useEffect(() => { setRole(getOptionalSession()?.role ?? ""); }, []);
  const ctx: MyCtx = { lang, t, err };

  return (
    <div lang={lang} data-my-clearance style={{ maxWidth: "100%", padding: "16px clamp(10px, 3vw, 24px)", boxSizing: "border-box", overflowWrap: "anywhere" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 10 }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>{t("myTitle")}</h2>
        <LangSwitch lang={lang} setLang={setLang} t={t} />
      </div>
      {role === null ? (
        <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>
      ) : role !== "client" ? (
        <div data-no-permission style={{ padding: "28px 20px", border: "1px solid var(--l-soft)", borderRadius: 10, background: "var(--s-alt)", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 600, color: "var(--t-strong)", marginBottom: 6 }}>{t("noPermission")}</div>
          <div style={{ fontSize: 13, color: "var(--t-muted)" }}>{t("myClientOnly")}</div>
        </div>
      ) : (
        <MyClearanceBody ctx={ctx} />
      )}
    </div>
  );
}

function MyClearanceBody({ ctx }: { ctx: MyCtx }) {
  const { t } = ctx;
  const init = useRef<ReturnType<typeof readUrl> | null>(null);
  if (init.current === null && typeof window !== "undefined") init.current = readUrl();
  const [main, setMain] = useState<Main>(init.current?.main ?? "products");
  const [view, setView] = useState<View>(init.current?.view ?? { kind: "list" });
  const [tab, setTab] = useState<SellerTab>(init.current?.tab ?? "all");
  useEffect(() => { writeUrl(main, view, tab); }, [main, view, tab]);

  const mainTab = (value: Main, label: ClearanceMsgKey) => (
    <button
      type="button"
      role="tab"
      data-main-tab={value}
      aria-selected={main === value}
      onClick={() => { setMain(value); setView({ kind: "list" }); }}
      style={{
        padding: "8px 14px", border: "none", borderBottom: main === value ? "3px solid var(--c-blue)" : "3px solid transparent",
        background: "transparent", cursor: "pointer", fontSize: 15, fontWeight: main === value ? 700 : 400, color: main === value ? "var(--c-blue)" : "var(--t-body)",
      }}
    >
      {t(label)}
    </button>
  );

  return (
    <div>
      <div data-thai-notice role="note" style={{ marginBottom: 12, padding: "10px 14px", borderRadius: 8, background: "var(--c-amber-bg)", color: "var(--c-amber-deep)", fontSize: 14, fontWeight: 600 }}>
        {t("myThaiNotice")}
      </div>
      <div role="tablist" style={{ display: "flex", gap: 4, borderBottom: "1px solid var(--l-soft)", marginBottom: 14, flexWrap: "wrap" }}>
        {mainTab("products", "myTabProducts")}
        {mainTab("settlements", "myTabSettlements")}
      </div>
      {main === "settlements" ? (
        <SettlementsPanel ctx={ctx} />
      ) : view.kind === "edit" ? (
        <SellerEditor key={view.id ?? "new"} ctx={ctx} productId={view.id} onClose={() => setView({ kind: "list" })} />
      ) : (
        <ProductList ctx={ctx} tab={tab} setTab={setTab} onOpen={(id) => setView({ kind: "edit", id })} onNew={() => setView({ kind: "edit", id: null })} />
      )}
    </div>
  );
}

/* ────────────────────────── 列表 ────────────────────────── */

function ProductList({ ctx, tab, setTab, onOpen, onNew }: {
  ctx: MyCtx; tab: SellerTab; setTab: (t: SellerTab) => void; onOpen: (id: string) => void; onNew: () => void;
}) {
  const { t, err } = ctx;
  const show = (n: Note | null): string => renderNote(n, t, err);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<SellerProductList | null>(null);
  const [listError, setListError] = useState<unknown>(null);
  const [busy, setBusy] = useState("");
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [toast, setToast] = useState<Note | null>(null);
  const [stockFor, setStockFor] = useState<SellerProduct | null>(null);
  const [offlineFor, setOfflineFor] = useState<SellerProduct | null>(null);
  const gate = useRef(createRequestGate()).current;

  const load = useCallback(async () => {
    const ticket = gate.begin();
    try {
      const r = await fetchMyProducts({ status: tab === "all" ? "" : tab, page, pageSize: PAGE_SIZE });
      if (!gate.isCurrent(ticket)) return;
      setData(r);
      setListError(null);
    } catch (e) {
      if (gate.isCurrent(ticket)) setListError(e);
    }
  }, [tab, page, gate]);
  useEffect(() => { void load(); }, [load]);
  // 员工审核、退回、买家确认账单（冻结 / 卖出数变了）：实时推送「clearance」时重拉
  useEffect(() => subscribeRealtime(["clearance"], () => { void load(); }), [load]);

  const run = useCallback(async (tag: string, work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(tag);
    setError(null);
    setToast(null);
    try { await work(); } finally { busyRef.current = false; setBusy(""); }
  }, []);

  function resubmit(p: SellerProduct) {
    if (p.stock <= 0) { setError(note("vNeedStock")); return; }
    void run(`resubmit:${p.id}`, async () => {
      try {
        await submitMyProduct(p.id);
        setToast(note("tSubmitted"));
        void load();
      } catch (e) {
        setError(note("failed", { action: note("myResubmit"), reason: noteErr(e) }));
      }
    });
  }

  function doOffline() {
    const p = offlineFor;
    if (!p) return;
    void run(`offline:${p.id}`, async () => {
      try {
        await offlineMyProduct(p.id);
        setToast(note("tOffline"));
        void load();
      } catch (e) {
        setError(note("failed", { action: note("actOffline"), reason: noteErr(e) }));
      } finally {
        setOfflineFor(null);
      }
    });
  }

  const counts = data?.counts;
  const countOf = (s: SellerTab) => (!counts ? 0 : s === "all" ? Object.values(counts).reduce((a, b) => a + b, 0) : counts[s] ?? 0);
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const isBusy = busy !== "";

  return (
    <div data-my-products>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        <button type="button" data-action="upload" onClick={() => { if (!busyRef.current) onNew(); }} disabled={isBusy} style={dim(btnPrimary, isBusy)}>{t("myUpload")}</button>
        <button type="button" onClick={() => void load()} style={btnGhost}>{t("refresh")}</button>
      </div>

      <div role="tablist" style={{ display: "flex", gap: 2, borderBottom: "1px solid var(--l-soft)", marginBottom: 12, flexWrap: "wrap" }}>
        {SELLER_TABS.map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            data-tab={s}
            aria-selected={tab === s}
            onClick={() => { setTab(s); setPage(1); }}
            style={{
              padding: "7px 10px", border: "none", borderBottom: tab === s ? "2px solid var(--c-blue)" : "2px solid transparent",
              background: "transparent", cursor: "pointer", fontSize: 14, fontWeight: tab === s ? 700 : 400, color: tab === s ? "var(--c-blue)" : "var(--t-body)", whiteSpace: "nowrap",
            }}
          >
            {t(`myStatus_${s}` as ClearanceMsgKey)} <span style={{ fontSize: 12, color: "var(--t-muted)" }}>({countOf(s)})</span>
          </button>
        ))}
      </div>

      <ToastLine text={show(toast)} onClose={() => setToast(null)} />
      <ErrorLine text={show(error)} />
      {listError ? (
        <div>
          <ErrorLine text={t("loadFailed", { reason: err(listError) })} />
          <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
        </div>
      ) : null}

      {!data ? (
        listError ? null : <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>
      ) : data.items.length === 0 ? (
        <p data-empty style={{ color: "var(--t-faint)", fontSize: 14 }}>{tab === "all" ? t("myEmptyAll") : t("myEmpty")}</p>
      ) : (
        <div>
          <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--s-alt)" }}>
                <th style={thStyle}>{t("colImage")} · {t("colName")}</th>
                <th style={thStyle}>{t("myColSellerPrice")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("colStock")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("myColFrozen")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("myColAvailable")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("myColSold")}</th>
                <th style={thStyle}>{t("colStatus")}</th>
                <th style={thStyle}>{t("colActions")}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((p) => {
                const off = offlineState(p);
                return (
                  <tr key={p.id} data-product-row={p.id}>
                    {/* 主图和品名放一格：手机上这一格当整块的标题（usePhoneTables 取第一格有字的） */}
                    <td style={{ ...tdStyle, minWidth: 220 }}>
                      <div style={{ display: "flex", gap: 10, alignItems: "flex-start", textAlign: "left", minWidth: 0, width: "100%" }}>
                        <Thumb url={p.mainImageUrl} alt={p.name} />
                        <div style={{ minWidth: 0, flex: "1 1 auto", overflowWrap: "anywhere" }}>
                          <div style={{ fontWeight: 600, fontSize: 14, color: "var(--t-strong)" }}>{p.name}</div>
                          <div style={{ fontSize: 12, fontWeight: 400, color: "var(--t-muted)" }}>{p.categoryName}</div>
                          {p.status === "rejected" && p.rejectComment ? (
                            <div data-row-reject style={{ marginTop: 4, fontSize: 12, fontWeight: 400, color: "var(--c-red-deep)", whiteSpace: "pre-wrap" }}>{t("myRejectReason")}{t("colon")}{p.rejectComment}</div>
                          ) : null}
                          <RevisionLine p={p} t={t} />
                        </div>
                      </div>
                    </td>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap" }}><SellerPrice p={p} t={t} /></td>
                    <td style={{ ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{num(p.stock)}</td>
                    <td style={{ ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", color: p.frozenQty > 0 ? "var(--c-amber-deep)" : undefined }}>{num(p.frozenQty)}</td>
                    <td style={{ ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{num(p.availableQty)}</td>
                    <td style={{ ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{num(p.soldQty)}</td>
                    <td style={tdStyle}><SellerStatusBadge status={p.status} t={t} /></td>
                    <td style={tdStyle}>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button type="button" data-open={p.id} onClick={() => onOpen(p.id)} disabled={isBusy} style={dim(btnSmall, isBusy)}>
                          {canEditContent(p.status) ? t("edit") : t("view")}
                        </button>
                        <button type="button" data-stock={p.id} onClick={() => setStockFor(p)} disabled={isBusy} style={dim(btnSmall, isBusy)}>{t("myActStock")}</button>
                        {off.show ? (
                          <button
                            type="button"
                            data-offline={p.id}
                            onClick={() => { if (!off.blocked) setOfflineFor(p); }}
                            disabled={isBusy || !!off.blocked}
                            title={off.blocked ? t(off.blocked.key, { n: off.blocked.n }) : undefined}
                            style={dim({ ...btnSmall, borderColor: "var(--c-red)", color: "var(--c-red)" }, isBusy || !!off.blocked)}
                          >
                            {busy === `offline:${p.id}` ? t("processing") : t("takeOffline")}
                          </button>
                        ) : null}
                        {canResubmit(p.status) ? (
                          <button type="button" data-resubmit={p.id} onClick={() => resubmit(p)} disabled={isBusy} style={dim({ ...btnSmall, borderColor: "var(--c-blue)", color: "var(--c-blue)" }, isBusy)}>
                            {busy === `resubmit:${p.id}` ? t("processing") : t("myResubmit")}
                          </button>
                        ) : null}
                      </div>
                      {off.show && off.blocked ? (
                        <div data-offline-blocked style={{ marginTop: 4, fontSize: 11, color: "var(--c-amber-deep)" }}>{t(off.blocked.key, { n: off.blocked.n })}</div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", marginTop: 10, fontSize: 13, color: "var(--t-muted)" }}>
            <span>{t("pageInfo", { total, page, pages })}</span>
            <button type="button" onClick={() => setPage((n) => Math.max(1, n - 1))} disabled={page <= 1} style={dim(btnSmall, page <= 1)}>{t("prevPage")}</button>
            <button type="button" onClick={() => setPage((n) => Math.min(pages, n + 1))} disabled={page >= pages} style={dim(btnSmall, page >= pages)}>{t("nextPage")}</button>
          </div>
        </div>
      )}

      {stockFor ? (
        <StockDialog
          ctx={ctx} product={stockFor}
          onClose={() => setStockFor(null)}
          onSaved={(n) => { setStockFor(null); setToast(note("myStockSaved", { n })); void load(); }}
        />
      ) : null}
      {offlineFor ? (
        <ConfirmDialog
          title={t("confirmOfflineTitle")} text={t("myOfflineText", { name: offlineFor.name })}
          confirmLabel={busy ? t("processing") : t("takeOffline")} cancelLabel={t("cancel")} busy={isBusy} danger
          onConfirm={doOffline} onCancel={() => setOfflineFor(null)}
        />
      ) : null}
    </div>
  );
}
