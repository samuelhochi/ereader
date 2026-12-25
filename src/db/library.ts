import { comparePages } from '../domain/ordering';
import type { Asset, Block, Book, BookLanguage, Page, Progress, UserSettings } from '../domain/types';
import { db, DEFAULT_SETTINGS } from './db';
import { can, createRecord, purgeRecords, table, trashRecords, updateRecord, ValidationError } from './repo';
import { getCurrentUserId } from './session';

export type BookStatus = 'unread' | 'reading' | 'finished';
export const STATUS_LABEL: Record<BookStatus, string> = {
  unread: 'Ungelesen', reading: 'In Arbeit', finished: 'Gelesen',
};

export interface BookSummary {
  book: Book;
  progress: Progress | undefined;
  captured: number;
  /** Gesamtzahl der gedruckten Seiten, sonst die Zahl der erfassten Seiten. */
  total: number;
  read: number;
  percent: number;
  toReview: number;
  status: BookStatus;
}

export const needsReview = (p: Page): boolean => !p.reviewed;

export function summarize(book: Book, pages: Page[], progress: Progress | undefined): BookSummary {
  const ids = new Set(pages.map((p) => p.id));
  const read = progress?.readPageIds.filter((id) => ids.has(id)).length ?? 0;
  const total = Math.max(book.totalPages ?? 0, pages.length);
  const status: BookStatus = progress?.finishedAt ? 'finished' : progress?.currentPageId ? 'reading' : 'unread';
  return {
    book, progress, captured: pages.length, total, read, status,
    percent: total ? Math.round((read / total) * 100) : 0,
    toReview: pages.filter(needsReview).length,
  };
}

export async function loadSummaries(userId: string): Promise<BookSummary[]> {
  const [books, pages, progress] = await Promise.all([
    db.books.toArray(), db.pages.toArray(), db.progress.toArray(),
  ]);
  const byBook = new Map<string, Page[]>();
  for (const page of pages) {
    if (page.deletedAt) continue;
    const list = byBook.get(page.bookId);
    if (list) list.push(page);
    else byBook.set(page.bookId, [page]);
  }
  const mine = new Map(progress.filter((p) => p.userId === userId).map((p) => [p.bookId, p]));
  return books.filter((b) => !b.deletedAt)
    .map((b) => summarize(b, byBook.get(b.id) ?? [], mine.get(b.id)));
}

export async function loadPages(bookId: string): Promise<Page[]> {
  const pages = await db.pages.where('bookId').equals(bookId).toArray();
  return pages.filter((p) => !p.deletedAt).sort(comparePages);
}

/** Seiten mit derselben Seitenzahl, zum Beispiel nach einer zweiten Aufnahme. */
export function findDuplicates(pages: Page[]): Page[][] {
  const groups = new Map<number, Page[]>();
  for (const p of pages) {
    if (p.sortKey === null) continue;
    groups.set(p.sortKey, [...(groups.get(p.sortKey) ?? []), p]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

export async function sha256(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Speichert eine Datei. Gleiche Dateien desselben Buchs werden nur einmal abgelegt. */
export async function saveAsset(blob: Blob, kind: Asset['kind'], bookId: string | null): Promise<string> {
  const hash = await sha256(blob);
  const existing = await db.assets.where('sha256').equals(hash).first();
  if (existing && existing.bookId === bookId && existing.kind === kind && !existing.deletedAt) return existing.id;
  return (await createRecord('assets', { bookId, kind, mime: blob.type || 'image/jpeg', sha256: hash, blob })).id;
}

/* ---------- Fotos der Buchseiten ---------- */

/** Mit einer Version vor 1.3 gelesen: Der Aufbau des Buchs fehlt noch und lässt sich nur aus dem Foto nachholen. */
export const lacksLayout = (p: Page): boolean => {
  const texts = p.blocks.filter((b) => b.kind !== 'image');
  return texts.length > 0 && texts.every((b) => !b.layout);
};

/**
 * Löscht Fotos von Buchseiten endgültig. Text und Abbildungen bleiben.
 * Ein Foto mit zwei Seiten geht erst, wenn `done` für beide gilt.
 */
export async function deleteScans(done: (p: Page) => boolean): Promise<number> {
  const user = await db.users.get(getCurrentUserId() ?? '');
  if (!can(user?.role, 'edit')) return 0;
  return db.transaction('rw', db.tables, async () => {
    const byScan = new Map<string, Page[]>();
    await db.pages.each((p) => { if (p.scanAssetId) byScan.set(p.scanAssetId, [...(byScan.get(p.scanAssetId) ?? []), p]); });
    let count = 0;
    for (const [scan, pages] of byScan) {
      if (!pages.every(done)) continue;
      const note = 'Foto der Buchseite gelöscht';
      for (const p of pages) await updateRecord('pages', p.id, { scanAssetId: null }, { note });
      await purgeRecords('assets', [scan], note, true);
      count++;
    }
    return count;
  });
}

/** Räumt die Fotos fertig überführter Seiten weg. Seiten, die noch zu prüfen sind, behalten ihres zum Vergleichen. */
export async function releaseScans(): Promise<void> {
  const user = await db.users.get(getCurrentUserId() ?? '');
  if (!user || user.settings.keepPhotos) return;
  await deleteScans((p) => p.reviewed && !lacksLayout(p));
}

export interface BookInput {
  title: string;
  author: string;
  language: BookLanguage;
  category: string;
  totalPages: number | null;
}

export async function createBook(input: BookInput, cover: Blob | null): Promise<Book> {
  const book = await createRecord('books', {
    ...input, title: input.title.trim(), author: input.author.trim(), category: input.category.trim(),
    coverAssetId: null, archived: false,
  });
  if (cover) await setCover(book.id, cover);
  return book;
}

export async function setCover(bookId: string, cover: Blob): Promise<void> {
  await updateRecord('books', bookId, { coverAssetId: await saveAsset(cover, 'cover', bookId) });
}

export async function ensureProgress(bookId: string): Promise<Progress> {
  const userId = getCurrentUserId();
  if (!userId) throw new ValidationError('Bitte zuerst ein Benutzerprofil wählen.');
  return db.transaction('rw', db.tables, async () => {
    const found = await db.progress.where('[userId+bookId]').equals([userId, bookId]).first();
    return found ?? createRecord('progress', {
      userId, bookId, currentPageId: null, pageFraction: 0, readPageIds: [], finishedAt: null,
    });
  });
}

export async function savePosition(
  bookId: string, currentPageId: string, pageFraction: number, newlyRead: string[], finished: boolean,
): Promise<void> {
  const progress = await ensureProgress(bookId);
  await updateRecord('progress', progress.id, {
    currentPageId, pageFraction,
    readPageIds: [...new Set([...progress.readPageIds, ...newlyRead])],
    finishedAt: finished ? progress.finishedAt ?? new Date().toISOString() : progress.finishedAt,
  });
}

export async function setFinished(bookId: string, finished: boolean): Promise<void> {
  const [progress, pages] = [await ensureProgress(bookId), await loadPages(bookId)];
  await updateRecord('progress', progress.id, finished
    ? { finishedAt: new Date().toISOString(), readPageIds: pages.map((p) => p.id), currentPageId: progress.currentPageId ?? pages[0]?.id ?? null }
    : { finishedAt: null, readPageIds: [], currentPageId: null, pageFraction: 0 });
}

export async function saveSettings(patch: Partial<UserSettings>): Promise<void> {
  const id = getCurrentUserId();
  const user = id ? await db.users.get(id) : undefined;
  if (!user) return;
  await updateRecord('users', user.id, { settings: { ...DEFAULT_SETTINGS, ...user.settings, ...patch } });
}

/** Verschiebt alle Seiten eines doppelt angelegten Buchs in das andere. */
export async function mergeBooks(targetId: string, sourceId: string): Promise<void> {
  if (targetId === sourceId) return;
  await db.transaction('rw', db.tables, async () => {
    for (const name of ['pages', 'assets', 'bookmarks', 'highlights'] as const) {
      const ids = (await table(name).where('bookId').equals(sourceId).primaryKeys()) as string[];
      for (const id of ids) await updateRecord(name, id, { bookId: targetId }, { note: 'Bücher zusammengeführt' });
    }
    const [target, source] = [await db.books.get(targetId), await db.books.get(sourceId)];
    if (target && source && !target.coverAssetId && source.coverAssetId) {
      await updateRecord('books', targetId, { coverAssetId: source.coverAssetId });
    }
    await trashRecords('books', [sourceId], { note: 'Bücher zusammengeführt' });
  });
}

export const blockText = (b: Block): string => (b.kind === 'image' ? b.alt : b.text);
export const pageText = (p: Page): string => p.blocks.map(blockText).join('\n');
