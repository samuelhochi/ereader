import type { Worker } from 'tesseract.js';
import type { BookLanguage } from '../domain/types';
import type { OcrLine } from './ocrTypes';

const CODE: Record<BookLanguage, string> = { de: 'deu', en: 'eng' };
let active: { language: BookLanguage; worker: Promise<Worker> } | null = null;

/** Alle Dateien der Texterkennung stammen von der App selbst. Es geht nichts ins Internet. */
async function getWorker(language: BookLanguage): Promise<Worker> {
  if (active?.language === language) return active.worker;
  const previous = active;
  const base = new URL('ocr/', document.baseURI).href;
  const worker = (async () => {
    if (previous) await previous.worker.then((w) => w.terminate(), () => undefined);
    const { createWorker, OEM, PSM } = await import('tesseract.js');
    const created = await createWorker(CODE[language], OEM.LSTM_ONLY, {
      workerPath: `${base}worker.min.js`,
      corePath: `${base}tesseract-core-simd-lstm.wasm.js`,
      langPath: base.replace(/\/$/, ''),
      workerBlobURL: false,
      gzip: true,
    });
    await created.setParameters({ tessedit_pageseg_mode: PSM.AUTO, user_defined_dpi: '300' });
    return created;
  })();
  active = { language, worker };
  worker.catch(() => { if (active?.worker === worker) active = null; });
  return worker;
}

export async function recognizeLines(image: Blob, language: BookLanguage): Promise<OcrLine[]> {
  const worker = await getWorker(language);
  const { data } = await worker.recognize(image, {}, { blocks: true, text: false });
  const lines: OcrLine[] = [];
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        // Einzelne unlesbare Zeichen am Zeilenrand sind meist Schatten oder Flecken.
        const words = [...line.words];
        const junk = (w: (typeof words)[number] | undefined) =>
          w !== undefined && w.confidence < 40 && !/[\p{L}\d]{2}/u.test(w.text);
        while (words.length > 1 && junk(words[0])) words.shift();
        while (words.length > 1 && junk(words[words.length - 1])) words.pop();
        if (words.length === 0) continue;
        lines.push({
          text: words.map((w) => w.text).join(' '),
          x0: words[0]!.bbox.x0, x1: words[words.length - 1]!.bbox.x1,
          y0: line.bbox.y0, y1: line.bbox.y1,
          confidence: words.reduce((s, w) => s + w.confidence, 0) / words.length,
        });
      }
    }
  }
  return lines;
}

/** Liest einen kleinen Ausschnitt mit einer einzigen Zeile, etwa eine frei stehende Seitenzahl. */
export async function recognizeStrip(image: Blob, language: BookLanguage): Promise<{ text: string; confidence: number }> {
  const worker = await getWorker(language);
  const { PSM } = await import('tesseract.js');
  let best = { text: '', confidence: 0 };
  try {
    for (const mode of [PSM.SINGLE_LINE, PSM.SINGLE_WORD, PSM.SINGLE_CHAR]) {
      await worker.setParameters({ tessedit_pageseg_mode: mode });
      const { data } = await worker.recognize(image, {}, { text: true });
      const text = data.text.trim();
      if (text && data.confidence > best.confidence) best = { text, confidence: data.confidence };
      if (best.confidence >= 75) break;
    }
  } finally {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
  }
  return best;
}

/** Gibt den Arbeitsspeicher frei, sobald keine Fotos mehr warten. */
export async function releaseOcr(): Promise<void> {
  const current = active;
  active = null;
  if (current) await current.worker.then((w) => w.terminate(), () => undefined);
}
