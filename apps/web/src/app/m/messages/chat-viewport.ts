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
 *
 * Android app 1.2 (round 80b) resizes the page frame by frame with the keyboard animation instead of in one step.
 * The tabs used to go only past KEYBOARD_MIN (their 70px room vanished mid-way: the bar jumped down) and came back
 * as soon as the input blurred (bar up, then down with the keyboard). Now chatKeyboardRoom() hides them from the
 * first shrunk frame while typing, keeps them hidden until the page has grown back (at most KEYBOARD_HOLD_MS after
 * the blur), and --chat-shrink lets the tabs' room shrink with the keyboard (messages.module.css), so the bar
 * moves one way only. The old one-step shell and iPhone get the same result as before (shrink >= the tab room).
 */
import { draftCaretAt } from "./chat-caret";

export const KEYBOARD_CLASS = "dh-chat-keyboard";
const KEYBOARD_MIN = 150; // Same threshold as the app shell's keyboard watch.
const KEYBOARD_HOLD_MS = 1000; // After a blur, the tabs wait this long at most for the page to grow back.
const FOLLOW_SLACK = 30; // px from the bottom that still counts as "at the newest message".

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

export type KeyboardRoomSample = { innerHeight: number; tallest: number; visual?: { height: number; scale: number }; typing: boolean; keyboard: boolean; held: boolean };

/**
 * Whether the tabs are hidden and how far the page is shrunk (`shrink`, 0 when not hidden). `keyboard` is
 * chatViewportState's answer; `held` = the tabs were hidden and the input blurred less than KEYBOARD_HOLD_MS ago.
 */
export function chatKeyboardRoom({ innerHeight, tallest, visual, typing, keyboard, held }: KeyboardRoomSample) {
  if (visual && Math.abs(visual.scale - 1) > 0.01) return { hidden: false, shrink: 0 };
  // Not rounded to whole px: the tabs' room is nav height (fractional) minus this, so the bar lands exactly.
  const shrink = Math.max(0, Math.round((tallest - (visual ? Math.min(innerHeight, visual.height) : innerHeight)) * 100) / 100);
  // Going down, the last frame is often 1px short (innerHeight is whole px, the visual viewport is not): the tabs
  // wait for it, or the bar would rise 1px and drop back.
  const hidden = keyboard || (typing && shrink > 1) || (held && shrink > 0.5);
  return { hidden, shrink: hidden ? shrink : 0 };
}

export type ListScroll = { follow: boolean; top: number; anchor: number; distance: number };

/**
 * The message list's scroll handler: does it still follow the newest message? `anchor` is the highest scrollTop
 * seen while following. A page that shrinks frame by frame (Android app 1.2) fires scroll events after the next
 * resize has already moved the bottom away, so "far from the bottom" alone no longer means the person scrolled up;
 * only an actual scroll up (also a slow one, counted from the anchor) stops following.
 */
export function followAfterScroll({ follow, top, anchor, distance }: ListScroll) {
  if (distance < FOLLOW_SLACK) return { follow: true, anchor: top };
  if (follow && top >= anchor - 1) return { follow: true, anchor: Math.max(anchor, top) };
  return { follow: false, anchor: top };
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
  let wasTyping = false;
  let holdUntil = 0;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  if (glide && viewport) box.dataset.glide = "";
  const update = () => {
    frame = 0;
    if (stopped) return;
    tallest = Math.max(tallest, window.innerHeight);
    const typingNow = typing();
    if (wasTyping && !typingNow && keyboardOn) {
      holdUntil = Date.now() + KEYBOARD_HOLD_MS;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(now, KEYBOARD_HOLD_MS + 20);
    }
    wasTyping = typingNow;
    // Glide (iPhone): the input loses focus ~0.1s before the keyboard starts to go down. Keep the keyboard state
    // (tabs hidden, no bottom room) until the visible area really grows, or the bar would rise first and then drop.
    const visual = viewport ? { height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale } : undefined;
    const state = chatViewportState({ innerHeight: window.innerHeight, tallest, typing: typingNow || (glide && keyboardOn), visual, glide: glide && Boolean(viewport) });
    const room = chatKeyboardRoom({ innerHeight: window.innerHeight, tallest, visual, typing: typingNow, keyboard: state.keyboard, held: keyboardOn && Date.now() < holdUntil });
    const key = `${room.hidden}:${room.shrink}:${state.pinned?.height}:${state.pinned?.top}`;
    if (key === last) return;
    last = key;
    keyboardOn = room.hidden;
    html.classList.toggle(KEYBOARD_CLASS, room.hidden);
    if (room.hidden) box.style.setProperty("--chat-shrink", `${room.shrink}px`); else box.style.removeProperty("--chat-shrink");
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
    clearTimeout(holdTimer);
    window.removeEventListener("resize", now);
    window.removeEventListener("orientationchange", rotate);
    viewport?.removeEventListener("resize", now);
    viewport?.removeEventListener("scroll", now);
    document.removeEventListener("focusin", soon);
    document.removeEventListener("focusout", blur);
    html.classList.remove(KEYBOARD_CLASS);
    box.style.removeProperty("--chat-shrink");
    delete box.dataset.glide;
  };
}

export type TouchPoint = { x: number; y: number; at: number };
const TAP_SLOP = 10; // px: more than this is a drag (scrolling the bar), not a tap.
const TAP_LONGEST = 600; // ms: longer is a long press (iOS text selection), leave it to the system.

/**
 * The composer's touchstart / touchend on iPhone: a plain tap on the not-yet-focused input focuses it here with
 * preventScroll. Cancel the native click and place the caret ourselves after focus.
 * Returns true when it took over the tap. Everywhere else (Android, desktop, a drag, a long press, already
 * focused) it does nothing and the system handles the touch as usual.
 */
export function focusChatInput(input: HTMLTextAreaElement, start: TouchPoint | null, end: TouchPoint, apple = isAppleTouch(), active: Element | null = document.activeElement) {
  if (!apple || !start || active === input || input.disabled || input.readOnly) return false;
  if (Math.abs(end.x - start.x) > TAP_SLOP || Math.abs(end.y - start.y) > TAP_SLOP || end.at - start.at > TAP_LONGEST) return false;
  const caret = draftCaretAt(input, end.x, end.y);
  input.focus({ preventScroll: true });
  if (caret !== null) input.setSelectionRange(caret, caret);
  return true;
}

/** Only explicit refocus by the composer moves an iPhone draft to the end. */
export function refocusChatInput(input: HTMLTextAreaElement | null) {
  if (!input) return;
  input.focus({ preventScroll: true });
  if (!isAppleTouch()) return;
  const length = input.value.length;
  try { input.setSelectionRange(length, length); } catch { /* not focusable right now */ }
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
