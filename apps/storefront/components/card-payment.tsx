"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { t } from "@bach/i18n";

import { CardMarks } from "./card-marks";
import { lhref, useLocale } from "../lib/locale-client";
import { track } from "../lib/track";

/** The slice of Cybersource's Unified Checkout browser library this page uses. */
interface Checkout {
  mount(target: { paymentSelection: string; paymentScreen: string }): Promise<string>;
  destroy(): void;
}
interface CardForm {
  mount(target: string): Promise<string>;
  destroy(): void;
}
interface UcClient {
  createCheckout(options?: { autoProcessing?: boolean }): Promise<Checkout>;
  /** the card form on its own, with no "pay with card" button to press first */
  createComponent?(type: "PANENTRY", options?: { autoProcessing?: boolean }): CardForm | Promise<CardForm>;
  destroy(): void;
}
declare global {
  interface Window {
    VAS?: { UnifiedCheckout(sessionJwt: string): Promise<UcClient> };
  }
}

type Phase = "loading" | "ready" | "confirming" | "declined" | "failed" | "review" | "paid";

const FN = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/cybersource-checkout`;

async function gateway(body: Record<string, unknown>) {
  try {
    const res = await fetch(FN, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(body),
    });
    return { ok: res.ok, data: (await res.json().catch(() => ({}))) as Record<string, any> };
  } catch {
    // offline or the gateway is unreachable: the page offers a retry
    return { ok: false, data: {} as Record<string, any> };
  }
}

function loadLibrary(src: string, integrity: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.integrity = integrity;
    s.crossOrigin = "anonymous";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("library failed to load"));
    document.head.appendChild(s);
  });
}

/**
 * Card payment for an order that was just placed. The card form is
 * Cybersource's own widget (BLOM Bank's gateway): card details and 3-D Secure
 * never touch BACH. Whatever the widget reports, the server checks the
 * payment with the bank before the order counts as paid.
 */
export function CardPayment({ orderId, request = "" }: { orderId: string; request?: string }) {
  const locale = useLocale();
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("loading");
  // a payment link (MGMT → روابط الدفع) pays a set amount instead of an order
  const isLink = !!request;
  const [order, setOrder] = useState<{ number: number; total: number; reason?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const live = useRef<{ checkout?: { destroy(): void }; client?: UcClient }>({});

  const done = useCallback(
    (n: number) => (isLink ? setPhase("paid") : router.replace(lhref(locale, `/confirmed?n=${n}&paid=1`))),
    [router, locale, isLink],
  );

  useEffect(() => {
    let cancelled = false;
    const cleanup = () => {
      try {
        live.current.checkout?.destroy();
        live.current.client?.destroy();
      } catch {
        /* already gone */
      }
      live.current = {};
    };

    async function run() {
      setPhase("loading");
      // First try: the card form opens straight away. A retry goes back to the
      // gateway's standard two-step form, the one proven with a real payment.
      const classic = attempt > 0;
      const what = isLink ? { request } : { order_id: orderId };
      const start = await gateway({ action: "session", ...what, origin: window.location.origin, classic });
      if (cancelled) return;
      if (start.data.number) setOrder({ number: start.data.number, total: start.data.total_usd_cents, reason: start.data.reason });
      if (start.data.paid) return done(start.data.number);
      if (!start.ok || !start.data.session || !start.data.integrity) return setPhase("failed");

      let result: string | undefined;
      let refused = false;
      try {
        await loadLibrary(start.data.library, start.data.integrity);
        if (cancelled || !window.VAS) return cancelled ? undefined : setPhase("failed");
        const client = await window.VAS.UnifiedCheckout(start.data.session);
        if (!classic && typeof client.createComponent === "function") {
          const form = await client.createComponent("PANENTRY", { autoProcessing: true });
          live.current = { client, checkout: form };
          if (cancelled) return cleanup();
          setPhase("ready");
          result = await form.mount("#card-pay-form");
        } else {
          const checkout = await client.createCheckout({ autoProcessing: true });
          live.current = { client, checkout };
          if (cancelled) return cleanup();
          setPhase("ready");
          result = await checkout.mount({ paymentSelection: "#card-pay-buttons", paymentScreen: "#card-pay-form" });
        }
      } catch (e) {
        // declined, 3-D Secure failed or the shopper closed the form; the
        // server still gets asked, in case the bank took the payment anyway
        refused = true;
        track("checkout_step", { source: "card_error", meta: { reason: String((e as { reason?: string })?.reason ?? "error").slice(0, 60) } });
      }
      if (cancelled) return;
      setPhase("confirming");
      cleanup();
      const check = await gateway({ action: "confirm", ...what, ...(result ? { result } : {}) });
      if (cancelled) return;
      if (check.data.paid) return done(check.data.number);
      if (check.data.review) return setPhase("review");
      setPhase(refused || check.data.declined ? "declined" : "failed");
    }

    if (orderId || request) void run();
    else setPhase("failed");
    return () => {
      cancelled = true;
      cleanup();
    };
  }, [orderId, request, isLink, attempt, done]);

  const busy = phase === "loading" || phase === "confirming";
  return (
    <div>
      <p className="type-meta text-muted-foreground">{t(locale, "sf.pay.eyebrow")}</p>
      <h1 className="type-display mt-4 text-4xl">{t(locale, "sf.pay.title")}</h1>
      {order ? (
        <p className="type-label mt-5 flex justify-between border-y py-4">
          <span>{isLink ? order.reason || t(locale, "sf.pay.linkTitle") : t(locale, "sf.pay.order", { n: String(order.number) })}</span>
          <span dir="ltr">${(order.total / 100).toFixed(2)}</span>
        </p>
      ) : null}

      <p className={`mt-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground ${phase === "paid" ? "hidden" : ""}`}>
        <CardMarks />
        <span>{t(locale, "sf.pay.accepted")}</span>
      </p>

      {busy ? (
        <div className="mt-8" role="status">
          <p className="text-sm text-muted-foreground">
            {t(locale, phase === "loading" ? "sf.pay.loading" : "sf.pay.confirming")}
          </p>
          {/* holds the form's place so the page doesn't jump when it arrives */}
          <div aria-hidden className="mt-6 space-y-4 motion-safe:animate-pulse">
            <div className="h-11 bg-secondary" />
            <div className="grid grid-cols-2 gap-4">
              <div className="h-11 bg-secondary" />
              <div className="h-11 bg-secondary" />
            </div>
            <div className="h-12 bg-secondary" />
          </div>
        </div>
      ) : null}

      {/* the widget draws into these; kept mounted while it is live */}
      <div className={phase === "ready" ? "mt-8" : "hidden"}>
        <div id="card-pay-buttons" />
        <div id="card-pay-form" className="mt-4 min-h-[280px]" />
        <p className="mt-6 text-xs text-muted-foreground">{t(locale, "sf.pay.secure")}</p>
      </div>

      {phase === "declined" || phase === "failed" ? (
        <div className="mt-8" role="alert">
          <p className="text-sm">{t(locale, phase === "declined" ? "sf.pay.declined" : isLink && !order ? "sf.pay.failedLink" : "sf.pay.failed")}</p>
          {isLink ? null : <p className="mt-2 text-xs text-muted-foreground">{t(locale, "sf.pay.held")}</p>}
          <button
            type="button"
            onClick={() => setAttempt((a) => a + 1)}
            className="type-label mt-6 inline-grid h-12 place-items-center bg-foreground px-10 text-background hover:opacity-90"
          >
            {t(locale, "sf.pay.retry")}
          </button>
        </div>
      ) : null}

      {phase === "paid" ? (
        <div className="mt-8" role="status">
          <p className="type-label">{t(locale, "sf.pay.linkPaid")}</p>
          <p className="mt-2 text-sm text-muted-foreground">{t(locale, "sf.pay.linkPaidBody")}</p>
          <Link href={lhref(locale, "/")} className="type-label mt-6 inline-block underline underline-offset-4 hover:opacity-60">
            {t(locale, "sf.confirmed.continue")}
          </Link>
        </div>
      ) : null}

      {phase === "review" ? (
        <div className="mt-8" role="status">
          <p className="text-sm">{t(locale, "sf.pay.review")}</p>
          {order && !isLink ? (
            <Link
              href={lhref(locale, `/track?n=${order.number}`)}
              className="type-label mt-6 inline-block underline underline-offset-4 hover:opacity-60"
            >
              {t(locale, "sf.confirmed.trackLink")}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
