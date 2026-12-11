// Import dialog: .txt / .csv / .tsv (Anki text export) → deck + exam.
import { h, cardField } from '../lib/render.js';
import * as store from '../lib/store.js';
import { parseTxt, findDuplicates, separatorLabel } from '../lib/importer.js';
import { parseApkg } from '../lib/apkg.js';
import { putBlob } from '../lib/blobs.js';
import { dayNumberFromISO, dayNumber, formatDateDe, isoFromDayNumber } from '../lib/dates.js';
import { icon, openDialog, select, field, toast, nav } from './ui.js';
import { deckExamFields } from './decks.js';
import { examById, examDaysLeft, dayStartOf } from './calc.js';

/** Decode a File's bytes (UTF-8 with BOM / UTF-16 LE/BE BOM aware). */
export async function readFileText(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let enc = 'utf-8';
  let off = 0;
  if (buf[0] === 0xFF && buf[1] === 0xFE) { enc = 'utf-16le'; off = 2; }
  else if (buf[0] === 0xFE && buf[1] === 0xFF) { enc = 'utf-16be'; off = 2; }
  else if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) off = 3;
  return new TextDecoder(enc).decode(buf.subarray(off));
}

export function hasDroppable(e) {
  const t = e.dataTransfer?.types;
  return !!t && [...t].includes('Files');
}

export async function pickImportFiles() {
  if (window.api?.openTxt) return (await window.api.openTxt()) || [];
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept: '.apkg,.colpkg,.txt,.csv,.tsv,text/*', multiple: true, style: 'display:none' });
    inp.addEventListener('change', async () => {
      const out = [];
      for (const f of inp.files) out.push(/\.(apkg|colpkg)$/i.test(f.name) ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : { name: f.name, content: await readFileText(f) });
      inp.remove();
      resolve(out);
    });
    inp.addEventListener('cancel', () => { inp.remove(); resolve([]); });
    document.body.append(inp);
    inp.click();
  });
}

/** Files from a drop event → queue entries ([{ name, content | bytes }]); unsupported types are skipped. */
export async function readDroppedFiles(list) {
  const files = [];
  for (const f of [...list]) {
    if (/\.(apkg|colpkg)$/i.test(f.name)) { files.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }); continue; }
    if (!/\.(txt|csv|tsv|text)$/i.test(f.name) && f.type && !f.type.startsWith('text/')) continue;
    files.push({ name: f.name, content: await readFileText(f) });
  }
  return files;
}

/** Expand Anki packages into one queue entry per contained deck (pre-parsed). */
async function expandFiles(files) {
  const out = [];
  for (const f of files) {
    if (!f.bytes) { out.push(f); continue; }
    try {
      const pkg = await parseApkg(f.bytes, { putBlob });
      if (!pkg.decks.length) { toast(`${f.name}: keine Karten gefunden`, { kind: 'warn' }); continue; }
      for (const d of pkg.decks) {
        out.push({ name: f.name, apkg: true, deckPath: d.path, skippedMedia: pkg.skippedMedia, occlusion: pkg.occlusion, parsed: { cards: d.cards.map((c, i) => ({ ...c, line: i + 1 })), separator: null, errors: [], deckHint: d.name } });
      }
    } catch (error) {
      toast(`${f.name}: ${error?.message || 'Anki-Paket konnte nicht gelesen werden'}`, { kind: 'warn', duration: 8000 });
    }
  }
  return out;
}

const baseName = (n) => n.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();

let active = null;

/**
 * Open the import dialog. `files` = [{name, content}]; when omitted a file picker opens first.
 */
export async function openImportDialog(files) {
  if (active) { if (files?.length) active.addFiles(await expandFiles(files)); return; }
  if (!files || !files.length) { nav.go('import'); return; } // the import screen collects the files first
  files = await expandFiles(files);
  if (!files.length) return;
  const queue = [...files];
  let idx = 0;
  let imported = 0;
  let skipped = 0;
  const importedDeckIds = new Set();

  const dlg = openDialog({
    title: 'Karten importieren', subtitle: 'Anki-Paket (.apkg) oder Textdatei (.txt, .csv, .tsv)', width: 760,
    body: h('div'), footer: null, onClose: () => { active = null; },
  });
  active = { addFiles(f) { queue.push(...f); renderFile(); } };
  renderFile();

  function renderFile() {
    const file = queue[idx];
    const data = store.getData();
    let sepChoice = 'auto';
    let parsed = file.parsed || parseTxt(file.content);

    const fieldsHost = h('div');
    let fields = null;
    const previewHost = h('div', { class: 'pv-table' });
    const infoHost = h('div');
    const errHost = h('div');
    const footNote = h('span', { class: 'note' });
    const importBtn = h('button', { class: 'btn primary', onClick: doImport }, 'Importieren');

    const sepSel = select({
      options: [{ value: 'auto', label: 'Automatisch' }, { value: '\t', label: 'Tab' }, { value: ';', label: 'Semikolon' }, { value: '|', label: '|' }, { value: ',', label: 'Komma' }],
      value: 'auto', ariaLabel: 'Trennzeichen',
      onChange: (v) => { sepChoice = v; reparse(); },
    });
    sepSel.el.classList.add('sm');
    sepSel.el.style.width = '150px';

    const meta = h('div', { class: 'fmeta' });
    const dropbox = h('div', { class: 'dropbox' },
      icon(file.apkg ? 'layers' : 'file', 28, 'big-ico'),
      h('div', { class: 'grow' }, h('div', { class: 'fname ellip' }, file.apkg ? `${file.name} › ${file.deckPath.split('::').join(' › ')}` : file.name), meta),
      file.apkg ? null : sepSel.el,
      h('button', { class: 'btn sm', onClick: async () => { const f = await expandFiles(await pickImportFiles()); if (f.length) { queue.splice(idx, 1, ...f); renderFile(); } } }, 'Andere Datei'));

    function reparse() {
      if (file.parsed) return;
      parsed = parseTxt(file.content, sepChoice === 'auto' ? {} : { separator: sepChoice });
      paint();
    }

    function dupSet() {
      const v = fields.getValue();
      const existing = v.deckId ? data.cards.filter((c) => c.deckId === v.deckId) : [];
      // image cards share their title; they count as duplicates only with the same image and target mask
      const key = (c) => (c.kind === 'occlusion' ? `${c.front}\u0000${c.occlusion}` : c.front);
      return findDuplicates(parsed.cards.map((c) => ({ ...c, front: key(c) })), existing.map((c) => ({ ...c, front: key(c) })));
    }

    function paint() {
      if (file.apkg) {
        const o = file.occlusion || {};
        const occ = [o.cards ? `${o.cards} Bildkarten` : '', o.skipped ? `${o.skipped} Bildkarten übersprungen` : '', o.enhanced ? `${o.enhanced} IO Enhanced nicht unterstützt` : ''].filter(Boolean);
        meta.textContent = [`Anki-Paket, ${parsed.cards.length} Karten`, ...occ, 'Lernstand startet neu', file.skippedMedia ? `${file.skippedMedia} Medien übersprungen` : ''].filter(Boolean).join(', ');
      }
      else {
        const lines = file.content.split(/\r?\n/).filter((l) => l.trim()).length;
        meta.textContent = `${lines} Zeilen, Trennzeichen erkannt: ${separatorLabel(parsed.separator)}${parsed.errors.length ? `, ${parsed.errors.length} nicht lesbar` : ''}`;
      }

      // preview
      previewHost.textContent = '';
      previewHost.append(h('div', { class: 'pv-row head' }, h('span', null, '#'), h('span', null, 'Vorderseite'), h('span', null, 'Rückseite')));
      parsed.cards.slice(0, 5).forEach((c, i) => previewHost.append(h('div', { class: 'pv-row' },
        h('span', { class: 'n' }, String(i + 1)), cardField(c.front, 't'), cardField(c.back, 't b'))));
      if (!parsed.cards.length) previewHost.append(h('div', { class: 'pv-more' }, 'Keine Karten erkannt. Prüfe das Trennzeichen oder die Datei.'));
      else if (parsed.cards.length > 5) previewHost.append(h('div', { class: 'pv-more' }, `… und ${parsed.cards.length - 5} weitere`));

      // errors
      errHost.textContent = '';
      if (parsed.errors.length) {
        errHost.append(h('details', { class: 'errors' },
          h('summary', null, icon('info', 14), `${parsed.errors.length} ${parsed.errors.length === 1 ? 'Zeile wurde' : 'Zeilen wurden'} übersprungen`, icon('chevD', 12, 'chev')),
          h('ul', null, parsed.errors.slice(0, 50).map((er) => h('li', null, h('b', null, `Zeile ${er.line}`), h('span', { class: 'ellip' }, er.text))))));
      }

      const dups = dupSet();
      const nNew = parsed.cards.length - dups.size;
      importBtn.textContent = `${nNew} ${nNew === 1 ? 'Karte' : 'Karten'} importieren`;
      importBtn.disabled = nNew <= 0;
      footNote.textContent = dups.size ? `${dups.size} ${dups.size === 1 ? 'Duplikat wird' : 'Duplikate werden'} übersprungen` : (parsed.cards.length ? 'Keine Duplikate' : '');

      // pacing info
      infoHost.textContent = '';
      const v = fields.getValue();
      const exam = examById(data, v.examId);
      if (exam && parsed.cards.length) {
        const left = examDaysLeft(data, exam);
        const max = data.settings.maxNewPerDay;
        const existingNew = data.cards.filter((c) => c.state === 'new' && !c.suspended && data.decks.some((d) => d.id === c.deckId && d.examId === exam.id)).length;
        let text; let warn = false;
        if (left > 1) {
          const days = left - 1;
          const perDay = Math.ceil((nNew + existingNew) / days);
          const last = formatDateDe(isoFromDayNumber(dayNumberFromISO(exam.date) - 1)).slice(0, 5) + '.';
          text = `Bis zur ${exam.title.includes('Klausur') ? 'Klausur' : 'Prüfung'} bleiben ${days} Lerntage: etwa ${perDay} ${perDay === 1 ? 'neue Karte' : 'neue Karten'} pro Tag, letzte Wiederholung am ${last}`;
          if (perDay > max) { text += ` Das liegt über deinem Tageslimit von ${max} – erhöhe es in den Einstellungen oder verschiebe Karten.`; warn = true; } else text += '';
        } else if (left >= 0) {
          text = `Die Prüfung ist ${left === 0 ? 'heute' : 'morgen'}. Neue Karten werden mit dem Tageslimit von ${max} eingeplant und sofort auf den Termin ausgerichtet.`;
          warn = true;
        } else {
          text = `Diese Prüfung liegt in der Vergangenheit – es gilt das normale Tageslimit von ${max} neuen Karten pro Tag.`;
        }
        infoHost.append(h('div', { class: `infobox ${warn ? 'warn' : ''}` }, icon('info', 16), h('span', null, text)));
      }
    }

    const qn = queue.length > 1 ? `Datei ${idx + 1} von ${queue.length}` : '';
    const hintName = parsed.deckHint || baseName(file.name);
    const existingMatch = data.decks.find((d) => d.name.toLowerCase() === hintName.toLowerCase());
    fields = deckExamFields({ initialDeckId: existingMatch?.id || null, newName: existingMatch ? '' : hintName, onChange: paint });
    fieldsHost.append(fields.el);

    dlg.setBody(dropbox, fieldsHost, previewHost, errHost, infoHost);
    dlg.setFooter(
      footNote,
      qn ? h('span', { class: 'queue-note' }, qn) : null,
      h('button', { class: 'btn', onClick: () => dlg.close() }, 'Abbrechen'),
      queue.length > 1 && idx < queue.length - 1 ? h('button', { class: 'btn', onClick: () => { idx++; renderFile(); } }, 'Überspringen') : null,
      importBtn);
    paint();

    function doImport() {
      if (!fields.validate()) return;
      const dups = dupSet();
      const items = parsed.cards.filter((_, i) => !dups.has(i)).map((c) => (c.kind === 'occlusion' ? { front: c.front, back: c.back, kind: 'occlusion', occlusion: c.occlusion } : { front: c.front, back: c.back }));
      if (!items.length) return;
      const v = fields.getValue();
      const createdDeck = v.isNew;
      const cardIdsBefore = new Set(data.cards.map((card) => card.id));
      const deckId = fields.commit();
      let ids;
      try {
        ids = store.addCards(deckId, items);
      } catch (error) {
        const partialIds = store.getData().cards.filter((card) => !cardIdsBefore.has(card.id)).map((card) => card.id);
        if (partialIds.length) store.deleteCards(partialIds);
        if (createdDeck) store.removeDeckNow(deckId);
        const importError = openDialog({
          title: 'Import fehlgeschlagen', width: 460,
          body: h('div', { class: 'dlg-text' }, error?.message || 'Die Karten konnten nicht gespeichert werden.'),
          footer: [h('span', { class: 'spacer' }), h('button', { class: 'btn primary', onClick: () => importError.close() }, 'Schliessen')],
        });
        return;
      }
      imported += ids.length;
      skipped += parsed.errors.length + dups.size;
      importedDeckIds.add(deckId);
      const n = ids.length;
      toast(`${n} ${n === 1 ? 'Karte' : 'Karten'} importiert`, {
        action: {
          label: 'Rückgängig',
          onClick: () => {
            store.deleteCards(ids);
            if (createdDeck) store.removeDeckNow(deckId);
            toast('Import rückgängig gemacht');
          },
        },
      });
      if (idx < queue.length - 1) { idx++; renderFile(); }
      else {
        dlg.close();
        const names = [...importedDeckIds].map((id) => store.getData().decks.find((deck) => deck.id === id)?.name).filter(Boolean);
        const result = openDialog({
          title: 'Import erfolgreich', width: 480,
          body: h('div', { class: 'dlg-text' },
            `${imported} ${imported === 1 ? 'Karte wurde' : 'Karten wurden'} importiert${names.length ? ` in ${names.join(', ')}` : ''}.`,
            skipped ? ` ${skipped} ${skipped === 1 ? 'Eintrag wurde' : 'Einträge wurden'} als Duplikat oder ungültige Zeile übersprungen.` : ''),
          footer: [
            h('span', { class: 'spacer' }),
            h('button', { class: 'btn', onClick: () => result.close() }, 'Schliessen'),
            h('button', { class: 'btn primary', onClick: () => { result.close(); if (!document.querySelector('.session')) nav.go('decks', names.length === 1 ? { deckId: [...importedDeckIds][0] } : {}); } }, 'Deck ansehen'),
          ],
        });
      }
    }
  }
}
