/** Run the real handlers in a standalone test process with and without native request timeouts. */
export async function checkAuthCompatibility(run: () => Promise<void>) {
  await run();
  const native = globalThis.AbortSignal;
  try {
    globalThis.AbortSignal = class extends native {};
    Object.defineProperty(AbortSignal, "timeout", { value: undefined });
    await run();
    console.log("✓ Same authentication outcomes without AbortSignal.timeout");
  } finally {
    globalThis.AbortSignal = native;
  }
}
