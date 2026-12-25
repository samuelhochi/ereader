import { useCallback, useEffect, useRef, useState } from 'react';
import type { BookLanguage, Page } from '../domain/types';

/** Liest mit den Stimmen des Geräts vor und blättert mit. */
export function useSpeech(pages: Page[], language: BookLanguage, onPage: (id: string) => void, onError: (e: unknown) => void) {
  const supported = 'speechSynthesis' in window;
  const [speaking, setSpeaking] = useState(false);
  const run = useRef(0);

  const stop = useCallback(() => {
    run.current++;
    if (supported) speechSynthesis.cancel();
    setSpeaking(false);
  }, [supported]);
  useEffect(() => stop, [stop]);

  const start = useCallback((pageId: string) => {
    stop();
    const token = run.current;
    const lang = language === 'de' ? 'de-DE' : 'en-GB';
    const voices = speechSynthesis.getVoices();
    const voice = voices.find((v) => v.lang.replace('_', '-') === lang) ?? voices.find((v) => v.lang.startsWith(language));
    const queue = pages.slice(Math.max(0, pages.findIndex((p) => p.id === pageId)))
      .flatMap((p) => p.blocks.flatMap((b) => (b.kind === 'image' || b.kind === 'footnote' ? [] : [{ pageId: p.id, text: b.text }])));
    let current = pageId;
    setSpeaking(true);
    const next = () => {
      if (token !== run.current) return;
      const item = queue.shift();
      if (!item) { setSpeaking(false); return; }
      if (item.pageId !== current) { current = item.pageId; onPage(current); }
      const utterance = new SpeechSynthesisUtterance(item.text);
      utterance.lang = lang;
      if (voice) utterance.voice = voice;
      utterance.onend = next;
      utterance.onerror = (e) => {
        if (token !== run.current || e.error === 'canceled' || e.error === 'interrupted') return;
        stop();
        onError(new Error('Das Vorlesen ist auf diesem Gerät gerade nicht möglich.'));
      };
      speechSynthesis.speak(utterance);
    };
    next();
  }, [language, onError, onPage, pages, stop]);

  return { supported, speaking, start, stop };
}
