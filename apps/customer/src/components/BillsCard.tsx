import { useState } from 'react';
import { Text, View } from 'react-native';
import { formatDate, formatRupees, type BillPeriod } from '@amruta/shared';
import {
  Body, Button, Card, ErrorText, Field, H2, IconBadge, ICONS, Muted, radius, rpc, RowWrap, SavedNote, space, StatusPill,
  useAction, useColors, useT,
} from '@amruta/app-core';
import { useMe } from '../lib/auth';
import { useBillPeriod, useMyBills, useRefreshAll } from '../lib/queries';

/**
 * Money tab (T139): how often I get a bill, my request to change it, and my recent bills.
 * Only customers who pay after the bill can ask; the kitchen decides.
 */
export function BillsCard() {
  const tr = useT();
  const c = useColors();
  const { customer, kitchenId } = useMe();
  const period = useBillPeriod();
  const bills = useMyBills();
  const refreshAll = useRefreshAll();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const p = period.data;
  const other: BillPeriod = p?.period === 'weekly' ? 'monthly' : 'weekly';

  const ask = useAction(async () => {
    await rpc('customer_request_bill_period', { p_kitchen: kitchenId, p_period: other, p_note: note.trim() || null });
    setAsking(false); setNote('');
    await period.refetch(); await refreshAll();
  });
  const withdraw = useAction(async () => {
    await rpc('customer_withdraw_bill_period_request', { p_kitchen: kitchenId });
    await period.refetch();
  });

  const every = (x: BillPeriod) => (x === 'weekly' ? tr('a bill every week (Monday to Sunday)') : tr('a bill every month'));
  const list = (bills.data ?? []).slice(0, 6);
  if (!p && !bills.data) return null;

  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <IconBadge icon={ICONS.calendar} />
        <View style={{ flex: 1 }}><H2>{tr('Bills')}</H2></View>
      </View>
      {p ? <Body>{tr('You get {what}.', { what: every(p.period) })}</Body> : null}

      {p?.pending ? (
        <View style={{ backgroundColor: c.accentSoft, borderRadius: radius.md, padding: space.md, gap: space.xs }}>
          <Text style={{ color: c.onAccentSoft, fontWeight: '700' }}>{tr('You asked for {what}. Waiting for the kitchen.', { what: every(p.pending.requested) })}</Text>
          <Button small variant="ghost" title={tr('Withdraw request')} loading={withdraw.busy} onPress={() => void withdraw.run()} />
        </View>
      ) : null}
      {p?.declined ? (
        <Muted>{p.declined.reason
          ? tr('The kitchen did not accept {what}. Reason: {reason}', { what: every(p.declined.requested), reason: p.declined.reason })
          : tr('The kitchen did not accept {what}.', { what: every(p.declined.requested) })}</Muted>
      ) : null}

      {p && !p.pending && customer.billing_mode === 'postpaid' && !asking ? (
        <Button small variant="secondary" title={other === 'weekly' ? tr('Ask for a bill every week') : tr('Ask for a bill every month')} onPress={() => setAsking(true)} />
      ) : null}
      {asking ? (
        <View style={{ gap: space.sm }}>
          <Field label={tr('Note for the kitchen (optional)')} value={note} onChangeText={setNote} maxLength={300} />
          <RowWrap>
            <Button small title={tr('Send request')} loading={ask.busy} onPress={() => void ask.run()} />
            <Button small variant="ghost" title={tr('Cancel')} onPress={() => setAsking(false)} />
          </RowWrap>
        </View>
      ) : null}
      <ErrorText error={ask.error ?? withdraw.error ?? period.error ?? bills.error} />
      <SavedNote action={ask} />

      {list.length === 0 && bills.data ? <Muted>{tr('No bills yet.')}</Muted> : null}
      {list.map((b) => (
        <View key={b.id} style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: space.sm, flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: c.text, fontWeight: '700' }}>{tr('{from} – {to}', { from: formatDate(b.period_start), to: formatDate(b.period_end) })}</Text>
            <Text style={{ color: c.muted, fontSize: 13 }}>
              {b.closing_balance_paise > 0
                ? tr('{amount} · due {date} · {no}', { amount: formatRupees(b.closing_balance_paise), date: formatDate(b.due_date), no: b.bill_no })
                : tr('Nothing due · {no}', { no: b.bill_no })}
            </Text>
            {b.updated && b.change_note ? <Text style={{ color: c.muted, fontSize: 13 }}>{tr('Updated: {note}', { note: b.change_note })}</Text> : null}
          </View>
          {b.outstanding_paise > 0
            ? <StatusPill tone="warn" text={tr('{amount} to pay', { amount: formatRupees(b.outstanding_paise) })} />
            : <StatusPill tone="good" text={tr('Paid')} />}
        </View>
      ))}
    </Card>
  );
}
