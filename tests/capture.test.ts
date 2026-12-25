import { describe, expect, it } from 'vitest';
import type { OcrLine } from '../src/capture/ocrTypes';
import { detectPageNumber, labelToSortKey, romanToNumber } from '../src/capture/pageNumber';
import { continuesAcrossPages, joinLines, reflow, tidyText } from '../src/capture/reflow';
import { mergePasses, replaceNumber } from '../src/capture/passes';
import { analyzeStructure, sameTitle } from '../src/capture/structure';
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
  it('behebt typische Lesefehler', () => {
    expect(tidyText('«Suchen Sie jemanden? », fragte er , und ging.')).toBe('«Suchen Sie jemanden?», fragte er, und ging.');
    expect(tidyText('Band ı2, Blatt 7l und 3 l Wasser')).toBe('Band 12, Blatt 71 und 3 l Wasser');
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

describe('Aufbau der Seite', () => {
  const text = [200, 250, 300, 350, 400, 450].map((y) => line('Eine ganz gewöhnliche Zeile des Haupttextes', y));
  const small = (t: string, y: number) => line(t, y, { y1: y + 23, x1: 700 });
  it('trennt Seitentitel und Seitenzahl vom Text', () => {
    const page = analyzeStructure([line('46', 100, { x1: 140 }), line('Das Haus des Uhrmachers', 102, { x0: 350, x1: 650 }), ...text], 50);
    expect(page).toMatchObject({ header: 'Das Haus des Uhrmachers', number: { label: '46' }, footnotes: [] });
    expect(page.body).toHaveLength(6);
  });
  it('erkennt den Seitentitel auch bei der Zahl am Seitenfuss', () => {
    const page = analyzeStructure([line('Erster Teil', 100, { x0: 400, x1: 600 }), ...text, line('47', 700, { x0: 480, x1: 520 })], 50);
    expect(page).toMatchObject({ header: 'Erster Teil', number: { label: '47' } });
  });
  it('liest «Erster Teil 53» mit weitem Abstand als Titel und Seitenzahl', () => {
    expect(analyzeStructure([line('Erster Teil  53', 100), ...text], 50)).toMatchObject({ header: 'Erster Teil', number: { label: '53' } });
  });
  it('lässt eine Textzeile am Seitenanfang im Text', () => {
    const page = analyzeStructure([line('und ging.', 150, { x1: 250 }), ...text], 50);
    expect(page.header).toBeNull();
    expect(page.body).toHaveLength(7);
  });
  it('erkennt bekannte Seitentitel trotz Lesefehler', () => {
    expect(sameTitle('Das Haus des Uhrmachers', 'Das Hans des Uhrmachcrs')).toBe(true);
    expect(sameTitle('Erster Teil', 'Zweiter Teil')).toBe(false);
  });
  it('sammelt Fussnoten und verbindet ihre Zeilen', () => {
    const page = analyzeStructure([...text, small('1 Vgl. dazu die Angaben im Stadt-', 600), small('archiv, Band 12.', 635), small('2 Nur einmal erwähnt.', 670), line('47', 760, { x0: 480, x1: 520 })], 50);
    expect(page.footnotes).toEqual(['1 Vgl. dazu die Angaben im Stadtarchiv, Band 12.', '2 Nur einmal erwähnt.']);
    expect(page.body).toHaveLength(6);
  });
  it('hält einen Satz mit Zahl am Anfang nicht für eine Fussnote', () => {
    expect(analyzeStructure([...text, line('12 Männer standen vor der Tür und warteten', 500)], 50).footnotes).toEqual([]);
  });
});

describe('Aufzählungen, Zwischentitel und Legenden', () => {
  const rows = [200, 250, 300, 350].map((y) => line('Eine ganz gewöhnliche Zeile des Haupttextes', y));
  it('macht aus jedem Punkt einen eigenen Eintrag und schliesst ihn richtig ab', () => {
    const list = reflow([...rows,
      line('Mehr Werkzeug für die Lehrlinge und neue Tische für die Turm-', 400, { bullet: 140 }), line('werkstatt', 450, { x0: 141, x1: 300 }),
      line('Eine zweite Laterne', 500, { bullet: 140, x1: 500 }), line('Der Rat las die Liste zweimal durch und', 550)]);
    expect(list.map((b) => [b.kind, b.text])).toEqual([
      ['paragraph', Array(4).fill('Eine ganz gewöhnliche Zeile des Haupttextes').join(' ')],
      ['item', 'Mehr Werkzeug für die Lehrlinge und neue Tische für die Turmwerkstatt'], ['item', 'Eine zweite Laterne'], ['paragraph', 'Der Rat las die Liste zweimal durch und']]);
  });
  it('erkennt einen freistehenden Zwischentitel in gleicher Schriftgrösse', () => {
    expect(reflow([...rows, line('Der Streit um die Uhr', 450, { x0: 340, x1: 660 }), ...rows.map((r) => ({ ...r, y0: r.y0 + 320, y1: r.y1 + 320 }))]).map((b) => b.kind)).toEqual(['paragraph', 'heading', 'paragraph']);
  });
  it('hält eine kurze kursive Zeile unter einem Bild für die Legende', () => {
    const blocks = reflow([...rows, line('Blick vom Turm', 820, { x1: 400, marked: '\uE002Blick \uE002vom \uE002Turm' })], [{ x0: 100, x1: 900, y1: 790 }]);
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'caption']);
  });
  it('verwirft Reste vom Fotorand über dem Seitentitel', () => {
    const page = analyzeStructure([line('XEN RAK', 60, { x0: 300, x1: 500, y1: 110, confidence: 60 }), line('3 Die Zunft der Uhrmacher: Regeln und Streit', 120, { x0: 300, x1: 700 }), ...rows, line('5', 520, { x0: 490, x1: 510 })], 50);
    expect(page).toMatchObject({ header: '3 Die Zunft der Uhrmacher: Regeln und Streit', number: { label: '5' } });
    expect(page.body).toHaveLength(4);
  });
});

describe('Aufbau wie im Buch', () => {
  const full = (y: number, extra: Partial<OcrLine> = {}) => line('Eine ganz gewöhnliche Zeile des Haupttextes', y, extra);
  const lower = (y: number) => [0, 50, 100, 150].map((d) => full(y + d));
  it('unterscheidet Titel und Untertitel nach Grösse und merkt sich den Abstand', () => {
    const blocks = reflow([line('Der letzte Meister', 100, { x0: 300, x1: 700, y1: 160 }), line('Ein Brief aus der Stadt', 190, { x0: 330, x1: 670, y1: 230 }), ...lower(330)]);
    expect(blocks.map((b) => [b.kind, b.layout.level, b.layout.align])).toEqual([['heading', 1, 'center'], ['heading', 2, 'center'], ['paragraph', undefined, undefined]]);
    expect(blocks[2]!.layout.space).toBeGreaterThanOrEqual(1);
  });
  it('merkt sich Einzüge', () => {
    const blocks = reflow([...lower(200), full(400, { x0: 140 }), full(450), full(500)]);
    expect(blocks.map((b) => !!b.layout.indent)).toEqual([false, true]);
  });
  it('hält ein eingerücktes Zitat zusammen', () => {
    const quote = [450, 500, 550].map((y) => full(y, { x0: 180, x1: 820 }));
    const blocks = reflow([...lower(200), ...quote, ...lower(650)]);
    expect(blocks).toHaveLength(3);
    expect(blocks[1]!.layout.inset).toBeGreaterThan(1);
    expect(blocks[1]!.layout.indent).toBeUndefined();
  });
  it('behält die Zeilen eines Gedichts', () => {
    const poem = ['Die Glocke schweigt am Morgen,', 'der Turm steht ohne Licht,', 'die Stunde bleibt verborgen'].map((t, i) => line(t, 450 + i * 50, { x1: 480 }));
    expect(reflow([...lower(200), ...poem, ...lower(650)])[1]!.text.split('\n')).toHaveLength(3);
  });
  it('liest nummerierte Punkte als Liste, einzelne Daten nicht', () => {
    const list = reflow([...lower(200), line('1. Das Gewicht ersetzen', 400, { x1: 500 }), line('2. Den Zeiger richten', 450, { x1: 480 }), ...lower(550)]);
    expect(list.filter((b) => b.kind === 'item').map((b) => [b.layout.marker, b.text])).toEqual([['1.', 'Das Gewicht ersetzen'], ['2.', 'Den Zeiger richten']]);
    expect(reflow([...lower(200), line('3. Mai war der Turm wieder offen und alle kamen', 400), ...lower(450)]).some((b) => b.kind === 'item')).toBe(false);
  });
  it('fasst Text im Kasten zusammen und übernimmt die Linie unter dem Titel', () => {
    const blocks = reflow([...lower(200), line('Bedingungen:', 460, { x0: 120, x1: 300 }), line('Höherer Lohn', 520, { x0: 120, x1: 320, ruled: true }), ...lower(640)], [], [{ x0: 100, x1: 900, y0: 440, y1: 580 }]);
    expect(blocks.map((b) => [b.layout.box, !!b.layout.rule])).toEqual([[undefined, false], [0, false], [0, true], [undefined, false]]);
  });
});

describe('Lesedurchgänge', () => {
  it('nimmt je Zeile die sicherere Lesung und ergänzt fehlende', () => {
    const merged = mergePasses([line('Dcr Zug', 100, { confidence: 60 }), line('hielt an', 150)], [line('Der Zug', 101, { confidence: 93 }), line('im Regen', 200)]);
    expect(merged.map((l) => l.text)).toEqual(['Der Zug', 'hielt an', 'im Regen']);
  });
  it('ersetzt eine Seitenzahl nie durch eine kürzere', () => {
    const lines = [line('Erster Teil  13', 100), line('47', 700, { x0: 480, x1: 520 })];
    replaceNumber(lines, { x0: 850, x1: 900, y0: 100, y1: 130 }, '113', 95);
    replaceNumber(lines, { x0: 480, x1: 520, y0: 700, y1: 730 }, '4', 95);
    expect(lines.map((l) => l.text)).toEqual(['Erster Teil  113', '47']);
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
