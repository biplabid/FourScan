import { CameraView } from 'expo-camera';

/**
 * Opens the system document scanner (ML Kit full mode on Android, VisionKit on iOS): live edge
 * detection, auto-capture, corner adjustment, filters and multi-page capture.
 * Returns the page images, or null when the user cancels. FourScan builds the PDF itself,
 * so page edits made in Review end up in the file.
 */
export async function scanPages(): Promise<string[] | null> {
  const result = await CameraView.scanDocumentAsync({ quality: 1 });
  if (!result || result.pages.length === 0) return null;
  return result.pages;
}
