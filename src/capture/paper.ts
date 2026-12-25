import { findComponents } from './straighten';
import type { Box, Gray } from './pixels';

/** Kacheln eines Fotos, die nicht zum Papier gehören: Tisch, Unterlage, Finger. */
export interface Surroundings { tile: number; cols: number; rows: number; outside: Uint8Array }

/**
 * Trennt das Papier von seiner Umgebung. Vom Seiteninnern aus wächst die Fläche über Kacheln
 * mit ähnlicher Helligkeit und Farbe. Was übrig bleibt und den Bildrand berührt, liegt
 * ausserhalb. Schatten verlaufen weich und bleiben Papier, Abbildungen sind umschlossen.
 */
export function findSurroundings(rgba: Uint8ClampedArray, width: number, height: number): Surroundings {
  const tile = Math.max(6, Math.round(Math.max(width, height) / 130));
  const cols = Math.ceil(width / tile);
  const rows = Math.ceil(height / tile);
  const light = new Float32Array(cols * rows);
  const tint = new Float32Array(cols * rows);
  const step = Math.max(1, tile >> 3);
  for (let ty = 0; ty < rows; ty++) for (let tx = 0; tx < cols; tx++) {
    const samples: Array<[number, number]> = [];
    for (let y = ty * tile; y < Math.min(height, (ty + 1) * tile); y += step) for (let x = tx * tile; x < Math.min(width, (tx + 1) * tile); x += step) {
      const i = (y * width + x) * 4;
      const [r, g, b] = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!];
      const top = Math.max(r, g, b);
      samples.push([r * 0.3 + g * 0.59 + b * 0.11, top ? (top - Math.min(r, g, b)) / top : 0]);
    }
    // Die hellere Hälfte zeigt das Papier, auch wenn Schrift darauf steht.
    samples.sort((a, b) => b[0] - a[0]);
    const half = samples.slice(Math.floor(samples.length * 0.05), Math.max(1, Math.ceil(samples.length * 0.45)));
    light[ty * cols + tx] = half.reduce((s, v) => s + v[0], 0) / half.length;
    tint[ty * cols + tx] = half.reduce((s, v) => s + v[1], 0) / half.length;
  }

  // Ausgangspunkt ist die häufigste helle, wenig gefärbte Tönung in der Bildmitte.
  const inner: number[] = [];
  for (let y = Math.floor(rows * 0.2); y < rows * 0.8; y++) for (let x = Math.floor(cols * 0.2); x < cols * 0.8; x++) inner.push(y * cols + x);
  const tints = inner.map((i) => tint[i]!).sort((a, b) => a - b);
  const lights = inner.map((i) => light[i]!).sort((a, b) => a - b);
  const paperTint = tints[Math.floor(tints.length * 0.35)] ?? 0;
  const paperLight = lights[Math.floor(lights.length * 0.75)] ?? 255;
  const paper = new Uint8Array(cols * rows);
  const queue = inner.filter((i) => Math.abs(tint[i]! - paperTint) < 0.05 && light[i]! > paperLight * 0.88 && light[i]! < paperLight * 1.15);
  queue.forEach((i) => { paper[i] = 1; });
  for (let at = 0; at < queue.length; at++) {
    const i = queue[at]!;
    const x = i % cols;
    const y = (i - x) / cols;
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const) {
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const n = ny * cols + nx;
      const change = light[n]! / Math.max(1, light[i]!);
      if (paper[n] || change < 0.86 || change > 1.16 || Math.abs(tint[n]! - tint[i]!) > 0.06 || tint[n]! > paperTint + 0.16) continue;
      paper[n] = 1;
      queue.push(n);
    }
  }

  const outside = new Uint8Array(cols * rows);
  const covered = paper.reduce((s, v) => s + v, 0) / paper.length;
  // Ohne deutliche Papierfläche wird nichts ausgeblendet.
  if (covered < 0.3) return { tile, cols, rows, outside };
  const border: number[] = [];
  const visit = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= cols || y >= rows) return;
    const i = y * cols + x;
    if (!paper[i] && !outside[i]) { outside[i] = 1; border.push(i); }
  };
  for (let x = 0; x < cols; x++) { visit(x, 0); visit(x, rows - 1); }
  for (let y = 0; y < rows; y++) { visit(0, y); visit(cols - 1, y); }
  for (let at = 0; at < border.length; at++) {
    const x = border[at]! % cols;
    const y = (border[at]! - x) / cols;
    visit(x - 1, y); visit(x + 1, y); visit(x, y - 1); visit(x, y + 1);
  }
  // Kacheln am Übergang zeigen beides und zählen zur Umgebung.
  for (const i of border) {
    const x = i % cols;
    const y = (i - x) / cols;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (x + dx >= 0 && y + dy >= 0 && x + dx < cols && y + dy < rows) outside[(y + dy) * cols + x + dx] = 1;
    }
  }
  return { tile, cols, rows, outside };
}

/** Übermalt die Umgebung der Seite weiss. `factor` ist die Verkleinerung gegenüber dem Foto. */
export function whitenSurroundings(img: Gray, around: Surroundings, factor = 1): Gray {
  if (!around.outside.includes(1)) return img;
  const data = Uint8Array.from(img.data);
  for (let y = 0; y < img.height; y++) {
    const row = Math.min(around.rows - 1, Math.floor((y * factor) / around.tile)) * around.cols;
    for (let x = 0; x < img.width; x++) {
      if (around.outside[row + Math.min(around.cols - 1, Math.floor((x * factor) / around.tile))]) data[y * img.width + x] = 255;
    }
  }
  return { data, width: img.width, height: img.height };
}

/** Grossflächige Bilder. Sie werden vor dem Messen der Zeilen ausgeblendet. `tone` stammt aus `toneMap`. */
export function findPictures(tone: Gray): Box[] {
  const { width, height } = tone;
  return findComponents(Uint8Array.from(tone.data, (v) => (v < 175 ? 1 : 0)), width, height).filter((c) => {
    const w = c.x1 - c.x0;
    const h = c.y1 - c.y0;
    return w > width * 0.2 && h > height * 0.09 && c.count > w * h * 0.22;
  });
}

export function whitenBoxes(img: Gray, boxes: Box[], margin: number): Gray {
  if (boxes.length === 0) return img;
  const data = Uint8Array.from(img.data);
  for (const b of boxes) for (let y = Math.max(0, Math.floor(b.y0 - margin)); y < Math.min(img.height, b.y1 + margin); y++) {
    data.fill(255, y * img.width + Math.max(0, Math.floor(b.x0 - margin)), y * img.width + Math.min(img.width, Math.ceil(b.x1 + margin)));
  }
  return { data, width: img.width, height: img.height };
}
