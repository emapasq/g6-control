// Patch editing: a draft of the chain, built from the active patch and turned back into a PTCF block.
// Pure functions, no I/O. Layout as in mcp-server/g6_mcp/data/patch_format.md and its build_patch helper
// (header and PRM2 copied from the template, empty description texts, foot switches set explicitly).

import { AMP_SECOND_HALF_ID } from './g6-protocol.js';
import { EFFECT_TABLE } from './effect-table.js';
import { EFFECT_FILES } from './effect-files.js';
import { effectCategory } from './effect-chain.js';

export const MAX_POSITIONS = 9;
export const MAX_LOAD = 100;
export const PATCH_NAME_LENGTH = 10;
export const IR_LOAD = 27; // impulse responses (ids 0x1b…): not in the table
const ENTRY = 24;
const FOOTSWITCHES = 4;
const NO_FOOTSWITCH = 0xf;

const u32 = (b, at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
const putU32 = (b, at, v) => [0, 1, 2, 3].forEach((k) => (b[at + k] = (v >>> (8 * k)) & 0xff));
const ascii = (b, at, n) => String.fromCharCode(...b.slice(at, at + n));
const findTag = (b, tag) => b.findIndex((_, k) => b[k] === tag.charCodeAt(0) && ascii(b, k, 4) === tag);

/** Load %, blocks (1, 2 or null = not checked) and name of an effect id; IRs have no name in the table. */
export function effectInfo(id) {
  if (id >>> 24 === 0x1b) return { name: `IR ${id.toString(16)}`, load: IR_LOAD, blocks: 1, ir: true };
  const row = EFFECT_TABLE[id];
  return row ? { ...row, ir: false } : null;
}

/** Split a PTCF block into header, name, chain entries (id + 24-byte EDTB entry) and PRM2. */
export function parsePatch(ptcf) {
  if (ascii(ptcf, 0, 4) !== 'PTCF') throw new Error('Not a PTCF patch');
  const n = u32(ptcf, 12);
  const edtb = findTag(ptcf, 'EDTB');
  const prm2 = findTag(ptcf, 'PRM2');
  if (n > MAX_POSITIONS || edtb < 0 || prm2 < 0 || u32(ptcf, edtb + 4) !== ENTRY * n || prm2 + 40 > ptcf.length) {
    throw new Error('Invalid patch layout');
  }
  return {
    header: ptcf.slice(0x10, 0x1a),
    name: ascii(ptcf, 26, PATCH_NAME_LENGTH).replace(/\0/g, '').trimEnd(),
    entries: Array.from({ length: n }, (_, k) => ({
      id: u32(ptcf, 0x24 + 4 * k),
      edtb: ptcf.slice(edtb + 8 + ENTRY * k, edtb + 8 + ENTRY * (k + 1)),
    })),
    prm2: ptcf.slice(prm2 + 8, prm2 + 40),
  };
}

/** EDTB entry of a new effect: on, id, then raw values in parameter order (12 bits × 5, then 8 bits). */
export function edtbEntry(id, on, values) {
  let bits = BigInt(on ? 1 : 0) | (BigInt(id) << 1n);
  let offset = 30n;
  values.forEach((raw, k) => {
    const width = k < 5 ? 12n : 8n;
    if (!Number.isInteger(raw) || raw < 0 || BigInt(raw) >= 1n << width) throw new Error(`Value ${raw} does not fit`);
    if (offset + width > 192n) throw new Error('Too many parameters');
    bits |= BigInt(raw) << offset;
    offset += width;
  });
  return Array.from({ length: ENTRY }, (_, b) => Number((bits >> BigInt(8 * b)) & 0xffn));
}

const SECOND_HALF_ENTRY = [0x03, ...Array(ENTRY - 1).fill(0)]; // on, id 1

/**
 * Draft from a PTCF block: { name, units, footswitches, header, prm2, nextUid }. A unit is
 * { uid, id, span, edtb, edtb2 } (edtb2 = the second entry of a two-block effect). Empty entries are dropped.
 * Foot switches point to units (uid), so they follow them when the chain changes.
 */
export function draftFromPatch(ptcf) {
  const patch = parsePatch(ptcf);
  const units = [];
  const unitAtEntry = [];
  let uid = 1;
  for (const entry of patch.entries) {
    const last = units[units.length - 1];
    if (entry.id === AMP_SECOND_HALF_ID && last && last.span === 1) {
      last.span = 2;
      last.edtb2 = entry.edtb;
      unitAtEntry.push(last.uid);
    } else if (entry.id === 0 || entry.id === AMP_SECOND_HALF_ID) {
      unitAtEntry.push(null);
    } else {
      units.push({ uid, id: entry.id, span: 1, edtb: entry.edtb, edtb2: null });
      unitAtEntry.push(uid++);
    }
  }
  const fsBits = u32(patch.prm2, 28);
  const footswitches = Array.from({ length: FOOTSWITCHES }, (_, k) => {
    const position = (fsBits >>> (4 * (k + 1))) & 0xf;
    return position === NO_FOOTSWITCH ? null : unitAtEntry[position] ?? null;
  });
  return { name: patch.name, units, footswitches, header: patch.header, prm2: patch.prm2, nextUid: uid };
}

/** Positions and processor load of a draft; load is null when an effect is not in the table. */
export function usage(draft) {
  let load = 0;
  for (const unit of draft.units) {
    const info = effectInfo(unit.id);
    load = info && load !== null ? load + info.load : null;
  }
  return { positions: draft.units.reduce((sum, u) => sum + u.span, 0), load };
}

/**
 * Whether an effect can be added (or put in place of `replacing`): known size, installed on the G6, room left.
 * Returns { ok, reason }.
 */
export function canPlace(draft, id, effectList, replacing = null) {
  const info = effectInfo(id);
  if (!info || info.ir) return { ok: false, reason: 'not in the effect table' };
  if (info.blocks === null) return { ok: false, reason: 'size (1 or 2 positions) not checked yet' };
  if (!effectList?.[EFFECT_FILES[id]]) return { ok: false, reason: 'not in the effect list of this G6' };
  const old = replacing ? draft.units.find((u) => u.uid === replacing) : null;
  // One Pedal-category effect per patch (owner's manual: with EXTERNAL PEDAL off, a second one cannot be added;
  // that setting cannot be read, so the stricter rule always applies).
  if (effectCategory(id) === 'pedal' && draft.units.some((u) => u.uid !== replacing && effectCategory(u.id) === 'pedal')) {
    return { ok: false, reason: 'only one Pedal effect per patch' };
  }
  const { positions, load } = usage(draft);
  if (positions - (old?.span ?? 0) + info.blocks > MAX_POSITIONS) return { ok: false, reason: 'not enough free positions' };
  const oldLoad = old ? effectInfo(old.id)?.load ?? 0 : 0;
  if (load !== null && load - oldLoad + info.load > MAX_LOAD) return { ok: false, reason: `processor over ${MAX_LOAD}%` };
  return { ok: true, reason: null };
}

/** A new unit, switched on, with the default values read from the device effect list. */
export function newUnit(draft, id, effectList) {
  const info = effectInfo(id);
  const defaults = effectList[EFFECT_FILES[id]];
  const params = Object.keys(defaults).map(Number).sort((a, b) => a - b);
  const values = params.map((p) => defaults[p].default);
  return {
    uid: draft.nextUid,
    id,
    span: info.blocks,
    edtb: edtbEntry(id, true, values),
    edtb2: info.blocks === 2 ? [...SECOND_HALF_ENTRY] : null,
  };
}

// ---------- draft operations (return a new draft) ----------

const withUnits = (draft, units, extra = {}) => ({ ...draft, units, ...extra });

export function addUnit(draft, id, effectList, beforeUid = null) {
  const check = canPlace(draft, id, effectList);
  if (!check.ok) throw new Error(`${effectInfo(id)?.name ?? 'Effect'}: ${check.reason}.`);
  const unit = newUnit(draft, id, effectList);
  const units = [...draft.units];
  const at = beforeUid === null ? -1 : units.findIndex((u) => u.uid === beforeUid);
  units.splice(at === -1 ? units.length : at, 0, unit);
  return withUnits(draft, units, { nextUid: draft.nextUid + 1 });
}

export function replaceUnit(draft, uid, id, effectList) {
  const check = canPlace(draft, id, effectList, uid);
  if (!check.ok) throw new Error(`${effectInfo(id)?.name ?? 'Effect'}: ${check.reason}.`);
  const unit = newUnit(draft, id, effectList);
  return withUnits(draft, draft.units.map((u) => (u.uid === uid ? unit : u)), {
    nextUid: draft.nextUid + 1,
    footswitches: draft.footswitches.map((f) => (f === uid ? unit.uid : f)),
  });
}

export function removeUnit(draft, uid) {
  return withUnits(draft, draft.units.filter((u) => u.uid !== uid), {
    footswitches: draft.footswitches.map((f) => (f === uid ? null : f)),
  });
}

/** Move a unit before another one (beforeUid) or to the end (null). */
export function moveUnit(draft, uid, beforeUid = null) {
  const moving = draft.units.find((u) => u.uid === uid);
  if (!moving || uid === beforeUid) return draft;
  const units = draft.units.filter((u) => u.uid !== uid);
  const at = beforeUid === null ? -1 : units.findIndex((u) => u.uid === beforeUid);
  units.splice(at === -1 ? units.length : at, 0, moving);
  return withUnits(draft, units);
}

export function renameDraft(draft, name) {
  return { ...draft, name: checkName(name) };
}

/** Patch names: printable ASCII, at most 10 characters. */
export function checkName(name) {
  const text = String(name ?? '');
  if (!/^[\x20-\x7e]*$/.test(text)) throw new Error('Patch name: letters, digits and ASCII symbols only.');
  if (text.length > PATCH_NAME_LENGTH) throw new Error(`Patch name: at most ${PATCH_NAME_LENGTH} characters.`);
  if (!text.trim()) throw new Error('Patch name: empty.');
  return text;
}

/** PTCF block of a draft (as build_patch in the format guide). */
export function buildPatch(draft) {
  const name = checkName(draft.name);
  const { positions } = usage(draft);
  if (!draft.units.length) throw new Error('The chain is empty.');
  if (positions > MAX_POSITIONS) throw new Error(`The chain uses ${positions} positions (at most ${MAX_POSITIONS}).`);

  const ids = [];
  const entries = [];
  const positionOf = {};
  for (const unit of draft.units) {
    positionOf[unit.uid] = ids.length;
    ids.push(unit.id);
    entries.push(unit.edtb);
    if (unit.span === 2) {
      ids.push(AMP_SECOND_HALF_ID);
      entries.push(unit.edtb2 ?? SECOND_HALF_ENTRY);
    }
  }
  const prm2 = [...draft.prm2];
  let fs = 0;
  draft.footswitches.forEach((uid, k) => {
    const position = uid !== null && uid in positionOf ? positionOf[uid] : NO_FOOTSWITCH;
    fs |= position << (4 * (k + 1));
  });
  putU32(prm2, 28, fs >>> 0);

  const n = ids.length;
  const out = Array(100 + 28 * n).fill(0);
  const tag = (at, text) => [...text].forEach((c, k) => (out[at + k] = c.charCodeAt(0)));
  tag(0, 'PTCF');
  putU32(out, 4, out.length);
  putU32(out, 8, 2);
  putU32(out, 12, n);
  draft.header.forEach((x, k) => (out[0x10 + k] = x));
  tag(0x1a, name.padEnd(PATCH_NAME_LENGTH));
  ids.forEach((id, k) => putU32(out, 0x24 + 4 * k, id));
  let at = 0x24 + 4 * n;
  tag(at, 'TXJ1');
  tag(at + 8, 'TXE1');
  at += 16;
  tag(at, 'EDTB');
  putU32(out, at + 4, ENTRY * n);
  entries.forEach((entry, k) => entry.forEach((x, b) => (out[at + 8 + ENTRY * k + b] = x)));
  at += 8 + ENTRY * n;
  tag(at, 'PRM2');
  putU32(out, at + 4, 32);
  prm2.forEach((x, k) => (out[at + 8 + k] = x));
  return out;
}

/** Effects that can be picked, by category, in table order: [{ id, name, category, load, blocks }]. */
export function pickableEffects() {
  return Object.entries(EFFECT_TABLE)
    .map(([id, row]) => ({ id: Number(id), ...row, category: effectCategory(Number(id)) }))
    .filter((e) => e.category !== 'unknown');
}
