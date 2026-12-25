import { useLiveQuery } from 'dexie-react-hooks';
import {
  Archive, ArrowUpDown, BookOpen, Camera, CheckCheck, Columns3, FileDown, Info, LayoutGrid, List, ListChecks, Pencil, Plus, RotateCcw, Shapes, Trash2,
} from 'lucide-react';
import { useMemo, useState, type MouseEvent } from 'react';
import type { LibraryColumn } from '../../domain/types';
import { loadSummaries, mergeBooks, saveSettings, setFinished, STATUS_LABEL, type BookStatus, type BookSummary } from '../../db/library';
import { trashRecords, updateMany } from '../../db/repo';
import { exportBookPdf, exportBooksZip, exportList } from '../../io/exports';
import { go, useFeedback, useSession } from '../app-state';
import { Button, Chip, Cover, Empty, Field, IconButton, MenuButton, MenuSheet, ProgressBar, Screen, Sheet, type MenuItem } from '../components';
import { formatDate, formatNumber } from '../format';
import { BookForm } from './BookForm';

type SortKey = 'recent' | 'title' | 'author' | 'progress' | 'added';
const SORTS: Record<SortKey, string> = {
  recent: 'Zuletzt gelesen', title: 'Titel', author: 'Autorin oder Autor', progress: 'Lesefortschritt', added: 'Zuletzt hinzugefügt',
};
const COLUMNS: Record<LibraryColumn, string> = {
  author: 'Autorin oder Autor', category: 'Sammlung', language: 'Sprache', captured: 'Erfasst', read: 'Gelesen', updated: 'Geändert',
};

function compare(sort: SortKey) {
  const text = (a: string, b: string) => a.localeCompare(b, 'de-CH', { sensitivity: 'base', numeric: true });
  return (a: BookSummary, b: BookSummary) => {
    switch (sort) {
      case 'title': return text(a.book.title, b.book.title);
      case 'author': return text(a.book.author, b.book.author) || text(a.book.title, b.book.title);
      case 'progress': return b.percent - a.percent;
      case 'added': return b.book.createdAt.localeCompare(a.book.createdAt);
      default: return (b.progress?.updatedAt ?? b.book.createdAt).localeCompare(a.progress?.updatedAt ?? a.book.createdAt);
    }
  };
}

export const readLabel = (s: BookSummary) => `${formatNumber(s.read)} von ${formatNumber(s.total)} Seiten gelesen`;

export function Library() {
  const { user, settings, canEdit } = useSession();
  const { run, confirm } = useFeedback();
  const summaries = useLiveQuery(() => loadSummaries(user.id), [user.id]);
  const [status, setStatus] = useState<BookStatus | 'all' | 'archived'>('all');
  const [category, setCategory] = useState<string | null>(null);
  const [language, setLanguage] = useState<'de' | 'en' | null>(null);
  const [sort, setSort] = useState<SortKey>('recent');
  const [panel, setPanel] = useState<'sort' | 'collections' | 'new' | 'columns' | 'bulkCategory' | null>(null);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [context, setContext] = useState<BookSummary | null>(null);
  const [editing, setEditing] = useState<BookSummary | null>(null);
  const [bulkCategory, setBulkCategory] = useState('');

  const categories = useMemo(() => [...new Set((summaries ?? []).map((s) => s.book.category).filter(Boolean))].sort(), [summaries]);
  const visible = useMemo(() => (summaries ?? [])
    .filter((s) => (status === 'archived' ? s.book.archived : !s.book.archived && (status === 'all' || s.status === status)))
    .filter((s) => (category === null || s.book.category === category) && (language === null || s.book.language === language))
    .sort(compare(sort)), [summaries, status, category, language, sort]);

  const ids = [...(selected ?? [])];
  const toggle = (id: string) => setSelected((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const trash = (books: string[]) => run(
    () => trashRecords('books', books, { undo: books.length === 1 ? 'Buch gelöscht' : `${books.length} Bücher gelöscht` }),
    books.length === 1 ? 'Buch in den Papierkorb gelegt' : `${books.length} Bücher in den Papierkorb gelegt`, { undoable: true });

  const itemsFor = (s: BookSummary): MenuItem[] => [
    { label: 'Lesen', icon: BookOpen, onSelect: () => go(`read/${s.book.id}`) },
    { label: 'Details und Seiten', icon: Info, onSelect: () => go(`book/${s.book.id}`) },
    s.status === 'finished'
      ? { label: 'Lesestand zurücksetzen', icon: RotateCcw, onSelect: () => void run(() => setFinished(s.book.id, false), 'Lesestand zurückgesetzt') }
      : { label: 'Als gelesen markieren', icon: CheckCheck, onSelect: () => void run(() => setFinished(s.book.id, true), 'Als gelesen markiert') },
    { label: 'Als PDF exportieren', icon: FileDown, onSelect: () => void run(() => exportBookPdf(s.book.id)) },
    ...(canEdit ? [
      { label: 'Seiten fotografieren', icon: Camera, onSelect: () => go(`capture/${s.book.id}`) },
      { label: 'Bearbeiten', icon: Pencil, onSelect: () => setEditing(s) },
      { label: s.book.archived ? 'Aus dem Archiv holen' : 'Archivieren', icon: Archive, onSelect: () => void run(() => updateMany('books', [s.book.id], { archived: !s.book.archived }, { undo: 'Archiv geändert' }), 'Archiv geändert', { undoable: true }) },
      { label: 'In den Papierkorb', icon: Trash2, danger: true, onSelect: () => void trash([s.book.id]) },
    ] : []),
  ];

  const open = (s: BookSummary) => {
    if (selected) toggle(s.book.id);
    else go(s.captured ? `read/${s.book.id}` : `book/${s.book.id}`);
  };
  const onContext = (e: MouseEvent, s: BookSummary) => { e.preventDefault(); setContext(s); };
  const filtered = status !== 'all' || category !== null || language !== null;

  return (
    <Screen title="Bibliothek" wide actions={
      <>
        <IconButton icon={ListChecks} label={selected ? 'Auswahl beenden' : 'Mehrere auswählen'} active={!!selected} onClick={() => setSelected(selected ? null : new Set())} />
        {canEdit && <IconButton icon={Plus} label="Neues Buch" onClick={() => setPanel('new')} />}
      </>
    }>
      <div className="-mx-4 mb-2 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">
        <Chip active={!filtered} onClick={() => { setStatus('all'); setCategory(null); setLanguage(null); }}>Alle Bücher</Chip>
        <Chip icon={Shapes} active={category !== null} onClick={() => setPanel('collections')}>{category ?? 'Sammlungen…'}</Chip>
        {(['reading', 'unread', 'finished'] as const).map((s) => (
          <Chip key={s} active={status === s} onClick={() => setStatus(status === s ? 'all' : s)}>{STATUS_LABEL[s]}</Chip>
        ))}
        {(['de', 'en'] as const).map((l) => (
          <Chip key={l} active={language === l} onClick={() => setLanguage(language === l ? null : l)}>{l === 'de' ? 'Deutsch' : 'Englisch'}</Chip>
        ))}
        <Chip active={status === 'archived'} onClick={() => setStatus(status === 'archived' ? 'all' : 'archived')}>Archiv</Chip>
      </div>

      <div className="mb-3 flex items-center justify-between">
        <div className="-ml-2 flex">
          <IconButton icon={LayoutGrid} label="Als Cover anzeigen" active={settings.libraryView === 'grid'} onClick={() => void saveSettings({ libraryView: 'grid' })} />
          <IconButton icon={List} label="Als Liste anzeigen" active={settings.libraryView === 'list'} onClick={() => void saveSettings({ libraryView: 'list' })} />
          {settings.libraryView === 'list' && <IconButton icon={Columns3} label="Spalten wählen" onClick={() => setPanel('columns')} />}
        </div>
        <IconButton icon={ArrowUpDown} label={`Sortieren, aktuell nach ${SORTS[sort]}`} onClick={() => setPanel('sort')} className="-mr-2" />
      </div>

      {selected && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl bg-card p-3">
          <span className="mr-auto text-sm font-medium">{ids.length} ausgewählt</span>
          <Button onClick={() => setSelected(new Set(visible.map((s) => s.book.id)))}>Alle</Button>
          <MenuButton label="Auswahl bearbeiten" items={ids.length === 0 ? [] : [
            ...(canEdit ? [
              { label: 'Sammlung zuweisen', icon: Shapes, onSelect: () => setPanel('bulkCategory') },
              { label: 'Archivieren', icon: Archive, onSelect: () => void run(() => updateMany('books', ids, { archived: true }, { undo: 'Bücher archiviert' }), 'Archiviert', { undoable: true }) },
              ...(ids.length === 2 ? [{ label: 'Zu einem Buch zusammenführen', icon: BookOpen, onSelect: () => void confirm({
                title: 'Bücher zusammenführen', text: 'Alle Seiten kommen in das zuerst gewählte Buch. Das andere landet im Papierkorb.', action: 'Zusammenführen',
              }).then(async (ok) => { if (ok && (await run(() => mergeBooks(ids[0]!, ids[1]!), 'Zusammengeführt'))) setSelected(null); }) }] : []),
            ] : []),
            { label: 'Als ZIP weitergeben', icon: FileDown, onSelect: () => void run(() => exportBooksZip(ids)) },
            { label: 'Liste als Excel exportieren', icon: FileDown, onSelect: () => void run(() => exportList('xlsx', ids)) },
            ...(canEdit ? [{ label: 'In den Papierkorb', icon: Trash2, danger: true, onSelect: () => void trash(ids).then(() => setSelected(null)) }] : []),
          ]} />
        </div>
      )}

      {summaries && visible.length === 0 && (
        filtered ? <Empty title="Keine passenden Bücher">Ändere die Filter oben.</Empty>
          : <Empty title="Deine Bibliothek ist leer">
              <p className="mb-4">Lege ein Buch an und fotografiere die ersten Seiten.</p>
              {canEdit && <Button variant="primary" icon={Plus} onClick={() => setPanel('new')}>Erstes Buch anlegen</Button>}
            </Empty>
      )}

      {settings.libraryView === 'grid' ? (
        <ul className="grid grid-cols-3 gap-x-4 gap-y-3 sm:grid-cols-4 lg:grid-cols-6">
          {visible.map((s) => (
            <li key={s.book.id} onContextMenu={(e) => onContext(e, s)}>
              <button type="button" onClick={() => open(s)} aria-pressed={selected ? selected.has(s.book.id) : undefined}
                className={`block w-full rounded-md text-left ${selected?.has(s.book.id) ? 'outline-3 outline-offset-2 outline-accent' : ''}`}>
                <Cover book={s.book} />
                <span className="mt-2 mb-1 line-clamp-2 block text-[13px] leading-tight font-medium">{s.book.title}</span>
                <ProgressBar percent={s.percent} label={`Lesefortschritt ${s.book.title}`} />
                <span className="mt-1 block text-xs text-muted">{formatNumber(s.read)} von {formatNumber(s.total)} S.</span>
              </button>
              <div className="flex justify-end"><MenuButton label={`Menü zu ${s.book.title}`} items={itemsFor(s)} className="-my-1 -mr-3" /></div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="hidden text-muted md:table-header-group">
              <tr className="border-b border-line">
                <th className="py-2 font-medium" colSpan={2}>Titel</th>
                {settings.libraryColumns.map((c) => <th key={c} className="px-3 py-2 font-medium">{COLUMNS[c]}</th>)}
                <th><span className="sr-only">Menü</span></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((s) => (
                <tr key={s.book.id} onContextMenu={(e) => onContext(e, s)} className={`border-b border-line ${selected?.has(s.book.id) ? 'bg-accent-soft' : ''}`}>
                  <td className="w-12 py-2"><div className="w-11"><Cover book={{ ...s.book, title: '', author: '' }} /></div></td>
                  <td className="py-2 pl-3">
                    <button type="button" className="min-h-11 text-left" onClick={() => open(s)}>
                      <span className="block text-[15px] font-medium">{s.book.title}</span>
                      <span className="block text-muted md:hidden">{s.book.author}</span>
                      <span className="block text-muted md:hidden">{readLabel(s)}</span>
                    </button>
                  </td>
                  {settings.libraryColumns.map((c) => <td key={c} className="hidden px-3 py-2 text-muted tabular-nums md:table-cell">{cell(s, c)}</td>)}
                  <td className="w-11"><MenuButton label={`Menü zu ${s.book.title}`} items={itemsFor(s)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {context && <MenuSheet title={context.book.title} items={itemsFor(context)} onClose={() => setContext(null)} />}
      {editing && <BookForm book={editing.book} onClose={() => setEditing(null)} />}
      {panel === 'new' && <BookForm onClose={() => setPanel(null)} onSaved={(id) => go(`capture/${id}`)} />}
      {panel === 'sort' && (
        <MenuSheet title="Sortieren nach" onClose={() => setPanel(null)}
          items={(Object.keys(SORTS) as SortKey[]).map((k) => ({ label: SORTS[k] + (k === sort ? ' ✓' : ''), onSelect: () => setSort(k) }))} />
      )}
      {panel === 'collections' && (
        <MenuSheet title="Sammlungen" onClose={() => setPanel(null)} items={[
          { label: 'Alle Sammlungen', onSelect: () => setCategory(null) },
          ...categories.map((c) => ({ label: `${c} (${summaries!.filter((s) => s.book.category === c).length})`, icon: Shapes, onSelect: () => setCategory(c) })),
        ]} />
      )}
      {panel === 'columns' && (
        <Sheet title="Spalten in der Liste" onClose={() => setPanel(null)}>
          <p className="mb-2 text-sm text-muted">Sichtbar auf Tablet und Computer.</p>
          {(Object.keys(COLUMNS) as LibraryColumn[]).map((c) => (
            <label key={c} className="flex min-h-11 items-center gap-3">
              <input type="checkbox" className="size-5 accent-accent" checked={settings.libraryColumns.includes(c)}
                onChange={(e) => void saveSettings({ libraryColumns: (Object.keys(COLUMNS) as LibraryColumn[]).filter((x) => (x === c ? e.target.checked : settings.libraryColumns.includes(x))) })} />
              {COLUMNS[c]}
            </label>
          ))}
        </Sheet>
      )}
      {panel === 'bulkCategory' && (
        <Sheet title="Sammlung zuweisen" onClose={() => setPanel(null)}>
          <form onSubmit={(e) => {
            e.preventDefault();
            setPanel(null);
            void run(() => updateMany('books', ids, { category: bulkCategory.trim() }, { undo: 'Sammlung zugewiesen' }), 'Sammlung zugewiesen', { undoable: true });
          }}>
            <Field label="Name der Sammlung" hint="Leer lassen, um die Bücher aus der Sammlung zu nehmen.">
              <input className="field" list="collections" value={bulkCategory} onChange={(e) => setBulkCategory(e.target.value)} />
              <datalist id="collections">{categories.map((c) => <option key={c} value={c} />)}</datalist>
            </Field>
            <Button type="submit" variant="primary" className="w-full">Zuweisen</Button>
          </form>
        </Sheet>
      )}
    </Screen>
  );
}

function cell(s: BookSummary, column: LibraryColumn): string {
  switch (column) {
    case 'author': return s.book.author;
    case 'category': return s.book.category;
    case 'language': return s.book.language === 'de' ? 'Deutsch' : 'Englisch';
    case 'captured': return `${formatNumber(s.captured)} / ${formatNumber(s.total)}`;
    case 'read': return `${formatNumber(s.read)} (${s.percent} %)`;
    case 'updated': return formatDate(s.book.updatedAt);
  }
}
