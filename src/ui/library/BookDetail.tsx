import { useLiveQuery } from 'dexie-react-hooks';
import { BookOpen, Camera, FileDown, History, Images, Pencil, ScanText, Share2, Trash2, TriangleAlert } from 'lucide-react';
import { useState, useSyncExternalStore, type DragEvent } from 'react';
import { enqueue, queueState, rereadPages, retryCapture } from '../../capture/queue';
import { findGaps } from '../../domain/ordering';
import type { Page } from '../../domain/types';
import { db, uuid } from '../../db/db';
import { deleteScans, findDuplicates, lacksLayout, loadPages, needsReview, pageText, releaseScans, STATUS_LABEL, summarize } from '../../db/library';
import { trashRecords, updateMany } from '../../db/repo';
import { exportBookPdf, exportBooksZip } from '../../io/exports';
import { go, useFeedback, useSession } from '../app-state';
import { Button, Card, Cover, Empty, MenuButton, pickFiles, ProgressBar, Screen, useBlobUrl } from '../components';
import { formatNumber, plural } from '../format';
import { BookForm } from './BookForm';
import { readLabel } from './Library';

export const pageName = (p: Page) => (p.label ? `Seite ${p.label}` : 'Ohne Seitenzahl');

function Photo({ blob }: { blob: Blob }) {
  const url = useBlobUrl(blob);
  return url ? <img src={url} alt="Betroffenes Foto" className="h-16 w-12 rounded object-cover" /> : null;
}

export function BookDetail({ id }: { id: string }) {
  const { user, canEdit } = useSession();
  const { run, confirm } = useFeedback();
  const [editing, setEditing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const currentCapture = useSyncExternalStore(queueState.subscribe, queueState.currentId);
  const data = useLiveQuery(async () => {
    const book = await db.books.get(id);
    if (!book) return null;
    const pages = await loadPages(id);
    const progress = await db.progress.where('[userId+bookId]').equals([user.id, id]).first();
    const captures = await db.captures.where('bookId').equals(id).sortBy('seq');
    return { book, pages, summary: summarize(book, pages, progress), captures };
  }, [id, user.id]);

  if (data === undefined) return null;
  if (!data || data.book.deletedAt) return <Screen title="Buch" back={() => go('library')}><Empty title="Dieses Buch gibt es nicht mehr" /></Screen>;
  const { book, pages, summary, captures } = data;
  const gaps = findGaps(pages);
  const duplicates = findDuplicates(pages);
  const review = pages.filter(needsReview);

  const addPhotos = (files: File[]) => run(async () => {
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (files.length && !images.length) throw new Error('Bitte wähle Bilddateien.');
    if (images.length) await enqueue(book.id, uuid(), 'auto', images);
  });
  // Vor Version 1.3 gelesen: Hier entscheidet der Benutzer, bevor das Foto weg ist.
  const old = user.settings.keepPhotos ? [] : pages.filter((p) => p.scanAssetId && p.reviewed && lacksLayout(p));
  const reread = async (ready = pages.filter((p) => p.scanAssetId)) => {
    if (!(await confirm({ title: 'Seiten nochmals lesen?', text: `Die App liest ${plural(ready.length, 'Seite', 'Seiten')} aus den gespeicherten Originalfotos neu. Von Hand korrigierter Text wird dabei ersetzt.`, action: 'Nochmals lesen' }))) return;
    void run(() => rereadPages(ready), 'Seiten werden nochmals gelesen');
  };
  const removeOldPhotos = async () => {
    if (!(await confirm({ title: 'Fotos löschen?', text: 'Text und Abbildungen bleiben, wie sie sind. Die Fotos lassen sich nicht zurückholen.', action: 'Fotos löschen', danger: true }))) return;
    const ids = new Set(old.map((p) => p.id));
    void run(() => deleteScans((p) => ids.has(p.id) || (p.reviewed && !lacksLayout(p))), 'Fotos gelöscht');
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (canEdit) void addPhotos([...e.dataTransfer.files]);
  };

  return (
    <div onDragOver={(e) => { e.preventDefault(); if (canEdit) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}
      className={dragging ? 'outline-4 -outline-offset-4 outline-accent' : ''}>
      <Screen title={book.title} back={() => go('library')} actions={
        <MenuButton label="Buchmenü" items={[
          ...(canEdit ? [{ label: 'Bearbeiten', icon: Pencil, onSelect: () => setEditing(true) }] : []),
          ...(canEdit && pages.some((p) => p.scanAssetId) ? [{ label: 'Alle Seiten nochmals lesen', icon: ScanText, onSelect: () => void reread() }] : []),
          { label: 'Änderungsverlauf', icon: History, onSelect: () => go(`history/${book.id}`) },
          { label: 'Als PDF exportieren', icon: FileDown, onSelect: () => void run(() => exportBookPdf(book.id)) },
          { label: 'Als ZIP weitergeben', icon: Share2, onSelect: () => void run(() => exportBooksZip([book.id])) },
          ...(canEdit ? [{ label: 'In den Papierkorb', icon: Trash2, danger: true, onSelect: () => void run(() => trashRecords('books', [book.id], { undo: 'Buch gelöscht' }), 'Buch in den Papierkorb gelegt', { undoable: true }).then((ok) => ok && go('library')) }] : []),
        ]} />
      }>
        <div className="mb-6 flex gap-5">
          <div className="w-28 shrink-0 sm:w-36"><Cover book={book} /></div>
          <div className="min-w-0 flex-1">
            <p className="text-muted">{book.author || 'Ohne Autorenangabe'}</p>
            <p className="mb-3 text-sm text-muted">{book.language === 'de' ? 'Deutsch' : 'Englisch'} · {STATUS_LABEL[summary.status]}{book.category && ` · ${book.category}`}</p>
            <ProgressBar percent={summary.percent} label="Lesefortschritt" />
            <p className="mt-2 text-sm">{readLabel(summary)}</p>
            <p className="text-sm text-muted">{formatNumber(summary.captured)} von {formatNumber(summary.total)} Seiten erfasst</p>
          </div>
        </div>
        <div className="mb-6 flex flex-wrap gap-2">
          <Button variant="primary" icon={BookOpen} disabled={!pages.length} onClick={() => go(`read/${book.id}`)}>{summary.status === 'reading' ? 'Weiterlesen' : 'Lesen'}</Button>
          {canEdit && <Button icon={Camera} onClick={() => go(`capture/${book.id}`)}>Seiten fotografieren</Button>}
          {canEdit && <Button icon={Images} onClick={() => void pickFiles('image/*', true).then(addPhotos)}>Fotos wählen</Button>}
        </div>

        {captures.length > 0 && (
          <Card title="Texterkennung">
            {captures.some((c) => c.status === 'queued') && (
              <p className="mb-2" role="status">{plural(captures.filter((c) => c.status === 'queued').length, 'Foto wird', 'Fotos werden')} gelesen. {currentCapture ? 'Lass die App bitte geöffnet.' : 'Die Verarbeitung startet gleich.'}</p>
            )}
            {captures.filter((c) => c.status === 'error').map((c) => (
              <div key={c.id} className="flex flex-wrap items-center gap-2 border-t border-line py-2">
                <Photo blob={c.blob} />
                <TriangleAlert size={18} className="text-danger" aria-hidden />
                <span className="min-w-40 flex-1 text-sm">{c.error}</span>
                <Button onClick={() => void retryCapture(c.id, true)}>Trotzdem übernehmen</Button>
                <Button onClick={() => void confirm({ title: 'Foto verwerfen', text: 'Das Foto wird gelöscht und kann nicht wiederhergestellt werden.', action: 'Verwerfen', danger: true }).then(async (ok) => { if (ok) await db.captures.delete(c.id); })}>Verwerfen</Button>
              </div>
            ))}
          </Card>
        )}

        {canEdit && old.length > 0 && captures.length === 0 && (
          <Card title="Fotos früherer Seiten">
            <p className="mb-3 text-sm text-muted">{plural(old.length, 'Seite wurde', 'Seiten wurden')} gelesen, bevor die App den Aufbau des Buchs übernahm. Nachholen geht nur, solange die Fotos da sind. Danach löscht die App sie selbst.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" icon={ScanText} onClick={() => void reread(old)}>Nochmals lesen</Button>
              <Button icon={Trash2} onClick={() => void removeOldPhotos()}>Nur Fotos löschen</Button>
            </div>
          </Card>
        )}

        {canEdit && duplicates.length > 0 && (
          <Card title="Doppelt erfasste Seiten" action={duplicates.length > 1 && (
            <Button variant="ghost" onClick={() => void run(() => trashRecords('pages', duplicates.flatMap((group) => [...group].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(1).map((p) => p.id)), { undo: 'Ältere Fassungen entfernt' }), 'Ältere Fassungen in den Papierkorb gelegt', { undoable: true })}>Überall neuste behalten</Button>
          )}>
            {duplicates.map((group) => (
              <div key={group[0]!.id} className="border-t border-line py-3 first:border-0">
                <p className="mb-2 font-medium">{pageName(group[0]!)}, welche Fassung behalten?</p>
                {group.map((p) => (
                  <div key={p.id} className="mb-2 flex items-center gap-3">
                    <p className="line-clamp-2 flex-1 text-sm text-muted">{pageText(p).slice(0, 160)}</p>
                    <Button onClick={() => void run(() => trashRecords('pages', group.filter((x) => x.id !== p.id).map((x) => x.id), { undo: 'Doppelte Seite entfernt' }), 'Andere Fassung in den Papierkorb gelegt', { undoable: true })}>Behalten</Button>
                  </div>
                ))}
              </div>
            ))}
          </Card>
        )}

        {canEdit && review.length > 0 && (
          <Card title={`${plural(review.length, 'Seite', 'Seiten')} prüfen`} action={review.length > 1 && (
            <Button variant="ghost" onClick={() => void run(async () => { await updateMany('pages', review.filter((p) => p.sortKey !== null).map((p) => p.id), { reviewed: true }, { undo: 'Seiten bestätigt' }); await releaseScans(); }, 'Seiten mit Seitenzahl bestätigt', { undoable: true })}>Alle bestätigen</Button>
          )}>
            <ul>
              {review.slice(0, 8).map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => go(`page/${p.id}`)} className="flex min-h-12 w-full items-center gap-3 border-t border-line text-left">
                    <span className="w-32 shrink-0 text-sm font-medium">{pageName(p)}</span>
                    <span className="line-clamp-1 flex-1 text-sm text-muted">{pageText(p)}</span>
                  </button>
                </li>
              ))}
            </ul>
            {review.length > 8 && <p className="pt-2 text-sm text-muted">und {review.length - 8} weitere</p>}
          </Card>
        )}

        {gaps.length > 0 && (
          <Card title="Noch nicht erfasst">
            <p className="text-sm text-muted">Seiten {gaps.map(([a, b]) => (a === b ? a : `${a}–${b}`)).join(', ')}</p>
          </Card>
        )}

        <h2 className="mt-6 mb-2 font-semibold">Seiten</h2>
        {pages.length === 0 ? <p className="text-muted">Noch keine Seiten. Die Reihenfolge beim Fotografieren spielt keine Rolle, die App ordnet nach der Seitenzahl.</p> : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(3.5rem,1fr))] gap-2">
            {pages.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => go(canEdit ? `page/${p.id}` : `read/${book.id}/${p.id}`)}
                  aria-label={`${pageName(p)}${needsReview(p) ? ', bitte prüfen' : ''}`}
                  className={`flex min-h-12 w-full items-center justify-center rounded-lg border text-sm tabular-nums ${needsReview(p) ? 'border-dashed border-control' : 'border-line'} ${summary.progress?.readPageIds.includes(p.id) ? 'bg-accent-soft' : ''}`}>
                  {p.label ?? '?'}
                </button>
              </li>
            ))}
          </ul>
        )}
        {pages.length > 0 && <p className="mt-3 text-sm text-muted">Farbig hinterlegt: gelesen. Gestrichelt: bitte prüfen.</p>}
        {editing && <BookForm book={book} onClose={() => setEditing(false)} />}
      </Screen>
    </div>
  );
}
