import { Image } from 'expo-image';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { IndexedDocument } from '@/lib/api';
import { categoryLabel } from '@/lib/categories';
import { isWeb } from '@/lib/config';
import type { DriveFile } from '@/lib/drive';
import { formatBytes, formatDate } from '@/lib/naming';

/** Library layouts, named as in Windows File Explorer's View menu. */
export type LibraryView = 'largeIcons' | 'tiles' | 'list' | 'details' | 'content';

export const LIBRARY_VIEWS: { key: LibraryView; label: string; icon: string }[] = [
  { key: 'largeIcons', label: 'Large icons', icon: '▦' },
  { key: 'tiles', label: 'Tiles', icon: '▤' },
  { key: 'list', label: 'List', icon: '☰' },
  { key: 'details', label: 'Details', icon: '▥' },
  { key: 'content', label: 'Content', icon: '▭' },
];

export const DEFAULT_LIBRARY_VIEW: LibraryView = 'content';

export function isLibraryView(v: string | null): v is LibraryView {
  return LIBRARY_VIEWS.some((x) => x.key === v);
}

/** "View" button that opens a menu of layouts. */
export function ViewMenu({ value, onChange }: { value: LibraryView; onChange: (v: LibraryView) => void }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const current = LIBRARY_VIEWS.find((v) => v.key === value)!;
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`View: ${current.label}. Change view`}
        style={({ pressed }) => [
          styles.viewButton,
          { backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement },
        ]}>
        <ThemedText type="small">
          {current.icon} View: {current.label} ▾
        </ThemedText>
      </Pressable>
      <Modal transparent visible={open} animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Close menu">
          <View style={[styles.menu, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <ThemedText type="smallBold" style={styles.menuTitle}>
              View
            </ThemedText>
            {LIBRARY_VIEWS.map((v) => {
              const selected = v.key === value;
              return (
                <Pressable
                  key={v.key}
                  accessibilityRole="menuitem"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    onChange(v.key);
                    setOpen(false);
                  }}
                  style={({ pressed }) => [
                    styles.menuItem,
                    { backgroundColor: pressed || selected ? theme.backgroundElement : 'transparent' },
                  ]}>
                  <ThemedText style={styles.menuIcon}>{v.icon}</ThemedText>
                  <ThemedText style={{ flex: 1, fontWeight: selected ? 700 : 400 }}>{v.label}</ThemedText>
                  {selected && <ThemedText style={{ color: Brand.ember }}>✓</ThemedText>}
                </Pressable>
              );
            })}
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

type Item = {
  file: DriveFile;
  pdf: boolean;
  type: string;
  date: string;
  size: string;
};

function describe(file: DriveFile, doc: IndexedDocument | undefined): Item {
  const pdf = file.mimeType === 'application/pdf';
  return {
    file,
    pdf,
    type: doc ? categoryLabel(doc.category) : pdf ? 'Document' : 'Photo',
    date: formatDate(file.createdTime),
    size: file.size ? formatBytes(file.size) : '',
  };
}

/**
 * The Drive files of the Library in the chosen layout. `token` lets the phone load Drive
 * thumbnails (they need a signed-in request); without one, or when Drive has no
 * thumbnail, a document or photo icon is shown.
 */
export function DriveItems({
  files,
  indexed,
  view,
  token,
  onOpen,
  onLongPress,
}: {
  files: DriveFile[];
  indexed: Record<string, IndexedDocument>;
  view: LibraryView;
  token: string | null;
  onOpen: (file: DriveFile) => void;
  /** Long-press for the file's actions (share, delete). */
  onLongPress?: (file: DriveFile) => void;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const items = files.map((f) => describe(f, indexed[f.id]));

  const grid = (minCell: number, render: (item: Item, cell: number) => React.ReactNode) => {
    const columns = Math.max(1, Math.floor((width + Spacing.two) / (minCell + Spacing.two)));
    const cell = Math.floor((width - Spacing.two * (columns - 1)) / columns);
    return <View style={styles.grid}>{width > 0 && items.map((item) => render(item, cell))}</View>;
  };

  let body: React.ReactNode;
  switch (view) {
    case 'largeIcons':
      body = grid(104, (item, cell) => (
        <Cell key={item.file.id} item={item} onOpen={onOpen} onLongPress={onLongPress} style={[styles.iconCell, { width: cell }]}>
          <Thumb file={item.file} token={token} size={cell - Spacing.three} />
          <ThemedText type="small" numberOfLines={2} style={styles.iconName}>
            {item.file.name}
          </ThemedText>
        </Cell>
      ));
      break;
    case 'tiles':
      body = grid(280, (item, cell) => (
        <Cell
          key={item.file.id}
          item={item}
          onOpen={onOpen} onLongPress={onLongPress}
          style={[styles.tile, { width: cell, borderColor: theme.border }]}>
          <Thumb file={item.file} token={token} size={64} />
          <View style={{ flex: 1 }}>
            <ThemedText numberOfLines={2} style={{ fontSize: 15, lineHeight: 20 }}>
              {item.file.name}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
              {item.type}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
              {[item.date, item.size].filter(Boolean).join(' · ')}
            </ThemedText>
          </View>
        </Cell>
      ));
      break;
    case 'list':
      body = grid(isWeb ? 300 : 260, (item, cell) => (
        <Cell key={item.file.id} item={item} onOpen={onOpen} onLongPress={onLongPress} style={[styles.listItem, { width: cell }]}>
          <SmallIcon pdf={item.pdf} />
          <ThemedText numberOfLines={1} style={{ flex: 1, fontSize: 15 }}>
            {item.file.name}
          </ThemedText>
        </Cell>
      ));
      break;
    case 'details': {
      const showType = width >= 520;
      body = (
        <View>
          <View style={[styles.detailsRow, { borderColor: theme.border }]}>
            <ThemedText type="smallBold" style={styles.colName}>
              Name
            </ThemedText>
            {showType && (
              <ThemedText type="smallBold" style={styles.colType}>
                Type
              </ThemedText>
            )}
            <ThemedText type="smallBold" style={styles.colDate}>
              Date
            </ThemedText>
            <ThemedText type="smallBold" style={styles.colSize}>
              Size
            </ThemedText>
          </View>
          {items.map((item) => (
            <Cell key={item.file.id} item={item} onOpen={onOpen} onLongPress={onLongPress} style={[styles.detailsRow, { borderColor: theme.border }]}>
              <View style={[styles.colName, { flexDirection: 'row', gap: Spacing.two, alignItems: 'center' }]}>
                <SmallIcon pdf={item.pdf} />
                <ThemedText type="small" numberOfLines={1} style={{ flex: 1 }}>
                  {item.file.name}
                </ThemedText>
              </View>
              {showType && (
                <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.colType}>
                  {item.type}
                </ThemedText>
              )}
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.colDate}>
                {item.date}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.colSize}>
                {item.size}
              </ThemedText>
            </Cell>
          ))}
        </View>
      );
      break;
    }
    default:
      body = items.map((item) => (
        <Cell key={item.file.id} item={item} onOpen={onOpen} onLongPress={onLongPress} style={[styles.row, { borderColor: theme.border }]}>
          <ThemedText style={styles.rowIcon}>{item.pdf ? '📄' : '🖼'}</ThemedText>
          <View style={{ flex: 1 }}>
            <ThemedText numberOfLines={1}>{item.file.name}</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {`${item.type} · ${item.date}${item.size ? ` · ${item.size}` : ''}`}
            </ThemedText>
          </View>
        </Cell>
      ));
  }

  return <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>{body}</View>;
}

function Cell({
  item,
  onOpen,
  onLongPress,
  style,
  children,
}: {
  item: Item;
  onOpen: (file: DriveFile) => void;
  onLongPress?: (file: DriveFile) => void;
  style: React.ComponentProps<typeof View>['style'];
  children: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={() => onOpen(item.file)}
      onLongPress={onLongPress && (() => onLongPress(item.file))}
      accessibilityRole="button"
      accessibilityLabel={`${item.file.name}, ${item.type}, ${item.date}`}
      accessibilityHint={onLongPress ? 'Long-press to share or delete' : undefined}
      accessibilityActions={onLongPress ? [{ name: 'longpress', label: 'Share or delete' }] : undefined}
      onAccessibilityAction={(e) => e.nativeEvent.actionName === 'longpress' && onLongPress?.(item.file)}
      style={({ pressed }) => [style, pressed && { backgroundColor: theme.backgroundElement }]}>
      {children}
    </Pressable>
  );
}

/** A document or photo icon in a fixed box, so names line up whatever the emoji's width. */
function SmallIcon({ pdf }: { pdf: boolean }) {
  return (
    <View style={styles.smallIconBox}>
      <ThemedText style={styles.smallIcon}>{pdf ? '📄' : '🖼'}</ThemedText>
    </View>
  );
}

/** Drive's thumbnail of the file, or a document/photo icon. */
function Thumb({ file, token, size }: { file: DriveFile; token: string | null; size: number }) {
  const theme = useTheme();
  const [failed, setFailed] = useState(false);
  const pdf = file.mimeType === 'application/pdf';
  // Drive thumbnail links end in "=s220"; ask for one sharp enough for this size.
  const link = file.thumbnailLink?.replace(/=s\d+$/, `=s${Math.min(800, Math.round(size * 2))}`);
  const usable = !!link && !failed && (isWeb || !!token);
  return (
    <View style={[styles.thumb, { width: size, height: size, backgroundColor: theme.backgroundElement }]}>
      {usable ? (
        <Image
          source={{ uri: link, headers: token ? { Authorization: `Bearer ${token}` } : undefined }}
          style={{ width: size, height: size }}
          contentFit={pdf ? 'contain' : 'cover'}
          cachePolicy="memory-disk"
          recyclingKey={file.id}
          onError={() => setFailed(true)}
          accessibilityLabel={file.name}
        />
      ) : (
        <ThemedText style={{ fontSize: Math.max(22, size * 0.42), lineHeight: Math.max(28, size * 0.55) }}>
          {pdf ? '📄' : '🖼'}
        </ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  viewButton: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.one + 2, borderRadius: Radius.pill },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.3)', alignItems: 'flex-end', paddingTop: 96, paddingRight: Spacing.three },
  menu: {
    width: 230,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: Spacing.two,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  menuTitle: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.one },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two + 2 },
  menuIcon: { width: 20, textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  iconCell: { alignItems: 'center', gap: Spacing.one, padding: Spacing.two, borderRadius: Radius.sm },
  iconName: { textAlign: 'center', alignSelf: 'stretch' },
  tile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.two,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: Radius.sm,
  },
  listItem: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.two, paddingHorizontal: Spacing.two, borderRadius: Radius.sm },
  smallIconBox: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  smallIcon: { fontSize: 16, lineHeight: 20 },
  thumb: { borderRadius: Radius.sm, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  detailsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  colName: { flex: 1, minWidth: 0 },
  colType: { width: 120 },
  colDate: { width: 92 },
  colSize: { width: 64, textAlign: 'right' },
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
});
