"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Editor from "../../../../modules/customs-sheets/Editor";

function CurrentSheet() {
  const id = useSearchParams().get("id") ?? "";
  return <Editor key={id} id={id} />;
}

export default function DeclarationPage() {
  return <Suspense fallback={<p>正在读取报关资料…</p>}><CurrentSheet /></Suspense>;
}
