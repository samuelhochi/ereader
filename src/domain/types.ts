/** Datenmodell der Anwendung. Zeitstempel sind ISO-8601 in UTC, IDs sind UUIDs. */

export type Id = string;
export type Iso = string;

export interface BaseRecord {
  id: Id;
  createdAt: Iso;
  updatedAt: Iso;
  /** Gesetzt, solange der Datensatz im Papierkorb liegt. */
  deletedAt: Iso | null;
  /** Zählt bei jeder Änderung hoch. */
  rev: number;
  /** Eindeutige Kennung dieses Stands. */
  version: Id;
  /** Frühere Stände, neuster zuletzt. Daran erkennt der Abgleich, welche Seite weiter ist. */
  ancestors: Id[];
  /** Benutzer, der den Datensatz zuletzt geändert hat. */
  updatedBy: Id;
}

export type Role = 'admin' | 'editor' | 'reader';

export type FontId =
  | 'iowan' | 'georgia' | 'palatino' | 'charter' | 'baskerville'
  | 'times' | 'avenir' | 'system' | 'verdana' | 'typewriter';

export type PageTurn = 'curl' | 'slide' | 'none';

export type LibraryColumn = 'author' | 'category' | 'language' | 'captured' | 'read' | 'updated';

export type ReaderTheme = 'white' | 'sepia' | 'night';

export interface UserSettings {
  appearance: 'system' | 'light' | 'dark';
  readerTheme: ReaderTheme;
  fontId: FontId;
  /** Schriftgrösse im Lesemodus in Pixeln. */
  fontSize: number;
  lineHeight: number;
  /** Helligkeit der Leseseite, 0.3 bis 1. */
  brightness: number;
  scrolling: boolean;
  pageTurn: PageTurn;
  libraryView: 'grid' | 'list';
  libraryColumns: LibraryColumn[];
  defaultLanguage: BookLanguage;
  justify: boolean;
  backupReminderDays: number;
  /** Originalfotos nach der Texterkennung behalten. */
  keepScans: boolean;
}

export interface User extends BaseRecord {
  name: string;
  role: Role;
  avatarAssetId: Id | null;
  settings: UserSettings;
}

export type BookLanguage = 'de' | 'en';

export interface Book extends BaseRecord {
  title: string;
  author: string;
  language: BookLanguage;
  category: string;
  /** Seitenzahl des gedruckten Buchs, falls bekannt. */
  totalPages: number | null;
  coverAssetId: Id | null;
  archived: boolean;
}

/** Hervorgehobener Bereich im Text eines Blocks. */
export interface TextStyle { start: number; end: number; bold?: boolean; italic?: boolean }

/** `item` ist ein Punkt einer Aufzählung, `caption` die Legende zur Abbildung darüber. */
export type TextKind = 'heading' | 'paragraph' | 'item' | 'caption' | 'footnote';

export type Block =
  | { kind: TextKind; text: string; styles?: TextStyle[] }
  | { kind: 'image'; assetId: Id; alt: string };

export type NumberSource = 'detected' | 'inferred' | 'manual' | 'missing';

export interface Page extends BaseRecord {
  bookId: Id;
  /** Gedruckte Bezeichnung, zum Beispiel "45" oder "xii". Null, wenn unbekannt. */
  label: string | null;
  /** Aus der Bezeichnung abgeleiteter Sortierwert. Null sortiert ans Ende. */
  sortKey: number | null;
  numberSource: NumberSource;
  /** Seitentitel (Kolumnentitel) des gedruckten Buchs. Er gehört nicht zum Lesetext. */
  header?: string | null;
  blocks: Block[];
  /** Mittlere Sicherheit der Texterkennung, 0 bis 100. */
  confidence: number;
  reviewed: boolean;
  /** Aufnahmeserie und Position darin, zum Ergänzen fehlender Seitenzahlen. */
  seriesId: Id | null;
  seq: number;
  scanAssetId: Id | null;
}

export interface Asset extends BaseRecord {
  bookId: Id | null;
  kind: 'cover' | 'illustration' | 'scan' | 'avatar';
  mime: string;
  sha256: string;
  blob: Blob;
}

export interface Bookmark extends BaseRecord {
  userId: Id;
  bookId: Id;
  pageId: Id;
  note: string;
}

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink';

export interface Highlight extends BaseRecord {
  userId: Id;
  bookId: Id;
  pageId: Id;
  blockIndex: number;
  start: number;
  end: number;
  /** Markierter Wortlaut, damit die Stelle nach einer Textkorrektur auffindbar bleibt. */
  quote: string;
  color: HighlightColor;
  note: string;
}

export interface Progress extends BaseRecord {
  userId: Id;
  bookId: Id;
  currentPageId: Id | null;
  /** Leseposition innerhalb der Seite, 0 bis 1. */
  pageFraction: number;
  readPageIds: Id[];
  finishedAt: Iso | null;
}

export interface ReadingSession extends BaseRecord {
  userId: Id;
  bookId: Id;
  startedAt: Iso;
  seconds: number;
  pagesRead: number;
}

export const SYNC_TABLES = [
  'users', 'books', 'pages', 'assets', 'bookmarks', 'highlights', 'progress', 'sessions',
] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];

export type ChangeKind = 'create' | 'update' | 'delete' | 'restore' | 'purge' | 'merge';

/** Einträge werden nur angefügt, nie verändert. */
export interface AuditEntry {
  id: Id;
  table: SyncTable;
  recordId: Id;
  kind: ChangeKind;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  userId: Id;
  at: Iso;
  note: string;
}

export interface SyncRun {
  id: Id;
  at: Iso;
  userId: Id;
  kind: 'export' | 'import' | 'backup' | 'restore';
  fileName: string;
  added: number;
  updated: number;
  unchanged: number;
  conflicts: number;
}

/** Endgültig gelöschte Datensätze, damit ein Import sie nicht zurückbringt. */
export interface Tombstone {
  id: Id;
  table: SyncTable;
  at: Iso;
}

/** Foto in der Warteschlange der Texterkennung. Bleibt lokal, bis die Seite gespeichert ist. */
export interface Capture {
  id: Id;
  bookId: Id;
  userId: Id;
  seriesId: Id;
  seq: number;
  layout: 'auto' | 'single' | 'double';
  blob: Blob;
  status: 'queued' | 'error';
  error: string;
  /** Auch lesen, wenn das Foto als zu unscharf gilt. */
  force?: boolean;
  /** Seite, deren Text ersetzt wird, statt eine neue anzulegen. */
  replacePageId?: Id;
  /** Welche Seite des Fotos gemeint ist: 0 links oder einzeln, 1 rechts. */
  part?: number;
  createdAt: Iso;
}

/** Automatischer Sicherungspunkt vor kritischen Vorgängen. */
export interface Snapshot {
  id: Id;
  at: Iso;
  reason: string;
  blob: Blob;
}