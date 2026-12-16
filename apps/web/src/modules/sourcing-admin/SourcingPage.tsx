"use client";

import { useCallback } from "react";
import { getOptionalSession } from "../../auth/auth-session";
import { categoryApi, permissions } from "../../services/sourcing-admin-api";
import { CategoriesBody } from "../clearance-admin/CategoriesView";
import { useClearanceLang } from "../clearance-admin/i18n";
import { InquiryWorkbench } from "./InquiryWorkbench";
import { Quotes } from "./Quotes";
import { LangSwitch } from "../clearance-admin/ui";
import { canOpen, sourcingError, type Page } from "./rules";
import { Loading, useQuery } from "./shared";
import { Factories } from "./Factories";
import { Products } from "./Products";
import "./sourcing.css";

export function SourcingPage({ page }: { page: Page }) {
  const { lang, t: translate, setLang } = useClearanceLang();
  const t: typeof translate = (key, vars) => {
    if (lang !== "zh") return translate(key, vars);
    // 只改词条模板，不替换插入的产品名、描述等业务数据。
    return translate(key).replaceAll("商品", "产品").replace(/\{(\w+)\}/g, (part, k) => String(vars?.[k] ?? part));
  };
  const service = page === "inquiries" || page === "quotes";
  const access = useQuery(useCallback(async () => {
    const role = getOptionalSession()?.role ?? "";
    const grants = !service && (role === "staff" || role === "admin") ? await permissions() : [];
    return { role, grants };
  }, [service]));
  const { role, grants } = access.data ?? { role: "", grants: [] };
  const ctx = { role, t, err: (e: unknown) => sourcingError(e, lang), publish: canOpen(role, grants, "products") };
  return <div data-sourcing-page={page} lang={lang}>
    <div className="src-row" style={{ justifyContent: "space-between" }}>
      <h2 style={{ fontSize: 20, margin: 0 }}>{t(`src_${page}`)}</h2>
      <LangSwitch lang={lang} setLang={setLang} t={t} />
    </div>
    <Loading ctx={ctx} query={access} />
    {access.data && (!canOpen(role, grants, page)
      ? <section data-no-permission className="src-panel"><strong>{t("noPermission")}</strong><p>{t(page === "categories" ? "categoryAdminOnly" : "noPermissionHint")}</p></section>
      : page === "inquiries" ? <InquiryWorkbench ctx={ctx} />
      : page === "quotes" ? <Quotes ctx={ctx} />
      : page === "categories" ? <CategoriesBody ctx={ctx} api={categoryApi} topic="sourcing" />
      : page === "factories" ? <Factories ctx={ctx} />
      : <Products ctx={ctx} review={page === "review"} />)}
  </div>;
}
