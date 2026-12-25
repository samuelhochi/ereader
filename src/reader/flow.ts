import { continuesAcrossPages } from '../capture/reflow';
import { sameTitle } from '../capture/structure';
import type { CSSProperties } from 'react';
import type { FontId, Layout, Page, TextKind, TextStyle } from '../domain/types';

export const FONTS: Record<FontId, { name: string; stack: string }> = {
  iowan: { name: 'Iowan', stack: "'Iowan Old Style', 'Palatino Linotype', serif" },
  georgia: { name: 'Georgia', stack: 'Georgia, serif' },
  palatino: { name: 'Palatino', stack: "Palatino, 'Palatino Linotype', 'Book Antiqua', serif" },
  charter: { name: 'Charter', stack: "Charter, 'Bitstream Charter', Cambria, serif" },
  baskerville: { name: 'Baskerville', stack: "Baskerville, 'Baskerville Old Face', serif" },
  times: { name: 'Times New Roman', stack: "'Times New Roman', Times, serif" },
  avenir: { name: 'Avenir Next', stack: "'Avenir Next', Avenir, 'Segoe UI', sans-serif" },
  system: { name: 'San Francisco', stack: "-apple-system, system-ui, 'Segoe UI', sans-serif" },
  verdana: { name: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
  typewriter: { name: 'American Typewriter', stack: "'American Typewriter', 'Courier New', monospace" },
};

/** Textstück einer gedruckten Seite. Positionen darin entsprechen dem gespeicherten Block. */
export interface Segment {
  pageId: string;
  blockIndex: number;
  text: string;
  /** Wird vor dem Text angezeigt, gehört aber nicht zum gespeicherten Block. */
  styles?: TextStyle[];
  joiner: '' | ' ';
  startsPage: boolean;
}

export type FlowItem =
  | { kind: TextKind; key: string; segments: Segment[]; layout?: Layout }
  /** Seitentitel des gedruckten Buchs. Er erscheint nur einmal, am Anfang des Kapitels. */
  | { kind: 'chapter'; key: string; pageId: string; title: string }
  | { kind: 'image'; key: string; pageId: string; assetId: string; alt: string; startsPage: boolean; layout?: Layout };

const consecutive = (a: Page, b: Page) =>
  a.sortKey !== null && b.sortKey !== null && b.sortKey - a.sortKey === 1;

const BETWEEN = new Set(['footnote', 'image', 'caption']);
/** Letztes Textstück einer Seite, das auf der nächsten weiterlaufen kann. */
const openEnd = (page: Page) => {
  const last = page.blocks.findLast((b) => !BETWEEN.has(b.kind));
  return last && (last.kind === 'paragraph' || last.kind === 'item') ? last.text : null;
};
const flowsOver = (previous: Page | undefined, page: Page): boolean => {
  const first = page.blocks[0];
  const end = previous && consecutive(previous, page) ? openEnd(previous) : null;
  return end !== null && first?.kind === 'paragraph' && continuesAcrossPages(end, first.text);
};

/** Setzt den gemerkten Aufbau in Masse um, die mit Schrift und Bildschirm mitwachsen. */
export function layoutStyle(layout: Layout, kind: FlowItem['kind'], verse = false): CSSProperties {
  const space = layout.space ?? 0;
  const side = layout.inset && kind !== 'item' ? `${Math.min(3, layout.inset) * 0.7}em` : undefined;
  return {
    marginTop: space ? `${space}lh` : kind === 'heading' ? undefined : 0,
    ...(kind === 'heading' ? { textAlign: layout.align ?? 'left' } : layout.align && { textAlign: layout.align }),
    ...(kind === 'image' ? { marginBottom: 0 } : {}),
    ...(kind === 'paragraph' && { textIndent: layout.indent ? '1.4em' : 0 }),
    ...(kind === 'item' && layout.inset && { marginLeft: `${layout.inset * 0.8}em` }),
    ...(side && { marginLeft: side, marginRight: verse ? 0 : `${Math.min(3, layout.inset!) * 0.35}em` }),
    ...(layout.small && { fontSize: '0.9em' }),
  };
}

/** Fasst aufeinanderfolgende Teile eines Kastens zusammen. */
export function groupBoxes(items: FlowItem[]): Array<{ key: string; boxed: boolean; items: FlowItem[] }> {
  const groups: Array<{ key: string; boxed: boolean; items: FlowItem[]; id: string | null }> = [];
  for (const item of items) {
    const box = 'layout' in item ? item.layout?.box : undefined;
    const id = box === undefined ? null : `${item.key.slice(0, item.key.lastIndexOf(':'))}:${box}`;
    const last = groups[groups.length - 1];
    if (last && id !== null && last.id === id) last.items.push(item);
    else groups.push({ key: item.key, boxed: id !== null, items: [item], id });
  }
  return groups.map(({ id: _, ...group }) => group);
}

/** Fügt Seiten zu fortlaufendem Text zusammen, auch über Seitenwechsel hinweg. */
export function buildFlow(pages: Page[], chapters: ReadonlyMap<string, string> = new Map()): FlowItem[] {
  const items: FlowItem[] = [];
  pages.forEach((page, pageIndex) => {
    const blocks = page.blocks.length ? page.blocks : [{ kind: 'paragraph' as const, text: '' }];
    const chapter = chapters.get(page.id);
    if (chapter) items.push({ kind: 'chapter', key: `${page.id}:kapitel`, pageId: page.id, title: chapter });
    blocks.forEach((block, blockIndex) => {
      const startsPage = blockIndex === 0 && !chapter;
      const key = `${page.id}:${blockIndex}`;
      if (block.kind === 'image') {
        items.push({ kind: 'image', key, pageId: page.id, assetId: block.assetId, alt: block.alt, startsPage, layout: block.layout });
        return;
      }
      const previousPage = pages[pageIndex - 1];
      // Fussnoten und Bilder stehen zwischen den Teilen eines Absatzes, der über die Seite hinausläuft.
      const last = items.findLast((item) => !BETWEEN.has(item.kind));
      const tail = last && (last.kind === 'paragraph' || last.kind === 'item') ? last.segments[last.segments.length - 1] : undefined;
      if (startsPage && block.kind === 'paragraph' && tail && previousPage && consecutive(previousPage, page)
        && last && 'segments' in last && continuesAcrossPages(tail.text, block.text)) {
        const hyphen = /\p{L}[-\u00ad\u00ac\u2010]$/u.test(tail.text.trimEnd());
        const lower = /^\s*\p{Ll}/u.test(block.text);
        if (hyphen && lower) tail.text = tail.text.trimEnd().slice(0, -1);
        last.segments.push({ pageId: page.id, blockIndex, text: block.text, styles: block.styles, joiner: hyphen ? '' : ' ', startsPage });
        return;
      }
      items.push({ kind: block.kind, key, layout: block.layout, segments: [{ pageId: page.id, blockIndex, text: block.text, styles: block.styles, joiner: '', startsPage }] });
    });
  });
  return items;
}

/**
 * Teilt ein Buch in Abschnitte, damit auch lange Bücher schnell umbrechen. Getrennt wird
 * bevorzugt vor Überschriften, sonst dort, wo ein Absatz endet.
 */
export function buildChunks(pages: Page[], preferred = 6, maximum = 16): Page[][] {
  const chunks: Page[][] = [];
  let current: Page[] = [];
  for (const page of pages) {
    const previous = current[current.length - 1];
    if (previous) {
      const first = page.blocks[0];
      const heading = first?.kind === 'heading';
      const flows = flowsOver(previous, page);
      if ((heading && current.length >= preferred) || (!flows && current.length >= maximum) || current.length >= maximum * 2) {
        chunks.push(current);
        current = [];
      }
    }
    current.push(page);
  }
  if (current.length) chunks.push(current);
  return chunks;
}

const bare = (title: string) => title.replace(/^[\dIVX]+[.)]?\s+/, '').trim();
const matches = (a: string, b: string) => {
  const [x, y] = [bare(a), bare(b)];
  return sameTitle(x, y) || (Math.min(x.length, y.length) >= 8 && (x.toLowerCase().startsWith(y.toLowerCase()) || y.toLowerCase().startsWith(x.toLowerCase())));
};

/**
 * Seiten, auf denen ein neuer Seitentitel zum ersten Mal vorkommt. Titel und Autor des Buchs
 * zählen nicht, ebenso wenig Kapitel, deren Überschrift bereits im Text steht.
 */
export function findChapters(pages: Page[], book: { title: string; author: string } = { title: '', author: '' }): Map<string, string> {
  const known = [book.title, book.author, ...pages.flatMap((p) => p.blocks.flatMap((b) => (b.kind === 'heading' ? [b.text] : [])))].filter(Boolean);
  const chapters = new Map<string, string>();
  for (const page of pages) {
    const header = page.header?.trim();
    if (!header || known.some((k) => matches(k, header))) continue;
    known.push(header);
    chapters.set(page.id, header);
  }
  return chapters;
}

/** Kapitel, die als Überschrift im Text erscheinen. Ein laufender Absatz wird dafür nicht unterbrochen. */
export function visibleChapters(pages: Page[], chapters: Map<string, string>): Map<string, string> {
  return new Map([...chapters].filter(([id]) => {
    const i = pages.findIndex((p) => p.id === id);
    return i >= 0 && !flowsOver(pages[i - 1], pages[i]!);
  }));
}

export interface TocEntry { pageId: string; title: string; label: string | null; chapter: boolean; level: number }
/** Kapitel aus den Seitentiteln und die Überschriften im Text. */
export function buildToc(pages: Page[], chapters: Map<string, string> = findChapters(pages)): TocEntry[] {
  return pages.flatMap((p) => {
    const chapter = chapters.get(p.id);
    return [
      ...(chapter ? [{ pageId: p.id, title: chapter, label: p.label, chapter: true, level: 1 }] : []),
      ...p.blocks.flatMap((b) => (b.kind === 'heading' ? [{ pageId: p.id, title: b.text.replace(/\n/g, ' '), label: p.label, chapter: false, level: b.layout?.level ?? 2 }] : [])),
    ];
  });
}

export interface Mark { start: number; end: number; id: string }
/** Zerlegt einen Text in markierte und unmarkierte Abschnitte. Bei Überlappung gilt die neuere. */
export function splitByMarks(text: string, marks: Mark[]): Array<{ text: string; id: string | null }> {
  if (marks.length === 0) return [{ text, id: null }];
  const cuts = new Set([0, text.length]);
  for (const m of marks) {
    cuts.add(Math.max(0, Math.min(text.length, m.start)));
    cuts.add(Math.max(0, Math.min(text.length, m.end)));
  }
  const points = [...cuts].sort((a, b) => a - b);
  const parts: Array<{ text: string; id: string | null }> = [];
  for (let i = 1; i < points.length; i++) {
    const [from, to] = [points[i - 1]!, points[i]!];
    const owner = marks.findLast((m) => m.start <= from && m.end >= to)?.id ?? null;
    const last = parts[parts.length - 1];
    if (last && last.id === owner) last.text += text.slice(from, to);
    else parts.push({ text: text.slice(from, to), id: owner });
  }
  return parts;
}
