import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chip, Notice, Screen } from '@/components/ui';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { api, ApiError, type Analysis } from '@/lib/api';
import { CATEGORIES, categoryLabel, guessCategory, guessTitle } from '@/lib/categories';
import { CONFIDENT, classifyBatch, type Verdict } from '@/lib/classify';
import { analyzeOnDevice } from '@/lib/on-device-ai';
import { defaultScanName, withExtension } from '@/lib/naming';
import { analysePage, clearWorkFiles, pagesToPdf, pagesToPhotos, type OcrResult } from '@/lib/page-tools';
import { enqueue, runQueue, type ScanKind } from '@/lib/upload-queue';
import { allowAutoOpen } from '@/lib/scan-launch';
import { scanPages } from '@/lib/scanner';

/** ocr: undefined = not analysed yet; null = no text found or OCR unavailable. */
type Page = { id: string; uri: string; rotation: number; verdict?: Verdict; ocr?: OcrResult | null };

let nextId = 0;
const toPages = (uris: string[]): Page[] => uris.map((uri) => ({ id: `p${nextId++}`, uri, rotation: 0 }));

export default function Review() {
  const params = useLocalSearchParams<{ pages: string }>();
  const { status, me, apiToken } = useSession();
  const theme = useTheme();

  const [pages, setPages] = useState<Page[]>(() => {
    try {
      return toPages(JSON.parse(params.pages ?? '[]'));
    } catch {
      return [];
    }
  });
  const [chosen, setChosen] = useState<ScanKind | null>(null); // user override of the detection
  const [customName, setCustomName] = useState<string | null>(null);
  const [createdAt] = useState(() => new Date());
  const [busy, setBusy] = useState<'save' | 'scan' | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [chosenCategory, setChosenCategory] = useState<string | null>(null);
  const [pickCategory, setPickCategory] = useState(false);
  // AI answers, keyed by the scan's text, so an unchanged scan is never analysed twice.
  const [aiResults, setAiResults] = useState<Record<string, { result?: Analysis; error?: string }>>({});

  // Classify each page once, in the background.
  const pending = pages.filter((p) => !p.verdict).map((p) => [p.id, p.uri]);
  const pendingKey = JSON.stringify(pending);
  useEffect(() => {
    const todo = JSON.parse(pendingKey) as [string, string][];
    if (todo.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const [id, uri] of todo) {
        const { verdict, ocr } = await analysePage(uri).catch(() => ({
          verdict: { kind: 'document', confidence: 0, score: 0 } as Verdict,
          ocr: undefined,
        }));
        if (cancelled) return;
        setPages((ps) => ps.map((p) => (p.id === id ? { ...p, verdict, ocr } : p)));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pendingKey]);

  const detecting = pending.length > 0;
  const detected = detecting ? null : classifyBatch(pages.map((p) => p.verdict!));
  const autoKind: ScanKind = detected?.kind === 'photo' ? 'jpeg' : 'pdf';
  const kind = chosen ?? autoKind;
  const unsure = !chosen && detected !== null && detected.confidence < CONFIDENT;

  // ---- Naming and sorting: AI when it is on, otherwise a keyword guess on the phone.
  const pageTexts = pages.map((p) => p.ocr?.text ?? '');
  const allText = pageTexts.join('\n\n');
  // AI needs the user's consent (Settings). On-device AI runs first; the cloud only if needed.
  const aiOn = status === 'signedIn' && !!apiToken && !!me?.settings.ai_enabled;
  const aiKey = JSON.stringify([...pageTexts].sort());
  const wantAi = aiOn && !detecting && kind === 'pdf' && allText.trim().length >= 20;
  const ai = wantAi ? aiResults[aiKey] : undefined;
  const aiWorking = wantAi && !ai;

  useEffect(() => {
    if (!wantAi || aiResults[aiKey] || !apiToken) return;
    let cancelled = false;
    // A short pause, so quick retakes or deletions do not each cost an analysis.
    const timer = setTimeout(async () => {
      let entry: { result?: Analysis; error?: string };
      const local = await analyzeOnDevice(pageTexts).catch(() => null);
      if (local) {
        entry = { result: local };
      } else {
        try {
          entry = { result: await api.analyze(apiToken, { kind: 'pdf', pages: pageTexts }) };
        } catch (e) {
          entry = { error: e instanceof ApiError && e.status === 429 ? e.message : 'unavailable' };
        }
      }
      if (!cancelled) setAiResults((r) => ({ ...r, [aiKey]: entry }));
    }, 700);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // pageTexts is fully described by aiKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantAi, aiKey, apiToken, aiResults]);

  const guessed = guessCategory(allText);
  const suggestion = ai?.result;
  const category = kind === 'jpeg' ? 'photo' : (chosenCategory ?? suggestion?.category ?? guessed);
  const suggestedName =
    kind === 'pdf' ? suggestion?.title || (aiWorking ? null : guessTitle(allText, guessed, createdAt)) : null;
  const name = customName ?? suggestedName ?? defaultScanName(kind, createdAt);

  function rotate(id: string) {
    setPages((ps) => ps.map((p) => (p.id === id ? { ...p, rotation: (p.rotation + 90) % 360 } : p)));
  }
  function move(index: number, by: -1 | 1) {
    setPages((ps) => {
      const next = [...ps];
      const [page] = next.splice(index, 1);
      next.splice(index + by, 0, page);
      return next;
    });
  }
  function remove(id: string) {
    setPages((ps) => ps.filter((p) => p.id !== id));
  }

  /** Adds pages at the end, or replaces one page (retake) with whatever was scanned. */
  async function scanMore(replaceId?: string) {
    setMessage(null);
    setBusy('scan');
    try {
      const uris = await scanPages();
      if (!uris) return;
      const added = toPages(uris);
      setPages((ps) => {
        if (!replaceId) return [...ps, ...added];
        const i = ps.findIndex((p) => p.id === replaceId);
        return [...ps.slice(0, i), ...added, ...ps.slice(i + 1)];
      });
    } catch (e) {
      setMessage({ tone: 'error', text: `The scanner could not start: ${(e as Error).message}` });
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy('save');
    setMessage(null);
    try {
      if (kind === 'pdf') {
        const fileName = withExtension(name, 'pdf');
        const pdf = await pagesToPdf(
          pages,
          fileName.replace(/\.pdf$/i, ''),
          (done, total) =>
            setProgress(done < total ? `Making a searchable PDF… page ${done + 1} of ${total}` : 'Saving…'),
          category === 'other' ? undefined : [categoryLabel(category)],
        );
        await enqueue({
          name: fileName,
          kind: 'pdf',
          sourceUri: pdf.uri,
          pages: pages.length,
          meta: {
            category,
            summary: suggestion?.summary,
            keyFields: suggestion?.key_fields,
            // The text goes to FourScan only for people who turned AI on.
            pageTexts: aiOn && pdf.searchable ? pdf.pageTexts : undefined,
          },
        });
      } else {
        setProgress('Saving…');
        const photos = await pagesToPhotos(pages);
        for (const [i, uri] of photos.entries()) {
          const pageName = photos.length > 1 ? `${name}_${i + 1}` : name;
          await enqueue({
            name: withExtension(pageName, 'jpeg'),
            kind: 'jpeg',
            sourceUri: uri,
            pages: 1,
            meta: { category: 'photo' },
          });
        }
      }
      clearWorkFiles();
      // Safe on the phone now; the queue uploads in the background (Library shows progress).
      void runQueue();
      allowAutoOpen();
      router.replace('/');
    } catch (e) {
      setMessage({ tone: 'error', text: (e as Error).message });
      setProgress(null);
      setBusy(null);
    }
  }

  const detectionText = detecting
    ? 'Detecting whether this is a document or a photo…'
    : chosen
      ? 'Your choice'
      : detected?.kind === 'photo'
        ? 'Detected: printed photo'
        : 'Detected: document';

  return (
    <Screen>
      <ScrollView horizontal contentContainerStyle={styles.pages} showsHorizontalScrollIndicator={false}>
        {pages.map((page, i) => (
          <View key={page.id} style={styles.pageWrap}>
            <View style={[styles.thumb, { backgroundColor: theme.backgroundElement }]}>
              <Image
                source={{ uri: page.uri }}
                style={[styles.thumbImage, { transform: [{ rotate: `${page.rotation}deg` }] }]}
                contentFit="contain"
                accessibilityLabel={`Page ${i + 1}`}
              />
              <View style={styles.badge}>
                <ThemedText type="small" style={styles.badgeText}>
                  {i + 1}
                </ThemedText>
              </View>
            </View>
            <View style={styles.tools}>
              <Tool label="↻" a11y={`Rotate page ${i + 1}`} onPress={() => rotate(page.id)} />
              <Tool label="←" a11y={`Move page ${i + 1} left`} onPress={() => move(i, -1)} disabled={i === 0} />
              <Tool
                label="→"
                a11y={`Move page ${i + 1} right`}
                onPress={() => move(i, 1)}
                disabled={i === pages.length - 1}
              />
              <Tool label="✕" a11y={`Delete page ${i + 1}`} onPress={() => remove(page.id)} danger />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Retake page ${i + 1}`}
              onPress={() => scanMore(page.id)}
              disabled={busy !== null}>
              <ThemedText type="small" style={{ color: Brand.ember }}>
                Retake
              </ThemedText>
            </Pressable>
          </View>
        ))}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add pages"
          onPress={() => scanMore()}
          disabled={busy !== null}
          style={[styles.thumb, styles.addPage, { borderColor: theme.border }]}>
          {busy === 'scan' ? (
            <ActivityIndicator color={Brand.ember} />
          ) : (
            <>
              <ThemedText style={{ fontSize: 32, color: Brand.ember }}>＋</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Add pages
              </ThemedText>
            </>
          )}
        </Pressable>
      </ScrollView>

      {pages.length === 0 ? (
        <Notice text="All pages were removed. Add pages, or discard this scan." />
      ) : (
        <>
          <View style={styles.row}>
            <ThemedText type="smallBold">Save as</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {detectionText}
            </ThemedText>
          </View>
          <View style={styles.chips}>
            <Chip label="PDF document" selected={kind === 'pdf'} onPress={() => setChosen('pdf')} />
            <Chip
              label={pages.length > 1 ? `${pages.length} JPEG photos` : 'JPEG photo'}
              selected={kind === 'jpeg'}
              onPress={() => setChosen('jpeg')}
            />
          </View>
          {unsure && (
            <Notice
              text={
                detected?.mixed
                  ? 'Some pages look like photos and some like documents. Check the choice above.'
                  : 'FourScan is not sure about this one. Check the choice above.'
              }
            />
          )}

          <View style={styles.row}>
            <ThemedText type="smallBold">Name</ThemedText>
            {kind === 'pdf' && customName === null && (
              <ThemedText type="small" themeColor="textSecondary">
                {aiWorking
                  ? 'FourScan AI is reading this scan…'
                  : suggestion
                    ? suggestion.provider === 'on-device'
                      ? 'Suggested by on-device AI'
                      : 'Suggested by AI'
                    : suggestedName
                      ? 'Suggested from the text'
                      : ''}
              </ThemedText>
            )}
          </View>
          <TextInput
            value={name}
            onChangeText={setCustomName}
            style={[styles.input, { backgroundColor: theme.backgroundElement, color: theme.text }]}
            accessibilityLabel="File name"
            autoCapitalize="sentences"
          />
          <ThemedText type="small" themeColor="textSecondary">
            Saved to {kind === 'pdf' ? 'FourScan/Documents' : 'FourScan/Photos'} as{' '}
            {withExtension(pages.length > 1 && kind === 'jpeg' ? `${name}_1` : name, kind)}
            {pages.length > 1 && kind === 'jpeg' ? ' …' : ''}
          </ThemedText>
          {ai?.error && ai.error !== 'unavailable' && <Notice text={ai.error} />}

          {kind === 'pdf' && (
            <>
              <View style={styles.row}>
                <ThemedText type="smallBold">Category</ThemedText>
                <Pressable accessibilityRole="button" onPress={() => setPickCategory((v) => !v)} hitSlop={8}>
                  <ThemedText type="small" style={{ color: Brand.ember }}>
                    {pickCategory ? 'Done' : 'Change'}
                  </ThemedText>
                </Pressable>
              </View>
              <View style={styles.chips}>
                {pickCategory ? (
                  CATEGORIES.map((c) => (
                    <Chip
                      key={c}
                      label={categoryLabel(c)}
                      selected={category === c}
                      onPress={() => {
                        setChosenCategory(c);
                        setPickCategory(false);
                      }}
                    />
                  ))
                ) : (
                  <Chip label={categoryLabel(category)} selected onPress={() => setPickCategory(true)} />
                )}
              </View>
            </>
          )}

          {kind === 'pdf' && suggestion && (suggestion.summary.length > 0 || Object.keys(suggestion.key_fields).length > 0) && (
            <Card style={{ gap: Spacing.two }}>
              <ThemedText type="smallBold">AI summary</ThemedText>
              {suggestion.summary.map((line, i) => (
                <ThemedText key={i} type="small">
                  • {line}
                </ThemedText>
              ))}
              {Object.entries(suggestion.key_fields).map(([label, value]) => (
                <View key={label} style={styles.field}>
                  <ThemedText type="small" themeColor="textSecondary" style={{ flex: 1 }}>
                    {label}
                  </ThemedText>
                  <ThemedText type="small" style={{ flex: 1.4, textAlign: 'right' }} selectable>
                    {value}
                  </ThemedText>
                </View>
              ))}
              <ThemedText type="small" themeColor="textSecondary">
                AI can be wrong. Check important details against the scan.
              </ThemedText>
            </Card>
          )}
        </>
      )}

      {status === 'preview' && <Notice text="Preview mode: this scan is kept on the phone only." />}
      {progress && (
        <ThemedText type="small" themeColor="textSecondary">
          {progress}
        </ThemedText>
      )}
      {message && <Notice tone={message.tone} text={message.text} />}

      <View style={styles.actions}>
        <Button
          title="Save"
          onPress={save}
          busy={busy === 'save'}
          disabled={pages.length === 0 || detecting || busy === 'scan'}
        />
        <Button variant="ghost" title="Discard" onPress={() => router.back()} disabled={busy === 'save'} />
      </View>
    </Screen>
  );
}

function Tool({
  label,
  a11y,
  onPress,
  disabled,
  danger,
}: {
  label: string;
  a11y: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y}
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      style={({ pressed }) => [
        styles.tool,
        { backgroundColor: theme.backgroundElement, opacity: disabled ? 0.35 : pressed ? 0.7 : 1 },
      ]}>
      <ThemedText style={{ color: danger ? Brand.danger : theme.text, fontSize: 16 }}>{label}</ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pages: { gap: Spacing.three, paddingVertical: Spacing.two, alignItems: 'flex-start' },
  pageWrap: { alignItems: 'center', gap: Spacing.two },
  thumb: {
    width: 170,
    height: 170,
    borderRadius: Radius.sm,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbImage: { width: 160, height: 160 },
  badge: {
    position: 'absolute',
    top: 6,
    left: 6,
    minWidth: 24,
    paddingHorizontal: 6,
    borderRadius: 12,
    backgroundColor: Brand.ink,
    alignItems: 'center',
  },
  badgeText: { color: '#fff' },
  tools: { flexDirection: 'row', gap: Spacing.one },
  tool: { width: 38, height: 34, borderRadius: Radius.sm, alignItems: 'center', justifyContent: 'center' },
  addPage: { borderWidth: 2, borderStyle: 'dashed', gap: Spacing.one },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: Spacing.two },
  chips: { flexDirection: 'row', gap: Spacing.two, flexWrap: 'wrap' },
  field: { flexDirection: 'row', gap: Spacing.two, justifyContent: 'space-between' },
  input: {
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    fontSize: 16,
  },
  actions: { gap: Spacing.two, marginTop: Spacing.three },
});
