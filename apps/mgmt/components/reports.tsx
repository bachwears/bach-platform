"use client";

import { useState } from "react";
import { supabaseBrowser } from "@bach/supabase/browser";
import { Button } from "@bach/ui/components/button";
import { Input } from "@bach/ui/components/input";
import { fetchAllPages } from "../lib/fetch-all";
import { addDays, beirutMidnightOf, beirutStamp, beirutYmd } from "../lib/time";
import { Icon } from "@bach/ui/components/icon";

function csvEscape(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const bom = "\uFEFF"; // Arabic-safe in Excel
  const body = [headers, ...rows].map((r) => r.map(csvEscape).join(",")).join("\r\n");
  const blob = new Blob([bom + body], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function usdNum(cents: number | null | undefined): string {
  return ((cents ?? 0) / 100).toFixed(2);
}

function defaultFrom(): string {
  return addDays(beirutYmd(), -30);
}

export function Reports() {
  const supabase = supabaseBrowser();
  const [from, setFrom] = useState(defaultFrom());
  const [to, setTo] = useState(beirutYmd());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  // Beirut calendar days, whatever timezone the browser is in.
  const range = () => ({
    fromIso: beirutMidnightOf(from).toISOString(),
    toIso: beirutMidnightOf(addDays(to, 1)).toISOString(),
  });

  async function run(key: string, fn: () => Promise<number>) {
    setBusy(key);
    setError("");
    setDone("");
    try {
      const n = await fn();
      setDone(`${key}: انصدّر ${n} سطر.`);
    } catch (e) {
      setError(`ما مشي التصدير: ${e instanceof Error ? e.message : String(e)}`);
    }
    setBusy("");
  }

  async function exportOrders(): Promise<number> {
    const { fromIso, toIso } = range();
    const { data, error: err } = await fetchAllPages((a, b) =>
      supabase
        .from("orders")
        .select("number, created_at, channel, status, payment_method, ship_name, ship_phone, ship_city, subtotal_usd_cents, discount_usd_cents, tva_usd_cents, total_usd_cents, lbp_per_usd, customers(full_name, phone)")
        .gte("created_at", fromIso)
        .lt("created_at", toIso)
        .order("created_at")
        .order("id")
        .range(a, b),
    );
    if (err) throw new Error(err.message);
    const rows = (data ?? []).map((o) => {
      const cust = o.customers as unknown as { full_name: string | null; phone: string | null } | null;
      return [
        o.number,
        beirutStamp(o.created_at),
        o.channel,
        o.status,
        o.payment_method,
        cust?.full_name ?? o.ship_name ?? "",
        cust?.phone ?? o.ship_phone ?? "",
        o.ship_city ?? "",
        usdNum(o.subtotal_usd_cents),
        usdNum(o.discount_usd_cents),
        usdNum(o.tva_usd_cents),
        usdNum(o.total_usd_cents),
        Number(o.lbp_per_usd),
        Math.round((o.total_usd_cents / 100) * Number(o.lbp_per_usd)),
      ];
    });
    downloadCsv(`bach-orders-${from}-to-${to}.csv`,
      ["Order", "Date", "Channel", "Status", "Payment", "Customer", "Phone", "City", "Subtotal USD", "Discount USD", "TVA USD", "Total USD", "Rate", "Total LBP"],
      rows);
    return rows.length;
  }

  async function exportItems(): Promise<number> {
    const { fromIso, toIso } = range();
    const { data, error: err } = await fetchAllPages((a, b) =>
      supabase
        .from("order_items")
        .select("sku, name_en, size, color_en, quantity, unit_price_usd_cents, line_total_usd_cents, orders!inner(number, created_at, channel, status)")
        .gte("orders.created_at", fromIso)
        .lt("orders.created_at", toIso)
        .order("id")
        .range(a, b),
    );
    if (err) throw new Error(err.message);
    const rows = (data ?? []).map((i) => {
      const o = i.orders as unknown as { number: number; created_at: string; channel: string; status: string };
      return [o.number, beirutYmd(o.created_at), o.channel, o.status, i.sku ?? "", i.name_en, i.size, i.color_en, i.quantity, usdNum(i.unit_price_usd_cents), usdNum(i.line_total_usd_cents)];
    });
    downloadCsv(`bach-order-items-${from}-to-${to}.csv`,
      ["Order", "Date", "Channel", "Status", "SKU", "Product", "Size", "Color", "Qty", "Unit USD", "Line USD"],
      rows);
    return rows.length;
  }

  async function exportDailyJournal(): Promise<number> {
    const { fromIso, toIso } = range();
    const [{ data: orders, error: e1 }, { data: pays, error: e2 }, { data: rets, error: e3 }] = await Promise.all([
      fetchAllPages((a, b) => supabase.from("orders").select("created_at, channel, status, subtotal_usd_cents, discount_usd_cents, tva_usd_cents, total_usd_cents").gte("created_at", fromIso).lt("created_at", toIso).neq("status", "cancelled").order("id").range(a, b)),
      fetchAllPages((a, b) => supabase.from("order_payments").select("currency, method, amount_minor, created_at").gte("created_at", fromIso).lt("created_at", toIso).order("id").range(a, b)),
      fetchAllPages((a, b) => supabase.from("order_returns").select("created_at, credit_usd_cents, order_return_payments(direction, currency, amount_minor)").gte("created_at", fromIso).lt("created_at", toIso).order("id").range(a, b)),
    ]);
    if (e1 || e2 || e3) throw new Error((e1 ?? e2 ?? e3)!.message);
    const days = new Map<string, { orders: number; gross: number; disc: number; tva: number; total: number; returns: number; cashUsd: number; cashLbp: number; codUsd: number; codLbp: number; cardUsd: number; outUsd: number; outLbp: number }>();
    const day = (iso: string) => beirutYmd(iso);
    const get = (k: string) => {
      if (!days.has(k)) days.set(k, { orders: 0, gross: 0, disc: 0, tva: 0, total: 0, returns: 0, cashUsd: 0, cashLbp: 0, codUsd: 0, codLbp: 0, cardUsd: 0, outUsd: 0, outLbp: 0 });
      return days.get(k)!;
    };
    for (const o of orders ?? []) {
      const d = get(day(o.created_at));
      d.orders++;
      d.gross += o.subtotal_usd_cents;
      d.disc += o.discount_usd_cents;
      d.tva += o.tva_usd_cents;
      d.total += o.total_usd_cents;
    }
    for (const p of pays ?? []) {
      // till cash and courier-collected cash are kept apart: only the first is in the drawer
      if (p.method !== "cash" && p.method !== "cod" && p.method !== "cybersource" && p.method !== "stripe") continue;
      const d = get(day(p.created_at));
      // card money goes to the bank, never the drawer: its own column
      if (p.method === "cybersource" || p.method === "stripe") {
        d.cardUsd += Number(p.amount_minor);
        continue;
      }
      if (p.method === "cod") {
        if (p.currency === "USD") d.codUsd += Number(p.amount_minor);
        else d.codLbp += Number(p.amount_minor);
        continue;
      }
      if (p.currency === "USD") d.cashUsd += Number(p.amount_minor);
      else d.cashLbp += Number(p.amount_minor);
    }
    for (const r of rets ?? []) {
      const d = get(day(r.created_at));
      // a return's credit comes off that day's sales
      d.returns += r.credit_usd_cents;
      for (const p of (r.order_return_payments ?? []) as Array<{ direction: string; currency: string; amount_minor: number }>) {
        if (p.direction !== "out") continue;
        if (p.currency === "USD") d.outUsd += Number(p.amount_minor);
        else d.outLbp += Number(p.amount_minor);
      }
    }
    const rows = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, d]) => [
      k, d.orders, usdNum(d.gross), usdNum(d.disc), usdNum(d.tva), usdNum(d.total), usdNum(d.returns), usdNum(d.total - d.returns),
      usdNum(d.cashUsd), d.cashLbp, usdNum(d.codUsd), d.codLbp, usdNum(d.cardUsd), usdNum(d.outUsd), d.outLbp,
      usdNum(d.cashUsd - d.outUsd), d.cashLbp - d.outLbp,
    ]);
    downloadCsv(`bach-daily-journal-${from}-to-${to}.csv`,
      ["Date", "Orders", "Gross USD", "Discounts USD", "TVA USD", "Sales USD", "Returns USD", "Net Sales USD", "Cash In USD", "Cash In LBP", "COD Collected USD", "COD Collected LBP", "Card Collected USD", "Refunds Out USD", "Refunds Out LBP", "Net Cash USD", "Net Cash LBP"],
      rows);
    return rows.length;
  }

  async function exportInventory(): Promise<number> {
    // paged: the API returns at most 1000 rows per request
    const data: Array<Record<string, unknown>> = [];
    for (let from = 0; ; from += 1000) {
      const { data: page, error: err } = await supabase
        .from("product_variants")
        .select("sku, barcode, size, color_en, is_active, products!inner(name_en, status, price_usd_cents, sale_price_usd_cents, cost_usd_cents, categories(name_en)), inventory_levels(quantity, reserved, reorder_threshold)")
        .order("sku")
        .range(from, from + 999);
      if (err) throw new Error(err.message);
      data.push(...((page ?? []) as Array<Record<string, unknown>>));
      if (!page || page.length < 1000) break;
    }
    const rows = (data ?? []).map((v) => {
      const p = v.products as unknown as { name_en: string; status: string; price_usd_cents: number; sale_price_usd_cents: number | null; cost_usd_cents: number | null; categories: { name_en: string } | null };
      const lvl = (v.inventory_levels as Array<{ quantity: number; reserved: number; reorder_threshold: number }>)[0];
      return [
        v.sku ?? "", v.barcode ?? "", p.name_en, p.categories?.name_en ?? "", v.size, v.color_en,
        p.status, v.is_active ? "yes" : "no",
        lvl?.quantity ?? 0, lvl?.reserved ?? 0, lvl?.reorder_threshold ?? 0,
        usdNum(p.cost_usd_cents), usdNum(p.price_usd_cents), p.sale_price_usd_cents != null ? usdNum(p.sale_price_usd_cents) : "",
      ];
    });
    downloadCsv(`bach-inventory-${beirutYmd()}.csv`,
      ["SKU", "Barcode", "Product", "Category", "Size", "Color", "Status", "Active", "Stock", "Reserved", "Min Qty", "Cost USD", "Price USD", "Sale USD"],
      rows);
    return rows.length;
  }

  async function exportCustomers(): Promise<number> {
    const { data, error: err } = await fetchAllPages((a, b) =>
      supabase
        .from("customers")
        .select("full_name, phone, email, birthday, marketing_consent, created_at, orders(total_usd_cents, status)")
        .order("created_at")
        .order("id")
        .range(a, b),
    );
    if (err) throw new Error(err.message);
    const rows = (data ?? []).map((c) => {
      const orders = (c.orders as Array<{ total_usd_cents: number; status: string }>) ?? [];
      const valid = orders.filter((o) => o.status !== "cancelled");
      return [
        c.full_name ?? "", c.phone ?? "", c.email ?? "", c.birthday ?? "",
        c.marketing_consent ? "yes" : "no", beirutYmd(c.created_at),
        valid.length, usdNum(valid.reduce((s, o) => s + o.total_usd_cents, 0)),
      ];
    });
    downloadCsv(`bach-customers-${beirutYmd()}.csv`,
      ["Name", "Phone", "Email", "Birthday", "Consent", "Since", "Orders", "Lifetime USD"],
      rows);
    return rows.length;
  }

  async function exportCloseouts(): Promise<number> {
    const { data, error: err } = await supabase
      .from("eod_closeouts")
      .select("business_date, orders_count, gross_usd_cents, discounts_usd_cents, tva_usd_cents, expected_usd_cents, expected_lbp, counted_usd_cents, counted_lbp, note, profiles(full_name)")
      // business_date is already a Beirut calendar date
      .gte("business_date", from)
      .lte("business_date", to)
      .order("business_date");
    if (err) throw new Error(err.message);
    const rows = (data ?? []).map((c) => [
      String(c.business_date).slice(0, 10), c.orders_count, usdNum(c.gross_usd_cents), usdNum(c.discounts_usd_cents), usdNum(c.tva_usd_cents),
      usdNum(Number(c.expected_usd_cents)), Number(c.expected_lbp),
      usdNum(Number(c.counted_usd_cents)), Number(c.counted_lbp),
      usdNum(Number(c.counted_usd_cents) - Number(c.expected_usd_cents)), Number(c.counted_lbp) - Number(c.expected_lbp),
      (c.profiles as unknown as { full_name: string } | null)?.full_name ?? "", c.note ?? "",
    ]);
    downloadCsv(`bach-eod-${from}-to-${to}.csv`,
      ["Date", "Orders", "Gross USD", "Discounts USD", "TVA USD", "Expected USD", "Expected LBP", "Counted USD", "Counted LBP", "Variance USD", "Variance LBP", "Closed By", "Note"],
      rows);
    return rows.length;
  }

  // Every card payment with the bank's own reference, to tick off against the
  // BLOM settlement statement: order payments and paid payment links.
  async function exportCardPayments(): Promise<number> {
    const { fromIso, toIso } = range();
    const [{ data: pays, error: e1 }, { data: reqs, error: e2 }] = await Promise.all([
      fetchAllPages((a, b) => supabase.from("order_payments").select("created_at, method, amount_minor, gateway_ref, orders(number, ship_name, status)").in("method", ["cybersource", "stripe"]).gte("created_at", fromIso).lt("created_at", toIso).order("id").range(a, b)),
      fetchAllPages((a, b) => supabase.from("payment_requests").select("number, paid_at, amount_usd_cents, reason, gateway_ref, customer_name, order_id").eq("status", "paid").gte("paid_at", fromIso).lt("paid_at", toIso).order("id").range(a, b)),
    ]);
    if (e1 || e2) throw new Error((e1 ?? e2)!.message);
    type Req = { number: number; paid_at: string; amount_usd_cents: number; reason: string; gateway_ref: string | null; customer_name: string | null; order_id: string | null };
    const byRef = new Map<string, Req>();
    for (const r of (reqs ?? []) as Req[]) if (r.gateway_ref) byRef.set(r.gateway_ref, r);
    const rows: Array<Array<string | number>> = [];
    for (const p of (pays ?? []) as unknown as Array<{ created_at: string; method: string; amount_minor: number; gateway_ref: string | null; orders: { number: number; ship_name: string | null; status: string } | null }>) {
      const link = p.gateway_ref ? byRef.get(p.gateway_ref) : undefined;
      rows.push([
        beirutYmd(p.created_at), p.created_at, link ? `Payment link PL${link.number}` : "Order payment", p.orders?.number ?? "", p.orders?.ship_name ?? "",
        usdNum(Number(p.amount_minor)), p.gateway_ref ?? "", link?.reason ?? "", p.orders?.status ?? "",
      ]);
    }
    // links with no order behind them are not in order_payments
    for (const r of (reqs ?? []) as Req[]) {
      if (r.order_id) continue;
      rows.push([beirutYmd(r.paid_at), r.paid_at, `Payment link PL${r.number}`, "", r.customer_name ?? "", usdNum(r.amount_usd_cents), r.gateway_ref ?? "", r.reason, ""]);
    }
    rows.sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    downloadCsv(`bach-card-payments-${from}-to-${to}.csv`,
      ["Date", "Time (UTC)", "Type", "Order", "Customer", "Amount USD", "Bank Reference", "Reason", "Order Status"],
      rows);
    return rows.length;
  }

  const REPORTS: Array<{ key: string; title: string; desc: string; ranged: boolean; fn: () => Promise<number> }> = [
    { key: "orders", title: "الطلبات", desc: "كل طلب: القناة، الحالة، الدفع، المبالغ بالدولار والليرة وسعر الصرف.", ranged: true, fn: exportOrders },
    { key: "items", title: "تفاصيل القطع المباعة", desc: "سطر لكل قطعة مباعة — لتحليل أداء المنتجات.", ranged: true, fn: exportItems },
    { key: "journal", title: "اليومية المالية", desc: "يوم بيوم: مبيعات، خصومات، TVA، كاش داخل وخارج بالعملتين (§9).", ranged: true, fn: exportDailyJournal },
    { key: "card", title: "دفعات البطاقة (بنك بلوم)", desc: "كل دفعة بطاقة مع مرجع البنك — طلبات وروابط دفع — للمطابقة مع كشف التسوية من البنك.", ranged: true, fn: exportCardPayments },
    { key: "eod", title: "تسكيرات اليوم", desc: "المتوقع مقابل المعدود مع الفروقات — سجل المطابقة.", ranged: true, fn: exportCloseouts },
    { key: "inventory", title: "المخزون الكامل", desc: "لقطة اليوم: كل SKU مع الكميات والكلفة والأسعار.", ranged: false, fn: exportInventory },
    { key: "customers", title: "الزبائن", desc: "الأسماء، التواصل، الموافقة التسويقية، وقيمة كل زبون.", ranged: false, fn: exportCustomers },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor="rep-from" className="block text-sm text-muted-foreground">من تاريخ</label>
          <Input id="rep-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" dir="ltr" />
        </div>
        <div className="space-y-1">
          <label htmlFor="rep-to" className="block text-sm text-muted-foreground">لتاريخ</label>
          <Input id="rep-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" dir="ltr" />
        </div>
      </div>

      {error && <p className="bg-destructive/10 px-4 py-2 text-sm text-destructive">{error}</p>}
      {done && <p className="bg-green-500/10 px-4 py-2 text-sm text-green-600 dark:text-green-400">{done}</p>}

      <div className="grid gap-4 sm:grid-cols-2">
        {REPORTS.map((r) => (
          <div key={r.key} className="flex flex-col border p-4">
            <p className="font-medium">{r.title}</p>
            <p className="mt-1 flex-1 text-sm text-muted-foreground">{r.desc}</p>
            <p className="mt-1 text-xs text-muted-foreground">{r.ranged ? "حسب الفترة المختارة" : "لقطة كاملة"}</p>
            <Button className="mt-3" size="sm" disabled={busy !== ""} onClick={() => void run(r.title, r.fn)}>
              <Icon name="download" size={16} />
              {busy === r.title ? "عم نجهّز…" : "نزّل CSV (Excel)"}
            </Button>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        الملفات بصيغة CSV بترميز يفتح العربي صح بـExcel مباشرة.
      </p>
    </div>
  );
}
