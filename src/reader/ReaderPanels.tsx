import { Check, ChevronLeft, ChevronRight, Copy, Sun, SunDim, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Bookmark, FontId, Highlight, HighlightColor, Page, PageTurn, ReaderTheme, UserSettings } from '../domain/types';
import { pageText, saveSettings } from '../db/library';
import { useFeedback, useSession } from '../ui/app-state';
import { Button, Field, IconButton, Segmented, Sheet, Toggle } from '../ui/components';
import { formatDate } from '../ui/format';
import { buildToc, FONTS } from './flow';

export const FONT_SIZE = { min: 14, max: 36, step: 2 };
const THEMES: Array<[ReaderTheme, string, string]> = [['white', 'Weiss', '#ffffff'], ['sepia', 'Sepia', '#f6efdc'], ['night', 'Nacht', '#2b2b2d']];

/** Darstellung wie in klassischen E-Readern: Helligkeit, Grösse, Schrift, Farbe. */
export function DisplayPanel({ onClose }: { onClose: () => void }) {
  const { settings } = useSession();
  const { run } = useFeedback();
  const [fonts, setFonts] = useState(false);
  const [brightness, setBrightness] = useState(settings.brightness);
  const root = useRef<HTMLDivElement>(null);
  const save = (patch: Partial<UserSettings>) => void run(() => saveSettings(patch));

  useEffect(() => {
    root.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  useEffect(() => {
    if (brightness === settings.brightness) return;
    const timer = setTimeout(() => void run(() => saveSettings({ brightness })), 60);
    return () => clearTimeout(timer);
  }, [brightness, run, settings.brightness]);

  const row = 'border-t border-line first:border-0';
  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} aria-hidden />
      <div ref={root} role="dialog" aria-label="Darstellung" tabIndex={-1}
        className="fade-in fixed right-3 left-3 z-40 mx-auto max-h-[75dvh] max-w-sm overflow-y-auto rounded-2xl bg-raised text-ink shadow-2xl outline-none sm:left-auto"
        style={{ top: 'calc(env(safe-area-inset-top) + 3.25rem)' }}>
        {fonts ? (
          <>
            <button type="button" onClick={() => setFonts(false)} className="flex min-h-12 w-full items-center gap-1 px-3 font-medium"><ChevronLeft size={20} aria-hidden />Schriftarten</button>
            <ul role="radiogroup" aria-label="Schriftart">
              {(Object.keys(FONTS) as FontId[]).map((id) => (
                <li key={id} className={row}>
                  <button type="button" role="radio" aria-checked={settings.fontId === id} onClick={() => save({ fontId: id })}
                    className="flex min-h-12 w-full items-center justify-between px-4 text-left text-lg" style={{ fontFamily: FONTS[id].stack }}>
                    {FONTS[id].name}{settings.fontId === id && <Check size={20} className="text-accent" aria-hidden />}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3 px-4 py-3">
              <SunDim size={20} aria-hidden />
              <input type="range" min={0.3} max={1} step={0.02} value={brightness} aria-label="Helligkeit" aria-valuetext={`${Math.round(brightness * 100)} Prozent`}
                onChange={(e) => setBrightness(Number(e.target.value))} className="h-8 flex-1 accent-accent" />
              <Sun size={26} aria-hidden />
            </div>
            <div className={`${row} flex divide-x divide-line`}>
              <button type="button" aria-label="Schrift verkleinern" disabled={settings.fontSize <= FONT_SIZE.min} onClick={() => save({ fontSize: settings.fontSize - FONT_SIZE.step })} className="min-h-14 flex-1 text-lg">A</button>
              <span className="flex w-16 items-center justify-center text-sm text-muted" aria-live="polite">{settings.fontSize}</span>
              <button type="button" aria-label="Schrift vergrössern" disabled={settings.fontSize >= FONT_SIZE.max} onClick={() => save({ fontSize: settings.fontSize + FONT_SIZE.step })} className="min-h-14 flex-1 text-3xl">A</button>
            </div>
            <button type="button" onClick={() => setFonts(true)} className={`${row} flex min-h-14 w-full items-center justify-between px-4`}>
              <span>Schriftart</span>
              <span className="flex items-center gap-1 text-muted" style={{ fontFamily: FONTS[settings.fontId].stack }}>{FONTS[settings.fontId].name}<ChevronRight size={18} aria-hidden /></span>
            </button>
            <div className={`${row} flex justify-center gap-8 py-4`} role="radiogroup" aria-label="Farbe der Seite">
              {THEMES.map(([id, name, color]) => (
                <button key={id} type="button" role="radio" aria-checked={settings.readerTheme === id} onClick={() => save({ readerTheme: id })} className="flex flex-col items-center gap-1 text-sm">
                  <span className={`size-14 rounded-full border ${settings.readerTheme === id ? 'border-3 border-accent' : 'border-control'}`} style={{ background: color }} />
                  {name}
                </button>
              ))}
            </div>
            <div className={`${row} px-4 py-3`}>
              <p className="mb-2 text-sm text-muted">Zeilenabstand</p>
              <Segmented label="Zeilenabstand" value={String(settings.lineHeight)} options={[['1.35', 'Eng'], ['1.5', 'Normal'], ['1.75', 'Weit']]} onChange={(v) => save({ lineHeight: Number(v) })} />
            </div>
            <div className={`${row} px-4`}><Toggle label="Blocksatz" checked={settings.justify} onChange={(justify) => save({ justify })} /></div>
            <div className={`${row} px-4`}><Toggle label="Scrollansicht" checked={settings.scrolling} onChange={(scrolling) => save({ scrolling })} /></div>
            {!settings.scrolling && (
              <div className={`${row} px-4 py-3`}>
                <p className="mb-2 text-sm text-muted">Seitenwechsel</p>
                <Segmented<PageTurn> label="Seitenwechsel" value={settings.pageTurn} options={[['curl', 'Umblättern'], ['slide', 'Gleiten'], ['none', 'Ohne']]} onChange={(pageTurn) => save({ pageTurn })} />
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

export function ContentsSheet({ pages, chapters, bookmarks, highlights, currentId, onJump, onClose }: {
  pages: Page[]; chapters: Map<string, string>; bookmarks: Bookmark[]; highlights: Highlight[]; currentId: string; onJump: (id: string) => void; onClose: () => void;
}) {
  const [tab, setTab] = useState<'toc' | 'bookmarks' | 'highlights'>('toc');
  const [number, setNumber] = useState('');
  const toc = useMemo(() => buildToc(pages, chapters), [pages, chapters]);
  const byId = useMemo(() => new Map(pages.map((p, i) => [p.id, { page: p, i }])), [pages]);
  const order = (a: { pageId: string }, b: { pageId: string }) => (byId.get(a.pageId)?.i ?? 0) - (byId.get(b.pageId)?.i ?? 0);
  const label = (id: string) => byId.get(id)?.page.label ?? '?';
  const wanted = pages.find((p) => p.label?.toLowerCase() === number.trim().toLowerCase());
  const item = 'flex min-h-12 w-full items-center gap-3 border-t border-line py-2 text-left';

  return (
    <Sheet title="Im Buch" onClose={onClose}>
      <Segmented label="Bereich" value={tab} onChange={setTab} options={[['toc', 'Inhalt'], ['bookmarks', 'Buchzeichen'], ['highlights', 'Markierungen']]} />
      <div className="mt-4">
        {tab === 'toc' && (
          <>
            <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (wanted) onJump(wanted.id); }}>
              <input className="field" aria-label="Zu Seite" placeholder="Zu Seite …" value={number} onChange={(e) => setNumber(e.target.value)} />
              <Button type="submit" disabled={!wanted}>Öffnen</Button>
            </form>
            {number.trim() && !wanted && <p className="mb-3 text-sm text-muted">Diese Seite ist nicht erfasst.</p>}
            {toc.length === 0 && <p className="text-muted">Keine Überschriften erkannt.</p>}
            {toc.map((t, i) => (
              <button key={i} type="button" onClick={() => onJump(t.pageId)} className={`${item} ${t.pageId === currentId ? 'font-semibold text-accent' : ''}`}>
                <span className={`flex-1 ${t.level === 3 ? 'pl-5' : t.level === 2 ? 'pl-2.5' : ''}`}>{t.title}</span><span className="text-sm text-muted">{t.label}</span>
              </button>
            ))}
          </>
        )}
        {tab === 'bookmarks' && (bookmarks.length === 0 ? <p className="text-muted">Noch keine Buchzeichen.</p> : [...bookmarks].sort(order).map((b) => (
          <button key={b.id} type="button" onClick={() => onJump(b.pageId)} className={item}>
            <span className="flex-1"><span className="block font-medium">Seite {label(b.pageId)}</span><span className="line-clamp-1 block text-sm text-muted">{pageText(byId.get(b.pageId)?.page ?? pages[0]!)}</span></span>
            <span className="text-sm text-muted">{formatDate(b.createdAt)}</span>
          </button>
        )))}
        {tab === 'highlights' && (highlights.length === 0 ? <p className="text-muted">Noch keine Markierungen. Halte ein Wort gedrückt, um Text zu markieren.</p> : [...highlights].sort(order).map((h) => (
          <button key={h.id} type="button" onClick={() => onJump(h.pageId)} className={item}>
            <span className="flex-1"><mark data-color={h.color} className="line-clamp-3 rounded px-1 text-black">{h.quote}</mark>{h.note && <span className="mt-1 block text-sm">{h.note}</span>}</span>
            <span className="text-sm text-muted">{label(h.pageId)}</span>
          </button>
        )))}
      </div>
    </Sheet>
  );
}

export interface Hit { page: Page; before: string; match: string; after: string }
export function searchPages(pages: Page[], query: string, limit = 100): Hit[] {
  const needle = query.trim().toLocaleLowerCase('de');
  if (needle.length < 2) return [];
  const hits: Hit[] = [];
  for (const page of pages) {
    const text = pageText(page);
    const lower = text.toLocaleLowerCase('de');
    for (let at = lower.indexOf(needle); at >= 0 && hits.length < limit; at = lower.indexOf(needle, at + needle.length)) {
      hits.push({ page, before: text.slice(Math.max(0, at - 40), at), match: text.slice(at, at + needle.length), after: text.slice(at + needle.length, at + needle.length + 60) });
    }
  }
  return hits;
}

export function SearchSheet({ pages, onJump, onClose }: { pages: Page[]; onJump: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const hits = useMemo(() => searchPages(pages, query), [pages, query]);
  return (
    <Sheet title="Im Buch suchen" onClose={onClose}>
      <input className="field" type="search" autoFocus aria-label="Suchbegriff" value={query} onChange={(e) => setQuery(e.target.value)} />
      <p className="my-3 text-sm text-muted" role="status">{query.trim().length < 2 ? 'Mindestens zwei Zeichen eingeben.' : hits.length === 0 ? 'Nichts gefunden.' : `${hits.length}${hits.length === 100 ? ' oder mehr' : ''} Treffer`}</p>
      {hits.map((h, i) => (
        <button key={i} type="button" onClick={() => onJump(h.page.id)} className="flex min-h-12 w-full gap-3 border-t border-line py-2 text-left text-sm">
          <span className="flex-1">{h.before}<strong>{h.match}</strong>{h.after}</span><span className="text-muted">{h.page.label ?? '?'}</span>
        </button>
      ))}
    </Sheet>
  );
}

const COLORS: Array<[HighlightColor, string, string]> = [['yellow', 'Gelb', '#ffe37a'], ['green', 'Grün', '#bfe8b0'], ['blue', 'Blau', '#b9dcf7'], ['pink', 'Rosa', '#f8c3d6']];

export function SelectionBar({ text, onColor, onClose }: { text: string; onColor: (c: HighlightColor) => void; onClose: () => void }) {
  const { run } = useFeedback();
  return (
    <div role="toolbar" aria-label="Auswahl markieren" onPointerDown={(e) => e.preventDefault()}
      className="fade-in fixed inset-x-0 z-40 mx-auto flex w-fit items-center gap-1 rounded-full bg-raised px-2 py-1 text-ink shadow-2xl"
      style={{ bottom: 'calc(env(safe-area-inset-bottom) + 5.5rem)' }}>
      {COLORS.map(([id, name, color]) => (
        <button key={id} type="button" aria-label={`${name} markieren`} onClick={() => onColor(id)} className="flex size-11 items-center justify-center">
          <span className="size-7 rounded-full border border-control" style={{ background: color }} />
        </button>
      ))}
      <IconButton icon={Copy} size={20} label="Kopieren" onClick={() => void run(() => navigator.clipboard.writeText(text), 'Kopiert').then(onClose)} />
      <IconButton icon={X} size={20} label="Auswahl aufheben" onClick={onClose} />
    </div>
  );
}

export function HighlightSheet({ highlight, onSave, onDelete, onClose }: {
  highlight: Highlight; onSave: (patch: { note: string; color: HighlightColor }) => void; onDelete: () => void; onClose: () => void;
}) {
  const [note, setNote] = useState(highlight.note);
  const [color, setColor] = useState(highlight.color);
  return (
    <Sheet title="Markierung" onClose={onClose}>
      <p className="mb-4 line-clamp-4 border-l-4 border-line pl-3 text-muted">{highlight.quote}</p>
      <div className="mb-4 flex gap-2" role="radiogroup" aria-label="Farbe">
        {COLORS.map(([id, name, value]) => (
          <button key={id} type="button" role="radio" aria-checked={color === id} aria-label={name} onClick={() => setColor(id)}
            className={`size-11 rounded-full border ${color === id ? 'border-3 border-accent' : 'border-control'}`} style={{ background: value }} />
        ))}
      </div>
      <Field label="Notiz"><textarea className="field" rows={3} maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="flex justify-between">
        <Button icon={Trash2} onClick={onDelete}>Entfernen</Button>
        <Button variant="primary" onClick={() => onSave({ note: note.trim(), color })}>Speichern</Button>
      </div>
    </Sheet>
  );
}
