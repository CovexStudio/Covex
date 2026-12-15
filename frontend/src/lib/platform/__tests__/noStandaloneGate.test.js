// The same gate the publish runs (scripts/check-no-standalone.mjs, owner t227u to t231u).
import { describe, expect, it } from 'vitest';
import { checkNoStandalone } from '../../../../scripts/check-no-standalone.mjs';

describe('check-no-standalone', () => {
  it('no creator UI outside the event frame, no separate list, no chosen path', () => {
    expect(checkNoStandalone().problems).toEqual([]);
  });
});
