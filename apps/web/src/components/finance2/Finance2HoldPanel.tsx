"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getOptionalSession } from "../../auth/auth-session";
import { doneResults, dropStaleReleases, latestResult, onHoldList, type HoldResult } from "./hold-results";
import {
  FINANCE2_HOLD_EVENT,
  fetchFinance2HoldStatus,
  fetchFinance2ObserveLog,
  recheckFinance2Hold,
  refreshFinance2HoldList,
  type Finance2HoldStatus,
  type Finance2ObserveLog,
} from "../../services/finance2-holds-api";

/**
 * 放货页上的「扣货名单」一块（2026-11-19，财务系统2 第 9 期；约定 5.3）。放在装柜管理、尾端派送（管理员 / 员工 / 整柜）上面。
 * - 开关关着：什么都不显示。
 * - 写明「按几点的名单」；没有名单 / 超过 1 天没更新 / 最近连不上财务系统时黄条提示（老板 2026-11-19 定）。
 * - 「我刚才被拦的」每票一个「重新核对」，实时问财务系统2；也能自己输运单号核对。
 * - 后端拦货时（报错以【扣货】开头）core-api 发事件，这里马上刷新。
 * - 试运行（observe）时管理员能点开「试运行记录」：最近 7 天本来会拦谁（唛头、运单号、入口、几点、按几点的名单），
 *   看几天确认名单没算错，老板说开再改 enforce（老板 2026-11-19 答「放货拦截 4」）。员工看不到这个列表。
 * 不显示金额（名单里本来就没有），客户只显示唛头。
 */
export function Finance2HoldPanel() {
  const [status, setStatus] = useState<Finance2HoldStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [checking, setChecking] = useState<string | null>(null);
  /** 输的号（真号）→ 核对结果。mother / mark：这次按哪张母单、哪个唛头问的；seq：第几次核对（越大越新） */
  const [results, setResults] = useState<Record<string, HoldResult>>({});
  /** 核对结果和拉名单共用一个计数（都在发请求那一刻取，不在回来时取）：拉到的名单上还挂着的那一票，比这次请求早的「可以放」作废（Codex 第 2～4 轮） */
  const resultSeq = useRef(0);
  /** 核对请求在路上时拉到的每一份名单（一次只核一票；被后发的顶掉的那份也算）、各是第几次计数时发出去的：晚到的「可以放」要跟这期间每一份都比 ——
      旧回话晚到又写出「可以放」（Codex 第 4 轮）；中间那份写着它又被扣、后一份它掉出去了（只列两小时内），只跟最后一份比就又冒出来（第 5 轮第 9 条、第 6 轮第 2 条） */
  const listsDuringRef = useRef<Array<{ recent: Array<{ trackingNo: string; displayTrackingNo?: string; motherTrackingNo?: string; customerMark?: string | null }>; at: number }> | null>(null);
  /** 真号 → 给人看的号（2026-12-30 没分柜不显示 -1 第二批）：核对放行以后那一票从「刚才被拦的」里掉出去，结果还留着，要记得它写成哪个号。
      每次刷新都整个跟着名单更新（显示号变回子单号也要跟上，Codex 审查第 1 轮）；at：这个号是第几次计数时发出去的请求说的 ——
      早发的核对回话晚到，不能把后来名单上的号盖回去（Codex 第 5 轮第 10 条：原来能把 X 改回 X-1）；
      mark / mother：这个号说的是哪一票 —— 同一个真号后来换了一张货，核对回来写的号不套到旧名单那一行上（Codex 第 7 轮建议 13） */
  const [shownNos, setShownNos] = useState<Record<string, { no: string; at: number; mark?: string | null; mother?: string }>>({});
  const [manualNo, setManualNo] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState("");
  const [flash, setFlash] = useState(false);
  const [observeOpen, setObserveOpen] = useState(false);
  const [observeLog, setObserveLog] = useState<Finance2ObserveLog | null>(null);
  const [observeLoading, setObserveLoading] = useState(false);
  const [observeError, setObserveError] = useState("");
  const boxRef = useRef<HTMLDivElement | null>(null);
  const seq = useRef(0);
  const timerRef = useRef<number | null>(null);
  /** 拿到过一次「开着」的状态才显示报错：开关 off（或后端还没上这个接口）时取不到也一声不吭 */
  const everLive = useRef(false);
  const isAdmin = getOptionalSession()?.role === "admin";

  const pollMsRef = useRef(0);
  const loadRef = useRef<() => void>(() => {});
  /** 这块还挂着没有（2026-12-31 两家审查第 17 轮 Codex 建议 4）：卸掉以后（员工端、管理员端切到别的菜单，尾端派送整块不画，这一块跟着卸）
      迟到的「重新核对」「更新名单」回来还会叫一次拉名单 —— 原来那一次自己领新号，号又对上了，拉完又排上轮询，卸掉的面板一直在后台拉名单 */
  const aliveRef = useRef(true);
  /** 换轮询间隔：一样就不动；卸掉了不排 */
  const schedule = useCallback((ms: number) => {
    if (!aliveRef.current) return;
    if (pollMsRef.current === ms && timerRef.current !== null) return;
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    pollMsRef.current = ms;
    timerRef.current = window.setInterval(() => { if (document.visibilityState === "visible") loadRef.current(); }, ms);
  }, []);

  const load = useCallback(async () => {
    if (!aliveRef.current) return; // 卸掉了：不拉
    const mine = ++seq.current;
    // 这次拉名单是第几次计数时发出去的（发之前就取：核对结果的计数也是当场取的，两边才比得出谁早谁晚）
    const startedAt = ++resultSeq.current;
    try {
      const next = await fetchFinance2HoldStatus();
      const shownNow = "recent" in next && Array.isArray(next.recent) ? next.recent : [];
      // 名单是证据，哪份回来都算（不管后面是不是又发了一次，Codex 第 6 轮第 2 条）：上面还挂着的那几票（财务又扣了），
      // 比这次请求早的「可以放」作废、删掉，直到员工再核对一次（第 3 轮：原来只是藏着，掉出名单又冒出来）；核对请求在路上时也记下来给它回来时比
      listsDuringRef.current?.push({ recent: shownNow, at: startedAt });
      setResults((cur) => dropStaleReleases(cur, shownNow, startedAt));
      // 页面上显示的（名单、显示号、出错）只认最新发的那份
      if (mine !== seq.current) return;
      setStatus(next);
      // 记下每一票现在写成哪个号（2026-12-30 第二批）：核对放行后它从列表里掉出去，结果那一行还按这个号写。显示号跟真号一样的也记，变回来才跟得上
      if (shownNow.length > 0) {
        setShownNos((cur) => {
          const next = { ...cur };
          for (const r of shownNow) {
            if (!next[r.trackingNo] || next[r.trackingNo].at <= startedAt) next[r.trackingNo] = { no: r.displayTrackingNo || r.trackingNo, at: startedAt, mark: r.customerMark, mother: r.motherTrackingNo };
          }
          return next;
        });
      }
      setLoadError("");
      // 开关关着：改成 10 分钟问一次（页面开着时后台打开了开关，最多 10 分钟这一块就出来）；开着：1 分钟一次
      schedule(next.mode === "off" ? OFF_POLL_MS : ON_POLL_MS);
      if (next.mode !== "off") everLive.current = true;
    } catch (e) {
      if (mine !== seq.current) return;
      if (everLive.current) setLoadError(e instanceof Error ? e.message : "扣货名单状态没取到");
      schedule(everLive.current ? ON_POLL_MS : OFF_POLL_MS);
    }
  }, [schedule]);
  loadRef.current = () => { void load(); };

  useEffect(() => {
    aliveRef.current = true;
    void load();
    const onBlocked = () => {
      void load();
      setFlash(true);
      window.setTimeout(() => setFlash(false), 3000);
      boxRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    };
    window.addEventListener(FINANCE2_HOLD_EVENT, onBlocked);
    return () => {
      aliveRef.current = false;
      seq.current++; // 还在路上的那次回来也不再排下一轮（不然页面关了还留着定时器）
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      timerRef.current = null;
      window.removeEventListener(FINANCE2_HOLD_EVENT, onBlocked);
    };
  }, [load]);

  const recheck = async (trackingNo: string) => {
    const no = trackingNo.trim();
    if (!no || checking) return;
    setChecking(no);
    // 计数在发核对请求那一刻取（Codex 第 4 轮：原来回来时才取，旧回话晚到会比刚拉到的名单「新」，又写出「可以放」）；
    // 也不放进 setResults 里面算（那里面要等到下一次画页面才跑）
    const at = ++resultSeq.current;
    listsDuringRef.current = [];
    /** 核对那一刻页面上这一票写成哪个号、是哪一票（唛头、母单）：核对没成功时结果按它记（dsh 第 9 轮建议 3、第 10 次复查第 1 条，Codex 第 10 次复查第 5 条） */
    const shownAt = shownNos[no];
    try {
      const r = await recheckFinance2Hold(no);
      /** 核对那一刻这一票写成哪个号（后台核对那一刻算好给的）：同一个显示号后来换了一张又被扣，这句「可以放」要作废（Codex 第 6 轮第 1 条） */
      const shownForResult = r.displayTrackingNo || undefined;
      // 回来时拿核对期间拉到的每一份名单再筛一遍：其中哪一份上这一票（可能是同一票）又挂着，这句「可以放」就不算。
      // 核对发出去之前拉到的名单不用再比：都比这次核对早，作废不了它（那时候就挂着的老结论，名单回来那一下已经作废过了）
      const lists = listsDuringRef.current ?? [];
      setResults((cur) => {
        const next = lists.reduce(
          (acc, l) => dropStaleReleases(acc, l.recent, l.at),
          { ...cur, [no]: { blocked: r.blocked, message: r.message, mother: r.motherTrackingNo ?? cur[no]?.mother, mark: r.customerMark ?? cur[no]?.mark, seq: at, ...(shownForResult ? { shown: shownForResult } : {}) } } as Record<string, HoldResult>,
        );
        // 这次核对明确不能放：比它早的、可能是同一票的「可以放」也作废（同一个号 / 显示号后来换了一张货又被扣 ——
        // Codex 第 7 轮第 1 条：原来只在拉名单时作废，手输核对出「不能放」，旧的「可以放」还挂着，同一个号两种说法）
        return r.blocked
          ? dropStaleReleases(next, [{ trackingNo: no, displayTrackingNo: shownForResult, motherTrackingNo: r.motherTrackingNo, customerMark: r.customerMark }], at)
          : next;
      });
      // 手输子单号核对：结果那一行写页面上的号（2026-12-30 第二批，Codex / dsh 第 2 轮）；后来的名单已经说过了就不盖
      if (r.displayTrackingNo) setShownNos((cur) => (cur[no] && cur[no].at > at ? cur : { ...cur, [no]: { no: r.displayTrackingNo!, at, mark: r.customerMark, mother: r.motherTrackingNo } }));
      if (!r.blocked) void load();
    } catch (e) {
      // 核对没成功：按核对那一刻页面上这一票记 —— 写那时候的号、认那时候是哪一票：同一票别的号的旧结论照样被它盖住（Codex 第 10 次复查第 5 条），
      // 这个真号后来换成另一票也不套上新那票的号（dsh 第 10 次复查第 1 条）；不沿用上一次核对那票的唛头母单（同一个真号可能已经换了一票，dsh 第 9 轮建议 3）
      setResults((cur) => ({ ...cur, [no]: { blocked: true, message: e instanceof Error ? e.message : "核对没成功", seq: at, ...(shownAt ? { shown: shownAt.no, mark: shownAt.mark, mother: shownAt.mother } : {}) } }));
    } finally {
      listsDuringRef.current = null;
      setChecking(null);
    }
  };

  /** 这一票写哪个号：记下的显示号说的得是同一票（唛头、母单对得上；有一边不知道的不比）才用，不然写这一行自己带的
      （Codex 第 7 轮建议 13：同一个真号后来换了一张货，核对回来写的号不能套到旧名单那一行上） */
  const shownFor = (no: string, who: { mark?: string | null; mother?: string }, fallback: string): string => {
    const c = shownNos[no];
    if (!c) return fallback;
    const same = (!c.mark || !who.mark || c.mark === who.mark) && (!c.mother || !who.mother || c.mother === who.mother);
    return same ? c.no : fallback;
  };

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshMsg("");
    try {
      const r = await refreshFinance2HoldList();
      setRefreshMsg(r.replaced ? `已更新：扣 ${r.holds ?? 0} 家，单票放行 ${r.released ?? 0} 票` : r.note ?? "已取到，名单没变");
      await load();
    } catch (e) {
      setRefreshMsg(e instanceof Error ? e.message : "没取到");
    } finally {
      setRefreshing(false);
    }
  };

  /** 点开 / 刷新试运行记录（只在点的时候取，不跟着 1 分钟轮询） */
  const loadObserveLog = async () => {
    if (observeLoading) return;
    setObserveLoading(true);
    setObserveError("");
    try {
      setObserveLog(await fetchFinance2ObserveLog());
    } catch (e) {
      setObserveError(e instanceof Error ? e.message : "试运行记录没取到");
    } finally {
      setObserveLoading(false);
    }
  };
  const toggleObserve = () => {
    const next = !observeOpen;
    setObserveOpen(next);
    if (next) void loadObserveLog();
  };

  if (!status && !loadError) return null;
  if (status?.mode === "off") return null;

  /** 走到这里只剩开着的（observe / enforce）或者还没取到状态（只有报错） */
  const live = status as Exclude<Finance2HoldStatus, { mode: "off" }> | null;
  const warnings: string[] = [];
  if (live) {
    if (live.notice) warnings.push(live.notice);
    if (live.lastErrorAt && (!live.fetchedAt || live.lastErrorAt > live.fetchedAt) && live.listLabel) {
      warnings.push(`最近一次（${live.lastErrorLabel}）没连上财务系统，现在${live.listLabel}拦。`);
    }
  }
  const recent = live ? live.recent : [];

  return (
    <div
      ref={boxRef}
      data-testid="finance2-hold-panel"
      style={{
        border: `1px solid ${flash ? "var(--c-red-2)" : "var(--l-soft)"}`, borderRadius: 8, padding: "10px 12px", marginBottom: 12,
        background: "var(--white)", fontSize: 13, color: "var(--t-body)", transition: "border-color .3s",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <strong style={{ color: "var(--t-strong)" }}>扣货名单</strong>
        {live && (
          <span style={{ color: "var(--t-muted)" }}>
            {live.listLabel ? `现在${live.listLabel}拦` : "还没有名单"}
            {live.mode === "observe" ? "（试运行：只记不拦）" : ""}
          </span>
        )}
        {loadError && <span style={{ color: "var(--c-red-deep)" }}>{loadError}</span>}
        {isAdmin && (
          <button type="button" onClick={refresh} disabled={refreshing} style={btn}>
            {refreshing ? "更新中…" : "立即更新名单"}
          </button>
        )}
        {refreshMsg && <span style={{ color: "var(--t-muted)" }}>{refreshMsg}</span>}
      </div>

      {isAdmin && live?.mode === "observe" && (
        <div style={{ marginTop: 6 }}>
          <button type="button" onClick={toggleObserve} style={btn} data-testid="finance2-observe-toggle">
            {observeOpen ? "收起试运行记录" : "试运行记录：这几天本来会拦谁"}
          </button>
          {observeOpen && (
            <div data-testid="finance2-observe-log" style={{ marginTop: 6 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", color: "var(--t-muted)" }}>
                <span>
                  最近 {observeLog?.days ?? 7} 天试运行期间本来会拦、没拦的（只记不拦）。核对几天没算错，老板说开再把开关改成 enforce。
                </span>
                <button type="button" onClick={() => void loadObserveLog()} disabled={observeLoading} style={btn}>
                  {observeLoading ? "取记录中…" : "刷新"}
                </button>
              </div>
              {observeError && <div style={{ marginTop: 4, color: "var(--c-red-deep)" }}>{observeError}</div>}
              {observeLog && observeLog.rows.length === 0 && !observeLoading && (
                <div style={{ marginTop: 4, color: "var(--t-faint)" }}>最近 {observeLog.days} 天没有本来会拦的货。</div>
              )}
              {observeLog && observeLog.rows.length > 0 && (
                <div style={{ marginTop: 4, overflowX: "auto" }}>
                  <table style={{ borderCollapse: "collapse", fontSize: 12, minWidth: 560 }}>
                    <thead>
                      <tr style={{ color: "var(--t-muted)", textAlign: "left" }}>
                        <th style={cell}>几点（泰国时间）</th>
                        <th style={cell}>唛头</th>
                        <th style={cell}>运单号</th>
                        <th style={cell}>从哪个入口</th>
                        <th style={cell}>按的名单</th>
                      </tr>
                    </thead>
                    <tbody>
                      {observeLog.rows.map((r) => (
                        <tr key={r.id} style={{ borderTop: "1px dashed var(--l-soft)" }}>
                          <td style={cell}>{r.atLabel}</td>
                          <td style={{ ...cell, minWidth: 100 }}>{r.customerMark ?? "—"}</td>
                          <td style={{ ...cell, minWidth: 100 }}>
                            {/* 给人看的号：没分柜的子单写原单号，「（母单）」也就不用再写（2026-12-30 第二批） */}
                            {r.displayTrackingNo || r.trackingNo || "—"}
                            {r.waybillNo && r.trackingNo && r.waybillNo !== (r.displayTrackingNo || r.trackingNo) ? `（母单 ${r.waybillNo}）` : ""}
                          </td>
                          <td style={cell}>{r.entry ?? "—"}</td>
                          <td style={cell}>{r.listLabel ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {observeLog.truncated && <div style={{ marginTop: 4, color: "var(--t-faint)" }}>只列最近 {observeLog.rows.length} 条。</div>}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {warnings.map((w) => (
        <div key={w} style={{ marginTop: 6, padding: "6px 8px", borderRadius: 6, background: "var(--c-amber-bg)", color: "var(--c-amber-deep)" }}>{w}</div>
      ))}

      {recent.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <div style={{ color: "var(--t-muted)", marginBottom: 4 }}>
            {recent.some((r) => !r.observed) ? "你刚才被拦下的货（这家客户有欠款，放货前请联系财务；钱付了可以点「重新核对」）：" : "试运行期间本来会拦的货："}
          </div>
          {recent.map((r) => (
            <div key={r.trackingNo} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", padding: "4px 0", borderTop: "1px dashed var(--l-soft)" }}>
              {/* 给人看的号（2026-12-30 第二批）；key、「重新核对」、结果都照旧认真号 */}
              {/* 写哪个号按带先后的那份认（Codex 第 6 轮第 11 条：晚到的旧名单不能把核对回话说过的整票号改回 -1） */}
              <span style={{ whiteSpace: "nowrap", fontWeight: 600, color: "var(--t-strong)" }}>{shownFor(r.trackingNo, { mark: r.customerMark, mother: r.motherTrackingNo }, r.displayTrackingNo || r.trackingNo)}</span>
              <span style={{ whiteSpace: "nowrap" }}>唛头 {r.customerMark}</span>
              {r.entry && <span style={{ color: "var(--t-faint)" }}>{r.entry}</span>}
              <button type="button" onClick={() => recheck(r.trackingNo)} disabled={checking !== null} style={btn}>
                {checking === r.trackingNo ? "核对中…" : "重新核对"}
              </button>
              {(() => {
                // 这一票（或同一唛头同一母单）最新那次核对的结论；比这份名单早的「可以放」拉名单时已经删掉了（2026-12-30 第二批，Codex 审查第 1～3 轮）
                const latest = latestResult(results, r.trackingNo, { mother: r.motherTrackingNo, mark: r.customerMark });
                return latest ? <span style={{ color: latest.blocked ? "var(--c-red-deep)" : "var(--c-green)" }}>{latest.message}</span> : null;
              })()}
            </div>
          ))}
        </div>
      )}

      {/* 核对过、已经不在「刚才被拦的」里的（核对放行了就会掉出去）：结果留在这里，不一闪就没。
          同一张母单核对过好几次（点子单那一行、又手输原单号）只留最新那次（2026-12-30 第二批，Codex 审查第 1 轮），号写给人看的那个 */}
      {doneResults(results, recent, manualNo.trim()).map(([no, r]) => (
        <div key={`done-${no}`} style={{ marginTop: 4, color: r.blocked ? "var(--c-red-deep)" : "var(--c-green)" }}>
          {/* 记下的号说的不是这一票（这个真号后来换了一票）：写核对那一刻后台给的号，不写真号（Codex 第 8 轮第 8 条：原来露出 X-1） */}
          {shownFor(no, { mark: r.mark, mother: r.mother }, r.shown || no)}：{r.message}
        </div>
      ))}

      <div style={{ marginTop: 8, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <input
          value={manualNo}
          onChange={(e) => setManualNo(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void recheck(manualNo); }}
          placeholder="输运单号重新核对"
          style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "4px 8px", minWidth: 160, fontSize: 13 }}
        />
        <button type="button" onClick={() => recheck(manualNo)} disabled={checking !== null || !manualNo.trim()} style={btn}>
          {checking && checking === manualNo.trim() ? "核对中…" : "重新核对"}
        </button>
        {(() => {
          const no = manualNo.trim();
          const res = no ? results[no] : undefined;
          // 这一票还挂在名单上（按号、或同一唛头同一母单 —— 手输的是页面上的原单号也算）：结论交给名单那一行写，这里不写（两家审查第 3 轮）
          const latest = res && !onHoldList(res, no, recent) ? latestResult(results, no, { mother: res.mother, mark: res.mark }) : null;
          return latest ? <span style={{ color: latest.blocked ? "var(--c-red-deep)" : "var(--c-green)" }}>{latest.message}</span> : null;
        })()}
      </div>
    </div>
  );
}

/** 开着：1 分钟问一次状态；关着 / 取不到：10 分钟一次（关着也不完全停，免得后台打开了开关、开着的页面一直不知道） */
const ON_POLL_MS = 60_000;
const OFF_POLL_MS = 10 * 60_000;

/** 表格格子：编号类不换行（AGENTS.md 第 18 条） */
const cell: React.CSSProperties = { padding: "3px 8px", whiteSpace: "nowrap", verticalAlign: "top" };

const btn: React.CSSProperties = {
  border: "1px solid var(--c-blue)", color: "var(--c-blue)", background: "var(--white)", borderRadius: 6,
  padding: "3px 10px", fontSize: 12, cursor: "pointer", whiteSpace: "nowrap",
};
