import { useCallback, useEffect, useRef } from 'react';
import { nowIso } from '../db/db';
import { createRecord, updateRecord } from '../db/repo';

const IDLE_MS = 180_000;

/** Misst die Lesezeit. Gezählt wird nur, solange die App sichtbar ist und bedient wird. */
export function useReadingTime(userId: string, bookId: string): (pages: number) => void {
  const pages = useRef(0);
  const count = useCallback((n: number) => { pages.current += n; }, []);

  useEffect(() => {
    const startedAt = nowIso();
    let seconds = 0;
    let id: string | null = null;
    let lastActive = Date.now();
    let saved = '';
    let chain = Promise.resolve();
    const active = () => { lastActive = Date.now(); };
    const save = () => {
      const state = `${seconds}|${pages.current}`;
      if (seconds < 10 || state === saved) return;
      saved = state;
      const values = { seconds, pagesRead: pages.current };
      chain = chain.then(async () => {
        if (id) await updateRecord('sessions', id, values);
        else id = (await createRecord('sessions', { userId, bookId, startedAt, ...values })).id;
      }).catch(console.error);
    };
    const tick = window.setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastActive < IDLE_MS) seconds++;
      if (seconds % 30 === 0) save();
    }, 1000);
    const onHide = () => { if (document.visibilityState === 'hidden') save(); };
    const events = ['pointerdown', 'keydown', 'scroll'] as const;
    events.forEach((e) => window.addEventListener(e, active, { capture: true, passive: true }));
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.clearInterval(tick);
      events.forEach((e) => window.removeEventListener(e, active, { capture: true }));
      document.removeEventListener('visibilitychange', onHide);
      save();
    };
  }, [userId, bookId]);
  return count;
}
