import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { Asset, AuditEntry, BaseRecord, Progress, SyncRun, SyncTable, Tombstone } from '../domain/types';
import { SYNC_TABLES } from '../domain/types';
import { DATA_FORMAT, db, nowIso, uuid } from '../db/db';
import { sha256 } from '../db/library';
import { advance, clearUndo, table, writeAudit } from '../db/repo';
import { getCurrentUserId, setCurrentUserId } from '../db/session';
import { mergeRecords, type Conflict } from './merge';

export type ArchiveKind = 'full' | 'book';

interface Manifest {
  app: 'ereader-iphone';
  format: number;
  kind: ArchiveKind;
  createdAt: string;
  counts: Record<string, number>;
}

export interface Archive {
  manifest: Manifest;
  tables: Record<SyncTable, BaseRecord[]>;
  audit: AuditEntry[];
  syncRuns: SyncRun[];
  tombstones: Tombstone[];
}

export class ArchiveError extends Error {}

const stamp = () => nowIso().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');

/* ---------- Schreiben ---------- */

/** Erstellt eine ZIP-Datei mit allen Daten oder nur mit den angegebenen Büchern. */
export async function buildArchive(bookIds?: string[]): Promise<Blob> {
  const tables = {} as Archive['tables'];
  for (const name of SYNC_TABLES) tables[name] = await db.table(name).toArray();
  let audit = await db.audit.toArray();
  let tombstones = await db.tombstones.toArray();
  let syncRuns = await db.syncRuns.toArray();

  if (bookIds) {
    // Einzelne Bücher werden ohne persönliche Daten weitergegeben.
    const wanted = new Set(bookIds);
    tables.books = tables.books.filter((b) => wanted.has(b.id));
    tables.pages = tables.pages.filter((p) => wanted.has((p as BaseRecord & { bookId: string }).bookId) && !p.deletedAt);
    tables.assets = tables.assets.filter((a) => wanted.has((a as Asset).bookId ?? ''));
    for (const name of ['users', 'bookmarks', 'highlights', 'progress', 'sessions'] as const) tables[name] = [];
    audit = [];
    tombstones = [];
    syncRuns = [];
  }

  const files: Zippable = {};
  for (const asset of tables.assets as Asset[]) {
    files[`files/${asset.id}`] = [new Uint8Array(await asset.blob.arrayBuffer()), { level: 0 }];
  }
  const json = (value: unknown) => strToU8(JSON.stringify(value));
  for (const name of SYNC_TABLES) {
    files[`data/${name}.json`] = json(name === 'assets'
      ? (tables.assets as Asset[]).map(({ blob: _blob, ...rest }) => rest)
      : tables[name]);
  }
  files['data/audit.json'] = json(audit);
  files['data/tombstones.json'] = json(tombstones);
  files['data/syncRuns.json'] = json(syncRuns);
  const manifest: Manifest = {
    app: 'ereader-iphone', format: DATA_FORMAT, kind: bookIds ? 'book' : 'full', createdAt: nowIso(),
    counts: Object.fromEntries(SYNC_TABLES.map((n) => [n, tables[n].length])),
  };
  files['manifest.json'] = json(manifest);
  return new Blob([zipSync(files, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}

export async function logRun(kind: SyncRun['kind'], fileName: string, numbers: Partial<SyncRun> = {}): Promise<void> {
  await db.syncRuns.add({
    id: uuid(), at: nowIso(), userId: getCurrentUserId() ?? 'system', kind, fileName,
    added: 0, updated: 0, unchanged: 0, conflicts: 0, ...numbers,
  });
}

export const archiveName = (purpose: 'Sicherung' | 'Abgleich' | 'Buch') => `eReader-${purpose}-${stamp()}.zip`;

/* ---------- Lesen und prüfen ---------- */

const MAX_UNPACKED = 4 * 1024 ** 3;

export async function readArchive(file: Blob): Promise<Archive> {
  let entries: Record<string, Uint8Array>;
  let unpacked = 0;
  try {
    entries = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter(entry) {
        unpacked += entry.originalSize;
        if (unpacked > MAX_UNPACKED) throw new ArchiveError('Die Datei ist zu gross.');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ArchiveError) throw error;
    throw new ArchiveError('Die Datei ist keine gültige ZIP-Datei oder beschädigt.');
  }
  const parse = <T>(path: string): T => {
    const raw = entries[path];
    if (!raw) throw new ArchiveError(`In der Datei fehlt «${path}». Sie ist unvollständig.`);
    try {
      return JSON.parse(strFromU8(raw)) as T;
    } catch {
      throw new ArchiveError(`«${path}» ist nicht lesbar.`);
    }
  };

  const manifest = parse<Manifest>('manifest.json');
  if (manifest.app !== 'ereader-iphone') throw new ArchiveError('Diese Datei stammt nicht aus dem E-Reader.');
  if (!(manifest.format >= 1 && manifest.format <= DATA_FORMAT)) {
    throw new ArchiveError('Diese Datei stammt aus einer neueren Version. Bitte aktualisiere zuerst die App.');
  }

  const tables = {} as Archive['tables'];
  for (const name of SYNC_TABLES) {
    const rows = parse<BaseRecord[]>(`data/${name}.json`);
    if (!Array.isArray(rows) || rows.length !== manifest.counts[name]) {
      throw new ArchiveError(`Der Bereich «${name}» ist unvollständig.`);
    }
    for (const row of rows) {
      if (typeof row?.id !== 'string' || typeof row.version !== 'string' || !Array.isArray(row.ancestors)) {
        throw new ArchiveError(`Der Bereich «${name}» enthält ungültige Datensätze.`);
      }
    }
    tables[name] = rows;
  }
  for (const page of tables.pages as Array<BaseRecord & { blocks?: unknown }>) {
    if (!Array.isArray(page.blocks)) throw new ArchiveError('Eine Buchseite enthält keinen gültigen Inhalt.');
  }
  tables.assets = await Promise.all((tables.assets as Asset[]).map(async (asset) => {
    const bytes = entries[`files/${asset.id}`];
    if (!bytes) throw new ArchiveError('In der Datei fehlt ein Bild. Sie ist unvollständig.');
    if (!/^image\/(jpeg|png|webp|heic|heif|gif)$/.test(asset.mime)) throw new ArchiveError('Die Datei enthält ein nicht unterstütztes Bildformat.');
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: asset.mime });
    if ((await sha256(blob)) !== asset.sha256) throw new ArchiveError('Ein Bild in der Datei ist beschädigt.');
    return { ...asset, blob };
  }));
  return {
    manifest, tables,
    audit: parse('data/audit.json'), tombstones: parse('data/tombstones.json'), syncRuns: parse('data/syncRuns.json'),
  };
}

/* ---------- Sicherungspunkte ---------- */

export async function takeSnapshot(reason: string): Promise<void> {
  const blob = await buildArchive();
  await db.snapshots.add({ id: uuid(), at: nowIso(), reason, blob });
  const all = await db.snapshots.orderBy('at').reverse().primaryKeys();
  await db.snapshots.bulkDelete(all.slice(3));
}

/* ---------- Abgleich ---------- */

export interface TableConflict { table: SyncTable; conflict: Conflict<BaseRecord> }
export interface MergePlan {
  archive: Archive;
  writes: Array<{ table: SyncTable; record: BaseRecord; isNew: boolean }>;
  conflicts: TableConflict[];
  unchanged: number;
}

/** Vereint zwei Lesestände: gelesene Seiten beider Geräte, Position der neueren. */
export function mergeProgress(a: Progress, b: Progress): Progress {
  const newer = a.updatedAt >= b.updatedAt ? a : b;
  return {
    ...newer, id: a.id,
    readPageIds: [...new Set([...a.readPageIds, ...b.readPageIds])],
    finishedAt: a.finishedAt ?? b.finishedAt,
    rev: Math.max(a.rev, b.rev) + 1, version: uuid(),
    ancestors: [...new Set([...a.ancestors, ...b.ancestors, a.version, b.version])].slice(-60),
  };
}

/** Berechnet, was ein Import ändern würde, ohne etwas zu schreiben. */
export async function planMerge(archive: Archive): Promise<MergePlan> {
  const buried = new Set((await db.tombstones.toArray()).map((t) => t.id));
  const plan: MergePlan = { archive, writes: [], conflicts: [], unchanged: 0 };
  for (const name of SYNC_TABLES) {
    const local = (await db.table(name).toArray()) as BaseRecord[];
    let incoming = archive.tables[name].filter((r) => !buried.has(r.id));
    if (name === 'progress') {
      // Dasselbe Buch kann auf zwei Geräten je einen eigenen Lesestand erhalten haben.
      const mine = new Map((local as Progress[]).map((p) => [`${p.userId}|${p.bookId}`, p]));
      incoming = (incoming as Progress[]).filter((p) => {
        const own = mine.get(`${p.userId}|${p.bookId}`);
        if (!own || own.id === p.id) return true;
        if (p.readPageIds.every((id) => own.readPageIds.includes(id)) && own.updatedAt >= p.updatedAt) plan.unchanged++;
        else plan.writes.push({ table: name, record: mergeProgress(own, p), isNew: false });
        return false;
      });
    }
    const result = mergeRecords(local, incoming);
    plan.unchanged += result.unchanged;
    result.add.forEach((record) => plan.writes.push({ table: name, record, isNew: true }));
    result.update.forEach((record) => plan.writes.push({ table: name, record, isNew: false }));
    for (const conflict of result.conflicts) {
      if (name === 'progress') {
        plan.writes.push({ table: name, record: mergeProgress(conflict.local as Progress, conflict.incoming as Progress), isNew: false });
      } else plan.conflicts.push({ table: name, conflict });
    }
  }
  return plan;
}

export type Choice = 'local' | 'incoming';

/** Führt den geplanten Import aus. `choices` enthält die Entscheidung je Datensatz-ID. */
export async function applyMerge(plan: MergePlan, choices: ReadonlyMap<string, Choice>, fileName: string): Promise<SyncRun> {
  const open = plan.conflicts.filter((c) => !choices.has(c.conflict.local.id));
  if (open.length) throw new ArchiveError('Bitte entscheide zuerst alle Konflikte.');
  await takeSnapshot(`Vor dem Abgleich mit «${fileName}»`);
  const userId = getCurrentUserId() ?? 'system';
  const run: SyncRun = {
    id: uuid(), at: nowIso(), userId, kind: 'import', fileName,
    added: plan.writes.filter((w) => w.isNew).length,
    updated: plan.writes.filter((w) => !w.isNew).length,
    unchanged: plan.unchanged, conflicts: plan.conflicts.length,
  };
  await db.transaction('rw', db.tables, async () => {
    for (const { table: name, record } of plan.writes) await db.table(name).put(record);
    for (const { table: name, conflict: { local, incoming } } of plan.conflicts) {
      const winner = choices.get(local.id) === 'incoming' ? incoming : local;
      const loser = winner === local ? incoming : local;
      const next = advance(winner, {}, userId);
      // Beide Vorgeschichten behalten, damit derselbe Konflikt nicht erneut erscheint.
      next.ancestors = [...new Set([...loser.ancestors, loser.version, ...next.ancestors])].slice(-60);
      await db.table(name).put(next);
      const visible = ({ blob: _b, ancestors: _a, ...rest }: BaseRecord & { blob?: Blob }) => rest;
      await writeAudit(name, local.id, 'merge', visible(loser), visible(next), userId, `Konflikt beim Abgleich mit «${fileName}» entschieden`);
    }
    await db.audit.bulkPut(plan.archive.audit);
    await db.syncRuns.bulkPut(plan.archive.syncRuns);
    for (const stone of plan.archive.tombstones) {
      // Auf dem anderen Gerät endgültig Gelöschtes kommt hier nur in den Papierkorb.
      const own = await table(stone.table).get(stone.id);
      if (!own) await db.tombstones.put(stone);
      else if (!own.deletedAt) await db.table(stone.table).put(advance(own as BaseRecord, { deletedAt: nowIso() }, userId));
    }
    await db.syncRuns.add(run);
  });
  clearUndo();
  return run;
}

/* ---------- Wiederherstellung ---------- */

/** Ersetzt den gesamten Datenbestand durch die Sicherung. */
export async function restoreArchive(archive: Archive, fileName: string): Promise<void> {
  if (archive.manifest.kind !== 'full') throw new ArchiveError('Diese Datei enthält nur einzelne Bücher. Bitte verwende den Abgleich.');
  if (archive.tables.users.length === 0) throw new ArchiveError('Die Sicherung enthält kein Benutzerprofil.');
  if ((await db.users.count()) > 0) await takeSnapshot(`Vor der Wiederherstellung von «${fileName}»`);
  await db.transaction('rw', db.tables, async () => {
    for (const name of SYNC_TABLES) {
      await db.table(name).clear();
      await db.table(name).bulkAdd(archive.tables[name]);
    }
    await db.audit.clear();
    await db.audit.bulkAdd(archive.audit);
    await db.tombstones.clear();
    await db.tombstones.bulkAdd(archive.tombstones);
    await db.syncRuns.bulkPut(archive.syncRuns);
  });
  const users = archive.tables.users.filter((u) => !u.deletedAt);
  if (!users.some((u) => u.id === getCurrentUserId())) setCurrentUserId(users[0]?.id ?? null);
  // Der Bestand entspricht genau dieser Datei, sie zählt darum als Sicherung.
  await logRun('backup', fileName, { at: archive.manifest.createdAt });
  await logRun('restore', fileName, { added: SYNC_TABLES.reduce((s, n) => s + archive.tables[n].length, 0) });
  clearUndo();
}
