import { CameraView } from 'expo-camera';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Card, Notice, Screen } from '@/components/ui';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { isWeb } from '@/lib/config';
import { useTheme } from '@/hooks/use-theme';

type Mode = 'document' | 'photo';

/**
 * Phase 1 scanner: the system document scanner (ML Kit on Android, VisionKit on iOS).
 * It finds the page edges, lets the user adjust the corners and captures several pages.
 * Phase 2 replaces it with FourScan's own live camera pipeline.
 */
export default function Scan() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Mode | null>(null);

  if (isWeb) {
    return (
      <Screen>
        <ThemedText type="subtitle">Scan</ThemedText>
        <Notice text="Scanning is available in the FourScan app on Android and iOS. FourScan Web only lists your scans." />
      </Screen>
    );
  }

  async function start(mode: Mode) {
    setError(null);
    setBusy(mode);
    try {
      const result = await CameraView.scanDocumentAsync({ requestPdf: true, quality: 0.92 });
      if (!result || result.pages.length === 0) return; // cancelled
      router.push({
        pathname: '/review',
        params: { mode, pages: JSON.stringify(result.pages), pdf: result.pdfUri ?? '' },
      });
    } catch (e) {
      setError(`The scanner could not start: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen tabs>
      <ThemedText type="subtitle">Scan</ThemedText>
      <ThemedText themeColor="textSecondary">
        Point the back camera at the page. FourScan finds the edges; you can adjust the corners before
        saving.
      </ThemedText>

      {error && <Notice tone="error" text={error} />}

      <ModeCard
        icon="📄"
        title="Document"
        body="Letters, bills, receipts, forms — one or many pages, saved as one PDF."
        busy={busy === 'document'}
        onPress={() => start('document')}
        primary
      />
      <ModeCard
        icon="🖼"
        title="Printed photo"
        body="Old prints and photographs, each saved as a JPEG image."
        busy={busy === 'photo'}
        onPress={() => start('photo')}
      />

      <Card>
        <ThemedText type="smallBold">Coming next</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Live edge detection with auto-capture, automatic document-or-photo detection, ID card and
          book modes, and searchable PDF/A.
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
