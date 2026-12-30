import { useState } from 'react';
import { Text, View } from 'react-native';
import { addDays, formatDate, formatRupees, isIsoDate, istToday, parseRupeesToPaise } from '@amruta/shared';
import { IconBadge, ICONS, radius, space, useColors, useT } from '@amruta/app-core';
import { rpc } from '../lib/api';
import { usePaymentTerms, useRefreshAll } from '../lib/queries';
import { Body, Button, Card, Chips, DateField, ErrorText, Field, H2, Muted, RowWrap, SavedNote, useAction } from '../ui/kit';

/**
 * Customer page (T138): customers pay exactly what is due from their app. When they ask you and you
 * agree, allow one part payment here: they pay that amount now; the rest is added to the next bill
 * or is due by a date you pick (no late fee on it until then).
 */
export function PartPaymentCard({ customerId }: { customerId: string }) {
  const tr = useT();
  const c = useColors();
  const terms = usePaymentTerms(customerId);
  const refreshAll = useRefreshAll();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<'next_bill' | 'by_date'>('next_bill');
  const [due, setDue] = useState(addDays(istToday(), 7));
  const t = terms.data;
  const now = parseRupeesToPaise(amount);
  const payable = t?.payable_paise ?? 0;
  const ok = now !== null && now >= 100 && now < payable && (mode === 'next_bill' || isIsoDate(due));

  const allow = useAction(async () => {
    await rpc('owner_allow_part_payment', { p_customer: customerId, p_amount_now_paise: now, p_remaining_mode: mode, p_remaining_due: mode === 'by_date' ? due : null });
    setOpen(false); setAmount('');
    await refreshAll(); await terms.refetch();
  });
  const cancel = useAction(async () => {
    await rpc('owner_cancel_part_payment', { p_customer: customerId });
    await refreshAll(); await terms.refetch();
  });

  if (!t || t.billing_mode !== 'postpaid') return null;
  const a = t.allowance;
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <IconBadge icon={ICONS.wallet} />
        <View style={{ flex: 1 }}><H2>{tr('Part payment')}</H2></View>
      </View>
      {a ? (
        <View style={{ backgroundColor: c.accentSoft, borderRadius: radius.md, padding: space.md, gap: 2 }}>
          <Text style={{ color: c.onAccentSoft, fontWeight: '800', fontSize: 16 }}>{tr('Allowed: {amount} now', { amount: formatRupees(a.amount_now_paise) })}</Text>
          <Text style={{ color: c.onAccentSoft }}>
            {a.remaining_mode === 'next_bill'
              ? tr('{amount} later: added to the next bill.', { amount: formatRupees(a.remaining_paise) })
              : tr('{amount} later: by {date}.', { amount: formatRupees(a.remaining_paise), date: formatDate(a.remaining_due ?? '') })}
          </Text>
          <Text style={{ color: c.onAccentSoft, fontSize: 13 }}>{tr('The customer sees this in their app until they pay.')}</Text>
        </View>
      ) : (
        <Muted>{payable > 0
          ? tr('{amount} is due. Customers pay the full amount from the app unless you allow a part payment here.', { amount: formatRupees(payable) })
          : tr('Nothing is due right now.')}</Muted>
      )}
      {a ? <Button small variant="ghost" title={tr('Take back this permission')} loading={cancel.busy} onPress={() => void cancel.run()} /> : null}
      {!a && payable > 100 && !open ? <Button small variant="secondary" title={tr('Allow part payment')} onPress={() => setOpen(true)} /> : null}
      {open ? (
        <>
          <Field label={tr('They can pay now ₹')} value={amount} onChangeText={setAmount} numeric="money" max={(payable - 1) / 100}
            hint={now && now < payable ? tr('Remaining: {amount}', { amount: formatRupees(payable - now) }) : undefined} />
          <Body bold>{tr('The remaining amount')}</Body>
          <Chips value={mode} onChange={setMode} options={[{ value: 'next_bill', label: 'Add to next bill' }, { value: 'by_date', label: 'Due by a date' }]} />
          {mode === 'by_date' ? <DateField label={tr('Remaining due by')} value={due} onChange={setDue} min={istToday()} max={addDays(istToday(), 90)} /> : null}
          <Muted>{tr('No late fee on the remaining amount until then.')}</Muted>
          <RowWrap>
            <Button small title={tr('Allow')} disabled={!ok} loading={allow.busy} onPress={() => void allow.run()} />
            <Button small variant="ghost" title={tr('Cancel')} onPress={() => setOpen(false)} />
          </RowWrap>
        </>
      ) : null}
      <ErrorText error={allow.error ?? cancel.error ?? terms.error} />
      <SavedNote action={allow} />
    </Card>
  );
}
