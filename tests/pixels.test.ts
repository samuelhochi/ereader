import { describe, expect, it } from 'vitest';
import { dropNoise, estimateSkew, findGutter, findIllustrations, findPageBounds, normalizeLight, type Gray } from '../src/capture/pixels';

const blank = (width: number, height: number, value = 255): Gray => ({ data: new Uint8Array(width * height).fill(value), width, height });
function fill(img: Gray, x0: number, y0: number, x1: number, y1: number, value: number) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) img.data[y * img.width + x] = value;
}
/** Zeichnet Zeilen aus kurzen Strichen, wahlweise geneigt. */
function textLines(img: Gray, x0: number, x1: number, y0: number, y1: number, degrees = 0) {
  const slope = Math.tan((degrees * Math.PI) / 180);
  for (let y = y0; y < y1; y += 14) {
    for (let x = x0; x < x1; x++) {
      if (x % 7 < 2) continue;
      for (let d = 0; d < 5; d++) {
        const yy = Math.round(y + d + (x - img.width / 2) * slope);
        if (yy >= 0 && yy < img.height) img.data[yy * img.width + x] = 20;
      }
    }
  }
}

describe('Bildverarbeitung', () => {
  it('gleicht Schatten aus', () => {
    const img = blank(400, 400);
    for (let y = 0; y < 400; y++) for (let x = 0; x < 400; x++) img.data[y * 400 + x] = 240 - Math.round(x * 0.35);
    fill(img, 350, 200, 354, 210, 30);
    const out = normalizeLight(img);
    expect(out.data[100 * 400 + 380]!).toBeGreaterThan(215);
    expect(out.data[100 * 400 + 20]!).toBeGreaterThan(215);
    expect(out.data[205 * 400 + 352]!).toBeLessThan(90);
  });
  it('findet die Buchseite vor dunklem Hintergrund', () => {
    const img = blank(400, 500, 60);
    fill(img, 40, 50, 360, 460, 230);
    expect(findPageBounds(img)).toEqual({ x0: 40, y0: 50, x1: 360, y1: 460 });
    expect(findPageBounds(blank(400, 500, 230))).toBeNull();
  });
  it('misst die Schräglage', () => {
    for (const angle of [-3, 2]) {
      const img = blank(500, 600);
      textLines(img, 60, 440, 60, 540, angle);
      expect(Math.abs(estimateSkew(img) - angle)).toBeLessThanOrEqual(0.3);
    }
    const straight = blank(500, 600);
    textLines(straight, 60, 440, 60, 540);
    expect(estimateSkew(straight)).toBe(0);
  });
  it('findet den Falz einer Doppelseite', () => {
    const img = blank(800, 500);
    textLines(img, 40, 370, 40, 460);
    textLines(img, 430, 760, 40, 460);
    expect(Math.abs(findGutter(img)! - 400)).toBeLessThan(25);
    const single = blank(800, 500);
    textLines(single, 40, 760, 40, 460);
    expect(findGutter(single)).toBeNull();
  });
  it('trennt Abbildungen vom Text', () => {
    const img = blank(500, 700);
    textLines(img, 60, 440, 40, 200);
    fill(img, 120, 260, 380, 440, 120);
    const lines = [];
    for (let y = 40; y < 200; y += 14) lines.push({ text: 'Eine erkannte Zeile', x0: 60, x1: 440, y0: y, y1: y + 6, confidence: 92 });
    const found = findIllustrations(img, lines);
    expect(found).toHaveLength(1);
    expect(Math.abs(found[0]!.y0 - 260)).toBeLessThan(12);
    const junk = { text: 'xq', x0: 200, x1: 240, y0: 300, y1: 320, confidence: 70 };
    expect(dropNoise([...lines, junk], found)).toHaveLength(lines.length);
  });
});
