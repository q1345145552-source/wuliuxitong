"use client";

import { useRef, useState } from "react";
import { TRANSFER_METHODS, type TransferDetail, type TransferMethod } from "../../../../../packages/shared-types/origin-transfer";
import { isOriginTransferStatus } from "../../../../../packages/shared-types/shipment-status";
import { apiBaseUrl, apiRequest, authHeaders, fetchWithSession, parseApiResponse } from "../../services/core-api";
import { compressImageForUpload } from "../shared/image-compress";
import styles from "./OriginTransferPanel.module.css";

const financeLabel = {
  waiting: "财务还未同步本次变更。请通知财务更新这票，再刷新核对。",
  unavailable: "财务核对不可用，请联系财务核实并稍后刷新。",
  review: "请财务核对原账单、运费减项及改号记录。未核准前不能直接恢复装柜。",
  held: "财务正在扣货，不得交接。请联系财务。",
  ready: "财务已核准本次交接，当前未扣货。提交时会再次核对，不代表费用已收清。",
  completed: "财务已同步转出结果。",
};
const path = () => apiBaseUrl() + "/staff/origin-transfer/";
const time = (iso: string) => new Date(iso).toLocaleString("zh-CN", { hour12: false });
type Action = "request" | "withdraw" | "complete";

export default function OriginTransferPanel({ shipmentId, status, trackingNo, onChanged }: {
  shipmentId: string;
  status?: string | null;
  trackingNo?: string | null;
  onChanged: (notice: string) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [ticket, setTicket] = useState<TransferDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [method, setMethod] = useState<TransferMethod>("pickup");
  const [reason, setReason] = useState("");
  const [destination, setDestination] = useState("");
  const [instruction, setInstruction] = useState("");
  const [carrier, setCarrier] = useState("");
  const [externalNo, setExternalNo] = useState("");
  const [actualCount, setActualCount] = useState("");
  const [proof, setProof] = useState("");
  const [expensesChecked, setExpensesChecked] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const t = ticket?.transfer;
  const finance = typeof ticket?.finance?.canWithdraw === "boolean" ? ticket.finance : null;
  const pending = t?.state === "pending";
  const ready = pending && finance?.state === "ready";
  const canWithdraw = pending && finance?.canWithdraw === true;
  const changed = ticket && (ticket.trackingNo !== trackingNo || status !== (pending ? "originTransferPending" : t ? "originTransferred" : "inWarehouseCN"));
  if (status !== "inWarehouseCN" && !isOriginTransferStatus(status)) return null;

  async function run(work: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : "操作未确认，请刷新核对"); }
    finally { working.current = false; setBusy(false); }
  }

  async function refresh() {
    setExpensesChecked(false);
    setTicket(null);
    const data = await apiRequest<TransferDetail>(path() + "detail?shipmentId=" + encodeURIComponent(shipmentId), { cache: "no-store" });
    if (data.shipmentId !== shipmentId || data.trackingNo !== trackingNo) throw new Error("运单已变，请关闭详情，刷新列表后重新打开");
    if (data.transfer?.id !== t?.id || data.transfer?.state !== t?.state) {
      setProof(""); setActualCount(""); setCarrier(""); setExternalNo("");
    }
    setTicket(data);
  }

  async function selectProof(file: File) {
    setProof("");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 20 * 1024 * 1024) throw new Error("请选择 20 MB 以内的 JPG、PNG 或 WebP 照片");
    const photo = await compressImageForUpload(file, { requireJpeg: true });
    if (photo.base64.length > 2_796_204) throw new Error("照片压缩后仍过大，请裁剪后再上传");
    setProof(photo.base64);
  }

  async function submit(action: Action) {
    if (!ticket || (action === "withdraw" && !canWithdraw) || (action === "complete" && !ready)) return;
    const prompt = {
      request: "申请整票转出？先查财务原账，申请成功才会暂停装柜。请先通知仓库留货，财务同步核对前不得交货。",
      withdraw: "请确认整票仍在仓，客户决定继续由我司承运。系统将向财务重新核实撤回许可，成功后才恢复待装柜。撤回不会解除扣货。",
      complete: "确认现场核对交接凭证、件数和费用无误，办理整票出仓？成功后不能撤回。未收到成功提示前请勿放走货物。",
    }[action];
    if (!window.confirm(`${ticket.trackingNo} · ${ticket.clientId} · ${ticket.packageCount} 件\n${prompt}`)) return;
    setMessage("");
    const { version, clientId, packageCount } = ticket;
    const body = {
      shipmentId, trackingNo, version, clientId, packageCount, transferId: t?.id,
      ...(action === "request" ? { method, reason, destination, instruction } : {}),
      ...(action === "complete" ? { carrier, externalNo, actualCount: Number(actualCount), proof, expensesChecked, hasSurcharges: finance?.hasSurcharges } : {}),
    };
    // 实物交接不能自动重试。响应丢失时先重新查单，绝不把网络异常当成未办理。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetchWithSession(path() + action, {
        method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: controller.signal,
      });
      await parseApiResponse(response);
    } catch (e) {
      setTicket(null);
      setProof("");
      setExpensesChecked(false);
      const reason = e instanceof Error ? e.message.replace(/[。！]+$/, "") : "未确认操作结果";
      throw new Error(`${reason}。${action === "complete" ? "请先刷新核对，勿重复交货。" : "请刷新核对后再操作。"}`);
    } finally { clearTimeout(timer); }
    setProof(""); setReason(""); setDestination(""); setInstruction("");
    const notice = {
      request: "已申请，暂停装柜。交接成功前货物仍留在库位。",
      withdraw: "已撤回，恢复待装柜。请财务同步核对计费。",
      complete: "交接已登记，国内仓已转出。请财务核对实际附加费。",
    }[action];
    setMessage(notice);
    // 例如「未发出」筛选下完成转出，当前详情可能随行移出视图，父页面也要提示操作结果。
    const reload = onChanged(ticket.trackingNo + "：" + notice).catch(() => setError("操作已保存，列表未刷新，请手动刷新列表"));
    await refresh();
    await reload;
  }

  return (
    <section className={styles.panel} aria-busy={busy}>
      <div className={styles.row}>
        <strong>{status === "originTransferred" ? "国内仓已转出" : status === "originTransferPending" ? "国内仓待转出 · 禁止装柜" : "国内仓整票转出"}</strong>
        <button type="button" aria-expanded={open} disabled={busy} onClick={() => {
          setOpen(!open);
          if (!open) void run(refresh);
        }}>{open ? "收起" : isOriginTransferStatus(status) ? "查看交接" : "申请转出"}</button>
        {open && <button type="button" disabled={busy} onClick={() => void run(refresh)}>刷新核对</button>}
      </div>
      {open && <>
        {message && <p role="status">{message}</p>}
        {busy && <p role="status">正在处理，请稍候，暂勿交货。</p>}
        {error && <p className={styles.danger} role="alert">{error}</p>}
        {!busy && changed && <p role="alert" className={styles.danger}>运单状态已变化，请关闭详情、刷新运单列表后重新核对。</p>}
        {ticket && !changed && <fieldset disabled={busy}>
          <b>{ticket.trackingNo}　唛头 {ticket.clientId}　共 {ticket.packageCount} 件</b>
          {!t ? <>
            <p>仅限未发走的整票散货。申请后仍在仓，暂停装柜。已出账、减免或改号的票不能直接撤回。未承运的中泰运费不收；已发生的木架、代寄等费用请按约定在财务登记。</p>
            <div className={styles.grid}>
              <label>交接方式<select value={method} onChange={e => setMethod(e.target.value as TransferMethod)}>
                {Object.entries(TRANSFER_METHODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select></label>
              <label>转出原因<input maxLength={300} value={reason} onChange={e => setReason(e.target.value)} placeholder="例如：客户改用其他承运商" /></label>
              <label>接货方及去向<input maxLength={300} value={destination} onChange={e => setDestination(e.target.value)} placeholder="接货人或公司、交接地点" /></label>
              <label>客户指令凭据<input maxLength={300} value={instruction} onChange={e => setInstruction(e.target.value)} placeholder="原渠道、确认时间或凭据编号" /></label>
            </div>
            <button type="button" className={styles.primary} disabled={!reason.trim() || !destination.trim() || !instruction.trim()}
              onClick={() => void run(() => submit("request"))}>提交申请并暂停装柜</button>
          </> : <>
            <p>{TRANSFER_METHODS[t.method]} · {t.destination}<br />原因：{t.reason}<br />客户指令：{t.instruction}<br />
              申请：{time(t.requestedAt)} {t.requestedBy}
              {t.resolvedAt && <><br />交接：{time(t.resolvedAt)} {t.resolvedBy}　{t.carrier} {t.externalNo}</>}
            </p>
            <p role="status" className={ready || finance?.state === "completed" ? styles.good : styles.danger}>
              {financeLabel[finance?.state ?? "unavailable"]} {pending && !ready && "暂勿交货。"}
              {finance?.state !== "review" && finance?.hasSurcharges != null && <><br />{finance.hasSurcharges ? "财务有附加费记录，按约定收取。" : "本票暂无附加费记录。如有木架、代寄等费用，先登记再刷新核对。"}</>}
            </p>
            {pending && !canWithdraw && <p className={styles.danger}>
              {finance?.state === "ready" || finance?.state === "held"
                ? "本票不能直接撤回。如需继续由我司承运，请先联系财务核对原账。"
                : "尚未取得本次撤回许可，仍暂停装柜。请先联系财务，再刷新核对。"}
            </p>}
            {ready && <>
              <div className={styles.grid}>
                {t.method !== "pickup" && <>
                  <label>新承运商<input maxLength={128} value={carrier} onChange={e => setCarrier(e.target.value)} /></label>
                  <label>新运单号<input maxLength={128} value={externalNo} onChange={e => setExternalNo(e.target.value)} /></label>
                </>}
                <label>实交件数<input inputMode="numeric" value={actualCount} onChange={e => setActualCount(e.target.value.replace(/\D/g, ""))} /></label>
                <label>签收或交接凭证照片<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => {
                  const file = e.target.files?.[0]; e.target.value = "";
                  if (file) void run(() => selectProof(file));
                }} /></label>
              </div>
              <label className={styles.check}><input type="checkbox" checked={expensesChecked} onChange={e => setExpensesChecked(e.target.checked)} />
                已核对客户指令、接货方和整票实物；发生的费用已在财务登记，无遗漏</label>
            </>}
            {!pending && !proof && <button type="button" onClick={() => void run(async () => {
              const result = await apiRequest<{ proof: string }>(path() + "proof?id=" + encodeURIComponent(t.id), { cache: "no-store" });
              setProof(result.proof);
            })}>查看交接凭证</button>}
            {proof && <img className={styles.photo} alt="交接凭证" src={"data:image/jpeg;base64," + proof} />}
            {pending && <div className={styles.row}>
              <button type="button" disabled={!canWithdraw} onClick={() => void run(() => submit("withdraw"))}>撤回申请</button>
              {ready && <button type="button" className={styles.primary} disabled={!proof || !expensesChecked || Number(actualCount) !== ticket.packageCount
                || (t.method !== "pickup" && (!carrier.trim() || !externalNo.trim()))}
                onClick={() => void run(() => submit("complete"))}>核对并确认交接出仓</button>}
            </div>}
          </>}
        </fieldset>}
      </>}
    </section>
  );
}
