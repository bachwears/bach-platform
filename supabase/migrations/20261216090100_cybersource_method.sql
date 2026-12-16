-- BLOM Bank card gateway (Cybersource Unified Checkout), dormant until the
-- REST keys exist and the MGMT switch is turned on (§9).

-- 1. The method row — off by default.
insert into public.payment_methods (kind, display_name_en, display_name_ar, is_enabled)
select 'cybersource', 'Card (Visa / Mastercard) — BLOM', 'بطاقة (فيزا / ماستركارد) — بلوم', false
where not exists (select 1 from public.payment_methods where kind = 'cybersource');

-- 2. The gateway's own transaction id on each card payment: needed for
--    refunds and reconciliation, and it makes recording a payment idempotent.
alter table public.order_payments add column if not exists gateway_ref text;
create unique index if not exists order_payments_gateway_ref_key
  on public.order_payments (method, gateway_ref) where gateway_ref is not null;

-- 3. Checkout accepts the new kind. The function is patched in place from
--    its live definition, so nothing else in it can drift from production;
--    the migration fails loudly if the expected line is not there.
do $$
declare
  v_fn record;
  v_def text;
  v_new text;
  v_done integer := 0;
begin
  for v_fn in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'storefront_checkout'
  loop
    v_def := pg_get_functiondef(v_fn.oid);
    if position($q$('cod', 'stripe', 'cybersource')$q$ in v_def) > 0 then
      v_done := v_done + 1; -- already patched
      continue;
    end if;
    v_new := replace(v_def, $q$p_payment_method not in ('cod', 'stripe')$q$,
                            $q$p_payment_method not in ('cod', 'stripe', 'cybersource')$q$);
    if v_new <> v_def then
      execute v_new;
      v_done := v_done + 1;
    end if;
  end loop;
  if v_done = 0 then
    raise exception 'storefront_checkout: payment-method check not found, patch by hand';
  end if;
end $$;

-- 4. Unpaid card orders release their stock after 24h — both card gateways.
create or replace function public.sweep_unpaid_card_orders()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_o record;
  v_n integer := 0;
begin
  for v_o in
    select o.id, o.branch_id from public.orders o
    where o.channel = 'online' and o.payment_method in ('stripe', 'cybersource') and o.status = 'pending'
      and o.created_at < now() - interval '24 hours'
      and not exists (select 1 from public.order_payments p where p.order_id = o.id)
  loop
    update public.inventory_levels il
    set reserved = greatest(il.reserved - oi.quantity, 0), updated_at = now()
    from public.order_items oi
    where oi.order_id = v_o.id and il.variant_id = oi.variant_id and il.branch_id = v_o.branch_id;
    update public.orders set status = 'cancelled', updated_at = now(),
      note = coalesce(note || ' · ', '') || 'auto-cancel: payment not completed'
    where id = v_o.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke execute on function public.sweep_unpaid_card_orders() from public, anon, authenticated;
