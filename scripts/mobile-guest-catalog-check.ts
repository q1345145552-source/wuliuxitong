import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { readFileSync } from "node:fs";

/** Runs inside each catalog's standalone test process, with no real requests. */
export async function checkGuestCatalog(
  catalog: "clearance" | "sourcing",
  page: (signal: AbortSignal) => Promise<{ items: unknown[] }>,
  categories: (signal: AbortSignal) => Promise<unknown[]>,
) {
  // A failed request leaves categories null: clearing it again cannot trigger a retry on its own.
  const list = readFileSync(`apps/web/src/app/m/${catalog}/page.tsx`, "utf8");
  assert.match(list, /function refresh\(\)\s*\{[^}]*setCategories\(null\)[^}]*setReload\(/);
  assert.match(list, /\[categories, signedIn, setCategories, reload\]/, "分类首次失败后，刷新也要重新获取分类");
  const native = globalThis.AbortSignal;
  const previousFetch = globalThis.fetch;
  try {
    for (const missing of [["any"], ["timeout"], ["any", "timeout"]]) {
      globalThis.AbortSignal = class extends native {};
      for (const method of missing) Object.defineProperty(AbortSignal, method, { value: undefined });
      const parent = new AbortController();
      const paths: string[] = [];
      let cancelDuringBody = false;
      let forwarded = false;
      globalThis.fetch = async (input, init) => {
        paths.push(String(input).split("?")[0]);
        assert.equal(new Headers(init?.headers).has("Authorization"), false);
        if (catalog === "sourcing") assert.equal(init?.credentials, "omit");
        assert.equal(init?.cache, "no-store");
        assert.equal(init?.redirect, "error");
        return Object.assign(new Response(), {
          async json() {
            if (cancelDuringBody) {
              parent.abort();
              forwarded = init?.signal?.aborted === true;
              throw new Error("cancelled");
            }
            return { code: "OK", data: { items: [], page: 1, pageSize: 20, total: 0 } };
          },
        });
      };
      assert.deepEqual((await page(parent.signal)).items, []);
      assert.deepEqual(await categories(parent.signal), []);
      assert.deepEqual(paths, [`/client/${catalog}-products/public`, `/client/${catalog}-categories/public`]);
      assert.equal(getEventListeners(parent.signal, "abort").length, 0);
      cancelDuringBody = true;
      await assert.rejects(page(parent.signal));
      assert.ok(forwarded, "切换分类时，已收到响应头的旧请求也要能取消");
      assert.equal(getEventListeners(parent.signal, "abort").length, 0);

      // The server sent 503 headers but never finished the body. Every retry must release it.
      let cancelled = 0;
      globalThis.fetch = async () => new Response(new ReadableStream({
        cancel() { cancelled++; },
      }), { status: 503 });
      const retry = new AbortController();
      for (let n = 0; n < 6; n++) await assert.rejects(categories(retry.signal));
      await assert.rejects(page(retry.signal));
      assert.equal(cancelled, 7, "不要让未读的错误正文占满连接");
      assert.equal(retry.signal.aborted, false);
      assert.equal(getEventListeners(retry.signal, "abort").length, 0);
    }
  } finally {
    globalThis.AbortSignal = native;
    globalThis.fetch = previousFetch;
  }
}
