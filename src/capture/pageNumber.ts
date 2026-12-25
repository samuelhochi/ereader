import { median, type OcrLine } from './ocrTypes';

const ROMAN = /^m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/i;
const ROMAN_VALUES: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };

/** Römisch nummerierte Seiten (Vorwort, Inhalt) stehen vor Seite 1. */
const ROMAN_OFFSET = -10_000;

/** Eine Zahl nach diesen Wörtern nummeriert ein Kapitel und keine Seite. */
const SECTION_WORD =
  /(^|\s)(kapitel|kap\.?|teil|band|abschnitt|buch|chapter|chap\.?|part|book|volume|vol\.?|section|abb\.?|abbildung|fig\.?|figure|tabelle|table)$/i;

export function romanToNumber(text: string): number | null {
  const s = text.toLowerCase();
  if (!s || !ROMAN.test(s)) return null;
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const value = ROMAN_VALUES[s[i]!]!;
    const next = ROMAN_VALUES[s[i + 1] ?? ''] ?? 0;
    total += value < next ? -value : value;
  }
  return total;
}

/** Wandelt eine Seitenbezeichnung in ihren Sortierwert um. Null bei ungültiger Eingabe. */
export function labelToSortKey(label: string): number | null {
  const s = label.trim();
  if (/^\d{1,4}$/.test(s)) return Number(s);
  const roman = romanToNumber(s);
  return roman === null ? null : ROMAN_OFFSET + roman;
}

/** Korrigiert typische Verwechslungen, aber nur, wenn mindestens eine echte Ziffer vorkommt. */
function repairDigits(token: string): string | null {
  if (!/\d/.test(token)) return null;
  const fixed = token
    .replace(/[OoQ]/g, '0')
    .replace(/[lI|!]/g, '1')
    .replace(/S/g, '5')
    .replace(/B/g, '8');
  return /^\d{1,4}$/.test(fixed) ? String(Number(fixed)) : null;
}

export interface PageNumberResult {
  label: string;
  sortKey: number;
  /** 0 bis 1. Unter 0.6 soll die Oberfläche eine Bestätigung verlangen. */
  certainty: number;
  /** Index der Zeile, die nicht in den Lesetext gehört (Kolumnentitel oder Seitenzahl). */
  lineIndex: number;
}

export interface PageNumberHints {
  totalPages?: number | null;
  /** Sortierwert der zuvor fotografierten Seite. */
  previous?: number | null;
}

/**
 * Sucht die gedruckte Seitenzahl. Berücksichtigt werden nur die oberste und die unterste
 * Textzeile, damit Jahreszahlen im Fliesstext nicht als Seitenzahl gelten.
 */
export function detectPageNumber(
  lines: OcrLine[],
  hints: PageNumberHints = {},
): PageNumberResult | null {
  if (lines.length === 0) return null;
  const order = lines.map((line, index) => ({ line, index })).sort((a, b) => a.line.y0 - b.line.y0);
  const pitches = order.slice(1).map((o, i) => o.line.y0 - order[i]!.line.y0).filter((d) => d > 0);
  const pitch = median(pitches);

  const candidates: PageNumberResult[] = [];
  const consider = (position: number, neighbour: number) => {
    const entry = order[position]!;
    const other = order[neighbour];
    const separated =
      !other || pitch === 0 || Math.abs(entry.line.y0 - other.line.y0) > pitch * 1.3;
    const found = readLine(entry.line.text, separated);
    if (!found) return;
    const sortKey = labelToSortKey(found.label);
    if (sortKey === null || sortKey === 0) return;

    let certainty = found.certainty * (0.7 + 0.3 * Math.min(1, entry.line.confidence / 90));
    if (hints.totalPages && sortKey > hints.totalPages) certainty *= 0.3;
    if (hints.previous != null) {
      const distance = Math.abs(sortKey - hints.previous);
      if (distance >= 1 && distance <= 2) certainty = Math.min(1, certainty + 0.15);
    }
    candidates.push({ label: found.label, sortKey, certainty, lineIndex: entry.index });
  };

  consider(0, 1);
  if (order.length > 1) consider(order.length - 1, order.length - 2);
  candidates.sort((a, b) => b.certainty - a.certainty);
  return candidates[0] ?? null;
}

function readLine(raw: string, separated: boolean): { label: string; certainty: number } | null {
  const text = raw.replace(/^[\s\-–—|•·.*~[\](]+|[\s\-–—|•·.*~[\])]+$/g, '');
  if (!text) return null;

  const word = text.match(/^(?:seite|page|s\.|p\.)\s*(\S+)$/i);
  const alone = word ? word[1]! : text;
  if (!/\s/.test(alone)) {
    if (/^\d{1,4}$/.test(alone)) return { label: String(Number(alone)), certainty: 0.95 };
    const repaired = repairDigits(alone);
    if (repaired) return { label: repaired, certainty: 0.6 };
    if (romanToNumber(alone) !== null) {
      // Einzelne Buchstaben wie "I" oder "C" sind oft Kapitelnummern oder Lesefehler.
      return { label: alone.toLowerCase(), certainty: alone.length > 1 ? 0.75 : 0.45 };
    }
    return null;
  }

  // Kolumnentitel mit Seitenzahl am Rand, zum Beispiel "46   Die Reise".
  if (!separated || text.length > 80) return null;
  // Ohne weiten Abstand kann es auch die Nummer des Kapitels sein: «2 Lange Winter».
  const leading = text.match(/^(\d{1,4})(\s+)(?=\D)/);
  if (leading) return { label: String(Number(leading[1])), certainty: leading[2]!.length > 1 || leading[1]!.length > 2 ? 0.75 : 0.55 };
  const trailing = text.match(/^(.*\D)\s+(\d{1,4})$/);
  if (trailing && !/\.\s*$/.test(raw) && (/\s{2}\d+$/.test(text) || !SECTION_WORD.test(trailing[1]!.trim()))) {
    return { label: String(Number(trailing[2])), certainty: 0.75 };
  }
  return null;
}
