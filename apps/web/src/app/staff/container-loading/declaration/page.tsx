"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Editor from "../../../../modules/customs-sheets/Editor";
import { useStaffLang } from "../../../../modules/staff-i18n/useStaffLang";

/** ?id=柜子 或 ?preload=预装柜清单（2026-12-20：还没柜号时报关资料先挂在清单上做，确认装柜时带到柜子） */
function CurrentSheet() {
  const params = useSearchParams();
  const preload = params.get("preload") ?? "";
  const id = params.get("id") ?? "";
  const kind = preload ? "preload" : "container";
  const target = preload || id;
  return <Editor key={kind + ":" + target} kind={kind} id={target} />;
}

/** 读取中那一句跟着员工端语言（第 106 轮） */
function Reading() {
  const { t } = useStaffLang();
  return <p>{t("csReadingSheet")}</p>;
}

export default function DeclarationPage() {
  return <Suspense fallback={<Reading />}><CurrentSheet /></Suspense>;
}
