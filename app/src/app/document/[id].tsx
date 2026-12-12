import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { canDelete, confirmDelete, FileActionsSheet, shareTarget, type ActionTarget } from '@/components/file-actions';
import { FileViewer, openDriveFile, saveObjectUrl, useDriveFileUrl } from '@/components/file-preview';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chip, Notice, Screen } from '@/components/ui';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { api, type AiUsage, type ChatTurn, type IndexedDocument } from '@/lib/api';
import { categoryLabel } from '@/lib/categories';
import { isWeb } from '@/lib/config';
import type { DriveFile } from '@/lib/drive';
import { formatBytes, formatDate } from '@/lib/naming';

type Message = ChatTurn & { pages?: number[]; failed?: boolean };

const SUGGESTIONS = ['What is this document about?', 'What is the total amount?', 'Is there a due date?'];

/** Window width from which the web shows the scan and its details side by side. */
const SPLIT_MIN_WIDTH = 900;
const PANEL_WIDTH = 400;

/**
 * One scan. On a wide web window the scan fills the page with its details in a panel on the
 * right; on phones and narrow windows the scan is on top with its details below.
 */
export default function DocumentScreen() {
  const { id, link } = useLocalSearchParams<{ id: string; link?: string }>();
  const { apiToken, me } = useSession();
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [doc, setDoc] = useState<IndexedDocument | null>(null);
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<'share' | 'delete' | null>(null);
  const [shareSheet, setShareSheet] = useState<ActionTarget | null>(null);

  useEffect(() => {
    if (!apiToken || !id) return;
    api.getDocument(apiToken, id).then(setDoc, (e: Error) => setError(e.message));
    api.aiUsage(apiToken).then(setUsage, () => null);
  }, [apiToken, id]);

  // The scan as a Drive file. Memoised: the viewer downloads it again when it changes.
  const file = useMemo<DriveFile | null>(
    () =>
      doc && {
        id: doc.drive_file_id,
        name: doc.title,
        mimeType: doc.kind === 'pdf' ? 'application/pdf' : 'image/jpeg',
        createdTime: doc.created_at,
        size: doc.size ? String(doc.size) : undefined,
        webViewLink: link || `https://drive.google.com/file/d/${doc.drive_file_id}/view`,
      },
    [doc, link],
  );
  const { url, error: fileError, version, reload } = useDriveFileUrl(file);

  const ask = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q || !apiToken || !doc || asking) return;
      // Earlier turns give the model context for follow-ups; failed ones are left out.
      const history = messages
        .filter((m) => !m.failed)
        .slice(-10)
        .map(({ role, text: t }) => ({ role, text: t }));
      setMessages((m) => [...m, { role: 'user', text: q }]);
      setQuestion('');
      setAsking(true);
      try {
        const res = await api.ask(apiToken, doc.id, { question: q, history });
        setMessages((m) => [...m, { role: 'model', text: res.answer, pages: res.pages }]);
        setUsage((u) => (u ? { ...u, chats_used: u.chats_used + 1 } : u));
      } catch (e) {
        setMessages((m) => [...m, { role: 'model', text: (e as Error).message, failed: true }]);
      } finally {
        setAsking(false);
      }
    },
    [apiToken, doc, asking, messages],
  );

  if (error) {
    return (
      <Screen>
        <Notice tone="error" text={error} />
        <Button variant="secondary" title="Back" onPress={() => router.back()} />
      </Screen>
    );
  }
  if (!doc || !file) {
    return (
      <Screen>
        <ActivityIndicator style={{ margin: Spacing.six }} />
      </Screen>
    );
  }

  const target: ActionTarget = { kind: 'drive', file, docId: doc.id };
  const share = async () => {
    // The web shows its share panel; phones go straight to the system share sheet.
    if (isWeb) return setShareSheet(target);
    setBusy('share');
    try {
      await shareTarget(target);
    } catch (e) {
      Alert.alert('Could not share', (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    setBusy('delete');
    const deleted = await confirmDelete(target, apiToken);
    setBusy(null);
    if (deleted) router.back();
  };

  const aiOn = !!me?.settings.ai_enabled;
  const fields = Object.entries(doc.key_fields ?? {});
  const left = usage ? usage.chats_limit - usage.chats_used : null;
  const canAsk = aiOn && !!doc.has_text && usage?.available !== false && (left === null || left > 0);

  const details = (
    <>
      <View style={{ gap: Spacing.one }}>
        <ThemedText type={isWeb ? 'default' : 'subtitle'} style={isWeb && styles.webTitle} selectable>
          {doc.title}
        </ThemedText>
        <View style={styles.meta}>
          <Chip label={categoryLabel(doc.category)} selected onPress={() => {}} />
          <ThemedText type="small" themeColor="textSecondary">
            {doc.kind === 'pdf' ? `${doc.pages} page${doc.pages === 1 ? '' : 's'}` : 'Photo'} ·{' '}
            {formatDate(doc.created_at)}
            {doc.size ? ` · ${formatBytes(doc.size)}` : ''}
          </ThemedText>
        </View>
      </View>

      <View style={isWeb ? styles.webActions : { gap: Spacing.two }}>
        <Button
          title="Share"
          variant={isWeb ? 'secondary' : 'primary'}
          onPress={share}
          busy={busy === 'share'}
          disabled={!!busy}
        />
        {isWeb && (
          <Button
            title="Download"
            variant="secondary"
            onPress={() => url && saveObjectUrl(url, doc.kind === 'pdf' ? `${doc.title}.pdf` : `${doc.title}.jpeg`)}
            disabled={!url}
          />
        )}
        <Button
          title={isWeb ? 'Open in Drive' : 'Open in Google Drive'}
          variant="secondary"
          onPress={() => openDriveFile(file)}
        />
        {canDelete && (
          <Button title="Delete" variant="danger" onPress={remove} busy={busy === 'delete'} disabled={!!busy} />
        )}
      </View>
      <FileActionsSheet target={shareSheet} onClose={() => setShareSheet(null)} />

      {(doc.summary?.length > 0 || fields.length > 0) && (
        <Card style={{ gap: Spacing.two }}>
          <ThemedText type="smallBold">Summary</ThemedText>
          {doc.summary.map((line, i) => (
            <ThemedText key={i} type="small" selectable>
              • {line}
            </ThemedText>
          ))}
          {fields.map(([label, value]) => (
            <View key={label} style={styles.field}>
              <ThemedText type="small" themeColor="textSecondary" style={{ flex: 1 }}>
                {label}
              </ThemedText>
              <ThemedText type="small" style={{ flex: 1.4, textAlign: 'right' }} selectable>
                {value}
              </ThemedText>
            </View>
          ))}
        </Card>
      )}

      <View style={{ gap: Spacing.two }}>
        <ThemedText type="smallBold">Ask this document</ThemedText>
        {!aiOn ? (
          <Notice text="Turn on AI in Settings to ask questions about new scans." />
        ) : usage?.available === false ? (
          <Notice text="AI is not set up on the FourScan server yet." />
        ) : !doc.has_text ? (
          <Notice text="FourScan has no text for this scan. You can ask about scans saved with AI turned on." />
        ) : (
          <>
            {messages.length === 0 && (
              <View style={styles.suggestions}>
                {SUGGESTIONS.map((s) => (
                  <Chip key={s} label={s} selected={false} onPress={() => ask(s)} />
                ))}
              </View>
            )}
            {messages.map((m, i) => (
              <View
                key={i}
                style={[
                  styles.bubble,
                  m.role === 'user'
                    ? { alignSelf: 'flex-end', backgroundColor: Brand.ember }
                    : { alignSelf: 'flex-start', backgroundColor: theme.backgroundElement },
                ]}>
                <ThemedText
                  type="small"
                  selectable
                  style={{ color: m.role === 'user' ? '#fff' : m.failed ? Brand.danger : theme.text }}>
                  {m.text}
                </ThemedText>
                {!!m.pages?.length && (
                  <ThemedText type="small" themeColor="textSecondary">
                    From page{m.pages.length > 1 ? 's' : ''} {m.pages.join(', ')}
                  </ThemedText>
                )}
              </View>
            ))}
            {asking && <ActivityIndicator style={{ alignSelf: 'flex-start' }} color={Brand.ember} />}
            <View style={styles.askRow}>
              <TextInput
                value={question}
                onChangeText={setQuestion}
                placeholder={canAsk ? 'Ask about this scan…' : 'No questions left this month'}
                placeholderTextColor={theme.textSecondary}
                editable={canAsk && !asking}
                onSubmitEditing={() => ask(question)}
                returnKeyType="send"
                maxLength={500}
                style={[styles.input, { backgroundColor: theme.backgroundElement, color: theme.text }]}
                accessibilityLabel="Question about this document"
              />
              <Button title="Ask" onPress={() => ask(question)} disabled={!canAsk || !question.trim()} busy={asking} />
            </View>
            {usage && (
              <ThemedText type="small" themeColor="textSecondary">
                {left! > 0
                  ? `${left} of ${usage.chats_limit} questions left this month.`
                  : `You have used this month's ${usage.chats_limit} questions. They reset on the 1st.`}{' '}
                {'Answers come only from this scan’s text and can be wrong.'}
              </ThemedText>
            )}
          </>
        )}
      </View>
    </>
  );

  const viewer = <FileViewer file={file} url={url} error={fileError} version={version} onReload={reload} />;

  if (isWeb && width >= SPLIT_MIN_WIDTH) {
    return (
      <View style={[styles.split, { backgroundColor: theme.background }]}>
        <View style={styles.viewerPane}>{viewer}</View>
        <ScrollView
          style={[styles.panel, { borderLeftColor: theme.backgroundElement }]}
          contentContainerStyle={styles.panelContent}
          keyboardShouldPersistTaps="handled">
          {details}
        </ScrollView>
      </View>
    );
  }

  // Phone or narrow window: the scan on top, its details below.
  return (
    <ScrollView
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={{ paddingBottom: insets.bottom }}
      keyboardShouldPersistTaps="handled">
      <View style={{ height: isWeb ? Math.max(420, height * 0.7) : Math.round(height * 0.6) }}>{viewer}</View>
      <View style={styles.panelContent}>{details}</View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  meta: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flexWrap: 'wrap' },
  field: { flexDirection: 'row', gap: Spacing.two, justifyContent: 'space-between' },
  suggestions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  bubble: { maxWidth: '85%', padding: Spacing.three, borderRadius: Radius.md, gap: Spacing.one },
  askRow: { flexDirection: 'row', gap: Spacing.two, alignItems: 'center' },
  input: {
    flex: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    fontSize: 16,
  },
  webTitle: { fontSize: 22, lineHeight: 28, fontWeight: 700 },
  webActions: { flexDirection: 'row', gap: Spacing.two, flexWrap: 'wrap' },
  split: { flex: 1, flexDirection: 'row' },
  viewerPane: { flex: 1 },
  panel: { width: PANEL_WIDTH, flexGrow: 0, flexShrink: 0, borderLeftWidth: 1 },
  panelContent: { padding: Spacing.four, gap: Spacing.three },
});
