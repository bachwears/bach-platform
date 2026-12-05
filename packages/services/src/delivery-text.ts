/**
 * Delivery wording that follows MGMT → محتوى الموقع → التوصيل (site_content
 * 'delivery'). Policy pages and Help articles write {{delivery}} (the whole
 * sentence), {{delivery_fee}} ("$5") or {{free_delivery_from}} ("$100") and every
 * reader — website, POS/MGMT help, the assistant — fills them in, so changing
 * the amount or switching free delivery off rewrites the texts by itself.
 * The assistant edge function keeps a copy (supabase/functions/assistant).
 */
export interface DeliveryText {
  feeCents: number;
  /** null = free delivery switched off */
  freeOverCents: number | null;
}

export const DEFAULT_DELIVERY_TEXT: DeliveryText = { feeCents: 500, freeOverCents: 10000 };

export function deliveryTextFrom(value: unknown): DeliveryText {
  const v = (value ?? {}) as { fee_usd_cents?: number; free_over_usd_cents?: number; free_enabled?: boolean };
  return {
    feeCents: Number(v.fee_usd_cents ?? DEFAULT_DELIVERY_TEXT.feeCents),
    freeOverCents: v.free_enabled === false ? null : Number(v.free_over_usd_cents ?? DEFAULT_DELIVERY_TEXT.freeOverCents),
  };
}

const money = (cents: number) => {
  const d = cents / 100;
  return Number.isInteger(d) ? String(d) : d.toFixed(2);
};

export function deliverySentence(rule: DeliveryText, lang: "en" | "ar" = "en"): string {
  const fee = money(rule.feeCents);
  if (lang === "ar") {
    if (rule.feeCents <= 0) return "التوصيل مجاني.";
    return rule.freeOverCents == null
      ? `التوصيل ${fee}$ بينزاد على الطلب بالـcheckout.`
      : `التوصيل ${fee}$ بينزاد على الطلب بالـcheckout، ومجاني للطلبات من ${money(rule.freeOverCents)}$ وطالع (بعد الخصم).`;
  }
  if (rule.feeCents <= 0) return "Delivery is free.";
  return rule.freeOverCents == null
    ? `Delivery is $${fee}, added at checkout.`
    : `Delivery is $${fee}, added at checkout, and free on orders of $${money(rule.freeOverCents)} or more (after discounts).`;
}

export function fillDeliveryText(text: string, rule: DeliveryText, lang: "en" | "ar" = "en"): string {
  if (!text || !text.includes("{{")) return text;
  return text
    .replace(/\{\{\s*delivery\s*\}\}/g, deliverySentence(rule, lang))
    .replace(/\{\{\s*delivery_fee\s*\}\}/g, lang === "ar" ? `${money(rule.feeCents)}$` : `$${money(rule.feeCents)}`)
    .replace(/\{\{\s*free_delivery_from\s*\}\}/g, rule.freeOverCents == null ? "" : lang === "ar" ? `${money(rule.freeOverCents)}$` : `$${money(rule.freeOverCents)}`);
}
