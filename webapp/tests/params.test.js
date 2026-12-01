// Effect parameter editor against a simulated G6: `npm test` (Node 20+). No MIDI port.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeG6, page, resetStorage, makePtcf } from './fake-g6.js';
import * as P from '../public/js/g6-protocol.js';
import { EFFECT_FILES } from '../public/js/effect-files.js';

beforeEach(resetStorage);

const vectors = JSON.parse(readFileSync(new URL('../../protocol/test-vectors.json', import.meta.url)));
const bytes = (hex) => hex.split(' ').map((x) => parseInt(x, 16));
const bodies = (g6) => g6.sent.map((d) => d.slice(4, -1));
const setters = (g6) => bodies(g6).filter((b) => b[0] === 0x64 && b[1] === 0x20 && b[2] === 0 && b[3] <= 8 && b[4] >= 2);
const view = (editor) => editor.params.map((p) => `${p.label}=${p.text}:${p.param}:${p.raw}/${p.max}`);

test('messages and records match the shared vectors', () => {
  const live = Object.fromEntries(vectors.live.map((v) => [v.id, bytes(v.frame)]));
  assert.deepEqual(P.toSysex(P.effectParamMsg(4, 6, 70)), live['effect-param-block4-param6-70']);
  assert.deepEqual(P.toSysex(P.MSG.effectsListStart), bytes(vectors.effects.list_start.frame));
  assert.deepEqual(P.toSysex(P.MSG.effectsListNext), bytes(vectors.effects.list_next.frame));
  assert.deepEqual(P.parseEffectRecord(bytes(vectors.effects.record.frame)), {
    file: vectors.effects.record.expect.file,
    params: Object.fromEntries(Object.entries(vectors.effects.record.expect.params).map(([k, v]) => [Number(k), v])),
  });
  assert.equal(P.isEffectsEndFrame(bytes(vectors.effects.end.frame)), true);
  for (const body of [P.effectParamMsg(0, 2, 0), P.effectParamMsg(8, 31, 4000), P.MSG.effectsListStart, P.MSG.effectsListNext]) {
    assert.doesNotThrow(() => P.assertSafeToSend(body));
  }
  assert.throws(() => P.effectParamMsg(0, 0, 1), RangeError); // on/off is never a parameter
  assert.throws(() => P.effectParamMsg(0, 1, 1), RangeError); // nor the effect type
  assert.throws(() => P.effectParamMsg(9, 2, 1), RangeError);
  assert.throws(() => P.assertSafeToSend([0x64, 0x20, 0x00, 0x02, 0x01, 0x05, 0, 0, 0, 0]), /Blocked/);
  assert.throws(() => P.assertSafeToSend([0x64, 0x20, 0x00, 0x02, 0x20, 0x05, 0, 0, 0, 0]), /Blocked/);
});

test('the module table matches the MCP server data', () => {
  const data = JSON.parse(readFileSync(new URL('../../mcp-server/g6_mcp/data/effect_files.json', import.meta.url)));
  const expected = Object.fromEntries(data.effects.map((e) => [parseInt(e.id, 16), e.file]));
  assert.deepEqual({ ...EFFECT_FILES }, expected);
});

test('raw values from an EDTB entry: 12 bits up to parameter 6, then 8 bits', () => {
  const params = { 2: 4000, 3: 1, 4: 2047, 5: 80, 6: 4095, 7: 255, 8: 3, 12: 200 };
  const ptcf = makePtcf('X', [0x08000020, 0x03000010], [{}, { on: true, params }]);
  const values = P.ptcfParamValues(ptcf, 1, 12);
  for (const [p, v] of Object.entries(params)) assert.equal(values[p], v);
  assert.equal(values[9], 0);
  assert.deepEqual(P.ptcfParamValues(ptcf, 0, 3), { 2: 0, 3: 0 });
});

test('opening an editor reads the effect list once (PC Mode), then shows labels, values and ranges', async () => {
  const g6 = new FakeG6();
  const { actions, store } = page(g6);
  await actions.execute('effect.openEditor', 1);
  assert.equal(store.get().error, null);
  assert.equal(g6.effectListReads, 1);
  assert.equal(g6.pcMode, false);
  assert.equal(store.get().connection, 'connected');
  const editor = store.get().editor;
  assert.equal(editor.name, 'TS Drive');
  assert.equal(editor.category, 'drive');
  assert.equal(editor.file, 'TS_DRIVE.ZD2');
  assert.deepEqual(view(editor), ['Gain=50:2:50/100', 'Boost=OFF:3:0/1', 'Tone=50:4:50/100', 'VOL=80:5:80/100']);

  await actions.execute('effect.openEditor', 0);
  assert.equal(g6.effectListReads, 1); // kept in memory
  const next = page(g6); // a new page: kept in the browser
  await next.actions.execute('effect.openEditor', 1);
  assert.equal(g6.effectListReads, 1);
  await next.actions.execute('effect.reloadEffectList');
  assert.equal(g6.effectListReads, 2);
  assert.equal(next.store.get().editor.block, 1);
});

test('an amp shows both pages; page 2 is set on the first block with parameter + 4', async () => {
  const g6 = new FakeG6();
  const { actions, store } = page(g6);
  await actions.execute('effect.openEditor', 2);
  assert.deepEqual(view(store.get().editor), [
    'GAIN=70:2:70/100', 'BASS=50:3:50/100', 'MIDDLE=60:4:60/100', 'TREBLE=55:5:55/100',
    'PRESENCE=40:6:40/100', 'VOLUME=90:7:90/100', 'INPUT=HI:8:1/1',
  ]);
  await actions.execute('effect.setParam', 2, 6, 65);
  assert.equal(store.get().error, null);
  assert.deepEqual(setters(g6), [[0x64, 0x20, 0x00, 0x02, 0x06, 65, 0, 0, 0, 0]]);
  assert.equal(store.get().editor.params.find((p) => p.param === 6).text, '65');
});

test('a change is sent once after a block selection, and the editor shows what the G6 shows', async () => {
  const g6 = new FakeG6();
  const { actions, store } = page(g6);
  await actions.execute('effect.openEditor', 1);
  await actions.execute('effect.setParam', 1, 5, 64);
  assert.equal(store.get().error, null);
  assert.equal(store.get().notice, null);
  const sent = bodies(g6);
  const at = sent.findIndex((b) => b[3] === 1 && b[4] === 5 && b[2] === 0 && b[1] === 0x20);
  assert.deepEqual(sent[at - 1], P.selectBlockMsg(1));
  assert.deepEqual(setters(g6), [[0x64, 0x20, 0x00, 0x01, 0x05, 64, 0, 0, 0, 0]]);
  assert.equal(g6.chain[1].params[5][1], 64);
  const vol = store.get().editor.params.find((p) => p.param === 5);
  assert.equal(vol.text, '64');
  assert.equal(vol.raw, 64);
  assert.equal(store.get().editorPending, null);

  await actions.execute('effect.setParam', 1, 3, 1);
  assert.equal(store.get().editor.params.find((p) => p.param === 3).text, 'ON');
});

test('a value already set: no confirmation, not resent, reported as such', async () => {
  const g6 = new FakeG6();
  const { actions, store } = page(g6);
  await actions.execute('effect.openEditor', 1);
  await actions.execute('effect.setParam', 1, 5, 80);
  assert.match(store.get().notice, /no confirmation from the G6 \(this happens when the value was already set; not resent\)/);
  assert.equal(setters(g6).length, 1);
});

test('out of range, closed editor or unknown parameter: nothing is sent', async () => {
  const g6 = new FakeG6();
  const { actions, store } = page(g6);
  await actions.execute('effect.setParam', 1, 5, 50);
  assert.match(store.get().error, /not open in the editor/);
  await actions.execute('effect.openEditor', 1);
  await actions.execute('effect.setParam', 1, 5, 101);
  assert.match(store.get().error, /between 0 and 100/);
  await actions.execute('effect.setParam', 1, 3, 2);
  assert.match(store.get().error, /between 0 and 1/);
  await actions.execute('effect.setParam', 1, 9, 1);
  assert.match(store.get().error, /not open in the editor/);
  await actions.execute('effect.setParam', 2, 2, 1); // another block
  assert.match(store.get().error, /not open in the editor/);
  await actions.execute('effect.openEditor', 8);
  assert.match(store.get().error, /no effect to edit/);
  assert.equal(store.get().editor, null);
  assert.deepEqual(setters(g6), []);
});

test('effects missing from the list are read-only; a patch change closes the editor', async () => {
  const g6 = new FakeG6();
  g6.chain[5].params = { 2: ['Time', 449] }; // AnalogDly: not in the simulated effect list
  const { actions, store } = page(g6);
  await actions.execute('effect.openEditor', 5);
  const editor = store.get().editor;
  assert.match(editor.problem, /not in the effect list read from the G6/);
  assert.equal(editor.params[0].editable, false);
  await actions.execute('effect.setParam', 5, 2, 100);
  assert.match(store.get().error, /read-only/);
  assert.deepEqual(setters(g6), []);

  await actions.execute('effect.openEditor', 1);
  await actions.execute('patch.refresh');
  assert.equal(store.get().editor, null);
});
