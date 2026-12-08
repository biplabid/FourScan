/**
 * Google Sign-In on Android/iOS (native SDK). See google-auth.web.ts for the browser.
 *
 * The native module is loaded lazily: it is not part of Expo Go, so importing it eagerly
 * would crash the Expo Go preview. Sign-in therefore needs a development build.
 */
import { DRIVE_SCOPE, GOOGLE_WEB_CLIENT_ID, isExpoGo } from './config';

export type GoogleCredential = { idToken?: string; accessToken?: string };

type GoogleModule = typeof import('@react-native-google-signin/google-signin');
let mod: GoogleModule | null = null;

export const googleAuthAvailable = !isExpoGo;
export const googleAuthUnavailableReason =
  'Google sign-in needs a FourScan development build; it cannot run inside Expo Go.';

function load(): GoogleModule {
  if (!googleAuthAvailable) throw new Error(googleAuthUnavailableReason);
  if (!mod) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('@react-native-google-signin/google-signin') as GoogleModule;
    mod.GoogleSignin.configure({
      // The ID token's audience is the Web client, which the backend verifies against.
      webClientId: GOOGLE_WEB_CLIENT_ID,
      scopes: [DRIVE_SCOPE],
      offlineAccess: false,
    });
  }
  return mod;
}

export async function signInWithGoogle(): Promise<GoogleCredential | null> {
  const { GoogleSignin, isSuccessResponse } = load();
  await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
  const res = await GoogleSignin.signIn();
  if (!isSuccessResponse(res)) return null;
  if (!res.data.scopes.includes(DRIVE_SCOPE)) {
    const added = await GoogleSignin.addScopes({ scopes: [DRIVE_SCOPE] });
    if (!added || !isSuccessResponse(added)) {
      throw new Error('FourScan needs access to its own Google Drive folder to save your scans.');
    }
  }
  const tokens = await GoogleSignin.getTokens();
  return { idToken: res.data.idToken ?? tokens.idToken, accessToken: tokens.accessToken };
}

/** Restores the previous Google session silently; false if the user must sign in again. */
export async function restoreGoogle(): Promise<boolean> {
  if (!googleAuthAvailable) return false;
  const { GoogleSignin } = load();
  const res = await GoogleSignin.signInSilently();
  return res.type === 'success';
}

/** A fresh Drive access token (the SDK refreshes it as needed). */
export async function getAccessToken(): Promise<string> {
  const { GoogleSignin } = load();
  const { accessToken } = await GoogleSignin.getTokens();
  return accessToken;
}

export async function signOutGoogle(options: { revoke?: boolean } = {}): Promise<void> {
  if (!googleAuthAvailable) return;
  const { GoogleSignin } = load();
  if (options.revoke) await GoogleSignin.revokeAccess().catch(() => null);
  await GoogleSignin.signOut().catch(() => null);
}
