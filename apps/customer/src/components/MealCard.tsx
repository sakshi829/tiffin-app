import { useEffect, useState, type ReactNode } from 'react';
import { router } from 'expo-router';
import { Text, View } from 'react-native';
import {
  Body, Button, Card, ErrorText, H2, Icon, IconBadge, ICONS, Muted, radius, rpc, space, StatusPill, useAction, useColors, VegDot, useT,
  type IconName,
} from '@amruta/app-core';
import { describeLocation, formatCountdown, formatRupees, istClock, istToday, mealActions, type MyOrder } from '@amruta/shared';
import { useRefreshAll, useSettings } from '../lib/queries';

const STATUS: Record<MyOrder['status'], { text: string; tone: 'outline' | 'good' | 'bad' | 'warn' | 'muted' }> = {
  scheduled: { text: 'Coming', tone: 'outline' },
  delivered: { text: 'Delivered', tone: 'good' },
  not_delivered: { text: 'Not delivered', tone: 'bad' },
  skipped: { text: 'Skipped', tone: 'muted' },
  skipped_late: { text: 'Skipped late', tone: 'warn' },
  cancelled_closure: { text: 'Kitchen closed', tone: 'muted' },
};

/**
 * One meal (teal brand design, T134). `onDetailScreen`: hide the buttons that would open the screen
 * we're already on. Actions and rules are unchanged.
 */
export function MealCard({ order, menuText, now, onDetailScreen }: { order: MyOrder; menuText?: string; now: number; onDetailScreen?: boolean }) {
  const tr = useT();
  const c = useColors();
  const refreshAll = useRefreshAll();
  const settings = useSettings();
  const a = mealActions(order, now, istToday());
  const [confirmLate, setConfirmLate] = useState(false);
  const [undoUntil, setUndoUntil] = useState<number | null>(null);

  useEffect(() => {
    if (!undoUntil) return;
    const t = setTimeout(() => setUndoUntil(null), Math.max(0, undoUntil - Date.now()));
    return () => clearTimeout(t);
  }, [undoUntil]);

  const skip = useAction(async () => {
    const r = await rpc<{ status: string }>('customer_skip_meal', { p_order: order.order_id });
    setConfirmLate(false);
    if (r.status === 'skipped') setUndoUntil(Date.now() + 5000);
    await refreshAll();
  });
  const unskip = useAction(async () => {
    await rpc('customer_unskip_meal', { p_order: order.order_id });
    setUndoUntil(null);
    await refreshAll();
  });

  const extrasTotal = order.addons.reduce((s, x) => s + x.qty * x.unit_price_paise, 0);
  const addonCountdown = formatCountdown(order.addon_cutoff_at, now);
  const locationCountdown = formatCountdown(order.location_cutoff_at, now);
  const open = () => router.push({ pathname: '/meal/[id]', params: { id: order.order_id, date: order.order_date } });
  const hasPlace = !!(order.location_path || order.location_text);
  const lunch = order.meal_slot === 'lunch';

  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <IconBadge icon={lunch ? ICONS.sun : ICONS.moon} />
        <View style={{ flex: 1 }}><H2>{lunch ? tr('Lunch') : tr('Dinner')}</H2></View>
        <StatusPill text={tr(STATUS[order.status].text)} tone={STATUS[order.status].tone} />
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <VegDot veg={order.is_veg} />
        <Text style={{ color: c.text, fontSize: 17, fontWeight: '700', flex: 1 }}>{order.tiffin_type_name}</Text>
      </View>

      {menuText ? (
        <View style={{ backgroundColor: c.cream, borderRadius: radius.md, padding: space.md, gap: 2, borderWidth: 1, borderColor: c.border }}>
          <Text style={{ color: c.muted, fontSize: 13, fontWeight: '700' }}>{tr("Today's menu")}</Text>
          <Text style={{ color: c.text, fontSize: 15 }}>{menuText}</Text>
        </View>
      ) : null}

      {order.addons.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, alignItems: 'center' }}>
          {order.addons.map((x) => (
            <View key={x.addon_id} style={{ backgroundColor: c.chip, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text style={{ color: c.text, fontSize: 14, fontWeight: '600' }}>{`${x.name} × ${x.qty}`}</Text>
            </View>
          ))}
          <Text style={{ color: c.muted, fontSize: 14 }}>{tr('Extras {amount}', { amount: formatRupees(extrasTotal) })}</Text>
        </View>
      ) : null}

      {order.status === 'scheduled' ? (
        <>
          <InfoRow icon={ICONS.clock}>{tr('Delivery around {istClock}', { istClock: istClock(order.delivery_at) })}</InfoRow>
          {hasPlace ? <InfoRow icon={ICONS.pin}>{tr('To: {place}', { place: describeLocation(order) })}</InfoRow> : (
            <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center', backgroundColor: c.accentSoftOrange, borderRadius: radius.md, padding: space.md }}>
              <Icon name={ICONS.pin} size={18} color={c.warning} />
              <Text style={{ color: c.text, fontWeight: '700', flex: 1 }}>{tr('⚠ Tell us where you are today')}</Text>
            </View>
          )}
          {addonCountdown ? <Countdown icon={ICONS.clock} text={tr('You can skip or add extras until {istClock} (in {addonCountdown})', { istClock: istClock(order.addon_cutoff_at), addonCountdown })} /> : null}
          {!addonCountdown && locationCountdown ? <Countdown icon={ICONS.pin} text={tr('You can change place until {istClock} (in {locationCountdown})', { istClock: istClock(order.location_cutoff_at), locationCountdown })} /> : null}
        </>
      ) : null}
      {order.status === 'delivered' && order.box_kept_at ? <InfoRow icon={ICONS.box}>{tr('Box kept at: {box_kept_at}', { box_kept_at: order.box_kept_at })}</InfoRow> : null}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, alignItems: 'center' }}>
        {a.canSetLocation ? (
          <Grow><Button small title={tr('Where I am')} onPress={() => router.push({ pathname: '/location', params: { orderId: order.order_id, date: order.order_date } })} /></Grow>
        ) : null}
        {!onDetailScreen ? <Grow><Button small variant="secondary" title={a.canChangeExtras ? tr('Extras') : tr('Details')} onPress={open} /></Grow> : null}
        {a.canSkipFree ? <Button small variant="ghost" title={tr('Skip')} loading={skip.busy} onPress={() => void skip.run()} /> : null}
        {a.canSkipLate && !confirmLate ? <Button small variant="ghost" title={tr('Can\'t take it')} onPress={() => setConfirmLate(true)} /> : null}
        {a.canUnskip && !undoUntil ? <Button small variant="ghost" title={tr('I want it back')} loading={unskip.busy} onPress={() => void unskip.run()} /> : null}
        {a.canMarkBox && !order.box_kept_at && !onDetailScreen ? <Button small variant="ghost" title={tr('Where\'s the box?')} onPress={open} /> : null}
      </View>

      {undoUntil ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: c.chip, borderRadius: radius.md, padding: space.sm, paddingLeft: space.md }}>
          <Text style={{ color: c.text, fontWeight: '700', flex: 1 }}>{tr('Skipped.')}</Text>
          <Button small variant="secondary" title={tr('Undo')} loading={unskip.busy} onPress={() => void unskip.run()} />
        </View>
      ) : null}

      {confirmLate ? (
        <View style={{ backgroundColor: c.accentSoftOrange, borderRadius: radius.md, padding: space.md, gap: space.sm }}>
          <Body bold>{tr('The cutoff has passed, so your food may already be cooking.')}</Body>
          <Muted>
            {tr('Kitchen rule: {free} late skips a month are free; after that {percent}% of the price is charged. This cannot be undone.', {
              free: settings.data?.free_late_skips_per_month ?? 1, percent: settings.data?.late_skip_charge_percent ?? 100 })}</Muted>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            <Button small variant="danger" title={tr('Skip anyway')} loading={skip.busy} onPress={() => void skip.run()} />
            <Button small variant="ghost" title={tr('Keep my meal')} onPress={() => setConfirmLate(false)} />
          </View>
        </View>
      ) : null}
      <ErrorText error={skip.error ?? unskip.error} />
    </Card>
  );
}

function InfoRow({ icon, children }: { icon: IconName; children: ReactNode }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
      <Icon name={icon} size={18} color={c.secondary} />
      <Text style={{ color: c.text, fontSize: 15, flex: 1 }}>{children}</Text>
    </View>
  );
}

function Countdown({ icon, text }: { icon: IconName; text: string }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center', backgroundColor: c.accentSoft, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm }}>
      <Icon name={icon} size={16} color={c.onAccentSoft} />
      <Text style={{ color: c.onAccentSoft, fontSize: 13, fontWeight: '700', flex: 1 }}>{text}</Text>
    </View>
  );
}

/** The two main buttons share the row; the small text buttons sit after them. */
function Grow({ children }: { children: ReactNode }) {
  return <View style={{ flexGrow: 1, flexBasis: 120 }}>{children}</View>;
}
