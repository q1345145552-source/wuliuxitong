"use client";

import { useState } from "react";
import { updateShippingConfig } from "../../services/business-api";

/*
 * 超管「系统配置 → 运费配置」：只剩两个低消（海运 / 陆运最低计费体积）。
 * 下面原来还有一块「客户价格管理」（每个客户 6 个单价 + 「取消低消」），2026-06 做的，6-24 以后就没有地方拿它算钱了
 * （运费一直是财务系统算），12-21 老板：「物流系统应该没有运单价格吧？运单价格在财务系统」「还是去掉吧，省得以后误导了」
 * → 整块删掉；库里 pricing_rules 那 72 行旧价格没删（删数据要另外问他）。
 */
export type ShippingConfigProps = {
  visible: boolean;
  shippingConfigSea: string;
  onSeaChange: (v: string) => void;
  shippingConfigLand: string;
  onLandChange: (v: string) => void;
  configSaving: boolean;
  onToast: (msg: string) => void;
};

export default function ShippingConfig(props: ShippingConfigProps) {
  /* 保存中（2026-09-28 分支审查）：外面传进来的 configSaving 从来没人置成 true，按钮一直能连点、也不显示「保存中…」 */
  const [minSaving, setMinSaving] = useState(false);

  if (!props.visible) return null;

  return (
    <section style={{ marginBottom: 24, border: "1px solid var(--l-soft)", borderRadius: 12, padding: 20, background: "var(--white)" }}>
      <h2 style={{ marginTop: 0, marginBottom: 12, fontSize: 18 }}>运费配置</h2>
      <p style={{ color: "var(--t-strong)", marginBottom: 12, fontSize: 14 }}>设置最低计费体积（低消）。只用在员工「运单管理 → 导出 Excel」的「计费体积」那一列：体积低于低消时按低消写。运费由财务系统算，这里不影响收多少钱。</p>
      <div style={{ display: "grid", gap: 10, maxWidth: 400 }}>
        <div>
          <div style={{ fontSize: 13, color: "var(--t-strong)", marginBottom: 4 }}>海运低消（立方米）</div>
          <input value={props.shippingConfigSea} onChange={(e) => props.onSeaChange(e.target.value)} type="number" step="0.1" min="0" style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13, width: "100%" }} />
        </div>
        <div>
          <div style={{ fontSize: 13, color: "var(--t-strong)", marginBottom: 4 }}>陆运低消（立方米）</div>
          <input value={props.shippingConfigLand} onChange={(e) => props.onLandChange(e.target.value)} type="number" step="0.1" min="0" style={{ border: "1px solid var(--l-strong)", borderRadius: 6, padding: "8px 10px", fontSize: 13, width: "100%" }} />
        </div>
        <button type="button" disabled={props.configSaving || minSaving} onClick={async () => {
          if (minSaving) return;
          setMinSaving(true);
          try {
            await updateShippingConfig({ sea_min_volume: props.shippingConfigSea, land_min_volume: props.shippingConfigLand });
            props.onToast("配置已保存");
          } catch (e) {
            // 把后台说的原因带出来（比如「海运低消不能空着」），光说「保存失败」员工不知道改哪（2026-09-28）
            props.onToast(`保存失败：${e instanceof Error ? e.message : "请重试"}`);
          } finally {
            setMinSaving(false);
          }
        }} style={{ border: "none", borderRadius: 6, padding: "8px 16px", background: "var(--c-blue)", color: "var(--white)", fontWeight: 500, fontSize: 13, cursor: "pointer", justifySelf: "start" }}>
          {props.configSaving || minSaving ? "保存中…" : "保存配置"}
        </button>
      </div>
    </section>
  );
}
