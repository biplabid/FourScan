import { requireOptionalNativeModule } from 'expo';

export type PdfPageSize = { width: number; height: number };
export type RenderedPage = { uri: string; width: number; height: number };

type NativePdf = {
  pageSizes(uri: string): Promise<PdfPageSize[]>;
  renderPage(uri: string, index: number, width: number, outUri: string): Promise<RenderedPage>;
};

// Missing in Expo Go, on the web, and in builds made before this module existed.
const native = requireOptionalNativeModule<NativePdf>('FourScanPdf');

export const pdfPreviewAvailable = native != null;

const missing = () => Promise.reject(new Error('Previewing PDFs needs the latest FourScan app.'));

/** Page sizes in PDF points, in page order. */
export function pdfPageSizes(uri: string): Promise<PdfPageSize[]> {
  return native ? native.pageSizes(uri) : missing();
}

/** Renders one page (0-based) `width` pixels wide to a JPEG at `outUri`. */
export function renderPdfPage(uri: string, index: number, width: number, outUri: string): Promise<RenderedPage> {
  return native ? native.renderPage(uri, index, width, outUri) : missing();
}
