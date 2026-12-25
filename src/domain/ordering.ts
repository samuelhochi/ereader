import type { NumberSource, Page } from './types';

type Sortable = Pick<Page, 'id' | 'sortKey' | 'createdAt'>;

/** Reihenfolge im Buch: nach Seitenzahl, Seiten ohne Zahl am Ende in Aufnahmereihenfolge. */
export function comparePages(a: Sortable, b: Sortable): number {
  if (a.sortKey !== null && b.sortKey !== null && a.sortKey !== b.sortKey) {
    return a.sortKey - b.sortKey;
  }
  if ((a.sortKey === null) !== (b.sortKey === null)) return a.sortKey === null ? 1 : -1;
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

export interface CapturedNumber {
  label: string | null;
  sortKey: number | null;
  numberSource: NumberSource;
}

/**
 * Ergänzt fehlende Seitenzahlen innerhalb einer Aufnahmeserie, aber nur, wenn die Lücke
 * eindeutig ist: Zwischen 12 und 14 liegt genau eine Aufnahme, also ist es Seite 13.
 */
export function inferMissingNumbers<T extends CapturedNumber>(series: readonly T[]): T[] {
  const result = series.map((entry) => ({ ...entry }));
  let i = 0;
  while (i < result.length) {
    if (result[i]!.sortKey !== null) {
      i++;
      continue;
    }
    let end = i;
    while (end < result.length && result[end]!.sortKey === null) end++;
    const before = result[i - 1]?.sortKey ?? null;
    const after = result[end]?.sortKey ?? null;
    const missing = end - i;
    if (before !== null && after !== null && before > 0 && Math.abs(after - before) === missing + 1) {
      const step = after > before ? 1 : -1;
      for (let k = 0; k < missing; k++) {
        const value = before + step * (k + 1);
        if (value < 1) continue;
        Object.assign(result[i + k]!, {
          label: String(value), sortKey: value, numberSource: 'inferred',
        });
      }
    }
    i = end;
  }
  return result;
}

/** Nicht erfasste Bereiche zwischen der ersten und der letzten arabisch nummerierten Seite. */
export function findGaps(pages: readonly Pick<Page, 'sortKey'>[]): Array<[number, number]> {
  const numbers = [...new Set(pages.map((p) => p.sortKey).filter((n): n is number => n !== null && n > 0))]
    .sort((a, b) => a - b);
  const gaps: Array<[number, number]> = [];
  for (let i = 1; i < numbers.length; i++) {
    if (numbers[i]! - numbers[i - 1]! > 1) gaps.push([numbers[i - 1]! + 1, numbers[i]! - 1]);
  }
  return gaps;
}
