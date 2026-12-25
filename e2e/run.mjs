// Prüft die gebaute App im Browser im Format des iPhone 17 (402 x 874).
// Aufruf: npm run build, danach npm run test:e2e. Bilder landen in e2e/output.
// Mit E2E_URL wird stattdessen eine veröffentlichte Adresse geprüft.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { renderHard } from './hard-pages.mjs';
import { renderSamples, TEXTS } from './sample-pages.mjs';

const out = 'e2e/output';
const port = 4179;
mkdirSync(out, { recursive: true });
const server = process.env.E2E_URL ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--base', '/ereader/', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore' });
const browser = await chromium.launch({ channel: 'msedge', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'OK  ' : 'FEHL'} ${name}${detail ? ` | ${detail}` : ''}`); };

/** Anteil der richtig erkannten Wörter. */
const accuracy = (expected, actual) => {
  const words = (s) => s.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
  const pool = words(actual);
  const wanted = words(expected);
  return wanted.filter((w) => { const i = pool.indexOf(w); if (i >= 0) pool.splice(i, 1); return i >= 0; }).length / wanted.length;
};

try {
  await Promise.all([renderSamples(browser, `${out}/samples`), renderHard(browser, `${out}/hard`)]);
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-CH' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const problems = [];
  // Tesseract meldet leere oder winzige Bildausschnitte als Fehler und überspringt sie. Das ist kein Fehler der App.
  page.on('console', (m) => m.type() === 'error' && !/^(Error in (box|pix)\w+: |Image too small to scale!!|Line cannot be recognized!!)/.test(m.text()) && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));
  const external = [];
  page.on('request', (r) => { if (!/^(blob:|data:)/.test(r.url()) && !r.url().startsWith(new URL(url).origin)) external.push(r.url()); });
  const url = process.env.E2E_URL ?? `http://127.0.0.1:${port}/ereader/`; // wie auf GitHub Pages
  for (let i = 0; i < 40; i++) { try { await page.goto(url); break; } catch { await new Promise((r) => setTimeout(r, 150)); } }
  const shot = (name) => page.screenshot({ path: `${out}/${name}.png` });
  const db = (store) => page.evaluate((name) => new Promise((resolve, reject) => {
    const open = indexedDB.open('ereader');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const all = open.result.transaction(name).objectStore(name).getAll();
      all.onsuccess = () => { open.result.close(); resolve(all.result.map(({ blob, ...r }) => ({ ...r, size: blob?.size }))); };
    };
  }), store);

  await page.getByLabel('Wie heisst du?').fill('Test');
  await shot('01-willkommen');
  await page.getByRole('button', { name: 'Loslegen' }).click();

  const newBook = async (title, author, language, pages) => {
    await page.goto(`${url}#/library`);
    await page.getByRole('button', { name: 'Neues Buch', exact: true }).click();
    await page.getByLabel('Titel', { exact: true }).fill(title);
    await page.getByLabel('Autorin oder Autor').fill(author);
    await page.getByRole('button', { name: language, exact: true }).last().click();
    await page.getByLabel(/Seiten im gedruckten Buch/).fill(String(pages));
    if (title === 'Am See') await shot('02-neues-buch');
    await page.getByRole('button', { name: 'Buch anlegen', exact: true }).click();
    await page.getByRole('button', { name: 'Kamera schliessen' }).waitFor();
  };
  const upload = async (...names) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Fotos auswählen' }).first().click()]);
    await chooser.setFiles(names.map((n) => `${out}/samples/${n}.jpg`));
  };
  const waitForOcr = async (count) => {
    const started = Date.now();
    while (Date.now() - started < 90_000) {
      const left = await db('captures');
      if (left.some((c) => c.status === 'error')) throw new Error(left.find((c) => c.status === 'error').error);
      if (left.length === 0 && (await db('pages')).length >= count) return ((Date.now() - started) / 1000).toFixed(1);
      await page.waitForTimeout(200);
    }
    throw new Error('Texterkennung dauert zu lange');
  };

  await newBook('Am See', 'Klara Muster', 'Deutsch', 200);
  await upload('de-46', 'de-12', 'de-13', 'de-14', 'de-double');
  await page.waitForTimeout(300);
  await shot('03-erfassen');
  check('Texterkennung Deutsch', true, `${await waitForOcr(6)} s für 5 Fotos`);
  const pages = (await db('pages')).sort((a, b) => (a.sortKey ?? 1e9) - (b.sortKey ?? 1e9));
  check('Seitenzahlen und Reihenfolge', JSON.stringify(pages.map((p) => p.label)) === '["12","13","14","46","88","89"]', JSON.stringify(pages.map((p) => `${p.label}:${p.numberSource}`)));
  const text = (p) => (p?.blocks ?? []).map((b) => b.text ?? '').join(' ');
  const byLabel = (l) => pages.find((p) => p.label === l);
  check('Text Seite 12', accuracy(TEXTS.DE.c + TEXTS.DE.a + TEXTS.DE.b, text(byLabel('12'))) > 0.95, (accuracy(TEXTS.DE.c + TEXTS.DE.a + TEXTS.DE.b, text(byLabel('12'))) * 100).toFixed(1) + ' %');
  check('Text Doppelseite', accuracy(TEXTS.DE.a + TEXTS.DE.b + TEXTS.DE.c, text(byLabel('89'))) > 0.95, (accuracy(TEXTS.DE.a + TEXTS.DE.b + TEXTS.DE.c, text(byLabel('89'))) * 100).toFixed(1) + ' %');
  check('Absätze Seite 12', byLabel('12')?.blocks.length === 3, String(byLabel('12')?.blocks.length));
  check('Abbildung und Überschrift Seite 46', JSON.stringify(byLabel('46')?.blocks.map((b) => b.kind)) === '["heading","paragraph","image","paragraph"]', JSON.stringify(byLabel('46')?.blocks.map((b) => b.kind)));
  check('Seitenzahl nicht im Text', !/\b46\b/.test(text(byLabel('46'))));

  const scans = async () => (await db('assets')).filter((a) => a.kind === 'scan');
  const waiting = new Set(pages.filter((p) => !p.reviewed).map((p) => p.scanAssetId));
  check('Fotos fertiger Seiten gelöscht, Abbildung bleibt', pages.every((p) => p.reviewed === (p.scanAssetId === null) || waiting.has(p.scanAssetId)) && (await scans()).length === waiting.size && (await db('assets')).some((a) => a.kind === 'illustration'), `${waiting.size} noch zu prüfen`);
  const keepPhotos = async () => { await page.goto(`${url}#/settings/defaults`); await page.getByRole('switch', { name: 'Fotos der Buchseiten behalten' }).click(); await page.waitForTimeout(600); };

  await newBook('The Workshop', 'T. Sample', 'Englisch', 120);
  await upload('en-7');
  check('Texterkennung Englisch', true, `${await waitForOcr(7)} s`);
  const english = (await db('pages')).find((p) => p.label === '7');
  check('Text Englisch', accuracy(TEXTS.EN.a + TEXTS.EN.b + TEXTS.EN.a, text(english)) > 0.95, (accuracy(TEXTS.EN.a + TEXTS.EN.b + TEXTS.EN.a, text(english)) * 100).toFixed(1) + ' %');

  const book = (await db('books')).find((b) => b.title === 'Am See');
  await page.goto(`${url}#/book/${book.id}`);
  await page.getByRole('heading', { name: 'Am See' }).waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/04-buch.png`, fullPage: true });
  await page.goto(`${url}#/page/${byLabel('46').id}`);
  await page.getByLabel(/^Seitenzahl/).waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/05-seite.png`, fullPage: true });

  /* Lesen */
  await page.goto(`${url}#/read/${book.id}`);
  await page.locator('.flow p').first().waitFor();
  await page.waitForTimeout(400);
  check('Scrollansicht ist Standard, Blocksatz nicht', (await page.locator('.flow.ragged').count()) === 1 && (await page.locator('.flow').first().evaluate((el) => el.parentElement.scrollHeight > el.parentElement.clientHeight && getComputedStyle(el).textAlign === 'left')));
  await page.getByRole('button', { name: /^Schrift, Helligkeit/ }).click();
  await page.getByRole('switch', { name: 'Scrollansicht' }).click();
  await page.mouse.click(200, 860);
  await page.waitForTimeout(400);
  await shot('06-lesen');
  const footer = () => page.locator('footer p').innerText();
  const before = await footer();
  let last = before;
  for (let i = 0; i < 30 && !/^14/.test(last); i++) { await page.touchscreen.tap(385, 430); await page.waitForTimeout(480); last = await footer(); }
  check('Blättern', /^12/.test(before) && /^14/.test(last), `${before} -> ${last}`.replace(/\n/g, ' '));
  await page.waitForTimeout(900);
  const progress = (await db('progress')).find((p) => p.bookId === book.id);
  check('Lesestand gespeichert', progress?.readPageIds.length === 2 && progress.currentPageId === byLabel('14').id, `${progress?.readPageIds.length} gelesen`);

  // Mit dem Finger ziehen: erst loslassen vor der Schwelle, dann ganz umblättern.
  const cdp = await context.newCDPSession(page);
  const shown = () => page.locator('.flow').first().evaluate((el) => el.style.transform);
  const swipe = async (from, to, name) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y: 500 }] });
    for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + ((to - from) * i) / 12, y: 500 }] }); await page.waitForTimeout(12); }
    await page.waitForTimeout(150);
    if (name) await shot(name);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: to, y: 500 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(550);
  };
  const origin = await shown();
  await swipe(350, 300);
  check('Kurzes Ziehen blättert nicht', (await shown()) === origin);
  await swipe(350, 160, '07-umblaettern');
  const after = await shown();
  await swipe(60, 260);
  check('Wischen vor und zurück', after !== origin && (await shown()) === origin, ` -> ${after} -> ${await shown()}`);
  await swipe(350, 100);
  await page.getByRole('button', { name: /^Schrift, Helligkeit/ }).click();
  await page.waitForTimeout(250);
  await shot('08-darstellung');
  await page.getByRole('button', { name: /^Schriftart/ }).click();
  check('Zehn Schriftarten', (await page.getByRole('radio').count()) === 10);
  await shot('09-schriften');
  await page.getByRole('radio', { name: 'Georgia' }).click();
  await page.getByRole('button', { name: 'Schriftarten' }).click();
  await page.getByRole('radio', { name: 'Nacht' }).click();
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Schrift vergrössern' }).click();
  await page.getByRole('slider', { name: 'Helligkeit' }).fill('0.8');
  await page.waitForTimeout(400);
  const settings = (await db('users'))[0].settings;
  check('Darstellung gespeichert', settings.fontId === 'georgia' && settings.readerTheme === 'night' && settings.fontSize === 26 && settings.brightness === 0.8, JSON.stringify([settings.fontId, settings.fontSize, settings.brightness]));
  await page.mouse.click(200, 860);
  await page.waitForTimeout(300);
  await shot('10-nacht');
  await page.getByRole('button', { name: 'Buchzeichen setzen' }).click();
  await page.getByRole('button', { name: 'Buchzeichen entfernen' }).waitFor();

  await page.evaluate(() => {
    const seg = [...document.querySelectorAll('[data-segment]')].find((el) => { const r = el.getClientRects()[0]; return r && r.left >= 0 && r.left < 400; });
    const node = seg.firstChild;
    const range = document.createRange();
    range.setStart(node, 0); range.setEnd(node, 24);
    getSelection().removeAllRanges(); getSelection().addRange(range);
  });
  await page.getByRole('button', { name: 'Gelb markieren' }).click();
  await page.locator('mark').first().waitFor();
  const highlight = (await db('highlights'))[0];
  check('Markierung', highlight?.quote.length === 24, highlight?.quote);
  await shot('11-markierung');
  await page.getByRole('button', { name: /^Inhalt/ }).click();
  await page.getByRole('button', { name: /Zweites Kapitel/ }).click();
  await page.waitForTimeout(500);
  check('Sprung ins Kapitel', /^46/.test(await footer()), await footer().then((s) => s.replace(/\n/g, ' ')));
  await page.waitForTimeout(400);
  await shot('12-kapitel');
  await page.getByRole('button', { name: /^Schrift, Helligkeit/ }).click();
  await page.getByRole('radio', { name: 'Sepia' }).click();
  await page.getByRole('switch', { name: 'Scrollansicht' }).click();
  await page.mouse.click(200, 860);
  await page.waitForTimeout(400);
  check('Scrollansicht behält die Seite', /^46/.test(await footer()), await footer().then((s) => s.replace(/\n/g, ' ')));
  await shot('13-scrollen');

  /* Übrige Bereiche */
  for (const [path, heading, name] of [
    ['library', 'Bibliothek', '14-bibliothek'], ['overview', /Hallo/, '15-uebersicht'], ['stats', 'Statistik', '16-statistik'], ['search', 'Suche', '17-suche'],
    ['settings', 'Einstellungen', '18-einstellungen'], ['settings/users', 'Benutzer', '19-benutzer'], ['settings/data', 'Daten und Sicherung', '20-daten'],
    ['settings/help', 'Hilfe', '21-hilfe'], ['history', 'Änderungsverlauf', '22-verlauf'], ['trash', 'Papierkorb', '23-papierkorb'], ['capture', 'Seiten erfassen', '24-buchwahl'],
  ]) {
    await page.goto(`${url}#/${path}`);
    await page.getByRole('heading', { level: 1, name: heading }).waitFor();
    if (path === 'search') { await page.getByLabel('Suchbegriff').fill('Bibliothek'); }
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(`Bereich ${path}`, overflow <= 0, overflow > 0 ? `${overflow}px zu breit` : '');
    if (path === 'search') check('Suche im Buchtext', (await page.getByText('Im Text').count()) > 0);
  }

  /* Dateien */
  await page.goto(`${url}#/settings/data`);
  const save = async (action) => { const [d] = await Promise.all([page.waitForEvent('download'), action()]); const p = `${out}/${d.suggestedFilename()}`; await d.saveAs(p); return p; };
  // Im Test gibt es kein Teilen-Menü, darum immer Download.
  await page.evaluate(() => { Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true }); });
  for (const f of ['Excel', 'CSV', 'JSON', 'PDF']) check(`Export ${f}`, !!(await save(() => page.getByRole('button', { name: f, exact: true }).click())));
  await page.getByRole('button', { name: 'Sicherung erstellen' }).click();
  const backup = await save(() => page.getByRole('button', { name: 'Datei speichern' }).click());

  const second = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'de-CH' });
  const desk = await second.newPage();
  desk.setDefaultTimeout(8000);
  desk.on('pageerror', (e) => problems.push(`Desktop: ${e}`));
  await desk.goto(url);
  const [chooser] = await Promise.all([desk.waitForEvent('filechooser'), desk.getByRole('button', { name: /anderen Gerät übernehmen/ }).click()]);
  await chooser.setFiles(backup);
  await desk.getByRole('heading', { level: 1, name: 'Bibliothek' }).waitFor();
  await desk.getByText('Am See').first().waitFor();
  await desk.waitForTimeout(500);
  check('Übernahme auf zweites Gerät', true);
  await desk.screenshot({ path: `${out}/30-desktop-bibliothek.png` });
  await desk.goto(`${url}#/overview`);
  await desk.waitForTimeout(500);
  await desk.screenshot({ path: `${out}/31-desktop-uebersicht.png` });
  await desk.goto(`${url}#/read/${book.id}`);
  await desk.waitForTimeout(700);
  await desk.screenshot({ path: `${out}/32-desktop-lesen.png` });
  await second.close();

  /* Kamera-App: unscharfes Foto zurückweisen, scharfes übernehmen */
  await page.goto(`${url}#/capture/${book.id}`);
  const shutter = page.getByRole('button', { name: 'Seite fotografieren' });
  const snap = async (button, file) => { const [c] = await Promise.all([page.waitForEvent('filechooser'), button.click()]); await c.setFiles(file); return c; };
  await shot('24-kamera-app');
  const first = await snap(shutter, `${out}/hard/zu-unscharf.jpg`);
  check('Aufnahme öffnet die iPhone-Kamera', (await first.element().getAttribute('capture')) === 'environment');
  await page.getByText('zu unscharf zum Lesen').waitFor({ timeout: 20_000 });
  check('Unscharfes Foto sofort zurückgewiesen', (await db('captures')).length === 0);
  await shot('24-unscharf');
  await snap(page.getByRole('button', { name: 'Nochmals fotografieren' }), `${out}/hard/fussnoten.jpg`);
  await page.getByText('1 Foto aufgenommen').waitFor({ timeout: 20_000 });
  await waitForOcr(8);
  const noted = (await db('pages')).find((p) => p.label === '47');
  check('Seitentitel und Fussnoten getrennt', noted?.header === 'Erster Teil' && noted.blocks.filter((b) => b.kind === 'footnote').length === 2 && noted.blocks[0].kind === 'paragraph', JSON.stringify(noted?.blocks.map((b) => b.kind)));
  await page.goto(`${url}#/page/${noted.id}`);
  await page.getByLabel(/^Seitentitel/).waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/26-seite-korrigieren.png`, fullPage: true });
  await page.goto(`${url}#/read/${book.id}/${noted.id}`);
  await page.locator('.flow p.footnote').first().waitFor();
  await page.waitForTimeout(400);
  await page.locator('.flow p.footnote').first().scrollIntoViewIfNeeded();
  await shot('27-fussnoten');

  /* Aufzählung, Auszeichnungen, Bildlegende und Kapitel aus dem Seitentitel */
  await keepPhotos();
  await page.goto(`${url}#/capture/${book.id}`);
  await snap(shutter, `${out}/hard/auszeichnungen.jpg`);
  await waitForOcr(9);
  const rich = (await db('pages')).find((p) => p.label === '71');
  const kinds = rich?.blocks.map((b) => b.kind).join(' ');
  check('Aufzählung, Zwischentitel und Legende', kinds === 'paragraph item item item paragraph heading paragraph paragraph item item image caption', kinds);
  await page.goto(`${url}#/read/${book.id}/${rich.id}`);
  await page.locator('.flow h2.chapter', { hasText: 'Uhrmacher' }).waitFor();
  await page.waitForTimeout(500);
  await shot('29-aufzaehlung');
  check('Fett und kursiv im Lesemodus', (await page.locator('.flow .font-bold', { hasText: 'streng überwacht wurden' }).count()) === 1 && (await page.locator('.flow .italic', { hasText: 'eine Ordnung der kleinen Dinge' }).count()) === 1);
  await page.locator('.flow p.caption').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot('29-legende');
  await page.getByRole('button', { name: /^Inhalt/ }).click();
  await page.waitForTimeout(300);
  await shot('29-inhalt');
  const boxed = await page.locator('.flow .box').evaluate((el) => [...el.children].map((c) => c.className));
  check('Kasten mit Titelzeile', boxed.length === 3 && boxed[1].includes('ruled'), JSON.stringify(boxed));
  await page.goto(`${url}#/capture/${book.id}`);
  await snap(shutter, `${out}/hard/aufbau.jpg`);
  await waitForOcr(10);
  const plan = (await db('pages')).find((p) => p.label === '83');
  await page.goto(`${url}#/read/${book.id}/${plan.id}`);
  await page.locator('.flow h2.level-1', { hasText: 'Der letzte Meister' }).waitFor();
  await page.waitForTimeout(500);
  await page.setViewportSize({ width: 402, height: 1900 });
  await page.waitForTimeout(500);
  await shot('28-aufbau');
  await page.setViewportSize({ width: 402, height: 874 });
  const look = await page.evaluate(() => {
    const css = (text) => { const el = [...document.querySelectorAll('.flow p, .flow h2')].find((e) => e.textContent.includes(text)); const s = getComputedStyle(el); return { indent: parseFloat(s.textIndent), align: s.textAlign, left: parseFloat(s.marginLeft), top: parseFloat(s.marginTop), size: parseFloat(s.fontSize), height: el.getBoundingClientRect().height / parseFloat(s.lineHeight) }; };
    return { title: css('Der letzte Meister'), sub: css('Ein Brief aus'), first: css('Im Archiv'), second: css('Martha las ihn zweimal'), quote: css('Wer eine Uhr'), verse: css('Die Glocke schweigt'), sign: css('Johann') };
  });
  check('Aufbau wie im Buch', look.title.size > look.sub.size && look.sub.size > look.first.size && look.title.align === 'center' && look.first.indent === 0 && look.second.indent > 10 && look.quote.left > 10 && look.verse.height >= 4 && look.sign.align === 'right' && look.first.top > 10, JSON.stringify(look));
  await page.goto(`${url}#/page/${plan.id}`);
  await page.getByLabel('Art des Textes').first().waitFor();
  check('Stufen beim Korrigieren', (await page.getByLabel('Art des Textes').nth(0).inputValue()) === 'heading1' && (await page.getByLabel('Art des Textes').nth(1).inputValue()) === 'heading2');
  await page.getByText('Aufbau', { exact: true }).nth(2).click();
  await page.getByRole('switch', { name: 'Im Kasten' }).nth(0).scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await shot('28-aufbau-korrigieren');
  const card = page.locator('details[open]');
  await card.getByRole('switch', { name: 'Im Kasten' }).click();
  await card.getByLabel('Abstand davor').selectOption('2');
  await page.getByRole('button', { name: /^(Speichern|Stimmt so, weiter)$/ }).click();
  await page.waitForTimeout(500);
  const shaped = (await db('pages')).find((p) => p.label === '83').blocks[2].layout;
  check('Aufbau von Hand geändert', shaped.box === 0 && shaped.space === 2, JSON.stringify(shaped));
  await page.goto(`${url}#/page/${rich.id}`);
  const field = page.getByRole('textbox', { name: 'Absatz' }).first();
  await field.waitFor();
  await field.evaluate((el) => { el.focus(); el.setSelectionRange(0, 5); });
  await page.getByRole('button', { name: 'Auswahl kursiv' }).first().click();
  await field.evaluate((el) => el.setSelectionRange(0, 0));
  await page.keyboard.type('Alt');
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${out}/29-korrigieren.png`, fullPage: true });
  await page.getByRole('button', { name: /^(Speichern|Stimmt so, weiter)$/ }).click();
  await page.waitForTimeout(500);
  const edited = (await db('pages')).find((p) => p.label === '71').blocks[0];
  const marked = (key) => edited.styles.filter((s) => s[key]).map((s) => edited.text.slice(s.start, s.end)).join('|');
  check('Auszeichnung bleibt beim Korrigieren am Wort', edited.text.startsWith('Altstadt') && marked('italic') === 'Altstadt' && marked('bold') === 'streng überwacht wurden', JSON.stringify(edited.styles));
  await page.goto(`${url}#/page/${rich.id}`);
  await page.getByRole('button', { name: 'Seitenmenü' }).click();
  await page.getByRole('menuitem', { name: 'Nochmals lesen' }).or(page.getByRole('button', { name: 'Nochmals lesen' })).first().click();
  await page.getByRole('button', { name: 'Nochmals lesen' }).last().click();
  for (let i = 0; i < 120 && ((await db('captures')).length || (await db('pages')).find((p) => p.label === '71').blocks[0].text.startsWith('Alt')); i++) await page.waitForTimeout(500);
  const again = (await db('pages')).filter((p) => p.label === '71');
  check('Seite aus dem Originalfoto nochmals gelesen', again.length === 1 && again[0].id === rich.id && again[0].blocks.map((b) => b.kind).join(' ') === kinds, again[0]?.blocks[0].text.slice(0, 30));

  /* Seite aus einer früheren Version: Foto bleibt, bis der Benutzer entscheidet */
  await page.evaluate((id) => new Promise((done) => { const open = indexedDB.open('ereader'); open.onsuccess = () => { const t = open.result.transaction('pages', 'readwrite'); const s = t.objectStore('pages'); s.get(id).onsuccess = (e) => { const p = e.target.result; p.reviewed = true; p.blocks.forEach((b) => delete b.layout); s.put(p); }; t.oncomplete = () => { open.result.close(); done(); }; }; }), rich.id);
  await keepPhotos();
  const has = async (label) => (await db('pages')).find((p) => p.label === label).scanAssetId !== null;
  check('Foto einer früheren Seite bleibt vorerst', await has('71'));
  await page.goto(`${url}#/book/${book.id}`);
  await page.getByText('Fotos früherer Seiten').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/33-fruehere-fotos.png`, fullPage: true });
  await page.getByRole('button', { name: 'Nur Fotos löschen' }).click();
  await page.getByRole('button', { name: 'Fotos löschen', exact: true }).click();
  await page.getByText('Fotos früherer Seiten').waitFor({ state: 'detached' });
  check('Fotos früherer Seiten gelöscht, Text bleibt', !(await has('71')) && (await db('pages')).find((p) => p.label === '71').blocks.length > 5);
  await page.goto(`${url}#/book/${book.id}`);
  await page.getByRole('button', { name: 'Buchmenü' }).click();
  const [bookPdf] = await Promise.all([page.waitForEvent('download'), page.getByText('Als PDF exportieren').click()]);
  await bookPdf.saveAs(`${out}/buch.pdf`);
  check('Buch als PDF', true);

  /* Serienaufnahme, im Test mit künstlichem Bild ohne Text */
  await page.goto(`${url}#/capture/${book.id}`);
  await page.getByRole('button', { name: 'Serie', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0);
  await shutter.click();
  await page.getByText('1 Foto aufgenommen').waitFor({ timeout: 20_000 });
  await shot('25-kamera');
  await page.getByRole('button', { name: 'Fertig' }).click();
  await page.getByText('kein Text gefunden').waitFor({ timeout: 40_000 });
  check('Foto ohne Text wird nicht ungefragt als Bild abgelegt', (await db('pages')).length === 10);
  await shot('28-kein-text');
  await page.getByRole('button', { name: 'Trotzdem übernehmen' }).click();
  await waitForOcr(11);
  const shotPage = (await db('pages')).find((p) => p.label === null);
  check('Bildseite auf Wunsch übernommen', shotPage?.blocks[0]?.kind === 'image' && !shotPage.reviewed);

  /* Offline */
  await page.goto(`${url}#/library`);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await page.waitForTimeout(500);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('heading', { level: 1, name: 'Bibliothek' }).waitFor();
  check('App startet offline', true);
  await page.goto(`${url}#/capture/${book.id}`);
  await upload('de-14');
  check('Texterkennung offline', true, `${await waitForOcr(12)} s`);
  await page.goto(`${url}#/book/${book.id}`);
  await page.getByText('Doppelt erfasste Seiten').waitFor();
  await page.getByRole('button', { name: 'Behalten' }).first().click();
  await page.getByText('Doppelt erfasste Seiten').waitFor({ state: 'detached' });
  check('Doppelte Seite erkannt und entschieden', (await db('pages')).filter((p) => p.label === '14' && !p.deletedAt).length === 1);

  check('Keine fremden Verbindungen', external.length === 0, external.slice(0, 3).join(' '));
  check('Keine Fehler in der Konsole', problems.length === 0, problems.slice(0, 4).join(' || ').slice(0, 900));
} catch (error) {
  failures++;
  console.log('ABBRUCH', String(error).slice(0, 900));
  const [p] = browser.contexts()[0]?.pages() ?? [];
  console.log(await p?.evaluate(() => document.body.innerText.slice(0, 600)).catch(() => ''));
  await p?.screenshot({ path: `${out}/abbruch.png` }).catch(() => {});
} finally {
  await browser.close();
  server?.kill();
}
console.log(failures ? `${failures} Prüfungen fehlgeschlagen` : 'Alle Prüfungen bestanden');
process.exitCode = failures ? 1 : 0;
