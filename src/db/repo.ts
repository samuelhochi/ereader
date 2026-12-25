import type { Table } from 'dexie';
import type { BaseRecord, ChangeKind, Role, SyncTable } from '../domain/types';
import { db, nowIso, uuid, type TableMap } from './db';
import { getCurrentUserId } from './session';

export type Draft<T extends BaseRecord> = Omit<T, keyof BaseRecord> & { id?: string };
type Patch<K extends SyncTable> = Partial<Omit<TableMap[K], keyof BaseRecord>>;

/** Lesefortschritt und Lesezeiten ändern sich laufend und stehen nicht im Protokoll. */
const NOT_AUDITED: ReadonlySet<SyncTable> = new Set(['progress', 'sessions']);
const PERSONAL: ReadonlySet<SyncTable> = new Set(['bookmarks', 'highlights', 'progress', 'sessions']);
const MAX_ANCESTORS = 60;

export class PermissionError extends Error {}
export class ValidationError extends Error {}

export const table = <K extends SyncTable>(name: K) =>
  db.table(name) as Table<TableMap[K], string>;

/* ---------- Berechtigungen ---------- */

export type Action = 'edit' | 'manage';
export function can(role: Role | undefined, action: Action): boolean {
  if (role === 'admin') return true;
  return role === 'editor' && action === 'edit';
}

async function authorize(name: SyncTable, recordId?: string): Promise<string> {
  const userId = getCurrentUserId();
  const user = userId ? await db.users.get(userId) : undefined;
  if (!user) {
    // Nur beim allerersten Start gibt es noch kein Profil.
    if (name === 'users' && (await db.users.count()) === 0) return recordId ?? 'system';
    throw new PermissionError('Bitte zuerst ein Benutzerprofil wählen.');
  }
  if (PERSONAL.has(name) || (name === 'users' && recordId === user.id)) return user.id;
  if (!can(user.role, name === 'users' ? 'manage' : 'edit')) {
    // Profilbilder darf jede Person für sich selbst speichern.
    if (name === 'assets') return user.id;
    throw new PermissionError('Dein Profil darf nur lesen. Eine Administratorin oder ein Administrator kann die Rolle ändern.');
  }
  return user.id;
}

/* ---------- Validierung ---------- */

function validate(name: SyncTable, record: Record<string, unknown>): void {
  const fail = (message: string) => { throw new ValidationError(message); };
  if (name === 'books') {
    if (!String(record.title ?? '').trim()) fail('Das Buch braucht einen Titel.');
    if (record.language !== 'de' && record.language !== 'en') fail('Die Buchsprache muss Deutsch oder Englisch sein.');
    const total = record.totalPages;
    if (total !== null && !(Number.isInteger(total) && (total as number) > 0 && (total as number) < 10_000)) {
      fail('Die Seitenzahl muss zwischen 1 und 9999 liegen.');
    }
  }
  if (name === 'users' && !String(record.name ?? '').trim()) fail('Das Profil braucht einen Namen.');
  if (name === 'pages' && !Array.isArray(record.blocks)) fail('Die Seite enthält keinen gültigen Inhalt.');
}

/* ---------- Protokoll und Rückgängig ---------- */

function forAudit(record: BaseRecord | null): Record<string, unknown> | null {
  if (!record) return null;
  const { ancestors: _a, version: _v, blob: _b, ...rest } = record as BaseRecord & { blob?: Blob };
  return rest;
}

/** Hält im Protokoll nur die Felder fest, die sich geändert haben. */
function diff(before: BaseRecord, after: BaseRecord) {
  const a = forAudit(before)!;
  const b = forAudit(after)!;
  const old: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (['updatedAt', 'updatedBy', 'rev'].includes(key)) continue;
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
      old[key] = a[key];
      next[key] = b[key];
    }
  }
  return { before: old, after: next };
}

export async function writeAudit(
  name: SyncTable, recordId: string, kind: ChangeKind,
  before: Record<string, unknown> | null, after: Record<string, unknown> | null,
  userId: string, note = '',
): Promise<void> {
  if (NOT_AUDITED.has(name)) return;
  // Persönliche Anzeigeeinstellungen ändern sich ständig und gehören nicht ins Protokoll.
  if (name === 'users' && kind === 'update' && Object.keys(after ?? {}).every((key) => key === 'settings')) return;
  await db.audit.add({ id: uuid(), table: name, recordId, kind, before, after, userId, at: nowIso(), note });
}

interface Step { name: SyncTable; id: string; before: BaseRecord | null; after: BaseRecord | null }
interface Group { label: string; steps: Step[] }
const undoStack: Group[] = [];
const redoStack: Group[] = [];
const listeners = new Set<() => void>();

export const undoState = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  /** Bezeichnung des nächsten Schritts, leer wenn keiner vorhanden ist. */
  undoLabel: () => undoStack[undoStack.length - 1]?.label ?? '',
  redoLabel: () => redoStack[redoStack.length - 1]?.label ?? '',
};
const notify = () => listeners.forEach((l) => l());

export interface WriteOptions {
  /** Bezeichnung für "Rückgängig". Ohne Angabe ist der Schritt nicht rückgängig machbar. */
  undo?: string;
  note?: string;
}

function remember(label: string | undefined, steps: Step[]) {
  if (!label || steps.length === 0) return;
  undoStack.push({ label, steps });
  if (undoStack.length > 50) undoStack.shift();
  redoStack.length = 0;
  notify();
}

export function clearUndo() {
  undoStack.length = redoStack.length = 0;
  notify();
}

/** Nächster Stand eines Datensatzes mit fortgeschriebener Vorgeschichte. */
export function advance<T extends BaseRecord>(current: T, patch: Partial<T>, userId: string): T {
  return {
    ...current, ...patch,
    id: current.id, createdAt: current.createdAt,
    updatedAt: nowIso(), updatedBy: userId, rev: current.rev + 1, version: uuid(),
    ancestors: [...current.ancestors, current.version].slice(-MAX_ANCESTORS),
  };
}

async function apply(group: Group, direction: 'undo' | 'redo') {
  await db.transaction('rw', db.tables, async () => {
    const steps = direction === 'undo' ? [...group.steps].reverse() : group.steps;
    for (const step of steps) {
      const target = direction === 'undo' ? step.before : step.after;
      const current = await table(step.name).get(step.id);
      if (!current) continue;
      const userId = await authorize(step.name, step.id);
      const patch: Partial<BaseRecord> = target ? { ...target } : { deletedAt: nowIso() };
      // Das Foto der Seite kann inzwischen gelöscht sein.
      const scan = (patch as Partial<TableMap['pages']>).scanAssetId;
      if (scan && !(await db.assets.get(scan))) (patch as Partial<TableMap['pages']>).scanAssetId = null;
      const next = advance(current as BaseRecord, patch, userId);
      await db.table(step.name).put(next);
      const change = diff(current, next);
      await writeAudit(step.name, step.id, 'update', change.before, change.after, userId,
        `${direction === 'undo' ? 'Rückgängig' : 'Wiederholt'}: ${group.label}`);
    }
  });
}

export async function undo(): Promise<string | null> {
  const group = undoStack.pop();
  if (!group) return null;
  await apply(group, 'undo');
  redoStack.push(group);
  notify();
  return group.label;
}

export async function redo(): Promise<string | null> {
  const group = redoStack.pop();
  if (!group) return null;
  await apply(group, 'redo');
  undoStack.push(group);
  notify();
  return group.label;
}

/* ---------- Schreiben ---------- */

export async function createRecord<K extends SyncTable>(
  name: K, draft: Draft<TableMap[K]>, options: WriteOptions = {},
): Promise<TableMap[K]> {
  validate(name, draft as unknown as Record<string, unknown>);
  const at = nowIso();
  const id = draft.id ?? uuid();
  const record = await db.transaction('rw', db.tables, async () => {
    const userId = await authorize(name, id);
    const created = {
      ...draft, id, createdAt: at, updatedAt: at, deletedAt: null, rev: 1, version: uuid(),
      ancestors: [], updatedBy: userId,
    } as unknown as TableMap[K];
    await table(name).add(created);
    await writeAudit(name, id, 'create', null, forAudit(created), userId, options.note);
    return created;
  });
  remember(options.undo, [{ name, id, before: null, after: record }]);
  return record;
}

async function change<K extends SyncTable>(
  name: K, ids: string[], patch: (current: TableMap[K]) => Partial<TableMap[K]>,
  kind: ChangeKind, options: WriteOptions,
): Promise<void> {
  const steps: Step[] = [];
  await db.transaction('rw', db.tables, async () => {
    for (const id of ids) {
      const current = await table(name).get(id);
      if (!current) continue;
      const userId = await authorize(name, id);
      const next = advance(current, patch(current), userId);
      const difference = diff(current, next);
      if (Object.keys(difference.after).length === 0) continue;
      validate(name, next as unknown as Record<string, unknown>);
      await table(name).put(next);
      await writeAudit(name, id, kind, difference.before, difference.after, userId, options.note);
      steps.push({ name, id, before: current, after: next });
    }
  });
  remember(options.undo, steps);
}

export const updateRecord = <K extends SyncTable>(
  name: K, id: string, patch: Patch<K>, options: WriteOptions = {},
) => change(name, [id], () => patch as Partial<TableMap[K]>, 'update', options);

export const updateMany = <K extends SyncTable>(
  name: K, ids: string[], patch: Patch<K>, options: WriteOptions = {},
) => change(name, ids, () => patch as Partial<TableMap[K]>, 'update', options);

/** Legt Datensätze in den Papierkorb. */
export const trashRecords = (name: SyncTable, ids: string[], options: WriteOptions = {}) =>
  change(name, ids, () => ({ deletedAt: nowIso() }) as never, 'delete', options);

export const restoreRecords = (name: SyncTable, ids: string[], options: WriteOptions = {}) =>
  change(name, ids, () => ({ deletedAt: null }) as never, 'restore', options);

/** Löscht endgültig und hinterlässt einen Vermerk, damit ein Import nichts zurückbringt. */
export async function purgeRecords(name: SyncTable, ids: string[], note = '', keepUndo = false): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    for (const id of ids) {
      const current = await table(name).get(id);
      if (!current) continue;
      const userId = await authorize(name, id);
      if (name === 'books') {
        for (const child of ['pages', 'assets', 'bookmarks', 'highlights', 'progress'] as const) {
          const childIds = (await table(child).where('bookId').equals(id).primaryKeys()) as string[];
          await db.tombstones.bulkPut(childIds.map((c) => ({ id: c, table: child, at: nowIso() })));
          await db.table(child).bulkDelete(childIds);
        }
        await db.captures.where('bookId').equals(id).delete();
      }
      await db.table(name).delete(id);
      await db.tombstones.put({ id, table: name, at: nowIso() });
      await writeAudit(name, id, 'purge', name === 'pages' ? { gelöscht: true } : forAudit(current), null, userId, note);
    }
  });
  if (!keepUndo) clearUndo();
}
