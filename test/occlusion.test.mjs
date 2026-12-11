import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import {
  parseOcclusion, serializeOcclusion, cardsFromMasks, syncCards, siblingsOf, masksFor, targetsOf, titleOf, MAX_OCCLUSION_CHARS,
  hitTest, bounds, unionBounds, normalize, polyArea, isTooSmall, moveMasks, resizeBox, shapeAttrs, groupMasks, ungroupMasks, duplicateMasks, expandGroups, imageSize, fitSize, MIN_SIZE,
} from '../src/renderer/lib/occlusion.js';
import { validateOperation } from '../src/renderer/lib/oplog.js';
import { parseApkg, parseOcclusionField } from '../src/renderer/lib/apkg.js';

const BLOB = 'b'.repeat(64);
const rect = (id, x, y, w, h, group = '') => ({ id, type: 'rect', points: [x, y, w, h], group });
const masks3 = () => [rect('m1', 0.1, 0.1, 0.2, 0.1), { id: 'm2', type: 'ellipse', points: [0.5, 0.5, 0.2, 0.2], group: 'g1' }, rect('m3', 0.7, 0.1, 0.1, 0.1, 'g1'), { id: 'm4', type: 'poly', points: [0.1, 0.6, 0.3, 0.6, 0.2, 0.9], group: '' }];

test('parse: tolerant, validates, repairs target and ids', () => {
  assert.equal(parseOcclusion('{kaputt'), null);
  assert.equal(parseOcclusion(''), null);
  assert.equal(parseOcclusion({ blob: 'x', masks: [] }), null);
  assert.equal(parseOcclusion({ blob: BLOB, masks: [] }), null);
  const o = parseOcclusion({ blob: BLOB, w: 100, h: 'x', mode: 'zzz', target: 'gibt-es-nicht', masks: [
    { type: 'rect', points: [0.1, 0.1, 0.2, 0.2] }, { id: 'a', type: 'star', points: [] }, { id: 'a', type: 'rect', points: [0, 0, 0, 1] },
    { id: 'a', type: 'ellipse', points: [0, 0, 2, 0.5] }, { id: 'a', type: 'poly', points: [0, 0, 1, 1] }, { id: 'a', type: 'poly', points: [0, 0, 1, 0, 1, 1], group: 3 }] });
  assert.equal(o.masks.length, 3);
  assert.deepEqual(o.masks.map((m) => m.id), ['m1', 'a', 'a_']);
  assert.deepEqual(o.masks[1].points, [0, 0, 1, 0.5]);   // clamped
  assert.equal(o.masks[2].group, '3');
  assert.equal(o.mode, 'one'); assert.equal(o.h, 0); assert.equal(o.w, 100);
  assert.equal(o.target, 'm1');
});

test('serialize: compact, 4 decimals, round trip, limit', () => {
  const spec = { blob: BLOB, w: 800.4, h: 600, masks: [rect('m1', 0.123456789, 0.1, 0.2, 0.2)], target: 'm1', mode: 'all' };
  const s = serializeOcclusion(spec);
  assert.ok(!s.includes('"group"'));
  assert.deepEqual(JSON.parse(s).masks[0].points, [0.1235, 0.1, 0.2, 0.2]);
  assert.equal(parseOcclusion(s).mode, 'all');
  assert.equal(JSON.parse(s).w, 800);
  const many = Array.from({ length: 200 }, (_, i) => ({ id: `m${i + 1}`, type: 'poly', points: Array(12).fill(0.1234) }));
  assert.throws(() => serializeOcclusion({ blob: BLOB, w: 1, h: 1, masks: many, target: 'm1', mode: 'one' }), /Zu viele/);
  const ok = Array.from({ length: 100 }, (_, i) => rect(`m${i + 1}`, 0.1, 0.1, 0.1, 0.1));
  assert.ok(serializeOcclusion({ blob: BLOB, masks: ok, target: 'm1' }).length <= MAX_OCCLUSION_CHARS);
});

test('cardsFromMasks: one card per mask or group, stable order, both modes', () => {
  const cards = cardsFromMasks({ blob: BLOB, w: 400, h: 300, masks: masks3(), mode: 'one', title: 'Herz', back: 'Extra' });
  assert.equal(cards.length, 3); // m1, group g1, m4
  assert.deepEqual(cards.map((c) => c.front), ['Herz · 1', 'Herz · 2', 'Herz · 3']);
  assert.deepEqual(cards.map((c) => JSON.parse(c.occlusion).target), ['m1', 'g1', 'm4']);
  assert.ok(cards.every((c) => c.kind === 'occlusion' && c.back === 'Extra'));
  const all = cardsFromMasks({ blob: BLOB, masks: masks3(), mode: 'all' });
  assert.ok(all.every((c) => JSON.parse(c.occlusion).mode === 'all'));
  assert.equal(all[0].front, 'Bildkarte · 1');
  const single = cardsFromMasks({ blob: BLOB, masks: [rect('m1', 0, 0, 0.5, 0.5)], title: ' Titel ' });
  assert.equal(single[0].front, 'Titel');
  assert.equal(titleOf('Herz · 2', 3), 'Herz'); assert.equal(titleOf('Kap · 2', 1), 'Kap · 2');
  assert.deepEqual(targetsOf(masks3()).map((t) => t.maskIds), [['m1'], ['m2', 'm3'], ['m4']]);
});

test('syncCards: kept targets keep id and learning state, new and removed targets', () => {
  const spec = { blob: BLOB, w: 400, h: 300, masks: masks3(), mode: 'one', title: 'Herz', back: '' };
  const existing = cardsFromMasks(spec).map((c, i) => ({ ...c, id: `c${i + 1}`, deckId: 'd1', reps: 5 + i, state: 'review' }));
  // unchanged → no patches
  let r = syncCards(existing, spec);
  assert.deepEqual(r.keep.map((k) => [k.id, Object.keys(k.patch).length]), [['c1', 0], ['c2', 0], ['c3', 0]]);
  assert.equal(r.add.length, 0); assert.equal(r.remove.length, 0);
  // move a mask, retitle, drop m4, add m5 → c1/c2 kept (patched), c3 removed, one new card
  const masks = [rect('m1', 0.2, 0.2, 0.2, 0.1), ...masks3().slice(1, 3), rect('m5', 0.4, 0.8, 0.1, 0.1)];
  r = syncCards(existing, { ...spec, masks, title: 'Aorta', back: 'Neu' });
  assert.deepEqual(r.keep.map((k) => k.id), ['c1', 'c2']);
  assert.ok(r.keep.every((k) => k.patch.occlusion && k.patch.front && k.patch.back === 'Neu'));
  assert.equal(r.keep[0].patch.front, 'Aorta · 1');
  assert.deepEqual(r.remove, ['c3']);
  assert.equal(r.add.length, 1); assert.equal(JSON.parse(r.add[0].occlusion).target, 'm5');
  // dissolving the group changes its target → old card removed, two new cards
  r = syncCards(existing, { ...spec, masks: masks3().map((m) => ({ ...m, group: '' })) });
  assert.deepEqual(r.remove, ['c2']); assert.equal(r.add.length, 2);
  // basic cards in the list are converted
  r = syncCards([{ id: 'x', front: 'a', back: 'b', kind: 'basic' }], spec);
  assert.deepEqual(r.remove, ['x']);
});

test('siblingsOf: same deck, image and mask list', () => {
  const spec = { blob: BLOB, masks: masks3() };
  const a = cardsFromMasks(spec).map((c, i) => ({ ...c, id: `a${i}`, deckId: 'd1' }));
  const other = cardsFromMasks({ blob: BLOB, masks: masks3().slice(0, 1) }).map((c) => ({ ...c, id: 'o', deckId: 'd1' }));
  const elsewhere = { ...a[0], id: 'e', deckId: 'd2' };
  assert.deepEqual(siblingsOf([...a, ...other, elsewhere, { id: 'b', kind: 'basic', deckId: 'd1' }], a[1]).map((c) => c.id), ['a0', 'a1', 'a2']);
});

test('masksFor: one = only target covered, all = everything covered', () => {
  const cards = (mode) => cardsFromMasks({ blob: BLOB, masks: masks3(), mode });
  let m = masksFor(cards('one')[1]);
  assert.deepEqual(m.target.map((x) => x.id), ['m2', 'm3']);
  assert.deepEqual(m.hidden, []); assert.deepEqual(m.shown.map((x) => x.id), ['m1', 'm4']);
  m = masksFor(cards('all')[1]);
  assert.deepEqual(m.target.map((x) => x.id), ['m2', 'm3']);
  assert.deepEqual(m.hidden.map((x) => x.id), ['m1', 'm4']); assert.deepEqual(m.shown, []);
  assert.equal(masksFor({ occlusion: 'nope' }), null);
});

test('geometry: hitTest, bounds, normalize, area, minimum size, move, resize', () => {
  const r = rect('r', 0.2, 0.2, 0.2, 0.2);
  assert.ok(hitTest(r, 0.3, 0.3)); assert.ok(!hitTest(r, 0.45, 0.3)); assert.ok(hitTest(r, 0.45, 0.3, 0.06));
  const e = { id: 'e', type: 'ellipse', points: [0, 0, 0.4, 0.2] };
  assert.ok(hitTest(e, 0.2, 0.1)); assert.ok(!hitTest(e, 0.01, 0.01));
  const p = { id: 'p', type: 'poly', points: [0.1, 0.1, 0.5, 0.1, 0.1, 0.5] };
  assert.ok(hitTest(p, 0.2, 0.2)); assert.ok(!hitTest(p, 0.45, 0.45)); assert.ok(hitTest(p, 0.31, 0.31, 0.03));
  assert.deepEqual(bounds(p), { x: 0.1, y: 0.1, w: 0.4, h: 0.4 });
  assert.deepEqual(unionBounds([r, e]), { x: 0, y: 0, w: 0.4, h: 0.4 });
  assert.equal(polyArea([0, 0, 1, 0, 1, 1, 0, 1]), 1);
  assert.ok(Math.abs(polyArea(p.points) - 0.08) < 1e-9);
  const n = normalize(0.5, 0.9, 0.2, 1.4);
  assert.deepEqual(n.map((v) => +v.toFixed(3)), [0.2, 0.9, 0.3, 0.1]);
  assert.ok(isTooSmall(rect('s', 0, 0, MIN_SIZE / 2, 0.5))); assert.ok(!isTooSmall(r));
  assert.ok(isTooSmall({ type: 'poly', points: [0, 0, 0.001, 0, 0, 0.001] }));
  const moved = moveMasks([r, p], 0.9, -0.5);
  assert.ok(Math.abs(bounds(moved[0]).x + bounds(moved[0]).w - 1) < 1e-9 || bounds(moved[1]).x + bounds(moved[1]).w <= 1.0000001);
  assert.ok(moved.every((m) => bounds(m).y >= -1e-9 && bounds(m).x + bounds(m).w <= 1 + 1e-9));
  const rs = resizeBox(r, 'se', 0.6, 0.7);
  assert.deepEqual(rs.points.map((v) => +v.toFixed(3)), [0.2, 0.2, 0.4, 0.5]);
  assert.ok(resizeBox(r, 'e', 0, 0.3).points[2] >= MIN_SIZE);
  assert.deepEqual(shapeAttrs(e, 100, 50), { tag: 'ellipse', attrs: { cx: 20, cy: 5, rx: 20, ry: 5 } });
  assert.equal(shapeAttrs(p, 100, 100).attrs.points, '10,10 50,10 10,50');
});

test('grouping, duplicating, selecting groups', () => {
  const ms = masks3();
  const g = groupMasks(ms, new Set(['m1', 'm4']));
  assert.equal(g[0].group, 'g2'); assert.equal(g[3].group, 'g2'); assert.equal(g[1].group, 'g1');
  assert.equal(groupMasks(ms, new Set(['m1'])), ms);
  assert.ok(ungroupMasks(ms, new Set(['m2', 'm3'])).every((m) => !m.group));
  assert.deepEqual([...expandGroups(ms, new Set(['m3']))].sort(), ['m2', 'm3']);
  const d = duplicateMasks(ms, new Set(['m2', 'm3']));
  assert.equal(d.length, 2); assert.ok(d.every((m) => !ms.some((x) => x.id === m.id)));
  assert.equal(d[0].group, d[1].group); assert.notEqual(d[0].group, 'g1');
});

test('image helpers: header sizes and fit', () => {
  const png = new Uint8Array(fs.readFileSync(new URL('./fixtures/occlusion.apkg', import.meta.url))); // zip, not an image
  assert.equal(imageSize(png), null);
  const head = Buffer.alloc(33); Buffer.from('89504e470d0a1a0a', 'hex').copy(head); head.writeUInt32BE(640, 16); head.writeUInt32BE(480, 20);
  assert.deepEqual(imageSize(new Uint8Array(head)), { w: 640, h: 480 });
  const gif = Buffer.alloc(30); gif.write('GIF89a'); gif.writeUInt16LE(30, 6); gif.writeUInt16LE(20, 8);
  assert.deepEqual(imageSize(new Uint8Array(gif)), { w: 30, h: 20 });
  assert.deepEqual(fitSize(4800, 2400), { w: 2400, h: 1200, scaled: true });
  assert.deepEqual(fitSize(800, 600), { w: 800, h: 600, scaled: false });
});

test('op validation: occlusion card fields pass the sync schema', () => {
  const op = (field, value) => ({ opId: `op-${field}`, deviceId: 'dev-a', hlc: { physical: 5, counter: 0, deviceId: 'dev-a' }, ts: 5, type: 'entity.set', entity: 'cards', entityId: 'c1', field, value });
  const cards = cardsFromMasks({ blob: BLOB, w: 400, h: 300, masks: masks3(), mode: 'all', title: 'Herz' });
  for (const c of cards) {
    assert.equal(validateOperation(op('kind', c.kind)), true);
    assert.equal(validateOperation(op('occlusion', c.occlusion)), true);
    assert.equal(validateOperation(op('front', c.front)), true);
    assert.ok(c.occlusion.length <= MAX_OCCLUSION_CHARS);
  }
  assert.equal(validateOperation(op('occlusion', cards[0].occlusion.replace(BLOB, 'zz'))), false);
});

// ------------------------------------------------------------------ .apkg import
const fixture = (n) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('apkg: Anki image occlusion note → one card per cloze index, groups, modes; add-on and broken notes counted', async () => {
  const stored = new Map();
  const putBlob = async (bytes, meta) => { const h = sha(bytes); stored.set(h, { bytes, ...meta }); return h; };
  const r = await parseApkg(fixture('occlusion.apkg'), { putBlob });
  assert.equal(stored.size, 1);
  const [hash, blob] = [...stored.entries()][0];
  assert.equal(blob.name, 'heart.png'); assert.equal(blob.mime, 'image/png');
  assert.equal(r.decks.length, 1);
  const cards = r.decks[0].cards;
  assert.equal(cards.length, 3);
  assert.deepEqual(r.occlusion, { cards: 3, skipped: 1, enhanced: 1 }); // missing.png skipped, add-on note counted
  assert.ok(cards.every((c) => c.kind === 'occlusion'));
  assert.deepEqual(cards.map((c) => c.front), ['Herz · 1', 'Herz · 2', 'Herz · 3']);
  assert.match(cards[0].back, /Merke/);
  const specs = cards.map((c) => parseOcclusion(c.occlusion));
  assert.ok(specs.every((s) => s.blob === hash && s.w === 200 && s.h === 100 && s.mode === 'all' && s.masks.length === 4));
  assert.deepEqual(specs.map((s) => s.target), ['m1_1', 'g2', 'm3_1']);
  const m = specs[0].masks;
  assert.deepEqual(m[0].points, [0.1, 0.2, 0.3, 0.1]);
  assert.deepEqual(m[1].points, [0.5, 0.5, 0.2, 0.4]);  // ellipse: bounding box from rx/ry
  assert.equal(m[1].group, 'g2'); assert.equal(m[2].group, 'g2');
  assert.equal(m[3].type, 'poly'); assert.deepEqual(m[3].points, [0.1, 0.6, 0.3, 0.6, 0.2, 0.9]);
  for (const c of cards) assert.equal(validateOperation({ opId: 'o', deviceId: 'd', hlc: { physical: 1, counter: 0, deviceId: 'd' }, ts: 1, type: 'entity.set', entity: 'cards', entityId: 'c', field: 'occlusion', value: c.occlusion }), true);
  // without a blob store the notes are skipped, not imported as broken basic cards
  const none = await parseApkg(fixture('occlusion.apkg'));
  assert.equal(none.total, 0); assert.deepEqual(none.occlusion, { cards: 0, skipped: 4, enhanced: 1 });
  // other packages are unaffected
  assert.equal((await parseApkg(fixture('legacy.apkg'))).occlusion.cards, 0);
});

test('apkg: occlusion field parser (rect, ellipse, polygon, pixel values, junk)', () => {
  const t = '{{c1::image-occlusion:rect:left=.25:top=0.5:width=.5:height=.25:oi=0}}{{c2::image-occlusion:polygon:points=0.1,0.1 0.9,0.1 0.5,0.8:fill=#ffeba2}}{{c3::image-occlusion:star:left=.1}}{{c4::image-occlusion:rect:left=x}}';
  const s = parseOcclusionField(t);
  assert.equal(s.length, 2);
  assert.deepEqual(s[0], { n: 1, type: 'rect', points: [0.25, 0.5, 0.5, 0.25], oi: false });
  assert.deepEqual(s[1].points, [0.1, 0.1, 0.9, 0.1, 0.5, 0.8]);
  const px = parseOcclusionField('{{c1::image-occlusion:rect:left=50:top=25:width=100:height=50}}', { w: 200, h: 100 });
  assert.deepEqual(px[0].points, [0.25, 0.25, 0.5, 0.5]);
});
