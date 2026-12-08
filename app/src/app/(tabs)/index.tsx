import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { FilePreview, openDriveFile, openLocalFile } from '@/components/file-preview';
import { ThemedText } from '@/components/themed-text';
import { Button, Chip, Notice, Screen } from '@/components/ui';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { isWeb } from '@/lib/config';
import { DriveError, listFiles, type DriveFile } from '@/lib/drive';
import { formatBytes, formatDate } from '@/lib/naming';
import { listLocalScans, uploadPending, type LocalScan } from '@/lib/scan-store';
import { useTheme } from '@/hooks/use-theme';

type Kind = 'all' | 'pdf' | 'jpeg';
type Range = 'any' | '7' | '30' | '365';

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
  const { status, me, apiToken, googleToken } = useSession();
  const theme = useTheme();
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [local, setLocal] = useState<LocalScan[]>([]);
  const [nextPage, setNextPage] = useState<string | undefined>();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [range, setRange] = useState<Range>('any');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<DriveFile | null>(null);
  const [syncing, setSyncing] = useState(false);

  const drive = me?.drive;
  const online = status === 'signedIn' && !!drive;

  const load = useCallback(
    async (pageToken?: string) => {
      if (!online || !drive) return;
      setLoading(true);
      setError(null);
      try {
        const token = await googleToken();
        const res = await listFiles(token, {
          folderIds: [drive.docs_id, drive.photos_id],
          search,
          kind,
          since: sinceFor(range),
          pageToken,
        });
        setFiles((prev) => (pageToken ? [...prev, ...res.files] : res.files));
        setNextPage(res.nextPageToken);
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
    [online, drive, googleToken, search, kind, range],
  );

  // Reload when the search or filters change (debounced for typing).
  useEffect(() => {
    const t = setTimeout(() => load(), 350);
    return () => clearTimeout(t);
  }, [load]);

  useFocusEffect(
    useCallback(() => {
      if (!isWeb) listLocalScans().then(setLocal);
    }, []),
  );

  async function syncNow() {
    if (!online || !drive || !apiToken) return;
    setSyncing(true);
    try {
      await uploadPending({ googleToken: await googleToken(), apiToken, folders: drive });
    } finally {
      setLocal(await listLocalScans());
      setSyncing(false);
      load();
    }
  }

  const empty = !loading && files.length === 0 && local.length === 0;

  return (
    <Screen tabs={!isWeb}>
      <ThemedText type="subtitle">Library</ThemedText>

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

      {local.length > 0 && (
        <View style={styles.section}>
          <View style={styles.sectionHead}>
            <ThemedText type="smallBold">On this phone ({local.length})</ThemedText>
            {online && (
              <Button variant="secondary" title="Upload now" onPress={syncNow} busy={syncing} />
            )}
          </View>
          {local.map((s) => (
            <Row
              key={s.id}
              icon={s.kind === 'pdf' ? '📄' : '🖼'}
              title={s.name}
              subtitle={
                s.status === 'failed'
                  ? `Upload failed: ${s.error ?? 'unknown error'}`
                  : s.status === 'uploading'
                    ? 'Uploading…'
                    : 'Waiting to upload'
              }
              warn={s.status === 'failed'}
              onPress={() => openLocalFile(s.uri, s.kind === 'pdf' ? 'application/pdf' : 'image/jpeg')}
            />
          ))}
        </View>
      )}

      {online && (
        <View style={styles.section}>
          {local.length > 0 && <ThemedText type="smallBold">In Google Drive</ThemedText>}
          {files.map((f) => (
            <Row
              key={f.id}
              icon={f.mimeType === 'application/pdf' ? '📄' : '🖼'}
              title={f.name}
              subtitle={`${f.mimeType === 'application/pdf' ? 'Document' : 'Photo'} · ${formatDate(f.createdTime)}${f.size ? ` · ${formatBytes(f.size)}` : ''}`}
              onPress={() => (isWeb ? setPreview(f) : openDriveFile(f))}
            />
          ))}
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
    </Screen>
  );
}

function Row({
  icon,
  title,
  subtitle,
  onPress,
  warn,
}: {
  icon: string;
  title: string;
  subtitle: string;
  onPress: () => void;
  warn?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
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
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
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
  empty: { alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.six },
});
