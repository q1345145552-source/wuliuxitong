"use client";

/** 冻结倒计时（尾货清仓第 74 轮）：显示到分钟，剩不到 2 小时变红；到期了写「已到期」也是红的 */
import type { ClearanceCtx } from "./ui";
import { countdownParts, isUrgent } from "./workbench-rules";

export function InquiryCountdown({ ctx, ms }: { ctx: ClearanceCtx; ms: number }) {
  const p = countdownParts(ms);
  const red = isUrgent(ms) || ms <= 0;
  return (
    <span data-countdown={red ? "urgent" : "normal"} style={{ whiteSpace: "nowrap", color: red ? "var(--c-red)" : "var(--t-muted)", fontWeight: red ? 600 : 400 }}>
      {ctx.t(p.key, { h: p.h, m: p.m })}
    </span>
  );
}
