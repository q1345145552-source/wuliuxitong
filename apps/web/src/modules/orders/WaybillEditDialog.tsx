"use client";

/**
 * 「编辑运单」弹窗（超管「运单管理」和员工「运单管理」共用一个，2026-10-19 从 admin/page.tsx 原样搬出来）。
 *
 * 为什么搬：老板拍板「给员工加权限」—— 员工也能改运单。员工端原来只有只读的「运单详情」，
 * 要改就得用超管这一个编辑框；两边各写一份，以后修一边漏一边（CLAUDE.md 教训 20），所以抽成一个，两页都挂它。
 * 后端都走 /admin/orders/update（员工 2026-10-19 起放开）。
 *
 * 行为跟搬之前一样（这些都是前面多轮审查定下的）：
 * - 打开那一刻记下表单、产品行和订单版本（orderUpdatedAt）；保存只发改过的项，每次都带版本，后端锁里核对，别人先存了就 409；
 * - 存完不关，结果写在保存按钮旁，「打开时的样子」换成刚存的这一份 + 返回的新版本；
 * - 第几次打开 / 关上由页面管（sessionRef：打开、取消、点 ✕、离开那一页都 +1）；存的过程中关了 / 换了别的单，
 *   报错不写进弹窗、走提示条「之前那张单没存上」，成功也说「之前那张单：」；
 * - 页面切到别的栏目时弹窗不挂（visible=false 时不画），但这个组件还在，填的内容留着，回来照样在。
 */
import { Fragment, useMemo, useState, type MutableRefObject, type ReactNode } from "react";
import DetailModal from "../layout/DetailModal";
import MarkPicker from "../layout/MarkPicker";
import { activeMarkOptions, bannedChangeHint, bannedClientIds, withCurrentMark } from "../shared/client-ban";
import { decideEditTotals } from "./edit-totals";
import { validateProductRows, packageCountForPayload } from "./productRowGuard";
import { CARGO_TYPES, CARGO_TYPE_ZH } from "../../../../../packages/shared-types/cargo-type";
import { apiBaseUrl } from "../../services/core-api";
import { updateAdminOrder } from "../../services/business-api";
import { waybillEditStateOf, type WaybillEditForm, type WaybillEditProduct, type WaybillEditSnapshot, type WaybillEditSource } from "./waybill-edit-state";

export { waybillEditStateOf };
export type { WaybillEditForm, WaybillEditProduct, WaybillEditSnapshot, WaybillEditSource };

const field = { border: "1px solid var(--l-strong)", borderRadius: 8, padding: "8px 10px" } as const;
const cell = { border: "1px solid var(--l-strong)", borderRadius: 4, padding: "4px 6px", fontSize: 12 } as const;
/* 每个格子上面的名字（2026-11-23 老板：「我编辑的时候为什么看不到长宽高？」—— 格子名原来只写在灰色提示字里，
   一填上数字就没了，一排全是 10 分不出哪个是长宽高）。名字常驻在格子上面，填了也看得见。
   用 div 不用 label：唛头那格是自己画的下拉，里面有清空 / 展开按钮，label 会把点名字转成点按钮。
   读屏名字（dsh 11-23 第 1 轮）：原生格子各自写 aria-label，跟上面显示的名字一字不差（test-waybill-sort-labels S5 逐个核）；
   唛头那格是组件（MarkPicker），它输入框的提示字「唛头」就是名字 */
const fieldName = { fontSize: 12, color: "var(--t-faint)", lineHeight: 1.2 } as const;
function Named(props: { caption: string; children: ReactNode }) {
  return (
    <div style={{ display: "grid", gap: 3, minWidth: 0 }}>
      <span style={fieldName}>{props.caption}</span>
      {props.children}
    </div>
  );
}
/** 产品行的列：名字那一行和每一行格子共用，对得齐 */
const productGrid = "2fr 0.4fr 0.3fr 0.3fr 0.3fr 0.4fr 0.45fr 0.8fr 1fr auto";
const PRODUCT_COLUMN_NAMES = ["品名", "箱数", "长cm", "宽cm", "高cm", "单箱数量", "单箱重kg", "货型", "国内单号"] as const;

export default function WaybillEditDialog(props: {
  /** 打开时点的那一行（表单只在挂上那一刻按它建一次） */
  initial: WaybillEditSource;
  /** 列表里这张最新的（标题、产品图跟着变；列表里找不到了页面传打开时那份） */
  current: WaybillEditSource;
  /** 页面切到别的栏目时 false：不画弹窗，但组件留着、填的内容留着 */
  visible: boolean;
  clientList: Array<{ id: string; status?: string | null }>;
  /** 第几次打开 / 关上（页面管：打开、取消、点 ✕、离开那一页都 +1） */
  sessionRef: MutableRefObject<number>;
  /** 页面的「忙」：保存期间别的按钮也灰着（搬之前用的就是页面的 loading） */
  busy: boolean;
  setBusy: (busy: boolean) => void;
  /** 关弹窗（取消、✕ 的关闭动画放完） */
  onClose: () => void;
  /** 点 ✕ 那一刻（关闭动画放之前）：页面给 sessionRef +1、记下「已经点了 ✕」，返回 true 照常关 */
  confirmClose: () => boolean;
  /** 页面底下的提示条 */
  onToast: (text: string) => void;
  /** 刷新列表（失败要抛出来） */
  reloadList: () => Promise<unknown>;
}) {
  const { initial, current, visible, clientList, sessionRef, busy, setBusy, onClose, confirmClose, onToast, reloadList } = props;
  const [opened] = useState(() => waybillEditStateOf(initial));
  const [form, setForm] = useState<WaybillEditForm>(opened.form);
  const [products, setProducts] = useState<WaybillEditProduct[]>(opened.products);
  const [snapshot, setSnapshot] = useState<WaybillEditSnapshot | null>(opened.snapshot);
  const [message, setMessage] = useState("");
  // busy 是整个页面共用的，不能拿它判断这张单是否正在保存。
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<{
    form: WaybillEditForm; products: WaybillEditProduct[]; detail: string;
  } | null>(null);
  /* 编辑弹窗里实时提示「总重量/总体积保存时听谁的」（2026-08-31，排查报告第22条）。
     跟保存用的是同一个 decideEditTotals，界面上说的和实际存的不会两张皮。 */
  const totalsPreview = useMemo(() => decideEditTotals(products, form.weightKg, form.volumeM3), [products, form.weightKg, form.volumeM3]);

  /** 保存（原 admin/page.tsx 的 submitOrderEdit） */
  const submit = async () => {
    if (busy || submitting) return;
    setReceipt(null);
    const saveOrderId = initial.orderId ?? initial.id;
    if (!saveOrderId) {
      setMessage("请先选择要编辑的订单。");
      return;
    }
    if (!form.trackingNo.trim()) {
      setMessage("请填写运单号。");
      return;
    }
    // 从产品行计算总数
    const activeProducts = products;
    // ⚠️ 先把产品行卡住再算合计（2026-08-29 补）。箱数是三个合计的乘数，
    // 原来 `Number(p.packageCount) || 1` 会把「没填」和「填 0」悄悄当成 1 箱。
    {
      const rowIssue = validateProductRows(activeProducts);
      if (rowIssue) { setMessage(rowIssue); return; }
    }
    const totalPackageCount = activeProducts.reduce((s, p) => s + Number(String(p.packageCount).trim()), 0);
    // ⚠️ 产品行上的「数量」口径是**单箱几个**（这一页的表头就写着「单箱数量」），
    // 所以总数必须乘箱数。2026-08-28 复核实测：这里原来直接相加，跟批量导入犯的是同一个错。
    // 口径见 apps/api/src/modules/orders/routes.ts:833 的注释。
    const totalProductQuantity = activeProducts.reduce(
      (s, p) => s + (Number(p.productQuantity) || 0) * Number(String(p.packageCount).trim()),
      0,
    );
    const primaryItemName = activeProducts[0]?.itemName.trim() || form.itemName.trim();
    if (!primaryItemName) {
      setMessage("请填写品名。");
      return;
    }
    if (activeProducts.length === 0) {
      setMessage("请至少添加一个产品行。");
      return;
    }
    // 总体积/总重量「自动算 vs 手填」的裁决统一走 decideEditTotals
    // （2026-08-31，排查报告第22条：原来任何一行填了尺寸就静默扔掉手填值）
    const { finalVolume, finalWeight, notes: totalsNotes } = decideEditTotals(activeProducts, form.weightKg, form.volumeM3);

    setSubmitting(true);
    const sessionAtSubmit = sessionRef.current;

    setBusy(true);
    setMessage("");
    try {
      const payloadProducts = activeProducts.map((p) => ({
        id: p.id,
        itemName: p.itemName.trim(),
        packageCount: packageCountForPayload(p.packageCount),
        lengthCm: p.lengthCm ? Number(p.lengthCm) : undefined,
        widthCm: p.widthCm ? Number(p.widthCm) : undefined,
        heightCm: p.heightCm ? Number(p.heightCm) : undefined,
        productQuantity: p.productQuantity ? Number(p.productQuantity) : undefined,
        cargoType: p.cargoType || "normal",
        domesticTrackingNo: p.domesticTrackingNo.trim() || "货拉拉",
        weightKg: p.weightKg ? Number(p.weightKg) : undefined,
      }));

      // 只把「打开弹窗之后被改动过的项」发出去。没改的不发，
      // 后端就不会去动它 —— 这样两个人改不同字段不会互相覆盖。
      const snap = snapshot?.form;
      const changed = (key: string, value: string) => !snap || snap[key] !== value;
      const productsChanged = !snapshot || snapshot.productsJson !== JSON.stringify(activeProducts);
      // 只改了手填的总重量/总体积、没动产品明细时也要保存（2026-08-31，排查报告第22条：
      // 原来这两个数只跟着产品行一起发，单独改手填框等于白填）
      const manualTotalsChanged = changed("weightKg", form.weightKg) || changed("volumeM3", form.volumeM3);

      /* 每次保存都带上「打开时（或上次存完时）」的订单版本（2026-10-18 全系统审查第一档第 6 条；Codex / dsh 第 2 轮改成每次都带）：
         后端锁里核对，别人这期间存过就 409、什么都不写。
         ⚠️ 不能只在改产品行 / 合计时才带：只改备注那次不核对的话，别人刚改的产品行我这边看不见，存完基线却换成了新版本，
         接着再改产品行时带着新版本一核对就放行 —— 旧产品行把别人加的行删掉、改的盖回去。代价是两人同时改不同的单项时后存的也要重开一次 */
      // 这次发出去的是哪一份（存完拿它当新的「打开时的样子」；await 回来时 state 可能已经是用户接着输的新内容）
      const snapAtSubmit = snapshot;
      const submittedForm = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v == null ? "" : String(v)])) as Record<string, string>;
      const submittedProductsJson = JSON.stringify(activeProducts);
      const saved = await updateAdminOrder({
        orderId: saveOrderId,
        ...(snapshot?.orderUpdatedAt ? { expectedOrderUpdatedAt: snapshot.orderUpdatedAt } : {}),
        cargoPerRow: true, // 告诉后端「这个页面每条产品行各选各的货型」（见 updateAdminOrder 的说明）
        ...(changed("clientId", form.clientId) ? { clientId: form.clientId.trim() || "" } : {}),
        ...(changed("itemName", form.itemName) || productsChanged ? { itemName: primaryItemName } : {}),
        ...(changed("trackingNo", form.trackingNo) ? { trackingNo: form.trackingNo.trim() || "" } : {}),
        ...(changed("batchNo", form.batchNo) ? { batchNo: form.batchNo.trim() || "" } : {}),
        ...(changed("warehouseId", form.warehouseId) ? { warehouseId: form.warehouseId } : {}),
        ...(changed("transportMode", form.transportMode) ? { transportMode: form.transportMode } : {}),
        ...(changed("domesticTrackingNo", form.domesticTrackingNo) ? { domesticTrackingNo: form.domesticTrackingNo.trim() || "" } : {}),
        ...(changed("receiverAddressTh", form.receiverAddressTh) ? { receiverAddressTh: form.receiverAddressTh.trim() } : {}),
        ...(changed("containerNo", form.containerNo) ? { containerNo: form.containerNo.trim() || "" } : {}),
        ...(changed("packageUnit", form.packageUnit) ? { packageUnit: form.packageUnit } : {}),
        /* ⚠️ 页面上没有整票货型那一格（货型在下面每条产品行上选），form.cargoType 没人改，所以这一项现在永远不会发。
           后端认「现在的页面」靠的是上面那个 cargoPerRow: true（2026-11-26）。整票货型这一格不要加回来：
           加了就又变回「一票一个货型」（11-24 那版，老板 11-26 让改回来的），而且带着标记后端不会拦（test:cargo-regressions 钉着没有地方改它） */
        ...(changed("cargoType", form.cargoType) ? { cargoType: form.cargoType } : {}),
        ...(changed("shipDate", form.shipDate) ? { shipDate: form.shipDate.trim() } : {}),
        ...(changed("remark", form.remark ?? "") ? { remark: form.remark?.trim() || null } : {}),
        // 件数/数量是按产品行算出来的，产品行没动就不发
        ...(productsChanged ? {
          productQuantity: totalProductQuantity,
          packageCount: totalPackageCount,
          products: payloadProducts,
        } : {}),
        // 重量/体积单独判断：产品行或手填框任一动过就发（见上面 manualTotalsChanged 的注释）
        ...(productsChanged || manualTotalsChanged ? {
          weightKg: finalWeight,
          volumeM3: finalVolume,
        } : {}),
      });
      /* 弹窗存完不关：「打开时的样子」整个换成刚存进去的这一份 + 返回的新版本（2026-10-18 Codex / dsh 第 1 轮）。
         只换版本不换基线的话，接着改别的再存，第一次存过的字段会按旧基线又发一遍（不带版本，因为没动产品行），
         别人这期间改的同一字段被盖回去；产品行也一直算「改过」、每次整组发。
         只在还是同一个弹窗时换（存的过程中关掉又开了别的单，那边已经有自己的基线） */
      setSnapshot((prev) => (prev && prev === snapAtSubmit ? { form: submittedForm, productsJson: submittedProductsJson, orderUpdatedAt: saved.updatedAt } : prev));
      // 页面提示条会被全屏弹窗盖住。结果只在原弹窗中显示；若已离开，才交回页面提示。
      const reportSaved = (warning = "") => {
        const detail = (totalsNotes.length ? `。${totalsNotes.join("；")}` : "") + warning;
        if (sessionRef.current === sessionAtSubmit) setReceipt({ form, products, detail });
        else onToast(`之前那张单：订单信息已更新${detail}`);
      };
      reportSaved();
      // 列表刷新失败不是保存失败；此时也可能已经切换了单子，重新判断提示去向。
      try {
        await reloadList();
      } catch {
        reportSaved("（列表这次没刷新上，稍后会自动刷新）");
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : "保存失败";
      // 还是同一次打开的弹窗才写进弹窗；已经关了 / 换了别的单，用提示条说「之前那张没存上」（Codex 第 3、4 轮）
      if (sessionRef.current === sessionAtSubmit) setMessage(`保存失败：${text}`);
      else onToast(`之前那张单没存上：${text}`);
      // 被别人抢先存了：顺手把列表刷新，关掉重开就是最新的（不等 10 秒那次自动刷新）
      if (/刚刚被别人改过/.test(text)) reloadList().catch(() => {});
    } finally {
      setSubmitting(false);
      setBusy(false);
    }
  };

  if (!visible) return null;
  // 所有编辑（含增删产品、选择唛头）都会生成新的表单对象或产品数组。
  // 对照点保存时的引用，避免把请求途中或成功后接着填的内容也标成已保存。
  const editedSinceSubmit = receipt && (receipt.form !== form || receipt.products !== products);
  const saving = submitting && !receipt;
  const setProduct = (i: number, key: keyof WaybillEditProduct, value: string) => {
    const n = [...products];
    n[i] = { ...n[i], [key]: value };
    setProducts(n);
  };
  return (
    <DetailModal
      title="编辑运单"
      subtitle={current.trackingNo ?? current.orderNo ?? "—"}
      onClose={onClose}
      confirmClose={confirmClose}
      closeOnEsc={false}
    >
      <div style={{ display: "grid", gap: 8 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
          {/* 唛头用自己画的下拉（2026-10-08，替掉浏览器自带的 datalist）；只显示唛头。
              封禁的唛头不进下拉（2026-10-17，modules/shared/client-ban.ts）：换成它后端会拦，提示在这一排格子下面；
              原来就挂在封禁唛头名下的单照常改、不提示，那个唛头留在下拉里（不然一点开就是「匹配 0 个」） */}
          <Named caption="唛头"><MarkPicker value={form.clientId} onChange={(v) => setForm((f) => ({ ...f, clientId: v }))} options={withCurrentMark(activeMarkOptions(clientList), snapshot?.form.clientId)} placeholder="唛头" inputStyle={field} /></Named>
          <Named caption="运单号"><input aria-label="运单号" value={form.trackingNo} onChange={(e) => setForm((v) => ({ ...v, trackingNo: e.target.value.toUpperCase() }))} placeholder="运单号" style={field} /></Named>
          <Named caption="柜号"><input aria-label="柜号" value={form.batchNo} onChange={(e) => setForm((v) => ({ ...v, batchNo: e.target.value }))} placeholder="柜号" style={field} /></Named>
          <Named caption="仓库"><select aria-label="仓库" value={form.warehouseId} onChange={(e) => setForm((v) => ({ ...v, warehouseId: e.target.value }))} style={field}><option value="wh_yiwu_01">义乌仓</option><option value="wh_guangzhou_01">广州仓</option><option value="wh_dongguan_01">东莞仓</option><option value="wh_shenzhen_01">深圳仓</option></select></Named>
          <Named caption="运输方式"><select aria-label="运输方式" value={form.transportMode} onChange={(e) => setForm((v) => ({ ...v, transportMode: e.target.value as "sea" | "land" }))} style={field}><option value="sea">海运</option><option value="land">陆运</option></select></Named>
          <Named caption="国内单号"><input aria-label="国内单号" value={form.domesticTrackingNo} onChange={(e) => setForm((v) => ({ ...v, domesticTrackingNo: e.target.value }))} placeholder="货拉拉" style={field} /></Named>
          <Named caption="收货地址"><input aria-label="收货地址" value={form.receiverAddressTh} onChange={(e) => setForm((v) => ({ ...v, receiverAddressTh: e.target.value }))} placeholder="收货地址" style={field} /></Named>
          <Named caption="装柜号"><input aria-label="装柜号" value={form.containerNo} onChange={(e) => setForm((v) => ({ ...v, containerNo: e.target.value }))} placeholder="装柜号" style={field} /></Named>
          <Named caption="包装"><select aria-label="包装" value={form.packageUnit} onChange={(e) => setForm((v) => ({ ...v, packageUnit: e.target.value as "bag" | "box" }))} style={field}><option value="box">箱</option><option value="bag">袋</option></select></Named>
          <Named caption="总重量(kg)"><input aria-label="总重量(kg)" value={form.weightKg} onChange={(e) => setForm((v) => ({ ...v, weightKg: e.target.value }))} placeholder="重量(kg)" style={field} /></Named>
          <Named caption="总体积(m³)"><input aria-label="总体积(m³)" value={form.volumeM3} onChange={(e) => setForm((v) => ({ ...v, volumeM3: e.target.value }))} placeholder="体积(m³)" style={field} /></Named>
          <Named caption="到仓日期"><input aria-label="到仓日期" type="date" value={form.shipDate} onChange={(e) => setForm((v) => ({ ...v, shipDate: e.target.value }))} style={field} /></Named>
        </div>
        {/* 换成封禁的唛头时的提示（放在格子外面，不把那一排撑高） */}
        {(() => {
          const hint = bannedChangeHint(form.clientId, snapshot?.form.clientId, bannedClientIds(clientList));
          return hint ? <div style={{ color: "var(--c-red-deep)", fontSize: 12 }}>{hint}</div> : null;
        })()}
        {/* 手填总重量/总体积和产品行自动计算冲突时，当场说清保存后哪边生效
            （2026-08-31，排查报告第22条：原来静默扔掉手填值，没人察觉） */}
        {totalsPreview.notes.length > 0 && (
          <div style={{ fontSize: 12, color: "var(--c-red-deep)", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 8, padding: "6px 10px" }}>
            {totalsPreview.notes.map((n, i) => (<div key={i}>{n}</div>))}
          </div>
        )}
        <div style={{ border: "1px solid var(--l-soft)", borderRadius: 8, padding: 10, background: "var(--s-alt)", marginTop: 8 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8, color: "var(--t-strong)" }}>产品行编辑</div>
          {products.length === 0 && (
            <div style={{ fontSize: 12, color: "var(--t-faint)", padding: "4px 0" }}>无产品行，点击下方按钮添加</div>
          )}
          {/* 列名一行 + 所有产品行放在同一个网格里：列宽是按格子（输入框）算出来的，列名单独一个网格的话两边各算各的、对不齐（11-23 实看「箱数」跑到第三格上面） */}
          {products.length > 0 && (
            <div style={{ display: "grid", gridTemplateColumns: productGrid, columnGap: 4, rowGap: 4, alignItems: "center", marginBottom: 4 }}>
              {/* 列名给眼睛看；读屏靠每个格子自己的 aria-label（第几行 + 列名），列名这行就不再读一遍 */}
              {PRODUCT_COLUMN_NAMES.map((name) => <span key={`col-${name}`} aria-hidden="true" style={{ ...fieldName, paddingLeft: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>{name}</span>)}
              {/* 最后一列是「X」删除按钮，不写名字 */}
              <span key="col-remove" aria-hidden="true" />
              {products.map((p, i) => (
                <Fragment key={`row-${i}`}>
                  <input aria-label={`第${i + 1}行 品名`} value={p.itemName} onChange={(e) => setProduct(i, "itemName", e.target.value)} placeholder="品名" style={cell} />
                  <input aria-label={`第${i + 1}行 箱数`} type="number" value={p.packageCount} onChange={(e) => setProduct(i, "packageCount", e.target.value)} placeholder="箱数" style={cell} />
                  <input aria-label={`第${i + 1}行 长cm`} type="number" step="0.01" value={p.lengthCm} onChange={(e) => setProduct(i, "lengthCm", e.target.value)} placeholder="长cm" style={cell} />
                  <input aria-label={`第${i + 1}行 宽cm`} type="number" step="0.01" value={p.widthCm} onChange={(e) => setProduct(i, "widthCm", e.target.value)} placeholder="宽cm" style={cell} />
                  <input aria-label={`第${i + 1}行 高cm`} type="number" step="0.01" value={p.heightCm} onChange={(e) => setProduct(i, "heightCm", e.target.value)} placeholder="高cm" style={cell} />
                  <input aria-label={`第${i + 1}行 单箱数量`} type="number" value={p.productQuantity} onChange={(e) => setProduct(i, "productQuantity", e.target.value)} placeholder="单箱数量" style={cell} />
                  <input aria-label={`第${i + 1}行 单箱重kg`} type="number" step="0.01" value={p.weightKg} onChange={(e) => setProduct(i, "weightKg", e.target.value)} placeholder="单箱重kg" style={cell} />
                  <select aria-label={`第${i + 1}行 货型`} value={(p.cargoType || "normal").toLowerCase()} onChange={(e) => setProduct(i, "cargoType", e.target.value)} style={{ ...cell, background: "var(--white)" }}>
                    {CARGO_TYPES.map((c) => <option key={c} value={c}>{CARGO_TYPE_ZH[c]}</option>)}
                  </select>
                  <input aria-label={`第${i + 1}行 国内单号`} value={p.domesticTrackingNo || ""} onChange={(e) => setProduct(i, "domesticTrackingNo", e.target.value)} placeholder="货拉拉" style={cell} />
                  <button type="button" aria-label={`删除第${i + 1}行`} onClick={() => setProducts((v) => v.filter((_, j) => j !== i))} style={{ border: "1px solid #fca5a5", borderRadius: 4, padding: "4px 6px", fontSize: 11, background: "var(--white)", color: "var(--c-red-2)", cursor: "pointer" }}>X</button>
                </Fragment>
              ))}
            </div>
          )}
          <button type="button" onClick={() => setProducts((v) => [...v, { itemName: "", packageCount: "", lengthCm: "", widthCm: "", heightCm: "", productQuantity: "", weightKg: "", cargoType: "normal", domesticTrackingNo: "" }])} style={{ border: "1px dashed var(--c-blue)", borderRadius: 4, padding: "4px 10px", fontSize: 12, background: "var(--white)", color: "var(--c-blue)", cursor: "pointer", marginTop: 4 }}>+ 添加产品</button>
        </div>
        {(current.productImages?.length ?? 0) > 0 && (
          <div style={{ marginTop: 8, padding: 10, background: "var(--s-cool)", borderRadius: 8, border: "1px solid var(--l-cool)" }}>
            <div style={{ fontWeight: 600, marginBottom: 6, fontSize: 13, color: "var(--t-strong)" }}>产品图</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {current.productImages!.map((img) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={img.id} src={img.imageUrl ? `${apiBaseUrl()}${img.imageUrl}` : ""} alt={img.fileName} style={{ width: 88, height: 88, objectFit: "cover", borderRadius: 8, border: "1px solid var(--l-soft)" }} />
              ))}
            </div>
          </div>
        )}
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 12, color: "var(--t-strong)", marginBottom: 4 }}>备注</div>
          <input value={form.remark} onChange={(e) => setForm((v) => ({ ...v, remark: e.target.value }))} placeholder="备注（可选）" style={{ ...field, width: "100%", fontSize: 13 }} />
        </div>

        {/* 产品表格可能比屏幕宽。提示按弹窗宽度换行，留出 detail-body 两侧各 24px。 */}
        <div style={{ maxWidth: "calc(100vw - 48px)" }}>
          {/* 拆过柜的单填了比已装走还少的数会被后端拒绝；校验和保存错误都在框内用红字提示，与成功回执分开。 */}
          {message ? (
            <p role="alert" style={{ margin: "0 0 8px", color: "var(--c-red-deep)" }}>{message}</p>
          ) : null}
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
            <button
              type="button" onClick={() => void submit()} disabled={busy || submitting} aria-busy={saving}
              style={{ minWidth: "calc(4em + 36px)", border: "none", borderRadius: 6, padding: "9px 18px", color: "var(--white)", background: "var(--c-navy)", cursor: saving ? "wait" : "pointer", fontWeight: 600 }}
            >
              {saving ? "保存中…" : "保存"}
            </button>
            <button type="button" onClick={onClose} style={{ border: "1px solid #d8d6d1", borderRadius: 6, padding: "9px 18px", background: "var(--white)", cursor: "pointer", color: "#14171D" }}>取消</button>
            <span
              role="status" aria-atomic="true"
              style={{ flex: "1 1 5em", minWidth: 0, paddingTop: 9, fontSize: 14, lineHeight: 1.4, fontWeight: 600, color: editedSinceSubmit ? "var(--c-amber-deep)" : "var(--c-green-deep)" }}
            >
              {receipt && (editedSinceSubmit ? "上次提交已保存，后续修改请再保存" : "保存成功") + receipt.detail}
            </span>
          </div>
        </div>
      </div>
    </DetailModal>
  );
}
