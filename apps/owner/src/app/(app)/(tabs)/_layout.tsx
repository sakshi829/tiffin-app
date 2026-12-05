import { Tabs } from 'expo-router/js-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { View } from 'react-native';
import { BrandLogo, ICONS, useIconTabBarOptions, useT, useTabIcon, useUnreadCount } from '@amruta/app-core';

const LOGO = require('../../../../assets/brand/logo.jpg');   // round brand logo (from docs/Photos)

export default function TabsLayout() {
  const tr = useT();
  const unread = useUnreadCount();
  const options = useIconTabBarOptions(5, useSafeAreaInsets().bottom);
  const icon = useTabIcon({ pill: true });
  return (
    <Tabs screenOptions={{ ...options, headerLeft: () => <View style={{ marginLeft: 16 }}><BrandLogo source={LOGO} /></View> }}>
      <Tabs.Screen name="index" options={{ title: tr('Today'), tabBarIcon: icon(ICONS.home) }} />
      <Tabs.Screen name="customers" options={{ title: tr('Customers'), tabBarIcon: icon(ICONS.people) }} />
      <Tabs.Screen name="menu" options={{ title: tr('Menu'), tabBarIcon: icon(ICONS.meals) }} />
      <Tabs.Screen name="money" options={{ title: tr('Money'), tabBarIcon: icon(ICONS.money) }} />
      <Tabs.Screen name="more" options={{ title: tr('More'), tabBarBadge: unread.data ? unread.data : undefined, tabBarIcon: icon(ICONS.more) }} />
    </Tabs>
  );
}
