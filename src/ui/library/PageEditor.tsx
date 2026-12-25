import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowDown, ArrowUp, Bold, ChevronDown, Eye, ImagePlus, Italic, Plus, ScanText, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { rereadPages } from '../../capture/queue';
import { shiftStyles, splitByStyles, toggleStyle } from '../../capture/styles';
import { resizePhoto } from '../../capture/photo';
import { labelToSortKey } from '../../capture/pageNumber';
import type { Block, Layout, Page, TextKind } from '../../domain/types';
import { db } from '../../db/db';
import { loadPages, needsReview, releaseScans, saveAsset } from '../../db/library';
import { trashRecords, updateRecord } from '../../db/repo';
import { go, useFeedback, useSession } from '../app-state';
import { AssetImage, Button, Empty, Field, IconButton, MenuButton, pickFiles, Screen, Sheet, Toggle } from '../components';
import { pageName } from './BookDetail';

/** Überschriften gibt es in drei Stufen, darum steht die Stufe mit in der Auswahl. */
const KINDS: Array<{ value: string; label: string; kind: TextKind; level?: 1 | 2 | 3 }> = [
  { value: 'paragraph', label: 'Absatz', kind: 'paragraph' },
  { value: 'heading1', label: 'Titel', kind: 'heading', level: 1 },
  { value: 'heading2', label: 'Untertitel', kind: 'heading', level: 2 },
  { value: 'heading3', label: 'Zwischentitel', kind: 'heading', level: 3 },
  { value: 'item', label: 'Aufzählungspunkt', kind: 'item' },
  { value: 'caption', label: 'Bildlegende', kind: 'caption' },
  { value: 'footnote', label: 'Fussnote', kind: 'footnote' },
];
const kindValue = (b: Exclude<Block, { kind: 'image' }>) => (b.kind === 'heading' ? `heading${b.layout?.level ?? 2}` : b.kind);

/** Nächste freie Kastennummer, oder die des Nachbarn, damit beide im selben Kasten stehen. */
const boxFor = (blocks: Block[], i: number) => blocks[i - 1]?.layout?.box ?? blocks[i + 1]?.layout?.box ?? Math.max(-1, ...blocks.map((b) => b.layout?.box ?? -1)) + 1;

function LayoutControls({ block, box, onChange }: { block: Block; box: number; onChange: (patch: Partial<Layout>) => void }) {
  const layout = block.layout ?? {};
  const select = 'field min-h-11 w-full';
  return (
    <details className="mt-2">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm text-muted"><span>Aufbau</span><ChevronDown size={16} className="ml-1" aria-hidden /></summary>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-sm">Abstand davor
          <select className={select} value={layout.space ?? 0} onChange={(e) => onChange({ space: Number(e.target.value) || undefined })}>
            {[[0, 'Keiner'], [0.25, 'Klein'], [0.5, 'Halbe Zeile'], [1, 'Eine Zeile'], [1.5, '1½ Zeilen'], [2, 'Zwei Zeilen'], [2.5, '2½ Zeilen'], [3, 'Drei Zeilen']].map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
        </label>
        <label className="text-sm">Ausrichtung
          <select className={select} value={layout.align ?? 'left'} onChange={(e) => onChange({ align: e.target.value === 'left' ? undefined : e.target.value as Layout['align'] })}>
            <option value="left">Links</option><option value="center">Mitte</option><option value="right">Rechts</option>
          </select>
        </label>
      </div>
      {block.kind === 'paragraph' && <Toggle label="Erste Zeile einziehen" checked={!!layout.indent} onChange={(on) => onChange({ indent: on || undefined })} />}
      {(block.kind === 'paragraph' || block.kind === 'item') && <Toggle label="Ganzen Block einrücken" checked={!!layout.inset} onChange={(on) => onChange({ inset: on ? 2 : undefined })} />}
      <Toggle label="Im Kasten" checked={layout.box !== undefined} onChange={(on) => onChange({ box: on ? box : undefined })} />
      <Toggle label="Linie darüber" checked={!!layout.rule} onChange={(on) => onChange({ rule: on || undefined })} />
    </details>
  );
}

export function PageEditor({ id }: { id: string }) {
  const page = useLiveQuery(async () => (await db.pages.get(id)) ?? null, [id]);
  if (page === undefined) return null;
  if (!page || page.deletedAt) return <Screen title="Seite" back={() => go('library')}><Empty title="Diese Seite gibt es nicht mehr" /></Screen>;
  return <Editor key={`${page.id}:${page.version}`} page={page} />;
}

function Editor({ page }: { page: Page }) {
  const { run, confirm } = useFeedback();
  const { canEdit } = useSession();
  const [label, setLabel] = useState(page.label ?? '');
  const [header, setHeader] = useState(page.header ?? '');
  const [blocks, setBlocks] = useState<Block[]>(page.blocks);
  const [scan, setScan] = useState(false);
  const dirty = label !== (page.label ?? '') || header !== (page.header ?? '') || JSON.stringify(blocks) !== JSON.stringify(page.blocks);
  const sortKey = label.trim() ? labelToSortKey(label) : null;
  const invalid = label.trim() !== '' && sortKey === null;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const back = async () => {
    if (!dirty || (await confirm({ title: 'Änderungen verwerfen?', text: 'Deine Korrekturen an dieser Seite sind noch nicht gespeichert.', action: 'Verwerfen', danger: true }))) go(`book/${page.bookId}`);
  };
  const setText = (i: number, text: string) => setBlocks((list) => list.map((b, k) => (k === i && b.kind !== 'image' ? { ...b, text, ...(b.styles && { styles: shiftStyles(b.text, text, b.styles) }) } : k === i && b.kind === 'image' ? { ...b, alt: text } : b)));
  const fields = useRef(new Map<number, HTMLTextAreaElement>());
  const [hint, setHint] = useState(-1);
  const toggle = (i: number, key: 'bold' | 'italic') => {
    const field = fields.current.get(i);
    if (!field) return;
    const { selectionStart: from, selectionEnd: to } = field;
    setHint(from === to ? i : -1);
    if (from !== to) setBlocks((l) => l.map((b, k) => (k === i && b.kind !== 'image' ? { ...b, styles: toggleStyle(b.styles, from, to, key) } : b)));
  };
  const setLayout = (i: number, patch: Partial<Layout>) => setBlocks((l) => l.map((b, k) => {
    if (k !== i) return b;
    // Ohne leere Angaben, damit eine zurückgenommene Änderung nicht als Änderung gilt.
    return { ...b, layout: Object.fromEntries(Object.entries({ ...b.layout, ...patch }).filter(([, v]) => v !== undefined)) as Layout };
  }));
  const move = (i: number, by: number) => setBlocks((list) => {
    const next = [...list];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item!);
    return next;
  });

  const save = () => run(async () => {
    const cleaned = blocks.filter((b) => b.kind === 'image' || b.text.trim() !== '')
      .map((b) => { if (b.kind === 'image' || b.styles?.length) return b; const { styles: _, ...rest } = b; return rest; });
    await updateRecord('pages', page.id, {
      label: label.trim() || null, sortKey, header: header.trim() || null, blocks: cleaned, reviewed: true,
      numberSource: label.trim() === (page.label ?? '') ? page.numberSource : label.trim() ? 'manual' : 'missing',
    }, { undo: 'Seite bearbeitet' });
    await releaseScans();
    const next = (await loadPages(page.bookId)).find((p) => p.id !== page.id && needsReview(p));
    go(next && !page.reviewed ? `page/${next.id}` : `book/${page.bookId}`);
  }, 'Seite gespeichert');

  const reread = async () => {
    if (!(await confirm({ title: 'Seite nochmals lesen?', text: 'Die App liest das gespeicherte Originalfoto neu und ersetzt den Text dieser Seite.', action: 'Nochmals lesen' }))) return;
    if (await run(() => rereadPages([page]), 'Seite wird nochmals gelesen')) go(`book/${page.bookId}`);
  };
  const addImage = () => run(async () => {
    const [file] = await pickFiles('image/*');
    if (!file) return;
    const assetId = await saveAsset(await resizePhoto(file, 1600), 'illustration', page.bookId);
    setBlocks((b) => [...b, { kind: 'image', assetId, alt: 'Abbildung aus dem Buch' }]);
  });

  return (
    <Screen title={pageName(page)} back={() => void back()} actions={
      <>
        {page.scanAssetId && <IconButton icon={Eye} label="Originalfoto ansehen" onClick={() => setScan(true)} />}
        {canEdit && <MenuButton label="Seitenmenü" items={[...(page.scanAssetId ? [{ label: 'Nochmals lesen', icon: ScanText, onSelect: () => void reread() }] : []), {
          label: 'In den Papierkorb', icon: Trash2, danger: true,
          onSelect: () => void run(() => trashRecords('pages', [page.id], { undo: 'Seite gelöscht' }), 'Seite in den Papierkorb gelegt', { undoable: true }).then((ok) => ok && go(`book/${page.bookId}`)),
        }]} />}
      </>
    }>
      {!page.reviewed && (
        <p className="mb-4 rounded-xl bg-accent-soft p-3 text-sm">
          {page.numberSource === 'missing' ? 'Die Seitenzahl wurde nicht erkannt. Bitte ergänze sie.'
            : page.numberSource === 'inferred' ? 'Die Seitenzahl wurde aus den Nachbarseiten ergänzt. Bitte kurz prüfen.'
              : `Bitte kurz prüfen. Sicherheit der Texterkennung: ${page.confidence} %.`}
        </p>
      )}
      <Field label="Seitenzahl" hint={invalid ? undefined : 'Arabisch (45) oder römisch (xii). Bestimmt die Position im Buch.'}>
        <input className="field max-w-40" value={label} aria-invalid={invalid} maxLength={12} onChange={(e) => setLabel(e.target.value)} />
        {invalid && <span role="alert" className="mt-1 block text-sm text-danger">Bitte gib eine Zahl von 1 bis 9999 oder eine römische Zahl ein.</span>}
      </Field>
      <Field label="Seitentitel" hint="Steht im Buch über dem Text und nennt oft das Kapitel. Erscheint nur einmal, als Überschrift am Anfang des Kapitels.">
        <input className="field" value={header} maxLength={120} onChange={(e) => setHeader(e.target.value)} />
      </Field>

      {blocks.map((block, i) => (
        <div key={i} className="mb-4 rounded-xl border border-line p-3">
          <div className="mb-1 flex items-center text-muted">
            {block.kind === 'image' ? <span className="mr-auto text-sm">Abbildung</span> : (
              <select aria-label="Art des Textes" className="mr-auto min-h-11 bg-transparent text-sm" value={kindValue(block)}
                onChange={(e) => {
                  const { kind, level } = KINDS.find((k) => k.value === e.target.value)!;
                  setBlocks((l) => l.map((b, k) => { if (k !== i || b.kind === 'image') return b; const { level: _, ...rest } = b.layout ?? {}; return { ...b, kind, ...((b.layout || level) && { layout: { ...rest, ...(level && { level }) } }) }; }));
                }}>
                {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            )}
            {block.kind !== 'image' && block.kind !== 'footnote' && (
              <>
                <IconButton size={18} icon={Bold} label="Auswahl fett" onMouseDown={(e) => e.preventDefault()} onClick={() => toggle(i, 'bold')} />
                <IconButton size={18} icon={Italic} label="Auswahl kursiv" onMouseDown={(e) => e.preventDefault()} onClick={() => toggle(i, 'italic')} />
              </>
            )}
            <IconButton size={18} icon={ArrowUp} label="Nach oben" disabled={i === 0} onClick={() => move(i, -1)} />
            <IconButton size={18} icon={ArrowDown} label="Nach unten" disabled={i === blocks.length - 1} onClick={() => move(i, 1)} />
            <IconButton size={18} icon={Trash2} label="Entfernen" onClick={() => setBlocks((l) => l.filter((_, k) => k !== i))} />
          </div>
          {block.kind === 'image' ? (
            <>
              <AssetImage id={block.assetId} alt={block.alt} className="mx-auto mb-2 max-h-72 rounded" />
              <input className="field" aria-label="Bildbeschreibung" value={block.alt} onChange={(e) => setText(i, e.target.value)} />
            </>
          ) : (
            <>
            <textarea ref={(el) => { if (el) fields.current.set(i, el); else fields.current.delete(i); }} className="field field-sizing-content leading-relaxed" lang="de" aria-label={KINDS.find((k) => k.value === kindValue(block))!.label} rows={2} value={block.text} onChange={(e) => setText(i, e.target.value)} />
            {hint === i && <p role="status" className="mt-1 text-sm text-muted">Markiere zuerst die Wörter im Text.</p>}
            {!!block.styles?.length && (
              <p className="mt-2 text-sm text-muted">So erscheint es: {splitByStyles(block.text, 0, block.styles).map((t, k) => <span key={k} className={`text-ink ${t.bold ? 'font-bold' : ''} ${t.italic ? 'italic' : ''}`}>{t.text}</span>)}</p>
            )}
            </>
          )}
          {canEdit && block.kind !== 'footnote' && <LayoutControls block={block} box={boxFor(blocks, i)} onChange={(patch) => setLayout(i, patch)} />}
        </div>
      ))}
      {canEdit && (
        <>
          <div className="mb-6 flex flex-wrap gap-2">
            <Button icon={Plus} onClick={() => setBlocks((b) => [...b, { kind: 'paragraph', text: '' }])}>Absatz</Button>
            <Button icon={ImagePlus} onClick={() => void addImage()}>Abbildung</Button>
          </div>
          <Button variant="primary" className="w-full" disabled={invalid || (!dirty && page.reviewed)} onClick={() => void save()}>{page.reviewed ? 'Speichern' : 'Stimmt so, weiter'}</Button>
        </>
      )}
      {scan && page.scanAssetId && (
        <Sheet title="Originalfoto" wide onClose={() => setScan(false)}><AssetImage id={page.scanAssetId} alt="Originalfoto der Buchseite" className="w-full rounded" /></Sheet>
      )}
    </Screen>
  );
}
