import { useLiveQuery } from 'dexie-react-hooks';
import { Camera, Check, Images, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isBlurry } from '../../capture/photo';
import { enqueue } from '../../capture/queue';
import type { Capture as CaptureRecord } from '../../domain/types';
import { db, uuid } from '../../db/db';
import { go, useFeedback, useSession } from '../app-state';
import { Button, Cover, Empty, IconButton, pickFiles, Screen, Segmented, useBlobUrl } from '../components';
import { plural } from '../format';
import { BookForm } from '../library/BookForm';
import { openCamera, takePhoto } from './camera';

/** Buchwahl vor dem Fotografieren. */
export function CaptureStart() {
  const { canEdit } = useSession();
  const [creating, setCreating] = useState(false);
  const books = useLiveQuery(async () => (await db.books.orderBy('updatedAt').reverse().toArray()).filter((b) => !b.deletedAt && !b.archived));
  if (!canEdit) return <Screen title="Erfassen"><Empty title="Nur Leserechte">Dein Profil darf keine Seiten erfassen.</Empty></Screen>;
  return (
    <Screen title="Seiten erfassen">
      <p className="mb-4 text-muted">Zu welchem Buch gehören die Seiten?</p>
      <Button variant="primary" icon={Plus} onClick={() => setCreating(true)} className="mb-5">Neues Buch</Button>
      <ul>
        {books?.map((b) => (
          <li key={b.id}>
            <button type="button" onClick={() => go(`capture/${b.id}`)} className="flex w-full items-center gap-4 border-t border-line py-3 text-left">
              <span className="w-10 shrink-0"><Cover book={{ ...b, title: '', author: '' }} /></span>
              <span><span className="block font-medium">{b.title}</span><span className="block text-sm text-muted">{b.author}</span></span>
            </button>
          </li>
        ))}
      </ul>
      {creating && <BookForm onClose={() => setCreating(false)} onSaved={(id) => go(`capture/${id}`)} />}
    </Screen>
  );
}

function cameraMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') return 'Die Kamera ist für diese App gesperrt. Erlaube sie in den iPhone-Einstellungen oder wähle Fotos aus.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Dieses Gerät hat keine Kamera. Du kannst stattdessen Fotos auswählen.';
  return 'Die Kamera lässt sich nicht starten. Du kannst stattdessen Fotos auswählen.';
}

/** Auf dem iPhone liefert die Kamera-App viel schärfere Bilder als der Videostrom im Browser. */
const hasPhoneCamera = () => matchMedia('(pointer: coarse)').matches;

export function CaptureScreen({ bookId }: { bookId: string }) {
  const { canEdit } = useSession();
  const { run } = useFeedback();
  const video = useRef<HTMLVideoElement>(null);
  const series = useRef(uuid());
  const [mode, setMode] = useState<'photo' | 'live'>(() => (hasPhoneCamera() ? 'photo' : 'live'));
  const [layout, setLayout] = useState<CaptureRecord['layout']>('auto');
  const [problem, setProblem] = useState('');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [blurry, setBlurry] = useState<Blob | null>(null);
  const [count, setCount] = useState(0);
  const preview = useBlobUrl(blurry);
  const book = useLiveQuery(async () => (await db.books.get(bookId)) ?? null, [bookId]);
  const waiting = useLiveQuery(() => db.captures.where('bookId').equals(bookId).filter((c) => c.status === 'queued').count(), [bookId]) ?? 0;
  const failed = useLiveQuery(() => db.captures.where('bookId').equals(bookId).filter((c) => c.seriesId === series.current && c.status === 'error').count(), [bookId]) ?? 0;
  const done = useLiveQuery(async () => (await db.pages.where('seriesId').equals(series.current).toArray()).filter((p) => !p.deletedAt).sort((a, b) => b.seq - a.seq), []) ?? [];

  useEffect(() => {
    if (mode !== 'live') return;
    let stream: MediaStream | null = null;
    let closed = false;
    let lock: WakeLockSentinel | null = null;
    setProblem('');
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setProblem(cameraMessage(null)); return; }
      try {
        const opened = await openCamera();
        if (closed) { opened.getTracks().forEach((t) => t.stop()); return; }
        stream = opened;
        if (video.current) {
          video.current.srcObject = opened;
          await video.current.play().catch(() => undefined);
          setReady(true);
        }
      } catch (error) { if (!closed) setProblem(cameraMessage(error)); }
      // Der Bildschirm soll beim Umblättern nicht ausgehen.
      try { lock = await navigator.wakeLock?.request('screen') ?? null; if (closed) await lock?.release(); } catch { /* nicht unterstützt */ }
    };
    void start();
    return () => {
      closed = true;
      setReady(false);
      stream?.getTracks().forEach((t) => t.stop());
      void lock?.release().catch(() => undefined);
    };
  }, [mode]);

  const accept = async (photos: Blob[], force = false) => {
    await enqueue(bookId, series.current, layout, photos, force);
    setBlurry(null);
    setCount((n) => n + photos.length);
  };
  /** Prüft die Schärfe sofort, solange das Buch noch offen liegt. */
  const check = async (photo: Blob) => {
    if (await isBlurry(photo)) setBlurry(photo);
    else await accept([photo]);
  };
  const shoot = () => run(async () => {
    if (busy) return;
    if (mode === 'photo') {
      const [file] = await pickFiles('image/*', false, true);
      if (!file) return;
      setBusy(true);
      setBlurry(null);
      try { await check(file); } finally { setBusy(false); }
      return;
    }
    if (!video.current?.videoWidth) return;
    setBusy(true);
    setBlurry(null);
    try { await check(await takePhoto(video.current)); } finally { setBusy(false); }
  });
  const choose = () => run(async () => {
    const files = await pickFiles('image/*', true);
    if (files.length) await accept(files);
  });

  if (book === undefined) return null;
  if (!book || book.deletedAt || !canEdit) return <Screen title="Erfassen" back={() => go('library')}><Empty title="Erfassen nicht möglich" /></Screen>;
  const finish = () => go(`book/${bookId}`);
  const latest = done[0];

  return (
    <div className="fixed inset-0 z-30 flex flex-col bg-black text-white">
      <div className="safe-top flex items-center gap-2 px-3 pb-2">
        <IconButton icon={X} label="Kamera schliessen" onClick={finish} />
        <h1 className="min-w-0 flex-1 truncate text-center font-medium">{book.title}</h1>
        <span className="size-11" />
      </div>
      <div className="relative min-h-0 flex-1">
        {mode === 'live' && <video ref={video} playsInline muted aria-label="Kamerabild" className={`h-full w-full object-contain ${ready ? '' : 'hidden'}`} />}
        {mode === 'live' && ready && <div aria-hidden className="pointer-events-none absolute inset-4 rounded-xl border-2 border-white/60" />}
        {mode === 'photo' && !blurry && (
          <div className="flex h-full flex-col items-center justify-center gap-5 px-8 text-center">
            <Camera size={40} aria-hidden />
            <ul className="space-y-2 text-left">
              <li>Halte das iPhone ruhig, etwa 25 bis 35 cm über dem Buch.</li>
              <li>Tippe im Kamerabild auf den Text, damit er scharf wird.</li>
              <li>Nimm die ganze Seite samt Seitenzahl ins Bild, bei hellem Licht.</li>
            </ul>
          </div>
        )}
        {blurry && (
          <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/85 p-6 text-center">
            {preview && <img src={preview} alt="Unscharfes Foto" className="max-h-[45%] rounded-lg" />}
            <p className="font-medium">Dieses Foto ist zu unscharf zum Lesen.</p>
            <p className="text-sm text-white/80">Halte etwas mehr Abstand, tippe auf den Text zum Scharfstellen und warte einen Moment.</p>
            <Button variant="primary" icon={Camera} onClick={() => (mode === 'live' ? setBlurry(null) : void shoot())}>Nochmals fotografieren</Button>
            <Button onClick={() => void run(() => accept([blurry], true))}>Trotzdem verwenden</Button>
          </div>
        )}
        {mode === 'live' && problem && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-8 text-center">
            <Camera size={36} aria-hidden />
            <p role="alert">{problem}</p>
            <Button icon={Images} onClick={() => void choose()}>Fotos auswählen</Button>
          </div>
        )}
      </div>
      <div className="safe-bottom px-4 pt-3">
        <p className="mb-2 text-center text-sm" role="status">
          {busy ? 'Schärfe wird geprüft.'
            : count === 0 ? 'Eine Seite nach der anderen, die Reihenfolge ist egal.'
              : `${plural(count, 'Foto', 'Fotos')} aufgenommen${waiting ? `, ${waiting} in Arbeit` : ', alle gelesen'}${failed ? `, ${failed} unlesbar` : ''}`}
          {latest && <span className="block text-white/80">Zuletzt gelesen: {latest.label ? `Seite ${latest.label}` : 'Seite ohne Zahl'}, Sicherheit {latest.confidence} %</span>}
        </p>
        <div className="mx-auto mb-3 max-w-sm space-y-2 text-ink">
          {hasPhoneCamera() && <Segmented label="Kamera" value={mode} onChange={(m) => { setBlurry(null); setMode(m); }} options={[['photo', 'Beste Qualität'], ['live', 'Serie']]} />}
          <Segmented label="Seitenaufteilung" value={layout} onChange={setLayout} options={[['auto', 'Automatisch'], ['single', 'Einzelseite'], ['double', 'Doppelseite']]} />
        </div>
        <div className="mx-auto flex max-w-sm items-center justify-between pb-2">
          <IconButton icon={Images} label="Fotos auswählen" onClick={() => void choose()} />
          <button type="button" aria-label="Seite fotografieren" disabled={busy || (mode === 'live' && !ready)} onClick={() => void shoot()}
            className="size-18 rounded-full border-4 border-white bg-white/90 ring-2 ring-black ring-inset transition active:scale-90 disabled:opacity-50" />
          <IconButton icon={Check} label="Fertig" onClick={finish} />
        </div>
      </div>
    </div>
  );
}
