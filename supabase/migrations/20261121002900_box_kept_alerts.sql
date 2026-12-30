-- =============================================================================
-- 2900 "WHERE IS THE BOX" REACHES OWNER AND STAFF (owner's request, 30 Dec 2026; T137)
-- When a customer says where they kept the empty box, the delivery person of that
-- meal and the owner get an alert at once ("Box kept: Priya" / "Priya's lunch box
-- from Tue 01 Dec is at: Ward 5."). Both can switch it off in their alert settings.
-- Tests: 33-box-kept-alerts.test.mjs.
-- =============================================================================

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'meal_delivered','late_skip','closure','closure_cancelled','location_reminder','location_changed',
  'route_ready','payment_submitted','payment_confirmed','payment_rejected','bill_ready',
  'daily_summary','announcement','due_reminder','late_fee','low_balance','chat_message','referral_request','referral_decision',
  'expense_due','loyalty_reward','new_sign_in','join_request','join_decision',
  'box_reminder','box_fee','box_kept'));

create or replace function app.mutable_kinds() returns text[]
language sql immutable set search_path = '' as $$
  select array['location_reminder','meal_delivered','route_ready','location_changed','late_skip','daily_summary',
               'payment_submitted','low_balance','chat_message','referral_request','expense_due','loyalty_reward','join_request',
               'box_kept']
$$;

create or replace function app.box_kept_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o public.orders; c public.customers; v_staff uuid; v_title text; v_body text; v_data jsonb;
begin
  if new.kind <> 'kept_at' or new.order_id is null then return new; end if;
  select * into o from public.orders where id = new.order_id;
  select * into c from public.customers where id = new.customer_id;
  v_title := 'Box kept: ' || c.full_name;
  v_body := c.full_name || '''s ' || lower(app.slot_label(o.meal_slot)) || ' box from ' || to_char(o.order_date, 'Dy DD Mon')
            || ' is at: ' || coalesce(new.location_text, '-') || '.';
  v_data := jsonb_build_object('order_id', o.id, 'date', o.order_date, 'meal_slot', o.meal_slot);
  if o.assigned_staff_id is not null then
    select user_id into v_staff from public.staff_members where id = o.assigned_staff_id and active;
    perform app.notify(o.kitchen_id, v_staff, 'box_kept', v_title, v_body, v_data, 'boxkept:' || new.id || ':staff');
  end if;
  perform app.notify_owners(o.kitchen_id, 'box_kept', v_title, v_body, v_data, 'boxkept:' || new.id);
  return new;
end $$;
create trigger box_movements_kept_notify after insert on public.box_movements
  for each row execute function app.box_kept_notify();

insert into app.alert_templates (seq, pattern, mr, hi) values
(172, '^Box kept: (.+)$', 'डबा ठेवला: \1', 'डिब्बा रखा: \1'),
(173, '^(.+)''s lunch box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) is at: (.+)\.$',
      '\1 यांचा \2 चा दुपारचा डबा इथे आहे: \3.', '\1 का \2 का दोपहर का डिब्बा यहाँ है: \3।'),
(174, '^(.+)''s dinner box from ([A-Z][a-z]{2} [0-9]{2} [A-Z][a-z]{2}) is at: (.+)\.$',
      '\1 यांचा \2 चा रात्रीचा डबा इथे आहे: \3.', '\1 का \2 का रात का डिब्बा यहाँ है: \3।');
