/**
 * Lets Android/iOS run the upload queue while FourScan is closed (roughly every 15 minutes or
 * more, when the system allows). It reads the session from secure storage, since no screen is open.
 */
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { getAccessToken, restoreGoogle } from './google-auth';
import { loadStoredSession } from './session-store';
import { runQueue, setUploadContextProvider, type UploadContext } from './upload-queue';

export const UPLOAD_TASK = 'fourscan-upload-queue';

async function storedContext(): Promise<UploadContext | null> {
  const session = await loadStoredSession();
  if (!session?.me.drive) return null;
  if (!(await restoreGoogle().catch(() => false))) return null;
  return {
    googleToken: getAccessToken,
    apiToken: session.token,
    folders: session.me.drive,
    wifiOnly: session.me.settings.wifi_only,
  };
}

// Must be defined when the JavaScript bundle loads, before the system wakes the task.
TaskManager.defineTask(UPLOAD_TASK, async () => {
  try {
    setUploadContextProvider(storedContext);
    await runQueue();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerBackgroundUploads() {
  try {
    if (await TaskManager.isTaskRegisteredAsync(UPLOAD_TASK)) return;
    await BackgroundTask.registerTaskAsync(UPLOAD_TASK, { minimumInterval: 15 });
  } catch {
    // Unavailable (for example in Expo Go): uploads still run whenever the app is open.
  }
}

export async function unregisterBackgroundUploads() {
  try {
    if (await TaskManager.isTaskRegisteredAsync(UPLOAD_TASK)) {
      await BackgroundTask.unregisterTaskAsync(UPLOAD_TASK);
    }
  } catch {
    // Nothing to undo.
  }
}
