import DetailModal from "../layout/DetailModal";
import type { StaffOrderPrealertMatch } from "../../services/business-api";

export default function StaffOrderPrealertDialog({ matches, clientId, busy, onClose, onReceive, onCreate }: {
  matches: StaffOrderPrealertMatch[];
  clientId: string;
  busy: boolean;
  onClose: () => void;
  onReceive: () => void;
  onCreate: (ids: string[]) => void;
}) {
  return (
    <DetailModal title="国内快递单号已有客户预报单" onClose={() => onClose()}>
      <p>本次没有建单。请核对是否为同一批货；有预报单的货请到「预报单审核」确认收货。确认不是同一批货时，可选择「仍然新建」。</p>
      {matches.map(match => (
        <div key={match.orderId} style={{ border: "1px solid var(--l-strong)", padding: 12, marginBottom: 12 }}>
          <div>预报单号：{match.trackingNo || "—"}</div>
          <div>唛头：{match.clientId}</div>
          <div>品名：{match.itemName || "—"}</div>
          <div>撞上的国内快递单号：{match.domesticTrackingNo}</div>
          <div>{match.received ? "已经确认收货" : "还没确认收货"}</div>
          {match.clientId !== clientId && <strong style={{ color: "var(--c-red-deep)", fontSize: 18 }}>唛头不一致，请核对</strong>}
        </div>
      ))}
      <button type="button" style={{ padding: "8px 14px", marginRight: 12, borderRadius: 6, border: "1px solid var(--l-strong)", background: "var(--white)" }} onClick={() => {
        onReceive();
      }}>去确认收货</button>
      <button type="button" disabled={busy} style={{ padding: "8px 14px", borderRadius: 6, border: "none", background: "var(--c-blue)", color: "var(--white)" }} onClick={() => onCreate(matches.map(m => m.orderId))}>仍然新建</button>
    </DetailModal>
  );
}
