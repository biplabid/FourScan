/**
 * FourScan's PDF writer (architecture §6): a searchable PDF/A-2b file.
 *
 *  ③ each page image is the scanner's JPEG, embedded as-is (DCTDecode, no re-compression);
 *  ② on top, an invisible OCR text layer (render mode 3) in an embedded glyphless font;
 *  ① document level: XMP metadata with the PDF/A identification, and an sRGB OutputIntent.
 *
 * Runs in plain JavaScript on the phone, so it works offline and needs no native PDF library.
 */
import { ASCENT, DESCENT, FONT_NAME, GLYPH_ADVANCE, UNITS_PER_EM, buildGlyphlessFont } from './glyphless-font';
import { jpegInfo } from './jpeg';
import { SRGB_ICC_BASE64 } from './srgb-icc';

/** A recognised word in image pixels: [left, top, width, height] relative to an image of ocrWidth × ocrHeight. */
export type PdfWord = { text: string; box: [number, number, number, number] };
export type PdfLine = { words: PdfWord[] };
export type PdfText = { width: number; height: number; lines: PdfLine[] };
export type PdfPage = { jpeg: Uint8Array; text?: PdfText | null };
export type PdfMeta = { title: string; creator?: string; createdAt?: Date; keywords?: string[] };

/** A4 short side in points. Pages keep the image's aspect ratio; the short side matches A4. */
const A4_SHORT = 595.28;
const PRODUCER = 'FourScan';

function ascii(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

export function utf8(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

function base64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function hex4(n: number) {
  return n.toString(16).padStart(4, '0').toUpperCase();
}

/** A PDF text string as UTF-16BE hex, so any title (Bengali, accents, emoji) survives. */
export function pdfTextString(s: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += hex4(s.charCodeAt(i));
  return `<${hex}>`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Info-dictionary date; must describe the same instant as the XMP date (PDF/A). */
export function pdfDate(d: Date): string {
  return `(D:${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}${pad2(d.getUTCHours())}${pad2(
    d.getUTCMinutes(),
  )}${pad2(d.getUTCSeconds())}+00'00')`;
}

export function xmpDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:${pad2(
    d.getUTCMinutes(),
  )}:${pad2(d.getUTCSeconds())}+00:00`;
}

function xmlEscape(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Characters PDF/A forbids in ToUnicode values, and control characters that carry no text. */
function usable(ch: string) {
  const c = ch.codePointAt(0)!;
  return c >= 0x20 && c !== 0x7f && c !== 0xfeff && c !== 0xfffe && c !== 0xffff && !(c >= 0xd800 && c <= 0xdfff);
}

function randomHex(bytes: number): string {
  let s = '';
  for (let i = 0; i < bytes; i++) s += Math.floor(Math.random() * 256).toString(16).padStart(2, '0');
  return s.toUpperCase();
}

const num = (n: number) => {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};

export function pageSize(width: number, height: number): { w: number; h: number } {
  const r = (n: number) => Math.round(n * 100) / 100;
  return width <= height
    ? { w: A4_SHORT, h: r((A4_SHORT * height) / width) }
    : { w: r((A4_SHORT * width) / height), h: A4_SHORT };
}

function xmpPacket(meta: PdfMeta, date: Date): Uint8Array {
  const d = xmpDate(date);
  const keywords = meta.keywords?.length
    ? `<pdf:Keywords>${xmlEscape(meta.keywords.join(', '))}</pdf:Keywords>`
    : '';
  const xml =
    `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>\n` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">\n` +
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n` +
    `<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" ` +
    `xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" ` +
    `xmlns:pdf="http://ns.adobe.com/pdf/1.3/">\n` +
    `<pdfaid:part>2</pdfaid:part>\n<pdfaid:conformance>B</pdfaid:conformance>\n` +
    `<dc:format>application/pdf</dc:format>\n` +
    `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(meta.title)}</rdf:li></rdf:Alt></dc:title>\n` +
    `<xmp:CreatorTool>${xmlEscape(meta.creator ?? 'FourScan')}</xmp:CreatorTool>\n` +
    `<xmp:CreateDate>${d}</xmp:CreateDate>\n<xmp:ModifyDate>${d}</xmp:ModifyDate>\n<xmp:MetadataDate>${d}</xmp:MetadataDate>\n` +
    `<pdf:Producer>${PRODUCER}</pdf:Producer>${keywords}\n` +
    `</rdf:Description>\n</rdf:RDF>\n</x:xmpmeta>\n` +
    `<?xpacket end="w"?>`;
  return utf8(xml);
}

/** Maps each distinct character in the document to a font code (1, 2, 3 …). */
class CharCodes {
  private codes = new Map<string, number>();
  code(ch: string): number {
    let c = this.codes.get(ch);
    if (c === undefined) {
      c = this.codes.size + 1;
      if (c > 0xfffe) throw new Error('Too many distinct characters for one PDF.');
      this.codes.set(ch, c);
    }
    return c;
  }
  get size() {
    return this.codes.size;
  }
  /** ToUnicode CMap stream content. */
  toUnicode(): string {
    const entries = [...this.codes].map(([ch, code]) => {
      let u = '';
      for (let i = 0; i < ch.length; i++) u += hex4(ch.charCodeAt(i));
      return `<${hex4(code)}> <${u}>`;
    });
    let body = '';
    for (let i = 0; i < entries.length; i += 100) {
      const block = entries.slice(i, i + 100);
      body += `${block.length} beginbfchar\n${block.join('\n')}\nendbfchar\n`;
    }
    return (
      '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
      '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n' +
      '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' +
      body +
      'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend'
    );
  }
}

/**
 * Invisible text for one page. Each word is stretched to its box; a trailing space keeps words
 * apart when the text is copied or indexed (Google Drive search reads this layer).
 */
function textLayer(text: PdfText, page: { w: number; h: number }, codes: CharCodes): string {
  const sx = page.w / text.width;
  const sy = page.h / text.height;
  const ops: string[] = [];
  for (const line of text.lines) {
    const words = line.words.filter((w) => w.box && w.box[2] > 0 && w.box[3] > 0);
    words.forEach((word, i) => {
      const chars = [...word.text.trim()].filter(usable);
      if (chars.length === 0) return;
      if (i < words.length - 1) chars.push(' ');
      const [left, top, width, height] = word.box;
      const size = height * sy;
      const advance = (chars.length * GLYPH_ADVANCE) / UNITS_PER_EM;
      const scaleX = (width * sx) / advance;
      const baseline = page.h - (top + height) * sy + (-DESCENT / (ASCENT - DESCENT)) * size;
      const hex = chars.map((ch) => hex4(codes.code(ch))).join('');
      ops.push(`${num(scaleX)} 0 0 ${num(size)} ${num(left * sx)} ${num(baseline)} Tm <${hex}> Tj`);
    });
  }
  return ops.length ? `BT 3 Tr /F0 1 Tf\n${ops.join('\n')}\nET\n` : '';
}

export function buildPdf(pages: PdfPage[], meta: PdfMeta): Uint8Array {
  if (pages.length === 0) throw new Error('A PDF needs at least one page.');
  const createdAt = meta.createdAt ?? new Date();

  // Lay out every page first: the font's glyph count depends on all the text.
  const codes = new CharCodes();
  const layout = pages.map((page) => {
    const info = jpegInfo(page.jpeg);
    if (info.components !== 1 && info.components !== 3) {
      throw new Error('Page images must be RGB or greyscale JPEGs.');
    }
    const size = pageSize(info.width, info.height);
    const text = page.text ? textLayer(page.text, size, codes) : '';
    return { info, size, content: `q ${num(size.w)} 0 0 ${num(size.h)} 0 0 cm /Im0 Do Q\n${text}`, hasText: !!text };
  });

  // Object numbers.
  let next = 1;
  const id = () => next++;
  const CATALOG = id();
  const PAGES = id();
  const INFO = id();
  const METADATA = id();
  const ICC = id();
  const pageIds = layout.map(() => ({ page: id(), contents: id(), image: id() }));
  const hasFont = codes.size > 0;
  const font = hasFont ? { type0: id(), cid: id(), descriptor: id(), file: id(), toUnicode: id() } : null;
  const size = next;

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (c: Uint8Array) => {
    chunks.push(c);
    length += c.length;
  };
  const text = (s: string) => push(ascii(s));
  const object = (n: number, body: string) => {
    offsets[n] = length;
    text(`${n} 0 obj\n${body}\nendobj\n`);
  };
  const stream = (n: number, dict: string, data: Uint8Array) => {
    offsets[n] = length;
    text(`${n} 0 obj\n<< ${dict}${dict ? ' ' : ''}/Length ${data.length} >>\nstream\n`);
    push(data);
    text('\nendstream\nendobj\n');
  };

  text('%PDF-1.7\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // binary marker comment

  object(
    CATALOG,
    `<< /Type /Catalog /Pages ${PAGES} 0 R /Metadata ${METADATA} 0 R ` +
      `/OutputIntents [<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) ` +
      `/Info (sRGB IEC61966-2.1) /DestOutputProfile ${ICC} 0 R >>] >>`,
  );
  object(PAGES, `<< /Type /Pages /Kids [${pageIds.map((p) => `${p.page} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  const date = pdfDate(createdAt);
  object(
    INFO,
    `<< /Title ${pdfTextString(meta.title)} /Creator ${pdfTextString(meta.creator ?? 'FourScan')} ` +
      `/Producer (${PRODUCER}) /CreationDate ${date} /ModDate ${date}` +
      (meta.keywords?.length ? ` /Keywords ${pdfTextString(meta.keywords.join(', '))}` : '') +
      ' >>',
  );
  stream(METADATA, '/Type /Metadata /Subtype /XML', xmpPacket(meta, createdAt));
  stream(ICC, '/N 3', base64Bytes(SRGB_ICC_BASE64));

  layout.forEach((page, i) => {
    const ids = pageIds[i];
    const fontRes = page.hasText && font ? ` /Font << /F0 ${font.type0} 0 R >>` : '';
    object(
      ids.page,
      `<< /Type /Page /Parent ${PAGES} 0 R /MediaBox [0 0 ${num(page.size.w)} ${num(page.size.h)}] ` +
        `/Resources << /XObject << /Im0 ${ids.image} 0 R >>${fontRes} >> /Contents ${ids.contents} 0 R >>`,
    );
    stream(ids.contents, '', utf8(page.content));
    stream(
      ids.image,
      `/Type /XObject /Subtype /Image /Width ${page.info.width} /Height ${page.info.height} ` +
        `/ColorSpace ${page.info.components === 1 ? '/DeviceGray' : '/DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode`,
      pages[i].jpeg,
    );
  });

  if (font) {
    const fontFile = buildGlyphlessFont(codes.size + 1);
    object(
      font.type0,
      `<< /Type /Font /Subtype /Type0 /BaseFont /${FONT_NAME} /Encoding /Identity-H ` +
        `/DescendantFonts [${font.cid} 0 R] /ToUnicode ${font.toUnicode} 0 R >>`,
    );
    object(
      font.cid,
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${FONT_NAME} ` +
        `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
        `/FontDescriptor ${font.descriptor} 0 R /DW ${GLYPH_ADVANCE} /CIDToGIDMap /Identity >>`,
    );
    object(
      font.descriptor,
      `<< /Type /FontDescriptor /FontName /${FONT_NAME} /Flags 4 /FontBBox [0 ${DESCENT} ${GLYPH_ADVANCE} ${ASCENT}] ` +
        `/ItalicAngle 0 /Ascent ${ASCENT} /Descent ${DESCENT} /CapHeight ${ASCENT} /StemV 80 /FontFile2 ${font.file} 0 R >>`,
    );
    stream(font.file, `/Length1 ${fontFile.length}`, fontFile);
    stream(font.toUnicode, '', ascii(codes.toUnicode()));
  }

  const xref = length;
  let table = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) table += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  const docId = randomHex(16);
  table += `trailer\n<< /Size ${size} /Root ${CATALOG} 0 R /Info ${INFO} 0 R /ID [<${docId}> <${docId}>] >>\nstartxref\n${xref}\n%%EOF\n`;
  text(table);

  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
