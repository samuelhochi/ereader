import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronLeft, Ellipsis, X, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import type { Book } from '../domain/types';
import { db } from '../db/db';

const VARIANTS = {
  primary: 'bg-accent text-on-accent',
  plain: 'border border-line bg-raised text-ink',
  ghost: 'text-accent',
  danger: 'bg-danger text-bg',
};

export function Button({ variant = 'plain', icon: Icon, children, className = '', ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANTS; icon?: LucideIcon }) {
  return (
    <button type="button" {...rest}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-4 text-[15px] font-medium transition active:scale-[0.98] ${VARIANTS[variant]} ${className}`}>
      {Icon && <Icon size={18} aria-hidden />}
      {children}
    </button>
  );
}

export function IconButton({ icon: Icon, label, active, className = '', size = 22, ...rest }:
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { icon: LucideIcon; label: string; active?: boolean; size?: number }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={active} {...rest}
      className={`inline-flex size-11 shrink-0 items-center justify-center rounded-full transition active:scale-95 ${active ? 'text-accent' : ''} ${className}`}>
      <Icon size={size} aria-hidden fill={active && rest['aria-pressed'] !== undefined ? 'currentColor' : 'none'} />
    </button>
  );
}

export function Chip({ active, icon: Icon, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; icon?: LucideIcon }) {
  return (
    <button type="button" aria-pressed={active} {...rest}
      className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-4 text-[15px] font-medium ${active ? 'border-ink bg-ink text-bg' : 'border-line bg-raised text-muted'}`}>
      {Icon && <Icon size={16} aria-hidden />}
      {children}
    </button>
  );
}

/** Modales Blatt. Fokusführung und Escape übernimmt das Dialogelement des Browsers. */
export function Sheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className={`max-h-[88dvh] w-[calc(100%-1.5rem)] overflow-y-auto rounded-2xl bg-raised p-0 text-ink shadow-xl ${wide ? 'max-w-3xl' : 'max-w-md'}`}>
      <div className="p-5">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 id={titleId} className="pt-2 text-lg font-semibold">{title}</h2>
          <IconButton icon={X} label="Schliessen" onClick={onClose} className="-mr-2" />
        </div>
        {children}
      </div>
    </dialog>
  );
}

export interface MenuItem { label: string; icon?: LucideIcon; danger?: boolean; onSelect: () => void }

/** Kontextmenü hinter den drei Punkten. */
export function MenuButton({ label, items, className }: { label: string; items: MenuItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton icon={Ellipsis} label={label} className={`text-muted ${className ?? ''}`} aria-haspopup="menu"
        onClick={(e) => { e.stopPropagation(); setOpen(true); }} />
      {open && <MenuSheet title={label} items={items} onClose={() => setOpen(false)} />}
    </>
  );
}

export function MenuSheet({ title, items, onClose }: { title: string; items: MenuItem[]; onClose: () => void }) {
  return (
    <Sheet title={title} onClose={onClose}>
      <ul className="-mx-2">
        {items.map(({ label, icon: Icon, danger, onSelect }) => (
          <li key={label}>
            <button type="button" onClick={() => { onClose(); onSelect(); }}
              className={`flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-card ${danger ? 'text-danger' : ''}`}>
              {Icon && <Icon size={20} aria-hidden />}
              {label}
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="mb-4 block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

export function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
      className="flex min-h-12 w-full items-center justify-between gap-4 text-left">
      <span>
        <span className="block">{label}</span>
        {hint && <span className="block text-sm text-muted">{hint}</span>}
      </span>
      <span aria-hidden className={`relative h-8 w-13 shrink-0 rounded-full transition ${checked ? 'bg-accent' : 'bg-control'}`}>
        <span className={`absolute top-1 left-1 size-6 rounded-full bg-white shadow transition ${checked ? 'translate-x-5' : ''}`} />
      </span>
    </button>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex rounded-xl bg-card p-1">
      {options.map(([key, text]) => (
        <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}
          className={`min-h-10 flex-1 rounded-lg px-2 text-sm font-medium transition ${value === key ? 'bg-raised text-ink shadow-sm' : 'text-muted'}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function ProgressBar({ percent, label }: { percent: number; label: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
      className="h-1.5 overflow-hidden rounded-full bg-accent-soft">
      <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${percent}%` }} />
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mx-auto max-w-sm py-16 text-center">
      <p className="mb-2 text-lg font-semibold">{title}</p>
      <div className="text-muted">{children}</div>
    </div>
  );
}

export function Screen({ title, back, actions, children, wide }: {
  title: string; back?: () => void; actions?: ReactNode; children: ReactNode; wide?: boolean;
}) {
  useEffect(() => { document.title = `${title} – E-Reader`; }, [title]);
  return (
    <main className={`mx-auto w-full px-4 pb-28 md:px-8 md:pb-10 ${wide ? 'max-w-6xl' : 'max-w-3xl'}`}>
      <header className="safe-top sticky top-0 z-20 -mx-4 mb-3 flex items-center gap-1 bg-bg px-4 pb-2 md:-mx-8 md:px-8">
        {back && <IconButton icon={ChevronLeft} label="Zurück" onClick={back} className="-ml-3" />}
        <h1 className="min-w-0 flex-1 truncate py-2 text-2xl font-semibold tracking-tight">{title}</h1>
        {actions}
      </header>
      {children}
    </main>
  );
}

export function Card({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-4 rounded-2xl bg-card p-4">
      {title && (
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="font-semibold">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** Objekt-URL eines gespeicherten Bildes, wird beim Entfernen freigegeben. */
export function useBlobUrl(blob: Blob | undefined | null): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) { setUrl(undefined); return; }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

export function AssetImage({ id, alt, className, style }: { id: string; alt: string; className?: string; style?: CSSProperties }) {
  const asset = useLiveQuery(() => db.assets.get(id), [id]);
  const url = useBlobUrl(asset?.blob);
  if (!url) return <span className={`block bg-card ${className ?? ''}`} />;
  return <img src={url} alt={alt} className={className} style={style} draggable={false} />;
}

const COVER_TONES = ['#28415a', '#5a3b34', '#3a4f3f', '#4a3f5c', '#6a5530', '#2f5057'];

export function Cover({ book, className = '' }: { book: Book; className?: string }) {
  if (book.coverAssetId) {
    return <AssetImage id={book.coverAssetId} alt="" className={`aspect-[2/3] w-full rounded-md object-cover shadow-md ${className}`} />;
  }
  const tone = COVER_TONES[[...book.id].reduce((s, c) => s + c.charCodeAt(0), 0) % COVER_TONES.length];
  return (
    <span aria-hidden style={{ background: tone }}
      className={`flex aspect-[2/3] w-full flex-col justify-between overflow-hidden rounded-md p-2.5 text-left text-white shadow-md ${className}`}>
      <span className="line-clamp-5 font-serif text-[13px] leading-tight font-semibold break-words">{book.title}</span>
      <span className="line-clamp-2 text-[11px] opacity-90">{book.author}</span>
    </span>
  );
}

/** Öffnet die Dateiauswahl. Auf dem iPhone erscheinen dabei Kamera, Fotos und Dateien. */
/** `camera` öffnet auf dem iPhone direkt die Kamera-App. */
export function pickFiles(accept: string, multiple = false, camera = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    if (camera) input.setAttribute('capture', 'environment');
    input.hidden = true;
    document.body.append(input);
    const finish = (files: File[]) => { input.remove(); resolve(files); };
    input.onchange = () => finish([...(input.files ?? [])]);
    input.oncancel = () => finish([]);
    input.click();
  });
}
