import assert from "node:assert/strict";
import { imageMime, prepareChatImage, ChatImageError } from "../apps/web/src/app/m/messages/chat-image";
import { mergeChatMessages, type ChatMessage } from "../apps/web/src/app/m/chat";
import words from "../apps/web/src/app/m/messages.json";

async function main() {
  assert.equal(imageMime(Uint8Array.from([255, 216, 255, 224])), "image/jpeg");
  assert.equal(imageMime(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])), "image/png");
  for (const header of ["GIF87a", "GIF89a"]) assert.equal(imageMime(new TextEncoder().encode(header)), "image/gif");
  assert.equal(imageMime(new TextEncoder().encode("RIFF1234WEBP")), "image/webp");
  for (const text of ["", "GIF89", "RIFF1234WAVE", "<svg></svg>", "not a photo"]) {
    assert.equal(imageMime(new TextEncoder().encode(text)), null);
  }
  let requests = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { ++requests; throw new Error("unexpected request"); };
  try {
    for (const name of ["fake.jpg", "fake.png", "fake.webp", "fake.gif"]) {
      await assert.rejects(prepareChatImage(new File(["text renamed as a photo"], name, { type: "image/jpeg" })),
        error => error instanceof ChatImageError && error.key === "chatImageInvalid");
    }
    await assert.rejects(prepareChatImage(new File(["GIF89a"], "camera.gif"), true),
      error => error instanceof ChatImageError && error.key === "chatImageInvalid");
    assert.equal(requests, 0);
  } finally { globalThis.fetch = originalFetch; }
  const photo: ChatMessage = { id: "photo", side: "client", mine: true, content: "photo", createdAt: "2026-11-30T00:00:00Z", recalled: false, imageUrl: "/images/photo.jpg", ref: { type: "shipment", id: "shipment", no: "DEMO001", title: "原文", status: "created" } };
  const recalled = { ...photo, recalled: true, content: null, imageUrl: null, ref: null };
  const merged = mergeChatMessages([photo], [recalled, recalled]);
  assert.deepEqual(merged, [recalled]);
  for (const key of ["chatImageRate", "chatPermission", "chatRefGone", "chatImageInvalid", "chatImageLarge"] as const) {
    assert.ok(words.th[key]); assert.ok(words.en[key]);
  }
  console.log("PASS: image signatures, spoofed-extension rejection before requests, camera GIF rejection, recalled attachment replacement and bilingual errors");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
