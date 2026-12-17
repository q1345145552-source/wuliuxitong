// Round 79 (2026-12-14): every /m page has one slim bar instead of the "Double H Cargo + language" bar.
// Renders the real shell, login page and account page (Thai and English) with stubbed hooks and data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import messages from "../apps/web/src/app/m/messages.json";
import { mobileServices } from "../apps/web/src/app/m/services";
import * as requestDeadline from "../apps/web/src/modules/shared/request-deadline";

type Language = "th" | "en";
type Row = Record<string, any>;
const root = "apps/web/src/app/m/";
const webRequire = createRequire(resolve("apps/web/package.json"));
const React = webRequire("react");
const { renderToStaticMarkup } = webRequire("react-dom/server");
const css = new Proxy({}, { get: (_target, key) => key });

function load(file: string, modules: Record<string, unknown>) {
  const code = ts.transpileModule(readFileSync(root + file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports: Row = {};
  runInNewContext(code, {
    exports, console, setTimeout, clearTimeout,
    require: (name: string) => name in modules ? modules[name] : name.endsWith(".css") ? { __esModule: true, default: css } : webRequire(name),
  });
  return exports;
}

let language: Language = "th";
let pathname = "/m";
const t = (key: keyof typeof messages.th) => messages[language][key] ?? assert.fail(`missing ${String(key)}`);
const useLanguage = () => ({ language, changeLanguage: () => undefined, t });
const router = { back() {}, replace() {}, push() {} };
const shell = load("mobile-shell.tsx", {
  "next/navigation": { usePathname: () => pathname, useParams: () => ({}), useRouter: () => router },
  "./language-provider": { useLanguage },
  "./services": { mobileServices },
  "./use-customer-access": { useCustomerAccess: () => ({ state: "allowed", guest: false, retry() {} }) },
  "./customer-session": { readCustomerSession: () => null },
  "./notification-provider": { NotificationProvider: ({ children }: Row) => children, useNotifications: () => ({ count: 0 }) },
  "./notification-store": { notificationBadge: String },
  "./use-chat-unread": { useChatUnread: () => 0 },
  "./push": { PUSH_OPENED: "push-opened", setPushContext() {}, startPush() {}, takePushOpened: () => null },
});
const renderShell = (path: string) => { pathname = path; return renderToStaticMarkup(React.createElement(shell.MobileShell, null, "content")) as string; };
const headers = (html: string) => html.match(/<header[\s\S]*?<\/header>/g) ?? [];

for (const lang of ["th", "en"] as const) {
  language = lang;
  const words = messages[lang];
  // No page draws the old brand + language bar.
  for (const path of ["/m", "/m/orders", "/m/notifications", "/m/account", "/m/messages", "/m/login", "/m/privacy", "/m/clearance", "/m/orders/GZ1", "/m/prealert", "/m/ledger"]) {
    const html = renderShell(path);
    assert.doesNotMatch(html, /class="header"|brandDot|subHeader/, `${path}: old bars gone`);
    assert.doesNotMatch(html, /role="group"[^>]*aria-label="[^"]*"[^>]*>\s*<button[^>]*lang="th"/, `${path}: no language switch in the shell`);
    assert.ok(headers(html).length <= 1, `${path}: at most one bar`);
  }
  // Home: the round H mark and the brand, nothing else.
  assert.deepEqual(headers(renderShell("/m")), ['<header class="bar"><span class="logo" aria-hidden="true">H</span><h1>Double H Cargo</h1></header>']);
  // Other bottom tabs: title only, no back button. The chat page keeps its own bar (messages/page.tsx), the login page has none.
  for (const [path, key] of [["/m/notifications", "notifications"], ["/m/account", "account"]] as const) {
    assert.deepEqual(headers(renderShell(path)), [`<header class="bar"><h1>${words[key]}</h1></header>`], path);
  }
  assert.deepEqual(headers(renderShell("/m/messages")), []);
  assert.deepEqual(headers(renderShell("/m/login")), []);
  // Deeper pages: back button (screen-reader label "back") + the same titles as before, one line.
  const deeper: [string, keyof typeof messages.th][] = [
    ["/m/orders", "tracking"], ["/m/orders/GZ1", "timeline"], ["/m/prealert", "prealert"], ["/m/prealert/review", "reviewTitle"],
    ["/m/addresses", "addresses"], ["/m/china-warehouse", "chinaWarehouseTitle"], ["/m/account/password", "security"],
    ["/m/clearance", "clearance"], ["/m/clearance/products/p1", "clearanceProductTitle"], ["/m/clearance/inquiries", "clearance"],
    ["/m/clearance/inquiries/i1", "clearanceChatTitle"], ["/m/clearance/bills", "clearance"], ["/m/clearance/bills/b1", "clearanceBillTitle"],
    ["/m/privacy", "privacyTitle"], ["/m/ledger", "ledger"], ["/m/bills", "bills"],
  ];
  for (const [path, key] of deeper) {
    const bar = headers(renderShell(path));
    if (path === "/m/bills") assert.ok(!renderShell(path).includes(words.demo));
    assert.equal(bar.length, 1, path);
    assert.match(bar[0], new RegExp(`^<header class="bar"><button type="button" disabled="" aria-label="${words.back}"><svg[\\s\\S]*</svg></button><h1>${words[key].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</h1></header>$`), path);
  }
}

// Styles: 48px plus the status bar room, one line with an ellipsis, 40x40 back button, the chat page's H mark.
const style = readFileSync(root + "page.module.css", "utf8");
assert.match(style, /\.top \{[^}]*position: sticky;[^}]*padding-top: env\(safe-area-inset-top\);/);
assert.match(style, /\.bar \{[^}]*min-height: 48px;[^}]*padding: 0 16px;/);
assert.match(style, /\.bar h1 \{[^}]*font-size: 16px;[^}]*text-overflow: ellipsis; white-space: nowrap;/);
assert.match(style, /\.bar button \{[^}]*width: 40px; height: 40px; min-width: 40px; min-height: 40px;/);
const chatCss = readFileSync(root + "messages/messages.module.css", "utf8");
const logo = (source: string) => source.match(/\n\.logo \{([^}]*)\}/)?.[1];
assert.equal(logo(style), logo(chatCss), "same H mark as the chat page");
assert.match(chatCss, /\.top \{[^}]*min-height: calc\(48px \+ env\(safe-area-inset-top, 0px\)\);/, "chat bar height the shell bar matches");
assert.doesNotMatch(style, /\.header \{|\.brandDot|\.subHeader/);

// Login page: its own language switch next to the mark (the real LanguageSwitch), both languages.
const login = load("login/page.tsx", {
  "../../../auth/auth-session": { getOptionalSession: () => null, AUTH_SESSION_STORAGE_KEY: "auth_session_v1" },
  "../../../modules/shared/request-deadline": requestDeadline,
  "next/navigation": { useRouter: () => router, useSearchParams: () => new URLSearchParams() },
  "../language-provider": { useLanguage },
  "../mobile-shell": { LanguageSwitch: shell.LanguageSwitch },
  "../customer-session": { clearCustomerSession() {}, safeMobileNext: (value: string) => value, saveCustomerSession() {} },
});
for (const lang of ["th", "en"] as const) {
  language = lang;
  const html: string = renderToStaticMarkup(React.createElement(login.default));
  assert.match(html, new RegExp(`<div class="head"><div class="mark" aria-hidden="true"><svg[\\s\\S]*?</svg></div><div class="languages" role="group" aria-label="${messages[lang].language}"><button type="button" lang="th" aria-pressed="${lang === "th"}">ไทย</button><button type="button" lang="en" aria-pressed="${lang === "en"}">English</button></div></div>`), lang);
  assert.ok(html.includes(messages[lang].loginSignIn));
}
assert.match(readFileSync(root + "login/page.module.css", "utf8"), /\.head \[role="group"\] \{[^}]*background: #24394e;/, "dark pill on the light login page");

// Account page keeps its language switch.
const account = load("account/page.tsx", {
  "next/navigation": { useRouter: () => router },
  "../language-provider": { useLanguage },
  "../mobile-shell": { LanguageSwitch: shell.LanguageSwitch },
  "../customer-session": { readCustomerSession: () => ({ userId: "u_client_001", companyId: "c", role: "client", token: "x" }) },
  "../customer-logout": { logoutCustomer: async () => undefined },
  "../push-ui": { PushSettings: () => null },
  "next/link": { __esModule: true, default: ({ href, className, children }: Row) => React.createElement("a", { href, className }, children) },
});
for (const lang of ["th", "en"] as const) {
  language = lang;
  const html: string = renderToStaticMarkup(React.createElement(account.default));
  assert.match(html, new RegExp(`<h3>${messages[lang].language}</h3><div class="languages" role="group" aria-label="${messages[lang].language}"><button type="button" lang="th"`), lang);
}

// Coordinator's follow-up: a big content title that repeats the slim bar is kept for screen readers only; content starts 14px under the bar.
const page = (file: string) => readFileSync(root + file, "utf8");
assert.match(page("notifications/page.tsx"), /<h2 className=\{s\.srOnly\}>\{t\("notifications"\)\}<\/h2>/);
assert.match(page("addresses/page.tsx"), /<h2 className=\{s\.srOnly\}>\{t\("addresses"\)\}<\/h2>/);
assert.match(page("prealert/page.tsx"), /<h2 className=\{s\.srOnly\}>\{t\("newPrealertTitle"\)\}<\/h2>/);
assert.match(page("prealert/review/page.tsx"), /<h2 className=\{s\.srOnly\}>\{t\("reviewTitle"\)\}<\/h2>/);
assert.match(page("service-placeholder.tsx"), /<h2 className=\{styles\.srOnly\}>\{t\(title\)\}<\/h2>/);
// The orders page keeps its "+ Pre-alert" entry, on its own line on the right.
assert.match(page("orders/page.tsx"), /<h2 className=\{s\.srOnly\}>\{t\("myCargo"\)\}<\/h2>[\s\S]*?<div className=\{s\.topAction\}><Link href="\/m\/prealert">\{t\("newPrealert"\)\}<\/Link><\/div>/);
const sub = page("subpages.module.css");
assert.match(sub, /\.content \{ max-width:480px; margin:auto; padding:14px 18px 35px;/);
assert.match(sub, /\.srOnly \{ position:absolute !important; width:1px; height:1px;[^}]*clip:rect\(0 0 0 0\);/);
assert.match(sub, /\.topAction \{ display:flex; justify-content:flex-end;/);
assert.match(style, /\.content \{ max-width: 480px; margin: auto; padding: 14px /);
assert.match(style, /\.srOnly \{ position: absolute !important;/);

console.log("mobile slim top bar: ok (no brand/language bar; home H mark; tabs title only; deeper pages back + title; login and account language switch)");
