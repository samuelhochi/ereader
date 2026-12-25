import { useLiveQuery } from 'dexie-react-hooks';
import { Camera, Gauge, LibraryBig, Search, Settings as SettingsIcon, type LucideIcon } from 'lucide-react';
import { Component, useEffect, useState, type ReactNode } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { processQueue } from '../capture/queue';
import { db, DEFAULT_SETTINGS } from '../db/db';
import { releaseScans } from '../db/library';
import { createRecord } from '../db/repo';
import { setCurrentUserId } from '../db/session';
import { Reader } from '../reader/Reader';
import { readArchive, restoreArchive } from '../sync/archive';
import { FeedbackProvider, go, SessionProvider, useFeedback, useRoute } from './app-state';
import { CaptureScreen, CaptureStart } from './capture/Capture';
import { Button, Field, pickFiles } from './components';
import { HistoryScreen, TrashScreen } from './data/History';
import { BookDetail } from './library/BookDetail';
import { Library } from './library/Library';
import { PageEditor } from './library/PageEditor';
import { Overview, Stats } from './overview/Overview';
import { SearchScreen } from './search/SearchScreen';
import { Avatar, Settings } from './settings/Settings';

const TABS: Array<[string, string, LucideIcon, string[]]> = [
  ['library', 'Bibliothek', LibraryBig, ['library', 'book', 'page']],
  ['overview', 'Übersicht', Gauge, ['overview', 'stats']],
  ['capture', 'Erfassen', Camera, ['capture']],
  ['search', 'Suche', Search, ['search']],
  ['settings', 'Einstellungen', SettingsIcon, ['settings', 'history', 'trash']],
];

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch(error: unknown) { console.error(error); }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <p className="text-lg font-semibold">Da ist etwas schiefgelaufen</p>
        <p className="text-muted">Deine gespeicherten Daten sind davon nicht betroffen.</p>
        <Button variant="primary" onClick={() => { window.location.hash = '/library'; window.location.reload(); }}>Neu laden</Button>
      </div>
    );
  }
}

export function App() {
  return (
    <ErrorBoundary>
      <FeedbackProvider>
        <UpdateNotice />
        <SessionProvider fallback={<Welcome />}><Shell /></SessionProvider>
      </FeedbackProvider>
    </ErrorBoundary>
  );
}

function Shell() {
  const [view, id, extra] = useRoute();
  useEffect(() => {
    void releaseScans().catch(() => undefined).then(processQueue);
    // Bittet den Browser, die Daten bei Platzmangel nicht zu löschen.
    void navigator.storage?.persist?.().catch(() => undefined);
  }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [view, id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || view === 'read' || (e.target as HTMLElement).closest('input, textarea, dialog')) return;
      e.preventDefault();
      go('search');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view]);

  if (view === 'read' && id) return <Reader key={`${id}/${extra ?? ''}`} bookId={id} startPageId={extra} />;
  if (view === 'capture' && id) return <CaptureScreen key={id} bookId={id} />;
  return (
    <div className="min-h-full md:pl-56">
      <Content view={view!} id={id} />
      <nav aria-label="Hauptnavigation" className="safe-bottom fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-bg pt-1 md:inset-y-0 md:right-auto md:w-56 md:flex-col md:gap-1 md:border-t-0 md:border-r md:p-3 md:pt-6">
        <p className="mb-4 hidden px-3 text-xl font-semibold md:block" aria-hidden>E-Reader</p>
        {TABS.map(([path, label, Icon, views]) => {
          const active = views.includes(view!);
          return (
            <a key={path} href={`#/${path}`} aria-current={active ? 'page' : undefined}
              className={`flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] md:flex-none md:flex-row md:justify-start md:gap-3 md:rounded-xl md:px-3 md:text-[15px] ${active ? 'text-accent md:bg-accent-soft' : 'text-muted'}`}>
              <Icon size={25} strokeWidth={1.6} aria-hidden />{label}
            </a>
          );
        })}
      </nav>
    </div>
  );
}

function Content({ view, id }: { view: string; id?: string }) {
  switch (view) {
    case 'overview': return <Overview />;
    case 'stats': return <Stats />;
    case 'capture': return <CaptureStart />;
    case 'search': return <SearchScreen />;
    case 'settings': return <Settings section={id} />;
    case 'history': return <HistoryScreen recordId={id} />;
    case 'trash': return <TrashScreen />;
    case 'book': return id ? <BookDetail id={id} /> : <Library />;
    case 'page': return id ? <PageEditor key={id} id={id} /> : <Library />;
    default: return <Library />;
  }
}

/** Erster Start, Profilwahl oder Übernahme von einem anderen Gerät. */
function Welcome() {
  const { run } = useFeedback();
  const [name, setName] = useState('');
  const users = useLiveQuery(async () => (await db.users.toArray()).filter((u) => !u.deletedAt));
  if (!users) return null;
  return (
    <main className="mx-auto flex min-h-full max-w-sm flex-col justify-center p-6">
      <img src="./icons/icon.svg" alt="" className="mb-6 size-20 rounded-2xl" />
      <h1 className="mb-2 text-3xl font-semibold tracking-tight">{users.length ? 'Wer liest?' : 'Willkommen'}</h1>
      {users.length > 0 ? users.map((u) => (
        <button key={u.id} type="button" onClick={() => setCurrentUserId(u.id)} className="flex min-h-14 items-center gap-3 border-t border-line text-left"><Avatar user={u} />{u.name}</button>
      )) : (
        <>
          <p className="mb-6 text-muted">Fotografiere Seiten aus deinen Büchern und lies sie hier als E-Book. Alles bleibt auf diesem Gerät.</p>
          <form onSubmit={(e) => {
            e.preventDefault();
            void run(async () => setCurrentUserId((await createRecord('users', { name: name.trim(), role: 'admin', avatarAssetId: null, settings: DEFAULT_SETTINGS })).id));
          }}>
            <Field label="Wie heisst du?"><input className="field" required maxLength={80} autoComplete="given-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Button type="submit" variant="primary" className="w-full" disabled={!name.trim()}>Loslegen</Button>
          </form>
          <Button variant="ghost" className="mt-3" onClick={() => void pickFiles('.zip,application/zip').then(([f]) => f && run(async () => restoreArchive(await readArchive(f), f.name), 'Daten übernommen'))}>Daten von einem anderen Gerät übernehmen</Button>
        </>
      )}
    </main>
  );
}

function UpdateNotice() {
  const [update, setUpdate] = useState<(() => Promise<void>) | null>(null);
  useEffect(() => {
    const apply = registerSW({ onNeedRefresh: () => setUpdate(() => () => apply(true)) });
  }, []);
  if (!update) return null;
  return (
    <div role="status" className="fixed inset-x-3 z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl bg-ink py-2 pr-2 pl-4 text-sm text-bg shadow-lg" style={{ top: 'max(env(safe-area-inset-top), 0.75rem)' }}>
      Eine neue Version ist bereit.
      <span className="flex"><button type="button" className="min-h-11 px-3" onClick={() => setUpdate(null)}>Später</button><button type="button" className="min-h-11 px-3 font-semibold underline" onClick={() => void update()}>Aktualisieren</button></span>
    </div>
  );
}
