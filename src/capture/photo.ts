import type { BookLanguage, Capture, Layout, TextKind, TextStyle } from '../domain/types';
import { recognizeLines, recognizeStrip } from './ocr';
import { median, type OcrLine } from './ocrTypes';
import { findPictures, findSurroundings, whitenBoxes, whitenSurroundings } from './paper';
import type { PageNumberResult } from './pageNumber';
import { dropOutside, findUnread, mergePasses, outerRows, replaceNumber } from './passes';
import {
  denoise, dropNoise, estimateSkew, findColumns, findGutter, findIllustrations, findPageBounds, hasRule, normalizeLight,
  shrink, toGray, toneMap, type Box, type Gray,
} from './pixels';
import { markBullets, markStyles, trimMargin } from './lettering';
import { reflow, tidyText } from './reflow';
import {
  measureBend, measureBlur, measurePitch, resampleColor, resampleGray, sharpen, textOnly, type Mapping,
} from './straighten';
import { analyzeStructure, type StructureHints } from './structure';
import { readStyles } from './styles';

/** Längste Kante eines Fotos. Mehr braucht die Texterkennung nicht, und Safari begrenzt den Speicher. */
const MAX_EDGE = 3600;
/** Zeilenabstand, bei dem Buchschrift am besten gelesen wird. */
const PITCH = 58;
/** Breite, in der Zeilen, Wölbung und Abbildungen gesucht werden. */
const OVERVIEW = 800;
/** Ab dieser Kantenbreite im Verhältnis zum Zeilenabstand sind Buchstaben nicht mehr unterscheidbar. */
export const BLUR_LIMIT = 0.2;

/** So regelmässig müssen sich Zeilen wiederholen, damit ein Foto als Textseite gilt. */
const TEXT_RHYTHM = 0.12;

export class BlurryPhotoError extends Error {
  constructor() { super('Dieses Foto ist zu unscharf zum Lesen. Bitte fotografiere die Seite nochmals.'); }
}

type Canvas = HTMLCanvasElement;

export type RecognizedBlock =
  | { kind: TextKind; text: string; styles?: TextStyle[]; layout?: Layout }
  | { kind: 'image'; blob: Blob; alt: string; layout?: Layout };

export interface RecognizedPage {
  number: PageNumberResult | null;
  header: string | null;
  blocks: RecognizedBlock[];
  confidence: number;
}

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Das Bild konnte nicht verarbeitet werden.');
  return { canvas, context };
}

/** Safari gibt Zeichenflächen erst frei, wenn ihre Grösse null ist. */
function release(canvas: Canvas) {
  canvas.width = canvas.height = 0;
}

export function canvasToBlob(canvas: Canvas, type = 'image/jpeg', quality = 0.85): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Das Bild konnte nicht gespeichert werden.'))), type, quality));
}

async function loadCanvas(blob: Blob, maxEdge: number): Promise<Canvas> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Diese Datei ist kein lesbares Bild.');
  }
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const { canvas, context } = makeCanvas(bitmap.width * scale, bitmap.height * scale);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

/** Verkleinert ein Foto, etwa für Buchcover, Profilbild oder das aufbewahrte Original. */
export async function resizePhoto(blob: Blob, maxEdge: number, quality = 0.85): Promise<Blob> {
  const canvas = await loadCanvas(blob, maxEdge);
  const result = await canvasToBlob(canvas, 'image/jpeg', quality);
  release(canvas);
  return result;
}

function readGray(canvas: Canvas): Gray {
  const { width, height } = canvas;
  return toGray(canvas.getContext('2d')!.getImageData(0, 0, width, height).data, width, height);
}

function crop(source: Canvas, box: Box): Canvas {
  const { canvas, context } = makeCanvas(box.x1 - box.x0, box.y1 - box.y0);
  context.drawImage(source, -Math.round(box.x0), -Math.round(box.y0));
  return canvas;
}

function rotate(source: Canvas, degrees: number, paper: number): Canvas {
  const { canvas, context } = makeCanvas(source.width, source.height);
  context.fillStyle = `rgb(${paper} ${paper} ${paper})`;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((degrees * Math.PI) / 180);
  context.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
}

function grayToCanvas(gray: Gray): Canvas {
  const { canvas, context } = makeCanvas(gray.width, gray.height);
  const image = context.createImageData(gray.width, gray.height);
  for (let i = 0, j = 0; i < gray.data.length; i++, j += 4) {
    image.data[j] = image.data[j + 1] = image.data[j + 2] = gray.data[i]!;
    image.data[j + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

/** Ausschnitt mit einer Zeile, vergrössert und mit weissem Rand. */
async function cutStrip(source: Canvas, box: Box, zoom: number): Promise<Blob> {
  const pad = 24;
  const [w, h] = [box.x1 - box.x0, box.y1 - box.y0];
  const { canvas, context } = makeCanvas(w * zoom + pad * 2, h * zoom + pad * 2);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, box.x0, box.y0, w, h, pad, pad, w * zoom, h * zoom);
  const blob = await canvasToBlob(canvas, 'image/png');
  release(canvas);
  return blob;
}

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const overviewFactor = (width: number) => Math.max(1, Math.round(width / OVERVIEW));

/** Verkleinerte Seite, auf der nur noch Textzeilen zu sehen sind, ohne Tisch und Abbildungen. */
function textOverview(page: Canvas, factor: number): { small: Gray; paper: number; pictures: Box[] } {
  const { width, height } = page;
  const rgba = page.getContext('2d')!.getImageData(0, 0, width, height).data;
  const raw = shrink(toGray(rgba, width, height), factor);
  const around = findSurroundings(rgba, width, height);
  const light = whitenSurroundings(normalizeLight(raw), around, factor);
  const pictures = findPictures(whitenSurroundings(toneMap(raw), around, factor));
  return { pictures, small: textOnly(whitenBoxes(light, pictures, raw.height / 150)), paper: [...raw.data].sort((a, b) => a - b)[Math.floor(raw.data.length * 0.6)]! };
}

/** Schneidet die Buchseite aus, richtet sie grob gerade und trennt Doppelseiten und Nachbarseiten ab. */
function preparePages(photo: Canvas, layout: Capture['layout']): Canvas[] {
  const boundsFactor = Math.max(1, Math.floor(photo.width / 500));
  const bounds = findPageBounds(shrink(readGray(photo), boundsFactor));
  let page = photo;
  if (bounds) {
    page = crop(photo, { x0: bounds.x0 * boundsFactor, y0: bounds.y0 * boundsFactor, x1: bounds.x1 * boundsFactor, y1: bounds.y1 * boundsFactor });
    release(photo);
  }
  const factor = overviewFactor(page.width);
  let { small, paper, pictures } = textOverview(page, factor);
  const angle = estimateSkew(small);
  if (Math.abs(angle) >= 0.3) {
    const straight = rotate(page, -angle, paper);
    release(page);
    page = straight;
    ({ small, paper, pictures } = textOverview(page, factor));
  }

  const pitch = measurePitch(small);
  const columns = pitch ? findColumns(small, pitch.value) : [];
  // Eine Abbildung kann über den Text hinausragen und gehört trotzdem zu dessen Spalte.
  for (const c of columns) for (const p of pictures) {
    if (Math.min(c.x1, p.x1) - Math.max(c.x0, p.x0) < (p.x1 - p.x0) * 0.6) continue;
    c.x0 = Math.min(c.x0, p.x0);
    c.x1 = Math.max(c.x1, p.x1);
  }
  const widest = Math.max(0, ...columns.map((c) => c.x1 - c.x0));
  // Zwei ähnlich breite Textspalten nebeneinander sind eine Doppelseite, ausser im Hochformat.
  const wide = columns.filter((c) => c.x1 - c.x0 > widest * 0.6);
  let cuts: Array<[number, number]> = [[0, small.width]];
  const between = (i: number, j: number) => (columns[i]!.x1 + columns[j]!.x0) / 2;
  const spread = layout === 'double' || (layout === 'auto' && page.width > page.height * 1.1);
  if (spread && wide.length === 2) {
    const [l, r] = wide.map((c) => columns.indexOf(c)) as [number, number];
    const middle = (columns[l]!.x1 + columns[r]!.x0) / 2;
    cuts = [[l > 0 ? between(l - 1, l) : 0, middle], [middle, r < columns.length - 1 ? between(r, r + 1) : small.width]];
  } else if (spread) {
    const gutter = findGutter(small) ?? (layout === 'double' ? small.width / 2 : null);
    if (gutter !== null) cuts = [[0, gutter], [gutter, small.width]];
  } else if (wide.length === 1) {
    // Angeschnittene Nachbarseite: schmaler Text, der bis an den Bildrand reicht.
    const main = columns.indexOf(wide[0]!);
    const left = main > 0 && columns[0]!.x0 < small.width * 0.05 ? between(main - 1, main) : 0;
    const right = main < columns.length - 1 && columns[columns.length - 1]!.x1 > small.width * 0.95 ? between(main, main + 1) : small.width;
    cuts = [[left, right]];
  }
  if (cuts.length === 1 && cuts[0]![0] === 0 && cuts[0]![1] === small.width) return [page];
  const parts = cuts.map(([from, to]) => crop(page, { x0: from * factor, y0: 0, x1: to * factor, y1: page.height }));
  release(page);
  return parts;
}

const reliability = (lines: OcrLine[]) => {
  const characters = lines.reduce((s, l) => s + l.text.length, 0);
  return characters ? lines.reduce((s, l) => s + l.confidence * l.text.length, 0) / characters : 0;
};

async function recognizeOne(input: Canvas, language: BookLanguage, hints: StructureHints, force: boolean, knownPitch?: number): Promise<RecognizedPage> {
  const { width, height } = input;
  const pixels = { data: input.getContext('2d')!.getImageData(0, 0, width, height).data, width, height };
  const gray = denoise(toGray(pixels.data, width, height));
  const factor = overviewFactor(width);
  const rough = shrink(gray, factor);
  const around = findSurroundings(pixels.data, width, height);
  const light = whitenSurroundings(normalizeLight(rough), around, factor);
  const pictures = findPictures(whitenSurroundings(toneMap(rough), around, factor));
  const lettering = whitenBoxes(light, pictures, rough.height / 150);
  const angle = estimateSkew(textOnly(lettering), 4);
  const upright: Mapping = { width: rough.width, height: rough.height, step: 1, angle, bend: null };
  const overview = textOnly(resampleGray(lettering, upright));
  await pause();

  // Zeilen über die Wölbung verfolgen und die Seite glätten.
  const rhythm = measurePitch(overview);
  const pitch = knownPitch ?? (rhythm && rhythm.strength >= TEXT_RHYTHM ? rhythm.value : null);
  const bend = pitch ? measureBend(overview, pitch) : null;
  await pause();
  const scale = pitch ? Math.min(2.6, Math.max(0.5, PITCH / (pitch * factor))) : 1;
  const map: Mapping = { width: Math.round(width * scale), height: Math.round(height * scale), step: 1 / scale, angle, bend };
  const clean = resampleGray(whitenSurroundings(normalizeLight(gray), around), map);
  await pause();
  const blur = measureBlur(clean, PITCH);
  if (!force && pitch && blur !== null && blur > BLUR_LIMIT) throw new BlurryPhotoError();

  const tone = toneMap(resampleGray(rough, { ...upright, bend }));
  const ratio = clean.width / tone.width;
  const enlarge = (b: Box) => ({
    x0: Math.max(0, b.x0 * ratio - 3), y0: Math.max(0, b.y0 * ratio - 3),
    x1: Math.min(clean.width, b.x1 * ratio + 3), y1: Math.min(clean.height, b.y1 * ratio + 3),
  });
  const framed: Box[] = [];
  let regions = (pitch ? findIllustrations(tone, pitch, framed) : []).map(enlarge);
  const frames = framed.map(enlarge).sort((a, b) => a.y0 - b.y0);

  // Erster Durchgang mit der ganzen Seite. Wo sicherer Text steht, ist keine Abbildung.
  const page = grayToCanvas(clean);
  const first = await recognizeLines(await canvasToBlob(page, 'image/png'), language);
  if (!knownPitch) {
    // Seiten mit Titeln, Zitaten und Listen haben keinen gleichmässigen Rhythmus. Dann zählt der gelesene Zeilenabstand.
    const rows = first.filter((l) => l.confidence > 70 && l.text.length > 12).sort((p, q) => p.y0 - q.y0);
    const gap = median(rows.slice(1).map((l, i) => l.y0 - rows[i]!.y0).filter((d, i) => d > (rows[i]!.y1 - rows[i]!.y0) * 0.9));
    if (rows.length >= 6 && gap > 0 && (!pitch || gap < PITCH * 0.75 || gap > PITCH * 1.4)) {
      release(page);
      return recognizeOne(input, language, hints, force, gap / scale / factor);
    }
  }
  regions = regions.filter((r) => {
    const inside = first.filter((l) => l.confidence > 70 && l.text.length > 12 && (l.y0 + l.y1) / 2 > r.y0 && (l.y0 + l.y1) / 2 < r.y1 && l.x0 < r.x1 && l.x1 > r.x0);
    return inside.reduce((s, l) => s + l.y1 - l.y0, 0) < (r.y1 - r.y0) * 0.3;
  });

  // Zweiter Durchgang mit geschärften Buchstaben und ausgeblendeten Abbildungen.
  const crisp = grayToCanvas(sharpen(clean, PITCH * Math.max(0.05, Math.min(0.14, (blur ?? 0.1) * 0.6)), 1.6));
  for (const canvas of [page, crisp]) {
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff';
    for (const r of regions) context.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
  }
  const second = await recognizeLines(await canvasToBlob(crisp, 'image/png'), language, regions.length ? 'auto' : 'block');
  let lines = mergePasses(dropNoise(first, regions), dropNoise(second, regions));

  // Unsichere Zeilen einzeln und vergrössert nochmals lesen.
  const reread = async (box: Box, short: boolean) => {
    const area = { x0: Math.max(0, box.x0 - 12), x1: Math.min(clean.width, box.x1 + 12), y0: Math.max(0, box.y0 - 7), y1: Math.min(clean.height, box.y1 + 7) };
    let best = { text: '', confidence: 0 };
    for (const [source, zoom] of [[crisp, 1], [page, 1.5]] as const) {
      const found = await recognizeStrip(await cutStrip(source, area, zoom), language, !short ? 'line' : box.x1 - box.x0 > PITCH * 0.5 ? 'word' : 'character');
      if (found.confidence > best.confidence) best = found;
      if (best.confidence >= 90) break;
    }
    return best;
  };
  const search = Math.max(1, Math.round(PITCH / 24));
  const small = shrink(clean, search);
  const doubtful = lines.filter((l) => l.confidence < 84).sort((a, b) => a.confidence - b.confidence).slice(0, 24);
  for (const line of doubtful) {
    const found = await reread(line, line.text.length < 6);
    if (found.confidence > line.confidence && found.text.length >= line.text.length * 0.6) Object.assign(line, found, { words: line.words?.length === found.text.trim().split(/\s+/).length ? line.words : undefined });
  }
  // Übergangene Stellen nachholen: ganze Zeilen und frei stehende Seitenzahlen.
  const scaled = <T extends Box>(b: T, by: number): T => ({ ...b, x0: b.x0 * by, y0: b.y0 * by, x1: b.x1 * by, y1: b.y1 * by });
  for (const mark of findUnread(small, lines.map((l) => scaled(l, 1 / search)), regions.map((r) => scaled(r, 1 / search)), PITCH / search)) {
    const box = scaled(mark, search);
    const short = box.x1 - box.x0 < PITCH * 3;
    const found = await reread(box, short);
    if (found.confidence >= (/^\W*\d{1,4}\W*$/.test(found.text) ? 72 : short ? 80 : 60) && /[\p{L}\d]/u.test(found.text)) lines.push({ ...box, ...found });
  }
  // Die Seitenzahl entscheidet über die Reihenfolge, darum wird sie für sich allein nochmals gelesen.
  for (const row of outerRows(lines, PITCH)) {
    const whole = { ...row, x0: 0, x1: clean.width };
    const groups = findUnread(small, [], regions.map((r) => scaled(r, 1 / search)), PITCH / search, scaled(whole, 1 / search)).map((g) => scaled(g, search));
    const ends = groups.sort((a, b) => a.x0 - b.x0).filter((g, i) => (i === 0 || i === groups.length - 1) && g.x1 - g.x0 < PITCH * 2.2);
    for (const end of ends) {
      const found = await reread(end, true);
      const digits = found.text.replace(/\W/g, '');
      if (/^\d{1,4}$/.test(digits) && found.confidence >= 60) replaceNumber(lines, end, digits, found.confidence);
    }
  }
  release(page);
  release(crisp);
  lines = dropOutside(dropNoise(lines, regions), PITCH);
  // Schatten am Falz oder an der Seitenkante ragen aus dem Satzspiegel und berühren die Umgebung.
  const wide = lines.filter((l) => l.text.length > 20);
  if (wide.length >= 3) {
    const [from, to] = [Math.min(...wide.map((l) => l.x0)), Math.max(...wide.map((l) => l.x1))];
    const reach = around.tile * 2;
    const atRim = (r: Box) => {
      for (let y = r.y0 * map.step - reach; y <= r.y1 * map.step + reach; y += around.tile) for (let x = r.x0 * map.step - reach; x <= r.x1 * map.step + reach; x += around.tile) {
        const [tx, ty] = [Math.floor(x / around.tile), Math.floor(y / around.tile)];
        if (tx < 0 || ty < 0 || tx >= around.cols || ty >= around.rows || around.outside[ty * around.cols + tx]) return true;
      }
      return false;
    };
    regions = regions.filter((r) => Math.min(r.x1, to) - Math.max(r.x0, from) > (r.x1 - r.x0) * 0.6 || !atRim(r));
  }
  trimMargin(lines, PITCH);
  markBullets(clean, lines, PITCH);
  markStyles(clean, lines);

  const structure = analyzeStructure(lines, PITCH, hints);
  const { header, number, footnotes } = structure;
  const confidence = reliability(structure.body);
  // Ein paar unsichere Zeichen sind kein Text, sondern Muster in einem Bild.
  const signs = structure.body.reduce((s, l) => s + (l.text.match(/[\p{L}\d]/gu)?.length ?? 0), 0);
  const readable = signs >= 2 && (confidence >= 62 || structure.body.reduce((s, l) => s + l.text.length, 0) >= 15);
  const body = readable ? structure.body : [];
  if (!force && body.length > 0 && regions.length === 0 && confidence < 62) throw new BlurryPhotoError();

  // Linien zwischen den Zeilen, etwa unter dem Titel eines Kastens oder zwischen Abschnitten.
  const [textLeft, textRight] = [median(body.map((l) => l.x0)), median(body.map((l) => l.x1))];
  const frameOf = (l: OcrLine) => frames.findIndex((f) => middleOf(l) > f.y0 && middleOf(l) < f.y1);
  body.forEach((line, i) => {
    const above = body[i - 1];
    if (!above || frameOf(above) !== frameOf(line) || regions.some((r) => r.y1 > above.y0 && r.y0 < line.y1)) return;
    const frame = frames[frameOf(line)];
    const strip = { x0: frame ? frame.x0 + PITCH * 0.3 : textLeft, x1: frame ? frame.x1 - PITCH * 0.3 : textRight, y0: above.y1 + 1, y1: line.y0 - 1 };
    if (hasRule(clean, strip, frame ? 0.7 : 0.2)) line.ruled = true;
  });
  const placed: Array<{ y: number; block: RecognizedBlock }> = reflow(body, regions, frames).map(({ y, kind, text, layout }) => {
    const styled = readStyles(tidyText(text));
    return { y, block: { kind, text: styled.text, ...(styled.styles.length > 0 && { styles: styled.styles }), layout } };
  });
  for (const region of regions) {
    const cut = resampleColor(pixels, map, region);
    const { canvas, context } = makeCanvas(cut.width, cut.height);
    context.putImageData(new ImageData(cut.data, cut.width, cut.height), 0, 0);
    placed.push({ y: region.y0, block: { kind: 'image', blob: await canvasToBlob(canvas), alt: 'Abbildung aus dem Buch', layout: imageLayout(region, body, PITCH) } });
    release(canvas);
  }
  if (force && placed.length === 0 && footnotes.length === 0) {
    // Ausdrücklich übernommen, obwohl kein Text da ist: Die ganze Seite ist ein Bild.
    placed.push({ y: 0, block: { kind: 'image', blob: await canvasToBlob(crop(input, { x0: 0, y0: 0, x1: width, y1: height })), alt: 'Bildseite aus dem Buch' } });
  }
  release(input);
  placed.sort((a, b) => a.y - b.y);
  const blocks = [...placed.map((p) => p.block), ...footnotes.map((text) => ({ kind: 'footnote' as const, text: tidyText(text) }))];
  return { number, header: header && tidyText(header), blocks, confidence: Math.round(confidence) };
}

/**
 * Schnelle Prüfung gleich nach der Aufnahme. `null` heisst, dass kein Text zu messen war,
 * etwa bei einer Bildseite.
 */
export async function isBlurry(blob: Blob): Promise<boolean | null> {
  const canvas = await loadCanvas(blob, 2600);
  const gray = denoise(readGray(canvas));
  const factor = overviewFactor(gray.width);
  const { small } = textOverview(canvas, factor);
  release(canvas);
  const angle = estimateSkew(small);
  const pitch = measurePitch(resampleGray(small, { width: small.width, height: small.height, step: 1, angle, bend: null }));
  if (!pitch || pitch.strength < TEXT_RHYTHM) return null;
  const blur = measureBlur(normalizeLight(gray), pitch.value * factor);
  return blur === null ? null : blur > BLUR_LIMIT;
}

const middleOf = (l: Box) => (l.y0 + l.y1) / 2;

/** Breite und Lage einer Abbildung im Verhältnis zum Satzspiegel. */
function imageLayout(region: Box, body: OcrLine[], pitch: number): Layout {
  const wide = body.filter((l) => l.text.length > 25);
  if (wide.length < 2) return {};
  const [left, right] = [median(wide.map((l) => l.x0)), Math.max(median(wide.map((l) => l.x1)), median(wide.map((l) => l.x0)) + 1)];
  const width = Math.min(1, Math.max(0.2, Math.round(((region.x1 - region.x0) / (right - left)) * 20) / 20));
  const [before, after] = [region.x0 - left, right - region.x1];
  const above = body.filter((l) => l.y1 < region.y0 + pitch * 0.3).at(-1);
  const space = above ? Math.min(2, Math.max(0.5, Math.round(((region.y0 - above.y1) / pitch) * 2) / 2)) : 0;
  return { width: width > 0.9 ? 1 : width, ...(space && { space }), ...(width <= 0.9 && (Math.abs(before - after) < (right - left) * 0.12 ? { align: 'center' as const } : after < before ? { align: 'right' as const } : {})) };
}

/** `force` liest auch Fotos, die als zu unscharf gelten. */
export async function recognizePhoto(
  blob: Blob, layout: Capture['layout'], language: BookLanguage, hints: StructureHints, force = false,
): Promise<RecognizedPage[]> {
  const pages = preparePages(await loadCanvas(blob, MAX_EDGE), layout);
  const results: RecognizedPage[] = [];
  let previous = hints.previous ?? null;
  for (const page of pages) {
    const result = await recognizeOne(page, language, { ...hints, previous }, force);
    previous = result.number?.sortKey ?? previous;
    results.push(result);
  }
  return completeSpread(results);
}

/** Auf einer Doppelseite folgt rechts immer auf links. Eine lesbare Zahl genügt für beide. */
export function completeSpread(pages: RecognizedPage[]): RecognizedPage[] {
  const [left, right] = pages;
  if (!left || !right) return pages;
  const derive = (value: number): PageNumberResult => ({ label: String(value), sortKey: value, certainty: 0.7, lineIndex: -1 });
  if (!left.number && right.number && right.number.sortKey > 1) return [{ ...left, number: derive(right.number.sortKey - 1) }, right];
  if (left.number && !right.number && left.number.sortKey > 0) return [left, { ...right, number: derive(left.number.sortKey + 1) }];
  return pages;
}
