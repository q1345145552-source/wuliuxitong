/**
 * 尾货清仓后台页面的提示 / 报错（第 71 轮）。纯函数，不碰 React，测试可以直接引。
 */
import type { ClearanceMsgKey, ClearanceT } from "./i18n";

/**
 * 页面上的提示 / 报错一律先存「词条键 + 参数」（Note），显示的时候再按当前语言翻：
 * 切换语言后，已经显示着的提示也跟着换（后台返回的原因同样存原始错误，显示时再翻）。
 */
export type NoteArg = string | number | Note | { error: unknown };
export type Note = { key: ClearanceMsgKey; vars?: Record<string, NoteArg> } | readonly Note[];

export function note(key: ClearanceMsgKey, vars?: Record<string, NoteArg>): Note {
  return vars ? { key, vars } : { key };
}

/** 后台 / 网络错误，显示时再按当前语言翻 */
export function noteErr(e: unknown): { error: unknown } {
  return { error: e };
}

export function renderNote(n: Note | null, t: ClearanceT, err: (e: unknown) => string): string {
  if (!n) return "";
  if (Array.isArray(n)) return n.map((x: Note) => renderNote(x, t, err)).join("\n");
  const one = n as { key: ClearanceMsgKey; vars?: Record<string, NoteArg> };
  if (!one.vars) return t(one.key);
  const vars: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(one.vars)) {
    vars[k] = typeof v === "string" || typeof v === "number" ? v : "error" in v ? err((v as { error: unknown }).error) : renderNote(v as Note, t, err);
  }
  return t(one.key, vars);
}
