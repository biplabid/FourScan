import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { download, forgetCachedFile, openDriveFile } from '@/components/file-preview';
import { ThemedText } from '@/components/themed-text';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { api } from '@/lib/api';
import { trashFile, type DriveFile } from '@/lib/drive';
import { notifyFileDeleted, shareFileName } from '@/lib/file-events';
import { getAccessToken } from '@/lib/google-auth';
import { removeFromQueue, type QueueItem } from '@/lib/upload-queue';

/** A scan in the Library: one in Google Drive, or one still waiting on the phone. */
export type ActionTarget =
  | { kind: 'drive'; file: DriveFile; /** FourScan's index entry, if it has one. */ docId?: string }
  | { kind: 'local'; item: QueueItem };

/** Phones can delete scans; FourScan Web only reads them. */
export const canDelete = true;

const SHARE_DIR = new Directory(Paths.cache, 'share');

function targetName(t: ActionTarget) {
  return t.kind === 'drive' ? t.file.name : t.item.name;
}

function targetMime(t: ActionTarget) {
  if (t.kind === 'drive') return t.file.mimeType;
  return t.item.kind === 'pdf' ? 'application/pdf' : 'image/jpeg';
}

/**
 * Opens the system share sheet (WhatsApp, Gmail, Messages, Bluetooth…) with the scan itself.
 * Drive files are downloaded first (or taken from the preview cache).
 */
export async function shareTarget(t: ActionTarget) {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this phone.');
  const mimeType = targetMime(t);
  const source = t.kind === 'drive' ? await download(t.file) : t.item.uri;
  // Share a copy under the scan's own name, so the recipient sees "Invoice.pdf", not an ID.
  SHARE_DIR.create({ intermediates: true, idempotent: true });
  const copy = new File(SHARE_DIR, shareFileName(targetName(t), mimeType));
  if (copy.exists) copy.delete();
  await new File(source).copy(copy);
  await Sharing.shareAsync(copy.uri, {
    mimeType,
    dialogTitle: `Share ${targetName(t)}`,
    UTI: mimeType === 'application/pdf' ? 'com.adobe.pdf' : 'public.jpeg',
  });
}

function confirm(title: string, message: string, action: string) {
  return new Promise<boolean>((resolve) =>
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: action, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}

/**
 * Asks, then deletes the scan: Drive files go to the Google Drive bin (restorable for 30 days)
 * and leave FourScan's index; scans not uploaded yet are removed from the phone.
 * Resolves true when the scan was deleted.
 */
export async function confirmDelete(t: ActionTarget, apiToken: string | null): Promise<boolean> {
  const name = targetName(t);
  if (t.kind === 'local') {
    const busy = t.item.status === 'uploading' || t.item.status === 'indexing' || !!t.item.driveFileId;
    if (busy) {
      Alert.alert('Uploading', 'This scan is being saved to Google Drive. Delete it from the Library once it is there.');
      return false;
    }
    if (!(await confirm('Delete scan?', `“${name}” has not been uploaded yet. It will be removed from this phone for good.`, 'Delete'))) {
      return false;
    }
    await removeFromQueue(t.item.id);
    return true;
  }

  if (
    !(await confirm(
      'Delete scan?',
      `“${name}” will move to the bin in your Google Drive, where you can restore it for 30 days.`,
      'Delete',
    ))
  ) {
    return false;
  }
  try {
    await trashFile(await getAccessToken(), t.file.id);
  } catch (e) {
    Alert.alert('Could not delete', (e as Error).message);
    return false;
  }
  // Best effort: the scan is already gone from Drive, so a stale index entry is harmless.
  if (apiToken && t.docId) api.deleteDocument(apiToken, t.docId).catch(() => null);
  forgetCachedFile(t.file.id);
  notifyFileDeleted(t.file.id);
  return true;
}

/** Bottom sheet with a scan's actions, opened by long-pressing it in the Library. */
export function FileActionsSheet({ target, onClose }: { target: ActionTarget | null; onClose: () => void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { apiToken } = useSession();
  const [busy, setBusy] = useState<'share' | 'delete' | null>(null);

  if (!target) return null;

  const share = async () => {
    setBusy('share');
    try {
      await shareTarget(target);
      onClose();
    } catch (e) {
      Alert.alert('Could not share', (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('delete');
    try {
      if (await confirmDelete(target, apiToken)) onClose();
    } finally {
      setBusy(null);
    }
  };

  const rows: { key: string; label: string; icon: string; onPress: () => void; danger?: boolean; busy?: boolean }[] = [
    { key: 'share', label: 'Share…', icon: '↗', onPress: share, busy: busy === 'share' },
  ];
  if (target.kind === 'drive') {
    const file = target.file;
    rows.push({ key: 'open', label: 'Open in Google Drive', icon: '⧉', onPress: () => (onClose(), openDriveFile(file)) });
  }
  rows.push({ key: 'delete', label: 'Delete', icon: '🗑', onPress: remove, danger: true, busy: busy === 'delete' });

  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={busy ? undefined : onClose} accessibilityLabel="Close menu">
        <Pressable
          onPress={(e) => e.stopPropagation()}
          style={[styles.sheet, { backgroundColor: theme.background, paddingBottom: insets.bottom + Spacing.two }]}>
          <ThemedText type="smallBold" numberOfLines={2} style={styles.title}>
            {targetName(target)}
          </ThemedText>
          {rows.map((r) => (
            <Pressable
              key={r.key}
              onPress={r.onPress}
              disabled={!!busy}
              accessibilityRole="button"
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.backgroundElement }]}>
              <ThemedText style={[styles.icon, r.danger && { color: Brand.danger }]}>{r.icon}</ThemedText>
              <ThemedText style={{ flex: 1, color: r.danger ? Brand.danger : theme.text }}>{r.label}</ThemedText>
              {r.busy && <ActivityIndicator color={r.danger ? Brand.danger : Brand.ember} />}
            </Pressable>
          ))}
          <Pressable
            onPress={onClose}
            disabled={!!busy}
            accessibilityRole="button"
            style={({ pressed }) => [styles.row, styles.cancel, { borderColor: theme.border }, pressed && { backgroundColor: theme.backgroundElement }]}>
            <ThemedText style={{ flex: 1, textAlign: 'center' }}>Cancel</ThemedText>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: Radius.lg,
    borderTopRightRadius: Radius.lg,
    paddingTop: Spacing.three,
    paddingHorizontal: Spacing.two,
  },
  title: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.two },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
    borderRadius: Radius.sm,
  },
  icon: { width: 24, textAlign: 'center', fontSize: 18 },
  cancel: { marginTop: Spacing.one, borderTopWidth: StyleSheet.hairlineWidth },
});

