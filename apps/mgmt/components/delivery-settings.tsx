"use client";

import { useEffect, useState } from "react";
import { supabaseBrowser } from "@bach/supabase/browser";
import { Button } from "@bach/ui/components/button";
import { HintDot } from "@bach/ui/components/hint-dot";
import { Input } from "@bach/ui/components/input";
import { Label } from "@bach/ui/components/label";
import { Icon } from "@bach/ui/components/icon";

/**
 * Delivery fee + free delivery (site_content 'delivery'): the flat fee on online
 * deliveries, and the amount from which delivery is free, or free delivery
 * turned off (free_enabled false: every delivery pays the fee). The checkout RPC,
 * the website (bag, progress bar, checkout) and the POS customer order all read it.
 */
export function DeliverySettings() {
  const [v, setV] = useState({ fee: "5", freeOver: "100", freeEnabled: true });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    void supabaseBrowser()
      .from("site_content")
      .select("value")
      .eq("key", "delivery")
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) {
          setMsg({ ok: false, text: `ما قدرنا نقرا الإعداد: ${error.message}` });
          return;
        }
        const d = (data?.value ?? {}) as { fee_usd_cents?: number; free_over_usd_cents?: number; free_enabled?: boolean };
        setV({
          fee: String((d.fee_usd_cents ?? 500) / 100),
          freeOver: String((d.free_over_usd_cents ?? 10000) / 100),
          freeEnabled: d.free_enabled !== false,
        });
        setLoaded(true);
      });
  }, []);

  async function save() {
    const fee = Math.round(parseFloat(v.fee) * 100);
    const freeOver = Math.round(parseFloat(v.freeOver) * 100);
    if (!(fee >= 0 && fee <= 100000)) {
      setMsg({ ok: false, text: "رسوم التوصيل لازم تكون مبلغ بالدولار بين 0 و1000." });
      return;
    }
    if (v.freeEnabled && !(freeOver >= 100 && freeOver <= 10000000)) {
      setMsg({ ok: false, text: "مبلغ التوصيل المجاني لازم يكون بين $1 و$100,000." });
      return;
    }
    setBusy(true);
    setMsg(null);
    const value = {
      fee_usd_cents: fee,
      // kept while free delivery is off, so turning it back on remembers the amount
      free_over_usd_cents: freeOver >= 100 ? freeOver : 10000,
      free_enabled: v.freeEnabled,
    };
    const { error } = await supabaseBrowser()
      .from("site_content")
      .upsert({ key: "delivery", value, updated_at: new Date().toISOString() });
    setBusy(false);
    setMsg(
      error
        ? { ok: false, text: `ما انحفظ: ${error.message}` }
        : {
            ok: true,
            text: v.freeEnabled
              ? `انحفظ — التوصيل مجاني من $${value.free_over_usd_cents / 100}، بيمشي فوراً عالموقع والكاشير.`
              : `انحفظ — التوصيل المجاني مطفي: كل طلب توصيل عليه $${fee / 100}. بيمشي فوراً.`,
          },
    );
  }

  return (
    <div className="space-y-4 border p-5">
      <h2 className="flex items-center gap-2 font-medium">
        <Icon name="courier" size={18} className="text-muted-foreground" />
        التوصيل والتوصيل المجاني
        <HintDot
          hint={{
            title: "رسوم التوصيل والتوصيل المجاني",
            what: "رسوم التوصيل على طلبات الأونلاين، والمبلغ يلي من عندو وطالع بيصير التوصيل مجاني (عالقطع بعد الخصم). إذا طفّيت التوصيل المجاني، كل طلب توصيل بيدفع الرسوم وبيختفي شريط «قديش ناقصك للتوصيل المجاني» من الموقع. الاستلام من المحل ما عليه رسوم بكل الأحوال.",
            source: "جدول site_content (مفتاح delivery). الـcheckout بقاعدة البيانات، السلّة والموقع، وطلبات الزبائن بالكاشير بيقروا منو.",
            edit: "من هون. صفحة الشحن، شروط البيع ومقال «التوصيل» فيهن {{delivery}} — بتصير الجملة لحالها حسب هالإعداد (مثلاً «Delivery is $5, added at checkout, and free on orders of $100 or more»). فيك تكتب {{delivery}} أو {{delivery_fee}} أو {{free_delivery_from}} بأي نص بمحتوى الموقع أو مقالات المساعدة. شريط الإعلان فوق بيتعدّل باليد.",
          }}
        />
      </h2>
      <label className="flex items-center gap-3 text-sm">
        <input
          type="checkbox"
          className="h-5 w-5 accent-foreground"
          checked={v.freeEnabled}
          disabled={!loaded}
          onChange={(e) => setV({ ...v, freeEnabled: e.target.checked })}
        />
        {v.freeEnabled ? "شغّال: التوصيل مجاني فوق المبلغ تحت" : "مطفي: كل طلب توصيل بيدفع الرسوم"}
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="dl-free">التوصيل مجاني من ($)</Label>
          <Input
            id="dl-free"
            inputMode="decimal"
            dir="ltr"
            value={v.freeOver}
            disabled={!loaded || !v.freeEnabled}
            onChange={(e) => setV({ ...v, freeOver: e.target.value })}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="dl-fee">رسوم التوصيل ($)</Label>
          <Input id="dl-fee" inputMode="decimal" dir="ltr" value={v.fee} disabled={!loaded} onChange={(e) => setV({ ...v, fee: e.target.value })} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" disabled={busy || !loaded} onClick={() => void save()}>
          {busy ? "عم نحفظ…" : "احفظ التوصيل"}
        </Button>
        {msg && <span role="status" className={`text-xs ${msg.ok ? "text-muted-foreground" : "text-destructive"}`}>{msg.text}</span>}
      </div>
    </div>
  );
}
