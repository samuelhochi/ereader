// Erzeugt schwierige Probefotos: gewölbte Seiten, Falzschatten, Nachbarseite, Unschärfe, Bildrauschen.
// Der Text ist selbst verfasst. `truth` hält fest, was die App daraus machen soll.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const DE = [
  'Als der letzte Zug den Bahnhof verlassen hatte, blieb nur noch das Summen der Lampen. Martha setzte sich auf die Bank neben dem Kiosk und öffnete den Umschlag, den man ihr am Morgen gegeben hatte. Darin lagen drei Blätter, eng beschrieben, und eine Fotografie mit gezackten Rändern.',
  'Sie erkannte das Haus sofort. Es stand am Ende der Lindenstrasse, dort, wo die Gärten in Wiesen übergingen, und es hatte schon damals diesen schiefen Giebel gehabt. Nur die Fensterläden waren auf dem Bild noch frisch gestrichen. Jemand hatte auf die Rückseite eine Jahreszahl geschrieben, 1938, und darunter zwei Buchstaben, die sie nicht deuten konnte.',
  '«Suchen Sie jemanden?», fragte der Mann mit dem Besen. Er war lautlos näher gekommen und stützte sich nun auf den Stiel, als hätte er alle Zeit der Welt. Martha schüttelte den Kopf, doch dann überlegte sie es sich anders und hielt ihm die Fotografie hin.',
  'Er betrachtete sie lange. Schliesslich zog er eine Brille aus der Brusttasche, putzte umständlich die Gläser und beugte sich noch einmal über das Bild. «Das ist das Haus des Uhrmachers», sagte er. «Aber den gibt es schon lange nicht mehr. Die Leute erzählen, er sei über Nacht verschwunden und habe sämtliche Uhren mitgenommen.»',
  'Draussen begann es zu regnen. Das Wasser lief in dünnen Fäden über die Scheiben, und in den Pfützen spiegelte sich das grüne Licht des Signals. Martha faltete die Blätter zusammen. Zum ersten Mal seit Wochen hatte sie das Gefühl, dass ihre Reise nicht vergeblich gewesen war.',
  'Am nächsten Tag stand sie früh auf. Der Weg führte durch ein Quartier mit niedrigen Werkstätten, vorbei an einer Schreinerei, aus der es nach Harz und Leim roch. Hinter der Brücke wurde es stiller, und bald hörte sie nichts ausser ihren eigenen Schritten auf dem Kies.',
];
const EN = [
  'The museum closed at five, but the caretaker had never been strict about it. He walked through the rooms with a heavy ring of keys, switching off the lights one after another, and he always left the gallery with the maps until the end.',
  'That evening somebody was still there. A young woman stood in front of the oldest chart, her finger moving slowly along a coastline that no longer existed. She did not turn around when he coughed, and for a moment he wondered whether she had heard him at all.',
  '“It is wrong,” she said quietly. “The river should be further north. Whoever drew this had never seen the valley.” The caretaker stepped closer and put on his glasses. In thirty years he had never looked at the river.',
  'They stayed until it was dark outside. She explained how the surveyors had worked, how they had measured the distance between two church towers and calculated everything else from there. He listened, and he forgot to lock the door.',
];
const NOTES_DE = ['1 Vgl. dazu die Angaben im Stadtarchiv, Band 12, Blatt 7.', '2 Der Uhrmacher wird in den Akten nur einmal erwähnt.'];
const NOTES_EN = ['* The chart was restored in the winter of 1971.'];

export const HARD = [
  { name: 'kopf-links', lang: 'de', header: 'Das Haus des Uhrmachers', number: '46', place: 'header-left', text: [0, 1, 2, 3, 4], curve: 46, tilt: 1.4, blur: 1.6, spine: 'right', neighbour: true },
  { name: 'fussnoten', lang: 'de', header: 'Erster Teil', number: '47', place: 'bottom', text: [2, 3, 4, 5], notes: NOTES_DE, curve: 60, tilt: -2, blur: 2.2, spine: 'left', neighbour: true },
  { name: 'kapitelanfang', lang: 'de', heading: 'Die Werkstatt', number: '61', place: 'bottom', text: [5, 0, 1], picture: true, curve: 30, tilt: 1, keystone: 0.07, blur: 1.6, spine: 'left' },
  { name: 'stark-unscharf', lang: 'de', header: 'Das Haus des Uhrmachers', number: '48', place: 'header-left', text: [1, 0, 5, 2, 4], curve: 40, tilt: 0.6, blur: 3, spine: 'right', neighbour: true },
  { name: 'unlesbar', lang: 'de', header: 'Erster Teil', number: '49', place: 'header-right', text: [0, 1, 2, 3, 4], curve: 20, tilt: 0, blur: 11, spine: 'left', blurry: true },
  { name: 'zu-unscharf', lang: 'de', header: 'Erster Teil', number: '50', place: 'header-left', text: [5, 4, 3, 2, 1], curve: 40, tilt: 0.6, blur: 5.2, spine: 'right', blurry: true },
  { name: 'schwaches-licht', lang: 'de', header: 'Erster Teil', number: '51', place: 'header-right', text: [3, 4, 5, 0, 2], curve: 50, tilt: 2.5, blur: 2, spine: 'left', dark: 0.42, noise: 14, neighbour: true },
  { name: 'doppelseite', lang: 'de', spread: [{ header: 'Das Haus des Uhrmachers', number: '52', place: 'header-left', text: [0, 1, 2, 3, 4] }, { header: 'Erster Teil', number: '53', place: 'header-right', text: [5, 4, 3, 2, 1] }], curve: 55, tilt: 0.8, blur: 1.6 },
  { name: 'kleines-foto', lang: 'de', header: 'Das Haus des Uhrmachers', number: '54', place: 'header-left', text: [4, 5, 0, 1, 2], curve: 30, tilt: -1, blur: 1, spine: 'right', scale: 0.62 },
  { name: 'englisch', lang: 'en', header: 'THE MAP ROOM', number: '113', place: 'header-right', text: [0, 1, 2, 3], notes: NOTES_EN, drawing: true, curve: 45, tilt: 1.2, blur: 1.8, spine: 'left', neighbour: true },
  { name: 'auszeichnungen', lang: 'de', header: '3 Die Zunft der Uhrmacher', number: '71', place: 'bottom', rich: true, text: [], picture: true, curve: 48, tilt: 1.6, blur: 1.6, spine: 'left', pattern: true },
  { name: 'aufbau', lang: 'de', header: null, number: '83', place: 'bottom', plan: true, text: [], curve: 40, tilt: -1.4, blur: 1.4, spine: 'right' },
];

/** Titel, Untertitel, Einzüge, Zitat, Gedicht, nummerierte Liste, Linie und Unterschrift. */
export const PLAN = [
  ['h1', 'Der letzte Meister', { kind: 'heading', level: 1, align: 'center' }],
  ['h4', 'Ein Brief aus der Lindenstrasse', { kind: 'heading', level: 2, align: 'center' }],
  ['p', 'Im Archiv lag ein Brief ohne Umschlag. Niemand wusste, wie er dorthin gekommen war, und niemand hatte ihn je vermisst. Das Papier war dünn und an den Rändern braun.', { kind: 'paragraph' }],
  ['p', 'Martha las ihn zweimal. Die Schrift war klein und sauber, als hätte jemand jedes Wort zuerst auf einem anderen Blatt geübt und dann übertragen.', { kind: 'paragraph', indent: true }],
  ['blockquote', 'Wer eine Uhr öffnet, der öffnet auch die Zeit, die in ihr vergangen ist. Darum soll man es nur tun, wenn man sie wieder schliessen kann, und zwar ohne Eile.', { kind: 'paragraph', inset: true }],
  ['p', 'Darunter standen vier Zeilen, die sie schon kannte:', { kind: 'paragraph' }],
  ['pre', 'Die Glocke schweigt am Morgen,\nder Turm steht ohne Licht,\ndie Stunde bleibt verborgen,\ndie Zeiger drehn sich nicht.', { kind: 'paragraph', lines: 4 }],
  ['p', 'Auf der Rückseite hatte der Meister notiert, was noch zu tun war:', { kind: 'paragraph' }],
  ['ol', '1. Das Gewicht ersetzen und die Kette ölen', { kind: 'item', marker: '1.' }],
  ['ol', '2. Den Zeiger richten, bevor der erste Schnee auf das Zifferblatt fällt und das Werk einfriert', { kind: 'item', marker: '2.' }],
  ['ol', '3. Den Schlüssel dem Rat zurückgeben', { kind: 'item', marker: '3.' }],
  ['hr'],
  ['p', 'Mehr stand nicht da, nur ein Name und ein Datum.', { kind: 'paragraph', rule: true }],
  ['address', 'Johann, im November', { kind: 'paragraph', align: 'right' }],
];

/** Fett, kursiv, Aufzählung, Zwischentitel, Kasten und Bildlegende auf einer Seite. */
export const RICH = [
  ['p', 'stadt bis heute zu sehen. Die Uhrmacher schlossen sich früh zusammen und gaben sich eigene Regeln, die <b>streng überwacht wurden</b> und für alle Meister galten.'],
  ['li', 'Jeder Meister durfte zwei Lehrlinge halten'],
  ['li', 'Die Werkstatt musste zur Strasse hin offen sein, damit die Kundschaft die Arbeit sehen und beurteilen konnte'],
  ['li', 'Wer schlechte Ware verkaufte, zahlte eine Busse'],
  ['p', 'Diese Regeln galten länger, als man denkt. Ein Schreiber nannte sie <i>eine Ordnung der kleinen Dinge</i> und legte sie im Archiv ab.'],
  ['h3', 'Der Streit um die Turmuhr'],
  ['p', 'Im Herbst kam es zum Streit. Der Rat wollte die Uhr am Turm erneuern, doch die Zunft verlangte einen höheren Lohn und stellte die Arbeit ein.'],
  ['box', 'Bedingungen:', ['Höherer Lohn', 'freie Wahl der Werkzeuge']],
  ['picture'],
  ['caption', 'Blick auf die Berge hinter der Stadt'],
];

const pageOf = (s, lang) => {
  if (s.rich) {
    const strip = (t) => t.replace(/<[^>]+>/g, '');
    const of = (kind) => RICH.filter((r) => r[0] === kind).map((r) => strip(r[1]));
    return { header: s.header, heading: of('h3')[0], number: s.number, body: [...of('p'), 'Bedingungen:'], items: [...of('li'), ...RICH.find((r) => r[0] === 'box')[2]], caption: of('caption')[0], bold: 'streng überwacht wurden', italic: 'eine Ordnung der kleinen Dinge', notes: [], images: 1 };
  }
  if (s.plan) return { header: null, heading: `${PLAN[0][1]} ${PLAN[1][1]}`, number: s.number, body: PLAN.filter((r) => r[2]?.kind === 'paragraph').map((r) => r[1]), plan: PLAN.filter((r) => r[2]).map((r) => r[2]), notes: [], images: 0 };
  const texts = lang === 'en' ? EN : DE;
  return { header: s.header ?? null, heading: s.heading ?? null, number: s.number, body: s.text.map((i) => texts[i]), notes: s.notes ?? [], images: s.picture || s.drawing ? 1 : 0 };
};
export const truth = (s) => (s.spread ?? [s]).map((p) => pageOf(p, s.lang));

const picture = `<svg viewBox="0 0 400 230" style="display:block;width:86%;margin:34px auto"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#b9c4ca"/><stop offset="1" stop-color="#6e7d86"/></linearGradient></defs><rect width="400" height="230" fill="url(#g)"/><path d="M0 170 90 70 170 160 250 50 400 180V230H0Z" fill="#3d4a52"/><path d="M0 200 120 150 260 210 400 170V230H0Z" fill="#20282d"/><circle cx="320" cy="55" r="24" fill="#eee"/></svg>`;
const drawing = `<svg viewBox="0 0 400 170" style="display:block;width:80%;margin:34px auto" fill="none" stroke="#222" stroke-width="2.4"><path d="M20 150H380M60 150V70L130 30 200 70V150M90 150V110H120V150M145 85H180V115H145ZM230 150C230 90 260 60 290 60S350 90 350 150M290 60V20M270 20H310"/></svg>`;

function sheet(p, lang) {
  const texts = lang === 'en' ? EN : DE;
  const n = `<span>${p.number}</span>`;
  const head = p.header ? `<header class="${p.place}">${p.place === 'header-left' ? n : ''}<i>${p.header}</i>${p.place === 'header-right' ? n : ''}</header>` : '';
  const paragraphs = p.text.map((i) => `<p>${texts[i]}</p>`);
  if (p.plan) paragraphs.push(...PLAN.map(([tag, t]) => (tag === 'hr' ? '<hr>' : tag === 'ol' ? `<div class="ol"><b>${t.slice(0, 2)}</b>${t.slice(3)}</div>` : `<${tag}>${t}</${tag}>`)));
  if (p.rich) paragraphs.push(...RICH.map(([kind, t, items]) => (kind === 'picture' ? picture.replace('width:86%', 'width:62%')
    : kind === 'box' ? `<div class="box"><div>${t}</div><ul><i>${items.map((i) => `<li>${i}</li>`).join('')}</i></ul></div>` : `<${kind === 'caption' ? 'figcaption' : kind}>${t}</${kind === 'caption' ? 'figcaption' : kind}>`)));
  else if (p.picture) paragraphs.splice(1, 0, picture);
  if (p.drawing) paragraphs.splice(2, 0, drawing);
  return `<section lang="${lang}">${head}${p.heading ? `<h2>${p.heading}</h2>` : ''}${paragraphs.join('')}
    ${p.notes ? `<aside>${p.notes.map((t) => `<div>${t}</div>`).join('')}</aside>` : ''}${p.place === 'bottom' ? `<footer>${p.number}</footer>` : ''}</section>`;
}

const FLAT = { width: 1440, height: 2200 };

export async function renderHard(browser, folder) {
  mkdirSync(folder, { recursive: true });
  const stamp = `${folder}/stand.txt`;
  const source = readFileSync(new URL(import.meta.url), 'utf8');
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === source) return;
  const page = await browser.newPage();
  for (const s of HARD) {
    const sheets = s.spread ?? (s.neighbour ? (s.spine === 'right' ? [s, { ...s, header: 'Erster Teil', text: [...s.text].reverse(), notes: null, drawing: false }] : [{ ...s, header: 'Erster Teil', text: [...s.text].reverse(), notes: null, drawing: false }, s]) : [s]);
    await page.setViewportSize({ width: FLAT.width * sheets.length, height: FLAT.height });
    await page.setContent(`<style>
      body{margin:0;display:flex;background:#f3eee3} section{width:${FLAT.width}px;height:${FLAT.height}px;padding:210px 170px 0;box-sizing:border-box;position:relative;font:37px/1.42 Georgia,serif;color:#24211e}
      p{margin:0;text-align:justify;text-indent:1.5em;hyphens:auto} h2{font-size:60px;margin:170px 0 70px;font-weight:600} h2+p{text-indent:0}
      li{list-style:none;position:relative;padding-left:44px;text-align:justify;hyphens:auto} li::before{content:'';position:absolute;left:8px;top:21px;width:13px;height:13px;border-radius:9px;background:#24211e} ul{margin:12px 0;padding:0} h3{font:400 41px Georgia,serif;text-align:center;margin:74px 0 30px} h3+p{text-indent:0} figcaption{font-style:italic;font-size:34px;margin-top:-18px;text-align:center} h1{font:400 78px Georgia,serif;text-align:center;margin:0 0 26px} h4{font:400 50px Georgia,serif;text-align:center;margin:0 0 80px} h4+p,blockquote+p,pre+p,hr+p{text-indent:0!important} blockquote{margin:44px 90px;text-align:justify;hyphens:auto;text-indent:0} pre{font:inherit;margin:40px 0 40px 90px} .ol{position:relative;padding-left:62px} .ol b{font-weight:400;position:absolute;left:0} hr{border:0;border-top:3px solid #333;width:40%;margin:52px auto} address{font-style:normal;text-align:right;margin-top:40px} .box{border:3px solid #333;margin:44px 0;padding:0 18px} .box div{border-bottom:3px solid #333;margin:0 -18px;padding:6px 18px}
      header{position:absolute;top:118px;left:170px;right:170px;display:flex;font-size:32px;justify-content:center} header.header-left span{position:absolute;left:0} header.header-right span{position:absolute;right:0}
      footer{position:absolute;bottom:90px;left:0;right:0;text-align:center;font-size:33px}
      aside{position:absolute;left:170px;right:170px;bottom:170px;font-size:28px;line-height:1.35} aside::before{content:'';display:block;width:240px;border-top:2px solid #333;margin-bottom:16px}
    </style>${sheets.map((p) => sheet(p, s.lang)).join('')}`);
    const flat = (await page.screenshot({ type: 'png' })).toString('base64');
    const jpeg = await page.evaluate(async ({ flat, s, count, FLAT }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${flat}`;
      await image.decode();
      const make = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d', { willReadFrequently: true })]; };
      const [, source] = make(image.width, image.height);
      source.drawImage(image, 0, 0);
      const src = source.getImageData(0, 0, image.width, image.height);
      const scale = s.scale ?? 1;
      const spread = !!s.spread;
      const [W, H] = (spread ? [3900, 2900] : [2160, 2880]).map((v) => Math.round(v * scale));
      const [out, ctx] = make(W, H);
      const target = ctx.createImageData(W, H);
      const zoom = (spread ? 1.18 : 1.2) * scale;
      const spineAt = spread ? FLAT.width : s.spine === 'right' ? (count === 2 ? FLAT.width : image.width) : (count === 2 ? FLAT.width : 0);
      const centre = spread ? FLAT.width : s.spine === 'right' ? FLAT.width * 0.56 : spineAt + FLAT.width * 0.44;
      const angle = (s.tilt * Math.PI) / 180;
      const random = (() => { let a = 7; return () => { a = (a * 16807) % 2147483647; return a / 2147483647; }; })();
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let dx = (x - W / 2) / zoom, dy = (y - H / 2) / zoom;
        const k = 1 + (s.keystone ?? 0) * (dy / (FLAT.height / 2));
        dx *= k;
        const u0 = dx * Math.cos(angle) + dy * Math.sin(angle) + centre;
        const v0 = -dx * Math.sin(angle) + dy * Math.cos(angle) + FLAT.height / 2;
        const d = Math.abs(u0 - spineAt);
        // Zum Falz hin steigt das Papier an: Zeilen biegen sich, Buchstaben werden schmaler.
        const bend = Math.exp(-d / 260);
        const u = u0 + Math.sign(u0 - spineAt) * 0; const v = v0 + s.curve * bend * (0.6 + (0.8 * v0) / FLAT.height);
        const j = (y * W + x) * 4;
        let r, g, b;
        if (u < 0 || v < 0 || u >= image.width - 1 || v >= image.height - 1) { if (s.pattern) {
            // Gemusterte helle Unterlage mit scharfen Kanten, die wie Buchstaben aussehen.
            const [a, c] = [x % 74, (y + (Math.floor(x / 74) % 2) * 37) % 74];
            const t = a < 5 || c < 5 ? 95 : a > c ? 205 : 160;
            [r, g, b] = [t, t * 0.9, t * 0.42];
          } else { const t = 70 + 14 * Math.sin(x / 37 + Math.sin(y / 90) * 3); [r, g, b] = [t * 1.15, t * 0.9, t * 0.7]; } }
        else {
          const [ui, vi] = [Math.floor(u), Math.floor(v)]; const [fu, fv] = [u - ui, v - vi];
          const at = (a, c, n) => src.data[((vi + c) * image.width + ui + a) * 4 + n];
          const mix = (n) => (at(0, 0, n) * (1 - fu) + at(1, 0, n) * fu) * (1 - fv) + (at(0, 1, n) * (1 - fu) + at(1, 1, n) * fu) * fv;
          const light = (1 - 0.55 * Math.exp(-d / 75) - 0.12 * bend) * (0.96 - 0.22 * (x / W) * (y / H));
          [r, g, b] = [mix(0) * light, mix(1) * light, mix(2) * light];
        }
        target.data[j] = r; target.data[j + 1] = g; target.data[j + 2] = b; target.data[j + 3] = 255;
      }
      ctx.putImageData(target, 0, 0);
      const [final, fctx] = make(W, H);
      fctx.filter = `blur(${s.blur * 1.2 * scale}px)`;
      fctx.drawImage(out, 0, 0);
      const noisy = fctx.getImageData(0, 0, W, H);
      const noise = s.noise ?? 5;
      for (let i = 0; i < noisy.data.length; i += 4) {
        const n = (random() + random() + random() - 1.5) * noise * 1.6;
        for (let c = 0; c < 3; c++) noisy.data[i + c] = noisy.data[i + c] * (s.dark ?? 0.88) + n;
      }
      fctx.filter = 'none';
      fctx.putImageData(noisy, 0, 0);
      return final.toDataURL('image/jpeg', 0.85).split(',')[1];
    }, { flat, s, count: sheets.length, FLAT });
    writeFileSync(`${folder}/${s.name}.jpg`, Buffer.from(jpeg, 'base64'));
  }
  await page.close();
  writeFileSync(stamp, source);
}
