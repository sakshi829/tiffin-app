import { useState } from 'react';
import { Image, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { getSupabase } from '../lib/supabase';
import { AppError } from '../lib/api';
import { markFreshSignIn } from '../lib/lock';
import { GoogleSignInButton, Icon, ICONS, LanguagePicker, radius, recordSignIn, space, useColors, useT } from '@amruta/app-core';
import { GOOGLE_SIGNIN } from '../lib/env';
import { Body, Button, Card, ErrorText, Field, Muted, useAction } from '../ui/kit';
import { isValidEmail, MAX_EMAIL_LENGTH } from '@amruta/shared';

const HERO = require('../../assets/brand/hero.jpg');   // the owner's brand poster: logo, tagline, steel tiffin
const WIDE = 900;   // from here the poster sits beside the form

/**
 * Owner sign-in: email -> 6-digit code. No passwords. Only existing accounts (no sign-ups here).
 * Teal brand design (T134): the brand poster, then a welcome card. The sign-in steps are unchanged.
 */
export default function SignIn() {
  const tr = useT();
  const c = useColors();
  const { width } = useWindowDimensions();
  const wide = width >= WIDE;
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);

  const send = useAction(async () => {
    const clean = email.trim().toLowerCase();
    if (!isValidEmail(clean)) throw new AppError('INVALID_EMAIL');
    const { error } = await getSupabase().auth.signInWithOtp({ email: clean, options: { shouldCreateUser: false } });
    // Same screen whether or not the account exists (no account discovery).
    if (error && error.status === 429) throw new AppError('TOO_MANY_REQUESTS', error);
    setSentTo(clean);
  });

  const verify = useAction(async () => {
    if (!sentTo) return;
    const token = code.replace(/\D/g, '');
    const { error } = await getSupabase().auth.verifyOtp({ email: sentTo, token, type: 'email' });
    if (error) throw new AppError('INVALID_CODE', error);
    markFreshSignIn();   // proved who they are here: no fingerprint prompt needed right after
    void recordSignIn('owner');
    // AuthProvider moves on to the authenticator step automatically.
  });

  const poster = (
    <Image source={HERO} accessibilityLabel={tr("Amruta's Kitchen, homemade with love: a steel tiffin on a kitchen counter")}
      resizeMode="cover"
      style={wide
        ? { width: '100%', height: '100%', minHeight: 560, borderRadius: 28 }
        // a fixed size: on the web a percentage width with aspectRatio is ignored and the picture fills the screen
        : { width: Math.min(width, 560), height: Math.round(Math.min(width, 560) / 1.15), alignSelf: 'center', borderBottomLeftRadius: 28, borderBottomRightRadius: 28 }} />
  );

  const form = (
    <Card style={{ padding: space.xl, gap: space.md, borderRadius: 24 }}>
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={{ color: c.primary, fontSize: 26, fontWeight: '800', letterSpacing: -0.3 }}>
          {tr('Welcome to Amrutas Kitchen')}
        </Text>
        <Text style={{ color: c.muted, fontSize: 16 }}>{tr('Manage your homemade food business with ease.')}</Text>
      </View>

      {!sentTo ? (
        <>
          <Field label={tr('Email')} value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email"
            keyboardType="email-address" textContentType="emailAddress" maxLength={MAX_EMAIL_LENGTH} placeholder={tr('you@example.com')} />
          <ErrorText error={send.error} />
          <BigButton title={tr('Send code')} onPress={() => send.run()} loading={send.busy} disabled={!email.trim()} />
          <Note icon={ICONS.lock} text={tr('No password needed: we email you a 6-digit code. Only owner accounts can sign in here.')} />
          {GOOGLE_SIGNIN ? <GoogleSignInButton onSignedIn={() => { markFreshSignIn(); void recordSignIn('owner'); }} /> : null}
        </>
      ) : (
        <>
          <Note icon={ICONS.mail} text={tr('If {sentTo} is an owner account, a 6-digit code has been emailed to it.', { sentTo })} />
          <Field label={tr('Code from email')} value={code} onChangeText={setCode} numeric="integer" maxLength={6}
            autoFocus textContentType="oneTimeCode" autoComplete="one-time-code" />
          <ErrorText error={verify.error} />
          <BigButton title={tr('Continue')} onPress={() => verify.run()} loading={verify.busy} disabled={code.replace(/\D/g, '').length !== 6} />
          <Button title={tr('Use a different email')} variant="ghost" onPress={() => { setSentTo(null); setCode(''); }} />
          <Muted>{tr('Codes expire quickly. You can ask for a new one after a minute.')}</Muted>
        </>
      )}
      <View style={{ height: 1, backgroundColor: c.border }} />
      <LanguagePicker />
    </Card>
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.cream }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
      contentContainerStyle={{ flexGrow: 1, paddingBottom: space.lg }}>
      <Decor />
      {wide ? (
        <View style={{ flexDirection: 'row', gap: 40, padding: 40, maxWidth: 1180, width: '100%', alignSelf: 'center', alignItems: 'center', flexGrow: 1 }}>
          <View style={{ flex: 1.1 }}>{poster}</View>
          <View style={{ flex: 1, maxWidth: 460 }}>{form}</View>
        </View>
      ) : (
        <>
          {poster}
          <View style={{ paddingHorizontal: space.lg, marginTop: -40, maxWidth: 520, width: '100%', alignSelf: 'center' }}>{form}</View>
        </>
      )}
      <Footer />
    </ScrollView>
  );
}

/** The main action: tall, full width, dark teal. */
function BigButton({ title, onPress, loading, disabled }: { title: string; onPress: () => void; loading?: boolean; disabled?: boolean }) {
  return (
    <View style={{ minHeight: 52, justifyContent: 'center' }}>
      <Button title={title} onPress={onPress} loading={loading} disabled={disabled} />
    </View>
  );
}

function Note({ icon, text }: { icon: (typeof ICONS)[keyof typeof ICONS]; text: string }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', backgroundColor: c.chip, borderRadius: radius.md, padding: space.md }}>
      <Icon name={icon} size={18} color={c.primary} />
      <Body>{text}</Body>
    </View>
  );
}

/** Soft mint shapes in two corners, like the poster's (decoration only). */
function Decor() {
  const c = useColors();
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, overflow: 'hidden' }}>
      <View style={{ position: 'absolute', width: 260, height: 260, borderRadius: 130, backgroundColor: c.accentSoft, top: -120, left: -110, opacity: 0.9 }} />
      <View style={{ position: 'absolute', width: 320, height: 320, borderRadius: 160, backgroundColor: c.accentSoft, bottom: -170, right: -140, opacity: 0.9 }} />
    </View>
  );
}

function Footer() {
  const tr = useT();
  const c = useColors();
  return (
    <View style={{ alignItems: 'center', gap: 4, paddingTop: space.xl, paddingHorizontal: space.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name={ICONS.leaf} size={16} color={c.secondary} />
        <Text style={{ color: c.primary, fontWeight: '700', fontSize: 15 }}>{tr('Amrutas Kitchen')}</Text>
        <Text style={{ color: c.accent, fontSize: 15 }} accessibilityElementsHidden importantForAccessibility="no">♥</Text>
      </View>
      <Text style={{ color: c.muted, fontSize: 13 }}>{tr('Homemade with Love')}</Text>
    </View>
  );
}
