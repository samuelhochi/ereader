import type { Box, Gray } from './pixels';

/** Zusammenhängende Fläche. x1 und y1 liegen ausserhalb. */
export interface Component extends Box { count: number }

export function findComponents(mask: Uint8Array, width: number, height: number): Component[] {
  const seen = new Uint8Array(mask.length);
  const stack: number[] = [];
  const result: Component[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    stack.push(start);
    seen[start] = 1;
    const c: Component = { x0: width, y0: height, x1: 0, y1: 0, count: 0 };
    while (stack.length) {
      const at = stack.pop()!;
      const x = at % width;
      const y = (at - x) / width;
      c.count++;
      if (x < c.x0) c.x0 = x;
      if (x >= c.x1) c.x1 = x + 1;
      if (y < c.y0) c.y0 = y;
      if (y >= c.y1) c.y1 = y + 1;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const next = ny * width + nx;
          if (mask[next] && !seen[next]) { seen[next] = 1; stack.push(next); }
        }
      }
    }
    result.push(c);
  }
  return result;
}

/** Entfernt alles, was höher als mehrere Textzeilen ist: Tischfläche, Schatten, Abbildungen. */
export function textOnly(img: Gray): Gray {
  const { width, height } = img;
  const data = Uint8Array.from(img.data);
  const mask = Uint8Array.from(data, (v) => (v < 165 ? 1 : 0));
  const members: number[] = [];
  const limit = height / 18;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    members.length = 0;
    members.push(start);
    mask[start] = 0;
    let y0 = height;
    let y1 = 0;
    for (let i = 0; i < members.length; i++) {
      const at = members[i]!;
      const x = at % width;
      const y = (at - x) / width;
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const next = ny * width + nx;
          if (mask[next]) { mask[next] = 0; members.push(next); }
        }
      }
    }
    if (y1 - y0 > limit) for (const at of members) data[at] = 255;
  }
  return { data, width, height };
}

/** Schwärze je Bildzeile innerhalb eines senkrechten Streifens, ohne langsame Helligkeitsverläufe. */
function inkProfile(img: Gray, x0: number, x1: number): Float32Array {
  const raw = new Float32Array(img.height);
  for (let y = 0; y < img.height; y++) {
    let sum = 0;
    for (let x = x0; x < x1; x++) sum += 255 - img.data[y * img.width + x]!;
    raw[y] = sum / Math.max(1, x1 - x0);
  }
  const half = Math.round(img.height / 28);
  const out = new Float32Array(img.height);
  let sum = 0;
  let n = 0;
  for (let y = -half; y < img.height; y++) {
    if (y + half < img.height) { sum += raw[y + half]!; n++; }
    if (y - half - 1 >= 0) { sum -= raw[y - half - 1]!; n--; }
    if (y >= 0) out[y] = raw[y]! - sum / n;
  }
  return out;
}

export interface Pitch {
  /** Abstand der Textzeilen in Pixeln. */
  value: number;
  /** 0 bis 1: wie regelmässig sich die Zeilen wiederholen. */
  strength: number;
}

/** Misst den Zeilenabstand über die Wiederholung im Schwärzeprofil. Funktioniert auch bei Unschärfe. */
export function measurePitch(img: Gray, box: Box = { x0: 0, y0: 0, x1: img.width, y1: img.height }): Pitch | null {
  const strips = 14;
  const maxLag = Math.min(Math.floor(img.height / 9), Math.floor((box.y1 - box.y0) / 2));
  const minLag = 6;
  if (maxLag <= minLag + 2) return null;
  const correlation = new Float64Array(maxLag + 1);
  for (let s = 0; s < strips; s++) {
    const x0 = Math.floor(box.x0 + ((box.x1 - box.x0) * s) / strips);
    const x1 = Math.floor(box.x0 + ((box.x1 - box.x0) * (s + 1)) / strips);
    if (x1 - x0 < 2) continue;
    const p = inkProfile(img, x0, x1);
    for (let lag = 0; lag <= maxLag; lag++) {
      let sum = 0;
      for (let y = Math.floor(box.y0); y + lag < box.y1; y++) sum += p[y]! * p[y + lag]!;
      correlation[lag]! += sum / (box.y1 - box.y0 - lag);
    }
  }
  if (correlation[0]! <= 0) return null;
  const peaks: number[] = [];
  for (let lag = minLag; lag < maxLag; lag++) {
    if (correlation[lag]! > correlation[lag - 1]! && correlation[lag]! >= correlation[lag + 1]!) peaks.push(lag);
  }
  const best = Math.max(0, ...peaks.map((l) => correlation[l]!));
  // Auch der doppelte Zeilenabstand ergibt einen Gipfel. Gesucht ist der erste deutliche.
  const value = peaks.find((l) => correlation[l]! >= best * 0.55);
  return value === undefined || best <= 0 ? null : { value, strength: correlation[value]! / correlation[0]! };
}

/** Senkrechte Verschiebung der Zeilen, gemessen in Bändern (von oben nach unten) und Streifen. */
export interface Bend { bands: number; strips: number; offsets: Float32Array; width: number; height: number }

/**
 * Verfolgt die Textzeilen von der Seitenmitte nach aussen und misst, wie weit sie sich
 * heben oder senken. So lassen sich gewölbte Buchseiten glätten.
 */
export function measureBend(img: Gray, pitch: number): Bend {
  const strips = 30;
  const bands = 6;
  const offsets = new Float32Array(bands * strips);
  const profiles = Array.from({ length: strips }, (_, s) =>
    inkProfile(img, Math.floor((img.width * s) / strips), Math.floor((img.width * (s + 1)) / strips)));
  const sample = (p: Float32Array, y: number) => {
    const i = Math.floor(y);
    if (i < 0 || i + 1 >= p.length) return 0;
    return p[i]! + (p[i + 1]! - p[i]!) * (y - i);
  };
  const half = Math.round(img.height * 0.17);
  const reach = pitch * 0.32;
  const step = Math.max(0.25, pitch / 60);
  const middle = strips >> 1;

  for (let b = 0; b < bands; b++) {
    const centre = ((b + 0.5) * img.height) / bands;
    const from = Math.max(0, Math.round(centre - half));
    const to = Math.min(img.height, Math.round(centre + half));
    for (const direction of [1, -1]) {
      const reference = new Float32Array(to - from);
      for (let y = from; y < to; y++) reference[y - from] = profiles[middle]![y]!;
      let previous = 0;
      let slope = 0;
      for (let s = middle + direction; s >= 0 && s < strips; s += direction) {
        const expected = previous + slope;
        let best = -1;
        let shift = expected;
        for (let d = expected - reach; d <= expected + reach; d += step) {
          let xy = 0;
          let xx = 0;
          let yy = 0;
          for (let y = from; y < to; y++) {
            const a = reference[y - from]!;
            const c = sample(profiles[s]!, y + d);
            xy += a * c; xx += a * a; yy += c * c;
          }
          const score = xx > 0 && yy > 0 ? xy / Math.sqrt(xx * yy) : 0;
          if (score > best) { best = score; shift = d; }
        }
        // Ohne Text im Streifen läuft die bisherige Richtung schwächer werdend weiter.
        const found = best > 0.45;
        if (!found) shift = expected;
        slope = found ? slope * 0.4 + (shift - previous) * 0.6 : slope * 0.7;
        previous = shift;
        offsets[b * strips + s] = shift;
        if (found) for (let y = from; y < to; y++) reference[y - from] = reference[y - from]! * 0.6 + sample(profiles[s]!, y + shift) * 0.4;
      }
    }
  }
  const smooth = new Float32Array(offsets.length);
  for (let b = 0; b < bands; b++) {
    for (let s = 0; s < strips; s++) {
      let sum = 0;
      let n = 0;
      for (let db = -1; db <= 1; db++) for (let ds = -1; ds <= 1; ds++) {
        if (b + db < 0 || b + db >= bands || s + ds < 0 || s + ds >= strips) continue;
        const w = (db ? 1 : 2) * (ds ? 1 : 2);
        sum += offsets[(b + db) * strips + s + ds]! * w;
        n += w;
      }
      smooth[b * strips + s] = sum / n;
    }
  }
  return { bands, strips, offsets: smooth, width: img.width, height: img.height };
}

export interface Mapping {
  /** Grösse der begradigten Seite. */
  width: number;
  height: number;
  /** Quellpixel je Zielpixel. */
  step: number;
  /** Schräglage der Quelle in Grad. */
  angle: number;
  bend: Bend | null;
}

/** Liefert für eine Zielzeile die Quellpositionen aller Zielspalten. */
function* rowsOf(map: Mapping, source: { width: number; height: number }, box: Box) {
  const columns = Math.round(box.x1 - box.x0);
  const xs = new Float32Array(columns);
  const ys = new Float32Array(columns);
  const sin = Math.sin((map.angle * Math.PI) / 180);
  const cos = Math.cos((map.angle * Math.PI) / 180);
  const { bend } = map;
  for (let row = Math.round(box.y0); row < Math.round(box.y1); row++) {
    const y = row * map.step - source.height / 2;
    let b0 = 0;
    let b1 = 0;
    let wb = 0;
    let unit = 0;
    if (bend) {
      unit = source.height / bend.height;
      const fb = Math.min(bend.bands - 1, Math.max(0, (row / map.height) * bend.bands - 0.5));
      b0 = Math.floor(fb);
      b1 = Math.min(bend.bands - 1, b0 + 1);
      wb = fb - b0;
    }
    for (let c = 0; c < columns; c++) {
      const column = Math.round(box.x0) + c;
      const x = column * map.step - source.width / 2;
      let shifted = y;
      if (bend) {
        const fs = Math.min(bend.strips - 1, Math.max(0, (column / map.width) * bend.strips - 0.5));
        const s0 = Math.floor(fs);
        const s1 = Math.min(bend.strips - 1, s0 + 1);
        const ws = fs - s0;
        const at = (b: number) => bend.offsets[b * bend.strips + s0]! * (1 - ws) + bend.offsets[b * bend.strips + s1]! * ws;
        shifted += (at(b0) * (1 - wb) + at(b1) * wb) * unit;
      }
      xs[c] = x * cos - shifted * sin + source.width / 2;
      ys[c] = x * sin + shifted * cos + source.height / 2;
    }
    yield { row: row - Math.round(box.y0), columns, xs, ys };
  }
}

const whole = (map: Mapping): Box => ({ x0: 0, y0: 0, x1: map.width, y1: map.height });

export function resampleGray(src: Gray, map: Mapping): Gray {
  const data = new Uint8Array(map.width * map.height).fill(255);
  for (const { row, columns, xs, ys } of rowsOf(map, src, whole(map))) {
    for (let c = 0; c < columns; c++) {
      const x = xs[c]!;
      const y = ys[c]!;
      const xi = Math.floor(x);
      const yi = Math.floor(y);
      if (xi < 0 || yi < 0 || xi + 1 >= src.width || yi + 1 >= src.height) continue;
      const fx = x - xi;
      const fy = y - yi;
      const i = yi * src.width + xi;
      data[row * map.width + c] =
        (src.data[i]! * (1 - fx) + src.data[i + 1]! * fx) * (1 - fy) +
        (src.data[i + src.width]! * (1 - fx) + src.data[i + src.width + 1]! * fx) * fy;
    }
  }
  return { data, width: map.width, height: map.height };
}

/** Schneidet einen Bereich der begradigten Seite farbig aus. */
export function resampleColor(src: { data: Uint8ClampedArray; width: number; height: number }, map: Mapping, box: Box) {
  const width = Math.round(box.x1) - Math.round(box.x0);
  const height = Math.round(box.y1) - Math.round(box.y0);
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const { row, columns, xs, ys } of rowsOf(map, src, box)) {
    for (let c = 0; c < columns; c++) {
      const x = Math.round(xs[c]!);
      const y = Math.round(ys[c]!);
      if (x < 0 || y < 0 || x >= src.width || y >= src.height) continue;
      const from = (y * src.width + x) * 4;
      const to = (row * width + c) * 4;
      for (let k = 0; k < 3; k++) data[to + k] = src.data[from + k]!;
    }
  }
  return { data, width, height };
}

/** Unscharf maskieren: hebt Buchstabenkanten hervor. */
export function sharpen(img: Gray, radius: number, amount: number): Gray {
  const r = Math.max(1, Math.round(radius));
  const { width, height } = img;
  const pass = (input: Float32Array, horizontal: boolean) => {
    const out = new Float32Array(input.length);
    const [outer, inner, stride, jump] = horizontal ? [height, width, 1, width] : [width, height, width, 1];
    for (let o = 0; o < outer; o++) {
      const base = o * jump;
      let sum = 0;
      let n = 0;
      for (let i = 0; i < Math.min(r, inner); i++) { sum += input[base + i * stride]!; n++; }
      for (let i = 0; i < inner; i++) {
        if (i + r < inner) { sum += input[base + (i + r) * stride]!; n++; }
        if (i - r - 1 >= 0) { sum -= input[base + (i - r - 1) * stride]!; n--; }
        out[base + i * stride] = sum / n;
      }
    }
    return out;
  };
  let soft = Float32Array.from(img.data);
  for (let i = 0; i < 2; i++) soft = pass(pass(soft, true), false) as Float32Array<ArrayBuffer>;
  const data = new Uint8Array(img.data.length);
  for (let i = 0; i < data.length; i++) {
    data[i] = Math.max(0, Math.min(255, img.data[i]! + (img.data[i]! - soft[i]!) * amount));
  }
  return { data, width, height };
}

/**
 * Unschärfe als Breite der Buchstabenkanten im Verhältnis zum Zeilenabstand.
 * Scharfe Fotos liegen unter 0.1. Null, wenn kein Text zu sehen ist.
 */
export function measureBlur(img: Gray, pitch: number): number | null {
  const size = Math.max(8, Math.round(pitch));
  const widths: number[] = [];
  for (let ty = 0; ty + size <= img.height; ty += size) {
    for (let tx = 2; tx + size + 2 <= img.width; tx += size) {
      const values: number[] = [];
      const slopes: number[] = [];
      for (let y = ty; y < ty + size; y += 2) {
        for (let x = tx; x < tx + size; x++) {
          const at = y * img.width + x;
          values.push(img.data[at]!);
          slopes.push(Math.abs(img.data[at + 1]! + img.data[at + 2]! - img.data[at - 1]! - img.data[at - 2]!) / 6);
        }
      }
      values.sort((a, b) => a - b);
      slopes.sort((a, b) => a - b);
      const contrast = values[Math.floor(values.length * 0.97)]! - values[Math.floor(values.length * 0.03)]!;
      if (contrast < 45) continue;
      widths.push(contrast / Math.max(0.5, slopes[Math.floor(slopes.length * 0.97)]!) / pitch);
    }
  }
  if (widths.length < 12) return null;
  widths.sort((a, b) => a - b);
  return widths[widths.length >> 1]!;
}
