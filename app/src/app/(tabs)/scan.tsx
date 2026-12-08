import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Card, Notice, Screen } from '@/components/ui';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { isWeb } from '@/lib/config';
import { scanPages } from '@/lib/scanner';
import { useTheme } from '@/hooks/use-theme';

/**
 * Capture uses the system document scanner (ML Kit on Android, VisionKit on iOS). FourScan then
 * decides in Review whether the pages are a document (one PDF) or printed photos (JPEGs).
 */
export default function Scan() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (isWeb) {
    return (
      <Screen>
        <ThemedText type="subtitle">Scan</ThemedText>
        <Notice text="Scanning is available in the FourScan app on Android and iOS. FourScan Web only lists your scans." />
      </Screen>
    );
  }

  async function start() {
    setError(null);
    setBusy(true);
    try {
      const pages = await scanPages();
      if (!pages) return; // cancelled
      router.push({ pathname: '/review', params: { pages: JSON.stringify(pages) } });
    } catch (e) {
      setError(`The scanner could not start: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen tabs>
      <ThemedText type="subtitle">Scan</ThemedText>
      <ThemedText themeColor="textSecondary">
        Point the back camera at a page or a printed photo. The scanner finds the edges and captures
        automatically; you can adjust the corners and add more pages.
      </ThemedText>

      {error && <Notice tone="error" text={error} />}

      <ModeCard
        icon="📄"
        title="Scan"
        body="Documents become one PDF in FourScan/Documents. Printed photos become JPEGs in FourScan/Photos. FourScan detects which; you can change it before saving."
        busy={busy}
        onPress={start}
        primary
      />

      <Card>
        <ThemedText type="smallBold">Tips</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Use a dark, plain background and even light. In the scanner, tap a page to adjust its corners,
          apply a filter or clean up marks. In Review you can rotate, reorder, retake or delete pages.
        </ThemedText>
      </Card>
    </Screen>
  );
}

function ModeCard({
  icon,
  title,
  body,
  onPress,
  busy,
  primary,
}: {
  icon: string;
  title: string;
  body: string;
  onPress: () => void;
  busy: boolean;
  primary?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={`Scan ${title}`}
      style={({ pressed }) => [
        styles.mode,
        {
          backgroundColor: primary ? Brand.ink : theme.backgroundElement,
          opacity: pressed || busy ? 0.85 : 1,
        },
      ]}>
      <View style={styles.modeIcon}>
        <ThemedText style={{ fontSize: 32 }}>{icon}</ThemedText>
      </View>
      <View style={{ flex: 1 }}>
        <ThemedText type="smallBold" style={{ color: primary ? '#fff' : theme.text, fontSize: 18 }}>
          {title}
        </ThemedText>
        <ThemedText type="small" style={{ color: primary ? '#C9CED6' : theme.textSecondary }}>
          {body}
        </ThemedText>
      </View>
      <View style={[styles.shutter, { borderColor: primary ? '#fff' : Brand.ember }]}>
        <View style={[styles.shutterDot, { backgroundColor: Brand.ember }]} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  mode: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.lg,
    minHeight: 104,
  },
  modeIcon: { width: 48, alignItems: 'center' },
  shutter: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterDot: { width: 32, height: 32, borderRadius: 16 },
});
