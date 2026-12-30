-- ---------------------------------------------------------------------------
-- Undoing a day off brings back each meal exactly as the customer left it
-- (found on staging, 30 Dec 2026).
--
-- Before: a meal came back as "skipped" whenever a leave covered its date. A
-- customer who took one day of a leave back ("I want it back") lost that meal
-- again when the owner added and then undid a day off: no food, no warning.
-- Mirror case: a customer who cancelled their leave while the kitchen was
-- closed still got "skipped" back.
--
-- Now: the status saved when the day off was added wins. A leave only changes
-- it if the customer made or cancelled that leave after the day off was added
-- (while the meal was closed, the leave could not touch it).
-- ---------------------------------------------------------------------------
create or replace function public.owner_cancel_closure(p_closure uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare cl public.closures;
begin
  select * into cl from public.closures where id = p_closure for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app.require_owner(cl.kitchen_id);
  if cl.cancelled_at is not null then return; end if;
  if cl.closure_date < app.today() then raise exception 'PAST_DATE' using errcode = 'P0001'; end if;
  update public.closures set cancelled_at = app.now() where id = cl.id;
  -- A late skip's charge was refunded by the closure; it comes back as a plain (free) skip.
  update public.orders o
     set status = case
       -- made while closed (no saved status): follow the leave, as before
       when o.status_before_closure is null then
         case when app.skip_covers(o.customer_id, o.order_date, o.meal_slot) then 'skipped' else 'scheduled' end
       -- skipped before the day off: stays skipped, unless the customer cancelled that leave since
       when o.status_before_closure in ('skipped','skipped_late') then
         case when not app.skip_covers(o.customer_id, o.order_date, o.meal_slot)
                   and exists (select 1 from public.customer_skips s
                                where s.customer_id = o.customer_id and s.cancelled_at > cl.created_at
                                  and o.order_date between s.from_date and s.to_date
                                  and (s.meal_slot is null or s.meal_slot = o.meal_slot))
              then 'scheduled' else 'skipped' end
       -- wanted before the day off: stays wanted, unless the customer took leave since
       else
         case when exists (select 1 from public.customer_skips s
                            where s.customer_id = o.customer_id and s.cancelled_at is null and s.created_at > cl.created_at
                              and o.order_date between s.from_date and s.to_date
                              and (s.meal_slot is null or s.meal_slot = o.meal_slot))
              then 'skipped' else 'scheduled' end
     end
   where o.kitchen_id = cl.kitchen_id and o.order_date = cl.closure_date
     and (cl.meal_slot is null or o.meal_slot = cl.meal_slot)
     and o.status = 'cancelled_closure'
     and not app.closure_covers(o.kitchen_id, o.order_date, o.meal_slot);
end $$;

revoke all on function public.owner_cancel_closure(uuid) from public, anon;
grant execute on function public.owner_cancel_closure(uuid) to authenticated;
