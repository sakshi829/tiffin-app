import { useState } from 'react';
import { Text, View } from 'react-native';
import { addDays, formatDate, formatRupees, isIsoDate, istToday, type BillRow } from '@amruta/shared';
import { IconBadge, ICONS, radius, space, StatusPill, useColors, useT } from '@amruta/app-core';
import { rpc } from '../lib/api';
import { useCustomerBilling, useRefreshAll } from '../lib/queries';
import { Body, Button, Card, Chips, DateField, ErrorText, Field, H2, Muted, RowWrap, SavedNote, SwitchRow, useAction } from '../ui/kit';

type Choice = 'default' | 'weekly' | 'monthly';

/**
 * Customer page (T139): weekly or monthly bills for this customer, automatic bills on/off,
 * the customer's request for a different period, and their recent bills (re-make one with a
 * new due date and a reason; the customer sees "Your bill is updated").
 */
export function CustomerBillsCard({ customerId, name }: { customerId: string; name: string }) {
  const tr = useT();
  const c = useColors();
  const billing = useCustomerBilling(customerId);
  const refreshAll = useRefreshAll();
  const [reason, setReason] = useState('');
  const b = billing.data;

  const save = useAction(async (next: { period: Choice; auto: boolean }) => {
    await rpc('owner_set_customer_billing', { p_customer: customerId, p_period: next.period === 'default' ? null : next.period, p_auto: next.auto });
    await refreshAll(); await billing.refetch();
  });
  const decide = useAction(async (accept: boolean) => {
    if (!b?.pending) return;
    await rpc('owner_decide_bill_period', { p_request: b.pending.id, p_accept: accept, p_reason: accept ? null : reason.trim() || null });
    setReason('');
    await refreshAll(); await billing.refetch();
  });

  if (!b) return billing.error ? <Card><ErrorText error={billing.error} /></Card> : null;
  const choice: Choice = b.customer_period ?? 'default';
  const periodText = (p: 'weekly' | 'monthly') => (p === 'weekly' ? tr('every week (Mon–Sun)') : tr('every month'));

  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <IconBadge icon={ICONS.calendar} />
        <View style={{ flex: 1 }}><H2>{tr('Bills')}</H2></View>
      </View>
      <Body>{tr('{name} gets a bill {period}.', { name, period: periodText(b.period) })}</Body>
      <Chips value={choice} onChange={(v) => void save.run({ period: v, auto: b.auto })}
        options={[{ value: 'default', label: tr('Kitchen default ({period})', { period: periodText(b.kitchen_period) }) },
          { value: 'weekly', label: 'Every week (Mon–Sun)' }, { value: 'monthly', label: 'Every month' }]} />
      <SwitchRow label={tr('Make bills automatically')} value={b.auto} onValueChange={(v) => void save.run({ period: choice, auto: v })}
        hint={!b.kitchen_auto ? tr('Automatic bills are off for the whole kitchen (Business & rules).')
          : b.auto ? undefined : tr('Off: make this customer’s bills yourself (Statement › Save as bill).')} />
      <ErrorText error={save.error} />
      <SavedNote action={save} />

      {b.pending ? (
        <View style={{ backgroundColor: c.accentSoft, borderRadius: radius.md, padding: space.md, gap: space.sm }}>
          <Text style={{ color: c.onAccentSoft, fontWeight: '800', fontSize: 16 }}>
            {tr('{name} asks for a bill {period}.', { name, period: periodText(b.pending.requested) })}
          </Text>
          {b.pending.note ? <Text style={{ color: c.onAccentSoft }}>{tr('Note: {note}', { note: b.pending.note })}</Text> : null}
          <Field label={tr('Reason if you say no (optional)')} value={reason} onChangeText={setReason} maxLength={300} />
          <RowWrap>
            <Button small title={tr('Accept')} loading={decide.busy} onPress={() => void decide.run(true)} />
            <Button small variant="secondary" title={tr('Decline')} loading={decide.busy} onPress={() => void decide.run(false)} />
          </RowWrap>
          <ErrorText error={decide.error} />
        </View>
      ) : null}

      <Body bold>{tr('Recent bills')}</Body>
      {b.bills.length === 0 ? <Muted>{tr('No bills yet.')}</Muted> : null}
      {b.bills.map((bill) => <BillLine key={bill.id} bill={bill} onDone={async () => { await refreshAll(); await billing.refetch(); }} />)}
    </Card>
  );
}

function BillLine({ bill, onDone }: { bill: BillRow; onDone: () => Promise<void> }) {
  const tr = useT();
  const c = useColors();
  const [open, setOpen] = useState(false);
  const [due, setDue] = useState(bill.due_date);
  const [note, setNote] = useState('');
  const min = bill.period_end;
  const max = addDays(istToday(), 90);
  const ok = isIsoDate(due) && due >= min && due <= max && note.trim().length > 0;
  const remake = useAction(async () => {
    await rpc('owner_remake_bill', { p_bill: bill.id, p_due_date: due, p_note: note.trim() });
    setOpen(false); setNote('');
    await onDone();
  });
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: space.sm, gap: space.xs }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: c.text, fontWeight: '700' }}>{tr('{from} – {to}', { from: formatDate(bill.period_start), to: formatDate(bill.period_end) })}</Text>
          <Text style={{ color: c.muted, fontSize: 13 }}>
            {bill.closing_balance_paise > 0
              ? tr('{amount} · due {date} · {no}', { amount: formatRupees(bill.closing_balance_paise), date: formatDate(bill.due_date), no: bill.bill_no })
              : tr('Nothing due · {no}', { no: bill.bill_no })}
          </Text>
          {bill.updated && bill.change_note ? <Text style={{ color: c.muted, fontSize: 13 }}>{tr('Updated: {note}', { note: bill.change_note })}</Text> : null}
        </View>
        {bill.outstanding_paise > 0
          ? <StatusPill tone="warn" text={tr('{amount} open', { amount: formatRupees(bill.outstanding_paise) })} />
          : <StatusPill tone="good" text={tr('Paid')} />}
      </View>
      {!open ? <Button small variant="ghost" title={tr('Re-make bill')} onPress={() => setOpen(true)} /> : (
        <View style={{ gap: space.sm }}>
          <Muted>{tr('The new bill uses this period’s entries as they are now. The customer is told it was updated.')}</Muted>
          <DateField label={tr('Due by')} value={due} onChange={setDue} min={min} max={max} />
          <Field label={tr('Reason (the customer sees it)')} value={note} onChangeText={setNote} maxLength={300} />
          <RowWrap>
            <Button small title={tr('Save new bill')} disabled={!ok} loading={remake.busy} onPress={() => void remake.run()} />
            <Button small variant="ghost" title={tr('Cancel')} onPress={() => setOpen(false)} />
          </RowWrap>
          <ErrorText error={remake.error} />
        </View>
      )}
    </View>
  );
}
