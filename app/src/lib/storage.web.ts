/** Browser variant of storage.ts: sessionStorage, so a session ends with the browser tab. */
function store(): Storage | null {
  return typeof window === 'undefined' ? null : window.sessionStorage;
}

export const storage = {
  get: async (key: string) => store()?.getItem(key) ?? null,
  set: async (key: string, value: string) => store()?.setItem(key, value),
  remove: async (key: string) => store()?.removeItem(key),
};
