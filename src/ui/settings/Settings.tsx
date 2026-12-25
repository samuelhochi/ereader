import { useLiveQuery } from 'dexie-react-hooks';
import { BookOpen, ChevronRight, CircleHelp, Database, History, Info, Palette, Plus, ShieldCheck, Trash2, UserRound, Users, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { resizePhoto } from '../../capture/photo';
import type { Role, User } from '../../domain/types';
import { db, DEFAULT_SETTINGS } from '../../db/db';
import { releaseScans, saveAsset, saveSettings } from '../../db/library';
import { createRecord, trashRecords, updateRecord, ValidationError } from '../../db/repo';
import { setCurrentUserId } from '../../db/session';
import { go, useFeedback, useSession } from '../app-state';
import { AssetImage, Button, Card, Field, pickFiles, Screen, Segmented, Sheet, Toggle } from '../components';
import { DataSection } from '../data/DataSection';

const ROLE: Record<Role, string> = { admin: 'Administration', editor: 'Bearbeiten', reader: 'Nur lesen' };

export function Avatar({ user, size = 40 }: { user: User; size?: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-accent-soft font-semibold text-accent" style={{ width: size, height: size }} aria-hidden>
      {user.avatarAssetId ? <AssetImage id={user.avatarAssetId} alt="" className="size-full object-cover" /> : user.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function Row({ icon: Icon, label, detail, onClick }: { icon: LucideIcon; label: string; detail?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-14 w-full items-center gap-3 border-t border-line text-left first:border-0">
      <Icon size={22} className="text-accent" aria-hidden /><span className="flex-1">{label}{detail && <span className="block text-sm text-muted">{detail}</span>}</span><ChevronRight size={18} className="text-muted" aria-hidden />
    </button>
  );
}

export function Settings({ section }: { section?: string }) {
  switch (section) {
    case 'users': return <UsersSection />;
    case 'display': return <DisplaySection />;
    case 'defaults': return <DefaultsSection />;
    case 'data': return <DataSection />;
    case 'privacy': return <TextSection title="Datenschutz">{PRIVACY}</TextSection>;
    case 'help': return <TextSection title="Hilfe">{HELP}</TextSection>;
    default: return <SettingsHome />;
  }
}

function SettingsHome() {
  const { user } = useSession();
  return (
    <Screen title="Einstellungen">
      <button type="button" onClick={() => go('settings/users')} className="mb-4 flex w-full items-center gap-4 rounded-2xl bg-card p-4 text-left">
        <Avatar user={user} size={52} /><span className="flex-1"><span className="block text-lg font-semibold">{user.name}</span><span className="text-sm text-muted">{ROLE[user.role]}</span></span><ChevronRight size={18} className="text-muted" aria-hidden />
      </button>
      <Card>
        <Row icon={Users} label="Benutzer" detail="Profile, Rollen, Wechsel" onClick={() => go('settings/users')} />
        <Row icon={Palette} label="Design und Darstellung" onClick={() => go('settings/display')} />
        <Row icon={BookOpen} label="Standardwerte" detail="Buchsprache, Fotos, Erinnerung" onClick={() => go('settings/defaults')} />
      </Card>
      <Card>
        <Row icon={Database} label="Daten und Sicherung" detail="Sicherung, Abgleich, Import und Export" onClick={() => go('settings/data')} />
        <Row icon={History} label="Änderungsverlauf" onClick={() => go('history')} />
        <Row icon={Trash2} label="Papierkorb" onClick={() => go('trash')} />
      </Card>
      <Card>
        <Row icon={CircleHelp} label="Hilfe und Bedienungsanleitung" onClick={() => go('settings/help')} />
        <Row icon={ShieldCheck} label="Datenschutz" onClick={() => go('settings/privacy')} />
      </Card>
      <p className="flex items-center justify-center gap-2 text-sm text-muted"><Info size={16} aria-hidden />Version {__APP_VERSION__}</p>
    </Screen>
  );
}

function DisplaySection() {
  const { settings } = useSession();
  return (
    <Screen title="Design und Darstellung" back={() => go('settings')}>
      <Card title="Erscheinungsbild">
        <Segmented label="Erscheinungsbild" value={settings.appearance} options={[['system', 'Automatisch'], ['light', 'Hell'], ['dark', 'Dunkel']]} onChange={(appearance) => void saveSettings({ appearance })} />
      </Card>
      <Card title="Lesemodus"><p className="text-sm text-muted">Schriftart, Grösse, Helligkeit und Seitenfarbe stellst du direkt im Buch über das Zeichen «A» ein. Die Wahl gilt für alle Bücher deines Profils.</p></Card>
    </Screen>
  );
}

function DefaultsSection() {
  const { settings } = useSession();
  return (
    <Screen title="Standardwerte" back={() => go('settings')}>
      <Card title="Sprache neuer Bücher">
        <Segmented label="Sprache neuer Bücher" value={settings.defaultLanguage} options={[['de', 'Deutsch'], ['en', 'Englisch']]} onChange={(defaultLanguage) => void saveSettings({ defaultLanguage })} />
      </Card>
      <Card><Toggle label="Fotos der Buchseiten behalten" hint="Sonst löscht die App jedes Foto, sobald die Seite fertig überführt ist. Behalten braucht rund 0,6 MB pro Foto." checked={settings.keepPhotos} onChange={(keepPhotos) => void saveSettings({ keepPhotos }).then(releaseScans)} /></Card>
      <Card title="Erinnerung an Datensicherung">
        <Segmented label="Erinnerung" value={String(settings.backupReminderDays)} options={[['7', '7 Tage'], ['14', '14 Tage'], ['30', '30 Tage'], ['0', 'Aus']]} onChange={(v) => void saveSettings({ backupReminderDays: Number(v) })} />
      </Card>
    </Screen>
  );
}

function UsersSection() {
  const { user, canManage } = useSession();
  const { run, confirm } = useFeedback();
  const users = useLiveQuery(async () => (await db.users.orderBy('name').toArray()).filter((u) => !u.deletedAt)) ?? [];
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const remove = async (target: User) => {
    if (await confirm({ title: `Profil «${target.name}» löschen?`, text: 'Bücher bleiben erhalten. Markierungen und Lesestände dieses Profils sind danach nicht mehr sichtbar.', action: 'Löschen', danger: true })) {
      await run(() => trashRecords('users', [target.id], { undo: 'Profil gelöscht' }), 'Profil gelöscht', { undoable: true });
      setEditing(null);
    }
  };
  return (
    <Screen title="Benutzer" back={() => go('settings')}>
      <Card>
        {users.map((u) => (
          <div key={u.id} className="flex flex-wrap items-center gap-3 border-t border-line py-3 first:border-0">
            <Avatar user={u} /><div className="min-w-28 flex-1"><p className="font-medium">{u.name}{u.id === user.id && ' (aktiv)'}</p><p className="text-sm text-muted">{ROLE[u.role]}</p></div>
            {u.id !== user.id && <Button onClick={() => { setCurrentUserId(u.id); go('library'); }}>Wechseln</Button>}
            {(canManage || u.id === user.id) && <Button onClick={() => setEditing(u)}>Bearbeiten</Button>}
          </div>
        ))}
      </Card>
      {canManage && <Button icon={Plus} onClick={() => setEditing('new')}>Neues Profil</Button>}
      <p className="mt-4 text-sm text-muted">Profile trennen Lesestand, Markierungen und Einstellungen. Sie sind kein Passwortschutz: Wer das entsperrte Gerät hat, kann das Profil wechseln.</p>
      {editing && <UserForm user={editing === 'new' ? null : editing} admins={users.filter((u) => u.role === 'admin').length} onClose={() => setEditing(null)}
        onDelete={editing !== 'new' && editing.id !== user.id && canManage ? () => void remove(editing) : undefined} />}
    </Screen>
  );
}

function UserForm({ user, admins, onClose, onDelete }: { user: User | null; admins: number; onClose: () => void; onDelete?: () => void }) {
  const { canManage } = useSession();
  const { run } = useFeedback();
  const [name, setName] = useState(user?.name ?? '');
  const [role, setRole] = useState<Role>(user?.role ?? 'reader');
  const save = () => run(async () => {
    if (user?.role === 'admin' && role !== 'admin' && admins <= 1) throw new ValidationError('Mindestens ein Profil braucht die Rolle Administration.');
    if (user) await updateRecord('users', user.id, canManage ? { name: name.trim(), role } : { name: name.trim() });
    else await createRecord('users', { name: name.trim(), role, avatarAssetId: null, settings: DEFAULT_SETTINGS });
  }, 'Profil gespeichert').then((ok) => ok && onClose());
  const photo = () => run(async () => {
    const [file] = await pickFiles('image/*');
    if (file && user) await updateRecord('users', user.id, { avatarAssetId: await saveAsset(await resizePhoto(file, 400), 'avatar', null) });
  });
  return (
    <Sheet title={user ? 'Profil bearbeiten' : 'Neues Profil'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Name"><input className="field" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {canManage && <div className="mb-4"><span className="mb-1 block text-sm font-medium">Rolle</span><Segmented label="Rolle" value={role} options={[['admin', ROLE.admin], ['editor', ROLE.editor], ['reader', ROLE.reader]]} onChange={setRole} /></div>}
        {user && <Button icon={UserRound} className="mb-4" onClick={() => void photo()}>Profilbild wählen</Button>}
        <div className="flex justify-between gap-2">
          {onDelete ? <Button icon={Trash2} onClick={onDelete}>Löschen</Button> : <span />}
          <Button type="submit" variant="primary" disabled={!name.trim()}>Speichern</Button>
        </div>
      </form>
    </Sheet>
  );
}

function TextSection({ title, children }: { title: string; children: ReactNode }) {
  return <Screen title={title} back={() => go('settings')}><div className="leading-relaxed [&_h2]:mt-6 [&_h2]:mb-1 [&_h2]:font-semibold [&_li]:mb-1 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:mb-2 [&_ul]:list-disc [&_ul]:pl-6">{children}</div></Screen>;
}

const PRIVACY = (
  <>
    <p>Alle Bücher, Fotos und Notizen liegen nur auf diesem Gerät. Die Texterkennung läuft ebenfalls hier. Die App sendet nichts an andere Server und verwendet weder Werbung noch Statistikdienste.</p>
    <p>Daten verlassen das Gerät nur, wenn du selbst eine Datei exportierst. Diese Dateien sind nicht verschlüsselt. Bewahre sie an einem geschützten Ort auf.</p>
    <h2>Urheberrecht</h2>
    <p>Erfasse nur Bücher, die du besitzt oder deren Nutzung dir erlaubt ist, und gib geschützte Texte nicht weiter.</p>
  </>
);

const HELP = (
  <>
    <h2>Auf dem iPhone installieren</h2>
    <ol><li>Seite in Safari öffnen.</li><li>Auf das Teilen-Symbol tippen und «Zum Home-Bildschirm» wählen.</li><li>Die App immer über dieses Symbol öffnen. Safari und die installierte App speichern getrennt.</li></ol>
    <h2>Seiten fotografieren</h2>
    <ul>
      <li>«Beste Qualität» öffnet die Kamera des iPhones und liefert die schärfsten Bilder. «Serie» geht schneller, ist aber weniger scharf.</li>
      <li>Etwa 25 bis 35 cm Abstand halten, auf den Text tippen, damit er scharf wird, und kurz ruhig bleiben. Helles Licht hilft am meisten.</li>
      <li>Unscharfe Fotos weist die App sofort zurück. Gewölbte Seiten glättet sie selbst.</li>
      <li>Seitentitel, Seitenzahl und Fussnoten trennt die App vom Lesetext. Der Seitentitel erscheint nur einmal, als Überschrift am Anfang des Kapitels.</li>
      <li>Der Aufbau des Buchs bleibt erhalten: Titel und Untertitel, Einzüge, Abstände, Zitate, Listen, Kästen, fett und kursiv. Stimmt etwas nicht, lässt es sich auf der Seite unter «Aufbau» ändern.</li>
      <li>Ist eine Seite fertig überführt, löscht die App ihr Foto. Text und Abbildungen bleiben. Seiten unter «prüfen» behalten ihr Foto, bis du sie bestätigst.</li>
      <li>Ohne Foto lässt sich eine Seite nicht nochmals lesen. Willst du das, schalte unter «Standardwerte» «Fotos der Buchseiten behalten» ein.</li>
      <li>Die Seitenzahl muss im Bild sein. Die Reihenfolge ist egal, die App ordnet nach der Seitenzahl.</li>
      <li>Fehlt eine Seitenzahl zwischen zwei erkannten Seiten, ergänzt die App sie. Unsichere Seiten erscheinen beim Buch unter «prüfen».</li>
      <li>Während der Texterkennung muss die App geöffnet bleiben. Offene Fotos bleiben gespeichert.</li>
    </ul>
    <h2>Lesen</h2>
    <ul>
      <li>Der Text läuft fortlaufend zum Scrollen, ein Tipp blendet die Leisten ein und aus. Wer lieber blättert, schaltet unter «A» die Scrollansicht aus.</li>
      <li>«A» öffnet Helligkeit, Schriftgrösse, zehn Schriften und Seitenfarben. Die Helligkeit dunkelt die Seite ab, die Bildschirmhelligkeit des iPhones bleibt gleich.</li>
      <li>Ein Wort gedrückt halten, um Text zu markieren. Ein Tipp auf die Markierung öffnet die Notiz.</li>
    </ul>
    <h2>Sicherung oder Abgleich?</h2>
    <p>Der Abgleich führt zwei Geräte zusammen und fragt bei Konflikten nach. Die Wiederherstellung ersetzt den ganzen Bestand.</p>
    <h2>Tasten am Computer</h2>
    <ul><li>Pfeiltasten oder Leertaste: blättern</li><li>B: Buchzeichen, F: im Buch suchen, Esc: zur Bibliothek</li><li>Schrägstrich: Suche in der Bibliothek</li><li>Ctrl+Z und Ctrl+Y: rückgängig und wiederholen</li></ul>
  </>
);
