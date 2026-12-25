import { median, type OcrLine } from './ocrTypes';
import { detectPageNumber, type PageNumberHints, type PageNumberResult } from './pageNumber';
import { joinLines } from './reflow';

export interface PageStructure {
  /** Seitentitel (Kolumnentitel) über oder unter dem Text, ohne Seitenzahl. */
  header: string | null;
  number: PageNumberResult | null;
  body: OcrLine[];
  footnotes: string[];
}

export interface StructureHints extends PageNumberHints {
  /** Seitentitel, die in diesem Buch schon vorkamen. */
  headers?: string[];
}

const NOTE_MARK = /^(?:\(?\d{1,3}\)?[.)]?|[*†‡§]{1,3}|[¹²³⁴⁵⁶⁷⁸⁹]+)\s*(?=[\p{L}«"„“(])/u;
const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]+/gu, '');

/** Gleicher Wortlaut trotz einzelner Lesefehler. */
export function sameTitle(a: string, b: string): boolean {
  const [x, y] = [letters(a), letters(b)];
  if (x.length < 3 || y.length < 3 || Math.abs(x.length - y.length) > Math.max(1, x.length * 0.25)) return false;
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) next.push(Math.min(row[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1), row[j]! + 1, next[j - 1]! + 1));
    row = next;
  }
  return row[y.length]! <= Math.max(1, Math.floor(x.length * 0.25));
}

const sizeOf = (l: OcrLine) => l.size ?? l.y1 - l.y0;
const middle = (l: OcrLine) => (l.y0 + l.y1) / 2;

/** Fügt Teile derselben gedruckten Zeile zusammen, etwa Seitenzahl links und Seitentitel in der Mitte. */
export function mergeRows(lines: OcrLine[], pitch: number): OcrLine[] {
  const rows: OcrLine[][] = [];
  for (const line of [...lines].filter((l) => l.text.trim()).sort((a, b) => middle(a) - middle(b))) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(middle(row[row.length - 1]!) - middle(line)) < pitch * 0.4 && row.every((r) => line.x0 >= r.x1 - pitch * 0.3 || line.x1 <= r.x0 + pitch * 0.3)) row.push(line);
    else rows.push([line]);
  }
  return rows.map((row) => {
    if (row.length === 1) return row[0]!;
    row.sort((a, b) => a.x0 - b.x0);
    const longest = row.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    const size = row.reduce((s, l) => s + l.text.length, 0);
    return {
      text: row.map((l) => l.text.trim()).join('  '),
      x0: row[0]!.x0, x1: Math.max(...row.map((l) => l.x1)),
      y0: longest.y0, y1: longest.y1, size: sizeOf(longest),
      words: row.every((l) => l.words) ? row.flatMap((l) => l.words!) : undefined,
      marked: row.some((l) => l.marked) ? row.map((l) => (l.marked ?? l.text).trim()).join('  ') : undefined,
      bullet: row[0]!.bullet,
      confidence: row.reduce((s, l) => s + l.confidence * l.text.length, 0) / Math.max(1, size),
    };
  });
}

/** Trennt eine Buchseite in Seitentitel, Seitenzahl, Haupttext und Fussnoten. */
export function analyzeStructure(input: OcrLine[], pitch: number, hints: StructureHints = {}): PageStructure {
  let rows = mergeRows(input, pitch);
  if (rows.length === 0) return { header: null, number: null, body: [], footnotes: [] };
  const bodySize = median(rows.filter((r) => r.text.length > 25).map(sizeOf)) || median(rows.map(sizeOf));
  const textWidth = median(rows.filter((r) => r.text.length > 25).map((r) => r.x1 - r.x0)) || 1;
  const known = (text: string) => (hints.headers ?? []).some((h) => sameTitle(h, text));

  const number = detectPageNumber(rows, hints);
  let header: string | null = null;
  const withoutNumber = (text: string) => {
    if (!number) return text.trim();
    return text.trim().replace(/^[\s\-–—|•·.]*(\S+)\s+/, (all, first: string) => (letters(first) === number.label || Number(first) === number.sortKey ? '' : all))
      .replace(/\s+(\S+)[\s\-–—|•·.]*$/, (all, last: string) => (letters(last) === number.label || Number(last) === number.sortKey ? '' : all)).trim();
  };

  if (number && number.lineIndex >= 0) {
    const row = rows[number.lineIndex]!;
    const rest = withoutNumber(row.text);
    if (rest !== row.text.trim() && letters(rest).length >= 3) header = rest;
    rows = rows.filter((r) => r !== row);
  }

  // Ein Seitentitel ist kurz, nicht grösser als der Text, endet ohne Satzzeichen und steht mit Abstand darüber.
  const isTitle = (row: OcrLine, next: OcrLine) => {
    const gap = (next.y0 - row.y0) / pitch;
    const text = row.text.trim();
    return row.bullet === undefined && sizeOf(row) <= bodySize * 1.15 && text.length <= 70 && row.x1 - row.x0 < textWidth * 0.85
      && gap > 1.3 && gap < 3.6 && !/[.,;:!?…»”“"-]$/.test(text);
  };
  // Steht über einem deutlichen Seitentitel noch etwas Kurzes, ist es ein Rest vom Rand des Fotos.
  if (!header && rows.length > 4 && !known(rows[0]!.text) && letters(rows[0]!.text).length <= 10
    && (known(rows[1]!.text) || (isTitle(rows[1]!, rows[2]!) && letters(rows[1]!.text).length > 10 && (rows[0]!.confidence < 85 || sizeOf(rows[0]!) > bodySize * 1.3)))) rows = rows.slice(1);

  const first = rows[0];
  const second = rows[1];
  if (!header && first && second && rows.length > 3) {
    const text = first.text.trim();
    if (known(text) || isTitle(first, second)) {
      header = withoutNumber(text) || null;
      rows = rows.slice(1);
    }
  }

  // Eine freistehende 1 vor dem Titel wird leicht als I oder l gelesen.
  header = header?.replace(/^[Il|!]\s+(?=\p{Lu})/u, '1 ') ?? null;
  return { header, number, ...splitFootnotes(rows, pitch, bodySize) };
}

function splitFootnotes(rows: OcrLine[], pitch: number, bodySize: number): Pick<PageStructure, 'body' | 'footnotes'> {
  // Eine hochgestellte 1 wird oft als ı, l oder I gelesen.
  const repaired = (text: string) => text.trim().replace(/^[ıIl|!]\s+(?=\p{Lu})/u, '1 ');
  let start = -1;
  for (let i = rows.length - 1; i > 0; i--) {
    const row = rows[i]!;
    const gap = (row.y0 - rows[i - 1]!.y0) / pitch;
    const small = median(rows.slice(i).map(sizeOf)) < bodySize * 0.92;
    const marked = NOTE_MARK.test(repaired(row.text));
    if (marked && (small || gap > 1.45) && (start >= 0 || gap > 1.15 || small)) start = i;
    // Oberhalb eines Abstands beginnt der Haupttext.
    if (gap > 1.45) { if (start < 0 && small && gap < 12 && rows.length - i <= 12 && sizeOf(row) < bodySize * 0.86) start = i; break; }
    if (sizeOf(row) > bodySize * 0.97 && !marked && i < rows.length - 1 && start < 0 && rows.length - i > 12) break;
  }
  if (start < 0) return { body: rows, footnotes: [] };
  const footnotes: string[] = [];
  for (const row of rows.slice(start)) {
    const text = repaired(row.text);
    if (footnotes.length === 0 || NOTE_MARK.test(text)) footnotes.push(text);
    else footnotes.push(joinLines(footnotes.pop()!, text));
  }
  return { body: rows.slice(0, start), footnotes: footnotes.filter((t) => letters(t).length >= 3) };
}
