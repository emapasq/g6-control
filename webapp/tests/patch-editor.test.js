// Patch editor: draft, PTCF build and the write to a slot against a simulated G6: `npm test` (Node 20+).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeG6, page, resetStorage, makePtcf } from './fake-g6.js';
import * as P from '../public/js/g6-protocol.js';
import * as D from '../public/js/patch-draft.js';
import { EFFECT_TABLE } from '../public/js/effect-table.js';
import { EFFECT_FILES } from '../public/js/effect-files.js';
import { parseGuide, render } from '../tools/effect-table.mjs';

beforeEach(resetStorage);

const GUIDE = readFileSync(new URL('../../mcp-server/g6_mcp/data/patch_format.md', import.meta.url), 'utf8');
const fromB64 = (b64) => [...Buffer.from(b64, 'base64')];
const u32 = (b, at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
const bodies = (g6) => g6.sent.map((d) => d.slice(4, -1));
const writes = (g6) => bodies(g6).filter((b) => b[0] === 0x56 || b[0] === 0x45 || b[0] === 0x57).map((b) => b[0]);

// Slot 17 "TransAC" as stored on a G6 (firmware 2.00): Gt GEQ takes two entries; description texts included.
const TRANSAC = fromB64(
  'UFRDRjQCAAACAAAACQAAAAAQAAAAAAAAAABUcmFuc0FDICAgQAAAAVEAAAIBAAAAwAAAAyAAgAEgAAAGEAAACHAAAAkQAAALVFhKMWgAAABBY28uU2ltgsZMTVQtNzaC8I5nl3CCtYK9k6eWvoq0gsyCoILpg0GDUoFbg1iDZYNCg2KDToNNg16BW4NUg0WDk4NogUKDVoOTg0+Di4NSg0ODi4LFjmeXcIK3gumCxoz4icqTSYFCAFRYRTFsAAAAVGhpcyB0cmFuc3BhcmVudCBhY291c3RpYyBndWl0YXIgc291bmQgdXNlcyBBY28uU2ltIGFuZCBMTVQtNzYuIFVzZSB3aXRoIGEgc2luZ2xlIGNvaWwgcGlja3VwIGlzIGVmZmVjdGl2ZS4ARURUQtgAAACBAABCAMiABwAAAAAAAAAAAAAAAAAAAACjAACEBXBABmBABXhAAQAAAAAAAAAAAAADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACBAQAGFHiBFfQAAAAAAAAAAAAAAAAAAABBAAADCgCAApgAAAAAAAAAAAAAAAAAAABBAAAMCmCAATQAAAAAAAAAAAAAAAAAAAAgAACQc2SABQQAAAAAAAAAAAAAAAAAAADhAAASEzDAAwAAAAAAAAAAAAAAAAAAAAAhAAAWGQAAGQAAAAAAAAAAAAAAAAAAAABQUk0yIAAAAAAAAAAAAgAAACDsEAAAAAAAAAAAAAAAAAAAAAAAZQcA',
);
const names = (draft) => draft.units.map((u) => `${D.effectInfo(u.id).name}${u.span === 2 ? '×2' : ''}`);
const fs = (ptcf) => {
  const p = D.parsePatch(ptcf);
  const bits = u32(p.prm2, 28);
  return [1, 2, 3, 4].map((k) => (bits >>> (4 * k)) & 0xf);
};

test('the effect table matches the format guide', () => {
  assert.equal(render(parseGuide(GUIDE)), readFileSync(new URL('../public/js/effect-table.js', import.meta.url), 'utf8'));
  assert.deepEqual(EFFECT_TABLE[0x02000051], { name: 'Gt GEQ', load: 5, blocks: 2 }); // checked on a stored patch
  assert.deepEqual(EFFECT_TABLE[0x03000080], { name: 'MetalWRLD', load: 10, blocks: 1 });
  assert.equal(EFFECT_TABLE[0x03000101].blocks, 2); // TS+Boost: checked on the G6 display
  assert.ok(Object.values(EFFECT_TABLE).every((row) => row.blocks !== null)); // every size checked
  assert.deepEqual(EFFECT_TABLE[0x05080010], { name: 'KP4x12', load: 8, blocks: 1 });
});

test('CRC and packing as the G6 expects', () => {
  assert.equal(P.crc32([...'123456789'].map((c) => c.charCodeAt(0))), 0xcbf43926);
  const data = Array.from({ length: 808 }, (_, k) => (k * 37) & 0xff);
  assert.deepEqual(P.unpack7(P.pack7(data)), data);
  const msg = P.writeStoredPatchMsg(17, TRANSAC);
  assert.equal(msg.length, 9 + 924 + 5);
  assert.deepEqual(msg.slice(0, 9), [0x45, 0, 0, 4, 0, 0, 0, 0x28, 0x06]);
  assert.doesNotThrow(() => P.assertSafeToSend(msg));
  assert.doesNotThrow(() => P.assertSafeToSend(P.MSG.writeBegin));
  assert.doesNotThrow(() => P.assertSafeToSend(P.MSG.writeEnd));
  assert.throws(() => P.assertSafeToSend(msg.slice(0, -1)), /Blocked/);
  assert.throws(() => P.assertSafeToSend([...msg.slice(0, 20), 0x80, ...msg.slice(21)]), /Blocked/);
  assert.throws(() => P.writeStoredPatchMsg(241, TRANSAC), RangeError);
});

test('a stored patch becomes a draft and is rebuilt unchanged (texts aside)', () => {
  const draft = D.draftFromPatch(TRANSAC);
  assert.equal(draft.name, 'TransAC');
  assert.deepEqual(names(draft), ['ZNR', 'Gt GEQ×2', 'Aco.Sim', 'LMT-76', 'Chorus', 'Delay', 'Plate', 'PDL Vol']);
  assert.deepEqual(D.usage(draft), { positions: 9, load: D.usage(draft).load });
  const rebuilt = D.buildPatch(draft);
  const a = D.parsePatch(TRANSAC);
  const b = D.parsePatch(rebuilt);
  assert.deepEqual(b.entries, a.entries);
  assert.deepEqual(b.prm2, a.prm2);
  assert.deepEqual(b.header, a.header);
  assert.equal(b.name, 'TransAC');
  assert.equal(rebuilt.length, 100 + 28 * 9); // empty description texts, as build_patch in the guide
  assert.doesNotThrow(() => P.checkPtcf(rebuilt));
});

test('moving and removing keep each foot switch on its effect', () => {
  let draft = D.draftFromPatch(TRANSAC);
  const before = fs(D.buildPatch(draft));
  const uid = (name) => draft.units.find((u) => D.effectInfo(u.id).name === name).uid;
  const plateFs = before.indexOf(7); // Plate is at position 7
  assert.notEqual(plateFs, -1);
  draft = D.moveUnit(draft, uid('Plate'), uid('ZNR')); // Plate first
  assert.deepEqual(names(draft).slice(0, 2), ['Plate', 'ZNR']);
  const after = fs(D.buildPatch(draft));
  assert.equal(after[plateFs], 0);
  const chorusFs = before.indexOf(5);
  draft = D.removeUnit(draft, uid('Chorus'));
  assert.equal(fs(D.buildPatch(draft))[chorusFs], 0xf);
  draft = D.moveUnit(draft, uid('Plate'), null); // to the end
  assert.equal(names(draft).at(-1), 'Plate');
});

test('adding: positions, processor, size not checked, effect not on the G6', () => {
  const effectList = { 'TS_DRIVE.ZD2': { 2: { max: 100, default: 50 }, 3: { max: 1, default: 0 }, 4: { max: 100, default: 50 }, 5: { max: 100, default: 80 } } };
  let draft = D.draftFromPatch(TRANSAC);
  assert.match(D.canPlace(draft, 0x03000010, effectList).reason, /positions/);
  draft = D.removeUnit(draft, draft.units[0].uid); // 8 positions
  assert.equal(D.canPlace(draft, 0x03000010, effectList).ok, true);
  assert.match(D.canPlace(draft, 0x03000101, effectList).reason, /effect list of this G6/); // TS+Boost, not in this list
  assert.match(D.canPlace(draft, 0x03000020, effectList).reason, /effect list of this G6/);
  assert.match(D.canPlace(draft, 0x04000012, { 'MS800_AU.ZD2': {} }).reason, /positions/); // an amp needs 2
  draft = D.addUnit(draft, 0x03000010, effectList, draft.units[0].uid);
  const ts = draft.units[0];
  assert.equal(D.effectInfo(ts.id).name, 'TS Drive');
  assert.equal(ts.edtb[0] & 1, 1); // switched on
  const rebuilt = D.buildPatch(draft);
  assert.deepEqual(P.ptcfParamValues(rebuilt, 0, 5), { 2: 50, 3: 0, 4: 50, 5: 80 }); // device defaults
  assert.throws(() => D.addUnit(draft, 0x03000010, effectList), /positions/);
  // processor limit: four HD Halls (21% each) leave no room for a fifth one
  const heavy = {
    ...D.draftFromPatch(TRANSAC),
    units: [1, 2, 3, 4].map((uid) => ({ uid, id: 0x09000040, span: 1, edtb: Array(24).fill(0), edtb2: null })),
    nextUid: 5,
  };
  assert.equal(D.usage(heavy).load, 84);
  assert.match(D.canPlace(heavy, 0x09000040, { 'HD_HALL.ZD2': {} }).reason, /processor over 100%/);
  assert.equal(D.canPlace(heavy, 0x03000010, effectList).ok, true); // TS Drive fits
});

test('names: ASCII, at most 10 characters, not empty', () => {
  const draft = D.draftFromPatch(TRANSAC);
  assert.equal(D.renameDraft(draft, 'New Tone').name, 'New Tone');
  assert.throws(() => D.renameDraft(draft, 'Twelve chars'), /at most 10/);
  assert.throws(() => D.renameDraft(draft, 'Città'), /ASCII/);
  assert.throws(() => D.renameDraft(draft, '   '), /empty/);
});

// ---------- save against the simulated G6 ----------

function editorPage(g6) {
  const p = page(g6);
  p.files = [];
  p.actions.saveFile = (name, bytes) => p.files.push({ name, bytes });
  return p;
}

test('save to a free slot: read, 56/45/57 once each, read back identical, then the slot is active', async () => {
  const g6 = new FakeG6();
  const { actions, store, files } = editorPage(g6);
  await actions.execute('patchEditor.open');
  assert.equal(store.get().error, null);
  const draft = store.get().patchDraft;
  assert.deepEqual(names(draft), ['ZNR', 'TS Drive', 'MS 800×2', 'MS4x12', 'AnalogDly', 'Plate', 'PDL Vol']);
  await actions.execute('patchEditor.move', draft.units[1].uid, null);
  await actions.execute('patchEditor.rename', 'Moved');
  await actions.execute('patchEditor.save', 150, false);
  assert.equal(store.get().error, null);
  assert.deepEqual(writes(g6), [0x56, 0x45, 0x57]);
  assert.equal(g6.pcMode, false);
  assert.equal(P.ptcfName(g6.slots[150]), 'Moved');
  assert.match(store.get().notice, /"Moved" saved to slot 150, read back identical, now active/);
  assert.equal(store.get().patchDraft, null);
  assert.equal(store.get().slot, 150);
  assert.equal(store.get().patchList[150], 'Moved');
  assert.equal(files.length, 0); // nothing replaced: no backup
});

test('an occupied slot is never written without the confirmation; with it, a backup comes first', async () => {
  const g6 = new FakeG6();
  g6.slots[120] = makePtcf('KeepMe', [0x01000040]);
  const { actions, store, files } = editorPage(g6);
  await actions.execute('patchEditor.open');
  await actions.execute('patchEditor.save', 120, false);
  assert.match(store.get().error, /Slot 120 holds "KeepMe": nothing written/);
  assert.deepEqual(writes(g6), []);
  assert.equal(P.ptcfName(g6.slots[120]), 'KeepMe');
  assert.equal(store.get().connection, 'connected');
  assert.notEqual(store.get().patchDraft, null); // the draft stays

  await actions.execute('patchEditor.save', 120, true);
  assert.equal(store.get().error, null);
  assert.equal(files.length, 1);
  assert.match(files[0].name, /^slot120_backup_\d{8}-\d{6}_KeepMe\.zptc$/);
  assert.deepEqual(files[0].bytes, makePtcf('KeepMe', [0x01000040]));
  assert.deepEqual(writes(g6), [0x56, 0x45, 0x57]);
  assert.match(store.get().notice, /replaced "KeepMe": backup downloaded/);
});

test('no confirmation of the data: stopped, not resent; a different read back is reported', async () => {
  const g6 = new FakeG6();
  g6.writeOk = false;
  const { actions, store } = editorPage(g6);
  await actions.execute('patchEditor.open');
  await actions.execute('patchEditor.save', 200, false);
  assert.match(store.get().error, /No confirmation of the patch data: slot 200 may be incomplete. Not resent/);
  assert.deepEqual(writes(g6), [0x56, 0x45]);
  assert.equal(g6.pcMode, false);

  const g6b = new FakeG6();
  g6b.corruptReadBack = true;
  const other = editorPage(g6b);
  await other.actions.execute('patchEditor.open');
  await other.actions.execute('patchEditor.save', 201, false);
  assert.match(other.store.get().error, /read back differs from the patch sent/);
  assert.deepEqual(writes(g6b), [0x56, 0x45, 0x57]);
});

test('download exports the draft as a .zptc file without talking to the G6', async () => {
  const g6 = new FakeG6();
  const { actions, store, files } = editorPage(g6);
  await actions.execute('patchEditor.open');
  const sent = g6.sent.length;
  await actions.execute('patchEditor.download');
  assert.equal(store.get().error, null);
  assert.equal(files[0].name, 'TestPatch.zptc');
  assert.doesNotThrow(() => P.checkPtcf(files[0].bytes));
  assert.equal(g6.sent.length, sent);
});

test('one Pedal effect per patch: a second one cannot be added, but the existing one can be replaced', () => {
  const effectList = { 'PDLVOL.ZD2': {}, 'BLCK_WAH.ZD2': {}, 'TS_DRIVE.ZD2': {} };
  const files = Object.fromEntries(Object.entries(EFFECT_FILES).filter(([, f]) => f in effectList));
  const wah = Number(Object.keys(files).find((id) => files[id] === 'BLCK_WAH.ZD2'));
  assert.ok(wah, 'BlackWah in the module table');
  let draft = D.draftFromPatch(TRANSAC); // ends with PDL Vol
  draft = D.removeUnit(draft, draft.units[0].uid);
  assert.match(D.canPlace(draft, wah, effectList).reason, /only one Pedal effect/);
  const pdlVol = draft.units.find((u) => D.effectInfo(u.id).name === 'PDL Vol');
  assert.equal(D.canPlace(draft, wah, effectList, pdlVol.uid).ok, true);
  draft = D.removeUnit(draft, pdlVol.uid);
  assert.equal(D.canPlace(draft, wah, effectList).ok, true);
});
