/**
 * Keyboard handling for the chat page only (Messages and the clearance inquiry chat).
 *
 * Android app / Chrome: the chat page asks for `interactive-widget=resizes-content` (messages/layout.tsx) and the
 * Android app shell resizes the whole WebView with the keyboard, so the fixed chat box (inset: 0) follows the page
 * size without any script. Nothing here moves it there.
 *
 * iPhone (Safari / WKWebView, round 80): the keyboard only shrinks the visual viewport. Two things used to move the
 * chat at once — WebKit's own animated scroll that brings a focused field above the keyboard (the whole page slid
 * up by the keyboard height, ~416pt on an iPhone 18 Pro Max) and this script pinning the box to the scrolled visual
 * viewport in the same moment — so the page went up, jumped down and slid back (and the reverse on closing).
 * Now only one side moves it:
 *   - focusChatInput() (the composer's touchend) focuses the input with preventScroll, so WebKit does not scroll
 *     the page at all; the box keeps top 0.
 *   - "glide" mode always sizes the box to the visual viewport (--chat-vh) and CSS eases that height with the
 *     keyboard's own timing (messages.module.css, [data-glide]), so the input bar travels with the keyboard.
 *   - If the page is scrolled anyway (dragging the page while the keyboard is up, a focus from elsewhere), the box
 *     still follows the visual viewport through --chat-top, as before.
 *
 * KEYBOARD_CLASS hides the bottom tabs while the keyboard is open (the app shell's own xt-keyboard-open
 * signal does the same in the Android app; iPhone and plain browsers never get that one).
 */
export const KEYBOARD_CLASS = "dh-chat-keyboard";
const KEYBOARD_MIN = 150; // Same threshold as the app shell's keyboard watch.

export type ViewportSample = { innerHeight: number; tallest: number; typing: boolean; visual?: { height: number; offsetTop: number; scale: number }; glide?: boolean };
export type ViewportState = { keyboard: boolean; pinned: { height: number; top: number } | null };

type NavigatorLike = { userAgent?: string; platform?: string; maxTouchPoints?: number };

/** iPhone / iPad WebKit (iPadOS reports a Mac platform but has touch points). */
export function isAppleTouch(nav: NavigatorLike | undefined = globalThis.navigator) {
  if (!nav) return false;
  return /iPhone|iPad|iPod/.test(nav.userAgent ?? "") || (nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1);
}

export function chatViewportState({ innerHeight, tallest, typing, visual, glide }: ViewportSample): ViewportState {
  // Pinch zoom also shrinks the visual viewport; never treat it as a keyboard or follow it.
  if (visual && Math.abs(visual.scale - 1) > 0.01) return { keyboard: false, pinned: null };
  const visible = visual ? Math.min(innerHeight, visual.height) : innerHeight;
  const keyboard = typing && tallest - visible > KEYBOARD_MIN;
  // Glide (iPhone): always sized from the visual viewport, so the height has a number to ease from and to.
  const pinned = visual && (glide || innerHeight - visual.height > 1 || visual.offsetTop > 0.5) ? { height: Math.round(visual.height), top: Math.round(visual.offsetTop) } : null;
  return { keyboard, pinned };
}

/** Watches until the returned stop() is called. Writes only to `box` styles and the html class. */
export function watchChatViewport(box: HTMLElement, typing: () => boolean, changed: () => void, glide = isAppleTouch()) {
  const viewport = window.visualViewport;
  const html = document.documentElement;
  let tallest = window.innerHeight;
  let frame = 0;
  let last = "";
  let stopped = false;
  let keyboardOn = false;
  if (glide && viewport) box.dataset.glide = "";
  const update = () => {
    frame = 0;
    if (stopped) return;
    tallest = Math.max(tallest, window.innerHeight);
    // Glide (iPhone): the input loses focus ~0.1s before the keyboard starts to go down. Keep the keyboard state
    // (tabs hidden, no bottom room) until the visible area really grows, or the bar would rise first and then drop.
    const state = chatViewportState({ innerHeight: window.innerHeight, tallest, typing: typing() || (glide && keyboardOn), visual: viewport ? { height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale } : undefined, glide: glide && Boolean(viewport) });
    const key = `${state.keyboard}:${state.pinned?.height}:${state.pinned?.top}`;
    if (key === last) return;
    last = key;
    keyboardOn = state.keyboard;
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
    delete box.dataset.glide;
  };
}

export type TouchPoint = { x: number; y: number; at: number };
const TAP_SLOP = 10; // px: more than this is a drag (scrolling the bar), not a tap.
const TAP_LONGEST = 600; // ms: longer is a long press (iOS text selection), leave it to the system.

/**
 * The composer's touchstart / touchend on iPhone: a plain tap on the not-yet-focused input focuses it here with
 * preventScroll and cancels the native focus, so WebKit shows the keyboard without scrolling the page up first.
 * Returns true when it took over the tap. Everywhere else (Android, desktop, a drag, a long press, already
 * focused) it does nothing and the system handles the touch as usual.
 */
export function focusChatInput(input: HTMLTextAreaElement, start: TouchPoint | null, end: TouchPoint, apple = isAppleTouch(), active: Element | null = document.activeElement) {
  if (!apple || !start || active === input || input.disabled || input.readOnly) return false;
  if (Math.abs(end.x - start.x) > TAP_SLOP || Math.abs(end.y - start.y) > TAP_SLOP || end.at - start.at > TAP_LONGEST) return false;
  input.focus({ preventScroll: true });
  // Caret at the end of a saved draft (the tap position is lost with the native focus).
  const length = input.value.length;
  try { input.setSelectionRange(length, length); } catch { /* not focusable right now */ }
  return true;
}


type Finger = { clientX: number; clientY: number };
type InputTouch = { currentTarget: HTMLTextAreaElement; touches: ArrayLike<Finger>; changedTouches: ArrayLike<Finger>; timeStamp: number; preventDefault: () => void };
const touchStarts = new WeakMap<HTMLTextAreaElement, TouchPoint>();
const touchPoint = (event: InputTouch): TouchPoint | null => { const finger = event.changedTouches[0]; return finger ? { x: finger.clientX, y: finger.clientY, at: event.timeStamp } : null; };

/** The composer input's touch handlers (no React state: the start point is kept per element). */
export function chatInputTouchStart(event: InputTouch) {
  const point = event.touches.length === 1 ? touchPoint(event) : null;
  if (point) touchStarts.set(event.currentTarget, point); else touchStarts.delete(event.currentTarget);
}
export function chatInputTouchEnd(event: InputTouch) {
  const start = touchStarts.get(event.currentTarget) ?? null;
  touchStarts.delete(event.currentTarget);
  const end = touchPoint(event);
  if (end && focusChatInput(event.currentTarget, start, end)) event.preventDefault();
}
export function chatInputTouchCancel(event: Pick<InputTouch, "currentTarget">) {
  touchStarts.delete(event.currentTarget);
}
