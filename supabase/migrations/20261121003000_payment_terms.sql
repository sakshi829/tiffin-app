-- =============================================================================
-- 3000 PAY WHAT IS DUE, PART PAYMENT BY PERMISSION, TIPS FOR THE TEAM (owner, 30 Dec 2026; T138)
--  * Customers who pay after the bill (postpaid) pay EXACTLY what is due from the app
--    (minus UPI payments still waiting for the owner). Advance customers still top up any amount.
--  * The owner may allow ONE part payment at a time ("₹4,500 now"); the rest is either added to
--    the next bill or due by a date the owner picks; no late fee on the agreed rest until then.
--  * Customers may add a tip for the whole team (owner can switch tips off). The tip is part of
--    the UPI payment but never of the bill: it goes to the tip box, which the owner shares out.
-- Tests: 34-payment-terms.test.mjs.
-- =============================================================================

alter table public.business_settings add column tips_enabled boolean not null default true;

alter table public.payments
  add column tip_paise bigint not null default 0 check (tip_paise between 0 and 200000),   -- at most ₹2,000
  add column allowance_id uuid,
  add constraint payments_tip_below_amount check (tip_paise < amount_paise);

-- ---------------------------------------------------------------------------
-- 1. Part payment permissions (written only by the functions below)
-- ---------------------------------------------------------------------------
create table public.part_payment_allowances (
  id               uuid primary key default gen_random_uuid(),
  kitchen_id       uuid not null,
  customer_id      uuid not null,
  due_paise        bigint not null check (due_paise > 0),                 -- what was due when it was allowed
  amount_now_paise bigint not null check (amount_now_paise >= 100),
  remaining_paise  bigint not null check (remaining_paise > 0),
  remaining_mode   text not null check (remaining_mode in ('next_bill','by_date')),
  remaining_due    date,
  created_by       uuid references auth.users(id),
  created_at       timestamptz not null default app.now(),
  used_payment_id  uuid,
  cancelled_at     timestamptz,
  unique (id, kitchen_id),
  foreign key (customer_id, kitchen_id) references public.customers (id, kitchen_id),
  foreign key (used_payment_id, kitchen_id) references public.payments (id, kitchen_id),
  check (amount_now_paise + remaining_paise = due_paise),
  check ((remaining_mode = 'by_date') = (remaining_due is not null))
);
create unique index part_payment_one_open on public.part_payment_allowances (customer_id)
  where used_payment_id is null and cancelled_at is null;
alter table public.part_payment_allowances enable row level security;
grant select on public.part_payment_allowances to authenticated;
create policy read_own on public.part_payment_allowances for select to authenticated
  using (app.can_read_customer_row(kitchen_id, customer_id));
alter table public.payments add constraint payments_allowance_fk
  foreign key (allowance_id, kitchen_id) references public.part_payment_allowances (id, kitchen_id);

-- ---------------------------------------------------------------------------
-- 2. Tip box: tips come from confirmed payments; the owner records each share-out
-- ---------------------------------------------------------------------------
create table public.tip_payouts (
  id            uuid primary key default gen_random_uuid(),
  kitchen_id    uuid not null references public.kitchens(id),
  amount_paise  bigint not null check (amount_paise between 100 and 10000000),
  note          text not null check (char_length(btrim(note)) between 1 and 300),
  created_by    uuid references auth.users(id),
  created_at    timestamptz not null default app.now()
);
create trigger tip_payouts_immutable before update or delete on public.tip_payouts
  for each row execute function app.forbid_mutation();
alter table public.tip_payouts enable row level security;
grant select on public.tip_payouts to authenticated;
create policy owner_reads on public.tip_payouts for select to authenticated using (app.is_owner(kitchen_id));

-- ---------------------------------------------------------------------------
-- 3. What a customer may pay now
-- ---------------------------------------------------------------------------
-- The open permission, if any (an allowed "by date" expires after its date).
create or replace function app.open_allowance(p_customer uuid) returns public.part_payment_allowances
language sql stable security definer set search_path = '' as $$
  select a.* from public.part_payment_allowances a
  where a.customer_id = p_customer and a.used_payment_id is null and a.cancelled_at is null
    and (a.remaining_mode = 'next_bill' or a.remaining_due >= app.today())
  limit 1
$$;

-- balance owed, UPI payments still waiting (bill part only), and what can be paid now
create or replace function app.payable_now(p_customer uuid)
returns table (balance bigint, pending bigint, payable bigint)
language sql stable security definer set search_path = '' as $$
  select b.bal, p.pend, greatest(0, b.bal - p.pend)
  from (select app.customer_balance(p_customer) as bal) b,
       (select coalesce(sum(x.amount_paise - x.tip_paise), 0)::bigint as pend from public.payments x
         where x.customer_id = p_customer and x.status = 'submitted') p
$$;

-- For the customer's Pay screen.
create or replace function public.customer_payment_terms(p_kitchen uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_customer uuid := app.my_customer_id(p_kitchen); c public.customers; n record;
  a public.part_payment_allowances; last_rest public.part_payment_allowances;
begin
  if v_customer is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  select * into c from public.customers where id = v_customer;
  select * into n from app.payable_now(v_customer);
  a := app.open_allowance(v_customer);
  -- an agreed rest that is still to come (shown on the Pay screen and in Bills)
  select x.* into last_rest from public.part_payment_allowances x
   where x.customer_id = v_customer and x.used_payment_id is not null
     and (x.remaining_mode = 'next_bill' or x.remaining_due >= app.today())
   order by x.created_at desc limit 1;
  return jsonb_build_object(
    'billing_mode', c.billing_mode,
    'balance_paise', n.balance, 'pending_paise', n.pending, 'payable_paise', n.payable,
    'tips_enabled', (select s.tips_enabled from public.business_settings s where s.kitchen_id = p_kitchen),
    'allowance', case when a.id is null then null else jsonb_build_object(
      'id', a.id, 'amount_now_paise', a.amount_now_paise, 'remaining_paise', a.remaining_paise,
      'remaining_mode', a.remaining_mode, 'remaining_due', a.remaining_due) end,
    'agreed_rest', case when last_rest.id is null then null else jsonb_build_object(
      'remaining_paise', last_rest.remaining_paise, 'remaining_mode', last_rest.remaining_mode, 'remaining_due', last_rest.remaining_due) end);
end $$;

-- ---------------------------------------------------------------------------
-- 4. Customer sends a UPI payment: bill part + optional tip
-- ---------------------------------------------------------------------------
drop function public.customer_submit_payment(uuid, bigint, text, date, text, text);
create or replace function public.customer_submit_payment(
  p_kitchen uuid, p_amount_paise bigint, p_tip_paise bigint, p_utr text, p_paid_on date, p_idempotency_key text, p_note text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_customer uuid := app.my_customer_id(p_kitchen);
  v_utr text := upper(btrim(coalesce(p_utr, '')));
  v_tip bigint := coalesce(p_tip_paise, 0);
  p public.payments; c public.customers; n record; a public.part_payment_allowances;
begin
  if v_customer is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 80 then
    raise exception 'INVALID_REQUEST' using errcode = 'P0001';
  end if;
  select * into p from public.payments where kitchen_id = p_kitchen and idempotency_key = p_idempotency_key;
  if found then
    if p.customer_id <> v_customer then raise exception 'INVALID_REQUEST' using errcode = 'P0001'; end if;
    return jsonb_build_object('payment_id', p.id, 'status', p.status);
  end if;
  if not app.rate_limit_hit('submit_payment', 10, interval '1 hour') then
    raise exception 'TOO_MANY_REQUESTS' using errcode = 'P0001';
  end if;
  if p_amount_paise is null or p_amount_paise < 100 or p_amount_paise > 100000000 then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001';
  end if;
  if v_tip < 0 or v_tip > 200000 then raise exception 'INVALID_AMOUNT' using errcode = 'P0001'; end if;
  if v_tip > 0 and not (select s.tips_enabled from public.business_settings s where s.kitchen_id = p_kitchen) then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001';
  end if;
  if v_utr !~ '^[A-Z0-9]{6,30}$' then raise exception 'INVALID_UTR' using errcode = 'P0001'; end if;
  if p_paid_on is null or p_paid_on > app.today() or p_paid_on < app.today() - 60 then
    raise exception 'INVALID_DATES' using errcode = 'P0001';
  end if;

  select * into c from public.customers where id = v_customer for update;   -- one payment decision at a time
  if c.billing_mode = 'postpaid' then
    a := app.open_allowance(v_customer);
    select * into n from app.payable_now(v_customer);
    if a.id is not null then
      if p_amount_paise <> a.amount_now_paise then raise exception 'AMOUNT_NOT_DUE' using errcode = 'P0001'; end if;
    elsif n.payable <= 0 then
      raise exception 'NOTHING_DUE' using errcode = 'P0001';
    elsif p_amount_paise <> n.payable then
      raise exception 'AMOUNT_NOT_DUE' using errcode = 'P0001';
    end if;
  end if;

  insert into public.payments (kitchen_id, customer_id, amount_paise, tip_paise, allowance_id, method, utr, paid_on, status,
                               submitted_by_role, idempotency_key, note, created_by)
  values (p_kitchen, v_customer, p_amount_paise + v_tip, v_tip, a.id, 'upi', v_utr, p_paid_on, 'submitted',
          'customer', p_idempotency_key, app.clean_text(p_note, 300), auth.uid())
  returning * into p;
  return jsonb_build_object('payment_id', p.id, 'status', p.status);
end $$;
revoke execute on function public.customer_submit_payment(uuid, bigint, bigint, text, date, text, text) from public, anon;
grant execute on function public.customer_submit_payment(uuid, bigint, bigint, text, date, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Owner confirms: the bill part goes to the ledger, the tip to the tip box
-- ---------------------------------------------------------------------------
create or replace function public.owner_confirm_payment(p_payment uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.payments;
begin
  select * into p from public.payments where id = p_payment for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app.require_owner(p.kitchen_id);
  if p.status = 'confirmed' then return; end if;
  if p.status <> 'submitted' then raise exception 'INVALID_STATUS' using errcode = 'P0001'; end if;
  update public.payments set status = 'confirmed', confirmed_by = auth.uid(), confirmed_at = app.now() where id = p.id;
  insert into public.ledger_entries (kitchen_id, customer_id, entry_date, kind, amount_paise, payment_id, created_by)
  values (p.kitchen_id, p.customer_id, p.paid_on, 'payment', -(p.amount_paise - p.tip_paise), p.id, auth.uid());
  if p.allowance_id is not null then
    update public.part_payment_allowances set used_payment_id = p.id
     where id = p.allowance_id and used_payment_id is null and cancelled_at is null;
  end if;
end $$;

-- The list to confirm shows the tip separately.
drop function public.owner_pending_payments(uuid);
create or replace function public.owner_pending_payments(p_kitchen uuid)
returns table (id uuid, customer_id uuid, customer_name text, amount_paise bigint, tip_paise bigint, method text, utr text,
               paid_on date, proof_path text, note text, created_at timestamptz, same_utr_count int)
language sql stable security definer set search_path = '' as $$
  select p.id, p.customer_id, c.full_name, p.amount_paise, p.tip_paise, p.method, p.utr, p.paid_on, p.proof_path, p.note, p.created_at,
         (select count(*)::int from public.payments x where x.kitchen_id = p.kitchen_id and x.id <> p.id
            and x.status <> 'rejected' and p.utr is not null and upper(x.utr) = upper(p.utr))
  from public.payments p join public.customers c on c.id = p.customer_id
  where app.is_owner(p_kitchen) and p.kitchen_id = p_kitchen and p.status = 'submitted'
  order by p.created_at
$$;
revoke execute on function public.owner_pending_payments(uuid) from public, anon;
grant execute on function public.owner_pending_payments(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Owner allows / cancels a part payment
-- ---------------------------------------------------------------------------
create or replace function public.owner_allow_part_payment(
  p_customer uuid, p_amount_now_paise bigint, p_remaining_mode text, p_remaining_due date) returns uuid
language plpgsql security definer set search_path = '' as $$
declare c public.customers; n record; v_id uuid; v_rest bigint;
begin
  select * into c from public.customers where id = p_customer for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app.require_owner(c.kitchen_id);
  if c.billing_mode <> 'postpaid' then raise exception 'INVALID_REQUEST' using errcode = 'P0001'; end if;
  if p_remaining_mode not in ('next_bill','by_date')
     or (p_remaining_mode = 'by_date' and (p_remaining_due is null or p_remaining_due < app.today() or p_remaining_due > app.today() + 90))
     or (p_remaining_mode = 'next_bill' and p_remaining_due is not null) then
    raise exception 'INVALID_DATES' using errcode = 'P0001';
  end if;
  select * into n from app.payable_now(p_customer);
  if n.payable <= 0 then raise exception 'NOTHING_DUE' using errcode = 'P0001'; end if;
  if p_amount_now_paise is null or p_amount_now_paise < 100 or p_amount_now_paise >= n.payable then
    raise exception 'PART_AMOUNT' using errcode = 'P0001';
  end if;
  v_rest := n.payable - p_amount_now_paise;
  update public.part_payment_allowances set cancelled_at = app.now()
   where customer_id = p_customer and used_payment_id is null and cancelled_at is null;
  insert into public.part_payment_allowances (kitchen_id, customer_id, due_paise, amount_now_paise, remaining_paise,
                                              remaining_mode, remaining_due, created_by)
  values (c.kitchen_id, c.id, n.payable, p_amount_now_paise, v_rest, p_remaining_mode, p_remaining_due, auth.uid())
  returning id into v_id;
  perform app.notify(c.kitchen_id, c.user_id, 'bill_ready', 'Part payment allowed',
    'You can pay ' || app.rupees(p_amount_now_paise) || ' now. The remaining ' || app.rupees(v_rest)
      || case when p_remaining_mode = 'next_bill' then ' is added to your next bill.'
              else ' is due by ' || to_char(p_remaining_due, 'Dy DD Mon') || '.' end,
    jsonb_build_object('allowance_id', v_id), 'partpay:' || v_id);
  return v_id;
end $$;

create or replace function public.owner_cancel_part_payment(p_customer uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.customers;
begin
  select * into c from public.customers where id = p_customer;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app.require_owner(c.kitchen_id);
  update public.part_payment_allowances set cancelled_at = app.now()
   where customer_id = p_customer and used_payment_id is null and cancelled_at is null;
end $$;

-- What the owner sees on the customer's page.
create or replace function public.owner_payment_terms(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.customers; n record; a public.part_payment_allowances;
begin
  select * into c from public.customers where id = p_customer;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app.require_owner(c.kitchen_id);
  select * into n from app.payable_now(p_customer);
  a := app.open_allowance(p_customer);
  return jsonb_build_object('billing_mode', c.billing_mode, 'balance_paise', n.balance, 'pending_paise', n.pending,
    'payable_paise', n.payable,
    'allowance', case when a.id is null then null else jsonb_build_object(
      'id', a.id, 'amount_now_paise', a.amount_now_paise, 'remaining_paise', a.remaining_paise,
      'remaining_mode', a.remaining_mode, 'remaining_due', a.remaining_due, 'created_at', a.created_at) end);
end $$;

-- ---------------------------------------------------------------------------
-- 7. Tip box
-- ---------------------------------------------------------------------------
create or replace function public.owner_tip_box(p_kitchen uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_in bigint; v_out bigint;
begin
  perform app.require_owner(p_kitchen);
  select coalesce(sum(tip_paise), 0) into v_in from public.payments where kitchen_id = p_kitchen and status = 'confirmed';
  select coalesce(sum(amount_paise), 0) into v_out from public.tip_payouts where kitchen_id = p_kitchen;
  return jsonb_build_object(
    'collected_paise', v_in, 'shared_paise', v_out, 'to_share_paise', v_in - v_out,
    'tips', coalesce((select jsonb_agg(t order by t.confirmed_at desc) from (
        select p.id, c.full_name as customer_name, p.tip_paise, p.paid_on, p.confirmed_at
        from public.payments p join public.customers c on c.id = p.customer_id
        where p.kitchen_id = p_kitchen and p.status = 'confirmed' and p.tip_paise > 0
        order by p.confirmed_at desc limit 50) t), '[]'::jsonb),
    'payouts', coalesce((select jsonb_agg(x order by x.created_at desc) from (
        select id, amount_paise, note, created_at from public.tip_payouts where kitchen_id = p_kitchen
        order by created_at desc limit 50) x), '[]'::jsonb));
end $$;

create or replace function public.owner_share_tips(p_kitchen uuid, p_amount_paise bigint, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_in bigint; v_out bigint; v_note text := app.clean_text(p_note, 300); v_id uuid;
begin
  perform app.require_owner(p_kitchen);
  perform pg_advisory_xact_lock(hashtext('tips:' || p_kitchen));   -- two taps can't share the same money twice
  if v_note is null then raise exception 'REASON_REQUIRED' using errcode = 'P0001'; end if;
  select coalesce(sum(tip_paise), 0) into v_in from public.payments where kitchen_id = p_kitchen and status = 'confirmed';
  select coalesce(sum(amount_paise), 0) into v_out from public.tip_payouts where kitchen_id = p_kitchen;
  if p_amount_paise is null or p_amount_paise < 100 or p_amount_paise > v_in - v_out then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001';
  end if;
  insert into public.tip_payouts (kitchen_id, amount_paise, note, created_by) values (p_kitchen, p_amount_paise, v_note, auth.uid())
  returning id into v_id;
  return v_id;
end $$;

revoke execute on function public.customer_payment_terms(uuid), public.owner_allow_part_payment(uuid, bigint, text, date),
  public.owner_cancel_part_payment(uuid), public.owner_payment_terms(uuid), public.owner_tip_box(uuid),
  public.owner_share_tips(uuid, bigint, text) from public, anon;
grant execute on function public.customer_payment_terms(uuid), public.owner_allow_part_payment(uuid, bigint, text, date),
  public.owner_cancel_part_payment(uuid), public.owner_payment_terms(uuid), public.owner_tip_box(uuid),
  public.owner_share_tips(uuid, bigint, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Settings: tips on/off (authenticator code, like other money settings)
-- ---------------------------------------------------------------------------
create or replace function public.owner_set_tips_enabled(p_kitchen uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_step_up(p_kitchen);
  if p_on is null then raise exception 'INVALID_SETTING' using errcode = 'P0001'; end if;
  update public.business_settings set tips_enabled = p_on where kitchen_id = p_kitchen;
end $$;
revoke execute on function public.owner_set_tips_enabled(uuid, boolean) from public, anon;
grant execute on function public.owner_set_tips_enabled(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. Late fee: never on a rest the owner agreed to (added to the next bill, or due later)
-- ---------------------------------------------------------------------------
create or replace function app.part_payment_protects(p_customer uuid, p_bill_generated timestamptz) returns text
language sql stable security definer set search_path = '' as $$
  -- 'exempt' = rest moved to the next bill; 'wait' = rest due on a later date; null = no agreement
  select case when a.remaining_mode = 'next_bill' then 'exempt'
              when a.remaining_due >= app.today() then 'wait' end
  from public.part_payment_allowances a
  where a.customer_id = p_customer and a.used_payment_id is not null and a.created_at >= p_bill_generated
  order by a.created_at desc limit 1
$$;

create or replace function app.run_billing_jobs() returns void
language plpgsql security definer set search_path = '' as $$
declare
  r record; v_out bigint; v_fee bigint; v_entry uuid; v_value int;
  v_bal bigint; v_own bigint; v_base bigint; v_outcome text; v_protect text;
begin
  -- 1. Reminder 2 days before a bill is due (also the promised late-fee warning).
  for r in
    select b.*, c.user_id, s.late_fee_enabled, s.late_fee_since, c.late_fee_mode
    from public.bills b
    join public.customers c on c.id = b.customer_id
    join public.business_settings s on s.kitchen_id = b.kitchen_id
    where b.due_date = app.today() + 2
  loop
    v_out := app.bill_outstanding(r.id);
    continue when v_out <= 0;
    perform app.notify(r.kitchen_id, r.user_id, 'due_reminder', 'Payment due ' || to_char(r.due_date, 'DD Mon'),
      app.rupees(v_out) || ' is due by ' || to_char(r.due_date, 'DD Mon') || ' (bill ' || r.bill_no || ').'
        || case when r.late_fee_enabled and r.late_fee_since is not null and r.generated_at::date >= r.late_fee_since
                     and r.late_fee_mode <> 'exempt' then ' A late fee applies after that date.' else '' end,
      jsonb_build_object('bill_id', r.id), 'due:' || r.id);
  end loop;

  -- 2. Late fee: one decision per bill (see section header).
  for r in
    select b.*, c.user_id, c.status as customer_status, c.late_fee_mode, c.late_fee_custom_value,
           s.late_fee_type, s.late_fee_value
    from public.bills b
    join public.customers c on c.id = b.customer_id
    join public.business_settings s on s.kitchen_id = b.kitchen_id
    where b.due_date < app.today()
      and s.late_fee_enabled and s.late_fee_since is not null and b.generated_at::date >= s.late_fee_since
      and not exists (select 1 from public.bill_late_fees f where f.bill_id = b.id)
    order by b.due_date, b.generated_at
  loop
    -- A UPI payment made by the due date may still be waiting for the owner: decide after they act.
    continue when exists (select 1 from public.payments p
                          where p.customer_id = r.customer_id and p.status = 'submitted' and p.paid_on <= r.due_date);
    -- A part payment the owner agreed to after this bill: the rest is never late before its date.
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
      -- balance on the due date (payments count on the day they were paid)
      select coalesce(sum(amount_paise), 0) into v_bal from public.ledger_entries
       where customer_id = r.customer_id and entry_date <= r.due_date;
      -- this bill's own new charges (meals, extras, late skips, minus reversals/discounts/waivers)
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
-- 10. Alerts in Marathi and Hindi
-- ---------------------------------------------------------------------------
insert into app.alert_templates (seq, pattern, mr, hi) values
(175, '^Part payment allowed$', 'काही रक्कम भरण्याची परवानगी', 'कुछ रक़म भरने की अनुमति'),
(176, '^You can pay (₹[0-9,.]+) now\. The remaining (₹[0-9,.]+) is added to your next bill\.$',
      'तुम्ही आता \1 भरू शकता. उरलेले \2 तुमच्या पुढच्या बिलात जोडले जातील.', 'आप अभी \1 भर सकते हैं। बाक़ी \2 आपके अगले बिल में जुड़ जाएँगे।'),
(177, '^You can pay (₹[0-9,.]+) now\. The remaining (₹[0-9,.]+) is due by ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2})\.$',
      'तुम्ही आता \1 भरू शकता. उरलेले \2 \3 पर्यंत भरायचे आहेत.', 'आप अभी \1 भर सकते हैं। बाक़ी \2 \3 तक भरने हैं।');
