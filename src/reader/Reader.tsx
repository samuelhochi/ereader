import { useLiveQuery } from 'dexie-react-hooks';
import { ALargeSmall, Bookmark as BookmarkIcon, List, Pause, Search, Volume2 } from 'lucide-react';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Book, Highlight, HighlightColor, Page, Progress } from '../domain/types';
import { db } from '../db/db';
import { loadPages, savePosition } from '../db/library';
import { createRecord, trashRecords, updateRecord } from '../db/repo';
import { go, useFeedback, useSession } from '../ui/app-state';
import { AssetImage, Button, Empty, IconButton, Screen } from '../ui/components';
import { ContentsSheet, DisplayPanel, HighlightSheet, SearchSheet, SelectionBar } from './ReaderPanels';
import { splitByStyles } from '../capture/styles';
import { buildChunks, buildFlow, findChapters, FONTS, groupBoxes, layoutStyle, splitByMarks, visibleChapters, type FlowItem, type Segment } from './flow';
import { useReadingTime } from './useReadingTime';
import { useSpeech } from './useSpeech';

export function Reader({ bookId, startPageId }: { bookId: string; startPageId?: string }) {
  const { user } = useSession();
  const book = useLiveQuery(async () => (await db.books.get(bookId)) ?? null, [bookId]);
  const pages = useLiveQuery(() => loadPages(bookId), [bookId]);
  const [initial, setInitial] = useState<{ progress: Progress | undefined } | null>(null);
  useEffect(() => {
    void db.progress.where('[userId+bookId]').equals([user.id, bookId]).first().then((progress) => setInitial({ progress }));
  }, [bookId, user.id]);

  if (book === undefined || pages === undefined || !initial) return null;
  if (!book || book.deletedAt || pages.length === 0) {
    return <Screen title="Lesen" back={() => go('library')}><Empty title="Hier gibt es noch nichts zu lesen"><Button onClick={() => go(`book/${bookId}`)}>Zum Buch</Button></Empty></Screen>;
  }
  return <ReaderView key={bookId} book={book} pages={pages} startPageId={startPageId} progress={initial.progress} />;
}

type Target = { pageId: string; fraction: number } | 'start' | 'end';
/** Beginn und Ende einer gedruckten Seite, gemessen in Bildschirmseiten. 2.5 heisst Mitte der dritten. */
interface Marker { pageId: string; start: number; end: number }
const NEARLY = 0.03;
export interface Selected { segments: Array<{ pageId: string; blockIndex: number; start: number; end: number; quote: string }>; text: string }
type Panel = 'display' | 'contents' | 'search' | null;

function ReaderView({ book, pages, startPageId, progress }: { book: Book; pages: Page[]; startPageId?: string; progress: Progress | undefined }) {
  const { user, settings } = useSession();
  const { run, toast, fail } = useFeedback();
  const chunks = useMemo(() => buildChunks(pages), [pages]);
  const chunkOf = useCallback((pageId: string) => Math.max(0, chunks.findIndex((c) => c.some((p) => p.id === pageId))), [chunks]);

  const [first] = useState<Target>(() => {
    if (startPageId && pages.some((p) => p.id === startPageId)) return { pageId: startPageId, fraction: 0 };
    if (progress?.currentPageId && pages.some((p) => p.id === progress.currentPageId)) return { pageId: progress.currentPageId, fraction: progress.pageFraction };
    return 'start';
  });
  const target = useRef<Target | null>(first);
  const [chunkIndex, setChunkIndex] = useState(() => (typeof first === 'object' ? chunkOf(first.pageId) : 0));
  const [screen, setScreen] = useState(0);
  const [screens, setScreens] = useState(1);
  const [pageId, setPageId] = useState(typeof first === 'object' ? first.pageId : pages[0]!.id);
  const [chrome, setChrome] = useState(true);
  const [panel, setPanel] = useState<Panel>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [activeHighlight, setActiveHighlight] = useState<string | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [layoutTick, setLayoutTick] = useState(0);

  const viewport = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const markers = useRef<Marker[]>([]);
  const position = useRef<{ pageId: string; fraction: number }>({ pageId, fraction: 0 });
  const turning = useRef(false);

  const safeChunk = Math.min(chunkIndex, chunks.length - 1);
  const scrolling = settings.scrolling;
  const page = pages.find((p) => p.id === pageId) ?? pages[0]!;
  const pageIndex = pages.indexOf(page);

  const highlights = useLiveQuery(async () =>
    (await db.highlights.where('[userId+bookId]').equals([user.id, book.id]).toArray()).filter((h) => !h.deletedAt)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [user.id, book.id]) ?? [];
  const bookmarks = useLiveQuery(async () =>
    (await db.bookmarks.where('[userId+bookId]').equals([user.id, book.id]).toArray()).filter((b) => !b.deletedAt), [user.id, book.id]) ?? [];
  const bookmark = bookmarks.find((b) => b.pageId === page.id);

  /* ---------- Lesestand ---------- */

  const saving = useRef(Promise.resolve());
  const pendingRead = useRef(new Set<string>());
  const timer = useRef(0);
  const countRead = useReadingTime(user.id, book.id);
  const flush = useCallback((finished = false) => {
    window.clearTimeout(timer.current);
    const read = [...pendingRead.current];
    pendingRead.current.clear();
    const { pageId: id, fraction } = position.current;
    saving.current = saving.current.then(() => savePosition(book.id, id, fraction, read, finished)).catch(fail);
  }, [book.id, fail]);
  const remember = useCallback((next: { pageId: string; fraction: number }, read: string[] = []) => {
    position.current = next;
    setPageId(next.pageId);
    read.forEach((id) => pendingRead.current.add(id));
    if (read.length) countRead(read.length);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => flush(), 700);
  }, [countRead, flush]);
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onHide);
    return () => { document.removeEventListener('visibilitychange', onHide); flush(); };
  }, [flush]);

  /* ---------- Seitenumbruch ---------- */

  useLayoutEffect(() => {
    const element = scrolling ? scroller.current : viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ w: element.clientWidth, h: element.clientHeight }));
    observer.observe(element);
    setSize({ w: element.clientWidth, h: element.clientHeight });
    return () => observer.disconnect();
  }, [scrolling]);

  const columns = size.w >= 900 ? 2 : 1;
  const pad = size.w >= 768 ? 48 : 24;
  const stride = size.w / columns;

  /** Die gedruckte Seite, die zuoberst auf dem Bildschirm steht. */
  const locate = useCallback((s: number) => {
    const current = markers.current.findLast((m) => m.start <= s + NEARLY) ?? markers.current[0];
    if (!current) return null;
    const length = current.end - current.start;
    return { pageId: current.pageId, fraction: length > 0 ? Math.min(1, Math.max(0, (s - current.start) / length)) : 0 };
  }, []);

  useLayoutEffect(() => {
    if (scrolling || !inner.current || size.w === 0) return;
    const root = inner.current;
    const total = Math.max(1, Math.ceil(Math.round((root.scrollWidth + pad) / stride) / columns));
    const origin = root.getBoundingClientRect();
    const starts = [...root.querySelectorAll<HTMLElement>('[data-page-start]')].map((el) => {
      const box = el.getBoundingClientRect();
      const column = Math.max(0, Math.floor((box.left - origin.left + 1) / stride));
      // Oben steht immer etwas Rand, darum zählt der Anfang einer Spalte als null.
      const down = Math.max(0, (box.top - origin.top - 8 - settings.fontSize * 3) / size.h);
      return { pageId: el.dataset.pageStart!, start: (column + down) / columns };
    });
    markers.current = starts.map((m, i) => ({ ...m, end: starts[i + 1]?.start ?? total }));
    const wanted = target.current ?? position.current;
    let next = 0;
    if (wanted === 'end') next = total - 1;
    else if (wanted !== 'start') {
      const mark = markers.current.find((m) => m.pageId === wanted.pageId);
      if (mark) next = Math.floor(mark.start + wanted.fraction * (mark.end - mark.start) + NEARLY);
    }
    next = Math.min(total - 1, Math.max(0, next));
    setScreens(total);
    setScreen(next);
    const found = locate(next);
    // Die genaue Stelle bleibt erhalten, auch wenn nur Schrift oder Fenstergrösse ändern.
    if (found && target.current) remember(typeof wanted === 'object' ? wanted : found);
    target.current = null;
  }, [chunkIndex, chunks, size, scrolling, settings.fontId, settings.fontSize, settings.lineHeight, settings.justify, layoutTick, stride, pad, columns, locate, remember]);

  const jump = useCallback((id: string) => {
    target.current = { pageId: id, fraction: 0 };
    setPanel(null);
    if (scrolling) {
      scroller.current?.querySelector(`[data-page-start="${id}"]`)?.scrollIntoView({ block: 'start' });
      target.current = null;
      remember({ pageId: id, fraction: 0 });
      return;
    }
    setChunkIndex(chunkOf(id));
    setLayoutTick((t) => t + 1);
  }, [chunkOf, remember, scrolling]);

  /* ---------- Blättern ---------- */

  const finishBook = useCallback(() => {
    const complete = !book.totalPages || pages.length >= book.totalPages;
    markers.current.forEach((m) => { if (m.end > screen) pendingRead.current.add(m.pageId); });
    pendingRead.current.add(position.current.pageId);
    flush(complete);
    toast(complete ? 'Buch gelesen' : `Ende der erfassten Seiten. ${book.totalPages! - pages.length} Seiten fehlen noch.`);
  }, [book.totalPages, flush, pages.length, screen, toast]);

  const canTurn = useCallback((dir: 1 | -1) => (dir === 1 ? screen < screens - 1 || safeChunk < chunks.length - 1 : screen > 0 || safeChunk > 0), [chunks.length, safeChunk, screen, screens]);

  const commit = useCallback((dir: 1 | -1) => {
    if (dir === 1) {
      const passed = markers.current.filter((m) => m.end > screen + NEARLY && m.end <= screen + 1 + NEARLY).map((m) => m.pageId);
      if (screen < screens - 1) {
        const at = locate(screen + 1);
        setScreen(screen + 1);
        if (at) remember(at, passed);
      } else {
        passed.forEach((id) => pendingRead.current.add(id));
        countRead(passed.length);
        target.current = 'start';
        setChunkIndex(safeChunk + 1);
      }
    } else if (screen > 0) {
      const at = locate(screen - 1);
      setScreen(screen - 1);
      if (at) remember(at);
    } else {
      target.current = 'end';
      setChunkIndex(safeChunk - 1);
    }
  }, [countRead, locate, remember, safeChunk, screen, screens]);

  const effect = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'none' : columns === 2 && settings.pageTurn === 'curl' ? 'slide' : settings.pageTurn;

  /**
   * Umblättern als Papierblatt: Eine Kopie der Seite liegt über dem Text und klappt um den
   * linken Rand. Beim Ziehen folgt sie dem Finger.
   */
  const beginTurn = useCallback((dir: 1 | -1) => {
    const view = viewport.current;
    const content = inner.current;
    if (!view || !content || !canTurn(dir)) return null;
    const crossing = dir === 1 ? screen === screens - 1 : screen === 0;
    if (effect === 'none' || (crossing && dir === -1)) return { move: () => undefined, end: (go: boolean) => { if (go) commit(dir); } };

    turning.current = true;
    const sheet = document.createElement('div');
    sheet.setAttribute('aria-hidden', 'true');
    sheet.className = 'pointer-events-none absolute inset-0 overflow-hidden';
    Object.assign(sheet.style, { background: 'var(--page)', transformOrigin: 'left center', backfaceVisibility: 'hidden', willChange: 'transform', zIndex: '5' });
    const copy = content.cloneNode(true) as HTMLElement;
    copy.style.transform = `translateX(${-(dir === 1 ? screen : screen - 1) * size.w}px)`;
    copy.querySelectorAll('[data-page-start]').forEach((n) => n.removeAttribute('data-page-start'));
    const shade = document.createElement('div');
    Object.assign(shade.style, { position: 'absolute', inset: '0', background: 'linear-gradient(90deg, transparent 55%, rgb(0 0 0 / 0.28))', opacity: '0' });
    sheet.append(copy, shade);
    view.append(sheet);
    // Vorwärts liegt die neue Seite schon darunter, während die alte wegklappt.
    if (dir === 1 && !crossing) content.style.transform = `translateX(${-(screen + 1) * size.w}px)`;

    let shown = dir === 1 ? 0 : 1;
    const paint = (p: number) => {
      shown = p;
      if (effect === 'curl') {
        sheet.style.transform = `perspective(${size.w * 3.2}px) rotateY(${-p * 105}deg)`;
        shade.style.opacity = String(Math.sin(Math.min(1, p) * Math.PI) * 0.9);
      } else {
        sheet.style.transform = `translateX(${-p * 100}%)`;
        sheet.style.boxShadow = '0 0 24px rgb(0 0 0 / 0.25)';
      }
    };
    paint(shown);
    return {
      move: (ratio: number) => paint(dir === 1 ? Math.max(0, Math.min(1, ratio)) : Math.max(0, Math.min(1, 1 - ratio))),
      end: (accept: boolean) => {
        const goal = accept === (dir === 1) ? 1 : 0;
        const from = shown;
        const duration = 90 + 260 * Math.abs(goal - from);
        if (accept && dir === 1) commit(1);
        const started = performance.now();
        const step = (now: number) => {
          const t = Math.min(1, (now - started) / duration);
          paint(from + (goal - from) * (1 - (1 - t) ** 3));
          if (t < 1) { requestAnimationFrame(step); return; }
          if (accept && dir === -1) { content.style.transform = `translateX(${-(screen - 1) * size.w}px)`; commit(-1); }
          if (!accept) content.style.transform = `translateX(${-screen * size.w}px)`;
          sheet.remove();
          turning.current = false;
        };
        requestAnimationFrame(step);
      },
    };
  }, [canTurn, commit, effect, screen, screens, size.w]);

  const turn = useCallback((dir: 1 | -1) => {
    if (scrolling) { scroller.current?.scrollBy({ top: dir * (size.h - 60), behavior: 'smooth' }); return; }
    if (turning.current) return;
    window.getSelection()?.removeAllRanges();
    if (!canTurn(dir)) { if (dir === 1) finishBook(); return; }
    beginTurn(dir)?.end(true);
  }, [beginTurn, canTurn, finishBook, scrolling, size.h]);

  const gesture = useRef<{ x: number; y: number; at: number; turn: ReturnType<typeof beginTurn>; dir: 1 | -1; id: number; lastX: number; lastAt: number; speed: number } | null>(null);
  const hasSelection = () => !(window.getSelection()?.isCollapsed ?? true);

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 || turning.current || !e.isPrimary) return;
    gesture.current = { x: e.clientX, y: e.clientY, at: performance.now(), turn: null, dir: 1, id: e.pointerId, lastX: e.clientX, lastAt: performance.now(), speed: 0 };
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const g = gesture.current;
    if (!g || scrolling || e.pointerType === 'mouse') return;
    const dx = e.clientX - g.x;
    const now = performance.now();
    g.speed = (e.clientX - g.lastX) / Math.max(1, now - g.lastAt);
    g.lastX = e.clientX;
    g.lastAt = now;
    if (!g.turn) {
      if (hasSelection()) { gesture.current = null; return; }
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(e.clientY - g.y) * 1.2) return;
      g.dir = dx < 0 ? 1 : -1;
      g.turn = beginTurn(g.dir);
      if (!g.turn) { gesture.current = null; if (g.dir === 1) finishBook(); return; }
      viewport.current?.setPointerCapture(g.id);
    }
    g.turn.move((-dx * g.dir) / size.w);
  };
  const onPointerUp = (e: ReactPointerEvent) => {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    if (g.turn) {
      const ratio = (-(e.clientX - g.x) * g.dir) / size.w;
      g.turn.end(e.type !== 'pointercancel' && (ratio > 0.3 || -g.speed * g.dir > 0.35));
      return;
    }
    if (e.type === 'pointercancel' || performance.now() - g.at > 350 || Math.hypot(e.clientX - g.x, e.clientY - g.y) > 10) return;
    if (hasSelection() || selected) { window.getSelection()?.removeAllRanges(); setSelected(null); return; }
    const mark = (e.target as HTMLElement).closest<HTMLElement>('[data-highlight]');
    if (mark) { setActiveHighlight(mark.dataset.highlight!); return; }
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    if (!scrolling && x < 0.25) turn(-1);
    else if (!scrolling && x > 0.75) turn(1);
    else setChrome((c) => !c);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, dialog') || panel || e.ctrlKey || e.metaKey) return;
      if (['ArrowRight', 'PageDown', ' '].includes(e.key) && !(e.key === ' ' && (e.target as HTMLElement).closest('button'))) { e.preventDefault(); turn(1); }
      else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); turn(-1); }
      else if (e.key === 'Escape') go('library');
      else if (e.key.toLowerCase() === 'b') void toggleBookmark();
      else if (e.key.toLowerCase() === 'f') setPanel('search');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /* ---------- Scrollansicht ---------- */

  useLayoutEffect(() => {
    if (!scrolling || !scroller.current) return;
    const wanted = target.current ?? position.current;
    const id = typeof wanted === 'object' ? wanted.pageId : pages[0]!.id;
    scroller.current.querySelector(`[data-page-start="${id}"]`)?.scrollIntoView({ block: 'start' });
    target.current = null;
    remember({ pageId: id, fraction: 0 });
    // Nur beim Wechsel der Ansicht, nicht bei jeder Datenänderung.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrolling]);

  const scrollFrame = useRef(0);
  const lastTop = useRef(0);
  const onScroll = () => {
    if (scrollFrame.current) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      const root = scroller.current;
      if (!root) return;
      const moved = root.scrollTop - lastTop.current;
      lastTop.current = root.scrollTop;
      const top = root.getBoundingClientRect().top;
      const starts = [...root.querySelectorAll<HTMLElement>('[data-page-start]')].map((el) => ({ id: el.dataset.pageStart!, y: el.getBoundingClientRect().top - top }));
      let index = 0;
      starts.forEach((s, i) => { if (s.y <= 90) index = i; });
      const current = starts[index];
      if (!current) return;
      const passed = moved > 0 && moved < size.h * 1.5
        ? starts.filter((_, i) => { const end = starts[i + 1]?.y; return end !== undefined && end <= 90 && end > 90 - moved - 1; }).map((s) => s.id) : [];
      remember({ pageId: current.id, fraction: 0 }, passed);
      if (moved > 0 && root.scrollTop + root.clientHeight >= root.scrollHeight - 4 && !pendingRead.current.has(pages[pages.length - 1]!.id)) finishBook();
    });
  };

  /* ---------- Markieren ---------- */

  useEffect(() => {
    const onChange = () => {
      const selection = window.getSelection();
      const root = scrolling ? scroller.current : inner.current;
      if (!selection || selection.isCollapsed || !root || !selection.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer)) return;
      const segments: Selected['segments'] = [];
      for (const el of root.querySelectorAll<HTMLElement>('[data-segment]')) {
        if (!range.intersectsNode(el)) continue;
        const measure = document.createRange();
        measure.selectNodeContents(el);
        const length = el.textContent?.length ?? 0;
        let start = 0;
        let end = length;
        if (el.contains(range.startContainer)) { measure.setEnd(range.startContainer, range.startOffset); start = measure.toString().length; measure.selectNodeContents(el); }
        if (el.contains(range.endContainer)) { measure.setEnd(range.endContainer, range.endOffset); end = measure.toString().length; }
        if (end > start) segments.push({ pageId: el.dataset.segment!, blockIndex: Number(el.dataset.block), start, end, quote: (el.textContent ?? '').slice(start, end) });
      }
      setSelected(segments.length ? { segments, text: selection.toString() } : null);
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  }, [scrolling]);

  const addHighlight = (color: HighlightColor) => {
    const current = selected;
    if (!current) return;
    void run(async () => {
      for (const s of current.segments) await createRecord('highlights', { userId: user.id, bookId: book.id, color, note: '', ...s }, { undo: 'Markierung' });
      window.getSelection()?.removeAllRanges();
      setSelected(null);
    });
  };
  const toggleBookmark = () => run(async () => {
    if (bookmark) await trashRecords('bookmarks', [bookmark.id], { undo: 'Buchzeichen entfernt' });
    else await createRecord('bookmarks', { userId: user.id, bookId: book.id, pageId: page.id, note: '' }, { undo: 'Buchzeichen gesetzt' });
  }, bookmark ? 'Buchzeichen entfernt' : 'Buchzeichen gesetzt');

  const speech = useSpeech(pages, book.language, jump, fail);

  /* ---------- Darstellung ---------- */

  const chapters = useMemo(() => findChapters(pages, { title: book.title, author: book.author }), [pages, book.title, book.author]);
  const flows = useMemo(() => {
    const shown = visibleChapters(pages, chapters);
    return (scrolling ? chunks : [chunks[safeChunk]!]).map((c) => buildFlow(c, shown));
  }, [chapters, chunks, pages, safeChunk, scrolling]);
  const textStyle = {
    fontFamily: FONTS[settings.fontId].stack, fontSize: settings.fontSize, lineHeight: settings.lineHeight,
    textAlign: settings.justify ? 'justify' : 'left',
  } as const;
  const total = Math.max(book.totalPages ?? 0, pages.length);
  const left = pages.length - pageIndex - 1;

  return (
    <div className="reader fixed inset-0 z-30 flex flex-col" data-reader-theme={settings.readerTheme}>
      <h1 className="sr-only">{book.title}</h1>
      <header className={`relative z-10 shrink-0 px-2 transition-opacity ${chrome ? '' : 'pointer-events-none opacity-0'}`} style={{ paddingTop: 'env(safe-area-inset-top)' }} inert={!chrome}>
        <div className="flex h-12 items-center text-[color:var(--soft)]">
          <button type="button" onClick={() => go('library')} className="min-h-11 px-2 text-[17px]">Bibliothek</button>
          <IconButton icon={List} label="Inhalt, Buchzeichen und Markierungen" onClick={() => setPanel('contents')} />
          <span className="flex-1" />
          {speech.supported && <IconButton icon={speech.speaking ? Pause : Volume2} label={speech.speaking ? 'Vorlesen anhalten' : 'Vorlesen'} onClick={() => (speech.speaking ? speech.stop() : speech.start(page.id))} />}
          <IconButton icon={ALargeSmall} size={26} label="Schrift, Helligkeit und Darstellung" aria-expanded={panel === 'display'} onClick={() => setPanel(panel === 'display' ? null : 'display')} />
          <IconButton icon={Search} label="Im Buch suchen" onClick={() => setPanel('search')} />
          <IconButton icon={BookmarkIcon} label={bookmark ? 'Buchzeichen entfernen' : 'Buchzeichen setzen'} active={!!bookmark} aria-pressed={!!bookmark} onClick={() => void toggleBookmark()} />
        </div>
      </header>

      {scrolling ? (
        <div ref={scroller} onScroll={onScroll} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          tabIndex={0} aria-label="Buchtext" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className={`flow mx-auto max-w-2xl px-6 pb-24 ${settings.justify ? '' : 'ragged'}`} lang={book.language} style={textStyle}>
            {flows.map((items, i) => <FlowView key={i} items={items} highlights={highlights} />)}
          </div>
        </div>
      ) : (
        <div className={`relative mx-auto min-h-0 w-full max-w-[1200px] flex-1 ${size.w >= 768 ? 'paper-edge mb-2' : ''}`}>
          <div ref={viewport} className="relative h-full touch-none overflow-hidden" style={{ touchAction: 'pan-y' }}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
            onLoadCapture={() => setLayoutTick((t) => t + 1)}>
            {size.w > 0 && (
              <div ref={inner} lang={book.language} className={`flow h-full ${settings.justify ? '' : 'ragged'}`}
                style={{ ...textStyle, padding: `8px ${pad}px`, columnWidth: stride - pad * 2, columnGap: pad * 2, columnFill: 'auto', transform: `translateX(${-screen * size.w}px)` }}>
                <FlowView items={flows[0]!} highlights={highlights} />
              </div>
            )}
          </div>
        </div>
      )}

      <footer className="relative z-10 shrink-0 px-6 pt-1 text-[color:var(--soft)]" style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 0.75rem)' }}>
        <div className={chrome ? '' : 'invisible'}>
          <input type="range" min={0} max={pages.length - 1} value={pageIndex} aria-label="Position im Buch" aria-valuetext={page.label ? `Seite ${page.label}` : `Position ${pageIndex + 1}`}
            onChange={(e) => jump(pages[Number(e.target.value)]!.id)} className="h-8 w-full accent-[color:var(--soft)]" />
        </div>
        <p className="flex justify-between text-[13px] font-medium tabular-nums">
          <span>{page.label ? `${page.label} von ${total}` : 'Ohne Seitenzahl'}</span>
          <span>{left === 0 ? 'Letzte Seite' : left === 1 ? 'Noch 1 Seite' : `Noch ${left} Seiten`}</span>
        </p>
      </footer>

      {/* Eine Web-App darf die Bildschirmhelligkeit nicht ändern, darum wird die Seite abgedunkelt. */}
      <div aria-hidden className="pointer-events-none fixed inset-0 z-20 bg-black" style={{ opacity: 1 - settings.brightness }} />

      {panel === 'display' && <DisplayPanel onClose={() => setPanel(null)} />}
      {panel === 'contents' && <ContentsSheet pages={pages} chapters={chapters} bookmarks={bookmarks} highlights={highlights} currentId={page.id} onJump={jump} onClose={() => setPanel(null)} />}
      {panel === 'search' && <SearchSheet pages={pages} onJump={jump} onClose={() => setPanel(null)} />}
      {selected && <SelectionBar text={selected.text} onColor={addHighlight} onClose={() => { window.getSelection()?.removeAllRanges(); setSelected(null); }} />}
      {activeHighlight && <ActiveHighlight highlight={highlights.find((h) => h.id === activeHighlight)} onClose={() => setActiveHighlight(null)} />}
    </div>
  );
}

function ActiveHighlight({ highlight, onClose }: { highlight: Highlight | undefined; onClose: () => void }) {
  const { run } = useFeedback();
  if (!highlight) return null;
  return (
    <HighlightSheet highlight={highlight} onClose={onClose}
      onSave={(patch) => void run(() => updateRecord('highlights', highlight.id, patch, { undo: 'Markierung geändert' })).then(onClose)}
      onDelete={() => void run(() => trashRecords('highlights', [highlight.id], { undo: 'Markierung entfernt' }), 'Markierung entfernt', { undoable: true }).then(onClose)} />
  );
}

function FlowView({ items, highlights }: { items: FlowItem[]; highlights: Highlight[] }) {
  const byBlock = useMemo(() => {
    const map = new Map<string, Highlight[]>();
    for (const h of highlights) {
      const key = `${h.pageId}:${h.blockIndex}`;
      map.set(key, [...(map.get(key) ?? []), h]);
    }
    return map;
  }, [highlights]);
  const view = (item: FlowItem, first: boolean) => {
    if (item.kind === 'chapter') return <h2 key={item.key} className="chapter"><span data-page-start={item.pageId} />{item.title}</h2>;
    const { layout } = item;
    const style = layout && layoutStyle(first ? { ...layout, space: 0 } : layout, item.kind, 'segments' in item && item.segments.some((s) => s.text.includes('\n')));
    const rule = layout?.rule && !first ? ' ruled' : '';
    if (item.kind === 'image') {
      return (
        <figure key={item.key} style={{ ...style, ...(layout?.align !== 'center' && layout?.width && { textAlign: layout.align ?? 'left' }) }}>
          {item.startsPage && <span data-page-start={item.pageId} />}
          <AssetImage id={item.assetId} alt={item.alt} style={layout?.width ? { width: `${Math.max(40, layout.width * 100)}%` } : undefined} />
        </figure>
      );
    }
    const content = item.segments.map((s) => <SegmentView key={`${s.pageId}:${s.blockIndex}`} segment={s} highlights={byBlock.get(`${s.pageId}:${s.blockIndex}`)} />);
    if (item.kind === 'heading') return <h2 key={item.key} style={style} className={layout ? `laid level-${layout.level ?? 2}${rule}` : undefined}>{content}</h2>;
    const name = item.kind === 'paragraph' ? (first ? 'first' : '') : item.kind;
    return <p key={item.key} style={style} data-marker={item.kind === 'item' ? layout?.marker ?? '•' : undefined} className={`${name}${layout ? ' laid' : ''}${rule}`}>{content}</p>;
  };
  let first = true;
  return groupBoxes(items).map((group) => {
    const content = group.items.map((item, i) => { const node = view(item, first || (group.boxed && i === 0)); first = false; return node; });
    return group.boxed ? <div key={group.key} className="box">{content}</div> : content;
  });
}

/** Sucht eine Markierung nach einer Textkorrektur anhand ihres Wortlauts wieder. */
function place(h: Highlight, text: string): { start: number; end: number; id: string } | null {
  if (text.slice(h.start, h.end) === h.quote) return { start: h.start, end: h.end, id: h.id };
  const at = text.indexOf(h.quote);
  return at < 0 ? null : { start: at, end: at + h.quote.length, id: h.id };
}

function SegmentView({ segment: s, highlights }: { segment: Segment; highlights: Highlight[] | undefined }) {
  const marks = (highlights ?? []).map((h) => place(h, s.text)).filter((m) => m !== null);
  return (
    <>
      {s.joiner}
      {s.startsPage && <span data-page-start={s.pageId} />}
      <span data-segment={s.pageId} data-block={s.blockIndex}>
        {splitByMarks(s.text, marks).map((part, i, all) => {
          const offset = all.slice(0, i).reduce((n, p) => n + p.text.length, 0);
          const text = splitByStyles(part.text, offset, s.styles).map((t, k) => (t.bold || t.italic
            ? <span key={k} className={`${t.bold ? 'font-bold' : ''} ${t.italic ? 'italic' : ''}`}>{t.text}</span> : t.text));
          const h = part.id ? highlights?.find((x) => x.id === part.id) : undefined;
          return h ? <mark key={i} data-highlight={h.id} data-color={h.color} title={h.note || undefined}>{text}</mark> : <Fragment key={i}>{text}</Fragment>;
        })}
      </span>
    </>
  );
}
