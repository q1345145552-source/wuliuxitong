"use client";

import { useEffect, useState, type CSSProperties } from "react";
import Link from "next/link";
import { isSamePageHashLink, navigateToHash } from "../layout/navigate-to-hash";
import { WEB_BANNER_INTERVAL_MS, fetchWebBanners, stepBannerIndex, type WebBannerSlide } from "./web-banner-data";

/**
 * 网站客户后台（/client）首页顶部横幅（2026-12-22，第 104 轮）。图在系统后台「轮播图 / 横幅」的「网站客户后台」页签里管。
 *
 * · enabled 只在「确定是湘泰直属客户」（品牌 === null）时为真：代理名下的客户、还不知道品牌的那一下都不发请求、不占位，
 *   首帧也不会闪；后端 /client/web-banners 对代理名下客户也只回空列表（兜底）。
 * · 没有图、请求失败、格式不对 → 整块不显示，不弹错误；某张图读不出来就把那张拿掉。
 * · 固定 5:1、object-fit: cover；多张每 5 秒换一张，可左右点、下面有小圆点；只有一张不轮播、不出按钮；
 *   系统设了「减少动态效果」时不自动轮播、换张不带动画。鼠标停在上面 / 键盘焦点在里面时暂停。
 * · 点图：按清单键站内跳转（不开新窗口）；「不跳转」的图不是链接，鼠标不变手形。
 */
export default function ClientWebBanner({ enabled }: { enabled: boolean }) {
  const [slides, setSlides] = useState<WebBannerSlide[]>([]);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  // 窄屏（手机）不出左右箭头：横幅只有 60 多像素高，箭头会盖住图上的字和按钮；改用手指左右滑 + 下面小圆点（第 105 轮验收）
  const [narrow, setNarrow] = useState(false);
  const [touchX, setTouchX] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) { setSlides([]); return; }
    let alive = true;
    fetchWebBanners()
      .then((list) => { if (alive) { setSlides(list); setIndex(0); } })
      .catch(() => { if (alive) setSlides([]); });
    return () => { alive = false; };
  }, [enabled]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 640px)");
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);

  const count = slides.length;
  const current = count > 0 ? Math.min(index, count - 1) : 0;

  // 自动轮播：每次换张（含手点）都重新计 5 秒
  useEffect(() => {
    if (!enabled || count <= 1 || paused || reducedMotion) return;
    const timer = window.setTimeout(() => setIndex((i) => stepBannerIndex(Math.min(i, count - 1), count, 1)), WEB_BANNER_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, count, current, paused, reducedMotion]);

  if (!enabled || count === 0) return null;

  const dropSlide = (imageUrl: string) => setSlides((list) => list.filter((s) => s.imageUrl !== imageUrl));
  const go = (delta: 1 | -1) => setIndex(stepBannerIndex(current, count, delta));

  const arrowStyle = (side: "left" | "right"): CSSProperties => ({
    position: "absolute", top: "50%", left: side === "left" ? 6 : undefined, right: side === "right" ? 6 : undefined, transform: "translateY(-50%)",
    // 手机上全局给 button 加了 min-height: 36px，这里显式归零，不然圆按钮被撑成椭圆
    width: 28, height: 28, minHeight: 0, minWidth: 0, borderRadius: "50%", border: "none", padding: 0,
    background: "rgba(0, 0, 0, 0.3)", color: "#fff", fontSize: 16, lineHeight: "28px", textAlign: "center", cursor: "pointer",
  });

  return (
    <div
      data-web-banner
      role="region"
      aria-roledescription="carousel"
      aria-label="推荐"
      style={{ marginBottom: 12, width: "100%", maxWidth: "100%", minWidth: 0 }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div
        style={{
          position: "relative", width: "100%", aspectRatio: "5 / 1", overflow: "hidden",
          borderRadius: 10, border: "1px solid var(--l-soft)", background: "var(--s-sunken)",
          touchAction: "pan-y",
        }}
        onTouchStart={(event) => { if (count > 1) setTouchX(event.touches[0]?.clientX ?? null); }}
        onTouchEnd={(event) => {
          const startX = touchX;
          setTouchX(null);
          const endX = event.changedTouches[0]?.clientX;
          if (startX === null || endX === undefined || count <= 1) return;
          const dx = endX - startX;
          if (Math.abs(dx) >= 40) go(dx < 0 ? 1 : -1);
        }}
      >
        <div
          style={{
            display: "flex", width: "100%", height: "100%",
            transform: `translateX(-${current * 100}%)`,
            transition: reducedMotion ? "none" : "transform 0.4s ease",
          }}
        >
          {slides.map((s, i) => {
            const img = (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={s.imageUrl}
                alt={`横幅第 ${i + 1} 张`}
                draggable={false}
                onError={() => dropSlide(s.imageUrl)}
                style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
              />
            );
            const slideStyle: CSSProperties = { flex: "0 0 100%", width: "100%", height: "100%", minWidth: 0, display: "block" };
            const hidden = i !== current;
            return s.href ? (
              <Link
                key={`${s.imageUrl}-${i}`}
                href={s.href}
                data-web-banner-slide={i}
                aria-hidden={hidden || undefined}
                tabIndex={hidden ? -1 : undefined}
                style={{ ...slideStyle, cursor: "pointer" }}
                onNavigate={(event) => {
                  // 同一页只换 #（运单查询 = /client#client-query）：Link 自己不发 hashchange，照左边菜单走 navigateToHash
                  if (!isSamePageHashLink(s.href!)) return;
                  event.preventDefault();
                  navigateToHash(s.href!);
                }}
              >
                {img}
              </Link>
            ) : (
              <div key={`${s.imageUrl}-${i}`} data-web-banner-slide={i} aria-hidden={hidden || undefined} style={{ ...slideStyle, cursor: "default" }}>
                {img}
              </div>
            );
          })}
        </div>
        {count > 1 && !narrow && (
          <>
            <button type="button" aria-label="上一张" onClick={() => go(-1)} style={arrowStyle("left")}>‹</button>
            <button type="button" aria-label="下一张" onClick={() => go(1)} style={arrowStyle("right")}>›</button>
          </>
        )}
      </div>
      {count > 1 && (
        <div style={{ display: "flex", justifyContent: "center", gap: 2, marginTop: 2 }}>
          {slides.map((s, i) => (
            // 按钮本身是 20px 高的透明点击区（手指好点），里面那个小圆点才是看得见的
            <button
              key={`${s.imageUrl}-dot-${i}`}
              type="button"
              aria-label={`第 ${i + 1} 张`}
              aria-current={i === current || undefined}
              onClick={() => setIndex(i)}
              style={{
                height: 20, minHeight: 0, minWidth: 0, padding: "0 3px", border: "none", background: "none", cursor: "pointer",
                display: "flex", alignItems: "center",
              }}
            >
              <span
                style={{
                  display: "block", width: i === current ? 16 : 6, height: 6, borderRadius: 3,
                  background: i === current ? "var(--c-blue)" : "var(--l-strong)",
                  transition: reducedMotion ? "none" : "width 0.2s ease",
                }}
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
