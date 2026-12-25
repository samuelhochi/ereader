import { useLiveQuery } from 'dexie-react-hooks';
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode,
} from 'react';
import type { User, UserSettings } from '../domain/types';
import { db, DEFAULT_SETTINGS } from '../db/db';
import { can, redo, undo } from '../db/repo';
import { getCurrentUserId, subscribeSession } from '../db/session';
import { Button, Sheet } from './components';

/* ---------- Navigation ---------- */

const subscribeHash = (l: () => void) => {
  window.addEventListener('hashchange', l);
  return () => window.removeEventListener('hashchange', l);
};
export const go = (path: string) => { window.location.hash = `/${path}`; };
export function useRoute(): string[] {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash);
  return useMemo(() => {
    const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    return parts.length ? parts : ['library'];
  }, [hash]);
}

/* ---------- Hinweise und Rückfragen ---------- */

interface Toast { id: number; text: string; tone: 'info' | 'error'; undoable: boolean }
interface ConfirmRequest { title: string; text: string; action: string; danger: boolean; resolve: (ok: boolean) => void }
interface Feedback {
  toast: (text: string, options?: { undoable?: boolean }) => void;
  fail: (error: unknown) => void;
  confirm: (r: Omit<ConfirmRequest, 'resolve' | 'danger'> & { danger?: boolean }) => Promise<boolean>;
  /** Führt eine Aktion aus und zeigt Fehler verständlich an. */
  run: (action: () => Promise<unknown>, success?: string, options?: { undoable?: boolean }) => Promise<boolean>;
}
const FeedbackContext = createContext<Feedback | null>(null);
export function useFeedback(): Feedback {
  const value = useContext(FeedbackContext);
  if (!value) throw new Error('FeedbackProvider fehlt');
  return value;
}

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const counter = useRef(0);

  const show = useCallback((text: string, tone: Toast['tone'], undoable = false) => {
    const id = ++counter.current;
    setToasts((list) => [...list.slice(-1), { id, text, tone, undoable }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), tone === 'error' ? 9000 : 6000);
  }, []);

  const value = useMemo<Feedback>(() => {
    const fail = (error: unknown) => {
      console.error(error);
      const quota = error instanceof Error && /quota/i.test(`${error.name} ${error.message}`);
      show(quota ? 'Der Speicher ist voll. Lösche Fotos von Buchseiten oder leere den Papierkorb.'
        : error instanceof Error && error.message ? error.message : 'Das hat nicht funktioniert.', 'error');
    };
    return {
      fail,
      toast: (text, options) => show(text, 'info', options?.undoable),
      confirm: (r) => new Promise((resolve) => setRequest({ danger: false, ...r, resolve })),
      run: async (action, success, options) => {
        try {
          await action();
          if (success) show(success, 'info', options?.undoable);
          return true;
        } catch (error) {
          fail(error);
          return false;
        }
      },
    };
  }, [show]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return;
      const key = e.key.toLowerCase();
      const isRedo = key === 'y' || (key === 'z' && e.shiftKey);
      if (!isRedo && key !== 'z') return;
      e.preventDefault();
      void (isRedo ? redo() : undo()).then(
        (label) => label && show(`${isRedo ? 'Wiederholt' : 'Rückgängig'}: ${label}`, 'info'), value.fail);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [show, value]);

  const answer = (ok: boolean) => { request?.resolve(ok); setRequest(null); };
  return (
    <FeedbackContext.Provider value={value}>
      {children}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-2 px-4 md:bottom-8">
        {toasts.map((t) => (
          <div key={t.id} className={`fade-in pointer-events-auto flex max-w-md items-center gap-3 rounded-xl px-4 py-3 text-sm shadow-lg ${t.tone === 'error' ? 'bg-danger text-bg' : 'bg-ink text-bg'}`}>
            <span>{t.text}</span>
            {t.undoable && (
              <button className="min-h-8 shrink-0 font-semibold underline" onClick={() => {
                setToasts((l) => l.filter((x) => x.id !== t.id));
                void value.run(undo, 'Rückgängig gemacht');
              }}>Rückgängig</button>
            )}
          </div>
        ))}
      </div>
      {request && (
        <Sheet title={request.title} onClose={() => answer(false)}>
          <p className="mb-5 text-muted">{request.text}</p>
          <div className="flex justify-end gap-2">
            <Button onClick={() => answer(false)}>Abbrechen</Button>
            <Button variant={request.danger ? 'danger' : 'primary'} onClick={() => answer(true)}>{request.action}</Button>
          </div>
        </Sheet>
      )}
    </FeedbackContext.Provider>
  );
}

/* ---------- Aktives Profil ---------- */

export const useUserId = () => useSyncExternalStore(subscribeSession, getCurrentUserId);

interface Session { user: User; settings: UserSettings; canEdit: boolean; canManage: boolean }
const SessionContext = createContext<Session | null>(null);
export function useSession(): Session {
  const value = useContext(SessionContext);
  if (!value) throw new Error('SessionProvider fehlt');
  return value;
}

/** Zeigt `fallback`, solange kein gültiges Profil gewählt ist. */
export function SessionProvider({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const id = useUserId();
  const user = useLiveQuery(async () => (id ? (await db.users.get(id)) ?? null : null), [id]);
  const settings = useMemo(() => ({ ...DEFAULT_SETTINGS, ...user?.settings }), [user]);

  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = settings.appearance === 'dark' || (settings.appearance === 'system' && query.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#111113' : '#ffffff');
    };
    apply();
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, [settings.appearance]);

  if (user === undefined) return null;
  if (!user || user.deletedAt) return fallback;
  return (
    <SessionContext.Provider value={{ user, settings, canEdit: can(user.role, 'edit'), canManage: can(user.role, 'manage') }}>
      {children}
    </SessionContext.Provider>
  );
}
