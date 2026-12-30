import { useEffect, useState } from 'react';
import { router, Stack } from 'expo-router';
import { formatRupees, formatTime, parseRupeesToPaise, parseTime, type BusinessSettings, type SignupMode, isValidPhone } from '@amruta/shared';
import { AppError, rpc } from '../../../lib/api';
import { useOwner } from '../../../lib/auth';
import { useStepUp } from '../../../lib/stepup';
import { useRefreshAll, useSettings } from '../../../lib/queries';
import { Button, Card, Chips, ErrorText, Field, H2, Loading, Muted, SavedNote, Screen, SwitchRow, useAction } from '../../../ui/kit';
import { pickAndUploadPhoto, PrivateImage, useT } from '@amruta/app-core';

const UPI = /^[A-Za-z0-9.\-_]{2,64}@[A-Za-z0-9]{2,64}$/;
const int = (v: string, min: number, max: number) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; };

/** Your UPI QR picture, shown to customers on "Pay by UPI". Private: only people of your kitchen can see it. */
function UpiQrCard({ current }: { current: string | null }) {
  const tr = useT();
  const { kitchenId } = useOwner();
  const withStepUp = useStepUp();
  const refreshAll = useRefreshAll();
  const upload = useAction(async () => {
    const path = await pickAndUploadPhoto('library', 'kitchen-media', `${kitchenId}/upi-qr-${Date.now()}.jpg`);
    if (!path) return;
    await withStepUp(() => rpc('owner_update_settings', { p_kitchen: kitchenId, p: { upi_qr_path: path } }));
    await refreshAll();
  });
  return (
    <Card>
      <H2>{tr('UPI QR picture')}</H2>
      <Muted>{tr('Screenshot of your business UPI QR (PhonePe / Paytm / Google Pay for Business). Customers see it when paying.')}</Muted>
      <PrivateImage bucket="kitchen-media" path={current} alt={tr('Current UPI QR code')} />
      <ErrorText error={upload.error} />
      <Button small variant="secondary" title={current ? tr('Change QR picture') : tr('Add QR picture')} loading={upload.busy} onPress={() => void upload.run()} />
    </Card>
  );
}

export default function BusinessSettingsScreen() {
  const tr = useT();
  const { kitchenId } = useOwner();
  const settings = useSettings();
  const refreshAll = useRefreshAll();
  const withStepUp = useStepUp();
  const s = settings.data;

  const [name, setName] = useState('');
  const [upi, setUpi] = useState('');
  const [freeSkips, setFreeSkips] = useState('1');
  const [skipPct, setSkipPct] = useState('100');
  const [horizon, setHorizon] = useState('7');
  const [feeOn, setFeeOn] = useState(false);
  const [feeGrace, setFeeGrace] = useState('7');
  const [feeType, setFeeType] = useState<'flat' | 'percent'>('flat');
  const [feeValue, setFeeValue] = useState('');
  const [lowBal, setLowBal] = useState('200');
  const [signup, setSignup] = useState<SignupMode>('invite_only');
  const [contact, setContact] = useState('');
  // box returns (T133)
  const [boxAsk, setBoxAsk] = useState('3');
  const [boxMorning, setBoxMorning] = useState('9:00 AM');
  const [boxEvening, setBoxEvening] = useState('7:00 PM');
  const [boxFeeOn, setBoxFeeOn] = useState(false);
  const [boxFree, setBoxFree] = useState('2');
  const [boxPerDay, setBoxPerDay] = useState('10');
  const [boxLostDays, setBoxLostDays] = useState('7');
  const [boxLostFee, setBoxLostFee] = useState('0');

  useEffect(() => {
    if (!s) return;
    setName(s.display_name); setUpi(s.upi_id ?? ''); setFreeSkips(String(s.free_late_skips_per_month));
    setSkipPct(String(s.late_skip_charge_percent)); setHorizon(String(s.order_horizon_days)); setFeeOn(s.late_fee_enabled);
    setFeeGrace(String(s.late_fee_grace_days)); setFeeType(s.late_fee_type);
    setFeeValue(s.late_fee_type === 'flat' ? String(s.late_fee_value / 100) : String(s.late_fee_value));
    setLowBal(String(Number(s.low_balance_threshold_paise) / 100)); setSignup(s.signup_mode); setContact(s.contact_phone ?? '');
    setBoxAsk(String(s.box_ask_after_hours)); setBoxMorning(formatTime(s.box_reminder_morning)); setBoxEvening(formatTime(s.box_reminder_evening));
    setBoxFeeOn(s.box_fee_enabled); setBoxFree(String(s.box_free_days)); setBoxPerDay(String(Number(s.box_fee_per_day_paise) / 100));
    setBoxLostDays(String(s.box_lost_after_days)); setBoxLostFee(String(Number(s.box_lost_fee_paise) / 100));
  }, [s]);

  const save = useAction(async () => {
    if (!s) return;
    const fee = feeType === 'flat' ? parseRupeesToPaise(feeValue || '0') : int(feeValue || '0', 0, 100);
    const low = parseRupeesToPaise(lowBal || '0');
    const next: Partial<BusinessSettings> = {
      display_name: name.trim(), upi_id: upi.trim() || null,
      free_late_skips_per_month: int(freeSkips, 0, 31) ?? undefined, late_skip_charge_percent: int(skipPct, 0, 100) ?? undefined,
      order_horizon_days: int(horizon, 1, 31) ?? undefined, late_fee_enabled: feeOn, late_fee_grace_days: int(feeGrace, 0, 90) ?? undefined,
      late_fee_type: feeType, late_fee_value: fee ?? undefined, low_balance_threshold_paise: low ?? undefined, signup_mode: signup,
      contact_phone: contact.trim() || null,
      box_ask_after_hours: int(boxAsk, 0, 24) ?? undefined,
      box_reminder_morning: parseTime(boxMorning) ?? undefined, box_reminder_evening: parseTime(boxEvening) ?? undefined,
      box_fee_enabled: boxFeeOn, box_free_days: int(boxFree, 0, 30) ?? undefined,
      box_fee_per_day_paise: parseRupeesToPaise(boxPerDay || '0') ?? undefined, box_lost_after_days: int(boxLostDays, 1, 60) ?? undefined,
      box_lost_fee_paise: parseRupeesToPaise(boxLostFee || '0') ?? undefined,
    };
    if (next.box_free_days !== undefined && next.box_lost_after_days !== undefined && next.box_lost_after_days <= next.box_free_days) {
      throw new AppError('BOX_DAYS_ORDER');
    }
    if (next.box_reminder_morning && next.box_reminder_evening && next.box_reminder_morning >= next.box_reminder_evening) {
      throw new AppError('BOX_REMINDER_ORDER');
    }
    if (Object.values(next).some((v) => v === undefined) || !name.trim() || (upi.trim() && !UPI.test(upi.trim()))
        || (contact.trim() && !isValidPhone(contact.trim()))) {
      throw new AppError('INVALID_SETTING');
    }
    // Send only what changed.
    const current = (k: string) => { const v = (s as unknown as Record<string, unknown>)[k]; return k.startsWith('box_reminder_') && typeof v === 'string' ? v.slice(0, 5) : k.endsWith('_paise') ? Number(v) : v; };
    const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => current(k) !== v));
    if (Object.keys(changed).length > 0) {
      await withStepUp(() => rpc('owner_update_settings', { p_kitchen: kitchenId, p: changed }));
      await refreshAll();
    }
    router.back();
  });

  if (settings.isLoading) return <Loading />;
  return (
    <Screen>
      <Stack.Screen options={{ title: tr('Business & rules') }} />
      <Card>
        <Field label={tr('Business name')} value={name} onChangeText={setName} maxLength={100} />
        <Field label={tr('UPI ID for payments')} value={upi} onChangeText={setUpi} autoCapitalize="none" placeholder={tr('name@bank')} maxLength={129}
          error={upi.trim() && !UPI.test(upi.trim()) ? tr('Looks wrong, e.g. amrutaskitchen@okaxis') : null} />
        <Field label={tr('Kitchen phone (customers can call / WhatsApp)')} value={contact} onChangeText={setContact} numeric="phone" />
        <Field label={tr('Days of orders to prepare ahead')} value={horizon} onChangeText={setHorizon} numeric="integer" min={1} max={31} maxLength={2} />
      </Card>
      <UpiQrCard current={s?.upi_qr_path ?? null} />
      <Card>
        <H2>{tr('Skipping after the cutoff')}</H2>
        <Field label={tr('Free late skips per customer per month')} value={freeSkips} onChangeText={setFreeSkips} numeric="integer" min={0} max={31} maxLength={2} />
        <Field label={tr('Charge for a late skip (% of meal price)')} value={skipPct} onChangeText={setSkipPct} numeric="integer" min={0} max={100} maxLength={3} />
        <Muted>{tr('You can set a different number of free skips for one customer on their page, and waive any single charge.')}</Muted>
      </Card>
      <Card>
        <H2>{tr('Late payment fee')}</H2>
        <SwitchRow label={tr('Charge a late fee')} value={feeOn} onValueChange={setFeeOn}
          hint={tr('Only for bills made after you switch this on. Customers get a reminder 2 days before the due date; the fee is added once, the day after.')} />
        <Field label={tr('Days after the bill before the fee')} value={feeGrace} onChangeText={setFeeGrace} numeric="integer" min={0} max={90} maxLength={2} />
        <Chips value={feeType} onChange={setFeeType} options={[{ value: 'flat', label: 'Fixed ₹' }, { value: 'percent', label: '% of due' }]} />
        <Field label={feeType === 'flat' ? tr('Fee ₹') : tr('Fee %')} value={feeValue} onChangeText={setFeeValue} numeric="money" />
      </Card>
      <Card>
        <H2>{tr('Tiffin box returns')}</H2>
        <Muted>{tr('After each delivery, customers must tell you where they kept the empty box. Their app shows a card until they answer.')}</Muted>
        <Field label={tr('Ask them this many hours after delivery')} value={boxAsk} onChangeText={setBoxAsk} numeric="integer" min={0} max={24} maxLength={2} />
        <Field label={tr('Morning reminder')} value={boxMorning} onChangeText={setBoxMorning} placeholder={tr('9:00 AM')} maxLength={8}
          error={boxMorning && !parseTime(boxMorning) ? tr('e.g. 1:30 PM or 13:30') : null} />
        <Field label={tr('Evening reminder')} value={boxEvening} onChangeText={setBoxEvening} placeholder={tr('7:00 PM')} maxLength={8}
          error={boxEvening && !parseTime(boxEvening) ? tr('e.g. 1:30 PM or 13:30') : null} />
        <SwitchRow label={tr('Charge for boxes not returned')} value={boxFeeOn} onValueChange={setBoxFeeOn}
          hint={tr('Only for meals from the day you switch this on. Waiting at the place the customer told you is never charged.')} />
        {boxFeeOn ? (
          <>
            <Field label={tr('Free days')} value={boxFree} onChangeText={setBoxFree} numeric="integer" min={0} max={30} maxLength={2} />
            <Field label={tr('Then charge ₹ per day')} value={boxPerDay} onChangeText={setBoxPerDay} numeric="money" max={1000} />
            <Field label={tr('Box counts as lost after (days)')} value={boxLostDays} onChangeText={setBoxLostDays} numeric="integer" min={1} max={60} maxLength={2} />
            <Field label={tr('Lost box charge ₹ (added once; cancelled if the box comes back)')} value={boxLostFee} onChangeText={setBoxLostFee} numeric="money" max={10000} />
            <Muted>{tr('You can make one customer exempt or give them their own amounts on their page.')}</Muted>
          </>
        ) : null}
      </Card>
      {s ? <BillsCard period={s.bill_period} auto={s.auto_bills} /> : null}
      <TipsCard on={!!s?.tips_enabled} />
      <Card>
        <H2>{tr('Advance customers')}</H2>
        <Field label={tr('Warn when advance is below ₹ (now {value})', { value: s ? formatRupees(Number(s.low_balance_threshold_paise)) : '' })}
          value={lowBal} onChangeText={setLowBal} numeric="money" />
      </Card>
      <Card>
        <H2>{tr('Who can join')}</H2>
        <Chips value={signup} onChange={setSignup} options={[
          { value: 'invite_only', label: 'Invite code only' },
          { value: 'request_to_join', label: 'Request, I approve' },
          { value: 'open', label: 'Anyone (later)' },
        ]} />
        <Muted>{tr('Keep "Invite code only" until you want new people to ask to join.')}</Muted>
      </Card>
      <Muted>{tr('Saving needs your authenticator code.')}</Muted>
      <ErrorText error={save.error} />
      <Button title={tr('Save')} onPress={() => void save.run()} loading={save.busy} />
    </Screen>
  );
}

/** Tips for the team (T138): customers may add one when paying by UPI. Saved at once. */
/** Weekly or monthly bills for everyone, made automatically (T139). One customer can differ: set it on their page. */
function BillsCard({ period, auto }: { period: 'weekly' | 'monthly'; auto: boolean }) {
  const tr = useT();
  const { kitchenId } = useOwner();
  const withStepUp = useStepUp();
  const refreshAll = useRefreshAll();
  const save = useAction(async (next: { period: 'weekly' | 'monthly'; auto: boolean }) => {
    await withStepUp(() => rpc('owner_set_billing_defaults', { p_kitchen: kitchenId, p_period: next.period, p_auto: next.auto }));
    await refreshAll();
  });
  return (
    <Card>
      <H2>{tr('Bills')}</H2>
      <Chips value={period} onChange={(v) => void save.run({ period: v, auto })}
        options={[{ value: 'monthly', label: 'Every month' }, { value: 'weekly', label: 'Every week (Mon–Sun)' }]} />
      <SwitchRow label={tr('Make bills automatically')} value={auto} onValueChange={(v) => void save.run({ period, auto: v })}
        hint={auto
          ? (period === 'weekly' ? tr('Weekly bills are made every Monday morning for the week before.') : tr('Monthly bills are made on the 1st morning for the month before.'))
          : tr('Off: make bills yourself from Money › Bills.')} />
      <Muted>{tr('For one customer, change it on their page. Customers can also ask for a different period.')}</Muted>
      <ErrorText error={save.error} />
      <SavedNote action={save} />
    </Card>
  );
}

function TipsCard({ on }: { on: boolean }) {
  const tr = useT();
  const { kitchenId } = useOwner();
  const withStepUp = useStepUp();
  const refreshAll = useRefreshAll();
  const save = useAction(async (v: boolean) => {
    await withStepUp(() => rpc('owner_set_tips_enabled', { p_kitchen: kitchenId, p_on: v }));
    await refreshAll();
  });
  return (
    <Card>
      <H2>{tr('Tips for the team')}</H2>
      <SwitchRow label={tr('Customers can add a tip when paying')} value={on} onValueChange={(v) => void save.run(v)}
        hint={tr('Tips go to the tip box (Money › Tip box), never to the bill. You share them out.')} />
      <ErrorText error={save.error} />
      <SavedNote action={save} />
    </Card>
  );
}
