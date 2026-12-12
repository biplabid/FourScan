import * as Network from 'expo-network';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useSession } from '@/context/session';
import { registerBackgroundUploads, unregisterBackgroundUploads } from '@/lib/background-upload';
import { loadQueue, runQueue, setUploadContextProvider } from '@/lib/upload-queue';

/** Runs the upload queue whenever it can make progress. Mount once, inside SessionProvider. */
export function useUploadManager() {
  const { status, me, apiToken, googleToken } = useSession();
  const drive = me?.drive ?? null;
  const wifiOnly = me?.settings.wifi_only ?? false;
  const signedIn = status === 'signedIn';

  useEffect(() => {
    void loadQueue();
  }, []);

  useEffect(() => {
    if (signedIn && drive && apiToken) {
      setUploadContextProvider(async () => ({ googleToken, apiToken, folders: drive, wifiOnly }));
      void registerBackgroundUploads();
      void runQueue();
    } else {
      setUploadContextProvider(null);
      if (status === 'signedOut') void unregisterBackgroundUploads();
    }
  }, [signedIn, status, drive, apiToken, googleToken, wifiOnly]);

  useEffect(() => {
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') void runQueue();
    });
    const net = Network.addNetworkStateListener(() => runQueue());
    return () => {
      app.remove();
      net.remove();
    };
  }, []);
}
