"use client";

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import Link from "next/link";
import { useLanguage } from "./language-provider";
import { watchChatForeground } from "./chat";
import { fetchHomeBanners, type HomeBannerSlide } from "./home-banner-data";
import styles from "./page.module.css";

/**
 * App home carousel (2026-12-13, round 65). Until at least one uploaded image is ready (or when there are none,
 * the request fails, or every image fails) the original banner passed in as `fallback` stays exactly as it was.
 * Written by hand: no carousel package.
 */
export const BANNER_INTERVAL_MS = 4000;
/** Movement that turns a touch into a gesture (and stops it from opening the link). */
const MOVE_PX = 8;
/** A swipe changes the slide after this many pixels, or this share of the width, whichever is larger. */
const SWIPE_MIN_PX = 40;
const SWIPE_SHARE = 0.18;

type Gesture = { id: number; x: number; y: number; width: number; mode: "pending" | "swipe" | "scroll" };
type LoadState = "loaded" | "failed";
/**
 * Round 82: what the carousel had last time, kept for the session by HomeQueryProvider. Coming back home shows the pictures
 * at once instead of the original banner first (which then jumped to the carousel's size). `expected` is how many pictures
 * the App had when it was last open: while the first list of a launch is on its way, an empty frame of the carousel's size
 * stands in instead of the original banner. Without it (tests, a first install) everything works as before.
 */
export type HomeBannerMemory = { slides: HomeBannerSlide[] | null; loads: Record<number, LoadState>; expected: number; remember: (count: number) => void };
const sameSlides = (a: HomeBannerSlide[], b: HomeBannerSlide[]) => a.length === b.length && a.every((slide, i) => slide.imageUrl === b[i].imageUrl && slide.href === b[i].href);

function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduce(query.matches);
    update();
    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", update);
      return () => query.removeEventListener("change", update);
    }
    // Older iOS WebViews only have the legacy listener.
    query.addListener(update);
    return () => query.removeListener(update);
  }, []);
  return reduce;
}

export function HomeBanner({ fallback, memory }: { fallback: ReactNode; memory?: HomeBannerMemory }) {
  const { t } = useLanguage();
  const [slides, setSlides] = useState<HomeBannerSlide[]>(() => memory?.slides ?? []);
  const [loads, setLoads] = useState<Record<number, LoadState>>(() => memory?.loads ?? {});
  // The list has been answered this visit (or was known from earlier): no more waiting frame.
  const [answered, setAnswered] = useState(() => !memory || memory.slides !== null);
  const current = useRef(slides);
  current.current = slides;
  const [currentKey, setCurrentKey] = useState(0);
  const [held, setHeld] = useState(false);
  const [drag, setDrag] = useState(0);
  const [foreground, setForeground] = useState(true);
  const reduceMotion = useReducedMotion();
  const gesture = useRef<Gesture | null>(null);
  const moved = useRef(false);

  // A failed image stays out for good; a loaded one can still fail later (then it is removed).
  const mark = (key: number, state: LoadState) => setLoads(previous => previous[key] === state || previous[key] === "failed" ? previous : { ...previous, [key]: state });

  useEffect(() => {
    const controller = new AbortController();
    fetchHomeBanners(controller.signal).then(list => {
      if (controller.signal.aborted) return;
      // The same pictures as shown already: keep them as they are (no reload, no flicker).
      if (!sameSlides(current.current, list)) {
        if (current.current.length) setLoads({});
        setSlides(list);
      }
      setAnswered(true);
      memory?.remember(list.length);
    }, () => { if (!controller.signal.aborted) setAnswered(true); });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!memory) return;
    memory.slides = slides;
    memory.loads = loads;
  }, [memory, slides, loads]);

  useEffect(() => watchChatForeground(setForeground), []);

  // Preload every image while the original banner is still showing, so the switch never shows an empty frame.
  useEffect(() => {
    if (!slides.length) return;
    let live = true;
    const images = slides.map((slide, key) => {
      const image = new window.Image();
      image.onload = () => { if (live) mark(key, "loaded"); };
      image.onerror = () => { if (live) mark(key, "failed"); };
      image.src = slide.imageUrl;
      return image;
    });
    return () => {
      live = false;
      images.forEach(image => { image.onload = null; image.onerror = null; });
    };
  }, [slides]);

  const visible = slides.map((_, key) => key).filter(key => loads[key] !== "failed");
  const count = visible.length;
  const position = Math.max(0, visible.indexOf(currentKey));
  const shown = count > 0 && loads[visible[0]] === "loaded";
  const nextKey = count ? visible[(position + 1) % count] : 0;

  // Every slide change (automatic, swipe or dot) restarts the 4 seconds; holding, background and reduced motion stop it.
  useEffect(() => {
    if (!shown || count < 2 || held || !foreground || reduceMotion) return;
    const timer = window.setTimeout(() => setCurrentKey(nextKey), BANNER_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [shown, count, held, foreground, reduceMotion, currentKey, nextKey]);

  if (!shown) {
    // Pictures expected (they were there last time) and not answered yet / still loading: the carousel's frame, empty.
    const waiting = memory && memory.expected > 0 && (!answered || (count > 0 && !loads[visible[0]]));
    if (!waiting) return fallback;
    const dots = Math.min(memory.expected, 9);
    return <div className={styles.banner} aria-hidden="true">
      <div className={styles.bannerFrame} />
      {dots > 1 && <div className={styles.bannerDots}>{Array.from({ length: dots }, (_, n) => <span key={n} className={styles.bannerDotSpace}><span /></span>)}</div>}
    </div>;
  }

  const slideLabel = (index: number) => t("bannerSlide").replace("{n}", String(index + 1)).replace("{total}", String(count));
  const show = (index: number) => { if (count > 1) setCurrentKey(visible[((index % count) + count) % count]); };

  function finish(event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    gesture.current = null;
    const distance = event.clientX - current.x;
    if (!cancelled && current.mode === "swipe" && Math.abs(distance) >= Math.max(SWIPE_MIN_PX, current.width * SWIPE_SHARE)) show(distance < 0 ? position + 1 : position - 1);
    setDrag(0);
    setHeld(false);
  }

  const frameEvents = {
    onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, width: event.currentTarget.clientWidth, mode: "pending" };
      moved.current = false;
      setHeld(true);
    },
    onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
      const current = gesture.current;
      if (!current || current.id !== event.pointerId) return;
      const dx = event.clientX - current.x;
      const dy = event.clientY - current.y;
      if (current.mode === "pending") {
        if (Math.abs(dx) < MOVE_PX && Math.abs(dy) < MOVE_PX) return;
        moved.current = true;
        current.mode = Math.abs(dx) > Math.abs(dy) ? "swipe" : "scroll";
        if (current.mode === "swipe") {
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not supported: still works inside the frame */ }
        }
      }
      if (current.mode === "swipe" && count > 1) setDrag(dx);
    },
    onPointerUp(event: ReactPointerEvent<HTMLDivElement>) { finish(event, false); },
    // The browser took the touch over (vertical page scroll): snap back, no change.
    onPointerCancel(event: ReactPointerEvent<HTMLDivElement>) { finish(event, true); },
    onPointerLeave(event: ReactPointerEvent<HTMLDivElement>) {
      // A mouse released outside the frame never sends pointerup here; touches are captured and end with pointerup.
      if (event.pointerType === "mouse" && gesture.current?.mode !== "swipe") finish(event, true);
    },
  };

  // A swipe that ends on a linked image must not open it. Keyboard activation (detail 0) is never a swipe.
  function openLink(event: ReactMouseEvent<HTMLAnchorElement>) {
    if (moved.current && event.detail !== 0) event.preventDefault();
  }

  const offset = `${-position * 100}%`;
  return <div className={styles.banner} role="region" aria-label={t("bannerSmall")}>
    <div className={styles.bannerFrame} {...frameEvents}>
      <div className={styles.bannerTrack} style={{
        transform: drag ? `translate3d(calc(${offset} + ${drag}px), 0, 0)` : `translate3d(${offset}, 0, 0)`,
        transition: drag || reduceMotion ? "none" : undefined,
      }}>
        {visible.map((key, index) => {
          const slide = slides[key];
          const current = index === position;
          // Round 82: decoded with the page (the pictures are preloaded), so coming back home never shows the frame empty.
          const image = <img src={slide.imageUrl} alt={slide.href ? "" : slideLabel(index)} draggable={false} decoding="sync"
            onLoad={() => mark(key, "loaded")} onError={() => mark(key, "failed")} />;
          return <div key={key} className={styles.bannerSlide} aria-hidden={current ? undefined : true}>
            {slide.href
              ? <Link href={slide.href} aria-label={slideLabel(index)} tabIndex={current ? undefined : -1} draggable={false} onClick={openLink}>{image}</Link>
              : image}
          </div>;
        })}
      </div>
    </div>
    {count > 1 && <div className={styles.bannerDots}>
      {visible.map((key, index) => <button key={key} type="button" aria-label={slideLabel(index)} aria-current={index === position ? "true" : undefined}
        onClick={() => show(index)}><span aria-hidden="true" /></button>)}
    </div>}
  </div>;
}
