/**
 * 录入「数不太正常」的提醒框（2026-12-22 老板：不拦死，点「我核对过，确实是这个数」才存）。
 *
 * 全站共用一个：保存请求碰到后端 409（data.sanityConfirm）时由 sanity-fetch.ts 调出来，
 * 不挂在任何一个页面的 React 树上 —— 超管 / 员工 / 客户 / 手机页面、弹窗里套弹窗，都是同一个框，盖在最上面。
 * 语言跟页面走：<html lang="th…"> 泰文、"en…" 英文（手机 app 的两种界面），其余中文。
 *
 * 防手滑（教训 42）：打开时焦点在「回去改」上，回车 / Esc 都不会误点成确认；要确认得明确点那个按钮。
 * 按钮颜色写在 style 里：全站样式会把没写 background 的按钮一律涂成主色。
 */
import {
  SANITY_DIALOG_TEXT,
  sanityIssueText,
  type SanityConfirmPayload,
  type SanityLanguage,
} from "../../../../../packages/shared-types/waybill-sanity";

export function pageSanityLanguage(): SanityLanguage {
  if (typeof document === "undefined") return "zh";
  const lang = document.documentElement.lang || "";
  // 手机 app 有泰文 / 英文两种界面（language-provider 把 <html lang> 设成 th / en），网页是中文
  if (/^th/i.test(lang)) return "th";
  if (/^en/i.test(lang)) return "en";
  return "zh";
}

let queue: Promise<unknown> = Promise.resolve();

/** 弹提醒框，录入员点「我核对过」→ true，点「回去改」/ Esc / 点框外 → false。同时来好几个就一个一个弹 */
export function askSanityConfirm(payload: SanityConfirmPayload, language: SanityLanguage = pageSanityLanguage()): Promise<boolean> {
  const run = () => showDialog(payload, language);
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

function showDialog(payload: SanityConfirmPayload, language: SanityLanguage): Promise<boolean> {
  if (typeof document === "undefined") return Promise.resolve(false);
  const text = SANITY_DIALOG_TEXT[language];
  return new Promise<boolean>((resolve) => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const overlay = document.createElement("div");
    overlay.setAttribute("data-sanity-dialog", "");
    overlay.style.cssText = [
      "position:fixed", "inset:0", "z-index:2147483000", "background:rgba(15,23,42,0.45)",
      "display:flex", "align-items:center", "justify-content:center", "padding:16px", "box-sizing:border-box",
    ].join(";");

    const panel = document.createElement("div");
    panel.setAttribute("role", "alertdialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-labelledby", "sanity-dialog-title");
    panel.setAttribute("aria-describedby", "sanity-dialog-body");
    panel.style.cssText = [
      "background:#ffffff", "color:#1f2937", "border-radius:12px", "box-shadow:0 20px 50px rgba(15,23,42,0.25)",
      "width:100%", "max-width:480px", "max-height:90vh", "overflow:auto", "padding:20px",
      "box-sizing:border-box", "font-size:15px", "line-height:1.6", "text-align:left",
    ].join(";");

    const title = document.createElement("div");
    title.id = "sanity-dialog-title";
    title.textContent = text.title;
    title.style.cssText = "font-size:17px;font-weight:700;color:#b45309;margin-bottom:6px";
    panel.appendChild(title);

    if (payload.sanityLabel) {
      const label = document.createElement("div");
      label.textContent = payload.sanityLabel;
      label.style.cssText = "font-size:14px;color:#6b7280;margin-bottom:8px;word-break:break-all";
      panel.appendChild(label);
    }

    const body = document.createElement("div");
    body.id = "sanity-dialog-body";
    const intro = document.createElement("div");
    intro.textContent = text.intro;
    intro.style.cssText = "margin-bottom:6px";
    body.appendChild(intro);
    const list = document.createElement("ul");
    list.style.cssText = "margin:0 0 4px;padding-left:20px";
    for (const issue of payload.sanityIssues) {
      const li = document.createElement("li");
      li.textContent = sanityIssueText(issue, language);
      li.style.cssText = "margin:2px 0;font-weight:600";
      list.appendChild(li);
    }
    body.appendChild(list);
    panel.appendChild(body);

    const buttons = document.createElement("div");
    buttons.style.cssText = "display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end;margin-top:16px";
    const makeButton = (label: string, primary: boolean) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.style.cssText = [
        `background:${primary ? "#b45309" : "#ffffff"}`, `color:${primary ? "#ffffff" : "#1f2937"}`,
        `border:1px solid ${primary ? "#b45309" : "#d1d5db"}`, "border-radius:8px", "padding:10px 16px",
        "min-height:44px", "font-size:15px", "font-weight:600", "cursor:pointer", "flex:1 1 180px", "max-width:100%",
      ].join(";");
      return b;
    };
    const cancel = makeButton(text.cancel, false);
    const confirm = makeButton(text.confirm, true);
    cancel.setAttribute("data-sanity-cancel", "");
    confirm.setAttribute("data-sanity-confirm", "");
    buttons.appendChild(cancel);
    buttons.appendChild(confirm);
    panel.appendChild(buttons);
    overlay.appendChild(panel);

    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      try { previousFocus?.focus?.(); } catch { /* 原来那个元素可能已经没了 */ }
      resolve(ok);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); return; }
      // 焦点只在两个按钮之间转（Tab / Shift+Tab），不跑到底下被盖住的表单里
      if (e.key === "Tab") {
        e.preventDefault();
        (document.activeElement === cancel ? confirm : cancel).focus();
      }
    };
    cancel.addEventListener("click", () => finish(false));
    confirm.addEventListener("click", () => finish(true));
    overlay.addEventListener("click", (e) => { if (e.target === overlay) finish(false); });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    cancel.focus();
  });
}
