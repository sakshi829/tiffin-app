// 2900 (T137): when a customer says where the box is, the delivery person of that meal and the
// owner are told at once, in their language; both can switch it off; "Not there" does not alert.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorld, IST } from './helpers/world.mjs';

let w, t, u, o;
const alerts = (user) => t.as(user, `select title, body from public.notifications where kind = 'box_kept' order by created_at`);

before(async () => {
  w = await buildWorld(); t = w.t; u = w.u;
  o = await w.order(w.cust.A, '2026-12-01', 'lunch');
  await t.call(u.owner, 'public.owner_assign_orders($1, $2::uuid[], $3)', [w.k1, `{${o.id}}`, w.staff.delivery]);
  await t.setNow(IST('2026-12-01', '13:30'));
  await t.call(u.delivery, 'public.staff_mark_delivered($1)', [o.id]);
});
after(async () => { await t.close(); });

test('customer says where the box is: the delivery person and the owner get "Box kept"', async () => {
  await t.setNow(IST('2026-12-01', '15:00'));
  await t.call(u.custA, 'public.customer_mark_box_kept($1, $2, $3)', [o.id, 'Ward 5 nurse station', 'kept-alert-0001']);
  const want = [{ title: 'Box kept: Priya', body: "Priya's lunch box from Tue, 1 Dec is at: Ward 5 nurse station." }];
  assert.deepEqual(await alerts(u.delivery), want);
  assert.deepEqual(await alerts(u.owner), want);
  assert.deepEqual(await alerts(u.custA), [], 'the customer is not told about their own report');
  assert.deepEqual(await alerts(u.delivery2), [], 'other delivery staff are not told');
  // the same report sent twice (same key) alerts once
  await t.call(u.custA, 'public.customer_mark_box_kept($1, $2, $3)', [o.id, 'Ward 5 nurse station', 'kept-alert-0001']);
  assert.equal((await alerts(u.owner)).length, 1);
});

test('"Not there" asks the customer, but does not send "Box kept"', async () => {
  await t.call(u.delivery, 'public.staff_box_not_found($1, $2)', [o.id, 'nf-kept-0001']);
  assert.equal((await alerts(u.owner)).length, 1);
});

test('the alert follows each person\'s language and can be switched off', async () => {
  await t.call(u.delivery, 'public.set_my_language($1)', ['hi']);
  await t.call(u.owner, 'public.set_notification_prefs($1::text[])', ['{box_kept}']);   // owner switches it off
  await t.setNow(IST('2026-12-01', '16:00'));
  await t.call(u.custA, 'public.customer_mark_box_kept($1, $2, $3)', [o.id, 'Ward 5', 'kept-alert-0002']);
  const [, hi] = await alerts(u.delivery);
  assert.deepEqual(hi, { title: 'डिब्बा रखा: Priya', body: 'Priya का मंगल, 1 दिस का दोपहर का डिब्बा यहाँ है: Ward 5।' });
  // switched off: still in the owner's inbox, but no phone notification
  const [{ push_status }] = await t.as(u.owner, `select push_status from public.notifications where kind = 'box_kept' order by created_at desc limit 1`);
  assert.equal(push_status, 'skipped');
});
