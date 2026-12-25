import { continuesAcrossPages } from '../capture/reflow';
import { sameTitle } from '../capture/structure';
import type { FontId, Page } from '../domain/types';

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
  joiner: '' | ' ';
  startsPage: boolean;
}

export type FlowItem =
  | { kind: 'heading' | 'paragraph' | 'footnote'; key: string; segments: Segment[] }
  | { kind: 'image'; key: string; pageId: string; assetId: string; alt: string; startsPage: boolean };

const consecutive = (a: Page, b: Page) =>
  a.sortKey !== null && b.sortKey !== null && b.sortKey - a.sortKey === 1;

/** Fügt Seiten zu fortlaufendem Text zusammen, auch über Seitenwechsel hinweg. */
export function buildFlow(pages: Page[]): FlowItem[] {
  const items: FlowItem[] = [];
  pages.forEach((page, pageIndex) => {
    const blocks = page.blocks.length ? page.blocks : [{ kind: 'paragraph' as const, text: '' }];
    blocks.forEach((block, blockIndex) => {
      const startsPage = blockIndex === 0;
      const key = `${page.id}:${blockIndex}`;
      if (block.kind === 'image') {
        items.push({ kind: 'image', key, pageId: page.id, assetId: block.assetId, alt: block.alt, startsPage });
        return;
      }
      const previousPage = pages[pageIndex - 1];
      // Fussnoten stehen zwischen den Teilen eines Absatzes, der über die Seite hinausläuft.
      const last = items.findLast((item) => item.kind !== 'footnote');
      const tail = last && last.kind === 'paragraph' ? last.segments[last.segments.length - 1] : undefined;
      if (startsPage && block.kind === 'paragraph' && tail && previousPage && consecutive(previousPage, page)
        && last?.kind === 'paragraph' && continuesAcrossPages(tail.text, block.text)) {
        const hyphen = /\p{L}[-\u00ad\u00ac\u2010]$/u.test(tail.text.trimEnd());
        const lower = /^\s*\p{Ll}/u.test(block.text);
        if (hyphen && lower) tail.text = tail.text.trimEnd().slice(0, -1);
        last.segments.push({ pageId: page.id, blockIndex, text: block.text, joiner: hyphen ? '' : ' ', startsPage });
        return;
      }
      items.push({ kind: block.kind, key, segments: [{ pageId: page.id, blockIndex, text: block.text, joiner: '', startsPage }] });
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
      const last = previous.blocks.findLast((b) => b.kind !== 'footnote');
      const heading = first?.kind === 'heading';
      const flows = first?.kind === 'paragraph' && last?.kind === 'paragraph' && consecutive(previous, page)
        && continuesAcrossPages(last.text, first.text);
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

export interface TocEntry { pageId: string; title: string; label: string | null }
/** Überschriften und, wo sie fehlen, das erste Auftreten jedes Seitentitels. */
export function buildToc(pages: Page[], bookTitle = ''): TocEntry[] {
  const known = [bookTitle, ...pages.flatMap((p) => p.blocks.flatMap((b) => (b.kind === 'heading' ? [b.text] : [])))];
  return pages.flatMap((p) => {
    const entries: TocEntry[] = [];
    const header = p.header?.trim();
    if (header && !known.some((k) => sameTitle(k, header))) {
      known.push(header);
      entries.push({ pageId: p.id, title: header, label: p.label });
    }
    for (const b of p.blocks) if (b.kind === 'heading') entries.push({ pageId: p.id, title: b.text, label: p.label });
    return entries;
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
