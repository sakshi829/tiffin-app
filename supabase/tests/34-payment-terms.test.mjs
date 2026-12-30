// 3000 (T138): postpaid customers pay exactly what is due; owner-allowed part payment; tips for the team;
// no late fee on a rest the owner agreed to.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorld, IST } from './helpers/world.mjs';
import { rejects } from './helpers/db.mjs';

let w, t, u;
const terms = (user) => t.call(user, 'public.customer_payment_terms($1)', [w.k1]);
const pay = (user, amount, tip, utr, key) =>
  t.call(user, 'public.customer_submit_payment($1, $2, $3, $4, $5, $6, null)', [w.k1, amount, tip, utr, '2026-12-01', key]);
const balance = async (cust) => Number((await t.sql('select app.customer_balance($1) as b', [cust]))[0].b);
const deliver = async (cust, date, slot) => {
  const o = await w.order(cust, date, slot);
  await t.call(u.owner, 'public.owner_set_order_status($1, $2, null)', [o.id, 'delivered']);
};

before(async () => {
  w = await buildWorld(); t = w.t; u = w.u;
  await t.setNow(IST('2026-12-01', '15:00'));
  await deliver(w.cust.A, '2026-12-01', 'lunch');
});
after(async () => { await t.close(); });

test('postpaid customer pays exactly what is due; a tip goes to the tip box, not the bill', async () => {
  const due = await balance(w.cust.A);
  assert.ok(due > 0);
  const tm = await terms(u.custA);
  assert.equal(Number(tm.payable_paise), due);
  assert.equal(tm.allowance, null);
  assert.equal(tm.tips_enabled, true);
  await rejects(pay(u.custA, due - 100, 0, 'UTRLESS001', 'pt-key-0001'), 'AMOUNT_NOT_DUE');
  await rejects(pay(u.custA, due + 100, 0, 'UTRMORE001', 'pt-key-0002'), 'AMOUNT_NOT_DUE');
  const p = await pay(u.custA, due, 2000, 'UTRTIP0001', 'pt-key-0003');
  const [row] = await t.sql('select amount_paise::int a, tip_paise::int tip from public.payments where id = $1', [p.payment_id]);
  assert.deepEqual(row, { a: due + 2000, tip: 2000 }, 'the UPI amount includes the tip');
  // while it waits for the owner there is nothing more to pay
  assert.equal(Number((await terms(u.custA)).payable_paise), 0);
  await rejects(pay(u.custA, due, 0, 'UTRTWICE01', 'pt-key-0004'), 'NOTHING_DUE');
  // the owner's list shows the tip separately
  const [pending] = await t.as(u.owner, 'select * from public.owner_pending_payments($1)', [w.k1]);
  assert.equal(Number(pending.tip_paise), 2000);
  await t.call(u.owner, 'public.owner_confirm_payment($1)', [p.payment_id]);
  assert.equal(await balance(w.cust.A), 0, 'only the bill part is credited');
  const box = await t.call(u.owner, 'public.owner_tip_box($1)', [w.k1]);
  assert.equal(Number(box.to_share_paise), 2000);
  assert.equal(box.tips[0].customer_name, 'Priya');
});

test('tip box: the owner shares it out, never more than collected; nobody else can see or do it', async () => {
  await rejects(t.call(u.owner, 'public.owner_share_tips($1, $2, $3)', [w.k1, 1500, '  ']), 'REASON_REQUIRED');
  await t.call(u.owner, 'public.owner_share_tips($1, $2, $3)', [w.k1, 1500, 'Ravi 10, Sunita 5']);
  await rejects(t.call(u.owner, 'public.owner_share_tips($1, $2, $3)', [w.k1, 1000, 'too much']), 'INVALID_AMOUNT');
  const box = await t.call(u.owner, 'public.owner_tip_box($1)', [w.k1]);
  assert.deepEqual([Number(box.collected_paise), Number(box.shared_paise), Number(box.to_share_paise)], [2000, 1500, 500]);
  await rejects(t.call(u.custA, 'public.owner_tip_box($1)', [w.k1]), 'NOT_ALLOWED');
  await rejects(t.call(u.delivery, 'public.owner_share_tips($1, $2, $3)', [w.k1, 100, 'x']), 'NOT_ALLOWED');
  assert.deepEqual(await t.as(u.custA, 'select * from public.tip_payouts'), []);
  await rejects(t.sql('update public.tip_payouts set amount_paise = 1'), 'IMMUTABLE');
});

test('tips can be switched off (authenticator code); then a tip is refused', async () => {
  await rejects(t.call(u.owner, 'public.owner_set_tips_enabled($1, false)', [w.k1], { mfaAgoSec: 3600 }), 'STEP_UP_REQUIRED');
  await t.call(u.owner, 'public.owner_set_tips_enabled($1, false)', [w.k1]);
  await deliver(w.cust.A, '2026-12-02', 'lunch');
  const due = await balance(w.cust.A);
  await rejects(pay(u.custA, due, 1000, 'UTRNOTIP01', 'pt-key-0005'), 'INVALID_AMOUNT');
  const p = await pay(u.custA, due, 0, 'UTRNOTIP02', 'pt-key-0006');
  await t.call(u.owner, 'public.owner_confirm_payment($1)', [p.payment_id]);
  await t.call(u.owner, 'public.owner_set_tips_enabled($1, true)', [w.k1]);
});

test('part payment only with the owner\'s permission; then exactly that amount; the rest stays owed', async () => {
  await deliver(w.cust.A, '2026-12-03', 'lunch');
  await deliver(w.cust.A, '2026-12-04', 'lunch');
  const due = await balance(w.cust.A);
  // the customer cannot give themselves permission
  await rejects(t.call(u.custA, 'public.owner_allow_part_payment($1, $2, $3, null)', [w.cust.A, 1000, 'next_bill']), 'NOT_ALLOWED');
  await rejects(t.call(u.owner, 'public.owner_allow_part_payment($1, $2, $3, null)', [w.cust.A, due, 'next_bill']), 'PART_AMOUNT');
  await rejects(t.call(u.owner, 'public.owner_allow_part_payment($1, $2, $3, $4::date)', [w.cust.A, 1000, 'by_date', '2026-11-30']), 'INVALID_DATES');
  await t.call(u.owner, 'public.owner_allow_part_payment($1, $2, $3, null)', [w.cust.A, due - 1000, 'next_bill']);
  const tm = await terms(u.custA);
  assert.equal(Number(tm.allowance.amount_now_paise), due - 1000);
  assert.equal(Number(tm.allowance.remaining_paise), 1000);
  const [alert] = await t.as(u.custA, `select title, body from public.notifications where title = 'Part payment allowed'`);
  assert.match(alert.body, /^You can pay ₹[0-9,.]+ now\. The remaining ₹10 is added to your next bill\.$/);
  await rejects(pay(u.custA, due, 0, 'UTRFULL001', 'pt-key-0007'), 'AMOUNT_NOT_DUE');
  const p = await pay(u.custA, due - 1000, 500, 'UTRPART001', 'pt-key-0008');
  await t.call(u.owner, 'public.owner_confirm_payment($1)', [p.payment_id]);
  assert.equal(await balance(w.cust.A), 1000, 'the agreed rest is still owed');
  const after = await terms(u.custA);
  assert.equal(after.allowance, null, 'the permission is used up');
  assert.equal(after.agreed_rest.remaining_mode, 'next_bill');
  // a new permission replaces an unused one; the owner can also take it back
  await t.call(u.owner, 'public.owner_allow_part_payment($1, $2, $3, $4::date)', [w.cust.A, 500, 'by_date', '2026-12-10']);
  await t.call(u.owner, 'public.owner_cancel_part_payment($1)', [w.cust.A]);
  assert.equal((await terms(u.custA)).allowance, null);
});

test('advance customers top up any amount; part payment is only for customers who pay after the bill', async () => {
  await t.as(u.owner, `update public.customers set billing_mode = 'advance' where id = $1`, [w.cust.B]);
  await t.call(u.custB, 'public.customer_submit_payment($1, $2, 0, $3, $4, $5, null)', [w.k1, 123400, 'UTRADV0001', '2026-12-01', 'pt-key-0009']);
  await rejects(t.call(u.owner, 'public.owner_allow_part_payment($1, $2, $3, null)', [w.cust.B, 1000, 'next_bill']), 'INVALID_REQUEST');
});

test('no late fee on a rest the owner agreed to: next bill = exempt; by date = wait until that date', async () => {
  await t.call(u.owner, `public.owner_update_settings($1, '{"late_fee_enabled":true,"late_fee_type":"flat","late_fee_value":5000}'::jsonb)`, [w.k1]);
  // a bill for 5-6 Dec, due 3 days later
  await t.setNow(IST('2026-12-07', '10:00'));
  await deliver(w.cust.A, '2026-12-05', 'lunch'); await deliver(w.cust.A, '2026-12-06', 'lunch');
  const bill = await t.call(u.owner, `public.owner_generate_bill($1, '2026-12-05'::date, '2026-12-06'::date, 3)`, [w.cust.A]);
  const billId = bill.bill_id ?? bill.id ?? bill;
  const due = await balance(w.cust.A);
  await t.call(u.owner, 'public.owner_allow_part_payment($1, $2, $3, $4::date)', [w.cust.A, due - 2000, 'by_date', '2026-12-15']);
  const p = await t.call(u.custA, 'public.customer_submit_payment($1, $2, 0, $3, $4, $5, null)', [w.k1, due - 2000, 'UTRLATE001', '2026-12-07', 'pt-key-0010']);
  await t.call(u.owner, 'public.owner_confirm_payment($1)', [p.payment_id]);
  const decided = async () => (await t.sql('select outcome from public.bill_late_fees where bill_id = $1', [billId]));
  await t.setNow(IST('2026-12-12', '10:00')); await t.sql('select app.run_billing_jobs()');
  assert.deepEqual(await decided(), [], 'before the agreed date: no late fee decision');
  await t.setNow(IST('2026-12-16', '10:00')); await t.sql('select app.run_billing_jobs()');
  assert.deepEqual((await decided()).map((r) => r.outcome), ['charged'], 'after the agreed date, an unpaid rest is late as usual');
});
