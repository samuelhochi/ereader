import { findComponents } from './straighten';
import type { Box, Gray } from './pixels';
import type { OcrLine } from './ocrTypes';

const score = (l: OcrLine) => (l.confidence - 40) * l.text.replace(/\s/g, '').length;

/** Übernimmt einzelne Wörter, die im anderen Durchgang deutlich sicherer gelesen wurden. */
function mixWords(line: OcrLine, other: OcrLine): OcrLine {
  if (!line.words || line.words.length !== other.words?.length) return line;
  let changed = false;
  const words = line.words.map((w, i) => {
    const o = other.words![i]!;
    if (o.text === w.text || (o.confidence ?? 0) < (w.confidence ?? 0) + 10) return w;
    changed = true;
    return { ...w, text: o.text, confidence: o.confidence };
  });
  if (!changed) return line;
  const gaps = line.text.match(/\s+/g) ?? [];
  return { ...line, words, text: words.map((w, i) => w.text + (gaps[i] ?? '')).join('') };
}

const LIST_NUMBER = /^\s*(\d{1,2}|[ıIl|]|[a-z])[.)]\s+/;

/** Vereint zwei Lesedurchgänge. Bei jeder Zeile gilt die sicherere Lesung. */
export function mergePasses(first: OcrLine[], second: OcrLine[]): OcrLine[] {
  const overlaps = (a: OcrLine, b: OcrLine) => {
    const y = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    const x = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    return y > Math.min(a.y1 - a.y0, b.y1 - b.y0) * 0.5 && x > Math.min(a.x1 - a.x0, b.x1 - b.x0) * 0.5;
  };
  const rest = new Set(second);
  const result: OcrLine[] = [];
  const done = new Set<OcrLine>();
  for (const line of first) {
    if (done.has(line)) continue;
    const others = [...rest].filter((o) => overlaps(line, o));
    const own = first.filter((l) => !done.has(l) && (l === line || others.some((o) => overlaps(l, o))));
    own.forEach((l) => done.add(l));
    others.forEach((o) => rest.delete(o));
    const total = (list: OcrLine[]) => list.reduce((s, l) => s + score(l), 0);
    let better = total(others) > total(own) ? others : own;
    // Fehlt in einer Lesung nur die Nummer der Liste, gilt die vollständige.
    const complete = (a: OcrLine[], b: OcrLine[]) => a.length === 1 && b.length === 1 && LIST_NUMBER.test(a[0]!.text) && !LIST_NUMBER.test(b[0]!.text)
      && a[0]!.text.trim().replace(LIST_NUMBER, '').slice(0, 8) === b[0]!.text.trim().slice(0, 8);
    if (complete(others, own)) better = others;
    else if (complete(own, others)) better = own;
    result.push(...(own.length === 1 && others.length === 1 ? [mixWords(better[0]!, better === own ? others[0]! : own[0]!)] : better));
  }
  result.push(...[...rest].filter((l) => l.confidence >= 60));
  // Dieselbe Zeile kann in einem Durchgang zweimal vorkommen.
  const kept: OcrLine[] = [];
  for (const line of result.sort((a, b) => b.confidence - a.confidence)) {
    if (!kept.some((k) => overlaps(k, line) && (k.text === line.text || Math.min(k.y1, line.y1) - Math.max(k.y0, line.y0) > (line.y1 - line.y0) * 0.8))) kept.push(line);
  }
  return kept.sort((a, b) => a.y0 - b.y0);
}

/**
 * Findet Schrift, die in keiner gelesenen Zeile liegt: übergangene Zeilen und frei
 * stehende Seitenzahlen. Die äussersten Stellen kommen zuerst.
 */
export function findUnread(img: Gray, lines: OcrLine[], illustrations: Box[], pitch: number, area?: Box): Box[] {
  const mask = Uint8Array.from(img.data, (v) => (v < 150 ? 1 : 0));
  const inside = (b: Box, a: Box, pad: number) => {
    const x = (b.x0 + b.x1) / 2;
    const y = (b.y0 + b.y1) / 2;
    return x > a.x0 - pad && x < a.x1 + pad && y > a.y0 - pad && y < a.y1 + pad;
  };
  // Ausserhalb des Satzspiegels liegen Falz, Seitenkante und Nachbarseite.
  const wide = lines.filter((l) => l.text.length > 20);
  const from = wide.length > 2 ? Math.min(...wide.map((l) => l.x0)) - pitch : 0;
  const to = wide.length > 2 ? Math.max(...wide.map((l) => l.x1)) + pitch : img.width;
  const marks = findComponents(mask, img.width, img.height).filter((c) => {
    const h = c.y1 - c.y0;
    const w = c.x1 - c.x0;
    if (area && !inside(c, area, 0)) return false;
    if (h < pitch * 0.16 || h > pitch * 1.5 || w > h * 14) return false;
    if (c.x0 < from || c.x1 > to) return false;
    if (c.x0 <= 2 || c.y0 <= 2 || c.x1 >= img.width - 2 || c.y1 >= img.height - 2) return false;
    return !illustrations.some((i) => inside(c, i, 2)) && !lines.some((l) => inside(c, l, pitch * 0.15));
  }).sort((a, b) => a.x0 - b.x0);
  const groups: Box[] = [];
  for (const m of marks) {
    const group = groups.find((g) => m.x0 - g.x1 < pitch * 0.9 && Math.min(m.y1, g.y1) - Math.max(m.y0, g.y0) > Math.min(m.y1 - m.y0, g.y1 - g.y0) * 0.3);
    if (!group) groups.push({ x0: m.x0, y0: m.y0, x1: m.x1, y1: m.y1 });
    else { group.x1 = Math.max(group.x1, m.x1); group.y0 = Math.min(group.y0, m.y0); group.y1 = Math.max(group.y1, m.y1); }
  }
  const outer = (b: Box) => Math.min(b.y0, img.height - b.y1);
  return groups.filter((g) => g.y1 - g.y0 >= pitch * 0.28 && g.y1 - g.y0 < pitch * 1.6).sort((a, b) => outer(a) - outer(b)).slice(0, 14);
}

/** Entfernt Lesereste neben dem Satzspiegel, etwa vom Falz oder von der Nachbarseite. */
export function dropOutside(lines: OcrLine[], pitch: number): OcrLine[] {
  const wide = lines.filter((l) => l.text.length > 20 && l.confidence > 60);
  if (wide.length < 3) return lines;
  const from = Math.min(...wide.map((l) => l.x0));
  const to = Math.max(...wide.map((l) => l.x1));
  return lines.filter((l) => (l.x0 < to + pitch * 0.2 && l.x1 > from - pitch * 0.2) || (/^\W*\d{1,4}\W*$/.test(l.text) && !/^\W*1\W*$/.test(l.text))); // Eine einzelne 1 ausserhalb ist die Papierkante.
}

/** Höhenbereiche der obersten und der untersten Zeile. Nur dort steht die Seitenzahl. */
export function outerRows(lines: OcrLine[], pitch: number): Box[] {
  const rows: Box[] = [];
  for (const l of [...lines].sort((a, b) => a.y0 - b.y0)) {
    const last = rows[rows.length - 1];
    if (last && (l.y0 + l.y1) / 2 - (last.y0 + last.y1) / 2 < pitch * 0.4) continue;
    rows.push({ x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1 });
  }
  return rows.length < 4 ? rows : [rows[0]!, rows[rows.length - 1]!];
}

/** Übernimmt eine gesondert gelesene Zahl am Zeilenrand anstelle der bisherigen Lesung. */
export function replaceNumber(lines: OcrLine[], at: Box, digits: string, confidence: number): void {
  const y = (at.y0 + at.y1) / 2;
  const row = lines.filter((l) => y > l.y0 && y < l.y1);
  const line = row.find((l) => at.x1 > l.x0 - 4 && at.x0 < l.x1 + 4);
  if (!line) {
    lines.push({ ...at, text: digits, confidence });
    return;
  }
  const words = line.text.trim().split(/\s+/);
  const index = Math.abs(at.x0 - line.x0) < Math.abs(at.x1 - line.x1) ? 0 : words.length - 1;
  // Eine kürzere Zahl ist fast immer eine unvollständige Lesung.
  if (/^\d+$/.test(words[index]!) && words[index]!.length > digits.length) return;
  // Nur Zahlen oder kurze Fehllesungen ersetzen, nie ein richtiges Wort.
  if (!/\d/.test(words[index]!) && words[index]!.length > digits.length + 1) return;
  if (words.length === 1) line.text = digits;
  else if (index === 0) line.text = `${digits}  ${words.slice(1).join(' ')}`;
  else line.text = `${words.slice(0, -1).join(' ')}  ${digits}`;
}
