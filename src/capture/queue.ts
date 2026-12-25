import { inferMissingNumbers } from '../domain/ordering';
import type { Block, Capture, NumberSource, Page } from '../domain/types';
import { db, nowIso, uuid } from '../db/db';
import { loadPages, releaseScans, saveAsset } from '../db/library';
import { createRecord, updateRecord } from '../db/repo';
import { getCurrentUserId } from '../db/session';
import { releaseOcr } from './ocr';
import { recognizePhoto, resizePhoto, type RecognizedPage } from './photo';

/**
 * Fotos werden zuerst gespeichert und dann verarbeitet. Wird die App dazwischen geschlossen,
 * geht nichts verloren: Beim nächsten Start läuft die Warteschlange weiter.
 */
export async function enqueue(
  bookId: string, seriesId: string, layout: Capture['layout'], photos: Blob[], force = false,
): Promise<void> {
  const userId = getCurrentUserId();
  if (!userId) return;
  const start = (await db.captures.where('bookId').equals(bookId).count()) + Date.now();
  await db.captures.bulkAdd(photos.map((blob, i) => ({
    id: uuid(), bookId, userId, seriesId, seq: start + i, layout, blob,
    status: 'queued' as const, error: '', force, createdAt: nowIso(),
  })));
  void processQueue();
}

const listeners = new Set<() => void>();
let running = false;
let currentId: string | null = null;
export const queueState = {
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  currentId: () => currentId,
};
function setCurrent(id: string | null) {
  currentId = id;
  listeners.forEach((l) => l());
}

export async function processQueue(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const userId = getCurrentUserId();
      const waiting = await db.captures.where('status').equals('queued').sortBy('seq');
      const next = waiting.find((c) => c.userId === userId);
      if (!next) break;
      setCurrent(next.id);
      try {
        await processCapture(next);
        await db.captures.delete(next.id);
      } catch (error) {
        await db.captures.update(next.id, {
          status: 'error', error: error instanceof Error ? error.message : 'Unbekannter Fehler bei der Texterkennung.',
        });
      }
    }
  } finally {
    running = false;
    setCurrent(null);
    await releaseOcr();
    await releaseScans();
  }
}

/** Liest bereits erfasste Seiten aus ihrem aufbewahrten Originalfoto nochmals. */
export async function rereadPages(pages: Page[]): Promise<number> {
  const userId = getCurrentUserId();
  if (!userId) return 0;
  const waiting = new Set((await db.captures.toArray()).map((c) => c.replacePageId));
  let count = 0;
  for (const page of pages) {
    const scan = page.scanAssetId ? await db.assets.get(page.scanAssetId) : undefined;
    if (!scan || waiting.has(page.id)) continue;
    const part = Math.round((page.seq % 1) * 10);
    await db.captures.add({
      id: uuid(), bookId: page.bookId, userId, seriesId: uuid(), seq: Date.now() + count, layout: part > 0 ? 'double' : 'auto',
      blob: scan.blob, status: 'queued', error: '', replacePageId: page.id, part, createdAt: nowIso(),
    });
    count++;
  }
  void processQueue();
  return count;
}

export async function retryCapture(id: string, force = false): Promise<void> {
  await db.captures.update(id, { status: 'queued', error: '', force });
  void processQueue();
}

async function processCapture(capture: Capture): Promise<void> {
  const book = await db.books.get(capture.bookId);
  if (!book) return;
  const user = await db.users.get(capture.userId);
  const series = (await db.pages.where('seriesId').equals(capture.seriesId).toArray())
    .filter((p) => !p.deletedAt).sort((a, b) => a.seq - b.seq);
  const previous = series[series.length - 1]?.sortKey ?? null;

  // Bekannte Seitentitel helfen, denselben Titel auf weiteren Seiten sicher zu erkennen.
  const headers = [...new Set((await loadPages(book.id)).flatMap((p) => (p.header ? [p.header] : [])))];
  const recognized = await recognizePhoto(capture.blob, capture.layout, book.language, {
    totalPages: book.totalPages, previous, headers,
  }, capture.force);
  const toBlocks = async (result: RecognizedPage): Promise<Block[]> => {
    const blocks: Block[] = [];
    for (const block of result.blocks) {
      if (block.kind === 'image') blocks.push({ kind: 'image', assetId: await saveAsset(block.blob, 'illustration', book.id), alt: block.alt, ...(block.layout && { layout: block.layout }) });
      else blocks.push(block);
    }
    return blocks;
  };
  if (capture.replacePageId) {
    const page = await db.pages.get(capture.replacePageId);
    if (!page || page.deletedAt) return;
    const result = recognized[capture.part ?? 0];
    const blocks = result ? await toBlocks(result) : [];
    if (!result || blocks.length === 0) throw new Error(`Auf dem Originalfoto von ${page.label ? `Seite ${page.label}` : 'dieser Seite'} wurde kein Text gefunden. Der bisherige Text bleibt.`);
    const found = page.numberSource === 'manual' || !result.number || result.number.certainty < 0.6 ? null : result.number;
    await updateRecord('pages', page.id, {
      blocks, header: result.header, confidence: result.confidence,
      ...(found && { label: found.label, sortKey: found.sortKey, numberSource: 'detected' as const }),
      reviewed: (found !== null || page.sortKey !== null) && result.confidence >= 85,
    }, { note: 'Text nochmals erkannt' });
    return;
  }
  const isSure = (r: RecognizedPage) => r.number !== null && r.number.certainty >= 0.6 && r.confidence >= 85;
  // Das Foto bleibt nur, solange jemand die Seite noch damit vergleichen muss.
  const keep = user?.settings.keepPhotos || !recognized.every(isSure);
  const scanAssetId = keep ? await saveAsset(await resizePhoto(capture.blob, 2600, 0.75), 'scan', book.id) : null;

  for (const [index, result] of recognized.entries()) {
    const blocks = await toBlocks(result);
    if (blocks.length === 0 && recognized.length > 1) continue;
    if (blocks.length === 0) throw new Error('Auf diesem Foto wurde kein Text gefunden. Bitte nochmals fotografieren. Ist es eine reine Bildseite, übernimm sie trotzdem.');
    const numberSource: NumberSource = result.number ? 'detected' : 'missing';
    await createRecord('pages', {
      bookId: book.id, label: result.number?.label ?? null, sortKey: result.number?.sortKey ?? null,
      numberSource, header: result.header, blocks, confidence: result.confidence,
      // Sicher erkannte Seiten sind sofort lesbar, unsichere landen in der Prüfliste.
      reviewed: isSure(result),
      seriesId: capture.seriesId, seq: capture.seq + index / 10, scanAssetId,
    });
  }
  await inferSeries(capture.seriesId);
}

async function inferSeries(seriesId: string): Promise<void> {
  const pages = (await db.pages.where('seriesId').equals(seriesId).toArray())
    .filter((p) => !p.deletedAt).sort((a, b) => a.seq - b.seq);
  const completed = inferMissingNumbers(pages);
  for (const [i, page] of completed.entries()) {
    if (pages[i]!.sortKey === null && page.sortKey !== null) {
      await updateRecord('pages', page.id, {
        label: page.label, sortKey: page.sortKey, numberSource: 'inferred',
      }, { note: 'Seitenzahl aus den Nachbarseiten ergänzt' });
    }
  }
}
