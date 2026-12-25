/** Aktives Benutzerprofil dieses Geräts. */
const KEY = 'ereader.currentUser';
const listeners = new Set<() => void>();
let current: string | null = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY);

export const getCurrentUserId = (): string | null => current;

export function setCurrentUserId(id: string | null): void {
  current = id;
  if (typeof localStorage !== 'undefined') {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  }
  listeners.forEach((l) => l());
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
