-- BLOM Bank card gateway (Cybersource Unified Checkout) as its own payment
-- kind (§9 adapter layer). The enum value must commit before it is used,
-- so the method row and function changes live in the next migration.
alter type public.payment_kind add value if not exists 'cybersource';
