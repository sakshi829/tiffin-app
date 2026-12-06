import { useState } from 'react';
import { getSupabase } from '../lib/supabase';
import { AppError } from '../lib/api';
import { markFreshSignIn } from '../lib/lock';
import { BrandNote, BrandSignIn, GoogleSignInButton, ICONS, LanguagePicker, recordSignIn, useT } from '@amruta/app-core';
import { GOOGLE_SIGNIN } from '../lib/env';
import { Button, ErrorText, Field, Muted, useAction } from '../ui/kit';
import { isValidEmail, MAX_EMAIL_LENGTH } from '@amruta/shared';

const POSTER = require('../../assets/brand/poster.jpg');   // owner's picture "Manage Smart… Grow Better!" (1000 x 1339)

/**
 * Owner sign-in: email -> 6-digit code. No passwords. Only existing accounts (no sign-ups here).
 * Teal brand design (T134); the sign-in steps are unchanged.
 */
export default function SignIn() {
  const tr = useT();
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

  return (
    <BrandSignIn poster={POSTER} posterAspect={1000 / 1339} taglineFrom={0.735} logoCenterX={0.565}
      posterLabel={tr("Amruta's Kitchen: Manage smart, grow better. Manage orders, track staff, monitor business, grow together.")}
      title={tr("Welcome to\nAmruta's Kitchen")} subtitle={tr('Manage your homemade food business with ease.')}>
      {!sentTo ? (
        <>
          <Field label={tr('Email')} value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email"
            keyboardType="email-address" textContentType="emailAddress" maxLength={MAX_EMAIL_LENGTH} placeholder={tr('you@example.com')} />
          <ErrorText error={send.error} />
          <Button title={tr('Send code')} onPress={() => send.run()} loading={send.busy} disabled={!email.trim()} />
          <BrandNote icon={ICONS.lock} text={tr('No password needed: we email you a 6-digit code. Only owner accounts can sign in here.')} />
          {GOOGLE_SIGNIN ? <GoogleSignInButton onSignedIn={() => { markFreshSignIn(); void recordSignIn('owner'); }} /> : null}
        </>
      ) : (
        <>
          <BrandNote icon={ICONS.mail} text={tr('If {sentTo} is an owner account, a 6-digit code has been emailed to it.', { sentTo })} />
          <Field label={tr('Code from email')} value={code} onChangeText={setCode} numeric="integer" maxLength={6}
            autoFocus textContentType="oneTimeCode" autoComplete="one-time-code" />
          <ErrorText error={verify.error} />
          <Button title={tr('Continue')} onPress={() => verify.run()} loading={verify.busy} disabled={code.replace(/\D/g, '').length !== 6} />
          <Button title={tr('Use a different email')} variant="ghost" onPress={() => { setSentTo(null); setCode(''); }} />
          <Muted>{tr('Codes expire quickly. You can ask for a new one after a minute.')}</Muted>
        </>
      )}
      <LanguagePicker />
    </BrandSignIn>
  );
}
