-- Card payment is live (BLOM gateway). Two things follow:
--  1. A card order is unpaid when it is created, so the "new order" notice
--     (shop WhatsApp, admin email, customer thank-you) no longer fires at that
--     moment. The shop hears about it when the payment lands and the order
--     turns confirmed; the customer gets the "order confirmed" email then.
--  2. Help articles, policy pages and the plain-text email still said card
--     payment was "coming soon" or that payment is cash only.

create or replace function public.notify_online_order()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_email text;
  v_payload jsonb;
  v_card boolean := coalesce(new.payment_method::text, 'cod') = 'cybersource';
begin
  if new.channel <> 'online' then return new; end if;
  if tg_op = 'INSERT' and v_card then return new; end if;
  if tg_op = 'UPDATE' then
    if not v_card or old.status <> 'pending' or new.status <> 'confirmed' then return new; end if;
  end if;
  select email into v_email from public.customers where id = new.customer_id;
  v_payload := jsonb_build_object(
    'order_number', new.number,
    'customer_name', coalesce(new.ship_name, ''),
    'customer_phone', coalesce(new.ship_phone, ''),
    'city', coalesce(new.ship_city, ''),
    'total_usd', '$' || to_char(new.total_usd_cents / 100.0, 'FM999990.00'),
    'total_lbp', to_char(round(new.total_usd_cents / 100.0 * new.lbp_per_usd), 'FM999,999,999,990'),
    'payment', coalesce(new.payment_method::text, 'cod'),
    'care_phone', '+961 71 566 296'
  );
  perform public._enqueue_notification('online_order_placed', 'whatsapp', 'shop', 'ar', v_payload);
  -- a paid card order: the customer's email is the "order confirmed" one
  if v_email is not null and tg_op = 'INSERT' then
    perform public._enqueue_notification('online_order_placed', 'email', v_email, 'en', v_payload);
  end if;
  return new;
end;
$$;

drop trigger if exists orders_notify_card_paid on public.orders;
create trigger orders_notify_card_paid
  after update of status on public.orders
  for each row execute function public.notify_online_order();

update public.notification_templates
   set body = replace(body, ' Payment is cash on delivery.', '')
 where event = 'online_order_placed' and channel = 'email';

update public.help_articles set
  title_en = 'Paying: card, cash on delivery and wallet',
  body_en = 'Pay online by card: Visa and Mastercard, credit, debit or prepaid, including Whish cards. You enter the card on BLOM Bank''s secure form and your bank verifies the payment (3-D Secure); BACH never sees or stores your card details. Prefer cash? Choose cash on delivery and pay in US dollars, Lebanese pounds or a mix of both when your order arrives. You can also pay from your BACH wallet, topped up through Whish, and get 10% off when the wallet covers the whole order.',
  updated_at = now()
 where slug = 'cash-on-delivery';

update public.help_articles set
  body_en = replace(body_en,
    'Payment is cash on delivery: you pay when your order arrives, in USD or LBP at our posted exchange rate.',
    'Pay securely online by Visa or Mastercard (credit, debit or prepaid, including Whish cards), or choose cash on delivery and pay when your order arrives, in USD or LBP.'),
  updated_at = now()
 where slug = 'how-to-order';

update public.help_articles set
  body_en = replace(body_en, 'Pay on delivery in USD, LBP or both.', 'Pay by card online, or on delivery in USD, LBP or both.'),
  updated_at = now()
 where slug = 'delivery';

update public.help_articles set
  body_en = replace(body_en, 'You pay when you collect, in cash or by Whish.', 'Pay by card online when you order, or when you collect, in cash or by Whish.'),
  updated_at = now()
 where slug = 'pickup';

update public.site_content set value = jsonb_set(value, '{body}', to_jsonb(replace(replace(value->>'body',
    'or by card online once card payment is live', 'or by card online (Visa or Mastercard)'),
    'and you can pay there by cash or Whish', 'and you can pay by card when you order, or at the shop by cash or Whish')))
 where key = 'page_shipping';

update public.site_content set value = jsonb_set(value, '{body}', to_jsonb(replace(value->>'body',
    '- Card payment, once it is available on the site.',
    '- Card payment online by Visa or Mastercard, processed through BLOM Bank''s secure gateway with 3-D Secure verification.')))
 where key = 'page_terms';

update public.site_content set value = jsonb_set(value, '{body}', to_jsonb(replace(value->>'body',
    'Whish, and card payments through Stripe once available.',
    'Whish, and card payments processed by BLOM Bank''s payment gateway (Cybersource).')))
 where key = 'page_privacy';
