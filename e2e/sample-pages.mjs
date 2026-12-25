// Erzeugt Probefotos von Buchseiten: selbst verfasster Text, schräg, mit Schatten, vor Tischfläche.
import { mkdirSync } from 'node:fs';

const DE = {
  a: 'Der Morgen lag still über dem See, als Klara das kleine Boot vom Steg löste. Sie hatte lange auf diesen Tag gewartet, und doch zögerte sie einen Augenblick, bevor sie das Ruder in die Hand nahm. Das Wasser war glatt wie Glas.',
  b: 'Am anderen Ufer brannte bereits ein Licht. Jemand musste früh aufgestanden sein, vielleicht der alte Fischer, der seit Jahrzehnten dort wohnte und jeden Winkel der Bucht kannte. Klara winkte, obwohl niemand sie sehen konnte.',
  c: 'Gegen Mittag kam Wind auf. Die Wellen schlugen gegen die Planken, und die Wolken zogen schneller über die Berge. Sie dachte an die Bibliothek ihrer Grossmutter, an die schweren Bände und den Geruch von Papier und Leder.',
};
const EN = {
  a: 'The morning was quiet when Thomas opened the workshop. Dust floated in the light above the benches, and the old clock on the wall had stopped again during the night. He wound it slowly and listened until the ticking became steady.',
  b: 'Nobody had expected the letter to arrive so soon. It lay on the table between two unfinished drawings, and the handwriting on the envelope was clearly that of his sister, who had not written for several years.',
};

export const SAMPLES = [
  { name: 'de-46', width: 1500, lang: 'de', number: '46', angle: 1.6, heading: 'Zweites Kapitel', text: [DE.a, DE.b], picture: true },
  { name: 'de-12', width: 1500, lang: 'de', number: '12', angle: -2.2, text: [DE.c, DE.a, DE.b] },
  { name: 'de-13', width: 1500, lang: 'de', number: null, angle: 0.8, text: [DE.b, DE.c, DE.a] },
  { name: 'de-14', width: 1500, lang: 'de', number: '14', angle: 0, text: [DE.a, DE.c, DE.b] },
  { name: 'en-7', width: 1500, lang: 'en', number: '7', angle: 1.2, heading: 'The Workshop', text: [EN.a, EN.b, EN.a] },
  { name: 'de-double', width: 2600, lang: 'de', spread: ['88', '89'], angle: 0.6, text: [DE.a, DE.b, DE.c] },
];
export const TEXTS = { DE, EN };

const picture = `<svg viewBox="0 0 400 240" style="width:100%;margin:26px 0"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#8fa3b0"/><stop offset="1" stop-color="#51636e"/></linearGradient></defs><rect width="400" height="240" fill="url(#g)"/><path d="M0 170 90 70 170 160 250 50 400 180V240H0Z" fill="#33424b"/><circle cx="320" cy="55" r="24" fill="#d9dde0"/></svg>`;
const sheet = (s, number, texts) => `<section lang="${s.lang}">
  ${s.heading ? `<h2>${s.heading}</h2>` : ''}<p>${texts[0]}</p>${s.picture ? picture : ''}${texts.slice(1).map((t) => `<p>${t}</p>`).join('')}
  ${number ? `<footer>${number}</footer>` : ''}</section>`;

export async function renderSamples(browser, folder) {
  mkdirSync(folder, { recursive: true });
  const page = await browser.newPage();
  for (const s of SAMPLES) {
    await page.setViewportSize({ width: s.width, height: 2000 });
    const inner = s.spread ? s.spread.map((n) => sheet(s, n, s.text)).join('') : sheet(s, s.number, s.text);
    await page.setContent(`<style>
      body{margin:0;height:2000px;background:#5b4636;display:flex;align-items:center;justify-content:center;overflow:hidden}
      main{position:relative;display:flex;width:${s.width - 170}px;height:1840px;background:#efe9dc;transform:rotate(${s.angle}deg)}
      main::after{content:'';position:absolute;inset:0;background:linear-gradient(100deg,transparent 35%,rgb(40 25 10/.32))}
      section{flex:1;padding:110px 120px;box-sizing:border-box;position:relative;font:35px/1.5 Georgia,serif;color:#2a2622;hyphens:auto}
      p{margin:0;text-align:justify;text-indent:1.6em} h2{font-size:56px;margin:0 0 40px;font-weight:600;text-indent:0} h2+p{text-indent:0}
      footer{position:absolute;bottom:60px;left:0;right:0;text-align:center}
    </style><main>${inner}</main>`);
    await page.screenshot({ path: `${folder}/${s.name}.jpg`, type: 'jpeg', quality: 80 });
  }
  await page.close();
}
