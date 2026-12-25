import { useLiveQuery } from 'dexie-react-hooks';
import { BookOpen, Camera, ChartColumn, FileDown, Plus, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { BarChart, LineChart, RankBars, ShareChart } from '../../stats/charts';
import { computeStats, type StatsFilter } from '../../stats/stats';
import { db } from '../../db/db';
import { loadSummaries, STATUS_LABEL, type BookStatus } from '../../db/library';
import { deliver, sheetsToPdf, sheetsToXlsx, type Sheet } from '../../io/exports';
import { describeEntry } from '../data/History';
import { go, useFeedback, useSession } from '../app-state';
import { Button, Card, Chip, Cover, ProgressBar, Screen } from '../components';
import { daysSince, formatDate, formatDateTime, formatDuration, formatNumber, plural } from '../format';
import { readLabel } from '../library/Library';

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-2xl bg-card p-4">
      <p className="text-sm text-muted">{label}</p>
      <p className="text-2xl font-semibold">{value}</p>
      {note && <p className="text-xs text-muted">{note}</p>}
    </div>
  );
}

export function useBackupState() {
  const { settings } = useSession();
  return useLiveQuery(async () => {
    const runs = (await db.syncRuns.orderBy('at').reverse().toArray());
    const backup = runs.find((r) => r.kind === 'backup');
    const hasData = (await db.pages.count()) > 0;
    const age = backup ? daysSince(backup.at) : null;
    return { backup, sync: runs.find((r) => r.kind === 'import' || r.kind === 'export'), due: hasData && settings.backupReminderDays > 0 && (age === null || age >= settings.backupReminderDays) };
  }, [settings.backupReminderDays]);
}

export function Overview() {
  const { user, canEdit } = useSession();
  const summaries = useLiveQuery(() => loadSummaries(user.id), [user.id]) ?? [];
  const sessions = useLiveQuery(() => db.sessions.where('userId').equals(user.id).toArray(), [user.id]) ?? [];
  const captures = useLiveQuery(() => db.captures.toArray()) ?? [];
  const activity = useLiveQuery(async () => {
    const names = new Map((await db.users.toArray()).map((u) => [u.id, u.name]));
    return (await db.audit.orderBy('at').reverse().filter((e) => e.table !== 'assets').limit(6).toArray()).map((e) => ({ ...e, who: names.get(e.userId) ?? 'System' }));
  }) ?? [];
  const backup = useBackupState();
  const week = useMemo(() => computeStats(sessions, summaries, { days: 7, userId: user.id, category: null, status: null, language: null }), [sessions, summaries, user.id]);
  const reading = summaries.filter((s) => s.status === 'reading').sort((a, b) => b.progress!.updatedAt.localeCompare(a.progress!.updatedAt));
  const review = summaries.filter((s) => s.toReview > 0);
  const recent = [...summaries].sort((a, b) => b.book.updatedAt.localeCompare(a.book.updatedAt)).slice(0, 4);
  const failed = captures.filter((c) => c.status === 'error');
  const queued = captures.filter((c) => c.status === 'queued');
  const current = reading[0];

  return (
    <Screen title={`Hallo ${user.name}`} wide>
      {current && (
        <button type="button" onClick={() => go(`read/${current.book.id}`)} className="mb-4 flex w-full items-center gap-4 rounded-2xl bg-card p-4 text-left">
          <span className="w-16 shrink-0"><Cover book={current.book} /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm text-muted">Weiterlesen</span>
            <span className="mb-2 block truncate text-lg font-semibold">{current.book.title}</span>
            <ProgressBar percent={current.percent} label="Lesefortschritt" />
            <span className="mt-1 block text-sm text-muted">{readLabel(current)}</span>
          </span>
        </button>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        {canEdit && <Button icon={Camera} onClick={() => go('capture')}>Seiten erfassen</Button>}
        <Button icon={BookOpen} onClick={() => go('library')}>Bibliothek</Button>
        <Button icon={ChartColumn} onClick={() => go('stats')}>Statistik</Button>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Bücher" value={formatNumber(summaries.length)} note={`${summaries.filter((s) => s.status === 'finished').length} gelesen`} />
        <Tile label="Seiten erfasst" value={formatNumber(summaries.reduce((s, b) => s + b.captured, 0))} />
        <Tile label="Lesezeit, 7 Tage" value={formatDuration(week.minutes * 60)} note={`Woche davor ${formatDuration(week.previousMinutes * 60)}`} />
        <Tile label="Lesetage in Folge" value={formatNumber(week.streak)} />
      </div>
      <div className="md:columns-2 md:gap-4 [&>section]:break-inside-avoid">
        <Card title="Offen">
          {queued.length + failed.length + review.length === 0 && <p className="text-sm text-muted">Nichts zu erledigen.</p>}
          {queued.length > 0 && <p className="text-sm">{plural(queued.length, 'Foto wartet', 'Fotos warten')} auf die Texterkennung.</p>}
          {[...new Set(failed.map((c) => c.bookId))].map((id) => (
            <button key={id} type="button" onClick={() => go(`book/${id}`)} className="block min-h-11 w-full text-left text-sm text-danger">{plural(failed.filter((c) => c.bookId === id).length, 'Foto konnte', 'Fotos konnten')} nicht gelesen werden</button>
          ))}
          {review.map((s) => (
            <button key={s.book.id} type="button" onClick={() => go(`book/${s.book.id}`)} className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-sm">
              <span className="truncate">{s.book.title}</span><span className="shrink-0 text-muted">{plural(s.toReview, 'Seite', 'Seiten')} prüfen</span>
            </button>
          ))}
        </Card>
        <Card title="Datensicherung und Abgleich" action={<Button variant="ghost" onClick={() => go('settings/data')}>Öffnen</Button>}>
          <p className="flex items-center gap-2 text-sm">
            {backup?.due ? <ShieldAlert size={18} className="text-danger" aria-hidden /> : <ShieldCheck size={18} className="text-accent" aria-hidden />}
            {backup?.backup ? `Letzte Sicherung: ${formatDateTime(backup.backup.at)}` : 'Noch keine Sicherung erstellt.'}
          </p>
          {backup?.due && <p className="mt-1 text-sm text-danger">Eine neue Sicherung ist fällig.</p>}
          <p className="mt-1 text-sm text-muted">{backup?.sync ? `Letzter Abgleich: ${formatDateTime(backup.sync.at)}` : 'Noch kein Abgleich mit einem anderen Gerät.'}</p>
        </Card>
        <Card title="Zuletzt bearbeitet">
          {recent.length === 0 && <p className="text-sm text-muted">Noch keine Bücher.</p>}
          {recent.map((s) => (
            <button key={s.book.id} type="button" onClick={() => go(`book/${s.book.id}`)} className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-sm">
              <span className="truncate">{s.book.title}</span><span className="shrink-0 text-muted">{formatDate(s.book.updatedAt)}</span>
            </button>
          ))}
          {canEdit && recent.length === 0 && <Button icon={Plus} onClick={() => go('capture')} className="mt-3">Buch anlegen</Button>}
        </Card>
        <Card title="Aktivitäten" action={<Button variant="ghost" onClick={() => go('history')}>Alle</Button>}>
          {activity.length === 0 && <p className="text-sm text-muted">Noch keine Aktivitäten.</p>}
          {activity.map((e) => <p key={e.id} className="py-1 text-sm">{describeEntry(e)} <span className="text-muted">· {e.who}, {formatDateTime(e.at)}</span></p>)}
        </Card>
      </div>
    </Screen>
  );
}

const RANGES: Array<[number, string]> = [[7, '7 Tage'], [30, '30 Tage'], [84, '12 Wochen'], [364, '1 Jahr']];

export function Stats() {
  const { user } = useSession();
  const { run } = useFeedback();
  const [filter, setFilter] = useState<StatsFilter>({ days: 30, userId: user.id, category: null, status: null, language: null });
  const users = useLiveQuery(async () => (await db.users.toArray()).filter((u) => !u.deletedAt)) ?? [];
  const summaries = useLiveQuery(() => loadSummaries(filter.userId ?? user.id), [filter.userId, user.id]) ?? [];
  const sessions = useLiveQuery(() => db.sessions.toArray()) ?? [];
  const stats = useMemo(() => computeStats(sessions, summaries, filter), [sessions, summaries, filter]);
  const set = (patch: Partial<StatsFilter>) => setFilter((f) => ({ ...f, ...patch }));
  const categories = [...new Set(summaries.map((s) => s.book.category).filter(Boolean))].sort();
  const shown = summaries.filter((s) => (!filter.category || s.book.category === filter.category) && (!filter.status || s.status === filter.status) && (!filter.language || s.book.language === filter.language));
  const byStatus = (['reading', 'finished', 'unread'] as BookStatus[]).map((s) => ({ label: STATUS_LABEL[s], value: shown.filter((b) => b.status === s).length }));
  const byCategory = [...new Set(shown.map((s) => s.book.category || 'Ohne Sammlung'))].map((label) => ({ label, value: shown.filter((s) => (s.book.category || 'Ohne Sammlung') === label).length })).sort((a, b) => b.value - a.value);
  const range = RANGES.find(([d]) => d === filter.days)![1];
  const change = (now: number, before: number) => (before === 0 ? 'davor keine Daten' : `${now >= before ? '+' : '−'}${Math.abs(Math.round(((now - before) / before) * 100))} % zum Zeitraum davor`);

  const sheets = (): Sheet[] => [
    { name: 'Kennzahlen', header: ['Kennzahl', 'Wert'], rows: [['Zeitraum', range], ['Lesezeit in Minuten', stats.minutes], ['Seiten gelesen', stats.pages], ['Lesetage', stats.activeDays], ['Lesezeit davor', stats.previousMinutes], ['Seiten davor', stats.previousPages]] },
    { name: 'Verlauf', header: ['Zeitraum', 'Minuten', 'Seiten'], rows: stats.buckets.map((b) => [b.label, b.minutes, b.pages]) },
    { name: 'Bücher', header: ['Titel', 'Minuten', 'Seiten'], rows: stats.perBook.map((b) => [b.title, b.minutes, b.pages]) },
  ];
  const save = (type: 'pdf' | 'xlsx') => run(async () => {
    const blob = type === 'pdf' ? await sheetsToPdf('Lesestatistik', sheets()) : await sheetsToXlsx(sheets());
    await deliver(blob, `eReader-Statistik-${formatDate(new Date().toISOString())}.${type}`);
  });
  const select = 'field w-auto';

  return (
    <Screen title="Statistik" wide back={() => go('overview')}>
      <div className="mb-2 flex flex-wrap gap-2">{RANGES.map(([days, name]) => <Chip key={days} active={filter.days === days} onClick={() => set({ days })}>{name}</Chip>)}</div>
      <div className="mb-4 flex flex-wrap gap-2">
        {users.length > 1 && <select aria-label="Benutzer" className={select} value={filter.userId ?? ''} onChange={(e) => set({ userId: e.target.value || null })}><option value="">Alle Benutzer</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
        <select aria-label="Sammlung" className={select} value={filter.category ?? ''} onChange={(e) => set({ category: e.target.value || null })}><option value="">Alle Sammlungen</option>{categories.map((c) => <option key={c}>{c}</option>)}</select>
        <select aria-label="Status" className={select} value={filter.status ?? ''} onChange={(e) => set({ status: (e.target.value || null) as BookStatus | null })}><option value="">Jeder Status</option>{(Object.keys(STATUS_LABEL) as BookStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select>
        <select aria-label="Sprache" className={select} value={filter.language ?? ''} onChange={(e) => set({ language: (e.target.value || null) as 'de' | 'en' | null })}><option value="">Alle Sprachen</option><option value="de">Deutsch</option><option value="en">Englisch</option></select>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Lesezeit" value={formatDuration(stats.minutes * 60)} note={change(stats.minutes, stats.previousMinutes)} />
        <Tile label="Seiten gelesen" value={formatNumber(stats.pages)} note={change(stats.pages, stats.previousPages)} />
        <Tile label="Lesetage" value={formatNumber(stats.activeDays)} note={`von ${filter.days}`} />
        <Tile label="Minuten pro Lesetag" value={formatNumber(stats.activeDays ? Math.round(stats.minutes / stats.activeDays) : 0)} />
      </div>
      <div className="grid gap-x-4 md:grid-cols-2">
        <Card title={filter.days <= 31 ? 'Lesezeit pro Tag' : 'Lesezeit pro Woche'}><BarChart title="Lesezeit" unit="min" points={stats.buckets.map((b) => ({ label: b.label, value: b.minutes }))} /></Card>
        <Card title="Gelesene Seiten, aufsummiert"><LineChart title="Gelesene Seiten" unit="Seiten" points={stats.buckets.map((b) => ({ label: b.label, value: b.cumulativePages }))} /></Card>
        <Card title="Bücher nach Status"><ShareChart ring title="Bücher nach Status" unit="" points={byStatus} /></Card>
        <Card title="Bücher nach Sammlung"><ShareChart title="Bücher nach Sammlung" unit="" points={byCategory} /></Card>
        <Card title="Lesezeit nach Buch"><RankBars unit="min" points={stats.perBook.slice(0, 8).map((b) => ({ label: b.title, value: b.minutes }))} /></Card>
        <Card title="Fortschritt der Bücher in Arbeit">
          {shown.filter((s) => s.status === 'reading').map((s) => (
            <div key={s.book.id} className="mb-3 text-sm"><p className="mb-1 flex justify-between gap-3"><span className="truncate">{s.book.title}</span><span>{s.percent} %</span></p><ProgressBar percent={s.percent} label={s.book.title} /></div>
          ))}
          {!shown.some((s) => s.status === 'reading') && <p className="text-sm text-muted">Kein Buch in Arbeit.</p>}
        </Card>
      </div>
      <div className="flex gap-2"><Button icon={FileDown} onClick={() => void save('pdf')}>Als PDF</Button><Button icon={FileDown} onClick={() => void save('xlsx')}>Als Excel</Button></div>
    </Screen>
  );
}
