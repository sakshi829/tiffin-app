import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import {
  Body, Button, Card, ErrorText, Field, H2, Icon, ICONS, Muted, newIdempotencyKey, rpc, RowWrap, space, useAction, useColors, useT,
} from '@amruta/app-core';
import { formatDate, formatRupees, type BoxToReturn } from '@amruta/shared';
import { useBoxesToReturn, useRefreshAll } from '../lib/queries';

/**
 * Top of Today (T133): every delivered meal whose empty box we haven't heard about yet.
 * It stays until the customer says where the box is (or staff collect it).
 */
export function BoxReturnCard() {
  const tr = useT();
  const c = useColors();
  const boxes = useBoxesToReturn();
  const [thanksAt, setThanksAt] = useState(0);
  useEffect(() => {
    if (!thanksAt) return;
    const id = setTimeout(() => setThanksAt(0), 4000);
    return () => clearTimeout(id);
  }, [thanksAt]);

  const list = boxes.data ?? [];
  if (list.length === 0) {
    return thanksAt ? (
      <Card><Body bold>{`✓ ${tr('Thank you! We will collect it from there.')}`}</Body></Card>
    ) : null;
  }
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Icon name={ICONS.box} size={22} color={c.warning} />
        <H2>{list.length === 1 ? tr('Where is your tiffin box?') : tr('Where are your {count} tiffin boxes?', { count: list.length })}</H2>
      </View>
      <Muted>{tr('Leave the empty box where we can pick it up, then tell us here.')}</Muted>
      {list.map((b) => <BoxRow key={b.order_id} box={b} onSaved={() => setThanksAt(Date.now())} />)}
    </Card>
  );
}

function BoxRow({ box, onSaved }: { box: BoxToReturn; onSaved: () => void }) {
  const tr = useT();
  const c = useColors();
  const refreshAll = useRefreshAll();
  const [other, setOther] = useState(false);
  const [text, setText] = useState('');
  const [key] = useState(newIdempotencyKey);
  const save = useAction(async (place: string) => {
    await rpc('customer_mark_box_kept', { p_order: box.order_id, p_location_text: place, p_idempotency_key: key });
    onSaved();
    await refreshAll();
  });
  const meal = box.meal_slot === 'lunch' ? tr('Lunch box') : tr('Dinner box');
  return (
    <View style={{ gap: space.sm, paddingTop: space.sm }}>
      <Body bold>{`${meal} · ${formatDate(box.order_date)}`}</Body>
      {box.not_found_at ? <Text accessibilityRole="alert" style={{ color: c.danger, fontWeight: '600' }}>{tr('We could not find it where you said. Where is it now?')}</Text> : null}
      {box.fees_on ? <Muted>{feeText(tr, box)}</Muted> : null}
      {box.charged_paise > 0 ? <Muted>{tr('{amount} charged so far for this box.', { amount: formatRupees(box.charged_paise) })}</Muted> : null}
      {!other ? (
        <RowWrap>
          {box.place && !box.not_found_at ? (
            <View style={{ flexGrow: 1, flexBasis: 140 }}><Button small title={tr('Kept at my delivery place')} loading={save.busy} onPress={() => void save.run(box.place!)} /></View>
          ) : null}
          <View style={{ flexGrow: 1, flexBasis: 140 }}><Button small variant={box.place && !box.not_found_at ? 'secondary' : 'primary'} title={tr('Kept somewhere else')} onPress={() => setOther(true)} /></View>
        </RowWrap>
      ) : (
        <>
          <Field label={tr('Where did you keep it?')} value={text} onChangeText={setText} maxLength={120} placeholder={tr('e.g. Nurse station, Ward 5')} />
          <RowWrap>
            <Button small title={tr('Save')} loading={save.busy} disabled={!text.trim()} onPress={() => void save.run(text.trim())} />
            <Button small variant="ghost" title={tr('Cancel')} onPress={() => { setOther(false); setText(''); }} />
          </RowWrap>
        </>
      )}
      <ErrorText error={save.error} />
    </View>
  );
}

/** "Free until Thu, 3 Dec. After that ₹10 a day; after 7 days ₹150 for a lost box." */
function feeText(tr: ReturnType<typeof useT>, b: BoxToReturn): string {
  const values = { date: formatDate(b.free_until), amount: formatRupees(b.per_day_paise), days: b.lost_after_days, lost: formatRupees(b.lost_fee_paise) };
  if (b.per_day_paise > 0 && b.lost_fee_paise > 0) return tr('Free until {date}. After that {amount} a day; after {days} days {lost} for a lost box.', values);
  if (b.per_day_paise > 0) return tr('Free until {date}. After that {amount} a day until it is back.', values);
  if (b.lost_fee_paise > 0) return tr('If it is not back within {days} days, {lost} is charged for a lost box.', values);
  return '';
}
