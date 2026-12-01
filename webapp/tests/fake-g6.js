// Simulated G6 behind the real Web MIDI transport, shared by the action tests. No MIDI port is opened.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { G6Midi } from '../public/js/midi.js';
import { G6Actions } from '../public/js/actions.js';
import { createStore, initialState } from '../public/js/store.js';
import { EFFECT_FILES } from '../public/js/effect-files.js';
import { unpack7 } from '../public/js/g6-protocol.js';

const vectors = JSON.parse(readFileSync(new URL('../../protocol/test-vectors.json', import.meta.url)));
const bytes = (hex) => hex.split(' ').map((x) => parseInt(x, 16));

/** Zoom 7-bit packing (inverse of unpack7): groups of 7 bytes, a leading byte with the high bits. */
export function pack7(data) {
  const out = [];
  for (let i = 0; i < data.length; i += 7) {
    const group = data.slice(i, i + 7);
    let high = 0;
    group.forEach((x, j) => {
      if (x & 0x80) high |= 1 << (6 - j);
    });
    out.push(high, ...group.map((x) => x & 0x7f));
  }
  return out;
}

/**
 * PTCF block (layout of mcp-server/g6_mcp/data/patch_format.md): name, chain ids, empty texts, EDTB entries with
 * on/off, id and raw parameter values ({ protocolParam: raw }, parameter 2 first: 12 bits up to 6, then 8 bits), PRM2.
 */
export function makePtcf(name, ids, entries = []) {
  const n = ids.length;
  const size = 100 + 28 * n;
  const data = Array(size).fill(0);
  const u32 = (offset, v) => [0, 1, 2, 3].forEach((k) => (data[offset + k] = (v >>> (8 * k)) & 0xff));
  const tag = (offset, text) => [...text].forEach((c, k) => (data[offset + k] = c.charCodeAt(0)));
  tag(0, 'PTCF');
  u32(4, size);
  u32(8, 2);
  u32(12, n);
  u32(16, 0x1000);
  tag(26, name.padEnd(10));
  ids.forEach((id, k) => u32(0x24 + 4 * k, id));
  let at = 0x24 + 4 * n;
  tag(at, 'TXJ1');
  tag(at + 8, 'TXE1');
  at += 16;
  tag(at, 'EDTB');
  u32(at + 4, 24 * n);
  ids.forEach((id, k) => {
    const entry = entries[k] ?? {};
    let bits = BigInt(entry.on ? 1 : 0) | (BigInt(id & 0x1fffffff) << 1n);
    let offset = 30n;
    for (let param = 2; offset < 192n; param++) {
      const width = param <= 6 ? 12n : 8n;
      bits |= (BigInt(entry.params?.[param] ?? 0) & ((1n << width) - 1n)) << offset;
      offset += width;
    }
    for (let b = 0; b < 24; b++) data[at + 8 + 24 * k + b] = Number((bits >> BigInt(8 * b)) & 0xffn);
  });
  at += 8 + 24 * n;
  tag(at, 'PRM2');
  u32(at + 4, 32);
  return data;
}

/**
 * Chain of the simulated active patch, block by block: name shown on the display, effect id, on/off.
 * MS 800 is an amp: two blocks, the second with id 1 and the same name on the display.
 */
export const CHAIN = [
  { name: 'ZNR', id: 0x01000040, on: true },
  {
    name: 'TS Drive', id: 0x03000010, on: false,
    params: { 2: ['Gain', 50], 3: ['Boost', 0, ['OFF', 'ON']], 4: ['Tone', 50], 5: ['VOL', 80] },
  },
  {
    // Page 2 is set on this block with parameter + 4 (6-8) and shown on block 3 as parameters 2-4.
    name: 'MS 800', id: 0x04000012, on: true,
    params: { 2: ['GAIN', 70], 3: ['BASS', 50], 4: ['MIDDLE', 60], 5: ['TREBLE', 55], 6: ['PRESENCE', 40], 7: ['VOLUME', 90], 8: ['INPUT', 1, ['LO', 'HI']] },
  },
  { name: 'MS 800', id: 0x00000001 },
  { name: 'MS4x12', id: 0x05000010, on: true },
  { name: 'AnalogDly', id: 0x08000020, on: true },
  { name: 'Plate', id: 0x09000070, on: true },
  { name: 'PDL Vol', id: 0x0b000010, on: true },
  { name: '', id: 0 },
];

// Minimal localStorage, shared by the "pages" of a test to check persistence.
const storage = {};
export const resetStorage = () => Object.keys(storage).forEach((k) => delete storage[k]);
globalThis.localStorage = {
  getItem: (k) => (k in storage ? storage[k] : null),
  setItem: (k, v) => (storage[k] = String(v)),
  removeItem: (k) => delete storage[k],
};

export class FakeG6 {
  constructor() {
    this.cache = ['hey joe.wav', 'LOOPER_001.WAV', 'LOOPER_002.WAV'];
    this.loadResult = 0x00; // null = no reply in time
    this.holdReply = null; // with loadResult null: a reply that arrives later, at the next 64 39
    this.lateReplies = [];
    this.announce = true;
    this.sent = [];
    this.looper = []; // play/stop gestures received
    this.stopMode = 0;
    this.looperVolume = 60;
    this.position = 1;
    this.silentPosition = false;
    this.silentLooperVolume = false;
    this.silentStopMode = false;
    this.loaded = null;
    this.chain = structuredClone(CHAIN);
    this.selectedBlock = null;
    this.silentToggle = false; // no confirmation after a toggle press
    this.patchName = 'TestPatch';
    this.pcMode = false;
    this.effectListReads = 0; // 64 04 received
    this.listCursor = null;
    this.slots = {}; // slot → PTCF bytes; missing = Empty
    this.writeOk = true; // OK after the 45 data message
    this.corruptReadBack = false;
    this.writing = false;
    this.input = { name: 'ZOOM G6', state: 'connected', onmidimessage: null };
    this.output = { name: 'ZOOM G6', state: 'connected', send: (data) => this.receive(Array.from(data)) };
  }

  emit(frame) {
    setTimeout(() => this.input.onmidimessage?.({ data: Uint8Array.from(frame) }), 1);
  }

  sysex(body) {
    this.emit([0xf0, 0x52, 0x00, 0x6e, ...body, 0xf7]);
  }

  receive(data) {
    this.sent.push(data);
    const b = data.slice(4, -1);
    const pad = (s) => [...s].map((c) => c.charCodeAt(0)).concat(Array(64 - s.length).fill(0));
    if (b[0] === 0x46) {
      assert.equal(this.pcMode, true, 'stored read outside PC Mode');
      const slot = b[3] * 4 + b[5] + 1;
      let ptcf = this.slots[slot] ?? makePtcf('Empty', []);
      if (this.corruptReadBack && this.written === slot) ptcf = ptcf.map((x, k) => (k === 30 ? x ^ 1 : x));
      const buf = [...ptcf, ...Array(808 - ptcf.length).fill(0)];
      this.sysex([0x45, 0, 0, b[3], 0, b[5], 0, 0x28, 0x06, ...pack7(buf), 0, 0, 0, 0, 0]);
      return;
    }
    if (b[0] === 0x56 || b[0] === 0x57) {
      assert.equal(this.pcMode, true, 'write outside PC Mode');
      this.writing = b[0] === 0x56;
      this.sysex([0x00, 0x00]);
      return;
    }
    if (b[0] === 0x45) {
      assert.equal(this.writing, true, '45 without 56');
      const slot = b[3] * 4 + b[5] + 1;
      const data = unpack7(b.slice(9, -5));
      const length = data[4] | (data[5] << 8);
      this.slots[slot] = data.slice(0, length);
      this.written = slot;
      if (this.writeOk) this.sysex([0x00, 0x00]);
      return;
    }
    if (b[0] === 0x50 || b[0] === 0x52) {
      if (b[0] === 0x52) this.pcMode = true;
      this.sysex([0x00, 0x00]);
    } else if (b[0] === 0x53) this.pcMode = false;
    else if (b[0] === 0x64 && b[1] === 0x04) {
      assert.equal(this.pcMode, true, 'effect list outside PC Mode');
      this.effectListReads++;
      this.listCursor = 0;
      this.sysex([0x00, 0x00]);
    } else if (b[0] === 0x64 && b[1] === 0x05) {
      const records = this.effectRecords();
      if (this.listCursor < records.length) this.emit(records[this.listCursor++]);
      else this.sysex([0x64, 0x07]);
    } else if (b[0] === 0x64 && b[1] === 0x20 && b[2] === 0x00 && b[3] <= 8 && b[4] >= 2) {
      const unit = this.chain[b[3]];
      const value = b[5] | (b[6] << 7);
      const current = unit.params?.[b[4]];
      if (!current || current[1] === value) return; // the G6 does not confirm a value that is already set
      current[1] = value;
      this.sysex([0x64, 0x20, 0x01, b[3], b[4], ...b.slice(5)]);
    } else if (b[0] === 0x64 && b[1] === 0x13) {
      const entries = this.chain.map((u) => ({
        on: u.on,
        params: Object.fromEntries(Object.entries(u.params ?? {}).map(([p, [, raw]]) => [p, raw])),
      }));
      const ptcf = makePtcf(this.patchName, this.chain.map((u) => u.id), entries);
      this.sysex([0x64, 0x12, 0x01, 0x28, 0x06, ...pack7(ptcf), 0, 0, 0, 0, 0]);
    } else if (b[0] === 0x64 && b[1] === 0x02) this.sysex(this.displayReply());
    else if (b[0] === 0x64 && b[1] === 0x20 && b[3] === 0x64 && b[4] === 0x01) this.selectedBlock = b[5];
    else if (b[0] === 0x64 && b[1] === 0x20 && b[3] === 0x5a) {
      if (b[5] !== 1) return; // release
      const unit = this.chain[this.selectedBlock];
      unit.on = !unit.on;
      if (!this.silentToggle) this.sysex([0x64, 0x20, 0x01, this.selectedBlock, 0x00, unit.on ? 1 : 0, 0, 0, 0, 0]);
    } else if (b[0] === 0x64 && b[1] === 0x3c) this.emit(bytes(vectors.storage.sd_space.frame));
    else if (b[0] === 0x64 && b[1] === 0x35) this.sysex([0x64, 0x36, this.cache.length, 0]);
    else if (b[0] === 0x64 && b[1] === 0x37) {
      const s = b[2] | (b[3] << 7);
      const e = b[4] | (b[5] << 7);
      const body = [0x64, 0x38, e - s + 1];
      for (let i = s; i <= e; i++) body.push(...pad(this.cache[i]));
      this.sysex(body);
    } else if (b[0] === 0x64 && b[1] === 0x0a) {
      const frame = bytes(vectors.rhythm_states[0].frame);
      frame[45] = this.stopMode;
      frame[46] = this.looperVolume;
      frame[48] = this.position;
      this.emit(frame);
    } else if (b[0] === 0x64 && b[1] === 0x20 && b[3] === 0x64 && b[4] === 0x5f) {
      this.looperVolume = b[5];
      if (!this.silentLooperVolume) this.sysex([0x64, 0x20, 0x01, ...b.slice(3)]);
    } else if (b[0] === 0x64 && b[1] === 0x20 && b[3] === 0x64 && b[4] === 0x61) {
      this.position = b[5];
      if (!this.silentPosition) this.sysex([0x64, 0x20, 0x01, ...b.slice(3)]);
    } else if (b[0] === 0x64 && b[1] === 0x20 && b[3] === 0x64 && b[4] === 0x5e) {
      this.stopMode = b[5];
      if (!this.silentStopMode) this.sysex([0x64, 0x20, 0x01, ...b.slice(3)]);
    }
    else if (b[0] === 0x64 && b[1] === 0x39) {
      for (const r of this.lateReplies.splice(0)) this.sysex([0x00, r]);
      if (this.loadResult === null) {
        if (this.holdReply !== null) this.lateReplies.push(this.holdReply);
        return;
      }
      this.loaded = this.cache[b[2] | (b[3] << 7)];
      if (this.announce) this.sysex([0x64, 0x3b, ...pad(this.loaded)]);
      this.sysex([0x00, this.loadResult]);
    } else if (b[0] === 0x64 && b[1] === 0x20 && b[3] === 0x5c) {
      this.looper.push(b[4] === 0 ? 'play' : 'stop');
      this.footSwitch();
    }
  }

  /** A Looper event as sent when a foot switch is pressed: 64 3B with the current file name. */
  footSwitch() {
    const pad = (s) => [...s].map((c) => c.charCodeAt(0)).concat(Array(64 - s.length).fill(0));
    this.sysex([0x64, 0x3b, ...pad(this.loaded ?? 'New Loop File')]);
  }

  /** 64 01 reply: on/off (param 0, not for the second half of an amp) and name (param 1) of each block. */
  displayReply() {
    const text = (s) => [...s].map((c) => c.charCodeAt(0)).concat(Array(10 - s.length).fill(0));
    const body = [0x64, 0x01];
    this.chain.forEach((unit, block) => {
      if (!unit.name) return;
      if (unit.id !== 1) body.push(block, 0, 0, 0, ...text(unit.on ? '1' : '0'));
      body.push(block, 1, 0, 0, ...text(unit.name));
      // Parameters: label and shown value; page 2 of an amp shows the first block's parameters 6+ as 2+
      const owner = unit.id === 1 ? this.chain[block - 1] : unit;
      const offset = unit.id === 1 ? 4 : 0;
      for (let shown = 2; shown <= 5; shown++) {
        const entry = owner.params?.[shown + offset];
        if (!entry) continue;
        const [label, raw, list] = entry;
        body.push(block, shown, 1, 0, ...text(label));
        body.push(block, shown, 0, 0, ...text(list ? list[raw] : String(raw)));
      }
    });
    return body;
  }

  /** 64 06 records of the effect list: one per module, maxima from the simulated chain (100, lists: length - 1). */
  effectRecords() {
    const ids = [0x01000040, 0x03000010, 0x04000012, 0x05000010];
    return ids.map((id) => {
      const file = EFFECT_FILES[id];
      const unit = CHAIN.find((u) => u.id === id);
      const params = Object.entries(unit.params ?? {});
      const n = params.length + 2;
      const name = [...file].map((c) => c.charCodeAt(0)).concat(Array(13 - file.length).fill(0));
      const records = [[1, 0, 0, 0]]; // parameter 0 (on/off)
      for (const [, [, , list]] of params) records.push([list ? list.length - 1 : 100, 0, 0, 0]);
      const body = [0x64, 0x06, ...name, ...Array(36 - 19).fill(0), n];
      const head = [0xf0, 0x52, 0x00, 0x6e];
      const frame = [...head, ...body];
      for (const r of records) frame.push(r[0] & 0x7f, r[0] >> 7, 0, 0, 0, 0, 0, 0, 0, 0, 0);
      frame.push(0xf7);
      return frame;
    });
  }

  /** An effect switched with a foot switch: the G6 only notifies that block BB changed (value always 1). */
  footToggle(block) {
    this.chain[block].on = !this.chain[block].on;
    this.sysex([0x64, 0x20, 0x00, block, 0x00, 0x01, 0, 0, 0, 0]);
  }

  loads() {
    return this.sent.filter((d) => d[4] === 0x64 && d[5] === 0x39);
  }
}

export function page(g6) {
  const midi = new G6Midi();
  midi.access = { inputs: new Map([['in', g6.input]]), outputs: new Map([['out', g6.output]]) };
  assert.equal(midi.attach(), true);
  const store = createStore(initialState);
  store.set({ connection: 'connected' });
  const actions = new G6Actions(midi, store);
  actions.wavLoadTimeoutMs = 150;
  actions.wavLoadLingerMs = 30;
  actions.looperListenMs = 20;
  const load = (name) => actions.execute('storage.loadWav', name, true).then(() => store.get());
  return { actions, store, load };
}

