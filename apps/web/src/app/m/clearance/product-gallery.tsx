"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLanguage } from "../language-provider";
import { fill } from "../clearance-data";
import { ClearanceDialog, showIfLoaded, showLoaded } from "./clearance-ui";
import s from "./clearance.module.css";

/** Swipe left / right (scroll snapping), "2 / 5" underneath, tap for full screen. No library. */
export function Gallery({ images }: { images: string[] }) {
  const { t } = useLanguage();
  const [index, setIndex] = useState(0);
  const [viewer, setViewer] = useState<number | null>(null);
  const total = images.length;
  if (!total) return <div className={s.galleryEmpty}>{t("clearanceNoImage")}</div>;
  return <section className={s.gallery} aria-label={t("clearanceImages")}>
    <Slides images={images} start={index} onIndex={setIndex} render={(src, n) => <button type="button" className={s.slideButton} aria-haspopup="dialog" aria-label={fill(t("clearanceOpenImage"), { n: n + 1, total })} onClick={() => setViewer(n)}>
      <img src={src} alt="" decoding="async" ref={showIfLoaded} onLoad={showLoaded} />
    </button>} />
    {viewer !== null && <ClearanceDialog labelId="clearance-viewer-title" className={s.viewer} close={() => setViewer(null)}>
      <h2 id="clearance-viewer-title" className={s.visuallyHidden}>{t("clearanceImages")}</h2>
      <button type="button" className={s.viewerClose} autoFocus onClick={() => setViewer(null)}>{t("close")}</button>
      <Slides images={images} start={viewer} onIndex={n => { setIndex(n); }} full render={src => <img src={src} alt="" decoding="async" />} />
    </ClearanceDialog>}
  </section>;
}

function Slides({ images, start, onIndex, render, full = false }: { images: string[]; start: number; onIndex: (n: number) => void; render: (src: string, n: number) => ReactNode; full?: boolean }) {
  const { t } = useLanguage();
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(start);
  const total = images.length;
  // Open at the requested picture without an animation.
  useEffect(() => {
    const node = track.current;
    if (node) node.scrollLeft = start * node.clientWidth;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function scrolled() {
    const node = track.current;
    if (!node || !node.clientWidth) return;
    const next = Math.min(total - 1, Math.max(0, Math.round(node.scrollLeft / node.clientWidth)));
    if (next !== index) { setIndex(next); onIndex(next); }
  }
  function go(n: number) {
    const node = track.current;
    if (node) node.scrollTo({ left: n * node.clientWidth, behavior: "smooth" });
  }
  return <div className={full ? s.slidesFull : s.slides}>
    <div ref={track} className={s.track} onScroll={scrolled}>
      {images.map((src, n) => <div key={`${n}-${src}`} className={s.slide} role="group" aria-roledescription="slide" aria-label={fill(t("clearanceImageOf"), { n: n + 1, total })}>{render(src, n)}</div>)}
    </div>
    {total > 1 && <div className={s.slideNav}>
      <button type="button" aria-label={t("clearancePrevImage")} disabled={index === 0} onClick={() => go(index - 1)}>‹</button>
      <span aria-live="polite" aria-atomic="true"><span className={s.visuallyHidden}>{fill(t("clearanceImageOf"), { n: index + 1, total })}</span><span aria-hidden="true">{index + 1} / {total}</span></span>
      <button type="button" aria-label={t("clearanceNextImage")} disabled={index === total - 1} onClick={() => go(index + 1)}>›</button>
    </div>}
  </div>;
}
