/**
 * Long press on a chat bubble (round 68). Touch and pen only: a mouse uses the right-click menu instead.
 * Moving the finger more than a few pixels (scrolling the list) cancels it, so a swipe never opens the menu.
 */
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_SLOP = 10;

type PressPoint = { pointerType: string; clientX: number; clientY: number; isPrimary?: boolean };

export function createLongPress(delay = LONG_PRESS_MS, slop = LONG_PRESS_SLOP) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let origin: { x: number; y: number } | null = null;
  /** Stops a press in progress. Returns true if one was running. */
  const cancel = () => {
    const running = origin !== null;
    clearTimeout(timer); timer = undefined; origin = null;
    return running;
  };
  return {
    start(event: PressPoint, fire: () => void) {
      cancel();
      if (event.pointerType === "mouse" || event.isPrimary === false) return;
      origin = { x: event.clientX, y: event.clientY };
      timer = setTimeout(() => { timer = undefined; origin = null; fire(); }, delay);
    },
    move(event: PressPoint) {
      if (origin && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > slop) cancel();
    },
    cancel,
  };
}

type Listener = (event: Event) => void;
type EventHost = { addEventListener(type: string, listener: Listener, capture: boolean): void; removeEventListener(type: string, listener: Listener, capture: boolean): void };
let pendingSwallow: (() => void) | null = null;

/**
 * After a long press opened the menu, the click some browsers send when the finger lifts must not open the photo,
 * follow the shipment link or hit a menu item. Swallows that one click; gives up shortly after the finger lifts.
 */
export function swallowNextClick(host: EventHost, settle = 500) {
  pendingSwallow?.();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const swallow = (event: Event) => { event.preventDefault(); event.stopPropagation(); done(); };
  const lifted = () => { clearTimeout(timer); timer = setTimeout(done, settle); };
  function done() {
    clearTimeout(timer);
    host.removeEventListener("click", swallow, true);
    host.removeEventListener("pointerup", lifted, true);
    host.removeEventListener("pointercancel", lifted, true);
    if (pendingSwallow === done) pendingSwallow = null;
  }
  host.addEventListener("click", swallow, true);
  host.addEventListener("pointerup", lifted, true);
  host.addEventListener("pointercancel", lifted, true);
  timer = setTimeout(done, 15000); // never left behind if the lift is missed
  pendingSwallow = done;
  return done;
}
