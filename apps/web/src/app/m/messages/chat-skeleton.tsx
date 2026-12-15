"use client";

import { useLanguage } from "../language-provider";
import s from "./messages.module.css";

/** Support / customer turns and bubble widths of the grey placeholder conversation (round 82 follow-up). */
const ROWS: { mine: boolean; first: boolean; tight: boolean; width: string; lines: number }[] = [
  { mine: false, first: true, tight: false, width: "62%", lines: 2 },
  { mine: false, first: false, tight: true, width: "40%", lines: 1 },
  { mine: true, first: false, tight: false, width: "48%", lines: 1 },
  { mine: false, first: true, tight: false, width: "70%", lines: 2 },
  { mine: true, first: false, tight: false, width: "56%", lines: 2 },
  { mine: true, first: false, tight: true, width: "34%", lines: 1 },
];

/**
 * Round 82 follow-up: the first load of a conversation (Messages page, an inquiry's chat) shows grey bubbles laid out like
 * the real ones (same rows, avatar room, gaps and line height) instead of "Loading messages…"; the messages replace them in
 * place. Screen readers still hear the loading status.
 */
export function ChatSkeleton() {
  const { t } = useLanguage();
  return <>
    <p role="status" aria-busy="true" className={s.visuallyHidden}>{t("chatLoading")}</p>
    <div className={s.skeleton} data-skeleton="" aria-hidden="true">
      {ROWS.map((row, n) => <div key={n} className={`${s.row} ${row.mine ? s.mine : ""} ${row.tight ? s.tight : ""}`}>
        {!row.mine && (row.first ? <span className={`${s.avatar} ${s.boneAvatar}`} /> : <span className={s.avatarSpace} />)}
        <div className={s.body} style={{ width: row.width }}>
          <div className={s.line} style={{ width: "100%" }}>
            <div className={`${s.bubble} ${s.boneBubble}`}>{Array.from({ length: row.lines }, (_, line) => <i key={line} className={s.bone} style={{ width: line === row.lines - 1 && row.lines > 1 ? "60%" : "100%" }} />)}</div>
          </div>
        </div>
      </div>)}
    </div>
  </>;
}
