import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, View } from 'react-native';

import { useDriveFileUrl } from '@/components/file-preview';
import { ThemedText } from '@/components/themed-text';
import { Button, Notice } from '@/components/ui';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { shareByLink, type DriveFile } from '@/lib/drive';
import { shareFileName } from '@/lib/file-events';
import { getAccessToken } from '@/lib/google-auth';
import type { QueueItem } from '@/lib/upload-queue';

export type ActionTarget =
  | { kind: 'drive'; file: DriveFile; docId?: string }
  | { kind: 'local'; item: QueueItem };

/** FourScan Web only reads scans; deleting is done in the phone app. */
export const canDelete = false;

/** Phones only (the system share sheet); the web opens FileActionsSheet instead. */
export async function shareTarget(_t: ActionTarget) {}

export async function confirmDelete(_t: ActionTarget, _apiToken: string | null) {
  return false;
}

function isMobileBrowser() {
  return typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

/**
 * Share panel for FourScan Web. "Share file…" hands the scan itself to the operating system's
 * share sheet (Windows, macOS, Android, iOS: WhatsApp, Mail, Outlook…) where the browser
 * supports it. Email and WhatsApp Web cannot take attachments from a web page, so those send
 * a Google Drive link, after the user agrees to make the file viewable by link.
 */
export function FileActionsSheet({ target, onClose }: { target: ActionTarget | null; onClose: () => void }) {
  if (!target || target.kind !== 'drive') return null;
  // Keyed by file so each opening starts fresh.
  return <WebShareSheet key={target.file.id} file={target.file} onClose={onClose} />;
}

function WebShareSheet({ file, onClose }: { file: DriveFile; onClose: () => void }) {
  const theme = useTheme();
  const { url } = useDriveFileUrl(file);
  const [shareable, setShareable] = useState<File | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Prepare the file ahead of the click: browsers only open the share sheet straight from a tap.
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    fetch(url)
      .then((r) => r.blob())
      .then((blob) => {
        const f = new File([blob], shareFileName(file.name, file.mimeType), { type: file.mimeType });
        const ok = typeof navigator.canShare === 'function' && navigator.canShare({ files: [f] });
        if (!cancelled && ok) setShareable(f);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [url, file.name, file.mimeType]);

  const shareFile = async () => {
    if (!shareable) return;
    setError(null);
    try {
      await navigator.share({ files: [shareable], title: file.name });
      onClose();
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    }
  };

  const makeLink = async () => {
    setMaking(true);
    setError(null);
    try {
      setLink(await shareByLink(await getAccessToken(), file.id));
    } catch (e) {
      setError(`Could not create a link. ${(e as Error).message}`);
    } finally {
      setMaking(false);
    }
  };

  const subject = file.name;
  const body = link ? `${file.name}\n${link}\n\nShared from FourScan` : '';
  const enc = encodeURIComponent;
  const open = (href: string) => window.open(href, '_blank', 'noopener');

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setError('Could not copy. Select the link above and copy it.');
    }
  };

  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close share panel">
        <Pressable
          onPress={(e) => e.stopPropagation()}
          style={[styles.panel, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <View style={styles.head}>
            <View style={{ flex: 1 }}>
              <ThemedText type="smallBold">Share</ThemedText>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                {file.name}
              </ThemedText>
            </View>
            <Button variant="ghost" title="Close" onPress={onClose} />
          </View>

          <View style={styles.section}>
            <ThemedText type="smallBold">Send the file</ThemedText>
            {shareable ? (
              <Button title="Share file…" onPress={shareFile} />
            ) : url ? (
              <ThemedText type="small" themeColor="textSecondary">
                This browser cannot hand files to other apps. Use a link below, or Download the scan and
                attach it yourself.
              </ThemedText>
            ) : (
              <View style={styles.loading}>
                <ActivityIndicator color={Brand.ember} />
                <ThemedText type="small" themeColor="textSecondary">
                  Getting the scan from Google Drive…
                </ThemedText>
              </View>
            )}
          </View>

          <View style={[styles.section, styles.divider, { borderColor: theme.border }]}>
            <ThemedText type="smallBold">Send a link</ThemedText>
            {!link ? (
              <>
                <ThemedText type="small" themeColor="textSecondary">
                  Email and WhatsApp Web get a Google Drive link to this scan. Creating it lets anyone
                  who has the link view the scan. You can turn this off later in Google Drive (Share →
                  General access → Restricted).
                </ThemedText>
                <Button variant="secondary" title="Create view link" onPress={makeLink} busy={making} />
              </>
            ) : (
              <>
                <ThemedText type="small" selectable style={[styles.link, { backgroundColor: theme.backgroundElement }]}>
                  {link}
                </ThemedText>
                <View style={styles.grid}>
                  <Button
                    variant="secondary"
                    title="Gmail"
                    onPress={() => open(`https://mail.google.com/mail/?view=cm&fs=1&su=${enc(subject)}&body=${enc(body)}`)}
                  />
                  <Button
                    variant="secondary"
                    title="Email app"
                    onPress={() => (window.location.href = `mailto:?subject=${enc(subject)}&body=${enc(body)}`)}
                  />
                  <Button
                    variant="secondary"
                    title={isMobileBrowser() ? 'WhatsApp' : 'WhatsApp Web'}
                    onPress={() =>
                      open(
                        isMobileBrowser()
                          ? `https://wa.me/?text=${enc(body)}`
                          : `https://web.whatsapp.com/send?text=${enc(body)}`,
                      )
                    }
                  />
                  <Button variant="secondary" title={copied ? 'Copied ✓' : 'Copy link'} onPress={copy} />
                </View>
              </>
            )}
          </View>

          {error && <Notice tone="error" text={error} />}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.three,
  },
  panel: {
    width: '100%',
    maxWidth: 460,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.four,
    gap: Spacing.three,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  section: { gap: Spacing.two },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: Spacing.three },
  loading: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  link: { padding: Spacing.two, borderRadius: Radius.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
});
