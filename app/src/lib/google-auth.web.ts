/**
 * Google sign-in for FourScan Web, using Google Identity Services (token model).
 * The access token carries openid/email/profile + drive.file; the backend verifies it.
 */
import { DRIVE_SCOPE, GOOGLE_WEB_CLIENT_ID } from './config';

export type GoogleCredential = { idToken?: string; accessToken?: string };

type TokenResponse = { access_token: string; expires_in: number; error?: string; scope: string };
type TokenClient = { requestAccessToken: (o?: { prompt?: string }) => void };
type Gis = {
  accounts: {
    oauth2: {
      initTokenClient: (cfg: {
        client_id: string;
        scope: string;
        callback: (r: TokenResponse) => void;
        error_callback?: (e: { type: string; message?: string }) => void;
      }) => TokenClient;
      hasGrantedAllScopes: (r: TokenResponse, ...scopes: string[]) => boolean;
      revoke: (token: string, done?: () => void) => void;
    };
  };
};

const TOKEN_KEY = 'fourscan.google';
const SCOPES = ['openid', 'email', 'profile', DRIVE_SCOPE].join(' ');

export const googleAuthAvailable = true;
export const googleAuthUnavailableReason = '';

let scriptPromise: Promise<Gis> | null = null;

function loadGis(): Promise<Gis> {
  const w = window as unknown as { google?: Gis };
  if (w.google?.accounts?.oauth2) return Promise.resolve(w.google);
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve((window as unknown as { google: Gis }).google);
    s.onerror = () => reject(new Error('Could not load Google sign-in.'));
    document.head.appendChild(s);
  });
  return scriptPromise;
}

type Stored = { token: string; expiresAt: number };

function readStored(): Stored | null {
  try {
    const raw = window.sessionStorage.getItem(TOKEN_KEY);
    const v = raw ? (JSON.parse(raw) as Stored) : null;
    return v && v.expiresAt - 60_000 > Date.now() ? v : null;
  } catch {
    return null;
  }
}

async function requestToken(prompt: '' | 'consent' | 'select_account'): Promise<string> {
  if (!GOOGLE_WEB_CLIENT_ID) throw new Error('EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID is not set.');
  const gis = await loadGis();
  return new Promise((resolve, reject) => {
    const client = gis.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_WEB_CLIENT_ID,
      scope: SCOPES,
      callback: (r) => {
        if (r.error) return reject(new Error(r.error));
        if (!gis.accounts.oauth2.hasGrantedAllScopes(r, DRIVE_SCOPE)) {
          return reject(new Error('Please allow FourScan to see the files it created in your Drive.'));
        }
        const stored: Stored = { token: r.access_token, expiresAt: Date.now() + r.expires_in * 1000 };
        window.sessionStorage.setItem(TOKEN_KEY, JSON.stringify(stored));
        resolve(r.access_token);
      },
      error_callback: (e) => reject(new Error(e.message ?? e.type)),
    });
    client.requestAccessToken({ prompt });
  });
}

export async function signInWithGoogle(): Promise<GoogleCredential | null> {
  return { accessToken: await requestToken('select_account') };
}

export async function restoreGoogle(): Promise<boolean> {
  return readStored() !== null;
}

/** Returns the cached token, or asks Google again (may open a popup). */
export async function getAccessToken(): Promise<string> {
  return readStored()?.token ?? requestToken('');
}

export async function signOutGoogle(options: { revoke?: boolean } = {}): Promise<void> {
  const stored = readStored();
  window.sessionStorage.removeItem(TOKEN_KEY);
  if (options.revoke && stored) {
    const gis = await loadGis();
    gis.accounts.oauth2.revoke(stored.token);
  }
}
