import { useState } from 'react';
import { Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { formatDate, formatRupees, istWhen, parseRupeesToPaise } from '@amruta/shared';
import { IconBadge, ICONS, radius, space, useColors, useT } from '@amruta/app-core';
import { rpc } from '../../../lib/api';
import { useOwner } from '../../../lib/auth';
import { useRefreshAll, useTipBox } from '../../../lib/queries';
import { Body, Button, Card, Empty, ErrorText, Field, H2, ListRow, Loading, Muted, SavedNote, Screen, useAction } from '../../../ui/kit';

/** Tips customers added for the team (T138): what came in, what you shared out, what is left. */
export default function Tips() {
  const tr = useT();
  const c = useColors();
  const { kitchenId } = useOwner();
  const box = useTipBox();
  const refreshAll = useRefreshAll();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const paise = parseRupeesToPaise(amount);
  const left = box.data?.to_share_paise ?? 0;
  const share = useAction(async () => {
    await rpc('owner_share_tips', { p_kitchen: kitchenId, p_amount_paise: paise, p_note: note.trim() });
    setAmount(''); setNote('');
    await refreshAll(); await box.refetch();
  });

  if (box.isLoading) return <Loading />;
  const b = box.data;
  return (
    <Screen refreshing={box.isFetching} onRefresh={() => void box.refetch()}>
      <Stack.Screen options={{ title: tr('Tip box') }} />
      <View style={{ backgroundColor: c.primary, borderRadius: radius.lg, padding: space.lg, gap: 4 }}>
        <Text style={{ color: c.onPrimary, fontSize: 15, fontWeight: '600', opacity: 0.92 }}>{tr('To share with the team')}</Text>
        <Text style={{ color: c.onPrimary, fontSize: 32, fontWeight: '800' }}>{formatRupees(left)}</Text>
        <Text style={{ color: c.onPrimary, fontSize: 14, opacity: 0.92 }}>
          {tr('Collected {collected} · Shared {shared}', { collected: formatRupees(b?.collected_paise ?? 0), shared: formatRupees(b?.shared_paise ?? 0) })}
        </Text>
      </View>
      <ErrorText error={box.error} />

      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <IconBadge icon={ICONS.people} />
          <H2>{tr('Share out')}</H2>
        </View>
        <Muted>{tr('After you hand the tips to your team, write it down here so the box stays right.')}</Muted>
        <Field label={tr('Amount shared ₹')} value={amount} onChangeText={setAmount} numeric="money" max={left / 100} />
        <Field label={tr('How it was shared')} value={note} onChangeText={setNote} maxLength={300} placeholder={tr('e.g. Ravi ₹60, Sunita ₹60')} />
        <ErrorText error={share.error} />
        <Button title={tr('Save')} loading={share.busy} disabled={!paise || paise > left || !note.trim()} onPress={() => void share.run()} />
        <SavedNote action={share} />
      </Card>

      <Card>
        <H2>{tr('Tips received')}</H2>
        {(b?.tips ?? []).length === 0 ? <Empty text={tr('No tips yet.')} /> : (b?.tips ?? []).map((t) => (
          <ListRow key={t.id} title={`${t.customer_name} · ${formatRupees(t.tip_paise)}`} subtitle={tr('Paid {date}', { date: formatDate(t.paid_on) })} />
        ))}
      </Card>
      {(b?.payouts ?? []).length > 0 ? (
        <Card>
          <H2>{tr('Shared out')}</H2>
          {(b?.payouts ?? []).map((p) => (
            <ListRow key={p.id} title={`${formatRupees(p.amount_paise)} · ${p.note}`} subtitle={istWhen(p.created_at)} />
          ))}
        </Card>
      ) : null}
      <Body>{tr('Tips are never part of a customer\'s bill or your earnings.')}</Body>
    </Screen>
  );
}
