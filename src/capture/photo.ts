import type { BookLanguage, Capture } from '../domain/types';
import { recognizeLines, recognizeStrip } from './ocr';
import type { OcrLine } from './ocrTypes';
import { detectPageNumber, type PageNumberHints, type PageNumberResult } from './pageNumber';
import {
  dropNoise, estimateSkew, findGutter, findIllustrations, findMarginMarks, findPageBounds, normalizeLight,
  shrink, toGray, type Box, type Gray,
} from './pixels';
import { reflow } from './reflow';

/** Längste Kante für die Texterkennung. Entspricht bei Buchseiten rund 300 dpi. */
const MAX_EDGE = 2600;

type Canvas = HTMLCanvasElement;

export type RecognizedBlock =
  | { kind: 'heading' | 'paragraph'; text: string }
  | { kind: 'image'; blob: Blob; alt: string };

export interface RecognizedPage {
  number: PageNumberResult | null;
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

function rotate(source: Canvas, degrees: number): Canvas {
  const { canvas, context } = makeCanvas(source.width, source.height);
  context.fillStyle = '#fff';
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

/** Ausschnitt auf gut lesbare Zeichenhöhe gebracht, mit weissem Rand. */
async function enlarge(source: Canvas, box: Box): Promise<Blob> {
  const height = box.y1 - box.y0;
  const scale = Math.min(4, Math.max(1, 48 / height));
  const pad = 30;
  const { canvas, context } = makeCanvas((box.x1 - box.x0) * scale + pad * 2, height * scale + pad * 2);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, box.x0, box.y0, box.x1 - box.x0, height, pad, pad, (box.x1 - box.x0) * scale, height * scale);
  const blob = await canvasToBlob(canvas, 'image/png');
  release(canvas);
  return blob;
}

const shrinkFactor = (c: Canvas) => Math.max(1, Math.floor(c.width / 500));
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Zuschneiden und, falls nötig, Doppelseite trennen. */
function preparePages(photo: Canvas, layout: Capture['layout']): Canvas[] {
  const factor = shrinkFactor(photo);
  const small = shrink(readGray(photo), factor);
  const bounds = findPageBounds(small);
  const page = bounds
    ? crop(photo, { x0: bounds.x0 * factor, y0: bounds.y0 * factor, x1: bounds.x1 * factor, y1: bounds.y1 * factor })
    : photo;
  if (page !== photo) release(photo);
  if (layout === 'single' || (layout === 'auto' && page.width < page.height * 1.15)) return [page];

  const pageFactor = shrinkFactor(page);
  const gutter = findGutter(normalizeLight(shrink(readGray(page), pageFactor)));
  if (gutter === null && layout === 'auto') return [page];
  const middle = gutter === null ? page.width / 2 : gutter * pageFactor;
  const halves = [
    crop(page, { x0: 0, y0: 0, x1: middle, y1: page.height }),
    crop(page, { x0: middle, y0: 0, x1: page.width, y1: page.height }),
  ];
  release(page);
  return halves;
}

async function recognizeOne(input: Canvas, language: BookLanguage, hints: PageNumberHints): Promise<RecognizedPage> {
  let page = input;
  const factor = shrinkFactor(page);
  const angle = estimateSkew(normalizeLight(shrink(readGray(page), factor)));
  if (angle !== 0) {
    page = rotate(input, -angle);
    release(input);
  }
  await pause();

  const normalized = normalizeLight(readGray(page));
  const clean = grayToCanvas(normalized);
  const lines = await recognizeLines(await canvasToBlob(clean, 'image/png'), language);

  const scaleLine = (l: OcrLine): OcrLine => ({
    ...l, x0: l.x0 / factor, x1: l.x1 / factor, y0: l.y0 / factor, y1: l.y1 / factor,
  });
  const small = shrink(normalized, factor);
  const smallLines = lines.map(scaleLine);
  const smallRegions = findIllustrations(small, smallLines);
  const regions = smallRegions.map((b) => ({
    x0: Math.max(0, b.x0 * factor - 2), y0: Math.max(0, b.y0 * factor - 2),
    x1: Math.min(page.width, b.x1 * factor + 2), y1: Math.min(page.height, b.y1 * factor + 2),
  }));
  const kept = dropNoise(lines, regions);
  let number = detectPageNumber(kept, hints);
  if (!number) {
    for (const mark of findMarginMarks(small, dropNoise(smallLines, smallRegions), smallRegions)) {
      const box = { x0: mark.x0 * factor, y0: mark.y0 * factor, x1: (mark.x1 + 1) * factor, y1: (mark.y1 + 1) * factor };
      const found = await recognizeStrip(await enlarge(clean, box), language);
      // Als eigene Zeile an der Fundstelle, damit dieselben Regeln wie sonst gelten.
      kept.push({ ...box, ...found });
      number = found.text ? detectPageNumber(kept, hints) : null;
      if (number) break;
      kept.pop();
    }
  }
  release(clean);
  const body = number ? kept.filter((_, i) => i !== number.lineIndex) : kept;

  const placed: Array<{ y: number; block: RecognizedBlock }> = reflow(body)
    .map(({ y, kind, text }) => ({ y, block: { kind, text } }));
  for (const region of regions) {
    const cut = crop(page, region);
    placed.push({ y: region.y0, block: { kind: 'image', blob: await canvasToBlob(cut), alt: 'Abbildung aus dem Buch' } });
    release(cut);
  }
  release(page);
  placed.sort((a, b) => a.y - b.y);

  const characters = body.reduce((s, l) => s + l.text.length, 0);
  const confidence = characters
    ? body.reduce((s, l) => s + l.confidence * l.text.length, 0) / characters
    : 0;
  return { number, blocks: placed.map((p) => p.block), confidence: Math.round(confidence) };
}

export async function recognizePhoto(
  blob: Blob, layout: Capture['layout'], language: BookLanguage, hints: PageNumberHints,
): Promise<RecognizedPage[]> {
  const pages = preparePages(await loadCanvas(blob, layout === 'single' ? MAX_EDGE : MAX_EDGE * 1.35), layout);
  const results: RecognizedPage[] = [];
  let previous = hints.previous ?? null;
  for (const page of pages) {
    const result = await recognizeOne(page, language, { ...hints, previous });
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
