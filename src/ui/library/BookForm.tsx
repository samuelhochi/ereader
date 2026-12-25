import { ImagePlus } from 'lucide-react';
import { useState } from 'react';
import { resizePhoto } from '../../capture/photo';
import type { Book } from '../../domain/types';
import { db } from '../../db/db';
import { createBook, setCover, type BookInput } from '../../db/library';
import { updateRecord } from '../../db/repo';
import { useFeedback, useSession } from '../app-state';
import { Button, Cover, Field, pickFiles, Segmented, Sheet, useBlobUrl } from '../components';

export function BookForm({ book, onClose, onSaved }: { book?: Book; onClose: () => void; onSaved?: (id: string) => void }) {
  const { settings } = useSession();
  const { run, confirm } = useFeedback();
  const [form, setForm] = useState<BookInput>({
    title: book?.title ?? '', author: book?.author ?? '', language: book?.language ?? settings.defaultLanguage,
    category: book?.category ?? '', totalPages: book?.totalPages ?? null,
  });
  const [cover, setCoverBlob] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const preview = useBlobUrl(cover);
  const set = (patch: Partial<BookInput>) => setForm((f) => ({ ...f, ...patch }));

  const chooseCover = () => run(async () => {
    const [file] = await pickFiles('image/*');
    if (file) setCoverBlob(await resizePhoto(file, 1000));
  });

  const save = async () => {
    setBusy(true);
    let id = book?.id ?? '';
    const same = (b: Book) => !b.deletedAt && b.id !== book?.id
      && b.title.trim().toLowerCase() === form.title.trim().toLowerCase()
      && b.author.trim().toLowerCase() === form.author.trim().toLowerCase();
    if (!book && (await db.books.filter(same).count()) > 0 && !(await confirm({
      title: 'Buch schon vorhanden', text: `«${form.title.trim()}» ist bereits in der Bibliothek. Trotzdem ein zweites Mal anlegen?`, action: 'Trotzdem anlegen',
    }))) { setBusy(false); return; }
    const ok = await run(async () => {
      if (book) {
        await updateRecord('books', book.id, { ...form, title: form.title.trim(), author: form.author.trim(), category: form.category.trim() }, { undo: 'Buch bearbeitet' });
        if (cover) await setCover(book.id, cover);
      } else id = (await createBook(form, cover)).id;
    }, book ? 'Gespeichert' : undefined);
    setBusy(false);
    if (ok) { onClose(); onSaved?.(id); }
  };

  return (
    <Sheet title={book ? 'Buch bearbeiten' : 'Neues Buch'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="mb-4 flex items-center gap-4">
          <div className="w-20 shrink-0">
            {preview ? <img src={preview} alt="Gewähltes Titelbild" className="aspect-[2/3] w-full rounded-md object-cover shadow-md" />
              : book ? <Cover book={book} /> : <div className="flex aspect-[2/3] items-center justify-center rounded-md bg-card text-muted"><ImagePlus aria-hidden /></div>}
          </div>
          <Button icon={ImagePlus} onClick={() => void chooseCover()}>Titelseite fotografieren</Button>
        </div>
        <Field label="Titel"><input className="field" required maxLength={300} value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>
        <Field label="Autorin oder Autor"><input className="field" maxLength={300} value={form.author} onChange={(e) => set({ author: e.target.value })} /></Field>
        <div className="mb-4">
          <span className="mb-1 block text-sm font-medium">Sprache des Buchs</span>
          <Segmented label="Sprache des Buchs" value={form.language} options={[['de', 'Deutsch'], ['en', 'Englisch']]} onChange={(language) => set({ language })} />
        </div>
        <Field label="Seiten im gedruckten Buch" hint="Freiwillig. Damit stimmt der Lesefortschritt, auch wenn noch Seiten fehlen.">
          <input className="field" type="number" inputMode="numeric" min={1} max={9999} value={form.totalPages ?? ''}
            onChange={(e) => set({ totalPages: e.target.value ? Number(e.target.value) : null })} />
        </Field>
        <Field label="Sammlung" hint="Zum Beispiel Roman, Sachbuch oder Ferien.">
          <input className="field" maxLength={80} value={form.category} onChange={(e) => set({ category: e.target.value })} />
        </Field>
        <Button type="submit" variant="primary" disabled={busy || !form.title.trim()} className="w-full">{book ? 'Speichern' : 'Buch anlegen'}</Button>
      </form>
    </Sheet>
  );
}
