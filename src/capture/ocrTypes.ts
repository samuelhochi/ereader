export interface OcrWord { text: string; x0: number; y0: number; x1: number; y1: number; confidence?: number }

/** Eine erkannte Textzeile mit Lage im Foto (Pixel). */
export interface OcrLine {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 0 bis 100. */
  confidence: number;
  /** Schriftgrösse der Zeile. Anders als die Höhe unabhängig von Ober- und Unterlängen. */
  size?: number;
  /** Einzelne Wörter mit ihrer Lage, solange sie zum Text passen. */
  words?: OcrWord[];
  /** Text mit unsichtbaren Zeichen vor fetten und kursiven Wörtern, siehe `styles.ts`. */
  marked?: string;
  /** Aufzählungspunkt vor der Zeile: linke Kante des Textes dahinter. */
  bullet?: number;
  /** Gedruckte Linie zwischen der vorigen und dieser Zeile. */
  ruled?: boolean;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
