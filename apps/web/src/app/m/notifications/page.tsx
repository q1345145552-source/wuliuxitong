"use client";
import { Bell } from "lucide-react";
import { useLanguage } from "../language-provider";
import s from "../subpages.module.css";
export default function Page() { const { t } = useLanguage(); return <main className={s.content}><h2>{t("notifications")}</h2><div className={s.empty}><Bell aria-hidden="true" size={36} /><p>{t("notificationsClosed")}</p></div></main>; }
