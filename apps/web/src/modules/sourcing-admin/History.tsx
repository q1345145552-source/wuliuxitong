import { useCallback } from "react";
import { history } from "../../services/sourcing-admin-api";
import type { ClearanceMsgKey } from "../clearance-admin/messages";
import { formatTime, tdStyle, thStyle } from "../clearance-admin/ui";
import { Loading, useQuery, type Ctx } from "./shared";

const actions: Record<string, ClearanceMsgKey> = {
  CREATE: "srcCreated", UPDATE: "srcUpdated", DELETE: "srcDeleted", SUBMIT: "submitReview",
  APPROVE: "srcListed", REJECT: "srcRejected", OFFLINE: "takeOffline",
  IMAGE_ADD: "srcImageAdd", IMAGE_DELETE: "srcImageDelete", IMAGE_REORDER: "srcImageReorder",
};

export function History({ ctx, kind, id }: { ctx: Ctx; kind: "products" | "factories"; id: string }) {
  const { t } = ctx;
  const query = useQuery(useCallback(() => history(kind, id), [kind, id]), true);
  return <section className="src-panel" data-sourcing-history={kind}>
    <strong>{t("srcHistory")}</strong>
    <Loading ctx={ctx} query={query} />
    {query.data && (query.data.length === 0 ? <p>{t("srcEmptyHistory")}</p> :
      <div className="src-table" style={{ maxHeight: 320 }}>
        <table className="a3-table">
          <thead><tr>{(["srcTime", "srcAction", "srcActor"] as const).map(k => <th key={k} style={thStyle}>{t(k)}</th>)}</tr></thead>
          <tbody>{query.data.map((row, i) => <tr key={i}>
            <td style={{ ...tdStyle, whiteSpace: "nowrap" }}><time dateTime={row.createdAt}>{formatTime(row.createdAt)}</time></td>
            <td style={tdStyle}>{t(row.relisted ? "srcRelisted" : actions[row.action] ?? "srcOther")}
              {row.reason && <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{t("srcReason")}{t("colon")}{row.reason}</div>}</td>
            <td style={tdStyle}>{ctx.role === "admin" ? row.actorName || "—" : t(row.isMine ? "byMe" : "byColleague")}</td>
          </tr>)}</tbody>
        </table>
      </div>)}
  </section>;
}
