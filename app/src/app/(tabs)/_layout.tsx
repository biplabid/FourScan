import { router } from 'expo-router';
import { useEffect } from 'react';

import AppTabs from '@/components/app-tabs';
import { isWeb } from '@/lib/config';
import { getCameraOnLaunch, takeAppLaunch } from '@/lib/scan-launch';

export default function TabsLayout() {
  // On the phone, start in the camera (FourScan Web keeps the Library as its home page).
  useEffect(() => {
    if (isWeb || !takeAppLaunch()) return;
    void getCameraOnLaunch().then((on) => {
      if (on) router.navigate('/scan');
    });
  }, []);

  return <AppTabs />;
}
