// Cybersource REST helpers — pure Web Crypto / string code, no Deno APIs, so
// the same file runs under the edge runtime and under `tsx --test`.

export interface CyberKeys {
  merchantId: string;
  keyId: string;
  /** base64 shared secret, as shown once in Key Management */
  sharedSecret: string;
  host: string;
}

const enc = new TextEncoder();

function b64(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** "SHA-256=" + base64(sha256(body)) — the Digest header of a signed POST. */
export async function digestHeader(body: string): Promise<string> {
  return `SHA-256=${b64(await crypto.subtle.digest("SHA-256", enc.encode(body)))}`;
}

/**
 * HTTP Signature headers (shared-secret flavour) for one request.
 * Signing string, in order: host, date, request-target, [digest], v-c-merchant-id.
 * `path` must be exactly what is requested, query string included.
 */
export async function signedHeaders(
  keys: CyberKeys,
  method: "GET" | "POST",
  path: string,
  body: string | null,
  date: string = new Date().toUTCString(),
): Promise<Record<string, string>> {
  const lines = [`host: ${keys.host}`, `date: ${date}`, `request-target: ${method.toLowerCase()} ${path}`];
  const names = ["host", "date", "request-target"];
  const headers: Record<string, string> = {
    "v-c-merchant-id": keys.merchantId,
    date,
    "v-c-date": date,
  };
  if (body !== null) {
    const digest = await digestHeader(body);
    lines.push(`digest: ${digest}`);
    names.push("digest");
    headers.digest = digest;
    headers["content-type"] = "application/json";
  }
  lines.push(`v-c-merchant-id: ${keys.merchantId}`);
  names.push("v-c-merchant-id");

  const key = await crypto.subtle.importKey(
    "raw",
    fromB64(keys.sharedSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = b64(await crypto.subtle.sign("HMAC", key, enc.encode(lines.join("\n"))));
  headers.signature = `keyid="${keys.keyId}", algorithm="HmacSHA256", headers="${names.join(" ")}", signature="${sig}"`;
  return headers;
}

/** Integer cents → "21.00". No floating point (§9). */
export function centsToAmount(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) throw new Error("bad amount");
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** "21", "21.5", "21.50" → integer cents; anything else → null. */
export function amountToCents(amount: unknown): number | null {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(amount ?? "").trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** Payload of a JWT, unverified — only ever used to read ids and URLs. */
export function jwtPayload(jwt: string): Record<string, unknown> | null {
  try {
    const part = jwt.split(".")[1];
    if (!part) return null;
    const pad = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const json = new TextDecoder().decode(fromB64(pad));
    const v = JSON.parse(json);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Where the capture context says the browser library lives. */
export function clientLibraryOf(sessionJwt: string): { src: string; integrity: string } | null {
  const p = jwtPayload(sessionJwt) as { ctx?: Array<{ data?: { clientLibrary?: string; clientLibraryIntegrity?: string } }> } | null;
  const d = p?.ctx?.[0]?.data;
  if (!d?.clientLibrary) return null;
  let host: string;
  try {
    const u = new URL(d.clientLibrary);
    if (u.protocol !== "https:") return null;
    host = u.hostname;
  } catch {
    return null;
  }
  // never load a payment script from anywhere but Cybersource
  if (host !== "cybersource.com" && !host.endsWith(".cybersource.com")) return null;
  return { src: d.clientLibrary, integrity: d.clientLibraryIntegrity ?? "" };
}

/** The gateway transaction id inside the browser's completion result. */
export function transactionIdOf(result: string): string | null {
  const raw = result.trim();
  // a bare id is accepted too (digits, as Cybersource request ids are)
  if (/^\d{10,32}$/.test(raw)) return raw;
  const p = jwtPayload(raw) as Record<string, any> | null;
  const id = p?.id ?? p?.content?.id ?? p?.data?.id ?? p?.details?.id;
  return typeof id === "string" && /^\d{10,32}$/.test(id) ? id : null;
}

export type Verdict =
  | { paid: true }
  | { paid: false; reason: "mismatch" | "declined" | "unclear"; detail: string };

/**
 * Judge a transaction-detail record (GET /tss/v2/transactions/{id}) against
 * the order it claims to pay. The browser is never trusted: reference,
 * currency and amount must all match, and the sale must have been accepted.
 *  - mismatch: belongs to another order or another amount — never record.
 *  - declined: the gateway refused it.
 *  - unclear:  matches the order but the outcome can't be read — a human looks.
 */
export function judgeTransaction(
  tx: Record<string, any>,
  want: { reference: string; cents: number; currency: string },
): Verdict {
  const ref = tx?.clientReferenceInformation?.code;
  if (ref !== want.reference) return { paid: false, reason: "mismatch", detail: `reference ${String(ref)}` };
  const amt = tx?.orderInformation?.amountDetails;
  const currency = String(amt?.currency ?? "").toUpperCase();
  const cents = amountToCents(amt?.totalAmount);
  if (currency !== want.currency || cents !== want.cents) {
    return { paid: false, reason: "mismatch", detail: `amount ${String(amt?.totalAmount)} ${currency}` };
  }

  const info = tx?.applicationInformation ?? {};
  const apps: Array<Record<string, any>> = Array.isArray(info.applications) ? info.applications : [];
  const ok = (a: Record<string, any> | undefined) => !!a && String(a.reasonCode) === "100";
  const auth = apps.find((a) => a.name === "ics_auth");
  const bill = apps.find((a) => a.name === "ics_bill");
  if (auth && !ok(auth)) return { paid: false, reason: "declined", detail: `auth ${String(auth.reasonCode)}` };
  if (bill && !ok(bill)) return { paid: false, reason: "declined", detail: `capture ${String(bill.reasonCode)}` };
  if (ok(auth) && ok(bill)) return { paid: true };

  const overall = String(info.reasonCode ?? "");
  if (overall && overall !== "100") return { paid: false, reason: "declined", detail: `reason ${overall}` };
  return { paid: false, reason: "unclear", detail: `apps ${apps.map((a) => `${a.name}:${a.reasonCode}`).join(",") || "none"}` };
}
