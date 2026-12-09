/** Turns a model's JSON answer into an Analysis (shared by on-device AI; tested in Node). */
import type { Analysis } from './api';
import { CATEGORIES } from './categories';

export function parseAnalysis(raw: string): Analysis | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  const title = String(value.title ?? '')
    .replace(/[\\/]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^["'.\s]+|["'.\s]+$/g, '')
    .slice(0, 120);
  if (!title) return null;
  const category = (CATEGORIES as readonly string[]).includes(String(value.category))
    ? String(value.category)
    : 'other';
  const summary = (Array.isArray(value.summary) ? value.summary : [])
    .map((s) => String(s).trim())
    .filter(Boolean)
    .slice(0, 4);
  const keyFields: Record<string, string> = {};
  const items = Array.isArray(value.key_fields)
    ? value.key_fields
    : value.key_fields && typeof value.key_fields === 'object'
      ? Object.entries(value.key_fields).map(([label, v]) => ({ label, value: v }))
      : [];
  for (const item of items as { label?: unknown; value?: unknown }[]) {
    const label = String(item?.label ?? '').trim().slice(0, 60);
    const v = String(item?.value ?? '').trim().slice(0, 200);
    if (label && v && Object.keys(keyFields).length < 8) keyFields[label] = v;
  }
  return {
    title,
    category,
    summary,
    key_fields: keyFields,
    language: String(value.language ?? '').slice(0, 8),
    provider: 'on-device',
  };
}
