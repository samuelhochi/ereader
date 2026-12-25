import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowDown, ArrowUp, Bold, Eye, ImagePlus, Italic, Plus, ScanText, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { rereadPages } from '../../capture/queue';
import { shiftStyles, splitByStyles, toggleStyle } from '../../capture/styles';
import { resizePhoto } from '../../capture/photo';
import { labelToSortKey } from '../../capture/pageNumber';
import type { Block, Page, TextKind } from '../../domain/types';
import { db } from '../../db/db';
import { loadPages, needsReview, saveAsset } from '../../db/library';
import { trashRecords, updateRecord } from '../../db/repo';
import { go, useFeedback, useSession } from '../app-state';
import { AssetImage, Button, Empty, Field, IconButton, MenuButton, pickFiles, Screen, Sheet } from '../components';
import { pageName } from './BookDetail';

const KIND_LABEL: Record<TextKind, string> = { paragraph: 'Absatz', heading: 'Überschrift', item: 'Aufzählungspunkt', caption: 'Bildlegende', footnote: 'Fussnote' };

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
              <select aria-label="Art des Textes" className="mr-auto min-h-11 bg-transparent text-sm" value={block.kind}
                onChange={(e) => { const kind = e.target.value as TextKind; setBlocks((l) => l.map((b, k) => (k === i && b.kind !== 'image' ? { ...b, kind } : b))); }}>
                {(Object.keys(KIND_LABEL) as TextKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            )}
            {(block.kind === 'paragraph' || block.kind === 'item') && (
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
            <textarea ref={(el) => { if (el) fields.current.set(i, el); else fields.current.delete(i); }} className="field field-sizing-content leading-relaxed" lang="de" aria-label={KIND_LABEL[block.kind]} rows={2} value={block.text} onChange={(e) => setText(i, e.target.value)} />
            {hint === i && <p role="status" className="mt-1 text-sm text-muted">Markiere zuerst die Wörter im Text.</p>}
            {!!block.styles?.length && (
              <p className="mt-2 text-sm text-muted">So erscheint es: {splitByStyles(block.text, 0, block.styles).map((t, k) => <span key={k} className={`text-ink ${t.bold ? 'font-bold' : ''} ${t.italic ? 'italic' : ''}`}>{t.text}</span>)}</p>
            )}
            </>
          )}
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
