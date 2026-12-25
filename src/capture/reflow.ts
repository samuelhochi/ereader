import type { Layout } from '../domain/types';
import { median, type OcrLine } from './ocrTypes';

export interface TextBlock {
  kind: 'heading' | 'paragraph' | 'item' | 'caption';
  /** Hervorhebungen sind noch als unsichtbare Zeichen enthalten. */
  text: string;
  /** Oberkante im Foto. Damit werden Abbildungen an der richtigen Stelle eingefügt. */
  y: number;
  layout: Layout;
}

/** "Haus- und Gartenarbeit": Hier bleibt der Trennstrich samt Leerzeichen stehen. */
const SUSPENDED = /^(und|oder|bzw\.?|sowie|bis|and|or|to)(\s|$)/;
const LINE_HYPHEN = /(\p{L})[-\u00ad\u00ac\u2010]$/u;

/** Behebt typische Lesefehler, die in deutschen und englischen Büchern nie richtig sind. */
export function tidyText(text: string): string {
  return text
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/(?<=\d)[ıl|](?=[\d\s.,;:)]|$)|(?<![\p{L}\d])[ıl|](?=\d)/gu, '1')
    .replace(/ı/g, 'i')
    .replace(/ — /g, ' – ')
    .replace(/(\d{1,2}), (?=Jahrhundert|Januar|Februar|März|April|Mai |Juni|Juli|August|September|Oktober|November|Dezember)/g, '$1. ')
    .replace(/,,(?=\p{L})/gu, '„')
    .replace(/ +([.,;:!?])(?=[\s»“”"’)]|$)/g, '$1')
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

interface Area { x0: number; y0: number; x1: number; y1: number }

/** Legt eine Gerade durch die Werte. Auf schräg fotografierten Seiten wachsen Schrift und Abstände nach unten. */
function fitTrend(points: Array<{ y: number; v: number }>): (y: number) => number {
  const middle = median(points.map((p) => p.v));
  const near = points.filter((p) => p.v > middle * 0.75 && p.v < middle * 1.28);
  if (near.length < 8) return () => middle;
  const y0 = near.reduce((s, p) => s + p.y, 0) / near.length;
  const v0 = near.reduce((s, p) => s + p.v, 0) / near.length;
  const spread = near.reduce((s, p) => s + (p.y - y0) ** 2, 0);
  const slope = spread ? near.reduce((s, p) => s + (p.y - y0) * (p.v - v0), 0) / spread : 0;
  return (y) => Math.max(middle * 0.7, Math.min(middle * 1.35, v0 + slope * (y - y0)));
}

/** Rundet einen Abstand auf Stufen, die im Lesemodus gleichmässig wirken. */
const steps = (lines: number) => (lines < 0.2 ? 0 : lines < 0.36 ? 0.25 : Math.min(3, Math.round(lines * 2) / 2));

const MARKER = /^(\d{1,2}[.)]|[a-z]\)|[–—-])\s+(?=\S)/;
const SENTENCE_END = /[.!?:"»«”“’)]$/;

/**
 * Baut aus den Zeilen des Fotos fliessende Absätze und merkt sich ihren Aufbau: Stufen der
 * Überschriften, Abstände, Einzüge, eingerückte Blöcke, Ausrichtung und Kästen. Zeilenumbrüche
 * des gedruckten Buchs verschwinden, ausser wo sie gewollt sind.
 */
export function reflow(lines: OcrLine[], images: Array<Pick<Area, 'x0' | 'x1' | 'y1'>> = [], boxes: Area[] = []): TextBlock[] {
  const rows = lines
    .filter((l) => l.text.trim() !== '')
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  if (rows.length === 0) return [];

  const sizeOf = (l: OcrLine) => l.size ?? l.y1 - l.y0;
  const height = median(rows.map(sizeOf));
  const pitch = median(rows.slice(1).map((l, i) => l.y0 - rows[i]!.y0).filter((d) => d > 0));
  const pitchAt = fitTrend(rows.slice(1).map((l, i) => ({ y: l.y0, v: l.y0 - rows[i]!.y0 })).filter((p) => p.v > 0));
  const sizeAt = fitTrend(rows.filter((l) => l.text.length > 25).map((l) => ({ y: l.y0, v: sizeOf(l) })));
  const pageLeft = fitEdge(rows, (l) => l.x0);
  const pageRight = fitEdge(rows, (l) => -l.x1);
  const width = Math.max(1, median(rows.map((l) => -pageRight(l) - pageLeft(l))));
  const every = (l: OcrLine, pattern: RegExp) => l.marked !== undefined && l.marked.trim().split(/\s+/).every((w) => !/[\p{L}\d]/u.test(w) || pattern.test(w));
  const boxOf = rows.map((l) => boxes.findIndex((b) => (l.y0 + l.y1) / 2 > b.y0 && (l.y0 + l.y1) / 2 < b.y1 && (l.x0 + l.x1) / 2 > b.x0 && (l.x0 + l.x1) / 2 < b.x1));

  // Nummerierte Punkte und Gedankenstriche zählen erst als Liste, wenn mindestens zwei zusammenpassen.
  const markers = rows.map((l) => (l.bullet === undefined ? l.text.trim().replace(/^[ıIl|](?=[.)]\s)/, '1').match(MARKER)?.[1] ?? null : null));
  const inList = markers.map((m, i) => m !== null && markers.some((o, k) => {
    if (o === null || k === i || Math.abs(rows[k]!.x0 - pageLeft(rows[k]!) - rows[i]!.x0 + pageLeft(rows[i]!)) > height * 0.6) return false;
    if (/^\d/.test(m)) return /^\d/.test(o) && Math.abs(parseInt(o, 10) - parseInt(m, 10)) === 1 && (k > i) === (parseInt(o, 10) > parseInt(m, 10));
    if (/^[a-z]/.test(m)) return /^[a-z]/.test(o) && Math.abs(o.charCodeAt(0) - m.charCodeAt(0)) === 1;
    return /^[–—-]/.test(o) && rows.slice(Math.min(i, k), Math.max(i, k)).every((r) => r.x0 - pageLeft(r) >= rows[i]!.x0 - pageLeft(rows[i]!) - height * 0.4);
  }));

  // Eingerückte Blöcke wie Zitate: mehrere Zeilen mit derselben linken Kante innerhalb des Satzspiegels.
  const shift = new Map<number, { left: number; right: number }>();
  const insetOf = (i: number) => rows[i]!.x0 - pageLeft(rows[i]!);
  for (let i = 0; i < rows.length;) {
    let end = i + 1;
    const free = (k: number) => rows[k]!.bullet === undefined && !inList[k] && boxOf[k]! < 0;
    if (!free(i) || insetOf(i) < height * 0.6 || insetOf(i) > width * 0.35) { i++; continue; }
    while (end < rows.length && free(end) && Math.abs(insetOf(end) - insetOf(i)) < height * 0.45 && rows[end]!.y0 - rows[end - 1]!.y0 < pitchAt(rows[end]!.y0) * 1.35) end++;
    const run = rows.slice(i, end);
    const right = Math.max(...run.map((l) => l.x1 + pageRight(l)));
    const flowing = run.slice(0, -1).some((l) => l.x1 + pageRight(l) > right - width * 0.12 && !SENTENCE_END.test(l.text.trim()));
    // Einzeilige Absätze untereinander sind meist ein Dialog und kein Block.
    if (run.length >= 2 && flowing) for (let k = i; k < end; k++) shift.set(k, { left: median(run.map((_, n) => insetOf(i + n))), right });
    i = end;
  }
  const leftAt = (i: number) => {
    const box = boxOf[i]!;
    if (box >= 0) return Math.min(...rows.filter((_, k) => boxOf[k] === box).map((l) => l.x0));
    return pageLeft(rows[i]!) + (shift.get(i)?.left ?? 0);
  };
  const rightAt = (i: number) => (boxOf[i]! >= 0 ? boxes[boxOf[i]!]!.x1 - height * 0.4 : -pageRight(rows[i]!) + (shift.get(i)?.right ?? 0));
  const gapAt = (i: number) => (i > 0 ? (rows[i]!.y0 - rows[i - 1]!.y0) / pitchAt(rows[i]!.y0) : Infinity);

  const centred = (i: number, margin: number) => {
    const left = rows[i]!.x0 - leftAt(i);
    const right = rightAt(i) - rows[i]!.x1;
    return left > width * margin && right > width * margin && Math.abs(left - right) < width * 0.1;
  };
  const isHeading = (l: OcrLine, i: number) => {
    if (rows.length <= 3 || l.bullet !== undefined || inList[i] || shift.has(i)) return false;
    const text = l.text.trim();
    if (/[,;]$/.test(text) || text.replace(/[^\p{L}]/gu, '').length < 3) return false;
    // Bei kurzen unscharfen Zeilen ist die Grösse ungenau. Ein Satzende wie «dem Kies.» ist keine Überschrift.
    if (sizeOf(l) > sizeAt(l.y0) * (/^\p{Ll}/u.test(text) ? 1.7 : 1.25) && l.x1 - l.x0 < width * 0.95) return true;
    // Zwischentitel sind oft kaum grösser, stehen aber frei und in der Mitte oder sind fett.
    if (text.length > 90 || /[.:!…]$/.test(text) || !/^[«"„“(]?[\p{Lu}\d]/u.test(text)) return false;
    const above = gapAt(i);
    const below = i < rows.length - 1 ? gapAt(i + 1) : 0;
    if (centred(i, 0.06) && above > 1.5 && below > 1.15) return true;
    return every(l, /[\uE001\uE003]/) && above > 1.3 && rightAt(i) - l.x1 > width * 0.12 && !(rows[i + 1] && every(rows[i + 1]!, /[\uE001\uE003]/));
  };
  const headings = rows.map(isHeading);
  const looksLikeCaption = (l: OcrLine) => every(l, /[\uE002\uE003]/) || sizeOf(l) < sizeAt(l.y0) * 0.88;
  const underImage = (l: OcrLine) => images.some((b) =>
    l.y0 > b.y1 - pitch * 0.4 && l.y0 < b.y1 + pitch * 1.7 && l.x0 < b.x1 && l.x1 > b.x0 && !rows.some((o) => o !== l && o.y0 > b.y1 - pitch * 0.4 && o.y0 < l.y0 - pitch * 0.4));

  // Gewollter Umbruch: Das erste Wort der nächsten Zeile hätte noch gut Platz gehabt.
  const forced = rows.map((l, i) => {
    const previous = rows[i - 1];
    if (!previous || gapAt(i) > 1.35 || headings[i] || headings[i - 1] || l.bullet !== undefined || previous.bullet !== undefined || inList[i] || inList[i - 1] || boxOf[i] !== boxOf[i - 1]) return false;
    const word = l.words?.[0] ? l.words[0].x1 - l.words[0].x0 : ((l.x1 - l.x0) / Math.max(1, l.text.length)) * l.text.trim().split(/\s/)[0]!.length;
    // Ein schmaler eingerückter Block ist eher ein Gedicht als ein Zitat, dort zählt der ganze Satzspiegel.
    const narrow = (shift.get(i - 1)?.right ?? 0) < -width * 0.3;
    const room = (narrow ? -pageRight(previous) : rightAt(i - 1)) - previous.x1;
    return room > word + height * 1.2 && room > width * 0.14 && !/[-\u00ad]$/.test(previous.text.trim());
  });
  const verse = new Set<number>();
  for (let i = 1; i < rows.length;) {
    if (!forced[i]) { i++; continue; }
    let end = i;
    while (end < rows.length && forced[end]) end++;
    const run = rows.slice(i - 1, end);
    if (run.length >= 3 && run.slice(0, -1).filter((l) => !/[.!?»:]$/.test(l.text.trim())).length >= (run.length - 1) / 2) for (let k = i; k < end; k++) verse.add(k);
    i = end;
  }

  const blocks: Array<TextBlock & { rows: number[] }> = [];
  /** Linke Kante des Textes im laufenden Aufzählungspunkt. */
  let hanging = 0;
  rows.forEach((line, i) => {
    const text = (line.marked ?? line.text).trim().replace(/\s+/g, ' ');
    const previous = rows[i - 1];
    const last = blocks[blocks.length - 1];
    const gap = gapAt(i);
    const sameBox = i > 0 && boxOf[i] === boxOf[i - 1] && !line.ruled;
    const add = (kind: TextBlock['kind'], value = text, layout: Layout = {}) => blocks.push({ kind, text: value, y: line.y0, layout, rows: [i] });
    const extend = (by: '\n' | null = null) => {
      last!.text = by ? `${last!.text}${by}${text}` : joinLines(last!.text, text);
      last!.rows.push(i);
    };

    if (line.bullet !== undefined) {
      hanging = line.bullet;
      add('item');
      return;
    }
    if (inList[i]) {
      hanging = line.words?.[1]?.x0 ?? line.x0 + height * 1.4;
      add('item', text.replace(/^([\uE001-\uE003]?)\S+\s+/, ''), { marker: markers[i]! });
      return;
    }
    // Ein Punkt läuft nur weiter, wenn seine vorige Zeile bis zum rechten Rand reicht.
    const wrapped = previous !== undefined && rightAt(i - 1) - previous.x1 < width * 0.18;
    if (last?.kind === 'item' && sameBox && wrapped && gap < 1.45 && (Math.abs(line.x0 - hanging) < height * 0.6 || (last.layout.marker && Math.abs(line.x0 - rows[last.rows[0]!]!.x0) < height * 0.4 && !SENTENCE_END.test(previous!.text.trim())))) {
      extend();
      return;
    }
    if ((underImage(line) && (looksLikeCaption(line) || CAPTION_START.test(line.text.trim())))
      || (last?.kind === 'caption' && gap < 1.3 && looksLikeCaption(line))) {
      if (last?.kind === 'caption') extend();
      else add('caption');
      return;
    }

    const kind = headings[i] ? 'heading' : 'paragraph';
    const inset = line.x0 - leftAt(i);
    const indented = inset > height * 0.55 && inset < width * 0.25;
    const previousEndsShort = previous !== undefined && rightAt(i - 1) - previous.x1 > width * 0.15 && SENTENCE_END.test(previous.text.trim());
    if (last?.kind === 'paragraph' && kind === 'paragraph' && sameBox && verse.has(i)) {
      extend('\n');
      return;
    }
    const otherSize = kind === 'heading' && previous !== undefined && Math.max(sizeOf(line), sizeOf(previous)) > Math.min(sizeOf(line), sizeOf(previous)) * 1.2;
    const middle = i > 0 && kind === 'paragraph' && centred(i, 0.12) !== centred(i - 1, 0.12) && (centred(i, 0.12) ? !wrapped : last?.rows.every((k) => centred(k, 0.12)));
    const startsNew =
      !last || !sameBox || last.kind !== kind || otherSize || middle || verse.has(i + 1) ||
      gap > (kind === 'heading' ? 1.9 : 1.6) || shift.has(i) !== shift.has(i - 1) ||
      (kind === 'paragraph' && (indented || previousEndsShort));
    if (startsNew) add(kind);
    else extend();
  });

  blocks.forEach((block, n) => {
    const { layout, kind } = block;
    const first = block.rows[0]!;
    const line = rows[first]!;
    const all = block.rows.map((k) => rows[k]!);
    const ratio = median(all.map((l) => sizeOf(l) / sizeAt(l.y0)));
    if (kind === 'heading') layout.level = ratio > 1.5 ? 1 : ratio > 1.17 ? 2 : 3;
    else if (kind === 'paragraph' && ratio < 0.89 && block.text.length > 40) layout.small = true;
    if (boxOf[first]! >= 0) layout.box = boxOf[first]!;
    if (line.ruled && first > 0) layout.rule = true;

    const image = images.filter((b) => b.y1 < line.y0 + pitch * 0.4 && (first === 0 || b.y1 > rows[first - 1]!.y1)).sort((a, b) => b.y1 - a.y1)[0];
    const gap = image ? (line.y0 - image.y1) / pitchAt(line.y0) : first > 0 ? gapAt(first) - 1 : 0;
    const space = steps(gap);
    // Der Rahmen bringt eigenen Abstand mit.
    if (space && !(layout.box !== undefined && boxOf[first - 1] !== layout.box)) layout.space = layout.box !== undefined || boxOf[first - 1]! >= 0 ? Math.min(1, space) : space;

    if (kind === 'item') {
      const inset = line.x0 - (layout.box !== undefined ? leftAt(first) : pageLeft(line));
      const least = Math.min(...blocks.filter((o) => o.kind === 'item' && o.layout.box === layout.box).map((o) => rows[o.rows[0]!]!.x0 - leftAt(o.rows[0]!)));
      if (inset - Math.min(least, height) > height * 0.9) layout.inset = Math.min(4, Math.round((inset / height) * 2) / 2);
      return;
    }
    if (kind === 'caption' && image) {
      if (Math.abs(line.x0 - image.x0 - (image.x1 - line.x1)) < width * 0.06 && line.x0 - image.x0 > width * 0.04) layout.align = 'center';
      return;
    }
    if (block.rows.every((k) => centred(k, kind === 'heading' ? 0.04 : 0.12))) layout.align = 'center';
    else if (block.rows.every((k) => rightAt(k) - rows[k]!.x1 < width * 0.03 && rows[k]!.x0 - leftAt(k) > width * 0.35)) layout.align = 'right';
    else if (kind === 'paragraph') {
      if (shift.has(first)) layout.inset = Math.max(1, Math.min(4, Math.round((shift.get(first)!.left / height) * 2) / 2));
      const inset = line.x0 - leftAt(first);
      if (inset > height * 0.55 && inset < width * 0.3 && !(n === 0 && /^\p{Ll}/u.test(line.text.trim()))) layout.indent = true;
    }
  });
  return blocks.map(({ rows: _, ...block }) => block);
}

/** Erkennt, ob ein Absatz über den Seitenwechsel hinweg weiterläuft. */
export function continuesAcrossPages(endOfPage: string, startOfNext: string): boolean {
  const a = endOfPage.trimEnd();
  const b = startOfNext.trimStart();
  if (!a || !b) return false;
  return LINE_HYPHEN.test(a) || (!/[.!?:"»«”“’)]$/.test(a) && /^[\p{Ll}\d]/u.test(b));
}
