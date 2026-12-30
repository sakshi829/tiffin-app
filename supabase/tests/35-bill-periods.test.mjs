// 3100 (T139): weekly or monthly bills, made automatically; customer asks, owner decides;
// owner can switch automatic bills off and re-make a bill.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorld, IST } from './helpers/world.mjs';
import { rejects } from './helpers/db.mjs';

let w, t, u;
const iso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const liveBills = async (cust) => (await t.sql(
  `select b.id, b.period_start, b.period_end, b.due_date, b.closing_balance_paise::int c from public.bills b
    where b.customer_id = $1 and not exists (select 1 from public.bills n where n.replaces_bill_id = b.id)
    order by b.period_end`, [cust])).map((b) => ({ ...b, from: iso(b.period_start), to: iso(b.period_end), due: iso(b.due_date) }));
const alerts = (user, kind) => t.as(user, 'select title, body from public.notifications where kind = $1 order by created_at', [kind]);
const jobs = () => t.sql('select app.run_billing_jobs()');
const deliver = async (cust, date) => {
  await t.sql('select app.generate_orders_all()');                 // orders exist for today .. today + 7
  const o = await w.order(cust, date, 'lunch');
  await t.call(u.owner, 'public.owner_set_order_status($1, $2, null)', [o.id, 'delivered']);
};

before(async () => {
  w = await buildWorld(); t = w.t; u = w.u;
  await t.setNow(IST('2026-12-01', '15:00'));
  await deliver(w.cust.A, '2026-12-01');
  await deliver(w.cust.B, '2026-12-01');
});
after(async () => { await t.close(); });

test('kitchen default is monthly with automatic bills; owner gives one customer weekly bills', async () => {
  const [s] = await t.as(u.owner, 'select bill_period, auto_bills from public.business_settings where kitchen_id = $1', [w.k1]);
  assert.deepEqual(s, { bill_period: 'monthly', auto_bills: true });
  await t.setNow(IST('2026-12-07', '10:00'));                     // Monday
  await jobs();
  assert.equal((await liveBills(w.cust.A)).length, 0, 'monthly customers get nothing on a Monday');

  await rejects(t.call(u.custA, 'public.owner_set_customer_billing($1, $2, true)', [w.cust.A, 'weekly']), 'NOT_ALLOWED');
  await rejects(t.call(u.owner2, 'public.owner_set_customer_billing($1, $2, true)', [w.cust.A, 'weekly']), 'NOT_ALLOWED');
  await rejects(t.call(u.owner, 'public.owner_set_customer_billing($1, $2, true)', [w.cust.A, 'daily']), 'INVALID_REQUEST');
  await t.call(u.owner, 'public.owner_set_customer_billing($1, $2, true)', [w.cust.A, 'weekly']);
  assert.deepEqual(await alerts(u.custA, 'bill_period'),
    [{ title: 'Bill period changed', body: 'You now get a bill every week (Monday to Sunday).' }]);

  await jobs();
  await jobs();                                                   // twice: still one bill
  const a = await liveBills(w.cust.A);
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].from, a[0].to, a[0].due], ['2026-11-30', '2026-12-06', '2026-12-13']);   // Mon-Sun, + 7 days
  assert.ok(a[0].c > 0);
  assert.equal((await liveBills(w.cust.B)).length, 0);
  const ready = await alerts(u.custA, 'bill_ready');
  assert.equal(ready.at(-1).title, 'Your bill is ready');
});

test('weeks the job missed are caught up in one bill; a monthly bill comes on the 1st', async () => {
  await deliver(w.cust.A, '2026-12-08');
  await deliver(w.cust.B, '2026-12-08');
  await t.setNow(IST('2027-01-01', '10:00'));                     // Friday 1 Jan
  await jobs();
  const a = await liveBills(w.cust.A);
  assert.deepEqual(a.map((b) => [b.from, b.to]), [['2026-11-30', '2026-12-06'], ['2026-12-07', '2026-12-27']]);
  const b = await liveBills(w.cust.B);
  assert.deepEqual(b.map((x) => [x.from, x.to]), [['2026-12-01', '2026-12-31']]);
  assert.equal(b[0].c, Number(await t.call(u.custB, 'public.my_balance($1)', [w.k1])));
});

test('switching back to monthly starts the day after the last bill (nothing left out, nothing twice)', async () => {
  await t.call(u.owner, 'public.owner_set_customer_billing($1, null, true)', [w.cust.A]);   // kitchen default again
  assert.equal((await alerts(u.custA, 'bill_period')).at(-1).body, 'You now get a bill every month.');
  await t.setNow(IST('2027-02-01', '10:00'));
  await jobs();
  const a = await liveBills(w.cust.A);
  assert.deepEqual(a.at(-1) && [a.at(-1).from, a.at(-1).to], ['2026-12-28', '2027-01-31']);
});

test('customer asks for a different period; owner declines with a reason, then accepts', async () => {
  const req = (user, period, note) => t.call(user, 'public.customer_request_bill_period($1, $2, $3)', [w.k1, period, note]);
  await rejects(req(u.custB, 'monthly', null), 'SAME_PERIOD');
  await rejects(req(u.custB, 'daily', null), 'INVALID_REQUEST');
  await rejects(req(u.stranger, 'weekly', null), 'NOT_FOUND');
  const r1 = await req(u.custB, 'weekly', 'Salary comes weekly');
  let bp = await t.call(u.custB, 'public.customer_bill_period($1)', [w.k1]);
  assert.equal(bp.period, 'monthly');
  assert.equal(bp.pending.requested, 'weekly');
  assert.deepEqual((await alerts(u.owner, 'bill_period_request')).at(-1),
    { title: 'Bill period request', body: 'Anil asks for a bill every week.' });
  const list = await t.as(u.owner, 'select * from public.owner_bill_period_requests($1)', [w.k1]);
  assert.deepEqual(list.map((x) => [x.id, x.customer_name, x.requested]), [[r1, 'Anil', 'weekly']]);
  assert.equal((await t.as(u.owner2, 'select * from public.owner_bill_period_requests($1)', [w.k1])).length, 0);
  // customer A cannot see or decide B's request
  assert.equal((await t.as(u.custA, 'select count(*)::int n from public.bill_period_requests'))[0].n, 0);
  await rejects(t.call(u.custA, 'public.owner_decide_bill_period($1, true, null)', [r1]), 'NOT_ALLOWED');
  await rejects(t.call(u.owner2, 'public.owner_decide_bill_period($1, true, null)', [r1]), 'NOT_ALLOWED');

  await t.call(u.owner, 'public.owner_decide_bill_period($1, false, $2)', [r1, 'Monthly only for now']);
  await rejects(t.call(u.owner, 'public.owner_decide_bill_period($1, true, null)', [r1]), 'INVALID_STATUS');
  assert.deepEqual((await alerts(u.custB, 'bill_period')).at(-1),
    { title: 'Request not accepted', body: 'Your request for a bill every week was not accepted. Reason: Monthly only for now' });
  bp = await t.call(u.custB, 'public.customer_bill_period($1)', [w.k1]);
  assert.equal(bp.pending, null);
  assert.equal(bp.declined.reason, 'Monthly only for now');

  const r2 = await req(u.custB, 'weekly', null);
  const r3 = await req(u.custB, 'weekly', 'please');               // asking again replaces the open request
  assert.equal((await t.sql(`select status from public.bill_period_requests where id = $1`, [r2]))[0].status, 'withdrawn');
  await t.call(u.owner, 'public.owner_decide_bill_period($1, true, null)', [r3]);
  bp = await t.call(u.custB, 'public.customer_bill_period($1)', [w.k1]);
  assert.equal(bp.period, 'weekly');
  assert.ok((await alerts(u.custB, 'bill_period')).some((a) => a.body === 'You now get a bill every week (Monday to Sunday).'));

  const r4 = await req(u.custB, 'monthly', null);
  await t.call(u.custB, 'public.customer_withdraw_bill_period_request($1)', [w.k1]);
  assert.equal((await t.sql(`select status from public.bill_period_requests where id = $1`, [r4]))[0].status, 'withdrawn');
  // nobody writes the table directly
  await rejects(t.as(u.custB, `update public.bill_period_requests set status = 'accepted'`), 'permission denied');
  await rejects(t.as(u.custB, `update public.customers set bill_period = 'monthly'`), 'permission denied');
});

test('automatic bills can be switched off for one customer or the whole kitchen', async () => {
  await deliver(w.cust.A, '2027-02-02');
  await deliver(w.cust.B, '2027-02-02');
  await t.call(u.owner, 'public.owner_set_customer_billing($1, $2, false)', [w.cust.B, 'weekly']);
  await rejects(t.call(u.owner, 'public.owner_set_billing_defaults($1, $2, false)', [w.k1, 'monthly'], { mfaAgoSec: 3600 }), 'STEP_UP_REQUIRED');
  await rejects(t.call(u.custA, 'public.owner_set_billing_defaults($1, $2, false)', [w.k1, 'monthly']), 'NOT_ALLOWED');
  await t.call(u.owner, 'public.owner_set_billing_defaults($1, $2, false)', [w.k1, 'monthly']);
  await t.setNow(IST('2027-03-01', '10:00'));
  const before = (await liveBills(w.cust.A)).length;
  await jobs();
  assert.equal((await liveBills(w.cust.A)).length, before, 'kitchen switched off: no automatic bills');
  // "Make due bills now" still works, but never for a customer switched off
  await rejects(t.call(u.custA, 'public.owner_make_due_bills($1)', [w.k1]), 'NOT_ALLOWED');
  assert.equal(await t.call(u.owner, 'public.owner_make_due_bills($1)', [w.k1]), 1);
  assert.equal(await t.call(u.owner, 'public.owner_make_due_bills($1)', [w.k1]), 0);
  const a = await liveBills(w.cust.A);
  assert.deepEqual([a.at(-1).from, a.at(-1).to], ['2027-02-01', '2027-02-28']);
  const bBills = await liveBills(w.cust.B);
  assert.ok(bBills.every((x) => x.to < '2027-02-01'), 'customer B is switched off');
  await t.call(u.owner, 'public.owner_set_billing_defaults($1, $2, true)', [w.k1, 'monthly']);
});

test('owner re-makes a bill: new due date and reason; the old one gets no reminders or late fee', async () => {
  const [old] = (await liveBills(w.cust.A)).slice(-1);
  await rejects(t.call(u.custA, 'public.owner_remake_bill($1, $2, $3)', [old.id, '2027-03-20', 'x']), 'NOT_ALLOWED');
  await rejects(t.call(u.owner, 'public.owner_remake_bill($1, $2, null)', [old.id, '2027-03-20']), 'REASON_REQUIRED');
  await rejects(t.call(u.owner, 'public.owner_remake_bill($1, $2, $3)', [old.id, '2027-02-10', 'x']), 'INVALID_DATES');
  await rejects(t.call(u.owner, 'public.owner_remake_bill($1, $2, $3)', [old.id, '2027-07-10', 'x']), 'INVALID_DATES');
  const newId = await t.call(u.owner, 'public.owner_remake_bill($1, $2, $3)', [old.id, '2027-03-20', 'Gas problem']);
  await rejects(t.call(u.owner, 'public.owner_remake_bill($1, $2, $3)', [old.id, '2027-03-21', 'again']), 'BILL_REPLACED');
  const rows = await t.as(u.custA, 'select * from public.customer_bills($1)', [w.k1]);
  assert.equal(rows.filter((x) => x.id === old.id).length, 0, 'the replaced bill is not listed');
  const now = rows.find((x) => x.id === newId);
  assert.equal(now.updated, true);
  assert.equal(now.change_note, 'Gas problem');
  assert.equal(iso(now.due_date), '2027-03-20');
  const updated = (await alerts(u.custA, 'bill_ready')).filter((a) => a.title === 'Your bill is updated');
  assert.equal(updated.length, 1);
  assert.match(updated[0].body, / due by 20 Mar \(bill AK-202702-\d{5}\)\. Reason: Gas problem$/);
  // the same period cannot get a second (non-replacing) bill
  await rejects(t.call(u.owner, 'public.owner_generate_bill($1, $2::date, $3::date, null)', [w.cust.A, '2027-02-01', '2027-02-28']), 'BILL_EXISTS');
  // late fees on: the old bill's due date passes, only the new one counts (and it is not due yet)
  await t.call(u.owner, `public.owner_update_settings($1, '{"late_fee_enabled":true,"late_fee_type":"flat","late_fee_value":5000}'::jsonb)`, [w.k1]);
  assert.equal(Number((await t.sql('select app.bill_outstanding($1) o', [old.id]))[0].o), 0);
  await t.setNow(IST('2027-03-12', '10:00'));
  await jobs();
  assert.equal((await t.sql('select count(*)::int n from public.bill_late_fees where bill_id = $1', [old.id]))[0].n, 0);
  // other customers' bills are not visible
  const bRows = await t.as(u.custB, 'select * from public.customer_bills($1)', [w.k1]);
  assert.equal(bRows.length, (await liveBills(w.cust.B)).length);
  assert.ok(bRows.every((x) => x.id !== newId));
});

test('owner customer page shows period, request and bills', async () => {
  const info = await t.call(u.owner, 'public.owner_customer_billing($1)', [w.cust.A]);
  assert.equal(info.period, 'monthly');
  assert.equal(info.customer_period, null);
  assert.equal(info.kitchen_period, 'monthly');
  assert.ok(info.bills.length >= 3);
  assert.ok(info.bills.some((b) => b.updated && b.change_note === 'Gas problem'));
  await rejects(t.call(u.owner2, 'public.owner_customer_billing($1)', [w.cust.A]), 'NOT_FOUND');
  await rejects(t.call(u.custA, 'public.owner_customer_billing($1)', [w.cust.A]), 'NOT_FOUND');
});
