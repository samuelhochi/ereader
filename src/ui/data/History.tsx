import { useLiveQuery } from 'dexie-react-hooks';
import { RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { AuditEntry, Block, ChangeKind, SyncTable } from '../../domain/types';
import { db } from '../../db/db';
import { purgeRecords, restoreRecords } from '../../db/repo';
import { go, useFeedback, useSession } from '../app-state';
import { Button, Chip, Empty, Screen } from '../components';
import { formatDateTime } from '../format';

const NOUN: Record<SyncTable, string> = {
  users: 'Profil', books: 'Buch', pages: 'Seite', assets: 'Bild', bookmarks: 'Buchzeichen', highlights: 'Markierung', progress: 'Lesestand', sessions: 'Lesezeit',
};
const VERB: Record<ChangeKind, string> = {
  create: 'erstellt', update: 'geändert', delete: 'gelöscht', restore: 'wiederhergestellt', purge: 'endgültig gelöscht', merge: 'zusammengeführt',
};
const FIELD: Record<string, string> = {
  title: 'Titel', author: 'Autorin oder Autor', language: 'Sprache', category: 'Sammlung', totalPages: 'Seiten', coverAssetId: 'Titelbild', archived: 'Archiv',
  label: 'Seitenzahl', header: 'Seitentitel', blocks: 'Text', reviewed: 'Geprüft', name: 'Name', role: 'Rolle', settings: 'Einstellungen', note: 'Notiz', color: 'Farbe', bookId: 'Buch', scanAssetId: 'Foto der Seite', numberSource: 'Herkunft der Seitenzahl', avatarAssetId: 'Profilbild',
};
const HIDDEN = new Set(['deletedAt', 'sortKey', 'id', 'createdAt', 'updatedAt', 'updatedBy', 'rev', 'version', 'seq', 'seriesId', 'gelöscht']);

export function describeEntry(e: AuditEntry): string {
  const source = { ...e.before, ...e.after } as Record<string, unknown>;
  const name = source.title ?? source.name ?? source.label ?? source.quote;
  return `${NOUN[e.table]}${typeof name === 'string' && name ? ` «${name.slice(0, 60)}»` : ''} ${VERB[e.kind]}`;
}

function show(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'leer';
  if (typeof value === 'boolean') return value ? 'ja' : 'nein';
  if (key === 'blocks' && Array.isArray(value)) return (value as Block[]).map((b) => (b.kind === 'image' ? '[Abbildung]' : b.text)).join(' ').slice(0, 300);
  if (key.endsWith('Id')) return 'gesetzt';
  if (typeof value === 'object') return Object.entries(value).map(([k, v]) => `${k}: ${String(v)}`).join(', ').slice(0, 300);
  return String(value).slice(0, 300);
}

export function HistoryScreen({ recordId }: { recordId?: string }) {
  const [filter, setFilter] = useState<SyncTable | null>(null);
  const [limit, setLimit] = useState(50);
  const data = useLiveQuery(async () => {
    const names = new Map((await db.users.toArray()).map((u) => [u.id, u.name]));
    const related = recordId ? new Set([recordId, ...(await db.pages.where('bookId').equals(recordId).primaryKeys())]) : null;
    const entries = await db.audit.orderBy('at').reverse()
      .filter((e) => (!filter || e.table === filter) && (!related || related.has(e.recordId))).limit(limit + 1).toArray();
    return { names, entries };
  }, [filter, limit, recordId]);
  if (!data) return null;
  return (
    <Screen title="Änderungsverlauf" back={() => (recordId ? go(`book/${recordId}`) : go('settings'))}>
      <div className="mb-3 flex flex-wrap gap-2">
        <Chip active={!filter} onClick={() => setFilter(null)}>Alles</Chip>
        {(['books', 'pages', 'highlights', 'bookmarks', 'users'] as const).map((t) => <Chip key={t} active={filter === t} onClick={() => setFilter(t)}>{NOUN[t]}</Chip>)}
      </div>
      {data.entries.length === 0 && <Empty title="Keine Einträge" />}
      <ol>
        {data.entries.slice(0, limit).map((e) => {
          const keys = [...new Set([...Object.keys(e.before ?? {}), ...Object.keys(e.after ?? {})])].filter((k) => !HIDDEN.has(k));
          return (
            <li key={e.id} className="border-t border-line py-3">
              <p className="font-medium">{describeEntry(e)}</p>
              <p className="text-sm text-muted">{formatDateTime(e.at)} · {data.names.get(e.userId) ?? 'System'}{e.note && ` · ${e.note}`}</p>
              {(e.kind === 'update' || e.kind === 'merge') && keys.length > 0 && (
                <details className="mt-1 text-sm">
                  <summary className="min-h-8 cursor-pointer text-accent">Werte vergleichen</summary>
                  {keys.map((k) => (
                    <div key={k} className="mt-2 break-words">
                      <p className="font-medium">{FIELD[k] ?? k}</p>
                      <p className="text-muted">Vorher: {show(k, e.before?.[k])}</p>
                      <p>Nachher: {show(k, e.after?.[k])}</p>
                    </div>
                  ))}
                </details>
              )}
            </li>
          );
        })}
      </ol>
      {data.entries.length > limit && <Button onClick={() => setLimit(limit + 50)}>Mehr anzeigen</Button>}
    </Screen>
  );
}

type TrashTable = 'books' | 'pages' | 'highlights' | 'bookmarks';
interface TrashItem { table: TrashTable; id: string; title: string; detail: string; deletedAt: string }

export function TrashScreen() {
  const { user, canEdit, canManage } = useSession();
  const { run, confirm } = useFeedback();
  const items = useLiveQuery(async (): Promise<TrashItem[]> => {
    const books = new Map((await db.books.toArray()).map((b) => [b.id, b]));
    const pages = new Map((await db.pages.toArray()).map((p) => [p.id, p]));
    const place = (bookId: string, pageId?: string) => [books.get(bookId)?.title, pageId && pages.get(pageId)?.label && `Seite ${pages.get(pageId)!.label}`].filter(Boolean).join(', ');
    const list: TrashItem[] = [];
    for (const b of books.values()) if (b.deletedAt) list.push({ table: 'books', id: b.id, title: b.title, detail: 'Buch', deletedAt: b.deletedAt });
    for (const p of pages.values()) if (p.deletedAt) list.push({ table: 'pages', id: p.id, title: p.label ? `Seite ${p.label}` : 'Seite ohne Zahl', detail: place(p.bookId), deletedAt: p.deletedAt });
    for (const h of await db.highlights.toArray()) if (h.deletedAt && h.userId === user.id) list.push({ table: 'highlights', id: h.id, title: h.quote, detail: `Markierung, ${place(h.bookId, h.pageId)}`, deletedAt: h.deletedAt });
    for (const b of await db.bookmarks.toArray()) if (b.deletedAt && b.userId === user.id) list.push({ table: 'bookmarks', id: b.id, title: 'Buchzeichen', detail: place(b.bookId, b.pageId), deletedAt: b.deletedAt });
    return list.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }, [user.id]);
  if (!items) return null;
  const allowed = (t: TrashTable) => canEdit || t === 'highlights' || t === 'bookmarks';
  const purge = async (list: TrashItem[]) => {
    const books = list.filter((i) => i.table === 'books').length;
    if (!(await confirm({
      title: list.length === 1 ? 'Endgültig löschen?' : `${list.length} Einträge endgültig löschen?`,
      text: `${books ? 'Mit einem Buch verschwinden auch alle seine Seiten, Bilder und Markierungen. ' : ''}Das lässt sich nicht rückgängig machen.`, action: 'Endgültig löschen', danger: true,
    }))) return;
    await run(async () => { for (const i of list) await purgeRecords(i.table, [i.id]); }, 'Endgültig gelöscht');
  };
  return (
    <Screen title="Papierkorb" back={() => go('settings')} actions={canManage && items.length > 1 && <Button variant="ghost" onClick={() => void purge(items)}>Leeren</Button>}>
      {items.length === 0 && <Empty title="Der Papierkorb ist leer" />}
      {items.map((i) => (
        <div key={i.id} className="flex flex-wrap items-center gap-2 border-t border-line py-3">
          <div className="min-w-40 flex-1"><p className="line-clamp-2 font-medium">{i.title}</p><p className="text-sm text-muted">{i.detail} · {formatDateTime(i.deletedAt)}</p></div>
          {allowed(i.table) && <Button icon={RotateCcw} onClick={() => void run(() => restoreRecords(i.table, [i.id]), 'Wiederhergestellt')}>Zurückholen</Button>}
          {allowed(i.table) && <Button icon={Trash2} onClick={() => void purge([i])}>Löschen</Button>}
        </div>
      ))}
    </Screen>
  );
}
