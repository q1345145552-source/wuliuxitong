"use client";

/**
 * 审核客户上传的商品 / 商品改动时填「对外价」的输入框（尾货客户上传第 100 轮）。
 * 显示卖家价作参考，实时显示「差价 ฿X（+Y%）」；格式不对、低于卖家价当场提示（后端也挡）。
 * 值是输入框里的原文（泰铢，最多两位小数），点通过时再用 rules.ts checkListPrice 转成萨当。
 */
import { checkListPrice, formatSatang, parseBahtToSatang, priceMarkup } from "./rules";
import type { ClearanceMsgKey } from "./i18n";
import { inputStyle, type ClearanceCtx } from "./ui";

export function ListPriceBox({ ctx, sellerPriceSatang, unit, value, onChange, disabled, hint, showError, idSuffix }: {
  ctx: ClearanceCtx;
  sellerPriceSatang: number | null;
  /** 已经按当前语言翻好的单位 */
  unit: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  /** 输入框下面的说明（改动审核时写「卖家价改了必须重填」或「没变可以不改」） */
  hint?: ClearanceMsgKey;
  /** 点过「通过」以后才把空着 / 不对的标红 */
  showError: boolean;
  idSuffix: string;
}) {
  const { t } = ctx;
  const parsed = parseBahtToSatang(value);
  const markup = priceMarkup(parsed, sellerPriceSatang);
  const check = checkListPrice(value, sellerPriceSatang);
  // 填了但低于卖家价：不用等点通过就提示
  const belowNow = parsed !== null && sellerPriceSatang !== null && parsed < sellerPriceSatang;
  const errorText = !check.ok && (showError || belowNow) ? t(check.error, check.vars) : "";
  const id = `clearance-list-price-${idSuffix}`;
  return (
    <div data-list-price-box style={{ marginBottom: 10, padding: "10px 12px", border: "1px solid var(--c-blue)", borderRadius: 8, background: "var(--s-alt)" }}>
      <label htmlFor={id} style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>{t("listPriceLabel")}</label>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <input
          id={id}
          data-list-price-input
          inputMode="decimal"
          value={value}
          disabled={disabled}
          placeholder={t("listPricePlaceholder")}
          onChange={(e) => onChange(e.target.value)}
          style={{ ...inputStyle, width: 200, maxWidth: "100%", ...(errorText ? { border: "1px solid var(--c-red)" } : {}) }}
        />
        {sellerPriceSatang !== null ? (
          <span data-seller-price-ref style={{ fontSize: 13, color: "var(--t-muted)", whiteSpace: "nowrap" }}>{t("listPriceRef", { price: formatSatang(sellerPriceSatang), unit })}</span>
        ) : null}
        {markup && check.ok ? (
          <span data-price-diff style={{ fontSize: 13, fontWeight: 600, color: "var(--c-green-deep)", whiteSpace: "nowrap" }}>
            {t("priceDiff", { diff: formatSatang(markup.diffSatang), pct: markup.pct ?? "0.0" })}
          </span>
        ) : null}
      </div>
      {hint ? <div style={{ fontSize: 12, color: "var(--t-muted)", marginTop: 4 }}>{t(hint)}</div> : null}
      {errorText ? <div role="alert" data-list-price-error style={{ fontSize: 12, color: "var(--c-red-deep)", marginTop: 4 }}>{errorText}</div> : null}
    </div>
  );
}
