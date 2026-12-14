"use client";

/**
 * 尾货清仓后台页面的语言开关（词条在 messages.ts，那份不碰 React，测试脚本直接读）。
 * 默认泰语；选过以后记在浏览器本地，刷新、换页都还是那个语言。
 */
import { useCallback, useSyncExternalStore } from "react";
import {
  DEFAULT_CLEARANCE_LANG, LANG_STORAGE_KEY, clearanceText, isClearanceLang,
  type ClearanceLang, type ClearanceMsgKey,
} from "./messages";

export * from "./messages";

/** 同一个标签页里切换语言时通知别的组件（storage 事件只在别的标签页触发） */
const LANG_EVENT = "dh-clearance-lang-change";

/** 读记下来的语言。读不到、读到乱的都回默认泰语；localStorage 本身抛错（无痕、关了网站数据）也一样 */
export function readClearanceLang(): ClearanceLang {
  try {
    const v = window.localStorage.getItem(LANG_STORAGE_KEY);
    return isClearanceLang(v) ? v : DEFAULT_CLEARANCE_LANG;
  } catch {
    return DEFAULT_CLEARANCE_LANG;
  }
}

export function saveClearanceLang(lang: ClearanceLang): void {
  try {
    window.localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    /* 记不住就只在这次打开里生效 */
  }
  window.dispatchEvent(new Event(LANG_EVENT));
}

function subscribeLang(callback: () => void): () => void {
  const onStorage = (e: StorageEvent) => { if (e.key === LANG_STORAGE_KEY) callback(); };
  window.addEventListener(LANG_EVENT, callback);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(LANG_EVENT, callback);
    window.removeEventListener("storage", onStorage);
  };
}

export type ClearanceT = (key: ClearanceMsgKey, vars?: Record<string, string | number>) => string;

/** 当前语言 + 取词函数。服务端那一帧按默认泰语画（读不到 localStorage） */
export function useClearanceLang(): { lang: ClearanceLang; setLang: (lang: ClearanceLang) => void; t: ClearanceT } {
  const lang = useSyncExternalStore(subscribeLang, readClearanceLang, () => DEFAULT_CLEARANCE_LANG);
  const t = useCallback<ClearanceT>((key, vars) => clearanceText(lang, key, vars), [lang]);
  return { lang, setLang: saveClearanceLang, t };
}
