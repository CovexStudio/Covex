import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ACTION_LABELS,
  UNKNOWN_ACTION_LABEL,
  ALL_ACTION_LABEL_TEXTS,
  actionLabel,
} from '../actionLabels.js';

// iter-03 pin for a defect that reached the canonical screenshots: the covenant
// artifact page printed "LATEST ACTIVITY game_update" - a raw lowercase_underscore
// indexer identifier, inside the highest-trust card on the product, carrying a
// retired vocabulary token. It got there because two surfaces kept two label maps
// and both fell back to rendering the identifier itself when a type was missing
// from theirs.
//
// The invariant that makes it unrepeatable is not "add the missing key". It is
// that the naming function is TOTAL and never echoes its argument. These tests
// assert that property against inputs nobody has written a label for, including
// the exact identifier that shipped.

// The shape of a database identifier: two lowercase words joined by an underscore.
const SNAKE_CASE = /[a-z0-9]+_[a-z0-9]+/;

describe('actionLabel is total and never echoes its input', () => {
  it('names every known indexed action with human copy', () => {
    expect(Object.keys(ACTION_LABELS).length).toBeGreaterThan(0);
    for (const [key, meta] of Object.entries(ACTION_LABELS)) {
      expect(actionLabel(key)).toBe(meta);
      expect(meta.t).toBeTruthy();
      expect(meta.t).not.toMatch(SNAKE_CASE);
      expect(meta.t).not.toBe(key);
      expect(meta.c).toBeTruthy();          // the covenant page's ink class
      expect(meta.dot).toMatch(/^#[0-9A-Fa-f]{6}$/); // the ticker's event dot
    }
  });

  it('gives the identifier that shipped on the artifact page a human label', () => {
    // Non-vacuity for the whole file: this is the exact string the canonical
    // covenant-page shots rendered verbatim.
    expect(actionLabel('game_update')).not.toBe(UNKNOWN_ACTION_LABEL);
    expect(actionLabel('game_update').t).toBe('Covenant record updated');
  });

  it('resolves an unknown type to neutral copy, never to the type itself', () => {
    for (const raw of [
      'game_move',
      'some_future_backend_event',
      'legacy_module_tick',
      'WEIRD::Value',
      'zzz',
    ]) {
      const label = actionLabel(raw);
      expect(label.t).toBe(UNKNOWN_ACTION_LABEL.t);
      expect(label.t.toLowerCase()).not.toContain(raw.toLowerCase());
      expect(label.t).not.toMatch(SNAKE_CASE);
    }
  });

  it('is total: null, undefined, a number and blank all resolve to copy', () => {
    for (const raw of [null, undefined, '', '   ', 42, {}, []]) {
      const label = actionLabel(raw);
      expect(typeof label.t).toBe('string');
      expect(label.t.length).toBeGreaterThan(0);
      expect(label.t).not.toMatch(SNAKE_CASE);
    }
  });

  it('can never render a lowercase_underscore token, for ANY string input', () => {
    // The property, stated over the whole output space rather than a sample.
    for (const text of ALL_ACTION_LABEL_TEXTS) {
      expect(text).not.toMatch(SNAKE_CASE);
    }
    expect(ALL_ACTION_LABEL_TEXTS).toContain(UNKNOWN_ACTION_LABEL.t);
  });
});

describe('one source, wired to every surface that names an action', () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

  // There were two surfaces: the covenant page and the hero ticker. The ticker was deleted
  // (it read as decoration and named nothing the list below does not), so the covenant page
  // is the only consumer left. The contract it protects is unchanged and is the reason this
  // file exists: ONE label source, and a fallback that cannot echo a raw identifier. That
  // pair of drifting local maps is what shipped `game_update` onto the artifact header.
  it('the covenant page imports it and keeps no map of its own', () => {
    for (const rel of ['../../pages/CovenantInteractive.jsx']) {
      const src = read(rel);
      expect(src).toContain('actionLabels.js');
      expect(src).toContain('actionLabel(');
      // The two local maps that drifted apart are gone, by either old name.
      expect(src).not.toMatch(/const\s+ACTION_LABELS\s*=/);
      expect(src).not.toMatch(/const\s+TYPE_META\s*=/);
    }
  });

  it('the surface keeps no raw-identifier fallback', () => {
    const page = read('../../pages/CovenantInteractive.jsx');
    expect(page).not.toMatch(/t:\s*latest\.action/);
    expect(page).not.toMatch(/t:\s*a\.action/);
  });
});
