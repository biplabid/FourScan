import { requireOptionalNativeModule } from 'expo';

/** A box in image pixels: [left, top, width, height]. */
export type OcrBox = [number, number, number, number];
export type OcrWord = { text: string; box: OcrBox | null };
export type OcrLine = { text: string; box: OcrBox | null; angle: number; confidence?: number; words: OcrWord[] };
/** width/height are the size of the image the boxes refer to. */
export type OcrResult = { width: number; height: number; text: string; lines: OcrLine[] };

type NativeOcr = { recognize(uri: string): Promise<OcrResult> };

// Missing in Expo Go, on the web, and in builds made before this module existed.
const native = requireOptionalNativeModule<NativeOcr>('FourScanOcr');

export const ocrAvailable = native != null;

export function recognizeText(uri: string): Promise<OcrResult> {
  if (!native) return Promise.reject(new Error('Text recognition needs the latest FourScan build.'));
  return native.recognize(uri);
}
