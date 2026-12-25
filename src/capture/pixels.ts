import type { OcrLine } from './ocrTypes';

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
      data[y * img.width + x] = Math.max(0, Math.min(255, (ratio - 0.25) * 340));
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
  const bright = (x: number, y: number) => img.data[y * img.width + x]! > threshold;
  const span = (length: number, fraction: (i: number) => number): [number, number] | null => {
    let from = -1;
    let bestSpan: [number, number] | null = null;
    let misses = 0;
    for (let i = 0; i <= length; i++) {
      const ok = i < length && fraction(i) > 0.4;
      if (ok) {
        if (from < 0) from = i;
        misses = 0;
      } else if (from >= 0 && (++misses > length * 0.04 || i === length)) {
        const to = i - misses + 1;
        if (!bestSpan || to - from > bestSpan[1] - bestSpan[0]) bestSpan = [from, to];
        from = -1;
        misses = 0;
      }
    }
    return bestSpan;
  };
  const cols = span(img.width, (x) => {
    let n = 0;
    for (let y = 0; y < img.height; y++) if (bright(x, y)) n++;
    return n / img.height;
  });
  const rows = span(img.height, (y) => {
    let n = 0;
    for (let x = 0; x < img.width; x++) if (bright(x, y)) n++;
    return n / img.width;
  });
  if (!cols || !rows) return null;
  const area = ((cols[1] - cols[0]) * (rows[1] - rows[0])) / (img.width * img.height);
  if (area < 0.35 || area > 0.97) return null;
  return { x0: cols[0], y0: rows[0], x1: cols[1], y1: rows[1] };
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

/**
 * Findet Abbildungen: grosse zusammenhängende dunkle Flächen, die keine erkannte Textzeile
 * sind. `img` ist normalisiert und verkleinert, `lines` liegen im selben Massstab.
 */
export function findIllustrations(img: Gray, lines: OcrLine[]): Box[] {
  const cell = Math.max(2, Math.round(img.width / 100));
  const cols = Math.floor(img.width / cell);
  const rows = Math.floor(img.height / cell);
  const mask = new Uint8Array(cols * rows);
  const work = new Uint8Array(img.data);
  for (const l of lines) {
    if (l.confidence < 60 || l.text.trim().length < 3) continue;
    for (let y = Math.max(0, Math.floor(l.y0) - 1); y < Math.min(img.height, l.y1 + 2); y++) {
      work.fill(255, y * img.width + Math.max(0, Math.floor(l.x0) - 1), y * img.width + Math.min(img.width, Math.ceil(l.x1) + 2));
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let dark = 0;
      for (let y = r * cell; y < (r + 1) * cell; y++) {
        for (let x = c * cell; x < (c + 1) * cell; x++) if (work[y * img.width + x]! < 200) dark++;
      }
      if (dark >= cell * cell * 0.12) mask[r * cols + c] = 1;
    }
  }

  const seen = new Uint8Array(mask.length);
  const boxes: Box[] = [];
  const reach = 2;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let count = 0;
    let [cx0, cy0, cx1, cy1] = [cols, rows, 0, 0];
    while (stack.length) {
      const at = stack.pop()!;
      const x = at % cols;
      const y = (at - x) / cols;
      count++;
      cx0 = Math.min(cx0, x); cy0 = Math.min(cy0, y); cx1 = Math.max(cx1, x); cy1 = Math.max(cy1, y);
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const next = ny * cols + nx;
          if (mask[next] && !seen[next]) { seen[next] = 1; stack.push(next); }
        }
      }
    }
    const w = cx1 - cx0 + 1;
    const h = cy1 - cy0 + 1;
    const bigEnough = w >= cols * 0.14 && h >= rows * 0.06 && w * h >= cols * rows * 0.02;
    // Schmale Streifen am Rand sind Schatten, Buchfalz oder Finger.
    const atEdge = cx0 <= 1 || cy0 <= 1 || cx1 >= cols - 2 || cy1 >= rows - 2;
    const strip = w < cols * 0.22 || h < rows * 0.1;
    if (!bigEnough || (atEdge && strip) || count / (w * h) < 0.22) continue;
    boxes.push({ x0: cx0 * cell, y0: cy0 * cell, x1: (cx1 + 1) * cell, y1: (cy1 + 1) * cell });
  }
  return mergeOverlapping(boxes).sort((a, b) => a.y0 - b.y0);
}

function mergeOverlapping(input: Box[]): Box[] {
  const boxes = [...input];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1) {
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

/**
 * Sucht einzelne Zeichengruppen oberhalb und unterhalb des Textes. Die Texterkennung
 * übergeht frei stehende Seitenzahlen oft, darum werden diese Stellen gesondert gelesen.
 * Die äussersten Gruppen kommen zuerst.
 */
export function findMarginMarks(img: Gray, lines: OcrLine[], illustrations: Box[]): Box[] {
  const body = lines.filter((l) => l.confidence >= 60 && l.text.trim().length > 2);
  if (body.length === 0) return [];
  const heights = body.map((l) => l.y1 - l.y0).sort((a, b) => a - b);
  const lineHeight = heights[heights.length >> 1]!;
  const top = Math.min(...body.map((l) => l.y0), ...illustrations.map((b) => b.y0));
  const bottom = Math.max(...body.map((l) => l.y1), ...illustrations.map((b) => b.y1));
  const strips: Array<[number, number]> = [[0, Math.floor(top) - 1], [Math.ceil(bottom) + 1, img.height]];
  const { width } = img;
  const result: Box[] = [];

  strips.forEach(([from, to], side) => {
    if (to - from < lineHeight * 0.5) return;
    const seen = new Uint8Array((to - from) * width);
    const dark = (x: number, y: number) => img.data[y * width + x]! < 150;
    const parts: Box[] = [];
    for (let y = from; y < to; y++) {
      for (let x = 0; x < width; x++) {
        if (seen[(y - from) * width + x] || !dark(x, y)) continue;
        const box: Box = { x0: x, y0: y, x1: x, y1: y };
        const stack = [[x, y] as const];
        seen[(y - from) * width + x] = 1;
        while (stack.length) {
          const [cx, cy] = stack.pop()!;
          box.x0 = Math.min(box.x0, cx); box.x1 = Math.max(box.x1, cx);
          box.y0 = Math.min(box.y0, cy); box.y1 = Math.max(box.y1, cy);
          for (let ny = Math.max(from, cy - 1); ny <= Math.min(to - 1, cy + 1); ny++) {
            for (let nx = Math.max(0, cx - 1); nx <= Math.min(width - 1, cx + 1); nx++) {
              const at = (ny - from) * width + nx;
              if (!seen[at] && dark(nx, ny)) { seen[at] = 1; stack.push([nx, ny]); }
            }
          }
        }
        const height = box.y1 - box.y0 + 1;
        // Berührt etwas den Bildrand, ist es Hintergrund und keine Schrift.
        const atEdge = box.x0 <= 1 || box.x1 >= width - 2 || box.y0 <= 1 || box.y1 >= img.height - 2;
        if (!atEdge && height >= lineHeight * 0.25 && height <= lineHeight * 1.6) parts.push(box);
      }
    }
    parts.sort((a, b) => a.y0 - b.y0);
    const rows: Box[] = [];
    for (const p of parts) {
      const row = rows.find((r) => p.y0 < r.y1 && p.y1 > r.y0);
      if (!row) rows.push({ ...p });
      else {
        row.x0 = Math.min(row.x0, p.x0); row.x1 = Math.max(row.x1, p.x1);
        row.y0 = Math.min(row.y0, p.y0); row.y1 = Math.max(row.y1, p.y1);
      }
    }
    if (side === 1) rows.reverse();
    result.push(...rows.slice(0, 2));
  });
  return result;
}