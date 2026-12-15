/** 同一票已按时间升序的原始轨迹。先按运单各自投影，再交给原有角色脱敏、父子合并逻辑。
 * 不能按父单合并后的相邻行去重：同时装的两个子单各有自己的装柜事件。
 */
type SourceLog = {
  fromStatus: string;
  toStatus: string;
  internalCorrection: boolean;
  remark: string | null;
  nextStop: string | null;
};

function isLoadingLabel(text: string | null): boolean {
  return !text?.trim() || /^(?:已装柜$|已封柜$|装入柜子\s+|已封柜（随柜)/.test(text.trim());
}

export function customerTimeline<T extends SourceLog>(logs: readonly T[]): T[] {
  const result: T[] = [];
  let lastLoaded: T | undefined;
  for (const log of logs) {
    if (log.internalCorrection) {
      // 老数据可能整票直接入柜，没有会随纠错删除的子单。仅撤下同一单紧挨着的那次错误装柜。
      if (lastLoaded && log.fromStatus === "loaded" && log.toStatus === "inWarehouseCN") result.pop();
      lastLoaded = undefined;
      continue;
    }
    if (lastLoaded && log.toStatus === "loaded" && log.fromStatus === "loaded") {
      // 同一次装柜的封柜/续写以最新时间和下一站为准；默认标题不能冲掉之前的船期。
      const combined: T = {
        ...log,
        fromStatus: lastLoaded.fromStatus,
        remark: isLoadingLabel(log.remark) && !isLoadingLabel(lastLoaded.remark) ? lastLoaded.remark : log.remark,
        nextStop: log.nextStop?.trim() ? log.nextStop : lastLoaded.nextStop,
      };
      result[result.length - 1] = combined;
      lastLoaded = combined;
    } else {
      result.push(log);
      lastLoaded = log.toStatus === "loaded" ? log : undefined;
    }
  }
  return result;
}

/** 只给员工和管理员看的纠错前快照。只投影展示列，绝不返回原始 JSON、操作人或可编辑的日志 ID。 */
export function archivedCorrection(row: { createdAt: Date; beforeJson: string | null }) {
  try {
    const snapshot = JSON.parse(row.beforeJson ?? "null");
    if (typeof snapshot?.trackingNo !== "string" || !Array.isArray(snapshot.statusLogs)) return [];
    return [{
      kind: snapshot.kind === "undo" ? "undo" : snapshot.kind === "partial" ? "partial" : "unload",
      ...(snapshot.kind === "partial" && Number.isInteger(snapshot.removedPieces)
        ? { removedPieces: Number(snapshot.removedPieces) } : {}),
      trackingNo: snapshot.trackingNo as string,
      correctedAt: row.createdAt.toISOString(),
      events: snapshot.statusLogs.map((log: Record<string, unknown>) => ({
        toStatus: String(log.toStatus ?? ""), changedAt: String(log.changedAt ?? ""),
        remark: String(log.remark ?? ""), nextStop: String(log.nextStop ?? ""),
      })),
    }];
  } catch {
    // 个别旧审计快照损坏不影响真实轨迹读取。
    return [];
  }
}
