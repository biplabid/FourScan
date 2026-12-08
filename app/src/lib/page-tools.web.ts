/** FourScan Web does not scan; these exist so shared screens bundle for web. */
import type { OcrResult } from '../../modules/fourscan-ocr';
import type { Verdict } from './classify';

export type { OcrResult };
export const ocrAvailable = false;
export type PageAnalysis = { verdict: Verdict; ocr: OcrResult | null };
export type EditedPage = { uri: string; rotation: number; ocr?: OcrResult | null };
export type PdfResult = { uri: string; text: string; pageTexts: string[]; searchable: boolean };

const unsupported = () => Promise.reject(new Error('Scanning is only available in the FourScan app.'));

export const ocrPage = async (_uri: string): Promise<OcrResult | null> => null;
export const analysePage = (_uri: string): Promise<PageAnalysis> => unsupported();
export const renderPage = (_uri: string, _rotation: number, _quality?: number): Promise<string> =>
  unsupported();
export const pagesToPdf = (
  _pages: EditedPage[],
  _title: string,
  _onProgress?: (done: number, total: number) => void,
  _keywords?: string[],
): Promise<PdfResult> => unsupported();
export const pagesToPhotos = (_pages: EditedPage[]): Promise<string[]> => unsupported();
export function clearWorkFiles() {}
