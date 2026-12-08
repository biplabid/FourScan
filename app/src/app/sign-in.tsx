import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Logo, Notice, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { isExpoGo, isWeb } from '@/lib/config';
import { googleAuthAvailable, googleAuthUnavailableReason } from '@/lib/google-auth';

export default function SignIn() {
  const { signIn, enterPreview } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSignIn() {
    setBusy(true);
    setError(null);
    try {
      await signIn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen style={styles.container}>
      <View style={styles.hero}>
        <Logo size={72} />
        <ThemedText type="subtitle" style={styles.center}>
          Sign in to FourScan
        </ThemedText>
        <ThemedText themeColor="textSecondary" style={styles.center}>
          {isWeb
            ? 'Use the same Google account as the FourScan app on your phone.'
            : 'FourScan saves your scans in a FourScan folder in your Google Drive. It can only see the files it creates.'}
        </ThemedText>
      </View>

      <View style={styles.actions}>
        {error && <Notice tone="error" text={error} />}
        {!googleAuthAvailable && <Notice text={googleAuthUnavailableReason} />}
        <Button
          variant="google"
          title="Continue with Google"
          onPress={onSignIn}
          busy={busy}
          disabled={!googleAuthAvailable}
        />
        {isExpoGo && (
          <Button
            variant="secondary"
            title="Preview without an account"
            onPress={enterPreview}
          />
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  container: { justifyContent: 'space-between', maxWidth: 520 },
  hero: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.three },
  center: { textAlign: 'center' },
  actions: { gap: Spacing.three },
});
