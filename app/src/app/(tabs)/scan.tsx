import { router, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { Alert, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Notice, Screen } from '@/components/ui';
import { useTheme } from '@/hooks/use-theme';
import { isWeb } from '@/lib/config';
import { consumeSuppressed, suppressAutoOpen } from '@/lib/scan-launch';
import { scanPages } from '@/lib/scanner';

/**
 * The Scan tab has no page of its own: selecting it opens the scanner (ML Kit on Android,
 * VisionKit on iOS). Pages go to Review; closing the camera returns to the Library.
 */
export default function Scan() {
  const theme = useTheme();

  const open = useCallback(async () => {
    try {
      const pages = await scanPages();
      if (!pages) {
        router.navigate('/'); // camera closed without scanning
        return;
      }
      suppressAutoOpen(); // leaving Review without saving should not reopen the camera
      router.push({ pathname: '/review', params: { pages: JSON.stringify(pages) } });
    } catch (e) {
      Alert.alert('The camera could not start', (e as Error).message);
      router.navigate('/');
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (isWeb) return;
      if (consumeSuppressed()) {
        router.navigate('/'); // back from Review without saving
        return;
      }
      void open();
    }, [open]),
  );

  if (isWeb) {
    return (
      <Screen>
        <ThemedText type="subtitle">Scan</ThemedText>
        <Notice text="Scanning is available in the FourScan app on Android and iOS. FourScan Web only lists your scans." />
      </Screen>
    );
  }

  // Only visible for a moment while the camera opens or closes.
  return <View style={{ flex: 1, backgroundColor: theme.background }} />;
}
