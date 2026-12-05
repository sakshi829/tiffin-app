import { useState } from 'react';
import {
  AppError, BrandNote, BrandSignIn, Button, ErrorText, Field, GoogleSignInButton, ICONS, LanguagePicker, Muted, useAction, recordSignIn, useT,
} from '@amruta/app-core';
import { GOOGLE_SIGNIN, STORE_REVIEW } from '../lib/env';
import { getSupabase } from '../lib/supabase';
import { markFreshSignIn } from '@amruta/app-core/src/lock';
import { isValidEmail, MAX_EMAIL_LENGTH } from '@amruta/shared';

const POSTER = require('../../assets/brand/poster.jpg');   // customer picture "Good Food… Happy You!" (1000 x 1339)

/**
 * Email -> 6-digit code. New emails get an account, but it sees nothing until an invite code is redeemed.
 * Teal brand design (T134); the sign-in steps are unchanged.
 */
export default function SignIn() {
  const tr = useT();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  // Store reviewers (Google Play / Apple) can't receive our email codes: they get a demo login with a password.
  const [reviewer, setReviewer] = useState(false);
  const [password, setPassword] = useState('');
  const pwSignIn = useAction(async () => {
    const { error } = await getSupabase().auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
    if (error && error.status === 429) throw new AppError('TOO_MANY_REQUESTS', error);
    if (error) throw new AppError('INVALID_CODE', error);
    void recordSignIn('customer');
    markFreshSignIn();
  });

  const signedIn = () => { void recordSignIn('customer'); markFreshSignIn(); };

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
    void recordSignIn('customer');   // "new sign-in" alert to their other devices
    markFreshSignIn();               // just proved who they are: no app-lock prompt right after
  });

  return (
    <BrandSignIn poster={POSTER} posterAspect={1000 / 1339} taglineFrom={0.75}
      posterLabel={tr("Amruta's Kitchen: Good food, happy you. A steel tiffin and a bowl of homemade sabzi.")}
      title={tr('Welcome to Amruta\'s Kitchen')} subtitle={tr('Fresh homemade meals, delivered with love.')}>
      {reviewer ? (
        <>
          <BrandNote icon={ICONS.lock} text={tr('Sign-in for app store reviewers (demo account).')} />
          <Field label={tr('Email')} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" maxLength={MAX_EMAIL_LENGTH} />
          <Field label={tr('Password')} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" textContentType="password" maxLength={72} />
          <ErrorText error={pwSignIn.error} />
          <Button title={tr('Sign in')} onPress={() => void pwSignIn.run()} loading={pwSignIn.busy} disabled={!email.trim() || !password} />
          <Button title={tr('Back')} variant="ghost" onPress={() => setReviewer(false)} />
        </>
      ) : !sentTo ? (
        <>
          <Field label={tr('Email')} value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email"
            keyboardType="email-address" textContentType="emailAddress" maxLength={MAX_EMAIL_LENGTH} placeholder={tr('you@example.com')} />
          <ErrorText error={send.error} />
          <Button title={tr('Send code')} onPress={() => void send.run()} loading={send.busy} disabled={!email.trim()} />
          <BrandNote icon={ICONS.lock} text={tr('Sign in with your email. We\'ll send you a 6-digit code; no password needed.')} />
          {GOOGLE_SIGNIN ? <GoogleSignInButton onSignedIn={signedIn} /> : null}
          {STORE_REVIEW ? <Button small title={tr('App store reviewer? Sign in with a password')} variant="ghost" onPress={() => setReviewer(true)} /> : null}
        </>
      ) : (
        <>
          <BrandNote icon={ICONS.mail} text={tr('We sent a 6-digit code to {sentTo}.', { sentTo })} />
          <Field label={tr('Code from email')} value={code} onChangeText={setCode} numeric="integer" maxLength={6}
            autoFocus textContentType="oneTimeCode" autoComplete="one-time-code" />
          <ErrorText error={verify.error} />
          <Button title={tr('Continue')} onPress={() => void verify.run()} loading={verify.busy} disabled={code.replace(/\D/g, '').length !== 6} />
          <Button title={tr('Use a different email')} variant="ghost" onPress={() => { setSentTo(null); setCode(''); }} />
          <Muted>{tr('Didn\'t get it? Check spam, or wait a minute and try again.')}</Muted>
        </>
      )}
      <LanguagePicker />
    </BrandSignIn>
  );
}
