import { median, type OcrLine } from './ocrTypes';
import type { Box, Gray } from './pixels';
import { mark } from './styles';
import { findComponents } from './straighten';

export interface WordShape { stroke: number; slant: number }

/** Misst Strichstärke (im Verhältnis zur Zeilenhöhe) und Neigung eines Wortes. */
export function measureWord(img: Gray, box: Box): WordShape | null {
  const x0 = Math.max(1, Math.floor(box.x0));
  const x1 = Math.min(img.width - 1, Math.ceil(box.x1));
  const y0 = Math.max(0, Math.floor(box.y0));
  const y1 = Math.min(img.height, Math.ceil(box.y1));
  const width = x1 - x0;
  const height = y1 - y0;
  if (width < 12 || height < 10) return null;
  const ink = (x: number, y: number) => 255 - img.data[y * img.width + x]!;
  // Senkrechte Striche: kurze waagrechte Läufe, gewichtet nach Schwärze und damit genauer als ein Pixel.
  const runs: number[] = [];
  for (let y = y0; y < y1; y++) {
    let sum = 0;
    let length = 0;
    for (let x = x0 - 1; x <= x1; x++) {
      const v = x < x1 ? ink(x, y) : 0;
      if (v > 50) { sum += v; length++; } else {
        if (sum > 255 && length < height * 0.55) runs.push(sum / 255);
        sum = 0;
        length = 0;
      }
    }
  }
  if (runs.length < 12) return null;
  runs.sort((a, b) => a - b);
  // Neigung: Bei der richtigen Gegenscherung stehen die Striche senkrecht und das Profil wird am schärfsten.
  let best = -1;
  let slant = 0;
  for (let degrees = -6; degrees <= 24; degrees += 2) {
    const shear = Math.tan((degrees * Math.PI) / 180);
    const pad = Math.ceil(height * 0.5);
    const profile = new Float32Array(width + pad * 2);
    for (let y = y0; y < y1; y++) {
      const shift = shear * (y - (y0 + y1) / 2);
      for (let x = x0; x < x1; x++) {
        const v = ink(x, y);
        if (v < 40) continue;
        const at = x - x0 + pad + shift;
        const i = Math.floor(at);
        profile[i]! += v * (1 - at + i);
        profile[i + 1]! += v * (at - i);
      }
    }
    let score = 0;
    for (let i = 1; i < profile.length; i++) score += (profile[i]! - profile[i - 1]!) ** 2;
    if (score > best) { best = score; slant = degrees; }
  }
  return { stroke: runs[Math.floor(runs.length * 0.45)]!, slant };
}

const letterCount = (s: string) => s.replace(/[^\p{L}\d]/gu, '').length;

/** Kennzeichnet fett und kursiv gedruckte Wörter. Verglichen wird immer mit der übrigen Seite. */
export function markStyles(img: Gray, lines: OcrLine[]): void {
  const items = lines.flatMap((line) => {
    const tokens = line.text.trim().split(/\s+/);
    // Wurde die Zeile neu gelesen, passen die Wörter nur bei gleicher Anzahl noch zu ihrer Lage.
    const words = line.words?.length === tokens.length ? line.words : null;
    if (!words) return [];
    return [{ line, words: words.map((w, i) => ({ text: tokens[i]!, shape: letterCount(tokens[i]!) >= 2 ? measureWord(img, w) : null, bold: false, italic: false })) }];
  });
  const shapes = items.flatMap((i) => i.words.flatMap((w) => (w.shape && letterCount(w.text) >= 3 ? [w.shape] : [])));
  if (shapes.length < 8) return;
  const strokes = shapes.map((s) => s.stroke).sort((a, b) => a - b);
  const usual = strokes[Math.floor(strokes.length * 0.3)]!;
  const upright = median(shapes.map((s) => s.slant));
  // Auf einer ganz kursiven Seite ist der Mittelwert selbst geneigt.
  const base = Math.abs(upright) >= 7 ? 0 : upright;
  const size = median(items.map((i) => i.line.size ?? i.line.y1 - i.line.y0));
  for (const { line, words } of items) {
    // Grössere Schrift hat von selbst dickere Striche.
    const larger = Math.max(1, (line.size ?? line.y1 - line.y0) / size);
    for (const w of words) if (w.shape) {
      w.bold = w.shape.stroke > usual * 1.33 * (larger > 1.12 ? larger : 1);
      w.italic = w.shape.slant - base >= 7 && w.shape.slant < 22;
    }
    // Neben einem kursiven Wort genügt eine schwächere Neigung.
    const joins = (w: (typeof words)[number], beside?: (typeof words)[number]) => {
      if (!w.italic && beside?.italic && w.shape && letterCount(w.text) >= 3 && w.shape.slant - base >= 4 && w.shape.slant < 22) w.italic = true;
    };
    words.forEach((w, i) => joins(w, words[i - 1]));
    for (let i = words.length - 1; i >= 0; i--) joins(words[i]!, words[i + 1]);
    for (const key of ['bold', 'italic'] as const) {
      // Kurze Wörter und Zeichen sind schwer zu messen und richten sich nach ihren Nachbarn.
      words.forEach((w, i) => {
        if (w.shape && letterCount(w.text) >= 3) return;
        const near = [words[i - 1], words[i + 1]].filter((n) => n !== undefined);
        w[key] = near.length > 0 && near.every((n) => n[key]);
      });
      words.forEach((w, i) => { if (!w[key] && words[i - 1]?.[key] && words[i + 1]?.[key]) w[key] = true; });
      // Ein einzelnes kurzes Wort ist eher ein Messfehler als eine Hervorhebung.
      if (words.length > 1) words.forEach((w, i) => { if (w[key] && !words[i - 1]?.[key] && !words[i + 1]?.[key] && letterCount(w.text) < 4) w[key] = false; });
    }
    if (words.some((w) => w.bold || w.italic)) line.marked = words.map((w) => mark(w.text, w.bold, w.italic)).join(' ');
  }
}

/** Entfernt einzelne Zeichen, die links vom Satzspiegel aus Schatten oder Fingern gelesen wurden. */
export function trimMargin(lines: OcrLine[], pitch: number): void {
  const long = lines.filter((l) => l.text.length > 20);
  for (const line of lines) {
    // Der Rand kann schräg verlaufen, darum zählen nur die nächsten Zeilen.
    const near = long.filter((l) => l !== line).sort((a, b) => Math.abs(a.y0 - line.y0) - Math.abs(b.y0 - line.y0)).slice(0, 7);
    if (near.length < 5 || !line.words) continue;
    const edge = median(near.map((l) => l.x0));
    const tokens = line.text.trim().split(/\s+/);
    if (tokens.length !== line.words.length) continue;
    let skip = 0;
    while (skip < tokens.length - 1 && line.words[skip]!.x1 < edge - pitch * 0.25 && letterCount(tokens[skip]!) <= 1 && !/^[\da-zıIl|][.)]$/.test(tokens[skip]!)) skip++;
    if (skip === 0) continue;
    line.words = line.words.slice(skip);
    line.text = tokens.slice(skip).join(' ');
    line.x0 = line.words[0]!.x0;
  }
}

/** Sucht einen runden oder eckigen Aufzählungspunkt am Zeilenanfang und nimmt ihn aus dem Text. */
export function markBullets(img: Gray, lines: OcrLine[], pitch: number): void {
  for (const line of lines) {
    const area = {
      x0: Math.max(0, Math.floor(line.x0 - pitch * 1.5)), x1: Math.min(img.width, Math.ceil(line.x0 + pitch * 2.6)),
      y0: Math.max(0, Math.floor(line.y0 - pitch * 0.05)), y1: Math.min(img.height, Math.ceil(line.y1 + pitch * 0.05)),
    };
    const width = area.x1 - area.x0;
    const height = area.y1 - area.y0;
    if (width < 8 || height < 8) continue;
    const mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (img.data[(y + area.y0) * img.width + x + area.x0]! < 140) mask[y * width + x] = 1;
    // Randlinien eines Kastens und Teile der Nachbarzeilen zählen nicht.
    const parts = findComponents(mask, width, height)
      .filter((c) => c.count > pitch * 0.15 && c.y1 - c.y0 < height * 0.97 && !(c.x0 === 0) && (c.y0 + c.y1) / 2 > height * 0.12 && (c.y0 + c.y1) / 2 < height * 0.9)
      .sort((a, b) => a.x0 - b.x0);
    const at = parts.findIndex((dot, i) => {
      const w = dot.x1 - dot.x0;
      const h = dot.y1 - dot.y0;
      const centre = (dot.y0 + dot.y1) / 2 / height;
      const rest = parts.slice(i + 1);
      if (rest.length === 0 || w < pitch * 0.12 || w > pitch * 0.5 || w / h < 0.7 || w / h > 1.45 || dot.count < w * h * 0.66 || centre < 0.25 || centre > 0.82) return false;
      const gap = Math.min(...rest.map((c) => c.x0)) - dot.x1;
      return gap >= pitch * 0.18 && gap <= pitch * 1.4 && parts.slice(0, i).every((c) => dot.x0 - c.x1 > pitch * 0.18);
    });
    if (at < 0) continue;
    const dot = parts[at]!;
    const start = area.x0 + Math.min(...parts.slice(at + 1).map((c) => c.x0));
    // Der Punkt wird oft als «e», «o» oder «©» gelesen, Schatten davor als einzelne Zeichen.
    const tokens = line.text.trim().split(/\s+/);
    const words = line.words?.length === tokens.length ? line.words : null;
    let skip = 0;
    if (words) while (skip < words.length - 1 && (words[skip]!.x0 + words[skip]!.x1) / 2 < start) skip++;
    else while (skip < tokens.length - 1 && skip < 2 && tokens[skip]!.length === 1 && !/^\d$/.test(tokens[skip]!)) skip++;
    if (tokens.slice(0, skip).some((t) => letterCount(t) > 1) || (words && words[skip]!.x0 < area.x0 + dot.x0)) continue;
    line.text = tokens.slice(skip).join(' ');
    line.words = words ? words.slice(skip) : undefined;
    line.x0 = area.x0 + dot.x0;
    line.bullet = start;
  }
}
