/**
 * Writes sample PDFs with FourScan's PDF writer, for PDF/A validation (veraPDF in CI).
 * Usage: npx tsx scripts/pdfa-samples.ts <output-folder>
 *
 * Pages are drawn here and encoded with jpeg-js, so the samples need no image files.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import jpeg from 'jpeg-js';

import { buildGlyphlessFont } from '../src/lib/glyphless-font';
import { buildPdf, type PdfText } from '../src/lib/pdf';

const out = process.argv[2] ?? 'pdfa-samples';
mkdirSync(out, { recursive: true });

function page(width: number, height: number, paint: (x: number, y: number) => [number, number, number]) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  return new Uint8Array(jpeg.encode({ data, width, height }, 85).data);
}

// A "letter": paper with dark bars where text would be, and matching OCR words.
const W = 620;
const H = 877;
const words: PdfText['lines'] = [];
const bars: [number, number, number, number][] = [];
for (let row = 0; row < 12; row++) {
  const y = 80 + row * 52;
  const line: PdfText['lines'][number] = { words: [] };
  let x = 60;
  for (let n = 0; n < 5; n++) {
    const w = 50 + ((row * 7 + n * 13) % 60);
    bars.push([x, y, w, 20]);
    line.words.push({ text: ['Invoice', 'total', '₹1,284.50', 'বিদ্যুৎ', 'बिल'][n], box: [x, y, w, 20] });
    x += w + 18;
  }
  words.push(line);
}
const letter = page(W, H, (x, y) =>
  bars.some(([bx, by, bw, bh]) => x >= bx && x < bx + bw && y >= by && y < by + bh) ? [30, 30, 30] : [248, 247, 242],
);
const photo = page(900, 600, (x, y) => [(x * 255) / 900, (y * 255) / 600, 160]);

const samples: Record<string, Uint8Array> = {
  'searchable-letter.pdf': buildPdf([{ jpeg: letter, text: { width: W, height: H, lines: words } }], {
    title: 'Electricity bill <Dec> & “quotes” বিদ্যুৎ 📄',
    keywords: ['bill', 'electricity'],
    createdAt: new Date('2026-12-08T10:15:30Z'),
  }),
  'multi-page-mixed.pdf': buildPdf(
    [
      { jpeg: letter, text: { width: W / 2, height: H / 2, lines: words.map((l) => ({ words: l.words.map((w) => ({ ...w, box: w.box.map((v) => v / 2) as typeof w.box })) })) } },
      { jpeg: photo, text: null },
      { jpeg: letter, text: { width: W, height: H, lines: [] } },
    ],
    { title: 'Three pages' },
  ),
  'image-only.pdf': buildPdf([{ jpeg: photo }], { title: 'No text layer' }),
};

for (const [name, bytes] of Object.entries(samples)) writeFileSync(join(out, name), bytes);
writeFileSync(join(out, 'glyphless.ttf'), buildGlyphlessFont(64));
console.log(`Wrote ${Object.keys(samples).length} PDFs to ${out}`);
