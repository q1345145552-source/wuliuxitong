import { safePushPath } from "../../../../../packages/shared-types/push-path";
import { CHAT_UNREAD_CHANGED, watchChatForeground } from "./chat";
import { readCustomerSession, safeMobileNext } from "./customer-session";
import type { Language } from "./i18n";
import { requestMobileApi } from "./mobile-api";

// Phone push for the Double H App shell 1.1+. A browser and the 1.0 shell have no DhPush
// plugin: every entry below then returns before touching any plugin or sending any request.
// The push token and all state except the "Not now" record live in this module's memory only.

type Handle = { remove: () => Promise<void> };
type Permission = { receive?: unknown };
type PushPlugin = {
  checkPermissions: () => Promise<Permission>;
  requestPermissions: () => Promise<Permission>;
  register: () => Promise<unknown>;
  addListener: (event: string, callback: (payload: unknown) => void) => Promise<Handle>;
};
type AvailabilityPlugin = { isAvailable: () => Promise<{ available?: unknown; platform?: unknown }> };
type Bridge = { isNativePlatform?: () => boolean; Plugins?: { DhPush?: Partial<AvailabilityPlugin>; PushNotifications?: Partial<PushPlugin> } };

/** off: browser, old shell, push unavailable on this phone, or not known yet. */
export type PushStatus = "off" | "prompt" | "granted" | "denied";
export type PushSnapshot = { detecting?: boolean; status: PushStatus; asking: boolean; card: boolean };
export type PushPreferences = { shipmentStatus: boolean; chatReply: boolean; newArrivals: boolean };

export const PUSH_OPENED = "double-h:push-opened";
export const PUSH_RECEIVED = "double-h:push-received";
export const PUSH_PROMPT_KEY = "double-h.push-prompt";
export const PUSH_LATER_MS = 7 * 24 * 60 * 60 * 1000;
export const PUSH_REGISTER_GAP_MS = 5000;
const SETTLE_MS = 400;
const PLUGIN_TIMEOUT_MS = 4000;
const OPEN_VALID_MS = 10 * 60 * 1000;
const LOGOUT_BUDGET_MS = 3000;

const OFF: PushSnapshot = { status: "off", asking: false, card: false };
let snapshot = OFF;
const subscribers = new Set<() => void>();
let started = false;
let platform: "android" | "ios" | null = null;
let available: Promise<boolean> | null = null;
let refreshes = 0;
let foreground = false;
let enabled = false;
let language: Language | null = null;
let deviceToken: string | null = null;
let tokenWaiters: Array<(token: string) => void> = [];
let tokenAskedAt = 0;
let want = false;
let again = false;
let flight: { key: string; controller: AbortController } | null = null;
let last: { key: string; at: number } | null = null;
let registeredSession: string | null = null;
let releasedSession: string | null = null;
let failures = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let opened: { path: string; at: number } | null = null;

function bridge(): { availability: AvailabilityPlugin; push: PushPlugin } | null {
  if (typeof window === "undefined") return null;
  try {
    const cap = (window as unknown as { Capacitor?: Bridge }).Capacitor;
    if (!cap?.isNativePlatform?.()) return null;
    const availability = cap.Plugins?.DhPush, push = cap.Plugins?.PushNotifications;
    if (typeof availability?.isAvailable !== "function" || typeof push?.checkPermissions !== "function" || typeof push.requestPermissions !== "function" ||
        typeof push.register !== "function" || typeof push.addListener !== "function") return null;
    return { availability: availability as AvailabilityPlugin, push: push as PushPlugin };
  } catch {
    return null;
  }
}

function limited<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const limit = setTimeout(() => reject(new Error("timeout")), PLUGIN_TIMEOUT_MS);
    work.then(value => { clearTimeout(limit); resolve(value); }, error => { clearTimeout(limit); reject(error); });
  });
}

function readPrompt(): { later?: unknown; declined?: unknown } {
  try {
    const value = JSON.parse(window.localStorage.getItem(PUSH_PROMPT_KEY) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}
function writePrompt(value: { later: number } | { declined: true }) {
  try { window.localStorage.setItem(PUSH_PROMPT_KEY, JSON.stringify(value)); } catch { /* Optional storage: the card stays hidden for this visit. */ }
}
function cardHidden(): boolean {
  const record = readPrompt();
  return record.declined === true || (typeof record.later === "number" && Date.now() - record.later < PUSH_LATER_MS);
}

let hiddenForVisit = false;
function publish(status: PushStatus, asking: boolean) {
  const card = status === "prompt" && !hiddenForVisit && !cardHidden();
  if (!snapshot.detecting && snapshot.status === status && snapshot.asking === asking && snapshot.card === card) return;
  snapshot = { status, asking, card };
  subscribers.forEach(listener => listener());
}

export function subscribePush(listener: () => void) { subscribers.add(listener); return () => { subscribers.delete(listener); }; }
export function getPushSnapshot(): PushSnapshot { return snapshot; }
export function getServerPushSnapshot(): PushSnapshot { return OFF; }

function detect(plugins: { availability: AvailabilityPlugin }): Promise<boolean> {
  available ??= (async () => {
    try {
      const answer = await limited(plugins.availability.isAvailable());
      if (answer?.available !== true || (answer.platform !== "android" && answer.platform !== "ios")) return false;
      platform = answer.platform;
      return true;
    } catch {
      available = null; // No answer this time; ask again on the next foreground.
      return false;
    }
  })();
  return available;
}

/** Read the system permission. A phone that was already asked (either answer) never shows the card again. */
async function refresh(settled = false): Promise<void> {
  const plugins = bridge();
  const current = ++refreshes;
  let status: PushStatus = "off";
  if (plugins && await detect(plugins)) {
    try {
      const receive = (await limited(plugins.push.checkPermissions()))?.receive;
      status = receive === "granted" ? "granted" : receive === "prompt" ? "prompt" : receive === "denied" || receive === "prompt-with-rationale" ? "denied" : "off";
    } catch { /* Unknown: show nothing. */ }
  }
  if (current !== refreshes) return;
  // Coming back to the app ends a system question that never answered, so the button works again.
  publish(status, settled ? false : snapshot.asking);
}

function appVersion(): string {
  try { return /DoubleHApp\/([0-9][0-9A-Za-z.]{0,15})/.exec(window.navigator.userAgent)?.[1] ?? ""; } catch { return ""; }
}

function schedule(delay = SETTLE_MS) {
  clearTimeout(timer);
  timer = setTimeout(() => { void sync(); }, delay);
}

async function sync(): Promise<void> {
  const plugins = bridge();
  const session = readCustomerSession();
  if (!plugins || !want || !enabled || !platform || !language || !session || snapshot.status !== "granted" || session.token === releasedSession) return;
  if (!deviceToken) {
    // The address arrives through the "registration" listener, which calls back into this function.
    if (Date.now() - tokenAskedAt < PUSH_REGISTER_GAP_MS) return;
    tokenAskedAt = Date.now();
    void Promise.resolve().then(() => plugins.push.register()).catch(() => undefined);
    return;
  }
  const key = `${session.token}\n${deviceToken}\n${language}`;
  if (flight) { if (flight.key !== key) again = true; return; }
  // The same phone, account and language at most once per gap; a request inside the gap is sent when it ends.
  const wait = last?.key === key ? PUSH_REGISTER_GAP_MS - (Date.now() - last.at) : 0;
  if (wait > 0) { schedule(wait); return; }
  const controller = new AbortController();
  flight = { key, controller };
  let done = false;
  try {
    await requestMobileApi("/client/push/devices/register", {
      method: "POST", signal: controller.signal,
      body: JSON.stringify({ platform, token: deviceToken, locale: language, appVersion: appVersion() }),
    });
    done = true;
  } catch { /* Retried below or by the next trigger. Nothing is logged: the body holds the push token. */ }
  flight = null;
  if (done) {
    last = { key, at: Date.now() };
    registeredSession = session.token;
    failures = 0;
    if (!again) want = false;
  } else if (!controller.signal.aborted && ++failures <= 2) {
    schedule(15000);
    return;
  }
  if (again) { again = false; schedule(); }
}

function request() { want = true; failures = 0; schedule(); }

function payloadData(payload: unknown): Record<string, unknown> {
  const data = (payload as { data?: unknown } | null)?.data;
  return data && typeof data === "object" ? data as Record<string, unknown> : {};
}

function announce(category: unknown) {
  window.dispatchEvent(new CustomEvent(PUSH_RECEIVED, { detail: category === "chatReply" ? "chatReply" : category === "shipmentStatus" ? "shipmentStatus" : "other" }));
  if (category !== "shipmentStatus") window.dispatchEvent(new Event(CHAT_UNREAD_CHANGED));
}

/** Same rule as the backend, plus the login-return rule: only our own pages under /m, never the login page. */
export function pushTarget(raw: unknown): string | null {
  const path = safePushPath(raw);
  return path && safeMobileNext(path) === path ? path : null;
}

/** The page a tapped push asked for, once. It waits in memory while the customer signs in. */
export function takePushOpened(): string | null {
  const value = opened;
  opened = null;
  return value && Date.now() - value.at < OPEN_VALID_MS ? value.path : null;
}

/** Called once by the persistent /m layout. Listeners attach first: the tap that launched the app is replayed to them. */
export function startPush(): void {
  const plugins = bridge();
  if (started || !plugins) return;
  started = true;
  // Distinguish the first native check from a phone known to lack push support.
  snapshot = { ...OFF, detecting: true };
  subscribers.forEach(listener => listener());
  const listen = (event: string, callback: (payload: unknown) => void) => {
    try { void Promise.resolve(plugins.push.addListener(event, callback)).catch(() => undefined); } catch { /* Listener unavailable. */ }
  };
  listen("registration", payload => {
    const value = (payload as { value?: unknown } | null)?.value;
    if (typeof value !== "string" || !value) return;
    const waiters = tokenWaiters;
    tokenWaiters = [];
    waiters.forEach(resolve => resolve(value));
    if (value === deviceToken) return;
    // First address of this visit completes the pending registration; a changed address registers again.
    if (deviceToken) want = true;
    deviceToken = value;
    schedule(0);
  });
  listen("registrationError", () => undefined);
  listen("pushNotificationReceived", payload => announce(payloadData(payload).category));
  listen("pushNotificationActionPerformed", payload => {
    const data = payloadData((payload as { notification?: unknown } | null)?.notification);
    announce(data.category);
    const path = pushTarget(data.path);
    if (!path) return;
    opened = { path, at: Date.now() };
    window.dispatchEvent(new Event(PUSH_OPENED));
  });
  watchChatForeground(active => {
    if (active === foreground) return;
    foreground = active;
    // Opening the app and every return to the foreground register again when the system allows notifications.
    if (active) void refresh(true).then(request);
  });
}

/** The layout reports whether a confirmed customer is on a protected page, and the current language. */
export function setPushContext(active: boolean, next: Language): void {
  const languageChanged = language !== null && language !== next;
  enabled = active;
  language = next;
  if (!started || !active) return;
  if (languageChanged || registeredSession !== readCustomerSession()?.token) request();
}

let asking: Promise<PushStatus> | null = null;

/**
 * Only a user action opens the system question. Repeated taps share one request.
 * Resolves with the status after the answer ("off" when there is nothing to ask on this phone).
 */
export function requestPushPermission(): Promise<PushStatus> {
  const plugins = bridge();
  if (asking) return asking;
  if (!plugins || snapshot.status !== "prompt") return Promise.resolve(snapshot.status);
  publish("prompt", true);
  asking = (async () => {
    let receive: unknown;
    try { receive = (await plugins.push.requestPermissions())?.receive; } catch { /* Treated as not allowed. */ }
    if (receive !== "granted") writePrompt({ declined: true });
    await refresh(true);
    if (receive === "granted") request();
    return snapshot.status;
  })().finally(() => { asking = null; });
  return asking;
}

/** Home card and account button: the same system question, without waiting for the answer. */
export function enablePush(): void {
  if (snapshot.asking || snapshot.status !== "prompt") return;
  void requestPushPermission();
}

export function dismissPushCard(): void {
  writePrompt({ later: Date.now() });
  hiddenForVisit = !cardHidden(); // Storage refused the record: still hide the card for this visit.
  publish(snapshot.status, snapshot.asking);
}

/**
 * Sign-out step: remove this phone from the account. Never rejects and never takes longer than the budget.
 * Returns nothing at all outside the new App, so a browser sign-out proceeds exactly as before.
 */
export function releasePushDevice(): Promise<void> | undefined {
  const plugins = bridge();
  const session = readCustomerSession();
  if (!plugins || !session) return undefined;
  return release(plugins.push, session.token);
}

async function release(push: PushPlugin, sessionToken: string): Promise<void> {
  releasedSession = sessionToken;
  want = false;
  clearTimeout(timer);
  flight?.controller.abort();
  const controller = new AbortController();
  const limit = setTimeout(() => controller.abort(), LOGOUT_BUDGET_MS);
  try {
    let token = deviceToken;
    if (!token && snapshot.status === "granted") {
      token = await new Promise<string | null>(resolve => {
        tokenWaiters.push(resolve);
        controller.signal.addEventListener("abort", () => resolve(null));
        setTimeout(() => resolve(null), LOGOUT_BUDGET_MS / 2);
        void Promise.resolve().then(() => push.register()).catch(() => undefined);
      });
    }
    if (token && !controller.signal.aborted) {
      await requestMobileApi("/client/push/devices/unregister", { method: "POST", signal: controller.signal, body: JSON.stringify({ token }) });
    }
  } catch { /* Offline or slow: signing out continues. */ } finally {
    clearTimeout(limit);
    registeredSession = null;
    last = null;
  }
}

function preferences(value: unknown): PushPreferences {
  const row = value as Partial<PushPreferences> | null;
  if (typeof row?.shipmentStatus !== "boolean" || typeof row.chatReply !== "boolean" || typeof row.newArrivals !== "boolean") throw new Error("Invalid preferences");
  return { shipmentStatus: row.shipmentStatus, chatReply: row.chatReply, newArrivals: row.newArrivals };
}
export async function fetchPushPreferences(signal?: AbortSignal): Promise<PushPreferences> {
  return preferences(await requestMobileApi("/client/push/preferences", { signal }));
}
export async function savePushPreference(key: keyof PushPreferences, value: boolean): Promise<PushPreferences> {
  return preferences(await requestMobileApi("/client/push/preferences/update", { method: "POST", body: JSON.stringify({ [key]: value }) }));
}
