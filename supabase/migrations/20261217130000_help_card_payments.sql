-- Staff Help: card payments and payment links (super admin sees every article).
insert into public.help_articles (slug, category, title_en, title_ar, body_en, body_ar, audiences, sort, is_published)
values (
  'mgmt-card-payments',
  'Management',
  'Management: card payments and payment links',
  'الإدارة: دفعات البطاقة وروابط الدفع',
  'Card payments go through BLOM Bank''s gateway. An online order paid by card shows "Paid by card" on the order with the bank reference; an order still waiting for its card payment must not be prepared. A card order nobody paid is cancelled automatically after 24 hours. To ask a customer for a specific amount (a delivery difference, a top-up), open Payments, Payment links: enter the amount, the reason the customer will see, and the order number if there is one, then send the link by WhatsApp. A link works for 7 days and is marked paid only after the bank confirms. Reports, Card payments lists every card payment with its bank reference, to match against the BLOM settlement statement. Refunds are made in the BLOM Business Center.',
  'دفعات البطاقة بتمرق عبر بوابة بنك بلوم. الطلب الأونلاين المدفوع بالبطاقة بيبيّن عليه "مدفوع بالبطاقة" مع مرجع البنك؛ والطلب يلي بعده ناطر الدفع ما لازم يتحضّر. طلب البطاقة يلي ما اندفع بينلغى لحاله بعد 24 ساعة. إذا بدّك زبون يدفع مبلغ محدّد (فرق توصيل، تكملة)، فوت على الدفع، روابط الدفع: اكتب المبلغ، السبب يلي رح يشوفه الزبون، ورقم الطلب إذا في، وابعت الرابط عالواتساب. الرابط بيضل شغّال 7 أيام وما بيتعلّم مدفوع إلا بعد تأكيد البنك. التقارير، دفعات البطاقة: كل دفعة بطاقة مع مرجع البنك، للمطابقة مع كشف التسوية من بنك بلوم. الاسترجاع بينعمل من الـBusiness Center تبع بلوم. منين بتجي المعلومات: من البنك مباشرة. وين بتتعدّل: الدفع بلوحة الإدارة.',
  array['store_manager']::text[],
  66,
  true
)
on conflict (slug) do nothing;
