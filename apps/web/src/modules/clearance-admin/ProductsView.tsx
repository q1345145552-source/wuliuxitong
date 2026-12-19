"use client";

/**
 * 系统后台「尾货清仓 → 商品」（/staff/clearance/products，尾货清仓第 71 轮）。要「尾货发布」权限（admin 两项都有）。
 *
 * 列表：按状态分标签（草稿、待审核、上架中、已下架，标签上带件数），能按品名搜；每件显示主图、品名、单价和单位、库存、冻结、浏览次数、状态，
 * 被退回的显示退回意见。员工只看到自己发的，有审核权限的人和 admin 看到全部（后端按权限给）；
 * 「是谁发的」只给 admin（后端只给 admin 发人名），有审核权限的员工只看到「我发的」标记。
 * 自己发的点「编辑」进表单（ProductEditor）；别人发的点「查看」看只读详情，有审核权限的人可以在详情里下架。
 * 第 100 轮：所有员工都有发布和审核权限，都看得到全部商品、都能下架任何一件；admin 能编辑任何员工发的（员工只能编辑自己的）；
 *   客户上传的谁都不能在后台改内容（只读详情）。列表多一个「来源」标签，可以按来源筛（员工发布 / 客户上传）。
 * 别人改了尾货数据（实时推送「clearance」）时列表自己重拉；晚回来的旧列表不盖新的。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchClearanceCategories, fetchClearanceProduct, fetchClearanceProducts, offlineClearanceProduct,
  type ClearanceProductList, type ClearanceStaffCategory, type ClearanceStaffProductDetail,
} from "../../services/clearance-admin-api";
import { subscribeRealtime } from "../../services/realtime";
import { Modal } from "../../components/admin/agents/agent-ui";
import { createRequestGate } from "../shared/request-gate";
import { CLEARANCE_STATUSES, type ClearanceStatus } from "./rules";
import type { ClearanceMsgKey } from "./i18n";
import { ProductEditor } from "./ProductEditor";
import { PriceCell, ProductDetails } from "./ProductDetails";
import { notifyClearanceMenu } from "./useClearanceMenu";
import {
  ClearanceFrame, ConfirmDialog, ErrorLine, MineTag, SourceTag, StatusBadge, Thumb, ToastLine, btnDanger, btnGhost, btnPrimary, btnSmall, dim,
  inputStyle, tdStyle, thStyle, type ClearanceCtx,
  note, noteErr, renderNote, type Note,
} from "./ui";

const PAGE_SIZE = 20;

export default function ClearanceProductsView() {
  return (
    <ClearanceFrame need="publish" title="productsTitle">
      {(ctx) => <ProductsBody ctx={ctx} />}
    </ClearanceFrame>
  );
}

function ProductsBody({ ctx }: { ctx: ClearanceCtx }) {
  const { t, err } = ctx;
  const show = (n: Note | null): string => renderNote(n, t, err);
  const [status, setStatus] = useState<ClearanceStatus>("draft");
  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [source, setSource] = useState<"" | "staff" | "seller">("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ClearanceProductList | null>(null);
  const [listError, setListError] = useState<unknown>(null);
  const [categories, setCategories] = useState<ClearanceStaffCategory[]>([]);
  const [editing, setEditing] = useState<{ id: string | null } | null>(null);
  const [viewing, setViewing] = useState<ClearanceStaffProductDetail | null>(null);
  const [busy, setBusy] = useState("");
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [toast, setToast] = useState<Note | null>(null);
  const [confirmOffline, setConfirmOffline] = useState(false);
  const gate = useRef(createRequestGate()).current;
  const isReviewer = ctx.perms.has("clearance_review");
  const isAdmin = ctx.role === "admin";

  const loadList = useCallback(async () => {
    const ticket = gate.begin();
    try {
      const r = await fetchClearanceProducts({ status, q, page, pageSize: PAGE_SIZE, source });
      if (!gate.isCurrent(ticket)) return;
      setData(r);
      setListError(null);
    } catch (e) {
      if (gate.isCurrent(ticket)) setListError(e);
    }
  }, [status, q, page, source, gate]);
  useEffect(() => { void loadList(); }, [loadList]);

  const loadCategories = useCallback(async () => {
    try { setCategories(await fetchClearanceCategories()); } catch { /* 下拉为空时表单会提示选分类；列表照常 */ }
  }, []);
  useEffect(() => { void loadCategories(); }, [loadCategories]);

  // 别人改了（提交、审核、下架、改分类）：列表和分类跟着重拉
  useEffect(() => subscribeRealtime(["clearance"], () => { void loadList(); void loadCategories(); }), [loadList, loadCategories]);

  const run = useCallback(async (tag: string, work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(tag);
    setError(null);
    setToast(null);
    try { await work(); } finally { busyRef.current = false; setBusy(""); }
  }, []);

  /** 能进编辑表单：自己发的；admin 还能编辑别的员工发的（客户上传的谁都不行，第 100 轮） */
  const canEdit = (p: { isMine: boolean; source: string }) => p.source !== "seller" && (p.isMine || isAdmin);

  function open(id: string, editable: boolean) {
    if (busyRef.current) return;
    if (editable) { setEditing({ id }); return; }
    void run(`open:${id}`, async () => {
      try { setViewing(await fetchClearanceProduct(id)); } catch (e) { setError(note("failed", { action: note("actOpen"), reason: noteErr(e) })); }
    });
  }

  function doOffline() {
    const item = viewing;
    if (!item || busyRef.current) return;
    void run("offline", async () => {
      try {
        setViewing(await offlineClearanceProduct(item.id));
        notifyClearanceMenu();
        setToast(note("tOffline"));
        void loadList();
      } catch (e) {
        setError(note("failed", { action: note("actOffline"), reason: noteErr(e) }));
      } finally {
        setConfirmOffline(false);
      }
    });
  }

  if (editing) {
    return (
      <ProductEditor
        key={editing.id ?? "new"}
        ctx={ctx}
        productId={editing.id}
        categories={categories}
        onClose={() => { setEditing(null); void loadList(); }}
        onChanged={() => { void loadList(); }}
      />
    );
  }

  const counts = data?.counts ?? {};
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const isBusy = busy !== "";

  return (
    <div data-products-view>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <button type="button" data-action="new-product" onClick={() => { if (!busyRef.current) setEditing({ id: null }); }} disabled={isBusy} style={dim(btnPrimary, isBusy)}>{t("newProduct")}</button>
        <form
          onSubmit={(e) => { e.preventDefault(); setPage(1); setQ(qInput.trim()); }}
          style={{ display: "flex", gap: 6, alignItems: "center", flex: "1 1 260px", maxWidth: 420 }}
        >
          <input data-search value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder={t("searchPlaceholder")} style={inputStyle} />
          <button type="submit" style={btnGhost}>{t("search")}</button>
          {q ? <button type="button" onClick={() => { setQInput(""); setQ(""); setPage(1); }} style={btnGhost}>{t("clearSearch")}</button> : null}
        </form>
        <select
          data-source-filter
          aria-label={t("colSource")}
          value={source}
          onChange={(e) => { const v = e.target.value; setSource(v === "staff" || v === "seller" ? v : ""); setPage(1); }}
          style={{ ...inputStyle, width: "auto" }}
        >
          <option value="">{t("sourceAll")}</option>
          <option value="staff">{t("source_staff")}</option>
          <option value="seller">{t("source_seller")}</option>
        </select>
        <button type="button" onClick={() => { void loadList(); void loadCategories(); }} style={btnGhost}>{t("refresh")}</button>
      </div>

      <div role="tablist" style={{ display: "flex", gap: 4, borderBottom: "1px solid var(--l-soft)", marginBottom: 12, flexWrap: "wrap" }}>
        {CLEARANCE_STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            data-tab={s}
            aria-selected={status === s}
            onClick={() => { setStatus(s); setPage(1); }}
            style={{
              padding: "8px 14px", border: "none", borderBottom: status === s ? "2px solid var(--c-blue)" : "2px solid transparent",
              background: "transparent", cursor: "pointer", fontSize: 14, fontWeight: status === s ? 700 : 400, color: status === s ? "var(--c-blue)" : "var(--t-body)",
            }}
          >
            {t(`status_${s}` as ClearanceMsgKey)} <span style={{ fontSize: 12, color: "var(--t-muted)" }}>({counts[s] ?? 0})</span>
          </button>
        ))}
      </div>

      <ToastLine text={show(toast)} onClose={() => setToast(null)} />
      <ErrorLine text={show(error)} />
      {listError ? (
        <div>
          <ErrorLine text={t("loadFailed", { reason: err(listError) })} />
          <button type="button" onClick={() => void loadList()} style={btnGhost}>{t("retry")}</button>
        </div>
      ) : null}

      {!data ? (
        listError ? null : <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>
      ) : data.items.length === 0 ? (
        <p data-empty style={{ color: "var(--t-faint)", fontSize: 14 }}>{q ? t("emptySearch") : t("emptyList")}</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--s-alt)" }}>
                <th style={thStyle}>{t("colImage")}</th>
                <th style={thStyle}>{t("colName")}</th>
                <th style={thStyle}>{t("colPrice")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("colStock")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("colFrozen")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("colViews")}</th>
                <th style={thStyle}>{t("colStatus")}</th>
                {isAdmin ? <th style={thStyle}>{t("colPublisher")}</th> : null}
                <th style={thStyle}>{t("colActions")}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((p) => (
                <tr key={p.id} data-product-row={p.id}>
                  <td style={tdStyle}><Thumb url={p.mainImageUrl} alt={p.name} /></td>
                  <td style={{ ...tdStyle, minWidth: 180, overflowWrap: "anywhere" }}>
                    <div style={{ fontWeight: 600, color: "var(--t-strong)" }}>
                      {p.name}
                      {isReviewer && !isAdmin && p.isMine ? <MineTag t={t} /> : null}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--t-muted)", display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>{p.categoryName}<SourceTag source={p.source} t={t} /></div>
                    {p.rejectComment ? (
                      <div data-row-reject style={{ marginTop: 4, fontSize: 12, color: "var(--c-red-deep)", whiteSpace: "pre-wrap" }}>{t("rejectComment")}{t("colon")}{p.rejectComment}</div>
                    ) : null}
                  </td>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}><PriceCell ctx={ctx} p={p} /></td>
                  <td style={{ ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{p.stock.toLocaleString("en-US")}</td>
                  <td style={{ ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{p.frozenQty.toLocaleString("en-US")}</td>
                  <td style={{ ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{p.viewCount.toLocaleString("en-US")}</td>
                  <td style={tdStyle}><StatusBadge status={p.status} t={t} /></td>
                  {isAdmin ? <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{p.createdByName ?? ""}<div style={{ fontSize: 11, color: "var(--t-muted)" }}>{p.createdBy}</div></td> : null}
                  <td style={tdStyle}>
                    <button type="button" data-open={p.id} onClick={() => open(p.id, canEdit(p))} disabled={isBusy} style={dim(btnSmall, isBusy)}>
                      {busy === `open:${p.id}` ? t("loading") : canEdit(p) ? t("edit") : t("view")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "flex-end", marginTop: 10, fontSize: 13, color: "var(--t-muted)" }}>
            <span>{t("pageInfo", { total, page, pages })}</span>
            <button type="button" onClick={() => setPage((n) => Math.max(1, n - 1))} disabled={page <= 1} style={dim(btnSmall, page <= 1)}>{t("prevPage")}</button>
            <button type="button" onClick={() => setPage((n) => Math.min(pages, n + 1))} disabled={page >= pages} style={dim(btnSmall, page >= pages)}>{t("nextPage")}</button>
          </div>
        </div>
      )}

      {viewing ? (
        <Modal wide onClose={() => { if (!busyRef.current) setViewing(null); }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 12 }}>
            <h3 style={{ margin: 0 }}>{t("viewTitle")}</h3>
            <div style={{ display: "flex", gap: 8 }}>
              {isReviewer && (viewing.status === "listed" || viewing.status === "pending") ? (
                <button type="button" data-action="offline" onClick={() => { if (!busyRef.current) setConfirmOffline(true); }} disabled={isBusy} style={dim(btnDanger, isBusy)}>{t("takeOffline")}</button>
              ) : null}
              <button type="button" onClick={() => setViewing(null)} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("close")}</button>
            </div>
          </div>
          <ErrorLine text={show(error)} />
          <ToastLine text={show(toast)} onClose={() => setToast(null)} />
          {viewing.source === "seller" ? <div data-seller-readonly style={{ marginBottom: 10, padding: "8px 12px", borderRadius: 8, background: "var(--s-alt)", color: "var(--t-muted)", fontSize: 13 }}>{t("sellerReadonly")}</div> : null}
          <ProductDetails ctx={ctx} item={viewing} />
        </Modal>
      ) : null}
      {confirmOffline && viewing ? (
        <ConfirmDialog
          title={t("confirmOfflineTitle")} text={t("confirmOfflineText", { name: viewing.name })}
          confirmLabel={busy === "offline" ? t("processing") : t("takeOffline")} cancelLabel={t("cancel")} busy={isBusy} danger
          onConfirm={doOffline} onCancel={() => setConfirmOffline(false)}
        />
      ) : null}
    </div>
  );
}
