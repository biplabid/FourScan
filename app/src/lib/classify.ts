/**
 * Document-vs-photo classifier (architecture §7): colour statistics of a small thumbnail plus,
 * when on-device OCR is available, how much of the page is covered by recognised text.
 * Documents are mostly pale, unsaturated paper with text; photographs have many mid-tones and/or
 * saturated colour and little text.
 */
export type Verdict = { kind: 'document' | 'photo'; confidence: number; score: number };

export type Signals = { paper: number; midtone: number; colourful: number };

export function pixelSignals(rgba: Uint8Array | Uint8ClampedArray, pixelCount: number): Signals {
  let paper = 0;
  let midtone = 0;
  let colourful = 0;
  for (let p = 0; p < pixelCount; p++) {
    const r = rgba[p * 4];
    const g = rgba[p * 4 + 1];
    const b = rgba[p * 4 + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max === 0 ? 0 : (max - min) / max;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    // Paper: light and nearly neutral. 0.28 still accepts yellowed or cream paper.
    if (lum > 0.62 && sat < 0.28) paper++;
    if (lum >= 0.25 && lum <= 0.75) midtone++;
    if (sat > 0.35 && lum > 0.15 && lum < 0.95) colourful++;
  }
  return { paper: paper / pixelCount, midtone: midtone / pixelCount, colourful: colourful / pixelCount };
}

/**
 * Score > 0 leans document, < 0 leans photo. Thresholds need tuning on real scans.
 * Mid-tones weigh less than paper because shrinking a dense text page blurs text into grey.
 */
export function classifySignals(s: Signals, textCoverage?: number | null): Verdict {
  let score = s.paper - 0.5 * s.midtone - 0.6 * s.colourful;
  // Architecture §7: OCR text covering > 8% of the page means document; < 2% leans photo.
  if (textCoverage != null) {
    if (textCoverage > 0.08) score += 0.3;
    else if (textCoverage < 0.02) score -= 0.15;
  }
  return {
    kind: score >= 0 ? 'document' : 'photo',
    confidence: Math.min(1, Math.abs(score) / 0.35),
    score,
  };
}

/** Share of the image covered by recognised words (0–1). */
export function textCoverage(ocr: {
  width: number;
  height: number;
  lines: { words: { box: [number, number, number, number] | null }[] }[];
}): number {
  const area = ocr.width * ocr.height;
  if (!area) return 0;
  let covered = 0;
  for (const line of ocr.lines) for (const w of line.words) if (w.box) covered += w.box[2] * w.box[3];
  return Math.min(1, covered / area);
}

/** Below this, Review asks the user to check the choice. */
export const CONFIDENT = 0.5;

/**
 * One decision for the whole batch: JPEG photos only when every page looks like a photo,
 * otherwise one PDF. Mixed batches are reported as low confidence.
 */
export function classifyBatch(verdicts: Verdict[]): Verdict & { mixed: boolean } {
  if (verdicts.length === 0) return { kind: 'document', confidence: 0, score: 0, mixed: false };
  const photos = verdicts.filter((v) => v.kind === 'photo');
  const score = verdicts.reduce((sum, v) => sum + v.score, 0) / verdicts.length;
  const lowest = Math.min(...verdicts.map((v) => v.confidence));
  if (photos.length === verdicts.length) return { kind: 'photo', confidence: lowest, score, mixed: false };
  if (photos.length === 0) return { kind: 'document', confidence: lowest, score, mixed: false };
  return { kind: 'document', confidence: 0, score, mixed: true };
}
