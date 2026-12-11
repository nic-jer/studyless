// "Importieren" — own screen: drop files or open the file picker, then continue in the import dialog.
import { h } from '../lib/render.js';
import { icon, pageHead, toast } from './ui.js';
import { pickImportFiles, readDroppedFiles, openImportDialog, hasDroppable } from './importDialog.js';

export function mount() {
  const zone = h('div', { class: 'import-zone', 'data-dropzone': '' },
    h('div', { class: 'iz-icon' }, icon('download', 30)),
    h('div', { class: 'iz-title' }, 'Dateien hierher ziehen'),
    h('div', { class: 'iz-or' }, 'oder'),
    h('button', { class: 'btn primary', type: 'button', onClick: choose }, icon('file', 14), 'Dateien auswählen'),
    h('div', { class: 'iz-formats' }, '.apkg, .txt, .csv, .tsv'));

  async function choose() {
    const files = await pickImportFiles();
    if (files.length) openImportDialog(files);
  }
  let depth = 0;
  zone.addEventListener('dragenter', (e) => { if (hasDroppable(e)) { depth++; zone.classList.add('over'); e.preventDefault(); } });
  zone.addEventListener('dragover', (e) => { if (hasDroppable(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  zone.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove('over'); });
  zone.addEventListener('drop', async (e) => {
    e.preventDefault(); e.stopPropagation();
    depth = 0; zone.classList.remove('over');
    const files = await readDroppedFiles(e.dataTransfer?.files || []);
    if (!files.length) { toast('Nur .apkg, .txt, .csv, .tsv.'); return; }
    openImportDialog(files);
  });
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });

  return { el: h('div', { class: 'page import-page' }, pageHead({ iconName: 'download', title: 'Importieren' }), zone), noRerender: true };
}
