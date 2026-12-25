import { median, type OcrLine } from './ocrTypes';

export interface TextBlock {
  kind: 'heading' | 'paragraph';
  text: string;
  /** Oberkante im Foto. Damit werden Abbildungen an der richtigen Stelle eingefügt. */
  y: number;
}

/** "Haus- und Gartenarbeit": Hier bleibt der Trennstrich samt Leerzeichen stehen. */
const SUSPENDED = /^(und|oder|bzw\.?|sowie|bis|and|or|to)(\s|$)/;
const LINE_HYPHEN = /(\p{L})[-\u00ad\u00ac\u2010]$/u;

/** Verbindet zwei Zeilen und löst Silbentrennungen am Zeilenende auf. */
export function joinLines(left: string, right: string): string {
  const a = left.trimEnd();
  const b = right.trimStart();
  if (!a) return b;
  if (!b) return a;
  if (LINE_HYPHEN.test(a)) {
    if (SUSPENDED.test(b)) return `${a.slice(0, -1)}- ${b}`;
    if (/^\p{Ll}/u.test(b)) return a.slice(0, -1) + b;
    if (/^\p{Lu}/u.test(b)) return `${a.slice(0, -1)}-${b}`;
  }
  return `${a} ${b}`;
}

/**
 * Baut aus den Zeilen des Fotos fliessende Absätze. Die Zeilenumbrüche des gedruckten
 * Buchs verschwinden, Absätze und Überschriften bleiben erhalten.
 */
export function reflow(lines: OcrLine[]): TextBlock[] {
  const rows = lines
    .filter((l) => l.text.trim() !== '')
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  if (rows.length === 0) return [];

  const height = median(rows.map((l) => l.y1 - l.y0));
  const pitch = median(rows.slice(1).map((l, i) => l.y0 - rows[i]!.y0).filter((d) => d > 0));
  const left = median(rows.map((l) => l.x0));
  const right = median(rows.map((l) => l.x1));
  const width = Math.max(1, right - left);

  const isHeading = (l: OcrLine) =>
    rows.length > 3 &&
    l.y1 - l.y0 > height * 1.35 &&
    l.x1 - l.x0 < width * 0.95 &&
    !/[,;]$/.test(l.text.trim());

  const blocks: TextBlock[] = [];
  rows.forEach((line, i) => {
    const text = line.text.trim().replace(/\s+/g, ' ');
    const kind = isHeading(line) ? 'heading' : 'paragraph';
    const previous = rows[i - 1];
    const last = blocks[blocks.length - 1];

    const gap = previous ? line.y0 - previous.y0 : Infinity;
    const indented = line.x0 - left > height * 0.7 && line.x0 - left < width * 0.25;
    const previousIndented = previous ? previous.x0 - left > height * 0.7 : false;
    const previousEndsShort =
      previous !== undefined &&
      right - previous.x1 > width * 0.15 &&
      /[.!?:"»«”“’)]$/.test(previous.text.trim());

    const startsNew =
      !last ||
      last.kind !== kind ||
      gap > pitch * 1.6 ||
      (kind === 'paragraph' && ((indented && !previousIndented) || previousEndsShort));

    if (startsNew) blocks.push({ kind, text, y: line.y0 });
    else last.text = joinLines(last.text, text);
  });
  return blocks;
}

/** Erkennt, ob ein Absatz über den Seitenwechsel hinweg weiterläuft. */
export function continuesAcrossPages(endOfPage: string, startOfNext: string): boolean {
  const a = endOfPage.trimEnd();
  const b = startOfNext.trimStart();
  if (!a || !b) return false;
  return LINE_HYPHEN.test(a) || (!/[.!?:"»«”“’)]$/.test(a) && /^[\p{Ll}\d]/u.test(b));
}
