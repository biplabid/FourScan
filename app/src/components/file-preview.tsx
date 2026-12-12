import { Image } from 'expo-image';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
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

/**
 * Whether a downloaded copy is whole: the expected size when Drive told us one, and a complete
 * PDF ("%PDF-" … "%%EOF") or JPEG (FF D8 … FF D9). A cut-off or half-written copy fails this.
 */
function isComplete(f: File, file: DriveFile): boolean {
  try {
    const size = f.size ?? 0;
    if (size < 8) return false;
    const expected = Number(file.size);
    if (expected > 0 && size !== expected) return false;
    const handle = f.open(FileMode.ReadOnly);
    try {
      handle.offset = 0;
      const head = handle.readBytesSync(5);
      const tailLength = Math.min(size, 1024);
      handle.offset = size - tailLength;
      const tail = handle.readBytesSync(tailLength);
      if (isPdf(file)) {
        const text = (b: Uint8Array) => String.fromCharCode(...b);
        return text(head) === '%PDF-' && text(tail).includes('%%EOF');
      }
      // JPEG: start-of-image marker, and an end-of-image marker near the end.
      if (head[0] !== 0xff || head[1] !== 0xd8) return false;
      for (let i = tail.length - 2; i >= 0; i--) if (tail[i] === 0xff && tail[i + 1] === 0xd9) return true;
      return false;
    } finally {
      handle.close();
    }
  } catch {
    return false;
  }
}

/** Downloads in progress, by Drive file ID, so a second request waits for the first. */
const downloading = new Map<string, Promise<string>>();

/**
 * Downloads a Drive file to the phone's cache (once) and returns its local URI. Concurrent
 * calls for the same file share one download: two downloads writing the same file at once
 * used to leave a corrupt copy that the PDF viewer could not open.
 */
export function download(file: DriveFile): Promise<string> {
  let job = downloading.get(file.id);
  if (!job) {
    job = fetchToCache(file).finally(() => downloading.delete(file.id));
    downloading.set(file.id, job);
  }
  return job;
}

async function fetchToCache(file: DriveFile): Promise<string> {
  // Scans are never changed in place, so a complete copy downloaded earlier is still current.
  const dest = new File(PREVIEW_DIR, `${file.id}.${isPdf(file) ? 'pdf' : 'jpg'}`);
  if (dest.exists) {
    if (isComplete(dest, file)) return dest.uri;
    forgetCachedFile(file.id); // a bad copy from an earlier version of the app, and its pages
  }
  PREVIEW_DIR.create({ intermediates: true, idempotent: true });
  // A temporary name of its own, so nothing else ever writes to this download.
  const part = new File(PREVIEW_DIR, `${file.id}.${Date.now()}.part`);
  let moved = false;
  try {
    const token = await getAccessToken();
    await File.downloadFileAsync(fileMediaUrl(file.id), part, {
      headers: { Authorization: `Bearer ${token}` },
      idempotent: true,
    });
    if ((part.size ?? 0) === 0) {
      throw new Error(
        'This scan is empty in Google Drive, so it cannot be shown. It was saved incorrectly; delete it and scan the document again.',
      );
    }
    if (!isComplete(part, file)) {
      throw new Error('The download from Google Drive was incomplete. Try again.');
    }
    if (dest.exists) dest.delete();
    // move() finishes in the background; the viewer must not open the file before it lands.
    await part.move(dest);
    moved = true;
    return dest.uri;
  } finally {
    if (!moved) {
      try {
        if (part.exists) part.delete();
      } catch {}
    }
  }
}

/**
 * Downloads a Drive file to the phone's cache and returns its local URI. `file` should be
 * stable between renders (memoised): a new object starts a new download. `reload` throws the
 * cached copy away and downloads the file again; `version` counts those reloads.
 */
export function useDriveFileUrl(file: DriveFile | null) {
  const [state, setState] = useState<{ id: string; version: number; url: string | null; error: string | null } | null>(
    null,
  );
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    download(file).then(
      (url) => !cancelled && setState({ id: file.id, version, url, error: null }),
      (e: Error) => !cancelled && setState({ id: file.id, version, url: null, error: e.message }),
    );
    return () => {
      cancelled = true;
    };
  }, [file, version]);

  const reload = useCallback(() => {
    if (!file) return;
    forgetCachedFile(file.id);
    setVersion((v) => v + 1);
  }, [file]);

  // Only the result for this file and this download counts (a reload shows the spinner again).
  const current = file && state?.id === file.id && state.version === version ? state : null;
  return { url: current?.url ?? null, error: current?.error ?? null, version, reload };
}

/** Web only (the browser's download); phones share from the full-screen viewer. */
export function saveObjectUrl(_url: string, _name: string) {}

/** The scan itself, filling its frame: rendered pages for PDFs, the image for photos. */
export function FileViewer({
  file,
  url,
  error,
  version = 0,
  onReload,
}: {
  file: DriveFile;
  url: string | null;
  error: string | null;
  /** From useDriveFileUrl: how often the copy was downloaded again. */
  version?: number;
  /** Throws the cached copy away and downloads the scan again. */
  onReload?: () => void;
}) {
  const mime = isPdf(file) ? 'application/pdf' : 'image/jpeg';
  // A copy that cannot be opened is downloaded again once by itself; after that the user decides.
  const broken = useCallback(() => {
    if (version === 0) onReload?.();
  }, [version, onReload]);
  const retry = onReload && (
    <Pressable onPress={onReload} accessibilityRole="button" style={styles.retry}>
      <ThemedText type="smallBold" style={{ color: '#fff' }}>
        Try again
      </ThemedText>
    </Pressable>
  );
  return (
    <View style={styles.viewer}>
      {error ? (
        <View style={styles.center}>
          <ThemedText style={styles.message}>Could not load this scan from Google Drive. {error}</ThemedText>
          {retry}
        </View>
      ) : !url ? (
        <ActivityIndicator size="large" color="#fff" style={styles.center} />
      ) : isPdf(file) ? (
        pdfPreviewAvailable ? (
          <PdfPages key={`${url}#${version}`} uri={url} onBroken={broken} retry={version > 0 ? retry : null} />
        ) : (
          <ThemedText style={styles.message}>
            Update the FourScan app to preview PDFs here. Tap Full screen to open this one.
          </ThemedText>
        )
      ) : (
        <Pressable style={{ flex: 1 }} onPress={() => openLocalFile(url, mime)} accessibilityLabel="Open full screen">
          <Image
            source={{ uri: url, cacheKey: `${file.id}#${version}` }}
            style={{ flex: 1 }}
            contentFit="contain"
            accessibilityLabel={file.name}
            onError={broken}
          />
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
function PdfPages({
  uri,
  onBroken,
  retry,
}: {
  uri: string;
  /** Called when the file cannot be opened as a PDF. */
  onBroken: () => void;
  /** A "Try again" button, shown with the error. */
  retry: React.ReactNode;
}) {
  const [width, setWidth] = useState(0);
  const [sizes, setSizes] = useState<PdfPageSize[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Pages render in order, so page 1 shows first.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    pdfPageSizes(uri).then(setSizes, (e: Error) => {
      setError(e.message);
      onBroken();
    });
  }, [uri, onBroken]);

  const enqueue = useCallback(<T,>(job: () => Promise<T>) => {
    const next = queue.current.then(job, job);
    queue.current = next.catch(() => null);
    return next;
  }, []);

  if (error) {
    return (
      <View style={styles.center}>
        <ThemedText style={styles.message}>{error}</ThemedText>
        {retry}
      </View>
    );
  }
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
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  retry: {
    marginTop: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.two,
    borderRadius: Radius.pill,
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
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
