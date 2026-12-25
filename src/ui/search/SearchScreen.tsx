import { useLiveQuery } from 'dexie-react-hooks';
import { useDeferredValue, useMemo, useState } from 'react';
import { searchPages } from '../../reader/ReaderPanels';
import { db } from '../../db/db';
import { go, useSession } from '../app-state';
import { Chip, Cover, Empty, Screen } from '../components';

type Scope = 'all' | 'books' | 'text' | 'notes';

/** Sucht in Titeln, im Buchtext und in eigenen Markierungen. */
export function SearchScreen() {
  const { user } = useSession();
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const needle = useDeferredValue(query.trim().toLocaleLowerCase('de'));
  const data = useLiveQuery(async () => {
    const books = new Map((await db.books.toArray()).filter((b) => !b.deletedAt).map((b) => [b.id, b]));
    return {
      books,
      pages: (await db.pages.toArray()).filter((p) => !p.deletedAt && books.has(p.bookId)),
      highlights: (await db.highlights.toArray()).filter((h) => !h.deletedAt && h.userId === user.id && books.has(h.bookId)),
    };
  }, [user.id]);
  const result = useMemo(() => {
    if (!data || needle.length < 2) return null;
    const has = (s: string) => s.toLocaleLowerCase('de').includes(needle);
    return {
      books: scope === 'all' || scope === 'books' ? [...data.books.values()].filter((b) => has(b.title) || has(b.author) || has(b.category)) : [],
      text: scope === 'all' || scope === 'text' ? searchPages(data.pages, needle, 60) : [],
      notes: scope === 'all' || scope === 'notes' ? data.highlights.filter((h) => has(h.quote) || has(h.note)) : [],
    };
  }, [data, needle, scope]);
  const heading = 'mt-6 mb-1 font-semibold';
  const row = 'flex min-h-12 w-full items-center gap-3 border-t border-line py-2 text-left text-sm';
  return (
    <Screen title="Suche">
      <input className="field mb-3" type="search" autoFocus aria-label="Suchbegriff" placeholder="Titel, Text oder Notiz" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="flex flex-wrap gap-2">{([['all', 'Alles'], ['books', 'Bücher'], ['text', 'Buchtext'], ['notes', 'Markierungen']] as Array<[Scope, string]>).map(([k, t]) => <Chip key={k} active={scope === k} onClick={() => setScope(k)}>{t}</Chip>)}</div>
      {result && result.books.length + result.text.length + result.notes.length === 0 && <Empty title="Nichts gefunden" />}
      {!!result?.books.length && <><h2 className={heading}>Bücher</h2>{result.books.map((b) => (
        <button key={b.id} type="button" className={row} onClick={() => go(`book/${b.id}`)}><span className="w-9 shrink-0"><Cover book={{ ...b, title: '', author: '' }} /></span><span><span className="block font-medium">{b.title}</span><span className="text-muted">{b.author}</span></span></button>
      ))}</>}
      {!!result?.text.length && <><h2 className={heading}>Im Text{result.text.length === 60 && ' (erste 60 Treffer)'}</h2>{result.text.map((h, i) => (
        <button key={i} type="button" className={row} onClick={() => go(`read/${h.page.bookId}/${h.page.id}`)}><span className="flex-1">{h.before}<strong>{h.match}</strong>{h.after}<span className="block text-muted">{data!.books.get(h.page.bookId)!.title}, Seite {h.page.label ?? '?'}</span></span></button>
      ))}</>}
      {!!result?.notes.length && <><h2 className={heading}>Markierungen</h2>{result.notes.map((h) => (
        <button key={h.id} type="button" className={row} onClick={() => go(`read/${h.bookId}/${h.pageId}`)}><span className="flex-1">{h.quote}{h.note && <span className="block">{h.note}</span>}<span className="block text-muted">{data!.books.get(h.bookId)!.title}</span></span></button>
      ))}</>}
    </Screen>
  );
}
