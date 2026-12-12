import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, View } from 'react-native';

import { FileActionsSheet, type ActionTarget } from '@/components/file-actions';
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

/**
 * Downloads a Drive file into the browser and returns a local object URL for it
 * (freed again when the file changes or the screen closes). `file` should be stable
 * between renders (memoised): a new object starts a new download.
 */
export function useDriveFileUrl(file: DriveFile | null) {
  const [state, setState] = useState<{ id: string; url: string | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!file) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    void (async () => {
      try {
        const blob = await downloadFile(await getAccessToken(), file.id);
        objectUrl = URL.createObjectURL(blob);
        if (!cancelled) setState({ id: file.id, url: objectUrl, error: null });
      } catch (e) {
        if (!cancelled) setState({ id: file.id, url: null, error: (e as Error).message });
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  // Results for an earlier file are never shown for the current one.
  const current = file && state?.id === file.id ? state : null;
  // The browser keeps no copy between visits, so there is nothing to reload (phones only).
  return { url: current?.url ?? null, error: current?.error ?? null, version: 0, reload: () => {} };
}

/** Saves a downloaded file under its own name. */
export function saveObjectUrl(url: string, name: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
}

/** The scan itself, filling its frame: the browser's PDF viewer for PDFs, an <img> for photos. */
export function FileViewer({
  file,
  url,
  error,
}: {
  file: DriveFile;
  url: string | null;
  error: string | null;
  version?: number;
  onReload?: () => void;
}) {
  return (
    <View style={styles.viewer}>
      {error ? (
        <ThemedText style={{ color: '#fff', padding: Spacing.four, textAlign: 'center' }}>
          Could not load this scan from Google Drive. {error}
        </ThemedText>
      ) : !url ? (
        <ActivityIndicator size="large" color="#fff" />
      ) : file.mimeType === 'application/pdf' ? (
        hasPdfViewer() ? (
          <iframe src={url} title={file.name} style={{ border: 0, width: '100%', height: '100%' }} />
        ) : (
          <PdfPages key={url} url={url} />
        )
      ) : (
        <img src={url} alt={file.name} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
      )}
    </View>
  );
}

/**
 * Whether the browser shows PDFs itself (desktop Chrome, Edge, Firefox, Safari). Phone
 * browsers such as Chrome on Android do not: an <iframe> there only shows an "Open" button.
 */
function hasPdfViewer() {
  return typeof navigator !== 'undefined' && navigator.pdfViewerEnabled === true;
}

type PdfJs = {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (src: { url: string }) => { promise: Promise<PdfDocument> };
};
type PdfDocument = {
  numPages: number;
  getPage: (n: number) => Promise<PdfPage>;
  destroy: () => Promise<void>;
};
type PdfPage = {
  getViewport: (o: { scale: number }) => { width: number; height: number };
  render: (o: { canvas: HTMLCanvasElement; viewport: { width: number; height: number } }) => {
    promise: Promise<void>;
  };
};

let pdfJs: Promise<PdfJs> | null = null;

/**
 * PDF.js, served as static files from /pdfjs (copied from pdfjs-dist by scripts/copy-pdfjs.js).
 * Loaded at runtime rather than bundled: it is a modern ES module the app bundler cannot pack.
 */
function loadPdfJs(): Promise<PdfJs> {
  if (!pdfJs) {
    // A real browser import() of a URL; written this way so the bundler leaves it alone.
    const importUrl = new Function('url', 'return import(url)') as (url: string) => Promise<PdfJs>;
    pdfJs = importUrl('/pdfjs/pdf.min.mjs').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
      return lib;
    });
    pdfJs.catch(() => (pdfJs = null)); // allow a retry after a network error
  }
  return pdfJs;
}

/** Every page of a PDF drawn with PDF.js at the frame's width, in a scrolling column. */
function PdfPages({ url }: { url: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let cancelled = false;
    let doc: PdfDocument | null = null;
    void (async () => {
      try {
        const lib = await loadPdfJs();
        doc = await lib.getDocument({ url }).promise;
        const width = Math.max(200, el.clientWidth - 16);
        const ratio = window.devicePixelRatio || 1;
        for (let n = 1; n <= doc.numPages && !cancelled; n++) {
          const page = await doc.getPage(n);
          const scale = width / page.getViewport({ scale: 1 }).width;
          const viewport = page.getViewport({ scale: scale * ratio });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          canvas.style.width = `${width}px`;
          canvas.style.height = `${Math.floor(viewport.height / ratio)}px`;
          canvas.style.background = '#fff';
          canvas.style.boxShadow = '0 1px 4px rgba(0,0,0,0.35)';
          canvas.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`);
          el.appendChild(canvas);
          await page.render({ canvas, viewport }).promise;
          if (n === 1 && !cancelled) setLoading(false);
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      void doc?.destroy();
      el.replaceChildren();
    };
  }, [url]);

  if (error) {
    return (
      <ThemedText style={{ color: '#fff', padding: Spacing.four, textAlign: 'center' }}>
        Could not show this PDF. {error}
      </ThemedText>
    );
  }
  return (
    <View style={{ width: '100%', height: '100%' }}>
      {loading && <ActivityIndicator size="large" color="#fff" style={{ position: 'absolute', top: '45%', alignSelf: 'center' }} />}
      <div
        ref={box}
        style={{
          width: '100%',
          height: '100%',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 8,
          padding: 8,
          boxSizing: 'border-box',
        }}
      />
    </View>
  );
}

/** Pop-up preview, for files the Library lists without a document page. */
export function FilePreview({ file, onClose }: { file: DriveFile | null; onClose: () => void }) {
  // Keyed by file so each preview starts with fresh state.
  return file ? <PreviewModal key={file.id} file={file} onClose={onClose} /> : null;
}

function PreviewModal({ file, onClose }: { file: DriveFile; onClose: () => void }) {
  const { url, error } = useDriveFileUrl(file);
  const [share, setShare] = useState<ActionTarget | null>(null);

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
              <Button variant="secondary" title="Share" onPress={() => setShare({ kind: 'drive', file })} />
              <Button
                variant="secondary"
                title="Download"
                onPress={() => url && saveObjectUrl(url, file.name)}
                disabled={!url}
              />
              <Button variant="secondary" title="Open in Drive" onPress={() => openDriveFile(file)} />
              <Button variant="ghost" title="Close" onPress={onClose} />
            </View>
            <FileViewer file={file} url={url} error={error} />
          </ThemedView>
          <FileActionsSheet target={share} onClose={() => setShare(null)} />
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
  viewer: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2f3b' },
});
