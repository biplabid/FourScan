/**
 * When the scanner opens by itself: on app start (if the user wants that) and whenever the
 * Scan tab is selected. Returning from Review without saving does not reopen it.
 */
import { storage } from './storage';

const KEY = 'fourscan.pref.cameraOnLaunch';

export async function getCameraOnLaunch(): Promise<boolean> {
  return (await storage.get(KEY).catch(() => null)) !== 'off';
}

export async function setCameraOnLaunch(on: boolean) {
  await storage.set(KEY, on ? 'on' : 'off');
}

let launchHandled = false;
/** True only the first time it is called in this app session. */
export function takeAppLaunch(): boolean {
  if (launchHandled) return false;
  launchHandled = true;
  return true;
}

let suppressed = false;
/** Review was opened; if the user comes back from it, do not reopen the scanner. */
export function suppressAutoOpen() {
  suppressed = true;
}
/** Review saved and left the Scan tab: the next visit should open the scanner again. */
export function allowAutoOpen() {
  suppressed = false;
}
export function consumeSuppressed(): boolean {
  const s = suppressed;
  suppressed = false;
  return s;
}
