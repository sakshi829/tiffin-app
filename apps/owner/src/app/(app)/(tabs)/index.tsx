import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { Image, Linking, Pressable, Text, View } from 'react-native';
import { router, useNavigation } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Icon, ICONS, PrivateImage, radius, Segmented, SkeletonCard, space, useColors, useT, useUnreadCount, type IconName } from '@amruta/app-core';
import { getSupabase } from '../../../lib/supabase';
import {
  addDays, describeLocation, describeSlotTimes, formatDate, groupByLocation, istToday, summarizeDay, telLink,
  whatsappLink, type DayOrder, type MealSlot,
} from '@amruta/shared';
import { useOwner } from '../../../lib/auth';
import { rpc, run } from '../../../lib/api';
import { useStepUp } from '../../../lib/stepup';
import { useDayOrders, useMealSlots, useRefreshAll, useSettings, useSlotOverrides, useStaff } from '../../../lib/queries';
import { Body, Button, Card, ErrorText, Field, H2, Muted, RowWrap, Screen, useAction, VegDot } from '../../../ui/kit';

type View3 = 'kitchen' | 'packing' | 'delivery';
const LOGO = require('../../../../assets/brand/logo.jpg');   // cut from the owner's brand poster (cream background)

const STATUS_LABEL: Record<DayOrder['status'], string> = {
  scheduled: 'To deliver', delivered: 'Delivered', not_delivered: 'Not delivered',
  skipped: 'Skipped', skipped_late: 'Skipped late', cancelled_closure: 'Closed',
};

function defaultSlot(): MealSlot {
  const istHour = new Date(Date.now() + 330 * 60_000).getUTCHours();
  return istHour < 16 ? 'lunch' : 'dinner';
}

/** Today: what to cook, pack and deliver (teal brand design, T134). Data and actions are unchanged. */
export default function Today() {
  const tr = useT();
  const c = useColors();
  const today = istToday();
  const [date, setDate] = useState(today);
  const [slot, setSlot] = useState<MealSlot>(defaultSlot);
  const [view, setView] = useState<View3>('kitchen');
  const orders = useDayOrders(date);
  const slots = useMealSlots();
  const overrides = useSlotOverrides();
  useBrandHeader();

  const slotOrders = useMemo(() => (orders.data ?? []).filter((o) => o.meal_slot === slot), [orders.data, slot]);
  const summary = useMemo(() => summarizeDay(orders.data ?? []).find((s) => s.meal_slot === slot), [orders.data, slot]);
  const slotRow = slots.data?.find((s) => s.meal_slot === slot);
  const override = overrides.data?.find((o) => o.override_date === date && o.meal_slot === slot);
  const dayWord = date === today ? tr('Today') : date < today ? tr('Yesterday') : tr('Tomorrow');

  return (
    <Screen refreshing={orders.isFetching} onRefresh={() => void orders.refetch()}>
      <View style={{ gap: 2 }}>
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 28, fontWeight: '800', letterSpacing: -0.4 }}>{dayWord}</Text>
        <Muted>{formatDate(date)}</Muted>
      </View>
      <Segmented label={tr('Day')} value={date} onChange={setDate} options={[
        { value: addDays(today, -1), label: 'Yesterday' }, { value: today, label: 'Today' }, { value: addDays(today, 1), label: 'Tomorrow' },
      ]} />
      <Segmented label={tr('Meal')} value={slot} onChange={setSlot} options={[
        { value: 'lunch', label: 'Lunch', icon: ICONS.sun }, { value: 'dinner', label: 'Dinner', icon: ICONS.moon },
      ]} />
      {slotRow ? (
        <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', backgroundColor: c.accentSoft, borderRadius: radius.md, padding: space.md }}>
          <Icon name={ICONS.clock} size={18} color={c.onAccentSoft} />
          <Text style={{ color: c.onAccentSoft, fontSize: 14, fontWeight: '600', flex: 1 }}>
            {describeSlotTimes(slotRow, override)}{override ? tr(' (changed for this day)') : ''}
          </Text>
        </View>
      ) : null}

      {/* At a glance: the same counts as before, as three tiles */}
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        <StatTile icon={ICONS.meals} value={summary?.total ?? 0} label={tr('Tiffins')} tone="teal" loading={orders.isLoading} />
        <StatTile icon={ICONS.work} value={summary?.status.scheduled ?? 0} label={tr('To deliver')} tone="orange" loading={orders.isLoading} />
        <StatTile icon={ICONS.check} value={summary?.status.delivered ?? 0} label={tr('Delivered')} tone="green" loading={orders.isLoading} />
      </View>

      <Segmented label={tr('Work')} value={view} onChange={setView} options={[
        { value: 'kitchen', label: 'Kitchen', icon: ICONS.kitchen }, { value: 'packing', label: 'Packing', icon: ICONS.box },
        { value: 'delivery', label: 'Delivery', icon: ICONS.work },
      ]} />

      {orders.isLoading ? <><SkeletonCard lines={3} /><SkeletonCard lines={2} /></> : null}
      <ErrorText error={orders.error} />
      {!orders.isLoading && summary && view === 'kitchen' ? <KitchenView summary={summary} /> : null}
      {!orders.isLoading && view === 'packing' ? <PackingView orders={slotOrders} /> : null}
      {!orders.isLoading && view === 'delivery' ? <DeliveryView orders={slotOrders} date={date} /> : null}
      <RegenerateOrders />
    </Screen>
  );
}

/** Header: the logo on the left; alerts (with the unread count) and the account menu on the right. */
function useBrandHeader() {
  const navigation = useNavigation();
  const tr = useT();
  const c = useColors();
  const unread = useUnreadCount();
  const count = unread.data ?? 0;
  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: '',
      headerLeft: () => (
        <View style={{ marginLeft: space.md, borderRadius: radius.md, overflow: 'hidden', backgroundColor: c.cream }}>
          <Image source={LOGO} accessibilityLabel={tr('Amrutas Kitchen')} style={{ height: 44, width: 79 }} resizeMode="cover" />
        </View>
      ),
      headerRight: () => (
        <View style={{ flexDirection: 'row', gap: space.xs, marginRight: space.md }}>
          <HeaderIcon icon={ICONS.bell} label={count ? tr('Alerts, {count} unread', { count }) : tr('Alerts')} badge={count}
            onPress={() => router.push('/settings/alerts')} />
          <HeaderIcon icon={ICONS.person} label={tr('Account and more')} onPress={() => router.navigate('/more')} />
        </View>
      ),
    });
  }, [navigation, tr, c, count]);
}

function HeaderIcon({ icon, label, onPress, badge }: { icon: IconName; label: string; onPress: () => void; badge?: number }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={6}
      style={({ pressed }) => ({ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center',
        backgroundColor: pressed ? c.accentSoft : c.chip })}>
      <Icon name={icon} size={22} color={c.primary} />
      {badge ? (
        <View style={{ position: 'absolute', top: 2, right: 2, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4,
          backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: c.card }}>
          <Text style={{ color: '#3A1E00', fontSize: 11, fontWeight: '800' }}>{badge > 99 ? '99+' : badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

type Tone = 'teal' | 'orange' | 'green';
function StatTile({ icon, value, label, tone, loading }: { icon: IconName; value: number; label: string; tone: Tone; loading?: boolean }) {
  const c = useColors();
  const bg = { teal: c.accentSoft, orange: c.accentSoftOrange, green: c.chip }[tone];
  const fg = { teal: c.primary, orange: c.warning, green: c.success }[tone];
  return (
    <Card style={{ flex: 1, padding: space.md, gap: space.xs, minWidth: 0 }}>
      <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={18} color={fg} />
      </View>
      <Text accessibilityLabel={`${label}: ${loading ? '' : value}`} style={{ color: c.text, fontSize: 24, fontWeight: '800' }}>{loading ? '–' : value}</Text>
      <Text numberOfLines={1} style={{ color: c.muted, fontSize: 13, fontWeight: '600' }}>{label}</Text>
    </Card>
  );
}

/** Status shown the same way everywhere on this screen. */
function StatusPill({ status }: { status: DayOrder['status'] }) {
  const tr = useT();
  const c = useColors();
  const look = status === 'scheduled' ? { bg: 'transparent', border: c.primary, fg: c.primary }
    : status === 'delivered' ? { bg: c.accentSoft, border: 'transparent', fg: c.success }
    : status === 'not_delivered' ? { bg: 'transparent', border: c.danger, fg: c.danger }
    : { bg: c.chip, border: 'transparent', fg: c.muted };
  return (
    <View style={{ borderRadius: radius.pill, borderWidth: 1.5, borderColor: look.border, backgroundColor: look.bg, paddingHorizontal: 10, paddingVertical: 3 }}>
      <Text style={{ color: look.fg, fontSize: 13, fontWeight: '700' }}>{tr(STATUS_LABEL[status])}</Text>
    </View>
  );
}

function EmptyState({ icon, title, text }: { icon: IconName; title: string; text?: string }) {
  const c = useColors();
  return (
    <Card style={{ alignItems: 'center', paddingVertical: space.xl }}>
      <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={28} color={c.primary} />
      </View>
      <Text style={{ color: c.text, fontSize: 17, fontWeight: '700', textAlign: 'center' }}>{title}</Text>
      {text ? <Text style={{ color: c.muted, fontSize: 14, textAlign: 'center' }}>{text}</Text> : null}
    </Card>
  );
}

/** Card title with an icon in a mint circle and an optional count. */
function CardTitle({ icon, title, count }: { icon: IconName; title: string; count?: number }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
      <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={18} color={c.primary} />
      </View>
      <View style={{ flex: 1 }}><H2>{title}</H2></View>
      {count !== undefined ? (
        <View style={{ backgroundColor: c.primary, borderRadius: radius.pill, minWidth: 28, paddingHorizontal: 8, paddingVertical: 2, alignItems: 'center' }}>
          <Text style={{ color: c.onPrimary, fontWeight: '800', fontSize: 14 }}>{count}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** One order line: veg mark, name, details, status; tap opens the actions. */
function OrderRow({ order, details, right, onPress, first }: { order: DayOrder; details: ReactNode; right?: ReactNode; onPress?: () => void; first?: boolean }) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined}
      style={({ pressed }) => ({ flexDirection: 'row', gap: space.md, alignItems: 'flex-start', paddingVertical: space.md,
        borderTopWidth: first ? 0 : 1, borderTopColor: c.border, backgroundColor: pressed ? c.chip : 'transparent', borderRadius: pressed ? radius.sm : 0 })}>
      <View style={{ paddingTop: 3 }}><VegDot veg={order.is_veg} /></View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: c.text, fontSize: 16, fontWeight: '700' }}>{order.customer_name}</Text>
        {details}
      </View>
      {right}
    </Pressable>
  );
}

function Detail({ icon, text }: { icon?: IconName; text: string }) {
  const c = useColors();
  if (!text) return null;
  return (
    <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
      {icon ? <Icon name={icon} size={15} color={c.muted} /> : null}
      <Text style={{ color: c.muted, fontSize: 14, flexShrink: 1 }}>{text}</Text>
    </View>
  );
}

function KitchenView({ summary }: { summary: ReturnType<typeof summarizeDay>[number] }) {
  const tr = useT();
  const c = useColors();
  if (summary.total === 0) return <EmptyState icon={ICONS.kitchen} title={tr('No meals for this slot.')} text={tr('Nothing to cook here. Try the other meal or day.')} />;
  return (
    <>
      <Card>
        <CardTitle icon={ICONS.kitchen} title={summary.total === 1 ? tr('1 tiffin to make') : tr('{total} tiffins to make', { total: summary.total })} />
        <RowWrap>
          <Pill><VegDot veg /><Text style={{ color: c.text, fontWeight: '600' }}>{tr('Veg {veg}', { veg: summary.veg })}</Text></Pill>
          <Pill><VegDot veg={false} /><Text style={{ color: c.text, fontWeight: '600' }}>{tr('Non-veg {nonVeg}', { nonVeg: summary.nonVeg })}</Text></Pill>
        </RowWrap>
        {summary.byType.map((t, i) => (
          <View key={t.name} style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: c.border }}>
            <VegDot veg={t.is_veg} />
            <Text style={{ color: c.text, fontSize: 16, flex: 1 }}>{t.name}</Text>
            <Text style={{ color: c.primary, fontSize: 18, fontWeight: '800' }}>{t.count}</Text>
          </View>
        ))}
        <Button small variant="secondary" title={tr('Prep & shopping list, leftovers')} onPress={() => router.push('/today/prep')} />
      </Card>
      <Card>
        <CardTitle icon={ICONS.meals} title={tr('Extras')} />
        {summary.addons.length === 0 ? <Muted>{tr('No extras.')}</Muted> : (
          <RowWrap>
            {summary.addons.map((a) => (
              <Pill key={a.name}><Text style={{ color: c.text, fontWeight: '600' }}>{a.name}</Text><Text style={{ color: c.primary, fontWeight: '800' }}>{a.qty}</Text></Pill>
            ))}
          </RowWrap>
        )}
      </Card>
      <Muted>{tr('Skipped {skipped} · Skipped late {skipped_late} · Not delivered {not_delivered} · Closed {cancelled_closure}', { skipped: summary.status.skipped, skipped_late: summary.status.skipped_late, not_delivered: summary.status.not_delivered, cancelled_closure: summary.status.cancelled_closure })}</Muted>
    </>
  );
}

function Pill({ children }: { children: ReactNode }) {
  const c = useColors();
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: c.chip, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 6 }}>{children}</View>;
}

function PackingView({ orders }: { orders: DayOrder[] }) {
  const tr = useT();
  const toPack = orders.filter((o) => o.status === 'scheduled' || o.status === 'delivered');
  if (toPack.length === 0) return <EmptyState icon={ICONS.box} title={tr('Nothing to pack.')} />;
  return (
    <Card>
      <CardTitle icon={ICONS.box} title={tr('Packing')} count={toPack.length} />
      {toPack.sort((a, b) => a.customer_name.localeCompare(b.customer_name)).map((o, i) => (
        <OrderRow key={o.order_id} order={o} first={i === 0}
          details={<>
            <Detail text={[o.tiffin_type_name, o.addons.map((a) => `${a.name} × ${a.qty}`).join(', ')].filter(Boolean).join(' · ')} />
            {o.food_notes ? <Detail icon={ICONS.note} text={tr('Note: {note}', { note: o.food_notes })} /> : null}
          </>}
          right={o.status === 'delivered' ? <StatusPill status="delivered" /> : undefined} />
      ))}
    </Card>
  );
}

function DeliveryView({ orders, date }: { orders: DayOrder[]; date: string }) {
  const tr = useT();
  const c = useColors();
  const { kitchenId } = useOwner();
  const refreshAll = useRefreshAll();
  const staff = useStaff();
  const [open, setOpen] = useState<string | null>(null);
  const active = orders.filter((o) => ['scheduled', 'delivered', 'not_delivered'].includes(o.status));
  const others = orders.filter((o) => !active.includes(o));
  const groups = groupByLocation(active);
  const deliveryStaff = (staff.data ?? []).filter((s) => s.active && (s.role === 'delivery' || s.role === 'kitchen_delivery'));
  const unassigned = active.filter((o) => o.status === 'scheduled' && !o.assigned_staff_id);

  const assign = useAction(async (staffId: string) => {
    await rpc('owner_assign_orders', { p_kitchen: kitchenId, p_orders: unassigned.map((o) => o.order_id), p_staff: staffId });
    await refreshAll();
  });

  return (
    <>
      {unassigned.length > 0 && deliveryStaff.length > 0 && date >= istToday() ? (
        <Card style={{ backgroundColor: c.accentSoftOrange, borderColor: 'transparent' }}>
          <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
            <Icon name={ICONS.work} size={20} color={c.warning} />
            <Text style={{ color: c.text, fontWeight: '700', fontSize: 16, flex: 1 }}>
              {unassigned.length === 1 ? tr('1 delivery not assigned. Assign it to:') : tr('{length} deliveries not assigned. Assign all to:', { length: unassigned.length })}
            </Text>
          </View>
          <RowWrap>
            {deliveryStaff.map((s) => (
              <Button key={s.id} small variant="primary" title={s.display_name} loading={assign.busy} onPress={() => void assign.run(s.id)} />
            ))}
          </RowWrap>
          <ErrorText error={assign.error} />
        </Card>
      ) : null}
      {groups.length === 0 ? <EmptyState icon={ICONS.pin} title={tr('No deliveries.')} /> : null}
      {groups.map((g) => (
        <Card key={g.location}>
          <CardTitle icon={ICONS.pin} title={g.location} count={g.orders.length} />
          {g.orders.map((o, i) => (
            <View key={o.order_id}>
              <OrderRow order={o} first={i === 0} onPress={() => setOpen(open === o.order_id ? null : o.order_id)}
                details={<>
                  <Detail text={[o.tiffin_type_name, o.addons.map((a) => `${a.name} × ${a.qty}`).join(', ')].filter(Boolean).join(' · ')} />
                  {o.location_text && o.location_path ? <Detail icon={ICONS.pin} text={describeLocation(o)} /> : null}
                  {o.assigned_staff_name ? <Detail icon={ICONS.work} text={tr('By {name}', { name: o.assigned_staff_name })} /> : null}
                </>}
                right={<StatusPill status={o.status} />} />
              {open === o.order_id ? <OrderActions order={o} onDone={() => setOpen(null)} /> : null}
            </View>
          ))}
        </Card>
      ))}
      {others.length > 0 ? (
        <Card>
          <CardTitle icon={ICONS.meals} title={tr('Not cooking ({length})', { length: others.length })} />
          {others.map((o, i) => (
            <View key={o.order_id}>
              <OrderRow order={o} first={i === 0} onPress={() => setOpen(open === o.order_id ? null : o.order_id)}
                details={<Detail text={o.tiffin_type_name} />} right={<StatusPill status={o.status} />} />
              {open === o.order_id && o.status !== 'cancelled_closure' ? <OrderActions order={o} onDone={() => setOpen(null)} /> : null}
            </View>
          ))}
        </Card>
      ) : null}
    </>
  );
}

/** Owner corrections. The database reverses and re-applies charges so the ledger always matches. */
function OrderActions({ order, onDone }: { order: DayOrder; onDone: () => void }) {
  const tr = useT();
  const c = useColors();
  const refreshAll = useRefreshAll();
  const [reason, setReason] = useState('');
  const withStepUp = useStepUp();
  const setStatus = useAction(async (status: string, why: string | null) => {
    // Undoing a delivered meal refunds it, so the database asks for the authenticator code.
    await withStepUp(() => rpc('owner_set_order_status', { p_order: order.order_id, p_status: status, p_reason: why }));
    await refreshAll();
    onDone();
  });
  const call = telLink(order.customer_phone);
  const wa = whatsappLink(order.customer_phone);
  return (
    <View style={{ gap: 8, padding: space.md, marginBottom: space.sm, backgroundColor: c.bg, borderRadius: radius.md }}>
      {order.food_notes ? <Muted>{tr('Note: {food_notes}', { food_notes: order.food_notes })}</Muted> : null}
      {order.not_delivered_reason ? <Muted>{tr('Reason: {not_delivered_reason}', { not_delivered_reason: order.not_delivered_reason })}</Muted> : null}
      <RowWrap>
        {order.status !== 'delivered' ? <Button small title={tr('Delivered')} loading={setStatus.busy} onPress={() => void setStatus.run('delivered', null)} /> : null}
        {order.status !== 'scheduled' ? <Button small variant="secondary" title={tr('Back to \'to deliver\'')} loading={setStatus.busy}
          onPress={() => void setStatus.run('scheduled', reason.trim() || null)} /> : null}
        {order.status !== 'skipped' ? <Button small variant="secondary" title={tr('Skip (no charge)')} loading={setStatus.busy}
          onPress={() => void setStatus.run('skipped', reason.trim() || null)} /> : null}
      </RowWrap>
      {order.status !== 'not_delivered' ? (
        <>
          <Field label={tr('Reason (needed for \'Not delivered\')')} value={reason} onChangeText={setReason} maxLength={200} />
          <Button small variant="danger" title={tr('Not delivered')} disabled={!reason.trim()} loading={setStatus.busy}
            onPress={() => void setStatus.run('not_delivered', reason.trim())} />
        </>
      ) : null}
      {order.status === 'delivered' ? <DeliveryPhoto orderId={order.order_id} /> : null}
      <RowWrap>
        {call ? <Button small variant="ghost" title={tr('Call')} onPress={() => void Linking.openURL(call)} /> : null}
        {wa ? <Button small variant="ghost" title={tr('WhatsApp')} onPress={() => void Linking.openURL(wa)} /> : null}
      </RowWrap>
      <ErrorText error={setStatus.error} />
    </View>
  );
}

/** Photo the delivery person took at the spot (kept 30 days). */
function DeliveryPhoto({ orderId }: { orderId: string }) {
  const tr = useT();
  const [show, setShow] = useState(false);
  const proof = useQuery({
    queryKey: ['delivery_proof', orderId],
    queryFn: async () => (await run<{ path: string }[]>(getSupabase().from('delivery_proofs').select('path').eq('order_id', orderId)))[0]?.path ?? null,
  });
  if (!proof.data) return proof.isLoading ? null : <Muted>{tr('No delivery photo.')}</Muted>;
  return (
    <>
      <Button small variant="ghost" title={show ? tr('Hide delivery photo') : tr('See delivery photo')} onPress={() => setShow(!show)} />
      {show ? <PrivateImage bucket="delivery-proofs" path={proof.data} alt={tr('Delivery photo')} /> : null}
    </>
  );
}

/** Orders are created automatically every night; this re-checks now (e.g. after adding customers). */
function RegenerateOrders() {
  const tr = useT();
  const c = useColors();
  const { kitchenId } = useOwner();
  const settings = useSettings();
  const refreshAll = useRefreshAll();
  const [result, setResult] = useState<string | null>(null);
  const gen = useAction(async () => {
    const today = istToday();
    const n = await rpc<number>('owner_generate_orders', {
      p_kitchen: kitchenId, p_from: today, p_to: addDays(today, settings.data?.order_horizon_days ?? 7),
    });
    setResult(n === 0 ? tr('All orders are already up to date.') : n === 1 ? tr('1 new order created.') : tr('{count} new orders created.', { count: n }));
    await refreshAll();
  });
  return (
    <Card style={{ backgroundColor: c.cream, borderColor: c.border }}>
      <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
        <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.primary, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={ICONS.refresh} size={22} color={c.onPrimary} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: c.text, fontSize: 17, fontWeight: '800' }}>{tr('Missing an order?')}</Text>
          <Body>{tr('Orders for the next {days} days are created automatically every night.', { days: settings.data?.order_horizon_days ?? 7 })}</Body>
        </View>
      </View>
      <Button title={tr('Check orders now')} loading={gen.busy} onPress={() => void gen.run()} />
      {result ? <Text style={{ color: c.success, fontWeight: '700' }}>{`✓ ${result}`}</Text> : null}
      <ErrorText error={gen.error} />
    </Card>
  );
}
