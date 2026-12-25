import { median, type OcrLine } from './ocrTypes';

export interface TextBlock {
  kind: 'heading' | 'paragraph' | 'item' | 'caption';
  /** Hervorhebungen sind noch als unsichtbare Zeichen enthalten. */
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
    .replace(/ — /g, ' – ')
    .replace(/(\d{1,2}), (?=Jahrhundert|Januar|Februar|März|April|Mai |Juni|Juli|August|September|Oktober|November|Dezember)/g, '$1. ')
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
    // Beide Teile gehören zum selben Wort und tragen dieselbe Hervorhebung.
    const c = b.replace(/^[\uE001-\uE003]/, '');
    if (SUSPENDED.test(c)) return `${a.slice(0, -1)}- ${b}`;
    if (/^\p{Ll}/u.test(c)) return a.slice(0, -1) + c;
    if (/^\p{Lu}/u.test(c)) return `${a.slice(0, -1)}-${c}`;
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

const CAPTION_START = /^(abb\.|abbildung|bild|foto|grafik|quelle|fig\.|figure|photo|source)\b/i;

/**
 * Baut aus den Zeilen des Fotos fliessende Absätze. Die Zeilenumbrüche des gedruckten
 * Buchs verschwinden, Absätze, Überschriften, Aufzählungen und Bildlegenden bleiben erhalten.
 */
export function reflow(lines: OcrLine[], images: Array<{ x0: number; x1: number; y1: number }> = []): TextBlock[] {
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
  const every = (l: OcrLine, pattern: RegExp) => l.marked !== undefined && l.marked.trim().split(/\s+/).every((w) => !/[\p{L}\d]/u.test(w) || pattern.test(w));

  const isHeading = (l: OcrLine, i: number) => {
    if (rows.length <= 3 || l.bullet !== undefined) return false;
    const text = l.text.trim();
    if (/[,;]$/.test(text) || text.replace(/[^\p{L}]/gu, '').length < 3) return false;
    // Bei kurzen unscharfen Zeilen ist die Grösse ungenau. Ein Satzende wie «dem Kies.» ist keine Überschrift.
    if (sizeOf(l) > height * (/^\p{Ll}/u.test(text) ? 1.7 : 1.25) && l.x1 - l.x0 < width * 0.95) return true;
    // Zwischentitel sind oft kaum grösser, stehen aber frei und in der Mitte oder sind fett.
    if (text.length > 90 || /[.:!…]$/.test(text) || !/^[«"„“(]?[\p{Lu}\d]/u.test(text)) return false;
    const above = i > 0 ? l.y0 - rows[i - 1]!.y0 : Infinity;
    const below = i < rows.length - 1 ? rows[i + 1]!.y0 - l.y0 : 0;
    const left = l.x0 - leftOf(l);
    const right = -rightOf(l) - l.x1;
    const centred = left > width * 0.06 && right > width * 0.06 && Math.abs(left - right) < width * 0.1;
    if (centred && above > pitch * 1.5 && below > pitch * 1.15) return true;
    return every(l, /[\uE001\uE003]/) && above > pitch * 1.3 && right > width * 0.12 && !(rows[i + 1] && every(rows[i + 1]!, /[\uE001\uE003]/));
  };
  const looksLikeCaption = (l: OcrLine) => every(l, /[\uE002\uE003]/) || sizeOf(l) < height * 0.88;
  const underImage = (l: OcrLine) => images.some((b) =>
    l.y0 > b.y1 - pitch * 0.4 && l.y0 < b.y1 + pitch * 1.7 && l.x0 < b.x1 && l.x1 > b.x0 && !rows.some((o) => o !== l && o.y0 > b.y1 - pitch * 0.4 && o.y0 < l.y0 - pitch * 0.4));

  const blocks: TextBlock[] = [];
  /** Linke Kante des Textes im laufenden Aufzählungspunkt. */
  let hanging = 0;
  rows.forEach((line, i) => {
    const text = (line.marked ?? line.text).trim().replace(/\s+/g, ' ');
    const previous = rows[i - 1];
    const last = blocks[blocks.length - 1];
    const gap = previous ? line.y0 - previous.y0 : Infinity;

    if (line.bullet !== undefined) {
      hanging = line.bullet;
      blocks.push({ kind: 'item', text, y: line.y0 });
      return;
    }
    // Ein Punkt läuft nur weiter, wenn seine vorige Zeile bis zum rechten Rand reicht.
    const wrapped = previous !== undefined && -rightOf(previous) - previous.x1 < width * 0.18;
    if (last?.kind === 'item' && wrapped && gap < pitch * 1.45 && Math.abs(line.x0 - hanging) < height * 0.6) {
      last.text = joinLines(last.text, text);
      return;
    }
    if ((underImage(line) && (looksLikeCaption(line) || CAPTION_START.test(line.text.trim())))
      || (last?.kind === 'caption' && gap < pitch * 1.3 && looksLikeCaption(line))) {
      if (last?.kind === 'caption') last.text = joinLines(last.text, text);
      else blocks.push({ kind: 'caption', text, y: line.y0 });
      return;
    }

    const kind = isHeading(line, i) ? 'heading' : 'paragraph';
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
