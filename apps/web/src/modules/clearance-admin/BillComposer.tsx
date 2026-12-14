"use client";

/**
 * 询单工作台里「出账单」弹出的面板（页面里的面板，不跳页；尾货清仓第 74 轮）。
 *
 * 默认勾上当前这张询单，并列出这个客户其他可以一起出单的询单（跟进中或待接单、没到期；在别的待确认账单里的询单状态是「待客户确认」，不会列出来），可以勾多张。
 * 每行：商品、数量（可以改）、单价（默认标价，可以改，泰铢两位小数）、小计；底部总价和「运费另算」。
 * 改数量时页面里先按起批量规则核（workbench-rules.ts checkBillRow，跟后端 checkInquiryQty 一样）；超出可选数量的后台还会再核，提示照后台给的翻。
 *   标价、起批量、可选数量就在每张询单的数据里（第 74 轮总控批准补的，所有客服都有，不需要尾货权限）：单价默认填标价，下面一直写「标价 ฿xx」。
 * 面板里显示当前收款账户；没有收款账户时出单按钮变灰并写「请管理员先填写收款账户」。
 * 点「出账单」先再显示一遍总价，点确认才发；连点只发一次；失败面板保持原样，按当前语言显示后台给的原因。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "../../components/admin/agents/agent-ui";
import {
  createBill, fetchPaymentAccount, fetchStaffInquiries, type PaymentAccountView, type StaffInquiryItem,
} from "../../services/clearance-workbench-api";
import { InquiryCountdown } from "./Countdown";
import { unitLabel } from "./ProductDetails";
import { formatSatang, satangToInput } from "./rules";
import { ErrorLine, Thumb, btnGhost, btnPrimary, dim, inputStyle, note, noteErr, renderNote, tdStyle, thStyle, type ClearanceCtx, type Note } from "./ui";
import { BILL_ITEMS_MAX, billCandidates, billTotal, checkBillRow, remainingMs, type BillRowInput } from "./workbench-rules";

type RowState = { checked: boolean; qty: string; price: string };

export function BillComposer({ ctx, current, activeList, skew, onClose, onCreated }: {
  ctx: ClearanceCtx;
  current: StaffInquiryItem;
  activeList: StaffInquiryItem[];
  skew: number;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t, err } = ctx;
  const show = (n: Note | null) => renderNote(n, t, err);
  const [account, setAccount] = useState<PaymentAccountView | null | undefined>(undefined);
  const [accountError, setAccountError] = useState<unknown>(null);
  const [candidates, setCandidates] = useState<StaffInquiryItem[]>(() => billCandidates(activeList, current, Date.now(), skew));
  const [rows, setRows] = useState<Map<string, RowState>>(() => new Map());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // 进来现取：收款账户、这个客户最新的进行中询单（列表可能是十几秒前的；标价 / 起批量 / 可选数量跟着询单一起来）
  useEffect(() => {
    let stopped = false;
    void (async () => {
      try {
        const a = await fetchPaymentAccount();
        if (!stopped) setAccount(a);
      } catch (e) {
        if (!stopped) { setAccount(null); setAccountError(e); }
      }
    })();
    void (async () => {
      let list = activeList;
      try { list = (await fetchStaffInquiries("active", 1, 100)).items; } catch { /* 用手上那份 */ }
      if (stopped) return;
      const cands = billCandidates(list, list.find((x) => x.id === current.id) ?? current, Date.now(), skew);
      setCandidates(cands);
    })();
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => { stopped = true; window.clearInterval(timer); };
    // 只在打开面板时取一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 每一行的初值：当前这张勾上；数量 = 询单数量；单价 = 标价
  useEffect(() => {
    setRows((prev) => {
      const next = new Map(prev);
      for (const c of candidates) {
        if (!next.has(c.id)) next.set(c.id, { checked: c.id === current.id, qty: String(c.qty), price: satangToInput(c.unitPriceSatang) });
      }
      return next;
    });
  }, [candidates, current.id]);

  const inputOf = (c: StaffInquiryItem): BillRowInput => {
    const r = rows.get(c.id) ?? { checked: false, qty: String(c.qty), price: "" };
    return { inquiryId: c.id, originalQty: c.qty, qty: r.qty, price: r.price, product: { unitPriceSatang: c.unitPriceSatang, minOrderQty: c.minOrderQty, availableQty: c.availableQty } };
  };
  const checked = candidates.filter((c) => rows.get(c.id)?.checked);
  const summary = useMemo(() => billTotal(checked.map(inputOf)), [checked, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const tooMany = checked.length > BILL_ITEMS_MAX;
  const noAccount = account === null;
  const canSubmit = !busy && account !== undefined && !noAccount && checked.length > 0 && !tooMany && summary.total !== null && !summary.overMax;

  const setRow = (id: string, patch: Partial<RowState>) => setRows((prev) => {
    const next = new Map(prev);
    const have = next.get(id);
    if (have) next.set(id, { ...have, ...patch });
    return next;
  });

  async function submit() {
    if (!canSubmit || busyRef.current) return;
    const items = [];
    for (const c of checked) {
      const r = checkBillRow(inputOf(c));
      if (!r.ok) return;
      items.push({ inquiryId: c.id, qty: r.qty, unitPriceSatang: r.unitPriceSatang });
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await createBill(current.clientMark, items);
      onCreated();
    } catch (e) {
      // 失败：面板里勾的、填的都不动
      setConfirming(false);
      setError(note("failed", { action: note("actCreateBill"), reason: noteErr(e) }));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal wide onClose={() => { if (!busyRef.current) onClose(); }}>
      <div data-bill-composer>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>{t("createBillTitle", { mark: current.clientMark })}</h3>
          <button type="button" onClick={onClose} disabled={busy} style={dim(btnGhost, busy)}>{t("close")}</button>
        </div>
        <p style={{ fontSize: 13, color: "var(--t-muted)", margin: "0 0 10px" }}>{t("createBillHint")}</p>
        <ErrorLine text={show(error)} />
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={thStyle} />
                <th style={thStyle}>{t("colImage")}</th>
                <th style={thStyle}>{t("colName")}</th>
                <th style={thStyle}>{t("colQty")}</th>
                <th style={thStyle}>{t("colUnitPriceBaht")}</th>
                <th style={{ ...thStyle, textAlign: "right" }}>{t("colSubtotal")}</th>
              </tr>
            </thead>
            <tbody>
              {candidates.map((c) => {
                const r = rows.get(c.id);
                const check = checkBillRow(inputOf(c));
                const on = !!r?.checked;
                const unit = unitLabel(ctx, c.unit);
                return (
                  <tr key={c.id} data-bill-row={c.id} style={{ opacity: on ? 1 : 0.6 }}>
                    <td style={tdStyle}>
                      <input type="checkbox" data-pick={c.id} aria-label={c.productName} checked={on} disabled={busy} onChange={(e) => setRow(c.id, { checked: e.target.checked })} />
                    </td>
                    <td style={tdStyle}><Thumb url={c.mainImageUrl} size={40} alt={c.productName} /></td>
                    <td style={{ ...tdStyle, minWidth: 180 }}>
                      <div>{c.productName}{c.id === current.id ? <span style={{ marginLeft: 6, fontSize: 11, color: "var(--c-blue)" }}>{t("thisInquiry")}</span> : null}</div>
                      <div style={{ fontSize: 11, color: "var(--t-muted)", display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <span>{t("inquiryQty")}{t("colon")}{c.qty.toLocaleString("en-US")} {unit}</span>
                        <span>{t("fMinQty")}{t("colon")}{c.minOrderQty.toLocaleString("en-US")}</span>
                        <span>{t("availableQty")}{t("colon")}{(c.availableQty + c.qty).toLocaleString("en-US")}</span>
                        <InquiryCountdown ctx={ctx} ms={remainingMs(c.frozenUntil, now, skew)} />
                      </div>
                    </td>
                    <td style={tdStyle}>
                      <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        <input data-qty={c.id} inputMode="numeric" value={r?.qty ?? ""} disabled={!on || busy} onChange={(e) => setRow(c.id, { qty: e.target.value })}
                          style={{ ...inputStyle, width: 90, ...(on && !check.ok && check.field === "qty" ? { borderColor: "var(--c-red)" } : {}) }} />
                        <span style={{ fontSize: 12 }}>{unit}</span>
                      </div>
                      {on && !check.ok && check.field === "qty" ? <div data-row-error="qty" style={{ fontSize: 11, color: "var(--c-red-deep)", marginTop: 2, maxWidth: 220 }}>{t(check.key, { n: check.n ?? "" })}</div> : null}
                    </td>
                    <td style={tdStyle}>
                      <input data-price={c.id} inputMode="decimal" value={r?.price ?? ""} disabled={!on || busy} onChange={(e) => setRow(c.id, { price: e.target.value })}
                        style={{ ...inputStyle, width: 110, ...(on && !check.ok && check.field === "price" ? { borderColor: "var(--c-red)" } : {}) }} />
                      {on && !check.ok && check.field === "price" ? <div data-row-error="price" style={{ fontSize: 11, color: "var(--c-red-deep)", marginTop: 2 }}>{t(check.key)}</div> : null}
                      <div data-list-price={c.id} style={{ fontSize: 11, color: "var(--t-muted)", marginTop: 2 }}>{t("listPriceWas", { price: `฿${formatSatang(c.unitPriceSatang)}` })}</div>
                    </td>
                    <td style={{ ...tdStyle, textAlign: "right", whiteSpace: "nowrap" }} data-subtotal={c.id}>{on && check.ok ? `฿${formatSatang(check.subtotalSatang)}` : t("emptyValue")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap", marginTop: 14 }}>
          <div data-composer-account style={{ padding: "10px 12px", border: "1px solid var(--l-soft)", borderRadius: 8, background: "var(--s-alt)", fontSize: 13, minWidth: 260 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{t("billAccount")}</div>
            {account === undefined ? <div style={{ color: "var(--t-faint)" }}>{t("loading")}</div> : null}
            {account ? (
              <>
                <div>{t("fBankName")}{t("colon")}{account.bankName}</div>
                <div>{t("fAccountName")}{t("colon")}{account.accountName}</div>
                <div>{t("fAccountNo")}{t("colon")}<span style={{ fontFamily: "var(--a3-mono, monospace)" }}>{account.accountNo}</span></div>
              </>
            ) : null}
            {noAccount ? <div data-no-account style={{ color: "var(--c-red-deep)" }}>{accountError ? t("loadFailed", { reason: err(accountError) }) : t("needAccount")}</div> : null}
          </div>
          <div style={{ textAlign: "right" }}>
            <div data-composer-total style={{ fontSize: 18, fontWeight: 700 }}>{t("billTotal")}{t("colon")}{summary.total !== null ? `฿${formatSatang(summary.total)}` : t("emptyValue")}</div>
            <div style={{ fontSize: 12, color: "var(--t-muted)", marginBottom: 8 }}>{t("shippingExtra")}</div>
            {tooMany ? <div style={{ fontSize: 12, color: "var(--c-red-deep)" }}>{t("vTooManyItems", { n: BILL_ITEMS_MAX })}</div> : null}
            {summary.overMax ? <div style={{ fontSize: 12, color: "var(--c-red-deep)" }}>{t("vTotalMax")}</div> : null}
            {checked.length === 0 ? <div style={{ fontSize: 12, color: "var(--c-red-deep)" }}>{t("vPickOne")}</div> : null}
            <button type="button" data-bill-submit disabled={!canSubmit} onClick={() => setConfirming(true)} style={dim(btnPrimary, !canSubmit)}>
              {noAccount ? t("needAccount") : t("createBill")}
            </button>
          </div>
        </div>
      </div>
      {confirming && summary.total !== null ? (
        <Modal onClose={() => { if (!busyRef.current) setConfirming(false); }}>
          <div data-bill-confirm>
            <h3 style={{ marginTop: 0 }}>{t("confirmBillTitle")}</h3>
            <p style={{ fontSize: 14, margin: "0 0 6px" }}>{t("confirmBillText", { mark: current.clientMark, n: checked.length })}</p>
            <div style={{ fontSize: 22, fontWeight: 700, margin: "8px 0" }} data-confirm-total>฿{formatSatang(summary.total)}</div>
            <div style={{ fontSize: 12, color: "var(--t-muted)" }}>{t("shippingExtra")}</div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
              <button type="button" onClick={() => setConfirming(false)} disabled={busy} style={dim(btnGhost, busy)}>{t("cancel")}</button>
              <button type="button" data-confirm onClick={() => void submit()} disabled={busy} style={dim(btnPrimary, busy)}>{busy ? t("processing") : t("confirmCreateBill")}</button>
            </div>
          </div>
        </Modal>
      ) : null}
    </Modal>
  );
}
