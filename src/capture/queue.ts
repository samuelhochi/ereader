import { inferMissingNumbers } from '../domain/ordering';
import type { Block, Capture, NumberSource } from '../domain/types';
import { db, nowIso, uuid } from '../db/db';
import { saveAsset } from '../db/library';
import { createRecord, updateRecord } from '../db/repo';
import { getCurrentUserId } from '../db/session';
import { releaseOcr } from './ocr';
import { recognizePhoto, resizePhoto } from './photo';

/**
 * Fotos werden zuerst gespeichert und dann verarbeitet. Wird die App dazwischen geschlossen,
 * geht nichts verloren: Beim nächsten Start läuft die Warteschlange weiter.
 */
export async function enqueue(
  bookId: string, seriesId: string, layout: Capture['layout'], photos: Blob[],
): Promise<void> {
  const userId = getCurrentUserId();
  if (!userId) return;
  const start = (await db.captures.where('bookId').equals(bookId).count()) + Date.now();
  await db.captures.bulkAdd(photos.map((blob, i) => ({
    id: uuid(), bookId, userId, seriesId, seq: start + i, layout, blob,
    status: 'queued' as const, error: '', createdAt: nowIso(),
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
  }
}

export async function retryCapture(id: string): Promise<void> {
  await db.captures.update(id, { status: 'queued', error: '' });
  void processQueue();
}

async function processCapture(capture: Capture): Promise<void> {
  const book = await db.books.get(capture.bookId);
  if (!book) return;
  const user = await db.users.get(capture.userId);
  const series = (await db.pages.where('seriesId').equals(capture.seriesId).toArray())
    .filter((p) => !p.deletedAt).sort((a, b) => a.seq - b.seq);
  const previous = series[series.length - 1]?.sortKey ?? null;

  const recognized = await recognizePhoto(capture.blob, capture.layout, book.language, {
    totalPages: book.totalPages, previous,
  });
  const scan = user?.settings.keepScans === false ? null : await resizePhoto(capture.blob, 1800, 0.7);
  const scanAssetId = scan ? await saveAsset(scan, 'scan', book.id) : null;

  for (const [index, result] of recognized.entries()) {
    const blocks: Block[] = [];
    for (const block of result.blocks) {
      if (block.kind === 'image') {
        blocks.push({ kind: 'image', assetId: await saveAsset(block.blob, 'illustration', book.id), alt: block.alt });
      } else blocks.push(block);
    }
    if (blocks.length === 0 && recognized.length > 1) continue;
    if (blocks.length === 0) throw new Error('Auf diesem Foto wurde kein Text gefunden. Bitte näher und bei gutem Licht fotografieren.');
    const certain = result.number !== null && result.number.certainty >= 0.6;
    const numberSource: NumberSource = result.number ? 'detected' : 'missing';
    await createRecord('pages', {
      bookId: book.id, label: result.number?.label ?? null, sortKey: result.number?.sortKey ?? null,
      numberSource, blocks, confidence: result.confidence,
      // Sicher erkannte Seiten sind sofort lesbar, unsichere landen in der Prüfliste.
      reviewed: certain && result.confidence >= 75,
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
