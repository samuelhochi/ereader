import Dexie, { type Table } from 'dexie';
import type {
  Asset, AuditEntry, Book, Bookmark, Capture, Highlight, Page, Progress, ReadingSession,
  Snapshot, SyncRun, Tombstone, User, UserSettings,
} from '../domain/types';

/** Version des Datenformats in Exportdateien. Bei unverträglichen Änderungen erhöhen. */
export const DATA_FORMAT = 1;

export interface TableMap {
  users: User;
  books: Book;
  pages: Page;
  assets: Asset;
  bookmarks: Bookmark;
  highlights: Highlight;
  progress: Progress;
  sessions: ReadingSession;
}

export class ReaderDb extends Dexie {
  users!: Table<User, string>;
  books!: Table<Book, string>;
  pages!: Table<Page, string>;
  assets!: Table<Asset, string>;
  bookmarks!: Table<Bookmark, string>;
  highlights!: Table<Highlight, string>;
  progress!: Table<Progress, string>;
  sessions!: Table<ReadingSession, string>;
  audit!: Table<AuditEntry, string>;
  syncRuns!: Table<SyncRun, string>;
  tombstones!: Table<Tombstone, string>;
  captures!: Table<Capture, string>;
  snapshots!: Table<Snapshot, string>;

  constructor(name = 'ereader') {
    super(name);
    // Neue Schemaversionen als weitere version(n).stores(...).upgrade(...) anfügen.
    // Bestehende Versionen nie ändern, sonst schlägt die Migration auf Geräten fehl.
    this.version(1).stores({
      users: 'id, name',
      books: 'id, title, category, updatedAt',
      pages: 'id, bookId, [bookId+sortKey], seriesId',
      assets: 'id, bookId, sha256',
      bookmarks: 'id, bookId, [userId+bookId], pageId',
      highlights: 'id, bookId, [userId+bookId], pageId',
      progress: 'id, bookId, &[userId+bookId]',
      sessions: 'id, bookId, userId, startedAt',
      audit: 'id, recordId, table, at',
      syncRuns: 'id, at, kind',
      tombstones: 'id, table',
      captures: 'id, bookId, status, createdAt',
      snapshots: 'id, at',
    });
  }
}

export const db = new ReaderDb();

export const uuid = (): string => crypto.randomUUID();
export const nowIso = (): string => new Date().toISOString();

export const DEFAULT_SETTINGS: UserSettings = {
  appearance: 'system',
  readerTheme: 'white',
  fontId: 'iowan',
  fontSize: 20,
  lineHeight: 1.5,
  brightness: 1,
  scrolling: true,
  pageTurn: 'curl',
  libraryView: 'grid',
  libraryColumns: ['author', 'category', 'captured', 'read'],
  defaultLanguage: 'de',
  justify: false,
  backupReminderDays: 14,
  keepPhotos: false,
};
