"use client";

import { useEffect, useReducer, useRef } from "react";

/**
 * 物流轨迹「派送信息」里的签收图（2026-12-24 签收图多张；后端规则见 apps/api/src/modules/admin-ops/sign-photos.ts）。
 *
 * 轨迹接口只给编号（refs，第一张在前），图在这里按编号一张张取、取过的记住：
 * 客户开着弹窗每 10 秒刷新一次轨迹，编号没变就不再取；补传 / 作废 / 换图以后编号变了，只取新的那几张。
 * 同时最多取 2 张（单张最大好几 MB，别一下子把带宽占满）。
 * 一张：跟原来一样大图；几张：排成一排小图。点图看大图（大图能左右翻，由弹窗那边管）。
 */
export type SignPhotoLoader = (ref: string, signal: AbortSignal) => Promise<string>;

type Thumb = { src: string } | { error: string };

const PARALLEL = 2;

export function SignPhotoStrip({
  refs,
  load,
  onZoom,
}: {
  refs: readonly string[];
  load: SignPhotoLoader;
  onZoom: (srcs: string[], index: number) => void;
}) {
  // 取到的图记在 ref 里（同步写，下一轮刷新马上认得出「这张取过了」），再用一个计数触发重画
  const cache = useRef(new Map<string, Thumb>());
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [retryTick, retry] = useReducer((n: number) => n + 1, 0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const key = refs.join("|");

  useEffect(() => {
    const controller = new AbortController();
    // 每一轮只管「还没取到」的；上一轮取到一半被打断（编号变了 / 关弹窗）的，这一轮重新取
    const queue = refs.filter((r) => !cache.current.has(r));
    let next = 0;
    const worker = async () => {
      while (next < queue.length && !controller.signal.aborted) {
        const ref = queue[next++];
        try {
          const src = await loadRef.current(ref, controller.signal);
          if (controller.signal.aborted) return;
          cache.current.set(ref, { src });
        } catch (e) {
          if (controller.signal.aborted) return;
          cache.current.set(ref, { error: e instanceof Error ? e.message : "签收图没加载出来" });
        }
        redraw();
      }
    };
    for (let i = 0; i < PARALLEL; i++) void worker();
    return () => controller.abort();
    // refs 内容一样就不重跑（每次刷新轨迹 refs 都是新数组）；retryTick 变了说明有人点了「重试」
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, retryTick]);

  if (refs.length === 0) return null;

  const loaded = refs.flatMap((ref) => {
    const t = cache.current.get(ref);
    return t && "src" in t ? [{ ref, src: t.src }] : [];
  });
  const zoom = (ref: string) => {
    const index = loaded.findIndex((x) => x.ref === ref);
    if (index >= 0) onZoom(loaded.map((x) => x.src), index);
  };
  const single = refs.length === 1;
  const box = single
    ? { width: 200, height: 140 }
    : { width: 110, height: 110 };
  const placeholder = {
    ...box,
    borderRadius: 6,
    border: "1px solid var(--l-soft)",
    background: "var(--bg-soft, #f5f6f8)",
    color: "var(--t-faint)",
    fontSize: 12,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    textAlign: "center" as const,
    padding: 6,
  };

  return (
    <div style={{ marginTop: 6 }} data-sign-photos={refs.length}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {refs.map((ref, i) => {
          const t = cache.current.get(ref);
          if (!t) return <div key={ref} style={placeholder}>签收图加载中…</div>;
          if ("error" in t) {
            return (
              <button
                key={ref}
                type="button"
                title={t.error}
                style={{ ...placeholder, cursor: "pointer" }}
                onClick={() => { cache.current.delete(ref); retry(); }}
              >
                没加载出来，点一下重试
              </button>
            );
          }
          return (
            <img
              key={ref}
              src={t.src}
              alt={`签收凭证 ${i + 1}`}
              title="点击查看大图"
              onClick={() => zoom(ref)}
              style={
                single
                  ? { maxWidth: 200, maxHeight: 200, borderRadius: 6, border: "1px solid var(--l-soft)", cursor: "zoom-in", display: "block" }
                  : { ...box, objectFit: "cover", borderRadius: 6, border: "1px solid var(--l-soft)", cursor: "zoom-in", display: "block" }
              }
            />
          );
        })}
      </div>
      <div style={{ fontSize: 12, color: "var(--t-faint)", marginTop: 3 }}>
        {single ? "点击查看大图" : `共 ${refs.length} 张，点图看大图，大图能左右翻`}
      </div>
    </div>
  );
}
