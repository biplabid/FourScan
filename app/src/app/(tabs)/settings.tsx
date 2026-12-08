import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Alert, Platform, StyleSheet, View } from 'react-native';

import { openDriveFile } from '@/components/file-preview';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Notice, Screen, ToggleRow } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { api, type AiUsage } from '@/lib/api';
import { isWeb } from '@/lib/config';
import { driveFolderUrl } from '@/lib/drive';

function confirm(title: string, message: string, action: string): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: action, style: 'destructive', onPress: () => resolve(true) },
    ]),
  );
}

export default function Settings() {
  const { status, me, apiToken, signOut, updateSettings, deleteAccount } = useSession();
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (apiToken) api.aiUsage(apiToken).then(setUsage).catch(() => null);
  }, [apiToken]);

  async function toggle(key: 'wifi_only' | 'ai_enabled', value: boolean) {
    setError(null);
    try {
      await updateSettings({ [key]: value });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function onDelete() {
    const ok = await confirm(
      'Delete your FourScan account?',
      'This deletes your FourScan profile and search index. Your scans stay in your Google Drive.',
      'Delete account',
    );
    if (!ok) return;
    try {
      await deleteAccount();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (status === 'preview') {
    return (
      <Screen tabs>
        <ThemedText type="subtitle">Settings</ThemedText>
        <Notice text="Preview mode (Expo Go). Sign in from a FourScan development build to connect Google Drive." />
        <Button variant="secondary" title="Leave preview" onPress={signOut} />
      </Screen>
    );
  }

  return (
    <Screen tabs={!isWeb}>
      <ThemedText type="subtitle">Settings</ThemedText>

      <Card>
        <View style={styles.account}>
          {me?.avatar ? <Image source={{ uri: me.avatar }} style={styles.avatar} /> : null}
          <View style={{ flex: 1 }}>
            <ThemedText type="smallBold">{me?.name ?? 'Google account'}</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {me?.email}
            </ThemedText>
          </View>
        </View>
        {me?.drive && (
          <Button
            variant="secondary"
            title="Open FourScan folder in Drive"
            onPress={() =>
              openDriveFile({
                id: me.drive!.root_id,
                name: 'FourScan',
                mimeType: 'folder',
                createdTime: '',
                webViewLink: driveFolderUrl(me.drive!.root_id),
              })
            }
          />
        )}
      </Card>

      {!isWeb && me && (
        <Card>
          <ToggleRow
            title="Upload on Wi-Fi only"
            description="On mobile data, new scans wait on the phone until you are on Wi-Fi. You can still upload one batch with Upload now in the Library."
            value={me.settings.wifi_only}
            onValueChange={(v) => toggle('wifi_only', v)}
          />
          <ToggleRow
            title="Use AI to name and organise my scans"
            description="Only the recognised text is sent, never the image. Arrives in a later update."
            value={me.settings.ai_enabled}
            onValueChange={(v) => toggle('ai_enabled', v)}
          />
          {usage && (
            <ThemedText type="small" themeColor="textSecondary">
              AI this month: {usage.analyses_used}/{usage.analyses_limit} analyses ·{' '}
              {usage.chats_used}/{usage.chats_limit} chat messages
            </ThemedText>
          )}
        </Card>
      )}

      {error && <Notice tone="error" text={error} />}

      <View style={{ gap: Spacing.two }}>
        <Button variant="secondary" title="Sign out" onPress={signOut} />
        <Button variant="danger" title="Delete account" onPress={onDelete} />
      </View>

      <ThemedText type="small" themeColor="textSecondary" style={{ textAlign: 'center' }}>
        FourScan 0.1.0 · Phase 1 preview
      </ThemedText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  account: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  avatar: { width: 44, height: 44, borderRadius: 22 },
});
