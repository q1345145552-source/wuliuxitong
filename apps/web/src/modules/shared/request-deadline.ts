const noop = () => {};

/**
 * 给单次请求加超时，不中止外层的刷新队列。调用方在读完响应体后用 finally 释放。
 * 部分浏览器有 AbortController，但没有 AbortSignal.any 或 timeout。
 */
export function createRequestDeadline(parent: AbortSignal | null | undefined, ms: number) {
  if (parent?.aborted) return { signal: parent, dispose: noop };
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    && (!parent || typeof AbortSignal.any === "function")) {
    const timeout = AbortSignal.timeout(ms);
    return { signal: parent ? AbortSignal.any([parent, timeout]) : timeout, dispose: noop };
  }

  const controller = new AbortController();
  const timer = setTimeout(abort, ms);
  function dispose() {
    clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
  }
  function abort() {
    dispose();
    controller.abort();
  }
  parent?.addEventListener("abort", abort, { once: true });
  return { signal: controller.signal, dispose };
}
