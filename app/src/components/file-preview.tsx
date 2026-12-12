import { Image } from 'expo-image';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { openBrowserAsync } from 'expo-web-browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, PixelRatio, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { fileMediaUrl, type DriveFile } from '@/lib/drive';
import { getAccessToken } from '@/lib/google-auth';
import {
  pdfPageSizes,
  pdfPreviewAvailable,
  renderPdfPage,
  type PdfPageSize,
} from '../../modules/fourscan-pdf';

/** Native: Drive files open in Google Drive's viewer, local files in the system viewer. */
export async function openDriveFile(file: DriveFile) {
  if (file.webViewLink) await openBrowserAsync(file.webViewLink);
}

export async function openLocalFile(uri: string, mimeType: string) {
  const file = new File(uri);
  try {
    await file.preview({ mimeType });
  } catch {
    if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType });
  }
}

/** The modal preview panel exists only on the web; phones open a preview screen instead. */
export function FilePreview(_: { file: DriveFile | null; onClose: () => void }) {
  return null;
}

/** Downloaded scans and rendered pages, in the cache folder the system may clear. */
const PREVIEW_DIR = new Directory(Paths.cache, 'previews');

function isPdf(file: DriveFile) {
  return file.mimeType === 'application/pdf';
}

/** Removes the phone's cached copy and rendered pages of a Drive file (after it is deleted). */
export function forgetCachedFile(fileId: string) {
  try {
    if (!PREVIEW_DIR.exists) return;
    for (const entry of PREVIEW_DIR.list()) {
      if (entry instanceof File && (entry.name.startsWith(`${fileId}.`) || entry.name.startsWith(`${fileId}-`))) {
        entry.delete();
      }
    }
  } catch {
    // Only a cache: the system clears it eventually anyway.
  }
}

/** Downloads a Drive file to the phone's cache (once) and returns its local URI. */
export async function download(file: DriveFile): Promise<string> {
  // Scans are never changed in place, so a copy downloaded earlier is still current.
  const dest = new File(PREVIEW_DIR, `${file.id}.${isPdf(file) ? 'pdf' : 'jpg'}`);
  if (dest.exists && dest.size > 0) return dest.uri;
  PREVIEW_DIR.create({ intermediates: true, idempotent: true });
  const part = new File(PREVIEW_DIR, `${file.id}.part`);
  const token = await getAccessToken();
  await File.downloadFileAsync(fileMediaUrl(file.id), part, {
    headers: { Authorization: `Bearer ${token}` },
    idempotent: true,
  });
  if (dest.exists) dest.delete();
  part.move(dest);
  return dest.uri;
}

/**
 * Downloads a Drive file to the phone's cache and returns its local URI. `file` should be
 * stable between renders (memoised): a new object starts a new download.
 */
export function useDriveFileUrl(file: DriveFile | null) {
  const [state, setState] = useState<{ id: string; url: string | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    download(file).then(
      (url) => !cancelled && setState({ id: file.id, url, error: null }),
      (e: Error) => !cancelled && setState({ id: file.id, url: null, error: e.message }),
    );
    return () => {
      cancelled = true;
    };
  }, [file]);

  const current = file && state?.id === file.id ? state : null;
  return { url: current?.url ?? null, error: current?.error ?? null };
}

/** Web only (the browser's download); phones share from the full-screen viewer. */
export function saveObjectUrl(_url: string, _name: string) {}

/** The scan itself, filling its frame: rendered pages for PDFs, the image for photos. */
export function FileViewer({
  file,
  url,
  error,
}: {
  file: DriveFile;
  url: string | null;
  error: string | null;
}) {
  const mime = isPdf(file) ? 'application/pdf' : 'image/jpeg';
  return (
    <View style={styles.viewer}>
      {error ? (
        <ThemedText style={styles.message}>Could not load this scan from Google Drive. {error}</ThemedText>
      ) : !url ? (
        <ActivityIndicator size="large" color="#fff" style={styles.center} />
      ) : isPdf(file) ? (
        pdfPreviewAvailable ? (
          <PdfPages key={url} uri={url} />
        ) : (
          <ThemedText style={styles.message}>
            Update the FourScan app to preview PDFs here. Tap Full screen to open this one.
          </ThemedText>
        )
      ) : (
        <Pressable style={{ flex: 1 }} onPress={() => openLocalFile(url, mime)} accessibilityLabel="Open full screen">
          <Image source={{ uri: url }} style={{ flex: 1 }} contentFit="contain" accessibilityLabel={file.name} />
        </Pressable>
      )}
      {url && (
        <Pressable
          onPress={() => openLocalFile(url, mime)}
          style={styles.fullScreen}
          accessibilityRole="button"
          accessibilityLabel="Open full screen">
          <ThemedText type="small" style={{ color: '#fff' }}>
            ⤢ Full screen
          </ThemedText>
        </Pressable>
      )}
    </View>
  );
}

/** Every page of a local PDF, rendered one at a time from the first. */
function PdfPages({ uri }: { uri: string }) {
  const [width, setWidth] = useState(0);
  const [sizes, setSizes] = useState<PdfPageSize[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Pages render in order, so page 1 shows first.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    pdfPageSizes(uri).then(setSizes, (e: Error) => setError(e.message));
  }, [uri]);

  const enqueue = useCallback(<T,>(job: () => Promise<T>) => {
    const next = queue.current.then(job, job);
    queue.current = next.catch(() => null);
    return next;
  }, []);

  if (error) return <ThemedText style={styles.message}>{error}</ThemedText>;
  return (
    <ScrollView
      nestedScrollEnabled
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      contentContainerStyle={styles.pages}>
      {!sizes || width === 0 ? (
        <ActivityIndicator size="large" color="#fff" style={{ marginTop: Spacing.six }} />
      ) : (
        sizes.map((size, i) => (
          <PdfPage key={i} uri={uri} index={i} size={size} width={width - Spacing.two * 2} enqueue={enqueue} />
        ))
      )}
    </ScrollView>
  );
}

function PdfPage({
  uri,
  index,
  size,
  width,
  enqueue,
}: {
  uri: string;
  index: number;
  size: PdfPageSize;
  width: number;
  enqueue: <T>(job: () => Promise<T>) => Promise<T>;
}) {
  const [image, setImage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const height = Math.round((width * size.height) / size.width);

  useEffect(() => {
    let cancelled = false;
    const pixels = Math.min(2048, Math.round(width * PixelRatio.get()));
    const base = uri.slice(uri.lastIndexOf('/') + 1).replace(/\.pdf$/i, '');
    const out = new File(PREVIEW_DIR, `${base}-p${index + 1}-${pixels}.jpg`);
    const job = out.exists
      ? Promise.resolve(out.uri)
      : enqueue(() => renderPdfPage(uri, index, pixels, out.uri).then((r) => r.uri));
    job.then(
      (u) => !cancelled && setImage(u),
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, [uri, index, width, enqueue]);

  return (
    <View style={[styles.page, { width, height }]} accessibilityLabel={`Page ${index + 1}`}>
      {image ? (
        <Image source={{ uri: image }} style={{ width, height }} contentFit="contain" />
      ) : failed ? (
        <ThemedText type="small" style={{ color: '#5B6472' }}>
          Page {index + 1} could not be shown.
        </ThemedText>
      ) : (
        <ActivityIndicator color="#5B6472" />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  viewer: { flex: 1, backgroundColor: '#2a2f3b', overflow: 'hidden' },
  center: { flex: 1 },
  message: { color: '#fff', padding: Spacing.four, textAlign: 'center' },
  pages: { padding: Spacing.two, gap: Spacing.two, alignItems: 'center' },
  page: { backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  fullScreen: {
    position: 'absolute',
    top: Spacing.two,
    right: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one + 2,
    borderRadius: Radius.pill,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
});
