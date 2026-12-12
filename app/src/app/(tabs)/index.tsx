import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { FileActionsSheet, type ActionTarget } from '@/components/file-actions';
import { FilePreview, openLocalFile } from '@/components/file-preview';
import {
  DEFAULT_LIBRARY_VIEW,
  DriveItems,
  isLibraryView,
  ViewMenu,
  type LibraryView,
} from '@/components/library-items';
import { ThemedText } from '@/components/themed-text';
import { Button, Chip, Notice, Screen } from '@/components/ui';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { api, type IndexedDocument } from '@/lib/api';
import { isWeb } from '@/lib/config';
import { DriveError, listFiles, type DriveFile } from '@/lib/drive';
import { onFileDeleted } from '@/lib/file-events';
import { formatBytes } from '@/lib/naming';
import { storage } from '@/lib/storage';
import { runQueue, type QueueBlock, type QueueItem } from '@/lib/upload-queue';
import { useTheme } from '@/hooks/use-theme';
import { useUploadQueue } from '@/hooks/use-upload-queue';

type Kind = 'all' | 'pdf' | 'jpeg';
type Range = 'any' | '7' | '30' | '365';

const VIEW_KEY = 'fourscan.libraryView';

const RANGES: { key: Range; label: string }[] = [
  { key: 'any', label: 'Any time' },
  { key: '7', label: '7 days' },
  { key: '30', label: '30 days' },
  { key: '365', label: 'This year' },
];

function sinceFor(range: Range) {
  if (range === 'any') return null;
  const d = new Date();
  if (range === '365') return new Date(d.getFullYear(), 0, 1);
  d.setDate(d.getDate() - Number(range));
  return d;
}

export default function Library() {
  const { status, me, googleToken, apiToken } = useSession();
  const theme = useTheme();
  const [files, setFiles] = useState<DriveFile[]>([]);
  const queue = useUploadQueue();
  const local = queue.items;
  const [nextPage, setNextPage] = useState<string | undefined>();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [range, setRange] = useState<Range>('any');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<DriveFile | null>(null);
  // FourScan's index entries (category, summary, AI text) for the Drive files shown.
  const [indexed, setIndexed] = useState<Record<string, IndexedDocument>>({});
  const [view, setView] = useState<LibraryView>(DEFAULT_LIBRARY_VIEW);
  // Google token for loading Drive thumbnails on the phone (refreshed with each listing).
  const [thumbToken, setThumbToken] = useState<string | null>(null);
  // The scan whose actions (share, delete) are open.
  const [actions, setActions] = useState<ActionTarget | null>(null);

  // Drop deleted scans from the list, wherever they were deleted from.
  useEffect(() => onFileDeleted((id) => setFiles((prev) => prev.filter((f) => f.id !== id))), []);

  useEffect(() => {
    storage.get(VIEW_KEY).then(
      (v) => isLibraryView(v) && setView(v),
      () => null,
    );
  }, []);

  const changeView = (v: LibraryView) => {
    setView(v);
    storage.set(VIEW_KEY, v).catch(() => null);
  };

  const drive = me?.drive;
  const online = status === 'signedIn' && !!drive;

  const load = useCallback(
    async (pageToken?: string) => {
      if (!online || !drive) return;
      setLoading(true);
      setError(null);
      try {
        const token = await googleToken();
        setThumbToken(token);
        const res = await listFiles(token, {
          folderIds: [drive.docs_id, drive.photos_id],
          search,
          kind,
          since: sinceFor(range),
          pageToken,
        });
        setFiles((prev) => (pageToken ? [...prev, ...res.files] : res.files));
        setNextPage(res.nextPageToken);
        if (apiToken && res.files.length) {
          // Best effort: without the FourScan server the list still works, just plainer.
          api
            .documentsFor(apiToken, res.files.map((f) => f.id))
            .then((docs) =>
              setIndexed((prev) => ({
                ...(pageToken ? prev : {}),
                ...Object.fromEntries(docs.map((d) => [d.drive_file_id, d])),
              })),
            )
            .catch(() => null);
        }
      } catch (e) {
        setError(
          e instanceof DriveError && e.status === 401
            ? 'Your Google session expired. Use "Reconnect" to sign in to Google again.'
            : (e as Error).message,
        );
      } finally {
        setLoading(false);
      }
    },
    [online, drive, googleToken, apiToken, search, kind, range],
  );

  // Reload when the search or filters change (debounced for typing).
  useEffect(() => {
    const t = setTimeout(() => load(), 350);
    return () => clearTimeout(t);
  }, [load]);

  // When uploads finish, refresh the Drive list so the new files appear.
  const pendingCount = local.length;
  const previousCount = useRef(pendingCount);
  useEffect(() => {
    if (pendingCount < previousCount.current) void load();
    previousCount.current = pendingCount;
  }, [pendingCount, load]);

  const empty = !loading && files.length === 0 && local.length === 0;

  return (
    <Screen tabs={!isWeb}>
      <View style={styles.header}>
        <ThemedText type="subtitle">Library</ThemedText>
        {online && <ViewMenu value={view} onChange={changeView} />}
      </View>

      {status === 'preview' && (
        <Notice text="Preview mode: scans stay on this phone. Sign in with a development build to save them to Google Drive." />
      )}

      {online && (
        <>
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search names and text in your scans…"
            placeholderTextColor={theme.textSecondary}
            style={[styles.search, { backgroundColor: theme.backgroundElement, color: theme.text }]}
            accessibilityLabel="Search documents"
          />
          <View style={styles.chips}>
            <Chip label="All" selected={kind === 'all'} onPress={() => setKind('all')} />
            <Chip label="PDF" selected={kind === 'pdf'} onPress={() => setKind('pdf')} />
            <Chip label="JPEG" selected={kind === 'jpeg'} onPress={() => setKind('jpeg')} />
            <View style={styles.divider} />
            {RANGES.map((r) => (
              <Chip key={r.key} label={r.label} selected={range === r.key} onPress={() => setRange(r.key)} />
            ))}
          </View>
        </>
      )}

      {error && (
        <View style={{ gap: Spacing.two }}>
          <Notice tone="error" text={error} />
          <Button variant="secondary" title="Reconnect" onPress={() => load()} />
        </View>
      )}

      {!isWeb && (files.length > 0 || local.length > 0) && (
        <ThemedText type="small" themeColor="textSecondary">
          Long-press a scan to share or delete it.
        </ThemedText>
      )}

      {local.length > 0 && (
        <View style={styles.section}>
          <View style={styles.sectionHead}>
            <ThemedText type="smallBold">On this phone ({local.length})</ThemedText>
            {online && (
              <Button
                variant="secondary"
                title="Upload now"
                onPress={() => runQueue({ force: true })}
                busy={queue.running}
              />
            )}
          </View>
          {online && queue.blockedBy === 'wifi' && (
            <Notice text="Waiting for Wi-Fi (Settings → Upload on Wi-Fi only). Tap Upload now to use mobile data this time." />
          )}
          {online && queue.blockedBy === 'offline' && (
            <Notice text="You are offline. Scans are safe on this phone and upload when you are back online." />
          )}
          {local.map((s) => (
            <Row
              key={s.id}
              icon={s.kind === 'pdf' ? '📄' : '🖼'}
              title={s.name}
              subtitle={queueLabel(s, online ? queue.blockedBy : 'signedOut')}
              warn={s.status === 'retrying' && !s.driveFileId}
              progress={s.status === 'uploading' && s.size ? s.bytesSent / s.size : undefined}
              onPress={() => openLocalFile(s.uri, s.kind === 'pdf' ? 'application/pdf' : 'image/jpeg')}
              onLongPress={() => setActions({ kind: 'local', item: s })}
            />
          ))}
        </View>
      )}

      {online && (
        <View style={styles.section}>
          {local.length > 0 && <ThemedText type="smallBold">In Google Drive</ThemedText>}
          <DriveItems
            files={files}
            indexed={indexed}
            view={view}
            token={thumbToken}
            onLongPress={(f) => setActions({ kind: 'drive', file: f, docId: indexed[f.id]?.id })}
            onOpen={(f) => {
              const doc = indexed[f.id];
              if (doc) {
                router.push({ pathname: '/document/[id]', params: { id: doc.id, link: f.webViewLink ?? '' } });
              } else if (isWeb) {
                setPreview(f);
              } else {
                router.push({
                  pathname: '/file/[id]',
                  params: {
                    id: f.id,
                    name: f.name,
                    mimeType: f.mimeType,
                    createdTime: f.createdTime,
                    size: f.size ?? '',
                    link: f.webViewLink ?? '',
                  },
                });
              }
            }}
          />
          {loading && <ActivityIndicator style={{ margin: Spacing.four }} />}
          {nextPage && !loading && (
            <Button variant="secondary" title="Load more" onPress={() => load(nextPage)} />
          )}
        </View>
      )}

      {empty && (
        <View style={styles.empty}>
          <ThemedText style={{ fontSize: 40 }}>🗂</ThemedText>
          <ThemedText type="smallBold">
            {search || kind !== 'all' || range !== 'any' ? 'Nothing matches these filters' : 'No scans yet'}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary" style={{ textAlign: 'center' }}>
            {isWeb
              ? 'Scans you make with the FourScan app appear here.'
              : 'Tap Scan to capture your first document or photo.'}
          </ThemedText>
        </View>
      )}

      <FilePreview file={preview} onClose={() => setPreview(null)} />
      <FileActionsSheet target={actions} onClose={() => setActions(null)} />
    </Screen>
  );
}

function queueLabel(item: QueueItem, block: QueueBlock): string {
  const size = item.size ? ` · ${formatBytes(item.size)}` : '';
  switch (item.status) {
    case 'uploading':
      return `Uploading ${item.size ? Math.floor((item.bytesSent / item.size) * 100) : 0}%${size}`;
    case 'indexing':
      return 'In Google Drive · finishing…';
    case 'retrying': {
      const mins = Math.max(1, Math.round((item.nextAttemptAt - Date.now()) / 60000));
      // Already safe in Drive: only the FourScan server's index is behind. Not an error for the user.
      if (item.driveFileId) return `In Google Drive · will finish syncing when the FourScan server is reachable (next try in about ${mins} min).`;
      return `${item.error ?? 'Upload failed'} Retrying in about ${mins} min.`;
    }
    default:
      if (block === 'signedOut') return `Kept on this phone${size}`;
      if (block === 'wifi') return `Waiting for Wi-Fi${size}`;
      if (block === 'offline') return `Waiting for a connection${size}`;
      return `Waiting to upload${size}`;
  }
}

function Row({
  icon,
  title,
  subtitle,
  onPress,
  onLongPress,
  warn,
  progress,
}: {
  icon: string;
  title: string;
  subtitle: string;
  onPress: () => void;
  onLongPress?: () => void;
  warn?: boolean;
  /** 0–1: shows a progress bar under the row. */
  progress?: number;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityHint={onLongPress ? 'Long-press to share or delete' : undefined}
      style={({ pressed }) => [
        styles.row,
        { borderColor: theme.border, backgroundColor: pressed ? theme.backgroundElement : 'transparent' },
      ]}>
      <ThemedText style={styles.rowIcon}>{icon}</ThemedText>
      <View style={{ flex: 1 }}>
        <ThemedText numberOfLines={1}>{title}</ThemedText>
        <ThemedText type="small" style={{ color: warn ? Brand.danger : theme.textSecondary }}>
          {subtitle}
        </ThemedText>
        {progress !== undefined && (
          <View
            style={[styles.bar, { backgroundColor: theme.backgroundElement }]}
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}>
            <View style={[styles.barFill, { width: `${Math.round(progress * 100)}%` }]} />
          </View>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  search: {
    borderRadius: Radius.pill,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    fontSize: 16,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, alignItems: 'center' },
  divider: { width: 1, height: 20, backgroundColor: '#C9CED6', marginHorizontal: Spacing.one },
  section: { gap: Spacing.one },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + 2,
    paddingHorizontal: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderRadius: Radius.sm,
  },
  rowIcon: { fontSize: 24 },
  bar: { height: 4, borderRadius: 2, marginTop: 4, overflow: 'hidden' },
  barFill: { height: 4, backgroundColor: Brand.ember },
  empty: { alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.six },
});
