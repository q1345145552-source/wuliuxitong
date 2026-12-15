/**
 * 弹窗独立于列表挂载；列表刷新不会改变弹窗。首读、前台轮询和推送共用一个请求队列，
 * 遇到进行中的请求只补拉一次，切单/卸载时丢弃在途结果。后台不轮询。
 */
export function watchTracking(
  read: (signal: AbortSignal, silent: boolean) => Promise<void>,
  options: {
    live: boolean;
    subscribe?: (refresh: () => void) => () => void;
    watchForeground?: (update: (visible: boolean) => void) => () => void;
  },
): () => void {
  const controller = new AbortController();
  let foreground = !options.live || document.visibilityState !== "hidden";
  let running = false;
  let queued = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const run = async (silent: boolean) => {
    if (controller.signal.aborted || (silent && !foreground)) return;
    if (running) { queued = true; return; }
    running = true;
    clearTimeout(timer);
    try {
      await read(controller.signal, silent);
    } finally {
      running = false;
      if (!controller.signal.aborted && options.live && foreground) {
        if (queued) { queued = false; void run(true); }
        else timer = setTimeout(refresh, 10_000);
      }
    }
  };
  const refresh = () => { void run(true); };
  const setForeground = (visible: boolean) => {
    if (foreground === visible) return;
    foreground = visible;
    if (visible) refresh();
    else { clearTimeout(timer); queued = false; }
  };
  const visibilityChanged = () => setForeground(document.visibilityState !== "hidden");
  const unsubscribe = options.live ? options.subscribe?.(refresh) : undefined;
  const stopWatching = options.live ? options.watchForeground?.(setForeground) : undefined;
  if (options.live) {
    if (!stopWatching) document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
  }
  void run(false);
  return () => {
    controller.abort();
    clearTimeout(timer);
    unsubscribe?.();
    stopWatching?.();
    if (!options.live) return;
    document.removeEventListener("visibilitychange", visibilityChanged);
    window.removeEventListener("focus", refresh);
    window.removeEventListener("pageshow", refresh);
  };
}
