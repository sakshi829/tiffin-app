import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Card, ErrorText, Icon, IconBadge, ICONS, Muted, radius, Screen, SkeletonCard, space, useColors, useT, type IconName } from '@amruta/app-core';
import { addDays, formatDate, formatRupees, istToday } from '@amruta/shared';
import { useMe } from '../../../lib/auth';
import { useBalance, useClosures, useDailyMenus, useNow, useUpcomingOrders } from '../../../lib/queries';
import { MealCard } from '../../../components/MealCard';
import { SpecialsCard } from '../../../components/SpecialsCard';
import { BoxReturnCard } from '../../../components/BoxReturnCard';

/** Customer home (teal brand design, T134): boxes to return, balance, today's and tomorrow's meals. */
export default function Home() {
  const tr = useT();
  const c = useColors();
  const { customer } = useMe();
  const now = useNow();
  const today = istToday();
  const tomorrow = addDays(today, 1);
  const orders = useUpcomingOrders();
  const menus = useDailyMenus(today, tomorrow);
  const closures = useClosures();
  const balance = useBalance();

  const menuFor = (date: string, slot: string) => menus.data?.find((m) => m.menu_date === date && m.meal_slot === slot)?.description;
  const todays = (orders.data ?? []).filter((o) => o.order_date === today);
  const tomorrows = (orders.data ?? []).filter((o) => o.order_date === tomorrow);
  const nextClosure = closures.data?.[0];
  const b = balance.data;

  return (
    <Screen refreshing={orders.isFetching} onRefresh={() => { void orders.refetch(); void balance.refetch(); }}>
      <View style={{ gap: 2 }}>
        <Muted>{formatDate(today)}</Muted>
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 28, fontWeight: '800', letterSpacing: -0.4 }}>
          {tr('Hi {value}', { value: customer.full_name.split(' ')[0] })}
        </Text>
      </View>

      {/* Boxes to return stay on top until the customer answers (T133). */}
      <BoxReturnCard />

      {customer.status !== 'active' ? (
        <Card style={{ backgroundColor: c.accentSoftOrange, borderColor: 'transparent' }}>
          <Text style={{ color: c.text, fontSize: 16, fontWeight: '700' }}>{customer.status === 'paused' ? tr('Your service is paused.') : tr('Your service is stopped.')}</Text>
          <Muted>{tr('Talk to the kitchen to restart it.')}</Muted>
        </Card>
      ) : null}

      {/* Balance first: the one number every customer looks for. */}
      <View style={{ backgroundColor: c.primary, borderRadius: radius.lg, padding: space.lg, flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={ICONS.wallet} size={26} color={c.onPrimary} />
        </View>
        <View style={{ flex: 1 }}>
          {b === undefined ? <Text style={{ color: c.onPrimary, fontSize: 15 }}> </Text> : (
            <>
              <Text style={{ color: c.onPrimary, fontSize: 28, fontWeight: '800', letterSpacing: -0.3 }}>{b === 0 ? '₹0' : formatRupees(Math.abs(b))}</Text>
              <Text style={{ color: c.onPrimary, fontSize: 15, fontWeight: '600', opacity: 0.92 }}>{b > 0 ? tr('to pay') : b < 0 ? tr('advance left') : tr('All paid. Thank you!')}</Text>
            </>
          )}
        </View>
        <Button small variant="secondary" title={tr('Pay by UPI')} onPress={() => router.push('/pay')} />
      </View>

      {nextClosure ? (
        <Card style={{ backgroundColor: c.cream }}>
          <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
            <IconBadge icon={ICONS.calendar} tone="orange" />
            <Text style={{ color: c.text, fontSize: 16, fontWeight: '700', flex: 1 }}>
              {tr('Kitchen closed {date}', { date: `${formatDate(nextClosure.closure_date)}${nextClosure.meal_slot ? ` (${tr(nextClosure.meal_slot === 'lunch' ? 'lunch' : 'dinner')})` : ''}` })}
            </Text>
          </View>
          {nextClosure.reason ? <Muted>{nextClosure.reason}</Muted> : null}
          <Muted>{tr('No charge for those meals.')}</Muted>
        </Card>
      ) : null}

      <DayHeader icon={ICONS.sun} title={tr('Today')} date={formatDate(today)} />
      {orders.isLoading ? <><SkeletonCard lines={4} /><SkeletonCard /></> : null}
      <ErrorText error={orders.error} />
      {!orders.isLoading && todays.length === 0 ? <NoMeals text={tr('No meals today.')} /> : null}
      {todays.map((o) => <MealCard key={o.order_id} order={o} now={now} menuText={menuFor(o.order_date, o.meal_slot)} />)}

      <SpecialsCard />

      <DayHeader icon={ICONS.calendar} title={tr('Tomorrow')} date={formatDate(tomorrow)} />
      {!orders.isLoading && tomorrows.length === 0 ? <NoMeals text={tr('No meals tomorrow.')} /> : null}
      {tomorrows.map((o) => <MealCard key={o.order_id} order={o} now={now} menuText={menuFor(o.order_date, o.meal_slot)} />)}

      <Pressable accessibilityRole="button" accessibilityLabel={tr('Going on leave?')} onPress={() => router.push('/leave')}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderRadius: radius.lg,
          backgroundColor: pressed ? c.accentSoft : c.card, borderWidth: 1, borderColor: c.border })}>
        <IconBadge icon={ICONS.calendar} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: c.text, fontSize: 16, fontWeight: '700' }}>{tr('Going on leave?')}</Text>
          <Muted>{tr('Pause your meals for the days you are away.')}</Muted>
        </View>
        <Icon name={ICONS.chevron} size={22} color={c.muted} />
      </Pressable>
    </Screen>
  );
}

/** "Today  Tue, 1 Dec" section title. */
function DayHeader({ icon, title, date }: { icon: IconName; title: string; date: string }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.sm }}>
      <Icon name={icon} size={20} color={c.secondary} />
      <Text accessibilityRole="header" style={{ color: c.text, fontSize: 20, fontWeight: '800' }}>{title}</Text>
      <View style={{ backgroundColor: c.chip, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3 }}>
        <Text style={{ color: c.muted, fontSize: 13, fontWeight: '700' }}>{date}</Text>
      </View>
    </View>
  );
}

function NoMeals({ text }: { text: string }) {
  const c = useColors();
  return (
    <Card style={{ alignItems: 'center', paddingVertical: space.lg }}>
      <IconBadge icon={ICONS.meals} size={48} />
      <Text style={{ color: c.muted, fontSize: 15, fontWeight: '600' }}>{text}</Text>
    </Card>
  );
}
