import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { openBrowserAsync } from 'expo-web-browser';

import type { DriveFile } from '@/lib/drive';

/** Native: Drive files open in Google Drive's viewer, local files in the system viewer. */
export async function openDriveFile(file: DriveFile) {
  if (file.webViewLink) await openBrowserAsync(file.webViewLink);
}

export async function openLocalFile(uri: string, mimeType: string) {
  const file = new File(uri);
  try {
    await file.preview({ mimeType });
  } catch {
    if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType });
  }
}

/** The in-page preview panel exists only on the web. */
export function FilePreview(_: { file: DriveFile | null; onClose: () => void }) {
  return null;
}
