// Zeigt die Rohzeilen der Texterkennung zu einem Foto. Aufruf: node e2e/ocr-debug.mjs <Bild> [deu|eng]
import { createWorker } from 'tesseract.js';

const [, , file, language = 'deu'] = process.argv;
const worker = await createWorker(language, 1, { langPath: 'public/ocr', cacheMethod: 'none', gzip: true });
await worker.setParameters({ tessedit_pageseg_mode: '3', user_defined_dpi: '300' });
const { data } = await worker.recognize(file, {}, { blocks: true });
for (const block of data.blocks) for (const p of block.paragraphs) for (const l of p.lines) {
  console.log([l.bbox.x0, l.bbox.y0, l.bbox.x1, l.bbox.y1].join(','), Math.round(l.confidence), JSON.stringify(l.text.trim()));
}
await worker.terminate();
