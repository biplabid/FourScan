import * as SecureStore from 'expo-secure-store';

/** Small key/value store: Keychain/Keystore on native (see storage.web.ts for the browser). */
export const storage = {
  get: (key: string) => SecureStore.getItemAsync(key),
  set: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  remove: (key: string) => SecureStore.deleteItemAsync(key),
};
