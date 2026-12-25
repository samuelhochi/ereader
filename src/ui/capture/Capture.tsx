import { useLiveQuery } from 'dexie-react-hooks';
import { Camera, Check, Images, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { canvasToBlob } from '../../capture/photo';
import { enqueue } from '../../capture/queue';
import type { Capture as CaptureRecord } from '../../domain/types';
import { db, uuid } from '../../db/db';
import { go, useFeedback, useSession } from '../app-state';
import { Button, Cover, Empty, IconButton, pickFiles, Screen, Segmented } from '../components';
import { plural } from '../format';
import { BookForm } from '../library/BookForm';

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
  if (name === 'NotFoundError') return 'Dieses Gerät hat keine Kamera. Du kannst stattdessen Fotos auswählen.';
  return 'Die Kamera lässt sich nicht starten. Du kannst stattdessen Fotos auswählen.';
}

export function CaptureScreen({ bookId }: { bookId: string }) {
  const { canEdit } = useSession();
  const { run } = useFeedback();
  const video = useRef<HTMLVideoElement>(null);
  const series = useRef(uuid());
  const [layout, setLayout] = useState<CaptureRecord['layout']>('auto');
  const [problem, setProblem] = useState('');
  const [ready, setReady] = useState(false);
  const [count, setCount] = useState(0);
  const [flash, setFlash] = useState(false);
  const book = useLiveQuery(async () => (await db.books.get(bookId)) ?? null, [bookId]);
  const waiting = useLiveQuery(() => db.captures.where('bookId').equals(bookId).filter((c) => c.status === 'queued').count(), [bookId]) ?? 0;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let closed = false;
    let lock: WakeLockSentinel | null = null;
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setProblem(cameraMessage(null)); return; }
      try {
        const opened = await navigator.mediaDevices.getUserMedia({
          audio: false, video: { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } },
        });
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
      stream?.getTracks().forEach((t) => t.stop());
      void lock?.release().catch(() => undefined);
    };
  }, []);

  const shoot = () => run(async () => {
    const source = video.current;
    if (!source?.videoWidth) return;
    setFlash(true);
    setTimeout(() => setFlash(false), 140);
    const canvas = document.createElement('canvas');
    canvas.width = source.videoWidth;
    canvas.height = source.videoHeight;
    canvas.getContext('2d')!.drawImage(source, 0, 0);
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.92);
    canvas.width = canvas.height = 0;
    await enqueue(bookId, series.current, layout, [blob]);
    setCount((n) => n + 1);
  });

  const choose = () => run(async () => {
    const files = await pickFiles('image/*', true);
    if (!files.length) return;
    await enqueue(bookId, series.current, layout, files);
    setCount((n) => n + files.length);
  });

  if (book === undefined) return null;
  if (!book || book.deletedAt || !canEdit) return <Screen title="Erfassen" back={() => go('library')}><Empty title="Erfassen nicht möglich" /></Screen>;
  const finish = () => go(`book/${bookId}`);

  return (
    <div className="fixed inset-0 z-30 flex flex-col bg-black text-white">
      <div className="safe-top flex items-center gap-2 px-3 pb-2">
        <IconButton icon={X} label="Kamera schliessen" onClick={finish} />
        <h1 className="min-w-0 flex-1 truncate text-center font-medium">{book.title}</h1>
        <span className="size-11" />
      </div>
      <div className="relative min-h-0 flex-1">
        <video ref={video} playsInline muted aria-label="Kamerabild" className={`h-full w-full object-contain ${ready ? '' : 'hidden'}`} />
        {ready && <div aria-hidden className="pointer-events-none absolute inset-4 rounded-xl border-2 border-white/60" />}
        {flash && <div aria-hidden className="absolute inset-0 bg-white/80" />}
        {problem && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-8 text-center">
            <Camera size={36} aria-hidden />
            <p role="alert">{problem}</p>
            <Button icon={Images} onClick={() => void choose()}>Fotos auswählen</Button>
          </div>
        )}
      </div>
      <div className="safe-bottom px-4 pt-3">
        <p className="mb-2 text-center text-sm" role="status">
          {count === 0 ? 'Seite ganz ins Bild nehmen, Seitenzahl sichtbar, gutes Licht.'
            : `${plural(count, 'Foto', 'Fotos')} aufgenommen${waiting ? `, ${waiting} in Arbeit` : ', alle gelesen'}`}
        </p>
        <div className="mx-auto mb-3 max-w-sm text-ink">
          <Segmented label="Seitenaufteilung" value={layout} onChange={setLayout} options={[['auto', 'Automatisch'], ['single', 'Einzelseite'], ['double', 'Doppelseite']]} />
        </div>
        <div className="mx-auto flex max-w-sm items-center justify-between pb-2">
          <IconButton icon={Images} label="Fotos auswählen" onClick={() => void choose()} />
          <button type="button" aria-label="Seite fotografieren" disabled={!ready} onClick={() => void shoot()}
            className="size-18 rounded-full border-4 border-white bg-white/90 ring-2 ring-black ring-inset transition active:scale-90" />
          <IconButton icon={Check} label="Fertig" onClick={finish} />
        </div>
      </div>
    </div>
  );
}
