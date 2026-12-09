import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import messages from "../apps/web/src/app/m/messages.json";
import { mobileServices } from "../apps/web/src/app/m/services";

// Double H home grid: services that are not open yet are grey, carry "Coming soon" and cannot be tapped.
const root = "apps/web/src/app/m/";
const closed = ["bills", "recharge", "ledger", "consolidation", "containers"];
const open = ["orders", "addresses", "prealert"];

// The list itself: order, icons and names unchanged; one flag decides what is open.
assert.deepEqual(mobileServices.map(service => service.path), ["orders", "bills", "addresses", "prealert", "recharge", "ledger", "consolidation", "containers"]);
assert.deepEqual(mobileServices.map(service => service.key), ["tracking", "bills", "addresses", "prealert", "recharge", "ledger", "consolidation", "containers"]);
assert.deepEqual(mobileServices.map(service => service.icon), ["tracking", "bills", "addresses", "prealert", "recharge", "ledger", "consolidation", "road"]);
assert.deepEqual(mobileServices.filter(service => !service.open).map(service => service.path), closed);
assert.deepEqual(mobileServices.filter(service => service.open).map(service => service.path), open);

assert.equal(messages.th.comingSoon, "เร็วๆ นี้");
assert.equal(messages.en.comingSoon, "Coming soon");

// Typing the address of a closed service still lands on its own page (the placeholder), with a title in the shell.
for (const path of closed) {
  assert.ok(existsSync(`${root}${path}/page.tsx`), path);
  // Every closed page shows the same "Not available yet" explanation, titled with its own name.
  const key = mobileServices.find(service => service.path === path)?.key;
  assert.ok(readFileSync(`${root}${path}/page.tsx`, "utf8").includes(`<ServicePlaceholder title="${key}" unavailable />`), path);
}
assert.match(readFileSync(root + "mobile-shell.tsx", "utf8"), /mobileServices\.find\(\(service\) => pathname === `\/m\/\$\{service\.path\}`\)\?\.key/);

// Render the real home page in both languages.
const webRequire = createRequire(resolve("apps/web/package.json"));
const React = webRequire("react");
const { renderToStaticMarkup } = webRequire("react-dom/server");
const pageCode = ts.transpileModule(readFileSync(root + "page.tsx", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const css = new Proxy({}, { get: (_target, name) => String(name) });

function renderHome(language: "th" | "en", services: unknown = mobileServices): string {
  const pageExports: Record<string, () => unknown> = {};
  runInNewContext(pageCode, {
    exports: pageExports,
    require: (name: string) => {
      if (name === "next/link") return { __esModule: true, default: ({ href, children }: { href: string; children: unknown }) => React.createElement("a", { href }, children) };
      if (name === "next/navigation") return { useRouter: () => ({ push() {} }) };
      if (name === "./language-provider") return { useLanguage: () => ({ language, t: (key: keyof typeof messages.th) => messages[language][key] }) };
      if (name === "./home-query-provider") return { useHomeQuery: () => ({ query: "", setQuery() {} }) };
      if (name === "./demo-state") return { useDemoState: () => ({ setList() {} }) };
      if (name === "./recent-orders") return { RecentOrders: () => null };
      if (name === "./customer-session") return { readCustomerSession: () => ({ userId: "QA001" }) };
      if (name === "./services") return { mobileServices: services };
      if (name === "./home-art") return { FreightArt: () => null, ServiceIcon: ({ name: icon }: { name: string }) => React.createElement("svg", { "data-icon": icon }) };
      if (name === "./page.module.css") return { __esModule: true, default: css };
      return webRequire(name);
    },
  });
  return renderToStaticMarkup(React.createElement(pageExports.default));
}

function gridItems(html: string): string[] {
  const grid = html.match(/<nav class="serviceGrid"[^>]*>(.*?)<\/nav>/)?.[1] ?? assert.fail("Missing service grid");
  return grid.match(/<a[ >].*?<\/a>/g) ?? [];
}

for (const language of ["th", "en"] as const) {
  const html = renderHome(language);
  const items = gridItems(html);
  assert.equal(items.length, 8, "All eight services stay on the home page");
  mobileServices.forEach((service, index) => {
    const item = items[index];
    const label = `<span>${messages[language][service.key]}</span>`;
    assert.ok(item.includes(label), `${service.path} keeps its place and name`);
    assert.ok(item.includes(`data-icon="${service.icon}"`), `${service.path} keeps its icon`);
    if (service.open) {
      assert.ok(item.startsWith(`<a href="/m/${service.path}">`), `${service.path} is a normal link`);
      assert.ok(item.includes(`class="serviceIcon ${service.tone}"`), `${service.path} keeps its color`);
      assert.ok(!item.includes(messages[language].comingSoon) && !item.includes("aria-disabled"), `${service.path} has no coming-soon mark`);
    } else {
      // No href and no tabindex: not a link the keyboard stops on, nothing to follow when tapped.
      assert.doesNotMatch(item, /href=|tabindex=|onclick=/i, `${service.path} cannot be opened`);
      assert.ok(item.startsWith(`<a class="serviceClosed" role="link" aria-disabled="true">`), `${service.path} is announced as unavailable`);
      assert.ok(item.includes(`class="serviceIcon"`), `${service.path} drops its color`);
      assert.ok(item.includes(`${label}<small>${messages[language].comingSoon}</small>`), `${service.path} shows the coming-soon line under its name`);
    }
  });
  assert.doesNotMatch(html, /[一-鿿]/, "No Chinese on the home page");
}

// Opening a service later only takes flipping its flag.
const allOpen = mobileServices.map(service => ({ ...service, open: true }));
const opened = gridItems(renderHome("en", allOpen));
assert.ok(opened.every((item, index) => item.startsWith(`<a href="/m/${allOpen[index].path}">`) && !item.includes("Coming soon")));

// Grey style exists and the grid is still four in a row.
const style = readFileSync(root + "page.module.css", "utf8");
assert.match(style, /\.serviceGrid \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
assert.match(style, /\.serviceClosed \.serviceIcon \{[^}]*background: #56677a/);

console.log("mobile home services: ok");
