import { MobileApiError } from "./mobile-api";
import type { MessageKey } from "./i18n";

export type ChatRef = { type: "shipment"; id: string; no: string; title: string | null; status: string | null; gone?: boolean };
export type ChatMessage = { id: string; side: "client" | "cs"; mine: boolean; content: string | null; createdAt: string; recalled: boolean; imageUrl?: string | null; ref?: ChatRef | null };
export type ChatBatch = { messages: ChatMessage[]; hasMore: boolean; serverTime: string; peerReadAt: string | null };
export const CHAT_UNREAD_CHANGED = "double-h:chat-unread-changed";
export function mergeChatMessages(previous: ChatMessage[], incoming: ChatMessage[]) {
  const byId = new Map(previous.map(message => [message.id, message]));
  incoming.forEach(message => byId.set(message.id, message));
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
export function canRecall(message: ChatMessage, now: number) {
  return message.mine && !message.recalled && now - Date.parse(message.createdAt) < 120000;
}
export function chatError(error: unknown): MessageKey {
  if (error instanceof MobileApiError) {
    if (error.kind === "connection") return "chatConnection";
    if (error.status === 429) return "chatRate";
    if (error.status === 400 || error.status === 403 || error.status === 404) return "chatInvalid";
  }
  return "chatServer";
}

/** Browser and Capacitor lifecycle share one transition, including native background events. */
export function watchChatForeground(callback: (active: boolean) => void) {
  let nativeActive = true;
  let disposed = false;
  let listener: { remove: () => Promise<void> } | undefined;
  const update = () => callback(nativeActive && document.visibilityState === "visible");
  document.addEventListener("visibilitychange", update);
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { App?: {
    addListener: (event: string, cb: (state: { isActive: boolean }) => void) => Promise<{ remove: () => Promise<void> }>;
  } } } }).Capacitor;
  if (cap?.isNativePlatform?.() && cap.Plugins?.App) {
    void Promise.resolve(cap.Plugins.App.addListener("appStateChange", ({ isActive }) => { nativeActive = isActive; update(); }))
      .then(value => { if (disposed) void value.remove(); else listener = value; }).catch(() => undefined);
  }
  update();
  return () => { disposed = true; document.removeEventListener("visibilitychange", update); void listener?.remove(); };
}
