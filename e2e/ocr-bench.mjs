// Misst die Texterkennung an schwierigen Probefotos. Aufruf: node e2e/ocr-bench.mjs [Name ...] [--text]
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { HARD, renderHard, truth } from './hard-pages.mjs';

const args = process.argv.slice(2);
const show = args.includes('--text');
const names = args.filter((a) => !a.startsWith('--'));
const folder = 'e2e/output/hard';
mkdirSync(folder, { recursive: true });
const words = (s) => s.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
/** Wortfehlerrate über die kleinste Zahl von Einfügungen, Auslassungen und Ersetzungen. */
function wordErrors(expected, actual) {
  const [a, b] = [words(expected), words(actual)];
  let row = b.map((_, i) => i + 1);
  row.unshift(0);
  a.forEach((w, i) => {
    const next = [i + 1];
    b.forEach((v, j) => next.push(Math.min(row[j] + (w === v ? 0 : 1), row[j + 1] + 1, next[j] + 1)));
    row = next;
  });
  return row[b.length] / Math.max(1, a.length);
}

const server = await createServer({ server: { port: 4188, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ channel: 'msedge' });
let failures = 0;
try {
  await renderHard(browser, folder);
  const cases = HARD.filter((s) => !names.length || names.includes(s.name));
  let next = 0;
  // Drei Fotos gleichzeitig, jedes in einer eigenen Seite.
  await Promise.all([0, 1, 2].map(async () => {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:4188/e2e/bench.html');
    while (next < cases.length) {
      const s = cases[next++];
      const data = readFileSync(`${folder}/${s.name}.jpg`).toString('base64');
      const result = await page.evaluate(async ({ data, s }) => {
        const { recognizePhoto } = await import('/src/capture/photo.ts');
        const blob = await (await fetch(`data:image/jpeg;base64,${data}`)).blob();
        const started = performance.now();
        try {
          const pages = await recognizePhoto(blob, 'auto', s.lang, {});
          return { seconds: (performance.now() - started) / 1000, pages: pages.map((p) => ({ ...p, number: p.number?.label ?? null, blocks: p.blocks.map(({ blob, ...b }) => b) })) };
        } catch (error) { return { seconds: (performance.now() - started) / 1000, error: String(error?.message ?? error), pages: [] }; }
      }, { data, s });
      const lines = [];
      if (s.blurry) {
        const ok = /unscharf/i.test(result.error ?? '');
        if (!ok) failures++;
        lines.push(`${ok ? 'OK  ' : 'FEHL'} als unscharf zurückgewiesen: ${result.error ?? 'nein'}`);
      } else truth(s).forEach((want, i) => {
        const got = result.pages[i];
        if (!got) { failures++; lines.push(`FEHL Seite fehlt ${result.error ?? ''}`); return; }
        const of = (...kinds) => got.blocks.filter((b) => kinds.includes(b.kind)).map((b) => b.text ?? '').join(' ');
        const errors = wordErrors(want.body.join(' '), of('paragraph'));
        const images = got.blocks.filter((b) => b.kind === 'image').length;
        const parts = {
          Text: errors < 0.03, Bilder: images === want.images, Zahl: got.number === want.number,
          Seitentitel: wordErrors(want.header ?? '', got.header ?? '') <= 0.34, Überschrift: wordErrors(want.heading ?? '', of('heading')) <= 0.34,
          Fussnoten: wordErrors(want.notes.join(' '), of('footnote')) <= 0.2, Absätze: got.blocks.filter((b) => b.kind === 'paragraph').length === want.body.length,
        };
        if (want.items) {
          const styled = (key) => got.blocks.flatMap((b) => (b.styles ?? []).filter((x) => x[key]).map((x) => (b.kind !== 'paragraph' ? '' : b.text.slice(x.start, x.end)))).join(' ').trim();
          parts.Aufzählung = JSON.stringify(got.blocks.filter((b) => b.kind === 'item').map((b) => words(b.text).join(' '))) === JSON.stringify(want.items.map((t) => words(t).join(' ')));
          parts.Legende = wordErrors(want.caption, of('caption')) < 0.1;
          parts.Fett = words(styled('bold')).join(' ') === words(want.bold).join(' ');
          parts.Kursiv = words(styled('italic')).join(' ') === words(want.italic).join(' ');
        }
        if (want.plan) {
          const text = got.blocks.filter((b) => b.kind !== 'image');
          parts.Aufbau = text.length === want.plan.length && want.plan.every((w, i) => {
            const { kind, layout = {}, text: t } = text[i];
            const ok = kind === w.kind && ['level', 'align', 'marker'].every((k) => layout[k] === w[k]) && ['indent', 'inset', 'rule'].every((k) => !!layout[k] === !!w[k] || (k === 'inset' && w.lines)) && t.split('\n').length === (w.lines ?? 1);
            if (!ok) console.log('   Aufbau', i, JSON.stringify(w), JSON.stringify({ kind, layout }), t.slice(0, 40));
            return ok;
          });
        }
        const bad = Object.entries(parts).filter(([, ok]) => !ok).map(([k]) => k);
        failures += bad.length;
        lines.push(`${bad.length ? 'FEHL' : 'OK  '} Wortfehler ${(errors * 100).toFixed(1)} %, Bilder ${images}/${want.images}, Zahl ${got.number}/${want.number}, Titel ${JSON.stringify(got.header ?? null)}, Sicherheit ${got.confidence}${bad.length ? ` | falsch: ${bad.join(', ')}` : ''}`);
      });
      console.log(`${s.name} (${result.seconds.toFixed(1)} s)\n  ${lines.join('\n  ')}`);
      if (show) for (const p of result.pages) for (const b of p.blocks) console.log(`    [${b.kind}] ${JSON.stringify(b.layout ?? {})} ${b.text ?? ''}`);
    }
    await page.close();
  }));
} finally {
  await browser.close();
  await server.close();
}
console.log(failures ? `${failures} Abweichungen` : 'Alle schwierigen Fotos bestanden');
process.exit(failures ? 1 : 0);
