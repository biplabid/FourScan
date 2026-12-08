/** FourScan Web is read-only: there is no upload queue in the browser. */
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
export type ScanMeta = { category?: string; summary?: string[]; keyFields?: Record<string, string>; pageTexts?: string[] };
export type QueueBlock = 'offline' | 'wifi' | 'signedOut' | null;
export type QueueState = { items: QueueItem[]; running: boolean; blockedBy: QueueBlock };

const empty: QueueState = { items: [], running: false, blockedBy: null };
const readOnly = () => Promise.reject(new Error('FourScan Web is read-only.'));

export const subscribeQueue = (_listener: () => void) => () => {};
export const getQueueState = () => empty;
export const loadQueue = async () => {};
export const enqueue = (_input: unknown): Promise<string> => readOnly();
export const removeFromQueue = async (_id: string) => {};
export const runQueue = async (_options?: { force?: boolean }) => {};
export const setUploadContextProvider = (_p: unknown) => {};
