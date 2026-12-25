import type { BookStatus, BookSummary } from '../db/library';
import type { ReadingSession } from '../domain/types';
import { localDay } from '../ui/format';

export interface StatsFilter {
  days: number;
  userId: string | null;
  category: string | null;
  status: BookStatus | null;
  language: 'de' | 'en' | null;
}
export interface Bucket { key: string; label: string; minutes: number; pages: number; cumulativePages: number }
export interface StatsResult {
  minutes: number;
  pages: number;
  activeDays: number;
  streak: number;
  previousMinutes: number;
  previousPages: number;
  buckets: Bucket[];
  perBook: Array<{ id: string; title: string; minutes: number; pages: number }>;
}

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const short = (d: Date) => `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`;

/** Berechnet die Auswertung aus den gemessenen Lesezeiten. */
export function computeStats(sessions: ReadingSession[], books: BookSummary[], filter: StatsFilter, now = new Date()): StatsResult {
  const allowed = new Map(books.filter((s) =>
    (!filter.category || s.book.category === filter.category) && (!filter.status || s.status === filter.status)
    && (!filter.language || s.book.language === filter.language)).map((s) => [s.book.id, s.book.title]));
  const unrestricted = !filter.category && !filter.status && !filter.language;
  const relevant = sessions.filter((s) => !s.deletedAt && (!filter.userId || s.userId === filter.userId) && (unrestricted || allowed.has(s.bookId)));

  const today = addDays(now, 0);
  const first = localDay(addDays(today, 1 - filter.days));
  const previousFirst = localDay(addDays(today, 1 - filter.days * 2));
  const dayOf = (s: ReadingSession) => localDay(s.startedAt);
  const inRange = relevant.filter((s) => dayOf(s) >= first);
  const before = relevant.filter((s) => dayOf(s) >= previousFirst && dayOf(s) < first);
  const minutes = (list: ReadingSession[]) => Math.round(list.reduce((sum, s) => sum + s.seconds, 0) / 60);
  const pages = (list: ReadingSession[]) => list.reduce((sum, s) => sum + s.pagesRead, 0);

  const perBucket = filter.days <= 31 ? 1 : 7;
  const buckets: Bucket[] = [];
  let cumulativePages = 0;
  for (let offset = filter.days - 1; offset >= 0; offset -= perBucket) {
    const from = addDays(today, -offset);
    const to = addDays(from, Math.min(perBucket - 1, offset));
    const [a, b] = [localDay(from), localDay(to)];
    const list = inRange.filter((s) => dayOf(s) >= a && dayOf(s) <= b);
    cumulativePages += pages(list);
    buckets.push({ key: a, label: perBucket === 1 ? short(from) : `${short(from)}–${short(to)}`, minutes: minutes(list), pages: pages(list), cumulativePages });
  }

  const activeDays = new Set(relevant.map(dayOf));
  let streak = 0;
  // Wer heute noch nicht gelesen hat, verliert die Serie erst am Ende des Tages.
  let cursor = activeDays.has(localDay(today)) ? today : addDays(today, -1);
  while (activeDays.has(localDay(cursor))) { streak++; cursor = addDays(cursor, -1); }

  const grouped = new Map<string, ReadingSession[]>();
  for (const s of inRange) grouped.set(s.bookId, [...(grouped.get(s.bookId) ?? []), s]);
  const titles = new Map(books.map((s) => [s.book.id, s.book.title]));
  return {
    minutes: minutes(inRange), pages: pages(inRange), previousMinutes: minutes(before), previousPages: pages(before),
    activeDays: new Set(inRange.map(dayOf)).size, streak, buckets,
    perBook: [...grouped].map(([id, list]) => ({ id, title: titles.get(id) ?? 'Gelöschtes Buch', minutes: minutes(list), pages: pages(list) }))
      .sort((a, b) => b.minutes - a.minutes || b.pages - a.pages),
  };
}
