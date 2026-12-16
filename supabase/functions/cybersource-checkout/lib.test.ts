// Run: pnpm test:functions
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";

import {
  amountToCents,
  centsToAmount,
  clientLibraryOf,
  digestHeader,
  judgeTransaction,
  signedHeaders,
  transactionIdOf,
} from "./lib.ts";

const keys = {
  merchantId: "blom_test",
  keyId: "08c94330-f618-42a3-b09d-e1e43be5efda",
  sharedSecret: Buffer.from("a-test-secret-not-a-real-one").toString("base64"),
  host: "apitest.cybersource.com",
};
const date = "Thu, 18 Jul 2019 00:18:03 GMT";
const jwt = (payload: unknown) => `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

test("digest is SHA-256 of the exact body", async () => {
  const body = '{"a":1}';
  assert.equal(await digestHeader(body), `SHA-256=${createHash("sha256").update(body).digest("base64")}`);
});

test("POST signature covers host, date, request-target, digest, merchant id", async () => {
  const body = '{"clientReferenceInformation":{"code":"BACH-12"}}';
  const h = await signedHeaders(keys, "POST", "/uc/v1/sessions", body, date);
  const digest = `SHA-256=${createHash("sha256").update(body).digest("base64")}`;
  const signing = [
    "host: apitest.cybersource.com",
    `date: ${date}`,
    "request-target: post /uc/v1/sessions",
    `digest: ${digest}`,
    "v-c-merchant-id: blom_test",
  ].join("\n");
  const sig = createHmac("sha256", Buffer.from(keys.sharedSecret, "base64")).update(signing).digest("base64");
  assert.equal(
    h.signature,
    `keyid="${keys.keyId}", algorithm="HmacSHA256", headers="host date request-target digest v-c-merchant-id", signature="${sig}"`,
  );
  assert.equal(h.digest, digest);
  assert.equal(h["v-c-merchant-id"], "blom_test");
});

test("GET signature has no digest", async () => {
  const h = await signedHeaders(keys, "GET", "/tss/v2/transactions/6000000000000000000001", null, date);
  const signing = [
    "host: apitest.cybersource.com",
    `date: ${date}`,
    "request-target: get /tss/v2/transactions/6000000000000000000001",
    "v-c-merchant-id: blom_test",
  ].join("\n");
  const sig = createHmac("sha256", Buffer.from(keys.sharedSecret, "base64")).update(signing).digest("base64");
  assert.ok(h.signature.includes('headers="host date request-target v-c-merchant-id"'));
  assert.ok(h.signature.endsWith(`signature="${sig}"`));
  assert.equal(h.digest, undefined);
});

test("money stays in integer cents", () => {
  assert.equal(centsToAmount(2100), "21.00");
  assert.equal(centsToAmount(5), "0.05");
  assert.equal(centsToAmount(12345), "123.45");
  assert.throws(() => centsToAmount(10.5));
  assert.equal(amountToCents("21.00"), 2100);
  assert.equal(amountToCents("21.5"), 2150);
  assert.equal(amountToCents("21"), 2100);
  assert.equal(amountToCents("19.99"), 1999);
  assert.equal(amountToCents("21.001"), null);
  assert.equal(amountToCents("abc"), null);
  assert.equal(amountToCents(undefined), null);
});

test("client library is only accepted from Cybersource over https", () => {
  const ctx = (clientLibrary: string) => jwt({ ctx: [{ data: { clientLibrary, clientLibraryIntegrity: "sha256-x" } }] });
  assert.deepEqual(clientLibraryOf(ctx("https://testup.cybersource.com/uc/v1/assets/1.0.0/SecureAcceptance.js")), {
    src: "https://testup.cybersource.com/uc/v1/assets/1.0.0/SecureAcceptance.js",
    integrity: "sha256-x",
  });
  assert.equal(clientLibraryOf(ctx("https://evil.example/cybersource.com/x.js")), null);
  assert.equal(clientLibraryOf(ctx("https://notcybersource.com/x.js")), null);
  assert.equal(clientLibraryOf(ctx("http://up.cybersource.com/x.js")), null);
  assert.equal(clientLibraryOf("garbage"), null);
});

test("transaction id is read from a result JWT or a bare id", () => {
  assert.equal(transactionIdOf(jwt({ id: "7654321098765432109876", status: "AUTHORIZED" })), "7654321098765432109876");
  assert.equal(transactionIdOf("7654321098765432109876"), "7654321098765432109876");
  assert.equal(transactionIdOf(jwt({ id: "../../etc" })), null);
  assert.equal(transactionIdOf("nonsense"), null);
});

const want = { reference: "BACH-12", cents: 2100, currency: "USD" };
const tx = (over: Record<string, unknown> = {}) => ({
  clientReferenceInformation: { code: "BACH-12" },
  orderInformation: { amountDetails: { totalAmount: "21.00", currency: "USD" } },
  applicationInformation: {
    reasonCode: 100,
    applications: [
      { name: "ics_auth", reasonCode: "100" },
      { name: "ics_bill", reasonCode: "100" },
    ],
  },
  ...over,
});

test("a captured sale for the right order and amount is paid", () => {
  assert.deepEqual(judgeTransaction(tx(), want), { paid: true });
});

test("another order's payment, or another amount, never pays this order", () => {
  assert.equal(judgeTransaction(tx({ clientReferenceInformation: { code: "BACH-13" } }), want).paid, false);
  const cheap = judgeTransaction(tx({ orderInformation: { amountDetails: { totalAmount: "1.00", currency: "USD" } } }), want);
  assert.deepEqual([cheap.paid, !cheap.paid && cheap.reason], [false, "mismatch"]);
  const lbp = judgeTransaction(tx({ orderInformation: { amountDetails: { totalAmount: "21.00", currency: "LBP" } } }), want);
  assert.equal(!lbp.paid && lbp.reason, "mismatch");
});

test("a declined authorisation is declined", () => {
  const v = judgeTransaction(
    tx({ applicationInformation: { reasonCode: 203, applications: [{ name: "ics_auth", reasonCode: "203" }] } }),
    want,
  );
  assert.equal(!v.paid && v.reason, "declined");
});

test("authorised but not captured, or unreadable, goes to a person", () => {
  const authOnly = judgeTransaction(
    tx({ applicationInformation: { reasonCode: 100, applications: [{ name: "ics_auth", reasonCode: "100" }] } }),
    want,
  );
  assert.equal(!authOnly.paid && authOnly.reason, "unclear");
  const blank = judgeTransaction(tx({ applicationInformation: {} }), want);
  assert.equal(!blank.paid && blank.reason, "unclear");
});
