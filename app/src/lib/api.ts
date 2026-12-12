import { API_URL } from './config';

export type DriveConfig = {
  root_id: string;
  docs_id: string;
  photos_id: string;
  connected_at?: string;
};

export type UserSettings = {
  wifi_only: boolean;
  ai_enabled: boolean;
  category_subfolders: boolean;
  keep_local_days: number;
};

export type Me = {
  id: string;
  email: string;
  name: string | null;
  avatar: string | null;
  drive: DriveConfig | null;
  settings: UserSettings;
};

export type IndexedDocument = {
  id: string;
  drive_file_id: string;
  kind: 'pdf' | 'jpeg';
  title: string;
  category: string;
  pages: number;
  size: number;
  sha256: string | null;
  summary: string[];
  key_fields: Record<string, string>;
  /** The FourScan server keeps this document's text, so it can be asked about. */
  has_text?: boolean;
  created_at: string;
};

export type DocumentInput = Omit<IndexedDocument, 'id' | 'created_at' | 'has_text' | 'summary' | 'key_fields'> & {
  summary?: string[];
  key_fields?: Record<string, string>;
  ocr_excerpt?: string | null;
  /** Full text per page; the server keeps it only when AI is on. */
  ocr_pages?: string[] | null;
};

export type Analysis = {
  title: string;
  category: string;
  summary: string[];
  key_fields: Record<string, string>;
  language: string;
  /** Which AI answered: 'on-device', 'groq', 'cerebras' or 'gemini'. */
  provider?: string;
};

export type ChatTurn = { role: 'user' | 'model'; text: string };
export type AskAnswer = { answer: string; pages: number[]; provider?: string };

/** What the server allows for AI in the user's country (backend/app/ai_policy.py). */
export type AiPolicy = {
  country: string | null;
  region: 'standard' | 'gdpr' | 'unavailable';
  providers: string[];
  cloud_allowed: boolean;
  message: string;
};

export type AiUsage = {
  month: string;
  analyses_used: number;
  analyses_limit: number;
  chats_used: number;
  chats_limit: number;
  /** False when the server has no AI key set up. */
  available: boolean;
  policy?: AiPolicy;
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The phone's region setting (e.g. "IN" from "en-IN"). The server uses it to decide which AI
 * services may see the user's scans, unless a proxy in front of it reports the IP country.
 */
const COUNTRY = (() => {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    return /[-_]([A-Z]{2})(?:[-_]|$)/.exec(locale)?.[1] ?? '';
  } catch {
    return '';
  }
})();

async function request<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api${path}`, {
      ...rest,
      headers: {
        'Content-Type': 'application/json',
        ...(COUNTRY ? { 'X-FourScan-Country': COUNTRY } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    });
  } catch {
    throw new ApiError(0, `Cannot reach the FourScan server at ${API_URL}.`);
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
    } catch {}
    throw new ApiError(res.status, detail);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export const api = {
  signIn: (body: { id_token?: string; access_token?: string }) =>
    request<{ token: string; user: Me }>('/auth/google', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  me: (token: string) => request<Me>('/me', { token }),
  saveDrive: (token: string, drive: Omit<DriveConfig, 'connected_at'>) =>
    request<Me>('/me/drive', { method: 'PUT', token, body: JSON.stringify(drive) }),
  updateSettings: (token: string, settings: Partial<UserSettings>) =>
    request<Me>('/me/settings', { method: 'PATCH', token, body: JSON.stringify(settings) }),
  deleteAccount: (token: string) => request<void>('/me', { method: 'DELETE', token }),
  indexDocument: (token: string, doc: DocumentInput) =>
    request<IndexedDocument>('/documents', { method: 'POST', token, body: JSON.stringify(doc) }),
  documentsFor: (token: string, driveIds: string[]) =>
    request<IndexedDocument[]>(
      `/documents?limit=200&drive_ids=${encodeURIComponent(driveIds.join(','))}`,
      { token },
    ),
  getDocument: (token: string, id: string) =>
    request<IndexedDocument>(`/documents/${encodeURIComponent(id)}`, { token }),
  deleteDocument: (token: string, id: string) =>
    request<void>(`/documents/${encodeURIComponent(id)}`, { method: 'DELETE', token }),
  aiUsage: (token: string) => request<AiUsage>('/ai/usage', { token }),
  analyze: (token: string, body: { kind: 'pdf' | 'jpeg'; pages: string[] }) =>
    request<Analysis>('/ai/analyze', { method: 'POST', token, body: JSON.stringify(body) }),
  ask: (token: string, id: string, body: { question: string; history: ChatTurn[] }) =>
    request<AskAnswer>(`/documents/${encodeURIComponent(id)}/ask`, {
      method: 'POST',
      token,
      body: JSON.stringify(body),
    }),
};
