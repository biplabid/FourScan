/**
 * Builds a tiny TrueType font whose glyphs are all empty and all 500/1000 em wide.
 *
 * The invisible OCR layer only needs glyphs that exist (PDF/A forbids drawing .notdef and requires
 * embedded fonts, even for invisible text). Each distinct character in a document gets its own
 * code and glyph; the ToUnicode map turns codes back into text, so any script stays searchable
 * without embedding a large real font. Same idea as OCRmyPDF's and Tesseract's glyphless fonts.
 */
export const GLYPH_ADVANCE = 500;
export const UNITS_PER_EM = 1000;
export const ASCENT = 800;
export const DESCENT = -200;
export const FONT_NAME = 'FourScanGlyphless';

class Writer {
  bytes: number[] = [];
  u8(v: number) {
    this.bytes.push(v & 0xff);
  }
  u16(v: number) {
    this.u8(v >> 8);
    this.u8(v);
  }
  i16(v: number) {
    this.u16(v < 0 ? v + 0x10000 : v);
  }
  u32(v: number) {
    this.u16(Math.floor(v / 0x10000) & 0xffff);
    this.u16(v & 0xffff);
  }
  tag(t: string) {
    for (let i = 0; i < 4; i++) this.u8(t.charCodeAt(i));
  }
  zeros(n: number) {
    for (let i = 0; i < n; i++) this.u8(0);
  }
}

function table(build: (w: Writer) => void): number[] {
  const w = new Writer();
  build(w);
  return w.bytes;
}

function checksum(bytes: number[]): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    const word = ((bytes[i] ?? 0) << 24) | ((bytes[i + 1] ?? 0) << 16) | ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0);
    sum = (sum + (word >>> 0)) >>> 0;
  }
  return sum;
}

function utf16be(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out.push(c >> 8, c & 0xff);
  }
  return out;
}

/** @param glyphCount total glyphs including .notdef (glyph 0); at most 65535. */
export function buildGlyphlessFont(glyphCount: number): Uint8Array {
  if (glyphCount < 2 || glyphCount > 0xffff) throw new Error('Glyph count out of range.');

  // glyf: .notdef is a plain rectangle (so the table is not empty); every other glyph is empty.
  const glyf = table((w) => {
    w.i16(1); // numberOfContours
    w.i16(0);
    w.i16(0);
    w.i16(GLYPH_ADVANCE);
    w.i16(ASCENT); // bbox
    w.u16(3); // endPtsOfContours
    w.u16(0); // instructionLength
    for (let i = 0; i < 4; i++) w.u8(0x01); // on-curve, 16-bit x and y deltas
    [0, GLYPH_ADVANCE, 0, -GLYPH_ADVANCE].forEach((x) => w.i16(x));
    [0, 0, ASCENT, 0].forEach((y) => w.i16(y));
    w.zeros(2); // pad to 36 bytes (even length for short loca offsets)
  });

  const loca = table((w) => {
    w.u16(0);
    for (let i = 1; i <= glyphCount; i++) w.u16(glyf.length / 2);
  });

  const head = table((w) => {
    w.u32(0x00010000);
    w.u32(0x00010000); // fontRevision
    w.u32(0); // checkSumAdjustment, set below
    w.u32(0x5f0f3cf5);
    w.u16(0x000b); // flags
    w.u16(UNITS_PER_EM);
    w.zeros(16); // created, modified
    w.i16(0);
    w.i16(DESCENT);
    w.i16(GLYPH_ADVANCE);
    w.i16(ASCENT);
    w.u16(0); // macStyle
    w.u16(3); // lowestRecPPEM
    w.i16(2); // fontDirectionHint
    w.i16(0); // indexToLocFormat: short
    w.i16(0); // glyphDataFormat
  });

  const hhea = table((w) => {
    w.u32(0x00010000);
    w.i16(ASCENT);
    w.i16(DESCENT);
    w.i16(0); // lineGap
    w.u16(GLYPH_ADVANCE); // advanceWidthMax
    w.i16(0);
    w.i16(0);
    w.i16(GLYPH_ADVANCE); // xMaxExtent
    w.i16(1);
    w.i16(0);
    w.i16(0); // caret
    w.zeros(8);
    w.i16(0); // metricDataFormat
    w.u16(1); // numberOfHMetrics: every glyph shares the one advance
  });

  const hmtx = table((w) => {
    w.u16(GLYPH_ADVANCE);
    w.i16(0);
    for (let i = 1; i < glyphCount; i++) w.i16(0); // left side bearings
  });

  const maxp = table((w) => {
    w.u32(0x00010000);
    w.u16(glyphCount);
    w.u16(4); // maxPoints
    w.u16(1); // maxContours
    w.u16(0);
    w.u16(0);
    w.u16(2); // maxZones
    w.zeros(16); // twilight points … component depth
  });

  // cmap: only the mandatory terminating segment. The PDF maps codes to glyphs (CIDToGIDMap).
  const cmap = table((w) => {
    w.u16(0);
    w.u16(1);
    w.u16(3);
    w.u16(1);
    w.u32(12);
    w.u16(4); // format 4
    w.u16(24); // length
    w.u16(0); // language
    w.u16(2); // segCountX2
    w.u16(2); // searchRange
    w.u16(0); // entrySelector
    w.u16(0); // rangeShift
    w.u16(0xffff); // endCode
    w.u16(0); // reservedPad
    w.u16(0xffff); // startCode
    w.i16(1); // idDelta
    w.u16(0); // idRangeOffset
  });

  const names: [number, string][] = [
    [1, FONT_NAME],
    [2, 'Regular'],
    [3, `${FONT_NAME}-1.0`],
    [4, FONT_NAME],
    [5, 'Version 1.0'],
    [6, FONT_NAME],
  ];
  const name = table((w) => {
    w.u16(0);
    w.u16(names.length);
    w.u16(6 + 12 * names.length);
    let offset = 0;
    for (const [id, s] of names) {
      w.u16(3);
      w.u16(1);
      w.u16(0x409);
      w.u16(id);
      w.u16(s.length * 2);
      w.u16(offset);
      offset += s.length * 2;
    }
    for (const [, s] of names) utf16be(s).forEach((b) => w.u8(b));
  });

  const os2 = table((w) => {
    w.u16(4); // version
    w.i16(GLYPH_ADVANCE); // xAvgCharWidth
    w.u16(400);
    w.u16(5);
    w.u16(0); // fsType: installable embedding
    [650, 700, 0, 140, 650, 700, 0, 480, 50, 250].forEach((v) => w.i16(v)); // sub/superscript, strikeout
    w.i16(0); // sFamilyClass
    w.zeros(10); // panose
    w.zeros(16); // ulUnicodeRange
    w.tag('NONE');
    w.u16(0x40); // fsSelection: regular
    w.u16(0x20); // usFirstCharIndex
    w.u16(0xffff); // usLastCharIndex
    w.i16(ASCENT);
    w.i16(DESCENT);
    w.i16(0);
    w.u16(ASCENT);
    w.u16(-DESCENT);
    w.zeros(8); // ulCodePageRange
    w.i16(500); // sxHeight
    w.i16(ASCENT); // sCapHeight
    w.u16(0);
    w.u16(0x20);
    w.u16(1);
  });

  const post = table((w) => {
    w.u32(0x00030000);
    w.u32(0); // italicAngle
    w.i16(-100);
    w.i16(50);
    w.u32(0); // isFixedPitch (kept 0: widths are uniform but this is not a monospaced design)
    w.zeros(16);
  });

  // Tables sorted by tag (uppercase sorts first).
  const tables: [string, number[]][] = [
    ['OS/2', os2],
    ['cmap', cmap],
    ['glyf', glyf],
    ['head', head],
    ['hhea', hhea],
    ['hmtx', hmtx],
    ['loca', loca],
    ['maxp', maxp],
    ['name', name],
    ['post', post],
  ];

  const out = new Writer();
  const n = tables.length;
  const entrySelector = Math.floor(Math.log2(n));
  const searchRange = 2 ** entrySelector * 16;
  out.u32(0x00010000);
  out.u16(n);
  out.u16(searchRange);
  out.u16(entrySelector);
  out.u16(n * 16 - searchRange);

  let offset = 12 + n * 16;
  const headOffsetRef: { at: number } = { at: 0 };
  for (const [tag, data] of tables) {
    out.tag(tag);
    out.u32(checksum(data));
    out.u32(offset);
    out.u32(data.length);
    if (tag === 'head') headOffsetRef.at = offset;
    offset += data.length + ((4 - (data.length % 4)) % 4);
  }
  for (const [, data] of tables) {
    for (const b of data) out.bytes.push(b);
    while (out.bytes.length % 4) out.u8(0);
  }

  const bytes = Uint8Array.from(out.bytes);
  const adjustment = (0xb1b0afba - checksum(out.bytes)) >>> 0;
  const at = headOffsetRef.at + 8;
  bytes[at] = adjustment >>> 24;
  bytes[at + 1] = (adjustment >>> 16) & 0xff;
  bytes[at + 2] = (adjustment >>> 8) & 0xff;
  bytes[at + 3] = adjustment & 0xff;
  return bytes;
}
