"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Editor from "../../../../modules/customs-sheets/Editor";

/** ?id=柜子 或 ?preload=预装柜清单（2026-12-20：还没柜号时报关资料先挂在清单上做，确认装柜时带到柜子） */
function CurrentSheet() {
  const params = useSearchParams();
  const preload = params.get("preload") ?? "";
  const id = params.get("id") ?? "";
  const kind = preload ? "preload" : "container";
  const target = preload || id;
  return <Editor key={kind + ":" + target} kind={kind} id={target} />;
}

export default function DeclarationPage() {
  return <Suspense fallback={<p>正在读取报关资料…</p>}><CurrentSheet /></Suspense>;
}
