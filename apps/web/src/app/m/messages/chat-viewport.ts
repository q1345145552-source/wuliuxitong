/**
 * Keyboard handling for the chat page only.
 *
 * The browser does the moving wherever it can: the chat page asks for `interactive-widget=resizes-content`
 * (messages/layout.tsx), so Chrome, Android WebView and the Android app shrink the layout viewport with the
 * keyboard and the fixed chat box (inset: 0) follows in the same frame, without any script.
 * Only where the keyboard shrinks just the visual viewport (iPhone Safari / WKWebView, older browsers) the
 * chat box is pinned to the visual viewport with --chat-vh / --chat-top. That fallback is all this file sets.
 *
 * KEYBOARD_CLASS hides the bottom tabs while the keyboard is open (the app shell's own xt-keyboard-open
 * signal does the same in the Android app; iPhone and plain browsers never get that one).
 */
export const KEYBOARD_CLASS = "dh-chat-keyboard";
const KEYBOARD_MIN = 150; // Same threshold as the app shell's keyboard watch.

export type ViewportSample = { innerHeight: number; tallest: number; typing: boolean; visual?: { height: number; offsetTop: number; scale: number } };
export type ViewportState = { keyboard: boolean; pinned: { height: number; top: number } | null };

export function chatViewportState({ innerHeight, tallest, typing, visual }: ViewportSample): ViewportState {
  // Pinch zoom also shrinks the visual viewport; never treat it as a keyboard or follow it.
  if (visual && Math.abs(visual.scale - 1) > 0.01) return { keyboard: false, pinned: null };
  const visible = visual ? Math.min(innerHeight, visual.height) : innerHeight;
  const keyboard = typing && tallest - visible > KEYBOARD_MIN;
  const pinned = visual && (innerHeight - visual.height > 1 || visual.offsetTop > 0.5) ? { height: Math.round(visual.height), top: Math.round(visual.offsetTop) } : null;
  return { keyboard, pinned };
}

/** Watches until the returned stop() is called. Writes only to `box` styles and the html class. */
export function watchChatViewport(box: HTMLElement, typing: () => boolean, changed: () => void) {
  const viewport = window.visualViewport;
  const html = document.documentElement;
  let tallest = window.innerHeight;
  let frame = 0;
  let last = "";
  let stopped = false;
  const update = () => {
    frame = 0;
    if (stopped) return;
    tallest = Math.max(tallest, window.innerHeight);
    const state = chatViewportState({ innerHeight: window.innerHeight, tallest, typing: typing(), visual: viewport ? { height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale } : undefined });
    const key = `${state.keyboard}:${state.pinned?.height}:${state.pinned?.top}`;
    if (key === last) return;
    last = key;
    html.classList.toggle(KEYBOARD_CLASS, state.keyboard);
    if (state.pinned) {
      box.style.setProperty("--chat-vh", `${state.pinned.height}px`);
      box.style.setProperty("--chat-top", `${state.pinned.top}px`);
      box.dataset.pinned = "";
    } else {
      box.style.removeProperty("--chat-vh");
      box.style.removeProperty("--chat-top");
      delete box.dataset.pinned;
    }
    changed();
  };
  // Resize events already arrive before the frame is painted; handle them right there.
  const now = () => { cancelAnimationFrame(frame); update(); };
  const soon = () => { if (!frame) frame = requestAnimationFrame(update); };
  const rotate = () => { tallest = 0; setTimeout(now, 300); };
  const blur = () => setTimeout(now, 100);
  window.addEventListener("resize", now);
  window.addEventListener("orientationchange", rotate);
  viewport?.addEventListener("resize", now);
  viewport?.addEventListener("scroll", now);
  document.addEventListener("focusin", soon);
  document.addEventListener("focusout", blur);
  update();
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    window.removeEventListener("resize", now);
    window.removeEventListener("orientationchange", rotate);
    viewport?.removeEventListener("resize", now);
    viewport?.removeEventListener("scroll", now);
    document.removeEventListener("focusin", soon);
    document.removeEventListener("focusout", blur);
    html.classList.remove(KEYBOARD_CLASS);
  };
}
