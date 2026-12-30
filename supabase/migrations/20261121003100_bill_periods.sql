-- =============================================================================
-- 3100 WEEKLY OR MONTHLY BILLS, MADE AUTOMATICALLY (owner, 30 Dec 2026; T139)
--  * The kitchen has a default bill period (weekly = Monday to Sunday, or monthly) and
--    automatic bills on/off. The owner can give one customer a different period, or
--    switch automatic bills off for that customer.
--  * A customer can ASK for a different period; the owner accepts or declines.
--  * Every morning the server makes the bills that are due: weekly bills on Monday for the
--    week before, monthly bills on the 1st for the month before. A bill starts the day after
--    the customer's last bill, so a change of period never leaves days out or bills twice.
--  * The owner can re-make a bill (new due date and/or after a correction in the ledger).
--    Bills stay unchangeable: the new bill points to the one it replaces, and the old one
--    no longer gets reminders or late fees.
-- Tests: 35-bill-periods.test.mjs.
-- =============================================================================

alter table public.business_settings
  add column bill_period text not null default 'monthly' check (bill_period in ('weekly','monthly')),
  add column auto_bills  boolean not null default true;

alter table public.customers
  add column bill_period text check (bill_period in ('weekly','monthly')),   -- null = kitchen default
  add column auto_bills  boolean not null default true;

-- A re-made bill points to the bill it replaces. One period may now have an old (replaced)
-- bill and its replacement, so "one bill per period" is checked by the functions instead.
alter table public.bills
  add column replaces_bill_id uuid references public.bills(id),
  add column change_note text check (change_note is null or char_length(btrim(change_note)) between 1 and 300),
  add constraint bills_replace_note check ((replaces_bill_id is null) = (change_note is null));
alter table public.bills drop constraint bills_customer_id_period_start_period_end_key;
create unique index bills_one_replacement on public.bills (replaces_bill_id) where replaces_bill_id is not null;
create index bills_customer_period on public.bills (customer_id, period_end);

create or replace function app.bill_replaced(p_bill uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.bills n where n.replaces_bill_id = p_bill)
$$;

create or replace function app.bill_period_of(p_customer uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(c.bill_period, s.bill_period)
  from public.customers c join public.business_settings s on s.kitchen_id = c.kitchen_id
  where c.id = p_customer
$$;

-- ---------------------------------------------------------------------------
-- 1. Making a bill (one place for owner, automatic job and re-make)
-- ---------------------------------------------------------------------------
create or replace function app.make_bill(p_customer uuid, p_start date, p_end date, p_due date,
                                         p_by uuid, p_replaces uuid, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare c public.customers; v_open bigint; v_charges bigint; v_credits bigint; v_seq int; v_id uuid;
begin
  select * into c from public.customers where id = p_customer;
  perform pg_advisory_xact_lock(hashtextextended(c.kitchen_id::text || ':bills', 0));
  if p_replaces is null and exists (select 1 from public.bills b where b.customer_id = c.id
       and b.period_start = p_start and b.period_end = p_end and not app.bill_replaced(b.id)) then
    raise exception 'BILL_EXISTS' using errcode = 'P0001';
  end if;
  if p_replaces is not null and app.bill_replaced(p_replaces) then
    raise exception 'BILL_REPLACED' using errcode = 'P0001';
  end if;
  select coalesce(sum(amount_paise), 0) into v_open
    from public.ledger_entries where customer_id = c.id and entry_date < p_start;
  select coalesce(sum(amount_paise) filter (where amount_paise > 0), 0),
         coalesce(sum(amount_paise) filter (where amount_paise < 0), 0)
    into v_charges, v_credits
    from public.ledger_entries where customer_id = c.id and entry_date between p_start and p_end;
  select count(*) + 1 into v_seq from public.bills where kitchen_id = c.kitchen_id;
  insert into public.bills (kitchen_id, customer_id, bill_no, period_start, period_end, opening_balance_paise,
                            charges_paise, credits_paise, closing_balance_paise, due_date, generated_by,
                            replaces_bill_id, change_note)
  values (c.kitchen_id, c.id, format('AK-%s-%s', to_char(p_end, 'YYYYMM'), lpad(v_seq::text, 5, '0')),
          p_start, p_end, v_open, v_charges, v_credits, v_open + v_charges + v_credits, p_due, p_by,
          p_replaces, p_note)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.owner_generate_bill(p_customer uuid, p_period_start date, p_period_end date, p_due_days int)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare c public.customers; v_due int;
begin
  select * into c from public.customers where id = p_customer;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app.require_owner(c.kitchen_id);
  if p_period_start is null or p_period_end is null or p_period_end < p_period_start
     or p_period_end - p_period_start > 92 or p_period_end > app.today() then
    raise exception 'INVALID_DATES' using errcode = 'P0001';
  end if;
  select coalesce(p_due_days, b.late_fee_grace_days) into v_due from public.business_settings b where b.kitchen_id = c.kitchen_id;
  if v_due not between 0 and 90 then raise exception 'INVALID_DUE_DAYS' using errcode = 'P0001'; end if;
  return app.make_bill(c.id, p_period_start, p_period_end, p_period_end + v_due, auth.uid(), null, null);
end $$;

-- The period that has just finished for this period type (as of today).
create or replace function app.last_finished_period(p_period text, OUT period_start date, OUT period_end date)
language plpgsql stable security definer set search_path = '' as $$
declare d date := app.today();
begin
  if p_period = 'weekly' then
    period_end := d - extract(isodow from d)::int;              -- the Sunday before today
    period_start := period_end - 6;
  else
    period_end := (date_trunc('month', d) - interval '1 day')::date;
    period_start := date_trunc('month', period_end)::date;
  end if;
end $$;

-- Bills that are due now for one kitchen (or all). Returns how many were made.
create or replace function app.make_due_bills(p_kitchen uuid, p_ignore_auto boolean) returns int
language plpgsql security definer set search_path = '' as $$
declare r record; f record; v_last date; v_start date; v_made int := 0; v_grace int;
begin
  for r in
    select c.id, c.kitchen_id, coalesce(c.bill_period, s.bill_period) as period, s.late_fee_grace_days
    from public.customers c join public.business_settings s on s.kitchen_id = c.kitchen_id
    where (p_kitchen is null or c.kitchen_id = p_kitchen) and c.status <> 'archived'
      and c.auto_bills and (s.auto_bills or p_ignore_auto)
    order by c.kitchen_id, c.full_name
  loop
    select * into f from app.last_finished_period(r.period);
    select max(b.period_end) into v_last from public.bills b where b.customer_id = r.id and not app.bill_replaced(b.id);
    continue when v_last is not null and v_last >= f.period_end;
    -- start the day after the last bill, so nothing is left out or billed twice
    v_start := case when v_last is not null and f.period_end - (v_last + 1) <= 92 then v_last + 1 else f.period_start end;
    -- only when something happened in the period, or money was owed at its end
    continue when not exists (select 1 from public.ledger_entries e where e.customer_id = r.id and e.entry_date between v_start and f.period_end)
              and (select coalesce(sum(e.amount_paise), 0) from public.ledger_entries e
                    where e.customer_id = r.id and e.entry_date <= f.period_end) <= 0;
    v_grace := least(greatest(coalesce(r.late_fee_grace_days, 0), 0), 90);
    begin
      perform app.make_bill(r.id, v_start, f.period_end, f.period_end + v_grace, null, null, null);
      v_made := v_made + 1;
    exception when sqlstate 'P0001' then
      null;   -- made a moment ago by another run: skip it, never stop the other customers' bills
    end;
  end loop;
  return v_made;
end $$;

-- Owner: "Make due bills now" (also works while automatic bills are off for the kitchen;
-- customers the owner switched off are never billed automatically).
create or replace function public.owner_make_due_bills(p_kitchen uuid) returns int
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_owner(p_kitchen);
  return app.make_due_bills(p_kitchen, true);
end $$;

-- The old "bills for last month" call (the app now uses "Make due bills now"): same as before, but
-- weekly customers are left out.
create or replace function public.owner_generate_month_bills(p_kitchen uuid, p_month date) returns int
language plpgsql security definer set search_path = '' as $$
declare v_from date := date_trunc('month', p_month)::date; v_to date; r record; v int := 0;
begin
  perform app.require_owner(p_kitchen);
  if p_month is null then raise exception 'INVALID_DATES' using errcode = 'P0001'; end if;
  v_to := (v_from + interval '1 month' - interval '1 day')::date;
  if v_to >= app.today() then raise exception 'INVALID_DATES' using errcode = 'P0001'; end if;
  for r in
    select c.id from public.customers c
    where c.kitchen_id = p_kitchen and c.status <> 'archived' and app.bill_period_of(c.id) = 'monthly'
      and not exists (select 1 from public.bills b where b.customer_id = c.id and not app.bill_replaced(b.id)
                        and b.period_start = v_from and b.period_end = v_to)
      and (exists (select 1 from public.ledger_entries e where e.customer_id = c.id and e.entry_date between v_from and v_to)
           or app.customer_balance(c.id) <> 0)
    order by c.full_name
  loop
    perform public.owner_generate_bill(r.id, v_from, v_to, null);
    v := v + 1;
  end loop;
  return v;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Owner re-makes a bill: new due date, and the amounts as the ledger shows them now
-- ---------------------------------------------------------------------------
create or replace function public.owner_remake_bill(p_bill uuid, p_due_date date, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare b public.bills; v_note text := app.clean_text(p_note, 300);
begin
  select * into b from public.bills where id = p_bill;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app.require_owner(b.kitchen_id);
  if v_note is null then raise exception 'REASON_REQUIRED' using errcode = 'P0001'; end if;
  if p_due_date is null or p_due_date < b.period_end or p_due_date > app.today() + 90 then
    raise exception 'INVALID_DATES' using errcode = 'P0001';
  end if;
  return app.make_bill(b.customer_id, b.period_start, b.period_end, p_due_date, auth.uid(), b.id, v_note);
end $$;

-- Bill alert: a re-made bill says so, with the owner's reason.
create or replace function app.bills_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c public.customers;
begin
  select * into c from public.customers where id = new.customer_id;
  perform app.notify(new.kitchen_id, c.user_id, 'bill_ready',
    case when new.replaces_bill_id is null then 'Your bill is ready' else 'Your bill is updated' end,
    case when new.closing_balance_paise > 0
      then app.rupees(new.closing_balance_paise) || ' due by ' || to_char(new.due_date, 'DD Mon') || ' (bill ' || new.bill_no || ').'
      else 'Nothing due (bill ' || new.bill_no || ').' end
      || case when new.change_note is null then '' else ' Reason: ' || new.change_note end,
    jsonb_build_object('bill_id', new.id), 'bill:' || new.id);
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Customer asks for a different period; owner decides
-- ---------------------------------------------------------------------------
create table public.bill_period_requests (
  id           uuid primary key default gen_random_uuid(),
  kitchen_id   uuid not null,
  customer_id  uuid not null,
  requested    text not null check (requested in ('weekly','monthly')),
  note         text check (note is null or char_length(btrim(note)) between 1 and 300),
  status       text not null default 'pending' check (status in ('pending','accepted','declined','withdrawn')),
  reason       text check (reason is null or char_length(btrim(reason)) between 1 and 300),
  created_at   timestamptz not null default app.now(),
  decided_at   timestamptz,
  decided_by   uuid references auth.users(id),
  foreign key (customer_id, kitchen_id) references public.customers (id, kitchen_id)
);
create unique index bill_period_one_pending on public.bill_period_requests (customer_id) where status = 'pending';
alter table public.bill_period_requests enable row level security;
grant select on public.bill_period_requests to authenticated;
create policy read_own on public.bill_period_requests for select to authenticated
  using (app.can_read_customer_row(kitchen_id, customer_id));

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'meal_delivered','late_skip','closure','closure_cancelled','location_reminder','location_changed',
  'route_ready','payment_submitted','payment_confirmed','payment_rejected','bill_ready',
  'daily_summary','announcement','due_reminder','late_fee','low_balance','chat_message','referral_request','referral_decision',
  'expense_due','loyalty_reward','new_sign_in','join_request','join_decision',
  'box_reminder','box_fee','box_kept','bill_period_request','bill_period'));

create or replace function app.mutable_kinds() returns text[]
language sql immutable set search_path = '' as $$
  select array['location_reminder','meal_delivered','route_ready','location_changed','late_skip','daily_summary',
               'payment_submitted','low_balance','chat_message','referral_request','expense_due','loyalty_reward','join_request',
               'box_kept','bill_period_request']
$$;

-- "You now pay weekly ..." (to the customer, whenever their period really changes)
create or replace function app.tell_bill_period(p_customer uuid, p_old text) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.customers; v_new text := app.bill_period_of(p_customer);
begin
  if v_new is not distinct from p_old then return; end if;
  select * into c from public.customers where id = p_customer;
  perform app.notify(c.kitchen_id, c.user_id, 'bill_period', 'Bill period changed',
    case when v_new = 'weekly' then 'You now get a bill every week (Monday to Sunday).'
         else 'You now get a bill every month.' end,
    jsonb_build_object('period', v_new), 'billperiod:' || p_customer || ':' || app.now());
end $$;

create or replace function public.customer_request_bill_period(p_kitchen uuid, p_period text, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_customer uuid := app.my_customer_id(p_kitchen); c public.customers; v_id uuid;
begin
  if v_customer is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if p_period is null or p_period not in ('weekly','monthly') then raise exception 'INVALID_REQUEST' using errcode = 'P0001'; end if;
  select * into c from public.customers where id = v_customer for update;
  if p_period = app.bill_period_of(v_customer) then raise exception 'SAME_PERIOD' using errcode = 'P0001'; end if;
  if not app.rate_limit_hit('bill_period_request', 5, interval '1 day') then
    raise exception 'TOO_MANY_REQUESTS' using errcode = 'P0001';
  end if;
  update public.bill_period_requests set status = 'withdrawn', decided_at = app.now()
   where customer_id = v_customer and status = 'pending';
  insert into public.bill_period_requests (kitchen_id, customer_id, requested, note)
  values (c.kitchen_id, c.id, p_period, app.clean_text(p_note, 300))
  returning id into v_id;
  perform app.notify_owners(c.kitchen_id, 'bill_period_request', 'Bill period request',
    c.full_name || case when p_period = 'weekly' then ' asks for a bill every week.' else ' asks for a bill every month.' end,
    jsonb_build_object('customer_id', c.id, 'request_id', v_id), 'billreq:' || v_id);
  return v_id;
end $$;

create or replace function public.customer_withdraw_bill_period_request(p_kitchen uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_customer uuid := app.my_customer_id(p_kitchen);
begin
  if v_customer is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  update public.bill_period_requests set status = 'withdrawn', decided_at = app.now()
   where customer_id = v_customer and status = 'pending';
end $$;

create or replace function public.customer_bill_period(p_kitchen uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_customer uuid := app.my_customer_id(p_kitchen); c public.customers; q public.bill_period_requests;
        last_q public.bill_period_requests;
begin
  if v_customer is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  select * into c from public.customers where id = v_customer;
  select * into q from public.bill_period_requests where customer_id = v_customer and status = 'pending';
  select * into last_q from public.bill_period_requests
   where customer_id = v_customer and status = 'declined' and decided_at >= app.now() - interval '30 days'
   order by decided_at desc limit 1;
  return jsonb_build_object(
    'period', app.bill_period_of(v_customer),
    'auto', c.auto_bills and (select s.auto_bills from public.business_settings s where s.kitchen_id = c.kitchen_id),
    'pending', case when q.id is null then null else jsonb_build_object('requested', q.requested, 'created_at', q.created_at) end,
    'declined', case when last_q.id is null or q.id is not null then null
                     else jsonb_build_object('requested', last_q.requested, 'reason', last_q.reason, 'decided_at', last_q.decided_at) end);
end $$;

create or replace function public.owner_decide_bill_period(p_request uuid, p_accept boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare q public.bill_period_requests; c public.customers; v_old text; v_reason text := app.clean_text(p_reason, 300);
begin
  select * into q from public.bill_period_requests where id = p_request for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app.require_owner(q.kitchen_id);
  if q.status <> 'pending' then raise exception 'INVALID_STATUS' using errcode = 'P0001'; end if;
  if p_accept is null then raise exception 'INVALID_REQUEST' using errcode = 'P0001'; end if;
  select * into c from public.customers where id = q.customer_id for update;
  update public.bill_period_requests
     set status = case when p_accept then 'accepted' else 'declined' end, reason = v_reason,
         decided_at = app.now(), decided_by = auth.uid()
   where id = q.id;
  if p_accept then
    v_old := app.bill_period_of(c.id);
    update public.customers set bill_period = q.requested where id = c.id;
    perform app.tell_bill_period(c.id, v_old);
  else
    perform app.notify(c.kitchen_id, c.user_id, 'bill_period', 'Request not accepted',
      case when q.requested = 'weekly' then 'Your request for a bill every week was not accepted.'
           else 'Your request for a bill every month was not accepted.' end
        || case when v_reason is null then '' else ' Reason: ' || v_reason end,
      jsonb_build_object('request_id', q.id), 'billreq-no:' || q.id);
  end if;
end $$;

-- Owner sets one customer's period (null = kitchen default) and automatic bills on/off.
create or replace function public.owner_set_customer_billing(p_customer uuid, p_period text, p_auto boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.customers; v_old text;
begin
  select * into c from public.customers where id = p_customer for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app.require_owner(c.kitchen_id);
  if (p_period is not null and p_period not in ('weekly','monthly')) or p_auto is null then
    raise exception 'INVALID_REQUEST' using errcode = 'P0001';
  end if;
  v_old := app.bill_period_of(c.id);
  update public.customers set bill_period = p_period, auto_bills = p_auto where id = c.id;
  -- a request that is now answered by the owner's own change
  update public.bill_period_requests set status = 'accepted', decided_at = app.now(), decided_by = auth.uid()
   where customer_id = c.id and status = 'pending' and requested = app.bill_period_of(c.id);
  perform app.tell_bill_period(c.id, v_old);
end $$;

-- Kitchen default period and automatic bills (authenticator code, like other money settings).
create or replace function public.owner_set_billing_defaults(p_kitchen uuid, p_period text, p_auto boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare r record; v_old text;
begin
  perform app.require_step_up(p_kitchen);
  if p_period is null or p_period not in ('weekly','monthly') or p_auto is null then
    raise exception 'INVALID_SETTING' using errcode = 'P0001';
  end if;
  select bill_period into v_old from public.business_settings where kitchen_id = p_kitchen;
  update public.business_settings set bill_period = p_period, auto_bills = p_auto where kitchen_id = p_kitchen;
  if v_old is distinct from p_period then
    for r in select c.id from public.customers c
             where c.kitchen_id = p_kitchen and c.bill_period is null and c.status <> 'archived' loop
      perform app.tell_bill_period(r.id, v_old);
    end loop;
  end if;
end $$;

-- Owner: one customer's bills and period (customer page)
create or replace function public.owner_customer_billing(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.customers; s public.business_settings; q public.bill_period_requests;
begin
  select * into c from public.customers where id = p_customer;
  if not found or not app.is_owner(c.kitchen_id) then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  select * into s from public.business_settings where kitchen_id = c.kitchen_id;
  select * into q from public.bill_period_requests where customer_id = c.id and status = 'pending';
  return jsonb_build_object(
    'customer_period', c.bill_period, 'kitchen_period', s.bill_period, 'period', coalesce(c.bill_period, s.bill_period),
    'auto', c.auto_bills, 'kitchen_auto', s.auto_bills,
    'pending', case when q.id is null then null
                    else jsonb_build_object('id', q.id, 'requested', q.requested, 'note', q.note, 'created_at', q.created_at) end,
    'bills', coalesce((select jsonb_agg(x order by x.period_end desc, x.generated_at desc) from (
        select b.id, b.bill_no, b.period_start, b.period_end, b.closing_balance_paise, b.due_date, b.generated_at,
               b.change_note, b.replaces_bill_id is not null as updated, app.bill_outstanding(b.id) as outstanding_paise
        from public.bills b where b.customer_id = c.id and not app.bill_replaced(b.id)
        order by b.period_end desc, b.generated_at desc limit 12) x), '[]'::jsonb));
end $$;

-- Owner: open period requests for the whole kitchen (Money tab)
create or replace function public.owner_bill_period_requests(p_kitchen uuid)
returns table (id uuid, customer_id uuid, customer_name text, requested text, note text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select q.id, q.customer_id, c.full_name, q.requested, q.note, q.created_at
  from public.bill_period_requests q join public.customers c on c.id = q.customer_id
  where app.is_owner(p_kitchen) and q.kitchen_id = p_kitchen and q.status = 'pending'
  order by q.created_at
$$;

-- Customer: their bills (newest first; a replaced bill is left out)
create or replace function public.customer_bills(p_kitchen uuid)
returns table (id uuid, bill_no text, period_start date, period_end date, closing_balance_paise bigint, due_date date,
               updated boolean, change_note text, outstanding_paise bigint)
language plpgsql stable security definer set search_path = '' as $$
declare v_customer uuid := app.my_customer_id(p_kitchen);
begin
  if v_customer is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return query
    select b.id, b.bill_no, b.period_start, b.period_end, b.closing_balance_paise, b.due_date,
           b.replaces_bill_id is not null, b.change_note, app.bill_outstanding(b.id)
    from public.bills b where b.customer_id = v_customer and not app.bill_replaced(b.id)
    order by b.period_end desc, b.generated_at desc limit 12;
end $$;

revoke execute on function
  app.make_bill(uuid, date, date, date, uuid, uuid, text), app.make_due_bills(uuid, boolean),
  app.last_finished_period(text), app.tell_bill_period(uuid, text), app.bill_replaced(uuid), app.bill_period_of(uuid)
  from public, anon, authenticated;
revoke execute on function public.owner_make_due_bills(uuid), public.owner_remake_bill(uuid, date, text),
  public.customer_request_bill_period(uuid, text, text), public.customer_withdraw_bill_period_request(uuid),
  public.customer_bill_period(uuid), public.owner_decide_bill_period(uuid, boolean, text),
  public.owner_set_customer_billing(uuid, text, boolean), public.owner_set_billing_defaults(uuid, text, boolean),
  public.owner_customer_billing(uuid), public.owner_bill_period_requests(uuid), public.customer_bills(uuid)
  from public, anon;
grant execute on function public.owner_make_due_bills(uuid), public.owner_remake_bill(uuid, date, text),
  public.customer_request_bill_period(uuid, text, text), public.customer_withdraw_bill_period_request(uuid),
  public.customer_bill_period(uuid), public.owner_decide_bill_period(uuid, boolean, text),
  public.owner_set_customer_billing(uuid, text, boolean), public.owner_set_billing_defaults(uuid, text, boolean),
  public.owner_customer_billing(uuid), public.owner_bill_period_requests(uuid), public.customer_bills(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Daily job: make due bills first, then reminders and late fees (replaced bills skipped)
-- ---------------------------------------------------------------------------
create or replace function app.bill_outstanding(p_bill uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select case when app.bill_replaced(b.id) then 0
              else greatest(0, least(b.closing_balance_paise, app.customer_balance(b.customer_id)))::bigint end
  from public.bills b where b.id = p_bill
$$;

create or replace function app.run_billing_jobs() returns void
language plpgsql security definer set search_path = '' as $$
declare
  r record; v_out bigint; v_fee bigint; v_entry uuid; v_value int;
  v_bal bigint; v_own bigint; v_base bigint; v_outcome text; v_protect text;
begin
  -- 0. Automatic weekly / monthly bills.
  perform app.make_due_bills(null, false);

  -- 1. Reminder 2 days before a bill is due (also the promised late-fee warning).
  for r in
    select b.*, c.user_id, s.late_fee_enabled, s.late_fee_since, c.late_fee_mode
    from public.bills b
    join public.customers c on c.id = b.customer_id
    join public.business_settings s on s.kitchen_id = b.kitchen_id
    where b.due_date = app.today() + 2 and not app.bill_replaced(b.id)
  loop
    v_out := app.bill_outstanding(r.id);
    continue when v_out <= 0;
    perform app.notify(r.kitchen_id, r.user_id, 'due_reminder', 'Payment due ' || to_char(r.due_date, 'DD Mon'),
      app.rupees(v_out) || ' is due by ' || to_char(r.due_date, 'DD Mon') || ' (bill ' || r.bill_no || ').'
        || case when r.late_fee_enabled and r.late_fee_since is not null and r.generated_at::date >= r.late_fee_since
                     and r.late_fee_mode <> 'exempt' then ' A late fee applies after that date.' else '' end,
      jsonb_build_object('bill_id', r.id), 'due:' || r.id);
  end loop;

  -- 2. Late fee: one decision per bill (replaced bills never get one).
  for r in
    select b.*, c.user_id, c.status as customer_status, c.late_fee_mode, c.late_fee_custom_value,
           s.late_fee_type, s.late_fee_value
    from public.bills b
    join public.customers c on c.id = b.customer_id
    join public.business_settings s on s.kitchen_id = b.kitchen_id
    where b.due_date < app.today() and not app.bill_replaced(b.id)
      and s.late_fee_enabled and s.late_fee_since is not null and b.generated_at::date >= s.late_fee_since
      and not exists (select 1 from public.bill_late_fees f where f.bill_id = b.id)
    order by b.due_date, b.generated_at
  loop
    continue when exists (select 1 from public.payments p
                          where p.customer_id = r.customer_id and p.status = 'submitted' and p.paid_on <= r.due_date);
    v_protect := app.part_payment_protects(r.customer_id, r.generated_at);
    continue when v_protect = 'wait';
    v_fee := 0; v_entry := null;
    if r.late_fee_mode = 'exempt' or r.customer_status = 'archived' or v_protect = 'exempt' then
      v_outcome := 'exempt';
    elsif exists (select 1 from public.bill_late_fees f join public.bills o on o.id = f.bill_id
                  where o.customer_id = r.customer_id and f.outcome = 'charged'
                    and o.period_start <= r.period_end and o.period_end >= r.period_start) then
      v_outcome := 'overlap';
    else
      select coalesce(sum(amount_paise), 0) into v_bal from public.ledger_entries
       where customer_id = r.customer_id and entry_date <= r.due_date;
      select coalesce(sum(amount_paise), 0) into v_own from public.ledger_entries
       where customer_id = r.customer_id and entry_date between r.period_start and r.period_end
         and kind not in ('payment','late_fee');
      v_base := greatest(0, least(r.closing_balance_paise, v_bal, v_own));
      v_value := case when r.late_fee_mode = 'custom' then r.late_fee_custom_value else r.late_fee_value end;
      v_fee := case when r.late_fee_type = 'percent' then round(v_base * least(greatest(coalesce(v_value, 0), 0), 100) / 100.0)
                    else greatest(coalesce(v_value, 0), 0) end;
      v_fee := least(v_fee, v_base);
      v_outcome := case when v_fee > 0 then 'charged' else 'nothing_due' end;
      if v_outcome <> 'charged' then v_fee := 0; end if;
    end if;

    if v_outcome = 'charged' then
      insert into public.ledger_entries (kitchen_id, customer_id, entry_date, kind, amount_paise, note)
      values (r.kitchen_id, r.customer_id, app.today(), 'late_fee', v_fee, 'Late fee for bill ' || r.bill_no)
      returning id into v_entry;
    end if;
    insert into public.bill_late_fees (bill_id, kitchen_id, customer_id, ledger_entry_id, amount_paise, outcome)
    values (r.id, r.kitchen_id, r.customer_id, v_entry, v_fee, v_outcome);
    if v_outcome = 'charged' then
      perform app.notify(r.kitchen_id, r.user_id, 'late_fee', 'Late fee added',
        app.rupees(v_fee) || ' late fee added: bill ' || r.bill_no || ' was due ' || to_char(r.due_date, 'DD Mon') || '.',
        jsonb_build_object('bill_id', r.id), 'latefee:' || r.id);
    end if;
  end loop;

  -- 3. Advance customers running low (once a day, only while they have an active plan).
  for r in
    select c.id, c.kitchen_id, c.user_id, s.low_balance_threshold_paise, app.customer_balance(c.id) as bal
    from public.customers c
    join public.business_settings s on s.kitchen_id = c.kitchen_id
    where c.billing_mode = 'advance' and c.status = 'active' and c.user_id is not null
      and exists (select 1 from public.subscriptions x where x.customer_id = c.id and x.status = 'active')
  loop
    continue when -r.bal >= r.low_balance_threshold_paise;
    perform app.notify(r.kitchen_id, r.user_id, 'low_balance', 'Advance running low',
      case when r.bal < 0 then 'Advance left: ' || app.rupees(-r.bal) || '. Please top up soon.'
           when r.bal = 0 then 'Your advance is used up. Please top up.'
           else 'Your advance is used up and ' || app.rupees(r.bal) || ' is due. Please top up.' end,
      '{}'::jsonb, 'lowbal:' || r.id || ':' || app.today());
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Alerts in Marathi and Hindi
-- ---------------------------------------------------------------------------
insert into app.alert_templates (seq, pattern, mr, hi) values
(178, '^Your bill is updated$', 'तुमचे बिल बदलले आहे', 'आपका बिल बदला गया है'),
(179, '^(₹[0-9,.]+) due by ([0-9]{2} [A-Z][a-z]{2}) \(bill (\S+)\)\. Reason: (.+)$',
      '\2 पर्यंत \1 भरायचे (बिल \3). कारण: \4', '\2 तक \1 भरना है (बिल \3)। कारण: \4'),
(180, '^Nothing due \(bill (\S+)\)\. Reason: (.+)$', 'काहीही भरायचे नाही (बिल \1). कारण: \2', 'कुछ भरना नहीं है (बिल \1)। कारण: \2'),
(181, '^Bill period request$', 'बिलाच्या कालावधीची विनंती', 'बिल की अवधि का अनुरोध'),
(182, '^(.+) asks for a bill every week\.$', '\1 यांना दर आठवड्याला बिल हवे आहे.', '\1 को हर हफ़्ते बिल चाहिए।'),
(183, '^(.+) asks for a bill every month\.$', '\1 यांना दर महिन्याला बिल हवे आहे.', '\1 को हर महीने बिल चाहिए।'),
(184, '^Bill period changed$', 'बिलाचा कालावधी बदलला', 'बिल की अवधि बदली'),
(185, '^You now get a bill every week \(Monday to Sunday\)\.$', 'आता तुम्हाला दर आठवड्याला (सोमवार ते रविवार) बिल मिळेल.', 'अब आपको हर हफ़्ते (सोमवार से रविवार) बिल मिलेगा।'),
(186, '^You now get a bill every month\.$', 'आता तुम्हाला दर महिन्याला बिल मिळेल.', 'अब आपको हर महीने बिल मिलेगा।'),
(187, '^Request not accepted$', 'विनंती मान्य झाली नाही', 'अनुरोध स्वीकार नहीं हुआ'),
(188, '^Your request for a bill every week was not accepted\.$', 'दर आठवड्याला बिलाची तुमची विनंती मान्य झाली नाही.', 'हर हफ़्ते बिल का आपका अनुरोध स्वीकार नहीं हुआ।'),
(189, '^Your request for a bill every month was not accepted\.$', 'दर महिन्याला बिलाची तुमची विनंती मान्य झाली नाही.', 'हर महीने बिल का आपका अनुरोध स्वीकार नहीं हुआ।'),
(190, '^Your request for a bill every week was not accepted\. Reason: (.+)$',
      'दर आठवड्याला बिलाची तुमची विनंती मान्य झाली नाही. कारण: \1', 'हर हफ़्ते बिल का आपका अनुरोध स्वीकार नहीं हुआ। कारण: \1'),
(191, '^Your request for a bill every month was not accepted\. Reason: (.+)$',
      'दर महिन्याला बिलाची तुमची विनंती मान्य झाली नाही. कारण: \1', 'हर महीने बिल का आपका अनुरोध स्वीकार नहीं हुआ। कारण: \1');
