"use client";

/**
 * 网站客户后台「我的尾货」的语言开关（第 101 轮）。
 * 词条跟尾货后台共用 modules/clearance-admin/messages.ts（my 开头的是这一页新加的；单位、图片提示、页码这些直接借后台那份）。
 * 跟后台分开记：后台员工默认泰语，这里卖家以中国客户为主，默认中文；选过以后记在浏览器本地（MY_CLEARANCE_LANG_KEY）。
 */
import { useCallback, useSyncExternalStore } from "react";
import type { ClearanceT } from "../clearance-admin/i18n";
import { clearanceText, isClearanceLang, type ClearanceLang } from "../clearance-admin/messages";
import { MY_CLEARANCE_DEFAULT_LANG, MY_CLEARANCE_LANG_KEY } from "./rules";

const LANG_EVENT = "dh-client-clearance-lang-change";

export function readMyClearanceLang(): ClearanceLang {
  try {
    const v = window.localStorage.getItem(MY_CLEARANCE_LANG_KEY);
    return isClearanceLang(v) ? v : MY_CLEARANCE_DEFAULT_LANG;
  } catch {
    return MY_CLEARANCE_DEFAULT_LANG;
  }
}

export function saveMyClearanceLang(lang: ClearanceLang): void {
  try {
    window.localStorage.setItem(MY_CLEARANCE_LANG_KEY, lang);
  } catch {
    /* 记不住就只在这次打开里生效 */
  }
  window.dispatchEvent(new Event(LANG_EVENT));
}

function subscribe(callback: () => void): () => void {
  const onStorage = (e: StorageEvent) => { if (e.key === MY_CLEARANCE_LANG_KEY) callback(); };
  window.addEventListener(LANG_EVENT, callback);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(LANG_EVENT, callback);
    window.removeEventListener("storage", onStorage);
  };
}

/** 当前语言 + 取词函数。服务端那一帧按默认中文画 */
export function useMyClearanceLang(): { lang: ClearanceLang; setLang: (lang: ClearanceLang) => void; t: ClearanceT } {
  const lang = useSyncExternalStore(subscribe, readMyClearanceLang, () => MY_CLEARANCE_DEFAULT_LANG);
  const t = useCallback<ClearanceT>((key, vars) => clearanceText(lang, key, vars), [lang]);
  return { lang, setLang: saveMyClearanceLang, t };
}
