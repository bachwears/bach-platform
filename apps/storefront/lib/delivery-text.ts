import { cache } from "react";
import { supabaseServer } from "@bach/supabase/server";
import { deliveryTextFrom, fillDeliveryText, type DeliveryText } from "@bach/services";

/** The live delivery rule for {{delivery}} in policy pages and Help articles (once per request). */
export const getDeliveryText = cache(async (): Promise<DeliveryText> => {
  const supabase = await supabaseServer();
  const { data } = await supabase.from("site_content").select("value").eq("key", "delivery").maybeSingle();
  return deliveryTextFrom(data?.value);
});

export async function withDelivery(text: string, lang: "en" | "ar" = "en"): Promise<string> {
  if (!text || !text.includes("{{")) return text;
  return fillDeliveryText(text, await getDeliveryText(), lang);
}
