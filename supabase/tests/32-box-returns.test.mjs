// Box returns (2800, T133): ask after delivery, remind twice a day, daily charge after the
// free days, lost-box charge on the lost day (reversed if the box comes back), "kept at"
// pauses charges, "Not there" asks again, per-customer exempt/custom, never retroactive.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorld, IST } from './helpers/world.mjs';
import { rejects } from './helpers/db.mjs';

let w, t, u, oA, oB;
const jobs = () => t.sql('select app.run_box_jobs()');
const at = (date, hhmm) => t.setNow(IST(date, hhmm));
const alerts = (user, kind) => t.as(user, 'select title, body from public.notifications where kind = $1 order by created_at, title', [kind]);
const charges = (order) => t.sql(`select kind, charge_date::text as day, amount_paise::int as amt from public.box_charges where order_id = $1 order by charge_date, kind`, [order]);
const ledger = (order) => t.sql(`select kind, amount_paise::int as amt from public.ledger_entries where order_id = $1 and kind in ('box_late','box_lost','reversal') order by created_at, kind`, [order]);
const toReturn = (user) => t.as(user, 'select * from public.customer_boxes_to_return($1)', [w.k1]);
const boxesOut = () => t.as(u.owner, 'select * from public.owner_boxes_out($1)', [w.k1]);
// orders exist for 1-8 Dec; later days are generated like the nightly job does
const orderOn = async (cust, date, slot) => { await t.sql('select app.generate_orders($1, $2::date, $2::date, null)', [w.k1, date]); return w.order(cust, date, slot); };
const settings = (json) => t.call(u.owner, `public.owner_update_settings($1, $2::jsonb)`, [w.k1, JSON.stringify(json)]);

before(async () => {
  w = await buildWorld(); t = w.t; u = w.u;
  oA = await w.order(w.cust.A, '2026-12-01', 'lunch');
  oB = await w.order(w.cust.B, '2026-12-01', 'lunch');
});
after(async () => { await t.close(); });

test('box rules: defaults, owner changes them (authenticator code), wrong values refused, others cannot', async () => {
  const [s] = await t.sql(`select box_ask_after_hours, box_reminder_morning::text m, box_reminder_evening::text e, box_fee_enabled,
                                  box_free_days, box_fee_per_day_paise::int fee, box_lost_after_days, box_lost_fee_paise::int lost
                           from public.business_settings where kitchen_id = $1`, [w.k1]);
  assert.deepEqual(s, { box_ask_after_hours: 3, m: '09:00:00', e: '19:00:00', box_fee_enabled: false, box_free_days: 2, fee: 1000, box_lost_after_days: 7, lost: 0 });
  await rejects(settings({ box_reminder_morning: '9 am' }), 'INVALID_SETTING');
  await rejects(settings({ box_reminder_morning: '20:00' }), 'check constraint');          // morning after evening
  await rejects(settings({ box_free_days: 7 }), 'check constraint');                       // lost day must be after the free days
  await rejects(settings({ box_fee_per_day_paise: 100001 }), 'check constraint');
  await rejects(t.call(u.custA, `public.owner_update_settings($1, '{"box_fee_enabled":true}'::jsonb)`, [w.k1]), 'NOT_ALLOWED');
  await rejects(t.call(u.owner, `public.owner_update_settings($1, '{"box_fee_enabled":true}'::jsonb)`, [w.k1], { mfaAgoSec: 3600 }), 'STEP_UP_REQUIRED');
  await settings({ box_fee_enabled: true, box_lost_fee_paise: 15000 });                    // on 1 Dec: meals from 1 Dec count
  assert.equal((await t.sql('select box_fee_since::text d from public.business_settings where kitchen_id = $1', [w.k1]))[0].d, '2026-12-01');
});

test('the customer is asked where the box is, the set hours after delivery, once', async () => {
  await at('2026-12-01', '13:30');
  for (const o of [oA, oB]) await t.call(u.owner, 'public.owner_set_order_status($1, $2, null)', [o.id, 'delivered']);
  await at('2026-12-01', '15:00');
  await jobs();
  assert.deepEqual(await alerts(u.custA, 'box_reminder'), []);
  assert.deepEqual(await toReturn(u.custA), []);
  await at('2026-12-01', '16:45');
  await jobs(); await jobs();
  assert.deepEqual(await alerts(u.custA, 'box_reminder'), [{ title: 'Where is your lunch box?',
    body: 'Tell us where you kept your lunch box from Tue, 1 Dec so we can collect it.' }]);
  const [box] = await toReturn(u.custA);
  assert.equal(box.order_id, oA.id);
  assert.equal(box.free_until.toISOString().slice(0, 10), '2026-12-03');
  assert.equal(box.fees_on, true);
  assert.equal(Number(box.per_day_paise), 1000);
  assert.equal(Number(box.lost_fee_paise), 15000);
});

test('twice a day: one reminder in the hour after 9 AM and after 7 PM, none in between', async () => {
  await at('2026-12-01', '19:05'); await jobs(); await jobs();
  await at('2026-12-01', '21:00'); await jobs();
  await at('2026-12-02', '08:50'); await jobs();
  await at('2026-12-02', '09:10'); await jobs();
  await at('2026-12-02', '09:40'); await jobs();
  await at('2026-12-02', '13:00'); await jobs();
  const rem = (await alerts(u.custA, 'box_reminder')).filter((a) => a.title.startsWith('Please return'));
  assert.deepEqual(rem, [
    { title: 'Please return your tiffin box', body: '1 box not returned yet. Keep it at your delivery place and tell us in the app.' },
    { title: 'Please return your tiffin box', body: '1 box not returned yet. Keep it at your delivery place and tell us in the app.' },
  ]);
});

test('a daily charge after the free days, once a day, the start announced once', async () => {
  await at('2026-12-03', '10:00'); await jobs();               // day 2: still free
  assert.deepEqual(await charges(oA.id), []);
  await at('2026-12-04', '10:00'); await jobs(); await jobs();  // day 3
  await at('2026-12-05', '10:00'); await jobs();               // day 4
  assert.deepEqual(await charges(oA.id), [
    { kind: 'late', day: '2026-12-04', amt: 1000 }, { kind: 'late', day: '2026-12-05', amt: 1000 }]);
  assert.deepEqual(await ledger(oA.id), [{ kind: 'box_late', amt: 1000 }, { kind: 'box_late', amt: 1000 }]);
  assert.deepEqual(await alerts(u.custA, 'box_fee'), [{ title: 'Box charge started',
    body: '₹10 a day is being added until your lunch box from Tue, 1 Dec comes back.' }]);
});

test('"kept at" pauses charges; "Not there" tells the customer and charges continue', async () => {
  await at('2026-12-05', '12:00');
  await t.call(u.custA, 'public.customer_mark_box_kept($1, $2, $3)', [oA.id, 'Ward 5 nurse station', 'box-kept-0001']);
  assert.deepEqual(await toReturn(u.custA), []);
  const [out] = (await boxesOut()).filter((b) => b.order_id === oA.id);
  assert.equal(out.kept_at, 'Ward 5 nurse station');
  await at('2026-12-06', '10:00'); await jobs();
  assert.equal((await charges(oA.id)).length, 2, 'no charge while the box waits at the place the customer said');

  await at('2026-12-06', '12:00');
  await t.call(u.owner, 'public.owner_box_not_found($1)', [oA.id]);
  assert.deepEqual((await alerts(u.custA, 'box_reminder')).filter((a) => a.title === 'Box not found'), [{ title: 'Box not found',
    body: 'We could not find your lunch box from Tue, 1 Dec at Ward 5 nurse station. Please tell us where it is.' }]);
  const [again] = await toReturn(u.custA);
  assert.equal(again.order_id, oA.id);
  assert.ok(again.not_found_at);
  const [out2] = (await boxesOut()).filter((b) => b.order_id === oA.id);
  assert.equal(out2.kept_at, null);
  const [card] = await t.as(u.custA, 'select * from public.customer_my_orders($1, $2::date, $2::date)', [w.k1, '2026-12-01']);
  assert.equal(card.box_kept_at, null);
  await at('2026-12-07', '10:00'); await jobs();
  assert.equal((await charges(oA.id)).length, 3);
});

test('on the lost day: a one-time lost-box charge, daily charges stop; reversed when the box comes back', async () => {
  await at('2026-12-08', '10:00'); await jobs(); await jobs();   // day 7
  await at('2026-12-09', '10:00'); await jobs();
  assert.deepEqual((await charges(oA.id)).map((c) => c.kind), ['late', 'late', 'late', 'lost']);
  assert.deepEqual((await alerts(u.custA, 'box_fee')).map((a) => a.title), ['Box charge started', 'Box charge added']);
  assert.equal((await alerts(u.custA, 'box_fee')).find((a) => a.title === 'Box charge added').body,
    '₹150 added: your lunch box from Tue, 1 Dec was not returned in 7 days.');

  await at('2026-12-09', '15:00');
  await t.call(u.owner, 'public.owner_box_collected($1)', [oA.id]);
  await t.call(u.owner, 'public.owner_box_collected($1)', [oA.id]);   // twice: still one reversal
  assert.deepEqual(await ledger(oA.id), [
    { kind: 'box_late', amt: 1000 }, { kind: 'box_late', amt: 1000 }, { kind: 'box_late', amt: 1000 },
    { kind: 'box_lost', amt: 15000 }, { kind: 'reversal', amt: -15000 }]);
  assert.ok((await alerts(u.custA, 'box_fee')).some((a) => a.title === 'Box received'
    && a.body === 'Your lunch box from Tue, 1 Dec is back. The ₹150 lost-box charge is cancelled.'));
  assert.deepEqual(await toReturn(u.custA), []);
  await rejects(t.call(u.custA, 'public.customer_mark_box_kept($1, $2, $3)', [oA.id, 'desk', 'box-kept-0002']), 'BOX_ALREADY_BACK');
  await at('2026-12-10', '10:00'); await jobs();
  assert.equal((await charges(oA.id)).length, 4, 'nothing after the box is back');
});

test('per customer: exempt pays nothing, custom uses its own amounts', async () => {
  // Anil's 1 Dec box was out all along under the kitchen rules: daily charges on 4-7 Dec, then the lost-box charge.
  const before = await charges(oB.id);
  assert.deepEqual(before.map((c) => c.kind), ['late', 'late', 'late', 'late', 'lost']);
  await rejects(t.as(u.owner, `update public.customers set box_fee_mode = 'exempt' where id = $1`, [w.cust.B], { mfaAgoSec: 3600 }), 'STEP_UP_REQUIRED');   // money rule: fresh authenticator code
  await t.as(u.owner, `update public.customers set box_fee_mode = 'exempt' where id = $1`, [w.cust.B]);
  const o2 = await orderOn(w.cust.B, '2026-12-10', 'dinner');
  await at('2026-12-10', '20:30');
  await t.call(u.owner, 'public.owner_set_order_status($1, $2, null)', [o2.id, 'delivered']);
  await at('2026-12-14', '10:00'); await jobs();
  assert.deepEqual(await charges(o2.id), []);
  await rejects(t.as(u.owner, `update public.customers set box_fee_mode = 'custom' where id = $1`, [w.cust.B]), 'check constraint');
  await t.as(u.owner, `update public.customers set box_fee_mode = 'custom', box_fee_custom_per_day_paise = 500, box_lost_custom_fee_paise = 0 where id = $1`, [w.cust.B]);
  await at('2026-12-15', '10:00'); await jobs();
  assert.deepEqual(await charges(o2.id), [{ kind: 'late', day: '2026-12-15', amt: 500 }]);
  await at('2026-12-17', '10:00'); await jobs();     // lost day with a ₹0 lost charge: nothing, daily charges stop
  await at('2026-12-18', '10:00'); await jobs();
  assert.deepEqual((await charges(o2.id)).map((c) => c.day), ['2026-12-15']);
});

test('never backwards: switching charges off and on again starts from that day', async () => {
  const o3 = await orderOn(w.cust.A, '2026-12-19', 'lunch');
  await at('2026-12-19', '13:30');
  await t.call(u.owner, 'public.owner_set_order_status($1, $2, null)', [o3.id, 'delivered']);
  await at('2026-12-20', '10:00');
  await settings({ box_fee_enabled: false });
  await settings({ box_fee_enabled: true });           // since = 20 Dec
  await at('2026-12-24', '10:00'); await jobs();
  assert.deepEqual(await charges(o3.id), [], 'a meal from before charges were switched on is never charged');
  const [box] = (await toReturn(u.custA)).filter((b) => b.order_id === o3.id);
  assert.equal(box.fees_on, false);
});

test('who may do what: only the assigned delivery person or the owner can say "Not there"; customers see only their own', async () => {
  const o4 = await orderOn(w.cust.B, '2026-12-25', 'lunch');
  await t.call(u.owner, 'public.owner_assign_orders($1, $2::uuid[], $3)', [w.k1, `{${o4.id}}`, w.staff.delivery]);
  await at('2026-12-25', '13:30');
  await t.call(u.delivery, 'public.staff_mark_delivered($1)', [o4.id]);
  await rejects(t.call(u.custB, 'public.staff_box_not_found($1, $2)', [o4.id, 'nf-0001-abc']), 'NOT_FOUND');
  await rejects(t.call(u.delivery2, 'public.staff_box_not_found($1, $2)', [o4.id, 'nf-0002-abc']), 'NOT_FOUND');
  await rejects(t.call(u.custB, 'public.owner_box_not_found($1)', [o4.id]), 'NOT_ALLOWED');
  await rejects(t.call(u.owner2, 'public.owner_box_not_found($1)', [o4.id]), 'NOT_ALLOWED');
  await t.call(u.delivery, 'public.staff_box_not_found($1, $2)', [o4.id, 'nf-0003-abc']);
  await t.call(u.delivery, 'public.staff_box_not_found($1, $2)', [o4.id, 'nf-0003-abc']);   // same key: once
  assert.equal((await t.sql(`select count(*)::int n from public.box_movements where order_id = $1 and kind = 'not_found'`, [o4.id]))[0].n, 1);
  // customers never see another customer's boxes or charges
  assert.ok((await toReturn(u.custA)).every((b) => b.order_id !== o4.id));
  assert.deepEqual(await t.as(u.custA, 'select customer_id from public.box_charges where customer_id <> $1', [w.cust.A]), []);
  assert.ok((await t.as(u.custB, 'select 1 from public.box_charges')).length > 0);
  await rejects(t.as(u.stranger, 'select * from public.customer_boxes_to_return($1)', [w.k1]), 'NOT_FOUND');
  // nobody writes charges directly, and they can never be changed
  await rejects(t.as(u.owner, `insert into public.box_charges (kitchen_id, customer_id, order_id, kind, charge_date, ledger_entry_id, amount_paise)
                               select kitchen_id, customer_id, order_id, kind, charge_date + 30, ledger_entry_id, 1 from public.box_charges limit 1`), 'permission denied');
  await rejects(t.sql('update public.box_charges set amount_paise = 1'), 'IMMUTABLE');
  // the customer can't pick charges from the apps' settings either
  assert.deepEqual(await t.as(u.custA, `update public.customers set box_fee_mode = 'exempt' where id = $1 returning id`, [w.cust.A]), []);
});
