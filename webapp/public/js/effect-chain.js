// Effect chain of the active patch: pure functions, no I/O.
// Names and on/off come from the display read (64 02); categories and two-block effects from the effect ids in the
// active patch dump (64 13). The first byte of an effect id is its category, as in the G6 effect list.

import { AMP_SECOND_HALF_ID, BLOCK_MAX } from './g6-protocol.js';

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
