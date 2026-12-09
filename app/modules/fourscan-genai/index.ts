import { requireOptionalNativeModule } from 'expo';

export type NanoStatus = 'available' | 'downloadable' | 'downloading' | 'unavailable';

type NativeGenAi = {
  status(): Promise<NanoStatus>;
  download(): Promise<void>;
  tokenLimit(): Promise<number>;
  generate(prompt: string, maxOutputTokens: number): Promise<string>;
};

// Android only; missing on iOS, the web, Expo Go and builds made before this module existed.
const native = requireOptionalNativeModule<NativeGenAi>('FourScanGenAi');

export async function nanoStatus(): Promise<NanoStatus> {
  if (!native) return 'unavailable';
  try {
    return await native.status();
  } catch {
    return 'unavailable';
  }
}

/** Asks Android to fetch Gemini Nano in the background (a one-time download of about 1–2 GB). */
export function downloadNano(): void {
  native?.download().catch(() => undefined);
}

export async function nanoTokenLimit(): Promise<number> {
  return native ? native.tokenLimit().catch(() => 0) : 0;
}

export function nanoGenerate(prompt: string, maxOutputTokens = 512): Promise<string> {
  if (!native) return Promise.reject(new Error('On-device AI is not available.'));
  return native.generate(prompt, maxOutputTokens);
}
