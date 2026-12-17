-- Payment links: the shop asks a customer for a card payment of a chosen
-- amount (a delivery-fee difference, a top-up on an order, a special case).
-- MGMT creates the request and shares its link; the customer pays on the
-- storefront through the same BLOM gateway; the edge function marks it paid
-- only after reading the transaction back from the bank.
--
-- The link carries a long random token. Nothing here is readable or writable
-- by shoppers: the storefront only reaches a request through the edge
-- function, which uses the service role.

create table public.payment_requests (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  -- 244 random bits; the only thing a customer needs to pay
  token text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  order_id uuid references public.orders (id) on delete set null,
  customer_name text,
  customer_phone text,
  amount_usd_cents integer not null check (amount_usd_cents between 100 and 500000),
  reason text not null check (char_length(reason) between 3 and 200),
  status text not null default 'open' check (status in ('open', 'paid', 'cancelled')),
  expires_at timestamptz not null default now() + interval '7 days',
  gateway_ref text unique,
  paid_at timestamptz,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);
create index payment_requests_order_idx on public.payment_requests (order_id);
create index payment_requests_created_idx on public.payment_requests (created_at desc);

alter table public.payment_requests enable row level security;
revoke all on public.payment_requests from anon, authenticated;
grant select on public.payment_requests to authenticated;
create policy "super admin reads payment requests" on public.payment_requests
  for select to authenticated
  using (public.current_app_role() = 'super_admin');

-- Create a request. With an order number the request is tied to that order
-- (its payment then shows on the order) and takes the customer's name/phone.
create or replace function public.create_payment_request(
  p_amount_usd_cents integer,
  p_reason text,
  p_order_number bigint default null,
  p_customer_name text default null,
  p_customer_phone text default null
) returns table (id uuid, number bigint, token text)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_order public.orders%rowtype;
  v_row public.payment_requests%rowtype;
begin
  if public.current_app_role() is distinct from 'super_admin' then
    raise exception 'not allowed';
  end if;
  if p_amount_usd_cents is null or p_amount_usd_cents < 100 or p_amount_usd_cents > 500000 then
    raise exception 'amount out of range';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'reason required';
  end if;
  if p_order_number is not null then
    select * into v_order from public.orders where orders.number = p_order_number;
    if not found then raise exception 'order not found'; end if;
  end if;
  insert into public.payment_requests (order_id, customer_name, customer_phone, amount_usd_cents, reason, created_by)
  values (
    v_order.id,
    nullif(btrim(coalesce(p_customer_name, v_order.ship_name, '')), ''),
    nullif(btrim(coalesce(p_customer_phone, v_order.ship_phone, '')), ''),
    p_amount_usd_cents,
    left(btrim(p_reason), 200),
    auth.uid()
  )
  returning * into v_row;
  return query select v_row.id, v_row.number, v_row.token;
end;
$$;

create or replace function public.cancel_payment_request(p_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if public.current_app_role() is distinct from 'super_admin' then
    raise exception 'not allowed';
  end if;
  update public.payment_requests set status = 'cancelled' where id = p_id and status = 'open';
  if not found then raise exception 'request is not open'; end if;
end;
$$;

revoke execute on function public.create_payment_request(integer, text, bigint, text, text) from public, anon;
revoke execute on function public.cancel_payment_request(uuid) from public, anon;
grant execute on function public.create_payment_request(integer, text, bigint, text, text) to authenticated;
grant execute on function public.cancel_payment_request(uuid) to authenticated;

-- Per-payment counters for the card gateway function: a cap on how often one
-- order or link can open a session or ask for confirmation, and the list the
-- reconcile job works from. Service role only.
create table public.payment_attempts (
  id bigint generated always as identity primary key,
  ref text not null,
  kind text not null check (kind in ('session', 'confirm', 'reconcile')),
  at timestamptz not null default now()
);
create index payment_attempts_ref_idx on public.payment_attempts (ref, kind, at);
create index payment_attempts_at_idx on public.payment_attempts (kind, at);
alter table public.payment_attempts enable row level security;
revoke all on public.payment_attempts from anon, authenticated;

-- One card payment per order from checkout is the rule; a payment link adds
-- its own row with its own transaction, so uniqueness stays per transaction.

-- Every ten minutes: look up at the bank any card payment whose browser never
-- came back, so a paid order is never left pending (and later auto-cancelled).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('card-reconcile');
  end if;
exception when others then null;
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule(
      'card-reconcile',
      '*/10 * * * *',
      $cron$
      select net.http_post(
        url := 'https://hrosyuaehkhzhnvefhts.supabase.co/functions/v1/cybersource-checkout',
        headers := '{"Content-Type":"application/json"}'::jsonb,
        body := '{"action":"reconcile"}'::jsonb
      )
      where exists (
        select 1 from public.payment_attempts
        where kind = 'session' and at > now() - interval '2 hours'
      )
      $cron$
    );
  end if;
end $$;
