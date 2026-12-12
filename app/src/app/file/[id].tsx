import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { confirmDelete, shareTarget } from '@/components/file-actions';
import { FileViewer, openDriveFile, useDriveFileUrl } from '@/components/file-preview';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import type { DriveFile } from '@/lib/drive';
import { formatBytes, formatDate } from '@/lib/naming';

type Params = { id: string; name?: string; mimeType?: string; createdTime?: string; size?: string; link?: string };

/**
 * Phones: preview of a Drive file FourScan has no index entry for (so no summary or
 * questions), opened from the Library. The web shows these in a modal instead.
 */
export default function FileScreen() {
  const p = useLocalSearchParams<Params>();
  const theme = useTheme();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { apiToken } = useSession();
  const [busy, setBusy] = useState<'share' | 'delete' | null>(null);

  const file = useMemo<DriveFile>(
    () => ({
      id: p.id,
      name: p.name ?? 'Scan',
      mimeType: p.mimeType ?? 'application/pdf',
      createdTime: p.createdTime ?? '',
      size: p.size || undefined,
      webViewLink: p.link || `https://drive.google.com/file/d/${p.id}/view`,
    }),
    [p.id, p.name, p.mimeType, p.createdTime, p.size, p.link],
  );
  const { url, error, version, reload } = useDriveFileUrl(file);
  const pdf = file.mimeType === 'application/pdf';

  return (
    <ScrollView style={{ backgroundColor: theme.background }} contentContainerStyle={{ paddingBottom: insets.bottom }}>
      <View style={{ height: Math.round(height * 0.6) }}>
        <FileViewer file={file} url={url} error={error} version={version} onReload={reload} />
      </View>
      <View style={styles.details}>
        <View style={{ gap: Spacing.one }}>
          <ThemedText type="subtitle" selectable>
            {file.name}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {pdf ? 'Document' : 'Photo'}
            {file.createdTime ? ` · ${formatDate(file.createdTime)}` : ''}
            {file.size ? ` · ${formatBytes(file.size)}` : ''}
          </ThemedText>
        </View>
        <Button
          title="Share"
          busy={busy === 'share'}
          disabled={!!busy}
          onPress={async () => {
            setBusy('share');
            try {
              await shareTarget({ kind: 'drive', file });
            } catch (e) {
              Alert.alert('Could not share', (e as Error).message);
            } finally {
              setBusy(null);
            }
          }}
        />
        <Button title="Open in Google Drive" variant="secondary" onPress={() => openDriveFile(file)} />
        <Button
          title="Delete"
          variant="danger"
          busy={busy === 'delete'}
          disabled={!!busy}
          onPress={async () => {
            setBusy('delete');
            const deleted = await confirmDelete({ kind: 'drive', file }, apiToken);
            setBusy(null);
            if (deleted) router.back();
          }}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  details: { padding: Spacing.four, gap: Spacing.three },
});
