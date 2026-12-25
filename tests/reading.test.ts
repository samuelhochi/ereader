import { describe, expect, it } from 'vitest';
import type { BookSummary } from '../src/db/library';
import type { Block, Page, ReadingSession } from '../src/domain/types';
import { parseCsv, toCsv } from '../src/io/exports';
import { readStyles, shiftStyles, splitByStyles, toggleStyle } from '../src/capture/styles';
import { buildChunks, buildFlow, buildToc, findChapters, groupBoxes, layoutStyle, splitByMarks, visibleChapters } from '../src/reader/flow';
import { niceTicks } from '../src/stats/charts';
import { computeStats } from '../src/stats/stats';

const base = { createdAt: '', updatedAt: '', deletedAt: null, rev: 1, version: '1', ancestors: [], updatedBy: 'u' };
const page = (n: number, ...blocks: Block[]): Page => ({
  ...base, id: `p${n}`, bookId: 'b', label: String(n), sortKey: n, numberSource: 'detected', blocks, confidence: 90, reviewed: true, seriesId: null, seq: 0, scanAssetId: null,
});
const p = (text: string): Block => ({ kind: 'paragraph', text });

describe('Hervorhebungen', () => {
  const [bold, italic] = ['\uE001', '\uE002'];
  it('liest fette und kursive Bereiche aus den Markierungen', () => {
    expect(readStyles(`Das ist ${bold}sehr ${bold}wichtig und ${italic}neu.`)).toEqual({ text: 'Das ist sehr wichtig und neu.', styles: [{ start: 8, end: 20, bold: true }, { start: 25, end: 29, italic: true }] });
  });
  it('verschiebt Hervorhebungen beim Bearbeiten', () => {
    const styles = [{ start: 4, end: 9, bold: true }];
    expect(shiftStyles('Ein guter Tag', 'Das ist Ein guter Tag', styles)).toEqual([{ start: 12, end: 17, bold: true }]);
    expect(shiftStyles('Ein guter Tag', 'Ein guter Tag!', styles)).toEqual(styles);
    expect(shiftStyles('Ein guter Tag', 'Ein Tag', styles)).toEqual([]);
  });
  it('schaltet Hervorhebungen ein und wieder aus', () => {
    const on = toggleStyle(undefined, 0, 6, 'bold');
    expect(on).toEqual([{ start: 0, end: 6, bold: true }]);
    expect(toggleStyle(on, 2, 4, 'bold')).toEqual([{ start: 0, end: 2, bold: true }, { start: 4, end: 6, bold: true }]);
    expect(toggleStyle(on, 3, 9, 'italic')).toEqual([{ start: 0, end: 3, bold: true }, { start: 3, end: 6, bold: true, italic: true }, { start: 6, end: 9, italic: true }]);
  });
  it('zerlegt einen Textteil ohne Verlust', () => {
    expect(splitByStyles('guter Tag', 4, [{ start: 0, end: 9, bold: true }])).toEqual([{ text: 'guter', bold: true, italic: false }, { text: ' Tag', bold: false, italic: false }]);
  });
});

describe('Lesefluss', () => {
  it('verbindet Absätze und Silbentrennung über Seiten hinweg', () => {
    const [item, ...rest] = buildFlow([page(1, p('Sie las in der Biblio-')), page(2, p('thek bis zum Abend.'))]);
    expect(rest).toHaveLength(0);
    expect(item!.kind === 'paragraph' && item!.segments.map((s) => s.joiner + s.text).join('')).toBe('Sie las in der Bibliothek bis zum Abend.');
  });
  it('verbindet nichts, wenn Seiten dazwischen fehlen', () => {
    expect(buildFlow([page(1, p('Sie ging in')), page(5, p('das Haus.'))])).toHaveLength(2);
  });
  it('führt einen Absatz über Bild und Legende hinweg weiter', () => {
    const items = buildFlow([page(1, p('Sie ging in'), { kind: 'image', assetId: 'a', alt: '' }, { kind: 'caption', text: 'Das Haus' }), page(2, p('das Haus.'))]);
    expect(items.map((i) => i.kind)).toEqual(['paragraph', 'image', 'caption']);
  });
  it('zeigt einen Seitentitel nur einmal, als Kapitelüberschrift', () => {
    const head = (n: number, header: string, text: string) => ({ ...page(n, p(text)), header });
    const pages = [head(1, 'Mein Buch', 'Anfang.'), head(2, '1 Zunft der Uhrmacher', 'Neuer Satz.'), head(3, '1 Zunft der Uhrmacher', 'Noch ein Satz.'), head(4, '2 Lange Winter', 'Und dann kam')];
    const chapters = findChapters(pages, { title: 'Mein Buch', author: '' });
    expect([...chapters]).toEqual([['p2', '1 Zunft der Uhrmacher'], ['p4', '2 Lange Winter']]);
    expect(buildFlow(pages, chapters).filter((i) => i.kind === 'chapter')).toHaveLength(2);
    expect(buildToc(pages, chapters).map((t) => t.title)).toEqual(['1 Zunft der Uhrmacher', '2 Lange Winter']);
  });
  it('unterbricht für ein Kapitel keinen laufenden Absatz und wiederholt keine Überschrift', () => {
    const running = [page(1, p('Sie ging in')), { ...page(2, p('das Haus.')), header: 'Zweiter Teil' }];
    expect(visibleChapters(running, findChapters(running)).size).toBe(0);
    const titled = [page(1, { kind: 'heading', text: 'Zunft der Uhrmacher' }, p('Text.')), { ...page(2, p('Mehr.')), header: '1 Zunft der Uhrmacher' }];
    expect(findChapters(titled).size).toBe(0);
  });
  it('fasst Kästen je Seite zusammen und setzt den Aufbau in Masse um', () => {
    const boxed = (text: string, box: number): Block => ({ kind: 'paragraph', text, layout: { box } });
    const groups = groupBoxes(buildFlow([page(1, p('Davor.'), boxed('A.', 0), boxed('B.', 0)), page(2, boxed('C.', 0))]));
    expect(groups.map((g) => [g.boxed, g.items.length])).toEqual([[false, 1], [true, 2], [true, 1]]);
    expect(layoutStyle({ space: 1.5, indent: true }, 'paragraph')).toMatchObject({ marginTop: '1.5lh', textIndent: '1.4em' });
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
