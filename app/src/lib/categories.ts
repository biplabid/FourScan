/**
 * Document categories, shared with the backend (backend/app/ai.py CATEGORIES).
 * With AI on, Gemini picks one; otherwise a keyword guess does, which is right less often but
 * works offline and sends nothing anywhere.
 */

export const CATEGORIES = [
  'receipt',
  'invoice',
  'bill',
  'bank',
  'tax',
  'identity',
  'medical',
  'insurance',
  'legal',
  'property',
  'vehicle',
  'education',
  'work',
  'travel',
  'warranty',
  'letter',
  'notes',
  'other',
] as const;

export type Category = (typeof CATEGORIES)[number];

const LABELS: Record<string, string> = {
  receipt: 'Receipt',
  invoice: 'Invoice',
  bill: 'Bill',
  bank: 'Bank',
  tax: 'Tax',
  identity: 'ID',
  medical: 'Medical',
  insurance: 'Insurance',
  legal: 'Legal',
  property: 'Property',
  vehicle: 'Vehicle',
  education: 'Education',
  work: 'Work',
  travel: 'Travel',
  warranty: 'Warranty',
  letter: 'Letter',
  notes: 'Notes',
  other: 'Other',
  // Older scans, indexed before categories existed.
  document: 'Document',
  photo: 'Photo',
};

export function categoryLabel(category: string | null | undefined) {
  return (category && LABELS[category]) || 'Document';
}

// Ordered: the first category with enough hits wins, so specific ones come first.
const RULES: [Category, RegExp][] = [
  ['identity', /\b(aadhaa?r|passport|driving licen[cs]e|voter id|pan card|permanent account number|date of birth|identity card)\b/gi],
  ['tax', /\b(income tax|form 16|form 26as|itr[- ]?\d|tds|assessment year|tax return|w-2|1099)\b/gi],
  ['insurance', /\b(insurance|policy (no|number)|premium|insured|sum assured|claim no)\b/gi],
  ['medical', /\b(patient|hospital|clinic|diagnosis|prescription|rx|dr\.|doctor|pathology|laboratory|discharge summary|mg\b|tablet)\b/gi],
  ['bank', /\b(bank statement|account statement|opening balance|closing balance|ifsc|cheque|passbook|neft|imps|upi ref)\b/gi],
  ['bill', /\b(bill (date|no|number)|due date|amount due|pay by|billing period|units consumed|electricity|postpaid|broadband|water bill|gas bill)\b/gi],
  ['invoice', /\b(tax invoice|invoice (no|number|date)|gstin|hsn|bill to|ship to|purchase order)\b/gi],
  ['receipt', /\b(receipt|cash memo|thank you for (shopping|your purchase)|change due|subtotal|total paid|qty)\b/gi],
  ['warranty', /\b(warranty|guarantee card|serial no|model no)\b/gi],
  ['vehicle', /\b(registration certificate|chassis|engine no|puc|vehicle|rc book)\b/gi],
  ['property', /\b(sale deed|rent agreement|lease|tenant|landlord|property tax|khata|mutation)\b/gi],
  ['legal', /\b(agreement|affidavit|hereby|whereas|notary|court|witness(eth)?|power of attorney)\b/gi],
  ['travel', /\b(boarding pass|pnr|e-?ticket|itinerary|flight|departure|arrival|hotel booking)\b/gi],
  ['education', /\b(marksheet|mark sheet|certificate of|university|school|college|semester|grade|roll no)\b/gi],
  ['work', /\b(offer letter|appointment letter|salary slip|payslip|pay slip|employee (id|code)|relieving letter)\b/gi],
  ['letter', /\b(dear (sir|madam|mr|ms)|yours (sincerely|faithfully)|subject:)\b/gi],
];

/** Best keyword guess, or 'other'. */
export function guessCategory(text: string): Category {
  let best: Category = 'other';
  let bestHits = 1; // needs at least two distinct hits to beat 'other'
  for (const [category, pattern] of RULES) {
    const hits = new Set((text.match(pattern) ?? []).map((m) => m.toLowerCase())).size;
    if (hits > bestHits) {
      best = category;
      bestHits = hits;
    }
  }
  return best;
}

// Headings that say what a document is, not who it is from.
const GENERIC =
  /\b(tax invoice|invoice|receipt|cash memo|statement|dear|subject|date|bill to|ship to|page|original|duplicate|copy|to whom|yours|sincerely|faithfully|gstin|hsn|qty|total|amount|no|number)\b|:/i;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Offline name for a scan: the issuer (first plausible heading line), the category and the
 * scan month, e.g. "Airtel bill Mar 2026". Null when the text gives nothing useful.
 */
export function guessTitle(text: string, category: Category, date: Date): string | null {
  if (category === 'other') return null;
  const issuer = text
    .split('\n')
    .slice(0, 8)
    .filter((l) => !GENERIC.test(l))
    .map((l) => l.replace(/[^\p{L}\p{N} &.'-]/gu, ' ').replace(/\s+/g, ' ').trim())
    .find((l) => /\p{L}{3}/u.test(l) && l.length >= 3 && l.length <= 32 && !/\d{3}/.test(l));
  const label = categoryLabel(category).toLowerCase();
  const when = `${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
  const head = issuer ? titleCase(issuer.split(' ').slice(0, 4).join(' ')) : categoryLabel(category);
  return issuer ? `${head} ${label} ${when}` : `${head} ${when}`;
}

function titleCase(s: string) {
  // Shouts like "AIRTEL POSTPAID" become "Airtel Postpaid"; mixed case is kept.
  return s === s.toUpperCase() ? s.toLowerCase().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase()) : s;
}
