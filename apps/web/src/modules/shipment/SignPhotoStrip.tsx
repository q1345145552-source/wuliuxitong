"use client";

import { useEffect, useReducer, useRef } from "react";

/**
 * 物流轨迹「派送信息」里的签收图（2026-12-24 签收图多张；后端规则见 apps/api/src/modules/admin-ops/sign-photos.ts）。
 *
 * 轨迹接口只给编号（refs，第一张在前），图在这里按编号一张张取、取过的记住：
 * 客户开着弹窗每 10 秒刷新一次轨迹，编号没变就不再取；补传 / 作废 / 换图以后编号变了，只取新的那几张。
 * 同时最多取 2 张（单张最大好几 MB，别一下子把带宽占满）。
 * 一张：跟原来一样大图；几张：排成一排小图。点图看大图（大图能左右翻，由弹窗那边管）。
 * 大图拿到的是「现在取到了哪几张」的查询函数，不是点那一刻的快照：慢网下先点开第一张，后面的取到了照样翻得到（Codex 审查第 1 轮）。
 */
export type SignPhotoLoader = (ref: string, signal: AbortSignal) => Promise<string>;

type Thumb = { src: string } | { error: string };

const PARALLEL = 2;

export function SignPhotoStrip({
  refs,
  load,
  onZoom,
  onProgress,
}: {
  refs: readonly string[];
  load: SignPhotoLoader;
  /** list()：按编号顺序，每张取到了给图、还没取到给 null（大图那边每次画都重新问一遍） */
  onZoom: (list: () => Array<string | null>, index: number) => void;
  /** 每取到 / 取失败一张、编号变了，各叫一次（大图开着时让它重画：刚取到的那张出来，作废的那张不见） */
  onProgress?: () => void;
}) {
  // 取到的图记在 ref 里（同步写，下一轮刷新马上认得出「这张取过了」），再用一个计数触发重画
  const cache = useRef(new Map<string, Thumb>());
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [retryTick, retry] = useReducer((n: number) => n + 1, 0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const progressRef = useRef(onProgress);
  progressRef.current = onProgress;
  // 大图按「现在的编号」问（作废了的那张就不在里面了，dsh 审查第 1 轮）
  const refsRef = useRef(refs);
  refsRef.current = refs;
  const key = refs.join("|");

  useEffect(() => {
    // 编号里没有了的（作废、换掉的）从记住的图里删掉：内存不一直涨，大图也翻不到作废的那张
    for (const k of [...cache.current.keys()]) if (!refs.includes(k)) cache.current.delete(k);
    // 编号变了就叫弹窗重画一次：弹窗先于这个小图组件画，那一轮它问到的还是旧编号；不叫的话，
    // 开着的大图要等下一次刷新（客户最多 20 秒、员工不自动刷新就一直不变）才收拢（dsh 审查第 2 轮）
    progressRef.current?.();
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
        progressRef.current?.();
      }
    };
    for (let i = 0; i < PARALLEL; i++) void worker();
    return () => controller.abort();
    // refs 内容一样就不重跑（每次刷新轨迹 refs 都是新数组）；retryTick 变了说明有人点了「重试」
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, retryTick]);

  if (refs.length === 0) return null;

  const zoom = (ref: string) => {
    const index = refs.indexOf(ref);
    if (index < 0) return;
    onZoom(() => refsRef.current.map((r) => {
      const t = cache.current.get(r);
      return t && "src" in t ? t.src : null;
    }), index);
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
