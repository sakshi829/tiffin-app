import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Image, Platform, Pressable, ScrollView, Text, useWindowDimensions, View, type ImageSourcePropType } from 'react-native';
import { useT } from '../i18n';
import { radius, space, useColors } from './theme';
import { Card, Icon, ICONS } from './kit';

const WIDE = 900;   // from here the poster sits beside the form
const OVERLAP = 36;  // phones: the card rises over the bottom of the photo (never over the logo)

/**
 * First page of every app (teal brand, T134): the app's poster from its very top (the logo is never cut,
 * the picture is never squeezed or cropped at the sides) down to where its slogan band starts
 * (`taglineFrom`, a fraction of the height); the slogan itself is shown by BrandWelcome after sign-in.
 * Phones: the card overlaps the bottom of the photo. Laptops: picture left, card right.
 * `logoCenterX`: where the logo's middle is across the picture (0.5 = centred). On phones a picture whose
 * logo is off-centre is shown a little larger and shifted, so the logo sits in the middle of the screen
 * (only background at one edge goes out of view; the logo and text never do).
 */
export function BrandSignIn({ poster, posterAspect, taglineFrom, logoCenterX = 0.5, posterLabel, title, subtitle, children }: {
  poster: ImageSourcePropType; posterAspect: number; taglineFrom: number; logoCenterX?: number; posterLabel: string; title: string; subtitle: string; children: ReactNode;
}) {
  const c = useColors();
  const { width, height } = useWindowDimensions();
  const wide = width >= WIDE;
  // phones fill the width (max 560); laptops fit the visible part to the window height
  const pw = wide ? Math.min(((height - 80) / taglineFrom) * posterAspect, (width - 120) * 0.55) : Math.min(width, 560);
  const ph = pw / posterAspect;
  // phones: enlarge just enough that the logo can be moved to the middle with the screen still filled
  const scale = wide ? 1 : 1 / (1 - 2 * Math.abs(logoCenterX - 0.5));
  const shift = wide ? 0 : logoCenterX * scale * pw - pw / 2;   // >0 moves the picture left
  const shown = Math.round(ph * scale * taglineFrom);   // everything above the slogan band

  const image = (
    <View style={{ width: pw, height: shown, overflow: 'hidden', alignSelf: 'center',
      borderRadius: wide ? 28 : 0, borderBottomLeftRadius: 28, borderBottomRightRadius: 28 }}>
      <Image source={poster} accessibilityLabel={posterLabel} resizeMode="contain"
        style={{ width: pw * scale, height: ph * scale, marginLeft: -shift }} />
    </View>
  );
  const card = (
    <Card style={{ padding: space.xl, gap: space.md, borderRadius: 24 }}>
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={{ color: c.primary, fontSize: 26, lineHeight: 34, fontWeight: '800', letterSpacing: -0.3, textAlign: 'center' }}>{title}</Text>
        <Text style={{ color: c.muted, fontSize: 16, textAlign: 'center' }}>{subtitle}</Text>
      </View>
      {children}
    </Card>
  );
  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.cream }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
      contentContainerStyle={{ flexGrow: 1, paddingBottom: space.lg }}>
      <Decor />
      {wide ? (
        <View style={{ flexDirection: 'row', gap: 48, padding: 40, maxWidth: 1240, width: '100%', alignSelf: 'center', alignItems: 'center', justifyContent: 'center', flexGrow: 1 }}>
          {image}
          <View style={{ flex: 1, maxWidth: 460 }}>{card}</View>
        </View>
      ) : (
        <>
          {image}
          <View style={{ paddingHorizontal: space.lg, marginTop: -OVERLAP, maxWidth: 520, width: '100%', alignSelf: 'center' }}>{card}</View>
        </>
      )}
      <BrandFooter />
    </ScrollView>
  );
}

/** A short note with an icon on the soft tint (e.g. "No password needed"). */
export function BrandNote({ icon, text }: { icon: (typeof ICONS)[keyof typeof ICONS]; text: string }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', backgroundColor: c.chip, borderRadius: radius.md, padding: space.md }}>
      <Icon name={icon} size={18} color={c.primary} />
      <Text style={{ color: c.text, fontSize: 15, flex: 1 }}>{text}</Text>
    </View>
  );
}

/** The round logo, e.g. in the header of every app. */
export function BrandLogo({ source, size = 44 }: { source: ImageSourcePropType; size?: number }) {
  const tr = useT();
  const c = useColors();
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', backgroundColor: c.cream, borderWidth: 1, borderColor: c.border }}>
      <Image source={source} accessibilityLabel={tr("Amruta's Kitchen")} resizeMode="contain" style={{ width: size, height: size }} />
    </View>
  );
}

/** Soft mint shapes in two corners (decoration only). */
function Decor() {
  const c = useColors();
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, overflow: 'hidden' }}>
      <View style={{ position: 'absolute', width: 300, height: 300, borderRadius: 150, backgroundColor: c.accentSoft, bottom: -170, left: -140 }} />
      <View style={{ position: 'absolute', width: 320, height: 320, borderRadius: 160, backgroundColor: c.accentSoft, bottom: -170, right: -140 }} />
    </View>
  );
}

function BrandFooter() {
  const tr = useT();
  const c = useColors();
  return (
    <View style={{ alignItems: 'center', gap: 4, paddingTop: space.xl, paddingHorizontal: space.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name={ICONS.leaf} size={16} color={c.secondary} />
        <Text style={{ color: c.primary, fontWeight: '700', fontSize: 15 }}>{tr("Amruta's Kitchen")}</Text>
        <Text style={{ color: c.accent, fontSize: 15 }} accessibilityElementsHidden importantForAccessibility="no">♥</Text>
      </View>
      <Text style={{ color: c.muted, fontSize: 13 }}>{tr('Homemade with Love')}</Text>
    </View>
  );
}

let welcomed = false;   // once per app start

/**
 * Short welcome when the signed-in app opens (after sign-in, or when it starts): the round logo and
 * the app's slogan fade in for a moment, then the app shows. A tap skips it. Reduced motion: no fade.
 */
export function BrandWelcome({ logo, tagline, taglineAspect, label }: {
  logo: ImageSourcePropType; tagline: ImageSourcePropType; taglineAspect: number; label: string;
}) {
  const c = useColors();
  const { width } = useWindowDimensions();
  const [show, setShow] = useState(!welcomed);
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!show) return;
    welcomed = true;
    let alive = true;
    const native = Platform.OS !== 'web';
    void AccessibilityInfo.isReduceMotionEnabled().catch(() => false).then((reduce) => {
      if (!alive) return;
      if (reduce) { opacity.setValue(1); setTimeout(() => alive && setShow(false), 900); return; }
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 250, useNativeDriver: native }),
        Animated.delay(650),
        Animated.timing(opacity, { toValue: 0, duration: 300, useNativeDriver: native }),
      ]).start(() => alive && setShow(false));
    });
    return () => { alive = false; };
  }, [show, opacity]);
  if (!show) return null;
  const tw = Math.min(width - 32, 520);
  return (
    <Animated.View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000, opacity, backgroundColor: c.cream }}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => setShow(false)}
        style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.lg, padding: space.lg }}>
        <BrandLogo source={logo} size={128} />
        <Image source={tagline} accessibilityLabel={label} resizeMode="contain"
          style={{ width: tw, height: tw / taglineAspect, borderRadius: radius.lg }} />
      </Pressable>
    </Animated.View>
  );
}
