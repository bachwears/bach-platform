// BLOM Bank card payments — Cybersource Unified Checkout (§9 adapter).
// Dormant until CYBERSOURCE_MERCHANT_ID / _KEY_ID / _SHARED_SECRET exist;
// activation is those secrets + the MGMT toggle, no code change.
//
//   { action: "session", order_id, origin } → a Unified Checkout session for
//       that pending order: the widget takes the card, runs 3-D Secure and the
//       sale itself (completeMandate), then hands the browser a result.
//   { action: "confirm", order_id, result? } → the browser's result is never
//       trusted: the transaction is read back from Cybersource, matched to the
//       order (reference, amount, currency) and only then recorded as paid.
//
// CYBERSOURCE_ENV = "production" switches from the test host to the live one.
import { createClient } from "jsr:@supabase/supabase-js@2";

import {
  centsToAmount,
  clientLibraryOf,
  type CyberKeys,
  judgeTransaction,
  signedHeaders,
  transactionIdOf,
} from "./lib.ts";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });

const ORIGIN_OK = /^https?:\/\/(localhost(:\d+)?|127\.0\.0\.1(:\d+)?|([a-z0-9-]+\.)?bachwears\.com)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function keys(): CyberKeys | null {
  const merchantId = Deno.env.get("CYBERSOURCE_MERCHANT_ID");
  const keyId = Deno.env.get("CYBERSOURCE_KEY_ID");
  const sharedSecret = Deno.env.get("CYBERSOURCE_SHARED_SECRET");
  if (!merchantId || !keyId || !sharedSecret) return null;
  const live = Deno.env.get("CYBERSOURCE_ENV") === "production";
  return { merchantId, keyId, sharedSecret, host: live ? "api.cybersource.com" : "apitest.cybersource.com" };
}

async function call(k: CyberKeys, method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
  const text = body === undefined ? null : JSON.stringify(body);
  const headers = await signedHeaders(k, method, path, text);
  return fetch(`https://${k.host}${path}`, { method, headers, body: text ?? undefined });
}

const referenceOf = (orderNumber: number | string) => `BACH-${orderNumber}`;

/** Something a person must look at lands in MGMT → Errors (and the admin's inbox). */
async function flag(message: string, context: Record<string, unknown>) {
  console.error(message, context);
  await supabase.rpc("log_app_error", { p_app: "server", p_kind: "server", p_message: message, p_context: context });
}

interface Order {
  id: string;
  number: number;
  status: string;
  payment_method: string;
  total_usd_cents: number;
  ship_name: string | null;
  ship_phone: string | null;
  ship_city: string | null;
  ship_address: string | null;
  customers: { email: string | null } | null;
}

async function loadOrder(id: string): Promise<Order | null> {
  const { data } = await supabase
    .from("orders")
    .select("id, number, status, payment_method, total_usd_cents, ship_name, ship_phone, ship_city, ship_address, customers(email)")
    .eq("id", id)
    .maybeSingle();
  return (data as unknown as Order | null) ?? null;
}

async function alreadyPaid(orderId: string): Promise<boolean> {
  const { data } = await supabase.from("order_payments").select("id").eq("order_id", orderId).limit(1);
  return !!data?.length;
}

async function session(k: CyberKeys, order: Order, origin: string, classic: boolean): Promise<Response> {
  if (order.status !== "pending") return json({ error: "order not payable" }, 400);
  if (await alreadyPaid(order.id)) return json({ paid: true, number: order.number });

  const [first, ...rest] = (order.ship_name ?? "").trim().split(/\s+/);
  const email = order.customers?.email ?? null;
  const billTo: Record<string, string> = { country: "LB" };
  if (first) billTo.firstName = first;
  if (rest.length) billTo.lastName = rest.join(" ");
  if (order.ship_address) billTo.address1 = order.ship_address.slice(0, 60);
  if (order.ship_city) billTo.locality = order.ship_city.slice(0, 50);
  if (order.ship_phone) billTo.phoneNumber = order.ship_phone;
  if (email) billTo.email = email;

  // With every billing detail already on the order the shopper types the card
  // and nothing else. Anything missing, or a retry ("classic"), keeps the
  // gateway's own billing form.
  const billingKnown = !!(billTo.firstName && billTo.lastName && billTo.address1 && billTo.locality && billTo.email);
  const direct = billingKnown && !classic;

  const types = (Deno.env.get("CYBERSOURCE_PAYMENT_TYPES") ?? "PANENTRY")
    .split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);

  const res = await call(k, "POST", "/uc/v1/sessions", {
    targetOrigins: [origin],
    country: "LB",
    locale: "en_US",
    allowedCardNetworks: ["VISA", "MASTERCARD"],
    allowedPaymentTypes: types,
    captureMandate: {
      billingType: direct ? "NONE" : "FULL",
      requestEmail: !email,
      requestPhone: false,
      requestShipping: false,
      showAcceptedNetworkIcons: true,
    },
    // the widget authenticates (3-D Secure) and takes the payment in one go
    completeMandate: { type: "CAPTURE", decisionManager: false, consumerAuthentication: "3DS" },
    data: {
      orderInformation: {
        amountDetails: { totalAmount: centsToAmount(order.total_usd_cents), currency: "USD" },
        billTo,
      },
      clientReferenceInformation: { code: referenceOf(order.number) },
    },
  });
  const body = await res.text();
  if (!res.ok) {
    await flag("Card gateway refused to open a payment session", { order: order.number, http: res.status, body: body.slice(0, 600) });
    return json({ error: "gateway error" }, 502);
  }
  const jwt = body.trim();
  const lib = clientLibraryOf(jwt);
  if (!lib) {
    await flag("Card gateway session has no usable client library", { order: order.number });
    return json({ error: "gateway error" }, 502);
  }
  return json({
    session: jwt,
    direct,
    library: lib.src,
    integrity: lib.integrity,
    number: order.number,
    total_usd_cents: order.total_usd_cents,
  });
}

/** Transaction detail; it can 404 for a few seconds after the sale. */
async function fetchTransaction(k: CyberKeys, id: string): Promise<Record<string, unknown> | null> {
  for (let i = 0; i < 5; i++) {
    const res = await call(k, "GET", `/tss/v2/transactions/${id}`);
    if (res.ok) return await res.json();
    await res.body?.cancel();
    if (res.status !== 404) return null;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

/** Recent transactions carrying this order's reference (result lost in the browser). */
async function searchByReference(k: CyberKeys, reference: string): Promise<string[]> {
  const res = await call(k, "POST", "/tss/v2/searches", {
    save: false,
    timezone: "Asia/Beirut",
    query: `clientReferenceInformation.code:${reference} AND submitTimeUtc:[NOW/DAY-2DAYS TO NOW/DAY+1DAY}`,
    offset: 0,
    limit: 20,
    sort: "submitTimeUtc:desc",
  });
  if (!res.ok) {
    await res.body?.cancel();
    return [];
  }
  const data = await res.json();
  const list = data?._embedded?.transactionSummaries;
  return Array.isArray(list) ? list.map((x: { id?: unknown }) => String(x.id ?? "")).filter((s) => /^\d{10,32}$/.test(s)) : [];
}

async function confirm(k: CyberKeys, order: Order, result: string | undefined): Promise<Response> {
  if (await alreadyPaid(order.id)) return json({ paid: true, number: order.number });
  if (order.status !== "pending") return json({ error: "order not payable" }, 400);

  const reference = referenceOf(order.number);
  const want = { reference, cents: order.total_usd_cents, currency: "USD" };
  const named = result ? transactionIdOf(result) : null;
  const ids = named ? [named] : await searchByReference(k, reference);

  let unclear: { id: string; detail: string } | null = null;
  let declined = false;
  for (const id of ids) {
    const tx = await fetchTransaction(k, id);
    if (!tx) continue;
    const verdict = judgeTransaction(tx, want);
    if (verdict.paid) {
      const { error } = await supabase.from("order_payments").insert({
        order_id: order.id,
        method: "cybersource",
        currency: "USD",
        amount_minor: order.total_usd_cents,
        usd_equiv_cents: order.total_usd_cents,
        gateway_ref: id,
      });
      // 23505 = this transaction is already recorded (a second tab, a retry)
      if (error && error.code !== "23505") {
        await flag("Card payment taken but not recorded", { order: order.number, transaction: id, db: error.message });
        return json({ error: "could not record payment" }, 500);
      }
      await supabase
        .from("orders")
        .update({ status: "confirmed", updated_at: new Date().toISOString() })
        .eq("id", order.id)
        .eq("status", "pending");
      return json({ paid: true, number: order.number });
    }
    if (verdict.reason === "unclear") unclear = { id, detail: verdict.detail };
    if (verdict.reason === "declined") declined = true;
    if (verdict.reason === "mismatch" && named) {
      await flag("Card payment result does not match its order", { order: order.number, transaction: id, detail: verdict.detail });
    }
  }
  if (unclear) {
    // matches the order but the outcome can't be read: don't lose a real payment
    await flag("Card payment needs a manual check in the BLOM Business Center", {
      order: order.number,
      transaction: unclear.id,
      detail: unclear.detail,
    });
    return json({ paid: false, review: true, number: order.number });
  }
  return json({ paid: false, declined, number: order.number });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const k = keys();
  if (!k) return json({ error: "card payments not configured" }, 503);

  let body: { action?: string; order_id?: string; origin?: string; result?: string; classic?: boolean };
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad request" }, 400);
  }
  if (!body.order_id || !UUID.test(body.order_id)) return json({ error: "bad request" }, 400);

  const order = await loadOrder(body.order_id);
  if (!order || order.payment_method !== "cybersource") return json({ error: "order not payable" }, 400);

  try {
    if (body.action === "session") {
      const origin = (body.origin ?? "").replace(/\/$/, "");
      if (!ORIGIN_OK.test(origin)) return json({ error: "bad origin" }, 400);
      return await session(k, order, origin, body.classic === true);
    }
    if (body.action === "confirm") {
      const result = typeof body.result === "string" && body.result.length < 20000 ? body.result : undefined;
      return await confirm(k, order, result);
    }
  } catch (e) {
    await flag("Card gateway call failed", { order: order.number, action: body.action, error: String(e).slice(0, 300) });
    return json({ error: "gateway error" }, 502);
  }
  return json({ error: "bad request" }, 400);
});
