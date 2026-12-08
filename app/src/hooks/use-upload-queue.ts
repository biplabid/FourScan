import { useSyncExternalStore } from 'react';

import { getQueueState, subscribeQueue } from '@/lib/upload-queue';

/** Live view of the upload queue (items, progress, and why it is waiting). */
export function useUploadQueue() {
  return useSyncExternalStore(subscribeQueue, getQueueState, getQueueState);
}
