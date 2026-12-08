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
  created_at: string;
};

export type AiUsage = {
  month: string;
  analyses_used: number;
  analyses_limit: number;
  chats_used: number;
  chats_limit: number;
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api${path}`, {
      ...rest,
      headers: {
        'Content-Type': 'application/json',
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
  indexDocument: (
    token: string,
    doc: Omit<IndexedDocument, 'id' | 'created_at'>,
  ) => request<IndexedDocument>('/documents', { method: 'POST', token, body: JSON.stringify(doc) }),
  aiUsage: (token: string) => request<AiUsage>('/ai/usage', { token }),
};
