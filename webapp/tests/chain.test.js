// Effect chain boxes and on/off against a simulated G6: `npm test` (Node 20+). No MIDI port.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeG6, page, resetStorage, makePtcf, pack7 } from './fake-g6.js';
import * as P from '../public/js/g6-protocol.js';
import { buildChain, effectCategory } from '../public/js/effect-chain.js';
import { readFileSync } from 'node:fs';

const vectors = JSON.parse(readFileSync(new URL('../../protocol/test-vectors.json', import.meta.url)));
const bytes = (hex) => hex.split(' ').map((x) => parseInt(x, 16));

beforeEach(resetStorage);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bodies = (g6) => g6.sent.map((d) => d.slice(4, -1));
const SELECT = (block) => [0x64, 0x20, 0x00, 0x64, 0x01, block, 0, 0, 0, 0];
const PRESS = [0x64, 0x20, 0x00, 0x5a, 0x00, 0x01, 0, 0, 0, 0];
const RELEASE = [0x64, 0x20, 0x00, 0x5a, 0x00, 0x00, 0, 0, 0, 0];
const toggles = (g6) => bodies(g6).filter((b) => b[0] === 0x64 && b[1] === 0x20 && (b[3] === 0x5a || b[4] === 0x01));
const view = (chain) => chain.map((u) => `${u.name || '-'}:${u.span}:${u.category}:${u.on ? 'on' : 'off'}`);

test('new messages are built as listed in the shared vectors and allowed', () => {
  const live = Object.fromEntries(vectors.live.map((v) => [v.id, bytes(v.frame)]));
  assert.deepEqual(P.toSysex(P.selectBlockMsg(3)), live['select-block-3']);
  assert.deepEqual(P.toSysex(P.MSG.toggleEffectPress), live['effect-toggle-press']);
  assert.deepEqual(P.toSysex(P.MSG.toggleEffectRelease), live['effect-toggle-release']);
  assert.deepEqual(P.toSysex(P.displayRequestMsg()), live['display-request-0-8']);
  for (const body of [P.selectBlockMsg(0), P.selectBlockMsg(8), P.MSG.toggleEffectPress, P.MSG.toggleEffectRelease, P.displayRequestMsg()]) {
    assert.doesNotThrow(() => P.assertSafeToSend(body));
  }
  assert.throws(() => P.selectBlockMsg(9), RangeError);
  assert.throws(() => P.assertSafeToSend([0x64, 0x20, 0x00, 0x64, 0x01, 0x09, 0, 0, 0, 0]), /Blocked/);
  assert.throws(() => P.assertSafeToSend([0x64, 0x02, 0x00, 0x09, 0x00]), /Blocked/);
  // the on/off notification form on a chain block stays blocked
  assert.throws(() => P.assertSafeToSend([0x64, 0x20, 0x00, 0x03, 0x00, 0x01, 0, 0, 0, 0]), /Blocked/);
});

test('effect ids from a packed patch dump', () => {
  const ids = [0x01000040, 0x04000012, 1, 0];
  const dump = [0x64, 0x12, 0x01, 0x28, 0x06, ...pack7(makePtcf('X', ids)), 0, 0, 0, 0, 0];
  assert.deepEqual(P.parseActivePatchEffectIds(dump), ids);
  assert.equal(P.parseActivePatchName(dump), 'X');
  assert.equal(P.parseActivePatchEffectIds([0x64, 0x12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), null);
});

test('categories come from the first byte of the effect id', () => {
  assert.equal(effectCategory(0x03000010), 'drive');
  assert.equal(effectCategory(0x09000070), 'reverb');
  assert.equal(effectCategory(0x0b000010), 'pedal');
  assert.equal(effectCategory(0x7f000010), 'unknown');
  assert.equal(effectCategory(1), 'unknown');
  assert.equal(effectCategory(undefined), 'unknown');
});

test('connect reads the chain: names, on/off, categories, the amp as one box over two positions', async () => {
  const g6 = new FakeG6();
  const { actions, store } = page(g6);
  await actions.execute('patch.refresh');
  assert.equal(store.get().error, null);
  assert.deepEqual(view(store.get().chain), [
    'ZNR:1:dynamics:on',
    'TS Drive:1:drive:off',
    'MS 800:2:amp:on',
    'MS4x12:1:cabinet:on',
    'AnalogDly:1:delay:on',
    'Plate:1:reverb:on',
    'PDL Vol:1:pedal:on',
    '-:1:empty:off',
  ]);
  assert.equal(store.get().chain[2].block, 2);
});

test('without effect ids the amp is recognised by its repeated name, colours unknown', () => {
  const g6 = new FakeG6();
  const display = P.parseDisplay(g6.displayReply());
  const chain = buildChain(display, null);
  assert.equal(chain.length, 8);
  assert.equal(chain[2].span, 2);
  assert.equal(chain[0].category, 'unknown');
});

test('a click switches the effect: select, press, release, and the state confirmed by the G6', async () => {
  const g6 = new FakeG6();
  const { actions, store } = page(g6);
  await actions.execute('patch.refresh');
  await actions.execute('effect.toggle', 1);
  assert.equal(store.get().error, null);
  assert.deepEqual(toggles(g6), [SELECT(1), PRESS, RELEASE]);
  assert.equal(store.get().chain[1].on, true);
  assert.equal(store.get().chainPending, null);
  await actions.execute('effect.toggle', 1);
  assert.equal(store.get().chain[1].on, false);
  assert.equal(g6.chain[1].on, false);
});

test('empty blocks and the second half of an amp send nothing', async () => {
  const g6 = new FakeG6();
  const { actions, store } = page(g6);
  await actions.execute('patch.refresh');
  await actions.execute('effect.toggle', 8);
  assert.match(store.get().error, /empty: nothing sent/);
  await actions.execute('effect.toggle', 3);
  assert.match(store.get().error, /second half of a large effect/);
  await actions.execute('effect.toggle', 9);
  assert.match(store.get().error, /out of range/);
  assert.deepEqual(toggles(g6), []);
});

test('no confirmation: not resent, the chain is read again', async () => {
  const g6 = new FakeG6();
  g6.silentToggle = true;
  const { actions, store } = page(g6);
  await actions.execute('patch.refresh');
  await actions.execute('effect.toggle', 0);
  assert.match(store.get().notice, /not confirmed by the G6 \(not resent\)/);
  assert.deepEqual(toggles(g6), [SELECT(0), PRESS, RELEASE]);
  assert.equal(store.get().chain[0].on, g6.chain[0].on); // the re-read shows what the G6 has
});

test('a foot switch change on the device is picked up by reading the chain again', async () => {
  const g6 = new FakeG6();
  const { actions, store } = page(g6);
  await actions.execute('patch.refresh');
  g6.footToggle(5);
  await wait(30);
  assert.equal(store.get().chain.find((u) => u.block === 5).on, false);
  assert.deepEqual(toggles(g6), []);
});

test('a confirmation from another client updates the box', async () => {
  const g6 = new FakeG6();
  const { actions, store } = page(g6);
  await actions.execute('patch.refresh');
  g6.sysex([0x64, 0x20, 0x01, 0x04, 0x00, 0x00, 0, 0, 0, 0]);
  await wait(10);
  assert.equal(store.get().chain.find((u) => u.block === 4).on, false);
});

test('a patch that stores fewer than 9 entries: the display shows "Bypass", drawn as an empty position', async () => {
  const g6 = new FakeG6();
  g6.chain[8] = { name: 'Bypass', id: undefined };
  const realIds = g6.chain.map((u) => u.id);
  const ptcfIds = realIds.slice(0, 8); // only 8 entries stored
  const display = P.parseDisplay(g6.displayReply());
  const chain = buildChain(display, ptcfIds);
  const last = chain[chain.length - 1];
  assert.equal(last.block, 8);
  assert.equal(last.empty, true);
  assert.equal(last.category, 'empty');
  assert.equal(buildChain(display, null).at(-1).empty, true); // also without the ids
});
