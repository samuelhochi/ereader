import type { BaseRecord } from '../domain/types';

export interface Conflict<T> {
  local: T;
  incoming: T;
}

export interface MergeResult<T> {
  add: T[];
  update: T[];
  unchanged: number;
  /** Auf beiden Geräten geändert. Der Benutzer entscheidet, nichts wird überschrieben. */
  conflicts: Conflict<T>[];
}

const IGNORED = new Set(['updatedAt', 'updatedBy', 'rev', 'version', 'ancestors', 'blob']);

/** Vergleicht den Inhalt ohne Verwaltungsfelder, unabhängig von der Reihenfolge der Felder. */
export function sameContent(a: BaseRecord, b: BaseRecord): boolean {
  return stable(a) === stable(b);
}

function stable(value: unknown, top = true): string {
  if (Array.isArray(value)) return `[${value.map((v) => stable(v, false)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([key, v]) => v !== undefined && !(top && IGNORED.has(key)))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v, false)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Führt zwei Datenbestände zusammen. Jeder Datensatz kennt seine früheren Stände. Kommt der
 * lokale Stand in der Vorgeschichte des importierten vor, ist der Import eine Weiterführung
 * und gewinnt, umgekehrt bleibt der lokale Stand. Trifft beides nicht zu, wurde auf beiden
 * Geräten geändert und es ist ein Konflikt. Löschungen folgen derselben Regel.
 */
export function mergeRecords<T extends BaseRecord>(
  local: readonly T[],
  incoming: readonly T[],
): MergeResult<T> {
  const mine = new Map(local.map((r) => [r.id, r]));
  const result: MergeResult<T> = { add: [], update: [], unchanged: 0, conflicts: [] };

  for (const theirs of incoming) {
    const own = mine.get(theirs.id);
    if (!own) result.add.push(theirs);
    else if (own.version === theirs.version || own.ancestors.includes(theirs.version)) result.unchanged++;
    else if (theirs.ancestors.includes(own.version)) result.update.push(theirs);
    else if (sameContent(own, theirs)) result.unchanged++;
    else result.conflicts.push({ local: own, incoming: theirs });
  }
  return result;
}
