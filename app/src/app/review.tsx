import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Chip, Notice, Screen } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { defaultScanName, withExtension } from '@/lib/naming';
import { saveScan, uploadScan, type LocalScan, type ScanKind } from '@/lib/scan-store';
import { useTheme } from '@/hooks/use-theme';

export default function Review() {
  const params = useLocalSearchParams<{ mode: string; pages: string; pdf: string }>();
  const { status, me, apiToken, googleToken } = useSession();
  const theme = useTheme();

  const pages = useMemo<string[]>(() => {
    try {
      return JSON.parse(params.pages ?? '[]');
    } catch {
      return [];
    }
  }, [params.pages]);
  const pdfUri = params.pdf || null;

  // Phase 1: the user chooses; Phase 2 adds the on-device document-vs-photo classifier.
  const [kind, setKind] = useState<ScanKind>(params.mode === 'photo' || !pdfUri ? 'jpeg' : 'pdf');
  const [name, setName] = useState(() => defaultScanName(kind));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);

  function choose(next: ScanKind) {
    setKind(next);
    // Keep a user-typed name; swap the default one for the matching default.
    if (name.startsWith('FourScan_')) setName(defaultScanName(next));
  }

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const saved: LocalScan[] = [];
      if (kind === 'pdf' && pdfUri) {
        saved.push(
          await saveScan({ name: withExtension(name, 'pdf'), kind: 'pdf', sourceUri: pdfUri, pages: pages.length }),
        );
      } else {
        for (const [i, uri] of pages.entries()) {
          const pageName = pages.length > 1 ? `${name}_${i + 1}` : name;
          saved.push(
            await saveScan({ name: withExtension(pageName, 'jpeg'), kind: 'jpeg', sourceUri: uri, pages: 1 }),
          );
        }
      }

      if (status === 'signedIn' && me?.drive && apiToken) {
        const ctx = { googleToken: await googleToken(), apiToken, folders: me.drive };
        const results = await Promise.allSettled(saved.map((s) => uploadScan(s, ctx)));
        const failed = results.filter((r) => r.status === 'rejected').length;
        if (failed) {
          setMessage({
            tone: 'error',
            text: `Saved on this phone, but ${failed} upload(s) failed. They will stay in your Library until they upload.`,
          });
          setBusy(false);
          return;
        }
      }
      router.replace('/');
    } catch (e) {
      setMessage({ tone: 'error', text: (e as Error).message });
      setBusy(false);
    }
  }

  return (
    <Screen>
      <ScrollView horizontal contentContainerStyle={styles.pages} showsHorizontalScrollIndicator={false}>
        {pages.map((uri, i) => (
          <View key={uri} style={styles.pageWrap}>
            <Image source={{ uri }} style={styles.page} contentFit="contain" />
            <ThemedText type="small" themeColor="textSecondary">
              Page {i + 1}
            </ThemedText>
          </View>
        ))}
      </ScrollView>

      <ThemedText type="smallBold">Save as</ThemedText>
      <View style={styles.chips}>
        <Chip label="PDF document" selected={kind === 'pdf'} onPress={() => pdfUri && choose('pdf')} />
        <Chip
          label={pages.length > 1 ? `${pages.length} JPEG photos` : 'JPEG photo'}
          selected={kind === 'jpeg'}
          onPress={() => choose('jpeg')}
        />
      </View>

      <ThemedText type="smallBold">Name</ThemedText>
      <TextInput
        value={name}
        onChangeText={setName}
        style={[styles.input, { backgroundColor: theme.backgroundElement, color: theme.text }]}
        accessibilityLabel="File name"
        autoCapitalize="sentences"
      />
      <ThemedText type="small" themeColor="textSecondary">
        Saved to {kind === 'pdf' ? 'FourScan/Documents' : 'FourScan/Photos'} as{' '}
        {withExtension(pages.length > 1 && kind === 'jpeg' ? `${name}_1` : name, kind)}
        {pages.length > 1 && kind === 'jpeg' ? ' …' : ''}
      </ThemedText>

      {status === 'preview' && <Notice text="Preview mode: this scan is kept on the phone only." />}
      {message && <Notice tone={message.tone} text={message.text} />}

      <View style={styles.actions}>
        <Button title="Save" onPress={save} busy={busy} />
        <Button variant="ghost" title="Discard" onPress={() => router.back()} disabled={busy} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  pages: { gap: Spacing.three, paddingVertical: Spacing.two },
  pageWrap: { alignItems: 'center', gap: Spacing.one },
  page: { width: 180, height: 250, borderRadius: Radius.sm, backgroundColor: '#2a2f3b' },
  chips: { flexDirection: 'row', gap: Spacing.two, flexWrap: 'wrap' },
  input: {
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    fontSize: 16,
  },
  actions: { gap: Spacing.two, marginTop: Spacing.three },
});
