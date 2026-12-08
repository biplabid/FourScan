/**
 * Local scan store (native). Every scan is copied into the app's document directory first,
 * so it is never lost, then uploaded to Drive. Phase 3 replaces this with the SQLite queue
 * and resumable chunked uploads.
 */
import { fetch as expoFetch } from 'expo/fetch';
import { Directory, File, Paths } from 'expo-file-system';

import { api } from './api';
import { DRIVE_APP_KEY } from './config';
import { DriveError, type DriveFile, type DriveFolders, startResumableUpload } from './drive';

export type ScanKind = 'pdf' | 'jpeg';

export type LocalScan = {
  id: string;
  name: string;
  kind: ScanKind;
  uri: string;
  pages: number;
  createdAt: string;
  status: 'pending' | 'uploading' | 'failed';
  error?: string;
};

const dir = new Directory(Paths.document, 'scans');
const indexFile = new File(Paths.document, 'scans.json');

function ensureDir() {
  if (!dir.exists) dir.create({ intermediates: true });
}

export async function listLocalScans(): Promise<LocalScan[]> {
  if (!indexFile.exists) return [];
  try {
    return JSON.parse(await indexFile.text()) as LocalScan[];
  } catch {
    return [];
  }
}

async function writeIndex(scans: LocalScan[]) {
  if (!indexFile.exists) indexFile.create();
  await indexFile.write(JSON.stringify(scans));
}

async function updateScan(id: string, patch: Partial<LocalScan>) {
  const scans = await listLocalScans();
  await writeIndex(scans.map((s) => (s.id === id ? { ...s, ...patch } : s)));
}

async function removeScan(id: string) {
  const scans = await listLocalScans();
  const scan = scans.find((s) => s.id === id);
  if (scan) {
    const f = new File(scan.uri);
    if (f.exists) f.delete();
  }
  await writeIndex(scans.filter((s) => s.id !== id));
}

/** Copies scanner output into permanent storage and records it as pending upload. */
export async function saveScan(input: {
  name: string;
  kind: ScanKind;
  sourceUri: string;
  pages: number;
}): Promise<LocalScan> {
  ensureDir();
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ext = input.kind === 'pdf' ? 'pdf' : 'jpeg';
  const dest = new File(dir, `${id}.${ext}`);
  new File(input.sourceUri).copy(dest);
  const scan: LocalScan = {
    id,
    name: input.name,
    kind: input.kind,
    uri: dest.uri,
    pages: input.pages,
    createdAt: new Date().toISOString(),
    status: 'pending',
  };
  await writeIndex([...(await listLocalScans()), scan]);
  return scan;
}

/** Uploads one local scan to Drive and indexes it with the FourScan API. */
export async function uploadScan(
  scan: LocalScan,
  ctx: { googleToken: string; apiToken: string; folders: DriveFolders },
): Promise<DriveFile> {
  await updateScan(scan.id, { status: 'uploading', error: undefined });
  try {
    const file = new File(scan.uri);
    const sha256 = await file.digest('SHA-256');
    const mimeType = scan.kind === 'pdf' ? 'application/pdf' : 'image/jpeg';
    const sessionUri = await startResumableUpload(ctx.googleToken, {
      name: scan.name,
      mimeType,
      parents: [scan.kind === 'pdf' ? ctx.folders.docs_id : ctx.folders.photos_id],
      appProperties: {
        [DRIVE_APP_KEY]: scan.kind === 'pdf' ? 'document' : 'photo',
        sha256,
        pages: String(scan.pages),
      },
    });
    const res = await expoFetch(sessionUri, {
      method: 'PUT',
      headers: { 'Content-Type': mimeType },
      body: file,
    });
    if (!res.ok) throw new DriveError(res.status, `Upload failed (${res.status}).`);
    const uploaded = (await res.json()) as DriveFile;

    await api
      .indexDocument(ctx.apiToken, {
        drive_file_id: uploaded.id,
        kind: scan.kind,
        title: scan.name,
        category: scan.kind === 'pdf' ? 'document' : 'photo',
        pages: scan.pages,
        size: file.size ?? 0,
        sha256,
      })
      .catch(() => null); // The Drive copy is what matters; indexing is retried in Phase 3.

    await removeScan(scan.id);
    return uploaded;
  } catch (e) {
    await updateScan(scan.id, { status: 'failed', error: (e as Error).message });
    throw e;
  }
}

/** Uploads every scan that is still waiting; returns how many succeeded. */
export async function uploadPending(ctx: {
  googleToken: string;
  apiToken: string;
  folders: DriveFolders;
}): Promise<number> {
  let ok = 0;
  for (const scan of await listLocalScans()) {
    if (scan.status === 'uploading') continue;
    try {
      await uploadScan(scan, ctx);
      ok++;
    } catch {
      // Recorded as failed on the scan; keep going with the rest.
    }
  }
  return ok;
}

export async function deleteLocalScan(id: string) {
  await removeScan(id);
}
