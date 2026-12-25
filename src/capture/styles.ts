import type { TextStyle } from '../domain/types';

/**
 * Während der Texterkennung steht vor jedem hervorgehobenen Wort ein unsichtbares Zeichen.
 * So überstehen Hervorhebungen das Zusammenfügen der Zeilen. Gespeichert werden sie als Bereiche.
 */
const [BOLD, ITALIC, BOTH] = ['\uE001', '\uE002', '\uE003'];
const MARKS = /[\uE001-\uE003]/g;

export const mark = (word: string, bold: boolean, italic: boolean): string => (bold && italic ? BOTH : bold ? BOLD : italic ? ITALIC : '') + word;
export const plain = (text: string): string => text.replace(MARKS, '');

/** Trennt den Text von seinen Hervorhebungen. */
export function readStyles(marked: string): { text: string; styles: TextStyle[] } {
  const styles: TextStyle[] = [];
  let text = '';
  let bridge = false;
  for (const token of marked.split(/(\s+)/)) {
    const word = plain(token);
    const start = text.length;
    text += word;
    if (!word.trim()) continue;
    const sign = token.match(MARKS)?.[0];
    const last = styles[styles.length - 1];
    if (sign) {
      const bold = sign !== ITALIC;
      const italic = sign !== BOLD;
      if (last && bridge && !!last.bold === bold && !!last.italic === italic) last.end = text.length;
      else styles.push({ start, end: text.length, ...(bold && { bold }), ...(italic && { italic }) });
      bridge = true;
    } else if (/[\p{L}\d]/u.test(word)) bridge = false; // Ein Gedankenstrich unterbricht nicht.
  }
  return { text, styles };
}

/** Passt Hervorhebungen an, wenn der Text an einer Stelle geändert wurde. */
export function shiftStyles(before: string, after: string, styles: TextStyle[] | undefined): TextStyle[] {
  if (!styles?.length) return [];
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const delta = after.length - before.length;
  const move = (at: number) => (at <= head ? at : at >= before.length - tail ? at + delta : Math.min(head, after.length));
  return styles.map((s) => ({ ...s, start: move(s.start), end: move(s.end) })).filter((s) => s.end > s.start);
}

/** Schaltet fett oder kursiv für einen Bereich um. */
export function toggleStyle(styles: TextStyle[] | undefined, start: number, end: number, key: 'bold' | 'italic'): TextStyle[] {
  const all = styles ?? [];
  const cuts = [...new Set([start, end, ...all.flatMap((s) => [s.start, s.end])])].sort((a, b) => a - b);
  const at = (from: number, k: 'bold' | 'italic') => all.some((s) => s[k] && s.start <= from && s.end > from);
  const inside = cuts.slice(0, -1).filter((c) => c >= start && c < end);
  const on = !inside.every((c) => at(c, key));
  const result: TextStyle[] = [];
  cuts.slice(0, -1).forEach((from, i) => {
    const to = cuts[i + 1]!;
    const change = from >= start && from < end;
    const bold = change && key === 'bold' ? on : at(from, 'bold');
    const italic = change && key === 'italic' ? on : at(from, 'italic');
    if (!bold && !italic) return;
    const last = result[result.length - 1];
    if (last && last.end === from && !!last.bold === bold && !!last.italic === italic) last.end = to;
    else result.push({ start: from, end: to, ...(bold && { bold }), ...(italic && { italic }) });
  });
  return result;
}

/** Zerlegt einen Abschnitt des Textes nach Hervorhebungen. `offset` ist seine Lage im ganzen Text. */
export function splitByStyles(text: string, offset: number, styles: TextStyle[] | undefined): Array<{ text: string; bold: boolean; italic: boolean }> {
  if (!styles?.length) return [{ text, bold: false, italic: false }];
  const cuts = new Set([0, text.length]);
  for (const s of styles) for (const at of [s.start - offset, s.end - offset]) if (at > 0 && at < text.length) cuts.add(at);
  const points = [...cuts].sort((a, b) => a - b);
  return points.slice(1).map((to, i) => {
    const from = points[i]!;
    const has = (k: 'bold' | 'italic') => styles.some((s) => s[k] && s.start - offset <= from && s.end - offset >= to);
    return { text: text.slice(from, to), bold: has('bold'), italic: has('italic') };
  });
}
