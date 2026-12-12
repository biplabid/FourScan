/** Page processing on the phone: analyse, OCR, rotate, re-encode, and assemble the PDF/A. */
import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { decode } from 'jpeg-js';

import { ocrAvailable, recognizeText, type OcrResult } from '../../modules/fourscan-ocr';
import { classifySignals, pixelSignals, textCoverage, type Verdict } from './classify';
import { jpegInfo } from './jpeg';
import { buildPdf, type PdfPage, type PdfText } from './pdf';

export { ocrAvailable, type OcrResult };

const SAMPLE = 64;
/** Architecture §7: photos are saved as JPEG quality 92. */
const PHOTO_QUALITY = 0.92;
const PAGE_QUALITY = 0.9;

const workDir = new Directory(Paths.cache, 'fourscan-work');

function workFile(ext: string) {
  if (!workDir.exists) workDir.create({ intermediates: true });
  return new File(workDir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
}

/** Recognised text, or null when OCR is unavailable (Expo Go, older build) or fails. */
export async function ocrPage(uri: string): Promise<OcrResult | null> {
  if (!ocrAvailable) return null;
  try {
    return await recognizeText(uri);
  } catch {
    return null;
  }
}

export type PageAnalysis = { verdict: Verdict; ocr: OcrResult | null };

/** Classifies one page from a 64×64 thumbnail plus its OCR text coverage. */
export async function analysePage(uri: string): Promise<PageAnalysis> {
  const ref = await ImageManipulator.manipulate(uri).resize({ width: SAMPLE, height: SAMPLE }).renderAsync();
  const thumb = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
  const file = new File(thumb.uri);
  let signals;
  try {
    const img = decode(await file.bytes(), { useTArray: true, formatAsRGBA: true });
    signals = pixelSignals(img.data, img.width * img.height);
  } finally {
    if (file.exists) file.delete();
  }
  const ocr = await ocrPage(uri);
  return { verdict: classifySignals(signals, ocr ? textCoverage(ocr) : null), ocr };
}

/**
 * Writes the page as a fresh JPEG, rotated if needed. Re-encoding also drops all EXIF data
 * (including any GPS position), which the architecture requires for photos.
 */
export async function renderPage(uri: string, rotation: number, quality = PAGE_QUALITY): Promise<string> {
  const ctx = ImageManipulator.manipulate(uri);
  if (rotation % 360 !== 0) ctx.rotate(rotation);
  const ref = await ctx.renderAsync();
  const out = await ref.saveAsync({ format: SaveFormat.JPEG, compress: quality });
  return out.uri;
}

/** `ocr` is the result for the unrotated image, reused when the page is not rotated. */
export type EditedPage = { uri: string; rotation: number; ocr?: OcrResult | null };

function toPdfText(ocr: OcrResult): PdfText {
  return {
    width: ocr.width,
    height: ocr.height,
    lines: ocr.lines.map((line) => ({
      words: line.words.flatMap((w) => (w.box ? [{ text: w.text, box: w.box }] : [])),
    })),
  };
}

/** pageTexts has one entry per page ('' where no text was found). */
export type PdfResult = { uri: string; text: string; pageTexts: string[]; searchable: boolean };

/**
 * Builds one searchable PDF/A-2b from the pages. Unrotated RGB/grey pages are embedded without
 * re-compression; rotated pages are re-rendered and recognised again in their final orientation.
 */
export async function pagesToPdf(
  pages: EditedPage[],
  title: string,
  onProgress?: (done: number, total: number) => void,
  keywords?: string[],
): Promise<PdfResult> {
  const pdfPages: PdfPage[] = [];
  const texts: string[] = [];
  for (const [i, page] of pages.entries()) {
    onProgress?.(i, pages.length);
    let uri = page.rotation % 360 === 0 ? page.uri : await renderPage(page.uri, page.rotation);
    let jpeg = await new File(uri).bytes();
    const { components } = jpegInfo(jpeg);
    if (components !== 1 && components !== 3) {
      // CMYK or unusual JPEGs are not allowed with an sRGB output intent: convert them.
      uri = await renderPage(uri, 0);
      jpeg = await new File(uri).bytes();
    }
    const ocr = page.rotation % 360 === 0 && page.ocr !== undefined ? page.ocr : await ocrPage(uri);
    pdfPages.push({ jpeg, text: ocr ? toPdfText(ocr) : null });
    texts.push(ocr?.text ?? '');
  }
  onProgress?.(pages.length, pages.length);
  const out = workFile('pdf');
  out.create();
  const bytes = buildPdf(pdfPages, { title, keywords });
  await out.write(bytes);
  if (out.size !== bytes.length) throw new Error('The PDF could not be written on this phone. Please try again.');
  const found = texts.filter((t) => t.trim());
  return { uri: out.uri, text: found.join('\n\n'), pageTexts: texts, searchable: found.length > 0 };
}

/** Each page becomes a clean JPEG photo (q 92, no EXIF). */
export async function pagesToPhotos(pages: EditedPage[]): Promise<string[]> {
  const uris: string[] = [];
  for (const page of pages) uris.push(await renderPage(page.uri, page.rotation, PHOTO_QUALITY));
  return uris;
}

/** Removes temporary files after they have been copied into the upload queue. */
export function clearWorkFiles() {
  if (workDir.exists) workDir.delete();
}
