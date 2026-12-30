import { useEffect, useState } from 'react';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { formatRupees, istToday, isIsoDate, LIMITS, isValidEmail, isValidPhone, MAX_EMAIL_LENGTH, parseRupeesToPaise, type BoxFeeMode } from '@amruta/shared';
import { getSupabase } from '../../../lib/supabase';
import { AppError, run } from '../../../lib/api';
import { useStepUp } from '../../../lib/stepup';
import { useOwner } from '../../../lib/auth';
import { nodePath, useCustomer, usePlaces, useRefreshAll, useSettings } from '../../../lib/queries';
import { Button, Card, Chips, DateField, ErrorText, Field, H2, Loading, Muted, Screen, useAction } from '../../../ui/kit';
import { useT } from '@amruta/app-core';


export default function CustomerEdit() {
  const tr = useT();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { kitchenId } = useOwner();
  const existing = useCustomer(id);
  const places = usePlaces();
  const refreshAll = useRefreshAll();

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [locText, setLocText] = useState('');
  const [billing, setBilling] = useState<'postpaid' | 'advance'>('postpaid');
  const [joined, setJoined] = useState(istToday());
  const [freeSkips, setFreeSkips] = useState('');
  const [boxMode, setBoxMode] = useState<BoxFeeMode>('follow_global');
  const [boxPerDay, setBoxPerDay] = useState('');
  const [boxLost, setBoxLost] = useState('');
  const settings = useSettings();

  useEffect(() => {
    const c = existing.data;
    if (!c) return;
    setName(c.full_name); setPhone(c.phone ?? ''); setEmail(c.email ?? ''); setNotes(c.food_notes ?? '');
    setNodeId(c.default_location_node_id); setLocText(c.default_location_text ?? ''); setBilling(c.billing_mode);
    setJoined(c.joined_on); setFreeSkips(c.late_skip_free_override === null ? '' : String(c.late_skip_free_override));
    setBoxMode(c.box_fee_mode ?? 'follow_global');
    setBoxPerDay(c.box_fee_custom_per_day_paise == null ? '' : String(Number(c.box_fee_custom_per_day_paise) / 100));
    setBoxLost(c.box_lost_custom_fee_paise == null ? '' : String(Number(c.box_lost_custom_fee_paise) / 100));
  }, [existing.data]);

  const withStepUp = useStepUp();
  const save = useAction(async () => {
    if (!name.trim()) throw new AppError('NAME_REQUIRED');
    if (phone.trim() && !isValidPhone(phone)) throw new AppError('INVALID_PHONE');
    if (email.trim() && !isValidEmail(email)) throw new AppError('INVALID_EMAIL');
    if (!isIsoDate(joined)) throw new AppError('INVALID_DATES');
    const skips = freeSkips.trim() === '' ? null : Number(freeSkips);
    if (skips !== null && (!Number.isInteger(skips) || skips < 0 || skips > 31)) throw new AppError('CHECK_NUMBERS');
    const perDay = boxMode === 'custom' ? parseRupeesToPaise(boxPerDay || '0') : null;
    const lost = boxMode === 'custom' ? parseRupeesToPaise(boxLost || '0') : null;
    if (boxMode === 'custom' && (perDay === null || lost === null || perDay > 100_000 || lost > 1_000_000)) throw new AppError('CHECK_NUMBERS');
    const fields = {
      full_name: name.trim(), phone: phone.trim() || null, email: email.trim().toLowerCase() || null,
      food_notes: notes.trim() || null, default_location_node_id: nodeId, default_location_text: locText.trim() || null,
      billing_mode: billing, joined_on: joined, late_skip_free_override: skips,
      box_fee_mode: boxMode, box_fee_custom_per_day_paise: perDay, box_lost_custom_fee_paise: lost,
    };
    const db = getSupabase();
    // Changing free late skips or box charges asks for the authenticator code (database rule); other fields don't.
    const saved = await withStepUp(() => id
      ? run<{ id: string }>(db.from('customers').update(fields).eq('id', id).select('id').single())
      : run<{ id: string }>(db.from('customers').insert({ ...fields, kitchen_id: kitchenId }).select('id').single()));
    await refreshAll();
    router.replace({ pathname: '/customer/[id]', params: { id: saved.id } });
  });

  if (id && existing.isLoading) return <Loading />;
  const activeNodes = (places.data?.nodes ?? []).filter((n) => n.active);

  return (
    <Screen>
      <Stack.Screen options={{ title: id ? tr('Edit customer') : tr('New customer') }} />
      <Card>
        <Field label={tr('Full name *')} value={name} onChangeText={setName} maxLength={100} />
        <Field label={tr('Phone')} value={phone} onChangeText={setPhone} numeric="phone" />
        <Field label={tr('Email (optional)')} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" maxLength={MAX_EMAIL_LENGTH}
          error={email.trim() && !isValidEmail(email) ? tr('Check the email') : null} />
        <Field label={tr('Food notes (allergies, less spicy...)')} value={notes} onChangeText={setNotes} multiline maxLength={LIMITS.noteTextMax} />
      </Card>
      <Card>
        <H2>{tr('Usual place')}</H2>
        {activeNodes.length === 0 ? <Muted>{tr('Add places in More › Locations to pick from a list.')}</Muted> : (
          <Chips value={nodeId ?? ''} onChange={(v) => setNodeId(v === '' ? null : v)} options={[
            { value: '', label: 'None' },
            ...activeNodes.map((n) => ({ value: n.id, label: nodePath(n.id, places.data) ?? n.name })),
          ]} />
        )}
        <Field label={tr('Or describe it')} value={locText} onChangeText={setLocText} maxLength={LIMITS.locationTextMax} />
      </Card>
      <Card>
        <H2>{tr('Billing')}</H2>
        <Chips value={billing} onChange={setBilling} options={[
          { value: 'postpaid', label: 'Pays monthly' }, { value: 'advance', label: 'Pays in advance' },
        ]} />
        <DateField label={tr('Joined on')} value={joined} onChange={setJoined} max={istToday()} />
        <Field label={tr('Free late skips per month (empty = kitchen default)')} value={freeSkips} onChangeText={setFreeSkips}
          numeric="integer" min={0} max={31} maxLength={2} />
      </Card>
      <Card>
        <H2>{tr('Box charges')}</H2>
        <Chips value={boxMode} onChange={setBoxMode} options={[
          { value: 'follow_global', label: 'Kitchen rule' }, { value: 'exempt', label: 'No box charges' }, { value: 'custom', label: 'Own amounts' },
        ]} />
        {boxMode === 'follow_global' ? <Muted>{settings.data?.box_fee_enabled
          ? tr('Kitchen rule: {amount} a day after {days} free days; {lost} for a lost box.', { amount: formatRupees(Number(settings.data.box_fee_per_day_paise)), days: settings.data.box_free_days, lost: formatRupees(Number(settings.data.box_lost_fee_paise)) })
          : tr('Box charges are off for the kitchen (More › Business & rules).')}</Muted> : null}
        {boxMode === 'custom' ? (
          <>
            <Field label={tr('Charge ₹ per day')} value={boxPerDay} onChangeText={setBoxPerDay} numeric="money" max={1000} />
            <Field label={tr('Lost box charge ₹')} value={boxLost} onChangeText={setBoxLost} numeric="money" max={10000} />
          </>
        ) : null}
      </Card>
      <ErrorText error={save.error} />
      <Button title={tr('Save')} onPress={() => void save.run()} loading={save.busy} disabled={!name.trim()} />
    </Screen>
  );
}
