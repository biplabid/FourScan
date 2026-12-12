/**
 * Offline-first upload queue (architecture §9).
 *
 * Every scan is copied into the app's documents folder and recorded in SQLite before anything
 * else happens, so it survives crashes, restarts and days without signal. A single worker then
 * uploads to Drive with resumable, chunked uploads (an interrupted upload continues where it
 * stopped), indexes the file with the FourScan API, and only then deletes the local copy.
 * Failures retry with exponential backoff. "Wi-Fi only" holds uploads on mobile data.
 */
import { fetch as expoFetch } from 'expo/fetch';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Network from 'expo-network';
import * as SQLite from 'expo-sqlite';

import { api } from './api';
import { DRIVE_APP_KEY } from './config';
import { DriveError, type DriveFile, type DriveFolders, startResumableUpload } from './drive';

export type ScanKind = 'pdf' | 'jpeg';

export type QueueStatus = 'queued' | 'uploading' | 'indexing' | 'retrying';

export type QueueItem = {
  id: string;
  name: string;
  kind: ScanKind;
  uri: string;
  pages: number;
  size: number;
  createdAt: string;
  status: QueueStatus;
  bytesSent: number;
  attempts: number;
  nextAttemptAt: number;
  error: string | null;
  driveFileId: string | null;
};

/** Why the queue is not uploading right now, if it is not. */
export type QueueBlock = 'offline' | 'wifi' | 'signedOut' | null;

export type QueueState = { items: QueueItem[]; running: boolean; blockedBy: QueueBlock };

export type UploadContext = {
  googleToken: () => Promise<string>;
  apiToken: string;
  folders: DriveFolders;
  wifiOnly: boolean;
};

/** Multiple of 256 KiB, as Drive requires for every chunk except the last. */
const CHUNK = 32 * 256 * 1024;
/** Drive keeps a resumable session for a week; start a new one well before that. */
const SESSION_MAX_AGE = 5 * 24 * 3600 * 1000;
const RETRY_BASE = 30_000;
const RETRY_MAX = 30 * 60_000;

const dir = new Directory(Paths.document, 'scans');
const legacyIndex = new File(Paths.document, 'scans.json');

// ---------------------------------------------------------------------------------------------
// Database

type Row = {
  id: string;
  name: string;
  kind: ScanKind;
  uri: string;
  pages: number;
  size: number;
  created_at: string;
  status: QueueStatus;
  bytes_sent: number;
  attempts: number;
  next_attempt_at: number;
  error: string | null;
  drive_file_id: string | null;
  session_uri: string | null;
  session_started_at: number | null;
  sha256: string | null;
  meta: string | null;
};

/** What FourScan knows about a scan's content, sent to the index after upload. */
export type ScanMeta = {
  category?: string;
  summary?: string[];
  keyFields?: Record<string, string>;
  /** Recognised text per page (kept by the server only when AI is on). */
  pageTexts?: string[];
};

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

function db() {
  dbPromise ??= (async () => {
    const d = await SQLite.openDatabaseAsync('fourscan.db');
    await d.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS uploads (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        uri TEXT NOT NULL,
        pages INTEGER NOT NULL DEFAULT 1,
        size INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        bytes_sent INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        drive_file_id TEXT,
        session_uri TEXT,
        session_started_at INTEGER,
        sha256 TEXT
      );
    `);
    const columns = await d.getAllAsync<{ name: string }>('PRAGMA table_info(uploads)');
    if (!columns.some((c) => c.name === 'meta')) await d.execAsync('ALTER TABLE uploads ADD COLUMN meta TEXT');
    // A crash mid-upload leaves rows marked uploading; they simply resume.
    await d.runAsync(`UPDATE uploads SET status = 'queued' WHERE status = 'uploading'`);
    await importLegacy(d);
    return d;
  })();
  return dbPromise;
}

/** Phase 1–2 kept pending scans in scans.json; move them into the queue once. */
async function importLegacy(d: SQLite.SQLiteDatabase) {
  if (!legacyIndex.exists) return;
  try {
    const old = JSON.parse(await legacyIndex.text()) as {
      id: string;
      name: string;
      kind: ScanKind;
      uri: string;
      pages: number;
      createdAt: string;
    }[];
    for (const s of old) {
      const f = new File(s.uri);
      if (!f.exists) continue;
      await d.runAsync(
        `INSERT OR IGNORE INTO uploads (id, name, kind, uri, pages, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        s.id,
        s.name,
        s.kind,
        s.uri,
        s.pages,
        f.size ?? 0,
        s.createdAt,
      );
    }
  } catch {
    // Unreadable legacy index: the files stay in the scans folder.
  }
  legacyIndex.delete();
}

function toItem(r: Row): QueueItem {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    uri: r.uri,
    pages: r.pages,
    size: r.size,
    createdAt: r.created_at,
    status: r.status,
    bytesSent: r.bytes_sent,
    attempts: r.attempts,
    nextAttemptAt: r.next_attempt_at,
    error: r.error,
    driveFileId: r.drive_file_id,
  };
}

async function rows(): Promise<Row[]> {
  return (await db()).getAllAsync<Row>('SELECT * FROM uploads ORDER BY created_at');
}

async function patch(id: string, fields: Partial<Row>) {
  const keys = Object.keys(fields) as (keyof Row)[];
  if (keys.length === 0) return;
  await (await db()).runAsync(
    `UPDATE uploads SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
    ...keys.map((k) => fields[k] as SQLite.SQLiteBindValue),
    id,
  );
  await publish();
}

// ---------------------------------------------------------------------------------------------
// Observable state for the UI

let state: QueueState = { items: [], running: false, blockedBy: null };
const listeners = new Set<() => void>();

function setState(next: Partial<QueueState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

async function publish() {
  setState({ items: (await rows()).map(toItem) });
}

export function subscribeQueue(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getQueueState() {
  return state;
}

/** Loads the queue from disk (call once at start-up). */
export async function loadQueue() {
  await publish();
}

// ---------------------------------------------------------------------------------------------
// Adding and removing

/** Copies a finished scan into permanent storage and queues it. Never needs a connection. */
export async function enqueue(input: {
  name: string;
  kind: ScanKind;
  sourceUri: string;
  pages: number;
  meta?: ScanMeta;
}) {
  if (!dir.exists) dir.create({ intermediates: true });
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const dest = new File(dir, `${id}.${input.kind === 'pdf' ? 'pdf' : 'jpeg'}`);
  const source = new File(input.sourceUri);
  const expected = source.size ?? 0;
  if (expected <= 0) throw new Error('The scan could not be saved (the file is empty). Please try again.');
  // copy() finishes in the background: wait for it, or the caller may delete the source
  // first and an empty file gets uploaded.
  await source.copy(dest);
  if ((dest.size ?? 0) !== expected) {
    if (dest.exists) dest.delete();
    throw new Error('The scan could not be saved on this phone. Please try again.');
  }
  await (await db()).runAsync(
    `INSERT INTO uploads (id, name, kind, uri, pages, size, created_at, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.name,
    input.kind,
    dest.uri,
    input.pages,
    dest.size ?? 0,
    new Date().toISOString(),
    input.meta ? JSON.stringify(input.meta) : null,
  );
  await publish();
  return id;
}

/** Deletes a scan that has not been uploaded yet (the user discards it). */
export async function removeFromQueue(id: string) {
  const row = await (await db()).getFirstAsync<Row>('SELECT * FROM uploads WHERE id = ?', id);
  if (!row) return;
  const f = new File(row.uri);
  if (f.exists) f.delete();
  await (await db()).runAsync('DELETE FROM uploads WHERE id = ?', id);
  await publish();
}

// ---------------------------------------------------------------------------------------------
// The worker

let provider: (() => Promise<UploadContext | null>) | null = null;
let running: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Tells the queue how to get tokens and folders; null when signed out. */
export function setUploadContextProvider(p: (() => Promise<UploadContext | null>) | null) {
  provider = p;
}

async function connection(wifiOnly: boolean): Promise<QueueBlock> {
  const net = await Network.getNetworkStateAsync().catch(() => null);
  if (!net || net.isConnected === false || net.isInternetReachable === false) return 'offline';
  if (wifiOnly && net.type !== Network.NetworkStateType.WIFI && net.type !== Network.NetworkStateType.ETHERNET) {
    return 'wifi';
  }
  return null;
}

function backoff(attempts: number) {
  const base = Math.min(RETRY_MAX, RETRY_BASE * 2 ** Math.max(0, attempts - 1));
  return Math.round(base * (0.8 + Math.random() * 0.4));
}

/**
 * Uploads everything that is due. Safe to call often (app start, foreground, network change,
 * after each save): only one worker runs at a time.
 * @param force upload now even on mobile data, and ignore retry delays (the "Upload now" button).
 */
export function runQueue(options: { force?: boolean } = {}): Promise<void> {
  if (running) return running;
  running = (async () => {
    setState({ running: true });
    try {
      await work(options.force ?? false);
    } finally {
      running = null;
      setState({ running: false });
      scheduleNext();
    }
  })();
  return running;
}

async function work(force: boolean) {
  const ctx = provider ? await provider().catch(() => null) : null;
  if (!ctx) {
    setState({ blockedBy: 'signedOut' });
    return;
  }
  const tried = new Set<string>(); // each item at most once per run
  for (;;) {
    const block = await connection(ctx.wifiOnly && !force);
    setState({ blockedBy: block });
    if (block) return;
    const now = Date.now();
    const due = (await rows()).find((r) => !tried.has(r.id) && (force || r.next_attempt_at <= now));
    if (!due) return;
    tried.add(due.id);
    try {
      await process(due, ctx);
    } catch (e) {
      const attempts = due.attempts + 1;
      await patch(due.id, {
        status: 'retrying',
        attempts,
        next_attempt_at: Date.now() + backoff(attempts),
        error: describe(e),
      });
      // Stop the run if we went offline; otherwise carry on with the next item.
      if ((await connection(false)) === 'offline') return;
    }
  }
}

function describe(e: unknown): string {
  if (e instanceof DriveError) {
    if (e.status === 401) return 'Google sign-in expired; will retry.';
    if (e.status === 403) return 'Google Drive refused the upload (quota or permission).';
    if (e.status === 0) return 'No connection.';
    return `Google Drive error ${e.status}.`;
  }
  return (e as Error)?.message || 'Upload failed.';
}

async function process(row: Row, ctx: UploadContext) {
  const file = new File(row.uri);
  if (!file.exists) {
    await (await db()).runAsync('DELETE FROM uploads WHERE id = ?', row.id);
    await publish();
    return;
  }

  let driveFileId = row.drive_file_id;
  if (!driveFileId) {
    await patch(row.id, { status: 'uploading', error: null });
    const uploaded = await upload(row, file, ctx);
    driveFileId = uploaded.id;
    await patch(row.id, { drive_file_id: driveFileId, status: 'indexing', bytes_sent: row.size });
  }

  const meta = parseMeta(row.meta);
  const text = (meta.pageTexts ?? []).join('\n\n').trim();
  await api.indexDocument(ctx.apiToken, {
    drive_file_id: driveFileId,
    kind: row.kind,
    title: row.name,
    category: meta.category ?? (row.kind === 'pdf' ? 'other' : 'photo'),
    pages: row.pages,
    size: row.size,
    sha256: row.sha256,
    summary: meta.summary ?? [],
    key_fields: meta.keyFields ?? {},
    ocr_excerpt: text ? text.slice(0, 2048) : null,
    ocr_pages: text ? (meta.pageTexts ?? []).map((t) => t.slice(0, 20000)) : null,
  });

  // Safely in Drive and indexed: free the space on the phone.
  file.delete();
  await (await db()).runAsync('DELETE FROM uploads WHERE id = ?', row.id);
  await publish();
}

function parseMeta(raw: string | null): ScanMeta {
  try {
    return raw ? (JSON.parse(raw) as ScanMeta) : {};
  } catch {
    return {};
  }
}

async function upload(row: Row, file: File, ctx: UploadContext): Promise<DriveFile> {
  const size = file.size ?? row.size;
  // Never put an empty file in Drive: it would show up as a scan that cannot be opened.
  if (!size) throw new Error('This scan file is empty on the phone and cannot be uploaded. Delete it and scan again.');
  let sha256 = row.sha256;
  if (!sha256) {
    sha256 = await file.digest('SHA-256');
    await patch(row.id, { sha256, size });
  }

  let session = row.session_uri;
  let offset = 0;
  if (session && Date.now() - (row.session_started_at ?? 0) < SESSION_MAX_AGE) {
    const status = await querySession(session, size);
    if (status.done) return status.done;
    if (status.expired) session = null;
    else offset = status.received;
  } else {
    session = null;
  }

  if (!session) {
    const mimeType = row.kind === 'pdf' ? 'application/pdf' : 'image/jpeg';
    session = await startResumableUpload(
      await ctx.googleToken(),
      {
        name: row.name,
        mimeType,
        parents: [row.kind === 'pdf' ? ctx.folders.docs_id : ctx.folders.photos_id],
        appProperties: {
          [DRIVE_APP_KEY]: row.kind === 'pdf' ? 'document' : 'photo',
          sha256,
          pages: String(row.pages),
        },
      },
      size,
    );
    offset = 0;
    await patch(row.id, { session_uri: session, session_started_at: Date.now(), bytes_sent: 0 });
  }

  const handle = file.open(FileMode.ReadOnly);
  try {
    while (offset < size) {
      const end = Math.min(offset + CHUNK, size);
      handle.offset = offset;
      // A fresh read buffer always owns a plain ArrayBuffer.
      const bytes = (await handle.readBytes(end - offset)) as Uint8Array<ArrayBuffer>;
      const res = await put(session, bytes, {
        'Content-Range': `bytes ${offset}-${end - 1}/${size}`,
      });
      if (res.status === 200 || res.status === 201) return (await res.json()) as DriveFile;
      if (res.status !== 308) throw new DriveError(res.status, `Upload failed (${res.status}).`);
      offset = receivedFrom(res);
      await patch(row.id, { bytes_sent: offset });
    }
  } finally {
    handle.close();
  }
  // All bytes sent but no final response (connection dropped at the very end): ask Drive.
  const status = await querySession(session, size);
  if (status.done) return status.done;
  throw new Error('Upload incomplete; will resume.');
}

async function put(session: string, body: Uint8Array<ArrayBuffer> | null, headers: Record<string, string>) {
  try {
    return await expoFetch(session, { method: 'PUT', headers, body, redirect: 'manual' });
  } catch {
    throw new DriveError(0, 'No connection.');
  }
}

/** Bytes Drive has stored, from a 308 response's Range header ("bytes=0-1234"). */
function receivedFrom(res: { headers: { get(name: string): string | null } }) {
  const range = res.headers.get('Range') ?? res.headers.get('range');
  const m = range?.match(/bytes=0-(\d+)/);
  return m ? Number(m[1]) + 1 : 0;
}

async function querySession(
  session: string,
  size: number,
): Promise<{ done?: DriveFile; expired?: boolean; received: number }> {
  const res = await put(session, null, { 'Content-Range': `bytes */${size}` });
  if (res.status === 200 || res.status === 201) return { done: (await res.json()) as DriveFile, received: size };
  if (res.status === 308) return { received: receivedFrom(res) };
  if (res.status === 404 || res.status === 410) return { expired: true, received: 0 };
  throw new DriveError(res.status, `Upload status check failed (${res.status}).`);
}

/** While the app is open, wake up for the next retry. */
function scheduleNext() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (state.blockedBy) return; // a network change or sign-in will restart it
  const next = state.items.reduce((min, i) => Math.min(min, i.nextAttemptAt), Infinity);
  if (!Number.isFinite(next)) return;
  timer = setTimeout(() => runQueue(), Math.max(1000, next - Date.now()));
}
