import type { OcrLine } from './ocrTypes';
import { findComponents, measurePitch } from './straighten';

/** Reine Bildberechnungen auf Graustufen, ohne Browser-Abhängigkeit und damit testbar. */
export interface Gray {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface Box { x0: number; y0: number; x1: number; y1: number }

export function toGray(rgba: Uint8ClampedArray, width: number, height: number): Gray {
  const data = new Uint8Array(width * height);
  for (let i = 0, j = 0; j < data.length; i += 4, j++) {
    data[j] = (rgba[i]! * 77 + rgba[i + 1]! * 150 + rgba[i + 2]! * 29) >> 8;
  }
  return { data, width, height };
}

/** Verkleinert durch Mittelung ganzzahliger Kacheln. */
export function shrink(img: Gray, factor: number): Gray {
  if (factor <= 1) return img;
  const width = Math.floor(img.width / factor);
  const height = Math.floor(img.height / factor);
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let dy = 0; dy < factor; dy++) {
        const row = (y * factor + dy) * img.width + x * factor;
        for (let dx = 0; dx < factor; dx++) sum += img.data[row + dx]!;
      }
      data[y * width + x] = sum / (factor * factor);
    }
  }
  return { data, width, height };
}

/** Örtliche Papierhelligkeit: Maximum je Kachel, danach geglättet. */
function paperLevel(img: Gray, tile: number): { values: Float32Array; cols: number; rows: number } {
  const cols = Math.ceil(img.width / tile);
  const rows = Math.ceil(img.height / tile);
  const raw = new Float32Array(cols * rows);
  const histogram = new Uint32Array(256);
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      histogram.fill(0);
      let count = 0;
      const yEnd = Math.min(img.height, (ty + 1) * tile);
      const xEnd = Math.min(img.width, (tx + 1) * tile);
      for (let y = ty * tile; y < yEnd; y += 2) {
        for (let x = tx * tile; x < xEnd; x += 2) {
          histogram[img.data[y * img.width + x]!]!++;
          count++;
        }
      }
      // 85. Perzentil statt Maximum, damit Glanzpunkte nicht stören.
      let rest = count * 0.15;
      let level = 255;
      while (level > 0 && rest >= histogram[level]!) rest -= histogram[level--]!;
      raw[ty * cols + tx] = level;
    }
  }
  const values = new Float32Array(raw.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let sum = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const v = raw[(y + dy) * cols + x + dx];
          if (x + dx < 0 || x + dx >= cols || y + dy < 0 || y + dy >= rows || v === undefined) continue;
          sum += v;
          n++;
        }
      }
      values[y * cols + x] = sum / n;
    }
  }
  return { values, cols, rows };
}

/**
 * Entfernt Bildrauschen, wie es bei wenig Licht entsteht. Ruhige Fotos bleiben unverändert,
 * damit die Buchstabenkanten scharf bleiben.
 */
export function denoise(img: Gray): Gray {
  const { width, height } = img;
  const soften = (input: Uint8Array) => {
    const out = Uint8Array.from(input);
    for (let y = 1; y < height - 1; y++) for (let i = y * width + 1; i < (y + 1) * width - 1; i++) {
      out[i] = (input[i - width - 1]! + input[i - width + 1]! + input[i + width - 1]! + input[i + width + 1]!
        + 2 * (input[i - 1]! + input[i + 1]! + input[i - width]! + input[i + width]!) + 4 * input[i]! + 8) >> 4;
    }
    return out;
  };
  const histogram = new Uint32Array(256);
  let count = 0;
  let level = 0;
  for (let y = 2; y < height - 2; y += 5) for (let x = 2; x < width - 2; x += 5) {
    const i = y * width + x;
    const around = (img.data[i - 1]! + img.data[i + 1]! + img.data[i - width]! + img.data[i + width]!) / 4;
    histogram[Math.min(255, Math.round(Math.abs(img.data[i]! - around) * 4))]!++;
    level += img.data[i]!;
    count++;
  }
  let middle = 0;
  for (let seen = 0; seen < count / 2 && middle < 255; middle++) seen += histogram[middle]!;
  const noise = middle / 4 / Math.max(20, level / Math.max(1, count));
  if (noise < 0.018) return img;
  let data = soften(img.data);
  if (noise > 0.03) data = soften(data);
  return { data, width, height };
}

/** Gleicht Schatten und ungleichmässiges Licht aus: Papier wird weiss, Schrift bleibt dunkel. */
export function normalizeLight(img: Gray): Gray {
  const tile = Math.max(16, Math.round(Math.max(img.width, img.height) / 40));
  const { values, cols, rows } = paperLevel(img, tile);
  const data = new Uint8Array(img.data.length);
  for (let y = 0; y < img.height; y++) {
    const fy = Math.min(rows - 1, Math.max(0, y / tile - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(rows - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < img.width; x++) {
      const fx = Math.min(cols - 1, Math.max(0, x / tile - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(cols - 1, x0 + 1);
      const wx = fx - x0;
      const level =
        (values[y0 * cols + x0]! * (1 - wx) + values[y0 * cols + x1]! * wx) * (1 - wy) +
        (values[y1 * cols + x0]! * (1 - wx) + values[y1 * cols + x1]! * wx) * wy;
      const ratio = img.data[y * img.width + x]! / Math.max(40, level);
      data[y * img.width + x] = Math.max(0, Math.min(255, (ratio - 0.24) * 365));
    }
  }
  return { data, width: img.width, height: img.height };
}

/**
 * Grenzt die helle Buchseite vom dunkleren Hintergrund ab. Null, wenn keine klare Grenze
 * erkennbar ist. Dann wird das ganze Foto verwendet.
 */
export function findPageBounds(img: Gray): Box | null {
  const histogram = new Uint32Array(256);
  for (const v of img.data) histogram[v]!++;
  const total = img.data.length;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * histogram[i]!;
  let best = 0;
  let threshold = 0;
  let countLow = 0;
  let sumLow = 0;
  for (let i = 0; i < 256; i++) {
    countLow += histogram[i]!;
    if (countLow === 0 || countLow === total) continue;
    sumLow += i * histogram[i]!;
    const diff = sumLow / countLow - (sumAll - sumLow) / (total - countLow);
    const score = countLow * (total - countLow) * diff * diff;
    if (score > best) { best = score; threshold = i; }
  }
  // Das Papier ist die grösste helle Fläche. Dunkle Abbildungen darin ändern ihren Umriss nicht.
  // Bei einer Doppelseite trennt der Falzschatten zwei ähnlich grosse Flächen.
  const parts = findComponents(Uint8Array.from(img.data, (v) => (v > threshold ? 1 : 0)), img.width, img.height);
  const largest = Math.max(0, ...parts.map((c) => c.count));
  if (largest < total * 0.15) return null;
  const paper = parts.filter((c) => c.count > largest * 0.3).reduce((a, b) => ({
    x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), count: a.count + b.count,
  }));
  // Schmale Ausläufer wie eine Falte im Tischtuch gehören nicht zur Seite.
  const trim = (from: number, to: number, length: number, bright: (i: number, k: number) => boolean): [number, number] => {
    const solid = (i: number) => { let n = 0; for (let k = 0; k < length; k++) if (bright(i, k)) n++; return n > length * 0.25; };
    while (from < to && !solid(from)) from++;
    while (to > from && !solid(to - 1)) to--;
    return [from, to];
  };
  const [y0, y1] = trim(paper.y0, paper.y1, img.width, (y, x) => img.data[y * img.width + x]! > threshold);
  const [x0, x1] = trim(paper.x0, paper.x1, img.height, (x, y) => img.data[y * img.width + x]! > threshold);
  const area = ((x1 - x0) * (y1 - y0)) / total;
  return area < 0.35 || area > 0.97 ? null : { x0, y0, x1, y1 };
}

/** Schätzt die Schräglage in Grad anhand der Schärfe der Zeilenprofile. `img` ist normalisiert. */
export function estimateSkew(img: Gray, maxDegrees = 8): number {
  const points: Array<[number, number]> = [];
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[y * img.width + x]! < 128) points.push([x - img.width / 2, y]);
    }
  }
  if (points.length < 200) return 0;
  const step = Math.max(1, Math.floor(points.length / 20_000));
  const score = (degrees: number) => {
    const slope = Math.tan((degrees * Math.PI) / 180);
    const pad = Math.ceil((img.width / 2) * Math.abs(slope)) + 2;
    const profile = new Float32Array(img.height + pad * 2);
    for (let i = 0; i < points.length; i += step) {
      const [x, y] = points[i]!;
      profile[Math.round(y - x * slope) + pad]!++;
    }
    let sum = 0;
    for (let i = 1; i < profile.length; i++) sum += (profile[i]! - profile[i - 1]!) ** 2;
    return sum;
  };
  const search = (center: number, range: number, stepSize: number) => {
    let bestAngle = center;
    let bestScore = -1;
    for (let a = center - range; a <= center + range + 1e-9; a += stepSize) {
      const s = score(a);
      if (s > bestScore) { bestScore = s; bestAngle = a; }
    }
    return bestAngle;
  };
  const coarse = search(0, maxDegrees, 0.5);
  const fine = search(coarse, 0.4, 0.1);
  return score(fine) > score(0) * 1.05 ? Math.round(fine * 10) / 10 : 0;
}

/** Sucht den Falz einer Doppelseite: die Spalte nahe der Mitte mit der wenigsten Schrift. */
export function findGutter(img: Gray): number | null {
  const from = Math.floor(img.width * 0.38);
  const to = Math.ceil(img.width * 0.62);
  const ink = new Float32Array(img.width);
  for (let x = 0; x < img.width; x++) {
    let n = 0;
    for (let y = Math.floor(img.height * 0.1); y < img.height * 0.9; y++) {
      if (img.data[y * img.width + x]! < 128) n++;
    }
    ink[x] = n;
  }
  let average = 0;
  for (const v of ink) average += v / img.width;
  const half = Math.max(1, Math.round(img.width * 0.008));
  let best = Infinity;
  let runStart = 0;
  let runEnd = 0;
  for (let x = from; x < to; x++) {
    let sum = 0;
    for (let d = -half; d <= half; d++) sum += ink[x + d] ?? 0;
    if (sum < best) { best = sum; runStart = runEnd = x; }
    else if (sum === best && runEnd === x - 1) runEnd = x;
  }
  return best / (2 * half + 1) < average * 0.35 ? Math.round((runStart + runEnd) / 2) : null;
}

/** Helligkeit im Verhältnis zum Papier in weiter Umgebung. Graue Flächen von Bildern bleiben erhalten. */
export function toneMap(img: Gray): Gray {
  const tile = Math.max(8, Math.round(img.width / 14));
  const cols = Math.ceil(img.width / tile);
  const rows = Math.ceil(img.height / tile);
  const { values } = paperLevel(img, tile);
  const wide = new Float32Array(values.length);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    let level = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (x + dx >= 0 && x + dx < cols && y + dy >= 0 && y + dy < rows) level = Math.max(level, values[(y + dy) * cols + x + dx]!);
    }
    wide[y * cols + x] = level;
  }
  const data = new Uint8Array(img.data.length);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const level = wide[Math.floor(y / tile) * cols + Math.floor(x / tile)]!;
    data[y * img.width + x] = Math.min(255, (img.data[y * img.width + x]! / Math.max(40, level)) * 255);
  }
  return { data, width: img.width, height: img.height };
}

/**
 * Findet Abbildungen nur anhand klarer Merkmale: zusammenhängende Flächen oder Striche über
 * mehrere Zeilen, ohne den gleichmässigen Zeilenabstand von Text. Unlesbarer Text ist damit
 * nie eine Abbildung. Umrahmte Texte werden in `frames` abgelegt. `tone` stammt aus `toneMap`, `pitch` ist der Zeilenabstand darin.
 */
export function findIllustrations(tone: Gray, pitch: number, frames: Box[] = []): Box[] {
  const { width, height } = tone;
  const maskOf = (limit: number) => Uint8Array.from(tone.data, (v) => (v < limit ? 1 : 0));
  const atEdge = (b: Box) => b.x0 <= 2 || b.y0 <= 2 || b.x1 >= width - 2 || b.y1 >= height - 2;
  const strong = findComponents(maskOf(175), width, height).filter((c) => {
    if (c.y1 - c.y0 < pitch * 1.8 || c.x1 - c.x0 < pitch * 0.8) return false;
    // Am Rand liegen Falzschatten, Tischfläche und Finger. Randlose Bilder sind breit und hoch.
    return !atEdge(c) || (c.x1 - c.x0 > width * 0.6 && c.y1 - c.y0 > height * 0.25 && c.count > (c.x1 - c.x0) * (c.y1 - c.y0) * 0.6);
  });
  if (strong.length === 0) return [];
  // Helle Bildteile wie Himmel ergänzen, wenn sie das Gefundene berühren.
  const pale = findComponents(maskOf(228), width, height).filter((c) => !atEdge(c) && c.y1 - c.y0 >= pitch * 1.8);
  const touches = (a: Box, b: Box, gap: number) => a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap;
  const boxes: Box[] = strong.map(({ x0, y0, x1, y1 }) => {
    const box = { x0, y0, x1, y1 };
    for (const p of pale) if (touches(box, p, 0)) {
      box.x0 = Math.min(box.x0, p.x0); box.y0 = Math.min(box.y0, p.y0); box.x1 = Math.max(box.x1, p.x1); box.y1 = Math.max(box.y1, p.y1);
    }
    return box;
  });
  // Kästen mit Text vorher aussortieren, sonst verschmelzen sie mit einem Bild daneben.
  return mergeOverlapping(boxes.filter((b) => {
    if (!isTextBox(tone, b, pitch)) return true;
    frames.push(b);
    return false;
  }), pitch * 0.8).filter((b) => {
    const w = b.x1 - b.x0;
    const h = b.y1 - b.y0;
    if (w < pitch * 3.5 || h < pitch * 2.6) return false;
    if (isTextBox(tone, b, pitch)) { frames.push(b); return false; }
    if (h < pitch * 5) return true;
    const rhythm = measurePitch(tone, b);
    return !(rhythm && rhythm.strength > 0.35 && Math.abs(rhythm.value - pitch) < pitch * 0.2);
  }).sort((a, b) => a.y0 - b.y0);
}

/** Liegt in diesem Streifen eine dünne waagrechte Linie? Verlangt wird ein Anteil der Breite am Stück. */
export function hasRule(img: Gray, strip: Box, share: number): boolean {
  const [x0, x1] = [Math.max(0, Math.round(strip.x0)), Math.min(img.width, Math.round(strip.x1))];
  const [y0, y1] = [Math.max(0, Math.round(strip.y0)), Math.min(img.height, Math.round(strip.y1))];
  if (y1 - y0 < 5 || x1 - x0 < 20) return false;
  let run = 0;
  let missing = 0;
  let at = -1;
  for (let x = x0; x < x1; x++) {
    // Die Linie darf leicht schräg verlaufen, aber nicht springen.
    let best = -1;
    for (let y = y0; y < y1; y++) if (img.data[y * img.width + x]! < 205 && (at < 0 || Math.abs(y - at) <= 4) && (best < 0 || img.data[y * img.width + x]! < img.data[best * img.width + x]!)) best = y;
    if (best >= 0) { at = best; run++; missing = 0; } else if (++missing > 5) { run = 0; at = -1; }
    if (run > (x1 - x0) * share) return true;
  }
  return false;
}

/** Kasten mit Text darin, etwa «Merke». Er ist Text und keine Abbildung. */
function isTextBox(tone: Gray, box: Box, pitch: number): boolean {
  const dark = (x: number, y: number) => x >= 0 && y >= 0 && x < tone.width && y < tone.height && tone.data[y * tone.width + x]! < 215;
  const reach = Math.ceil(pitch * 0.5);
  // Oben und unten muss eine durchgehende Linie liegen, dazu links oder rechts.
  const covered = (from: number, to: number, hit: (at: number, d: number) => boolean) => {
    let n = 0;
    for (let i = from; i < to; i++) for (let d = -2; d < reach; d++) if (hit(i, d)) { n++; break; }
    return n / Math.max(1, to - from) > 0.85;
  };
  if (!covered(box.x0, box.x1, (x, d) => dark(x, box.y0 + d)) || !covered(box.x0, box.x1, (x, d) => dark(x, box.y1 - 1 - d))) return false;
  if (!covered(box.y0, box.y1, (y, d) => dark(box.x0 + d, y)) && !covered(box.y0, box.y1, (y, d) => dark(box.x1 - 1 - d, y))) return false;
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (tone.data[(y + box.y0) * tone.width + x + box.x0]! < 175) mask[y * width + x] = 1;
  if (mask.reduce((s, v) => s + v, 0) > mask.length * 0.25) return false;
  return findComponents(mask, width, height).filter((c) => c.y1 - c.y0 > pitch * 0.2 && c.y1 - c.y0 < pitch * 1.3 && c.x1 - c.x0 < pitch * 10).length >= 6;
}

/** Bereiche mit Textspalten nebeneinander, von links nach rechts. `img` ist normalisiert und gerade. */
export function findColumns(img: Gray, pitch: number): Array<{ x0: number; x1: number; ink: number }> {
  const mask = Uint8Array.from(img.data, (v) => (v < 150 ? 1 : 0));
  const count = new Float32Array(img.width);
  for (const c of findComponents(mask, img.width, img.height)) {
    const h = c.y1 - c.y0;
    if (h < pitch * 0.15 || h > pitch * 1.6 || c.x1 - c.x0 > pitch * 14) continue;
    for (let x = c.x0; x < c.x1; x++) count[x]!++;
  }
  const sorted = [...count].sort((a, b) => a - b);
  const typical = sorted[Math.floor(sorted.length * 0.7)]!;
  const columns: Array<{ x0: number; x1: number; ink: number }> = [];
  const gap = pitch * 0.9;
  for (let x = 0; x < img.width; x++) {
    if (count[x]! <= typical * 0.12) continue;
    const last = columns[columns.length - 1];
    if (last && x - last.x1 <= gap) { last.x1 = x + 1; last.ink += count[x]!; } else columns.push({ x0: x, x1: x + 1, ink: count[x]! });
  }
  return columns.filter((c) => c.x1 - c.x0 >= pitch * 1.2);
}

function mergeOverlapping(input: Box[], gap = 0): Box[] {
  const boxes = [...input];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap) {
        boxes[i] = { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
        boxes.splice(j, 1);
        i = -1;
        break;
      }
    }
  }
  return boxes;
}

/** Entfernt Zeilen, die in Abbildungen, am Bildrand oder in der Nachbarseite gelesen wurden. */
export function dropNoise(lines: OcrLine[], illustrations: Box[]): OcrLine[] {
  return lines.filter((l) => {
    const text = l.text.trim();
    if (!text || l.confidence < 30) return false;
    if (l.confidence < 55 && !/[\p{L}\d]{2}/u.test(text)) return false;
    const cx = (l.x0 + l.x1) / 2;
    const cy = (l.y0 + l.y1) / 2;
    return !illustrations.some((b) => cx > b.x0 && cx < b.x1 && cy > b.y0 && cy < b.y1);
  });
}
