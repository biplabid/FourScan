/** FourScan Web is read-only: there is no local scan store in the browser. */
import type { DriveFile, DriveFolders } from './drive';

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

const readOnly = () => Promise.reject(new Error('FourScan Web is read-only.'));

export const listLocalScans = async (): Promise<LocalScan[]> => [];
export const saveScan = (_: unknown): Promise<LocalScan> => readOnly();
export const uploadScan = (_: LocalScan, __: unknown): Promise<DriveFile> => readOnly();
export const uploadPending = async (_: {
  googleToken: string;
  apiToken: string;
  folders: DriveFolders;
}) => 0;
export const deleteLocalScan = async (_: string) => {};
