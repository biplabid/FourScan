/**
 * Minimal Google Drive REST v3 client, shared by the mobile app and FourScan Web.
 * Works only with files FourScan created (drive.file scope).
 */
import { DRIVE_APP_KEY, DRIVE_ROOT_NAME } from './config';

const API = 'https://www.googleapis.com/drive/v3';
export const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';

export type FolderRole = 'root' | 'documents' | 'photos';
export type FileRole = 'document' | 'photo' | 'marker';

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  createdTime: string;
  size?: string;
  webViewLink?: string;
  thumbnailLink?: string;
  parents?: string[];
  appProperties?: Record<string, string>;
};

export type DriveFolders = { root_id: string; docs_id: string; photos_id: string };

export const FILE_FIELDS =
  'id,name,mimeType,createdTime,size,webViewLink,thumbnailLink,parents,appProperties';

export class DriveError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function driveFetch(token: string, url: string, init: RequestInit = {}) {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...init.headers },
    });
  } catch {
    throw new DriveError(0, 'Google Drive is not reachable. Check your connection.');
  }
  if (!res.ok) {
    let message = `Google Drive error ${res.status}`;
    try {
      message = (await res.json()).error?.message ?? message;
    } catch {}
    throw new DriveError(res.status, message);
  }
  return res;
}

/** Escapes a value for use inside a single-quoted Drive query string. */
export function escapeQuery(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function appPropertyClause(value: string) {
  return `appProperties has { key='${DRIVE_APP_KEY}' and value='${escapeQuery(value)}' }`;
}

async function findOne(token: string, q: string): Promise<DriveFile | null> {
  const url = `${API}/files?${new URLSearchParams({
    q,
    fields: `files(${FILE_FIELDS})`,
    pageSize: '1',
    spaces: 'drive',
  })}`;
  const data = await (await driveFetch(token, url)).json();
  return data.files?.[0] ?? null;
}

export function findFolder(token: string, role: FolderRole, parentId?: string) {
  const parts = [appPropertyClause(role), `mimeType='${FOLDER_MIME}'`, 'trashed=false'];
  if (parentId) parts.push(`'${escapeQuery(parentId)}' in parents`);
  return findOne(token, parts.join(' and '));
}

async function createFolder(token: string, name: string, role: FolderRole, parentId?: string) {
  const res = await driveFetch(token, `${API}/files?fields=${FILE_FIELDS}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      mimeType: FOLDER_MIME,
      parents: parentId ? [parentId] : undefined,
      appProperties: { [DRIVE_APP_KEY]: role },
    }),
  });
  return (await res.json()) as DriveFile;
}

/** Finds the FourScan folder tree in the user's Drive, creating whatever is missing. */
export async function ensureFolders(token: string): Promise<DriveFolders> {
  const root =
    (await findFolder(token, 'root')) ?? (await createFolder(token, DRIVE_ROOT_NAME, 'root'));
  const docs =
    (await findFolder(token, 'documents', root.id)) ??
    (await createFolder(token, 'Documents', 'documents', root.id));
  const photos =
    (await findFolder(token, 'photos', root.id)) ??
    (await createFolder(token, 'Photos', 'photos', root.id));
  return { root_id: root.id, docs_id: docs.id, photos_id: photos.id };
}

/** Looks up an existing FourScan folder tree without creating anything (FourScan Web). */
export async function findFolders(token: string): Promise<DriveFolders | null> {
  const root = await findFolder(token, 'root');
  if (!root) return null;
  const [docs, photos] = await Promise.all([
    findFolder(token, 'documents', root.id),
    findFolder(token, 'photos', root.id),
  ]);
  if (!docs || !photos) return null;
  return { root_id: root.id, docs_id: docs.id, photos_id: photos.id };
}

/** Writes the `.fourscan` marker file, which proves that the app can write to the folder. */
export async function writeMarker(token: string, rootId: string): Promise<DriveFile> {
  const existing = await findOne(
    token,
    `${appPropertyClause('marker')} and '${escapeQuery(rootId)}' in parents and trashed=false`,
  );
  if (existing) return existing;
  const boundary = `fourscan${Date.now()}`;
  const metadata = {
    name: '.fourscan',
    mimeType: 'application/json',
    parents: [rootId],
    appProperties: { [DRIVE_APP_KEY]: 'marker' },
  };
  const content = JSON.stringify({ app: 'FourScan', created_at: new Date().toISOString() });
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${boundary}--`;
  const res = await driveFetch(
    token,
    `${UPLOAD_API}/files?uploadType=multipart&fields=${FILE_FIELDS}`,
    { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body },
  );
  return (await res.json()) as DriveFile;
}

export type ListOptions = {
  folderIds: string[];
  search?: string;
  kind?: 'all' | 'pdf' | 'jpeg';
  since?: Date | null;
  pageToken?: string;
  pageSize?: number;
};

/** Builds the Drive `q` expression for the library listing. */
export function buildListQuery({ folderIds, search, kind = 'all', since }: ListOptions) {
  const parts = [
    `(${folderIds.map((id) => `'${escapeQuery(id)}' in parents`).join(' or ')})`,
    'trashed=false',
    `mimeType != '${FOLDER_MIME}'`,
  ];
  if (kind === 'pdf') parts.push("mimeType='application/pdf'");
  if (kind === 'jpeg') parts.push("mimeType='image/jpeg'");
  if (since) parts.push(`createdTime > '${since.toISOString()}'`);
  const term = search?.trim();
  if (term) {
    const t = escapeQuery(term);
    parts.push(`(name contains '${t}' or fullText contains '${t}')`);
  }
  return parts.join(' and ');
}

export async function listFiles(token: string, options: ListOptions) {
  const params = new URLSearchParams({
    q: buildListQuery(options),
    fields: `nextPageToken,files(${FILE_FIELDS})`,
    pageSize: String(options.pageSize ?? 50),
    spaces: 'drive',
  });
  // Drive cannot sort full-text searches; only sort plain listings.
  if (!options.search?.trim()) params.set('orderBy', 'createdTime desc');
  if (options.pageToken) params.set('pageToken', options.pageToken);
  const data = await (await driveFetch(token, `${API}/files?${params}`)).json();
  return { files: (data.files ?? []) as DriveFile[], nextPageToken: data.nextPageToken as string | undefined };
}

/** The URL of a file's bytes (needs the Authorization header). */
export function fileMediaUrl(fileId: string) {
  return `${API}/files/${encodeURIComponent(fileId)}?alt=media`;
}

/** Downloads a file's bytes (used for in-browser preview). */
export async function downloadFile(token: string, fileId: string): Promise<Blob> {
  const res = await driveFetch(token, fileMediaUrl(fileId));
  return res.blob();
}

/** Moves a file to the Google Drive bin, where the user can restore it for 30 days. */
export async function trashFile(token: string, fileId: string) {
  await driveFetch(token, `${API}/files/${encodeURIComponent(fileId)}?fields=id`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
}

/**
 * Lets anyone who has the link view the file (Drive's "Anyone with the link: Viewer"), so a
 * link sent by email or WhatsApp opens for the recipient. Returns the file's view link.
 */
export async function shareByLink(token: string, fileId: string): Promise<string> {
  const id = encodeURIComponent(fileId);
  await driveFetch(token, `${API}/files/${id}/permissions?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'reader', type: 'anyone' }),
  });
  const data = await (await driveFetch(token, `${API}/files/${id}?fields=webViewLink`)).json();
  return (data.webViewLink as string | undefined) ?? `https://drive.google.com/file/d/${fileId}/view`;
}

/** Starts a resumable upload session and returns its session URI. */
export async function startResumableUpload(
  token: string,
  metadata: { name: string; mimeType: string; parents: string[]; appProperties?: Record<string, string> },
  size?: number,
): Promise<string> {
  const res = await driveFetch(
    token,
    `${UPLOAD_API}/files?uploadType=resumable&fields=${FILE_FIELDS}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': metadata.mimeType,
        ...(size !== undefined ? { 'X-Upload-Content-Length': String(size) } : {}),
      },
      body: JSON.stringify(metadata),
    },
  );
  const location = res.headers.get('Location') ?? res.headers.get('location');
  if (!location) throw new DriveError(res.status, 'Drive did not return an upload session.');
  return location;
}

export function driveFolderUrl(folderId: string) {
  return `https://drive.google.com/drive/folders/${folderId}`;
}
