import assert from "node:assert/strict";
import { canRecall, chatError, mergeChatMessages, watchChatForeground, type ChatMessage } from "../apps/web/src/app/m/chat";
import { MobileApiError } from "../apps/web/src/app/m/mobile-api";
import messages from "../apps/web/src/app/m/messages.json";

async function main() {
  const base: ChatMessage = { id: "b", mine: true, side: "client", content: "สวัสดี", createdAt: "2026-11-30T10:00:00.000Z", recalled: false };
  const older = { ...base, id: "a", createdAt: "2026-11-29T10:00:00.000Z" };
  const recalled = { ...base, recalled: true, content: null };
  assert.deepEqual(mergeChatMessages([base, older], [recalled, older]), [older, recalled]);
  const history = Array.from({ length: 120 }, (_, i) => ({ ...base, id: `${i}`, createdAt: new Date(Date.parse(base.createdAt) + i * 1000).toISOString() }));
  let merged = mergeChatMessages([], history.slice(70));
  merged = mergeChatMessages(merged, history.slice(20, 70));
  merged = mergeChatMessages(merged, history.slice(0, 20));
  merged = mergeChatMessages(merged, history.slice(65));
  assert.deepEqual(merged, history);
  assert.equal(canRecall(base, Date.parse(base.createdAt) + 119999), true);
  assert.equal(canRecall(base, Date.parse(base.createdAt) + 120000), false);
  assert.equal(canRecall({ ...base, mine: false }, Date.parse(base.createdAt)), false);
  assert.equal(canRecall(recalled, Date.parse(base.createdAt)), false);
  for (const [error, key] of [[new MobileApiError("connection"), "chatConnection"], [new MobileApiError("response", 429), "chatRate"], [new MobileApiError("response", 400), "chatInvalid"], [new MobileApiError("response", 500), "chatServer"]] as const) {
    assert.equal(chatError(error), key);
    assert.ok(messages.en[key]); assert.ok(messages.th[key]);
  }
  const events = new EventTarget(); let visibility = "visible"; let native: ((state: { isActive: boolean }) => void) | undefined;
  const transitions: boolean[] = []; let removed = false;
  Object.assign(globalThis, {
    document: { get visibilityState() { return visibility; }, addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events) },
    window: { Capacitor: { isNativePlatform: () => true, Plugins: { App: { addListener: async (_: string, callback: typeof native) => { native = callback; return { remove: async () => { removed = true; } }; } } } } },
  });
  const stop = watchChatForeground(active => transitions.push(active));
  await Promise.resolve(); await Promise.resolve();
  native!({ isActive: false });
  events.dispatchEvent(new Event("visibilitychange")); // browser visible must not undo native background
  native!({ isActive: true });
  visibility = "hidden"; events.dispatchEvent(new Event("visibilitychange"));
  stop(); events.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(transitions, [true, false, false, true, false]); assert.equal(removed, true);
  console.log("PASS: history merge/order/ID dedup/recall replacement, recall expiry/ownership, bilingual error mapping, browser/native lifecycle cleanup");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
