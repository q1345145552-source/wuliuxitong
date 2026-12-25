"use client";

/**
 * 「查询中」（2026-12-25 老板：「搜索运单的时候应该显示查询中，而不是直接显示没搜到这个单号，然后又突然查到了，
 * 会很懵，如果再久一点可能会认为这个单号搜不出来」「最好加个交互动画」）。
 *
 * 规矩：结果还没回来，就放这个；回来了再判断 —— 有就列出来，真没有才说「没有 / 没搜到 / 无匹配」。
 * - card：占列表那块地方，跟 EmptyStateCard 一个样子（同一套 .empty-card），放大镜绕小圈 + 三个跳动的点。
 * - inline：下拉、小列表里一行（放大镜小一号）。className 可以再叠那一处原来的样式（比如尾端派送的 .lastmile-picker-state）。
 *   放在一行字里面（外面是 span、本身已经是播报区）时用 as="span" live={false}。
 * 晚 0.2 秒才显出来（globals.css .searching-state）：回得快的看不到，不闪一下；系统设了「减少动态效果」就不动、直接显示。
 */
type SearchingStateProps = {
  /** 默认「查询中」 */
  title?: string;
  description?: string;
  variant?: "card" | "inline";
  className?: string;
  /** 只管 inline：外面是一行字时用 span */
  as?: "div" | "span";
  /** 默认自己是播报区（读屏会念「查询中」）；外面已经是播报区就关掉，免得套两层 */
  live?: boolean;
  /** 只管 inline：整行居中（原来那一处的「没有…」是居中写的） */
  center?: boolean;
};

export default function SearchingState({ title = "查询中", description, variant = "card", className, as = "div", live = true, center = false }: SearchingStateProps) {
  const extra = (center && variant === "inline" ? " searching-state--center" : "") + (className ? ` ${className}` : "");
  const liveProps = live ? ({ role: "status", "aria-live": "polite" } as const) : {};
  if (variant === "inline") {
    const body = (
      <>
        <SearchingIcon />
        <span className="searching-title">{title}<SearchingDots /></span>
        {description ? <span className="searching-desc">{description}</span> : null}
      </>
    );
    return as === "span"
      ? <span className={`searching-state searching-state--inline${extra}`} {...liveProps}>{body}</span>
      : <div className={`searching-state searching-state--inline${extra}`} {...liveProps}>{body}</div>;
  }
  return (
    <div className={`empty-card searching-state searching-state--card${extra}`} {...liveProps}>
      <SearchingIcon />
      <div className="empty-title searching-title">{title}<SearchingDots /></div>
      {description ? <div className="empty-desc">{description}</div> : null}
    </div>
  );
}

function SearchingIcon() {
  return (
    <span className="searching-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" focusable="false">
        <circle cx="10.5" cy="10.5" r="6" />
        <path d="M15 15l5 5" />
      </svg>
    </span>
  );
}

function SearchingDots() {
  return (
    <span className="searching-dots" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}
