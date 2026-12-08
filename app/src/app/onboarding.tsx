import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Logo, Notice, Screen, ToggleRow } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { isWeb } from '@/lib/config';

export default function Onboarding() {
  const { me, setupDrive, updateSettings, signOut } = useSession();
  const [aiEnabled, setAiEnabled] = useState(me?.settings.ai_enabled ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onContinue() {
    setBusy(true);
    setError(null);
    try {
      if (!isWeb) await updateSettings({ ai_enabled: aiEnabled });
      await setupDrive();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen style={styles.container}>
      <View style={styles.hero}>
        <Logo size={64} />
        <ThemedText type="subtitle">
          {isWeb ? 'Find your FourScan folder' : 'Set up Google Drive'}
        </ThemedText>
        <ThemedText themeColor="textSecondary">
          Signed in as {me?.email}.{' '}
          {isWeb
            ? 'FourScan Web looks for the FourScan folder that the app created in your Drive.'
            : 'FourScan will create this folder in your Drive:'}
        </ThemedText>
      </View>

      {!isWeb && (
        <>
          <Card>
            <ThemedText type="code">{'My Drive/\n└─ FourScan/\n   ├─ Documents/   PDFs\n   └─ Photos/      JPEG photos'}</ThemedText>
          </Card>
          <Card>
            <ToggleRow
              title="Use AI to name and organise my scans"
              description="Sends only the recognised text of a scan, never the image. FourScan uses it to name, sort and summarise your scans. You can change this later in Settings."
              value={aiEnabled}
              onValueChange={setAiEnabled}
            />
          </Card>
        </>
      )}

      <View style={styles.actions}>
        {error && <Notice tone="error" text={error} />}
        <Button
          title={isWeb ? 'Find my FourScan folder' : 'Create folder and continue'}
          onPress={onContinue}
          busy={busy}
        />
        <Button variant="ghost" title="Use a different account" onPress={signOut} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  container: { maxWidth: 560 },
  hero: { gap: Spacing.two, marginTop: Spacing.four },
  actions: { gap: Spacing.two, marginTop: 'auto' },
});
