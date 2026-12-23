"use client";

/**
 * 员工端语言开关的 React 钩子（第 106 轮）。词条在 messages/，不碰 React 的那些在 lang.ts。
 *
 * - useStaffLang()：当前语言 + 取词函数 t；服务端那一帧按默认中文画（读不到 localStorage），进了浏览器再换成记下来的语言。
 * - staffTextNow / staffErrorNow：给 useCallback 里、事件回调里用的「现在的语言」版本（直接读本地记下的语言），
 *   不用把 t 塞进依赖 —— 塞进去的话切一下语言，页面上那些「依赖变了就重新拉数据」的 effect 会白跑一遍，还会清掉员工正在填的东西。
 */
import { useCallback, useSyncExternalStore } from "react";
import { DEFAULT_STAFF_LANG, STAFF_LANG_STORAGE_KEY, isStaffLang, type StaffLang } from "./lang";
import { staffText, type StaffMsgKey } from "./messages";
import { translateStaffError, translateStaffNotice } from "./server-errors";

/** 同一个标签页里切换语言时通知别的组件（storage 事件只在别的标签页触发） */
const LANG_EVENT = "dh-staff-lang-change";

/** 读记下来的语言。读不到、读到乱的都回默认中文；localStorage 本身抛错（无痕、关了网站数据）也一样 */
export function readStaffLang(): StaffLang {
  if (typeof window === "undefined") return DEFAULT_STAFF_LANG;
  try {
    const v = window.localStorage.getItem(STAFF_LANG_STORAGE_KEY);
    return isStaffLang(v) ? v : DEFAULT_STAFF_LANG;
  } catch {
    return DEFAULT_STAFF_LANG;
  }
}

export function saveStaffLang(lang: StaffLang): void {
  try {
    window.localStorage.setItem(STAFF_LANG_STORAGE_KEY, lang);
  } catch {
    /* 记不住就只在这次打开里生效 */
  }
  window.dispatchEvent(new Event(LANG_EVENT));
}

function subscribeLang(callback: () => void): () => void {
  const onStorage = (e: StorageEvent) => { if (e.key === STAFF_LANG_STORAGE_KEY) callback(); };
  window.addEventListener(LANG_EVENT, callback);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(LANG_EVENT, callback);
    window.removeEventListener("storage", onStorage);
  };
}

export type StaffT = (key: StaffMsgKey, vars?: Record<string, string | number>) => string;

export function useStaffLang(): { lang: StaffLang; setLang: (lang: StaffLang) => void; t: StaffT } {
  const lang = useSyncExternalStore(subscribeLang, readStaffLang, () => DEFAULT_STAFF_LANG);
  const t = useCallback<StaffT>((key, vars) => staffText(lang, key, vars), [lang]);
  return { lang, setLang: saveStaffLang, t };
}

/** 回调里用：按现在的语言取一句 */
export const staffTextNow: StaffT = (key, vars) => staffText(readStaffLang(), key, vars);

/**
 * 回调里用：catch 到的东西 → 现在语言的一句话。
 * 中文跟原来一模一样：是 Error 就给它的 message，不是就给 fallback 那句中文；泰语把后台的中文原话对成泰语。
 */
export function staffErrorNow(e: unknown, fallback: StaffMsgKey): string {
  const lang = readStaffLang();
  return e instanceof Error ? translateStaffError(e.message, lang) : staffText(lang, fallback);
}

/** 回调里用：后台给的提醒（不是报错）→ 现在的语言，对不上照原话 */
export function staffNoticeNow(raw: string): string {
  return translateStaffNotice(raw, readStaffLang());
}
