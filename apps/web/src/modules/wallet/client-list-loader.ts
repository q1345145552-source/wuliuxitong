/**
 * 管理员「客户余额」页的客户列表：前台查询（打开、点搜索 / 回车、点「只看有余额的」）和后台静默刷新（实时推送）共用一份数据
 * （2026-12-01 复审：Codex 必须修 3、dsh 建议 3/4）。
 *
 * 原来的毛病：只认「最新发出的那一次」。前台 A 还在路上、实时推送触发的静默刷新 B 后发（领了更大的号）→ A 成功回来验号不过被扔掉；
 * B 偏偏失败、又不吭声 → 第一次打开一直「加载中…」，或者勾选框已经是新的、列表还是上一个条件拉回来的。
 * 另外静默刷新拿的是输入框里的字：打了唛头还没点搜索，推送一来列表就被悄悄按半截字筛了。
 *
 * 现在照 ledger-loader.ts（CLAUDE.md 第 45 条、modules/shared/request-gate.ts 的 createQueryGate）：
 *   · 成功回来的，只要还是「现在要看的那一次查询」（同一个查询对象）、而且不比已经显示的旧，就用；失败的谁也不作废；
 *   · 静默刷新按「现在要看的那一次查询」重拉（上次点搜索时的唛头 + 当时的勾），不拿输入框里还没点搜索的字；
 *   · 前台的失败只在它还是现在要看的、又没被更新的结果盖过时才提示；静默的失败不吭声；
 *   · 用上的结果带着「是按哪次查询拉回来的」交给页面：「下面只列出余额不是 0 的…」按它写，不按勾选框现在的样子写。
 * 纯逻辑、不碰 React，scripts/test-wallet-adjust-source.ts 拿假的取数函数直接跑。
 */
import { createQueryGate } from "../shared/request-gate";

export interface ClientListQuery {
  readonly keyword: string;
  readonly onlyNonZero: boolean;
}

export interface ClientListLoaderHooks<D> {
  fetchList: (q: ClientListQuery) => Promise<D>;
  /** 结果用上了：q 是它按哪次查询拉回来的 */
  onData: (data: D, q: ClientListQuery) => void;
  /** 前台失败的提示；前台重新查、用上了新结果时给 "" 清掉 */
  onError: (message: string) => void;
}

export interface ClientListLoader {
  /** 前台：按这个条件查（打开、点搜索、点勾）。每次都是新的查询对象：同样的条件再查一次也算「要最新的」 */
  search(keyword: string, onlyNonZero: boolean): Promise<void>;
  /** 后台：按现在要看的那次查询悄悄重拉（实时推送）。失败不吭声；还没查过就不拉 */
  refreshSilently(): Promise<void>;
  /** 现在要看的是哪一次查询 */
  current(): ClientListQuery | null;
}

export function createClientListLoader<D>(hooks: ClientListLoaderHooks<D>): ClientListLoader {
  const gate = createQueryGate<ClientListQuery | null>();
  let currentQuery: ClientListQuery | null = null;

  const run = async (q: ClientListQuery, silent: boolean): Promise<void> => {
    const ticket = gate.begin(q);
    // 前台重新查：上一次的报错先收起来（复审第 2 轮 Codex 建议 3：第一次打开就断网，恢复后点搜索，旧报错一直挂着、
    // 「加载中…」也出不来）。这次再失败会重新报；静默刷新不动报错
    if (!silent) hooks.onError("");
    try {
      const data = await hooks.fetchList(q);
      if (gate.accept(ticket, currentQuery)) {
        hooks.onData(data, q);
        hooks.onError("");
      }
    } catch (e) {
      if (!silent && Object.is(q, currentQuery) && !gate.superseded(ticket)) {
        hooks.onError(e instanceof Error ? e.message : "客户没加载出来");
      }
    }
  };

  return {
    search(keyword, onlyNonZero) {
      currentQuery = { keyword, onlyNonZero };
      return run(currentQuery, false);
    },
    refreshSilently() {
      if (!currentQuery) return Promise.resolve();
      return run(currentQuery, true);
    },
    current: () => currentQuery,
  };
}
