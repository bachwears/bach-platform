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
// A payment link (MGMT → روابط الدفع) goes through the same two actions with
// { request: <token> } in place of order_id: the amount is the one the shop
// set, and a paid link is recorded on its order when it has one.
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

const LIVE = Deno.env.get("CYBERSOURCE_ENV") === "production";
// the live gateway only ever serves the shop's own https site
const ORIGIN_OK = LIVE
  ? /^https:\/\/(www\.)?bachwears\.com$/
  : /^https?:\/\/(localhost(:\d+)?|127\.0\.0\.1(:\d+)?|([a-z0-9-]+\.)?bachwears\.com)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function keys(): CyberKeys | null {
  const merchantId = Deno.env.get("CYBERSOURCE_MERCHANT_ID");
  const keyId = Deno.env.get("CYBERSOURCE_KEY_ID");
  const sharedSecret = Deno.env.get("CYBERSOURCE_SHARED_SECRET");
  if (!merchantId || !keyId || !sharedSecret) return null;
  return { merchantId, keyId, sharedSecret, host: LIVE ? "api.cybersource.com" : "apitest.cybersource.com" };
}

async function call(k: CyberKeys, method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
  const text = body === undefined ? null : JSON.stringify(body);
  const headers = await signedHeaders(k, method, path, text);
  return fetch(`https://${k.host}${path}`, { method, headers, body: text ?? undefined });
}

const referenceOf = (orderNumber: number | string) => `BACH-${orderNumber}`;
const TOKEN = /^[0-9a-f]{64}$/;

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

/**
 * Every session and confirm is counted per payment, so one order or link
 * can't be used to hammer the gateway. True = over the limit.
 */
async function throttled(ref: string, kind: "session" | "confirm"): Promise<boolean> {
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await supabase
    .from("payment_attempts")
    .select("id", { count: "exact", head: true })
    .eq("ref", ref)
    .eq("kind", kind)
    .gte("at", since);
  if ((count ?? 0) >= (kind === "session" ? 20 : 40)) return true;
  await supabase.from("payment_attempts").insert({ ref, kind });
  return false;
}

async function cardEnabled(): Promise<boolean> {
  const { data } = await supabase.from("payment_methods").select("is_enabled").eq("kind", "cybersource").maybeSingle();
  return data?.is_enabled === true;
}

const ORDER_COLUMNS = "id, number, status, payment_method, total_usd_cents, ship_name, ship_phone, ship_city, ship_address, customers(email)";
const REQUEST_COLUMNS = "id, number, status, expires_at, amount_usd_cents, reason, order_id, customer_name, customer_phone";

async function loadOrder(id: string): Promise<Order | null> {
  const { data } = await supabase
    .from("orders")
    .select(ORDER_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  return (data as unknown as Order | null) ?? null;
}

async function alreadyPaid(orderId: string): Promise<boolean> {
  const { data } = await supabase.from("order_payments").select("id").eq("order_id", orderId).limit(1);
  return !!data?.length;
}

interface PayRequest {
  id: string;
  number: number;
  status: string;
  expires_at: string;
  amount_usd_cents: number;
  reason: string;
  order_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
}

async function loadRequest(token: string): Promise<PayRequest | null> {
  const { data } = await supabase
    .from("payment_requests")
    .select(REQUEST_COLUMNS)
    .eq("token", token)
    .maybeSingle();
  return (data as PayRequest | null) ?? null;
}

/** What is being paid: an order's total, or a payment link's amount. */
interface Payable {
  /** shown to the shopper and used in MGMT → Errors */
  label: Record<string, unknown>;
  reference: string;
  cents: number;
  billTo: Record<string, string>;
  /** extra fields for the browser */
  public: Record<string, unknown>;
  /** null = can be paid now; "paid" = already settled; "closed" = not payable */
  state(): Promise<"open" | "paid" | "closed">;
  /** record a verified payment; returns an error message or null */
  record(transactionId: string): Promise<string | null>;
  /** gateway transactions already recorded for it */
  recorded(): Promise<string[]>;
}

function billToOf(name: string | null, phone: string | null, city: string | null, address: string | null, email: string | null) {
  const [first, ...rest] = (name ?? "").trim().split(/\s+/);
  const billTo: Record<string, string> = { country: "LB" };
  if (first) billTo.firstName = first;
  if (rest.length) billTo.lastName = rest.join(" ");
  if (address) billTo.address1 = address.slice(0, 60);
  if (city) billTo.locality = city.slice(0, 50);
  if (phone) billTo.phoneNumber = phone;
  if (email) billTo.email = email;
  return billTo;
}

function orderPayable(order: Order): Payable {
  return {
    label: { order: order.number },
    reference: referenceOf(order.number),
    cents: order.total_usd_cents,
    billTo: billToOf(order.ship_name, order.ship_phone, order.ship_city, order.ship_address, order.customers?.email ?? null),
    public: { number: order.number, total_usd_cents: order.total_usd_cents },
    async state() {
      if (await alreadyPaid(order.id)) return "paid";
      return order.status === "pending" ? "open" : "closed";
    },
    async record(id) {
      const { error } = await supabase.from("order_payments").insert({
        order_id: order.id,
        method: "cybersource",
        currency: "USD",
        amount_minor: order.total_usd_cents,
        usd_equiv_cents: order.total_usd_cents,
        gateway_ref: id,
      });
      // 23505 = this transaction is already recorded (a second tab, a retry)
      if (error && error.code !== "23505") return error.message;
      const { data: moved } = await supabase
        .from("orders")
        .update({ status: "confirmed", updated_at: new Date().toISOString() })
        .eq("id", order.id)
        .eq("status", "pending")
        .select("id");
      if (!moved?.length) {
        // paid, but the order left "pending" meanwhile (e.g. auto-cancelled)
        const { data: now } = await supabase.from("orders").select("status").eq("id", order.id).maybeSingle();
        if (now?.status === "cancelled") {
          await flag("Card payment received for a cancelled order — restore the order or refund in BLOM", { order: order.number, transaction: id });
        }
      }
      return null;
    },
    async recorded() {
      const { data } = await supabase.from("order_payments").select("gateway_ref").eq("order_id", order.id).eq("method", "cybersource");
      return (data ?? []).map((x: { gateway_ref?: unknown }) => String(x.gateway_ref ?? "")).filter(Boolean);
    },
  };
}

function requestPayable(r: PayRequest): Payable {
  return {
    label: { payment_link: r.number },
    reference: `BACH-PL${r.number}`,
    cents: r.amount_usd_cents,
    // only what the shop typed for this link; the widget asks for the rest
    billTo: billToOf(r.customer_name, r.customer_phone, null, null, null),
    public: { number: r.number, total_usd_cents: r.amount_usd_cents, reason: r.reason, link: true },
    // deno-lint-ignore require-await
    async state() {
      if (r.status === "paid") return "paid";
      return r.status === "open" && new Date(r.expires_at).getTime() > Date.now() ? "open" : "closed";
    },
    async record(id) {
      const { data, error } = await supabase
        .from("payment_requests")
        .update({ status: "paid", paid_at: new Date().toISOString(), gateway_ref: id })
        .eq("id", r.id)
        .eq("status", "open")
        .select("id");
      if (error && error.code !== "23505") return error.message;
      // nothing claimed: another tab recorded it a moment ago
      if (!data?.length) return null;
      if (r.order_id) {
        const { error: e2 } = await supabase.from("order_payments").insert({
          order_id: r.order_id,
          method: "cybersource",
          currency: "USD",
          amount_minor: r.amount_usd_cents,
          usd_equiv_cents: r.amount_usd_cents,
          gateway_ref: id,
        });
        if (e2 && e2.code !== "23505") return e2.message;
      }
      return null;
    },
    async recorded() {
      const { data } = await supabase.from("payment_requests").select("gateway_ref").eq("id", r.id).maybeSingle();
      return data?.gateway_ref ? [String(data.gateway_ref)] : [];
    },
  };
}

async function session(k: CyberKeys, pay: Payable, origin: string, classic: boolean): Promise<Response> {
  const state = await pay.state();
  if (state === "paid") return json({ paid: true, ...pay.public });
  if (state === "closed") return json({ error: "order not payable" }, 400);
  if (!(await cardEnabled())) return json({ error: "card payments are off" }, 400);
  if (await throttled(pay.reference, "session")) return json({ error: "too many attempts" }, 429);

  const billTo = pay.billTo;
  const email = billTo.email ?? null;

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
        amountDetails: { totalAmount: centsToAmount(pay.cents), currency: "USD" },
        billTo,
      },
      clientReferenceInformation: { code: pay.reference },
    },
  });
  const body = await res.text();
  if (!res.ok) {
    await flag("Card gateway refused to open a payment session", { ...pay.label, http: res.status, body: body.slice(0, 600) });
    return json({ error: "gateway error" }, 502);
  }
  const jwt = body.trim();
  const lib = clientLibraryOf(jwt);
  // no script without its integrity hash: the browser must be able to pin it
  if (!lib || !lib.integrity) {
    await flag("Card gateway session has no usable client library", pay.label);
    return json({ error: "gateway error" }, 502);
  }
  return json({ session: jwt, direct, library: lib.src, integrity: lib.integrity, ...pay.public });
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

async function confirm(k: CyberKeys, pay: Payable, result: string | undefined): Promise<Response> {
  const state = await pay.state();
  const named = result ? transactionIdOf(result) : null;
  if (state !== "open") {
    // Already settled or closed, yet the browser reports a transaction we
    // have not recorded: money may have been taken twice, or after a cancel.
    if (named && !(await pay.recorded()).includes(named) && !(await throttled(pay.reference, "confirm"))) {
      const tx = await fetchTransaction(k, named);
      if (tx && judgeTransaction(tx, { reference: pay.reference, cents: pay.cents, currency: "USD" }).paid) {
        await flag("Extra card payment received — refund it in the BLOM Business Center", { ...pay.label, transaction: named, state });
      }
    }
    return state === "paid" ? json({ paid: true, ...pay.public }) : json({ error: "order not payable" }, 400);
  }
  if (await throttled(pay.reference, "confirm")) return json({ error: "too many attempts" }, 429);

  const want = { reference: pay.reference, cents: pay.cents, currency: "USD" };
  const ids = named ? [named] : await searchByReference(k, pay.reference);

  let unclear: { id: string; detail: string } | null = null;
  let declined = false;
  for (const id of ids) {
    const tx = await fetchTransaction(k, id);
    if (!tx) continue;
    const verdict = judgeTransaction(tx, want);
    if (verdict.paid) {
      const failed = await pay.record(id);
      if (failed) {
        await flag("Card payment taken but not recorded", { ...pay.label, transaction: id, db: failed });
        return json({ error: "could not record payment" }, 500);
      }
      return json({ paid: true, ...pay.public });
    }
    if (verdict.reason === "unclear") unclear = { id, detail: verdict.detail };
    if (verdict.reason === "declined") declined = true;
    if (verdict.reason === "mismatch" && named) {
      await flag("Card payment result does not match what was asked", { ...pay.label, transaction: id, detail: verdict.detail });
    }
  }
  if (unclear) {
    // matches the amount asked but the outcome can't be read: don't lose a real payment
    await flag("Card payment needs a manual check in the BLOM Business Center", {
      ...pay.label,
      transaction: unclear.id,
      detail: unclear.detail,
    });
    return json({ paid: false, review: true, ...pay.public });
  }
  return json({ paid: false, declined, ...pay.public });
}

/**
 * Payments whose browser never came back (tab closed after 3-D Secure): every
 * payment with a session opened 3 to 120 minutes ago and still unpaid is
 * looked up at the bank. Runs from the database's scheduler.
 */
async function reconcile(k: CyberKeys): Promise<Response> {
  const now = Date.now();
  // one run at a time, at most every five minutes, whoever calls
  const { count } = await supabase
    .from("payment_attempts")
    .select("id", { count: "exact", head: true })
    .eq("kind", "reconcile")
    .gte("at", new Date(now - 300_000).toISOString());
  if ((count ?? 0) > 0) return json({ skipped: true });
  await supabase.from("payment_attempts").insert({ ref: "all", kind: "reconcile" });
  await supabase.from("payment_attempts").delete().lt("at", new Date(now - 3 * 86400_000).toISOString());

  const { data } = await supabase
    .from("payment_attempts")
    .select("ref")
    .eq("kind", "session")
    .gte("at", new Date(now - 7200_000).toISOString())
    .lte("at", new Date(now - 180_000).toISOString())
    .limit(400);
  const refs: string[] = [...new Set<string>((data ?? []).map((x: { ref: unknown }) => String(x.ref)))].slice(0, 20);
  let settled = 0;
  for (const ref of refs) {
    let pay: Payable | null = null;
    const link = /^BACH-PL(\d+)$/.exec(ref);
    const ord = /^BACH-(\d+)$/.exec(ref);
    if (link) {
      const { data: r } = await supabase.from("payment_requests").select(REQUEST_COLUMNS).eq("number", Number(link[1])).maybeSingle();
      if (r) pay = requestPayable(r as PayRequest);
    } else if (ord) {
      const { data: o } = await supabase.from("orders").select(ORDER_COLUMNS).eq("number", Number(ord[1])).maybeSingle();
      if (o && (o as unknown as Order).payment_method === "cybersource") pay = orderPayable(o as unknown as Order);
    }
    if (!pay || (await pay.state()) !== "open") continue;
    for (const id of await searchByReference(k, pay.reference)) {
      const tx = await fetchTransaction(k, id);
      if (!tx || !judgeTransaction(tx, { reference: pay.reference, cents: pay.cents, currency: "USD" }).paid) continue;
      const failed = await pay.record(id);
      if (failed) await flag("Card payment taken but not recorded", { ...pay.label, transaction: id, db: failed });
      else settled++;
      break;
    }
  }
  return json({ checked: refs.length, settled });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const k = keys();
  if (!k) return json({ error: "card payments not configured" }, 503);

  let body: { action?: string; order_id?: string; request?: string; origin?: string; result?: string; classic?: boolean };
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad request" }, 400);
  }

  if (body.action === "reconcile") {
    try {
      return await reconcile(k);
    } catch (e) {
      await flag("Card payment reconcile failed", { error: String(e).slice(0, 300) });
      return json({ error: "gateway error" }, 502);
    }
  }

  let pay: Payable;
  if (typeof body.request === "string") {
    if (!TOKEN.test(body.request)) return json({ error: "bad request" }, 400);
    const r = await loadRequest(body.request);
    if (!r) return json({ error: "order not payable" }, 400);
    pay = requestPayable(r);
  } else {
    if (!body.order_id || !UUID.test(body.order_id)) return json({ error: "bad request" }, 400);
    const order = await loadOrder(body.order_id);
    if (!order || order.payment_method !== "cybersource") return json({ error: "order not payable" }, 400);
    pay = orderPayable(order);
  }

  try {
    if (body.action === "session") {
      const origin = (body.origin ?? "").replace(/\/$/, "");
      if (!ORIGIN_OK.test(origin)) return json({ error: "bad origin" }, 400);
      return await session(k, pay, origin, body.classic === true);
    }
    if (body.action === "confirm") {
      const result = typeof body.result === "string" && body.result.length < 20000 ? body.result : undefined;
      return await confirm(k, pay, result);
    }
  } catch (e) {
    await flag("Card gateway call failed", { ...pay.label, action: body.action, error: String(e).slice(0, 300) });
    return json({ error: "gateway error" }, 502);
  }
  return json({ error: "bad request" }, 400);
});
