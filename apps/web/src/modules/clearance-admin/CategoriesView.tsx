"use client";

/**
 * 系统后台「尾货清仓 → 分类」（/staff/clearance/categories，尾货清仓第 71 轮）。只给 admin。
 * 列表、增加、改名、上移下移、删除。还有商品在用的分类，删除按钮变灰并显示在用的件数（后端删除时也会再核一次）。
 * 分类名本身是泰语（给客户看），切换语言时不翻译。
 * 一次只做一件事，连点只发一次；上移下移先在页面上换好，失败放回原来的顺序；删除先出页面里的确认框。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  createClearanceCategory, deleteClearanceCategory, fetchClearanceCategories, renameClearanceCategory, reorderClearanceCategories,
  type ClearanceStaffCategory,
} from "../../services/clearance-admin-api";
import { subscribeRealtime } from "../../services/realtime";
import { createRequestGate } from "../shared/request-gate";
import { checkCategoryName, moveItem } from "./rules";
import {
  ClearanceFrame, ConfirmDialog, ErrorLine, ToastLine, btnGhost, btnPrimary, btnSmall, dim, inputStyle, tdStyle, thStyle, type ClearanceCtx,
  note, noteErr, renderNote, type Note,
} from "./ui";

export default function ClearanceCategoriesView() {
  return (
    <ClearanceFrame need="admin" title="categoriesTitle">
      {(ctx) => <CategoriesBody ctx={ctx} />}
    </ClearanceFrame>
  );
}

const clearanceApi = {
  list: fetchClearanceCategories, create: createClearanceCategory, rename: renameClearanceCategory,
  reorder: reorderClearanceCategories, remove: deleteClearanceCategory,
};

export function CategoriesBody({ ctx, api = clearanceApi, topic = "clearance" }: {
  ctx: Pick<ClearanceCtx, "t" | "err">;
  api?: Omit<typeof clearanceApi, "remove"> & { remove: (id: string) => Promise<unknown> };
  topic?: "clearance" | "sourcing";
}) {
  const { t, err } = ctx;
  const show = (n: Note | null): string => renderNote(n, t, err);
  const [items, setItems] = useState<ClearanceStaffCategory[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ClearanceStaffCategory | null>(null);
  const [busy, setBusy] = useState("");
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [toast, setToast] = useState<Note | null>(null);
  const gate = useRef(createRequestGate()).current;

  const load = useCallback(async () => {
    const ticket = gate.begin();
    try {
      const list = await api.list();
      if (!gate.isCurrent(ticket)) return;
      setItems(list);
      setLoadError(null);
    } catch (e) {
      if (gate.isCurrent(ticket)) setLoadError(e);
    }
  }, [gate, api]);
  useEffect(() => { void load(); }, [load]);
  // 别人加了商品（件数变了）或者另一位管理员改了分类：重拉；正在做事时不重拉，免得盖掉页面上刚换好的顺序
  useEffect(() => subscribeRealtime([topic], () => { if (!busyRef.current) void load(); }), [load, topic]);

  const run = useCallback(async (tag: string, work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(tag);
    setError(null);
    setToast(null);
    try { await work(); } finally { busyRef.current = false; setBusy(""); }
  }, []);

  function add() {
    if (busyRef.current) return;
    const c = checkCategoryName(newName);
    if (!c.ok) { setToast(null); setError(note(c.error)); return; }
    void run("add", async () => {
      try {
        const item = await api.create(c.name);
        setItems((cur) => [...(cur ?? []).filter((x) => x.id !== item.id), item]);
        setNewName("");
        setToast(note("tCategoryAdded"));
      } catch (e) {
        setError(note("failed", { action: note("actAddCategory"), reason: noteErr(e) }));
      }
    });
  }

  function saveRename() {
    const target = editing;
    if (!target || busyRef.current) return;
    const c = checkCategoryName(target.name);
    if (!c.ok) { setToast(null); setError(note(c.error)); return; }
    void run(`rename:${target.id}`, async () => {
      try {
        const r = await api.rename(target.id, c.name);
        setItems((cur) => (cur ?? []).map((x) => (x.id === r.id ? { ...x, name: r.name } : x)));
        setEditing(null);
        setToast(note("tRenamed"));
      } catch (e) {
        setError(note("failed", { action: note("actRename"), reason: noteErr(e) }));
      }
    });
  }

  function move(index: number, direction: "up" | "down") {
    if (busyRef.current || !items) return;
    const next = moveItem(items, index, direction);
    if (!next) return;
    const before = items;
    void run(`move:${items[index].id}`, async () => {
      setItems(next);
      try {
        setItems(await api.reorder(next.map((x) => x.id)));
        setToast(note("tReordered"));
      } catch (e) {
        setItems(before);
        setError(note("failed", { action: note("actReorder"), reason: noteErr(e) }));
      }
    });
  }

  function doDelete() {
    const target = confirmDelete;
    if (!target || busyRef.current) return;
    void run(`delete:${target.id}`, async () => {
      try {
        await api.remove(target.id);
        setItems((cur) => (cur ?? []).filter((x) => x.id !== target.id));
        setToast(note("tDeleted"));
      } catch (e) {
        setError(note("failed", { action: note("actDelete"), reason: noteErr(e) }));
        void load(); // 件数可能变了（刚有人放了商品进来），拉一次最新的
      } finally {
        setConfirmDelete(null);
      }
    });
  }

  const isBusy = busy !== "";

  return (
    <div data-categories-view>
      <form onSubmit={(e) => { e.preventDefault(); add(); }} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12, maxWidth: 560 }}>
        <input data-new-category value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t("newCategoryPlaceholder")} disabled={isBusy} style={{ ...inputStyle, flex: "1 1 240px", width: "auto" }} />
        <button type="submit" data-action="add-category" disabled={isBusy} style={dim(btnPrimary, isBusy)}>{busy === "add" ? t("saving") : t("addCategory")}</button>
        <button type="button" onClick={() => void load()} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("refresh")}</button>
      </form>
      <ToastLine text={show(toast)} onClose={() => setToast(null)} />
      <ErrorLine text={show(error)} />
      {loadError ? (
        <div>
          <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
          <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
        </div>
      ) : null}
      {items === null ? (loadError ? null : <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>)
        : items.length === 0 ? <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("catEmpty")}</p>
          : (
            <div style={{ overflowX: "auto" }}>
              <table className="a3-table" style={{ width: "100%", maxWidth: 900, borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ background: "var(--s-alt)" }}>
                    <th style={thStyle}>{t("colOrder")}</th>
                    <th style={thStyle}>{t("colCategoryName")}</th>
                    <th style={{ ...thStyle, textAlign: "right" }}>{t("colProductCount")}</th>
                    <th style={thStyle}>{t("colActions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((c, i) => (
                    <tr key={c.id} data-category-row={c.id}>
                      <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{i + 1}</td>
                      <td style={{ ...tdStyle, minWidth: 220 }}>
                        {editing?.id === c.id ? (
                          <form onSubmit={(e) => { e.preventDefault(); saveRename(); }} style={{ display: "flex", gap: 6 }}>
                            <input data-rename-input autoFocus value={editing.name} onChange={(e) => setEditing({ id: c.id, name: e.target.value })} disabled={isBusy} style={inputStyle} />
                            <button type="submit" data-action="rename-save" disabled={isBusy} style={dim(btnSmall, isBusy)}>{busy === `rename:${c.id}` ? t("saving") : t("save")}</button>
                            <button type="button" onClick={() => setEditing(null)} disabled={isBusy} style={dim(btnSmall, isBusy)}>{t("cancel")}</button>
                          </form>
                        ) : c.name}
                      </td>
                      <td style={{ ...tdStyle, textAlign: "right", whiteSpace: "nowrap" }}>{t("productCount", { n: c.productCount })}</td>
                      <td style={tdStyle}>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                          <button type="button" data-action="rename" onClick={() => { if (!busyRef.current) { setError(null); setEditing({ id: c.id, name: c.name }); } }} disabled={isBusy} style={dim(btnSmall, isBusy)}>{t("rename")}</button>
                          <button type="button" data-action="up" onClick={() => move(i, "up")} disabled={isBusy || i === 0} style={dim(btnSmall, isBusy || i === 0)}>{t("moveUp")}</button>
                          <button type="button" data-action="down" onClick={() => move(i, "down")} disabled={isBusy || i === items.length - 1} style={dim(btnSmall, isBusy || i === items.length - 1)}>{t("moveDown")}</button>
                          <button
                            type="button"
                            data-action="delete"
                            onClick={() => { if (!busyRef.current && c.productCount === 0) { setError(null); setConfirmDelete(c); } }}
                            disabled={isBusy || c.productCount > 0}
                            style={dim({ ...btnSmall, borderColor: "var(--c-red)", color: "var(--c-red)" }, isBusy || c.productCount > 0)}
                          >
                            {t("deleteCategory")}
                          </button>
                          {c.productCount > 0 ? <span data-in-use style={{ fontSize: 12, color: "var(--t-muted)" }}>{t("inUse", { n: c.productCount })}</span> : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      {confirmDelete ? (
        <ConfirmDialog
          title={t("confirmDeleteCategoryTitle")} text={t("confirmDeleteCategory", { name: confirmDelete.name })}
          confirmLabel={busy.startsWith("delete:") ? t("processing") : t("deleteCategory")} cancelLabel={t("cancel")} busy={isBusy} danger
          onConfirm={doDelete} onCancel={() => setConfirmDelete(null)}
        />
      ) : null}
    </div>
  );
}
