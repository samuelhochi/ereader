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

/** Behebt typische Lesefehler, die in deutschen und englischen Büchern nie richtig sind. */
export function tidyText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/(?<=\d)[ıl|](?=[\d\s.,;:)]|$)|(?<![\p{L}\d])[ıl|](?=\d)/gu, '1')
    .replace(/ı/g, 'i')
    .replace(/,,(?=\p{L})/gu, '„')
    .replace(/\s+([.,;:!?])(?=[\s»“”"’)]|$)/g, '$1')
    .replace(/([.!?,])\s+»/g, '$1»')
    .replace(/«\s+(?=\p{L})/gu, '«')
    .trim();
}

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
 * Legt eine Gerade an den Rand des Satzspiegels. Auf Fotos verläuft er oft leicht schräg,
 * Einzüge und kurze Zeilen dürfen ihn nicht verschieben.
 */
function fitEdge(rows: OcrLine[], edge: (l: OcrLine) => number): (l: OcrLine) => number {
  let used = rows;
  let slope = 0;
  let base = median(rows.map(edge));
  if (rows.length >= 6) {
    const tolerance = median(rows.map((l) => l.y1 - l.y0)) * 0.35;
    for (let round = 0; round < 4; round++) {
      const slopes: number[] = [];
      for (let i = 0; i < used.length; i++) for (let j = i + 1; j < used.length; j++) {
        const dy = used[j]!.y0 - used[i]!.y0;
        if (dy > 0) slopes.push((edge(used[j]!) - edge(used[i]!)) / dy);
      }
      slope = Math.max(-0.12, Math.min(0.12, median(slopes)));
      base = median(used.map((l) => edge(l) - slope * l.y0));
      const next = rows.filter((l) => edge(l) - slope * l.y0 - base < tolerance);
      if (next.length < 4) break;
      used = next;
    }
  }
  return (l) => base + slope * l.y0;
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

  const sizeOf = (l: OcrLine) => l.size ?? l.y1 - l.y0;
  const height = median(rows.map(sizeOf));
  const pitch = median(rows.slice(1).map((l, i) => l.y0 - rows[i]!.y0).filter((d) => d > 0));
  const leftOf = fitEdge(rows, (l) => l.x0);
  const rightOf = fitEdge(rows, (l) => -l.x1);
  const width = Math.max(1, median(rows.map((l) => -rightOf(l) - leftOf(l))));

  const isHeading = (l: OcrLine) =>
    rows.length > 3 &&
    sizeOf(l) > height * 1.25 &&
    l.x1 - l.x0 < width * 0.95 &&
    !/[,;]$/.test(l.text.trim());

  const blocks: TextBlock[] = [];
  rows.forEach((line, i) => {
    const text = line.text.trim().replace(/\s+/g, ' ');
    const kind = isHeading(line) ? 'heading' : 'paragraph';
    const previous = rows[i - 1];
    const last = blocks[blocks.length - 1];

    const gap = previous ? line.y0 - previous.y0 : Infinity;
    const inset = line.x0 - leftOf(line);
    const indented = inset > height * 0.55 && inset < width * 0.25;
    const previousIndented = previous ? previous.x0 - leftOf(previous) > height * 0.55 && gap < pitch * 0.5 : false;
    const previousEndsShort =
      previous !== undefined &&
      -rightOf(previous) - previous.x1 > width * 0.15 &&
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
