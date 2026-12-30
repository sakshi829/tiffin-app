import { useEffect, useState } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { useQuery } from '@tanstack/react-query';
import {
  AppError, Body, Button, Card, DateField, ErrorText, Field, H2, isIosBrowser, Loading, Muted, newIdempotencyKey, pickAndUploadPhoto,
  PrivateImage, radius, rpc, Screen, space, useAction, useColors, useT,
} from '@amruta/app-core';
import { addDays, formatDate, formatRupees, isIsoDate, istToday, parseRupeesToPaise, upiPayLink, type PaymentTerms } from '@amruta/shared';
import { useMe } from '../../lib/auth';
import { useRefreshAll, useSettings } from '../../lib/queries';

const TIP_CHOICES = [0, 1000, 2000, 5000];   // none, ₹10, ₹20, ₹50 (or "Other")
const MAX_TIP_PAISE = 200000;                 // ₹2,000, as the database allows

/**
 * Pay with any UPI app, then tell the kitchen the UTR (UPI reference) so they can match it.
 * T138: customers who pay after the bill pay exactly what is due (or the part the kitchen allowed);
 * advance customers top up any amount. An optional tip for the team is added to the UPI amount.
 */
export default function Pay() {
  const tr = useT();
  const c = useColors();
  const { customer, kitchenId } = useMe();
  const settings = useSettings();
  const terms = useQuery({
    queryKey: ['me', kitchenId, 'payment_terms'],
    queryFn: async () => {
      const t = await rpc<PaymentTerms>('customer_payment_terms', { p_kitchen: kitchenId });
      return { ...t, balance_paise: Number(t.balance_paise), pending_paise: Number(t.pending_paise), payable_paise: Number(t.payable_paise),
        allowance: t.allowance ? { ...t.allowance, amount_now_paise: Number(t.allowance.amount_now_paise), remaining_paise: Number(t.allowance.remaining_paise) } : null,
        agreed_rest: t.agreed_rest ? { ...t.agreed_rest, remaining_paise: Number(t.agreed_rest.remaining_paise) } : null };
    },
  });
  // "Open UPI app" works on Android. On iPhone only if a UPI app has registered upi: links,
  // and never in iPhone Safari (it just shows "address invalid").
  const onIphone = Platform.OS === 'ios' || isIosBrowser();
  const [canOpenUpi, setCanOpenUpi] = useState(!onIphone);
  const refreshAll = useRefreshAll();
  const [idemKey] = useState(newIdempotencyKey);
  const [amount, setAmount] = useState('');           // advance customers only
  const [tipChoice, setTipChoice] = useState<number | 'other'>(0);
  const [tipOther, setTipOther] = useState('');
  const [utr, setUtr] = useState('');
  const [paidOn, setPaidOn] = useState(istToday());
  const [copied, setCopied] = useState(false);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [shotAdded, setShotAdded] = useState(false);

  const t = terms.data;
  const fixed = t?.billing_mode === 'postpaid';
  // what goes to the bill: fixed for postpaid customers, typed by advance customers
  const billPaise = !t ? null : fixed ? (t.allowance ? t.allowance.amount_now_paise : t.payable_paise) : parseRupeesToPaise(amount);
  const tipsOn = !!t?.tips_enabled;
  const tipPaise = !tipsOn ? 0 : tipChoice === 'other' ? (parseRupeesToPaise(tipOther || '0') ?? -1) : tipChoice;
  const tipOk = tipPaise >= 0 && tipPaise <= MAX_TIP_PAISE;
  const total = billPaise !== null && billPaise > 0 && tipOk ? billPaise + tipPaise : null;

  useEffect(() => {   // advance customers who owe something: suggest that amount
    if (t && !fixed && t.balance_paise > 0 && amount === '') setAmount((t.balance_paise / 100).toFixed(2).replace(/\.00$/, ''));
  }, [t]); // eslint-disable-line react-hooks/exhaustive-deps

  const upiId = settings.data?.upi_id ?? null;
  const link = upiId && total ? upiPayLink({
    upiId, payeeName: settings.data?.display_name ?? "Amruta's Kitchen", amountPaise: total, note: `Tiffin ${customer.full_name}`,
  }) : null;
  useEffect(() => {
    if (Platform.OS !== 'ios' || !link) return;
    Linking.canOpenURL(link).then(setCanOpenUpi).catch(() => setCanOpenUpi(false));   // needs LSApplicationQueriesSchemes "upi"
  }, [link]);

  const submit = useAction(async () => {
    if (billPaise === null || billPaise < 100 || !tipOk || !isIsoDate(paidOn)) throw new AppError('INVALID_AMOUNT');
    const r = await rpc<{ payment_id: string }>('customer_submit_payment', {
      p_kitchen: kitchenId, p_amount_paise: billPaise, p_tip_paise: tipPaise, p_utr: utr.replace(/\s/g, ''), p_paid_on: paidOn,
      p_idempotency_key: idemKey, p_note: null,
    });
    setPaymentId(r.payment_id);
    await refreshAll();
  });

  const screenshot = useAction(async () => {
    if (!paymentId) return;
    const path = await pickAndUploadPhoto('library', 'payment-proofs', `${kitchenId}/${customer.id}/${paymentId}.jpg`);
    if (!path) return;
    await rpc('customer_attach_payment_proof', { p_payment: paymentId, p_path: path });
    setShotAdded(true);
  });

  if (paymentId) {
    return (
      <Screen>
        <Stack.Screen options={{ title: tr('Payment sent') }} />
        <Card>
          <H2>{tr('Sent to the kitchen')}</H2>
          <Body>{tr('Your balance updates when the kitchen confirms the payment. You\'ll get an alert.')}</Body>
          {tipPaise > 0 ? <Body>{tr('Thank you for the {amount} tip for the team!', { amount: formatRupees(tipPaise) })}</Body> : null}
          <Muted>{tr('Optional: add a screenshot of the payment to help them find it.')}</Muted>
          {shotAdded ? <Body bold>{tr('Screenshot added. Thank you!')}</Body> : (
            <Button variant="secondary" title={tr('Add screenshot')} loading={screenshot.busy} onPress={() => void screenshot.run()} />
          )}
          <ErrorText error={screenshot.error} />
          <Button title={tr('Done')} onPress={() => router.back()} />
        </Card>
      </Screen>
    );
  }

  if (terms.isLoading) return <Loading />;
  const restText = (r: { remaining_paise: number; remaining_mode: 'next_bill' | 'by_date'; remaining_due: string | null }) =>
    r.remaining_mode === 'next_bill'
      ? tr('{amount} later: added to your next bill.', { amount: formatRupees(r.remaining_paise) })
      : tr('{amount} later: by {date}.', { amount: formatRupees(r.remaining_paise), date: formatDate(r.remaining_due ?? '') });

  // postpaid with nothing to pay
  if (t && fixed && !t.allowance && t.payable_paise <= 0) {
    return (
      <Screen>
        <Stack.Screen options={{ title: tr('Pay by UPI') }} />
        <Card style={{ alignItems: 'center', paddingVertical: space.xl }}>
          <Text style={{ color: c.text, fontSize: 18, fontWeight: '800' }}>{tr('Nothing to pay right now.')}</Text>
          {t.pending_paise > 0 ? <Muted>{tr('{amount} is waiting for the kitchen to confirm.', { amount: formatRupees(t.pending_paise) })}</Muted> : null}
          {t.agreed_rest ? <Muted>{restText(t.agreed_rest)}</Muted> : null}
        </Card>
        <ErrorText error={terms.error} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: tr('Pay by UPI') }} />
      <Card>
        <H2>{tr('1. Pay')}</H2>
        {fixed && billPaise !== null ? (
          <View style={{ backgroundColor: c.accentSoft, borderRadius: radius.md, padding: space.md, gap: 2 }}>
            <Text style={{ color: c.onAccentSoft, fontSize: 14, fontWeight: '700' }}>{t?.allowance ? tr('The kitchen allowed you to pay now') : tr('To pay')}</Text>
            <Text style={{ color: c.onAccentSoft, fontSize: 28, fontWeight: '800' }}>{formatRupees(billPaise)}</Text>
            {t?.allowance ? <Text style={{ color: c.onAccentSoft, fontSize: 14 }}>{restText(t.allowance)}</Text> : null}
            {t && t.pending_paise > 0 ? <Text style={{ color: c.onAccentSoft, fontSize: 13 }}>{tr('{amount} you sent earlier is waiting for the kitchen to confirm.', { amount: formatRupees(t.pending_paise) })}</Text> : null}
          </View>
        ) : (
          <Field label={tr('Amount (₹)')} value={amount} onChangeText={setAmount} numeric="money"
            error={amount && billPaise === null ? tr('Enter an amount like 1200') : null} />
        )}

        {tipsOn ? (
          <View style={{ gap: space.xs }}>
            <Text style={{ color: c.text, fontSize: 15, fontWeight: '600' }}>{tr('Add a tip for the team (optional)')}</Text>
            <View style={{ flexDirection: 'row', gap: space.sm }} accessibilityRole="radiogroup">
              {[...TIP_CHOICES, 'other' as const].map((v) => {
                const active = tipChoice === v;
                return (
                  <Pressable key={String(v)} accessibilityRole="radio" aria-checked={active} onPress={() => setTipChoice(v)}
                    style={{ flex: 1, minHeight: 42, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center',
                      backgroundColor: active ? c.chipActive : c.chip }}>
                    <Text style={{ color: active ? c.onChipActive : c.text, fontWeight: '700' }}>
                      {v === 'other' ? tr('Other') : v === 0 ? tr('No tip') : formatRupees(v)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {tipChoice === 'other' ? (
              <Field label={tr('Tip ₹')} value={tipOther} onChangeText={setTipOther} numeric="money" max={MAX_TIP_PAISE / 100} />
            ) : null}
            <Muted>{tr('Tips are shared among the whole kitchen team. They are not part of your bill.')}</Muted>
          </View>
        ) : null}

        {total && tipPaise > 0 ? (
          <Body bold>{tr('Total to send: {total} ({bill} + {tip} tip)', { total: formatRupees(total), bill: formatRupees(billPaise ?? 0), tip: formatRupees(tipPaise) })}</Body>
        ) : null}

        <PrivateImage bucket="kitchen-media" path={settings.data?.upi_qr_path} alt={tr('UPI QR code to pay the kitchen')} />
        {upiId ? (
          <>
            <Body>{tr('UPI ID: {upiId}', { upiId: upiId })}</Body>
            <Button small variant="secondary" title={copied ? tr('Copied') : tr('Copy UPI ID')}
              onPress={() => { void Clipboard.setStringAsync(upiId); setCopied(true); }} />
            {link && canOpenUpi ? <Button title={tr('Open UPI app to pay {value}', { value: total ? formatRupees(total) : '' })} onPress={() => void Linking.openURL(link)} /> : null}
            {onIphone ? (
              <Muted>{tr('Paying from this iPhone: copy the UPI ID and use "Pay to UPI ID" in your UPI app (Google Pay, PhonePe, Paytm…), or take a screenshot of the QR and pick it from your photos in the app\'s scanner.')}</Muted>
            ) : <Muted>{tr('If your UPI app doesn\'t open, scan the QR above or pay to the UPI ID from any UPI app.')}</Muted>}
          </>
        ) : <Muted>{tr('The kitchen hasn\'t added its UPI ID yet. Please ask them how to pay.')}</Muted>}
      </Card>
      <Card>
        <H2>{tr('2. Tell us the UTR')}</H2>
        <Muted>{tr('After paying, your UPI app shows a 12-digit UTR / UPI reference number.')}</Muted>
        <Field label={tr('UTR / UPI reference')} value={utr} onChangeText={setUtr} autoCapitalize="characters" maxLength={30}
          error={utr && !/^[A-Za-z0-9]{6,30}$/.test(utr.replace(/\s/g, '')) ? tr('Letters and numbers only') : null} />
        <DateField label={tr('Paid on')} value={paidOn} onChange={setPaidOn} min={addDays(istToday(), -60)} max={istToday()} />
        <ErrorText error={submit.error ?? terms.error} />
        <Button title={tr('Send to kitchen')} loading={submit.busy} disabled={total === null || utr.replace(/\s/g, '').length < 6}
          onPress={() => void submit.run()} />
      </Card>
    </Screen>
  );
}
