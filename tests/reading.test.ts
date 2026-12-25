import { describe, expect, it } from 'vitest';
import type { BookSummary } from '../src/db/library';
import type { Block, Page, ReadingSession } from '../src/domain/types';
import { parseCsv, toCsv } from '../src/io/exports';
import { buildChunks, buildFlow, splitByMarks } from '../src/reader/flow';
import { niceTicks } from '../src/stats/charts';
import { computeStats } from '../src/stats/stats';

const base = { createdAt: '', updatedAt: '', deletedAt: null, rev: 1, version: '1', ancestors: [], updatedBy: 'u' };
const page = (n: number, ...blocks: Block[]): Page => ({
  ...base, id: `p${n}`, bookId: 'b', label: String(n), sortKey: n, numberSource: 'detected', blocks, confidence: 90, reviewed: true, seriesId: null, seq: 0, scanAssetId: null,
});
const p = (text: string): Block => ({ kind: 'paragraph', text });

describe('Lesefluss', () => {
  it('verbindet Absätze und Silbentrennung über Seiten hinweg', () => {
    const [item, ...rest] = buildFlow([page(1, p('Sie las in der Biblio-')), page(2, p('thek bis zum Abend.'))]);
    expect(rest).toHaveLength(0);
    expect(item!.kind === 'paragraph' && item!.segments.map((s) => s.joiner + s.text).join('')).toBe('Sie las in der Bibliothek bis zum Abend.');
  });
  it('verbindet nichts, wenn Seiten dazwischen fehlen', () => {
    expect(buildFlow([page(1, p('Sie ging in')), page(5, p('das Haus.'))])).toHaveLength(2);
  });
  it('verliert beim Aufteilen keine Seite', () => {
    const pages = Array.from({ length: 95 }, (_, i) => page(i + 1, p('Ein Satz.')));
    const chunks = buildChunks(pages);
    expect(chunks.length).toBeGreaterThan(4);
    expect(chunks.flat()).toEqual(pages);
  });
  it('zerlegt Markierungen ohne Textverlust', () => {
    const parts = splitByMarks('abcdefgh', [{ start: 1, end: 4, id: 'x' }, { start: 3, end: 6, id: 'y' }]);
    expect(parts.map((x) => x.text).join('')).toBe('abcdefgh');
    expect(parts.find((x) => x.id === 'y')?.text).toBe('def');
  });
});

describe('Tabellen', () => {
  it('schreibt und liest CSV unverändert', () => {
    const sheet = { name: 'x', header: ['Titel', 'Autor'], rows: [['Semikolon; und "Zitat"', 'Zeile\n2']] };
    expect(parseCsv(toCsv(sheet))).toEqual([['Titel', 'Autor'], ['Semikolon; und "Zitat"', 'Zeile\n2']]);
  });
  it('entschärft Formeln', () => {
    expect(toCsv({ name: 'x', header: ['T'], rows: [['=1+1']] })).toContain("'=1+1");
  });
});

describe('Statistik', () => {
  const now = new Date(2026, 11, 25, 12);
  const session = (day: number, minutes: number, pages: number): ReadingSession => ({
    ...base, id: `s${day}`, userId: 'u', bookId: 'b', startedAt: new Date(2026, 11, day, 9).toISOString(), seconds: minutes * 60, pagesRead: pages,
  });
  const books = [{ book: { id: 'b', title: 'Buch', category: 'Roman', language: 'de' }, status: 'reading' }] as BookSummary[];
  const filter = { days: 7, userId: 'u', category: null, status: null, language: null };
  it('summiert, vergleicht und zählt Lesetage in Folge', () => {
    const r = computeStats([session(25, 10, 5), session(24, 20, 8), session(22, 5, 1), session(15, 30, 9)], books, filter, now);
    expect(r).toMatchObject({ minutes: 35, pages: 14, previousMinutes: 30, activeDays: 3, streak: 2 });
    expect(r.buckets).toHaveLength(7);
    expect(r.buckets[6]).toMatchObject({ minutes: 10, cumulativePages: 14 });
  });
  it('filtert nach Sammlung', () => {
    expect(computeStats([session(25, 10, 5)], books, { ...filter, category: 'Sachbuch' }, now).minutes).toBe(0);
  });
  it('wählt runde Achsenwerte', () => {
    expect(niceTicks(47)).toEqual([0, 20, 40, 60]);
    expect(niceTicks(0)).toEqual([0, 1]);
  });
});
