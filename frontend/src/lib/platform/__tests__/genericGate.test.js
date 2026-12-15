// The creator tools stay generic (grokbot3 CC-55, owner t219u and t220u). Same check as publish.
import { describe, expect, it } from 'vitest';
import { checkPlatformGeneric, KIND_TERMS } from '../../../../scripts/check-platform-generic.mjs';

describe('generic creator tools', () => {
  it('Studio has no event specific code or starter code outside the shrinking quarantine', () => {
    const r = checkPlatformGeneric();
    expect(r.problems).toEqual([]);
  });
  it('knows the legacy kind names', () => {
    for (const w of ['tic_match', 'connect4', 'checkers', 'raffle', 'price_event', 'guess_cent', 'dead_switch', 'Kasparov']) {
      expect(w.match(KIND_TERMS)).toBeTruthy();
    }
  });
});
