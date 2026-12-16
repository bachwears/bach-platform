"use client";

import { useCallback, useEffect, useState } from "react";
import { supabaseBrowser } from "@bach/supabase/browser";
import { Badge } from "@bach/ui/components/badge";
import { Button } from "@bach/ui/components/button";

import { NOT_SAVED } from "../lib/access";
import { Icon, type IconName } from "@bach/ui/components/icon";

const KIND_META: Record<string, { icon: IconName; note: string }> = {
  cash: { icon: "cash", note: "كاش بالمحل — الكاشير." },
  cod: { icon: "courier", note: "الدفع عند الاستلام للطلبات الأونلاين." },
  whish: { icon: "whish", note: "ويش موني — جاهز للتفعيل لما يجهز الحساب." },
  cybersource: { icon: "card", note: "فيزا/ماستركارد عبر بوابة بنك بلوم (Cybersource) مع 3-D Secure. التفعيل = مفاتيح الـREST + هالزر. إذا كانت شغّالة، هيّي يلّي بتطلع للزبون كخيار «بطاقة»." },
  stripe: { icon: "card", note: "فيزا/ماستركارد عبر Stripe — التكامل جاهز بالكامل؛ التفعيل = مفاتيح + هالزر، بلا أي تعديل كود. بانتظار السجل التجاري." },
};

interface Method {
  id: string;
  kind: string;
  display_name_en: string;
  display_name_ar: string;
  is_enabled: boolean;
}

export function PaymentsConfig() {
  const supabase = supabaseBrowser();
  const [methods, setMethods] = useState<Method[]>([]);
  // card gateways: does the edge function have its keys? (503 = dormant)
  const [ready, setReady] = useState<Record<string, boolean | null>>({ stripe: null, cybersource: null });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data } = await supabase.from("payment_methods").select("*").order("kind");
    setMethods((data ?? []) as unknown as Method[]);
  }, [supabase]);

  useEffect(() => {
    void load();
    for (const kind of ["stripe", "cybersource"]) {
      fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/${kind}-checkout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({}),
      })
        // 400 = the function is there with its keys; anything else is not a yes
        .then((r) => setReady((cur) => ({ ...cur, [kind]: r.status === 503 || r.status === 404 ? false : r.status === 400 ? true : null })))
        .catch(() => setReady((cur) => ({ ...cur, [kind]: null })));
    }
  }, [load]);

  async function toggle(m: Method) {
    if (m.kind in ready && !m.is_enabled && ready[m.kind] === false) {
      setError("مفاتيح هالبوابة مش محطوطة بعد — حط المفاتيح بالـsecrets وبعدين فعّل.");
      return;
    }
    setBusy(true);
    setError("");
    const { data: changed, error: err } = await supabase
      .from("payment_methods")
      .update({ is_enabled: !m.is_enabled, updated_at: new Date().toISOString() })
      .eq("id", m.id)
      .select("id");
    setBusy(false);
    if (err) setError(`ما مشي التغيير: ${err.message}`);
    else if (!changed?.length) setError(NOT_SAVED);
    else void load();
  }

  return (
    <div className="space-y-4">
      {error && <p className="bg-destructive/10 px-4 py-2 text-sm text-destructive">{error}</p>}
      {methods.map((m) => (
        <div key={m.id} className="flex flex-wrap items-center justify-between gap-3 border p-4">
          <div className="flex items-start gap-3">
            {KIND_META[m.kind] ? <Icon name={KIND_META[m.kind]!.icon} size={24} className="text-muted-foreground" /> : null}
            <div>
              <p className="font-medium">
                {m.display_name_ar} <span className="text-sm text-muted-foreground" dir="ltr">· {m.display_name_en}</span>
              </p>
              <p className="mt-0.5 max-w-md text-sm text-muted-foreground">{KIND_META[m.kind]?.note}</p>
              {m.kind in ready && (
                <p className="mt-1 text-xs">
                  {ready[m.kind] === null ? (
                    <span className="text-muted-foreground">عم نفحص المفاتيح…</span>
                  ) : ready[m.kind] ? (
                    <span className="text-green-600 dark:text-green-400">المفاتيح موجودة — جاهز للتفعيل.</span>
                  ) : (
                    <span className="text-muted-foreground">نايم (dormant) — ما في مفاتيح بعد.</span>
                  )}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Badge variant={m.is_enabled ? "default" : "secondary"}>{m.is_enabled ? "شغّال" : "مطفّي"}</Badge>
            <Button
              size="sm"
              variant={m.is_enabled ? "outline" : "default"}
              disabled={busy}
              onClick={() => {
                if (m.is_enabled && !window.confirm(`تطفّي «${m.display_name_ar}»؟ الزبائن والكاشير ما بقى فيهن يدفعو فيها لحتى ترجع تفعّلها.`)) return;
                void toggle(m);
              }}
            >
              {m.is_enabled ? "طفّيها" : "فعّلها"}
            </Button>
          </div>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        تفعيل بطاقات بلوم: <span dir="ltr" className="font-mono">supabase secrets set CYBERSOURCE_MERCHANT_ID=… CYBERSOURCE_KEY_ID=… CYBERSOURCE_SHARED_SECRET=… CYBERSOURCE_ENV=production</span> وبعدين كبسة «فعّلها». بلا <span dir="ltr" className="font-mono">CYBERSOURCE_ENV</span> بتضلّ عالبيئة التجريبية.
      </p>
      <p className="text-xs text-muted-foreground">
        تفعيل Stripe لاحقاً: <span dir="ltr" className="font-mono">supabase secrets set STRIPE_SECRET_KEY=sk_live_… STRIPE_WEBHOOK_SECRET=whsec_…</span> وبعدين كبسة «فعّلها» — بلا أي نشر جديد.
      </p>
    </div>
  );
}
