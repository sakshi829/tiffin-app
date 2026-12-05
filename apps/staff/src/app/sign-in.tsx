import { useState } from 'react';
import {
  AppError, BrandNote, BrandSignIn, Button, ErrorText, Field, GoogleSignInButton, ICONS, LanguagePicker, Muted, useAction, recordSignIn, useT,
} from '@amruta/app-core';
import { GOOGLE_SIGNIN } from '../lib/env';
import { getSupabase } from '../lib/supabase';
import { isValidEmail, MAX_EMAIL_LENGTH } from '@amruta/shared';

const POSTER = require('../../assets/brand/poster.jpg');   // staff picture "Together for Better Service" (1000 x 1314)

/** Staff sign-in: email -> 6-digit code (teal brand design, T134; steps unchanged). */
export default function SignIn() {
  const tr = useT();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);

  const send = useAction(async () => {
    const clean = email.trim().toLowerCase();
    if (!isValidEmail(clean)) throw new AppError('INVALID_EMAIL');
    const { error } = await getSupabase().auth.signInWithOtp({ email: clean, options: { shouldCreateUser: true } });
    if (error && error.status === 429) throw new AppError('TOO_MANY_REQUESTS', error);
    if (error) throw new AppError('UNKNOWN', error);
    setSentTo(clean);
  });
  const verify = useAction(async () => {
    if (!sentTo) return;
    const { error } = await getSupabase().auth.verifyOtp({ email: sentTo, token: code.replace(/\D/g, ''), type: 'email' });
    if (error) throw new AppError('INVALID_CODE', error);
    void recordSignIn('staff');   // "new sign-in" alert to their other devices
  });

  return (
    <BrandSignIn poster={POSTER} posterAspect={1000 / 1314} taglineFrom={0.79}
      posterLabel={tr("Amruta's Kitchen: Together for better service. A smiling team member with a steel tiffin.")}
      title={tr('Amruta\'s Kitchen · Staff')} subtitle={tr('Your packing and deliveries for the day, in one place.')}>
      {!sentTo ? (
        <>
          <Field label={tr('Email')} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email"
            maxLength={MAX_EMAIL_LENGTH} placeholder={tr('you@example.com')} />
          <ErrorText error={send.error} />
          <Button title={tr('Send code')} onPress={() => void send.run()} loading={send.busy} disabled={!email.trim()} />
          <BrandNote icon={ICONS.lock} text={tr('No password needed: we email you a 6-digit code. New here? Ask the kitchen for your staff code.')} />
          {GOOGLE_SIGNIN ? <GoogleSignInButton onSignedIn={() => void recordSignIn('staff')} /> : null}
        </>
      ) : (
        <>
          <BrandNote icon={ICONS.mail} text={tr('We sent a 6-digit code to {sentTo}.', { sentTo })} />
          <Field label={tr('Code from email')} value={code} onChangeText={setCode} numeric="integer" maxLength={6}
            autoFocus textContentType="oneTimeCode" autoComplete="one-time-code" />
          <ErrorText error={verify.error} />
          <Button title={tr('Continue')} onPress={() => void verify.run()} loading={verify.busy} disabled={code.replace(/\D/g, '').length !== 6} />
          <Button title={tr('Use a different email')} variant="ghost" onPress={() => { setSentTo(null); setCode(''); }} />
          <Muted>{tr('Check spam if it doesn\'t arrive.')}</Muted>
        </>
      )}
      <LanguagePicker />
    </BrandSignIn>
  );
}
