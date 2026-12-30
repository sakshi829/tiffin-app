import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo, ActivityIndicator, Animated, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
  useColorScheme, useWindowDimensions, type PressableProps, type TextInputProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { SymbolView } from 'expo-symbols';
import {
  addDays, cleanNumericInput, formatDate, formatRupees, getDisplayLanguage, inDateRange, isIsoDate, istToday, MONTH_NAMES, monthGrid,
  NUMERIC_MAX_LENGTH, numericInputProblem, shiftMonth, WEEKDAY_NAMES, type NumericKind,
} from '@amruta/shared';
import { toAppError, type AppError } from '../api';
import { cardShadow, radius, space, useColors } from './theme';
import { useT } from '../i18n';

// ------------------------------------------------------------------ layout
/** Widest the content gets on tablets and laptops (Screen column and tab bar line up on it). */
export const CONTENT_MAX_WIDTH = 760;

/**
 * Tab bar options for every app. Wide screens: the tabs sit over the centred content column
 * instead of spreading to the window edges. Phones: no extra side padding per tab, and a
 * smaller label when each tab is narrow, so "Customers" / "My meals" are never cut to "Custom...".
 * (Measured: 13 px "Customers" needs 63 px; a 72 px tab leaves 62 px for the label.)
 */
export function useTabBarLayout(labelSize: number, tabCount: number): {
  tabBarStyle: ViewStyle; tabBarItemStyle: ViewStyle; tabBarLabelStyle: TextStyle;
} {
  const { width } = useWindowDimensions();
  const perTab = Math.min(width, CONTENT_MAX_WIDTH) / tabCount;
  const fontSize = perTab >= 80 ? labelSize : perTab >= 68 ? Math.min(labelSize, 12) : Math.min(labelSize, 11);
  return {
    tabBarStyle: { paddingHorizontal: Math.max(0, (width - CONTENT_MAX_WIDTH) / 2) },
    tabBarItemStyle: { paddingHorizontal: 0 },
    tabBarLabelStyle: { fontSize, fontWeight: '600' },
  };
}

/**
 * Bottom bar with icons, same in all three apps. Height = icon (24) + label (16) + gaps, plus the
 * phone's bottom safe area (iPhone home bar), which each app passes in from react-native-safe-area-context.
 */
export function useIconTabBarOptions(tabCount: number, bottomInset: number) {
  const c = useColors();
  const base = useTabBarLayout(12, tabCount);
  return {
    tabBarStyle: [base.tabBarStyle, { backgroundColor: c.card, borderTopColor: c.border, height: 66 + bottomInset, paddingTop: 4, paddingBottom: Math.max(bottomInset, 8) }],
    tabBarItemStyle: base.tabBarItemStyle,
    tabBarLabelStyle: [base.tabBarLabelStyle, { lineHeight: 16 }],
    tabBarActiveTintColor: c.primary,
    tabBarInactiveTintColor: c.muted,
    headerTitleAlign: 'center' as const,
    headerShadowVisible: false,
    headerStyle: { backgroundColor: c.bg },
  };
}

/** Icon for a tab: the palette's main colour when selected, the muted colour otherwise. */
export function useTabIcon(opts?: { pill?: boolean }) {
  const c = useColors();
  // wide screens put the label beside the icon; the pill would run into it there
  const { width } = useWindowDimensions();
  const pill = !!opts?.pill && width < 768;
  return (name: IconName) => ({ focused }: { focused: boolean }) => (
    // pill: a soft mint shape behind the active icon (owner app, teal brand T134)
    <View style={pill ? { backgroundColor: focused ? c.accentSoft : 'transparent', borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 2 } : undefined}>
      <Icon name={name} size={24} color={focused ? c.primary : c.muted} />
    </View>
  );
}

export function Screen({ children, refreshing, onRefresh }: {
  children: ReactNode; refreshing?: boolean; onRefresh?: () => void;
}) {
  const c = useColors();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.bg }}
      // Phones: full width. Tablets and laptops: a centred column, so lines stay readable.
      contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 48, width: '100%', maxWidth: CONTENT_MAX_WIDTH, alignSelf: 'center' }}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets   // iPhone: keep the focused field above the keyboard
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} /> : undefined}>
      {children}
    </ScrollView>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const c = useColors();
  const dark = useColorScheme() === 'dark';
  return <View style={[styles.card, { backgroundColor: c.card, borderColor: c.border, boxShadow: cardShadow(dark) }, style]}>{children}</View>;
}

/** Tinted highlight card (today's meal, the balance): same shape as Card, no shadow. */
export function Hero({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const c = useColors();
  return <View style={[styles.card, { backgroundColor: c.accentSoft, borderColor: 'transparent' }, style]}>{children}</View>;
}

/** Small rounded label on the tinted colour (e.g. "Extras / skip closes in 1 h 59 min"). */
export function InfoPill({ text, icon }: { text: string; icon?: IconName }) {
  const c = useColors();
  return (
    <View style={[styles.pill, { backgroundColor: c.accentSoft }]}>
      {icon ? <Icon name={icon} size={16} color={c.onAccentSoft} /> : null}
      <Text style={{ color: c.onAccentSoft, fontSize: 13, fontWeight: '600', flexShrink: 1 }}>{text}</Text>
    </View>
  );
}

// ------------------------------------------------------------------ icons
/** One icon: SF Symbols name (iPhone) and Material Symbols name (Android + web). */
export interface IconName { ios: string; android: string; web: string }
export const ICONS = {
  home: { ios: 'house.fill', android: 'home', web: 'home' },
  meals: { ios: 'fork.knife', android: 'restaurant', web: 'restaurant' },
  bill: { ios: 'doc.text.fill', android: 'receipt_long', web: 'receipt_long' },
  bell: { ios: 'bell.fill', android: 'notifications', web: 'notifications' },
  person: { ios: 'person.crop.circle.fill', android: 'account_circle', web: 'account_circle' },
  clock: { ios: 'clock', android: 'schedule', web: 'schedule' },
  pin: { ios: 'mappin.and.ellipse', android: 'location_on', web: 'location_on' },
  wallet: { ios: 'indianrupeesign.circle', android: 'account_balance_wallet', web: 'account_balance_wallet' },
  work: { ios: 'scooter', android: 'delivery_dining', web: 'delivery_dining' },
  box: { ios: 'shippingbox.fill', android: 'inventory_2', web: 'inventory_2' },
  people: { ios: 'person.2.fill', android: 'group', web: 'group' },
  money: { ios: 'indianrupeesign.circle.fill', android: 'payments', web: 'payments' },
  more: { ios: 'ellipsis.circle', android: 'more_horiz', web: 'more_horiz' },
  sun: { ios: 'sun.max.fill', android: 'light_mode', web: 'light_mode' },
  moon: { ios: 'moon.fill', android: 'dark_mode', web: 'dark_mode' },
  kitchen: { ios: 'flame.fill', android: 'soup_kitchen', web: 'soup_kitchen' },
  refresh: { ios: 'arrow.clockwise', android: 'refresh', web: 'refresh' },
  check: { ios: 'checkmark.circle.fill', android: 'check_circle', web: 'check_circle' },
  mail: { ios: 'envelope.fill', android: 'mail', web: 'mail' },
  lock: { ios: 'lock.fill', android: 'lock', web: 'lock' },
  leaf: { ios: 'leaf.fill', android: 'eco', web: 'eco' },
  note: { ios: 'note.text', android: 'sticky_note_2', web: 'sticky_note_2' },
  calendar: { ios: 'calendar', android: 'event', web: 'event' },
  star: { ios: 'star.fill', android: 'star', web: 'star' },
  chevron: { ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' },
} satisfies Record<string, IconName>;

/** Decorative icon (screen readers skip it; the text next to it says the same). */
export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color: string }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SymbolView name={name as never} size={size} tintColor={color} fallback={<View style={{ width: size, height: size }} />} />
    </View>
  );
}

/**
 * One-of-few choice drawn as one rounded bar (Today: day, meal, Kitchen / Packing / Delivery).
 * Behaves like Chips (radio buttons with aria-checked); option labels are translated here, `label` (the group) by the caller.
 */
export function Segmented<T extends string>({ value, onChange, options, label }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: string; icon?: IconName }[]; label?: string;
}) {
  const c = useColors();
  const tr = useT();
  // small phones: three choices with icons do not fit, so the words stay and the icons go
  const { width } = useWindowDimensions();
  const showIcons = options.length < 3 || width >= 380;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label}
      style={{ flexDirection: 'row', backgroundColor: c.chip, borderRadius: radius.pill, padding: 4, gap: 4 }}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable key={o.value} accessibilityRole="radio" aria-checked={active} accessibilityState={{ checked: active }}
            accessibilityLabel={tr(o.label)} onPress={() => onChange(o.value)}
            style={({ pressed }) => [{
              flex: 1, minHeight: 42, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center',
              flexDirection: 'row', gap: 6, paddingHorizontal: 8, backgroundColor: active ? c.primary : 'transparent',
              transform: [{ scale: pressed ? 0.97 : 1 }],
            }]}>
            {o.icon && showIcons ? <Icon name={o.icon} size={18} color={active ? c.onPrimary : c.muted} /> : null}
            <Text numberOfLines={1} style={{ color: active ? c.onPrimary : c.text, fontWeight: active ? '700' : '600', fontSize: 15 }}>{tr(o.label)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ------------------------------------------------------------------ loading placeholders
function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce).catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => sub.remove();
  }, []);
  return reduce;
}

/** Grey bar that gently pulses while content loads (still when the phone asks for reduced motion). */
export function Skeleton({ width = '100%', height = 14 }: { width?: number | `${number}%`; height?: number }) {
  const c = useColors();
  const reduce = useReduceMotion();
  const pulse = useRef(new Animated.Value(0.55)).current;
  useEffect(() => {
    if (reduce) return;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: Platform.OS !== 'web' }),
      Animated.timing(pulse, { toValue: 0.55, duration: 700, useNativeDriver: Platform.OS !== 'web' }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [pulse, reduce]);
  return <Animated.View style={{ width, height, borderRadius: radius.sm, backgroundColor: c.chip, opacity: reduce ? 0.8 : pulse }} />;
}

/** A card-shaped placeholder: what a loading list shows instead of a spinner. */
export function SkeletonCard({ lines = 3 }: { lines?: number }) {
  const tr = useT();
  return (
    <Card>
      <View accessible accessibilityLabel={tr('Loading')} style={{ gap: space.sm }}>
        <Skeleton width="45%" height={18} />
        {Array.from({ length: lines }, (_, i) => <Skeleton key={i} width={i === lines - 1 ? '60%' : '90%'} />)}
      </View>
    </Card>
  );
}

export function RowWrap({ children }: { children: ReactNode }) {
  return <View style={styles.rowWrap}>{children}</View>;
}

// ------------------------------------------------------------------ text
export function H1({ children }: { children: ReactNode }) {
  return <Text accessibilityRole="header" style={[styles.h1, { color: useColors().text }]}>{children}</Text>;
}
export function H2({ children }: { children: ReactNode }) {
  return <Text accessibilityRole="header" style={[styles.h2, { color: useColors().text }]}>{children}</Text>;
}
export function Body({ children, bold }: { children: ReactNode; bold?: boolean }) {
  return <Text style={[styles.body, { color: useColors().text }, bold && { fontWeight: '600' }]}>{children}</Text>;
}
export function Muted({ children }: { children: ReactNode }) {
  return <Text style={[styles.muted, { color: useColors().muted }]}>{children}</Text>;
}
export function Money({ paise, bold }: { paise: number; bold?: boolean }) {
  return <Body bold={bold}>{formatRupees(paise)}</Body>;
}

// ------------------------------------------------------------------ status bits
export function Badge({ text, tone = 'neutral' }: { text: string; tone?: 'neutral' | 'good' | 'bad' | 'warn' | 'primary' }) {
  const c = useColors();
  const color = { neutral: c.muted, good: c.success, bad: c.danger, warn: c.warning, primary: c.primary }[tone];
  return (
    <View style={[styles.badge, { borderColor: color }]}>
      <Text style={{ color, fontSize: 13, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}

export function VegDot({ veg }: { veg: boolean }) {
  const tr = useT();
  const c = useColors();
  const color = veg ? c.veg : c.nonVeg;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={veg ? tr('Veg') : tr('Non-veg')} style={[styles.vegBox, { borderColor: color }]}>
      <View style={[styles.vegDot, { backgroundColor: color }]} />
    </View>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  const tr = useT();
  const c = useColors();   // every hook before the early return (Rules of Hooks)
  if (!error) return null;
  const msg = tr((error as AppError).code ? (error as AppError).message : toAppError(error).message);   // errors.ts English is the key
  return <Text accessibilityRole="alert" style={[styles.body, { color: c.danger }]}>{msg}</Text>;
}

export function Empty({ text }: { text: string }) {
  return <View style={{ paddingVertical: space.xl, alignItems: 'center' }}><Muted>{text}</Muted></View>;
}

export function Loading() {
  const tr = useT();
  return <View style={{ padding: space.xl }}><ActivityIndicator accessibilityLabel={tr('Loading')} /></View>;
}

// ------------------------------------------------------------------ inputs
/** `label` is what a screen reader says when the visible title is a symbol or emoji ("+", "▶ Play"). */
export function Button({ title, onPress, variant = 'primary', loading, disabled, small, label }: {
  title: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  loading?: boolean; disabled?: boolean; small?: boolean; label?: string;
}) {
  const c = useColors();
  const bg = { primary: c.primary, secondary: c.chip, danger: c.danger, ghost: 'transparent' }[variant];
  const fg = { primary: c.onPrimary, secondary: c.text, danger: c.onDanger, ghost: c.primary }[variant];
  const off = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label ?? title} accessibilityState={{ disabled: !!off, busy: !!loading }}
      onPress={off ? undefined : onPress} disabled={!!off} hitSlop={small ? SMALL_SLOP : undefined}
      style={({ pressed }) => [styles.button, small && styles.buttonSmall,
        { backgroundColor: bg, opacity: off ? 0.5 : pressed ? 0.88 : 1, transform: [{ scale: pressed && !off ? 0.97 : 1 }] }]}>
      {loading ? <ActivityIndicator color={fg} /> : <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

/** Keypad each kind of number box asks for (phones; `inputMode` does the same in mobile browsers). */
const NUMERIC_KEYS: Record<NumericKind, { keyboardType: TextInputProps['keyboardType']; inputMode: TextInputProps['inputMode'] }> = {
  'money': { keyboardType: 'decimal-pad', inputMode: 'decimal' },
  'signed-money': { keyboardType: 'numbers-and-punctuation', inputMode: 'text' },   // needs the minus key
  'quantity': { keyboardType: 'decimal-pad', inputMode: 'decimal' },
  'integer': { keyboardType: 'number-pad', inputMode: 'numeric' },
  'phone': { keyboardType: 'phone-pad', inputMode: 'tel' },
};

/** Text boxes without their own limit (names 100, notes 300-500 set theirs). */
const DEFAULT_TEXT_MAX_LENGTH = 500;

/**
 * Text box with a label. `numeric` makes it a number box: what is typed or pasted is cleaned
 * (letters never get in), and an unfinished / out-of-range value is explained under the box.
 * Screens and the database still check everything on Save.
 */
export function Field({ label, error, hint, numeric, min, max, onChangeText, right, ...input }: TextInputProps & {
  label: string; error?: string | null; hint?: string; numeric?: NumericKind; min?: number; max?: number;
  /** a button drawn at the end of the box (e.g. the calendar of a date box) */
  right?: ReactNode;
}) {
  const c = useColors();
  const tr = useT();
  const problem = numeric ? numericInputProblem(numeric, typeof input.value === 'string' ? input.value : '', { min, max }) : null;
  const typingError = problem === 'phone' ? tr('Enter a 10-digit number, like 98200 12345')
    : problem === 'unfinished'
    ? (numeric === 'quantity' ? tr('Finish the number, e.g. 2 or 0.5') : tr('Finish the amount, e.g. 450 or 450.50'))
    : problem === 'too-large' ? tr('That is too much: the most is ₹1,00,00,000.')
    : problem === 'range'
      ? (min !== undefined && max !== undefined ? tr('Enter a number from {min} to {max}', { min, max })
        : min !== undefined ? tr('Enter {min} or more', { min }) : tr('Enter {max} or less', { max: max ?? '' }))
      : null;
  const shown = error ?? typingError;
  // every box has a length limit: the screen's own, else one that fits the kind of box
  const maxLength = input.maxLength ?? (numeric ? NUMERIC_MAX_LENGTH[numeric] : DEFAULT_TEXT_MAX_LENGTH);
  const length = typeof input.value === 'string' ? input.value.length : 0;
  const showCount = !numeric && maxLength >= 100 && length >= maxLength * 0.8;
  return (
    <View style={{ gap: space.xs }}>
      <Text style={[styles.label, { color: c.text }]}>{label}</Text>
      <View style={right ? { flexDirection: 'row', alignItems: 'center', gap: space.sm } : undefined}>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={c.muted}
        {...(numeric ? NUMERIC_KEYS[numeric] : null)}
        {...input}
        maxLength={maxLength}
        onChangeText={!onChangeText ? undefined
          : numeric ? (t) => onChangeText(cleanNumericInput(numeric, t))
          // codes (invite, UTR, box stickers): capitals on every platform; phones do it, the web keyboard does not
          : input.autoCapitalize === "characters" ? (t) => onChangeText(t.toUpperCase())
          : onChangeText}
        accessibilityHint={shown ?? hint}
        style={[styles.input, { color: c.text, borderColor: shown ? c.danger : c.inputBorder, backgroundColor: c.card },
          input.multiline && { minHeight: 80, textAlignVertical: 'top' }, right ? { flex: 1 } : null]}
      />
      {right}
      </View>
      {hint && !shown ? <Muted>{hint}</Muted> : null}
      {shown ? <Text accessibilityLiveRegion="polite" style={{ color: c.danger }}>{shown}</Text> : null}
      {showCount ? <Muted>{tr('{count} of {max} characters', { count: length, max: maxLength })}</Muted> : null}
    </View>
  );
}

export function SwitchRow({ label, value, onValueChange, hint }: {
  label: string; value: boolean; onValueChange: (v: boolean) => void; hint?: string;
}) {
  // The whole row is the control: one big tap target, read out once as "label, switch, on/off".
  // The switch is drawn here (not the platform Switch): on web that is a 40x20 checkbox that
  // stays reachable with Tab even when hidden, so the row would be two controls.
  const c = useColors();
  return (
    <Pressable style={styles.switchRow} onPress={() => onValueChange(!value)}
      role="switch" aria-checked={value} aria-label={label} accessibilityHint={hint}
      // web: Space toggles a switch (react-native-web only presses buttons on Space; Enter already works)
      {...(Platform.OS === 'web' ? ({ onKeyDown: (e: { key: string; preventDefault: () => void }) => { if (e.key === ' ') { e.preventDefault(); onValueChange(!value); } } } as unknown as Partial<PressableProps>) : {})}>
      <View style={{ flex: 1 }}><Body>{label}</Body>{hint ? <Muted>{hint}</Muted> : null}</View>
      <View style={[styles.track, value ? { backgroundColor: c.primary, borderColor: c.primary } : { backgroundColor: c.card, borderColor: c.inputBorder }]}>
        <View style={[styles.thumb, { backgroundColor: value ? c.onPrimary : c.inputBorder, alignSelf: value ? 'flex-end' : 'flex-start' }]} />
      </View>
    </Pressable>
  );
}

/** `fill`: the choices share the whole width equally (e.g. the language picker). */
export function Chips<T extends string | number>({ options, value, onChange, label, fill }: {
  options: readonly { value: T; label: string }[]; value: T | null; onChange: (v: T) => void; label?: string; fill?: boolean;
}) {
  const c = useColors();
  const tr = useT();   // option labels are English keys (often module-level lists); names and numbers pass through unchanged
  return (
    <View style={{ gap: space.xs }}>
      {label ? <Text style={[styles.label, { color: c.text }]}>{label}</Text> : null}
      <View style={fill ? { flexDirection: 'row', gap: space.sm } : styles.rowWrap} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map((o) => {
          const active = o.value === value;
          return (
            <Pressable key={String(o.value)} accessibilityRole="radio" accessibilityState={{ selected: active, checked: active }} aria-checked={active}
              onPress={() => onChange(o.value)} hitSlop={SMALL_SLOP}
              style={[styles.chip, { backgroundColor: active ? c.chipActive : c.chip }, fill && { flex: 1, alignItems: 'center' }]}>
              <Text numberOfLines={1} style={{ color: active ? c.onChipActive : c.text, fontWeight: '600' }}>{tr(o.label)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function MultiChips<T extends string | number>({ options, values, onChange, label }: {
  options: readonly { value: T; label: string }[]; values: readonly T[]; onChange: (v: T[]) => void; label?: string;
}) {
  const c = useColors();
  const tr = useT();
  return (
    <View style={{ gap: space.xs }}>
      {label ? <Text style={[styles.label, { color: c.text }]}>{label}</Text> : null}
      <View style={styles.rowWrap}>
        {options.map((o) => {
          const active = values.includes(o.value);
          return (
            <Pressable key={String(o.value)} accessibilityRole="checkbox" accessibilityState={{ checked: active }} aria-checked={active} hitSlop={SMALL_SLOP}
              onPress={() => onChange(active ? values.filter((v) => v !== o.value) : [...values, o.value])}
              style={[styles.chip, { backgroundColor: active ? c.chipActive : c.chip }]}>
              <Text style={{ color: active ? c.onChipActive : c.text, fontWeight: '600' }}>{tr(o.label)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function Stepper({ value, onChange, min = 0, max = 20, label }: {
  value: number; onChange: (v: number) => void; min?: number; max?: number; label: string;
}) {
  const tr = useT();
  return (
    <View style={styles.switchRow}>
      <View style={{ flex: 1 }}><Body>{label}</Body></View>
      <Button small variant="secondary" title="−" label={tr('Less {label}', { label: label })} onPress={() => onChange(Math.max(min, value - 1))} disabled={value <= min} />
      <Text accessibilityLabel={tr('{label}: {value}', { label: label, value: value })} accessibilityLiveRegion="polite" style={[styles.h2, { minWidth: 32, textAlign: 'center', color: useColors().text }]}>{value}</Text>
      <Button small variant="secondary" title="+" label={tr('More {label}', { label: label })} onPress={() => onChange(Math.min(max, value + 1))} disabled={value >= max} />
    </View>
  );
}

/** Date as YYYY-MM-DD with quick ±1 day / Today buttons (no native picker dependency). */
/**
 * Date box: type it (YYYY-MM-DD) or pick it on the calendar (button at the end of the box).
 * `min` / `max` (ISO dates) are the dates the server accepts: outside them the calendar greys the
 * days out, the quick buttons switch off and a typed date is explained under the box.
 */
export function DateField({ label, value, onChange, allowEmpty, min, max }: {
  label: string; value: string; onChange: (v: string) => void; allowEmpty?: boolean; min?: string | null; max?: string | null;
}) {
  const tr = useT();
  const c = useColors();
  const [open, setOpen] = useState(false);
  const valid = isIsoDate(value);
  const ok = (d: string) => inDateRange(d, min, max);
  const error = value === '' ? (allowEmpty ? null : tr('Required'))
    : !valid ? tr('Use YYYY-MM-DD')
    : min && value < min ? tr('Choose {date} or later', { date: formatDate(min) })
    : max && value > max ? tr('Choose {date} or earlier', { date: formatDate(max) })
    : null;
  const today = istToday();
  return (
    <View style={{ gap: space.xs }}>
      <Field label={label} value={value} onChangeText={onChange} placeholder={tr('YYYY-MM-DD')} autoCapitalize="none" maxLength={10}
        keyboardType="numbers-and-punctuation" error={error} hint={valid ? formatDate(value) : undefined}
        right={
          <Pressable accessibilityRole="button" accessibilityLabel={tr('Open calendar')} onPress={() => setOpen(true)} hitSlop={SMALL_SLOP}
            style={({ pressed }) => ({ width: 50, height: 50, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center',
              backgroundColor: pressed ? c.accentSoft : c.chip, borderWidth: 1, borderColor: c.border })}>
            <Icon name={ICONS.calendar} size={24} color={c.primary} />
          </Pressable>
        } />
      <RowWrap>
        <Button small variant="secondary" title={tr('− 1 day')} disabled={!valid || !ok(addDays(value, -1))} onPress={() => onChange(addDays(value, -1))} />
        <Button small variant="secondary" title={tr('Today')} disabled={!ok(today)} onPress={() => onChange(today)} />
        <Button small variant="secondary" title={tr('+ 1 day')} disabled={!valid || !ok(addDays(value, 1))} onPress={() => onChange(addDays(value, 1))} />
        {allowEmpty && value !== '' ? <Button small variant="ghost" title={tr('Clear')} onPress={() => onChange('')} /> : null}
      </RowWrap>
      <CalendarPopup visible={open} title={label} value={valid ? value : null} min={min} max={max}
        onPick={(d) => { onChange(d); setOpen(false); }} onClose={() => setOpen(false)} />
    </View>
  );
}

/** Month calendar in a small pop-up. Days outside min/max are greyed out and cannot be picked. */
function CalendarPopup({ visible, title, value, min, max, onPick, onClose }: {
  visible: boolean; title: string; value: string | null; min?: string | null; max?: string | null;
  onPick: (d: string) => void; onClose: () => void;
}) {
  const tr = useT();
  const c = useColors();
  const { width } = useWindowDimensions();
  const today = istToday();
  // open on the chosen date's month, else today's (kept inside the allowed range)
  const start = value ?? (min && today < min ? min : max && today > max ? max : today);
  const [month, setMonth] = useState(shiftMonth(start, 0));
  useEffect(() => { if (visible) setMonth(shiftMonth(start, 0)); }, [visible, start]);
  const lang = getDisplayLanguage();
  const [y, m] = month.split('-').map(Number) as [number, number];
  const prevOk = !min || shiftMonth(month, 0) > min;                 // some day before this month is allowed
  const nextOk = !max || shiftMonth(month, 1) <= max;
  const cell = Math.floor((Math.min(width - 32, 380) - 2 * space.lg) / 7);
  const weekdays = [1, 2, 3, 4, 5, 6, 0].map((d) => WEEKDAY_NAMES[lang][d]);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel={tr('Close calendar')} onPress={onClose}
        style={{ flex: 1, backgroundColor: c.overlay, alignItems: 'center', justifyContent: 'center', padding: space.lg }}>
        <Pressable onPress={() => undefined} accessibilityViewIsModal
          style={{ width: Math.min(width - 32, 380), backgroundColor: c.card, borderRadius: radius.lg, padding: space.lg, gap: space.sm, boxShadow: cardShadow(false) }}>
          <Text style={{ color: c.muted, fontSize: 14, fontWeight: '600' }}>{title}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <CalNav label={tr('Previous month')} glyph="‹" disabled={!prevOk} onPress={() => setMonth(shiftMonth(month, -1))} />
            <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={{ flex: 1, textAlign: 'center', color: c.text, fontSize: 18, fontWeight: '800' }}>
              {`${MONTH_NAMES[lang][m - 1]} ${y}`}
            </Text>
            <CalNav label={tr('Next month')} glyph="›" disabled={!nextOk} onPress={() => setMonth(shiftMonth(month, 1))} />
          </View>
          <View style={{ flexDirection: 'row' }}>
            {weekdays.map((d, i) => (
              <Text key={i} style={{ width: cell, textAlign: 'center', color: c.muted, fontSize: 12, fontWeight: '700' }}>{d}</Text>
            ))}
          </View>
          {monthGrid(month).map((week, wi) => (
            <View key={wi} style={{ flexDirection: 'row' }}>
              {week.map((d, di) => {
                if (!d) return <View key={di} style={{ width: cell, height: cell }} />;
                const allowed = inDateRange(d, min, max);
                const chosen = d === value;
                return (
                  <Pressable key={d} accessibilityRole="button" accessibilityLabel={formatDate(d, 0)}
                    accessibilityState={{ disabled: !allowed, selected: chosen }} aria-disabled={!allowed} aria-selected={chosen}
                    disabled={!allowed} onPress={() => onPick(d)}
                    style={{ width: cell, height: cell, alignItems: 'center', justifyContent: 'center' }}>
                    {({ pressed }) => (
                      <View style={{ width: cell - 6, height: cell - 6, borderRadius: (cell - 6) / 2, alignItems: 'center', justifyContent: 'center',
                        backgroundColor: chosen ? c.primary : pressed && allowed ? c.accentSoft : 'transparent',
                        borderWidth: d === today && !chosen ? 1.5 : 0, borderColor: c.primary }}>
                        <Text style={{ color: chosen ? c.onPrimary : allowed ? c.text : c.muted, opacity: allowed ? 1 : 0.4,
                          fontSize: 16, fontWeight: chosen || d === today ? '800' : '500',
                          textDecorationLine: allowed ? 'none' : 'line-through' }}>{Number(d.slice(8))}</Text>
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </View>
          ))}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.sm, marginTop: space.xs }}>
            {inDateRange(today, min, max) ? <Button small variant="secondary" title={tr('Today')} onPress={() => onPick(today)} /> : null}
            <Button small variant="ghost" title={tr('Cancel')} onPress={onClose} />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function CalNav({ label, glyph, disabled, onPress }: { label: string; glyph: string; disabled: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} aria-disabled={disabled} onPress={onPress} hitSlop={SMALL_SLOP}
      style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center',
        backgroundColor: pressed ? c.accentSoft : c.chip, opacity: disabled ? 0.35 : 1 })}>
      <Text style={{ color: c.primary, fontSize: 24, fontWeight: '800', lineHeight: 26 }}>{glyph}</Text>
    </Pressable>
  );
}

export function ListRow({ title, subtitle, right, onPress, left }: {
  title: string; subtitle?: string | null; right?: ReactNode; onPress?: () => void; left?: ReactNode;
}) {
  const c = useColors();
  return (
    <Pressable accessibilityRole={onPress ? 'button' : undefined} onPress={onPress}
      style={({ pressed }) => [styles.listRow, { borderColor: c.border, backgroundColor: pressed && onPress ? c.chip : 'transparent', borderRadius: radius.sm }]}>
      {left}
      <View style={{ flex: 1 }}>
        <Body bold>{title}</Body>
        {subtitle ? <Muted>{subtitle}</Muted> : null}
      </View>
      {right}
    </Pressable>
  );
}

// ------------------------------------------------------------------ actions
/** Run an async action with busy + safe error state. Returns true on success. */
export function useAction<A extends unknown[]>(fn: (...args: A) => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [doneAt, setDoneAt] = useState(0);   // when the last run succeeded (for SavedNote)
  const runAction = useCallback(async (...args: A): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setDoneAt(0);
    try {
      await fn(...args);
      setDoneAt(Date.now());
      return true;
    } catch (e) {
      setError(toAppError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, [fn]);
  return { run: runAction, busy, error, doneAt, clearError: () => setError(null) };
}

/**
 * "✓ Saved" (or "✓ Added") for a few seconds after an action succeeds, on screens where the person
 * stays (pages with several sections, lists you add to). Forms for one thing go back instead.
 */
export function SavedNote({ action, added }: { action: { doneAt: number }; added?: boolean }) {
  const c = useColors();
  const tr = useT();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!action.doneAt) { setVisible(false); return; }
    setVisible(true);
    const t = setTimeout(() => setVisible(false), 3000);
    return () => clearTimeout(t);
  }, [action.doneAt]);
  if (!visible) return null;
  return (
    <Text role="status" accessibilityLiveRegion="polite" style={{ color: c.success, fontWeight: '700', fontSize: 15 }}>
      {`✓ ${added ? tr('Added') : tr('Saved')}`}
    </Text>
  );
}

/** Small buttons and chips are 40 px tall; the slop makes the touch area 48 px (Android's minimum). */
const SMALL_SLOP = { top: 4, bottom: 4, left: 4, right: 4 } as const;

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, alignItems: 'center' },
  h1: { fontSize: 26, fontWeight: '800', letterSpacing: -0.3 },
  h2: { fontSize: 18, fontWeight: '700' },
  body: { fontSize: 16, lineHeight: 22 },
  muted: { fontSize: 14, lineHeight: 20 },
  label: { fontSize: 15, fontWeight: '600' },
  badge: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 2, alignSelf: 'flex-start' },
  vegBox: { width: 16, height: 16, borderWidth: 2, borderRadius: 3, alignItems: 'center', justifyContent: 'center' },
  vegDot: { width: 7, height: 7, borderRadius: 4 },
  button: { minHeight: 48, borderRadius: radius.md, paddingHorizontal: space.lg, alignItems: 'center', justifyContent: 'center' },
  buttonSmall: { minHeight: 40, paddingHorizontal: space.md },
  buttonText: { fontSize: 16, fontWeight: '700' },
  input: { minHeight: 48, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, fontSize: 16 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 48 },
  track: { width: 52, height: 32, borderRadius: 16, borderWidth: 2, padding: 2, justifyContent: 'center' },
  thumb: { width: 24, height: 24, borderRadius: 12 },
  chip: { minHeight: 40, paddingHorizontal: space.md, borderRadius: 999, justifyContent: 'center' },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth, minHeight: 56 },
});

/**
 * Status shown the same way in every app (teal brand, T134): outline = still to come,
 * soft green = done, red outline = went wrong, soft orange = needs attention, grey = not happening.
 */
export function StatusPill({ text, tone }: { text: string; tone: 'outline' | 'good' | 'bad' | 'warn' | 'muted' }) {
  const c = useColors();
  const look = {
    outline: { bg: 'transparent', border: c.primary, fg: c.primary },
    good: { bg: c.accentSoft, border: 'transparent', fg: c.success },
    bad: { bg: 'transparent', border: c.danger, fg: c.danger },
    warn: { bg: c.accentSoftOrange, border: 'transparent', fg: c.warning },
    muted: { bg: c.chip, border: 'transparent', fg: c.muted },
  }[tone];
  return (
    <View style={{ borderRadius: radius.pill, borderWidth: 1.5, borderColor: look.border, backgroundColor: look.bg, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' }}>
      <Text style={{ color: look.fg, fontSize: 13, fontWeight: '700' }}>{text}</Text>
    </View>
  );
}

/** Round icon on a soft tint: the start of a card title or a list row. */
export function IconBadge({ icon, tone = 'teal', size = 34 }: { icon: IconName; tone?: 'teal' | 'orange' | 'cream'; size?: number }) {
  const c = useColors();
  const bg = { teal: c.accentSoft, orange: c.accentSoftOrange, cream: c.cream }[tone];
  const fg = { teal: c.primary, orange: c.warning, cream: c.primary }[tone];
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={Math.round(size * 0.53)} color={fg} />
    </View>
  );
}
