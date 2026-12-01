// Effect chain of the active patch: pure functions, no I/O.
// Names and on/off come from the display read (64 02); categories and two-block effects from the effect ids in the
// active patch dump (64 13). The first byte of an effect id is its category, as in the G6 effect list.

import { AMP_PAGE2_OFFSET, AMP_SECOND_HALF_ID, BLOCK_MAX, ptcfParamValues } from './g6-protocol.js';
import { EFFECT_FILES } from './effect-files.js';

export const EMPTY_BLOCK_NAME = 'Bypass';

/** Category of each effect id prefix (id >> 24). Colours are in css/style.css (data-category). */
export const EFFECT_CATEGORIES = Object.freeze({
  0x01: 'dynamics',
  0x02: 'filter',
  0x03: 'drive',
  0x04: 'amp',
  0x05: 'cabinet',
  0x06: 'modulation',
  0x07: 'sfx',
  0x08: 'delay',
  0x09: 'reverb',
  0x0b: 'pedal',
  0x1a: 'loop',
});

export const CATEGORY_LABELS = Object.freeze({
  dynamics: 'Dynamics',
  filter: 'Filter',
  drive: 'Drive',
  amp: 'Amp',
  cabinet: 'Cabinet',
  modulation: 'Modulation',
  sfx: 'SFX',
  delay: 'Delay',
  reverb: 'Reverb',
  pedal: 'Pedal',
  loop: 'FX loop',
  unknown: 'Unknown category',
});

/** Category name of an effect id, or 'unknown'. */
export function effectCategory(id) {
  if (!Number.isInteger(id) || id <= AMP_SECOND_HALF_ID) return 'unknown';
  return EFFECT_CATEGORIES[id >>> 24] ?? 'unknown';
}

/**
 * Units to draw, in chain order: { block, span (1 or 2), name, on, category, empty }.
 * A two-block effect is one unit with span 2, addressed by its first block. With the effect ids, the second half is
 * the entry with id 1; without them (dump not read), a block showing the same name as the previous one, as the MCP
 * server does.
 */
export function buildChain(display, ids = null) {
  const units = [];
  const nameOf = (block) => display?.[block]?.[1]?.value ?? '';
  for (let block = 0; block <= BLOCK_MAX; block++) {
    const name = nameOf(block);
    const id = ids ? ids[block] : undefined;
    const previous = units[units.length - 1];
    const secondHalf = ids
      ? id === AMP_SECOND_HALF_ID
      : Boolean(name) && block > 0 && name === nameOf(block - 1) && previous?.span === 1 && !previous.empty;
    if (secondHalf && previous && !previous.empty) {
      previous.span = 2;
      continue;
    }
    // Empty position: no name, id 0, or beyond the entries stored in the patch (a patch can store fewer than 9).
    // The display names an empty position "Bypass" (no effect of the G6 has that name).
    const empty = !name || name === EMPTY_BLOCK_NAME || (ids !== null && (id === 0 || id === undefined));
    units.push({
      block,
      span: 1,
      name: empty ? '' : name,
      on: !empty && display?.[block]?.[0]?.value === '1',
      category: empty ? 'empty' : effectCategory(id),
      empty,
    });
  }
  return units;
}

/**
 * Parameter editor of one chain unit: { block, name, category, file, problem, params }.
 * params: { key, label, text, param, raw, max } in display order; `param` is the protocol parameter on `block`
 * (page 2 of a two-block effect is set on the first block with parameter + 4). Ranges come from the effect list read
 * from the device (`catalog`: module file → { param: { max, default } }); current raw values from the EDTB entry of
 * the active patch (live values, verified on the device).
 */
export function buildEditor(unit, display, ptcf, ids, catalog) {
  const editor = { block: unit.block, name: unit.name, category: unit.category, file: null, problem: null, params: [] };
  const id = ids ? ids[unit.block] : undefined;
  editor.file = EFFECT_FILES[id] ?? null;
  const ranges = editor.file ? catalog?.[editor.file] : null;
  if (!editor.file) editor.problem = 'This effect is not in the module table: its parameters cannot be checked, so they are read-only.';
  else if (!ranges) editor.problem = `${editor.file} is not in the effect list read from the G6: re-read the effect list.`;

  const pages = unit.span === 2 ? [0, 1] : [0];
  const entries = [];
  for (const page of pages) {
    const shown = display?.[unit.block + page] ?? {};
    for (const key of Object.keys(shown).map(Number).filter((p) => p >= 2).sort((a, b) => a - b)) {
      if (!shown[key].label) continue;
      entries.push({ page, key, label: shown[key].label, text: shown[key].value ?? '', param: key + page * AMP_PAGE2_OFFSET });
    }
  }
  const lastParam = Math.max(1, ...entries.map((e) => e.param));
  let values = {};
  try {
    values = ptcf ? ptcfParamValues(ptcf, unit.block, lastParam) : {};
  } catch {
    values = {};
  }
  editor.params = entries.map((e) => {
    const raw = values[e.param] ?? null;
    const max = ranges?.[e.param]?.max ?? null;
    // Editable only with a known range and a current value inside it
    const editable = raw !== null && max !== null && raw <= max;
    return { key: `${e.page}:${e.key}`, label: e.label, text: e.text, param: e.param, raw, max, editable };
  });
  return editor;
}
