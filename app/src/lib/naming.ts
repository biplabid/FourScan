function stamp(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Fallback file names, when neither AI nor the text gives a better one (see categories.ts). */
export function defaultScanName(kind: 'pdf' | 'jpeg', date = new Date(), index?: number) {
  const base = kind === 'pdf' ? `FourScan_Scan_${stamp(date)}` : `FourScan_Photo_${stamp(date)}`;
  return index === undefined ? base : `${base}_${index + 1}`;
}

/** Strips characters Drive and most file systems dislike and adds the extension. */
export function withExtension(name: string, kind: 'pdf' | 'jpeg') {
  const clean = name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || defaultScanName(kind);
  const ext = kind === 'pdf' ? '.pdf' : '.jpeg';
  return clean.toLowerCase().endsWith(ext) ? clean : `${clean.replace(/\.(pdf|jpe?g)$/i, '')}${ext}`;
}

export function formatBytes(size?: string | number) {
  const n = Number(size ?? 0);
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}
