"use client";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { useLanguage } from "../language-provider";
import s from "./messages.module.css";

export type MenuAnchor = { top: number; bottom: number; left: number; right: number };

/** Above the bubble when there is room, else below it, else over its top edge; on the bubble's own side. */
export function menuPosition(anchor: MenuAnchor, mine: boolean, width: number, height: number, room = 64) {
  const vertical = anchor.top >= room ? { bottom: Math.max(8, height - anchor.top + 6) }
    : height - anchor.bottom >= room ? { top: anchor.bottom + 6 }
      : { top: Math.max(8, anchor.top + 8) };
  return { ...vertical, ...(mine ? { right: Math.max(8, width - anchor.right) } : { left: Math.max(8, anchor.left) }) };
}

/**
 * The in-page menu a long press, a right click or Enter / the menu key opens on a message (round 68).
 * Marked as a dialog so the app's back button closes it (it answers Escape); a tap outside closes it too.
 */
export function MessageMenu({ anchor, mine, copy, recall, onCopy, onRecall, close }: {
  anchor: MenuAnchor; mine: boolean; copy: boolean; recall: boolean; onCopy: () => void; onRecall: () => void; close: () => void;
}) {
  const { t } = useLanguage();
  const menu = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") closeRef.current(); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, []);
  function arrows(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") { event.preventDefault(); close(); return; }
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (at + (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }
  const position = typeof window === "undefined" ? {} : menuPosition(anchor, mine, window.innerWidth, window.innerHeight);
  return <div className={s.menuLayer} onClick={event => { if (event.target === event.currentTarget) close(); }}
    onContextMenu={event => { event.preventDefault(); if (event.target === event.currentTarget) close(); }}>
    <div role="dialog" aria-label={t("chatMore")} className={s.menu} style={position}>
      <div ref={menu} role="menu" aria-label={t("chatMore")} onKeyDown={arrows}>
        {copy && <button type="button" role="menuitem" onClick={onCopy}>{t("chatCopy")}</button>}
        {recall && <button type="button" role="menuitem" onClick={onRecall}>{t("chatRecall")}</button>}
      </div>
    </div>
  </div>;
}
