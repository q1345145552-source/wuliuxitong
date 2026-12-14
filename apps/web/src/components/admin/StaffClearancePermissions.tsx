"use client";

/**
 * 管理员「员工管理」里每个员工的两个尾货勾选：尾货发布、尾货审核（2026-12-14，尾货清仓第 71 轮；需求定稿第 4 条）。
 * 这里跟着后台其他老页面用中文。
 *
 * - 名单一次拉全（/admin/clearance-permissions/list），员工列表变了（加人、删人、刷新）再拉一次。
 * - 勾上或取消马上保存：先在页面上改好再发；失败回到原来的样子，并在那个员工下面提示后端给的原因。
 * - 同一个员工同一项正在存的时候再点不发第二次（按「员工:权限」记着）；不同员工、不同项可以同时存。
 * - 关掉以后那个员工下一次调尾货接口就被拒，刷新页面菜单也就没了（后端现读权限，不用重新登录）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchStaffClearancePermissions, setStaffClearancePermission, type StaffClearancePermissionRow,
} from "../../services/clearance-admin-api";
import type { ClearancePermission } from "../../modules/clearance-admin/rules";

const LABELS: Record<ClearancePermission, string> = { clearance_publish: "尾货发布", clearance_review: "尾货审核" };
const ORDER: ClearancePermission[] = ["clearance_publish", "clearance_review"];

export interface StaffClearancePermsState {
  rows: Map<string, StaffClearancePermissionRow>;
  loadError: string;
  saving: ReadonlySet<string>;
  errors: ReadonlyMap<string, string>;
  toggle: (userId: string, permission: ClearancePermission, enabled: boolean) => void;
}

function message(e: unknown): string {
  return e instanceof Error && e.message ? e.message : "未知错误";
}

/** 放在员工管理那一段的最上面调一次；reloadKey 变了（员工名单变了）就重拉 */
export function useStaffClearancePermissions(reloadKey: string, enabled: boolean): StaffClearancePermsState {
  const [rows, setRows] = useState<Map<string, StaffClearancePermissionRow>>(new Map());
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  const savingRef = useRef(new Set<string>());
  const seq = useRef(0);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  useEffect(() => {
    if (!enabled) return;
    const mine = ++seq.current;
    void (async () => {
      try {
        const list = await fetchStaffClearancePermissions();
        // 正在存的那几格不拿旧名单盖掉
        if (mine !== seq.current) return;
        setRows((cur) => {
          const next = new Map(list.map((r) => [r.userId, r]));
          for (const key of savingRef.current) {
            const [uid] = key.split("|");
            const old = cur.get(uid);
            if (old && next.has(uid)) next.set(uid, old);
          }
          return next;
        });
        setLoadError("");
      } catch (e) {
        if (mine === seq.current) setLoadError(`尾货权限没拉到：${message(e)}`);
      }
    })();
  }, [reloadKey, enabled]);

  const toggle = useCallback((userId: string, permission: ClearancePermission, value: boolean) => {
    const key = `${userId}|${permission}`;
    if (savingRef.current.has(key)) return;
    savingRef.current.add(key);
    setSaving(new Set(savingRef.current));
    setErrors((m) => { const n = new Map(m); n.delete(userId); return n; });
    const before = rowsRef.current.get(userId);
    if (!before) { savingRef.current.delete(key); setSaving(new Set(savingRef.current)); return; }
    const previous = before.permissions[permission];
    setRows((cur) => {
      const now = cur.get(userId);
      if (!now) return cur;
      const n = new Map(cur);
      n.set(userId, { ...now, permissions: { ...now.permissions, [permission]: value } });
      return n;
    });
    void (async () => {
      try {
        const saved = await setStaffClearancePermission(userId, permission, value);
        setRows((cur) => {
          const n = new Map(cur);
          const now = cur.get(userId);
          // 另一项也许正在存：只认这一项的结果，另一项保留页面上的样子
          n.set(userId, now ? { ...now, permissions: { ...now.permissions, [permission]: saved.permissions[permission] } } : saved);
          return n;
        });
      } catch (e) {
        setRows((cur) => {
          const now = cur.get(userId);
          if (!now) return cur;
          const n = new Map(cur);
          n.set(userId, { ...now, permissions: { ...now.permissions, [permission]: previous } });
          return n;
        });
        setErrors((m) => new Map(m).set(userId, `「${LABELS[permission]}」${value ? "勾选" : "取消"}没有成功：${message(e)}`));
      } finally {
        savingRef.current.delete(key);
        setSaving(new Set(savingRef.current));
      }
    })();
  }, []);

  return { rows, loadError, saving, errors, toggle };
}

/** 一个员工那一行里的两个勾选 */
export function StaffClearancePermissionChecks({ userId, state }: { userId: string; state: StaffClearancePermsState }) {
  const row = state.rows.get(userId);
  const err = state.errors.get(userId);
  return (
    <div data-clearance-perms={userId} style={{ marginTop: 10, paddingTop: 8, borderTop: "1px dashed var(--l-soft)", display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
      <span style={{ color: "var(--t-muted)" }}>App 尾货清仓：</span>
      {ORDER.map((p) => {
        const key = `${userId}|${p}`;
        const busy = state.saving.has(key);
        return (
          <label key={p} style={{ display: "inline-flex", gap: 6, alignItems: "center", cursor: row && !busy ? "pointer" : "not-allowed", opacity: row ? 1 : 0.5 }}>
            <input
              type="checkbox"
              data-permission={p}
              checked={row?.permissions[p] ?? false}
              disabled={!row || busy}
              onChange={(e) => state.toggle(userId, p, e.target.checked)}
            />
            {LABELS[p]}
            {busy ? <span style={{ fontSize: 12, color: "var(--t-faint)" }}>保存中…</span> : null}
          </label>
        );
      })}
      {!row && !state.loadError ? <span style={{ fontSize: 12, color: "var(--t-faint)" }}>加载中…</span> : null}
      {err ? <span role="alert" style={{ fontSize: 12, color: "var(--c-red-deep)", background: "var(--c-red-bg)", padding: "2px 8px", borderRadius: 6 }}>{err}</span> : null}
    </div>
  );
}
