import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, DEFAULT_SETTINGS } from '../src/db/db';
import { createBook, deleteScans, findDuplicates, loadPages, loadSummaries, mergeBooks, releaseScans, saveAsset, savePosition } from '../src/db/library';
import { createRecord, purgeRecords, redo, restoreRecords, trashRecords, undo, updateRecord } from '../src/db/repo';
import { setCurrentUserId } from '../src/db/session';
import { applyMerge, buildArchive, planMerge, readArchive, restoreArchive } from '../src/sync/archive';
import type { Role } from '../src/domain/types';

const addUser = (name: string, role: Role) =>
  createRecord('users', { name, role, avatarAssetId: null, settings: DEFAULT_SETTINGS });
const input = { title: 'Testbuch', author: 'Autorin', language: 'de' as const, category: 'Roman', totalPages: 200 };
const addPage = (bookId: string, n: number | null, text = `Seite ${n}`) => createRecord('pages', {
  bookId, label: n === null ? null : String(n), sortKey: n, numberSource: 'detected',
  blocks: [{ kind: 'paragraph', text }], confidence: 90, reviewed: true, seriesId: null, seq: 0, scanAssetId: null,
});
const photo = (text: string) => new Blob([text], { type: 'image/jpeg' });
async function wipe() {
  for (const t of db.tables) await t.clear();
}

let adminId = '';
beforeEach(async () => {
  setCurrentUserId(null);
  await wipe();
  adminId = (await addUser('Admin', 'admin')).id;
  setCurrentUserId(adminId);
});

describe('Fotos der Buchseiten', () => {
  const setup = async (patch: { reviewed?: boolean; old?: boolean }, scan?: string) => {
    const book = (await db.books.toArray())[0] ?? await createBook(input, null);
    const scanAssetId = scan ?? await saveAsset(photo(`Foto ${Math.random()}`), 'scan', book.id);
    const page = await addPage(book.id, 5);
    await updateRecord('pages', page.id, { scanAssetId, reviewed: patch.reviewed ?? true, blocks: [{ kind: 'paragraph', text: 'Text', ...(!patch.old && { layout: {} }) }] });
    return { id: page.id, scanAssetId };
  };
  it('löscht nur Fotos fertig überführter Seiten und behält Text und Abbildungen', async () => {
    const done = await setup({});
    const open = await setup({ reviewed: false });
    const old = await setup({ old: true });
    const picture = await saveAsset(photo('Abbildung'), 'illustration', (await db.books.toArray())[0]!.id);
    await releaseScans();
    expect((await db.assets.toCollection().primaryKeys()).sort()).toEqual([open.scanAssetId, old.scanAssetId, picture].sort());
    expect(await db.pages.get(done.id)).toMatchObject({ scanAssetId: null, blocks: [{ text: 'Text' }] });
    await deleteScans(() => true);
    expect(await db.assets.toCollection().primaryKeys()).toEqual([picture]);
  });
  it('wartet bei einer Doppelseite auf beide Seiten', async () => {
    const left = await setup({});
    const right = await setup({ reviewed: false }, left.scanAssetId);
    await releaseScans();
    expect(await db.assets.count()).toBe(1);
    await updateRecord('pages', right.id, { reviewed: true });
    await releaseScans();
    expect(await db.assets.count()).toBe(0);
  });
  it('behält Fotos auf Wunsch', async () => {
    await setup({});
    await updateRecord('users', adminId, { settings: { ...DEFAULT_SETTINGS, keepPhotos: true } });
    await releaseScans();
    expect(await db.assets.count()).toBe(1);
  });
  it('lässt Rückgängig nach dem Löschen zu, ohne auf das fehlende Foto zu verweisen', async () => {
    const page = await setup({ reviewed: false });
    await updateRecord('pages', page.id, { reviewed: true }, { undo: 'Seite bearbeitet' });
    await releaseScans();
    expect(await undo()).toBe('Seite bearbeitet');
    expect(await db.pages.get(page.id)).toMatchObject({ reviewed: false, scanAssetId: null });
  });
});

describe('Datenbank', () => {
  it('ordnet nachträglich erfasste Seiten richtig ein und zählt den Fortschritt', async () => {
    const book = await createBook(input, null);
    const late = await addPage(book.id, 120);
    await addPage(book.id, null);
    const early = await addPage(book.id, 12);
    expect((await loadPages(book.id)).map((p) => p.sortKey)).toEqual([12, 120, null]);
    await savePosition(book.id, late.id, 0, [early.id], false);
    const [summary] = await loadSummaries(adminId);
    expect(summary).toMatchObject({ captured: 3, total: 200, read: 1, status: 'reading' });
    await addPage(book.id, 12, 'nochmals');
    expect(findDuplicates(await loadPages(book.id))).toHaveLength(1);
  });

  it('protokolliert vorherige und neue Werte', async () => {
    const book = await createBook(input, null);
    await updateRecord('books', book.id, { title: 'Neu' }, { note: 'Korrektur' });
    const entry = (await db.audit.where('recordId').equals(book.id).toArray()).find((e) => e.kind === 'update');
    expect(entry).toMatchObject({ before: { title: 'Testbuch' }, after: { title: 'Neu' }, userId: adminId, note: 'Korrektur' });
  });

  it('kann Schritte rückgängig machen und wiederholen', async () => {
    const book = await createBook(input, null);
    await trashRecords('books', [book.id], { undo: 'Buch gelöscht' });
    expect(await loadSummaries(adminId)).toHaveLength(0);
    expect(await undo()).toBe('Buch gelöscht');
    expect(await loadSummaries(adminId)).toHaveLength(1);
    await redo();
    expect(await loadSummaries(adminId)).toHaveLength(0);
    await restoreRecords('books', [book.id]);
    expect(await loadSummaries(adminId)).toHaveLength(1);
  });

  it('setzt Rollen und Eingabeprüfung durch', async () => {
    const reader = await addUser('Leserin', 'reader');
    const book = await createBook(input, null);
    await expect(createBook({ ...input, title: ' ' }, null)).rejects.toThrow('Titel');
    await expect(createBook({ ...input, totalPages: -3 }, null)).rejects.toThrow('Seitenzahl');
    setCurrentUserId(reader.id);
    await expect(updateRecord('books', book.id, { title: 'X' })).rejects.toThrow('nur lesen');
    await expect(updateRecord('users', adminId, { name: 'X' })).rejects.toThrow();
    const page = await db.pages.toArray();
    expect(page).toHaveLength(0);
    await expect(savePosition(book.id, 'p', 0, [], false)).resolves.toBeUndefined();
  });

  it('speichert gleiche Bilder nur einmal', async () => {
    const book = await createBook(input, null);
    expect(await saveAsset(photo('a'), 'illustration', book.id)).toBe(await saveAsset(photo('a'), 'illustration', book.id));
  });

  it('führt doppelte Bücher zusammen', async () => {
    const [a, b] = [await createBook(input, null), await createBook(input, null)];
    await addPage(a.id, 1);
    await addPage(b.id, 2);
    await mergeBooks(a.id, b.id);
    expect(await loadPages(a.id)).toHaveLength(2);
    expect(await loadSummaries(adminId)).toHaveLength(1);
  });
});

describe('Sicherung und Abgleich', () => {
  async function filled() {
    const book = await createBook(input, photo('cover'));
    const page = await addPage(book.id, 5);
    return { book, page };
  }

  it('stellt eine Sicherung vollständig wieder her', async () => {
    const { book } = await filled();
    const archive = await readArchive(await buildArchive());
    await wipe();
    setCurrentUserId(null);
    await restoreArchive(archive, 'test.zip');
    const restored = await db.books.get(book.id);
    expect(restored?.title).toBe('Testbuch');
    expect((await db.assets.get(restored!.coverAssetId!))?.mime).toBe('image/jpeg');
    expect(await db.audit.count()).toBeGreaterThan(0);
  });

  it('gleicht Änderungen ab, ohne Lokales zu überschreiben', async () => {
    const { book, page } = await filled();
    const shared = await buildArchive();
    // Anderes Gerät ändert die Seite.
    await updateRecord('pages', page.id, { label: '6', sortKey: 6 });
    const fromOther = await readArchive(await buildArchive());
    await wipe();
    await restoreArchive(await readArchive(shared), 'stand.zip');

    const clean = await planMerge(fromOther);
    expect(clean.conflicts).toHaveLength(0);
    expect(clean.writes.filter((w) => w.table === 'pages')).toHaveLength(1);

    await updateRecord('pages', page.id, { label: '7', sortKey: 7 });
    const plan = await planMerge(fromOther);
    expect(plan.conflicts).toHaveLength(1);
    await expect(applyMerge(plan, new Map(), 'x.zip')).rejects.toThrow('Konflikte');
    await applyMerge(plan, new Map([[page.id, 'incoming' as const]]), 'x.zip');
    expect((await db.pages.get(page.id))?.sortKey).toBe(6);
    expect(await db.snapshots.count()).toBeGreaterThan(0);
    expect((await planMerge(fromOther)).conflicts).toHaveLength(0);
    expect((await db.books.get(book.id))?.title).toBe('Testbuch');
  });

  it('bringt endgültig Gelöschtes nicht zurück', async () => {
    const { book } = await filled();
    const old = await readArchive(await buildArchive());
    await purgeRecords('books', [book.id]);
    const plan = await planMerge(old);
    expect(plan.writes.filter((w) => w.table === 'books' || w.table === 'pages')).toHaveLength(0);
  });

  it('weist fremde und beschädigte Dateien ab', async () => {
    await expect(readArchive(new Blob(['kein zip']))).rejects.toThrow('ZIP');
    await filled();
    const bytes = new Uint8Array(await (await buildArchive()).arrayBuffer());
    await expect(readArchive(new Blob([bytes.slice(0, bytes.length / 2)]))).rejects.toThrow();
  });

  it('gibt einzelne Bücher ohne persönliche Daten weiter', async () => {
    const { book } = await filled();
    await createBook({ ...input, title: 'Anderes' }, null);
    const archive = await readArchive(await buildArchive([book.id]));
    expect(archive.tables.books).toHaveLength(1);
    expect(archive.tables.users).toHaveLength(0);
    expect(archive.audit).toHaveLength(0);
  });
});
