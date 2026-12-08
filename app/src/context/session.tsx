import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { ApiError, api, type Me, type UserSettings } from '@/lib/api';
import { isWeb } from '@/lib/config';
import { ensureFolders, findFolders, writeMarker } from '@/lib/drive';
import {
  getAccessToken,
  restoreGoogle,
  signInWithGoogle,
  signOutGoogle,
} from '@/lib/google-auth';
import { storage } from '@/lib/storage';

type Status = 'loading' | 'signedOut' | 'signedIn' | 'preview';

type SessionValue = {
  status: Status;
  me: Me | null;
  apiToken: string | null;
  signIn: () => Promise<boolean>;
  signOut: () => Promise<void>;
  enterPreview: () => void;
  setupDrive: () => Promise<void>;
  updateSettings: (patch: Partial<UserSettings>) => Promise<void>;
  deleteAccount: () => Promise<void>;
  googleToken: () => Promise<string>;
};

const TOKEN_KEY = 'fourscan.session';
const ME_KEY = 'fourscan.me';

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [apiToken, setApiToken] = useState<string | null>(null);

  const remember = useCallback(async (token: string, user: Me) => {
    await storage.set(TOKEN_KEY, token);
    await storage.set(ME_KEY, JSON.stringify(user));
    setApiToken(token);
    setMe(user);
  }, []);

  const clear = useCallback(async () => {
    await storage.remove(TOKEN_KEY);
    await storage.remove(ME_KEY);
    setApiToken(null);
    setMe(null);
    setStatus('signedOut');
  }, []);

  // Restore a previous session on launch.
  useEffect(() => {
    (async () => {
      const token = await storage.get(TOKEN_KEY);
      if (!token || !(await restoreGoogle().catch(() => false))) {
        setStatus('signedOut');
        return;
      }
      try {
        await remember(token, await api.me(token));
        setStatus('signedIn');
      } catch (e) {
        const cached = await storage.get(ME_KEY);
        if (e instanceof ApiError && e.status === 0 && cached) {
          // Offline: keep working with the cached profile.
          setApiToken(token);
          setMe(JSON.parse(cached) as Me);
          setStatus('signedIn');
        } else {
          await clear();
        }
      }
    })();
  }, [remember, clear]);

  const signIn = useCallback(async () => {
    const cred = await signInWithGoogle();
    if (!cred) return false;
    const { token, user } = await api.signIn(
      cred.idToken ? { id_token: cred.idToken } : { access_token: cred.accessToken },
    );
    await remember(token, user);
    setStatus('signedIn');
    return true;
  }, [remember]);

  const signOut = useCallback(async () => {
    await signOutGoogle({ revoke: true });
    await clear();
  }, [clear]);

  const setupDrive = useCallback(async () => {
    if (!apiToken) throw new Error('Not signed in.');
    const gToken = await getAccessToken();
    let folders;
    if (isWeb) {
      // FourScan Web is read-only: it only looks for folders the phone app created.
      folders = await findFolders(gToken);
      if (!folders) {
        throw new Error(
          'No FourScan folder found in this Google Drive yet. Scan your first document with the FourScan app on your phone.',
        );
      }
    } else {
      folders = await ensureFolders(gToken);
      await writeMarker(gToken, folders.root_id);
    }
    await remember(apiToken, await api.saveDrive(apiToken, folders));
  }, [apiToken, remember]);

  const updateSettings = useCallback(
    async (patch: Partial<UserSettings>) => {
      if (!apiToken) return;
      await remember(apiToken, await api.updateSettings(apiToken, patch));
    },
    [apiToken, remember],
  );

  const deleteAccount = useCallback(async () => {
    if (apiToken) await api.deleteAccount(apiToken);
    await signOutGoogle({ revoke: true });
    await clear();
  }, [apiToken, clear]);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      me,
      apiToken,
      signIn,
      signOut,
      enterPreview: () => setStatus('preview'),
      setupDrive,
      updateSettings,
      deleteAccount,
      googleToken: getAccessToken,
    }),
    [status, me, apiToken, signIn, signOut, setupDrive, updateSettings, deleteAccount],
  );

  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession() {
  const ctx = use(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
