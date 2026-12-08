/** Where the signed-in session is kept on the device; shared with the background upload task. */
import type { Me } from './api';
import { storage } from './storage';

export const TOKEN_KEY = 'fourscan.session';
export const ME_KEY = 'fourscan.me';

export async function loadStoredSession(): Promise<{ token: string; me: Me } | null> {
  const [token, me] = await Promise.all([storage.get(TOKEN_KEY), storage.get(ME_KEY)]);
  if (!token || !me) return null;
  try {
    return { token, me: JSON.parse(me) as Me };
  } catch {
    return null;
  }
}
