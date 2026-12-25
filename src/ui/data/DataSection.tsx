import { useLiveQuery } from 'dexie-react-hooks';
import { Download, FileDown, FileUp, GitMerge, History, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { BaseRecord, SyncRun } from '../../domain/types';
import { db } from '../../db/db';
import { purgeRecords, updateRecord } from '../../db/repo';
import { exportList, deliver, importList } from '../../io/exports';
import { applyMerge, archiveName, buildArchive, logRun, planMerge, readArchive, restoreArchive, type Choice, type MergePlan } from '../../sync/archive';
import { go, useFeedback, useSession } from '../app-state';
import { Button, Card, pickFiles, Screen, Sheet } from '../components';
import { formatBytes, formatDateTime, plural } from '../format';
import { useBackupState } from '../overview/Overview';

const RUN: Record<SyncRun['kind'], string> = { export: 'Export', import: 'Abgleich', backup: 'Sicherung', restore: 'Wiederherstellung' };

function preview(r: BaseRecord): string {
  const x = r as BaseRecord & Record<string, unknown>;
  if (x.deletedAt) return 'Gelöscht';
  if (Array.isArray(x.blocks)) return `Seite ${String(x.label ?? '?')}: ${(x.blocks as Array<{ text?: string }>).map((b) => b.text ?? '[Abbildung]').join(' ').slice(0, 220)}`;
  return [x.title ?? x.name ?? x.quote, x.author, x.category, x.totalPages && `${String(x.totalPages)} Seiten`, x.note].filter(Boolean).join(' · ') || 'Geänderter Eintrag';
}

export function DataSection() {
  const { canEdit, canManage } = useSession();
  const { run, confirm, toast } = useFeedback();
  const backup = useBackupState();
  const runs = useLiveQuery(() => db.syncRuns.orderBy('at').reverse().limit(12).toArray()) ?? [];
  const snapshots = useLiveQuery(() => db.snapshots.orderBy('at').reverse().toArray()) ?? [];
  const scans = useLiveQuery(async () => {
    let bytes = 0; let count = 0;
    await db.assets.each((a) => { if (a.kind === 'scan') { bytes += a.blob.size; count++; } });
    return { bytes, count };
  });
  const storage = useLiveQuery(async () => { await db.assets.count(); return navigator.storage?.estimate?.(); });
  const [busy, setBusy] = useState('');
  const [ready, setReady] = useState<{ blob: Blob; name: string; kind: 'backup' | 'export' } | null>(null);
  const [merge, setMerge] = useState<{ plan: MergePlan; name: string } | null>(null);

  const work = async (label: string, action: () => Promise<unknown>, success?: string) => {
    setBusy(label);
    await new Promise((r) => setTimeout(r, 30));
    await run(action, success);
    setBusy('');
  };
  // Safari erlaubt das Teilen-Menü nur direkt nach einem Tippen, darum zwei Schritte.
  const prepare = (kind: 'backup' | 'export') => work('Datei wird erstellt …', async () => {
    setReady({ blob: await buildArchive(), name: archiveName(kind === 'backup' ? 'Sicherung' : 'Abgleich'), kind });
  });
  const store = () => run(async () => {
    if (!ready || !(await deliver(ready.blob, ready.name))) return;
    await logRun(ready.kind, ready.name);
    setReady(null);
    toast(ready.kind === 'backup' ? 'Sicherung übergeben' : 'Datei für das andere Gerät übergeben');
  });
  const startMerge = async () => {
    const [file] = await pickFiles('.zip,application/zip');
    if (file) await work('Datei wird geprüft …', async () => setMerge({ plan: await planMerge(await readArchive(file)), name: file.name }));
  };
  const restore = async (source: Blob, name: string) => {
    if (!(await confirm({ title: 'Alles ersetzen?', text: `Der gesamte aktuelle Bestand wird durch «${name}» ersetzt. Vorher legt die App einen Sicherungspunkt an.`, action: 'Ersetzen', danger: true }))) return;
    await work('Wiederherstellung läuft …', async () => restoreArchive(await readArchive(source), name), 'Wiederhergestellt');
  };
  const removeScans = async () => {
    if (!(await confirm({ title: 'Originalfotos löschen?', text: 'Text und Abbildungen bleiben erhalten. Die Fotos selbst lassen sich nicht zurückholen.', action: 'Fotos löschen', danger: true }))) return;
    await work('Fotos werden gelöscht …', async () => {
      const ids = await db.assets.filter((a) => a.kind === 'scan').primaryKeys();
      const pages = await db.pages.filter((p) => p.scanAssetId !== null).toArray();
      for (const p of pages) await updateRecord('pages', p.id, { scanAssetId: null });
      await purgeRecords('assets', ids, 'Originalfotos gelöscht');
    }, 'Originalfotos gelöscht');
  };

  return (
    <Screen title="Daten und Sicherung" back={() => go('settings')}>
      {busy && <p role="status" className="mb-4 rounded-xl bg-accent-soft p-3">{busy}</p>}
      <Card title="Datensicherung">
        <p className="mb-3 text-sm text-muted">Eine Sicherung enthält alle Bücher, Bilder, Profile und den Verlauf. {backup?.backup ? `Zuletzt am ${formatDateTime(backup.backup.at)}.` : 'Bisher gibt es keine.'}</p>
        {backup?.due && <p className="mb-3 text-sm text-danger">Eine neue Sicherung ist fällig. Löschst du die App vom iPhone, sind die Daten sonst verloren.</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={Download} disabled={!!busy} onClick={() => void prepare('backup')}>Sicherung erstellen</Button>
          {canManage && <Button icon={RotateCcw} disabled={!!busy} onClick={() => void pickFiles('.zip,application/zip').then(([f]) => f && restore(f, f.name))}>Wiederherstellen</Button>}
        </div>
      </Card>
      <Card title="Abgleich mit anderem Gerät">
        <p className="mb-3 text-sm text-muted">Führt zwei Bestände zusammen, ohne etwas zu überschreiben. Exportiere hier, öffne die Datei auf dem anderen Gerät und umgekehrt.</p>
        <div className="flex flex-wrap gap-2">
          <Button icon={FileDown} disabled={!!busy} onClick={() => void prepare('export')}>Für anderes Gerät exportieren</Button>
          {canManage && <Button icon={GitMerge} disabled={!!busy} onClick={() => void startMerge()}>Datei abgleichen</Button>}
        </div>
      </Card>
      <Card title="Bücherliste">
        <p className="mb-3 text-sm text-muted">Titel, Sammlungen und Fortschritt ohne Buchtext. Beim Einlesen braucht es mindestens die Spalte «Titel».</p>
        <div className="flex flex-wrap gap-2">
          {(['xlsx', 'csv', 'json', 'pdf'] as const).map((f) => <Button key={f} onClick={() => void run(() => exportList(f))}>{f === 'xlsx' ? 'Excel' : f.toUpperCase()}</Button>)}
          {canEdit && <Button icon={FileUp} onClick={() => void pickFiles('.xlsx,.csv,.json').then(([f]) => f && run(async () => {
            const r = await importList(f);
            toast(`${plural(r.added, 'Buch', 'Bücher')} hinzugefügt, ${r.duplicates} schon vorhanden${r.errors.length ? `, ${r.errors.length} fehlerhaft: ${r.errors.slice(0, 2).join(' ')}` : ''}`);
          }))}>Liste einlesen</Button>}
        </div>
      </Card>
      <Card title="Speicher">
        {storage?.usage !== undefined && <p className="text-sm">Belegt: {formatBytes(storage.usage)}{storage.quota ? ` von höchstens ${formatBytes(storage.quota)}` : ''}</p>}
        <p className="mb-3 text-sm text-muted">Originalfotos: {scans ? `${scans.count} (${formatBytes(scans.bytes)})` : '…'}</p>
        <div className="flex flex-wrap gap-2">
          <Button icon={Trash2} onClick={() => go('trash')}>Papierkorb</Button>
          <Button icon={History} onClick={() => go('history')}>Änderungsverlauf</Button>
          {canManage && !!scans?.count && <Button disabled={!!busy} onClick={() => void removeScans()}>Originalfotos löschen</Button>}
        </div>
      </Card>
      {snapshots.length > 0 && (
        <Card title="Automatische Sicherungspunkte">
          {snapshots.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center gap-2 border-t border-line py-2 first:border-0">
              <p className="min-w-40 flex-1 text-sm">{s.reason}<span className="block text-muted">{formatDateTime(s.at)} · {formatBytes(s.blob.size)}</span></p>
              {canManage && <Button disabled={!!busy} onClick={() => void restore(s.blob, `Sicherungspunkt ${formatDateTime(s.at)}`)}>Zurück zu diesem Stand</Button>}
            </div>
          ))}
        </Card>
      )}
      <Card title="Verlauf von Sicherung und Abgleich">
        {runs.length === 0 && <p className="text-sm text-muted">Noch keine Einträge.</p>}
        {runs.map((r) => (
          <p key={r.id} className="border-t border-line py-2 text-sm break-all first:border-0">{RUN[r.kind]} · {formatDateTime(r.at)}<span className="block text-muted">{r.fileName}{r.kind === 'import' && `, ${r.added} neu, ${r.updated} aktualisiert, ${r.conflicts} Konflikte`}</span></p>
        ))}
      </Card>
      {ready && (
        <Sheet title={ready.kind === 'backup' ? 'Sicherung bereit' : 'Datei bereit'} onClose={() => setReady(null)}>
          <p className="mb-4 text-muted">{ready.name} ({formatBytes(ready.blob.size)}). Auf dem iPhone wählst du danach «In Dateien sichern», zum Beispiel in iCloud Drive.</p>
          <Button variant="primary" className="w-full" icon={Download} onClick={() => void store()}>Datei speichern</Button>
        </Sheet>
      )}
      {merge && <MergeSheet {...merge} onClose={() => setMerge(null)} />}
    </Screen>
  );
}

function MergeSheet({ plan, name, onClose }: { plan: MergePlan; name: string; onClose: () => void }) {
  const { run } = useFeedback();
  const [choices, setChoices] = useState<Map<string, Choice>>(new Map());
  const [busy, setBusy] = useState(false);
  const added = plan.writes.filter((w) => w.isNew).length;
  const pick = (id: string, choice: Choice) => setChoices((c) => new Map(c).set(id, choice));
  const open = plan.conflicts.filter((c) => !choices.has(c.conflict.local.id)).length;
  return (
    <Sheet title="Abgleich prüfen" wide onClose={onClose}>
      <p className="mb-4 text-muted">Aus «{name}»: {added} neu, {plan.writes.length - added} aktualisiert, {plan.unchanged} unverändert.</p>
      {plan.conflicts.length > 0 && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <p className="mr-auto font-medium">{plural(plan.conflicts.length, 'Eintrag wurde', 'Einträge wurden')} auf beiden Geräten geändert</p>
            <Button onClick={() => setChoices(new Map(plan.conflicts.map((c) => [c.conflict.local.id, 'local'])))}>Alle von hier</Button>
            <Button onClick={() => setChoices(new Map(plan.conflicts.map((c) => [c.conflict.local.id, 'incoming'])))}>Alle aus Datei</Button>
          </div>
          {plan.conflicts.map(({ conflict: { local, incoming } }) => (
            <div key={local.id} role="radiogroup" aria-label="Fassung wählen" className="mb-3 grid gap-2 sm:grid-cols-2">
              {([['local', 'Dieses Gerät', local], ['incoming', 'Aus der Datei', incoming]] as const).map(([key, title, record]) => (
                <button key={key} type="button" role="radio" aria-checked={choices.get(local.id) === key} onClick={() => pick(local.id, key)}
                  className={`rounded-xl border p-3 text-left text-sm ${choices.get(local.id) === key ? 'border-2 border-accent bg-accent-soft' : 'border-line'}`}>
                  <span className="block font-medium">{title}, {formatDateTime(record.updatedAt)}</span>
                  <span className="line-clamp-5 text-muted">{preview(record)}</span>
                </button>
              ))}
            </div>
          ))}
        </>
      )}
      <Button variant="primary" className="w-full" disabled={busy || open > 0 || plan.writes.length + plan.conflicts.length === 0} onClick={() => {
        setBusy(true);
        void run(() => applyMerge(plan, choices, name), 'Abgleich abgeschlossen').then((ok) => { setBusy(false); if (ok) onClose(); });
      }}>{plan.writes.length + plan.conflicts.length === 0 ? 'Alles ist bereits aktuell' : open > 0 ? `Noch ${open} zu entscheiden` : 'Zusammenführen'}</Button>
    </Sheet>
  );
}
