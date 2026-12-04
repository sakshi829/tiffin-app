-- =============================================================================
-- 2800 BOX RETURNS (owner's request, 4 Dec 2026; decision T133)
-- After a meal is delivered, the customer must say where they kept the empty box.
--  * A set number of hours after delivery (default 3) the customer gets "Where is
--    your lunch box?" and the Today screen keeps a card on top until they answer.
--  * Twice a day (default 9 AM and 7 PM) a reminder lists how many boxes are still out.
--  * Charges (off until the owner switches them on, never for meals before that day):
--    after the free days (default 2) a small charge every day the box is still out;
--    after the "lost" day (default 7) a one-time lost-box charge on top, and the daily
--    charge stops. If a lost box comes back later, the lost-box charge is reversed.
--  * "Kept at …" pauses the charges (the box is waiting for pickup). If staff or the
--    owner can't find it there ("Not there"), the customer is asked again and the
--    charges continue.
--  * Owner sets everything in Business & rules; per customer: normal / exempt / custom.
-- Tests: 32-box-returns.test.mjs.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Settings (kitchen) and per-customer overrides
-- ---------------------------------------------------------------------------
alter table public.business_settings
  add column box_ask_after_hours   int    not null default 3       check (box_ask_after_hours between 0 and 24),
  add column box_reminder_morning  time   not null default '09:00',
  add column box_reminder_evening  time   not null default '19:00',
  add column box_fee_enabled       boolean not null default false,
  add column box_fee_since         date,
  add column box_free_days         int    not null default 2       check (box_free_days between 0 and 30),
  add column box_fee_per_day_paise bigint not null default 1000    check (box_fee_per_day_paise between 0 and 100000),
  add column box_lost_after_days   int    not null default 7       check (box_lost_after_days between 1 and 60),
  add column box_lost_fee_paise    bigint not null default 0       check (box_lost_fee_paise between 0 and 1000000),
  add constraint box_lost_after_free_days check (box_lost_after_days > box_free_days),
  add constraint box_reminders_in_order  check (box_reminder_morning < box_reminder_evening);

alter table public.customers
  add column box_fee_mode                  text not null default 'follow_global'
                                             check (box_fee_mode in ('follow_global','exempt','custom')),
  add column box_fee_custom_per_day_paise  bigint check (box_fee_custom_per_day_paise between 0 and 100000),
  add column box_lost_custom_fee_paise     bigint check (box_lost_custom_fee_paise between 0 and 1000000),
  add constraint box_fee_custom_values check (box_fee_mode <> 'custom'
    or (box_fee_custom_per_day_paise is not null and box_lost_custom_fee_paise is not null));

grant insert (box_fee_mode, box_fee_custom_per_day_paise, box_lost_custom_fee_paise) on public.customers to authenticated;
grant update (box_fee_mode, box_fee_custom_per_day_paise, box_lost_custom_fee_paise) on public.customers to authenticated;

-- ---------------------------------------------------------------------------
-- 2. "Not there": staff/owner looked where the customer said, the box wasn't there
-- ---------------------------------------------------------------------------
alter table public.box_movements drop constraint box_movements_kind_check;
alter table public.box_movements add constraint box_movements_kind_check
  check (kind in ('issued','kept_at','collected','not_found'));

-- Where a delivered meal's box is now: 'back' (collected), 'kept' (customer said where,
-- and nobody has since found it missing) or 'out'.
create or replace function app.box_state(p_order uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.box_movements x where x.order_id = p_order and x.kind = 'collected') then 'back'
    when (select x.kind from public.box_movements x where x.order_id = p_order and x.kind in ('kept_at','not_found')
          order by x.created_at desc, x.kind limit 1) = 'kept_at' then 'kept'
    else 'out' end
$$;

-- What the customer last said, unless the box was not found there afterwards.
create or replace function app.box_kept_text(p_order uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when x.kind = 'kept_at' then x.location_text end
  from public.box_movements x where x.order_id = p_order and x.kind in ('kept_at','not_found')
  order by x.created_at desc, x.kind limit 1
$$;

-- Boxes not back (owner 60 days, staff 7): "kept at" now respects "Not there".
create or replace function app.boxes_out(p_kitchen uuid, p_staff uuid, p_days int)
returns table (order_id uuid, order_date date, meal_slot text, customer_id uuid, customer_name text,
               location_path text, location_text text, kept_at text, kept_at_time timestamptz, days_out int)
language sql stable security definer set search_path = '' as $$
  select o.id, o.order_date, o.meal_slot, c.id, c.full_name,
         case when o.location_node_id is not null then app.location_path(o.location_node_id) end, o.location_text,
         k.location_text, k.created_at, (app.today() - o.order_date)::int
  from public.orders o
  join public.customers c on c.id = o.customer_id
  left join lateral (
    select bm.location_text, bm.created_at from public.box_movements bm
    where bm.order_id = o.id and bm.kind in ('kept_at','not_found') order by bm.created_at desc, bm.kind limit 1) k0 on true
  left join lateral (select case when k0.location_text is not null then k0.location_text end as location_text,
                            case when k0.location_text is not null then k0.created_at end as created_at) k on true
  where o.kitchen_id = p_kitchen and o.status = 'delivered'
    and o.order_date >= app.today() - p_days
    and (p_staff is null or o.assigned_staff_id = p_staff)
    and not exists (select 1 from public.box_movements x where x.order_id = o.id and x.kind = 'collected')
  order by k.created_at desc nulls last, o.order_date, c.full_name
$$;

create or replace function public.owner_boxes_out(p_kitchen uuid)
returns table (order_id uuid, order_date date, meal_slot text, customer_id uuid, customer_name text,
               location_path text, location_text text, kept_at text, kept_at_time timestamptz, days_out int)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_owner(p_kitchen);
  return query select * from app.boxes_out(p_kitchen, null, 60);
end $$;

-- ---------------------------------------------------------------------------
-- 3. Charges: two new ledger kinds and a record of each charge (append-only)
-- ---------------------------------------------------------------------------
alter table public.ledger_entries drop constraint ledger_entries_kind_check;
alter table public.ledger_entries add constraint ledger_entries_kind_check check (kind in
  ('meal','addon','late_skip','late_fee','payment','waiver','discount','adjustment','reversal','box_late','box_lost'));
alter table public.ledger_entries add constraint ledger_box_charge_shape
  check (kind not in ('box_late','box_lost') or (amount_paise > 0 and order_id is not null));

create table public.box_charges (
  id               uuid primary key default gen_random_uuid(),
  kitchen_id       uuid not null,
  customer_id      uuid not null,
  order_id         uuid not null,
  kind             text not null check (kind in ('late','lost')),
  charge_date      date not null,
  ledger_entry_id  uuid not null references public.ledger_entries(id),
  amount_paise     bigint not null check (amount_paise > 0),
  created_at       timestamptz not null default app.now(),
  unique (order_id, kind, charge_date),
  foreign key (customer_id, kitchen_id) references public.customers (id, kitchen_id),
  foreign key (order_id, kitchen_id)    references public.orders (id, kitchen_id)
);
create unique index box_charges_lost_once on public.box_charges (order_id) where kind = 'lost';
create trigger box_charges_immutable before update or delete on public.box_charges
  for each row execute function app.forbid_mutation();
alter table public.box_charges enable row level security;
grant select on public.box_charges to authenticated;
create policy read_own on public.box_charges for select to authenticated
  using (app.can_read_customer_row(kitchen_id, customer_id));

-- The rules that apply to one customer (kitchen settings, then their override).
create or replace function app.box_fee_terms(p_customer uuid)
returns table (fees_on boolean, since date, free_days int, per_day_paise bigint, lost_after_days int, lost_fee_paise bigint, ask_after_hours int)
language sql stable security definer set search_path = '' as $$
  select s.box_fee_enabled and s.box_fee_since is not null and c.box_fee_mode <> 'exempt', s.box_fee_since, s.box_free_days,
         case when c.box_fee_mode = 'custom' then c.box_fee_custom_per_day_paise else s.box_fee_per_day_paise end,
         s.box_lost_after_days,
         case when c.box_fee_mode = 'custom' then c.box_lost_custom_fee_paise else s.box_lost_fee_paise end,
         s.box_ask_after_hours
  from public.customers c join public.business_settings s on s.kitchen_id = c.kitchen_id
  where c.id = p_customer
$$;

-- ---------------------------------------------------------------------------
-- 4. Alerts
-- ---------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'meal_delivered','late_skip','closure','closure_cancelled','location_reminder','location_changed',
  'route_ready','payment_submitted','payment_confirmed','payment_rejected','bill_ready',
  'daily_summary','announcement','due_reminder','late_fee','low_balance','chat_message','referral_request','referral_decision',
  'expense_due','loyalty_reward','new_sign_in','join_request','join_decision',
  'box_reminder','box_fee'));
-- box_reminder and box_fee are not in app.mutable_kinds(): returning boxes is compulsory, charges are money.

-- A lost box came back: the lost-box charge is reversed (the daily charges stay).
create or replace function app.box_returned() returns trigger
language plpgsql security definer set search_path = '' as $$
declare ch record; c public.customers;
begin
  if new.kind <> 'collected' or new.order_id is null then return new; end if;
  for ch in
    select bc.*, o.meal_slot, o.order_date from public.box_charges bc join public.orders o on o.id = bc.order_id
    where bc.order_id = new.order_id and bc.kind = 'lost'
      and not exists (select 1 from public.ledger_entries r where r.reverses_entry_id = bc.ledger_entry_id)
  loop
    insert into public.ledger_entries (kitchen_id, customer_id, entry_date, kind, amount_paise, order_id, reverses_entry_id, note)
    values (ch.kitchen_id, ch.customer_id, app.today(), 'reversal', -ch.amount_paise, ch.order_id, ch.ledger_entry_id,
            'Box returned: lost-box charge cancelled');
    select * into c from public.customers where id = ch.customer_id;
    perform app.notify(ch.kitchen_id, c.user_id, 'box_fee', 'Box received',
      'Your ' || lower(app.slot_label(ch.meal_slot)) || ' box from ' || to_char(ch.order_date, 'Dy DD Mon') || ' is back. The '
        || app.rupees(ch.amount_paise) || ' lost-box charge is cancelled.',
      jsonb_build_object('order_id', ch.order_id), 'boxback:' || ch.order_id);
  end loop;
  return new;
end $$;
create trigger box_movements_returned after insert on public.box_movements
  for each row execute function app.box_returned();

-- ---------------------------------------------------------------------------
-- 5. Scheduled job (every 15 minutes): ask, remind, charge
-- ---------------------------------------------------------------------------
create or replace function app.run_box_jobs() returns void
language plpgsql security definer set search_path = '' as $$
declare r record; v_entry uuid; v_slot text; v_day text;
begin
  -- 1. "Where is your lunch box?" once per meal, the set hours after delivery.
  for r in
    select o.id, o.kitchen_id, o.meal_slot, o.order_date, c.user_id
    from public.orders o
    join public.customers c on c.id = o.customer_id
    join public.business_settings s on s.kitchen_id = o.kitchen_id
    where o.status = 'delivered' and o.order_date >= app.today() - 2
      and o.delivered_at <= app.now() - make_interval(hours => s.box_ask_after_hours)
      and c.user_id is not null and c.status <> 'archived'
      and app.box_state(o.id) = 'out'
  loop
    v_slot := lower(app.slot_label(r.meal_slot));
    perform app.notify(r.kitchen_id, r.user_id, 'box_reminder', 'Where is your ' || v_slot || ' box?',
      'Tell us where you kept your ' || v_slot || ' box from ' || to_char(r.order_date, 'Dy DD Mon') || ' so we can collect it.',
      jsonb_build_object('order_id', r.id, 'date', r.order_date, 'meal_slot', r.meal_slot), 'boxask:' || r.id);
  end loop;

  -- 2. Twice a day, within an hour after each reminder time: how many boxes are still out.
  --    (Boxes asked about less than an hour ago wait for the next one.)
  for r in
    select c.id as customer_id, c.kitchen_id, c.user_id, count(*)::int as n,
           case when (app.now() at time zone 'Asia/Kolkata')::time >= s.box_reminder_evening then 'pm' else 'am' end as part
    from public.orders o
    join public.customers c on c.id = o.customer_id
    join public.business_settings s on s.kitchen_id = o.kitchen_id
    where o.status = 'delivered' and o.order_date >= app.today() - 60
      and o.delivered_at <= app.now() - make_interval(hours => s.box_ask_after_hours) - interval '1 hour'
      and c.user_id is not null and c.status <> 'archived'
      and app.box_state(o.id) = 'out'
      and (   (app.now() at time zone 'Asia/Kolkata')::time >= s.box_reminder_morning
              and (app.now() at time zone 'Asia/Kolkata')::time <  s.box_reminder_morning + interval '1 hour'
           or (app.now() at time zone 'Asia/Kolkata')::time >= s.box_reminder_evening
              and (app.now() at time zone 'Asia/Kolkata')::time <  s.box_reminder_evening + interval '1 hour')
    group by c.id, c.kitchen_id, c.user_id, s.box_reminder_evening
  loop
    perform app.notify(r.kitchen_id, r.user_id, 'box_reminder',
      case when r.n = 1 then 'Please return your tiffin box' else 'Please return your tiffin boxes' end,
      case when r.n = 1 then '1 box not returned yet. Keep it at your delivery place and tell us in the app.'
           else r.n || ' boxes not returned yet. Keep them at your delivery place and tell us in the app.' end,
      '{}'::jsonb, 'boxrem:' || r.customer_id || ':' || app.today() || ':' || r.part);
  end loop;

  -- 3. Charges for boxes still out (never for meals before charges were switched on).
  for r in
    select o.id as order_id, o.kitchen_id, o.customer_id, o.meal_slot, o.order_date, c.user_id,
           (app.today() - o.order_date)::int as days_out, t.free_days, t.per_day_paise, t.lost_after_days, t.lost_fee_paise
    from public.orders o
    join public.customers c on c.id = o.customer_id
    cross join lateral app.box_fee_terms(c.id) t
    where o.status = 'delivered' and t.fees_on and o.order_date >= t.since
      and o.order_date >= app.today() - 60 and c.status <> 'archived'
      and app.today() - o.order_date > t.free_days
      and app.box_state(o.id) = 'out'
      and not exists (select 1 from public.box_charges bc where bc.order_id = o.id and bc.kind = 'lost')
    order by o.order_date, o.id
  loop
    v_slot := lower(app.slot_label(r.meal_slot));
    v_day := to_char(r.order_date, 'Dy DD Mon');
    if r.days_out >= r.lost_after_days then
      continue when r.lost_fee_paise <= 0;
      insert into public.ledger_entries (kitchen_id, customer_id, entry_date, kind, amount_paise, order_id, note)
      values (r.kitchen_id, r.customer_id, app.today(), 'box_lost', r.lost_fee_paise, r.order_id,
              'Box not returned in ' || r.days_out || ' days (' || app.slot_label(r.meal_slot) || ' ' || to_char(r.order_date, 'DD Mon') || ')')
      returning id into v_entry;
      insert into public.box_charges (kitchen_id, customer_id, order_id, kind, charge_date, ledger_entry_id, amount_paise)
      values (r.kitchen_id, r.customer_id, r.order_id, 'lost', app.today(), v_entry, r.lost_fee_paise);
      perform app.notify(r.kitchen_id, r.user_id, 'box_fee', 'Box charge added',
        app.rupees(r.lost_fee_paise) || ' added: your ' || v_slot || ' box from ' || v_day || ' was not returned in ' || r.days_out || ' days.',
        jsonb_build_object('order_id', r.order_id), 'boxlost:' || r.order_id);
    elsif r.per_day_paise > 0
          and not exists (select 1 from public.box_charges bc where bc.order_id = r.order_id and bc.kind = 'late' and bc.charge_date = app.today()) then
      insert into public.ledger_entries (kitchen_id, customer_id, entry_date, kind, amount_paise, order_id, note)
      values (r.kitchen_id, r.customer_id, app.today(), 'box_late', r.per_day_paise, r.order_id,
              'Box not returned (' || app.slot_label(r.meal_slot) || ' ' || to_char(r.order_date, 'DD Mon') || ')')
      returning id into v_entry;
      insert into public.box_charges (kitchen_id, customer_id, order_id, kind, charge_date, ledger_entry_id, amount_paise)
      values (r.kitchen_id, r.customer_id, r.order_id, 'late', app.today(), v_entry, r.per_day_paise);
      perform app.notify(r.kitchen_id, r.user_id, 'box_fee', 'Box charge started',
        app.rupees(r.per_day_paise) || ' a day is being added until your ' || v_slot || ' box from ' || v_day || ' comes back.',
        jsonb_build_object('order_id', r.order_id), 'boxlate:' || r.order_id);   -- once per box, not every day
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Customer: boxes to tell us about, and "kept at" for up to 60 days
-- ---------------------------------------------------------------------------
create or replace function public.customer_boxes_to_return(p_kitchen uuid)
returns table (order_id uuid, order_date date, meal_slot text, delivered_at timestamptz, place text, days_out int,
               not_found_at timestamptz, free_until date, fees_on boolean, per_day_paise bigint,
               lost_after_days int, lost_fee_paise bigint, charged_paise bigint)
language plpgsql stable security definer set search_path = '' as $$
declare v_customer uuid := app.my_customer_id(p_kitchen);
begin
  if v_customer is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return query
  select o.id, o.order_date, o.meal_slot, o.delivered_at,
         nullif(concat_ws(' ',
           case when o.location_node_id is not null then app.location_path(o.location_node_id) end,
           case when o.location_text is not null then
             case when o.location_node_id is not null then '(' || o.location_text || ')' else o.location_text end end), ''),
         (app.today() - o.order_date)::int,
         (select max(x.created_at) from public.box_movements x where x.order_id = o.id and x.kind = 'not_found'),
         o.order_date + t.free_days,
         t.fees_on and o.order_date >= t.since,
         t.per_day_paise, t.lost_after_days, t.lost_fee_paise,
         coalesce((select sum(bc.amount_paise) from public.box_charges bc where bc.order_id = o.id), 0)::bigint
  from public.orders o
  cross join lateral app.box_fee_terms(o.customer_id) t
  where o.customer_id = v_customer and o.status = 'delivered' and o.order_date >= app.today() - 60
    and o.delivered_at <= app.now() - make_interval(hours => t.ask_after_hours)
    and app.box_state(o.id) = 'out'
  order by o.order_date, case o.meal_slot when 'lunch' then 0 else 1 end;
end $$;

create or replace function public.customer_mark_box_kept(p_order uuid, p_location_text text, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_text text := app.clean_text(p_location_text, 120); v_id uuid;
begin
  o := app.lock_my_order(p_order);
  if o.status <> 'delivered' or o.order_date < app.today() - 60 then
    raise exception 'ORDER_NOT_DELIVERED' using errcode = 'P0001';
  end if;
  if v_text is null then raise exception 'LOCATION_REQUIRED' using errcode = 'P0001'; end if;
  if p_idempotency_key is not null then
    select id into v_id from public.box_movements where kitchen_id = o.kitchen_id and idempotency_key = p_idempotency_key;
    if v_id is not null then return jsonb_build_object('movement_id', v_id); end if;
  end if;
  if app.box_state(o.id) = 'back' then raise exception 'BOX_ALREADY_BACK' using errcode = 'P0001'; end if;
  insert into public.box_movements (kitchen_id, customer_id, order_id, kind, location_text, actor_user_id, actor_role, idempotency_key)
  values (o.kitchen_id, o.customer_id, o.id, 'kept_at', v_text, auth.uid(), 'customer', p_idempotency_key)
  returning id into v_id;
  return jsonb_build_object('movement_id', v_id);
end $$;

-- What the meal card shows: the place, unless the box was not found there afterwards.
create or replace function public.customer_my_orders(p_kitchen uuid, p_from date, p_to date)
returns table (
  order_id uuid, order_date date, meal_slot text, status text, tiffin_type_id uuid, tiffin_type_name text, is_veg boolean,
  unit_price_paise bigint, addons jsonb, location_node_id uuid, location_text text, location_path text,
  location_updated_at timestamptz, delivery_at timestamptz, addon_cutoff_at timestamptz, location_cutoff_at timestamptz,
  late_skip_charged boolean, delivered_at timestamptz, box_kept_at text
)
language plpgsql stable security definer set search_path = '' as $$
declare v_customer uuid := app.my_customer_id(p_kitchen);
begin
  if v_customer is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62
     or p_from < app.today() - 62 or p_to > app.today() + 31 then
    raise exception 'INVALID_DATES' using errcode = 'P0001';
  end if;
  return query
  select o.id, o.order_date, o.meal_slot, o.status, tt.id, tt.name, tt.is_veg, o.unit_price_paise,
         coalesce((select jsonb_agg(jsonb_build_object(
                     'addon_id', a.id, 'item_id', a.item_id, 'name', it.name, 'qty', a.qty,
                     'unit_price_paise', a.unit_price_paise, 'requested_by_role', a.requested_by_role) order by it.name)
                   from public.order_addons a join public.items it on it.id = a.item_id
                   where a.order_id = o.id and a.status = 'accepted'), '[]'::jsonb),
         o.location_node_id, o.location_text,
         case when o.location_node_id is not null then app.location_path(o.location_node_id) end,
         o.location_updated_at,
         st.delivery_at, st.addon_cutoff_at, st.location_cutoff_at,
         o.late_skip_charged, o.delivered_at,
         app.box_kept_text(o.id)
  from public.orders o
  join public.tiffin_types tt on tt.id = o.tiffin_type_id
  cross join lateral app.slot_times(o.kitchen_id, o.order_date, o.meal_slot) st
  where o.customer_id = v_customer and o.order_date between p_from and p_to
  order by o.order_date, case o.meal_slot when 'lunch' then 0 else 1 end;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Staff / owner: "Not there"
-- ---------------------------------------------------------------------------
create or replace function app.box_not_found(o public.orders, p_role text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_kept text; c public.customers; v_slot text := lower(app.slot_label(o.meal_slot));
begin
  if o.status <> 'delivered' then raise exception 'ORDER_NOT_DELIVERED' using errcode = 'P0001'; end if;
  if p_idempotency_key is not null then
    select id into v_id from public.box_movements where kitchen_id = o.kitchen_id and idempotency_key = p_idempotency_key;
    if v_id is not null then return jsonb_build_object('movement_id', v_id); end if;
  end if;
  if app.box_state(o.id) = 'back' then raise exception 'BOX_ALREADY_BACK' using errcode = 'P0001'; end if;
  v_kept := app.box_kept_text(o.id);
  insert into public.box_movements (kitchen_id, customer_id, order_id, kind, actor_user_id, actor_role, idempotency_key)
  values (o.kitchen_id, o.customer_id, o.id, 'not_found', auth.uid(), p_role, p_idempotency_key)
  returning id into v_id;
  select * into c from public.customers where id = o.customer_id;
  perform app.notify(o.kitchen_id, c.user_id, 'box_reminder', 'Box not found',
    'We could not find your ' || v_slot || ' box from ' || to_char(o.order_date, 'Dy DD Mon')
      || coalesce(' at ' || v_kept, '') || '. Please tell us where it is.',
    jsonb_build_object('order_id', o.id, 'date', o.order_date, 'meal_slot', o.meal_slot), 'boxmissing:' || v_id);
  return jsonb_build_object('movement_id', v_id);
end $$;
revoke all on function app.box_not_found(public.orders, text, text) from public;

create or replace function public.staff_box_not_found(p_order uuid, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; s public.staff_members;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  s := app.my_staff(o.kitchen_id);
  if s.id is null or s.role not in ('delivery','kitchen_delivery') or o.assigned_staff_id is distinct from s.id
     or o.order_date < app.today() - 7 then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return app.box_not_found(o, 'staff', p_idempotency_key);
end $$;

create or replace function public.owner_box_not_found(p_order uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app.require_owner(o.kitchen_id);
  return app.box_not_found(o, 'owner', null);
end $$;

revoke execute on function public.customer_boxes_to_return(uuid), public.staff_box_not_found(uuid, text),
  public.owner_box_not_found(uuid) from public, anon;
grant execute on function public.customer_boxes_to_return(uuid), public.staff_box_not_found(uuid, text),
  public.owner_box_not_found(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Settings function: the box rules join the allowed list (authenticator code needed, as before)
-- ---------------------------------------------------------------------------
create or replace function public.owner_update_settings(p_kitchen uuid, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  k text;
  allowed constant text[] := array['display_name','upi_id','upi_qr_path','signup_mode','free_late_skips_per_month',
    'late_skip_charge_percent','late_fee_enabled','late_fee_grace_days','late_fee_type','late_fee_value',
    'low_balance_threshold_paise','media_retention_days','order_horizon_days','contact_phone',
    'box_ask_after_hours','box_reminder_morning','box_reminder_evening','box_fee_enabled','box_free_days',
    'box_fee_per_day_paise','box_lost_after_days','box_lost_fee_paise'];
begin
  perform app.require_step_up(p_kitchen);
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'INVALID_SETTING' using errcode = 'P0001'; end if;
  for k in select jsonb_object_keys(p) loop
    if not k = any (allowed) then raise exception 'INVALID_SETTING' using errcode = 'P0001', detail = k; end if;
  end loop;
  for k in select unnest(array['box_reminder_morning','box_reminder_evening']) loop
    if p ? k and coalesce(p ->> k, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      raise exception 'INVALID_SETTING' using errcode = 'P0001', detail = k;
    end if;
  end loop;
  update public.business_settings b set
      display_name                = case when p ? 'display_name' then app.clean_text(p ->> 'display_name', 100) else b.display_name end,
      upi_id                      = case when p ? 'upi_id' then nullif(btrim(p ->> 'upi_id'), '') else b.upi_id end,
      upi_qr_path                 = case when p ? 'upi_qr_path' then p ->> 'upi_qr_path' else b.upi_qr_path end,
      signup_mode                 = case when p ? 'signup_mode' then p ->> 'signup_mode' else b.signup_mode end,
      free_late_skips_per_month   = case when p ? 'free_late_skips_per_month' then (p ->> 'free_late_skips_per_month')::int else b.free_late_skips_per_month end,
      late_skip_charge_percent    = case when p ? 'late_skip_charge_percent' then (p ->> 'late_skip_charge_percent')::int else b.late_skip_charge_percent end,
      late_fee_enabled            = case when p ? 'late_fee_enabled' then (p ->> 'late_fee_enabled')::boolean else b.late_fee_enabled end,
      late_fee_since              = case when p ? 'late_fee_enabled' and (p ->> 'late_fee_enabled')::boolean and not b.late_fee_enabled
                                         then app.today()
                                         when p ? 'late_fee_enabled' and not (p ->> 'late_fee_enabled')::boolean then null
                                         else b.late_fee_since end,
      late_fee_grace_days         = case when p ? 'late_fee_grace_days' then (p ->> 'late_fee_grace_days')::int else b.late_fee_grace_days end,
      late_fee_type               = case when p ? 'late_fee_type' then p ->> 'late_fee_type' else b.late_fee_type end,
      late_fee_value              = case when p ? 'late_fee_value' then (p ->> 'late_fee_value')::int else b.late_fee_value end,
      low_balance_threshold_paise = case when p ? 'low_balance_threshold_paise' then (p ->> 'low_balance_threshold_paise')::bigint else b.low_balance_threshold_paise end,
      media_retention_days        = case when p ? 'media_retention_days' then (p ->> 'media_retention_days')::int else b.media_retention_days end,
      order_horizon_days          = case when p ? 'order_horizon_days' then (p ->> 'order_horizon_days')::int else b.order_horizon_days end,
      contact_phone               = case when p ? 'contact_phone' then nullif(btrim(p ->> 'contact_phone'), '') else b.contact_phone end,
      box_ask_after_hours         = case when p ? 'box_ask_after_hours' then (p ->> 'box_ask_after_hours')::int else b.box_ask_after_hours end,
      box_reminder_morning        = case when p ? 'box_reminder_morning' then (p ->> 'box_reminder_morning')::time else b.box_reminder_morning end,
      box_reminder_evening        = case when p ? 'box_reminder_evening' then (p ->> 'box_reminder_evening')::time else b.box_reminder_evening end,
      box_fee_enabled             = case when p ? 'box_fee_enabled' then (p ->> 'box_fee_enabled')::boolean else b.box_fee_enabled end,
      -- charges only ever apply to meals from the day they were switched on (never backwards)
      box_fee_since               = case when p ? 'box_fee_enabled' and (p ->> 'box_fee_enabled')::boolean and not b.box_fee_enabled
                                         then app.today()
                                         when p ? 'box_fee_enabled' and not (p ->> 'box_fee_enabled')::boolean then null
                                         else b.box_fee_since end,
      box_free_days               = case when p ? 'box_free_days' then (p ->> 'box_free_days')::int else b.box_free_days end,
      box_fee_per_day_paise       = case when p ? 'box_fee_per_day_paise' then (p ->> 'box_fee_per_day_paise')::bigint else b.box_fee_per_day_paise end,
      box_lost_after_days         = case when p ? 'box_lost_after_days' then (p ->> 'box_lost_after_days')::int else b.box_lost_after_days end,
      box_lost_fee_paise          = case when p ? 'box_lost_fee_paise' then (p ->> 'box_lost_fee_paise')::bigint else b.box_lost_fee_paise end
  where b.kitchen_id = p_kitchen;
end $$;

-- ---------------------------------------------------------------------------
-- 9. Alerts in Marathi and Hindi (same template table as 2300)
-- ---------------------------------------------------------------------------
insert into app.alert_templates (seq, pattern, mr, hi) values
(150, '^Where is your lunch box\?$', 'तुमचा दुपारचा डबा कुठे आहे?', 'आपका दोपहर का डिब्बा कहाँ है?'),
(151, '^Where is your dinner box\?$', 'तुमचा रात्रीचा डबा कुठे आहे?', 'आपका रात का डिब्बा कहाँ है?'),
(152, '^Tell us where you kept your lunch box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) so we can collect it\.$',
      '\1 चा दुपारचा डबा कुठे ठेवला ते सांगा, म्हणजे आम्ही तो घेऊन जाऊ.', '\1 का दोपहर का डिब्बा कहाँ रखा, बताएँ ताकि हम उसे ले जा सकें।'),
(153, '^Tell us where you kept your dinner box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) so we can collect it\.$',
      '\1 चा रात्रीचा डबा कुठे ठेवला ते सांगा, म्हणजे आम्ही तो घेऊन जाऊ.', '\1 का रात का डिब्बा कहाँ रखा, बताएँ ताकि हम उसे ले जा सकें।'),
(154, '^Please return your tiffin box$', 'कृपया तुमचा डबा परत करा', 'कृपया अपना डिब्बा लौटाएँ'),
(155, '^Please return your tiffin boxes$', 'कृपया तुमचे डबे परत करा', 'कृपया अपने डिब्बे लौटाएँ'),
(156, '^1 box not returned yet\. Keep it at your delivery place and tell us in the app\.$',
      '1 डबा अजून परत आला नाही. तो तुमच्या डिलिव्हरीच्या ठिकाणी ठेवा आणि ॲपमध्ये सांगा.',
      '1 डिब्बा अभी लौटा नहीं है। उसे अपनी डिलीवरी की जगह पर रखें और ऐप में बताएँ।'),
(157, '^([0-9]+) boxes not returned yet\. Keep them at your delivery place and tell us in the app\.$',
      '\1 डबे अजून परत आले नाहीत. ते तुमच्या डिलिव्हरीच्या ठिकाणी ठेवा आणि ॲपमध्ये सांगा.',
      '\1 डिब्बे अभी लौटे नहीं हैं। उन्हें अपनी डिलीवरी की जगह पर रखें और ऐप में बताएँ।'),
(158, '^Box not found$', 'डबा सापडला नाही', 'डिब्बा नहीं मिला'),
(159, '^We could not find your lunch box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) at (.+)\. Please tell us where it is\.$',
      '\1 चा तुमचा दुपारचा डबा \2 इथे सापडला नाही. कृपया तो कुठे आहे ते सांगा.', '\1 का आपका दोपहर का डिब्बा \2 पर नहीं मिला। कृपया बताएँ वह कहाँ है।'),
(160, '^We could not find your dinner box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) at (.+)\. Please tell us where it is\.$',
      '\1 चा तुमचा रात्रीचा डबा \2 इथे सापडला नाही. कृपया तो कुठे आहे ते सांगा.', '\1 का आपका रात का डिब्बा \2 पर नहीं मिला। कृपया बताएँ वह कहाँ है।'),
(161, '^We could not find your lunch box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2})\. Please tell us where it is\.$',
      '\1 चा तुमचा दुपारचा डबा सापडला नाही. कृपया तो कुठे आहे ते सांगा.', '\1 का आपका दोपहर का डिब्बा नहीं मिला। कृपया बताएँ वह कहाँ है।'),
(162, '^We could not find your dinner box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2})\. Please tell us where it is\.$',
      '\1 चा तुमचा रात्रीचा डबा सापडला नाही. कृपया तो कुठे आहे ते सांगा.', '\1 का आपका रात का डिब्बा नहीं मिला। कृपया बताएँ वह कहाँ है।'),
(163, '^Box charge started$', 'डब्याचे पैसे सुरू', 'डिब्बे का शुल्क शुरू'),
(164, '^(₹[0-9,.]+) a day is being added until your lunch box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) comes back\.$',
      '\2 चा दुपारचा डबा परत येईपर्यंत रोज \1 लागतील.', '\2 का दोपहर का डिब्बा लौटने तक रोज़ \1 लगेंगे।'),
(165, '^(₹[0-9,.]+) a day is being added until your dinner box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) comes back\.$',
      '\2 चा रात्रीचा डबा परत येईपर्यंत रोज \1 लागतील.', '\2 का रात का डिब्बा लौटने तक रोज़ \1 लगेंगे।'),
(166, '^Box charge added$', 'डब्याचे पैसे लावले', 'डिब्बे का शुल्क जोड़ा गया'),
(167, '^(₹[0-9,.]+) added: your lunch box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) was not returned in ([0-9]+) days\.$',
      '\1 लावले: \2 चा तुमचा दुपारचा डबा \3 दिवसांत परत आला नाही.', '\1 जोड़े गए: \2 का आपका दोपहर का डिब्बा \3 दिन में नहीं लौटा।'),
(168, '^(₹[0-9,.]+) added: your dinner box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) was not returned in ([0-9]+) days\.$',
      '\1 लावले: \2 चा तुमचा रात्रीचा डबा \3 दिवसांत परत आला नाही.', '\1 जोड़े गए: \2 का आपका रात का डिब्बा \3 दिन में नहीं लौटा।'),
(169, '^Box received$', 'डबा परत मिळाला', 'डिब्बा वापस मिला'),
(170, '^Your lunch box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) is back\. The (₹[0-9,.]+) lost-box charge is cancelled\.$',
      '\1 चा तुमचा दुपारचा डबा परत आला. हरवलेल्या डब्याचे \2 रद्द केले.', '\1 का आपका दोपहर का डिब्बा वापस आ गया। खोए डिब्बे के \2 रद्द कर दिए गए।'),
(171, '^Your dinner box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) is back\. The (₹[0-9,.]+) lost-box charge is cancelled\.$',
      '\1 चा तुमचा रात्रीचा डबा परत आला. हरवलेल्या डब्याचे \2 रद्द केले.', '\1 का आपका रात का डिब्बा वापस आ गया। खोए डिब्बे के \2 रद्द कर दिए गए।');

-- ---------------------------------------------------------------------------
-- 10. Schedule (where pg_cron exists): every 15 minutes.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    perform cron.schedule('box-jobs', '*/15 * * * *', 'select app.run_box_jobs()');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 11. A customer's box charge override is a money rule: authenticator code, like the late fee override
-- ---------------------------------------------------------------------------
create or replace function app.customers_step_up() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user <> 'authenticated' then return new; end if;
  if tg_op = 'INSERT' then
    if new.status = 'archived' or new.late_fee_mode <> 'follow_global' or new.late_fee_custom_value is not null
       or new.late_skip_free_override is not null or new.late_skip_charge_percent_override is not null
       or new.box_fee_mode <> 'follow_global' or new.box_fee_custom_per_day_paise is not null or new.box_lost_custom_fee_paise is not null then
      perform app.direct_write_step_up(new.kitchen_id);
    end if;
  elsif (old.status = 'archived') <> (new.status = 'archived')
     or old.late_fee_mode is distinct from new.late_fee_mode
     or old.late_fee_custom_value is distinct from new.late_fee_custom_value
     or old.late_skip_free_override is distinct from new.late_skip_free_override
     or old.late_skip_charge_percent_override is distinct from new.late_skip_charge_percent_override
     or old.box_fee_mode is distinct from new.box_fee_mode
     or old.box_fee_custom_per_day_paise is distinct from new.box_fee_custom_per_day_paise
     or old.box_lost_custom_fee_paise is distinct from new.box_lost_custom_fee_paise then
    perform app.direct_write_step_up(new.kitchen_id);
  end if;
  return new;
end $$;
