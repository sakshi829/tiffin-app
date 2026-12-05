import type { ReactNode } from 'react';
import { Image, ScrollView, Text, useWindowDimensions, View, type ImageSourcePropType } from 'react-native';
import { useT } from '../i18n';
import { radius, space, useColors } from './theme';
import { Card, Icon, ICONS } from './kit';

const WIDE = 900;   // from here the poster sits beside the form

/**
 * First page of every app (teal brand, T134): the app's poster, always shown WHOLE (never cropped:
 * its size comes from its own width/height), then the sign-in card. Phones: poster on top, card below
 * it (no overlap). Laptops: poster left, card right.
 */
export function BrandSignIn({ poster, posterAspect, posterLabel, title, subtitle, children }: {
  poster: ImageSourcePropType; posterAspect: number; posterLabel: string; title: string; subtitle: string; children: ReactNode;
}) {
  const c = useColors();
  const { width, height } = useWindowDimensions();
  const wide = width >= WIDE;
  // whole picture: phones fill the width (max 560); laptops fit the height of the window
  const pw = wide ? Math.min((height - 80) * posterAspect, (width - 120) * 0.55) : Math.min(width, 560);
  const ph = pw / posterAspect;

  const image = (
    <Image source={poster} accessibilityLabel={posterLabel} resizeMode="contain"
      style={{ width: pw, height: ph, borderRadius: wide ? 28 : 0, alignSelf: 'center' }} />
  );
  const card = (
    <Card style={{ padding: space.xl, gap: space.md, borderRadius: 24 }}>
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={{ color: c.primary, fontSize: 26, fontWeight: '800', letterSpacing: -0.3 }}>{title}</Text>
        <Text style={{ color: c.muted, fontSize: 16 }}>{subtitle}</Text>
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
          <View style={{ paddingHorizontal: space.lg, marginTop: space.lg, maxWidth: 520, width: '100%', alignSelf: 'center' }}>{card}</View>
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
