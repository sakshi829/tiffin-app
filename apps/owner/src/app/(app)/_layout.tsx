import { useEffect } from 'react';
import { router, Stack } from 'expo-router';
import { BrandWelcome, LanguageSync, onNotificationTap, registerForPush, setupNotificationHandling, useT } from '@amruta/app-core';

// A screen opened by its web address or after a reload still has the tabs underneath it,
// so its header shows a back arrow (expo-router 58: unstable_settings.anchor).
export const unstable_settings = { anchor: '(tabs)' };

const LOGO = require('../../../assets/brand/logo.jpg');
const TAGLINE = require('../../../assets/brand/tagline.jpg');   // the poster's slogan band (shown for a moment on opening)

/** Everything after sign-in + authenticator. Titles are set by each screen. */
export default function AppLayout() {
  const tr = useT();   // the back arrow reads "Amruta's Kitchen, back", not "(tabs), back"
  useEffect(() => {
    setupNotificationHandling();
    void registerForPush('Owner app');
    return onNotificationTap(() => router.push('/settings/alerts'));
  }, []);
  return (
    <>
      <LanguageSync />
      <Stack screenOptions={{ headerTitleAlign: 'center', headerShadowVisible: false }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: tr("Amruta's Kitchen") }} />
      </Stack>
      <BrandWelcome logo={LOGO} tagline={TAGLINE} taglineAspect={1000 / 355} label={tr('Manage smart… grow better!')} />
    </>
  );
}
