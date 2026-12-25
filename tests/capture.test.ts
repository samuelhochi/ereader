import { describe, expect, it } from 'vitest';
import type { OcrLine } from '../src/capture/ocrTypes';
import { detectPageNumber, labelToSortKey, romanToNumber } from '../src/capture/pageNumber';
import { continuesAcrossPages, joinLines, reflow } from '../src/capture/reflow';
import { comparePages, findGaps, inferMissingNumbers } from '../src/domain/ordering';

const line = (text: string, y: number, extra: Partial<OcrLine> = {}): OcrLine => ({
  text, x0: 100, x1: 900, y0: y, y1: y + 30, confidence: 92, ...extra,
});
const body = [200, 250, 300, 350, 400].map((y) => line('Text der Seite ohne Besonderheiten', y));

describe('Seitenzahl', () => {
  it('erkennt eine Zahl am Seitenfuss', () => {
    expect(detectPageNumber([...body, line('– 45 –', 520)])).toMatchObject({ label: '45', lineIndex: 5 });
  });
  it('erkennt eine Zahl im Kolumnentitel', () => {
    expect(detectPageNumber([line('46 Die Reise', 80), ...body])?.sortKey).toBe(46);
    expect(detectPageNumber([line('The Journey 47', 80), ...body])?.sortKey).toBe(47);
  });
  it('hält Kapitelnummern und Jahreszahlen im Text nicht für Seitenzahlen', () => {
    expect(detectPageNumber([line('Kapitel 3', 80), ...body])).toBeNull();
    expect(detectPageNumber([...body, line('und das geschah im Jahr 1984', 450)])).toBeNull();
  });
  it('korrigiert verwechselte Zeichen mit geringerer Sicherheit', () => {
    const result = detectPageNumber([...body, line('1O4', 520)]);
    expect(result?.label).toBe('104');
    expect(result?.certainty).toBeLessThan(0.7);
  });
  it('ordnet römische Zahlen vor Seite 1 ein', () => {
    expect(romanToNumber('xiv')).toBe(14);
    expect(romanToNumber('iiii')).toBeNull();
    expect(labelToSortKey('xii')!).toBeLessThan(labelToSortKey('1')!);
  });
});

describe('Fliesstext', () => {
  it('löst Silbentrennungen auf und behält echte Bindestriche', () => {
    expect(joinLines('die Biblio-', 'thek')).toBe('die Bibliothek');
    expect(joinLines('Nord-', 'Süd-Achse')).toBe('Nord-Süd-Achse');
    expect(joinLines('Haus-', 'und Gartenarbeit')).toBe('Haus- und Gartenarbeit');
  });
  it('trennt Absätze am Einzug und erkennt Überschriften', () => {
    const blocks = reflow([
      line('Der Anfang', 100, { y1: 150, x1: 500 }),
      line('Erste Zeile des Absatzes geht', 250), line('hier weiter bis zum Schluss.', 300),
      line('Ein neuer Absatz beginnt', 350, { x0: 140 }), line('und endet hier.', 400),
    ]);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'paragraph']);
    expect(blocks[1]!.text).toBe('Erste Zeile des Absatzes geht hier weiter bis zum Schluss.');
  });
  it('erkennt Absätze über den Seitenwechsel', () => {
    expect(continuesAcrossPages('Sie ging in den', 'dunklen Wald.')).toBe(true);
    expect(continuesAcrossPages('Sie ging.', 'Danach kam er.')).toBe(false);
  });
});

describe('Reihenfolge', () => {
  it('sortiert später fotografierte frühere Kapitel nach vorne', () => {
    const page = (id: string, sortKey: number | null, createdAt: string) => ({ id, sortKey, createdAt });
    const pages = [page('a', 120, '1'), page('b', null, '2'), page('c', 12, '3'), page('d', -9990, '4')];
    expect(pages.sort(comparePages).map((p) => p.id)).toEqual(['d', 'c', 'a', 'b']);
  });
  it('ergänzt nur eindeutige Lücken', () => {
    const n = (v: number | null) => ({
      label: v === null ? null : String(v), sortKey: v,
      numberSource: v === null ? ('missing' as const) : ('detected' as const),
    });
    expect(inferMissingNumbers([n(12), n(null), n(14)])[1]).toMatchObject({ sortKey: 13, numberSource: 'inferred' });
    expect(inferMissingNumbers([n(12), n(null), n(40)])[1]!.sortKey).toBeNull();
    expect(inferMissingNumbers([n(12), n(null)])[1]!.sortKey).toBeNull();
  });
  it('meldet fehlende Bereiche', () => {
    expect(findGaps([{ sortKey: 3 }, { sortKey: 7 }, { sortKey: 8 }, { sortKey: null }])).toEqual([[4, 6]]);
  });
});
