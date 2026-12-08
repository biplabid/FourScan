import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { downloadFile, type DriveFile } from '@/lib/drive';
import { getAccessToken } from '@/lib/google-auth';
import { formatBytes, formatDate } from '@/lib/naming';

export async function openDriveFile(file: DriveFile) {
  if (file.webViewLink) window.open(file.webViewLink, '_blank', 'noopener');
}

export async function openLocalFile(_uri: string, _mimeType: string) {}

/** In-page preview: the browser's PDF viewer for PDFs, an <img> for photos. */
export function FilePreview({ file, onClose }: { file: DriveFile | null; onClose: () => void }) {
  // Keyed by file so each preview starts with fresh state.
  return file ? <PreviewModal key={file.id} file={file} onClose={onClose} /> : null;
}

function PreviewModal({ file, onClose }: { file: DriveFile; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    (async () => {
      try {
        const blob = await downloadFile(await getAccessToken(), file.id);
        objectUrl = URL.createObjectURL(blob);
        if (!cancelled) setUrl(objectUrl);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  const isPdf = file.mimeType === 'application/pdf';

  function download() {
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
  }

  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close preview">
        <Pressable style={styles.sheetWrap} onPress={(e) => e.stopPropagation()}>
          <ThemedView style={styles.sheet}>
            <View style={styles.header}>
              <View style={{ flex: 1 }}>
                <ThemedText type="smallBold" numberOfLines={1}>
                  {file.name}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {formatDate(file.createdTime)} · {formatBytes(file.size)}
                </ThemedText>
              </View>
              <Button variant="secondary" title="Download" onPress={download} disabled={!url} />
              <Button variant="secondary" title="Open in Drive" onPress={() => openDriveFile(file)} />
              <Button variant="ghost" title="Close" onPress={onClose} />
            </View>
            <View style={styles.body}>
              {error ? (
                <ThemedText>{error}</ThemedText>
              ) : !url ? (
                <ActivityIndicator size="large" />
              ) : isPdf ? (
                <iframe src={url} title={file.name} style={{ border: 0, width: '100%', height: '100%' }} />
              ) : (
                <img
                  src={url}
                  alt={file.name}
                  style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                />
              )}
            </View>
          </ThemedView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  sheetWrap: { width: '100%', maxWidth: 1100, height: '100%' },
  sheet: { flex: 1, borderRadius: Radius.lg, overflow: 'hidden' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    padding: Spacing.three,
  },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2f3b' },
});
