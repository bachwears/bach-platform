"use client";

import { useCallback, useEffect, useState } from "react";
import { supabaseBrowser } from "@bach/supabase/browser";
import { Badge } from "@bach/ui/components/badge";
import { Button } from "@bach/ui/components/button";

const SITE = "https://bachwears.com";

interface PayLink {
  id: string;
  number: number;
  token: string;
  amount_usd_cents: number;
  reason: string;
  status: "open" | "paid" | "cancelled";
  expires_at: string;
  paid_at: string | null;
  gateway_ref: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  created_at: string;
  orders: { number: number } | null;
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Beirut", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/** "12.50" → 1250, digits only: money never goes through a float. */
function toCents(text: string): number | null {
  const m = /^(\d{1,5})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

const INPUT = "h-10 w-full border bg-background px-3 text-sm outline-none focus:border-foreground";

/**
 * Payment links: ask a customer for a card payment of any amount (a delivery
 * difference, a top-up on an order). The link opens the same BLOM card form as
 * checkout; it is marked paid only after the bank confirms the payment.
 */
export function PaymentLinks({ orderNumber = "" }: { orderNumber?: string }) {
  const supabase = supabaseBrowser();
  const [links, setLinks] = useState<PayLink[]>([]);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [order, setOrder] = useState(orderNumber);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");

  const load = useCallback(async () => {
    const { data } = await supabase
      .from("payment_requests")
      .select("id, number, token, amount_usd_cents, reason, status, expires_at, paid_at, gateway_ref, customer_name, customer_phone, created_at, orders(number)")
      .order("created_at", { ascending: false })
      .limit(50);
    setLinks((data ?? []) as unknown as PayLink[]);
  }, [supabase]);

  useEffect(() => {
    void load();
  }, [load]);

  const urlOf = (l: PayLink) => `${SITE}/pay?r=${l.token}`;
  const messageOf = (l: PayLink) =>
    `BACH Wears: ${l.reason} (${usd(l.amount_usd_cents)}). Pay securely by card here: ${urlOf(l)}`;

  async function create() {
    setError("");
    const cents = toCents(amount);
    if (cents === null || cents < 100) return setError("اكتب المبلغ بالدولار — أقل شي $1.00.");
    if (reason.trim().length < 3) return setError("اكتب سبب الدفعة — الزبون رح يشوفه بصفحة الدفع، فخلّيه بالإنكليزي وواضح.");
    const orderNo = order.trim() ? Number(order.trim().replace(/\D/g, "")) : null;
    setBusy(true);
    const { error: err } = await supabase.rpc("create_payment_request", {
      p_amount_usd_cents: cents,
      p_reason: reason.trim(),
      p_order_number: orderNo || null,
      p_customer_name: name.trim() || null,
      p_customer_phone: phone.trim() || null,
    });
    setBusy(false);
    if (err) {
      return setError(
        /order not found/.test(err.message)
          ? "ما لقينا طلب بهالرقم."
          : /not allowed/.test(err.message)
            ? "بس السوبر أدمن بيقدر يعمل رابط دفع."
            : `ما انعمل الرابط: ${err.message}`,
      );
    }
    setAmount("");
    setReason("");
    setName("");
    setPhone("");
    await load();
  }

  async function cancel(l: PayLink) {
    setBusy(true);
    const { error: err } = await supabase.rpc("cancel_payment_request", { p_id: l.id });
    setBusy(false);
    if (err) setError("ما انلغى الرابط — يمكن اندفع أو انلغى من قبل.");
    await load();
  }

  async function copy(l: PayLink) {
    try {
      await navigator.clipboard.writeText(urlOf(l));
      setCopied(l.id);
      setTimeout(() => setCopied(""), 2000);
    } catch {
      setError("ما قدرنا ننسخ الرابط — انسخه يدوياً من الخانة.");
    }
  }

  return (
    <section className="space-y-4 border p-4">
      <div>
        <h2 className="font-medium">روابط الدفع</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          لما بدّك زبون يدفع مبلغ محدّد بالبطاقة: فرق توصيل، تكملة على طلب، أو حالة خاصة. بتحدّد المبلغ والسبب، بتبعتله الرابط، وبس
          يدفع بيتسجّل هون (وعلى الطلب إذا ربطته برقم طلب). الرابط بيضل شغّال 7 أيام.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs">
          المبلغ بالدولار
          <input className={INPUT} dir="ltr" inputMode="decimal" placeholder="12.50" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="block text-xs">
          رقم الطلب (اختياري)
          <input className={INPUT} dir="ltr" inputMode="numeric" placeholder="391" value={order} onChange={(e) => setOrder(e.target.value)} />
        </label>
        <label className="block text-xs sm:col-span-2">
          السبب — بيظهر للزبون (بالإنكليزي)
          <input className={INPUT} dir="ltr" maxLength={200} placeholder="Delivery fee difference for order #391" value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {order.trim() ? null : (
          <>
            <label className="block text-xs">
              اسم الزبون (اختياري)
              <input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="block text-xs">
              تلفون الزبون (اختياري — لزر الواتساب)
              <input className={INPUT} dir="ltr" inputMode="tel" placeholder="+961..." value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
          </>
        )}
      </div>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      <Button size="sm" disabled={busy} onClick={() => void create()}>
        اعمل رابط دفع
      </Button>

      <ul className="divide-y border-t">
        {links.length === 0 ? <li className="py-4 text-sm text-muted-foreground">لسّا ما في روابط دفع.</li> : null}
        {links.map((l) => {
          const expired = l.status === "open" && new Date(l.expires_at).getTime() < Date.now();
          const phoneDigits = (l.customer_phone ?? "").replace(/\D/g, "");
          return (
            <li key={l.id} className="space-y-2 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  <span dir="ltr">PL{l.number}</span> · <span className="font-mono" dir="ltr">{usd(l.amount_usd_cents)}</span>
                  {l.orders ? <span className="text-muted-foreground"> · طلب #{l.orders.number}</span> : null}
                </span>
                <Badge variant={l.status === "paid" ? "default" : "outline"}>
                  {l.status === "paid" ? "مدفوع" : l.status === "cancelled" ? "ملغى" : expired ? "خلصت مدّته" : "بانتظار الدفع"}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground" dir="ltr">{l.reason}</p>
              <p className="text-xs text-muted-foreground">
                {l.customer_name ? `${l.customer_name} · ` : ""}
                انعمل <span dir="ltr">{when(l.created_at)}</span>
                {l.paid_at ? (
                  <>
                    {" "}· اندفع <span dir="ltr">{when(l.paid_at)}</span> · مرجع البنك <span className="font-mono" dir="ltr">{l.gateway_ref}</span>
                  </>
                ) : null}
              </p>
              {l.status === "open" && !expired ? (
                <div className="flex flex-wrap items-center gap-2">
                  <input readOnly className={`${INPUT} h-9 flex-1 text-xs`} dir="ltr" value={urlOf(l)} onFocus={(e) => e.currentTarget.select()} />
                  <Button size="sm" variant="outline" onClick={() => void copy(l)}>
                    {copied === l.id ? "انتسخ" : "انسخ الرابط"}
                  </Button>
                  <a
                    className="inline-flex h-9 items-center border px-3 text-xs hover:bg-secondary"
                    target="_blank"
                    rel="noopener"
                    href={`https://wa.me/${phoneDigits}?text=${encodeURIComponent(messageOf(l))}`}
                  >
                    واتساب
                  </a>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void cancel(l)}>
                    إلغاء
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
