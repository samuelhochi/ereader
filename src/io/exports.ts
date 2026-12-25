import { splitByStyles } from '../capture/styles';
import type { Layout, TextKind, TextStyle } from '../domain/types';
import { findChapters, visibleChapters } from '../reader/flow';
import { strFromU8 } from 'fflate';
import { continuesAcrossPages, joinLines } from '../capture/reflow';
import type { BookLanguage } from '../domain/types';
import { db } from '../db/db';
import { createBook, loadPages, loadSummaries, STATUS_LABEL } from '../db/library';
import { getCurrentUserId } from '../db/session';
import { archiveName, buildArchive, logRun } from '../sync/archive';
import { formatDate, formatDateTime } from '../ui/format';

export type Cell = string | number | null;
export interface Sheet { name: string; header: string[]; rows: Cell[][] }

/**
 * Übergibt eine Datei. Auf dem iPhone öffnet sich das Teilen-Menü mit «In Dateien sichern»,
 * auf dem Computer startet der Download. Liefert false, wenn abgebrochen wurde.
 */
export async function deliver(blob: Blob, name: string): Promise<boolean> {
  const file = new File([blob], name, { type: blob.type });
  const touch = navigator.maxTouchPoints > 1 && window.matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return false;
      // Dauert das Erstellen lange, erlaubt Safari kein Teilen mehr. Dann wird geladen.
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

const day = () => formatDate(new Date().toISOString());
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Buch';

/* ---------- Tabellen ---------- */

/** Zellen, die Excel als Formel ausführen würde, werden als Text gekennzeichnet. */
export function toCsv(sheet: Sheet): string {
  const cell = (v: Cell) => {
    if (typeof v === 'number') return String(v);
    let s = v ?? '';
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\ufeff' + [sheet.header, ...sheet.rows].map((r) => r.map(cell).join(';')).join('\r\n');
}

export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\ufeff/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const separator = [';', ',', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0]!;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === separator) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (quoted) throw new Error('Die CSV-Datei ist unvollständig, ein Anführungszeichen fehlt.');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export async function sheetsToXlsx(sheets: Sheet[]): Promise<Blob> {
  const { default: write } = await import('write-excel-file/universal-single-thread');
  return write(sheets.map((s) => ({
    sheet: s.name.slice(0, 31),
    stickyRowsCount: 1,
    columns: s.header.map((h, i) => ({ width: Math.min(50, Math.max(h.length, ...s.rows.map((r) => String(r[i] ?? '').length)) + 2) })),
    data: [
      s.header.map((value) => ({ value, fontWeight: 'bold' as const })),
      ...s.rows.map((r) => r.map((value) => (value === null ? null : { value, type: typeof value === 'number' ? Number : String }))),
    ],
  })) as never).toBlob();
}

async function bookSheet(ids?: string[]): Promise<Sheet> {
  const summaries = (await loadSummaries(getCurrentUserId() ?? '')).filter((s) => !ids || ids.includes(s.book.id));
  return {
    name: 'Bücher',
    header: ['Titel', 'Autor', 'Sprache', 'Sammlung', 'Seiten', 'Erfasst', 'Gelesen', 'Status', 'Hinzugefügt'],
    rows: summaries.map((s) => [
      s.book.title, s.book.author, s.book.language === 'de' ? 'Deutsch' : 'Englisch', s.book.category,
      s.book.totalPages, s.captured, s.read, STATUS_LABEL[s.status], formatDate(s.book.createdAt),
    ]),
  };
}

export async function notesSheet(): Promise<Sheet> {
  const userId = getCurrentUserId();
  const books = new Map((await db.books.toArray()).filter((b) => !b.deletedAt).map((b) => [b.id, b.title]));
  const labels = new Map((await db.pages.toArray()).map((p) => [p.id, p.label ?? '']));
  const highlights = (await db.highlights.toArray()).filter((h) => h.userId === userId && !h.deletedAt && books.has(h.bookId));
  const marks = (await db.bookmarks.toArray()).filter((b) => b.userId === userId && !b.deletedAt && books.has(b.bookId));
  return {
    name: 'Notizen', header: ['Buch', 'Seite', 'Art', 'Text', 'Notiz', 'Datum'],
    rows: [
      ...highlights.map((h): Cell[] => [books.get(h.bookId)!, labels.get(h.pageId) ?? '', 'Markierung', h.quote, h.note, formatDate(h.createdAt)]),
      ...marks.map((b): Cell[] => [books.get(b.bookId)!, labels.get(b.pageId) ?? '', 'Buchzeichen', '', b.note, formatDate(b.createdAt)]),
    ],
  };
}

export async function exportList(format: 'csv' | 'xlsx' | 'json' | 'pdf', ids?: string[]): Promise<void> {
  const sheets = [await bookSheet(ids), ...(ids ? [] : [await notesSheet()])];
  const name = `eReader-Bücherliste-${day()}`;
  if (format === 'csv') await deliver(new Blob([toCsv(sheets[0]!)], { type: 'text/csv' }), `${name}.csv`);
  else if (format === 'xlsx') await deliver(await sheetsToXlsx(sheets), `${name}.xlsx`);
  else if (format === 'pdf') await deliver(await sheetsToPdf('Bücherliste', sheets), `${name}.pdf`);
  else {
    const objects = Object.fromEntries(sheets.map((s) => [s.name, s.rows.map((r) => Object.fromEntries(s.header.map((h, i) => [h, r[i]])))]));
    await deliver(new Blob([JSON.stringify(objects, null, 2)], { type: 'application/json' }), `${name}.json`);
  }
}

/* ---------- Bücherliste einlesen ---------- */

export interface ListImport { added: number; duplicates: number; errors: string[] }

export async function importList(file: File): Promise<ListImport> {
  if (file.size > 20 * 1024 ** 2) throw new Error('Die Datei ist zu gross für eine Bücherliste.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let rows: string[][];
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import('read-excel-file/universal-single-thread');
    rows = (await readSheet(file)).map((r) => r.map((c) => (c === null ? '' : String(c))));
  } else if (/\.json$/i.test(file.name)) {
    let parsed: unknown;
    try { parsed = JSON.parse(strFromU8(bytes)); } catch { throw new Error('Die JSON-Datei ist nicht lesbar.'); }
    const list = Array.isArray(parsed) ? parsed : (parsed as Record<string, unknown> | null)?.['Bücher'];
    if (!Array.isArray(list)) throw new Error('In der JSON-Datei fehlt die Liste «Bücher».');
    const keys = ['Titel', 'Autor', 'Sprache', 'Sammlung', 'Seiten'];
    rows = [keys, ...list.map((o: Record<string, unknown>) => keys.map((k) => String(o?.[k] ?? '')))];
  } else {
    let text = strFromU8(bytes);
    // Ältere Excel-Versionen speichern CSV nicht als UTF-8.
    if (text.includes('\ufffd')) text = new TextDecoder('windows-1252').decode(bytes);
    rows = parseCsv(text);
  }

  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const column = (...names: string[]) => header.findIndex((h) => names.includes(h));
  const at = {
    title: column('titel', 'title'), author: column('autor', 'autorin', 'author'), language: column('sprache', 'language'),
    category: column('sammlung', 'kategorie', 'category'), pages: column('seiten', 'pages'),
  };
  if (at.title < 0) throw new Error('Die Spalte «Titel» fehlt. Erwartet werden Titel, Autor, Sprache, Sammlung und Seiten.');

  const key = (t: string, a: string) => `${t.trim().toLowerCase()}|${a.trim().toLowerCase()}`;
  const known = new Set((await db.books.toArray()).filter((b) => !b.deletedAt).map((b) => key(b.title, b.author)));
  const result: ListImport = { added: 0, duplicates: 0, errors: [] };
  for (const [i, row] of rows.slice(1).entries()) {
    const get = (index: number) => (index < 0 ? '' : (row[index] ?? '').trim());
    const [title, author] = [get(at.title), get(at.author)];
    if (known.has(key(title, author))) { result.duplicates++; continue; }
    const pages = get(at.pages);
    const language: BookLanguage = /^(en|englisch|english)/i.test(get(at.language)) ? 'en' : 'de';
    try {
      await createBook({ title, author, language, category: get(at.category), totalPages: pages ? Number(pages) : null }, null);
      known.add(key(title, author));
      result.added++;
    } catch (error) {
      result.errors.push(`Zeile ${i + 2}: ${error instanceof Error ? error.message : 'ungültig'}`);
    }
  }
  return result;
}

/* ---------- PDF ---------- */

/** Die eingebauten PDF-Schriften kennen nur westeuropäische Zeichen. */
const pdfText = (s: string) => s.normalize('NFC')
  .replace(/[„“”«»]/g, (c) => ({ '„': '"', '“': '"', '”': '"' })[c] ?? c)
  .replace(/[‚‘’]/g, "'").replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\u00ad/g, '')
  .replace(/[^\u0000-\u00ff]/g, '?');

async function newPdf() {
  const { jsPDF } = await import('jspdf');
  return new jsPDF({ unit: 'mm', format: 'a4' });
}

export async function sheetsToPdf(title: string, sheets: Sheet[]): Promise<Blob> {
  const pdf = await newPdf();
  let y = 20;
  const write = (text: string, size: number, bold = false) => {
    pdf.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size);
    for (const line of pdf.splitTextToSize(pdfText(text), 178) as string[]) {
      if (y > 280) { pdf.addPage(); y = 20; }
      pdf.text(line, 16, y);
      y += size * 0.45;
    }
  };
  write(title, 18, true);
  write(`Stand ${formatDateTime(new Date().toISOString())}`, 9);
  for (const sheet of sheets) {
    y += 6;
    write(sheet.name, 13, true);
    y += 1;
    if (sheet.rows.length === 0) write('Keine Einträge', 10);
    for (const row of sheet.rows) {
      write(String(row[0] ?? ''), 10, true);
      write(sheet.header.slice(1).map((h, i) => (row[i + 1] === null || row[i + 1] === '' ? '' : `${h}: ${row[i + 1]}`)).filter(Boolean).join('  |  '), 9);
      y += 1.5;
    }
  }
  return pdf.output('blob');
}

const asDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(new Error('Ein Bild ist nicht lesbar.'));
  reader.readAsDataURL(blob);
});

export async function exportBookPdf(bookId: string): Promise<void> {
  const book = await db.books.get(bookId);
  const pages = await loadPages(bookId);
  if (!book || pages.length === 0) throw new Error('Dieses Buch hat noch keine Seiten.');
  const pdf = await newPdf();
  const [left, right, top, bottom] = [25, 185, 25, 272];
  let y = 90;
  pdf.setFont('times', 'bold').setFontSize(26);
  for (const line of pdf.splitTextToSize(pdfText(book.title), 150) as string[]) { pdf.text(line, 105, y, { align: 'center' }); y += 12; }
  pdf.setFont('times', 'normal').setFontSize(14).text(pdfText(book.author), 105, y + 6, { align: 'center' });
  pdf.addPage();
  y = top;

  const items: Array<({ kind: TextKind; text: string; styles?: TextStyle[] } | { kind: 'image'; assetId: string }) & { layout?: Layout; box?: string }> = [];
  const chapters = findChapters(pages, book);
  const shown = visibleChapters(pages, chapters);
  for (const page of pages) {
    const chapter = shown.get(page.id);
    if (chapter) items.push({ kind: 'heading', text: chapter, layout: { level: 1, space: 1 } });
    page.blocks.forEach((b, i) => {
      const last = items.findLast((item) => item.kind !== 'footnote' && item.kind !== 'image' && item.kind !== 'caption');
      if (i === 0 && !chapter && b.kind === 'paragraph' && (last?.kind === 'paragraph' || last?.kind === 'item') && continuesAcrossPages(last.text, b.text)) {
        const joined = joinLines(last.text, b.text);
        const offset = joined.length - b.text.length;
        last.styles = [...(last.styles ?? []).map((s) => ({ ...s, end: Math.min(s.end, offset) })), ...(b.styles ?? []).map((s) => ({ ...s, start: s.start + offset, end: s.end + offset }))];
        last.text = joined;
      }
      else items.push({ ...b, ...(b.layout?.box !== undefined && { box: `${page.id}:${b.layout.box}` }) });
    });
  }
  // jsPDF setzt Text ohne Unterschneidung, also muss auch ohne gemessen werden.
  const widthOf = (text: string) => (pdf.getStringUnitWidth(text, { doKerning: false }) * pdf.getFontSize()) / pdf.internal.scaleFactor;
  const LINE = 6;
  // Kasten: Der Rahmen wird gezeichnet, sobald sein Ende oder das Seitenende feststeht.
  let frame: { id: string; from: number } | null = null;
  const closeFrame = () => {
    if (frame) pdf.setLineWidth(0.2).rect(left, frame.from, right - left, y - LINE + 2 - frame.from);
    frame = null;
  };
  const turn = () => {
    const open = frame?.id;
    closeFrame();
    pdf.addPage();
    y = top;
    if (open) frame = { id: open, from: top - 5 };
  };
  for (const item of items) {
    const { layout } = item;
    if (frame && (frame as { id: string }).id !== item.box) { closeFrame(); y += LINE; }
    if (y > top) y += (layout?.space ?? 0) * LINE;
    if (item.kind === 'image') {
      const asset = await db.assets.get(item.assetId);
      if (!asset || !/jpeg|png/.test(asset.mime)) continue;
      const data = await asDataUrl(asset.blob);
      const size = pdf.getImageProperties(data);
      const wanted = layout?.width ? (right - left) * layout.width : Math.min(right - left, size.width * 0.12);
      const height = Math.min(200, (wanted * size.height) / size.width);
      const width = (height * size.width) / size.height;
      if (y - 4 + height > bottom) turn();
      const x = !layout?.width || layout.align === 'center' ? (left + right - width) / 2 : layout.align === 'right' ? right - width : left;
      pdf.addImage(data, asset.mime === 'image/png' ? 'PNG' : 'JPEG', x, y - 4, width, height);
      y += height + 4;
      continue;
    }
    const heading = item.kind === 'heading';
    const level = layout?.level ?? 2;
    const size = heading ? [20, 16, 13.5][level - 1]! : item.kind === 'footnote' ? 9 : item.kind === 'caption' ? 10 : layout?.small ? 10.5 : 12;
    const step = heading ? size * 0.47 : item.kind === 'footnote' ? 4.5 : item.kind === 'caption' ? 5 : layout?.small ? 5.2 : LINE;
    pdf.setFontSize(size);
    if (heading && !layout) y += 6;
    // Eine Überschrift soll nicht allein am Seitenende stehen.
    if (y > (heading ? bottom - 20 : bottom)) turn();
    if (item.box && !frame) { if (y > top) y += 4; frame = { id: item.box, from: y - 5 }; }
    if (layout?.rule) {
      if (item.box) { pdf.setLineWidth(0.2).line(left, y - 4, right, y - 4); y += 2; } else { pdf.setLineWidth(0.2).line(80, y - 4, 130, y - 4); y += LINE; }
    }
    const pad = item.box ? 3 : 0;
    const inset = (layout?.inset ?? 0) * 3;
    const hang = item.kind !== 'item' ? 0 : layout?.marker ? 7 : 5;
    const from = left + pad + inset + hang;
    const to = right - pad - (item.kind === 'item' ? 0 : inset);
    // Wort für Wort umbrechen, damit fett und kursiv innerhalb einer Zeile möglich sind.
    type Part = { text: string; font: string; width: number };
    const rows: Array<{ parts: Part[]; width: number }> = [{ parts: [], width: 0 }];
    const indent = layout?.indent ? 6 : 0;
    const plainFont = heading ? (layout?.level && !item.styles?.length && layout.align ? 'normal' : 'bold') : item.kind === 'caption' && !layout ? 'italic' : 'normal';
    let end = 0;
    for (const word of item.text.matchAll(/\S+/g)) {
      const parts: Part[] = splitByStyles(word[0], word.index, item.styles).map((p) => {
        const font = p.bold && p.italic ? 'bolditalic' : p.bold ? 'bold' : p.italic ? 'italic' : plainFont;
        pdf.setFont('times', font);
        const text = pdfText(p.text);
        return { text, font, width: widthOf(text) };
      });
      const width = parts.reduce((s, p) => s + p.width, 0);
      const gap = widthOf(' ');
      let row = rows[rows.length - 1]!;
      const limit = to - from - (rows.length === 1 ? indent : 0);
      if (row.parts.length && (item.text.slice(end, word.index).includes('\n') || row.width + gap + width > limit)) rows.push(row = { parts: [], width: 0 });
      if (row.parts.length) { row.parts.push({ text: '', font: '', width: gap }); row.width += gap; }
      row.parts.push(...parts);
      row.width += width;
      end = word.index + word[0].length;
    }
    rows.forEach((row, i) => {
      if (y > bottom) turn();
      if (i === 0 && item.kind === 'item') {
        if (layout?.marker) pdf.setFont('times', 'normal').text(pdfText(layout.marker), from - hang + 0.5, y);
        else pdf.circle(from - hang + 1.5, y - 1.3, 0.7, 'F');
      }
      const align = layout?.align ?? (item.kind === 'caption' && !layout ? 'center' : undefined);
      let x = align === 'center' ? (from + to - row.width) / 2 : align === 'right' ? to - row.width : from + (i === 0 ? indent : 0);
      for (const p of row.parts) {
        if (p.text) pdf.setFont('times', p.font).text(p.text, x, y);
        x += p.width;
      }
      y += step;
    });
    // Seiten ohne gemerkten Aufbau behalten die bisherigen Abstände.
    if (heading) y += 1.5;
    if (!layout) y += heading ? 1.5 : 2;
    else if (item.kind === 'footnote' || item.kind === 'caption') y += 2;
  }
  closeFrame();
  await deliver(pdf.output('blob'), `${safeName(book.title)}.pdf`);
}

/* ---------- ZIP ---------- */

export async function exportBooksZip(ids: string[]): Promise<void> {
  const name = archiveName('Buch');
  if (await deliver(await buildArchive(ids), name)) await logRun('export', name, { added: ids.length });
}
